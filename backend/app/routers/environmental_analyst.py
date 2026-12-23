import json

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.environmental_analysis import analyze_environment
from app.services.environmental_analyst import (
    generate_environmental_assessment,
)
from app.services.ml_features import extract_development_features
from app.services.ndvi_analysis import analyze_ndvi_change
from app.services.water_analysis import analyze_water_proximity


router = APIRouter(
    prefix="/api/v1/projects",
    tags=["Environmental Analyst"],
)


@router.get("/{project_id}/environmental-analyst")
def environmental_analyst(
    project_id: int,
    slope_threshold_degrees: float = Query(
        default=15,
        ge=0,
        le=90,
    ),
    db: Session = Depends(get_db),
):
    """
    Read-only evidence-grounded Environmental Analyst for a saved project.

    Uses actual results from environmental impact, NDVI change, water
    proximity, saved route analysis and ML feature extraction. Uses a
    deterministic evidence-based fallback when no LLM API key is configured.
    """
    project = db.execute(
        text("""
            SELECT
                id,
                name,
                ST_AsGeoJSON(boundary) AS boundary
            FROM development_projects
            WHERE id = :project_id
        """),
        {"project_id": project_id},
    ).mappings().first()

    if project is None:
        raise HTTPException(
            status_code=404,
            detail="Development project not found.",
        )

    boundary_geojson = json.loads(project["boundary"])
    input_errors: dict[str, str] = {}

    environmental_results = None
    try:
        environmental_results = analyze_environment(
            boundary_geojson,
            slope_threshold_degrees,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc
    except FileNotFoundError as exc:
        input_errors["environmental_impact"] = str(exc)

    water_results = None
    try:
        water_results = analyze_water_proximity(db, project_id)
        if water_results is None:
            input_errors["water_proximity"] = (
                "Water proximity result was not returned."
            )
    except SQLAlchemyError as exc:
        db.rollback()
        input_errors["water_proximity"] = (
            "Water proximity query failed. Check that the water_rivers "
            f"table exists. ({exc.__class__.__name__})"
        )

    ndvi_results = None
    try:
        ndvi_results = analyze_ndvi_change(boundary_geojson)
    except (FileNotFoundError, ValueError) as exc:
        input_errors["ndvi_change"] = str(exc)

    ml_results = None
    try:
        ml_results = extract_development_features(boundary_geojson)
    except (FileNotFoundError, ValueError) as exc:
        input_errors["ml_features"] = str(exc)

    route_results = []
    try:
        route_rows = db.execute(
            text("""
                SELECT
                    id AS route_id,
                    route_name,
                    slope_threshold_degrees,
                    analysis_results,
                    created_at
                FROM proposed_routes
                WHERE project_id = :project_id
                ORDER BY created_at DESC, id DESC
            """),
            {"project_id": project_id},
        ).mappings().all()

        for route in route_rows:
            analysis_results = route["analysis_results"]
            if isinstance(analysis_results, str):
                try:
                    analysis_results = json.loads(analysis_results)
                except json.JSONDecodeError:
                    analysis_results = {}

            route_results.append({
                "route_id": route["route_id"],
                "route_name": route["route_name"],
                "slope_threshold_degrees": route["slope_threshold_degrees"],
                "analysis_results": analysis_results,
                "created_at": (
                    route["created_at"].isoformat()
                    if route["created_at"] is not None else None
                ),
            })
    except SQLAlchemyError as exc:
        db.rollback()
        input_errors["route_analysis"] = (
            "Saved route records could not be read. "
            f"({exc.__class__.__name__})"
        )

    assessment = generate_environmental_assessment(
        project_id=project["id"],
        project_name=project["name"],
        environmental_impact=environmental_results,
        ndvi_change=ndvi_results,
        water_proximity=water_results,
        route_analysis=route_results,
        ml_features=ml_results,
        input_errors=input_errors,
    )

    return {
        "status": "assessment_generated",
        **assessment,
    }
