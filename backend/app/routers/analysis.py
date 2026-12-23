
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from shapely.errors import GEOSException
from shapely.geometry import shape
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.environmental_analysis import (
    analyze_environment,
    analyze_route_environment,
)
from app.services.water_analysis import analyze_water_proximity


router = APIRouter(
    prefix="/api/v1/projects",
    tags=["Environmental Analysis"],
)


class RouteAnalysisRequest(BaseModel):
    route: dict[str, Any] = Field(
        description=(
            "Proposed route as GeoJSON LineString or MultiLineString. "
            "Coordinates must be [longitude, latitude]."
        )
    )

    route_name: str = Field(
        default="Proposed Route",
        min_length=1,
        max_length=150,
    )


def validate_route_geometry(route_geojson: Any):
    """
    Validate GeoJSON route input and return a Shapely geometry.
    """

    if not isinstance(route_geojson, dict):
        raise ValueError("Route must be a GeoJSON object.")

    geometry_type = route_geojson.get("type")

    if geometry_type not in {"LineString", "MultiLineString"}:
        raise ValueError(
            "Route GeoJSON must have type LineString or MultiLineString."
        )

    if "coordinates" not in route_geojson:
        raise ValueError("Route GeoJSON must contain coordinates.")

    try:
        route_geometry = shape(route_geojson)
    except (TypeError, ValueError, AttributeError, GEOSException) as exc:
        raise ValueError(
            "Invalid GeoJSON route geometry or coordinates."
        ) from exc

    if route_geometry.is_empty:
        raise ValueError("Route geometry cannot be empty.")

    if not route_geometry.is_valid:
        raise ValueError("Route geometry is invalid.")

    if route_geometry.geom_type not in {
        "LineString",
        "MultiLineString",
    }:
        raise ValueError(
            "Route must be a LineString or MultiLineString."
        )

    if route_geometry.length <= 0:
        raise ValueError("Route length must be greater than zero.")

    coordinates = route_geojson["coordinates"]

    def validate_position(position):
        if not isinstance(position, (list, tuple)) or len(position) < 2:
            raise ValueError(
                "Each route coordinate must contain longitude and latitude."
            )

        longitude = position[0]
        latitude = position[1]

        if (
            not isinstance(longitude, (int, float))
            or isinstance(longitude, bool)
            or not isinstance(latitude, (int, float))
            or isinstance(latitude, bool)
        ):
            raise ValueError(
                "Longitude and latitude must be numeric."
            )

        if not (-180 <= longitude <= 180):
            raise ValueError(
                "Longitude must be between -180 and 180."
            )

        if not (-90 <= latitude <= 90):
            raise ValueError(
                "Latitude must be between -90 and 90."
            )

    if geometry_type == "LineString":
        if not isinstance(coordinates, list) or len(coordinates) < 2:
            raise ValueError(
                "LineString must contain at least two coordinate positions."
            )

        for position in coordinates:
            validate_position(position)

    else:
        if not isinstance(coordinates, list) or len(coordinates) == 0:
            raise ValueError(
                "MultiLineString must contain at least one LineString."
            )

        for line in coordinates:
            if not isinstance(line, list) or len(line) < 2:
                raise ValueError(
                    "Each MultiLineString component must contain "
                    "at least two coordinate positions."
                )

            for position in line:
                validate_position(position)

    return route_geometry


def analyze_route_water_proximity(
    db: Session,
    route_geojson: dict,
) -> dict:
    """
    Calculate nearest mapped river and river intersections.

    Route and river geometries are measured in EPSG:32643.
    """

    query = text("""
        WITH proposed_route AS (
            SELECT
                ST_Transform(
                    ST_SetSRID(
                        ST_GeomFromGeoJSON(:route),
                        4326
                    ),
                    32643
                ) AS geom
        ),
        river_distances AS (
            SELECT
                r.hyriv_id,
                ST_Distance(
                    p.geom,
                    r.geom
                ) AS distance_m,

                CASE
                    WHEN ST_Intersects(p.geom, r.geom)
                    THEN ST_Length(
                        ST_CollectionExtract(
                            ST_Intersection(p.geom, r.geom),
                            2
                        )
                    )
                    ELSE 0
                END AS intersection_length_m

            FROM proposed_route p
            LEFT JOIN water_rivers r ON TRUE
        )
        SELECT
            MIN(distance_m) AS nearest_river_distance_m,

            COUNT(*) FILTER (
                WHERE distance_m = 0
                  AND hyriv_id IS NOT NULL
            ) AS intersecting_river_features,

            COALESCE(
                SUM(intersection_length_m),
                0
            ) AS total_river_length_inside_m,

            (
                ARRAY_AGG(
                    hyriv_id
                    ORDER BY distance_m
                ) FILTER (
                    WHERE hyriv_id IS NOT NULL
                )
            )[1] AS nearest_river_id

        FROM river_distances
    """)

    result = db.execute(
        query,
        {"route": json.dumps(route_geojson)},
    ).mappings().one()

    distance = result["nearest_river_distance_m"]

    return {
        "nearest_river_id": result["nearest_river_id"],
        "nearest_river_distance_metres": (
            round(float(distance), 2)
            if distance is not None else None
        ),
        "intersecting_river_features": int(
            result["intersecting_river_features"]
        ),
        "total_river_length_inside_route_metres": round(
            float(result["total_river_length_inside_m"]),
            2,
        ),
        "analysis_method": (
            "PostGIS geometry distance and intersection calculations "
            "in EPSG:32643."
        ),
        "data_source": "HydroRIVERS v1.0",
        "limitations": [
            "HydroRIVERS may omit smaller streams and local drainage channels.",
            "Only mapped river features are considered.",
            "This is not a statutory river setback or regulatory clearance.",
        ],
    }


@router.get("/{project_id}/environmental-impact")
def environmental_impact(
    project_id: int,
    slope_threshold_degrees: float = Query(
        default=15,
        ge=0,
        le=90,
    ),
    db: Session = Depends(get_db),
):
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
        results = analyze_environment(
            json.loads(project["boundary"]),
            slope_threshold_degrees,
        )

        water_results = analyze_water_proximity(
            db,
            project_id,
        )

        return {
            "project_id": project["id"],
            "project_name": project["name"],
            "status": "analysis_completed",
            **results,
            "water": water_results,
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


@router.post("/{project_id}/route-analysis")
def route_analysis(
    project_id: int,
    payload: RouteAnalysisRequest,
    slope_threshold_degrees: float = Query(
        default=15,
        ge=0,
        le=90,
    ),
    db: Session = Depends(get_db),
):
    """
    Analyse a proposed route and permanently save its results.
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
        route_geometry = validate_route_geometry(payload.route)

        project_boundary = shape(
            json.loads(project["boundary"])
        )

        if not project_boundary.buffer(0.0000001).covers(
            route_geometry
        ):
            raise ValueError(
                "The entire proposed route must lie inside the "
                "selected development project boundary."
            )

        environmental_results = analyze_route_environment(
            payload.route,
            slope_threshold_degrees,
        )

        water_results = analyze_route_water_proximity(
            db,
            payload.route,
        )

        analysis_results = {
            "status": "route_analysis_completed",
            "project_id": project["id"],
            "project_name": project["name"],
            "route_geometry": payload.route,
            "route_length_metres": (
                environmental_results["route_length_metres"]
            ),
            "tree_cover": environmental_results["tree_cover"],
            "steep_slope": environmental_results["steep_slope"],
            "water": water_results,
            "limitations": environmental_results["limitations"],
        }

        insert_query = text("""
            INSERT INTO proposed_routes (
                project_id,
                route_name,
                route_geometry,
                slope_threshold_degrees,
                analysis_results
            )
            VALUES (
                :project_id,
                :route_name,
                ST_SetSRID(
                    ST_GeomFromGeoJSON(:route_geometry),
                    4326
                ),
                :slope_threshold,
                CAST(:analysis_results AS JSONB)
            )
            RETURNING
                id,
                created_at
        """)

        saved_route = db.execute(
            insert_query,
            {
                "project_id": project_id,
                "route_name": payload.route_name.strip(),
                "route_geometry": json.dumps(payload.route),
                "slope_threshold": slope_threshold_degrees,
                "analysis_results": json.dumps(
                    analysis_results,
                    default=str,
                ),
            },
        ).mappings().one()

        db.commit()

        return {
            **analysis_results,
            "route_id": saved_route["id"],
            "route_name": payload.route_name.strip(),
            "slope_threshold_degrees": slope_threshold_degrees,
            "created_at": saved_route["created_at"],
            "saved": True,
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

    except SQLAlchemyError as exc:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to save route analysis to the database.",
        ) from exc


@router.get("/{project_id}/routes")
def get_saved_routes(
    project_id: int,
    db: Session = Depends(get_db),
):
    """
    Retrieve all permanently saved routes for a project.
    """

    project = db.execute(
        text("""
            SELECT id, name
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
        routes = db.execute(
            text("""
                SELECT
                    id,
                    route_name,
                    ST_AsGeoJSON(route_geometry) AS route_geometry,
                    slope_threshold_degrees,
                    analysis_results,
                    created_at
                FROM proposed_routes
                WHERE project_id = :project_id
                ORDER BY created_at DESC, id DESC
            """),
            {"project_id": project_id},
        ).mappings().all()

        return {
            "project_id": project_id,
            "project_name": project["name"],
            "total_routes": len(routes),
            "routes": [
                {
                    "route_id": route["id"],
                    "route_name": route["route_name"],
                    "route_geometry": json.loads(
                        route["route_geometry"]
                    ),
                    "slope_threshold_degrees": (
                        route["slope_threshold_degrees"]
                    ),
                    "analysis_results": route["analysis_results"],
                    "created_at": route["created_at"],
                }
                for route in routes
            ],
        }

    except SQLAlchemyError as exc:
        raise HTTPException(
            status_code=500,
            detail="Unable to retrieve saved routes.",
        ) from exc
