// Shared in-memory cache for raster downloads and parsed raster data.
// Failed entries are removed so a later request can retry.

const arrayBufferCache = new Map();
const rasterCache = new Map();

export function fetchRasterArrayBuffer(url) {
  if (arrayBufferCache.has(url)) {
    return arrayBufferCache.get(url);
  }

  const promise = (async () => {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Unable to load ${url}: ${response.status}`);
    }

    const arrayBuffer = await response.arrayBuffer();

    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error(`Raster response was empty: ${url}`);
    }

    return arrayBuffer;
  })();

  arrayBufferCache.set(url, promise);

  promise.catch(() => {
    if (arrayBufferCache.get(url) === promise) {
      arrayBufferCache.delete(url);
    }
  });

  return promise;
}

export function getCachedRaster(key, loader) {
  if (rasterCache.has(key)) {
    return rasterCache.get(key);
  }

  const promise = (async () => {
    const result = await loader();

    if (result === null || result === undefined) {
      throw new Error(`Raster loader returned no data: ${key}`);
    }

    return result;
  })();

  rasterCache.set(key, promise);

  promise.catch(() => {
    if (rasterCache.get(key) === promise) {
      rasterCache.delete(key);
    }
  });

  return promise;
}
