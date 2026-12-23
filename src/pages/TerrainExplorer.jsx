import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import {
  Activity, Compass, Info, Layers, Leaf, Mountain, RotateCcw,
  Trees, ZoomIn, ZoomOut, Route, MapPinned
} from "lucide-react";
import { loadGeoTiff, loadWayanadBoundary } from "../utils/loadGeoTiff";
import "./TerrainExplorer.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000";
const VIEW_MODES = [
  { id: "elevation", name: "Elevation", icon: Mountain },
  { id: "slope", name: "Slope", icon: Layers },
  { id: "aspect", name: "Aspect", icon: Compass },
  { id: "vegetation", name: "Tree cover", icon: Trees }
];
const TERRAIN_WIDTH = 12;

async function apiRequest(path) {
  const response = await fetch(`${API_BASE_URL}${path}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : `API request failed (${response.status}).`);
  }
  return data;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.projects)) return value.projects;
  if (Array.isArray(value?.routes)) return value.routes;
  if (Array.isArray(value?.results)) return value.results;
  return [];
}

function projectIdOf(project) {
  return project?.id ?? project?.project_id ?? project?.projectId;
}

function geometryOf(value) {
  if (!value) return null;
  if (value.type && value.coordinates) return value;
  if (value.geometry?.type && value.geometry?.coordinates) return value.geometry;
  if (value.boundary?.type && value.boundary?.coordinates) return value.boundary;
  if (value.boundary_geojson?.type) return value.boundary_geojson;
  if (typeof value.boundary_geojson === "string") {
    try { return JSON.parse(value.boundary_geojson); } catch (error) { return null; }
  }
  if (value.geojson?.type) return value.geojson;
  if (value.geometry?.geometry?.type) return value.geometry.geometry;
  return null;
}

function routeGeometryOf(route) {
  return geometryOf(route?.route) || geometryOf(route?.geometry) ||
    geometryOf(route?.route_geometry) || geometryOf(route?.geojson) ||
    (route?.type === "LineString" ? route : null);
}

function collectLines(geometry) {
  if (!geometry) return [];
  if (geometry.type === "LineString") return [geometry.coordinates || []];
  if (geometry.type === "MultiLineString") return geometry.coordinates || [];
  return [];
}

function collectRings(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return geometry.coordinates || [];
  if (geometry.type === "MultiPolygon") return (geometry.coordinates || []).flat();
  return [];
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInGeometry(longitude, latitude, geometry) {
  if (!geometry) return false;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  return polygons.some((polygon) => {
    if (!polygon.length || !pointInRing(longitude, latitude, polygon[0])) return false;
    return !polygon.slice(1).some((hole) => pointInRing(longitude, latitude, hole));
  });
}

// WGS84 longitude/latitude to UTM zone 43N. Corrected slope/aspect rasters use EPSG:32643.
function lonLatToUtm43(longitude, latitude) {
  const a = 6378137;
  const eccSquared = 0.00669438;
  const k0 = 0.9996;
  const radians = Math.PI / 180;
  const lat = latitude * radians;
  const lon = longitude * radians;
  const origin = 43 * 6 - 183;
  const lonOrigin = origin * radians;
  const eccPrimeSquared = eccSquared / (1 - eccSquared);
  const n = a / Math.sqrt(1 - eccSquared * Math.sin(lat) ** 2);
  const t = Math.tan(lat) ** 2;
  const c = eccPrimeSquared * Math.cos(lat) ** 2;
  const aa = Math.cos(lat) * (lon - lonOrigin);
  const m = a * ((1 - eccSquared / 4 - 3 * eccSquared ** 2 / 64 - 5 * eccSquared ** 3 / 256) * lat
    - (3 * eccSquared / 8 + 3 * eccSquared ** 2 / 32 + 45 * eccSquared ** 3 / 1024) * Math.sin(2 * lat)
    + (15 * eccSquared ** 2 / 256 + 45 * eccSquared ** 3 / 1024) * Math.sin(4 * lat)
    - (35 * eccSquared ** 3 / 3072) * Math.sin(6 * lat));
  const easting = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * eccPrimeSquared) * aa ** 5 / 120) + 500000;
  const northing = k0 * (m + n * Math.tan(lat) * (aa ** 2 / 2 + (5 - t + 9 * c + 4 * c ** 2) * aa ** 4 / 24 + (61 - 58 * t + t ** 2 + 600 * c - 330 * eccPrimeSquared) * aa ** 6 / 720));
  return [easting, northing];
}

function sampleRaster(data, longitude, latitude, projected) {
  if (!data?.values || data.width < 1 || data.height < 1) return null;
  const bounds = projected ? data.nativeBounds : data.bounds;
  if (!bounds) return null;
  const [x, y] = projected ? lonLatToUtm43(longitude, latitude) : [longitude, latitude];
  const [minX, minY, maxX, maxY] = bounds;
  if (x < minX || x > maxX || y < minY || y > maxY) return null;
  const col = Math.min(data.width - 1, Math.max(0, Math.floor(((x - minX) / (maxX - minX)) * data.width)));
  const row = Math.min(data.height - 1, Math.max(0, Math.floor(((maxY - y) / (maxY - minY)) * data.height)));
  const value = Number(data.values[row * data.width + col]);
  if (!Number.isFinite(value) || (data.noData !== null && data.noData !== undefined && value === Number(data.noData))) return null;
  return value;
}

function terrainPoint(longitude, latitude, dem, exaggeration) {
  const [minLon, minLat, maxLon, maxLat] = dem.bounds;
  const colFraction = (longitude - minLon) / (maxLon - minLon);
  const rowFraction = (maxLat - latitude) / (maxLat - minLat);
  const col = Math.min(dem.width - 1, Math.max(0, Math.round(colFraction * (dem.width - 1))));
  const row = Math.min(dem.height - 1, Math.max(0, Math.round(rowFraction * (dem.height - 1))));
  const elevation = Number(dem.values[row * dem.width + col]);
  if (!Number.isFinite(elevation)) return null;
  const range = Math.max((dem.max ?? 0) - (dem.min ?? 0), 1);
  return {
    x: (colFraction - 0.5) * TERRAIN_WIDTH,
    z: (rowFraction - 0.5) * TERRAIN_WIDTH * dem.height / dem.width,
    y: ((elevation - dem.min) / range) * 5.5 * exaggeration + 0.055,
    elevation
  };
}

function colorFor(mode, elevation, slope, aspect, min, max, tree) {
  if (mode === "slope") {
    if (slope === null) return new THREE.Color("#425b67");
    if (slope >= 30) return new THREE.Color("#ff647c");
    if (slope >= 15) return new THREE.Color("#e5c76c");
    return new THREE.Color("#56d6a0");
  }
  if (mode === "aspect") {
    if (aspect === null) return new THREE.Color("#425b67");
    if (aspect < 45 || aspect >= 315) return new THREE.Color("#f3ad69");
    if (aspect < 135) return new THREE.Color("#61d9f0");
    if (aspect < 225) return new THREE.Color("#e58bba");
    return new THREE.Color("#8fe29b");
  }
  if (mode === "vegetation") return tree === 1 ? new THREE.Color("#54e68a") : new THREE.Color("#254b49");
  const ratio = (elevation - min) / Math.max(max - min, 1);
  if (ratio > 0.75) return new THREE.Color("#b6f5ed");
  if (ratio > 0.5) return new THREE.Color("#59d9c1");
  if (ratio > 0.25) return new THREE.Color("#269b91");
  return new THREE.Color("#176b70");
}

function TerrainMesh({ dem, slope, aspect, treeCover, boundary, mode, exaggeration, wireframe }) {
  const geometry = useMemo(() => {
    if (!dem || !boundary) return null;
    const rows = dem.height, cols = dem.width;
    const step = Math.max(1, Math.ceil(Math.max(rows, cols) / 240));
    const sampledRows = Math.ceil((rows - 1) / step) + 1;
    const sampledCols = Math.ceil((cols - 1) / step) + 1;
    const positions = [], colors = [], indices = [], validVertices = [];
    const depth = TERRAIN_WIDTH * rows / cols;
    for (let r = 0; r < sampledRows; r++) {
      for (let c = 0; c < sampledCols; c++) {
        const row = Math.min(r * step, rows - 1), col = Math.min(c * step, cols - 1);
        const lon = dem.bounds[0] + (col / (cols - 1)) * (dem.bounds[2] - dem.bounds[0]);
        const lat = dem.bounds[3] - (row / (rows - 1)) * (dem.bounds[3] - dem.bounds[1]);
        const elevation = Number(dem.values[row * cols + col]);
        const valid = Number.isFinite(elevation) && pointInGeometry(lon, lat, boundary);
        const safeElevation = Number.isFinite(elevation) ? elevation : dem.min;
        const slopeValue = sampleRaster(slope, lon, lat, true);
        const aspectValue = sampleRaster(aspect, lon, lat, true);
        const treeValue = sampleRaster(treeCover, lon, lat, false);
        const x = (col / (cols - 1) - 0.5) * TERRAIN_WIDTH;
        const z = (row / (rows - 1) - 0.5) * depth;
        const y = ((safeElevation - dem.min) / Math.max(dem.max - dem.min, 1)) * 5.5 * exaggeration;
        positions.push(x, valid ? y : -20, z);
        validVertices.push(valid);
        const color = colorFor(mode, safeElevation, slopeValue, aspectValue, dem.min, dem.max, treeValue);
        colors.push(color.r, color.g, color.b);
      }
    }
    for (let r = 0; r < sampledRows - 1; r++) {
      for (let c = 0; c < sampledCols - 1; c++) {
        const a = r * sampledCols + c, b = a + 1, d = a + sampledCols, e = d + 1;
        const lon = dem.bounds[0] + (((c * step) + step / 2) / (cols - 1)) * (dem.bounds[2] - dem.bounds[0]);
        const lat = dem.bounds[3] - (((r * step) + step / 2) / (rows - 1)) * (dem.bounds[3] - dem.bounds[1]);
        if (validVertices[a] && validVertices[b] && validVertices[d] && validVertices[e]) indices.push(a, d, b, b, d, e);
      }
    }
    const result = new THREE.BufferGeometry();
    result.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    result.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    result.setIndex(indices);
    result.computeVertexNormals();
    return result;
  }, [dem, slope, aspect, treeCover, boundary, mode, exaggeration]);
  if (!geometry) return null;
  return <mesh geometry={geometry} receiveShadow>
    <meshStandardMaterial vertexColors side={THREE.DoubleSide} roughness={0.65} metalness={0.12} wireframe={wireframe} />
  </mesh>;
}

function BoundaryOverlay({ geometry, dem, exaggeration, color = "#f4ff7a", closed = true }) {
  const lines = useMemo(() => {
    if (!geometry || !dem) return [];
    return collectRings(geometry).map((ring) => {
      const points = ring.map(([lon, lat]) => terrainPoint(lon, lat, dem, exaggeration)).filter(Boolean);
      if (points.length < 2) return null;
      return new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(p.x, p.y + 0.06, p.z)));
    }).filter(Boolean);
  }, [geometry, dem, exaggeration]);
  return <group>{lines.map((line, index) => <line key={index} geometry={line}>
    <lineBasicMaterial color={color} linewidth={2} toneMapped={false} />
  </line>)}</group>;
}

function RouteOverlay({ route, dem, slope, exaggeration, selected }) {
  const segments = useMemo(() => {
    if (!route || !dem) return [];
    const result = [];
    collectLines(routeGeometryOf(route)).forEach((coordinates) => {
      for (let index = 1; index < coordinates.length; index++) {
        const previous = coordinates[index - 1];
        const current = coordinates[index];
        const first = terrainPoint(previous[0], previous[1], dem, exaggeration);
        const second = terrainPoint(current[0], current[1], dem, exaggeration);
        if (!first || !second) continue;
        const firstSlope = sampleRaster(slope, previous[0], previous[1], true);
        const secondSlope = sampleRaster(slope, current[0], current[1], true);
        const steep = (firstSlope !== null && firstSlope >= 15) || (secondSlope !== null && secondSlope >= 15);
        const geometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(first.x, first.y + 0.11, first.z),
          new THREE.Vector3(second.x, second.y + 0.11, second.z)
        ]);
        result.push({ geometry, steep });
      }
    });
    return result;
  }, [route, dem, slope, exaggeration]);
  return <group>{segments.map((segment, index) => <line key={index} geometry={segment.geometry}>
    <lineBasicMaterial color={segment.steep ? "#ff526d" : selected ? "#ffdf63" : "#ff9a70"} linewidth={3} toneMapped={false} />
  </line>)}</group>;
}

function TerrainScene({ dem, slope, aspect, treeCover, districtBoundary, projectBoundary, routes, selectedRouteId, mode, exaggeration, wireframe, controlsRef }) {
  return <>
    <color attach="background" args={["#071d29"]} />
    <fog attach="fog" args={["#071d29", 15, 38]} />
    <ambientLight intensity={1.0} />
    <hemisphereLight skyColor="#b8fff5" groundColor="#092d39" intensity={0.9} />
    <directionalLight position={[8, 14, 8]} intensity={2.0} color="#d1fff5" />
    <TerrainMesh dem={dem} slope={slope} aspect={aspect} treeCover={treeCover} boundary={districtBoundary} mode={mode} exaggeration={exaggeration} wireframe={wireframe} />
    <BoundaryOverlay geometry={projectBoundary} dem={dem} exaggeration={exaggeration} color="#f4ff7a" />
    {routes.map((route, index) => <RouteOverlay key={route.id ?? route.route_id ?? index} route={route} dem={dem} slope={slope} exaggeration={exaggeration} selected={String(route.id ?? route.route_id) === String(selectedRouteId)} />)}
    <gridHelper args={[18, 50, "#38e9db", "#174b57"]} position={[0, -0.13, 0]} />
    <OrbitControls ref={controlsRef} makeDefault enableDamping dampingFactor={0.08} minDistance={1.5} maxDistance={35} maxPolarAngle={Math.PI / 2.02} />
  </>;
}

function makeElevationProfile(route, dem, slope, exaggeration) {
  const lines = collectLines(routeGeometryOf(route));
  if (!lines.length || !dem) return [];
  const sampled = [];
  let distance = 0;
  lines.forEach((coordinates) => {
    for (let i = 0; i < coordinates.length - 1; i++) {
      const a = coordinates[i], b = coordinates[i + 1];
      const lat1 = a[1] * Math.PI / 180, lat2 = b[1] * Math.PI / 180;
      const dLat = lat2 - lat1, dLon = (b[0] - a[0]) * Math.PI / 180;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
      const segmentLength = 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      const steps = Math.max(1, Math.ceil(segmentLength / 25));
      for (let step = 0; step < steps; step++) {
        const fraction = step / steps;
        const lon = a[0] + (b[0] - a[0]) * fraction;
        const lat = a[1] + (b[1] - a[1]) * fraction;
        const point = terrainPoint(lon, lat, dem, exaggeration);
        if (point) sampled.push({ distance: distance + segmentLength * fraction, elevation: point.elevation, slope: sampleRaster(slope, lon, lat, true) });
      }
      distance += segmentLength;
    }
    const last = coordinates[coordinates.length - 1];
    if (last) {
      const point = terrainPoint(last[0], last[1], dem, exaggeration);
      if (point) sampled.push({ distance, elevation: point.elevation, slope: sampleRaster(slope, last[0], last[1], true) });
    }
  });
  return sampled;
}

function TerrainExplorer() {
  const [mode, setMode] = useState("elevation");
  const [exaggeration, setExaggeration] = useState(1.4);
  const [wireframe, setWireframe] = useState(false);
  const [dem, setDem] = useState(null);
  const [slope, setSlope] = useState(null);
  const [aspect, setAspect] = useState(null);
  const [treeCover, setTreeCover] = useState(null);
  const [treeCoverLoading, setTreeCoverLoading] = useState(false);
  const [treeCoverError, setTreeCoverError] = useState("");
  const [districtBoundary, setDistrictBoundary] = useState(null);
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [projectBoundary, setProjectBoundary] = useState(null);
  const [routes, setRoutes] = useState([]);
  const [selectedRouteId, setSelectedRouteId] = useState("");
  const [loading, setLoading] = useState(true);
  const [projectLoading, setProjectLoading] = useState(false);
  const [error, setError] = useState("");
  const [projectError, setProjectError] = useState("");
  const controlsRef = useRef(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        setLoading(true);
        const [demRaster, slopeRaster, aspectRaster, boundary] = await Promise.all([
          loadGeoTiff("/data/Wayanad_Clipped_DEM.tif"),
          loadGeoTiff("/data/Wayanad_Slope_Corrected.tif"),
          loadGeoTiff("/data/Wayanad_Aspect_Corrected.tif"),
          loadWayanadBoundary()
        ]);
        if (!active) return;
        setDem(demRaster);
        setSlope(slopeRaster);
        setAspect(aspectRaster);
        setDistrictBoundary(geometryOf(boundary) || boundary.features?.[0]?.geometry || boundary);
        const projectResponse = await apiRequest("/api/v1/projects");
        if (!active) return;
        const projectList = asArray(projectResponse);
        setProjects(projectList);
        if (projectList.length) setSelectedProjectId(String(projectIdOf(projectList[0])));
      } catch (loadError) {
        if (active) setError(loadError.message || "Unable to load terrain datasets.");
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!dem) return undefined;
    let active = true;
    async function loadTreeCoverRaster() {
      try {
        setTreeCoverLoading(true);
        setTreeCoverError("");
        const treeRaster = await loadGeoTiff("/data/Wayanad_TreeCover_Aligned.tif");
        if (!active) return;
        setTreeCover(treeRaster);
      } catch (treeLoadError) {
        if (active) setTreeCoverError(treeLoadError.message || "Unable to load tree-cover raster.");
      } finally {
        if (active) setTreeCoverLoading(false);
      }
    }
    loadTreeCoverRaster();
    return () => { active = false; };
  }, [dem]);

  useEffect(() => {
    if (!selectedProjectId) {
      setProjectBoundary(null);
      setRoutes([]);
      setSelectedRouteId("");
      return;
    }
    let active = true;
    async function loadProjectData() {
      try {
        setProjectLoading(true);
        setProjectError("");
        const selected = projects.find((project) => String(projectIdOf(project)) === String(selectedProjectId));
        let boundary = geometryOf(selected);
        if (!boundary) {
          const detail = await apiRequest(`/api/v1/projects/${selectedProjectId}`);
          boundary = geometryOf(detail) || geometryOf(detail?.project);
        }
        const routeResponse = await apiRequest(`/api/v1/projects/${selectedProjectId}/routes`);
        if (!active) return;
        setProjectBoundary(boundary);
        const saved = asArray(routeResponse);
        setRoutes(saved);
        setSelectedRouteId(saved.length ? String(saved[0].id ?? saved[0].route_id ?? "") : "");
        if (!boundary) setProjectError("Project boundary was not returned by the project API; route overlays may still be available.");
      } catch (loadError) {
        if (active) setProjectError(loadError.message || "Could not load this project's saved routes.");
      } finally {
        if (active) setProjectLoading(false);
      }
    }
    loadProjectData();
    return () => { active = false; };
  }, [selectedProjectId, projects]);

  const selectedRoute = routes.find((route, index) => String(route.id ?? route.route_id ?? index) === String(selectedRouteId)) || null;
  const profile = useMemo(() => makeElevationProfile(selectedRoute, dem, slope, exaggeration), [selectedRoute, dem, slope, exaggeration]);
  const profileStats = useMemo(() => {
    if (!profile.length) return null;
    const elevations = profile.map((point) => point.elevation);
    const slopes = profile.map((point) => point.slope).filter((value) => value !== null);
    return {
      length: profile[profile.length - 1].distance,
      min: Math.min(...elevations), max: Math.max(...elevations),
      mean: elevations.reduce((sum, value) => sum + value, 0) / elevations.length,
      steep: slopes.filter((value) => value >= 15).length,
      slopeCount: slopes.length
    };
  }, [profile]);

  const treeStats = useMemo(() => {
    if (!treeCover || !dem || !districtBoundary) return null;
    const [minLon, minLat, maxLon, maxLat] = dem.bounds;
    const step = Math.max(1, Math.floor(Math.max(dem.width, dem.height) / 100));
    let valid = 0, trees = 0;
    for (let row = 0; row < dem.height; row += step) {
      for (let col = 0; col < dem.width; col += step) {
        const lon = minLon + col / (dem.width - 1) * (maxLon - minLon);
        const lat = maxLat - row / (dem.height - 1) * (maxLat - minLat);
        if (!pointInGeometry(lon, lat, districtBoundary)) continue;
        const value = sampleRaster(treeCover, lon, lat, false);
        if (value === 0 || value === 1) { valid++; if (value === 1) trees++; }
      }
    }
    return valid ? { valid, trees, percentage: trees / valid * 100 } : null;
  }, [treeCover, dem, districtBoundary]);

  const currentMode = VIEW_MODES.find((item) => item.id === mode) || VIEW_MODES[0];
  function zoomIn() { if (controlsRef.current) { controlsRef.current.dollyIn(1.25); controlsRef.current.update(); } }
  function zoomOut() { if (controlsRef.current) { controlsRef.current.dollyOut(1.25); controlsRef.current.update(); } }
  function resetCamera() { if (controlsRef.current) { controlsRef.current.object.position.set(9, 8, 11); controlsRef.current.target.set(0, 0, 0); controlsRef.current.update(); } }

  return <div className="terrain-page">
    <div className="terrain-heading">
      <div><span className="terrain-eyebrow">ECOSPECTIVE / 3D TERRAIN ANALYSIS</span><h1>Wayanad Terrain Explorer</h1><p>Explore elevation and terrain context, then inspect saved development boundaries and proposed routes.</p></div>
      <div className="terrain-location"><Mountain size={16} /> Wayanad, Kerala</div>
    </div>

    <div className="terrain-project-toolbar">
      <label htmlFor="terrain-project-select"><MapPinned size={17} /> Select saved project</label>
      <select id="terrain-project-select" value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.target.value)} disabled={!projects.length || loading}>
        {!projects.length && <option value="">No saved projects found</option>}
        {projects.map((project, index) => <option key={projectIdOf(project) ?? index} value={String(projectIdOf(project))}>{project.project_name || project.name || `Project ${projectIdOf(project)}`}</option>)}
      </select>
      <span>{projectLoading ? "Loading project layers…" : `${routes.length} saved route(s)`}</span>
    </div>

    <div className="terrain-mode-selector">
      {VIEW_MODES.map((item) => { const Icon = item.icon; return <button type="button" key={item.id} className={`terrain-mode-tab ${mode === item.id ? "active" : ""}`} onClick={() => setMode(item.id)}><Icon size={17} /><span>{item.name}</span></button>; })}
    </div>

    <div className="terrain-workspace">
      <div className="terrain-viewer">
        <div className="terrain-viewer-header"><div><span>LIVE GIS TERRAIN VIEW</span><strong>{currentMode.name}</strong></div><span className="terrain-live-label">{loading ? "LOADING" : error ? "DATA ERROR" : "GIS DATA CONNECTED"}</span></div>
        <div className="terrain-canvas">
          {loading && <div className="terrain-loading">Loading DEM, corrected slope/aspect, land cover and projects…</div>}
          {error && <div className="terrain-loading">{error}</div>}
          {!loading && !error && dem && districtBoundary && <>
            <Canvas camera={{ position: [9, 8, 11], fov: 45, near: 0.1, far: 1000 }} dpr={[1, 1.75]}>
              <TerrainScene dem={dem} slope={slope} aspect={aspect} treeCover={treeCover} districtBoundary={districtBoundary} projectBoundary={projectBoundary} routes={routes} selectedRouteId={selectedRouteId} mode={mode} exaggeration={exaggeration} wireframe={wireframe} controlsRef={controlsRef} />
            </Canvas>
            <div className="terrain-hologram-label"><span className="hologram-status-dot" /> {projectBoundary ? "PROJECT BOUNDARY + SAVED ROUTES" : "WAYANAD DISTRICT TERRAIN"}</div>
            <div className="terrain-zoom-controls"><button type="button" onClick={zoomIn} title="Zoom in"><ZoomIn size={20} /></button><button type="button" onClick={zoomOut} title="Zoom out"><ZoomOut size={20} /></button><button type="button" onClick={resetCamera} title="Reset camera"><RotateCcw size={18} /></button></div>
          </>}
        </div>
        <div className="terrain-hint">Drag to rotate · Scroll to zoom · Right-click to pan</div>
      </div>

      <div className="terrain-controls">
        <h3><Layers size={17} /> Visualization controls</h3>
        <div className="terrain-control-group"><label><span>Vertical exaggeration</span><strong>{exaggeration.toFixed(1)}x</strong></label><input type="range" min="0.5" max="2.5" step="0.1" value={exaggeration} onChange={(event) => setExaggeration(Number(event.target.value))} /></div>
        <div className="terrain-control-group"><label>Legend</label><div className="terrain-legend">
          {mode === "elevation" && <><p><i style={{ background: "#b6f5ed" }} /> Higher elevation</p><p><i style={{ background: "#59d9c1" }} /> Mid elevation</p><p><i style={{ background: "#176b70" }} /> Lower elevation</p></>}
          {mode === "slope" && <><p><i style={{ background: "#56d6a0" }} /> Below 15°</p><p><i style={{ background: "#e5c76c" }} /> 15°–30°</p><p><i style={{ background: "#ff647c" }} /> Above 30°</p></>}
          {mode === "aspect" && <p>North · East · South · West-facing classes are shown in distinct colours.</p>}
          {mode === "vegetation" && <p>Green represents mapped ESA WorldCover 2021 tree-cover class 10. Other land cover is darkened.</p>}
          {mode === "vegetation" && treeCoverLoading && <p>Loading tree-cover raster…</p>}
          {mode === "vegetation" && treeCoverError && <p>Tree-cover raster unavailable: {treeCoverError}</p>}
          
        </div></div>
        <label className="terrain-wireframe"><input type="checkbox" checked={wireframe} onChange={(event) => setWireframe(event.target.checked)} /> Wireframe terrain</label>
        <button className="terrain-mode-button" type="button" onClick={() => { setMode("elevation"); setExaggeration(1.4); setWireframe(false); resetCamera(); }}><RotateCcw size={15} /> Reset view</button>
        {projectError && <p className="terrain-inline-warning">{projectError}</p>}
      </div>
    </div>

    <section className="terrain-analysis-panel">
      <div className="terrain-section-heading"><div><span className="terrain-eyebrow">PROJECT INSPECTION</span><h2><Route size={21} /> Saved route elevation profile</h2><p>Select a route to inspect its elevation changes and sampled slope values.</p></div></div>
      {routes.length > 0 ? <>
        <label className="terrain-route-label" htmlFor="terrain-route-select">Saved route</label>
        <select className="terrain-route-select" id="terrain-route-select" value={selectedRouteId} onChange={(event) => setSelectedRouteId(event.target.value)}>
          {routes.map((route, index) => <option key={route.id ?? route.route_id ?? index} value={String(route.id ?? route.route_id ?? "")}>{route.route_name || route.name || `Saved route ${index + 1}`}</option>)}
        </select>
        {profile.length > 0 && profileStats ? <>
          <div className="terrain-profile-stats"><div><span>ROUTE DISTANCE</span><strong>{profileStats.length >= 1000 ? `${(profileStats.length / 1000).toFixed(2)} km` : `${profileStats.length.toFixed(1)} m`}</strong></div><div><span>MIN ELEVATION</span><strong>{profileStats.min.toFixed(1)} m</strong></div><div><span>MAX ELEVATION</span><strong>{profileStats.max.toFixed(1)} m</strong></div><div><span>MEAN ELEVATION</span><strong>{profileStats.mean.toFixed(1)} m</strong></div><div><span>SAMPLED POINTS ≥15°</span><strong>{profileStats.steep} / {profileStats.slopeCount}</strong></div></div>
          <div className="terrain-profile-chart"><svg viewBox="0 0 900 190" preserveAspectRatio="none" role="img" aria-label="Route elevation profile"><polyline points={profile.map((point, index) => { const min = Math.min(...profile.map((item) => item.elevation)); const max = Math.max(...profile.map((item) => item.elevation)); const x = profile.length < 2 ? 0 : index / (profile.length - 1) * 880 + 10; const y = 165 - ((point.elevation - min) / Math.max(max - min, 1)) * 135; return `${x},${y}`; }).join(" ")} fill="none" stroke="#62e5c4" strokeWidth="3" vectorEffect="non-scaling-stroke" /></svg><div><span>START</span><span>END</span></div></div>
          <p className="terrain-profile-note">Profile is interpolated at approximately 25 m intervals, but elevations and slopes still resolve to the underlying ~90 m DEM cells. Red route sections indicate sampled slope values ≥15°. This is indicative, not an engineering-grade profile.</p>
        </> : <p className="terrain-empty-state">The selected route has no usable LineString coordinates within the loaded DEM extent.</p>}
      </> : <p className="terrain-empty-state">No saved routes found for this project. Create and save a route in Map Explorer first.</p>}
    </section>

    <section className="tree-impact-section">
      <div className="tree-impact-heading"><div><span className="terrain-eyebrow">ENVIRONMENTAL BASELINE</span><h2><Leaf size={22} /> Tree-cover context</h2><p>District-wide sampled tree-cover baseline from ESA WorldCover 2021.</p></div><span className="tree-impact-status">{treeStats ? "RASTER LOADED" : treeCoverLoading ? "LOADING" : treeCoverError ? "LOAD FAILED" : "DATA UNAVAILABLE"}</span></div>
      {treeStats ? <div className="tree-impact-grid"><div className="tree-impact-card"><span><Trees size={16} /> TREE-COVER SAMPLES</span><strong>{treeStats.trees.toLocaleString("en-IN")}</strong><small>Sampled tree-cover cells</small></div><div className="tree-impact-card"><span><Activity size={16} /> VALID SAMPLES</span><strong>{treeStats.valid.toLocaleString("en-IN")}</strong><small>Valid sampled cells</small></div><div className="tree-impact-card"><span><Layers size={16} /> TREE-COVER SHARE</span><strong>{treeStats.percentage.toFixed(2)}%</strong><small>Share of valid samples</small></div></div> : <p className="tree-impact-waiting">{treeCoverLoading ? "Loading tree-cover raster..." : treeCoverError ? `Tree-cover raster unavailable: ${treeCoverError}` : "Tree-cover raster could not be loaded or sampled."}</p>}
      <div className="tree-impact-note"><Info size={17} /><span>This is a sampled district-wide baseline, not project-specific vegetation loss. Tree-cover class 10 is not a legal forest boundary and must not be interpreted as confirmed construction damage.</span></div>
    </section>

    <div className="terrain-info-grid"><div className="terrain-info-card"><span>REGION</span><strong>Wayanad</strong></div><div className="terrain-info-card"><span>ELEVATION SOURCE</span><strong>Copernicus DEM</strong></div><div className="terrain-info-card"><span>CONNECTED RASTERS</span><strong>DEM · Corrected slope · Corrected aspect · Tree cover</strong></div></div>
    <div className="terrain-disclaimer"><Info size={17} /><span>Terrain is derived from the actual Copernicus DEM. Slope and aspect are sampled in EPSG:32643 using WGS84-to-UTM zone 43N coordinate conversion. The ~90 m terrain rasters are too coarse for engineering design or parcel-level conclusions. Tree cover is ESA WorldCover 2021 class 10, not a statutory forest layer. No water or hazard layer is represented in this 3D view; no landslide prediction is made.</span></div>
  </div>;
}

export default TerrainExplorer;
