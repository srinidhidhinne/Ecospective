
from pathlib import Path
import numpy as np
import rasterio

DATA = Path(__file__).resolve().parent.parent / "public" / "data"

files = {
    "DEM": "Wayanad_Clipped_DEM.tif",
    "SLOPE": "Wayanad_Slope.tif",
    "ASPECT": "Wayanad_Aspect.tif",
    "TREE COVER": "Wayanad_TreeCover_Aligned.tif",
}

for name, filename in files.items():
    print(f"\n{'=' * 50}")
    print(name)

    with rasterio.open(DATA / filename) as src:
        array = src.read(1, masked=True)
        values = array.compressed()

        print("Valid pixels:", values.size)
        print("Invalid pixels:", np.ma.count_masked(array))
        print("Minimum:", float(values.min()))
        print("Maximum:", float(values.max()))
        print("Mean:", float(values.mean()))

        if name == "TREE COVER":
            unique, counts = np.unique(values, return_counts=True)
            print("Unique values and counts:")
            for value, count in zip(unique, counts):
                print(value, int(count))

        if name == "SLOPE":
            for threshold in [15, 30, 45, 60]:
                percentage = np.mean(values > threshold) * 100
                print(f"Pixels above {threshold} degrees: {percentage:.2f}%")
