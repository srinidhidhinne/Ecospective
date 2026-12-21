from pathlib import Path
import math

import numpy as np
import rasterio
from rasterio.windows import from_bounds, Window
from pyproj import Geod, Transformer
from shapely.geometry import Polygon, shape
from shapely.ops import transform as transform_geometry


PROJECT_ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = PROJECT_ROOT / "public" / "data"

TREE_COVER_FILE = DATA_DIR / "Wayanad_TreeCover_Aligned.tif"
SLOPE_FILE = DATA_DIR / "Wayanad_Slope_Corrected.tif"
DEM_FILE = DATA_DIR / "Wayanad_DEM_UTM43N.tif"
ASPECT_FILE = DATA_DIR / "Wayanad_Aspect_Corrected.tif"

GEOD = Geod(ellps="WGS84")
ROUTE_CRS = "EPSG:32643"

# Slope values at or below this threshold are treated as flat.
FLAT_SLOPE_THRESHOLD = 0.1


def get_geodesic_area(geometry):
    area, _ = GEOD.geometry_area_perimeter(geometry)
    return abs(area)


def project_geometry(geometry, source_crs, target_crs):
    transformer = Transformer.from_crs(
        source_crs,
        target_crs,
        always_xy=True,
    )
    return transform_geometry(transformer.transform, geometry)


def get_intersection_area(geometry, pixel_polygon, geodesic=False):
    intersection = geometry.intersection(pixel_polygon)

    if intersection.is_empty:
        return 0.0

    if geodesic:
        return get_geodesic_area(intersection)

    return intersection.area


def get_raster_window(src, geometry):
    bounds = geometry.bounds

    raw_window = from_bounds(
        bounds[0],
        bounds[1],
        bounds[2],
        bounds[3],
        transform=src.transform,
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

    if col_end <= col_start or row_end <= row_start:
        return None

    return Window(
        col_start,
        row_start,
        col_end - col_start,
        row_end - row_start,
    )


def get_pixel_polygon(transform, row, col):
    corners = [
        transform * (col, row),
        transform * (col + 1, row),
        transform * (col + 1, row + 1),
        transform * (col, row + 1),
    ]

    return Polygon(corners)


def analyze_tree_cover(geometry, development_area):
    if not TREE_COVER_FILE.exists():
        raise FileNotFoundError(
            f"Tree-cover raster not found: {TREE_COVER_FILE}"
        )

    with rasterio.open(TREE_COVER_FILE) as src:
        raster_geometry = project_geometry(
            geometry, "EPSG:4326", src.crs
        )

        window = get_raster_window(src, raster_geometry)

        if window is None:
            return {
                "tree_cover_area_hectares": 0.0,
                "valid_data_area_hectares": 0.0,
                "tree_cover_percentage_of_development_area": 0.0,
                "tree_cover_percentage_of_valid_area": None,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "tree_cover_pixels": 0,
                "raster_resolution_degrees": list(src.res),
                "source_file": TREE_COVER_FILE.name,
            }

        data = src.read(1, window=window, masked=True)
        transform = src.window_transform(window)

        valid_area = 0.0
        tree_area = 0.0
        valid_pixels = 0
        tree_pixels = 0

        values = np.asarray(data.data)
        mask_array = np.ma.getmaskarray(data)

        for row in range(values.shape[0]):
            for col in range(values.shape[1]):
                value = values[row, col]

                if mask_array[row, col] or not np.isfinite(value):
                    continue

                pixel = get_pixel_polygon(transform, row, col)

                if not pixel.intersects(raster_geometry):
                    continue

                overlap = get_intersection_area(
                    raster_geometry, pixel, geodesic=True
                )

                if overlap <= 0:
                    continue

                valid_area += overlap
                valid_pixels += 1

                if np.isclose(value, 1.0):
                    tree_area += overlap
                    tree_pixels += 1

        tree_percentage = (
            tree_area / development_area * 100
            if development_area > 0 else 0.0
        )

        valid_percentage = (
            tree_area / valid_area * 100
            if valid_area > 0 else None
        )

        coverage = (
            valid_area / development_area * 100
            if development_area > 0 else 0.0
        )

        return {
            "tree_cover_area_hectares": round(tree_area / 10000, 4),
            "valid_data_area_hectares": round(valid_area / 10000, 4),
            "tree_cover_percentage_of_development_area": round(
                tree_percentage, 2
            ),
            "tree_cover_percentage_of_valid_area": (
                round(valid_percentage, 2)
                if valid_percentage is not None else None
            ),
            "data_coverage_percentage": round(coverage, 2),
            "valid_pixels": valid_pixels,
            "tree_cover_pixels": tree_pixels,
            "raster_resolution_degrees": list(src.res),
            "source_file": TREE_COVER_FILE.name,
        }


def analyze_slope(geometry, development_area, slope_threshold_degrees):
    if not SLOPE_FILE.exists():
        raise FileNotFoundError(
            f"Slope raster not found: {SLOPE_FILE}"
        )

    with rasterio.open(SLOPE_FILE) as src:
        projected = project_geometry(geometry, "EPSG:4326", src.crs)
        window = get_raster_window(src, projected)

        if window is None:
            return {
                "slope_threshold_degrees": slope_threshold_degrees,
                "steep_terrain_area_hectares": 0.0,
                "valid_data_area_hectares": 0.0,
                "steep_terrain_percentage_of_development_area": 0.0,
                "steep_terrain_percentage_of_valid_area": None,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "steep_pixels": 0,
                "raster_resolution_metres": list(src.res),
                "source_file": SLOPE_FILE.name,
                "warning": "No slope pixels intersected the development boundary.",
            }

        data = src.read(1, window=window, masked=True)
        transform = src.window_transform(window)

        valid_area = 0.0
        steep_area = 0.0
        valid_pixels = 0
        steep_pixels = 0

        values = np.asarray(data.data)
        mask_array = np.ma.getmaskarray(data)

        for row in range(values.shape[0]):
            for col in range(values.shape[1]):
                value = float(values[row, col])

                if (
                    mask_array[row, col]
                    or not np.isfinite(value)
                    or value < 0
                    or value > 90
                ):
                    continue

                pixel = get_pixel_polygon(transform, row, col)
                overlap = get_intersection_area(projected, pixel)

                if overlap <= 0:
                    continue

                valid_area += overlap
                valid_pixels += 1

                if value > slope_threshold_degrees:
                    steep_area += overlap
                    steep_pixels += 1

        projected_area = projected.area

        return {
            "slope_threshold_degrees": slope_threshold_degrees,
            "steep_terrain_area_hectares": round(
                steep_area / 10000, 4
            ),
            "valid_data_area_hectares": round(
                valid_area / 10000, 4
            ),
            "steep_terrain_percentage_of_development_area": round(
                steep_area / projected_area * 100, 2
            ) if projected_area > 0 else 0.0,
            "steep_terrain_percentage_of_valid_area": round(
                steep_area / valid_area * 100, 2
            ) if valid_area > 0 else None,
            "data_coverage_percentage": round(
                valid_area / projected_area * 100, 2
            ) if projected_area > 0 else 0.0,
            "valid_pixels": valid_pixels,
            "steep_pixels": steep_pixels,
            "raster_resolution_metres": list(src.res),
            "source_file": SLOPE_FILE.name,
            "warning": (
                "The slope raster has 90 m pixels, which are much larger "
                "than this development boundary. Results are indicative "
                "and should not be treated as precise site-level measurements."
            ),
        }


def analyze_elevation(geometry):
    if not DEM_FILE.exists():
        raise FileNotFoundError(f"DEM raster not found: {DEM_FILE}")

    with rasterio.open(DEM_FILE) as src:
        projected = project_geometry(geometry, "EPSG:4326", src.crs)
        window = get_raster_window(src, projected)

        if window is None:
            return {
                "minimum_elevation_metres": None,
                "maximum_elevation_metres": None,
                "mean_elevation_metres": None,
                "valid_data_area_hectares": 0.0,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "raster_resolution_metres": list(src.res),
                "source_file": DEM_FILE.name,
            }

        data = src.read(1, window=window, masked=True)
        transform = src.window_transform(window)

        valid_area = 0.0
        weighted_sum = 0.0
        minimum = float("inf")
        maximum = float("-inf")
        valid_pixels = 0

        values = np.asarray(data.data)
        mask_array = np.ma.getmaskarray(data)

        for row in range(values.shape[0]):
            for col in range(values.shape[1]):
                value = float(values[row, col])

                if mask_array[row, col] or not np.isfinite(value):
                    continue

                pixel = get_pixel_polygon(transform, row, col)
                overlap = get_intersection_area(projected, pixel)

                if overlap <= 0:
                    continue

                valid_area += overlap
                weighted_sum += value * overlap
                minimum = min(minimum, value)
                maximum = max(maximum, value)
                valid_pixels += 1

        projected_area = projected.area
        mean = weighted_sum / valid_area if valid_area > 0 else None

        return {
            "minimum_elevation_metres": (
                round(minimum, 2) if valid_pixels else None
            ),
            "maximum_elevation_metres": (
                round(maximum, 2) if valid_pixels else None
            ),
            "mean_elevation_metres": (
                round(mean, 2) if mean is not None else None
            ),
            "valid_data_area_hectares": round(
                valid_area / 10000, 4
            ),
            "data_coverage_percentage": round(
                valid_area / projected_area * 100, 2
            ) if projected_area > 0 else 0.0,
            "valid_pixels": valid_pixels,
            "raster_resolution_metres": list(src.res),
            "source_file": DEM_FILE.name,
            "warning": (
                "Elevation is derived from a 90 m DEM. Values describe "
                "intersecting raster cells and are not precise survey "
                "measurements of the development site."
            ),
        }


def analyze_aspect(geometry):
    if not ASPECT_FILE.exists():
        raise FileNotFoundError(
            f"Aspect raster not found: {ASPECT_FILE}"
        )

    if not SLOPE_FILE.exists():
        raise FileNotFoundError(
            f"Slope raster required for aspect analysis was not found: "
            f"{SLOPE_FILE}"
        )

    directions = ["north", "east", "south", "west"]

    direction_areas = {name: 0.0 for name in directions}
    direction_pixels = {name: 0 for name in directions}

    with rasterio.open(ASPECT_FILE) as aspect_src, \
            rasterio.open(SLOPE_FILE) as slope_src:

        same_grid = (
            aspect_src.crs == slope_src.crs
            and aspect_src.transform == slope_src.transform
            and aspect_src.width == slope_src.width
            and aspect_src.height == slope_src.height
        )

        if not same_grid:
            raise ValueError(
                "Aspect and slope rasters do not share the same grid. "
                "Align the rasters before running aspect analysis."
            )

        projected = project_geometry(
            geometry, "EPSG:4326", aspect_src.crs
        )

        window = get_raster_window(aspect_src, projected)

        if window is None:
            return {
                "dominant_direction": None,
                "direction_areas_hectares": {
                    name: 0.0 for name in directions
                },
                "direction_percentages_of_directional_area": {
                    name: None for name in directions
                },
                "valid_data_area_hectares": 0.0,
                "flat_terrain_area_hectares": 0.0,
                "flat_terrain_percentage_of_valid_area": None,
                "directional_data_area_hectares": 0.0,
                "directional_data_coverage_percentage": 0.0,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "flat_pixels": 0,
                "directional_pixels": 0,
                "direction_pixels": direction_pixels,
                "flat_slope_threshold_degrees": FLAT_SLOPE_THRESHOLD,
                "raster_resolution_metres": list(aspect_src.res),
                "source_file": ASPECT_FILE.name,
                "warning": (
                    "No aspect pixels intersected the development boundary."
                ),
            }

        aspect_data = aspect_src.read(
            1, window=window, masked=True
        )
        slope_data = slope_src.read(
            1, window=window, masked=True
        )

        transform = aspect_src.window_transform(window)

        aspect_values = np.asarray(aspect_data.data)
        slope_values = np.asarray(slope_data.data)

        aspect_mask = np.ma.getmaskarray(aspect_data)
        slope_mask = np.ma.getmaskarray(slope_data)

        valid_area = 0.0
        flat_area = 0.0
        directional_area = 0.0

        valid_pixels = 0
        flat_pixels = 0

        for row in range(aspect_values.shape[0]):
            for col in range(aspect_values.shape[1]):

                if aspect_mask[row, col] or slope_mask[row, col]:
                    continue

                aspect = float(aspect_values[row, col])
                slope = float(slope_values[row, col])

                if (
                    not np.isfinite(aspect)
                    or not np.isfinite(slope)
                    or aspect < 0
                    or aspect > 360
                    or slope < 0
                    or slope > 90
                ):
                    continue

                pixel = get_pixel_polygon(transform, row, col)

                overlap = get_intersection_area(
                    projected, pixel
                )

                if overlap <= 0:
                    continue

                valid_area += overlap
                valid_pixels += 1

                if slope <= FLAT_SLOPE_THRESHOLD:
                    flat_area += overlap
                    flat_pixels += 1
                    continue

                directional_area += overlap

                angle = aspect % 360

                if angle >= 315 or angle < 45:
                    direction = "north"
                elif angle < 135:
                    direction = "east"
                elif angle < 225:
                    direction = "south"
                else:
                    direction = "west"

                direction_areas[direction] += overlap
                direction_pixels[direction] += 1

        projected_area = projected.area

        percentages = {
            name: (
                round(
                    direction_areas[name] / directional_area * 100, 2
                )
                if directional_area > 0 else None
            )
            for name in directions
        }

        dominant = (
            max(direction_areas, key=direction_areas.get)
            if directional_area > 0 else None
        )

        return {
            "dominant_direction": dominant,
            "direction_areas_hectares": {
                name: round(area / 10000, 4)
                for name, area in direction_areas.items()
            },
            "direction_percentages_of_directional_area": percentages,
            "valid_data_area_hectares": round(
                valid_area / 10000, 4
            ),
            "flat_terrain_area_hectares": round(
                flat_area / 10000, 4
            ),
            "flat_terrain_percentage_of_valid_area": (
                round(flat_area / valid_area * 100, 2)
                if valid_area > 0 else None
            ),
            "directional_data_area_hectares": round(
                directional_area / 10000, 4
            ),
            "directional_data_coverage_percentage": (
                round(directional_area / projected_area * 100, 2)
                if projected_area > 0 else 0.0
            ),
            "data_coverage_percentage": (
                round(valid_area / projected_area * 100, 2)
                if projected_area > 0 else 0.0
            ),
            "valid_pixels": valid_pixels,
            "flat_pixels": flat_pixels,
            "directional_pixels": sum(direction_pixels.values()),
            "direction_pixels": direction_pixels,
            "flat_slope_threshold_degrees": FLAT_SLOPE_THRESHOLD,
            "raster_resolution_metres": list(aspect_src.res),
            "source_file": ASPECT_FILE.name,
            "warning": (
                "Flat terrain with slope at or below "
                f"{FLAT_SLOPE_THRESHOLD} degrees is excluded from "
                "directional classification. Aspect directions are "
                "grouped into four compass sectors. Results are indicative "
                "because the source resolution is 90 m."
            ),
        }


def analyze_environment(geometry_geojson, slope_threshold_degrees=15):
    geometry = shape(geometry_geojson)

    if geometry.is_empty or not geometry.is_valid:
        raise ValueError("Development boundary is empty or invalid.")

    development_area = get_geodesic_area(geometry)

    if development_area <= 0:
        raise ValueError("Development boundary has zero area.")

    tree_cover = analyze_tree_cover(
        geometry, development_area
    )

    slope = analyze_slope(
        geometry, development_area, slope_threshold_degrees
    )

    elevation = analyze_elevation(geometry)
    aspect = analyze_aspect(geometry)

    return {
        "development_area_hectares": round(
            development_area / 10000, 4
        ),
        "tree_cover": tree_cover,
        "slope": slope,
        "elevation": elevation,
        "aspect": aspect,
        "analysis_method": {
            "tree_cover": (
                "Area-weighted intersection between the development "
                "boundary and valid tree-cover raster pixels."
            ),
            "slope": (
                "Area-weighted intersection between the development "
                "boundary and valid slope raster pixels."
            ),
            "elevation": (
                "Minimum and maximum values from valid intersecting DEM "
                "pixels; mean elevation weighted by pixel intersection area."
            ),
            "aspect": (
                "Area-weighted intersection of aspect and slope raster "
                "pixels. Flat cells with slope at or below "
                f"{FLAT_SLOPE_THRESHOLD} degrees are excluded from "
                "directional classification. Remaining cells are grouped "
                "into north, east, south and west compass sectors."
            ),
            "terrain_resolution_limitation": (
                "DEM, slope and aspect source grids are 90 m. "
                "Site-level interpretation requires higher-resolution data."
            ),
        },
    }


# ---------------------------------------------------------------------
# Proposed route analysis
# ---------------------------------------------------------------------

def get_line_raster_window(src, line_geometry):
    """
    Create a raster window around a line.

    A small buffer is used because horizontal or vertical lines can have
    zero-width or zero-height bounds, which are unsuitable for from_bounds.
    """
    pixel_buffer = max(abs(src.res[0]), abs(src.res[1])) * 0.51
    buffered_geometry = line_geometry.buffer(pixel_buffer)

    return get_raster_window(src, buffered_geometry)


def get_line_length_metres(line_part, source_crs):
    """
    Measure a line intersection in metres using UTM zone 43N.

    The Wayanad pilot uses EPSG:32643. Geographic raster intersections
    are transformed before their lengths are measured.
    """
    if line_part.is_empty:
        return 0.0

    if source_crs is None:
        raise ValueError("A raster coordinate reference system is required.")

    projected_line = project_geometry(
        line_part,
        source_crs,
        ROUTE_CRS,
    )

    return float(projected_line.length)


def analyze_route_raster(
    route_geometry,
    raster_file,
    feature_type,
    slope_threshold_degrees=15,
):
    """
    Calculate how much of a proposed route overlaps a raster feature.

    feature_type:
      - "tree_cover": raster value 1 represents tree cover.
      - "steep_slope": slope values greater than the threshold are steep.

    Route lengths are measured in metres. Invalid and NoData raster
    sections are excluded from the valid-data length.
    """
    if not raster_file.exists():
        raise FileNotFoundError(
            f"Required raster not found: {raster_file}"
        )

    if feature_type not in {"tree_cover", "steep_slope"}:
        raise ValueError("Unsupported route raster feature type.")

    route_length = get_line_length_metres(
        route_geometry,
        "EPSG:4326",
    )

    with rasterio.open(raster_file) as src:
        if src.crs is None:
            raise ValueError(
                f"Raster has no coordinate reference system: {raster_file.name}"
            )

        route_in_raster_crs = project_geometry(
            route_geometry,
            "EPSG:4326",
            src.crs,
        )

        window = get_line_raster_window(
            src,
            route_in_raster_crs,
        )

        if window is None:
            return {
                "route_length_metres": round(route_length, 2),
                "valid_route_length_metres": 0.0,
                "feature_overlap_length_metres": 0.0,
                "feature_overlap_percentage_of_total_route": 0.0,
                "feature_overlap_percentage_of_valid_route": None,
                "data_coverage_percentage": 0.0,
                "valid_pixels": 0,
                "feature_pixels": 0,
                "raster_resolution": list(src.res),
                "raster_crs": str(src.crs),
                "source_file": raster_file.name,
            }

        data = src.read(1, window=window, masked=True)
        transform = src.window_transform(window)

        values = np.asarray(data.data)
        mask_array = np.ma.getmaskarray(data)

        valid_route_length = 0.0
        feature_overlap_length = 0.0
        valid_pixels = 0
        feature_pixels = 0

        for row in range(values.shape[0]):
            for col in range(values.shape[1]):
                value = float(values[row, col])

                if mask_array[row, col] or not np.isfinite(value):
                    continue

                if feature_type == "steep_slope":
                    if value < 0 or value > 90:
                        continue

                pixel = get_pixel_polygon(
                    transform,
                    row,
                    col,
                )

                if not pixel.intersects(route_in_raster_crs):
                    continue

                intersection = route_in_raster_crs.intersection(pixel)

                if intersection.is_empty:
                    continue

                overlap_length = get_line_length_metres(
                    intersection,
                    src.crs,
                )

                if overlap_length <= 0:
                    continue

                valid_route_length += overlap_length
                valid_pixels += 1

                is_feature = False

                if feature_type == "tree_cover":
                    is_feature = np.isclose(value, 1.0)

                elif feature_type == "steep_slope":
                    is_feature = value > slope_threshold_degrees

                if is_feature:
                    feature_overlap_length += overlap_length
                    feature_pixels += 1

        feature_percentage_total = (
            feature_overlap_length / route_length * 100
            if route_length > 0 else 0.0
        )

        feature_percentage_valid = (
            feature_overlap_length / valid_route_length * 100
            if valid_route_length > 0 else None
        )

        coverage = (
            valid_route_length / route_length * 100
            if route_length > 0 else 0.0
        )

        return {
            "route_length_metres": round(route_length, 2),
            "valid_route_length_metres": round(
                valid_route_length, 2
            ),
            "feature_overlap_length_metres": round(
                feature_overlap_length, 2
            ),
            "feature_overlap_percentage_of_total_route": round(
                feature_percentage_total, 2
            ),
            "feature_overlap_percentage_of_valid_route": (
                round(feature_percentage_valid, 2)
                if feature_percentage_valid is not None else None
            ),
            "data_coverage_percentage": round(coverage, 2),
            "valid_pixels": valid_pixels,
            "feature_pixels": feature_pixels,
            "raster_resolution": list(src.res),
            "raster_crs": str(src.crs),
            "source_file": raster_file.name,
        }


def analyze_route_environment(
    route_geojson,
    slope_threshold_degrees=15,
):
    """
    Analyse tree-cover and steep-slope overlap along a proposed route.

    Input route coordinates must be GeoJSON longitude, latitude.
    """
    route_geometry = shape(route_geojson)

    if route_geometry.is_empty or not route_geometry.is_valid:
        raise ValueError("Route geometry is empty or invalid.")

    if route_geometry.geom_type not in {
        "LineString",
        "MultiLineString",
    }:
        raise ValueError(
            "Route must be a GeoJSON LineString or MultiLineString."
        )

    if route_geometry.length <= 0:
        raise ValueError("Route length must be greater than zero.")

    if not 0 <= slope_threshold_degrees <= 90:
        raise ValueError(
            "Slope threshold must be between 0 and 90 degrees."
        )

    tree_cover = analyze_route_raster(
        route_geometry,
        TREE_COVER_FILE,
        "tree_cover",
    )

    steep_slope = analyze_route_raster(
        route_geometry,
        SLOPE_FILE,
        "steep_slope",
        slope_threshold_degrees,
    )

    return {
        "route_length_metres": tree_cover["route_length_metres"],
        "tree_cover": {
            **tree_cover,
            "interpretation": (
                "Length of the proposed route crossing pixels classified "
                "as tree cover. This is potential spatial overlap, not "
                "confirmed vegetation removal."
            ),
        },
        "steep_slope": {
            **steep_slope,
            "slope_threshold_degrees": slope_threshold_degrees,
            "interpretation": (
                "Length of the proposed route crossing slope pixels above "
                "the selected threshold."
            ),
        },
        "limitations": [
            "Tree-cover data identifies mapped tree cover, not legal forest boundaries.",
            "The tree-cover raster is approximately 9 m resolution.",
            "The slope raster is 90 m resolution and is too coarse for precise road engineering.",
            "Route overlap indicates spatial exposure, not confirmed construction damage.",
            "Route lengths are measured in EPSG:32643.",
            "A route running exactly along raster pixel boundaries may be counted in adjacent cells.",
            "No rainfall or landslide susceptibility analysis is included yet.",
        ],
    }