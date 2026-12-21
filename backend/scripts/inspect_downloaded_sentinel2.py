
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data" / "sentinel2"

DATES = ["2023-12-27", "2025-12-13"]

BANDS = {
    "B04": "*_B04_10m.jp2",
    "B08": "*_B08_10m.jp2",
    "SCL": "*_SCL_20m.jp2",
}


def inspect_raster(path):
    with rasterio.open(path) as src:
        print(f"\nFile: {path.name}")
        print("Driver:", src.driver)
        print("CRS:", src.crs)
        print("Dimensions:", src.width, "x", src.height)
        print("Resolution:", src.res)
        print("Bounds:", src.bounds)
        print("Data type:", src.dtypes[0])
        print("NoData:", src.nodata)

        height = min(512, src.height)
        width = min(512, src.width)

        sample = src.read(
            1,
            out_shape=(height, width),
            resampling=Resampling.nearest,
            masked=True,
        )

        valid = sample.compressed()

        if valid.size:
            print("Sample minimum:", float(valid.min()))
            print("Sample maximum:", float(valid.max()))

            if "SCL" in path.name:
                values, counts = np.unique(
                    valid.astype(np.int32),
                    return_counts=True,
                )

                print("Sample SCL classes:")

                for value, count in zip(values, counts):
                    print(f"  Class {value}: {count} pixels")

        return {
            "crs": src.crs,
            "width": src.width,
            "height": src.height,
            "transform": src.transform,
            "bounds": src.bounds,
            "resolution": src.res,
        }


def main():
    print("=" * 70)
    print("ECOSPECTIVE - SENTINEL-2 RASTER VALIDATION")
    print("=" * 70)

    for date in DATES:
        print("\n" + "=" * 70)
        print("DATE:", date)
        print("=" * 70)

        date_dir = DATA_DIR / date

        if not date_dir.exists():
            print("ERROR: Directory not found:", date_dir)
            continue

        metadata = {}

        for band, pattern in BANDS.items():
            matches = list(date_dir.glob(pattern))

            if len(matches) != 1:
                print(
                    f"\nERROR: Expected one {band} file, "
                    f"found {len(matches)}"
                )
                continue

            metadata[band] = inspect_raster(matches[0])

        if not all(band in metadata for band in BANDS):
            print("\nValidation incomplete.")
            continue

        red = metadata["B04"]
        nir = metadata["B08"]
        scl = metadata["SCL"]

        print("\nGRID VALIDATION")

        same_red_nir_grid = (
            red["crs"] == nir["crs"]
            and red["width"] == nir["width"]
            and red["height"] == nir["height"]
            and red["transform"] == nir["transform"]
        )

        print("B04 and B08 same grid:", same_red_nir_grid)

        same_crs = (
            red["crs"] == nir["crs"] == scl["crs"]
        )

        print("All bands same CRS:", same_crs)

        print(
            "SCL resolution differs from 10m bands:",
            scl["resolution"] != red["resolution"],
        )

        if not same_red_nir_grid:
            print("WARNING: Red and NIR grids need alignment.")

        if not same_crs:
            print("WARNING: Bands need CRS alignment.")

    print("\n" + "=" * 70)
    print("RASTER INSPECTION FINISHED")
    print("=" * 70)


if __name__ == "__main__":
    main()
