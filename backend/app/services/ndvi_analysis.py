"""
ECOSPECTIVE Sentinel-2 NDVI change analysis.

Reads the existing processed NDVI change raster for Wayanad and calculates
descriptive statistics inside a saved development project boundary.

The change raster is defined as NDVI(2025-12-13) minus NDVI(2023-12-27).
Statistics describe observed vegetation greenness change between two dates.
They do not prove deforestation, construction or environmental damage.
"""

from pathlib import Path
import math

import numpy as np
import rasterio
from rasterio.features import geometry_mask
from rasterio.windows import Window, from_bounds
from pyproj import Transformer
from shapely.geometry import mapping, shape
from shapely.ops import transform as transform_geometry


PROJECT_ROOT = Path(__file__).resolve().parents[3]

NDVI_CHANGE_FILE = (
    PROJECT_ROOT
    / "data"
    / "sentinel2"
    / "processed"
    / "NDVI_Change_2025_minus_2023.tif"
)

EARLIER_OBSERVATION_DATE = "2023-12-27"
LATER_OBSERVATION_DATE = "2025-12-13"

# Change values inside [-NEAR_ZERO_THRESHOLD, +NEAR_ZERO_THRESHOLD] are
# classified as near-zero. Negative and positive classes use the same
# threshold so the three classes do not overlap and sum to 100%.
NEAR_ZERO_THRESHOLD = 0.05

# Matches the minimum valid coverage used by the existing 1 km NDVI grid
# analysis script.
MIN_VALID_COVERAGE_PERCENT = 50.0

SOURCE_BOUNDARY_CRS = "EPSG:4326"


def _get_raster_window(src, geometry):
    """Return a raster window covering the geometry, or None if none overlaps."""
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


def _metadata(src):
    return {
        "analysis_type": "Sentinel-2 NDVI change within saved project boundary",
        "observation_dates": {
            "earlier": EARLIER_OBSERVATION_DATE,
            "later": LATER_OBSERVATION_DATE,
        },
        "change_definition": (
            f"NDVI({LATER_OBSERVATION_DATE}) minus "
            f"NDVI({EARLIER_OBSERVATION_DATE})"
        ),
        "near_zero_threshold_ndvi": NEAR_ZERO_THRESHOLD,
        "classification_rules": {
            "negative_change": (
                f"change < -{NEAR_ZERO_THRESHOLD}"
            ),
            "near_zero_change": (
                f"-{NEAR_ZERO_THRESHOLD} <= change <= {NEAR_ZERO_THRESHOLD}"
            ),
            "positive_change": (
                f"change > {NEAR_ZERO_THRESHOLD}"
            ),
        },
        "minimum_valid_coverage_percent": MIN_VALID_COVERAGE_PERCENT,
        "pixel_inclusion_rule": (
            "Raster pixels whose centre falls inside the project boundary "
            "(pixel-centre inclusion). NoData and non-finite pixels are "
            "excluded from valid statistics."
        ),
        "raster_resolution_metres": [abs(float(src.res[0])), abs(float(src.res[1]))],
        "raster_crs": str(src.crs),
        "source_file": NDVI_CHANGE_FILE.name,
        "data_source": (
            "Sentinel-2 Level-2A B04 (red) and B08 (near-infrared) bands "
            "at 10 m resolution, cloud-masked with the SCL band."
        ),
        "interpretation": (
            "NDVI change indicates vegetation greenness change between "
            f"{EARLIER_OBSERVATION_DATE} and {LATER_OBSERVATION_DATE}. "
            "A negative value can come from seasonal variation, agriculture, "
            "harvesting, land management or other factors. It does not prove "
            "deforestation, construction or environmental damage."
        ),
        "limitations": [
            "Only two observation dates are compared, so seasonal effects cannot be separated from persistent change.",
            "NDVI is a vegetation greenness index, not a direct measure of tree cover, biomass or deforestation.",
            "Cloud and shadow masking depends on the Sentinel-2 SCL classification and may leave residual effects.",
            "The 10 m raster resolution is not suitable for parcel-level or individual-site conclusions.",
            "NDVI change does not establish development causation or environmental damage.",
            "Valid-data coverage depends on the project boundary and cloud-free data availability.",
        ],
    }


def _empty_statistics():
    return {
        "valid_pixel_count": 0,
        "total_boundary_pixel_count": 0,
        "valid_data_coverage_percent": 0.0,
        "valid_area_hectares": 0.0,
        "boundary_area_inside_raster_hectares": 0.0,
        "mean_ndvi_change": None,
        "median_ndvi_change": None,
        "negative_change_percent": None,
        "positive_change_percent": None,
        "near_zero_change_percent": None,
    }


def analyze_ndvi_change(geometry_geojson):
    """
    Calculate descriptive NDVI change statistics for a GeoJSON boundary.

    The boundary is expected in EPSG:4326. It is transformed to the raster
    CRS (EPSG:32643 for the current Wayanad raster) before masking.
    """
    if not isinstance(geometry_geojson, dict):
        raise ValueError("Development boundary must be a GeoJSON object.")

    if not NDVI_CHANGE_FILE.exists():
        raise FileNotFoundError(
            f"NDVI change raster not found: {NDVI_CHANGE_FILE}"
        )

    try:
        boundary = shape(geometry_geojson)
    except Exception as exc:
        raise ValueError("Development boundary is not valid GeoJSON.") from exc

    if boundary.is_empty or not boundary.is_valid:
        raise ValueError("Development boundary is empty or invalid.")

    if boundary.area <= 0:
        raise ValueError("Development boundary has zero area.")

    with rasterio.open(NDVI_CHANGE_FILE) as src:
        if src.crs is None:
            raise ValueError(
                "NDVI change raster has no coordinate reference system."
            )

        transformer = Transformer.from_crs(
            SOURCE_BOUNDARY_CRS,
            src.crs,
            always_xy=True,
        )
        projected_boundary = transform_geometry(
            transformer.transform,
            boundary,
        )

        metadata = _metadata(src)

        window = _get_raster_window(src, projected_boundary)
        if window is None:
            return {
                "status": "insufficient_valid_coverage",
                **metadata,
                **_empty_statistics(),
                "warning": (
                    "The project boundary does not overlap the NDVI change "
                    "raster extent."
                ),
            }

        data = src.read(1, window=window, masked=False)
        transform = src.window_transform(window)

        inside_boundary = geometry_mask(
            [mapping(projected_boundary)],
            out_shape=data.shape,
            transform=transform,
            invert=True,
            all_touched=False,
        )

        finite = np.isfinite(data)
        valid = inside_boundary & finite

        nodata = src.nodata
        if nodata is not None and np.isfinite(nodata):
            valid &= data != nodata

        total_pixels = int(inside_boundary.sum())
        valid_pixels = int(valid.sum())

        pixel_area_m2 = abs(float(src.transform.a * src.transform.e))
        valid_area_hectares = round(valid_pixels * pixel_area_m2 / 10000, 4)
        boundary_area_hectares = round(
            total_pixels * pixel_area_m2 / 10000,
            4,
        )

        coverage = (
            valid_pixels / total_pixels * 100
            if total_pixels > 0
            else 0.0
        )
        coverage = round(coverage, 2)

        counts = {
            "valid_pixel_count": valid_pixels,
            "total_boundary_pixel_count": total_pixels,
            "valid_data_coverage_percent": coverage,
            "valid_area_hectares": valid_area_hectares,
            "boundary_area_inside_raster_hectares": boundary_area_hectares,
        }

        if total_pixels == 0:
            return {
                "status": "insufficient_valid_coverage",
                **metadata,
                **counts,
                "mean_ndvi_change": None,
                "median_ndvi_change": None,
                "negative_change_percent": None,
                "positive_change_percent": None,
                "near_zero_change_percent": None,
                "warning": (
                    "No raster pixel centres fall inside the project boundary. "
                    "The boundary may be too small for the 10 m raster."
                ),
            }

        if valid_pixels == 0:
            return {
                "status": "insufficient_valid_coverage",
                **metadata,
                **counts,
                "mean_ndvi_change": None,
                "median_ndvi_change": None,
                "negative_change_percent": None,
                "positive_change_percent": None,
                "near_zero_change_percent": None,
                "warning": (
                    "No valid NDVI change pixels were found inside the project "
                    "boundary. All intersecting pixels are NoData."
                ),
            }

        if coverage < MIN_VALID_COVERAGE_PERCENT:
            return {
                "status": "insufficient_valid_coverage",
                **metadata,
                **counts,
                "mean_ndvi_change": None,
                "median_ndvi_change": None,
                "negative_change_percent": None,
                "positive_change_percent": None,
                "near_zero_change_percent": None,
                "warning": (
                    f"Valid NDVI change coverage is {coverage}%, below the "
                    f"minimum of {MIN_VALID_COVERAGE_PERCENT}%. Statistics are "
                    "not reported for this boundary."
                ),
            }

        values = data[valid].astype(np.float64)

        mean_change = float(np.mean(values))
        median_change = float(np.median(values))

        negative_percent = float(
            np.count_nonzero(values < -NEAR_ZERO_THRESHOLD)
            / valid_pixels
            * 100
        )
        positive_percent = float(
            np.count_nonzero(values > NEAR_ZERO_THRESHOLD)
            / valid_pixels
            * 100
        )
        near_zero_percent = float(
            np.count_nonzero(np.abs(values) <= NEAR_ZERO_THRESHOLD)
            / valid_pixels
            * 100
        )

        return {
            "status": "ndvi_change_completed",
            **metadata,
            **counts,
            "mean_ndvi_change": round(mean_change, 6),
            "median_ndvi_change": round(median_change, 6),
            "negative_change_percent": round(negative_percent, 2),
            "positive_change_percent": round(positive_percent, 2),
            "near_zero_change_percent": round(near_zero_percent, 2),
            "warning": None,
        }
