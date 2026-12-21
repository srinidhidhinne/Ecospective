
import gc
import json
import math
import time
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import rasterize
from rasterio.windows import Window, from_bounds
from shapely.geometry import mapping
from shapely.ops import unary_union


# ============================================================
# ECOSPECTIVE - BATCHED ROAD ENVIRONMENTAL EXPOSURE ANALYSIS
# Wayanad district boundary-clipped version
# ============================================================

PROJECT_ROOT = Path(__file__).resolve().parents[2]

ROAD_FILE = (
    PROJECT_ROOT / "data/roads/processed/"
    "Wayanad_OSM_Roads_Clipped.geojson"
)

BOUNDARY_FILE = (
    PROJECT_ROOT / "public/data/"
    "Wayanad_Boundary.geojson"
)

TREE_FILE = PROJECT_ROOT / "public/data/Wayanad_TreeCover_Aligned.tif"
SLOPE_FILE = PROJECT_ROOT / "public/data/Wayanad_Slope_Corrected.tif"

RIVER_FILE = (
    PROJECT_ROOT / "public/data/water/"
    "Wayanad_Rivers_UTM43N.gpkg"
)

GHSL_FILE = (
    PROJECT_ROOT / "data/ghsl/processed/"
    "GHSL_BuiltUp_Change_2015_2020.tif"
)

OUTPUT_DIR = PROJECT_ROOT / "data/roads/analysis"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

OUTPUT_FILE = OUTPUT_DIR / "Road_Environmental_Exposure_Report.json"

ANALYSIS_CRS = "EPSG:32643"
BUFFER_DISTANCES = [50, 100, 250]
RIVER_BUFFER_DISTANCE = 30
BATCH_SIZE = 300

ZONE_IDS = {
    "0_50m": 1,
    "50_100m": 2,
    "100_250m": 3,
}


def log(message):
    print(message, flush=True)


def print_section(title):
    print("\n" + "=" * 70, flush=True)
    print(title, flush=True)
    print("=" * 70, flush=True)


def check_files():
    files = [
        ROAD_FILE,
        BOUNDARY_FILE,
        TREE_FILE,
        SLOPE_FILE,
        RIVER_FILE,
        GHSL_FILE,
    ]

    for path in files:
        if not path.exists():
            raise FileNotFoundError(f"Missing dataset: {path}")

    log("All input datasets found.")


def union_in_batches(geometries, label):
    """Dissolve geometries in smaller batches."""

    geometries = list(geometries)
    partial_unions = []

    total = len(geometries)

    if total == 0:
        raise ValueError(f"No geometries available for {label}.")

    log(f"{label}: {total:,} geometries; batch size {BATCH_SIZE}.")

    for start in range(0, total, BATCH_SIZE):
        end = min(start + BATCH_SIZE, total)

        partial = unary_union(geometries[start:end])
        partial_unions.append(partial)

        log(f"{label}: processed {end:,}/{total:,} geometries.")

        del partial
        gc.collect()

    log(f"{label}: combining {len(partial_unions)} batch results...")

    result = unary_union(partial_unions)

    del partial_unions
    gc.collect()

    return result


def buffer_union_in_batches(geometries, distance, label):
    """Buffer road geometries in batches and dissolve the polygons."""

    geometries = list(geometries)
    partial_unions = []

    total = len(geometries)

    if total == 0:
        raise ValueError(f"No road geometries available for {label}.")

    log(
        f"{label}: creating {distance} m buffers "
        f"for {total:,} road segments."
    )

    start_time = time.time()

    for start in range(0, total, BATCH_SIZE):
        end = min(start + BATCH_SIZE, total)

        batch = geometries[start:end]

        buffered = [
            geometry.buffer(distance)
            for geometry in batch
            if geometry is not None and not geometry.is_empty
        ]

        if buffered:
            partial_unions.append(unary_union(buffered))

        log(
            f"{label}: completed {end:,}/{total:,} segments "
            f"({time.time() - start_time:.1f} seconds)."
        )

        del batch
        del buffered
        gc.collect()

    if not partial_unions:
        raise ValueError(f"No buffered geometries created for {label}.")

    log(f"{label}: combining buffered batches...")

    result = unary_union(partial_unions)

    del partial_unions
    gc.collect()

    log(
        f"{label}: completed in "
        f"{time.time() - start_time:.1f} seconds."
    )

    return result


def load_boundary():
    """Load and dissolve the Wayanad district boundary."""

    print_section("WAYANAD DISTRICT BOUNDARY")

    log("Loading district boundary...")

    boundary = gpd.read_file(BOUNDARY_FILE)

    if boundary.crs is None:
        raise ValueError("District boundary has no CRS.")

    log(f"Original boundary CRS: {boundary.crs}")

    boundary = boundary.to_crs(ANALYSIS_CRS)

    boundary = boundary[
        boundary.geometry.notna()
        & ~boundary.geometry.is_empty
    ].copy()

    if boundary.empty:
        raise ValueError("No usable district boundary geometries.")

    invalid_count = int((~boundary.geometry.is_valid).sum())

    if invalid_count:
        log(
            f"Repairing {invalid_count} invalid boundary geometries "
            "using buffer(0)..."
        )
        boundary.geometry = boundary.geometry.buffer(0)

    boundary = boundary[
        boundary.geometry.notna()
        & ~boundary.geometry.is_empty
        & boundary.geometry.is_valid
    ].copy()

    if boundary.empty:
        raise ValueError("No valid district boundary remains.")

    district = unary_union(boundary.geometry.tolist())

    if district.is_empty or not district.is_valid:
        raise ValueError("Dissolved district boundary is invalid or empty.")

    log(f"Analysis CRS: {ANALYSIS_CRS}")
    log(f"District area: {district.area / 1_000_000:.3f} km²")
    log("Wayanad boundary loaded successfully.")

    return district


def load_roads():
    log("\n[1/7] Loading road network...")

    roads = gpd.read_file(ROAD_FILE)

    if roads.crs is None:
        raise ValueError("Road layer has no CRS.")

    roads = roads[
        roads.geometry.geom_type.isin(
            ["LineString", "MultiLineString"]
        )
    ].copy()

    roads = roads.to_crs(ANALYSIS_CRS)

    roads = roads[
        roads.geometry.notna()
        & ~roads.geometry.is_empty
        & roads.geometry.is_valid
    ].copy()

    if roads.empty:
        raise ValueError("No valid road line geometries.")

    roads["length_km"] = roads.geometry.length / 1000

    log(f"Road line features loaded: {len(roads):,}")
    log(
        "Total mapped road length: "
        f"{roads['length_km'].sum():,.3f} km"
    )

    return roads


def create_distance_zones(roads):
    log("\n[2/7] Creating road-distance zones...")

    road_geometries = roads.geometry.tolist()

    buffer_50 = buffer_union_in_batches(
        road_geometries, 50, "50 m buffer"
    )

    buffer_100 = buffer_union_in_batches(
        road_geometries, 100, "100 m buffer"
    )

    buffer_250 = buffer_union_in_batches(
        road_geometries, 250, "250 m buffer"
    )

    log("Creating non-overlapping distance bands...")

    zones = {
        "0_50m": buffer_50,
        "50_100m": buffer_100.difference(buffer_50),
        "100_250m": buffer_250.difference(buffer_100),
    }

    del buffer_50, buffer_100, buffer_250, road_geometries
    gc.collect()

    log("Unclipped distance zones created.")

    return zones


def clip_zones_to_boundary(zones, district):
    """Clip each non-overlapping band to the Wayanad boundary."""

    print_section("CLIPPING ZONES TO WAYANAD")

    clipped_zones = {}

    for name, geometry in zones.items():
        log(f"Clipping {name}...")

        clipped = geometry.intersection(district)

        if clipped.is_empty:
            raise ValueError(f"{name} became empty after district clipping.")

        if not clipped.is_valid:
            clipped = clipped.buffer(0)

        if clipped.is_empty or not clipped.is_valid:
            raise ValueError(f"{name} is invalid after boundary clipping.")

        clipped_zones[name] = clipped

        log(f"{name}: {clipped.area / 1_000_000:.3f} km²")

        del geometry
        gc.collect()

    log("All distance zones clipped to Wayanad.")

    return clipped_zones


def validate_zones(zones, district):
    """Check that zones are inside Wayanad and do not overlap."""

    print_section("DISTANCE ZONE VALIDATION")

    tolerance_m2 = 1.0
    names = list(zones.keys())

    for name, geometry in zones.items():
        outside_area = geometry.difference(district).area

        if outside_area > tolerance_m2:
            raise ValueError(
                f"{name} extends outside Wayanad by "
                f"{outside_area:.3f} m²."
            )

        if not geometry.is_valid:
            raise ValueError(f"{name} contains invalid geometry.")

        log(
            f"{name}: boundary check passed; "
            f"outside area {outside_area:.6f} m²."
        )

    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            first_name = names[i]
            second_name = names[j]

            overlap_area = zones[first_name].intersection(
                zones[second_name]
            ).area

            log(
                f"Overlap {first_name} / {second_name}: "
                f"{overlap_area:.6f} m²"
            )

            if overlap_area > tolerance_m2:
                raise ValueError(
                    f"Distance zones overlap: "
                    f"{first_name} and {second_name}."
                )

    total_zone_area = sum(
        geometry.area for geometry in zones.values()
    )

    if total_zone_area > district.area + tolerance_m2:
        raise ValueError(
            "Combined distance-zone area exceeds district area."
        )

    log("All distance-zone validation checks passed.")


def get_zone_areas(zones):
    results = {}

    print_section("CLIPPED DISTANCE ZONE AREAS")

    for name, geometry in zones.items():
        area_km2 = geometry.area / 1_000_000
        results[name] = float(area_km2)
        log(f"{name}: {area_km2:.3f} km²")

    return results


def prepare_zone_shapes(zones, target_crs):
    zone_gdf = gpd.GeoDataFrame(
        {"zone": list(zones.keys())},
        geometry=list(zones.values()),
        crs=ANALYSIS_CRS,
    )

    zone_gdf = zone_gdf.to_crs(target_crs)

    shapes = [
        (mapping(geometry), ZONE_IDS[name])
        for name, geometry in zip(
            zone_gdf["zone"],
            zone_gdf.geometry,
        )
    ]

    # Bounds include all three transformed zones.
    combined_bounds = tuple(
        float(value) for value in zone_gdf.total_bounds
    )

    return shapes, combined_bounds


def get_raster_statistics(raster_path, zones, dataset_name):
    log(f"\nProcessing {dataset_name}...")
    start = time.time()

    results = {}

    with rasterio.open(raster_path) as src:

        if src.crs is None:
            raise ValueError(f"{dataset_name} raster has no CRS.")

        log(f"CRS: {src.crs}")
        log(f"Resolution: {src.res}")
        log(f"Dimensions: {src.width:,} x {src.height:,}")
        log(f"NoData value: {src.nodata}")

        log("Transforming all clipped zones to raster CRS...")

        shapes, bounds = prepare_zone_shapes(zones, src.crs)

        # Confirm that the combined zone bounds overlap the raster.
        raster_bounds = src.bounds

        overlaps_raster = (
            bounds[2] > raster_bounds.left
            and bounds[0] < raster_bounds.right
            and bounds[3] > raster_bounds.bottom
            and bounds[1] < raster_bounds.top
        )

        if not overlaps_raster:
            raise ValueError(
                f"{dataset_name}: distance zones do not overlap raster."
            )

        # Use the combined bounds of ALL zones, not only the outer zone.
        window = from_bounds(
            *bounds,
            transform=src.transform,
        )

        # Expand to integer pixel boundaries to avoid dropping edge cells.
        window = (
            window
            .round_offsets(op=math.floor)
            .round_lengths(op=math.ceil)
        )

        full_window = Window(0, 0, src.width, src.height)
        window = window.intersection(full_window)

        if window.width <= 0 or window.height <= 0:
            raise ValueError(
                f"{dataset_name}: calculated raster window is empty."
            )

        log(
            "Reading raster window: "
            f"{int(window.width):,} x "
            f"{int(window.height):,} pixels."
        )

        log("Rasterizing clipped distance zones...")

        zone_raster = rasterize(
            shapes,
            out_shape=(
                int(window.height),
                int(window.width),
            ),
            transform=src.window_transform(window),
            fill=0,
            dtype="uint8",
            all_touched=False,
        )

        log("Distance zones rasterized.")
        log("Reading source raster window...")

        array = src.read(
            1,
            window=window,
            masked=True,
        )

        values = np.asarray(array.data)

        # Use the raster's own mask and numerical validity.
        # Do not apply a generic 65535 sentinel to unrelated rasters.
        invalid = (
            np.ma.getmaskarray(array)
            | ~np.isfinite(values)
            | (np.abs(values) > 1e20)
        )

        log("Raster loaded. Calculating statistics...")

        for zone_name, zone_id in ZONE_IDS.items():

            zone_mask = zone_raster == zone_id

            zone_pixel_count = int(np.count_nonzero(zone_mask))

            selected = zone_mask & ~invalid
            zone_values = values[selected]

            valid_pixel_count = int(zone_values.size)

            if zone_pixel_count == 0:
                results[zone_name] = {
                    "zone_pixels": 0,
                    "valid_pixels": 0,
                    "valid_pixel_coverage_percent": 0.0,
                    "message": "No raster pixels assigned to zone.",
                }

                log(f"{zone_name}: no raster pixels.")
                continue

            coverage_percent = (
                100.0 * valid_pixel_count / zone_pixel_count
            )

            if valid_pixel_count == 0:
                results[zone_name] = {
                    "zone_pixels": zone_pixel_count,
                    "valid_pixels": 0,
                    "valid_pixel_coverage_percent": float(
                        coverage_percent
                    ),
                    "message": "No valid raster pixels in zone.",
                }

                log(f"{zone_name}: no valid raster pixels.")
                continue

            stats = {
                "zone_pixels": zone_pixel_count,
                "valid_pixels": valid_pixel_count,
                "valid_pixel_coverage_percent": float(
                    coverage_percent
                ),
                "mean": float(np.mean(zone_values)),
                "raster_resolution": [
                    float(src.res[0]),
                    float(src.res[1]),
                ],
                "raster_crs": str(src.crs),
                "raster_nodata": (
                    float(src.nodata)
                    if src.nodata is not None
                    else None
                ),
            }

            if dataset_name == "TREE COVER":

                tree_pixels = int(
                    np.count_nonzero(zone_values > 0.5)
                )

                stats["tree_cover_pixels"] = tree_pixels

                stats["tree_cover_percent"] = float(
                    100 * tree_pixels / valid_pixel_count
                )

                stats["interpretation"] = (
                    "Percentage of valid pixels with tree-cover "
                    "value above 0.5 in the binary tree-cover raster."
                )

            elif dataset_name == "SLOPE":

                stats["median"] = float(np.median(zone_values))

                stats["p90"] = float(
                    np.percentile(zone_values, 90)
                )

                stats["above_15_degrees_percent"] = float(
                    100
                    * np.count_nonzero(zone_values > 15)
                    / valid_pixel_count
                )

                stats["above_30_degrees_percent"] = float(
                    100
                    * np.count_nonzero(zone_values > 30)
                    / valid_pixel_count
                )

            elif dataset_name == "GHSL BUILT-UP CHANGE":

                positive = zone_values[zone_values > 0]
                negative = zone_values[zone_values < 0]

                stats["net_change_hectares"] = float(
                    np.sum(zone_values, dtype=np.float64) / 10000
                )

                stats["positive_change_hectares"] = float(
                    np.sum(positive, dtype=np.float64) / 10000
                )

                stats["negative_change_hectares"] = float(
                    np.sum(negative, dtype=np.float64) / 10000
                )

                stats["positive_change_pixels"] = int(positive.size)
                stats["negative_change_pixels"] = int(negative.size)

                stats["interpretation"] = (
                    "Sum of signed GHSL built-up surface changes "
                    "within valid raster pixels, converted from "
                    "square metres to hectares."
                )

            results[zone_name] = stats

            log(
                f"{zone_name}: "
                f"{valid_pixel_count:,}/{zone_pixel_count:,} "
                f"valid pixels "
                f"({coverage_percent:.2f}% coverage)."
            )

        del array
        del values
        del invalid
        del zone_raster
        gc.collect()

    log(
        f"{dataset_name} completed in "
        f"{time.time() - start:.1f} seconds."
    )

    return results


def analyze_rivers(roads):
    print_section("RIVER RELATIONSHIP")

    log("Loading river network...")

    rivers = gpd.read_file(RIVER_FILE)

    if rivers.crs is None:
        raise ValueError("River layer has no CRS.")

    rivers = rivers.to_crs(ANALYSIS_CRS)

    rivers = rivers[
        rivers.geometry.notna()
        & ~rivers.geometry.is_empty
        & rivers.geometry.is_valid
    ].copy()

    if rivers.empty:
        raise ValueError("No valid river geometries.")

    log(f"River features loaded: {len(rivers):,}")

    river_geometries = rivers.geometry.tolist()

    log("Dissolving river network in batches...")

    river_union = union_in_batches(
        river_geometries,
        "River network dissolve",
    )

    log(
        f"Creating {RIVER_BUFFER_DISTANCE} m river proximity zone..."
    )

    river_buffer = river_union.buffer(RIVER_BUFFER_DISTANCE)

    log("Calculating road proximity to rivers...")

    affected = roads.geometry.intersection(river_buffer)

    road_length_near_rivers_km = affected.length.sum() / 1000

    log("Checking direct road-river intersections...")

    intersecting_roads = int(
        roads.geometry.intersects(river_union).sum()
    )

    del river_geometries
    del river_union
    del river_buffer
    del affected
    gc.collect()

    return {
        "river_features": int(len(rivers)),

        # Preserved for compatibility with existing frontend/API.
        "roads_intersecting_rivers": intersecting_roads,

        # Explicit description of what the count measures.
        "road_features_intersecting_rivers": intersecting_roads,

        "intersection_count_unit": (
            "Road line features intersecting the dissolved river "
            "network; not a count of unique crossing locations."
        ),

        "road_length_within_30m_of_rivers_km": float(
            road_length_near_rivers_km
        ),

        "river_buffer_distance_m": RIVER_BUFFER_DISTANCE,
    }


def main():

    total_start = time.time()

    print_section(
        "ECOSPECTIVE - ROAD ENVIRONMENTAL EXPOSURE"
    )

    check_files()

    district = load_boundary()

    roads = load_roads()

    zones = create_distance_zones(roads)

    zones = clip_zones_to_boundary(zones, district)

    validate_zones(zones, district)

    road_summary = {
        "line_features": int(len(roads)),
        "total_road_length_km": float(
            roads["length_km"].sum()
        ),
        "road_classes": {
            str(name): {
                "features": int(len(group)),
                "length_km": float(group["length_km"].sum()),
            }
            for name, group in roads.groupby(
                "highway",
                dropna=False,
            )
        },
        "analysis_crs": ANALYSIS_CRS,
    }

    print_section("ROAD NETWORK")

    log(f"Line features: {road_summary['line_features']:,}")

    log(
        "Total length: "
        f"{road_summary['total_road_length_km']:,.3f} km"
    )

    zone_areas = get_zone_areas(zones)

    print_section("TREE COVER EXPOSURE")

    tree_stats = get_raster_statistics(
        TREE_FILE,
        zones,
        "TREE COVER",
    )

    for zone, stats in tree_stats.items():
        log(f"{zone}: {stats}")

    print_section("SLOPE EXPOSURE")

    slope_stats = get_raster_statistics(
        SLOPE_FILE,
        zones,
        "SLOPE",
    )

    for zone, stats in slope_stats.items():
        log(f"{zone}: {stats}")

    print_section("GHSL BUILT-UP CHANGE")

    ghsl_stats = get_raster_statistics(
        GHSL_FILE,
        zones,
        "GHSL BUILT-UP CHANGE",
    )

    for zone, stats in ghsl_stats.items():
        log(f"{zone}: {stats}")

    river_stats = analyze_rivers(roads)

    for key, value in river_stats.items():
        log(f"{key}: {value}")

    report = {
        "project": "ECOSPECTIVE",
        "study_area": "Wayanad, Kerala, India",
        "analysis_type": "Road environmental spatial exposure",

        "road_data": (
            "OpenStreetMap current mapped road network"
        ),

        "boundary_data": (
            "Wayanad district boundary GeoJSON"
        ),

        "analysis_crs": ANALYSIS_CRS,
        "boundary_clipped": True,

        "buffer_zone_areas_km2": zone_areas,
        "road_network": road_summary,
        "tree_cover": tree_stats,
        "slope": slope_stats,
        "ghsl_built_up_change_2015_2020": ghsl_stats,
        "rivers": river_stats,

        "methodology": {
            "distance_zones": [
                "0-50 metres",
                "50-100 metres",
                "100-250 metres",
            ],

            "buffer_method": (
                "Individual road-segment buffers dissolved "
                "in batches; non-overlapping distance bands."
            ),

            "boundary_clipping": (
                "All distance bands intersected with the "
                "Wayanad district boundary in EPSG:32643 "
                "before area and raster calculations."
            ),

            "zone_validation": (
                "Checked that clipped zones are valid, "
                "inside the district boundary and non-overlapping."
            ),

            "buffer_distances_metres": BUFFER_DISTANCES,
            "buffer_batch_size": BATCH_SIZE,

            "raster_sampling": (
                "Pixel-centre inclusion using all_touched=False; "
                "each pixel is assigned to at most one distance band."
            ),

            "raster_window": (
                "Calculated from the combined bounds of all three "
                "transformed distance zones and expanded to integer "
                "pixel boundaries."
            ),

            "raster_coverage": (
                "Valid pixel coverage is reported as the number "
                "of valid pixels divided by the number of pixels "
                "assigned to each zone."
            ),

            "tree_cover_encoding": (
                "Binary tree-cover raster: values above 0.5 "
                "represent tree-cover pixels."
            ),

            "ghsl_measurement": (
                "Signed GHSL built-up surface change in square "
                "metres per cell, summed within each zone and "
                "converted to hectares."
            ),

            "river_intersection_count": (
                "Counts road line features intersecting the "
                "dissolved river network, not unique crossing points."
            ),

            "analysis_crs": ANALYSIS_CRS,
        },

        "limitations": [
            "Current OSM road locations do not establish construction dates.",
            "Spatial proximity does not prove environmental causation.",
            "Tree cover represents the supplied binary raster derived from ESA WorldCover 2021 classification.",
            "Tree-cover percentages are pixel-based, not exact area-weighted estimates.",
            "Slope raster has approximately 90 metre resolution.",
            "GHSL built-up change is not road-specific.",
            "GHSL change values are estimated built-up surface changes.",
            "Buffer zones measure proximity, not direct construction footprints.",
            "Raster statistics depend on resolution, alignment and valid pixel coverage.",
            "Raster percentages use pixel counts and may not represent exact ground-area proportions where pixel ground areas differ.",
            "Road-river proximity does not establish pollution or ecological damage.",
            "The river intersection count represents road features, not unique crossing locations.",
            "Road network and river proximity measurements use the supplied clipped road dataset.",
        ],
    }

    with OUTPUT_FILE.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=4)

    print_section("ANALYSIS COMPLETED")

    log(f"Report saved to:\n{OUTPUT_FILE}")

    log(
        "Total execution time: "
        f"{time.time() - total_start:.1f} seconds."
    )


if __name__ == "__main__":
    main()
