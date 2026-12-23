
import json
import numpy as np

import rasterio
from sqlalchemy import text
from shapely.geometry import shape
from app.db import SessionLocal
from app.services.environmental_analysis import (
    project_geometry,
    get_raster_window,
    get_pixel_polygon,
)

PROJECT_ID = 4

with SessionLocal() as db:
    boundary = db.execute(
        text("""
            SELECT ST_AsGeoJSON(boundary)
            FROM development_projects
            WHERE id = :project_id
        """),
        {"project_id": PROJECT_ID},
    ).scalar_one()

geometry = shape(json.loads(boundary))

files = {
    "slope": "../public/data/Wayanad_Slope_Corrected.tif",
    "aspect": "../public/data/Wayanad_Aspect_Corrected.tif",
    "dem": "../public/data/Wayanad_DEM_UTM43N.tif",
}

for name, path in files.items():
    print(f"\n{'=' * 60}")
    print(name.upper())
    print("=" * 60)

    with rasterio.open(path) as src:
        projected = project_geometry(
            geometry, "EPSG:4326", src.crs
        )

        window = get_raster_window(src, projected)

        if window is None:
            print("No intersecting pixels.")
            continue

        data = src.read(1, window=window, masked=True)
        transform = src.window_transform(window)

        count = 0

        for row in range(data.shape[0]):
            for col in range(data.shape[1]):

                
                if np.ma.getmaskarray(data)[row, col]:
                    continue

                value = float(data.data[row, col])

                if not value == value:
                    continue

                pixel = get_pixel_polygon(transform, row, col)
                intersection = projected.intersection(pixel)

                if intersection.is_empty or intersection.area <= 0:
                    continue

                count += 1

                print(
                    f"Pixel {count}: "
                    f"value={value:.4f}, "
                    f"overlap={intersection.area:.2f} m²"
                )

        print("Total intersecting pixels:", count)
