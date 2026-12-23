"""
ECOSPECTIVE unsupervised anomaly detection feasibility assessment.

This module evaluates whether the currently available data can support a
defensible Isolation Forest experiment for environmental anomaly screening.

The answer for the current ECOSPECTIVE data is no. No model is trained and
no anomaly scores are produced. Anomaly scores must never be described as
landslide probabilities, disaster predictions, or validated environmental
risk.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError


PROJECT_ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = PROJECT_ROOT / "data"

NDVI_GRID_FILE = DATA_DIR / "sentinel2" / "processed" / "NDVI_Spatial_Grid.geojson"
NDVI_REPORT_FILE = DATA_DIR / "sentinel2" / "processed" / "NDVI_Spatial_Analysis_Report.json"
NDVI_STATS_FILE = DATA_DIR / "sentinel2" / "processed" / "NDVI_Change_Exploratory_Statistics.json"
GHSL_REPORT_FILE = DATA_DIR / "ghsl" / "processed" / "GHSL_Change_Report.json"

# Conservative engineering screening thresholds for a project-level
# multivariate anomaly experiment. These are not statistical guarantees.
MIN_INDEPENDENT_PROJECT_RECORDS = 100
MIN_REGIONS = 2
MAX_MISSING_FRACTION = 0.05
MAX_ABS_CORRELATION = 0.85


def _json_number(value: Any) -> float | None:
    if value is None:
        return None

    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def assess_anomaly_feasibility(
    *,
    project_count: int,
    distinct_project_centroids: int,
    project_regions: list[str],
    stored_project_feature_records: int = 0,
    project_feature_names: list[str] | None = None,
    missing_value_count: int | None = None,
    total_feature_cells: int | None = None,
    max_abs_pairwise_correlation: float | None = None,
    preprocessing_pipeline_ready: bool = False,
    spatial_blocks_defined: bool = False,
    route_count: int = 0,
    route_project_count: int = 0,
    ndvi_grid_total_cells: int = 0,
    ndvi_grid_valid_cells: int = 0,
    ndvi_grid_feature_names: list[str] | None = None,
    raster_pixel_count: int | None = None,
    ghsl_cells: int | None = None,
) -> dict:
    """
    Assess whether a defensible Isolation Forest experiment is feasible.

    The assessment is read-only and descriptive. It never trains a model.
    """
    project_feature_names = list(project_feature_names or [])
    ndvi_grid_feature_names = list(ndvi_grid_feature_names or [])
    regions = sorted(set(project_regions or []))

    duplicate_centroid_count = max(
        0, int(project_count) - int(distinct_project_centroids)
    )

    sample_size_passed = (
        int(project_count) >= MIN_INDEPENDENT_PROJECT_RECORDS
        and int(stored_project_feature_records)
        >= MIN_INDEPENDENT_PROJECT_RECORDS
    )

    independence_passed = (
        sample_size_passed
        and duplicate_centroid_count == 0
        and len(regions) >= MIN_REGIONS
    )

    if missing_value_count is None or not total_feature_cells:
        missing_values_passed = None
        missing_fraction = None
        missing_detail = (
            "No stored project-level feature table exists. Missingness "
            "cannot be measured across a training set."
        )
    else:
        missing_fraction = missing_value_count / total_feature_cells
        missing_values_passed = missing_fraction <= MAX_MISSING_FRACTION
        missing_detail = (
            f"{missing_value_count} of {total_feature_cells} feature cells "
            f"are missing ({missing_fraction * 100:.2f}%)."
        )

    if max_abs_pairwise_correlation is None:
        correlation_passed = None
        correlation_detail = (
            "Feature correlation cannot be estimated with the current "
            "sample. Terrain features share overlapping 90 m rasters, so "
            "strong correlation is expected. The 1 km NDVI grid has only "
            "one substantive environmental feature."
        )
    else:
        correlation_passed = (
            max_abs_pairwise_correlation <= MAX_ABS_CORRELATION
        )
        correlation_detail = (
            "Maximum absolute pairwise correlation: "
            f"{max_abs_pairwise_correlation:.3f}."
        )

    spatial_bias_passed = len(regions) >= MIN_REGIONS and spatial_blocks_defined
    spatial_detail = (
        f"{len(regions)} region(s) represented: "
        f"{', '.join(regions) if regions else 'none'}. "
        + (
            "Spatial cross-validation blocks are defined."
            if spatial_blocks_defined
            else "Spatial blocks for cross-validation are not defined, and "
            "the current project records come from one district with "
            "overlapping environmental conditions and one NDVI season pair."
        )
    )

    checks = {
        "sample_size": {
            "passed": sample_size_passed,
            "minimum_independent_project_records": MIN_INDEPENDENT_PROJECT_RECORDS,
            "project_records": int(project_count),
            "stored_feature_records": int(stored_project_feature_records),
            "detail": (
                f"{int(project_count)} saved project record(s) exist and "
                f"{int(stored_project_feature_records)} stored feature "
                f"record(s) exist. The screening threshold is "
                f"{MIN_INDEPENDENT_PROJECT_RECORDS} independent project "
                "records. Individual raster pixels and grid cells are not "
                "counted as development projects."
            ),
        },
        "independence": {
            "passed": independence_passed,
            "distinct_project_centroids": int(distinct_project_centroids),
            "duplicate_centroid_count": duplicate_centroid_count,
            "regions": regions,
            "detail": (
                f"{int(project_count)} project(s) have "
                f"{int(distinct_project_centroids)} distinct centroid(s). "
                f"{duplicate_centroid_count} duplicate centroid location(s) "
                "were found. Adjacent raster pixels and 1 km grid cells are "
                "spatially dependent and are not independent projects."
            ),
        },
        "missing_values": {
            "passed": missing_values_passed,
            "missing_value_count": missing_value_count,
            "missing_fraction": missing_fraction,
            "detail": missing_detail,
        },
        "feature_scaling": {
            "passed": preprocessing_pipeline_ready,
            "detail": (
                "A reproducible scaling pipeline (for example StandardScaler "
                "fit on training data only) is required before training. "
                "No pipeline is fitted or saved because no model is trained."
                if not preprocessing_pipeline_ready
                else "A documented preprocessing pipeline is ready."
            ),
        },
        "correlated_features": {
            "passed": correlation_passed,
            "maximum_absolute_pairwise_correlation": max_abs_pairwise_correlation,
            "detail": correlation_detail,
        },
        "spatial_bias": {
            "passed": spatial_bias_passed,
            "region_count": len(regions),
            "spatial_blocks_defined": spatial_blocks_defined,
            "detail": spatial_detail,
        },
    }

    blocking_gaps = [
        (
            f"Only {int(project_count)} saved development project(s) exist "
            f"across {len(regions)} region(s), with "
            f"{int(stored_project_feature_records)} stored project-level "
            "feature records. This is below the conservative minimum of "
            f"{MIN_INDEPENDENT_PROJECT_RECORDS} independent project records."
        ),
        (
            "No stored project-level feature table exists. Features are "
            "calculated on demand for one boundary at a time, so missing "
            "values, distributions, duplicates and feature correlations "
            "cannot be audited across a training set."
        ),
        (
            "Raster pixels, the 1 km NDVI grid cells and district-wide "
            "summary cells are spatial measurement units, not independent "
            "development projects. Treating them as project samples would "
            "be pseudoreplication and would invent development observations."
        ),
        (
            f"The 1 km NDVI grid has {int(ndvi_grid_valid_cells)} valid "
            f"cell(s) with sufficient coverage out of "
            f"{int(ndvi_grid_total_cells)} intersecting cell(s), but only "
            f"{len(ndvi_grid_feature_names)} substantive environmental "
            "feature(s). Adjacent cells are spatially autocorrelated, and "
            "one feature does not support a defensible multivariate "
            "anomaly model."
        ),
        (
            "Project-level features share overlapping 90 m terrain rasters "
            "(elevation, slope, aspect) and land-cover data. Correlation "
            "screening and feature selection cannot be completed with the "
            "current sample."
        ),
        (
            "No verified outcome records exist for validation. An anomaly "
            "score cannot be validated against landslides, construction, or "
            "environmental damage with the current data."
        ),
        (
            f"Spatial bias is high: {len(regions)} region(s), one district "
            "pilot, small project boundaries, and a single two-date NDVI "
            "comparison. There is no multi-region or multi-season sample "
            "for geographic or temporal validation."
        ),
    ]

    future_training_requirements = [
        (
            f"Collect at least {MIN_INDEPENDENT_PROJECT_RECORDS} independent "
            "closed development project records, preferably several "
            "hundred, across at least two distinct regions or environmental "
            "contexts. Document inclusion criteria and remove duplicate or "
            "overlapping boundaries."
        ),
        (
            "Store a versioned project-level feature table using the fixed "
            "feature schema from the ML feature extractor, including "
            "extraction date, source raster versions and observation dates. "
            "Report per-feature missingness and define a missing-value rule."
        ),
        (
            "Screen features for collinearity with a correlation matrix and "
            "variance inflation factors. Keep a documented feature list, "
            "scale features with a saved preprocessing pipeline fitted only "
            "on training data, and record all model parameters and random "
            "seeds for reproducibility."
        ),
        (
            "Define and run spatially blocked or region-held-out validation, "
            "report parameter sensitivity and score stability, and compare "
            "against simple descriptive baselines."
        ),
        (
            "If anomaly scores are ever presented as hazard or damage "
            "indicators, obtain independent verified outcome data and "
            "external validation. No such data exists now."
        ),
        (
            "Keep any anomaly experiment separate from the existing 60/40 "
            "sensitivity heuristic. Never describe anomaly scores as "
            "landslide probabilities, disaster predictions, or validated "
            "environmental risk."
        ),
    ]

    interpretation_limits = [
        (
            "Anomaly scores from an Isolation Forest are relative "
            "statistical outliers in the feature space. They are not "
            "landslide probabilities, disaster predictions, forecasts or "
            "validated environmental risk."
        ),
        (
            "NDVI change describes vegetation greenness change between two "
            "observation dates. It does not prove deforestation, "
            "construction or environmental damage."
        ),
        (
            "Any future anomaly output must remain separate from the "
            "existing 60/40 environmental sensitivity heuristic."
        ),
    ]

    supported = all(
        check["passed"] is True
        for check in checks.values()
    )

    return {
        "experiment": "unsupervised_environmental_anomaly_detection",
        "method_evaluated": "IsolationForest",
        "supported": supported,
        "decision": (
            "feasible_for_experiment_review"
            if supported
            else "not_feasible_with_current_data"
        ),
        "model_trained": False,
        "prediction_available": False,
        "anomaly_scores_produced": False,
        "summary": (
            "Current ECOSPECTIVE data do not support a statistically "
            "defensible Isolation Forest experiment. No model was trained "
            "and no anomaly scores were produced."
            if not supported
            else "The supplied facts meet the screening checks. No model "
            "is trained by this assessment function."
        ),
        "screening_thresholds": {
            "minimum_independent_project_records": MIN_INDEPENDENT_PROJECT_RECORDS,
            "minimum_regions": MIN_REGIONS,
            "maximum_missing_fraction": MAX_MISSING_FRACTION,
            "maximum_absolute_pairwise_correlation": MAX_ABS_CORRELATION,
            "note": (
                "These are conservative engineering screening thresholds, "
                "not statistical guarantees."
            ),
        },
        "checks": checks,
        "available_observations": {
            "project_records": int(project_count),
            "distinct_project_centroids": int(distinct_project_centroids),
            "project_regions": regions,
            "stored_project_feature_records": int(stored_project_feature_records),
            "project_feature_names": project_feature_names,
            "route_records": int(route_count),
            "route_projects": int(route_project_count),
            "ndvi_grid_total_cells": int(ndvi_grid_total_cells),
            "ndvi_grid_valid_cells": int(ndvi_grid_valid_cells),
            "ndvi_grid_feature_names": ndvi_grid_feature_names,
            "ndvi_raster_valid_pixels": raster_pixel_count,
            "ghsl_cells": ghsl_cells,
            "raster_pixels_used_as_projects": False,
            "grid_cells_used_as_projects": False,
        },
        "blocking_gaps": blocking_gaps,
        "future_training_requirements": future_training_requirements,
        "interpretation_limits": interpretation_limits,
    }


def _read_json(path: Path) -> dict:
    if not path.exists():
        return {}

    import json

    try:
        with path.open("r", encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, json.JSONDecodeError):
        return {}

    return data if isinstance(data, dict) else {}


def _read_ndvi_grid(path: Path) -> tuple[int, int, list[str]]:
    if not path.exists():
        return 0, 0, []

    import json

    try:
        with path.open("r", encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, json.JSONDecodeError):
        return 0, 0, []

    features = data.get("features") if isinstance(data, dict) else None

    if not isinstance(features, list):
        return 0, 0, []

    total_cells = len(features)
    valid_cells = 0
    observed_property_names: set[str] = set()

    for feature in features:
        properties = (
            feature.get("properties")
            if isinstance(feature, dict)
            else None
        ) or {}

        observed_property_names.update(properties.keys())

        coverage = _json_number(properties.get("valid_coverage_percent"))
        mean_change = _json_number(properties.get("mean_ndvi_change"))

        if coverage is not None and coverage >= 50.0 and mean_change is not None:
            valid_cells += 1

    # Only mean_ndvi_change is an environmental variable. Coverage is a
    # data-quality field, so it is not counted as an environmental feature.
    environmental_feature_names = (
        ["mean_ndvi_change"]
        if "mean_ndvi_change" in observed_property_names
        else []
    )

    return total_cells, valid_cells, environmental_feature_names


def collect_current_observations(db=None) -> dict:
    """
    Read the current project, route, NDVI and GHSL facts without writing data.
    """
    database_error = None
    project_count = 0
    distinct_centroids = 0
    regions: list[str] = []
    route_count = 0
    route_project_count = 0

    try:
        if db is None:
            from app.db import engine

            connection = engine.connect()
            close_connection = True
        else:
            connection = db
            close_connection = False

        try:
            project_row = connection.execute(
                text("""
                    SELECT
                        COUNT(*) AS project_count,
                        COUNT(
                            DISTINCT ST_AsText(ST_Centroid(boundary))
                        ) AS distinct_centroids
                    FROM development_projects
                """)
            ).mappings().one()

            project_count = int(project_row["project_count"] or 0)
            distinct_centroids = int(
                project_row["distinct_centroids"] or 0
            )

            region_rows = connection.execute(
                text("""
                    SELECT DISTINCT region
                    FROM development_projects
                    WHERE region IS NOT NULL
                    ORDER BY region
                """)
            ).scalars().all()
            regions = [str(region) for region in region_rows]

            try:
                route_row = connection.execute(
                    text("""
                        SELECT
                            COUNT(*) AS route_count,
                            COUNT(DISTINCT project_id) AS route_projects
                        FROM proposed_routes
                    """)
                ).mappings().one()

                route_count = int(route_row["route_count"] or 0)
                route_project_count = int(
                    route_row["route_projects"] or 0
                )
            except SQLAlchemyError:
                route_count = 0
                route_project_count = 0
        finally:
            if close_connection:
                connection.close()
    except SQLAlchemyError as exc:
        database_error = str(exc)

    total_cells, valid_cells, grid_features = _read_ndvi_grid(
        NDVI_GRID_FILE
    )

    ndvi_stats = _read_json(NDVI_STATS_FILE)
    raster_pixel_count = ndvi_stats.get("common_valid_pixels")

    ghsl_report = _read_json(GHSL_REPORT_FILE)
    ghsl_cells = ghsl_report.get("common_valid_cells")

    try:
        from app.services.ml_features import MODEL_FEATURES

        project_feature_names = list(MODEL_FEATURES)
    except Exception:
        project_feature_names = []

    return {
        "project_count": project_count,
        "distinct_project_centroids": distinct_centroids,
        "project_regions": regions,
        "stored_project_feature_records": 0,
        "project_feature_names": project_feature_names,
        "missing_value_count": None,
        "total_feature_cells": None,
        "max_abs_pairwise_correlation": None,
        "preprocessing_pipeline_ready": False,
        "spatial_blocks_defined": False,
        "route_count": route_count,
        "route_project_count": route_project_count,
        "ndvi_grid_total_cells": total_cells,
        "ndvi_grid_valid_cells": valid_cells,
        "ndvi_grid_feature_names": grid_features,
        "raster_pixel_count": (
            int(raster_pixel_count)
            if raster_pixel_count is not None else None
        ),
        "ghsl_cells": (
            int(ghsl_cells) if ghsl_cells is not None else None
        ),
        "database_error": database_error,
    }


def assess_current_anomaly_feasibility(db=None) -> dict:
    """
    Build the feasibility assessment from the current read-only data sources.
    """
    facts = collect_current_observations(db)
    database_error = facts.pop("database_error", None)
    assessment = assess_anomaly_feasibility(**facts)

    if database_error:
        assessment["blocking_gaps"].insert(
            0,
            "Project database could not be read during this assessment: "
            f"{database_error}",
        )

    assessment["input_snapshot"] = facts
    return assessment
