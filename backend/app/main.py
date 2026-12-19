import os
from datetime import datetime, timezone

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

load_dotenv()

from app.db import check_database_connection

APP_NAME = "ECOSPECTIVE API"
APP_VERSION = "0.2.0"

origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if origin.strip()
]

app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description="Backend for the ECOSPECTIVE geospatial environmental intelligence platform.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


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
            detail="Database is unavailable or PostGIS is not enabled. Check the database service and DATABASE_URL.",
        )

    return {
        "status": "healthy",
        **result,
    }


@app.get("/api/v1/platform", tags=["Platform"])
async def platform_info():
    return {
        "platform": "ECOSPECTIVE",
        "stage": "database-foundation",
        "pilot_region": "Wayanad",
        "capabilities": {
            "geospatial_data_api": "in_development",
            "spatial_database": "postgresql_postgis",
            "environmental_models": "planned",
            "scenario_analysis": "planned",
        },
    }
