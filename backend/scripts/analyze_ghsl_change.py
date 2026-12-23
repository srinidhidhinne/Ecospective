
import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.mask import mask


PROJECT_ROOT = Path(__file__).resolve().parents[2]

BOUNDARY_FILE = PROJECT_ROOT / "public" / "data" / "Wayanad_Boundary.geojson"
GHSL_DIR = PROJECT_ROOT / "data" / "ghsl"
OUTPUT_DIR = GHSL_DIR / "processed"

YEAR_FILES = {
    2015: GHSL_DIR / "2015" /
    "GHS_BUILT_S_E2015_GLOBE_R2023A_4326_3ss_V1_0_R8_C26.tif",

    2020: GHSL_DIR / "2020" /
    "GHS_BUILT_S_E2020_GLOBE_R2023A_4326_3ss_V1_0_R8_C26.tif",
}

GHSL_NODATA = 65535
CHANGE_NODATA = -9999


def load_boundary():
    with open(BOUNDARY_FILE, "r", encoding="utf-8") as file:
        geojson = json.load(file)

    geometries = [
        feature["geometry"]
        for feature in geojson["features"]
        if feature.get("geometry")
    ]

    if not geometries:
        raise ValueError("No valid boundary geometry found.")

    return geometries


def extract_district_raster(path, geometries):
    with rasterio.open(path) as src:
        if src.crs is None:
            raise ValueError(f"Missing CRS: {path}")

        if src.crs.to_epsg() != 4326:
            raise ValueError(
                f"Expected EPSG:4326, found {src.crs}"
            )

        cropped, transform = mask(
            src,
            geometries,
            crop=True,
            filled=False
        )

        values = cropped[0].astype(np.int32)

        valid = (
            ~np.ma.getmaskarray(cropped[0])
            & (values != GHSL_NODATA)
        )

        profile = src.profile.copy()
        profile.update(
            height=values.shape[0],
            width=values.shape[1],
            transform=transform,
            count=1,
            dtype="uint16",
            nodata=GHSL_NODATA,
            compress="lzw"
        )

        return values, valid, profile


def summarize(year, values, valid):
    district_values = values[valid]

    if district_values.size == 0:
        raise ValueError(f"No valid pixels for {year}")

    nonzero = district_values[district_values > 0]

    total_built_m2 = int(np.sum(district_values, dtype=np.int64))

    result = {
        "year": year,
        "valid_cells": int(district_values.size),
        "built_up_cells": int(nonzero.size),
        "zero_built_up_cells": int(
            np.count_nonzero(district_values == 0)
        ),
        "total_built_up_m2": total_built_m2,
        "total_built_up_hectares": round(
            total_built_m2 / 10000, 4
        ),
        "mean_built_up_m2_per_valid_cell": round(
            float(np.mean(district_values)), 4
        ),
        "maximum_built_up_m2_per_cell": int(
            np.max(district_values)
        )
    }

    if nonzero.size:
        result["nonzero_percentiles_m2"] = {
            str(p): round(float(np.percentile(nonzero, p)), 2)
            for p in [25, 50, 75, 90, 95, 99]
        }

    return result


def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    print("=" * 65)
    print("ECOSPECTIVE - GHSL WAYANAD BUILT-UP CHANGE ANALYSIS")
    print("=" * 65)

    geometries = load_boundary()

    print("\nLoading and clipping GHSL rasters...")

    data = {}
    profiles = {}

    for year, path in YEAR_FILES.items():
        if not path.exists():
            raise FileNotFoundError(path)

        print(f"\nProcessing {year}: {path.name}")

        values, valid, profile = extract_district_raster(
            path, geometries
        )

        data[year] = (values, valid)
        profiles[year] = profile

        print("Clipped dimensions:", values.shape)
        print("Valid cells:", int(valid.sum()))
        print("NoData/outside cells:", int(valid.size - valid.sum()))

    values_2015, valid_2015 = data[2015]
    values_2020, valid_2020 = data[2020]

    common_valid = valid_2015 & valid_2020

    if not np.any(common_valid):
        raise ValueError("No common valid pixels between epochs.")

    print("\nCalculating district statistics...")

    stats_2015 = summarize(2015, values_2015, common_valid)
    stats_2020 = summarize(2020, values_2020, common_valid)

    difference = (
        values_2020.astype(np.int32)
        - values_2015.astype(np.int32)
    )

    valid_difference = difference[common_valid]

    increased = int(np.count_nonzero(valid_difference > 0))
    decreased = int(np.count_nonzero(valid_difference < 0))
    unchanged = int(np.count_nonzero(valid_difference == 0))

    total_change_m2 = int(
        np.sum(valid_difference, dtype=np.int64)
    )

    change_report = {
        "analysis": "GHSL built-up surface change",
        "period": "2015-2020",
        "boundary": "Wayanad district",
        "source_product": "GHS-BUILT-S R2023A",
        "source_resolution": "3 arc-seconds",
        "source_crs": "EPSG:4326",
        "measurement_unit": "square metres of built-up surface per cell",
        "common_valid_cells": int(common_valid.sum()),
        "2015": stats_2015,
        "2020": stats_2020,
        "change": {
            "total_change_m2": total_change_m2,
            "total_change_hectares": round(
                total_change_m2 / 10000, 4
            ),
            "increased_cells": increased,
            "decreased_cells": decreased,
            "unchanged_cells": unchanged,
            "mean_change_m2_per_cell": round(
                float(np.mean(valid_difference)), 4
            )
        },
        "limitations": [
            "GHSL built-up surface is an estimate, not a verified construction record.",
            "Built-up change does not identify road construction specifically.",
            "Built-up change does not establish vegetation loss or causation.",
            "The 2015 and 2020 estimates are spatial-temporal model outputs."
        ]
    }

    print("\nWriting clipped rasters...")

    for year in [2015, 2020]:
        values, valid = data[year]

        output = np.full(
            values.shape,
            GHSL_NODATA,
            dtype=np.uint16
        )

        output[valid] = values[valid].astype(np.uint16)

        output_path = (
            OUTPUT_DIR / f"GHSL_BuiltUp_{year}_Wayanad.tif"
        )

        with rasterio.open(
            output_path,
            "w",
            **profiles[year]
        ) as dst:
            dst.write(output, 1)

        print("Saved:", output_path)

    change_output = np.full(
        difference.shape,
        CHANGE_NODATA,
        dtype=np.int32
    )

    change_output[common_valid] = difference[common_valid]

    change_profile = profiles[2015].copy()
    change_profile.update(
        dtype="int32",
        nodata=CHANGE_NODATA,
        compress="lzw"
    )

    change_path = OUTPUT_DIR / "GHSL_BuiltUp_Change_2015_2020.tif"

    with rasterio.open(
        change_path,
        "w",
        **change_profile
    ) as dst:
        dst.write(change_output, 1)

    report_path = OUTPUT_DIR / "GHSL_Change_Report.json"

    with open(report_path, "w", encoding="utf-8") as file:
        json.dump(change_report, file, indent=4)

    print("\n" + "=" * 65)
    print("GHSL CHANGE ANALYSIS COMPLETED")
    print("=" * 65)

    print("\n2015 built-up area:",
          stats_2015["total_built_up_hectares"], "ha")

    print("2020 built-up area:",
          stats_2020["total_built_up_hectares"], "ha")

    print("Net change:",
          change_report["change"]["total_change_hectares"], "ha")

    print("\nCells with increased built-up:", increased)
    print("Cells with decreased built-up:", decreased)
    print("Cells unchanged:", unchanged)

    print("\nReport:", report_path)
    print("Change raster:", change_path)


if __name__ == "__main__":
    main()
