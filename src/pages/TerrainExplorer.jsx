
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";

import {
  Mountain,
  Layers,
  Trees,
  Waves,
  Compass,
  RotateCcw,
  Info,
  ZoomIn,
  ZoomOut,
  Activity,
  Leaf
} from "lucide-react";

import {
  loadGeoTiff,
  loadWayanadBoundary
} from "../utils/loadGeoTiff";

import "./TerrainExplorer.css";

const VIEW_MODES = [
  { id: "elevation", name: "Elevation", icon: Mountain },
  { id: "slope", name: "Slope Analysis", icon: Layers },
  { id: "aspect", name: "Aspect Analysis", icon: Compass },
  { id: "vegetation", name: "Tree Cover", icon: Trees },
  { id: "water", name: "Water & Hazards (Demo)", icon: Waves }
];

function pointInRing(x, y, ring) {
  let inside = false;

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];

    const intersects =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;

    if (intersects) inside = !inside;
  }

  return inside;
}

function pointInDistrict(x, y, polygons) {
  for (const polygon of polygons) {
    if (!polygon.length) continue;
    if (!pointInRing(x, y, polygon[0])) continue;

    let insideHole = false;

    for (let i = 1; i < polygon.length; i++) {
      if (pointInRing(x, y, polygon[i])) {
        insideHole = true;
        break;
      }
    }

    if (!insideHole) return true;
  }

  return false;
}

function prepareBoundary(boundary, bounds) {
  const [minLon, minLat, maxLon, maxLat] = bounds;
  const polygons = [];

  (boundary.features || []).forEach((feature) => {
    const geometry = feature.geometry;
    if (!geometry) return;

    let sourcePolygons = [];

    if (geometry.type === "Polygon") {
      sourcePolygons = [geometry.coordinates];
    } else if (geometry.type === "MultiPolygon") {
      sourcePolygons = geometry.coordinates;
    }

    sourcePolygons.forEach((polygon) => {
      const converted = polygon.map((ring) =>
        ring.map(([longitude, latitude]) => [
          (longitude - minLon) / (maxLon - minLon),
          (maxLat - latitude) / (maxLat - minLat)
        ])
      );

      polygons.push(converted);
    });
  });

  return polygons;
}

function sampleRaster(data, rowFraction, colFraction) {
  if (!data) return null;

  const row = Math.min(
    data.height - 1,
    Math.max(0, Math.round(rowFraction * (data.height - 1)))
  );

  const col = Math.min(
    data.width - 1,
    Math.max(0, Math.round(colFraction * (data.width - 1)))
  );

  const value = data.values[row * data.width + col];

  return Number.isFinite(value) ? value : null;
}

function sampleRasterGeographically(data, longitude, latitude) {
  if (!data || !data.bounds) return null;

  const [minLon, minLat, maxLon, maxLat] = data.bounds;

  if (
    longitude < minLon ||
    longitude > maxLon ||
    latitude < minLat ||
    latitude > maxLat
  ) {
    return null;
  }

  const colFraction =
    (longitude - minLon) / (maxLon - minLon);

  const rowFraction =
    (maxLat - latitude) / (maxLat - minLat);

  return sampleRaster(data, rowFraction, colFraction);
}

// Estimate the area of each geographic raster cell.
// This accounts for longitude cells becoming narrower toward the poles.
function calculateTreeCoverStats(data) {
  if (!data || !data.bounds || !data.values) return null;

  const [minLon, minLat, maxLon, maxLat] = data.bounds;

  const longitudeStep = (maxLon - minLon) / data.width;
  const latitudeStep = (maxLat - minLat) / data.height;

  let treePixels = 0;
  let validPixels = 0;
  let treeAreaSquareMeters = 0;

  for (let row = 0; row < data.height; row++) {
    const centerLatitude =
      maxLat - (row + 0.5) * latitudeStep;

    const latitudeRadians =
      (centerLatitude * Math.PI) / 180;

    const cellHeight = latitudeStep * 111132;
    const cellWidth =
      longitudeStep * 111320 * Math.cos(latitudeRadians);

    const cellArea = cellHeight * cellWidth;

    for (let col = 0; col < data.width; col++) {
      const value = data.values[row * data.width + col];

      if (!Number.isFinite(value)) continue;

      // Binary tree-cover raster: 1 = tree cover, 0 = not tree cover.
      if (value !== 0 && value !== 1) continue;

      validPixels++;

      if (value === 1) {
        treePixels++;
        treeAreaSquareMeters += cellArea;
      }
    }
  }

  if (validPixels === 0) return null;

  return {
    treePixels,
    validPixels,
    treeAreaHectares: treeAreaSquareMeters / 10000,
    percentage: (treePixels / validPixels) * 100
  };
}

function getTerrainColor(
  mode,
  elevation,
  slope,
  aspect,
  demMin,
  demMax
) {
  if (mode === "slope") {
    if (slope === null || slope < 0) {
      return new THREE.Color("#426b75");
    }

    if (slope >= 30) return new THREE.Color("#ff647c");
    if (slope >= 15) return new THREE.Color("#e5c76c");

    return new THREE.Color("#56d6a0");
  }

  if (mode === "aspect") {
    if (aspect === null || aspect < 0) {
      return new THREE.Color("#426b75");
    }

    if (aspect < 45 || aspect >= 315) {
      return new THREE.Color("#f3ad69");
    }

    if (aspect < 135) return new THREE.Color("#61d9f0");
    if (aspect < 225) return new THREE.Color("#e58bba");

    return new THREE.Color("#8fe29b");
  }

  if (mode === "vegetation") {
    return new THREE.Color("#43d6a0");
  }

  if (mode === "water") {
    return new THREE.Color("#48c9ed");
  }

  const range = Math.max(demMax - demMin, 1);
  const normalized = (elevation - demMin) / range;

  if (normalized > 0.75) return new THREE.Color("#b6f5ed");
  if (normalized > 0.5) return new THREE.Color("#59d9c1");
  if (normalized > 0.25) return new THREE.Color("#269b91");

  return new THREE.Color("#176b70");
}

function TerrainMesh({
  demData,
  slopeData,
  aspectData,
  boundaryData,
  exaggeration,
  mode,
  wireframe
}) {
  const terrain = useMemo(() => {
    if (!demData || !boundaryData) return null;

    const {
      values,
      width,
      height,
      min,
      max,
      bounds
    } = demData;

    const polygons = prepareBoundary(boundaryData, bounds);

    if (!polygons.length) return null;

    const step = Math.max(
      1,
      Math.ceil(Math.max(width, height) / 260)
    );

    const columns = Math.ceil((width - 1) / step) + 1;
    const rows = Math.ceil((height - 1) / step) + 1;

    const positions = [];
    const colors = [];
    const indices = [];
    const boundaryGeometries = [];

    const terrainWidth = 12;
    const terrainDepth = terrainWidth * (height / width);
    const elevationRange = Math.max(max - min, 1);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const sourceRow = Math.min(row * step, height - 1);
        const sourceCol = Math.min(col * step, width - 1);

        const elevation = values[sourceRow * width + sourceCol];

        const safeElevation = Number.isFinite(elevation)
          ? elevation
          : min;

        const rowFraction =
          sourceRow / Math.max(height - 1, 1);

        const colFraction =
          sourceCol / Math.max(width - 1, 1);

        const slopeValue = sampleRaster(
          slopeData,
          rowFraction,
          colFraction
        );

        const aspectValue = sampleRaster(
          aspectData,
          rowFraction,
          colFraction
        );

        const normalizedHeight =
          (safeElevation - min) / elevationRange;

        const x = (colFraction - 0.5) * terrainWidth;
        const z = (rowFraction - 0.5) * terrainDepth;
        const y = normalizedHeight * 5.5 * exaggeration;

        positions.push(x, y, z);

        const color = getTerrainColor(
          mode,
          safeElevation,
          slopeValue,
          aspectValue,
          min,
          max
        );

        colors.push(color.r, color.g, color.b);
      }
    }

    for (let row = 0; row < rows - 1; row++) {
      for (let col = 0; col < columns - 1; col++) {
        const a = row * columns + col;
        const b = a + 1;
        const c = a + columns;
        const d = c + 1;

        const centerCol =
          ((col * step) + Math.min(step, width - 1 - col * step) / 2) /
          (width - 1);

        const centerRow =
          ((row * step) + Math.min(step, height - 1 - row * step) / 2) /
          (height - 1);

        if (pointInDistrict(centerCol, centerRow, polygons)) {
          indices.push(a, c, b, b, c, d);
        }
      }
    }

    polygons.forEach((polygon) => {
      polygon.forEach((ring) => {
        const outlinePositions = [];

        ring.forEach(([colFraction, rowFraction]) => {
          const x = (colFraction - 0.5) * terrainWidth;
          const z = (rowFraction - 0.5) * terrainDepth;

          const elevation = sampleRaster(
            demData,
            rowFraction,
            colFraction
          );

          const safeElevation =
            elevation === null ? min : elevation;

          const normalizedHeight =
            (safeElevation - min) / elevationRange;

          const y =
            normalizedHeight * 5.5 * exaggeration + 0.04;

          outlinePositions.push(x, y, z);
        });

        const geometry = new THREE.BufferGeometry();

        geometry.setAttribute(
          "position",
          new THREE.Float32BufferAttribute(outlinePositions, 3)
        );

        boundaryGeometries.push(geometry);
      });
    });

    const geometry = new THREE.BufferGeometry();

    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3)
    );

    geometry.setAttribute(
      "color",
      new THREE.Float32BufferAttribute(colors, 3)
    );

    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    return { geometry, boundaryGeometries };
  }, [
    demData,
    slopeData,
    aspectData,
    boundaryData,
    exaggeration,
    mode
  ]);

  if (!terrain) return null;

  return (
    <group>
      <mesh
        geometry={terrain.geometry}
        receiveShadow
        renderOrder={1}
      >
        <meshStandardMaterial
          vertexColors
          transparent
          opacity={0.62}
          depthWrite={false}
          roughness={0.28}
          metalness={0.42}
          emissive="#087e75"
          emissiveIntensity={0.4}
          side={THREE.DoubleSide}
          wireframe={wireframe}
        />
      </mesh>

      {!wireframe && (
        <mesh geometry={terrain.geometry} renderOrder={2}>
          <meshBasicMaterial
            color="#54e9dc"
            wireframe
            transparent
            opacity={0.17}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {terrain.boundaryGeometries.map((geometry, index) => (
        <React.Fragment key={index}>
          <lineLoop geometry={geometry} renderOrder={4}>
            <lineBasicMaterial
              color="#75fff0"
              transparent
              opacity={0.95}
              toneMapped={false}
            />
          </lineLoop>

          <lineLoop
            geometry={geometry}
            scale={[1.003, 1.003, 1.003]}
            renderOrder={3}
          >
            <lineBasicMaterial
              color="#00bfae"
              transparent
              opacity={0.3}
              toneMapped={false}
            />
          </lineLoop>
        </React.Fragment>
      ))}
    </group>
  );
}

function TreeCoverLayer({
  demData,
  treeCoverData,
  boundaryData,
  exaggeration,
  visible
}) {
  const geometry = useMemo(() => {
    if (
      !visible ||
      !demData ||
      !treeCoverData ||
      !boundaryData
    ) {
      return null;
    }

    const { width, height, bounds } = demData;
    const polygons = prepareBoundary(boundaryData, bounds);

    if (!polygons.length) return null;

    const step = Math.max(
      1,
      Math.ceil(Math.max(width, height) / 260)
    );

    const terrainWidth = 12;
    const terrainDepth = terrainWidth * (height / width);
    const floatingHeight = 5.5 * exaggeration + 0.65;

    const positions = [];
    const indices = [];

    let vertexIndex = 0;
    let treeCellCount = 0;

    for (let row = 0; row < height - 1; row += step) {
      for (let col = 0; col < width - 1; col += step) {
        const rowEnd = Math.min(row + step, height - 1);
        const colEnd = Math.min(col + step, width - 1);

        const centerRow = (row + rowEnd) / 2;
        const centerCol = (col + colEnd) / 2;

        const rowFraction = centerRow / (height - 1);
        const colFraction = centerCol / (width - 1);

        if (!pointInDistrict(colFraction, rowFraction, polygons)) {
          continue;
        }

        const longitude =
          bounds[0] + colFraction * (bounds[2] - bounds[0]);

        const latitude =
          bounds[3] - rowFraction * (bounds[3] - bounds[1]);

        const value = sampleRasterGeographically(
          treeCoverData,
          longitude,
          latitude
        );

        if (value === null || value < 0.5 || value >= 1.5) {
          continue;
        }

        const left = (col / (width - 1) - 0.5) * terrainWidth;
        const right = (colEnd / (width - 1) - 0.5) * terrainWidth;

        const top = (row / (height - 1) - 0.5) * terrainDepth;
        const bottom = (rowEnd / (height - 1) - 0.5) * terrainDepth;

        positions.push(
          left, floatingHeight, top,
          right, floatingHeight, top,
          right, floatingHeight, bottom,
          left, floatingHeight, bottom
        );

        indices.push(
          vertexIndex,
          vertexIndex + 2,
          vertexIndex + 1,
          vertexIndex,
          vertexIndex + 3,
          vertexIndex + 2
        );

        vertexIndex += 4;
        treeCellCount++;
      }
    }

    const result = new THREE.BufferGeometry();

    result.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3)
    );

    result.setIndex(indices);
    result.computeVertexNormals();
    result.userData.treeCellCount = treeCellCount;

    return result;
  }, [
    demData,
    treeCoverData,
    boundaryData,
    exaggeration,
    visible
  ]);

  if (!geometry || geometry.userData.treeCellCount === 0) {
    return null;
  }

  return (
    <group>
      <mesh geometry={geometry} renderOrder={6}>
        <meshBasicMaterial
          color="#55ff83"
          transparent
          opacity={0.78}
          depthWrite={false}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </mesh>

      <mesh
        geometry={geometry}
        scale={[1.002, 1, 1.002]}
        renderOrder={7}
      >
        <meshBasicMaterial
          color="#b4ffc5"
          wireframe
          transparent
          opacity={0.12}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

function TerrainScene({
  demData,
  slopeData,
  aspectData,
  treeCoverData,
  boundaryData,
  exaggeration,
  mode,
  wireframe,
  treeCoverVisible,
  controlsRef
}) {
  return (
    <>
      <fog attach="fog" args={["#071d29", 15, 38]} />

      <ambientLight intensity={0.8} />

      <hemisphereLight
        skyColor="#b8fff5"
        groundColor="#092d39"
        intensity={1.0}
      />

      <directionalLight
        position={[8, 14, 8]}
        intensity={2.1}
        color="#d1fff5"
      />

      <pointLight
        position={[-7, 5, -4]}
        intensity={2.8}
        color="#00e5c3"
        distance={22}
      />

      <pointLight
        position={[7, 5, 5]}
        intensity={2.2}
        color="#268dff"
        distance={22}
      />

      <pointLight
        position={[0, -2, 0]}
        intensity={0.8}
        color="#087f91"
        distance={18}
      />

      <TerrainMesh
        demData={demData}
        slopeData={slopeData}
        aspectData={aspectData}
        boundaryData={boundaryData}
        exaggeration={exaggeration}
        mode={mode}
        wireframe={wireframe}
      />

      <TreeCoverLayer
        demData={demData}
        treeCoverData={treeCoverData}
        boundaryData={boundaryData}
        exaggeration={exaggeration}
        visible={treeCoverVisible}
      />

      <gridHelper
        args={[18, 50, "#38e9db", "#174b57"]}
        position={[0, -0.13, 0]}
      >
        <lineBasicMaterial
          color="#38cfc3"
          transparent
          opacity={0.28}
        />
      </gridHelper>

      <gridHelper
        args={[24, 24, "#168e91", "#123c49"]}
        position={[0, -0.15, 0]}
      >
        <lineBasicMaterial
          color="#168e91"
          transparent
          opacity={0.12}
        />
      </gridHelper>

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        enableZoom
        zoomSpeed={1.2}
        minDistance={1.5}
        maxDistance={35}
        minPolarAngle={0.15}
        maxPolarAngle={Math.PI / 2.02}
      />
    </>
  );
}

function TerrainExplorer() {
  const [mode, setMode] = useState("elevation");
  const [exaggeration, setExaggeration] = useState(1);
  const [wireframe, setWireframe] = useState(false);
  const [treeCoverVisible, setTreeCoverVisible] = useState(true);

  const [demData, setDemData] = useState(null);
  const [slopeData, setSlopeData] = useState(null);
  const [aspectData, setAspectData] = useState(null);
  const [treeCoverData, setTreeCoverData] = useState(null);
  const [boundaryData, setBoundaryData] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [treeCoverError, setTreeCoverError] = useState("");

  const controlsRef = useRef(null);

  useEffect(() => {
    async function fetchTerrainData() {
      try {
        setLoading(true);
        setError("");

        const [dem, slope, aspect, boundary] = await Promise.all([
          loadGeoTiff("/data/Wayanad_Clipped_DEM.tif"),
          loadGeoTiff("/data/Wayanad_Slope.tif"),
          loadGeoTiff("/data/Wayanad_Aspect.tif"),
          loadWayanadBoundary()
        ]);

        setDemData(dem);
        setSlopeData(slope);
        setAspectData(aspect);
        setBoundaryData(boundary);

        console.log("Wayanad terrain datasets loaded:", {
          elevation: dem,
          slope,
          aspect,
          boundary
        });

        try {
          const treeCover = await loadGeoTiff(
            "/data/Wayanad_TreeCover_Aligned.tif"
          );

          setTreeCoverData(treeCover);
          setTreeCoverError("");

          console.log("ESA WorldCover tree-cover raster loaded:", treeCover);
        } catch (treeError) {
          console.error("Tree-cover loading error:", treeError);
          setTreeCoverError(
            "Tree-cover raster could not be loaded. Check its filename in public/data."
          );
        }
      } catch (err) {
        console.error("Terrain loading error:", err);

        setError(
          "Unable to load terrain datasets or district boundary. Check the files in public/data."
        );
      } finally {
        setLoading(false);
      }
    }

    fetchTerrainData();
  }, []);

  const treeCoverStats = useMemo(
    () => calculateTreeCoverStats(treeCoverData),
    [treeCoverData]
  );

  const currentMode = VIEW_MODES.find(
    (item) => item.id === mode
  );

  function zoomIn() {
    if (controlsRef.current) {
      controlsRef.current.dollyIn(1.3);
      controlsRef.current.update();
    }
  }

  function zoomOut() {
    if (controlsRef.current) {
      controlsRef.current.dollyOut(1.3);
      controlsRef.current.update();
    }
  }

  function resetCamera() {
    if (controlsRef.current) {
      controlsRef.current.object.position.set(9, 8, 11);
      controlsRef.current.target.set(0, 0, 0);
      controlsRef.current.update();
    }
  }

  function resetTerrain() {
    setMode("elevation");
    setExaggeration(1);
    setWireframe(false);
    setTreeCoverVisible(true);
    resetCamera();
  }

  return (
    <div className="terrain-page">
      <div className="terrain-heading">
        <div>
          <span className="terrain-eyebrow">
            ECOSPECTIVE / DIGITAL TWIN
          </span>

          <h1>Wayanad Holographic Terrain</h1>

          <p>
            Explore a transparent 3D representation of Wayanad
            using elevation, terrain analysis and land-cover data.
          </p>
        </div>

        <div className="terrain-location">
          <Mountain size={16} />
          &nbsp; Wayanad, Kerala
        </div>
      </div>

      <div className="terrain-mode-selector">
        {VIEW_MODES.map((item) => {
          const Icon = item.icon;

          return (
            <button
              key={item.id}
              className={`terrain-mode-tab ${
                mode === item.id ? "active" : ""
              }`}
              onClick={() => setMode(item.id)}
            >
              <Icon size={17} />
              <span>{item.name}</span>
            </button>
          );
        })}
      </div>

      <div className="terrain-workspace">
        <div className="terrain-viewer">
          <div className="terrain-viewer-header">
            <div>
              <span>HOLOGRAPHIC 3D DIGITAL TWIN</span>
              <strong>{currentMode.name}</strong>
            </div>

            <span className="terrain-live-label">
              {loading
                ? "LOADING DATA"
                : error
                ? "DATA ERROR"
                : treeCoverError
                ? "TERRAIN CONNECTED"
                : "GIS DATA CONNECTED"}
            </span>
          </div>

          <div className="terrain-canvas">
            {loading && (
              <div className="terrain-loading">
                Loading Wayanad GIS datasets...
              </div>
            )}

            {error && (
              <div className="terrain-loading">{error}</div>
            )}

            {!loading && !error && demData && boundaryData && (
              <>
                <Canvas
                  camera={{
                    position: [9, 8, 11],
                    fov: 45,
                    near: 0.1,
                    far: 1000
                  }}
                  dpr={[1, 2]}
                >
                  <color attach="background" args={["#071d29"]} />

                  <TerrainScene
                    demData={demData}
                    slopeData={slopeData}
                    aspectData={aspectData}
                    treeCoverData={treeCoverData}
                    boundaryData={boundaryData}
                    exaggeration={exaggeration}
                    mode={mode}
                    wireframe={wireframe}
                    treeCoverVisible={treeCoverVisible}
                    controlsRef={controlsRef}
                  />
                </Canvas>

                <div className="terrain-hologram-label">
                  <span className="hologram-status-dot" />
                  WAYANAD DISTRICT TERRAIN
                </div>

                <div className="terrain-zoom-controls">
                  <button
                    type="button"
                    onClick={zoomIn}
                    title="Zoom in"
                    aria-label="Zoom in"
                  >
                    <ZoomIn size={20} />
                  </button>

                  <button
                    type="button"
                    onClick={zoomOut}
                    title="Zoom out"
                    aria-label="Zoom out"
                  >
                    <ZoomOut size={20} />
                  </button>

                  <button
                    type="button"
                    onClick={resetCamera}
                    title="Reset camera"
                    aria-label="Reset camera"
                  >
                    <RotateCcw size={18} />
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="terrain-hint">
            Drag to rotate · Scroll to zoom · Right-click to pan
          </div>
        </div>

        <div className="terrain-controls">
          <h3>
            <Layers size={17} /> Visualization Controls
          </h3>

          <div className="terrain-control-group">
            <label>
              <span>Vertical exaggeration</span>
              <strong>{exaggeration.toFixed(1)}x</strong>
            </label>

            <input
              type="range"
              min="0.5"
              max="2.5"
              step="0.1"
              value={exaggeration}
              onChange={(event) =>
                setExaggeration(Number(event.target.value))
              }
            />
          </div>

          <div className="terrain-control-group">
            <label>Display mode</label>

            <div className="terrain-legend">
              {mode === "elevation" && (
                <>
                  <p><i style={{ background: "#b6f5ed" }} /> Higher terrain</p>
                  <p><i style={{ background: "#59d9c1" }} /> Mid elevation</p>
                  <p><i style={{ background: "#176b70" }} /> Lower terrain</p>
                </>
              )}

              {mode === "slope" && (
                <>
                  <p><i style={{ background: "#56d6a0" }} /> Gentle: below 15°</p>
                  <p><i style={{ background: "#e5c76c" }} /> Moderate: 15°–30°</p>
                  <p><i style={{ background: "#ff647c" }} /> Steep: above 30°</p>
                </>
              )}

              {mode === "aspect" && (
                <>
                  <p><i style={{ background: "#f3ad69" }} /> North-facing</p>
                  <p><i style={{ background: "#61d9f0" }} /> East-facing</p>
                  <p><i style={{ background: "#e58bba" }} /> South-facing</p>
                  <p><i style={{ background: "#8fe29b" }} /> West-facing</p>
                </>
              )}

              {mode === "vegetation" && (
                <p>
                  Green areas represent ESA WorldCover 2021 tree-cover
                  class 10.
                </p>
              )}

              {mode === "water" && (
                <p>
                  Verified water and hazard data is not connected yet.
                </p>
              )}
            </div>
          </div>

          <label className="terrain-wireframe">
            <input
              type="checkbox"
              checked={wireframe}
              onChange={(event) =>
                setWireframe(event.target.checked)
              }
            />
            Wireframe mode
          </label>

          <label className="terrain-wireframe">
            <input
              type="checkbox"
              checked={treeCoverVisible}
              onChange={(event) =>
                setTreeCoverVisible(event.target.checked)
              }
              disabled={!treeCoverData}
            />
            Show floating tree-cover layer
          </label>

          {treeCoverError && (
            <p style={{ color: "#ffb47c", fontSize: "12px" }}>
              {treeCoverError}
            </p>
          )}

          <button
            className="terrain-mode-button"
            style={{ marginTop: "20px" }}
            onClick={resetTerrain}
          >
            <RotateCcw size={15} />
            &nbsp; Reset visualization
          </button>
        </div>
      </div>

      {/* TREE-COVER BASELINE ANALYSIS */}
      <div className="tree-impact-section">
        <div className="tree-impact-heading">
          <div>
            <span className="terrain-eyebrow">
              ENVIRONMENTAL BASELINE
            </span>
            <h2>
              <Leaf size={22} />
              Tree-Cover Analysis
            </h2>
            <p>
              Estimated tree-cover area calculated from the loaded
              binary ESA WorldCover raster.
            </p>
          </div>

          <span className="tree-impact-status">
            {treeCoverStats ? "RASTER ANALYSED" : "WAITING FOR DATA"}
          </span>
        </div>

        {treeCoverStats ? (
          <div className="tree-impact-grid">
            <div className="tree-impact-card">
              <span>
                <Trees size={16} /> TREE-COVER AREA
              </span>
              <strong>
                {treeCoverStats.treeAreaHectares.toLocaleString(
                  "en-IN",
                  { maximumFractionDigits: 2 }
                )}
              </strong>
              <small>Estimated hectares</small>
            </div>

            <div className="tree-impact-card">
              <span>
                <Activity size={16} /> TREE-COVER PIXELS
              </span>
              <strong>
                {treeCoverStats.treePixels.toLocaleString("en-IN")}
              </strong>
              <small>Pixels classified as tree cover</small>
            </div>

            <div className="tree-impact-card">
              <span>
                <Layers size={16} /> TREE-COVER SHARE
              </span>
              <strong>
                {treeCoverStats.percentage.toFixed(2)}%
              </strong>
              <small>Of valid raster pixels</small>
            </div>
          </div>
        ) : (
          <p className="tree-impact-waiting">
            {treeCoverError
              ? "Tree-cover statistics are unavailable because the raster could not be loaded."
              : "Loading tree-cover raster statistics..."}
          </p>
        )}

        <div className="tree-impact-note">
          <Info size={17} />
          <span>
            This is a district-wide baseline estimate, not the area
            affected by a proposed project. It assumes the raster
            contains 1 for tree cover and 0 for non-tree-cover pixels.
            The area calculation uses approximate geographic pixel
            dimensions. We will calculate project-specific impact
            after connecting the proposed development boundary.
          </span>
        </div>
      </div>

      <div className="terrain-info-grid">
        <div className="terrain-info-card">
          <span>REGION</span>
          <strong>Wayanad</strong>
        </div>

        <div className="terrain-info-card">
          <span>DATA SOURCE</span>
          <strong>Copernicus DEM</strong>
        </div>

        <div className="terrain-info-card">
          <span>CONNECTED GIS LAYERS</span>
          <strong>Elevation · Slope · Aspect · Tree Cover</strong>
        </div>
      </div>

      <div className="terrain-disclaimer">
        <Info size={17} />

        <span>
          The terrain uses the downloaded Copernicus elevation raster
          and GADM administrative boundary. The floating green layer
          represents ESA WorldCover 2021 tree-cover class 10; tree
          cover is not necessarily the same as legally designated
          forest. The floating layer is intentionally displayed above
          the terrain for visualization and is not at actual canopy
          height. Water and hazard datasets have not yet been connected.
          Verify dataset dates, resolution and boundaries before
          official use.
        </span>
      </div>
    </div>
  );
}

export default TerrainExplorer;
