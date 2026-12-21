
"""
ECOSPECTIVE ML Feature Extraction

Extracts numerical features from a proposed development boundary
using the existing environmental GIS analysis service.

These features are model inputs, not confirmed environmental damage.
"""

from typing import Any

from app.services.environmental_analysis import analyze_environment


FEATURE_SCHEMA_VERSION = "1.0"

SUPPORTED_ACTIVITIES = {
    "road_construction",
}

# Keep this order stable. Training and prediction must use the same
# feature names and ordering.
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
]

CATEGORICAL_FEATURES = [
    "development_type",
]

MODEL_FEATURES = NUMERIC_FEATURES + CATEGORICAL_FEATURES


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
        Feature schema, extracted features, data availability and warnings.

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

    analysis = analyze_environment(geometry_geojson)

    features = _extract_features(
        analysis,
        development_type,
    )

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
    }

    warnings = []

    for layer, percentage in coverage.items():
        if percentage is None:
            warnings.append(
                f"{layer} coverage could not be determined."
            )
        elif percentage < 80:
            warnings.append(
                f"{layer} data coverage is below 80%."
            )

    warnings.append(
        "Tree-cover overlap measures mapped vegetation exposure, "
        "not confirmed vegetation removal."
    )

    warnings.append(
        "Terrain features are derived from approximately 90 m "
        "resolution rasters."
    )

    return {
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "development_type": development_type,
        "features": features,
        "feature_names": MODEL_FEATURES,
        "missing_features": missing_features,
        "data_coverage": coverage,
        "warnings": warnings,
        "prediction_available": False,
        "prediction_status": (
            "Feature extraction completed. A trained and evaluated "
            "historical model is required before prediction."
        ),
    }
