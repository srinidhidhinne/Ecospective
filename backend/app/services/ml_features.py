"""
ECOSPECTIVE ML Feature Extraction

Extracts numerical features from a proposed development boundary
using the existing environmental GIS analysis service and the existing
Sentinel-2 NDVI change analysis service.

These features are model inputs, not confirmed environmental damage.
No trained or validated prediction model currently exists.
"""

from typing import Any

from shapely.geometry import shape

from app.services.environmental_analysis import analyze_environment
from app.services.ndvi_analysis import analyze_ndvi_change


FEATURE_SCHEMA_VERSION = "1.1"

SUPPORTED_ACTIVITIES = {
    "road_construction",
}

NDVI_NUMERIC_FEATURES = [
    "mean_ndvi_change",
    "median_ndvi_change",
    "negative_ndvi_change_percentage",
    "near_zero_ndvi_change_percentage",
    "positive_ndvi_change_percentage",
    "ndvi_change_data_coverage_percentage",
]

# Keep this order stable. Training and prediction must use the same
# feature names and ordering. New features are appended at the end.
NUMERIC_FEATURES = [
    "development_area_hectares",
    "tree_cover_percentage",
    "tree_cover_data_coverage_percentage",
    "steep_terrain_percentage",
    "slope_data_coverage_percentage",
    "mean_elevation_metres",
    "minimum_elevation_metres",
    "maximum_elevation_metres",
    "elevation_data_coverage_percentage",
    "flat_terrain_percentage",
    "north_aspect_percentage",
    "east_aspect_percentage",
    "south_aspect_percentage",
    "west_aspect_percentage",
    "aspect_data_coverage_percentage",
    *NDVI_NUMERIC_FEATURES,
]

CATEGORICAL_FEATURES = [
    "development_type",
]

MODEL_FEATURES = NUMERIC_FEATURES + CATEGORICAL_FEATURES

FEATURE_METADATA = {
    "development_area_hectares": {
        "unit": "hectares",
        "kind": "derived",
        "source_dataset": "Saved project boundary (PostGIS, EPSG:4326)",
        "description": "Geodesic area of the saved development boundary.",
    },
    "tree_cover_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "ESA WorldCover 2021 tree-cover raster",
        "description": (
            "Share of valid tree-cover raster area classified as tree "
            "cover inside the boundary."
        ),
    },
    "tree_cover_data_coverage_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "ESA WorldCover 2021 tree-cover raster",
        "description": (
            "Share of the development boundary covered by valid "
            "tree-cover raster data."
        ),
    },
    "steep_terrain_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived slope raster (Wayanad_Slope_Corrected.tif)",
        "description": (
            "Share of valid slope raster area steeper than the "
            "selected slope threshold (default 15 degrees)."
        ),
    },
    "slope_data_coverage_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived slope raster (Wayanad_Slope_Corrected.tif)",
        "description": (
            "Share of the development boundary covered by valid slope "
            "raster data."
        ),
    },
    "mean_elevation_metres": {
        "unit": "metres",
        "kind": "measured",
        "source_dataset": "Copernicus DEM (Wayanad_DEM_UTM43N.tif)",
        "description": (
            "Mean elevation from valid DEM pixels, weighted by "
            "intersection area with the boundary."
        ),
    },
    "minimum_elevation_metres": {
        "unit": "metres",
        "kind": "measured",
        "source_dataset": "Copernicus DEM (Wayanad_DEM_UTM43N.tif)",
        "description": "Minimum elevation among valid DEM pixels in the boundary.",
    },
    "maximum_elevation_metres": {
        "unit": "metres",
        "kind": "measured",
        "source_dataset": "Copernicus DEM (Wayanad_DEM_UTM43N.tif)",
        "description": "Maximum elevation among valid DEM pixels in the boundary.",
    },
    "elevation_data_coverage_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Copernicus DEM (Wayanad_DEM_UTM43N.tif)",
        "description": (
            "Share of the development boundary covered by valid DEM data."
        ),
    },
    "flat_terrain_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect and slope rasters",
        "description": (
            "Share of valid aspect/slope raster area with slope at or "
            "below the flat-terrain threshold."
        ),
    },
    "north_aspect_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect raster (Wayanad_Aspect_Corrected.tif)",
        "description": "Share of directional area facing north.",
    },
    "east_aspect_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect raster (Wayanad_Aspect_Corrected.tif)",
        "description": "Share of directional area facing east.",
    },
    "south_aspect_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect raster (Wayanad_Aspect_Corrected.tif)",
        "description": "Share of directional area facing south.",
    },
    "west_aspect_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect raster (Wayanad_Aspect_Corrected.tif)",
        "description": "Share of directional area facing west.",
    },
    "aspect_data_coverage_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Derived aspect raster (Wayanad_Aspect_Corrected.tif)",
        "description": (
            "Share of the development boundary covered by valid aspect "
            "and slope raster data."
        ),
    },
    "mean_ndvi_change": {
        "unit": "NDVI units (dimensionless)",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Mean NDVI(later date) minus NDVI(earlier date) for valid "
            "pixels inside the boundary."
        ),
    },
    "median_ndvi_change": {
        "unit": "NDVI units (dimensionless)",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Median NDVI change for valid pixels inside the boundary."
        ),
    },
    "negative_ndvi_change_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Share of valid pixels with NDVI change below the negative "
            "threshold."
        ),
    },
    "near_zero_ndvi_change_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Share of valid pixels with NDVI change inside the "
            "near-zero threshold range."
        ),
    },
    "positive_ndvi_change_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Share of valid pixels with NDVI change above the positive "
            "threshold."
        ),
    },
    "ndvi_change_data_coverage_percentage": {
        "unit": "percent",
        "kind": "measured",
        "source_dataset": "Sentinel-2 NDVI change raster",
        "description": (
            "Share of boundary raster pixels with valid NDVI change data."
        ),
    },
    "development_type": {
        "unit": "category",
        "kind": "categorical_input",
        "source_dataset": "Request parameter",
        "description": "Development activity type supplied to the extractor.",
    },
}


def _number(value: Any) -> float | None:
    """Convert a value to a finite float, or None if unavailable."""
    if value is None:
        return None

    try:
        result = float(value)
    except (TypeError, ValueError):
        return None

    if result != result or result in (float("inf"), float("-inf")):
        return None

    return result


def _percentage(value: Any) -> float | None:
    """Validate a percentage before including it as a feature."""
    result = _number(value)

    if result is None:
        return None

    if result < 0 or result > 100:
        return None

    return result


def _extract_features(
    analysis: dict,
    development_type: str,
) -> dict:
    tree = analysis.get("tree_cover") or {}
    slope = analysis.get("slope") or {}
    elevation = analysis.get("elevation") or {}
    aspect = analysis.get("aspect") or {}

    aspect_percentages = (
        aspect.get("direction_percentages_of_directional_area") or {}
    )

    features = {
        "development_area_hectares": _number(
            analysis.get("development_area_hectares")
        ),

        "tree_cover_percentage": _percentage(
            tree.get("tree_cover_percentage_of_valid_area")
        ),
        "tree_cover_data_coverage_percentage": _percentage(
            tree.get("data_coverage_percentage")
        ),

        "steep_terrain_percentage": _percentage(
            slope.get("steep_terrain_percentage_of_valid_area")
        ),
        "slope_data_coverage_percentage": _percentage(
            slope.get("data_coverage_percentage")
        ),

        "mean_elevation_metres": _number(
            elevation.get("mean_elevation_metres")
        ),
        "minimum_elevation_metres": _number(
            elevation.get("minimum_elevation_metres")
        ),
        "maximum_elevation_metres": _number(
            elevation.get("maximum_elevation_metres")
        ),
        "elevation_data_coverage_percentage": _percentage(
            elevation.get("data_coverage_percentage")
        ),

        "flat_terrain_percentage": _percentage(
            aspect.get("flat_terrain_percentage_of_valid_area")
        ),

        "north_aspect_percentage": _percentage(
            aspect_percentages.get("north")
        ),
        "east_aspect_percentage": _percentage(
            aspect_percentages.get("east")
        ),
        "south_aspect_percentage": _percentage(
            aspect_percentages.get("south")
        ),
        "west_aspect_percentage": _percentage(
            aspect_percentages.get("west")
        ),
        "aspect_data_coverage_percentage": _percentage(
            aspect.get("data_coverage_percentage")
        ),

        "development_type": development_type,
    }

    return features


def _extract_ndvi_features(ndvi: dict | None) -> dict:
    """Reuse object-support NDVI change statistics as numeric features."""
    if not ndvi:
        return {name: None for name in NDVI_NUMERIC_FEATURES}

    completed = ndvi.get("status") == "ndvi_change_completed"

    return {
        "mean_ndvi_change": (
            _number(ndvi.get("mean_ndvi_change")) if completed else None
        ),
        "median_ndvi_change": (
            _number(ndvi.get("median_ndvi_change")) if completed else None
        ),
        "negative_ndvi_change_percentage": (
            _percentage(ndvi.get("negative_change_percent"))
            if completed else None
        ),
        "near_zero_ndvi_change_percentage": (
            _percentage(ndvi.get("near_zero_change_percent"))
            if completed else None
        ),
        "positive_ndvi_change_percentage": (
            _percentage(ndvi.get("positive_change_percent"))
            if completed else None
        ),
        "ndvi_change_data_coverage_percentage": _percentage(
            ndvi.get("valid_data_coverage_percent")
        ),
    }


def _build_source_datasets(analysis: dict, ndvi: dict | None) -> dict:
    tree = analysis.get("tree_cover") or {}
    slope = analysis.get("slope") or {}
    elevation = analysis.get("elevation") or {}
    aspect = analysis.get("aspect") or {}
    ndvi_data = ndvi or {}

    return {
        "saved_project_boundary": {
            "dataset": "Saved development project boundary",
            "source": "PostGIS development_projects.boundary (EPSG:4326)",
            "available": bool(analysis),
        },
        "tree_cover": {
            "dataset": "ESA WorldCover 2021 tree-cover class 10",
            "file": (
                tree.get("source_file")
                or "Wayanad_TreeCover_Aligned.tif"
            ),
            "available": bool(tree),
            "resolution_degrees": tree.get("raster_resolution_degrees"),
        },
        "slope": {
            "dataset": "Derived slope from Copernicus DEM",
            "file": (
                slope.get("source_file")
                or "Wayanad_Slope_Corrected.tif"
            ),
            "available": bool(slope),
            "resolution_metres": slope.get("raster_resolution_metres"),
            "slope_threshold_degrees": slope.get(
                "slope_threshold_degrees"
            ),
        },
        "elevation": {
            "dataset": "Copernicus DEM",
            "file": (
                elevation.get("source_file")
                or "Wayanad_DEM_UTM43N.tif"
            ),
            "available": bool(elevation),
            "resolution_metres": elevation.get(
                "raster_resolution_metres"
            ),
        },
        "aspect": {
            "dataset": "Derived aspect from DEM and slope",
            "file": (
                aspect.get("source_file")
                or "Wayanad_Aspect_Corrected.tif"
            ),
            "available": bool(aspect),
            "resolution_metres": aspect.get("raster_resolution_metres"),
        },
        "ndvi_change": {
            "dataset": "Sentinel-2 Level-2A NDVI change",
            "file": (
                ndvi_data.get("source_file")
                or "NDVI_Change_2025_minus_2023.tif"
            ),
            "available": bool(ndvi_data),
            "data_source": ndvi_data.get("data_source"),
            "raster_crs": ndvi_data.get("raster_crs"),
            "resolution_metres": ndvi_data.get(
                "raster_resolution_metres"
            ),
            "observation_dates": ndvi_data.get("observation_dates"),
            "status": ndvi_data.get("status"),
        },
    }


def _ndvi_summary(ndvi: dict | None) -> dict | None:
    if not ndvi:
        return None

    keys = [
        "status",
        "observation_dates",
        "change_definition",
        "near_zero_threshold_ndvi",
        "classification_rules",
        "minimum_valid_coverage_percent",
        "raster_resolution_metres",
        "raster_crs",
        "source_file",
        "data_source",
        "valid_pixel_count",
        "total_boundary_pixel_count",
        "valid_data_coverage_percent",
        "valid_area_hectares",
        "mean_ndvi_change",
        "median_ndvi_change",
        "negative_change_percent",
        "near_zero_change_percent",
        "positive_change_percent",
        "warning",
    ]

    return {
        key: ndvi.get(key)
        for key in keys
        if key in ndvi
    }


def extract_development_features(
    geometry_geojson: dict,
    development_type: str = "road_construction",
) -> dict:
    """
    Extract model-ready features for a proposed development.

    Parameters
    ----------
    geometry_geojson:
        GeoJSON Polygon or MultiPolygon representing the development area.
    development_type:
        Supported activity type.

    Returns
    -------
    dict:
        Feature schema, extracted features, units, source datasets,
        observation dates, missing features, data limitations and warnings.

    Note
    ----
    This function does not make a prediction. A trained and evaluated
    model is required for that.
    """

    if development_type not in SUPPORTED_ACTIVITIES:
        raise ValueError(
            f"Unsupported development type: {development_type}. "
            f"Supported types: {sorted(SUPPORTED_ACTIVITIES)}"
        )

    if not isinstance(geometry_geojson, dict):
        raise ValueError("Development geometry must be a GeoJSON object.")

    try:
        geometry = shape(geometry_geojson)
    except Exception as exc:
        raise ValueError(
            "Development geometry is not valid GeoJSON."
        ) from exc

    if geometry.is_empty or not geometry.is_valid:
        raise ValueError("Development boundary is empty or invalid.")

    if geometry.area <= 0:
        raise ValueError("Development boundary has zero area.")

    limitations = []

    analysis = {}
    environment_error = None

    try:
        analysis = analyze_environment(geometry_geojson)
    except FileNotFoundError as exc:
        environment_error = str(exc)
        limitations.append(
            "Environmental raster analysis was unavailable: "
            f"{environment_error}"
        )

    ndvi = None
    ndvi_error = None

    try:
        ndvi = analyze_ndvi_change(geometry_geojson)
    except (FileNotFoundError, ValueError) as exc:
        ndvi_error = str(exc)

    if ndvi_error:
        limitations.append(
            f"NDVI change analysis was unavailable: {ndvi_error}"
        )
    elif ndvi and ndvi.get("status") != "ndvi_change_completed":
        limitations.append(
            ndvi.get("warning")
            or (
                "NDVI change statistics are unavailable for this "
                "boundary because valid-data coverage is insufficient."
            )
        )

    features = _extract_features(
        analysis,
        development_type,
    )
    features.update(_extract_ndvi_features(ndvi))

    missing_features = [
        name
        for name in NUMERIC_FEATURES
        if features.get(name) is None
    ]

    coverage = {
        "tree_cover": features[
            "tree_cover_data_coverage_percentage"
        ],
        "slope": features[
            "slope_data_coverage_percentage"
        ],
        "elevation": features[
            "elevation_data_coverage_percentage"
        ],
        "aspect": features[
            "aspect_data_coverage_percentage"
        ],
        "ndvi_change": features[
            "ndvi_change_data_coverage_percentage"
        ],
    }

    for layer, percentage in coverage.items():
        if percentage is None:
            limitations.append(
                f"{layer} coverage could not be determined."
            )
        elif percentage < 80:
            limitations.append(
                f"{layer} data coverage is below 80%."
            )

    limitations.append(
        "Tree-cover overlap measures mapped vegetation exposure, "
        "not confirmed vegetation removal."
    )

    limitations.append(
        "Terrain features are derived from approximately 90 m "
        "resolution rasters."
    )

    limitations.append(
        "Observation dates for the terrain rasters are not recorded in "
        "the available raster metadata."
    )

    if ndvi:
        for item in ndvi.get("limitations") or []:
            if item not in limitations:
                limitations.append(item)

    limitations.append(
        "No trained and validated prediction model currently exists. "
        "These features are descriptive model inputs only; no prediction, "
        "classification or risk probability is produced."
    )

    ndvi_dates = (ndvi or {}).get("observation_dates") or None

    observation_dates = {
        "ndvi_change": ndvi_dates,
        "esa_worldcover_tree_cover": "2021",
        "terrain_rasters": None,
    }

    feature_units = {
        name: FEATURE_METADATA[name]["unit"]
        for name in MODEL_FEATURES
    }

    feature_details = [
        {
            "name": name,
            "value": features.get(name),
            "unit": FEATURE_METADATA[name]["unit"],
            "kind": FEATURE_METADATA[name]["kind"],
            "source_dataset": FEATURE_METADATA[name][
                "source_dataset"
            ],
            "description": FEATURE_METADATA[name]["description"],
        }
        for name in MODEL_FEATURES
    ]

    measured_features = [
        name
        for name in NUMERIC_FEATURES
        if FEATURE_METADATA[name]["kind"] == "measured"
    ]

    derived_features = [
        name
        for name in NUMERIC_FEATURES
        if FEATURE_METADATA[name]["kind"] == "derived"
    ]

    return {
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "development_type": development_type,
        "features": features,
        "feature_names": MODEL_FEATURES,
        "feature_units": feature_units,
        "feature_details": feature_details,
        "feature_metadata": FEATURE_METADATA,
        "measured_features": measured_features,
        "derived_features": derived_features,
        "categorical_features": CATEGORICAL_FEATURES,
        "missing_features": missing_features,
        "data_coverage": coverage,
        "source_datasets": _build_source_datasets(analysis, ndvi),
        "observation_dates": observation_dates,
        "ndvi_change": _ndvi_summary(ndvi),
        "warnings": limitations,
        "data_limitations": limitations,
        "prediction_available": False,
        "prediction_status": (
            "Feature extraction completed. No trained and validated "
            "prediction model currently exists, so no prediction or "
            "risk probability is produced."
        ),
    }
