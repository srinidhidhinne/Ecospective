
CREATE TABLE IF NOT EXISTS proposed_routes (
    id BIGSERIAL PRIMARY KEY,

    project_id BIGINT NOT NULL
        REFERENCES development_projects(id)
        ON DELETE CASCADE,

    route_name VARCHAR(150) NOT NULL,

    route_geometry GEOMETRY(Geometry, 4326) NOT NULL,

    slope_threshold_degrees DOUBLE PRECISION NOT NULL
        DEFAULT 15,

    analysis_results JSONB NOT NULL,

    created_at TIMESTAMPTZ NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT valid_route_geometry
        CHECK (
            ST_IsValid(route_geometry)
            AND NOT ST_IsEmpty(route_geometry)
            AND GeometryType(route_geometry)
                IN ('LINESTRING', 'MULTILINESTRING')
        ),

    CONSTRAINT valid_slope_threshold
        CHECK (
            slope_threshold_degrees >= 0
            AND slope_threshold_degrees <= 90
        )
);

CREATE INDEX IF NOT EXISTS idx_proposed_routes_project_id
ON proposed_routes(project_id);

CREATE INDEX IF NOT EXISTS idx_proposed_routes_geometry
ON proposed_routes
USING GIST(route_geometry);
