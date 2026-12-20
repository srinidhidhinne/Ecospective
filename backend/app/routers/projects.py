import json

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_db
from app.schemas import ProjectCreate

router = APIRouter(prefix="/api/v1/projects", tags=["Development Projects"])


def project_from_row(row) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "region": row.region,
        "boundary": json.loads(row.boundary),
        "created_at": row.created_at.isoformat(),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)):
    try:
        row = db.execute(
            text("""
                INSERT INTO development_projects
                    (name, description, region, boundary)
                VALUES
                    (
                        :name,
                        :description,
                        :region,
                        ST_Multi(
                            ST_SetSRID(
                                ST_GeomFromGeoJSON(:boundary),
                                4326
                            )
                        )
                    )
                RETURNING
                    id, name, description, region,
                    ST_AsGeoJSON(boundary) AS boundary,
                    created_at
            """),
            {
                "name": payload.name,
                "description": payload.description,
                "region": payload.region,
                "boundary": json.dumps(payload.boundary),
            },
        ).mappings().one()

        db.commit()
        return {
            **dict(row),
            "boundary": json.loads(row["boundary"]),
            "created_at": row["created_at"].isoformat(),
        }
    except SQLAlchemyError as exc:
        db.rollback()
        raise HTTPException(
            status_code=422,
            detail="The boundary could not be stored. Check that the GeoJSON coordinates form a valid polygon.",
        ) from exc


@router.get("")
def list_projects(db: Session = Depends(get_db)):
    rows = db.execute(
        text("""
            SELECT id, name, description, region,
                   ST_AsGeoJSON(boundary) AS boundary, created_at
            FROM development_projects
            ORDER BY created_at DESC
        """)
    ).mappings().all()

    return [
        {
            **dict(row),
            "boundary": json.loads(row["boundary"]),
            "created_at": row["created_at"].isoformat(),
        }
        for row in rows
    ]


@router.get("/{project_id}")
def get_project(project_id: int, db: Session = Depends(get_db)):
    row = db.execute(
        text("""
            SELECT id, name, description, region,
                   ST_AsGeoJSON(boundary) AS boundary, created_at
            FROM development_projects
            WHERE id = :project_id
        """),
        {"project_id": project_id},
    ).mappings().first()

    if row is None:
        raise HTTPException(status_code=404, detail="Project not found.")

    return {
        **dict(row),
        "boundary": json.loads(row["boundary"]),
        "created_at": row["created_at"].isoformat(),
    }


@router.get("/{project_id}/spatial-summary", tags=["Spatial Analysis"])
def get_project_spatial_summary(project_id: int, db: Session = Depends(get_db)):
    """Calculate basic spatial measurements from the stored PostGIS geometry."""
    row = db.execute(
        text("""
            SELECT
                id,
                name,
                ST_IsValid(boundary) AS geometry_valid,
                ST_Area(boundary::geography) AS area_square_meters,
                ST_Perimeter(boundary::geography) AS perimeter_meters,
                ST_X(ST_Centroid(boundary)) AS centroid_longitude,
                ST_Y(ST_Centroid(boundary)) AS centroid_latitude,
                ST_XMin(Box3D(boundary)) AS min_longitude,
                ST_YMin(Box3D(boundary)) AS min_latitude,
                ST_XMax(Box3D(boundary)) AS max_longitude,
                ST_YMax(Box3D(boundary)) AS max_latitude
            FROM development_projects
            WHERE id = :project_id
        """),
        {"project_id": project_id},
    ).mappings().first()

    if row is None:
        raise HTTPException(status_code=404, detail="Project not found.")

    area = float(row["area_square_meters"])
    perimeter = float(row["perimeter_meters"])

    return {
        "project_id": row["id"],
        "project_name": row["name"],
        "geometry_valid": row["geometry_valid"],
        "area_square_meters": round(area, 2),
        "area_hectares": round(area / 10000, 4),
        "area_square_kilometers": round(area / 1000000, 6),
        "perimeter_meters": round(perimeter, 2),
        "centroid": {
            "longitude": row["centroid_longitude"],
            "latitude": row["centroid_latitude"],
        },
        "bounding_box": {
            "min_longitude": row["min_longitude"],
            "min_latitude": row["min_latitude"],
            "max_longitude": row["max_longitude"],
            "max_latitude": row["max_latitude"],
        },
        "measurement_method": "PostGIS geography calculations using geodesic measurements."
    }
