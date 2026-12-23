
"""
Inspect Sentinel-2 SAFE product contents through Copernicus OData.

Correctly distinguishes folders from files using ChildrenNumber.
Locates B04, B08 and SCL files without downloading imagery.
"""

import json
import time
from collections import deque
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from urllib.parse import quote

PRODUCTS = {
    "2023-12-27": "c47c28c9-1212-42a2-ac70-e51603d2c848",
    "2025-12-13": "8a52d010-bfa0-4d7a-97be-8ddd73662e3e",
}

BASE_URL = "https://download.dataspace.copernicus.eu/odata/v1"

TARGET_SUFFIXES = {
    "B04_10m": "_B04_10m.jp2",
    "B08_10m": "_B08_10m.jp2",
    "SCL_20m": "_SCL_20m.jp2",
}

MAX_FOLDERS = 1000


def get_json(url):
    request = Request(
        url,
        headers={"Accept": "application/json"},
    )

    with urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def get_all_nodes(folder_url):
    """Retrieve all nodes, following pagination if provided."""

    nodes = []
    next_url = folder_url
    visited_pages = set()

    while next_url and next_url not in visited_pages:
        visited_pages.add(next_url)

        response = get_json(next_url)
        nodes.extend(response.get("result", []))

        next_url = response.get("@odata.nextLink")

    return nodes


def build_download_url(parent_folder_url, filename):
    """
    Construct the OData file download endpoint.

    parent_folder_url is the URL used to list the file's
    containing folder.
    """

    parent_node_url = parent_folder_url.rsplit("/Nodes", 1)[0]
    encoded_name = quote(filename, safe="")

    return (
        f"{parent_node_url}/Nodes({encoded_name})/$value"
    )


def identify_target(filename):
    upper_name = filename.upper()

    for label, suffix in TARGET_SUFFIXES.items():
        if upper_name.endswith(suffix.upper()):
            return label

    return None


def inspect_product(date, product_id):
    print("\n" + "=" * 80)
    print(f"PRODUCT DATE: {date}")
    print("=" * 80)

    root_url = f"{BASE_URL}/Products({product_id})/Nodes"

    queue = deque()
    visited = set()
    found = {}

    folder_count = 0
    file_count = 0

    try:
        root_nodes = get_all_nodes(root_url)

    except (HTTPError, URLError, TimeoutError) as error:
        print("Could not access product:", error)
        return

    print("Root entries:", len(root_nodes))

    for node in root_nodes:
        name = node.get("Name", node.get("Id", "UNKNOWN"))
        children = node.get("ChildrenNumber", 0)
        child_uri = node.get("Nodes", {}).get("uri")

        print(f"Root: {name} | Children: {children}")

        if children > 0 and child_uri:
            queue.append((name, child_uri))

    while queue and folder_count < MAX_FOLDERS:
        folder_path, folder_url = queue.popleft()

        if folder_url in visited:
            continue

        visited.add(folder_url)
        folder_count += 1

        try:
            nodes = get_all_nodes(folder_url)

        except Exception as error:
            print(f"Could not inspect {folder_path}: {error}")
            continue

        for node in nodes:
            name = node.get("Name", node.get("Id", "UNKNOWN"))
            children = node.get("ChildrenNumber", 0)
            child_uri = node.get("Nodes", {}).get("uri")

            full_path = f"{folder_path}/{name}"

            # IMPORTANT:
            # ChildrenNumber, not Nodes.uri, identifies folders.
            if children > 0:
                if child_uri:
                    queue.append((full_path, child_uri))
                continue

            file_count += 1

            target = identify_target(name)

            if target:
                found[target] = {
                    "name": name,
                    "path": full_path,
                    "id": node.get("Id"),
                    "size": node.get("ContentLength"),
                    "download_url": build_download_url(
                        folder_url,
                        name,
                    ),
                }

        time.sleep(0.03)

        if len(found) == len(TARGET_SUFFIXES):
            break

    print("\n" + "-" * 80)
    print("SCAN SUMMARY")
    print("-" * 80)
    print("Folders inspected:", folder_count)
    print("Files inspected:", file_count)
    print("Folders remaining:", len(queue))

    print("\nREQUIRED SATELLITE FILES")

    for target in TARGET_SUFFIXES:
        print(f"\n{target}")

        item = found.get(target)

        if not item:
            print("NOT FOUND")
            continue

        size = item["size"]

        if isinstance(size, (int, float)):
            print(f"Size: {size / (1024 * 1024):.2f} MB")
        else:
            print(f"Size: {size}")

        print("Filename:", item["name"])
        print("Path:", item["path"])
        print("File ID:", item["id"])
        print("Download URL:", item["download_url"])

    missing = set(TARGET_SUFFIXES) - found.keys()

    print("\n" + "-" * 80)

    if missing:
        print("Missing:", ", ".join(sorted(missing)))
    else:
        print("SUCCESS: All three required files were located.")

    if queue:
        print("WARNING: Folder scan reached MAX_FOLDERS.")

    print("\nNo imagery was downloaded.")


if __name__ == "__main__":
    for date, product_id in PRODUCTS.items():
        inspect_product(date, product_id)
