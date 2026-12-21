#!/usr/bin/env python3
# SRTM DEM Downloader - Generated 2026-12-05
# Product: COP30  |  Tiles: 2
#
# Source: OpenTopography public S3 mirror - no authentication required.
# pip install requests

import requests
from pathlib import Path

URLS = [
    "https://opentopography.s3.sdsc.edu/raster/COP30/COP30_hh/Copernicus_DSM_10_N11_00_E075_00_DEM.tif",
    "https://opentopography.s3.sdsc.edu/raster/COP30/COP30_hh/Copernicus_DSM_10_N11_00_E076_00_DEM.tif",
]

out_dir = Path("srtm_data")
out_dir.mkdir(exist_ok=True)

for url in URLS:
    dest = out_dir / url.split("/")[-1]
    if dest.exists():
        print(f"Skip {dest.name} (exists)")
        continue
    r = requests.get(url, stream=True, timeout=60)
    if r.status_code == 404:
        print(f"No data for {dest.stem} (ocean tile)")
        continue
    r.raise_for_status()
    with open(dest, "wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    print(f"Saved {dest.name}")

print("All done!")

# Merge the tiles into a single GeoTIFF (needs GDAL):
#   gdal_merge.py -o srtm_merged.tif srtm_data/*.tif
