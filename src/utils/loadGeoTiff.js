
import { fromArrayBuffer } from "geotiff";

export async function loadGeoTiff(url, options = {}) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Unable to load ${url}: ${response.status}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const tiff = await fromArrayBuffer(arrayBuffer);
  const image = await tiff.getImage();

  const fullWidth = image.getWidth();
  const fullHeight = image.getHeight();
  const fullBounds = image.getBoundingBox();

  let window = [0, 0, fullWidth, fullHeight];

  if (options.geoBounds) {
    const [minLon, minLat, maxLon, maxLat] = options.geoBounds;
    const [rasterMinLon, rasterMinLat, rasterMaxLon, rasterMaxLat] =
      fullBounds;

    const lonStep = (rasterMaxLon - rasterMinLon) / fullWidth;
    const latStep = (rasterMaxLat - rasterMinLat) / fullHeight;

    const left = Math.max(
      0,
      Math.floor((minLon - rasterMinLon) / lonStep)
    );

    const right = Math.min(
      fullWidth,
      Math.ceil((maxLon - rasterMinLon) / lonStep)
    );

    const top = Math.max(
      0,
      Math.floor((rasterMaxLat - maxLat) / latStep)
    );

    const bottom = Math.min(
      fullHeight,
      Math.ceil((rasterMaxLat - minLat) / latStep)
    );

    if (right <= left || bottom <= top) {
      throw new Error("The drawn boundary does not overlap this raster.");
    }

    window = [left, top, right, bottom];
  }

  const [left, top, right, bottom] = window;
  const width = right - left;
  const height = bottom - top;

  const rasterData = await image.readRasters({
    window,
    interleave: true
  });

  const values = rasterData;

  const bounds = [
    fullBounds[0] + (left / fullWidth) * (fullBounds[2] - fullBounds[0]),
    fullBounds[3] - (bottom / fullHeight) * (fullBounds[3] - fullBounds[1]),
    fullBounds[0] + (right / fullWidth) * (fullBounds[2] - fullBounds[0]),
    fullBounds[3] - (top / fullHeight) * (fullBounds[3] - fullBounds[1])
  ];

  const noData =
    typeof image.getGDALNoData === "function"
      ? image.getGDALNoData()
      : typeof image.getNoDataValue === "function"
        ? image.getNoDataValue()
        : null;

  let min = Infinity;
  let max = -Infinity;

  for (let i = 0; i < values.length; i++) {
    const value = Number(values[i]);

    if (!Number.isFinite(value)) continue;
    if (noData !== null && value === Number(noData)) continue;

    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  return {
    values,
    width,
    height,
    bounds,
    min: min === Infinity ? null : min,
    max: max === -Infinity ? null : max,
    noData,
    pixelWidth: (bounds[2] - bounds[0]) / width,
    pixelHeight: (bounds[3] - bounds[1]) / height,
    fullWidth,
    fullHeight
  };
}

export async function loadWayanadBoundary() {
  const response = await fetch("/data/Wayanad_Boundary.geojson");

  if (!response.ok) {
    throw new Error("Unable to load Wayanad boundary GeoJSON.");
  }

  return response.json();
}
