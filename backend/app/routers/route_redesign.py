"""API endpoint for the Environmental-Aware Road Redesign Engine."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.route_redesign import (
    GRID_SIZE_METRES,
    RouteRedesignNotFoundError,
    RouteRedesignValidationError,
    generate_route_redesign,
)
from app.services.route_redesign_analyst import (
    generate_route_redesign_analyst,
)


router = APIRouter(
    prefix="/api/v1/projects",
    tags=["Route Redesign"],
)


class RouteRedesignRequest(BaseModel):
    max_alternatives: int = Field(
        default=3,
        ge=0,
        le=3,
        description="Maximum number of distinct alternative corridors to generate.",
    )
    grid_size_metres: float = Field(
        default=GRID_SIZE_METRES,
        ge=5.0,
        le=100.0,
        description="Search grid cell size in metres (5 to 100).",
    )
    slope_threshold_degrees: float | None = Field(
        default=None,
        ge=0.0,
        le=90.0,
        description=(
            "Optional steep-slope threshold in degrees. Uses the saved "
            "route threshold when omitted."
        ),
    )
    include_analyst: bool = Field(
        default=False,
        description=(
            "When true, add an optional evidence-grounded AI analyst "
            "interpretation of the redesign result. The analyst cannot change "
            "geometries, measurements, indices or ranking."
        ),
    )


def _sanitized_database_error() -> HTTPException:
    return HTTPException(
        status_code=503,
        detail="Database is unavailable. Try again later.",
    )


@router.post("/{project_id}/routes/{route_id}/redesign")
def redesign_route(
    project_id: int,
    route_id: int,
    payload: RouteRedesignRequest | None = None,
    db: Session = Depends(get_db),
):
    """
    Generate environmental-cost alternative corridors for a saved route.

    This endpoint is read-only. It never saves generated alternatives.
    """
    request_payload = payload or RouteRedesignRequest()

    try:
        project = db.execute(
            text(
                """
                SELECT id
                FROM development_projects
                WHERE id = :project_id
                """
            ),
            {"project_id": project_id},
        ).mappings().first()
    except SQLAlchemyError as exc:
        try:
            db.rollback()
        except Exception:
            pass
        raise _sanitized_database_error() from exc

    if project is None:
        raise HTTPException(
            status_code=404,
            detail="Development project not found.",
        )

    try:
        route = db.execute(
            text(
                """
                SELECT id
                FROM proposed_routes
                WHERE id = :route_id
                  AND project_id = :project_id
                """
            ),
            {"route_id": route_id, "project_id": project_id},
        ).mappings().first()
    except SQLAlchemyError as exc:
        try:
            db.rollback()
        except Exception:
            pass
        raise _sanitized_database_error() from exc

    if route is None:
        raise HTTPException(
            status_code=404,
            detail="Saved route was not found for the selected project.",
        )

    try:
        result = generate_route_redesign(
            db,
            project_id,
            route_id,
            grid_size_metres=request_payload.grid_size_metres,
            max_alternatives=request_payload.max_alternatives,
            slope_threshold_degrees=request_payload.slope_threshold_degrees,
        )
    except RouteRedesignNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RouteRedesignValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except SQLAlchemyError as exc:
        try:
            db.rollback()
        except Exception:
            pass
        raise _sanitized_database_error() from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        try:
            db.rollback()
        except Exception:
            pass
        raise HTTPException(
            status_code=500,
            detail="Route redesign failed due to an unexpected server error.",
        ) from exc

    response = dict(result)
    response["auto_saved"] = False

    if request_payload.include_analyst:
        try:
            response["ai_analyst"] = generate_route_redesign_analyst(response)
        except Exception:
            # The analyst is optional. A processing failure must not remove
            # the completed deterministic redesign result.
            response["ai_analyst"] = {
                "status": "route_redesign_analyst_generated",
                "analyst_mode": "deterministic_evidence_based_fallback",
                "generative_ai_used": False,
                "fallback_used": True,
                "fallback_reason": (
                    "Analyst processing failed unexpectedly; deterministic "
                    "fallback returned without an AI explanation."
                ),
                "explanation_source": {
                    "type": "deterministic_evidence_based_fallback",
                    "label": "Deterministic evidence-based fallback",
                    "provider": None,
                    "model": None,
                    "note": (
                        "No generative AI explanation was produced. The "
                        "redesign measurements and ranking are unchanged."
                    ),
                },
                "evidence_basis": {
                    "source": "Route redesign engine response only",
                    "ai_can_modify_geometries": False,
                    "ai_can_modify_measurements": False,
                    "ai_can_modify_screening_indices": False,
                    "ai_can_modify_ranking": False,
                },
                "ranking_explanation": [],
                "candidate_tradeoffs": [],
                "route_length_tradeoffs": [],
                "uncertainties_and_missing_data": [],
                "mitigation_recommendations": [],
                "ai_generated_interpretations": [],
                "limitations": [
                    "The optional analyst could not produce an explanation. "
                    "Use the measured comparison table and evidence panel above."
                ],
                "disclaimer": (
                    "Preliminary environmental screening only. Not statutory "
                    "environmental clearance or an engineering design."
                ),
            }

    return response
