
from pathlib import Path
import rasterio
from pyproj import Transformer

DATA = Path(__file__).resolve().parent.parent / "public" / "data"

# Bounding box of your saved project, from its PostGIS response.
west = 76.12755168700033
south = 11.71443052751696
east = 76.12798099457734
north = 11.715171155299918

transformer = Transformer.from_crs(
    "EPSG:4326",
    "EPSG:32643",
    always_xy=True
)

print("PROJECT BOUNDARY IN UTM 43N")

for lon, lat in [
    (west, south),
    (east, south),
    (east, north),
    (west, north),
]:
    print(transformer.transform(lon, lat))

print("\nSLOPE RASTER")

path = DATA / "Wayanad_Slope_Corrected.tif"

with rasterio.open(path) as src:
    print("CRS:", src.crs)
    print("Bounds:", src.bounds)
    print("Resolution:", src.res)
    print("Dimensions:", src.width, src.height)
    print("NoData:", src.nodata)

print("\nTREE COVER RASTER")

with rasterio.open(DATA / "Wayanad_TreeCover_Aligned.tif") as src:
    print("CRS:", src.crs)
    print("Bounds:", src.bounds)
    print("Resolution:", src.res)
    print("Dimensions:", src.width, src.height)
    print("NoData:", src.nodata)
