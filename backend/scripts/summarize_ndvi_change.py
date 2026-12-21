
import json
from pathlib import Path

import numpy as np
import rasterio


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data" / "sentinel2" / "processed"

FILES = {
    "2023": DATA_DIR / "NDVI_2023-12-27.tif",
    "2025": DATA_DIR / "NDVI_2025-12-13.tif",
    "change": DATA_DIR / "NDVI_Change_2025_minus_2023.tif",
}

OUTPUT_FILE = DATA_DIR / "NDVI_Change_Exploratory_Statistics.json"


def read_valid(path):
    with rasterio.open(path) as src:
        data = src.read(1, masked=True).astype(np.float32)
        return data, src.transform, src.crs, src.width, src.height


def summarize(values, pixel_area_m2):
    values = np.asarray(values, dtype=np.float64)
    values = values[np.isfinite(values)]

    if values.size == 0:
        raise ValueError("No valid pixels found.")

    thresholds = [-0.20, -0.10, -0.05, 0.0, 0.05, 0.10, 0.20]

    threshold_results = {}

    for threshold in thresholds:
        selected = values < threshold
        threshold_results[str(threshold)] = {
            "pixels": int(selected.sum()),
            "percentage": round(
                float(selected.mean() * 100), 3
            ),
            "area_hectares": round(
                float(selected.sum() * pixel_area_m2 / 10000),
                3,
            ),
        }

    negative = values < 0
    positive = values > 0
    near_zero = np.abs(values) <= 0.05

    return {
        "valid_pixels": int(values.size),
        "mean": float(np.mean(values)),
        "median": float(np.median(values)),
        "standard_deviation": float(np.std(values)),
        "minimum": float(np.min(values)),
        "maximum": float(np.max(values)),
        "percentiles": {
            str(p): float(np.percentile(values, p))
            for p in [1, 5, 10, 25, 50, 75, 90, 95, 99]
        },
        "negative_change": {
            "pixels": int(negative.sum()),
            "percentage": round(
                float(negative.mean() * 100), 3
            ),
        },
        "positive_change": {
            "pixels": int(positive.sum()),
            "percentage": round(
                float(positive.mean() * 100), 3
            ),
        },
        "near_zero_change_within_0_05": {
            "pixels": int(near_zero.sum()),
            "percentage": round(
                float(near_zero.mean() * 100), 3
            ),
        },
        "exploratory_thresholds": threshold_results,
    }


def main():
    for label, path in FILES.items():
        if not path.exists():
            raise FileNotFoundError(f"Missing {label} raster: {path}")

    ndvi_2023, transform_2023, crs_2023, width_2023, height_2023 = (
        read_valid(FILES["2023"])
    )
    ndvi_2025, transform_2025, crs_2025, width_2025, height_2025 = (
        read_valid(FILES["2025"])
    )
    change, transform_change, crs_change, width_change, height_change = (
        read_valid(FILES["change"])
    )

    grids = [
        (transform_2023, crs_2023, width_2023, height_2023),
        (transform_2025, crs_2025, width_2025, height_2025),
        (transform_change, crs_change, width_change, height_change),
    ]

    if not all(grid == grids[0] for grid in grids[1:]):
        raise ValueError("The three rasters do not share the same grid.")

    valid_2023 = ~np.ma.getmaskarray(ndvi_2023)
    valid_2025 = ~np.ma.getmaskarray(ndvi_2025)
    valid_change = ~np.ma.getmaskarray(change)

    common_valid = valid_2023 & valid_2025 & valid_change

    if not common_valid.any():
        raise ValueError("No common valid pixels.")

    values_2023 = ndvi_2023.data[common_valid]
    values_2025 = ndvi_2025.data[common_valid]
    values_change = change.data[common_valid]

    pixel_area_m2 = abs(
        transform_2023.a * transform_2023.e
        - transform_2023.b * transform_2023.d
    )

    result = {
        "study_region": "Wayanad, Kerala, India",
        "comparison": "2025-12-13 minus 2023-12-27",
        "crs": str(crs_2023),
        "resolution_metres": [
            abs(transform_2023.a),
            abs(transform_2023.e),
        ],
        "pixel_area_m2": pixel_area_m2,
        "common_valid_pixels": int(common_valid.sum()),
        "common_valid_area_hectares": (
            int(common_valid.sum()) * pixel_area_m2 / 10000
        ),
        "ndvi_2023_mean_on_common_pixels": float(
            np.mean(values_2023)
        ),
        "ndvi_2025_mean_on_common_pixels": float(
            np.mean(values_2025)
        ),
        "mean_change_on_common_pixels": float(
            np.mean(values_change)
        ),
        "change_distribution": summarize(
            values_change,
            pixel_area_m2,
        ),
        "interpretation_warning": (
            "Threshold areas are exploratory NDVI-change summaries, "
            "not verified vegetation-loss or development-impact areas. "
            "Two-date differences do not establish causation."
        ),
    }

    with open(OUTPUT_FILE, "w", encoding="utf-8") as file:
        json.dump(result, file, indent=4)

    print("=" * 65)
    print("NDVI CHANGE DISTRIBUTION")
    print("=" * 65)
    print("Common valid pixels:", result["common_valid_pixels"])
    print(
        "Common valid area (ha):",
        round(result["common_valid_area_hectares"], 2),
    )
    print(
        "Mean change:",
        round(result["mean_change_on_common_pixels"], 5),
    )
    print(
        "Median change:",
        round(result["change_distribution"]["median"], 5),
    )
    print(
        "Standard deviation:",
        round(result["change_distribution"]["standard_deviation"], 5),
    )
    print("\nPercentiles:")
    for percentile, value in result["change_distribution"]["percentiles"].items():
        print(f"  {percentile}%: {value:.5f}")

    print("\nChange below selected thresholds:")
    for threshold, details in result["change_distribution"]["exploratory_thresholds"].items():
        print(
            f"  Below {threshold}: "
            f"{details['percentage']}% "
            f"({details['area_hectares']} ha)"
        )

    print("\nSaved:", OUTPUT_FILE)


if __name__ == "__main__":
    main()
