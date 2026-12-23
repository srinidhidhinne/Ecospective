import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

BACKEND_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(BACKEND_ENV_FILE, override=False)

from app.db import Base, check_database_connection, engine
from app import models
from app.routers.projects import router as projects_router
from app.routers.water import router as water_router
from app.routers.analysis import router as analysis_router
from app.routers.ndvi import router as ndvi_router
from app.routers.ml_features import router as ml_features_router
from app.routers.environmental_analyst import router as environmental_analyst_router
from app.routers.route_redesign import router as route_redesign_router


APP_NAME = "ECOSPECTIVE API"
APP_VERSION = "0.3.0"

PROJECT_ROOT = Path(__file__).resolve().parents[2]
ROAD_REPORT_FILE = (
    PROJECT_ROOT
    / "data"
    / "roads"
    / "analysis"
    / "Road_Environmental_Exposure_Report.json"
)

origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description=(
        "Backend for the ECOSPECTIVE geospatial "
        "environmental intelligence platform."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(projects_router)
app.include_router(analysis_router)
app.include_router(water_router)
app.include_router(ndvi_router)
app.include_router(ml_features_router)
app.include_router(environmental_analyst_router)
app.include_router(route_redesign_router)


@app.get("/", tags=["System"])
async def root():
    return {
        "name": APP_NAME,
        "version": APP_VERSION,
        "status": "running",
        "docs": "/docs",
    }


@app.get("/api/v1/health", tags=["System"])
async def health_check():
    return {
        "status": "healthy",
        "service": APP_NAME,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/v1/health/database", tags=["System"])
def database_health_check():
    result = check_database_connection()

    if not result["connected"]:
        raise HTTPException(
            status_code=503,
            detail=(
                "Database is unavailable or PostGIS is not enabled. "
                "Check the database service and DATABASE_URL."
            ),
        )

    return {
        "status": "healthy",
        **result,
    }


@app.get("/api/v1/platform", tags=["Platform"])
async def platform_info():
    return {
        "platform": "ECOSPECTIVE",
        "stage": "environmental-spatial-screening",
        "pilot_region": "Wayanad",
        "capabilities": {
            "geospatial_data_api": "project_boundary_storage",
            "spatial_database": "postgresql_postgis",
            "road_environmental_exposure": "available",
            "environmental_models": "not_yet_implemented",
            "scenario_analysis": "available_where_configured",
        },
    }


@app.get("/api/v1/reports/road-exposure", tags=["Reports"])
def get_road_exposure_report():
    """
    Return the precomputed Wayanad road environmental exposure report.
    This endpoint reads existing analysis output; it does not rerun GIS.
    """

    if not ROAD_REPORT_FILE.exists():
        raise HTTPException(
            status_code=404,
            detail=(
                "Road environmental exposure report was not found. "
                "Run the road exposure analysis script first."
            ),
        )

    try:
        with ROAD_REPORT_FILE.open("r", encoding="utf-8") as file:
            report = json.load(file)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=500,
            detail="The road exposure report contains invalid JSON.",
        ) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail="The road exposure report could not be read.",
        ) from exc

    return report