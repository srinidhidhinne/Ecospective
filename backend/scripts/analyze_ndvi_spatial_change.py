
"""
ECOSPECTIVE - Wayanad NDVI spatial change analysis

Creates a 1km grid and calculates:
- Mean NDVI change per grid cell
- Valid observation coverage per cell
- Area of each cell inside Wayanad
- Exploratory decline categories

Outputs:
- NDVI_Spatial_Grid.geojson
- NDVI_Spatial_Analysis_Report.json

Important:
A negative NDVI change is not proof of vegetation removal
or development-caused environmental impact.
"""

import json
from pathlib import Path

import numpy as np
import rasterio

from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_geom

from shapely.geometry import shape, box, mapping
from shapely.ops import unary_union


PROJECT_ROOT = Path(__file__).resolve().parents[2]

DATA_DIR = PROJECT_ROOT / "data" / "sentinel2" / "processed"

BOUNDARY_FILE = (
    PROJECT_ROOT / "public" / "data" / "Wayanad_Boundary.geojson"
)

CHANGE_FILE = DATA_DIR / "NDVI_Change_2025_minus_2023.tif"

OUTPUT_GEOJSON = DATA_DIR / "NDVI_Spatial_Grid.geojson"

OUTPUT_REPORT = DATA_DIR / "NDVI_Spatial_Analysis_Report.json"

TARGET_CRS = "EPSG:32643"

GRID_SIZE_METRES = 1000

MIN_VALID_COVERAGE_PERCENT = 50.0

STRONG_DECLINE_THRESHOLD = -0.10

MODERATE_DECLINE_THRESHOLD = -0.05


def load_boundary():
    if not BOUNDARY_FILE.exists():
        raise FileNotFoundError(
            f"Boundary file not found: {BOUNDARY_FILE}"
        )

    with open(BOUNDARY_FILE, "r", encoding="utf-8") as file:
        geojson = json.load(file)

    if geojson["type"] == "FeatureCollection":
        features = geojson["features"]
    elif geojson["type"] == "Feature":
        features = [geojson]
    else:
        features = [{"geometry": geojson}]

    geometries = []

    for feature in features:
        geometry = feature.get("geometry")

        if geometry:
            geometries.append(shape(geometry))

    if not geometries:
        raise ValueError("No boundary geometry found.")

    return unary_union(geometries)


def build_grid(bounds):
    min_x, min_y, max_x, max_y = bounds

    left = (
        np.floor(min_x / GRID_SIZE_METRES)
        * GRID_SIZE_METRES
    )

    bottom = (
        np.floor(min_y / GRID_SIZE_METRES)
        * GRID_SIZE_METRES
    )

    right = (
        np.ceil(max_x / GRID_SIZE_METRES)
        * GRID_SIZE_METRES
    )

    top = (
        np.ceil(max_y / GRID_SIZE_METRES)
        * GRID_SIZE_METRES
    )

    width = int((right - left) / GRID_SIZE_METRES)
    height = int((top - bottom) / GRID_SIZE_METRES)

    transform = from_origin(
        left,
        top,
        GRID_SIZE_METRES,
        GRID_SIZE_METRES,
    )

    return transform, width, height


def reproject_average(
    source,
    source_transform,
    destination_transform,
    destination_width,
    destination_height,
    source_nodata=None,
):
    destination = np.zeros(
        (destination_height, destination_width),
        dtype=np.float32,
    )

    reproject(
        source=source,
        destination=destination,
        src_transform=source_transform,
        src_crs=TARGET_CRS,
        src_nodata=source_nodata,
        dst_transform=destination_transform,
        dst_crs=TARGET_CRS,
        dst_nodata=0,
        resampling=Resampling.average,
    )

    return destination


def classify_change(mean_change, coverage):
    if coverage < MIN_VALID_COVERAGE_PERCENT:
        return "insufficient_valid_coverage"

    if mean_change <= STRONG_DECLINE_THRESHOLD:
        return "strong_ndvi_decline"

    if mean_change <= MODERATE_DECLINE_THRESHOLD:
        return "moderate_ndvi_decline"

    if mean_change >= 0.05:
        return "ndvi_increase"

    return "small_or_near_zero_change"


def main():
    print("=" * 75)
    print("ECOSPECTIVE - WAYANAD SPATIAL NDVI CHANGE ANALYSIS")
    print("=" * 75)

    if not CHANGE_FILE.exists():
        raise FileNotFoundError(
            f"NDVI change raster not found: {CHANGE_FILE}"
        )

    boundary = load_boundary()

    with rasterio.open(CHANGE_FILE) as src:
        if src.crs is None:
            raise ValueError("NDVI change raster has no CRS.")

        if str(src.crs) != TARGET_CRS:
            raise ValueError(
                f"Expected {TARGET_CRS}, found {src.crs}."
            )

        change_masked = src.read(1, masked=True).astype(
            np.float32
        )

        source_transform = src.transform
        source_crs = src.crs
        source_width = src.width
        source_height = src.height

        print("Source dimensions:", source_width, "x", source_height)
        print("Source CRS:", source_crs)
        print("Source resolution:", src.res)

    if not boundary.is_valid:
        raise ValueError("Wayanad boundary geometry is invalid.")

    # GeoJSON boundary coordinates are WGS84.
    projected_boundary_geometry = transform_geom(
        "EPSG:4326",
        TARGET_CRS,
        mapping(boundary),
    )

    projected_boundary = shape(
        projected_boundary_geometry
    )

    # Create a mask for pixels inside the actual district.
    inside_boundary = geometry_mask(
        [projected_boundary_geometry],
        out_shape=(source_height, source_width),
        transform=source_transform,
        invert=True,
    )

    change_values = np.asarray(
        change_masked.data,
        dtype=np.float32,
    )

    valid_change = (
        inside_boundary
        & ~np.ma.getmaskarray(change_masked)
        & np.isfinite(change_values)
    )

    if not valid_change.any():
        raise ValueError("No valid NDVI change pixels found.")

    # Valid fraction and district fraction are aggregated separately.
    # Their ratio estimates valid coverage within the district portion
    # of each 1km grid cell.
    inside_fraction_source = inside_boundary.astype(
        np.float32
    )

    valid_fraction_source = valid_change.astype(
        np.float32
    )

    change_source = np.where(
        valid_change,
        change_values,
        -9999.0,
    ).astype(np.float32)

    grid_transform, grid_width, grid_height = build_grid(
        projected_boundary.bounds
    )

    print("Grid size:", GRID_SIZE_METRES, "metres")
    print("Grid dimensions:", grid_width, "x", grid_height)
    print("Aggregating valid coverage...")

    inside_fraction = reproject_average(
        inside_fraction_source,
        source_transform,
        grid_transform,
        grid_width,
        grid_height,
    )

    valid_fraction = reproject_average(
        valid_fraction_source,
        source_transform,
        grid_transform,
        grid_width,
        grid_height,
    )

    print("Aggregating mean NDVI change...")

    mean_change_grid = reproject_average(
        change_source,
        source_transform,
        grid_transform,
        grid_width,
        grid_height,
        source_nodata=-9999.0,
    )

    features = []

    category_counts = {}
    category_area_hectares = {}

    valid_cell_count = 0
    insufficient_cell_count = 0
    total_valid_area_hectares = 0.0

    for row in range(grid_height):
        for col in range(grid_width):
            left = (
                grid_transform.c
                + col * GRID_SIZE_METRES
            )

            top = (
                grid_transform.f
                - row * GRID_SIZE_METRES
            )

            cell = box(
                left,
                top - GRID_SIZE_METRES,
                left + GRID_SIZE_METRES,
                top,
            )

            intersection = cell.intersection(
                projected_boundary
            )

            if intersection.is_empty:
                continue

            cell_area_m2 = intersection.area

            if cell_area_m2 <= 0:
                continue

            inside_value = float(
                inside_fraction[row, col]
            )

            valid_value = float(
                valid_fraction[row, col]
            )

            if inside_value > 0:
                coverage = (
                    valid_value / inside_value * 100
                )
            else:
                coverage = 0.0

            coverage = float(
                np.clip(coverage, 0.0, 100.0)
            )

            has_valid_data = (
                valid_value > 0
                and np.isfinite(
                    mean_change_grid[row, col]
                )
            )

            if has_valid_data:
                mean_change = float(
                    mean_change_grid[row, col]
                )
            else:
                mean_change = None

            if mean_change is None:
                category = "no_valid_observations"
            else:
                category = classify_change(
                    mean_change,
                    coverage,
                )

            cell_area_hectares = (
                cell_area_m2 / 10000
            )

            estimated_valid_area = (
                cell_area_hectares
                * coverage / 100
            )

            category_counts[category] = (
                category_counts.get(category, 0) + 1
            )

            category_area_hectares[category] = (
                category_area_hectares.get(category, 0.0)
                + cell_area_hectares
            )

            if category == "insufficient_valid_coverage":
                insufficient_cell_count += 1

            if (
                category not in [
                    "no_valid_observations",
                    "insufficient_valid_coverage",
                ]
            ):
                valid_cell_count += 1

            total_valid_area_hectares += estimated_valid_area

            # Clip every grid cell to the district boundary.
            output_geometry = transform_geom(
                TARGET_CRS,
                "EPSG:4326",
                mapping(intersection),
            )

            features.append({
                "type": "Feature",
                "geometry": output_geometry,
                "properties": {
                    "grid_id": f"R{row + 1}_C{col + 1}",
                    "row": row,
                    "column": col,
                    "cell_area_hectares": round(
                        cell_area_hectares,
                        4,
                    ),
                    "estimated_valid_area_hectares": round(
                        estimated_valid_area,
                        4,
                    ),
                    "valid_coverage_percent": round(
                        coverage,
                        2,
                    ),
                    "mean_ndvi_change": (
                        round(mean_change, 6)
                        if mean_change is not None
                        else None
                    ),
                    "category": category,
                },
            })

    if not features:
        raise ValueError(
            "No grid cells intersected the Wayanad boundary."
        )

    geojson_output = {
        "type": "FeatureCollection",
        "name": "Wayanad_NDVI_Spatial_Change_1km_Grid",
        "crs": {
            "type": "name",
            "properties": {
                "name": "EPSG:4326",
            },
        },
        "features": features,
    }

    OUTPUT_GEOJSON.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    with open(
        OUTPUT_GEOJSON,
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            geojson_output,
            file,
            indent=2,
        )

    # Areas below are cell areas grouped by category.
    # They are not confirmed vegetation-loss areas.
    report = {
        "study_region": "Wayanad, Kerala, India",
        "analysis": "1km spatial aggregation of Sentinel-2 NDVI change",
        "comparison": "2025-12-13 minus 2023-12-27",
        "source_raster": str(CHANGE_FILE),
        "source_crs": str(source_crs),
        "grid_crs": TARGET_CRS,
        "grid_size_metres": GRID_SIZE_METRES,
        "grid_dimensions": {
            "width": grid_width,
            "height": grid_height,
        },
        "total_intersecting_cells": len(features),
        "minimum_valid_coverage_percent": (
            MIN_VALID_COVERAGE_PERCENT
        ),
        "exploratory_thresholds": {
            "strong_decline_mean_ndvi_change_lte": (
                STRONG_DECLINE_THRESHOLD
            ),
            "moderate_decline_mean_ndvi_change_lte": (
                MODERATE_DECLINE_THRESHOLD
            ),
        },
        "cells_with_sufficient_coverage": valid_cell_count,
        "cells_with_insufficient_coverage": (
            insufficient_cell_count
        ),
        "estimated_valid_area_hectares": round(
            total_valid_area_hectares,
            2,
        ),
        "category_cell_counts": category_counts,
        "category_intersected_area_hectares": {
            key: round(value, 2)
            for key, value in category_area_hectares.items()
        },
        "interpretation_warning": [
            "Grid-cell mean NDVI change is an exploratory spatial indicator.",
            "Strong NDVI decline does not prove vegetation removal.",
            "NDVI decline does not establish development causation.",
            "Agriculture, seasonal variation, land management and other factors may affect NDVI.",
            "The 1km aggregation smooths local variation and is not suitable for identifying individual construction sites.",
            "Cells with less than the required valid coverage are not classified as reliable change categories.",
        ],
        "outputs": {
            "geojson": str(OUTPUT_GEOJSON),
            "report": str(OUTPUT_REPORT),
        },
    }

    with open(
        OUTPUT_REPORT,
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            report,
            file,
            indent=4,
        )

    print("\n" + "=" * 75)
    print("SPATIAL NDVI ANALYSIS COMPLETED")
    print("=" * 75)

    print("Intersecting grid cells:", len(features))
    print("Sufficient coverage cells:", valid_cell_count)
    print(
        "Insufficient coverage cells:",
        insufficient_cell_count,
    )

    print("\nCategory summary:")

    for category, count in category_counts.items():
        area = category_area_hectares[category]

        print(
            f"  {category}: {count} cells "
            f"({area:.2f} ha)"
        )

    print("\nGeoJSON:", OUTPUT_GEOJSON)
    print("Report:", OUTPUT_REPORT)


if __name__ == "__main__":
    main()
