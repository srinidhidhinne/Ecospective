import os
from datetime import datetime, timezone

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

APP_NAME = "ECOSPECTIVE API"
APP_VERSION = "0.1.0"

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
    description="Backend foundation for the ECOSPECTIVE geospatial environmental intelligence platform.",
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


@app.get("/api/v1/platform", tags=["Platform"])
async def platform_info():
    return {
        "platform": "ECOSPECTIVE",
        "stage": "backend-foundation",
        "pilot_region": "Wayanad",
        "capabilities": {
            "geospatial_data_api": "planned",
            "spatial_database": "planned",
            "environmental_models": "planned",
            "scenario_analysis": "planned",
        },
    }
