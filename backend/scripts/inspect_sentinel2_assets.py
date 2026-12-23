
"""
Inspect Sentinel-2 STAC product assets for two Wayanad acquisitions.

This checks available bands and download references.
It does not download imagery.
"""

import json
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

BASE_URL = (
    "https://stac.dataspace.copernicus.eu/v1/collections/"
    "sentinel-2-l2a/items/"
)

PRODUCTS = [
    "S2B_MSIL2A_20231227T052229_N0510_R062_T43PFP_20231227T074627",
    "S2A_MSIL2A_20251213T052241_N0511_R062_T43PFP_20251213T083109",
]


def inspect_product(product_id):
    url = BASE_URL + product_id

    request = Request(
        url,
        headers={"Accept": "application/geo+json"},
    )

    print("\n" + "=" * 75)
    print("PRODUCT:", product_id)
    print("=" * 75)

    try:
        with urlopen(request, timeout=60) as response:
            product = json.loads(response.read().decode("utf-8"))

    except HTTPError as error:
        print(f"HTTP error: {error.code}")
        print(error.read().decode("utf-8", errors="replace")[:1500])
        return

    except (URLError, TimeoutError) as error:
        print("Connection error:", error)
        return

    properties = product.get("properties", {})

    print("Acquisition:", properties.get("datetime"))
    print("Cloud cover:", properties.get("eo:cloud_cover"))
    print("Product title:", properties.get("title", "Not provided"))

    assets = product.get("assets", {})

    print(f"\nAvailable assets: {len(assets)}\n")

    for name, asset in sorted(assets.items()):
        href = asset.get("href", "")
        media_type = asset.get("type", "Unknown")
        roles = asset.get("roles", [])

        if href.startswith("s3://"):
            access_type = "S3 object reference"
        elif href.startswith("https://"):
            access_type = "HTTPS reference"
        else:
            access_type = "Other reference"

        print(f"Asset: {name}")
        print(f"  Type: {media_type}")
        print(f"  Roles: {roles}")
        print(f"  Access: {access_type}")

        if href:
            print(f"  Reference: {href[:180]}")

        print()

    print("Asset inspection completed.")


if __name__ == "__main__":
    for product in PRODUCTS:
        inspect_product(product)
