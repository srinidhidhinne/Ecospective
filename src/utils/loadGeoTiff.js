
import { fromArrayBuffer } from "geotiff";

import {
  fetchRasterArrayBuffer,
  getCachedRaster
} from "./rasterCache";

// WGS84 geographic coordinates to UTM Zone 43N.
function lonLatToUTM43(lon, lat) {
  const a = 6378137;
  const eccentricitySquared = 0.00669438;
  const k0 = 0.9996;

  const eccentricityPrimeSquared =
    eccentricitySquared / (1 - eccentricitySquared);

  const latitude = (lat * Math.PI) / 180;
  const longitude = (lon * Math.PI) / 180;
  const centralMeridian = (75 * Math.PI) / 180;

  const N =
    a / Math.sqrt(
      1 - eccentricitySquared * Math.sin(latitude) ** 2
    );

  const T = Math.tan(latitude) ** 2;
  const C =
    eccentricityPrimeSquared * Math.cos(latitude) ** 2;

  const A =
    Math.cos(latitude) * (longitude - centralMeridian);

  const M =
    a *
    (
      (1 -
        eccentricitySquared / 4 -
        (3 * eccentricitySquared ** 2) / 64 -
        (5 * eccentricitySquared ** 3) / 256) *
        latitude -
      (3 * eccentricitySquared / 8 +
        (3 * eccentricitySquared ** 2) / 32 +
        (45 * eccentricitySquared ** 3) / 1024) *
        Math.sin(2 * latitude) +
      (15 * eccentricitySquared ** 2 / 256 +
        (45 * eccentricitySquared ** 3) / 1024) *
        Math.sin(4 * latitude) -
      (35 * eccentricitySquared ** 3 / 3072) *
        Math.sin(6 * latitude)
    );

  const easting =
    k0 *
      N *
      (
        A +
        (1 - T + C) * A ** 3 / 6 +
        (5 - 18 * T + T ** 2 + 72 * C -
          58 * eccentricityPrimeSquared) *
          A ** 5 / 120
      ) +
    500000;

  const northing =
    k0 *
    (
      M +
      N *
        Math.tan(latitude) *
        (
          A ** 2 / 2 +
          (5 - T + 9 * C + 4 * C ** 2) *
            A ** 4 / 24 +
          (61 - 58 * T + T ** 2 + 600 * C -
            330 * eccentricityPrimeSquared) *
            A ** 6 / 720
        )
    );

  return [easting, northing];
}

// UTM Zone 43N to WGS84 geographic coordinates.
function utm43ToLonLat(easting, northing) {
  const a = 6378137;
  const eccentricitySquared = 0.00669438;
  const k0 = 0.9996;

  const eccentricityPrimeSquared =
    eccentricitySquared / (1 - eccentricitySquared);

  const x = easting - 500000;
  const y = northing;

  const M = y / k0;

  const mu =
    M /
    (
      a *
      (1 -
        eccentricitySquared / 4 -
        (3 * eccentricitySquared ** 2) / 64 -
        (5 * eccentricitySquared ** 3) / 256)
    );

  const e1 =
    (1 - Math.sqrt(1 - eccentricitySquared)) /
    (1 + Math.sqrt(1 - eccentricitySquared));

  const phi1 =
    mu +
    (3 * e1 / 2 - 27 * e1 ** 3 / 32) *
      Math.sin(2 * mu) +
    (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) *
      Math.sin(4 * mu) +
    (151 * e1 ** 3 / 96) *
      Math.sin(6 * mu) +
    (1097 * e1 ** 4 / 512) *
      Math.sin(8 * mu);

  const N1 =
    a /
    Math.sqrt(
      1 - eccentricitySquared * Math.sin(phi1) ** 2
    );

  const T1 = Math.tan(phi1) ** 2;

  const C1 =
    eccentricityPrimeSquared * Math.cos(phi1) ** 2;

  const R1 =
    (a * (1 - eccentricitySquared)) /
    (
      1 -
      eccentricitySquared * Math.sin(phi1) ** 2
    ) ** 1.5;

  const D = x / (N1 * k0);

  const latitude =
    phi1 -
    (N1 * Math.tan(phi1) / R1) *
      (
        D ** 2 / 2 -
        (5 + 3 * T1 + 10 * C1 -
          4 * C1 ** 2 -
          9 * eccentricityPrimeSquared) *
          D ** 4 / 24 +
        (61 + 90 * T1 + 298 * C1 +
          45 * T1 ** 2 -
          252 * eccentricityPrimeSquared -
          3 * C1 ** 2) *
          D ** 6 / 720
      );

  const longitude =
    (75 * Math.PI) / 180 +
    (
      D -
      (1 + 2 * T1 + C1) * D ** 3 / 6 +
      (5 - 2 * C1 + 28 * T1 -
        3 * C1 ** 2 +
        8 * eccentricityPrimeSquared +
        24 * T1 ** 2) *
        D ** 5 / 120
    ) / Math.cos(phi1);

  return [
    (longitude * 180) / Math.PI,
    (latitude * 180) / Math.PI
  ];
}

function getRasterCRS(image) {
  const keys =
    typeof image.getGeoKeys === "function"
      ? image.getGeoKeys() || {}
      : {};

  const projectedCode = keys.ProjectedCSTypeGeoKey;
  const geographicCode = keys.GeographicTypeGeoKey;

  if (projectedCode && projectedCode !== 32767) {
    return `EPSG:${projectedCode}`;
  }

  if (geographicCode && geographicCode !== 32767) {
    return `EPSG:${geographicCode}`;
  }

  return "UNKNOWN";
}

function geographicBoundsToRaster(bounds, crs) {
  if (crs === "EPSG:4326" || crs === "EPSG:4269") {
    return bounds;
  }

  if (crs === "EPSG:32643") {
    const [minLon, minLat, maxLon, maxLat] = bounds;

    const corners = [
      lonLatToUTM43(minLon, minLat),
      lonLatToUTM43(minLon, maxLat),
      lonLatToUTM43(maxLon, minLat),
      lonLatToUTM43(maxLon, maxLat)
    ];

    return [
      Math.min(...corners.map(point => point[0])),
      Math.min(...corners.map(point => point[1])),
      Math.max(...corners.map(point => point[0])),
      Math.max(...corners.map(point => point[1]))
    ];
  }

  throw new Error(
    `Unsupported raster coordinate system: ${crs}`
  );
}

function rasterBoundsToGeographic(bounds, crs) {
  if (crs === "EPSG:4326" || crs === "EPSG:4269") {
    return bounds;
  }

  if (crs === "EPSG:32643") {
    const [minX, minY, maxX, maxY] = bounds;

    const corners = [
      utm43ToLonLat(minX, minY),
      utm43ToLonLat(minX, maxY),
      utm43ToLonLat(maxX, minY),
      utm43ToLonLat(maxX, maxY)
    ];

    return [
      Math.min(...corners.map(point => point[0])),
      Math.min(...corners.map(point => point[1])),
      Math.max(...corners.map(point => point[0])),
      Math.max(...corners.map(point => point[1]))
    ];
  }

  return bounds;
}

async function parseGeoTiff(url, options) {
  const arrayBuffer = await fetchRasterArrayBuffer(url);
  const tiff = await fromArrayBuffer(arrayBuffer);
  const image = await tiff.getImage();

  const fullWidth = image.getWidth();
  const fullHeight = image.getHeight();
  const fullBounds = image.getBoundingBox();

  const crs = getRasterCRS(image);

  let window = [0, 0, fullWidth, fullHeight];

  if (options.geoBounds) {
    const rasterBounds = geographicBoundsToRaster(
      options.geoBounds,
      crs
    );

    const [
      minX,
      minY,
      maxX,
      maxY
    ] = rasterBounds;

    const [
      rasterMinX,
      rasterMinY,
      rasterMaxX,
      rasterMaxY
    ] = fullBounds;

    const xStep =
      (rasterMaxX - rasterMinX) / fullWidth;

    const yStep =
      (rasterMaxY - rasterMinY) / fullHeight;

    const left = Math.max(
      0,
      Math.floor((minX - rasterMinX) / xStep)
    );

    const right = Math.min(
      fullWidth,
      Math.ceil((maxX - rasterMinX) / xStep)
    );

    const top = Math.max(
      0,
      Math.floor((rasterMaxY - maxY) / yStep)
    );

    const bottom = Math.min(
      fullHeight,
      Math.ceil((rasterMaxY - minY) / yStep)
    );

    if (right <= left || bottom <= top) {
      throw new Error(
        `Requested boundary does not overlap raster: ${url}`
      );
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

  if (!values || values.length === 0) {
    throw new Error(`Raster contains no readable values: ${url}`);
  }

  const nativeBounds = [
    fullBounds[0] +
      (left / fullWidth) *
        (fullBounds[2] - fullBounds[0]),

    fullBounds[3] -
      (bottom / fullHeight) *
        (fullBounds[3] - fullBounds[1]),

    fullBounds[0] +
      (right / fullWidth) *
        (fullBounds[2] - fullBounds[0]),

    fullBounds[3] -
      (top / fullHeight) *
        (fullBounds[3] - fullBounds[1])
  ];

  const bounds = rasterBoundsToGeographic(
    nativeBounds,
    crs
  );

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

    if (!Number.isFinite(value)) {
      continue;
    }

    if (
      noData !== null &&
      value === Number(noData)
    ) {
      continue;
    }

    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  return {
    values,
    width,
    height,

    // Geographic bounds for existing map components.
    bounds,

    // Original coordinate system and projected bounds.
    nativeBounds,
    crs,

    min: min === Infinity ? null : min,
    max: max === -Infinity ? null : max,

    noData,

    pixelWidth:
      (nativeBounds[2] - nativeBounds[0]) / width,

    pixelHeight:
      (nativeBounds[3] - nativeBounds[1]) / height,

    fullWidth,
    fullHeight
  };
}

function getGeoTiffCacheKey(url, options) {
  const geoBounds = Array.isArray(options.geoBounds)
    ? options.geoBounds.map(value => Number(value))
    : null;

  return `geotiff:${url}:${JSON.stringify(geoBounds)}`;
}

export async function loadGeoTiff(url, options = {}) {
  return getCachedRaster(
    getGeoTiffCacheKey(url, options),
    () => parseGeoTiff(url, options)
  );
}

export async function loadWayanadBoundary() {
  const response = await fetch(
    "/data/Wayanad_Boundary.geojson"
  );

  if (!response.ok) {
    throw new Error(
      "Unable to load Wayanad boundary GeoJSON."
    );
  }

  return response.json();
}
