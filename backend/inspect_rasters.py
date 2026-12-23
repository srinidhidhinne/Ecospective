
from pathlib import Path
import rasterio

DATA_DIR = Path(__file__).resolve().parent.parent / "public" / "data"

FILES = [
    "Wayanad_Clipped_DEM.tif",
    "Wayanad_Slope.tif",
    "Wayanad_Aspect.tif",
    "Wayanad_TreeCover_Aligned.tif",
]

for filename in FILES:
    path = DATA_DIR / filename

    print("\n" + "=" * 60)
    print("FILE:", filename)

    if not path.exists():
        print("NOT FOUND")
        continue

    try:
        with rasterio.open(path) as dataset:
            print("CRS:", dataset.crs)
            print("Width:", dataset.width)
            print("Height:", dataset.height)
            print("Bands:", dataset.count)
            print("Data type:", dataset.dtypes)
            print("NoData:", dataset.nodata)
            print("Bounds:", dataset.bounds)
            print("Resolution:", dataset.res)
            print("Pixel size:", dataset.transform)
            print("Statistics:")

            for band in range(1, dataset.count + 1):
                stats = dataset.statistics(band)
                print(
                    f" Band {band}: "
                    f"min={stats.min}, "
                    f"max={stats.max}, "
                    f"mean={stats.mean}"
                )

    except Exception as error:
        print("ERROR:", error)
