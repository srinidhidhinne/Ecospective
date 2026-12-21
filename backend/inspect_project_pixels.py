
import json

import rasterio
from shapely.geometry import shape, Polygon
from pyproj import Transformer
from shapely.ops import transform

from app.db import SessionLocal


# Retrieve project boundary from PostGIS
with SessionLocal() as db:
    result = db.execute(
        __import__("sqlalchemy").text("""
            SELECT ST_AsGeoJSON(boundary)
            FROM development_projects
            WHERE id = 4
        """)
    ).scalar_one()

geometry = shape(json.loads(result))


aspect_path = "../public/data/Wayanad_Aspect_Corrected.tif"
slope_path = "../public/data/Wayanad_Slope_Corrected.tif"


with rasterio.open(aspect_path) as aspect_src, \
     rasterio.open(slope_path) as slope_src:

    transformer = Transformer.from_crs(
        "EPSG:4326",
        aspect_src.crs,
        always_xy=True
    )

    projected = transform(transformer.transform, geometry)

    window = aspect_src.window(*projected.bounds)
    window = window.round_offsets().round_lengths()

    aspect = aspect_src.read(1, window=window)
    slope = slope_src.read(1, window=window)

    grid_transform = aspect_src.window_transform(window)

    print("\nINTERSECTING PIXELS")
    print("-" * 55)

    count = 0

    for row in range(aspect.shape[0]):
        for col in range(aspect.shape[1]):

            pixel = Polygon([
                grid_transform * (col, row),
                grid_transform * (col + 1, row),
                grid_transform * (col + 1, row + 1),
                grid_transform * (col, row + 1)
            ])

            if projected.intersection(pixel).area <= 0:
                continue

            count += 1

            print(
                f"Pixel {count}: "
                f"Aspect = {aspect[row, col]:.4f} degrees | "
                f"Slope = {slope[row, col]:.4f} degrees"
            )

    print("-" * 55)
    print("Total intersecting pixels:", count)
