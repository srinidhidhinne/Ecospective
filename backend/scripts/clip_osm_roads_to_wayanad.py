import json
from pathlib import Path
from collections import Counter

from shapely.geometry import shape, mapping
from shapely.ops import unary_union


PROJECT_ROOT = Path(__file__).resolve().parents[2]

ROAD_FILE = (
    PROJECT_ROOT
    / "public"
    / "data"
    / "roads"
    / "Wayanad_OSM_Roads.geojson"
)

BOUNDARY_FILE = (
    PROJECT_ROOT
    / "public"
    / "data"
    / "Wayanad_Boundary.geojson"
)

OUTPUT_DIR = PROJECT_ROOT / "data" / "roads" / "processed"

OUTPUT_FILE = OUTPUT_DIR / "Wayanad_OSM_Roads_Clipped.geojson"


def main():
    print("=" * 70)
    print("ECOSPECTIVE - OSM ROAD CLIPPING")
    print("=" * 70)

    for file_path in [ROAD_FILE, BOUNDARY_FILE]:
        if not file_path.exists():
            raise FileNotFoundError(f"Missing file: {file_path}")

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    with ROAD_FILE.open(encoding="utf-8") as f:
        roads_data = json.load(f)

    with BOUNDARY_FILE.open(encoding="utf-8") as f:
        boundary_data = json.load(f)

    boundary_features = boundary_data.get("features", [])

    if not boundary_features:
        raise ValueError("No boundary features found.")

    boundary_geometries = [
        shape(feature["geometry"])
        for feature in boundary_features
        if feature.get("geometry")
    ]

    if not boundary_geometries:
        raise ValueError("No valid boundary geometries found.")

    district = unary_union(boundary_geometries)

    if not district.is_valid:
        district = district.buffer(0)

    print("District geometry valid:", district.is_valid)
    print("District area (square degrees):", round(district.area, 6))

    input_features = roads_data.get("features", [])

    clipped_features = []
    road_type_counts = Counter()
    geometry_counts = Counter()

    outside_count = 0
    empty_count = 0
    invalid_count = 0

    for index, feature in enumerate(input_features):
        geometry_data = feature.get("geometry")

        if not geometry_data:
            empty_count += 1
            continue

        try:
            road_geometry = shape(geometry_data)

            if not road_geometry.is_valid:
                road_geometry = road_geometry.buffer(0)
                invalid_count += 1

            clipped_geometry = road_geometry.intersection(district)

            if clipped_geometry.is_empty:
                outside_count += 1
                continue

            properties = feature.get("properties") or {}
            highway = properties.get("highway", "unknown")

            clipped_features.append({
                "type": "Feature",
                "properties": properties,
                "geometry": mapping(clipped_geometry)
            })

            road_type_counts[highway] += 1
            geometry_counts[clipped_geometry.geom_type] += 1

        except Exception as error:
            print(f"Warning: feature {index} could not be clipped: {error}")

    output_data = {
        "type": "FeatureCollection",
        "name": "Wayanad_OSM_Roads_Clipped",
        "crs": {
            "type": "name",
            "properties": {
                "name": "urn:ogc:def:crs:OGC:1.3:CRS84"
            }
        },
        "features": clipped_features
    }

    with OUTPUT_FILE.open("w", encoding="utf-8") as f:
        json.dump(output_data, f)

    print("\n" + "=" * 70)
    print("CLIPPING RESULTS")
    print("=" * 70)

    print("Original features:", len(input_features))
    print("Clipped features:", len(clipped_features))
    print("Completely outside:", outside_count)
    print("Empty geometries:", empty_count)
    print("Invalid geometries repaired:", invalid_count)

    print("\nClipped geometry types:")
    for geometry_type, count in geometry_counts.most_common():
        print(f"  {geometry_type}: {count}")

    print("\nRoad classifications:")
    for road_type, count in road_type_counts.most_common():
        print(f"  {road_type}: {count}")

    print("\nOutput:")
    print(OUTPUT_FILE)

    print("\nClipping completed.")


if __name__ == "__main__":
    main()