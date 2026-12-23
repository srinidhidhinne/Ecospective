import json

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.ml_features import extract_development_features


router = APIRouter(
    prefix="/api/v1/projects",
    tags=["ML Features"],
)


@router.get("/{project_id}/ml-features")
def ml_features(
    project_id: int,
    development_type: str = Query(
        default="road_construction",
        min_length=1,
        max_length=100,
    ),
    db: Session = Depends(get_db),
):
    """
    Read-only environmental feature extraction for a saved project boundary.

    Returns measured and derived features, units, source datasets,
    observation dates, missing features and data limitations.
    No prediction is made because no trained and validated model exists.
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

    try:
        results = extract_development_features(
            json.loads(project["boundary"]),
            development_type,
        )

        return {
            "project_id": project["id"],
            "project_name": project["name"],
            "status": "features_extracted",
            **results,
        }

    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=503,
            detail=str(exc),
        ) from exc

    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=str(exc),
        ) from exc
