from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ProjectCreate(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    description: str | None = Field(default=None, max_length=2000)
    region: str = Field(default="Wayanad", min_length=2, max_length=100)
    boundary: dict[str, Any]

    @field_validator("boundary")
    @classmethod
    def validate_boundary(cls, value: dict[str, Any]) -> dict[str, Any]:
        geometry_type = value.get("type")
        coordinates = value.get("coordinates")

        if geometry_type not in {"Polygon", "MultiPolygon"}:
            raise ValueError("Boundary must be a GeoJSON Polygon or MultiPolygon.")

        if not coordinates:
            raise ValueError("Boundary coordinates cannot be empty.")

        return value


class ProjectResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    region: str
    boundary: dict[str, Any]
    created_at: str
