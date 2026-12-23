
"""
ECOSPECTIVE - Sentinel-2 adjacent tile discovery.

Searches the Copernicus Data Space STAC catalogue for
the two existing acquisition dates.

Purpose:
- Identify all Sentinel-2 tiles intersecting the Wayanad bounding box.
- Find adjacent tiles missing from the current T43PFP download.
- Record product IDs, acquisition times and cloud cover.
- Save an inventory for the download workflow.

Metadata search only. Does not download imagery.
"""

import json
import re
import time

from collections import defaultdict
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError


STAC_SEARCH_URL = "https://stac.dataspace.copernicus.eu/v1/search"

PROJECT_ROOT = Path(__file__).resolve().parents[2]

OUTPUT_DIR = PROJECT_ROOT / "data" / "sentinel2"
OUTPUT_FILE = OUTPUT_DIR / "sentinel2_tile_inventory.json"

WAYANAD_BBOX = [
    75.772186279,
    11.442711830,
    76.435577392,
    11.970639227,
]

TARGET_DATES = [
    "2023-12-27",
    "2025-12-13",
]

CURRENTLY_DOWNLOADED_TILE = "T43PFP"

PAGE_SIZE = 100
MAX_PAGES = 30


def make_request(url, method="POST", payload=None):
    body = None

    if method.upper() == "POST":
        body = json.dumps(payload or {}).encode("utf-8")

    request = Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/geo+json",
            "User-Agent": "ECOSPECTIVE-Sentinel2-Research/1.0",
        },
        method=method.upper(),
    )

    with urlopen(request, timeout=90) as response:
        return json.loads(response.read().decode("utf-8"))


def extract_tile_id(product_id, properties):
    """
    Extract the MGRS tile identifier from product ID
    or available STAC metadata.
    """

    tile = properties.get("s2:mgrs_tile")

    if tile:
        tile = str(tile).replace(" ", "")
        if not tile.startswith("T"):
            tile = "T" + tile
        return tile

    match = re.search(
        r"(?:^|_)T(\d{2}[A-Z]{3})(?:_|$)",
        product_id,
    )

    if match:
        return "T" + match.group(1)

    return "Unknown"


def find_next_link(result):
    for link in result.get("links", []):
        if link.get("rel") == "next":
            return link

    return None


def search_date(target_date):
    start = f"{target_date}T00:00:00Z"
    end = f"{target_date}T23:59:59Z"

    payload = {
        "collections": ["sentinel-2-l2a"],
        "bbox": WAYANAD_BBOX,
        "datetime": f"{start}/{end}",
        "limit": PAGE_SIZE,
    }

    all_features = {}
    next_url = STAC_SEARCH_URL
    next_method = "POST"
    next_payload = payload

    print("\n" + "=" * 75)
    print("SEARCHING ACQUISITION DATE:", target_date)
    print("=" * 75)

    for page in range(1, MAX_PAGES + 1):
        try:
            result = make_request(
                next_url,
                next_method,
                next_payload,
            )

        except HTTPError as error:
            print(f"HTTP error: {error.code}")
            print(
                error.read().decode(
                    "utf-8",
                    errors="replace",
                )[:2000]
            )
            break

        except (URLError, TimeoutError) as error:
            print("Connection error:", error)
            break

        except Exception as error:
            print("Unexpected error:", error)
            break

        features = result.get("features", [])

        for feature in features:
            product_id = feature.get("id")

            if product_id:
                all_features[product_id] = feature

        print(
            f"Page {page}: {len(features)} products; "
            f"{len(all_features)} unique products"
        )

        next_link = find_next_link(result)

        if not next_link:
            break

        next_url = next_link.get("href")
        next_method = next_link.get("method", "GET").upper()
        next_payload = next_link.get("body")

        if not next_url:
            print("Pagination link has no URL.")
            break

        time.sleep(0.3)

    records = []

    for product_id, feature in all_features.items():
        properties = feature.get("properties", {})

        acquisition = properties.get("datetime", "")

        # Keep only products acquired on the requested calendar date.
        if not acquisition.startswith(target_date):
            continue

        tile = extract_tile_id(product_id, properties)

        cloud_cover = properties.get("eo:cloud_cover")

        record = {
            "date": target_date,
            "datetime": acquisition,
            "product_id": product_id,
            "tile": tile,
            "cloud_cover": cloud_cover,
            "platform": properties.get("platform"),
            "satellite": properties.get("constellation"),
            "relative_orbit": properties.get("sat:relative_orbit"),
            "geometry": feature.get("geometry"),
        }

        records.append(record)

    records.sort(
        key=lambda item: (
            item["tile"],
            item["cloud_cover"]
            if isinstance(item["cloud_cover"], (int, float))
            else 999,
            item["product_id"],
        )
    )

    return records


def print_date_summary(target_date, records):
    print("\nRESULTS FOR", target_date)
    print("-" * 75)

    if not records:
        print("No matching products found for this date.")
        return

    by_tile = defaultdict(list)

    for record in records:
        by_tile[record["tile"]].append(record)

    for tile in sorted(by_tile):
        products = by_tile[tile]

        print(f"\nTILE: {tile}")
        print("Products:", len(products))

        for product in products:
            cloud = product["cloud_cover"]

            cloud_text = (
                f"{cloud:.2f}%"
                if isinstance(cloud, (int, float))
                else "Unknown"
            )

            print("  Acquisition:", product["datetime"])
            print("  Cloud cover:", cloud_text)
            print("  Product:", product["product_id"])
            print("  Orbit:", product["relative_orbit"])
            print()

    available_tiles = sorted(by_tile.keys())

    missing_tiles = [
        tile
        for tile in available_tiles
        if tile != CURRENTLY_DOWNLOADED_TILE
    ]

    print("Available tiles:", ", ".join(available_tiles))
    print(
        "Tiles other than currently downloaded tile:",
        ", ".join(missing_tiles) if missing_tiles else "None",
    )


def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    inventory = {
        "study_region": "Wayanad, Kerala, India",
        "bbox": WAYANAD_BBOX,
        "currently_downloaded_tile": CURRENTLY_DOWNLOADED_TILE,
        "target_dates": TARGET_DATES,
        "search_cloud_filter": None,
        "results": {},
    }

    for target_date in TARGET_DATES:
        records = search_date(target_date)

        inventory["results"][target_date] = records

        print_date_summary(target_date, records)

    with open(OUTPUT_FILE, "w", encoding="utf-8") as file:
        json.dump(inventory, file, indent=4)

    print("\n" + "=" * 75)
    print("TILE DISCOVERY COMPLETED")
    print("=" * 75)
    print("Inventory saved to:")
    print(OUTPUT_FILE)
    print("\nNo satellite imagery was downloaded.")


if __name__ == "__main__":
    main()
