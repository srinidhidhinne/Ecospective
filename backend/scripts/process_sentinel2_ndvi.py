
"""
ECOSPECTIVE - Wayanad Sentinel-2 NDVI processing

Inputs:
- Sentinel-2 B04 (Red, 10m), four tiles per date
- Sentinel-2 B08 (NIR, 10m), four tiles per date
- Sentinel-2 SCL (20m), four tiles per date
- Wayanad_Boundary.geojson

Outputs:
- NDVI_2023-12-27.tif
- NDVI_2025-12-13.tif
- NDVI_Change_2025_minus_2023.tif
- NDVI_Processing_Report.json

Processing:
- Mosaics all four tiles for each date.
- Uses a common Wayanad-wide 10m grid for both dates.
- Resamples SCL to 10m using nearest-neighbour.
- Masks clouds, shadows, invalid and uncertain SCL classes.
- Clips results to the Wayanad boundary.
- Reports valid coverage against the full district area.
"""

import json
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import rasterio

from pyproj import Geod
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.merge import merge
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_geom
from shapely.geometry import shape


PROJECT_ROOT = Path(__file__).resolve().parents[2]

BOUNDARY_FILE = (
    PROJECT_ROOT / "public" / "data" / "Wayanad_Boundary.geojson"
)

INPUT_DIR = PROJECT_ROOT / "data" / "sentinel2"
OUTPUT_DIR = INPUT_DIR / "processed"

DATES = ["2023-12-27", "2025-12-13"]

TILES = ["T43PEN", "T43PEP", "T43PFN", "T43PFP"]

INVALID_SCL_CLASSES = [0, 1, 2, 3, 7, 8, 9, 10, 11]

RESOLUTION = 10
SCL_RESOLUTION = 20

NODATA = -9999.0

TARGET_CRS = "EPSG:32643"

GEOD = Geod(ellps="WGS84")


def load_boundary():
    if not BOUNDARY_FILE.exists():
        raise FileNotFoundError(
            f"Wayanad boundary not found: {BOUNDARY_FILE}"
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
            geometries.append(geometry)

    if not geometries:
        raise ValueError(
            "No valid geometries found in boundary GeoJSON."
        )

    return geometries


def calculate_boundary_area_km2(geometries):
    total_area = 0.0

    for geometry in geometries:
        polygon = shape(geometry)
        area, _ = GEOD.geometry_area_perimeter(polygon)
        total_area += abs(area)

    return total_area / 1_000_000


def project_boundary(geometries):
    return [
        transform_geom(
            "EPSG:4326",
            TARGET_CRS,
            geometry,
        )
        for geometry in geometries
    ]


def calculate_common_bounds(projected_geometries):
    """
    Calculate a shared extent snapped to 20m boundaries.

    This ensures both dates use exactly the same 10m grid
    and that the 20m SCL mosaic is aligned to that grid.
    """

    bounds = [
        (
            geometry["coordinates"]
            if geometry["type"] == "GeometryCollection"
            else None
        )
        for geometry in []
    ]

    from shapely.geometry import shape as geometry_shape

    projected_shapes = [
        geometry_shape(geometry)
        for geometry in projected_geometries
    ]

    min_x = min(item.bounds[0] for item in projected_shapes)
    min_y = min(item.bounds[1] for item in projected_shapes)
    max_x = max(item.bounds[2] for item in projected_shapes)
    max_y = max(item.bounds[3] for item in projected_shapes)

    left = np.floor(min_x / SCL_RESOLUTION) * SCL_RESOLUTION
    bottom = np.floor(min_y / SCL_RESOLUTION) * SCL_RESOLUTION
    right = np.ceil(max_x / SCL_RESOLUTION) * SCL_RESOLUTION
    top = np.ceil(max_y / SCL_RESOLUTION) * SCL_RESOLUTION

    return (
        float(left),
        float(bottom),
        float(right),
        float(top),
    )


def find_tile_band(date, tile, pattern):
    tile_directory = INPUT_DIR / date / tile

    if not tile_directory.exists():
        raise FileNotFoundError(
            f"Missing tile directory: {tile_directory}"
        )

    matches = list(tile_directory.glob(pattern))

    if len(matches) != 1:
        raise FileNotFoundError(
            f"Expected exactly one {pattern} file in "
            f"{tile_directory}; found {len(matches)}."
        )

    return matches[0]


def collect_tile_paths(date):
    paths = {
        "red": [],
        "nir": [],
        "scl": [],
    }

    for tile in TILES:
        paths["red"].append(
            find_tile_band(date, tile, "*_B04_10m.jp2")
        )

        paths["nir"].append(
            find_tile_band(date, tile, "*_B08_10m.jp2")
        )

        paths["scl"].append(
            find_tile_band(date, tile, "*_SCL_20m.jp2")
        )

    return paths


def validate_tile_sources(paths):
    """
    Validate each tile's B04/B08 alignment and all source CRSs.
    """

    metadata = []

    with ExitStack() as stack:
        for index, tile in enumerate(TILES):
            red = stack.enter_context(
                rasterio.open(paths["red"][index])
            )

            nir = stack.enter_context(
                rasterio.open(paths["nir"][index])
            )

            scl = stack.enter_context(
                rasterio.open(paths["scl"][index])
            )

            if red.crs != TARGET_CRS:
                raise ValueError(
                    f"{tile} B04 CRS is {red.crs}, "
                    f"expected {TARGET_CRS}."
                )

            if nir.crs != red.crs:
                raise ValueError(
                    f"{tile} B04 and B08 CRS mismatch."
                )

            if scl.crs != red.crs:
                raise ValueError(
                    f"{tile} SCL CRS mismatch."
                )

            if (
                red.width != nir.width
                or red.height != nir.height
                or red.transform != nir.transform
            ):
                raise ValueError(
                    f"{tile} B04 and B08 are not aligned."
                )

            if (
                abs(red.res[0]) != RESOLUTION
                or abs(red.res[1]) != RESOLUTION
            ):
                raise ValueError(
                    f"{tile} B04 is not at 10m resolution."
                )

            if (
                abs(scl.res[0]) != SCL_RESOLUTION
                or abs(scl.res[1]) != SCL_RESOLUTION
            ):
                raise ValueError(
                    f"{tile} SCL is not at 20m resolution."
                )

            metadata.append({
                "tile": tile,
                "red_dimensions": [
                    red.width,
                    red.height,
                ],
                "red_resolution": list(red.res),
                "scl_dimensions": [
                    scl.width,
                    scl.height,
                ],
                "crs": str(red.crs),
            })

    return metadata


def calculate_statistics(values):
    valid = np.asarray(values, dtype=np.float32)
    valid = valid[np.isfinite(valid)]

    if valid.size == 0:
        return {
            "valid_pixels": 0,
            "mean": None,
            "median": None,
            "minimum": None,
            "maximum": None,
            "percentiles": {},
        }

    percentiles = np.percentile(
        valid,
        [5, 25, 50, 75, 95],
    )

    return {
        "valid_pixels": int(valid.size),
        "mean": float(np.mean(valid)),
        "median": float(np.median(valid)),
        "minimum": float(np.min(valid)),
        "maximum": float(np.max(valid)),
        "percentiles": {
            "5": float(percentiles[0]),
            "25": float(percentiles[1]),
            "50": float(percentiles[2]),
            "75": float(percentiles[3]),
            "95": float(percentiles[4]),
        },
    }


def save_raster(path, array, transform, crs):
    data = np.asarray(
        np.ma.filled(array, NODATA),
        dtype=np.float32,
    )

    profile = {
        "driver": "GTiff",
        "height": data.shape[0],
        "width": data.shape[1],
        "count": 1,
        "dtype": "float32",
        "crs": crs,
        "transform": transform,
        "nodata": NODATA,
        "compress": "deflate",
        "predictor": 3,
        "tiled": True,
    }

    with rasterio.open(path, "w", **profile) as destination:
        destination.write(data, 1)
        destination.set_band_description(1, path.stem)


def mosaic_band(paths, bounds, resolution):
    """
    Mosaic four source tiles into the requested common extent.
    """

    with ExitStack() as stack:
        sources = [
            stack.enter_context(rasterio.open(path))
            for path in paths
        ]

        mosaic_data, transform = merge(
            sources,
            bounds=bounds,
            res=resolution,
            nodata=0,
            dtype=sources[0].dtypes[0],
            method="first",
        )

    return mosaic_data[0], transform


def process_date(
    date,
    projected_geometries,
    bounds,
    boundary_area_km2,
):
    print("\n" + "=" * 75)
    print("PROCESSING:", date)
    print("=" * 75)

    paths = collect_tile_paths(date)
    tile_metadata = validate_tile_sources(paths)

    print("Mosaicking B04...")
    red, red_transform = mosaic_band(
        paths["red"],
        bounds,
        RESOLUTION,
    )

    print("Mosaicking B08...")
    nir, nir_transform = mosaic_band(
        paths["nir"],
        bounds,
        RESOLUTION,
    )

    if (
        red.shape != nir.shape
        or red_transform != nir_transform
    ):
        raise ValueError(
            f"{date}: B04 and B08 mosaics are not aligned."
        )

    height, width = red.shape

    print("Mosaicking 20m SCL...")
    scl_mosaic, scl_transform = mosaic_band(
        paths["scl"],
        bounds,
        SCL_RESOLUTION,
    )

    print("Resampling SCL to the 10m grid...")

    scl = np.zeros(
        (height, width),
        dtype=np.uint8,
    )

    reproject(
        source=scl_mosaic,
        destination=scl,
        src_transform=scl_transform,
        src_crs=TARGET_CRS,
        src_nodata=0,
        dst_transform=red_transform,
        dst_crs=TARGET_CRS,
        dst_nodata=0,
        resampling=Resampling.nearest,
    )

    print("Applying Wayanad boundary mask...")

    inside_boundary = geometry_mask(
        projected_geometries,
        out_shape=(height, width),
        transform=red_transform,
        invert=True,
    )

    total_boundary_pixels = int(inside_boundary.sum())

    red_data = red.astype(np.float32)
    nir_data = nir.astype(np.float32)

    invalid_scl = np.isin(
        scl,
        INVALID_SCL_CLASSES,
    )

    invalid = (
        ~inside_boundary
        | invalid_scl
        | (red_data <= 0)
        | (nir_data <= 0)
    )

    denominator = nir_data + red_data

    invalid |= denominator <= 0

    with np.errstate(
        divide="ignore",
        invalid="ignore",
    ):
        ndvi_values = (
            nir_data - red_data
        ) / denominator

    invalid |= ~np.isfinite(ndvi_values)

    ndvi_values = np.clip(
        ndvi_values,
        -1.0,
        1.0,
    )

    ndvi = np.ma.array(
        ndvi_values.astype(np.float32),
        mask=invalid,
    )

    valid_pixels = int(ndvi.count())
    pixel_area_m2 = RESOLUTION * RESOLUTION

    valid_area_km2 = (
        valid_pixels * pixel_area_m2 / 1_000_000
    )

    rasterized_boundary_area_km2 = (
        total_boundary_pixels * pixel_area_m2 / 1_000_000
    )

    valid_coverage = (
        valid_area_km2 / boundary_area_km2 * 100
        if boundary_area_km2
        else 0
    )

    rasterized_coverage = (
        valid_pixels / total_boundary_pixels * 100
        if total_boundary_pixels
        else 0
    )

    scl_counts = {}

    for class_value in range(12):
        count = int(
            np.count_nonzero(
                inside_boundary & (scl == class_value)
            )
        )

        if count:
            scl_counts[str(class_value)] = count

    statistics = calculate_statistics(
        ndvi.compressed()
    )

    statistics.update({
        "date": date,
        "total_boundary_pixels": total_boundary_pixels,
        "valid_area_km2": round(valid_area_km2, 4),
        "district_boundary_area_km2": round(
            boundary_area_km2,
            4,
        ),
        "rasterized_boundary_area_km2": round(
            rasterized_boundary_area_km2,
            4,
        ),
        "valid_coverage_of_district_percent": round(
            valid_coverage,
            2,
        ),
        "valid_percentage_of_rasterized_boundary": round(
            rasterized_coverage,
            2,
        ),
        "masked_boundary_pixels": (
            total_boundary_pixels - valid_pixels
        ),
        "scl_class_pixel_counts": scl_counts,
        "scl_invalid_classes": INVALID_SCL_CLASSES,
        "resolution_metres": RESOLUTION,
        "crs": TARGET_CRS,
        "dimensions": {
            "width": width,
            "height": height,
        },
        "source_tiles": tile_metadata,
    })

    output_path = OUTPUT_DIR / f"NDVI_{date}.tif"

    save_raster(
        output_path,
        ndvi,
        red_transform,
        TARGET_CRS,
    )

    print("Output:", output_path)
    print("Dimensions:", width, "x", height)
    print("Valid pixels:", valid_pixels)
    print("Valid area (km2):", round(valid_area_km2, 2))
    print(
        "Valid coverage of full district:",
        round(valid_coverage, 2),
        "%",
    )
    print("Mean NDVI:", statistics["mean"])

    return {
        "ndvi": ndvi,
        "transform": red_transform,
        "crs": TARGET_CRS,
        "statistics": statistics,
    }


def main():
    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print("=" * 75)
    print("ECOSPECTIVE - WAYANAD DISTRICT-WIDE NDVI PROCESSING")
    print("=" * 75)

    geometries = load_boundary()
    projected_geometries = project_boundary(geometries)

    boundary_area_km2 = calculate_boundary_area_km2(
        geometries
    )

    bounds = calculate_common_bounds(
        projected_geometries
    )

    print("Boundary area (km2):", round(boundary_area_km2, 4))
    print("Target CRS:", TARGET_CRS)
    print("Common mosaic bounds:", bounds)
    print("Tiles per date:", len(TILES))

    results = {}

    for date in DATES:
        results[date] = process_date(
            date,
            projected_geometries,
            bounds,
            boundary_area_km2,
        )

    first = results[DATES[0]]
    second = results[DATES[1]]

    if (
        first["ndvi"].shape != second["ndvi"].shape
        or first["transform"] != second["transform"]
        or first["crs"] != second["crs"]
    ):
        raise ValueError(
            "The two NDVI rasters do not share the same grid."
        )

    print("\nCalculating NDVI change...")

    valid_both = (
        ~np.ma.getmaskarray(first["ndvi"])
        & ~np.ma.getmaskarray(second["ndvi"])
    )

    change_values = (
        second["ndvi"].data - first["ndvi"].data
    )

    change = np.ma.array(
        change_values.astype(np.float32),
        mask=~valid_both,
    )

    comparison_valid_pixels = int(valid_both.sum())

    pixel_area_m2 = RESOLUTION * RESOLUTION

    comparison_valid_area_km2 = (
        comparison_valid_pixels
        * pixel_area_m2
        / 1_000_000
    )

    comparison_coverage_percent = (
        comparison_valid_area_km2
        / boundary_area_km2
        * 100
        if boundary_area_km2
        else 0
    )

    change_statistics = calculate_statistics(
        change.compressed()
    )

    change_statistics.update({
        "valid_area_km2": round(
            comparison_valid_area_km2,
            4,
        ),
        "valid_coverage_of_district_percent": round(
            comparison_coverage_percent,
            2,
        ),
    })

    change_path = (
        OUTPUT_DIR / "NDVI_Change_2025_minus_2023.tif"
    )

    save_raster(
        change_path,
        change,
        first["transform"],
        first["crs"],
    )

    report = {
        "study_region": "Wayanad, Kerala, India",
        "method": "Sentinel-2 L2A district-wide NDVI comparison",
        "dates": DATES,
        "source_tiles": TILES,
        "target_crs": TARGET_CRS,
        "resolution_metres": RESOLUTION,
        "scl_original_resolution_metres": SCL_RESOLUTION,
        "scl_resampling": "nearest",
        "cloud_mask_classes_excluded": INVALID_SCL_CLASSES,
        "boundary_area_km2": round(
            boundary_area_km2,
            4,
        ),
        "common_grid": {
            "bounds": list(bounds),
            "width": int(first["ndvi"].shape[1]),
            "height": int(first["ndvi"].shape[0]),
            "transform": list(first["transform"]),
        },
        "comparison": {
            "definition": (
                "NDVI 2025-12-13 minus NDVI 2023-12-27"
            ),
            "valid_pixels": comparison_valid_pixels,
            "valid_area_km2": round(
                comparison_valid_area_km2,
                4,
            ),
            "valid_coverage_of_district_percent": round(
                comparison_coverage_percent,
                2,
            ),
            "change_statistics": change_statistics,
        },
        "date_statistics": {
            date: results[date]["statistics"]
            for date in DATES
        },
        "limitations": [
            "NDVI change is not proof of development-caused vegetation loss.",
            "Only two acquisition dates are used in this pilot comparison.",
            "Seasonal, atmospheric and land-management differences may affect NDVI.",
            "Cloud, shadow, invalid and uncertain SCL classes are excluded.",
            "SCL is originally 20m; nearest-neighbour resampling does not create new 10m classification detail.",
            "This comparison is not a trained ML prediction.",
            "Valid area is estimated from valid 10m pixels and compared with the geodesic district boundary area.",
        ],
    }

    report_path = OUTPUT_DIR / "NDVI_Processing_Report.json"

    with open(
        report_path,
        "w",
        encoding="utf-8",
    ) as file:
        json.dump(
            report,
            file,
            indent=4,
        )

    print("\n" + "=" * 75)
    print("DISTRICT-WIDE NDVI PROCESSING COMPLETED")
    print("=" * 75)

    print(
        "2023 valid coverage:",
        results[DATES[0]]["statistics"][
            "valid_coverage_of_district_percent"
        ],
        "%",
    )

    print(
        "2025 valid coverage:",
        results[DATES[1]]["statistics"][
            "valid_coverage_of_district_percent"
        ],
        "%",
    )

    print(
        "Common valid comparison coverage:",
        round(comparison_coverage_percent, 2),
        "%",
    )

    print("Mean NDVI change:", change_statistics["mean"])
    print("Change raster:", change_path)
    print("Processing report:", report_path)


if __name__ == "__main__":
    main()
