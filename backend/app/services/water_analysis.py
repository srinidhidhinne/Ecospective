
from sqlalchemy import text
from sqlalchemy.orm import Session


def analyze_water_proximity(db: Session, project_id: int) -> dict:
    """
    Calculate the distance between a development project
    and the nearest mapped river in PostGIS.

    Project boundaries: EPSG:4326
    River network: EPSG:32643
    Distance units: metres
    """

    query = text("""
        WITH project AS (
            SELECT
                id,
                name,
                ST_Transform(boundary, 32643) AS boundary_utm
            FROM development_projects
            WHERE id = :project_id
        ),
        river_analysis AS (
            SELECT
                r.hyriv_id,
                ST_Distance(
                    p.boundary_utm,
                    r.geom
                ) AS distance_m,

                CASE
                    WHEN ST_Intersects(p.boundary_utm, r.geom)
                    THEN ST_Length(
                        ST_CollectionExtract(
                            ST_Intersection(p.boundary_utm, r.geom),
                            2
                        )
                    )
                    ELSE 0
                END AS intersection_length_m

            FROM project p
            CROSS JOIN water_rivers r
        )
        SELECT
            p.id AS project_id,
            p.name AS project_name,
            MIN(ra.distance_m) AS nearest_river_distance_m,
            COUNT(*) FILTER (
                WHERE ra.distance_m = 0
            ) AS intersecting_river_features,
            COALESCE(
                SUM(ra.intersection_length_m),
                0
            ) AS total_river_length_inside_m,
            (
                SELECT ra2.hyriv_id
                FROM river_analysis ra2
                ORDER BY ra2.distance_m
                LIMIT 1
            ) AS nearest_river_id

        FROM project p
        CROSS JOIN river_analysis ra
        GROUP BY p.id, p.name
    """)

    result = db.execute(
        query,
        {"project_id": project_id}
    ).mappings().first()

    if result is None:
        return None

    return {
        "project_id": result["project_id"],
        "project_name": result["project_name"],
        "nearest_river_id": result["nearest_river_id"],
        "nearest_river_distance_m": round(
            float(result["nearest_river_distance_m"]), 2
        ),
        "intersecting_river_features": result[
            "intersecting_river_features"
        ],
        "total_river_length_inside_m": round(
            float(result["total_river_length_inside_m"]), 2
        ),
        "analysis_method": "PostGIS geometry distance in EPSG:32643",
        "data_source": "HydroRIVERS v1.0",
        "limitations": [
            "HydroRIVERS may omit smaller streams and local drainage channels.",
            "Distance represents proximity to mapped river features only.",
            "This is not a statutory river setback or regulatory clearance."
        ]
    }
