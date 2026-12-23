import json

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.ndvi_analysis import analyze_ndvi_change


router = APIRouter(
    prefix="/api/v1/projects",
    tags=["NDVI Change Analysis"],
)


@router.get("/{project_id}/ndvi-change")
def ndvi_change(
    project_id: int,
    db: Session = Depends(get_db),
):
    """
    Read-only Sentinel-2 NDVI change analysis for a saved project boundary.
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
        results = analyze_ndvi_change(json.loads(project["boundary"]))

        return {
            "project_id": project["id"],
            "project_name": project["name"],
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
