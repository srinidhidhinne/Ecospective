
import json
from pathlib import Path

from shapely.geometry import shape
from pyproj import Geod


PROJECT_ROOT = Path(__file__).resolve().parents[2]

BOUNDARY_FILE = (
    PROJECT_ROOT / "public" / "data" / "Wayanad_Boundary.geojson"
)

geod = Geod(ellps="WGS84")


def main():
    with open(BOUNDARY_FILE, "r", encoding="utf-8") as file:
        data = json.load(file)

    if data["type"] == "FeatureCollection":
        features = data["features"]
    elif data["type"] == "Feature":
        features = [data]
    else:
        features = [{"geometry": data, "properties": {}}]

    total_area_m2 = 0
    all_geometries = []

    print("=" * 65)
    print("WAYANAD BOUNDARY VALIDATION")
    print("=" * 65)

    print("GeoJSON type:", data["type"])
    print("Feature count:", len(features))
    print("Declared CRS:", data.get("crs", "Not specified; GeoJSON defaults to WGS84"))
    print()

    for index, feature in enumerate(features, start=1):
        geometry_data = feature.get("geometry")

        if not geometry_data:
            print(f"Feature {index}: no geometry")
            continue

        geometry = shape(geometry_data)

        if geometry.is_empty:
            print(f"Feature {index}: empty geometry")
            continue

        area_m2, perimeter_m = geod.geometry_area_perimeter(geometry)
        area_km2 = abs(area_m2) / 1_000_000

        total_area_m2 += abs(area_m2)
        all_geometries.append(geometry)

        print(f"Feature {index}")
        print("  Geometry type:", geometry.geom_type)
        print("  Valid geometry:", geometry.is_valid)
        print("  Area (km²):", round(area_km2, 3))
        print("  Bounds:", geometry.bounds)
        print()

    if not all_geometries:
        raise ValueError("No valid boundary geometries found.")

    from shapely.ops import unary_union

    combined = unary_union(all_geometries)
    union_area_m2, _ = geod.geometry_area_perimeter(combined)

    print("-" * 65)
    print("TOTAL AREA (sum of features, km²):",
          round(total_area_m2 / 1_000_000, 3))
    print("UNION AREA (km²):",
          round(abs(union_area_m2) / 1_000_000, 3))
    print("UNION AREA (hectares):",
          round(abs(union_area_m2) / 10_000, 2))
    print("Union geometry valid:", combined.is_valid)
    print()
    print("Reference district area: approximately 2,132 km²")
    print("Compare this with the GeoJSON union area.")


if __name__ == "__main__":
    main()
