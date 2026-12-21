
"""
ECOSPECTIVE - Verify Sentinel-2 tile coverage against Wayanad.

Uses STAC footprints already saved in sentinel2_tile_inventory.json.
Does not download or modify imagery.
"""

import json
from pathlib import Path

from shapely.geometry import shape
from shapely.ops import unary_union
from pyproj import Geod


PROJECT_ROOT = Path(__file__).resolve().parents[2]

DATA_DIR = PROJECT_ROOT / "data" / "sentinel2"

INVENTORY_FILE = DATA_DIR / "sentinel2_tile_inventory.json"
BOUNDARY_FILE = (
    PROJECT_ROOT / "public" / "data" / "Wayanad_Boundary.geojson"
)
OUTPUT_FILE = DATA_DIR / "tile_coverage_report.json"

GEOD = Geod(ellps="WGS84")


def area_km2(geometry):
    area, _ = GEOD.geometry_area_perimeter(geometry)
    return abs(area) / 1_000_000


def load_boundary():
    with open(BOUNDARY_FILE, "r", encoding="utf-8") as file:
        data = json.load(file)

    if data["type"] == "FeatureCollection":
        geometries = [
            shape(feature["geometry"])
            for feature in data["features"]
            if feature.get("geometry")
        ]
    elif data["type"] == "Feature":
        geometries = [shape(data["geometry"])]
    else:
        geometries = [shape(data)]

    if not geometries:
        raise ValueError("No boundary geometry found.")

    boundary = unary_union(geometries)

    if not boundary.is_valid:
        raise ValueError("Wayanad boundary geometry is invalid.")

    return boundary


def main():
    with open(INVENTORY_FILE, "r", encoding="utf-8") as file:
        inventory = json.load(file)

    boundary = load_boundary()
    district_area = area_km2(boundary)

    print("=" * 75)
    print("SENTINEL-2 TILE COVERAGE VERIFICATION")
    print("=" * 75)
    print(f"Boundary area: {district_area:.3f} km²")

    report = {
        "district_area_km2": district_area,
        "dates": {},
    }

    for date, records in inventory["results"].items():
        print("\n" + "=" * 75)
        print("DATE:", date)
        print("=" * 75)

        tile_geometries = {}

        for record in records:
            tile = record["tile"]

            if not record.get("geometry"):
                print(f"WARNING: {tile} has no footprint geometry.")
                continue

            geometry = shape(record["geometry"])

            if not geometry.is_valid:
                geometry = geometry.buffer(0)

            if tile in tile_geometries:
                tile_geometries[tile] = unary_union([
                    tile_geometries[tile],
                    geometry,
                ])
            else:
                tile_geometries[tile] = geometry

        intersections = {}
        tile_results = {}

        for tile, footprint in sorted(tile_geometries.items()):
            intersection = boundary.intersection(footprint)
            intersections[tile] = intersection

            covered_area = area_km2(intersection)
            percentage = covered_area / district_area * 100

            tile_results[tile] = {
                "intersection_area_km2": covered_area,
                "district_percentage": percentage,
            }

            print(
                f"{tile}: {covered_area:.3f} km² "
                f"({percentage:.2f}% of district)"
            )

        if not intersections:
            print("No usable tile footprints found.")
            continue

        combined_coverage = unary_union(
            list(intersections.values())
        )

        uncovered = boundary.difference(combined_coverage)

        covered_area = area_km2(combined_coverage)
        uncovered_area = area_km2(uncovered)

        coverage_percentage = covered_area / district_area * 100

        print("-" * 75)
        print(f"Combined coverage: {covered_area:.3f} km²")
        print(f"Uncovered area: {uncovered_area:.3f} km²")
        print(f"District coverage: {coverage_percentage:.2f}%")

        report["dates"][date] = {
            "tiles": tile_results,
            "combined_coverage_km2": covered_area,
            "uncovered_area_km2": uncovered_area,
            "coverage_percentage": coverage_percentage,
        }

    with open(OUTPUT_FILE, "w", encoding="utf-8") as file:
        json.dump(report, file, indent=4)

    print("\n" + "=" * 75)
    print("Coverage report saved:")
    print(OUTPUT_FILE)


if __name__ == "__main__":
    main()
