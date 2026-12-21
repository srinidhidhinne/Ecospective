
"""
Download B04, B08 and SCL bands from all Sentinel-2 tiles
covering Wayanad for the selected dates.

- Reads product names from the saved tile inventory.
- Resolves product names to Copernicus OData UUIDs.
- Downloads B04, B08 and SCL only.
- Reuses existing files when their sizes match.
- Never saves credentials or access tokens.
"""

import json
import os
import shutil
import time
from collections import deque
from getpass import getpass
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import urlencode, quote
from urllib.error import HTTPError, URLError


CATALOGUE_URL = "https://catalogue.dataspace.copernicus.eu/odata/v1"
DOWNLOAD_URL = "https://download.dataspace.copernicus.eu/odata/v1"

TOKEN_URL = (
    "https://identity.dataspace.copernicus.eu/"
    "auth/realms/CDSE/protocol/openid-connect/token"
)

TARGETS = {
    "B04_10m": "_B04_10m.jp2",
    "B08_10m": "_B08_10m.jp2",
    "SCL_20m": "_SCL_20m.jp2",
}

PROJECT_ROOT = Path(__file__).resolve().parents[2]
OUTPUT_DIR = PROJECT_ROOT / "data" / "sentinel2"
INVENTORY_FILE = OUTPUT_DIR / "sentinel2_tile_inventory.json"

CHUNK_SIZE = 1024 * 1024
MAX_FOLDERS = 1000

KNOWN_PRODUCT_IDS = {
    "S2B_MSIL2A_20231227T052229_N0510_R062_T43PFP_20231227T074627":
        "c47c28c9-1212-42a2-ac70-e51603d2c848",

    "S2A_MSIL2A_20251213T052241_N0511_R062_T43PFP_20251213T083109":
        "8a52d010-bfa0-4d7a-97be-8ddd73662e3e",
}

PRODUCT_ID_CACHE = {}


def get_access_token():
    print("\nCOPERNICUS LOGIN")
    print("-" * 50)

    username = input("Copernicus username/email: ").strip()
    password = getpass("Copernicus password: ")
    totp = getpass(
        "Current 2FA code (press Enter if 2FA is not enabled): "
    ).strip()

    if not username or not password:
        raise RuntimeError("Username and password are required.")

    form_data = {
        "client_id": "cdse-public",
        "username": username,
        "password": password,
        "grant_type": "password",
    }

    if totp:
        form_data["totp"] = totp

    request = Request(
        TOKEN_URL,
        data=urlencode(form_data).encode("utf-8"),
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
        },
        method="POST",
    )

    try:
        with urlopen(request, timeout=60) as response:
            result = json.loads(response.read().decode("utf-8"))

    except HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Authentication failed (HTTP {error.code}). "
            f"Server response: {details[:1000]}"
        )

    except URLError as error:
        raise RuntimeError(
            f"Authentication connection failed: {error}"
        )

    token = result.get("access_token")

    if not token:
        raise RuntimeError(
            "Authentication response contained no access token."
        )

    print("\nAuthentication successful.")
    return token


def get_json(url, token=None):
    headers = {"Accept": "application/json"}

    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = Request(url, headers=headers)

    with urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def load_inventory():
    if not INVENTORY_FILE.exists():
        raise FileNotFoundError(
            f"Inventory not found: {INVENTORY_FILE}"
        )

    with open(INVENTORY_FILE, "r", encoding="utf-8") as file:
        inventory = json.load(file)

    results = inventory.get("results", {})

    if not results:
        raise RuntimeError(
            "Inventory contains no Sentinel-2 results."
        )

    return results


def resolve_product_uuid(product_name, token):
    """
    Resolve the product name using the Copernicus catalogue.

    The catalogue endpoint is separate from the download endpoint.
    startswith also handles product names with a possible .SAFE suffix.
    """

    if product_name in PRODUCT_ID_CACHE:
        return PRODUCT_ID_CACHE[product_name]

    if product_name in KNOWN_PRODUCT_IDS:
        product_uuid = KNOWN_PRODUCT_IDS[product_name]
        PRODUCT_ID_CACHE[product_name] = product_uuid
        return product_uuid

    print(f"\nResolving product: {product_name}")

    filter_expression = (
        "Collection/Name eq 'SENTINEL-2' and "
        f"startswith(Name,'{product_name}')"
    )

    query = urlencode({
        "$filter": filter_expression,
        "$select": "Id,Name",
        "$top": "10",
    })

    url = f"{CATALOGUE_URL}/Products?{query}"

    try:
        result = get_json(url, token)

    except HTTPError as error:
        details = error.read().decode(
            "utf-8", errors="replace"
        )
        raise RuntimeError(
            f"Catalogue lookup failed (HTTP {error.code}). "
            f"Response: {details[:1000]}"
        )

    products = result.get("value", [])

    exact_matches = [
        item for item in products
        if item.get("Name", "").removesuffix(".SAFE") == product_name
    ]

    if len(exact_matches) == 1:
        selected = exact_matches[0]

    elif len(products) == 1:
        selected = products[0]

    else:
        raise RuntimeError(
            f"Could not uniquely resolve '{product_name}'. "
            f"Catalogue returned {len(products)} products. "
            f"Names: {[p.get('Name') for p in products]}"
        )

    product_uuid = selected.get("Id")

    if not product_uuid:
        raise RuntimeError(
            f"Product UUID missing for '{product_name}'."
        )

    PRODUCT_ID_CACHE[product_name] = product_uuid

    print(f"Resolved catalogue product: {selected.get('Name')}")
    print(f"Resolved UUID: {product_uuid}")

    return product_uuid


def get_all_nodes(folder_url, token):
    nodes = []
    next_url = folder_url
    visited_pages = set()

    while next_url and next_url not in visited_pages:
        visited_pages.add(next_url)

        result = get_json(next_url, token)
        nodes.extend(result.get("result", []))

        next_url = result.get("@odata.nextLink")

    return nodes


def find_required_files(product_uuid, token):
    root_url = (
        f"{DOWNLOAD_URL}/Products({product_uuid})/Nodes"
    )

    root_nodes = get_all_nodes(root_url, token)

    queue = deque()
    visited = set()
    found = {}

    for node in root_nodes:
        name = node.get("Name", node.get("Id", ""))
        children = node.get("ChildrenNumber", 0)
        child_uri = node.get("Nodes", {}).get("uri")

        if children > 0 and child_uri:
            queue.append((name, child_uri))

    folders_checked = 0

    while queue and folders_checked < MAX_FOLDERS:
        folder_path, folder_url = queue.popleft()

        if folder_url in visited:
            continue

        visited.add(folder_url)
        folders_checked += 1

        nodes = get_all_nodes(folder_url, token)

        for node in nodes:
            name = node.get("Name", node.get("Id", ""))
            children = node.get("ChildrenNumber", 0)
            child_uri = node.get("Nodes", {}).get("uri")

            if children > 0:
                if child_uri:
                    queue.append(
                        (f"{folder_path}/{name}", child_uri)
                    )
                continue

            upper_name = name.upper()

            for label, suffix in TARGETS.items():
                if upper_name.endswith(suffix.upper()):
                    parent_node_url = folder_url.rsplit(
                        "/Nodes", 1
                    )[0]

                    encoded_name = quote(name, safe="")

                    download_url = (
                        f"{parent_node_url}/Nodes"
                        f"({encoded_name})/$value"
                    )

                    found[label] = {
                        "name": name,
                        "size": node.get("ContentLength"),
                        "url": download_url,
                        "path": f"{folder_path}/{name}",
                    }

        if len(found) == len(TARGETS):
            break

        time.sleep(0.03)

    missing = set(TARGETS) - found.keys()

    if missing:
        raise RuntimeError(
            "Could not locate required files: "
            + ", ".join(sorted(missing))
        )

    print(f"Inspected {folders_checked} folders.")
    return found


def find_existing_root_file(tile, filename):
    candidates = OUTPUT_DIR.glob(f"{tile}_*")

    for candidate in candidates:
        if candidate.is_file() and candidate.name == filename:
            return candidate

    return None


def download_file(url, destination, token, expected_size=None):
    destination.parent.mkdir(parents=True, exist_ok=True)

    if expected_size is not None:
        expected_size = int(expected_size)

    if destination.exists():
        if (
            expected_size is None
            or destination.stat().st_size == expected_size
        ):
            print(f"Already downloaded: {destination}")
            return

        print(
            f"Incorrect existing file size: {destination.name}"
        )

    existing_root = find_existing_root_file(
        destination.parent.name,
        destination.name,
    )

    if existing_root:
        existing_size = existing_root.stat().st_size

        if (
            expected_size is None
            or existing_size == expected_size
        ):
            shutil.copy2(existing_root, destination)
            print(f"Reused existing download: {existing_root.name}")
            return

    temporary_path = destination.with_suffix(
        destination.suffix + ".part"
    )

    request = Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "ECOSPECTIVE-Sentinel2-Downloader/1.0",
        },
    )

    print(f"\nDownloading: {destination.name}")

    downloaded = 0
    last_reported_mb = -1

    try:
        with urlopen(request, timeout=120) as response:
            if response.status != 200:
                raise RuntimeError(
                    f"Unexpected download status: {response.status}"
                )

            with open(temporary_path, "wb") as output:
                while True:
                    chunk = response.read(CHUNK_SIZE)

                    if not chunk:
                        break

                    output.write(chunk)
                    downloaded += len(chunk)

                    current_mb = downloaded // (
                        10 * CHUNK_SIZE
                    )

                    if current_mb > last_reported_mb:
                        print(
                            f"  Downloaded: "
                            f"{downloaded / (1024 * 1024):.1f} MB"
                        )
                        last_reported_mb = current_mb

        if (
            expected_size is not None
            and downloaded != expected_size
        ):
            raise RuntimeError(
                f"Size mismatch: expected {expected_size} bytes, "
                f"received {downloaded} bytes."
            )

        os.replace(temporary_path, destination)

        print(
            f"Completed: {downloaded / (1024 * 1024):.2f} MB"
        )

    except Exception:
        if temporary_path.exists():
            temporary_path.unlink()
        raise


def main():
    print("=" * 70)
    print("ECOSPECTIVE - FULL WAYANAD SENTINEL-2 DOWNLOADER")
    print("=" * 70)

    inventory = load_inventory()
    token = get_access_token()

    total_products = 0
    total_bands = 0

    for date in sorted(inventory.keys()):
        records = inventory[date]

        print("\n" + "=" * 70)
        print(f"PROCESSING DATE: {date}")
        print("=" * 70)

        for record in sorted(records, key=lambda item: item["tile"]):
            tile = record["tile"]
            product_name = record["product_id"]

            print("\n" + "-" * 65)
            print(f"DATE: {date}")
            print(f"TILE: {tile}")
            print(f"CLOUD COVER: {record.get('cloud_cover')}%")
            print(f"PRODUCT: {product_name}")
            print("-" * 65)

            product_uuid = resolve_product_uuid(
                product_name,
                token,
            )

            files = find_required_files(
                product_uuid,
                token,
            )

            for label, item in files.items():
                print(
                    f"{label}: {item['name']} "
                    f"({item['size']} bytes)"
                )

            tile_directory = OUTPUT_DIR / date / tile

            for item in files.values():
                destination = tile_directory / item["name"]

                download_file(
                    item["url"],
                    destination,
                    token,
                    item["size"],
                )

                total_bands += 1

            total_products += 1

    print("\n" + "=" * 70)
    print("ALL SENTINEL-2 DOWNLOADS COMPLETED")
    print("=" * 70)
    print(f"Products processed: {total_products}")
    print(f"Band files processed: {total_bands}")
    print("Expected products: 8")
    print("Expected band files: 24")
    print("Output directory:", OUTPUT_DIR)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("\nDOWNLOAD FAILED")
        print(error)
        raise SystemExit(1)
