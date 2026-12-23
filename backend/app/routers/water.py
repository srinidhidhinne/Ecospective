
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db import get_db
from app.services.water_analysis import analyze_water_proximity

router = APIRouter(
    prefix="/api/v1/projects",
    tags=["Water Analysis"]
)


@router.get("/{project_id}/water-proximity")
def water_proximity(
    project_id: int,
    db: Session = Depends(get_db)
):
    result = analyze_water_proximity(db, project_id)

    if result is None:
        raise HTTPException(
            status_code=404,
            detail="Development project not found."
        )

    return {
        "status": "analysis_completed",
        **result
    }
