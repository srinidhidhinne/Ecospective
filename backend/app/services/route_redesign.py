"""
ECOSPECTIVE Environmental-Aware Road Redesign Engine.

This service generates alternative road corridors from an existing saved
proposed route and evaluates the original route and each alternative with the
same environmental measurement methods.

The engine is read-only:
  - It does not modify proposed_routes or any other database table.
  - It does not save generated alternatives.
  - It does not modify existing route-analysis behaviour.
  - It only reads the saved project boundary, saved source route, existing
    raster datasets and PostGIS mapped rivers.

Algorithm summary
-----------------
Corridor search uses A* on a 10 m grid in EPSG:32643 (UTM zone 43N). A* is a
shortest-path search that uses Dijkstra's algorithm with a distance-to-target
heuristic. Python's standard ``heapq`` is used; NetworkX is not required.

For each cell, environmental penalties are calculated from:

  1. Mapped tree cover (existing tree-cover raster).
  2. Steep terrain (existing 90 m corrected slope raster).
  3. Negative NDVI change (existing 10 m NDVI-change raster).
  4. Mapped river proximity (existing PostGIS water_rivers table).

Each penalty is in the range 0 to 1. Edge cost is:

  edge_cost = edge_length_metres
              * (1 + sum(weight_layer * penalty_layer))

The three deterministic cost profiles below use different heuristic weights.
The weights and penalties are planning assumptions for generating alternative
corridors. They are not measurements of environmental risk.

Missing raster data
-------------------
Missing or NoData raster cells are never assigned a zero environmental
penalty. A documented neutral surrogate penalty (0.5) is used during corridor
search, and coverage is reported separately. A route is not ranked when its
data coverage is inadequate or incomparable with the other routes.

Heuristic environmental screening index
---------------------------------------
The comparison table uses a clearly named heuristic screening index:

  screening_index =
      0.30 * tree_cover_overlap_percentage_of_valid_route
    + 0.30 * steep_slope_overlap_percentage_of_valid_route
    + 0.20 * negative_ndvi_overlap_percentage_of_valid_route
    + 0.20 * heuristic_river_proximity_exposure_score

where the river exposure score is a documented heuristic band score:

  <= 15 m : 100
  <= 30 m :  65
  <= 50 m :  30
  >  50 m :   0

The index is a heuristic screening aid, not a measured environmental risk
score and not a machine-learning prediction. Route length is reported
alongside the index and is not part of the index. Lower screening cost does
not mean that a route is safe, legally compliant or environmentally approved.
A winner is only selected when every route has adequate coverage for all
raster layers and coverage values are comparable.
"""

from __future__ import annotations

import heapq
import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np
import rasterio
import shapely
from pyproj import Geod, Transformer
from rasterio.warp import Resampling, reproject
from rasterio.windows import Window, from_bounds
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import transform as transform_geometry
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.services.environmental_analysis import (
    SLOPE_FILE,
    TREE_COVER_FILE,
    analyze_route_environment,
    analyze_route_raster,
    get_line_length_metres,
    get_line_raster_window,
    get_pixel_polygon,
    project_geometry,
)
from app.services.ndvi_analysis import (
    EARLIER_OBSERVATION_DATE,
    LATER_OBSERVATION_DATE,
    NDVI_CHANGE_FILE,
    NEAR_ZERO_THRESHOLD,
)


GRID_SIZE_METRES = 10.0
GRID_CRS = "EPSG:32643"
SOURCE_CRS = "EPSG:4326"

# Guard against very large boundaries making the Python A* search too slow.
MAX_GRID_CELLS = 250_000


class RouteRedesignError(ValueError):
    """Base error for route redesign input or processing problems."""


class RouteRedesignNotFoundError(RouteRedesignError):
    """Raised when the saved project or route cannot be found."""


class RouteRedesignValidationError(RouteRedesignError):
    """Raised when saved input data or request parameters are invalid."""

# Neutral surrogate for a missing or NoData cost layer. This is deliberately
# not zero so that missing data does not look like an environmental advantage.
MISSING_DATA_PENALTY = 0.5

# Heuristic penalty scaling parameters.
SLOPE_PENALTY_RAMP_DEGREES = 20.0
NDVI_NEGATIVE_PENALTY_FULL_SCALE = 0.30
RIVER_PROXIMITY_BANDS_METRES = (
    (15.0, 1.0),
    (30.0, 0.65),
    (50.0, 0.30),
)
RIVER_SEARCH_BUFFER_METRES = 500.0

# Corridor diversity and duplicate rejection.
DIVERSITY_RADIUS_METRES = 20.0
DIVERSITY_PENALTY_PER_CORRIDOR = 0.75
DIVERSITY_PENALTY_RETRY = 0.75
DIVERSITY_PENALTY_CAP = 3.0
NEAR_DUPLICATE_JACCARD_THRESHOLD = 0.60
NEAR_DUPLICATE_OVERLAP_THRESHOLD = 0.80

# Geometry validation tolerance. The saved boundary is transformed to
# EPSG:32643 and a small tolerance avoids false failures from coordinate
# transformation precision while still enforcing containment.
BOUNDARY_TOLERANCE_METRES = 0.01
SIMPLIFY_TOLERANCE_FRACTION = 0.35

# Ranking coverage rules.
MIN_SCREENING_COVERAGE_PERCENT = 80.0
MAX_COVERAGE_SPREAD_PERCENT = 15.0
SCREENING_INDEX_WEIGHTS = {
    "tree_cover": 0.30,
    "steep_slope": 0.30,
    "negative_ndvi_change": 0.20,
    "river_proximity": 0.20,
}
RIVER_EXPOSURE_BANDS = (
    (15.0, 100.0),
    (30.0, 65.0),
    (50.0, 30.0),
    (float("inf"), 0.0),
)

COST_PROFILES = (
    {
        "id": "balanced",
        "name": "Balanced environmental cost",
        "description": (
            "Balances tree-cover, steep-slope, negative-NDVI and river "
            "proximity penalties."
        ),
        "weights": {
            "tree_cover": 1.0,
            "steep_slope": 1.0,
            "negative_ndvi_change": 0.75,
            "river_proximity": 1.0,
        },
    },
    {
        "id": "vegetation_ndvi_sensitive",
        "name": "Vegetation and NDVI-sensitive cost",
        "description": (
            "Places more weight on mapped tree cover and negative NDVI "
            "change, with lower weight on slope and river proximity."
        ),
        "weights": {
            "tree_cover": 2.25,
            "steep_slope": 0.75,
            "negative_ndvi_change": 1.5,
            "river_proximity": 0.75,
        },
    },
    {
        "id": "terrain_river_sensitive",
        "name": "Terrain and river-sensitive cost",
        "description": (
            "Places more weight on steep terrain and mapped river proximity, "
            "with lower weight on tree cover and negative NDVI change."
        ),
        "weights": {
            "tree_cover": 0.75,
            "steep_slope": 2.0,
            "negative_ndvi_change": 0.75,
            "river_proximity": 1.75,
        },
    },
)

COST_FORMULA = (
    "edge_cost = edge_length_metres * (1 + sum(weight_layer * penalty_layer)); "
    "penalties are in [0, 1]; A* heuristic is straight-line distance in metres"
)

SCREENING_INDEX_DOCUMENTATION = {
    "name": "ECOSPECTIVE heuristic environmental screening index",
    "formula": (
        "0.30 * tree_cover_overlap_percent_of_valid_route "
        "+ 0.30 * steep_slope_overlap_percent_of_valid_route "
        "+ 0.20 * negative_ndvi_overlap_percent_of_valid_route "
        "+ 0.20 * heuristic_river_proximity_exposure_score"
    ),
    "weights": dict(SCREENING_INDEX_WEIGHTS),
    "scale": (
        "Provisional 0 to 100 heuristic screening scale. Higher values mean "
        "more measured overlap/proximity under these documented weights. This "
        "is not a measured environmental risk score or an ML prediction."
    ),
    "maximum_value": 100.0,
    "normalization": (
        "Each overlap percentage is on a 0 to 100 scale and the river "
        "exposure score is on a 0 to 100 scale. The weighted sum is therefore "
        "on a 0 to 100 scale."
    ),
    "river_proximity_exposure_score": [
        {"max_distance_metres": 15.0, "score": 100.0},
        {"max_distance_metres": 30.0, "score": 65.0},
        {"max_distance_metres": 50.0, "score": 30.0},
        {"max_distance_metres": None, "score": 0.0},
    ],
    "route_length": "Reported separately; not included in the index.",
    "minimum_layer_coverage_percent": MIN_SCREENING_COVERAGE_PERCENT,
    "maximum_layer_coverage_spread_percent": MAX_COVERAGE_SPREAD_PERCENT,
    "interpretation": (
        "Lower screening cost means less overlap or proximity in the mapped "
        "datasets under the documented weights. It does not mean the route is "
        "safe, legally compliant or environmentally approved."
    ),
}

_DATASET_LIMITATIONS = {
    "tree_cover": [
        "Tree cover identifies mapped vegetation cover, not legal forest boundaries.",
        "Tree-cover overlap is potential spatial exposure, not confirmed vegetation removal.",
        "The tree-cover raster is approximately 9 m resolution.",
    ],
    "steep_slope": [
        "The slope raster is 90 m resolution and is too coarse for precise road engineering.",
        "Steep-slope overlap is a broad terrain screening indicator, not a slope-stability or landslide prediction.",
    ],
    "negative_ndvi_change": [
        "NDVI change compares two observation dates and can reflect seasonal, agricultural or land-management change.",
        "Negative NDVI change does not prove deforestation, construction or environmental damage.",
        "NDVI is a vegetation greenness index, not a direct measure of tree cover or biomass.",
    ],
    "river_proximity": [
        "HydroRIVERS may omit smaller streams and local drainage channels.",
        "River proximity is not a statutory river setback or regulatory clearance.",
        "The engine does not model bridges, culverts or river crossings.",
    ],
}


def _finite_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _round_or_none(value: Any, digits: int = 2) -> float | None:
    number = _finite_float(value)
    if number is None:
        return None
    return round(number, digits)


def _count_or_none(value: Any) -> int | None:
    number = _finite_float(value)
    if number is None:
        return None
    return int(round(number))


def _dedupe_strings(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        text_value = str(item or "").strip()
        if text_value and text_value not in seen:
            seen.add(text_value)
            result.append(text_value)
    return result


def _transform_geometry(geometry, source_crs: str, target_crs) -> Any:
    transformer = Transformer.from_crs(source_crs, target_crs, always_xy=True)
    return transform_geometry(transformer.transform, geometry)


def _load_source_data(db: Session, project_id: int, route_id: int) -> dict:
    row = db.execute(
        text(
            """
            SELECT
                p.id AS project_id,
                p.name AS project_name,
                ST_AsGeoJSON(p.boundary) AS boundary,
                r.id AS route_id,
                r.route_name,
                ST_AsGeoJSON(r.route_geometry) AS route_geometry,
                r.slope_threshold_degrees,
                r.analysis_results
            FROM development_projects p
            JOIN proposed_routes r ON r.project_id = p.id
            WHERE p.id = :project_id
              AND r.id = :route_id
            """
        ),
        {"project_id": project_id, "route_id": route_id},
    ).mappings().first()

    if row is None:
        raise RouteRedesignNotFoundError(
            "Saved route was not found for the selected project. "
            "Check project_id and route_id."
        )

    try:
        boundary_geojson = json.loads(row["boundary"])
        route_geojson = json.loads(row["route_geometry"])
    except (TypeError, json.JSONDecodeError) as exc:
        raise RouteRedesignValidationError(
            "Saved boundary or route geometry is not valid GeoJSON."
        ) from exc

    try:
        boundary = shape(boundary_geojson)
        route_geometry = shape(route_geojson)
    except Exception as exc:
        raise RouteRedesignValidationError(
            "Saved boundary or route geometry could not be parsed."
        ) from exc

    if boundary.is_empty or not boundary.is_valid:
        raise RouteRedesignValidationError(
            "Saved development boundary is empty or invalid."
        )
    if route_geometry.is_empty or not route_geometry.is_valid:
        raise RouteRedesignValidationError(
            "Saved source route is empty or invalid."
        )
    if route_geometry.geom_type not in {"LineString", "MultiLineString"}:
        raise RouteRedesignValidationError(
            "Saved source route must be a LineString or MultiLineString."
        )

    analysis_results = row["analysis_results"]
    if isinstance(analysis_results, str):
        try:
            analysis_results = json.loads(analysis_results)
        except json.JSONDecodeError:
            analysis_results = {}

    return {
        "project_id": row["project_id"],
        "project_name": row["project_name"],
        "boundary_geojson": boundary_geojson,
        "boundary": boundary,
        "route_id": row["route_id"],
        "route_name": row["route_name"],
        "route_geojson": route_geojson,
        "route_geometry": route_geometry,
        "slope_threshold_degrees": row["slope_threshold_degrees"],
        "analysis_results": analysis_results or {},
    }


def _route_endpoints_lonlat(route_geojson: dict) -> tuple[tuple[float, float], tuple[float, float]]:
    geometry_type = route_geojson.get("type")
    coordinates = route_geojson.get("coordinates")

    if geometry_type == "LineString":
        if not isinstance(coordinates, list) or len(coordinates) < 2:
            raise ValueError("Source route must have at least two coordinates.")
        start = coordinates[0]
        end = coordinates[-1]
    elif geometry_type == "MultiLineString":
        if not isinstance(coordinates, list) or not coordinates:
            raise ValueError("Source route has no line components.")
        first_line = coordinates[0]
        last_line = coordinates[-1]
        if not isinstance(first_line, list) or len(first_line) < 2:
            raise ValueError("Source route first line has fewer than two coordinates.")
        if not isinstance(last_line, list) or len(last_line) < 2:
            raise ValueError("Source route last line has fewer than two coordinates.")
        start = first_line[0]
        end = last_line[-1]
    else:
        raise ValueError("Source route must be a LineString or MultiLineString.")

    return (float(start[0]), float(start[1])), (float(end[0]), float(end[1]))


def _resolution_metres_for_raster(src, centroid_lon: float, centroid_lat: float) -> list[float] | None:
    try:
        if src.crs is None:
            return None
        if src.crs.is_projected:
            return [round(abs(float(src.res[0])), 4), round(abs(float(src.res[1])), 4)]
        geod = Geod(ellps="WGS84")
        res_x_deg = abs(float(src.res[0]))
        res_y_deg = abs(float(src.res[1]))
        _, _, dist_x = geod.inv(
            centroid_lon,
            centroid_lat,
            centroid_lon + res_x_deg,
            centroid_lat,
        )
        _, _, dist_y = geod.inv(
            centroid_lon,
            centroid_lat,
            centroid_lon,
            centroid_lat + res_y_deg,
        )
        return [round(abs(float(dist_x)), 2), round(abs(float(dist_y)), 2)]
    except Exception:
        return None


def _raster_metadata(path: Path, layer_name: str, centroid_lon: float, centroid_lat: float) -> dict:
    if not path.exists():
        return {
            "layer": layer_name,
            "source_file": path.name,
            "available": False,
            "error": f"Raster file not found: {path.name}",
            "limitations": list(_DATASET_LIMITATIONS.get(layer_name, [])),
        }

    try:
        with rasterio.open(path) as src:
            resolution_native = [round(abs(float(x)), 8) for x in src.res]
            resolution_metres = _resolution_metres_for_raster(
                src, centroid_lon, centroid_lat
            )
            info = {
                "layer": layer_name,
                "source_file": path.name,
                "available": True,
                "raster_crs": str(src.crs) if src.crs else None,
                "width_pixels": src.width,
                "height_pixels": src.height,
                "raster_resolution_native": resolution_native,
                "raster_resolution_metres": resolution_metres,
                "nodata": src.nodata,
                "dtype": src.dtypes[0],
                "limitations": list(_DATASET_LIMITATIONS.get(layer_name, [])),
            }
            if layer_name == "negative_ndvi_change":
                info["observation_dates"] = {
                    "earlier": EARLIER_OBSERVATION_DATE,
                    "later": LATER_OBSERVATION_DATE,
                }
                info["negative_change_threshold"] = -NEAR_ZERO_THRESHOLD
            return info
    except Exception as exc:
        return {
            "layer": layer_name,
            "source_file": path.name,
            "available": False,
            "error": f"Raster could not be opened: {exc.__class__.__name__}",
            "limitations": list(_DATASET_LIMITATIONS.get(layer_name, [])),
        }


def _read_raster_to_grid(
    path: Path,
    boundary_utm: Any,
    grid_transform,
    rows: int,
    cols: int,
    layer_name: str,
) -> tuple[np.ndarray, np.ndarray, dict]:
    """
    Read one raster window covering the boundary and reproject it to the
    requested grid. Only the project window is read; the full raster is never
    loaded into memory.
    """
    metadata = {
        "layer": layer_name,
        "source_file": path.name,
        "available": False,
        "nodata": None,
        "raster_crs": None,
        "raster_resolution": None,
        "error": None,
    }

    if not path.exists():
        metadata["error"] = f"Raster file not found: {path.name}"
        return (
            np.full((rows, cols), np.nan, dtype="float32"),
            np.zeros((rows, cols), dtype=bool),
            metadata,
        )

    try:
        with rasterio.open(path) as src:
            if src.crs is None:
                raise ValueError("Raster has no coordinate reference system.")

            boundary_in_source_crs = project_geometry(
                boundary_utm, GRID_CRS, src.crs
            )
            raw_window = from_bounds(
                *boundary_in_source_crs.bounds, transform=src.transform
            )

            col_start = max(0, math.floor(raw_window.col_off))
            row_start = max(0, math.floor(raw_window.row_off))
            col_end = min(
                src.width,
                math.ceil(raw_window.col_off + raw_window.width),
            )
            row_end = min(
                src.height,
                math.ceil(raw_window.row_off + raw_window.height),
            )

            metadata.update(
                {
                    "available": True,
                    "nodata": src.nodata,
                    "raster_crs": str(src.crs),
                    "raster_resolution": [
                        round(abs(float(src.res[0])), 8),
                        round(abs(float(src.res[1])), 8),
                    ],
                }
            )

            if col_end <= col_start or row_end <= row_start:
                metadata["error"] = (
                    "Project boundary does not overlap the raster extent."
                )
                return (
                    np.full((rows, cols), np.nan, dtype="float32"),
                    np.zeros((rows, cols), dtype=bool),
                    metadata,
                )

            window = Window(
                col_start,
                row_start,
                col_end - col_start,
                row_end - row_start,
            )
            source_data = src.read(1, window=window, masked=False).astype("float32")
            source_transform = src.window_transform(window)

            source_nodata = src.nodata
            if source_nodata is not None and not math.isfinite(float(source_nodata)):
                source_nodata = None

            destination = np.full((rows, cols), np.nan, dtype="float32")
            reproject(
                source=source_data,
                destination=destination,
                src_transform=source_transform,
                src_crs=src.crs,
                src_nodata=source_nodata,
                dst_transform=grid_transform,
                dst_crs=GRID_CRS,
                dst_nodata=np.nan,
                resampling=Resampling.nearest,
            )

            valid = np.isfinite(destination)
            if source_nodata is not None:
                valid &= destination != source_nodata
            return destination, valid, metadata
    except Exception as exc:
        metadata["error"] = (
            f"Raster could not be read ({exc.__class__.__name__})."
        )
        return (
            np.full((rows, cols), np.nan, dtype="float32"),
            np.zeros((rows, cols), dtype=bool),
            metadata,
        )


def _build_grid(boundary_utm: Any, cell_size: float) -> dict:
    if not math.isfinite(cell_size) or cell_size < 5.0 or cell_size > 100.0:
        raise RouteRedesignValidationError(
            "grid_size_metres must be between 5 and 100 metres."
        )

    minx, miny, maxx, maxy = boundary_utm.bounds
    grid_minx = math.floor(minx / cell_size) * cell_size
    grid_miny = math.floor(miny / cell_size) * cell_size
    grid_maxx = math.ceil(maxx / cell_size) * cell_size
    grid_maxy = math.ceil(maxy / cell_size) * cell_size

    cols = int(round((grid_maxx - grid_minx) / cell_size))
    rows = int(round((grid_maxy - grid_miny) / cell_size))
    if cols <= 0 or rows <= 0:
        raise RouteRedesignValidationError(
            "Project boundary is too small for the selected grid size."
        )
    if rows * cols > MAX_GRID_CELLS:
        raise RouteRedesignValidationError(
            "Project boundary is too large for the selected grid size "
            f"({rows * cols} cells; maximum {MAX_GRID_CELLS}). "
            "Use a larger grid_size_metres."
        )

    x_centers = grid_minx + (np.arange(cols) + 0.5) * cell_size
    y_centers = grid_maxy - (np.arange(rows) + 0.5) * cell_size
    xx, yy = np.meshgrid(x_centers, y_centers)
    allowed = shapely.contains_xy(boundary_utm, xx, yy)

    if not allowed.any():
        raise RouteRedesignValidationError(
            "No grid cell centres fall inside the saved development boundary. "
            "Try a smaller grid size."
        )

    grid_transform = rasterio.Affine.translation(grid_minx, grid_maxy) * rasterio.Affine.scale(
        cell_size, -cell_size
    )

    return {
        "cell_size": float(cell_size),
        "minx": float(grid_minx),
        "miny": float(grid_miny),
        "maxx": float(grid_maxx),
        "maxy": float(grid_maxy),
        "cols": cols,
        "rows": rows,
        "x_centers": x_centers,
        "y_centers": y_centers,
        "xx": xx,
        "yy": yy,
        "allowed": allowed,
        "transform": grid_transform,
        "boundary_cell_count": int(allowed.sum()),
        "node_count": int(rows * cols),
    }


def _fetch_nearby_rivers(db: Session, boundary_utm: Any) -> tuple[list[Any], dict]:
    query = text(
        """
        SELECT hyriv_id, ST_AsGeoJSON(geom) AS geom
        FROM water_rivers
        WHERE ST_DWithin(
            geom,
            ST_SetSRID(ST_GeomFromGeoJSON(:boundary), 32643),
            :buffer_m
        )
        ORDER BY hyriv_id
        """
    )
    info = {
        "layer": "river_proximity",
        "source": "HydroRIVERS v1.0 via PostGIS water_rivers",
        "crs": GRID_CRS,
        "search_buffer_metres": RIVER_SEARCH_BUFFER_METRES,
        "available": False,
        "river_feature_count_in_buffer": 0,
        "limitations": list(_DATASET_LIMITATIONS["river_proximity"]),
        "error": None,
    }
    try:
        rows = db.execute(
            query,
            {
                "boundary": json.dumps(mapping(boundary_utm)),
                "buffer_m": RIVER_SEARCH_BUFFER_METRES,
            },
        ).mappings().all()
        features = []
        for row in rows:
            try:
                geometry = shape(json.loads(row["geom"]))
                if not geometry.is_empty:
                    features.append(geometry)
            except Exception:
                continue
        info["available"] = True
        info["river_feature_count_in_buffer"] = len(features)
        return features, info
    except Exception as exc:
        try:
            db.rollback()
        except Exception:
            pass
        info["error"] = (
            "River proximity query failed "
            f"({exc.__class__.__name__})."
        )
        return [], info


def _river_distances_for_grid(
    grid: dict,
    river_geometries: list[Any],
    river_info: dict,
) -> tuple[np.ndarray, np.ndarray]:
    rows = grid["rows"]
    cols = grid["cols"]
    allowed = grid["allowed"]
    distances = np.full((rows, cols), np.nan, dtype="float64")
    valid = np.zeros((rows, cols), dtype=bool)

    if not river_info["available"]:
        return distances, valid

    if not river_geometries:
        # The PostGIS query succeeded, but no mapped river feature is within
        # the documented search buffer. This is a distance result, not missing
        # raster data.
        distances[allowed] = RIVER_SEARCH_BUFFER_METRES
        valid[allowed] = True
        return distances, valid

    tree = shapely.STRtree(river_geometries)
    row_indices, col_indices = np.nonzero(allowed)
    for row, col in zip(row_indices.tolist(), col_indices.tolist()):
        point = Point(float(grid["xx"][row, col]), float(grid["yy"][row, col]))
        try:
            nearest_index = tree.nearest(point)
            if isinstance(nearest_index, np.ndarray):
                nearest_index = int(nearest_index.ravel()[0])
            else:
                nearest_index = int(nearest_index)
            distance = float(point.distance(river_geometries[nearest_index]))
        except Exception:
            distance = RIVER_SEARCH_BUFFER_METRES
        distances[row, col] = distance
        valid[row, col] = True
    return distances, valid


def _penalty_array(
    layer_name: str,
    values: np.ndarray,
    valid: np.ndarray,
    allowed: np.ndarray,
    slope_threshold_degrees: float,
    river_distances: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Return (penalty array, missing mask) for allowed cells.

    Missing or NoData allowed cells receive MISSING_DATA_PENALTY, never zero.
    """
    rows, cols = values.shape
    penalty = np.zeros((rows, cols), dtype="float64")
    missing = np.zeros((rows, cols), dtype=bool)
    missing_allowed = allowed & ~valid
    penalty[missing_allowed] = MISSING_DATA_PENALTY
    missing[missing_allowed] = True

    valid_allowed = allowed & valid
    if not valid_allowed.any():
        return penalty, missing

    if layer_name == "tree_cover":
        penalty[valid_allowed] = np.where(
            np.isclose(values[valid_allowed], 1.0), 1.0, 0.0
        )
    elif layer_name == "steep_slope":
        ramp = max(1.0, SLOPE_PENALTY_RAMP_DEGREES)
        excess = np.maximum(values[valid_allowed] - slope_threshold_degrees, 0.0)
        penalty[valid_allowed] = np.clip(excess / ramp, 0.0, 1.0)
    elif layer_name == "negative_ndvi_change":
        below_threshold = values[valid_allowed] < -NEAR_ZERO_THRESHOLD
        span = max(
            1e-9,
            NDVI_NEGATIVE_PENALTY_FULL_SCALE - NEAR_ZERO_THRESHOLD,
        )
        scaled = np.clip(
            (-values[valid_allowed] - NEAR_ZERO_THRESHOLD) / span,
            0.0,
            1.0,
        )
        penalty[valid_allowed] = np.where(below_threshold, scaled, 0.0)
    elif layer_name == "river_proximity":
        if river_distances is not None:
            valid_distances = river_distances[valid_allowed]
            river_penalty = np.zeros_like(valid_distances, dtype="float64")
            # Apply the widest band first so closer, stronger bands overwrite
            # it. Otherwise the 50 m band would replace the 15 m and 30 m
            # penalties.
            for band_distance, band_penalty in reversed(
                RIVER_PROXIMITY_BANDS_METRES
            ):
                river_penalty = np.where(
                    valid_distances <= band_distance,
                    band_penalty,
                    river_penalty,
                )
            penalty[valid_allowed] = river_penalty
    return penalty, missing


def _build_neighbors(grid: dict, boundary_utm: Any) -> list[list[tuple[int, float]]]:
    rows = grid["rows"]
    cols = grid["cols"]
    allowed = grid["allowed"]
    node_count = grid["node_count"]
    neighbors: list[list[tuple[int, float]]] = [[] for _ in range(node_count)]
    boundary_tolerant = boundary_utm.buffer(BOUNDARY_TOLERANCE_METRES)
    shapely.prepare(boundary_tolerant)
    cell_size = grid["cell_size"]

    # Fixed order gives deterministic tie-breaking.
    directions = (
        (0, 1, cell_size),
        (0, -1, cell_size),
        (-1, 0, cell_size),
        (1, 0, cell_size),
        (-1, 1, cell_size * math.sqrt(2.0)),
        (-1, -1, cell_size * math.sqrt(2.0)),
        (1, 1, cell_size * math.sqrt(2.0)),
        (1, -1, cell_size * math.sqrt(2.0)),
    )

    for row in range(rows):
        for col in range(cols):
            if not allowed[row, col]:
                continue
            node = row * cols + col
            source_x = float(grid["xx"][row, col])
            source_y = float(grid["yy"][row, col])
            for delta_row, delta_col, edge_length in directions:
                next_row = row + delta_row
                next_col = col + delta_col
                if next_row < 0 or next_row >= rows or next_col < 0 or next_col >= cols:
                    continue
                if not allowed[next_row, next_col]:
                    continue
                next_x = float(grid["xx"][next_row, next_col])
                next_y = float(grid["yy"][next_row, next_col])
                # Validate the whole edge inside the buffered boundary. This
                # prevents diagonal or orthogonal edges from cutting across a
                # concave boundary corner.
                edge = LineString(
                    [(source_x, source_y), (next_x, next_y)]
                )
                if not shapely.covers(boundary_tolerant, edge):
                    continue
                neighbors[node].append(
                    (next_row * cols + next_col, edge_length)
                )
    return neighbors


def _snap_endpoint(
    endpoint_utm: tuple[float, float],
    boundary_utm: Any,
    grid: dict,
) -> tuple[int, int]:
    boundary_tolerant = boundary_utm.buffer(BOUNDARY_TOLERANCE_METRES)
    shapely.prepare(boundary_tolerant)
    allowed = grid["allowed"]
    rows, cols = grid["rows"], grid["cols"]
    allowed_rows, allowed_cols = np.nonzero(allowed)
    if allowed_rows.size == 0:
        raise RouteRedesignValidationError(
            "No allowed grid cells exist inside the project boundary."
        )

    endpoint_point = Point(endpoint_utm[0], endpoint_utm[1])
    cell_points = zip(
        allowed_rows.tolist(),
        allowed_cols.tolist(),
    )
    candidates = []
    for row, col in cell_points:
        center = (float(grid["xx"][row, col]), float(grid["yy"][row, col]))
        distance = endpoint_point.distance(Point(center))
        candidates.append((distance, row, col, center))
    candidates.sort(key=lambda item: (item[0], item[1], item[2]))

    max_distance = max(grid["cell_size"] * 6.0, 60.0)
    for distance, row, col, center in candidates:
        if distance > max_distance:
            break
        connector = LineString([endpoint_utm, center])
        if shapely.covers(boundary_tolerant, connector):
            return row, col
    raise RouteRedesignValidationError(
        "Could not connect the original route endpoint to an in-boundary "
        "grid cell without leaving the saved development boundary."
    )


def _line_grid_cells(
    line_utm: Any,
    grid: dict,
) -> set[int]:
    rows, cols = grid["rows"], grid["cols"]
    cell_size = grid["cell_size"]
    minx = grid["minx"]
    maxy = grid["maxy"]
    allowed = grid["allowed"]
    cells: set[int] = set()

    geometries = (
        [line_utm]
        if line_utm.geom_type == "LineString"
        else list(getattr(line_utm, "geoms", []))
    )
    for part in geometries:
        if part.is_empty or part.length <= 0:
            continue
        step = max(1.0, cell_size / 2.0)
        count = max(2, int(math.ceil(part.length / step)) + 1)
        for index in range(count):
            distance = min(part.length, index * step)
            point = part.interpolate(distance)
            col = int(math.floor((point.x - minx) / cell_size))
            row = int(math.floor((maxy - point.y) / cell_size))
            if 0 <= row < rows and 0 <= col < cols and allowed[row, col]:
                cells.add(row * cols + col)
    return cells


def _path_to_cell_set(path: list[int]) -> set[int]:
    return set(int(node) for node in path)


def _grid_path_to_route(
    path_nodes: list[int],
    grid: dict,
    boundary_utm: Any,
    original_start_utm: tuple[float, float],
    original_end_utm: tuple[float, float],
    original_start_lonlat: tuple[float, float],
    original_end_lonlat: tuple[float, float],
) -> tuple[dict, Any, dict]:
    if not path_nodes:
        raise ValueError("A* returned an empty path.")

    cols = grid["cols"]
    centers = []
    for node in path_nodes:
        row = node // cols
        col = node % cols
        centers.append(
            (float(grid["xx"][row, col]), float(grid["yy"][row, col]))
        )

    coordinates_utm: list[tuple[float, float]] = [original_start_utm]
    for point in centers:
        if point != coordinates_utm[-1]:
            coordinates_utm.append(point)
    if original_end_utm != coordinates_utm[-1]:
        coordinates_utm.append(original_end_utm)

    if len(coordinates_utm) < 2:
        raise ValueError("Generated path has fewer than two coordinates.")

    raw_line = LineString(coordinates_utm)
    boundary_tolerant = boundary_utm.buffer(BOUNDARY_TOLERANCE_METRES)
    simplification_applied = False
    simplification_tolerance = grid["cell_size"] * SIMPLIFY_TOLERANCE_FRACTION
    line_utm = raw_line

    if raw_line.length > 0:
        simplified = raw_line.simplify(
            simplification_tolerance,
            preserve_topology=True,
        )
        if (
            not simplified.is_empty
            and simplified.geom_type == "LineString"
            and boundary_tolerant.covers(simplified)
        ):
            simplified_coords = list(simplified.coords)
            simplified_coords[0] = original_start_utm
            simplified_coords[-1] = original_end_utm
            candidate = LineString(simplified_coords)
            if (
                not candidate.is_empty
                and candidate.is_valid
                and boundary_tolerant.covers(candidate)
            ):
                line_utm = candidate
                simplification_applied = True

    if not boundary_tolerant.covers(line_utm):
        raise ValueError(
            "Generated route is not contained inside the saved development boundary."
        )
    if line_utm.is_empty or not line_utm.is_valid or line_utm.length <= 0:
        raise ValueError("Generated route geometry is invalid or empty.")

    # Preserve exact original endpoints in the final WGS84 GeoJSON. Interior
    # coordinates are transformed back to WGS84.
    to_wgs84 = Transformer.from_crs(GRID_CRS, SOURCE_CRS, always_xy=True)
    interior_utm = list(line_utm.coords)[1:-1]
    interior_lonlat = []
    for x, y in interior_utm:
        lon, lat = to_wgs84.transform(x, y)
        interior_lonlat.append([round(float(lon), 8), round(float(lat), 8)])

    # Remove duplicate consecutive interior points.
    cleaned_interior = []
    for point in interior_lonlat:
        if not cleaned_interior or point != cleaned_interior[-1]:
            cleaned_interior.append(point)

    coordinates_lonlat = [
        [float(original_start_lonlat[0]), float(original_start_lonlat[1])],
        *cleaned_interior,
        [float(original_end_lonlat[0]), float(original_end_lonlat[1])],
    ]
    # If the generated route is a straight line, remove an interior duplicate
    # of either endpoint.
    deduped = [coordinates_lonlat[0]]
    for point in coordinates_lonlat[1:]:
        if point != deduped[-1]:
            deduped.append(point)
    if deduped[-1] != coordinates_lonlat[-1]:
        deduped.append(coordinates_lonlat[-1])

    if len(deduped) < 2:
        raise RouteRedesignValidationError(
            "Generated route has fewer than two distinct coordinates."
        )

    route_geojson = {
        "type": "LineString",
        "coordinates": deduped,
    }
    route_geometry_wgs84 = shape(route_geojson)

    # Final WGS84 endpoint and geometry checks.
    if route_geometry_wgs84.geom_type != "LineString":
        raise ValueError("Generated route is not a LineString.")
    if route_geometry_wgs84.is_empty or not route_geometry_wgs84.is_valid:
        raise ValueError("Generated route is empty or invalid after CRS conversion.")

    start_after = route_geojson["coordinates"][0]
    end_after = route_geojson["coordinates"][-1]
    endpoints_preserved = (
        float(start_after[0]) == float(original_start_lonlat[0])
        and float(start_after[1]) == float(original_start_lonlat[1])
        and float(end_after[0]) == float(original_end_lonlat[0])
        and float(end_after[1]) == float(original_end_lonlat[1])
    )
    if not endpoints_preserved:
        raise ValueError("Generated route did not preserve the exact original endpoints.")

    metadata = {
        "simplification_applied": simplification_applied,
        "simplification_tolerance_metres": round(simplification_tolerance, 2),
        "containment_validated_after_simplification": True,
        "boundary_tolerance_metres": BOUNDARY_TOLERANCE_METRES,
        "endpoint_preservation": {
            "exact_original_start_preserved": True,
            "exact_original_end_preserved": True,
            "start_lonlat": [float(original_start_lonlat[0]), float(original_start_lonlat[1])],
            "end_lonlat": [float(original_end_lonlat[0]), float(original_end_lonlat[1])],
        },
        "grid_cell_count": len(path_nodes),
    }
    return route_geojson, line_utm, metadata


def _astar(
    grid: dict,
    neighbors: list[list[tuple[int, float]]],
    start_node: int,
    end_node: int,
    cell_penalty: np.ndarray,
    diversity_penalty: np.ndarray,
) -> tuple[list[int] | None, float | None]:
    node_count = grid["node_count"]
    cols = grid["cols"]
    flat_penalty = (cell_penalty + diversity_penalty).reshape(-1)

    def center_of(node: int) -> tuple[float, float]:
        row = node // cols
        col = node % cols
        return float(grid["xx"][row, col]), float(grid["yy"][row, col])

    end_x, end_y = center_of(end_node)

    def heuristic(node: int) -> float:
        row = node // cols
        col = node % cols
        x = float(grid["xx"][row, col])
        y = float(grid["yy"][row, col])
        return math.hypot(x - end_x, y - end_y)

    g_score = np.full(node_count, math.inf, dtype="float64")
    came_from = np.full(node_count, -1, dtype="int64")
    g_score[start_node] = 0.0
    heap: list[tuple[float, float, int]] = [
        (heuristic(start_node), 0.0, start_node)
    ]
    closed = np.zeros(node_count, dtype=bool)

    while heap:
        _, current_g, current = heapq.heappop(heap)
        if closed[current]:
            continue
        closed[current] = True
        if current == end_node:
            break
        if current_g > g_score[current] + 1e-12:
            continue

        for neighbor, edge_length in neighbors[current]:
            if closed[neighbor]:
                continue
            # Symmetric average penalty keeps the search deterministic and
            # avoids favouring an edge only because of its destination cell.
            multiplier = 1.0 + 0.5 * (
                float(flat_penalty[current]) + float(flat_penalty[neighbor])
            )
            tentative_g = current_g + edge_length * multiplier
            if tentative_g + 1e-12 < g_score[neighbor]:
                g_score[neighbor] = tentative_g
                came_from[neighbor] = current
                heapq.heappush(
                    heap,
                    (tentative_g + heuristic(neighbor), tentative_g, neighbor),
                )

    if not np.isfinite(g_score[end_node]):
        return None, None

    path = []
    node = end_node
    while node != -1:
        path.append(int(node))
        if node == start_node:
            break
        node = int(came_from[node])
    if not path or path[-1] != start_node:
        return None, None
    path.reverse()
    return path, float(g_score[end_node])


def _add_diversity_penalty(
    diversity: np.ndarray,
    path_cells: set[int],
    grid: dict,
    radius_metres: float,
    amount: float,
) -> None:
    if not path_cells:
        return
    rows, cols = grid["rows"], grid["cols"]
    cell_size = grid["cell_size"]
    radius_cells = max(1, int(math.ceil(radius_metres / cell_size)))
    for node in path_cells:
        row = node // cols
        col = node % cols
        row_start = max(0, row - radius_cells)
        row_end = min(rows - 1, row + radius_cells)
        col_start = max(0, col - radius_cells)
        col_end = min(cols - 1, col + radius_cells)
        for other_row in range(row_start, row_end + 1):
            for other_col in range(col_start, col_end + 1):
                if (
                    (other_row - row) ** 2 + (other_col - col) ** 2
                    <= radius_cells ** 2
                ):
                    diversity[other_row, other_col] = min(
                        DIVERSITY_PENALTY_CAP,
                        diversity[other_row, other_col] + amount,
                    )


def _paths_are_near_duplicates(
    cells_a: set[int],
    cells_b: set[int],
) -> tuple[bool, float, float]:
    if not cells_a or not cells_b:
        return False, 0.0, 0.0
    shared = len(cells_a & cells_b)
    union = len(cells_a | cells_b)
    jaccard = shared / union if union else 0.0
    overlap = shared / min(len(cells_a), len(cells_b))
    near_duplicate = (
        jaccard >= NEAR_DUPLICATE_JACCARD_THRESHOLD
        or overlap >= NEAR_DUPLICATE_OVERLAP_THRESHOLD
    )
    return near_duplicate, jaccard, overlap


def _river_exposure_score(distance_metres: float | None) -> float | None:
    if distance_metres is None:
        return None
    for max_distance, score in RIVER_EXPOSURE_BANDS:
        if distance_metres <= max_distance:
            return float(score)
    return 0.0


def _analyze_route_ndvi_change(route_geometry) -> dict:
    """
    Route-level NDVI-change sampling using the existing 10 m raster and the
    same pixel-overlap measurement style as the existing route raster
    analysis. This function does not change or replace the boundary-level
    NDVI API.
    """
    route_length = get_line_length_metres(route_geometry, SOURCE_CRS)
    limitations = list(_DATASET_LIMITATIONS["negative_ndvi_change"])

    if not NDVI_CHANGE_FILE.exists():
        return {
            "available": False,
            "error": f"NDVI change raster not found: {NDVI_CHANGE_FILE.name}",
            "route_length_metres": round(route_length, 2),
            "valid_route_length_metres": 0.0,
            "negative_change_length_metres": None,
            "negative_change_overlap_percentage_of_total_route": None,
            "negative_change_overlap_percentage_of_valid_route": None,
            "mean_ndvi_change_along_route": None,
            "data_coverage_percentage": 0.0,
            "valid_pixels": 0,
            "negative_change_pixels": 0,
            "raster_resolution": None,
            "raster_crs": None,
            "source_file": NDVI_CHANGE_FILE.name,
            "limitations": limitations,
        }

    with rasterio.open(NDVI_CHANGE_FILE) as src:
        if src.crs is None:
            raise ValueError("NDVI change raster has no coordinate reference system.")

        route_in_raster_crs = project_geometry(
            route_geometry, SOURCE_CRS, src.crs
        )
        window = get_line_raster_window(src, route_in_raster_crs)

        base = {
            "available": True,
            "route_length_metres": round(route_length, 2),
            "raster_resolution": [
                round(abs(float(src.res[0])), 4),
                round(abs(float(src.res[1])), 4),
            ],
            "raster_crs": str(src.crs),
            "source_file": NDVI_CHANGE_FILE.name,
            "nodata": src.nodata,
            "negative_change_threshold": -NEAR_ZERO_THRESHOLD,
            "observation_dates": {
                "earlier": EARLIER_OBSERVATION_DATE,
                "later": LATER_OBSERVATION_DATE,
            },
            "limitations": limitations,
        }

        if window is None:
            return {
                **base,
                "valid_route_length_metres": 0.0,
                "negative_change_length_metres": None,
                "negative_change_overlap_percentage_of_total_route": None,
                "negative_change_overlap_percentage_of_valid_route": None,
                "mean_ndvi_change_along_route": None,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "negative_change_pixels": 0,
                "warning": (
                    "The route does not overlap the NDVI change raster extent."
                ),
            }

        data = src.read(1, window=window, masked=False)
        transform = src.window_transform(window)
        values = np.asarray(data)
        nodata = src.nodata

        valid_length = 0.0
        negative_length = 0.0
        weighted_sum = 0.0
        valid_pixels = 0
        negative_pixels = 0

        for row in range(values.shape[0]):
            for col in range(values.shape[1]):
                value = float(values[row, col])
                if not math.isfinite(value):
                    continue
                if nodata is not None and value == nodata:
                    continue

                pixel = get_pixel_polygon(transform, row, col)
                if not pixel.intersects(route_in_raster_crs):
                    continue
                intersection = route_in_raster_crs.intersection(pixel)
                if intersection.is_empty:
                    continue

                overlap_length = get_line_length_metres(intersection, src.crs)
                if overlap_length <= 0:
                    continue

                valid_length += overlap_length
                weighted_sum += value * overlap_length
                valid_pixels += 1
                if value < -NEAR_ZERO_THRESHOLD:
                    negative_length += overlap_length
                    negative_pixels += 1

        coverage = (
            valid_length / route_length * 100.0 if route_length > 0 else 0.0
        )
        has_valid_coverage = valid_length > 0
        mean_change = weighted_sum / valid_length if has_valid_coverage else None
        negative_percentage_total = (
            negative_length / route_length * 100.0
            if has_valid_coverage and route_length > 0
            else None
        )
        negative_percentage_valid = (
            negative_length / valid_length * 100.0
            if has_valid_coverage
            else None
        )

        return {
            **base,
            "valid_route_length_metres": round(valid_length, 2),
            "negative_change_length_metres": (
                round(negative_length, 2) if has_valid_coverage else None
            ),
            "negative_change_overlap_percentage_of_total_route": (
                round(negative_percentage_total, 2)
                if negative_percentage_total is not None
                else None
            ),
            "negative_change_overlap_percentage_of_valid_route": (
                round(negative_percentage_valid, 2)
                if negative_percentage_valid is not None
                else None
            ),
            "mean_ndvi_change_along_route": (
                round(mean_change, 6) if mean_change is not None else None
            ),
            "data_coverage_percentage": round(coverage, 2),
            "valid_pixels": valid_pixels,
            "negative_change_pixels": negative_pixels,
        }


def _normalise_route_raster_metrics(
    raw: dict | None,
    *,
    layer_name: str,
    slope_threshold_degrees: float | None = None,
) -> dict:
    if raw is None:
        return {
            "available": False,
            "overlap_percentage_of_total_route": None,
            "overlap_percentage_of_valid_route": None,
            "overlap_length_metres": None,
            "data_coverage_percentage": 0.0,
            "valid_length_metres": None,
            "raster_resolution": None,
            "raster_crs": None,
            "source_file": None,
            "limitations": list(_DATASET_LIMITATIONS.get(layer_name, [])),
        }

    coverage = _finite_float(raw.get("data_coverage_percentage"))
    coverage = coverage if coverage is not None else 0.0
    has_valid = coverage > 0
    overlap_length = _finite_float(raw.get("feature_overlap_length_metres"))
    pct_valid = _finite_float(
        raw.get("feature_overlap_percentage_of_valid_route")
    )
    pct_total = _finite_float(
        raw.get("feature_overlap_percentage_of_total_route")
    )
    overlap_pct = pct_valid if pct_valid is not None else pct_total
    if not has_valid:
        overlap_pct = None
        overlap_length = None
    elif overlap_pct is None and overlap_length is not None:
        total_length = _finite_float(raw.get("route_length_metres"))
        if total_length and total_length > 0:
            overlap_pct = overlap_length / total_length * 100.0

    result = {
        "available": True,
        "overlap_percentage_of_total_route": (
            round(pct_total, 2) if has_valid and pct_total is not None else None
        ),
        "overlap_percentage_of_valid_route": (
            round(overlap_pct, 2) if overlap_pct is not None else None
        ),
        "overlap_length_metres": (
            round(overlap_length, 2) if overlap_length is not None else None
        ),
        "data_coverage_percentage": round(coverage, 2),
        "valid_length_metres": _round_or_none(raw.get("valid_route_length_metres")),
        "raster_resolution": raw.get("raster_resolution"),
        "raster_crs": raw.get("raster_crs"),
        "source_file": raw.get("source_file"),
        "limitations": list(_DATASET_LIMITATIONS.get(layer_name, [])),
    }
    if slope_threshold_degrees is not None:
        result["slope_threshold_degrees"] = slope_threshold_degrees
    if raw.get("warning"):
        result["warning"] = raw.get("warning")
    return result


def _evaluate_route(
    db: Session,
    route_geojson: dict,
    *,
    route_name: str,
    role: str,
    slope_threshold_degrees: float,
    dataset_metadata: dict,
    route_id: Any = None,
    profile: dict | None = None,
) -> dict:
    """
    Evaluate one route (original or generated) using the same methodology.
    """
    route_geometry = shape(route_geojson)
    limitations: list[str] = []

    # Existing route analysis is used unchanged for tree cover and steep slope.
    environmental_error = None
    env_result = None
    try:
        env_result = analyze_route_environment(
            route_geojson, slope_threshold_degrees
        )
        tree_raw = env_result.get("tree_cover")
        steep_raw = env_result.get("steep_slope")
        route_length = _finite_float(env_result.get("route_length_metres"))
        limitations.extend(env_result.get("limitations") or [])
    except FileNotFoundError:
        environmental_error = "A required environmental raster was not found."
        limitations.append(environmental_error)
        route_length = round(
            get_line_length_metres(route_geometry, SOURCE_CRS), 2
        )
        tree_raw = None
        steep_raw = None
        for layer_name, raster_file, feature_type in (
            ("tree_cover", TREE_COVER_FILE, "tree_cover"),
            ("steep_slope", SLOPE_FILE, "steep_slope"),
        ):
            try:
                raw = analyze_route_raster(
                    route_geometry,
                    raster_file,
                    feature_type,
                    slope_threshold_degrees,
                )
                if layer_name == "tree_cover":
                    tree_raw = raw
                else:
                    steep_raw = raw
            except FileNotFoundError:
                limitations.append(f"{layer_name} raster was not found.")
            except Exception as layer_exc:
                limitations.append(
                    f"{layer_name} route analysis failed "
                    f"({layer_exc.__class__.__name__})."
                )

    tree_metrics = _normalise_route_raster_metrics(
        tree_raw, layer_name="tree_cover"
    )
    steep_metrics = _normalise_route_raster_metrics(
        steep_raw,
        layer_name="steep_slope",
        slope_threshold_degrees=slope_threshold_degrees,
    )

    # Existing PostGIS route water proximity analysis.
    water_raw = None
    water_error = None
    try:
        from app.routers.analysis import analyze_route_water_proximity

        water_raw = analyze_route_water_proximity(db, route_geojson)
        limitations.extend(water_raw.get("limitations") or [])
    except Exception as exc:
        water_error = (
            "Water proximity analysis failed "
            f"({exc.__class__.__name__})."
        )
        limitations.append(f"Water proximity analysis unavailable: {water_error}")
        try:
            db.rollback()
        except Exception:
            pass

    # Route-level NDVI-change sampling.
    try:
        ndvi_raw = _analyze_route_ndvi_change(route_geometry)
        limitations.extend(ndvi_raw.get("limitations") or [])
    except Exception as exc:
        ndvi_raw = {
            "available": False,
            "error": (
                "Route NDVI change analysis failed "
                f"({exc.__class__.__name__})."
            ),
            "route_length_metres": route_length,
            "valid_route_length_metres": 0.0,
            "negative_change_length_metres": None,
            "negative_change_overlap_percentage_of_total_route": None,
            "negative_change_overlap_percentage_of_valid_route": None,
            "mean_ndvi_change_along_route": None,
            "data_coverage_percentage": 0.0,
            "limitations": list(_DATASET_LIMITATIONS["negative_ndvi_change"]),
        }
        limitations.append(
            f"Route NDVI change analysis unavailable: {ndvi_raw['error']}"
        )

    water_available = water_raw is not None
    river_distance = (
        _finite_float(water_raw.get("nearest_river_distance_metres"))
        if water_available
        else None
    )
    river_intersections = (
        _count_or_none(water_raw.get("intersecting_river_features"))
        if water_available
        else None
    )

    ndvi_coverage = _finite_float(ndvi_raw.get("data_coverage_percentage"))
    ndvi_coverage = ndvi_coverage if ndvi_coverage is not None else 0.0
    ndvi_has_valid = ndvi_raw.get("available") and ndvi_coverage > 0
    ndvi_negative_pct = (
        _finite_float(
            ndvi_raw.get("negative_change_overlap_percentage_of_valid_route")
        )
        if ndvi_has_valid
        else None
    )
    if ndvi_negative_pct is None and ndvi_has_valid:
        ndvi_negative_pct = _finite_float(
            ndvi_raw.get("negative_change_overlap_percentage_of_total_route")
        )

    ndvi_limitations = _dedupe_strings(
        list(limitations)
        + (list(ndvi_raw.get("limitations") or []) if isinstance(ndvi_raw, dict) else [])
    )

    per_layer_coverage = {
        "tree_cover_percent": tree_metrics["data_coverage_percentage"],
        "steep_slope_percent": steep_metrics["data_coverage_percentage"],
        "negative_ndvi_change_percent": round(ndvi_coverage, 2),
        "water_proximity_available": water_available,
    }

    tree_overlap_pct = tree_metrics["overlap_percentage_of_valid_route"]
    steep_overlap_pct = steep_metrics["overlap_percentage_of_valid_route"]
    river_score = _river_exposure_score(river_distance) if water_available else None

    components = {
        "tree_cover_overlap_percent_of_valid_route": tree_overlap_pct,
        "steep_slope_overlap_percent_of_valid_route": steep_overlap_pct,
        "negative_ndvi_overlap_percent_of_valid_route": (
            round(ndvi_negative_pct, 2) if ndvi_negative_pct is not None else None
        ),
        "heuristic_river_proximity_exposure_score": river_score,
    }

    coverage_values = [
        tree_metrics["data_coverage_percentage"],
        steep_metrics["data_coverage_percentage"],
        round(ndvi_coverage, 2),
    ]
    water_ok = water_available
    coverage_reasons = []
    for label, value in (
        ("Tree-cover coverage", tree_metrics["data_coverage_percentage"]),
        ("Steep-slope coverage", steep_metrics["data_coverage_percentage"]),
        ("NDVI-change coverage", round(ndvi_coverage, 2)),
    ):
        if value is None or value < MIN_SCREENING_COVERAGE_PERCENT:
            coverage_reasons.append(
                f"{label} is {value if value is not None else 'unavailable'}% "
                f"(minimum {MIN_SCREENING_COVERAGE_PERCENT}%)."
            )
    if not water_ok:
        coverage_reasons.append("Water proximity data is unavailable.")
    for component_name, component_value in components.items():
        if component_value is None:
            coverage_reasons.append(
                f"{component_name} could not be calculated from valid data."
            )

    coverage_adequate = not coverage_reasons
    if coverage_adequate:
        screening_index = (
            SCREENING_INDEX_WEIGHTS["tree_cover"] * components["tree_cover_overlap_percent_of_valid_route"]
            + SCREENING_INDEX_WEIGHTS["steep_slope"] * components["steep_slope_overlap_percent_of_valid_route"]
            + SCREENING_INDEX_WEIGHTS["negative_ndvi_change"] * components["negative_ndvi_overlap_percent_of_valid_route"]
            + SCREENING_INDEX_WEIGHTS["river_proximity"] * components["heuristic_river_proximity_exposure_score"]
        )
        screening_index = round(float(screening_index), 2)
    else:
        screening_index = None

    return {
        "route_id": route_id,
        "route_name": route_name,
        "role": role,
        "profile": profile,
        "route_geometry": route_geojson,
        "route_length_metres": _round_or_none(route_length),
        "tree_cover_overlap_percentage": (
            round(tree_overlap_pct, 2) if tree_overlap_pct is not None else None
        ),
        "tree_cover_overlap_percentage_of_total_route": tree_metrics[
            "overlap_percentage_of_total_route"
        ],
        "tree_cover_overlap_length_metres": tree_metrics["overlap_length_metres"],
        "tree_cover_valid_length_metres": tree_metrics["valid_length_metres"],
        "tree_cover_data_coverage_percentage": tree_metrics[
            "data_coverage_percentage"
        ],
        "steep_slope_overlap_percentage": (
            round(steep_overlap_pct, 2) if steep_overlap_pct is not None else None
        ),
        "steep_slope_overlap_percentage_of_total_route": steep_metrics[
            "overlap_percentage_of_total_route"
        ],
        "steep_slope_overlap_length_metres": steep_metrics[
            "overlap_length_metres"
        ],
        "steep_slope_valid_length_metres": steep_metrics["valid_length_metres"],
        "steep_slope_data_coverage_percentage": steep_metrics[
            "data_coverage_percentage"
        ],
        "slope_threshold_degrees": slope_threshold_degrees,
        "nearest_mapped_river_distance_metres": (
            round(river_distance, 2) if river_distance is not None else None
        ),
        "mapped_river_intersection_count": river_intersections,
        "mapped_river_length_inside_route_metres": (
            _round_or_none(water_raw.get("total_river_length_inside_route_metres"))
            if water_available
            else None
        ),
        "nearest_mapped_river_id": (
            water_raw.get("nearest_river_id") if water_available else None
        ),
        "negative_ndvi_change_overlap_percentage": (
            round(ndvi_negative_pct, 2) if ndvi_negative_pct is not None else None
        ),
        "negative_ndvi_change_overlap_percentage_of_total_route": (
            ndvi_raw.get("negative_change_overlap_percentage_of_total_route")
            if ndvi_has_valid
            else None
        ),
        "negative_ndvi_change_overlap_length_metres": (
            _round_or_none(ndvi_raw.get("negative_change_length_metres"))
            if ndvi_has_valid
            else None
        ),
        "mean_ndvi_change_along_route": (
            _round_or_none(ndvi_raw.get("mean_ndvi_change_along_route"), 6)
            if ndvi_has_valid
            else None
        ),
        "ndvi_change_valid_length_metres": (
            _round_or_none(ndvi_raw.get("valid_route_length_metres"))
            if ndvi_has_valid
            else None
        ),
        "ndvi_change_data_coverage_percentage": round(ndvi_coverage, 2),
        "per_layer_data_coverage": per_layer_coverage,
        "dataset_resolution": dataset_metadata,
        "screening_index": screening_index,
        "screening_index_components": components,
        "screening_coverage_adequate": coverage_adequate,
        "screening_coverage_issues": coverage_reasons,
        "water_proximity_available": water_available,
        "water_proximity_error": water_error,
        "environmental_analysis_error": environmental_error,
        "limitations": _dedupe_strings(ndvi_limitations),
        "details": {
            "tree_cover": tree_metrics,
            "steep_slope": steep_metrics,
            "negative_ndvi_change": {
                **ndvi_raw,
                "negative_change_overlap_percentage_of_valid_route": (
                    round(ndvi_negative_pct, 2)
                    if ndvi_negative_pct is not None
                    else None
                ),
                "mean_ndvi_change_along_route": (
                    _round_or_none(ndvi_raw.get("mean_ndvi_change_along_route"), 6)
                    if ndvi_has_valid
                    else None
                ),
                "data_coverage_percentage": round(ndvi_coverage, 2),
            },
            "water_proximity": water_raw if water_available else None,
            "environmental_analysis": env_result if environmental_error is None else None,
        },
    }


def _build_ranking(evaluated_routes: list[dict], original_length: float | None) -> dict:
    ranking = {
        "screening_index_definition": SCREENING_INDEX_DOCUMENTATION,
        "comparable_route_count": 0,
        "ranking_status": "not_evaluated",
        "winner": None,
        "tied_candidates": [],
        "lowest_screening_index_routes": [],
        "reason": None,
        "route_length_tradeoffs": [],
        "notes": [
            "The heuristic environmental screening index is a comparison aid, not a measured environmental risk score or a machine-learning prediction.",
            "Route length is reported separately and is not part of the screening index.",
            "A lower screening index does not mean that a route is safe, legally compliant or environmentally approved.",
        ],
    }

    if len(evaluated_routes) < 2:
        ranking["ranking_status"] = "no_alternatives"
        ranking["reason"] = (
            "Fewer than two valid routes were available for comparison, so no "
            "candidate was selected."
        )
        return ranking

    for route in evaluated_routes:
        if route.get("route_length_metres") is not None and original_length:
            difference = route["route_length_metres"] - original_length
            ranking["route_length_tradeoffs"].append(
                {
                    "route_name": route["route_name"],
                    "route_role": route["role"],
                    "route_length_metres": route["route_length_metres"],
                    "length_difference_from_original_metres": round(difference, 2),
                    "length_difference_from_original_percent": round(
                        difference / original_length * 100.0, 2
                    ),
                }
            )

    invalid_routes = [
        route for route in evaluated_routes if route.get("screening_index") is None
    ]
    if invalid_routes:
        ranking["ranking_status"] = "insufficient_coverage"
        ranking["reason"] = "; ".join(
            f"{route['route_name']}: "
            + (" ".join(route.get("screening_coverage_issues") or []) or "insufficient valid data")
            for route in invalid_routes
        )
        return ranking

    # Comparability check: coverage spread must be small enough that route
    # intervals are meaningfully comparable.
    layer_names = (
        ("tree_cover_percent", "tree-cover"),
        ("steep_slope_percent", "steep-slope"),
        ("negative_ndvi_change_percent", "NDVI-change"),
    )
    spread_issues = []
    for key, label in layer_names:
        values = [
            route["per_layer_data_coverage"].get(key)
            for route in evaluated_routes
        ]
        if any(value is None for value in values):
            spread_issues.append(f"{label} coverage is missing for at least one route.")
            continue
        spread = max(values) - min(values)
        if spread > MAX_COVERAGE_SPREAD_PERCENT:
            spread_issues.append(
                f"{label} coverage varies by {spread:.2f} percentage points "
                f"(maximum {MAX_COVERAGE_SPREAD_PERCENT})."
            )

    ranking["comparable_route_count"] = len(evaluated_routes)
    if spread_issues:
        ranking["ranking_status"] = "incomparable_coverage"
        ranking["reason"] = "; ".join(spread_issues)
        return ranking

    indices = [route["screening_index"] for route in evaluated_routes]
    minimum_index = min(indices)
    lowest_routes = [
        route
        for route in evaluated_routes
        if abs(route["screening_index"] - minimum_index) < 1e-9
    ]
    ranking["lowest_screening_index_routes"] = [
        {
            "route_name": route["route_name"],
            "route_role": route["role"],
            "screening_index": route["screening_index"],
        }
        for route in lowest_routes
    ]

    if len(lowest_routes) > 1:
        ranking["ranking_status"] = "tie"
        ranking["tied_candidates"] = [
            route["route_name"] for route in lowest_routes
        ]
        ranking["reason"] = (
            "Multiple routes share the lowest heuristic screening index; no "
            "single candidate was selected."
        )
        return ranking

    winner = lowest_routes[0]
    ranking["ranking_status"] = "winner_selected"
    ranking["winner"] = {
        "route_name": winner["route_name"],
        "route_role": winner["role"],
        "screening_index": winner["screening_index"],
        "route_length_metres": winner["route_length_metres"],
    }
    length_note = ""
    if winner.get("route_length_metres") is not None and original_length:
        difference = winner["route_length_metres"] - original_length
        percent = difference / original_length * 100.0
        length_note = (
            f" It is {abs(difference):.2f} m "
            f"({'longer' if difference >= 0 else 'shorter'} than the original, "
            f"{abs(percent):.2f}%)."
        )
    ranking["reason"] = (
        f"'{winner['route_name']}' has the lowest heuristic environmental "
        f"screening index ({winner['screening_index']:.2f}) among "
        f"{len(evaluated_routes)} routes with adequate, comparably covered data."
        f"{length_note} Lower screening cost does not mean the route is safe, "
        "legally compliant or environmentally approved."
    )
    return ranking


def generate_route_redesign(
    db: Session,
    project_id: int,
    route_id: int,
    *,
    grid_size_metres: float = GRID_SIZE_METRES,
    max_alternatives: int = 3,
    slope_threshold_degrees: float | None = None,
) -> dict:
    """
    Generate up to ``max_alternatives`` environmental-cost alternative routes
    from a saved route and evaluate the original and alternatives.

    This function is read-only. It does not save generated routes to the
    database.
    """
    started_at = time.perf_counter()
    if (
        isinstance(max_alternatives, bool)
        or not isinstance(max_alternatives, int)
        or max_alternatives < 0
        or max_alternatives > 3
    ):
        raise RouteRedesignValidationError(
            "max_alternatives must be an integer between 0 and 3."
        )
    if (
        isinstance(grid_size_metres, bool)
        or not isinstance(grid_size_metres, (int, float))
    ):
        raise RouteRedesignValidationError(
            "grid_size_metres must be a number between 5 and 100."
        )

    source = _load_source_data(db, project_id, route_id)
    boundary_wgs84 = source["boundary"]
    source_route_geometry = source["route_geometry"]
    source_route_geojson = source["route_geojson"]
    route_slope_threshold = (
        float(slope_threshold_degrees)
        if slope_threshold_degrees is not None
        else float(source["slope_threshold_degrees"] or 15.0)
    )
    if not 0.0 <= route_slope_threshold <= 90.0:
        raise RouteRedesignValidationError(
            "slope_threshold_degrees must be between 0 and 90."
        )

    boundary_utm = _transform_geometry(boundary_wgs84, SOURCE_CRS, GRID_CRS)
    if not boundary_utm.is_valid:
        boundary_utm = boundary_utm.buffer(0)
    source_route_utm = _transform_geometry(source_route_geometry, SOURCE_CRS, GRID_CRS)
    original_start_lonlat, original_end_lonlat = _route_endpoints_lonlat(
        source_route_geojson
    )
    original_start_utm = (
        float(source_route_utm.coords[0][0]) if source_route_utm.geom_type == "LineString" else None
    )
    original_end_utm = (
        float(source_route_utm.coords[-1][0]) if source_route_utm.geom_type == "LineString" else None
    )
    if source_route_utm.geom_type == "LineString":
        original_start_utm = tuple(map(float, source_route_utm.coords[0]))
        original_end_utm = tuple(map(float, source_route_utm.coords[-1]))
    else:
        parts = list(source_route_utm.geoms)
        original_start_utm = tuple(map(float, parts[0].coords[0]))
        original_end_utm = tuple(map(float, parts[-1].coords[-1]))

    centroid_wgs84 = boundary_wgs84.centroid
    centroid_lon = float(centroid_wgs84.x)
    centroid_lat = float(centroid_wgs84.y)

    dataset_metadata = {
        "tree_cover": _raster_metadata(
            TREE_COVER_FILE, "tree_cover", centroid_lon, centroid_lat
        ),
        "steep_slope": _raster_metadata(
            SLOPE_FILE, "steep_slope", centroid_lon, centroid_lat
        ),
        "negative_ndvi_change": _raster_metadata(
            NDVI_CHANGE_FILE,
            "negative_ndvi_change",
            centroid_lon,
            centroid_lat,
        ),
        "river_proximity": {
            "layer": "river_proximity",
            "source": "HydroRIVERS v1.0 via PostGIS water_rivers",
            "crs": GRID_CRS,
            "search_buffer_metres": RIVER_SEARCH_BUFFER_METRES,
            "limitations": list(_DATASET_LIMITATIONS["river_proximity"]),
        },
    }

    grid = _build_grid(boundary_utm, float(grid_size_metres))
    rows, cols = grid["rows"], grid["cols"]
    allowed = grid["allowed"]

    warnings: list[str] = []

    tree_values, tree_valid, tree_read_info = _read_raster_to_grid(
        TREE_COVER_FILE,
        boundary_utm,
        grid["transform"],
        rows,
        cols,
        "tree_cover",
    )
    slope_values, slope_valid, slope_read_info = _read_raster_to_grid(
        SLOPE_FILE,
        boundary_utm,
        grid["transform"],
        rows,
        cols,
        "steep_slope",
    )
    ndvi_values, ndvi_valid, ndvi_read_info = _read_raster_to_grid(
        NDVI_CHANGE_FILE,
        boundary_utm,
        grid["transform"],
        rows,
        cols,
        "negative_ndvi_change",
    )

    for layer_key, read_info in (
        ("tree_cover", tree_read_info),
        ("steep_slope", slope_read_info),
        ("negative_ndvi_change", ndvi_read_info),
    ):
        if not read_info.get("available"):
            warning = (
                f"{layer_key} raster unavailable: "
                f"{read_info.get('error') or 'unknown error'}. "
                "Missing cells use a neutral 0.5 penalty, not zero exposure."
            )
            warnings.append(warning)
            dataset_metadata[layer_key]["available"] = False
            dataset_metadata[layer_key]["error"] = read_info.get("error")

    river_geometries, river_read_info = _fetch_nearby_rivers(db, boundary_utm)
    if not river_read_info.get("available"):
        warnings.append(
            "Mapped river proximity query unavailable: "
            f"{river_read_info.get('error') or 'unknown error'}. "
            "River cost uses the neutral 0.5 penalty, not zero exposure."
        )
    dataset_metadata["river_proximity"].update(
        {
            "available": river_read_info.get("available", False),
            "river_feature_count_in_buffer": river_read_info.get(
                "river_feature_count_in_buffer", 0
            ),
            "error": river_read_info.get("error"),
        }
    )

    # Feature-specific validity checks.
    slope_valid &= (
        np.isfinite(slope_values) & (slope_values >= 0) & (slope_values <= 90)
    )
    ndvi_valid &= np.isfinite(ndvi_values)
    tree_valid &= np.isfinite(tree_values)
    river_distances, river_valid = _river_distances_for_grid(
        grid, river_geometries, river_read_info
    )

    # Missing masks are recorded so coverage is explicit.
    tree_penalty, tree_missing = _penalty_array(
        "tree_cover", tree_values, tree_valid, allowed, route_slope_threshold
    )
    slope_penalty, slope_missing = _penalty_array(
        "steep_slope",
        slope_values,
        slope_valid,
        allowed,
        route_slope_threshold,
    )
    ndvi_penalty, ndvi_missing = _penalty_array(
        "negative_ndvi_change",
        ndvi_values,
        ndvi_valid,
        allowed,
        route_slope_threshold,
    )
    river_penalty, river_missing = _penalty_array(
        "river_proximity",
        np.zeros_like(tree_values, dtype="float32"),
        river_valid & allowed,
        allowed,
        route_slope_threshold,
        river_distances=river_distances,
    )

    coverage_summary = {
        "boundary_grid_cell_count": grid["boundary_cell_count"],
        "tree_cover_valid_cells": int((allowed & tree_valid).sum()),
        "tree_cover_missing_cells": int(tree_missing.sum()),
        "tree_cover_coverage_percent": round(
            float((allowed & tree_valid).sum()) / grid["boundary_cell_count"] * 100.0,
            2,
        )
        if grid["boundary_cell_count"]
        else 0.0,
        "steep_slope_valid_cells": int((allowed & slope_valid).sum()),
        "steep_slope_missing_cells": int(slope_missing.sum()),
        "steep_slope_coverage_percent": round(
            float((allowed & slope_valid).sum()) / grid["boundary_cell_count"] * 100.0,
            2,
        )
        if grid["boundary_cell_count"]
        else 0.0,
        "ndvi_change_valid_cells": int((allowed & ndvi_valid).sum()),
        "ndvi_change_missing_cells": int(ndvi_missing.sum()),
        "ndvi_change_coverage_percent": round(
            float((allowed & ndvi_valid).sum()) / grid["boundary_cell_count"] * 100.0,
            2,
        )
        if grid["boundary_cell_count"]
        else 0.0,
        "river_proximity_available": bool(river_valid.any()),
        "river_proximity_missing_cells": int(river_missing.sum()),
        "missing_raster_handling": (
            "Missing or NoData cost cells use a neutral penalty of "
            f"{MISSING_DATA_PENALTY}; they are never treated as zero exposure."
        ),
    }

    # Snap endpoints and build graph.
    start_cell = _snap_endpoint(original_start_utm, boundary_utm, grid)
    end_cell = _snap_endpoint(original_end_utm, boundary_utm, grid)
    start_node = start_cell[0] * cols + start_cell[1]
    end_node = end_cell[0] * cols + end_cell[1]
    neighbors = _build_neighbors(grid, boundary_utm)

    original_grid_cells = _line_grid_cells(source_route_utm, grid)
    original_grid_cells.add(start_node)
    original_grid_cells.add(end_node)

    # A* alternative generation.
    generated_alternatives: list[dict] = []
    evaluated_cells_by_route: list[tuple[str, set[int]]] = [
        ("original", original_grid_cells)
    ]
    diversity_penalty = np.zeros((rows, cols), dtype="float64")

    if max_alternatives > 0:
        for profile in COST_PROFILES:
            if len(generated_alternatives) >= max_alternatives:
                break
            for attempt in range(2):
                weights = profile["weights"]
                weighted_cell_penalty = (
                    weights["tree_cover"] * tree_penalty
                    + weights["steep_slope"] * slope_penalty
                    + weights["negative_ndvi_change"] * ndvi_penalty
                    + weights["river_proximity"] * river_penalty
                )
                path_nodes, search_cost = _astar(
                    grid,
                    neighbors,
                    start_node,
                    end_node,
                    weighted_cell_penalty,
                    diversity_penalty,
                )
                if not path_nodes:
                    if attempt == 0:
                        warnings.append(
                            f"Cost profile '{profile['id']}' found no valid path "
                            "inside the development boundary."
                        )
                    break

                candidate_cells = _path_to_cell_set(path_nodes)
                duplicate_of = None
                duplicate_metrics = (0.0, 0.0)
                for existing_name, existing_cells in evaluated_cells_by_route:
                    is_duplicate, jaccard, overlap = _paths_are_near_duplicates(
                        candidate_cells, existing_cells
                    )
                    if is_duplicate:
                        duplicate_of = existing_name
                        duplicate_metrics = (jaccard, overlap)
                        break

                if duplicate_of is not None:
                    if attempt == 0:
                        _add_diversity_penalty(
                            diversity_penalty,
                            candidate_cells,
                            grid,
                            DIVERSITY_RADIUS_METRES,
                            DIVERSITY_PENALTY_RETRY,
                        )
                        continue
                    warnings.append(
                        f"Cost profile '{profile['id']}' was rejected because its "
                        f"corridor was a near-duplicate of '{duplicate_of}'."
                    )
                    break

                try:
                    route_geojson, route_utm, geometry_meta = _grid_path_to_route(
                        path_nodes,
                        grid,
                        boundary_utm,
                        original_start_utm,
                        original_end_utm,
                        original_start_lonlat,
                        original_end_lonlat,
                    )
                except Exception as exc:
                    warnings.append(
                        f"Cost profile '{profile['id']}' produced an invalid "
                        f"route and was skipped: {exc}"
                    )
                    break

                alternative_index = len(generated_alternatives) + 1
                alternative_name = f"Alternative {alternative_index} ({profile['name']})"
                alternative = {
                    "route_id": None,
                    "route_name": alternative_name,
                    "role": "alternative",
                    "profile": {
                        "id": profile["id"],
                        "name": profile["name"],
                        "description": profile["description"],
                        "weights": weights,
                        "cost_formula": COST_FORMULA,
                        "a_star_path_cost_metres": (
                            round(search_cost, 2) if search_cost is not None else None
                        ),
                        "grid_cell_count": geometry_meta["grid_cell_count"],
                    },
                    "route_geometry": route_geojson,
                    "geometry_validation": geometry_meta,
                }
                generated_alternatives.append(alternative)
                evaluated_cells_by_route.append(
                    (alternative_name, candidate_cells)
                )
                _add_diversity_penalty(
                    diversity_penalty,
                    candidate_cells,
                    grid,
                    DIVERSITY_RADIUS_METRES,
                    DIVERSITY_PENALTY_PER_CORRIDOR,
                )
                break

    # Evaluate the original and every generated route with the same method.
    original_evaluation = _evaluate_route(
        db,
        source_route_geojson,
        route_name=source["route_name"],
        role="original",
        route_id=source["route_id"],
        slope_threshold_degrees=route_slope_threshold,
        dataset_metadata=dataset_metadata,
    )
    original_evaluation["geometry_validation"] = {
        "endpoint_preservation": {
            "exact_original_start_preserved": True,
            "exact_original_end_preserved": True,
            "start_lonlat": [float(original_start_lonlat[0]), float(original_start_lonlat[1])],
            "end_lonlat": [float(original_end_lonlat[0]), float(original_end_lonlat[1])],
        },
        "contained_in_boundary": bool(
            boundary_utm.buffer(BOUNDARY_TOLERANCE_METRES).covers(
                _transform_geometry(shape(source_route_geojson), SOURCE_CRS, GRID_CRS)
            )
        ),
        "source": "saved proposed route",
    }

    alternative_evaluations: list[dict] = []
    for alternative in generated_alternatives:
        evaluation = _evaluate_route(
            db,
            alternative["route_geometry"],
            route_name=alternative["route_name"],
            role="alternative",
            route_id=None,
            profile=alternative["profile"],
            slope_threshold_degrees=route_slope_threshold,
            dataset_metadata=dataset_metadata,
        )
        evaluation["geometry_validation"] = alternative["geometry_validation"]
        alternative_evaluations.append(evaluation)

    evaluated_routes = [original_evaluation, *alternative_evaluations]
    ranking = _build_ranking(
        evaluated_routes,
        original_evaluation.get("route_length_metres"),
    )

    runtime_seconds = round(time.perf_counter() - started_at, 3)

    # Keep the raw generation record out of the final public response; the
    # evaluated alternatives carry the profile metadata and geometry.
    public_alternatives = alternative_evaluations
    public_routes = [original_evaluation, *public_alternatives]

    return {
        "status": (
            "route_redesign_completed"
            if public_alternatives
            else "route_redesign_no_distinct_alternatives"
        ),
        "project_id": source["project_id"],
        "project_name": source["project_name"],
        "source_route": {
            "route_id": source["route_id"],
            "route_name": source["route_name"],
            "route_geometry": source_route_geojson,
            "slope_threshold_degrees": source["slope_threshold_degrees"],
        },
        "configuration": {
            "grid_size_metres": grid["cell_size"],
            "grid_crs": GRID_CRS,
            "source_crs": SOURCE_CRS,
            "grid_dimensions": {
                "rows": rows,
                "cols": cols,
                "boundary_cell_count": grid["boundary_cell_count"],
            },
            "max_alternatives_requested": max_alternatives,
            "generated_alternative_count": len(public_alternatives),
            "slope_threshold_degrees": route_slope_threshold,
            "cost_profiles": [
                {
                    "id": profile["id"],
                    "name": profile["name"],
                    "description": profile["description"],
                    "weights": profile["weights"],
                }
                for profile in COST_PROFILES
            ],
            "cost_formula": COST_FORMULA,
            "penalty_scaling": {
                "slope_penalty_ramp_degrees": SLOPE_PENALTY_RAMP_DEGREES,
                "ndvi_negative_full_scale": NDVI_NEGATIVE_PENALTY_FULL_SCALE,
                "ndvi_negative_threshold": -NEAR_ZERO_THRESHOLD,
                "river_proximity_bands_metres": [
                    {"max_distance_metres": distance, "penalty": penalty}
                    for distance, penalty in RIVER_PROXIMITY_BANDS_METRES
                ],
                "missing_data_neutral_penalty": MISSING_DATA_PENALTY,
            },
            "data_sources": {
                "tree_cover": "existing tree-cover raster",
                "steep_slope": "existing 90 m corrected slope raster",
                "negative_ndvi_change": "existing 10 m NDVI-change raster",
                "river_proximity": "existing PostGIS water_rivers table",
                "route_evaluation": (
                    "existing analyze_route_environment and "
                    "analyze_route_water_proximity plus route-level NDVI sampling"
                ),
            },
            "corridor_diversity": {
                "radius_metres": DIVERSITY_RADIUS_METRES,
                "penalty_per_accepted_corridor": DIVERSITY_PENALTY_PER_CORRIDOR,
                "retry_penalty": DIVERSITY_PENALTY_RETRY,
                "near_duplicate_jaccard_threshold": NEAR_DUPLICATE_JACCARD_THRESHOLD,
                "near_duplicate_overlap_threshold": NEAR_DUPLICATE_OVERLAP_THRESHOLD,
                "duplicate_rejection_applied_to": "original route and accepted alternatives",
            },
            "coverage_summary": coverage_summary,
            "dataset_resolution": dataset_metadata,
            "heuristic_screening_index": SCREENING_INDEX_DOCUMENTATION,
        },
        "auto_saved": False,
        "original_route": original_evaluation,
        "alternatives": public_alternatives,
        "routes": public_routes,
        "ranking": ranking,
        "warnings": _dedupe_strings(warnings),
        "limitations": _dedupe_strings(
            [
                "This engine is a preliminary spatial screening prototype, not an engineering design, environmental approval or statutory clearance.",
                "Tree-cover, slope and NDVI rasters have coarse or moderate resolution and describe mapped spatial patterns only.",
                "HydroRIVERS may omit smaller streams; bridges, culverts and river crossings are not modelled.",
                "Environmental cost weights and the heuristic screening index are documented planning assumptions, not measured risk or ML predictions.",
                "Missing or NoData raster cells are assigned a neutral cost penalty during search and reduce reported coverage; they are never treated as zero exposure.",
                "Generated corridors are not saved automatically and do not modify existing proposed-route records.",
                "Corridor search samples cell centres on a regular grid; reported route metrics are measured on the vector route, not on the grid.",
                "River proximity cost affects search cells only within 50 m of mapped rivers; farther cells have zero river penalty.",
                "Project boundaries with more than 250,000 grid cells are rejected to keep the search runtime bounded; use a larger grid size.",
            ]
        ),
        "runtime_seconds": runtime_seconds,
    }
