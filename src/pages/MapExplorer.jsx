
import React, { useEffect, useState } from "react";

import {
  MapContainer,
  TileLayer,
  Polygon,
  CircleMarker,
  Popup,
  useMap,
  useMapEvents
} from "react-leaflet";

import {
  Map as MapIcon,
  Satellite,
  Mountain,
  Leaf,
  Undo2,
  Trash2,
  Layers,
  MapPin,
  Search,
  X,
  AlertTriangle,
  Pencil,
  Check,
  Save
} from "lucide-react";

import "./MapExplorer.css";
import { createProject, listProjects } from "../services/api";

const WAYANAD_CENTER = [11.6854, 76.132];

const STORAGE_KEY = "ecospectiveDevelopmentBoundary";

const MAP_LAYERS = {
  street: {
    name: "Street",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors"
  },
  satellite: {
    name: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri"
  },
  terrain: {
    name: "Terrain",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    attribution: "Map data: &copy; OpenStreetMap contributors"
  }
};

// These are illustrative sample shapes, not verified environmental datasets.
const ENVIRONMENT_LAYERS = {
  vegetation: {
    name: "Vegetation",
    color: "#2e9d62",
    positions: [
      [
        [11.694, 76.112],
        [11.700, 76.122],
        [11.692, 76.132],
        [11.684, 76.125]
      ],
      [
        [11.674, 76.137],
        [11.680, 76.146],
        [11.670, 76.153],
        [11.665, 76.143]
      ]
    ]
  },
  water: {
    name: "Water bodies",
    color: "#369de0",
    positions: [
      [
        [11.705, 76.130],
        [11.708, 76.134],
        [11.704, 76.140],
        [11.701, 76.136]
      ]
    ]
  },
  slope: {
    name: "Slope",
    color: "#e6a23c",
    positions: [
      [
        [11.686, 76.105],
        [11.694, 76.111],
        [11.689, 76.120],
        [11.680, 76.116]
      ],
      [
        [11.662, 76.126],
        [11.670, 76.132],
        [11.666, 76.140],
        [11.658, 76.136]
      ]
    ]
  },
  hazard: {
    name: "Hazard zones",
    color: "#df5a54",
    positions: [
      [
        [11.700, 76.148],
        [11.706, 76.155],
        [11.699, 76.162],
        [11.693, 76.155]
      ]
    ]
  }
};

// Calculate approximate polygon area using a local projection.
function calculateArea(points) {
  if (!points || points.length < 3) {
    return 0;
  }

  const earthRadius = 6378137;
  const referenceLatitude =
    (points.reduce((sum, point) => sum + point[0], 0) /
      points.length) *
    (Math.PI / 180);

  const projectedPoints = points.map(([latitude, longitude]) => {
    const lat = (latitude * Math.PI) / 180;
    const lon = (longitude * Math.PI) / 180;

    return {
      x: earthRadius * lon * Math.cos(referenceLatitude),
      y: earthRadius * lat
    };
  });

  let area = 0;

  for (let i = 0; i < projectedPoints.length; i++) {
    const current = projectedPoints[i];
    const next = projectedPoints[(i + 1) % projectedPoints.length];

    area += current.x * next.y - next.x * current.y;
  }

  return Math.abs(area / 2);
}

function MapClickHandler({ addPoint, drawing }) {
  useMapEvents({
    click(event) {
      if (drawing) {
        addPoint([event.latlng.lat, event.latlng.lng]);
      }
    }
  });

  return null;
}

function MapController({ selectedPlace }) {
  const map = useMap();

  useEffect(() => {
    if (selectedPlace) {
      map.flyTo(
        [selectedPlace.lat, selectedPlace.lon],
        14,
        { duration: 1.5 }
      );
    }
  }, [selectedPlace, map]);

  return null;
}

export default function MapExplorer() {
  const [activeLayer, setActiveLayer] = useState("street");

  const [points, setPoints] = useState([]);
  const [drawing, setDrawing] = useState(false);
  const [boundaryFinished, setBoundaryFinished] = useState(false);

  const [visibleLayers, setVisibleLayers] = useState({
    vegetation: false,
    water: false,
    slope: false,
    hazard: false
  });

  const [showBoundary, setShowBoundary] = useState(true);

  const [searchText, setSearchText] = useState("");
  const [selectedPlace, setSelectedPlace] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [projectName, setProjectName] = useState("Wayanad Development Project");
  const [savedProjects, setSavedProjects] = useState([]);
  const [savingProject, setSavingProject] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState("");

  const selectedLayer = MAP_LAYERS[activeLayer];

  // Load projects stored in PostgreSQL/PostGIS when this page opens.
  useEffect(() => {
    async function loadSavedProjects() {
      setLoadingProjects(true);
      try {
        const projects = await listProjects();
        setSavedProjects(projects);
      } catch (error) {
        setSearchError(error.message);
      } finally {
        setLoadingProjects(false);
      }
    }

    loadSavedProjects();
  }, []);

  // Restore the previously saved local boundary as a fallback for older work.
  useEffect(() => {
    try {
      const savedBoundary = localStorage.getItem(STORAGE_KEY);

      if (savedBoundary) {
        const parsedBoundary = JSON.parse(savedBoundary);

        if (
          parsedBoundary.points &&
          parsedBoundary.points.length >= 3
        ) {
          setPoints(parsedBoundary.points);
          setBoundaryFinished(true);
          setDrawing(false);
        }
      }
    } catch (error) {
      console.error("Unable to restore saved boundary:", error);
    }
  }, []);

  const areaSquareMeters = calculateArea(points);
  const areaHectares = areaSquareMeters / 10000;
  const areaSquareKm = areaSquareMeters / 1000000;

  function addPoint(point) {
    if (!drawing) return;

    setPoints((previous) => [...previous, point]);
    setBoundaryFinished(false);
  }

  function undoPoint() {
    setPoints((previous) => previous.slice(0, -1));
    setBoundaryFinished(false);
  }

  function clearPoints() {
    setPoints([]);
    setDrawing(false);
    setBoundaryFinished(false);

    localStorage.removeItem(STORAGE_KEY);
  }

  function startDrawing() {
    setPoints([]);
    setBoundaryFinished(false);
    setDrawing(true);
  }

  async function finishBoundary() {
    if (points.length < 3) {
      setSearchError("Add at least 3 boundary points before finishing.");
      return;
    }

    if (!projectName.trim()) {
      setSearchError("Enter a project name before saving.");
      return;
    }

    // GeoJSON uses [longitude, latitude], while Leaflet points are [latitude, longitude].
    const closedRing = points.map(([latitude, longitude]) => [longitude, latitude]);
    const firstPoint = closedRing[0];
    const lastPoint = closedRing[closedRing.length - 1];
    if (firstPoint[0] !== lastPoint[0] || firstPoint[1] !== lastPoint[1]) {
      closedRing.push(firstPoint);
    }

    const projectPayload = {
      name: projectName.trim(),
      description: "Development boundary created in ECOSPECTIVE Map Explorer.",
      region: "Wayanad",
      boundary: {
        type: "Polygon",
        coordinates: [closedRing]
      }
    };

    setSavingProject(true);
    setSearchError("");

    try {
      const savedProject = await createProject(projectPayload);
      setSavedProjects((previous) => [savedProject, ...previous]);
      setSelectedProjectId(String(savedProject.id));

      const boundaryData = {
        points,
        areaSquareMeters,
        areaHectares,
        areaSquareKm,
        createdAt: new Date().toISOString(),
        region: "Wayanad, Kerala, India",
        projectId: savedProject.id
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(boundaryData));

      setBoundaryFinished(true);
      setDrawing(false);
    } catch (error) {
      setSearchError("Project was not saved to the database. " + error.message);
    } finally {
      setSavingProject(false);
    }
  }

  function loadSelectedProject(projectId) {
    setSelectedProjectId(projectId);
    const project = savedProjects.find((item) => String(item.id) === projectId);
    if (!project || !project.boundary) return;

    const geometry = project.boundary;
    const ring = geometry.type === "Polygon"
      ? geometry.coordinates[0]
      : geometry.coordinates[0][0];

    // Remove GeoJSON closing coordinate; Leaflet closes the polygon visually.
    const openRing = ring.slice(0, -1);
    const restoredPoints = openRing.map(([longitude, latitude]) => [latitude, longitude]);
    setPoints(restoredPoints);
    setBoundaryFinished(true);
    setDrawing(false);
    setSearchError("");
  }

  function toggleLayer(layerName) {
    setVisibleLayers((previous) => ({
      ...previous,
      [layerName]: !previous[layerName]
    }));
  }

  async function searchLocation(event) {
    event.preventDefault();

    const query = searchText.trim();

    if (!query) {
      setSearchError("Please enter a place name.");
      return;
    }

    setSearching(true);
    setSearchError("");
    setSelectedPlace(null);

    try {
      const url =
        "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" +
        encodeURIComponent(query);

      const response = await fetch(url, {
        headers: { Accept: "application/json" }
      });

      if (!response.ok) {
        throw new Error(
          "The location service is temporarily unavailable. Please try again."
        );
      }

      const results = await response.json();

      if (!results || results.length === 0) {
        setSearchError(
          "Location not found. Try a more specific place name."
        );
        return;
      }

      const place = results[0];

      setSelectedPlace({
        lat: Number(place.lat),
        lon: Number(place.lon),
        name: place.display_name
      });
    } catch (error) {
      setSearchError(
        error.message || "Unable to search right now. Please try again."
      );
    } finally {
      setSearching(false);
    }
  }

  function clearSearch() {
    setSearchText("");
    setSelectedPlace(null);
    setSearchError("");
  }

  return (
    <div className="map-explorer-page">
      <div className="map-page-heading">
        <div>
          <span className="eyebrow">
            ECOSPECTIVE / RESEARCH TOOLS
          </span>

          <h1>Map Explorer</h1>

          <p>
            Search any location, explore environmental features, and draw a
            hypothetical development boundary.
          </p>
        </div>

        <div className="location-tag">
          <MapPin size={16} />
          {selectedPlace ? "Selected Location" : "Wayanad, Kerala"}
        </div>
      </div>

      <div className="map-workspace">
        <aside className="map-tools-panel">
          <div className="panel-heading">
            <Layers size={19} />
            <h3>Map Layers</h3>
          </div>

          <p className="panel-description">
            Select a base map for your research.
          </p>

          <div className="base-layer-options">
            <button
              type="button"
              className={
                activeLayer === "street"
                  ? "layer-button selected"
                  : "layer-button"
              }
              onClick={() => setActiveLayer("street")}
            >
              <MapIcon size={17} />
              Street Map
            </button>

            <button
              type="button"
              className={
                activeLayer === "satellite"
                  ? "layer-button selected"
                  : "layer-button"
              }
              onClick={() => setActiveLayer("satellite")}
            >
              <Satellite size={17} />
              Satellite
            </button>

            <button
              type="button"
              className={
                activeLayer === "terrain"
                  ? "layer-button selected"
                  : "layer-button"
              }
              onClick={() => setActiveLayer("terrain")}
            >
              <Mountain size={17} />
              Terrain
            </button>
          </div>

          <div className="panel-divider" />

          <div className="panel-heading">
            <Leaf size={19} />
            <h3>Environmental Layers</h3>
          </div>

          <p className="panel-description">
            Toggle illustrative sample features on the map.
          </p>

          <div className="environment-layer-list">
            {Object.entries(ENVIRONMENT_LAYERS).map(([key, layer]) => (
              <label className="environment-layer-option" key={key}>
                <span
                  className="layer-color"
                  style={{ backgroundColor: layer.color }}
                />

                <span className="layer-option-name">
                  {layer.name}
                </span>

                <input
                  type="checkbox"
                  checked={visibleLayers[key]}
                  onChange={() => toggleLayer(key)}
                />
              </label>
            ))}
          </div>

          <div className="panel-divider" />

          <div className="panel-heading">
            <MapPin size={19} />
            <h3>Development Boundary</h3>
          </div>

          <p className="panel-description">
            Start drawing, then click on the map to add boundary points.
          </p>

          <label className="panel-description" htmlFor="ecospective-project-name">Project name</label>
          <input
            id="ecospective-project-name"
            className="map-project-name-input"
            type="text"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            maxLength={150}
            placeholder="Enter project name"
          />

          <label className="panel-description" htmlFor="ecospective-saved-projects">Saved database projects</label>
          <select
            id="ecospective-saved-projects"
            className="map-project-name-input"
            value={selectedProjectId}
            onChange={(event) => loadSelectedProject(event.target.value)}
            disabled={loadingProjects || savedProjects.length === 0}
          >
            <option value="">{loadingProjects ? "Loading projects..." : savedProjects.length === 0 ? "No saved projects yet" : "Select a saved project"}</option>
            {savedProjects.map((project) => (
              <option key={project.id} value={String(project.id)}>{project.name}</option>
            ))}
          </select>

          <div className="boundary-count">
            <span>Points added</span>
            <strong>{points.length}</strong>
          </div>

          <div className="boundary-actions">
            <button
              type="button"
              className="secondary-map-button"
              onClick={startDrawing}
            >
              <Pencil size={15} />
              {drawing ? "Restart" : "Draw Boundary"}
            </button>

            <button
              type="button"
              className="secondary-map-button"
              onClick={undoPoint}
              disabled={points.length === 0}
            >
              <Undo2 size={15} />
              Undo
            </button>

            <button
              type="button"
              className="secondary-map-button"
              onClick={clearPoints}
              disabled={points.length === 0}
            >
              <Trash2 size={15} />
              Clear
            </button>
          </div>

          <button
            type="button"
            className="secondary-map-button"
            onClick={finishBoundary}
            disabled={points.length < 3 || !drawing || savingProject}
            style={{
              width: "100%",
              justifyContent: "center",
              marginTop: "10px",
              background: boundaryFinished ? "#1d4937" : "#245d45",
              color: "#ffffff",
              border: "1px solid #367b5d"
            }}
          >
            {savingProject ? <Save size={16} /> : boundaryFinished ? <Check size={16} /> : <Save size={16} />}
            {savingProject ? "Saving to database..." : boundaryFinished ? "Boundary Saved" : "Save Project to Database"}
          </button>

          <label className="boundary-toggle">
            <input
              type="checkbox"
              checked={showBoundary}
              onChange={() =>
                setShowBoundary((previous) => !previous)
              }
            />
            Show boundary
          </label>

          <div className="boundary-status">
            {!boundaryFinished && drawing
              ? "Drawing is active. Click on the map to add points."
              : points.length < 3
                ? "Start drawing and add at least 3 points."
                : boundaryFinished
                  ? "Boundary saved successfully."
                  : "Boundary is ready. Finish and save it."}
          </div>

          {points.length >= 3 && (
            <div className="boundary-area">
              <div>
                <span className="info-label">APPROXIMATE AREA</span>
                <strong>{areaHectares.toFixed(2)} ha</strong>
              </div>

              <div>
                <span className="info-label">SQUARE KILOMETRES</span>
                <strong>{areaSquareKm.toFixed(4)} km²</strong>
              </div>
            </div>
          )}
        </aside>

        <section className="map-main-area">
          <div className="map-topbar">
            <div>
              <span className="map-topbar-label">CURRENT VIEW</span>
              <strong>{selectedLayer.name} Map</strong>
            </div>

            <span className="map-coordinate-label">
              Wayanad Research Area
            </span>
          </div>

          <form
            className="map-search-bar"
            onSubmit={searchLocation}
          >
            <Search size={20} className="search-icon" />

            <input
              type="text"
              placeholder="Search any place... e.g. Wayanad, Meppadi, Delhi"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              aria-label="Search for a location"
            />

            {searchText && (
              <button
                type="button"
                className="clear-search-button"
                onClick={clearSearch}
                aria-label="Clear search"
              >
                <X size={18} />
              </button>
            )}

            <button
              type="submit"
              className="search-submit-button"
              disabled={searching}
            >
              {searching ? "Searching..." : "Search"}
            </button>
          </form>

          {searchError && (
            <div className="search-error" role="alert">
              {searchError}
            </div>
          )}

          {selectedPlace && (
            <div className="search-result-info">
              <MapPin size={16} />
              <span>{selectedPlace.name}</span>
            </div>
          )}

          <div className="leaflet-map-wrapper">
            <MapContainer
              center={WAYANAD_CENTER}
              zoom={12}
              scrollWheelZoom={true}
              className="research-map"
            >
              <TileLayer
                attribution={selectedLayer.attribution}
                url={selectedLayer.url}
              />

              <MapClickHandler
                addPoint={addPoint}
                drawing={drawing}
              />

              <MapController selectedPlace={selectedPlace} />

              {selectedPlace && (
                <CircleMarker
                  center={[
                    selectedPlace.lat,
                    selectedPlace.lon
                  ]}
                  radius={10}
                  pathOptions={{
                    color: "#ffffff",
                    fillColor: "#e64c4c",
                    fillOpacity: 1,
                    weight: 3
                  }}
                >
                  <Popup>
                    <strong>Selected Location</strong>
                    <br />
                    {selectedPlace.name}
                  </Popup>
                </CircleMarker>
              )}

              {Object.entries(ENVIRONMENT_LAYERS).map(([key, layer]) =>
                visibleLayers[key]
                  ? layer.positions.map((polygon, index) => (
                      <Polygon
                        key={key + index}
                        positions={polygon}
                        pathOptions={{
                          color: layer.color,
                          fillColor: layer.color,
                          fillOpacity: 0.35,
                          weight: 2
                        }}
                      >
                        <Popup>
                          <strong>{layer.name}</strong>
                          <br />
                          Illustrative sample overlay only.
                        </Popup>
                      </Polygon>
                    ))
                  : null
              )}

              {showBoundary && points.length >= 3 && (
                <Polygon
                  positions={points}
                  pathOptions={{
                    color: "#f4c95d",
                    fillColor: "#f4c95d",
                    fillOpacity: 0.2,
                    weight: 3
                  }}
                />
              )}

              {points.map((point, index) => (
                <CircleMarker
                  key={index}
                  center={point}
                  radius={6}
                  pathOptions={{
                    color: "#ffffff",
                    fillColor: "#f4c95d",
                    fillOpacity: 1,
                    weight: 2
                  }}
                >
                  <Popup>
                    Boundary Point {index + 1}
                    <br />
                    Latitude: {point[0].toFixed(5)}
                    <br />
                    Longitude: {point[1].toFixed(5)}
                  </Popup>
                </CircleMarker>
              ))}
            </MapContainer>

            <div className="map-instruction">
              <MapPin size={15} />
              {drawing
                ? "Click on the map to add boundary points"
                : "Select Draw Boundary to start adding points"}
            </div>
          </div>

          <div className="map-bottom-info">
            <div>
              <span className="info-label">BOUNDARY STATUS</span>
              <strong>
                {boundaryFinished
                  ? "Saved"
                  : drawing
                    ? "Drawing"
                    : "Not completed"}
              </strong>
            </div>

            <div>
              <span className="info-label">POINTS</span>
              <strong>{points.length}</strong>
            </div>

            <div>
              <span className="info-label">AREA</span>
              <strong>
                {points.length >= 3
                  ? `${areaHectares.toFixed(2)} ha`
                  : "Not available"}
              </strong>
            </div>

            <div>
              <span className="info-label">ACTIVE OVERLAYS</span>
              <strong>
                {Object.values(visibleLayers).filter(Boolean).length}
              </strong>
            </div>
          </div>
        </section>
      </div>

      <div className="map-disclaimer">
        <AlertTriangle size={17} />

        <p>
          Search results are provided by OpenStreetMap Nominatim.
          Environmental overlays are illustrative sample shapes, not
          verified measurements. Boundary area is an approximation
          calculated from the points you draw.
        </p>
      </div>
    </div>
  );
}
