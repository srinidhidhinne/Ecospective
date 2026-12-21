
from pathlib import Path
import numpy as np
import rasterio

path = (
    Path(__file__).resolve().parent.parent
    / "public"
    / "data"
    / "Wayanad_Slope.tif"
)

with rasterio.open(path) as src:
    data = src.read(1, masked=True).compressed()

    print("SLOPE VALUE DISTRIBUTION")
    print("Total valid pixels:", len(data))

    print("\nPercentiles:")
    for p in [0, 10, 25, 50, 75, 90, 95, 99, 100]:
        print(f"{p}%:", np.percentile(data, p))

    print("\nRounded value frequencies:")
    values, counts = np.unique(
        np.round(data, 1),
        return_counts=True
    )

    largest = np.argsort(counts)[-20:][::-1]

    for i in largest:
        print(values[i], int(counts[i]))

    print("\nSlope ranges:")
    ranges = [
        (0, 5),
        (5, 15),
        (15, 30),
        (30, 45),
        (45, 60),
        (60, 90.1),
    ]

    for low, high in ranges:
        count = np.sum((data >= low) & (data < high))
        print(f"{low} to {high} degrees: {count} pixels")
