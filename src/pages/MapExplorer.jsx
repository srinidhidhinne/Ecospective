
import React, { useEffect, useState } from "react";
import parseGeoraster from "georaster";
import GeoRasterLayer from "georaster-layer-for-leaflet";

import {
  MapContainer,
  TileLayer,
  GeoJSON,
  Polygon,
  Polyline,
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
  Save,
  Route,
  Activity
} from "lucide-react";

import "./MapExplorer.css";

import {
  createProject,
  listProjects,
  analyzeRoute,
  getSavedRoutes
} from "../services/api";

const WAYANAD_CENTER = [11.6854, 76.132];
const STORAGE_KEY = "ecospectiveDevelopmentBoundary";

const WAYANAD_VIEWBOX = "75.70,11.98,76.55,11.40";

const WAYANAD_MAP_BOUNDS = [
  [11.40, 75.70],
  [11.98, 76.55]
];

const ROUTE_COLORS = [
  "#e56b3f",
  "#45a6d9",
  "#bd83dc",
  "#e2c04d",
  "#54b88b"
];

const MAP_LAYERS = {
  street: {
    name: "Street",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19
  },
  satellite: {
    name: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxNativeZoom: 19
  },
  terrain: {
    name: "Terrain",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    attribution: "Map data: &copy; OpenStreetMap contributors",
    maxNativeZoom: 17
  }
};

// Illustrative sample shapes, not verified environmental datasets.
const ENVIRONMENT_LAYERS = {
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

function isPointInsideStudyEnvelope(point) {
  return (
    Array.isArray(point) &&
    point.length >= 2 &&
    Number.isFinite(Number(point[0])) &&
    Number.isFinite(Number(point[1])) &&
    Number(point[0]) >= WAYANAD_MAP_BOUNDS[0][0] &&
    Number(point[0]) <= WAYANAD_MAP_BOUNDS[1][0] &&
    Number(point[1]) >= WAYANAD_MAP_BOUNDS[0][1] &&
    Number(point[1]) <= WAYANAD_MAP_BOUNDS[1][1]
  );
}

function orientation(a, b, c) {
  return (
    (b[1] - a[1]) * (c[0] - b[0]) -
    (b[0] - a[0]) * (c[1] - b[1])
  );
}

function segmentsIntersect(a, b, c, d) {
  const epsilon = 1e-10;

  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);

  return (
    ((o1 > epsilon && o2 < -epsilon) ||
      (o1 < -epsilon && o2 > epsilon)) &&
    ((o3 > epsilon && o4 < -epsilon) ||
      (o3 < -epsilon && o4 > epsilon))
  );
}

function calculateArea(points) {
  if (!points || points.length < 3) {
    return 0;
  }

  const earthRadius = 6378137;

  let latitudeTotal = 0;

  for (let i = 0; i < points.length; i++) {
    latitudeTotal += points[i][0];
  }

  const referenceLatitude =
    (latitudeTotal / points.length) * (Math.PI / 180);

  const projectedPoints = points.map(function (point) {
    const latitude = point[0];
    const longitude = point[1];

    return {
      x:
        earthRadius *
        (longitude * Math.PI / 180) *
        Math.cos(referenceLatitude),
      y: earthRadius * (latitude * Math.PI / 180)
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

function validateBoundary(points) {
  if (!Array.isArray(points) || points.length < 3) {
    return "Add at least 3 boundary points before saving.";
  }

  if (!points.every(isPointInsideStudyEnvelope)) {
    return "Every boundary point must remain inside the Wayanad map area.";
  }

  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    const current = points[i];

    if (
      Math.abs(current[0] - next[0]) < 1e-10 &&
      Math.abs(current[1] - next[1]) < 1e-10
    ) {
      return "Two consecutive boundary points are identical. Remove the duplicate point.";
    }
  }

  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];

    for (let j = i + 1; j < points.length; j++) {
      const c = points[j];
      const d = points[(j + 1) % points.length];

      const adjacent =
        i === j ||
        (i + 1) % points.length === j ||
        i === (j + 1) % points.length;

      if (!adjacent && segmentsIntersect(a, b, c, d)) {
        return "The boundary crosses itself. Adjust the points to form a non-intersecting polygon.";
      }
    }
  }

  if (calculateArea(points) < 1) {
    return "The boundary area is too small or invalid. Add points farther apart.";
  }

  return "";
}

function getNextRouteName(routeNames) {
  const usedNumbers = new Set();

  routeNames.forEach(function (name) {
    const match = String(name || "").match(/^Route\s+(\d+)$/i);

    if (match) {
      usedNumbers.add(Number(match[1]));
    }
  });

  let number = 1;

  while (usedNumbers.has(number)) {
    number += 1;
  }

  return `Route ${number}`;
}

function MapClickHandler({
  addPoint,
  drawing,
  addRoutePoint,
  routeDrawing,
  setPointerCoordinates
}) {
  useMapEvents({
    click(event) {
      if (routeDrawing) {
        addRoutePoint([
          event.latlng.lat,
          event.latlng.lng
        ]);
      } else if (drawing) {
        addPoint([
          event.latlng.lat,
          event.latlng.lng
        ]);
      }
    },

    mousemove(event) {
      setPointerCoordinates({
        lat: event.latlng.lat,
        lon: event.latlng.lng
      });
    },

    mouseout() {
      setPointerCoordinates(null);
    }
  });

  return null;
}

function MapController({ selectedPlace }) {
  const map = useMap();

  useEffect(
    function () {
      if (selectedPlace) {
        map.flyTo(
          [selectedPlace.lat, selectedPlace.lon],
          16,
          { duration: 1.5 }
        );
      }
    },
    [selectedPlace, map]
  );

  return null;
}

function TreeCoverRasterOverlay({ georaster }) {
  const map = useMap();

  useEffect(
    function () {
      if (!georaster) {
        return undefined;
      }

      const rasterLayer = new GeoRasterLayer({
        georaster: georaster,
        opacity: 0.72,
        resolution: 256,
        pixelValuesToColorFn: function (pixelValues) {
          const value = pixelValues && pixelValues[0];

          if (value === 1) {
            return "rgba(36, 150, 82, 0.82)";
          }

          return null;
        }
      });

      rasterLayer.addTo(map);

      return function () {
        if (map.hasLayer(rasterLayer)) {
          map.removeLayer(rasterLayer);
        }
      };
    },
    [georaster, map]
  );

  return null;
}

function SlopeRasterOverlay({ georaster }) {
  const map = useMap();

  useEffect(
    function () {
      if (!georaster) {
        return undefined;
      }

      const rasterLayer = new GeoRasterLayer({
        georaster: georaster,
        opacity: 0.62,
        resolution: 256,
        pixelValuesToColorFn: function (pixelValues) {
          const value = Number(pixelValues && pixelValues[0]);

          if (!Number.isFinite(value) || value < 0 || value > 90) {
            return null;
          }

          if (value >= 30) return "rgba(174, 35, 35, 0.82)";
          if (value >= 15) return "rgba(235, 115, 45, 0.78)";
          if (value >= 8) return "rgba(244, 190, 65, 0.72)";
          if (value >= 3) return "rgba(245, 225, 125, 0.62)";

          return "rgba(105, 180, 125, 0.42)";
        }
      });

      rasterLayer.addTo(map);

      return function () {
        if (map.hasLayer(rasterLayer)) {
          map.removeLayer(rasterLayer);
        }
      };
    },
    [georaster, map]
  );

  return null;
}

function formatDistance(distance) {
  if (distance === null || distance === undefined) {
    return "Unavailable";
  }

  const value = Number(distance);

  if (!Number.isFinite(value)) {
    return "Unavailable";
  }

  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)} km`;
  }

  return `${value.toFixed(2)} m`;
}

function formatPercentage(value) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  return `${number.toFixed(2)}%`;
}

function formatCount(value) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  return Math.round(number).toLocaleString();
}

function EnvironmentalMetric({ label, value, description }) {
  return (
    <div className="route-metric">
      <span className="route-metric-label">{label}</span>
      <strong>{value}</strong>

      {description && (
        <span className="route-metric-description">
          {description}
        </span>
      )}
    </div>
  );
}

function RouteResultCard({ route, index }) {
  const result = route.result || {};
  const treeCover = result.tree_cover || {};
  const steepSlope = result.steep_slope || {};
  const water = result.water || {};

  return (
    <div className="route-result-card">
      <div className="route-result-heading">
        <div>
          <span className="route-result-number">
            ALTERNATIVE {index + 1}
          </span>

          <h4>{route.name}</h4>
        </div>

        <span className="route-result-length">
          {formatDistance(result.route_length_metres)}
        </span>
      </div>

      <div className="route-result-metrics">
        <EnvironmentalMetric
          label="Tree cover exposure"
          value={formatPercentage(
            treeCover.feature_overlap_percentage_of_total_route
          )}
          description={formatDistance(
            treeCover.feature_overlap_length_metres
          )}
        />

        <EnvironmentalMetric
          label="Steep slope exposure"
          value={formatPercentage(
            steepSlope.feature_overlap_percentage_of_total_route
          )}
          description={formatDistance(
            steepSlope.feature_overlap_length_metres
          )}
        />

        <EnvironmentalMetric
          label="Nearest mapped river"
          value={formatDistance(
            water.nearest_river_distance_metres
          )}
          description={
            Number(water.intersecting_river_features || 0) > 0
              ? "Mapped river intersection detected"
              : "No mapped river intersection"
          }
        />
      </div>

      <div className="route-data-coverage">
        <span>Tree-cover data coverage</span>
        <strong>
          {formatPercentage(treeCover.data_coverage_percentage)}
        </strong>
      </div>

      <div className="route-data-coverage">
        <span>Slope data coverage</span>
        <strong>
          {formatPercentage(steepSlope.data_coverage_percentage)}
        </strong>
      </div>
    </div>
  );
}

/* SIDE-BY-SIDE ROUTE COMPARISON */

function RouteComparisonTable({ routes }) {
  function getRouteResult(route) {
    return route.result || {};
  }

  function getTreeCover(route) {
    return getRouteResult(route).tree_cover || {};
  }

  function getSteepSlope(route) {
    return getRouteResult(route).steep_slope || {};
  }

  function getWater(route) {
    return getRouteResult(route).water || {};
  }

  const comparisonRows = [
    {
      label: "Total route length",
      getValue: function (route) {
        return formatDistance(
          getRouteResult(route).route_length_metres
        );
      }
    },
    {
      label: "Tree-cover exposure",
      getValue: function (route) {
        return formatPercentage(
          getTreeCover(route).feature_overlap_percentage_of_total_route
        );
      }
    },
    {
      label: "Tree-cover overlap length",
      getValue: function (route) {
        return formatDistance(
          getTreeCover(route).feature_overlap_length_metres
        );
      }
    },
    {
      label: "Tree-cover data coverage",
      getValue: function (route) {
        return formatPercentage(
          getTreeCover(route).data_coverage_percentage
        );
      }
    },
    {
      label: "Steep-slope exposure",
      getValue: function (route) {
        return formatPercentage(
          getSteepSlope(route).feature_overlap_percentage_of_total_route
        );
      }
    },
    {
      label: "Steep-slope overlap length",
      getValue: function (route) {
        return formatDistance(
          getSteepSlope(route).feature_overlap_length_metres
        );
      }
    },
    {
      label: "Slope data coverage",
      getValue: function (route) {
        return formatPercentage(
          getSteepSlope(route).data_coverage_percentage
        );
      }
    },
    {
      label: "Nearest mapped river",
      getValue: function (route) {
        return formatDistance(
          getWater(route).nearest_river_distance_metres
        );
      }
    },
    {
      label: "Mapped river intersections",
      getValue: function (route) {
        return formatCount(
          getWater(route).intersecting_river_features
        );
      }
    }
  ];

  if (!routes || routes.length < 2) {
    return null;
  }

  return (
    <div className="route-comparison-wrapper">
      <div className="route-comparison-title">
        <span className="map-topbar-label">
          ALTERNATIVE ASSESSMENT
        </span>

        <h4>Side-by-Side Route Comparison</h4>

        <p>
          Compare the measured environmental indicators for each
          proposed route using the same project boundary and
          available datasets.
        </p>
      </div>

      <div className="route-comparison-table-scroll">
        <table className="route-comparison-table">
          <thead>
            <tr>
              <th scope="col">Environmental indicator</th>

              {routes.map(function (route, index) {
                return (
                  <th scope="col" key={route.id || index}>
                    <span
                      className="comparison-route-marker"
                      style={{
                        backgroundColor:
                          ROUTE_COLORS[index % ROUTE_COLORS.length]
                      }}
                    />

                    {route.name || `Route ${index + 1}`}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {comparisonRows.map(function (row) {
              return (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>

                  {routes.map(function (route, index) {
                    return (
                      <td key={route.id || index}>
                        {row.getValue(route)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="route-comparison-footnote">
        Lower exposure values may indicate less spatial overlap
        with the mapped environmental feature. Data coverage must
        also be considered when comparing routes. Unavailable
        measurements are not treated as zero. This comparison is
        a preliminary screening aid, not an engineering approval,
        environmental clearance or confirmation of route safety.
      </p>
    </div>
  );
}

function convertSavedRoute(route) {
  const geometry = route.route_geometry;

  if (
    !geometry ||
    !Array.isArray(geometry.coordinates)
  ) {
    return null;
  }

  let points = [];

  if (geometry.type === "LineString") {
    points = geometry.coordinates.map(function (coordinate) {
      return [coordinate[1], coordinate[0]];
    });
  } else if (geometry.type === "MultiLineString") {
    points = geometry.coordinates.map(function (line) {
      return line.map(function (coordinate) {
        return [coordinate[1], coordinate[0]];
      });
    });
  } else {
    return null;
  }

  const result = route.analysis_results;

  if (
    !result ||
    !result.tree_cover ||
    !result.steep_slope ||
    !result.water
  ) {
    return null;
  }

  return {
    id: route.route_id,
    name: route.route_name,
    points: points,
    result: result,
    saved: true,
    createdAt: route.created_at,
    slopeThreshold: route.slope_threshold_degrees
  };
}

export default function MapExplorer() {
  const [activeLayer, setActiveLayer] = useState("street");

  const [points, setPoints] = useState([]);
  const [drawing, setDrawing] = useState(false);
  const [boundaryFinished, setBoundaryFinished] = useState(false);

  const [routePoints, setRoutePoints] = useState([]);
  const [routeDrawing, setRouteDrawing] = useState(false);
  const [routeName, setRouteName] = useState("Route 1");
  const [slopeThreshold, setSlopeThreshold] = useState("15");

  const [analysedRoutes, setAnalysedRoutes] = useState([]);
  const [routeNameHistory, setRouteNameHistory] = useState([]);
  const [analysingRoute, setAnalysingRoute] = useState(false);
  const [loadingRoutes, setLoadingRoutes] = useState(false);

  const [riverGeoJson, setRiverGeoJson] = useState(null);
  const [riverLayerError, setRiverLayerError] = useState("");

  const [treeCoverRaster, setTreeCoverRaster] = useState(null);
  const [treeCoverLoading, setTreeCoverLoading] = useState(false);
  const [treeCoverError, setTreeCoverError] = useState("");

  const [slopeRaster, setSlopeRaster] = useState(null);
  const [slopeRasterLoading, setSlopeRasterLoading] = useState(false);
  const [slopeRasterError, setSlopeRasterError] = useState("");

  const [visibleLayers, setVisibleLayers] = useState({
    vegetation: false,
    water: false,
    slope: false,
    hazard: false
  });

  const [showBoundary, setShowBoundary] = useState(true);

  const [searchText, setSearchText] = useState("");
  const [selectedPlace, setSelectedPlace] = useState(null);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");

  const [pointerCoordinates, setPointerCoordinates] = useState(null);

  const [projectName, setProjectName] = useState(
    "Wayanad Development Project"
  );

  const [savedProjects, setSavedProjects] = useState([]);
  const [savingProject, setSavingProject] = useState(false);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState("");

  const selectedLayer = MAP_LAYERS[activeLayer];

  const areaSquareMeters = calculateArea(points);
  const areaHectares = areaSquareMeters / 10000;
  const areaSquareKm = areaSquareMeters / 1000000;

  useEffect(function () {
    let active = true;

    async function loadSavedProjects() {
      setLoadingProjects(true);

      try {
        const projects = await listProjects();

        if (active) {
          setSavedProjects(projects);
        }
      } catch (error) {
        if (active) {
          setSearchError(error.message);
        }
      } finally {
        if (active) {
          setLoadingProjects(false);
        }
      }
    }

    loadSavedProjects();

    return function () {
      active = false;
    };
  }, []);

  useEffect(function () {
    let active = true;

    async function loadRiverLayer() {
      try {
        const response = await fetch("/data/water/Wayanad_Rivers.geojson");

        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }

        const data = await response.json();

        if (
          !data ||
          data.type !== "FeatureCollection" ||
          !Array.isArray(data.features)
        ) {
          throw new Error("The file is not a valid GeoJSON FeatureCollection.");
        }

        if (active) {
          setRiverGeoJson(data);
          setRiverLayerError("");
        }
      } catch (error) {
        if (active) {
          setRiverLayerError(
            error.message || "Unable to load river data."
          );
        }
      }
    }

    loadRiverLayer();

    return function () {
      active = false;
    };
  }, []);

  useEffect(function () {
    let active = true;

    async function loadTreeCoverRaster() {
      setTreeCoverLoading(true);
      setTreeCoverError("");

      try {
        const response = await fetch("/data/Wayanad_TreeCover_Aligned.tif");

        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }

        const arrayBuffer = await response.arrayBuffer();
        const raster = await parseGeoraster(arrayBuffer);

        if (!raster || !raster.values || !raster.values[0]) {
          throw new Error("The GeoTIFF does not contain a readable raster band.");
        }

        if (active) {
          setTreeCoverRaster(raster);
          setTreeCoverError("");
        }
      } catch (error) {
        if (active) {
          setTreeCoverError(
            error.message || "Unable to load the tree-cover GeoTIFF."
          );
        }
      } finally {
        if (active) {
          setTreeCoverLoading(false);
        }
      }
    }

    loadTreeCoverRaster();

    return function () {
      active = false;
    };
  }, []);

  useEffect(function () {
    let active = true;

    async function loadSlopeRaster() {
      setSlopeRasterLoading(true);
      setSlopeRasterError("");

      try {
        const response = await fetch("/data/Wayanad_Slope_Corrected.tif");

        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }

        const raster = await parseGeoraster(
          await response.arrayBuffer()
        );

        if (!raster || !raster.values || !raster.values[0]) {
          throw new Error("The slope GeoTIFF does not contain a readable raster band.");
        }

        if (active) {
          setSlopeRaster(raster);
        }
      } catch (error) {
        if (active) {
          setSlopeRasterError(
            error.message || "Unable to load slope raster."
          );
        }
      } finally {
        if (active) {
          setSlopeRasterLoading(false);
        }
      }
    }

    loadSlopeRaster();

    return function () {
      active = false;
    };
  }, []);

  useEffect(function () {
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

          if (parsedBoundary.projectId) {
            setSelectedProjectId(
              String(parsedBoundary.projectId)
            );
          }
        }
      }
    } catch (error) {
      console.error("Unable to restore saved boundary:", error);
    }
  }, []);

  useEffect(
    function () {
      if (!selectedProjectId) {
        setAnalysedRoutes([]);
        return;
      }

      let active = true;

      async function loadProjectRoutes() {
        setLoadingRoutes(true);
        setAnalysedRoutes([]);

        try {
          const response = await getSavedRoutes(selectedProjectId);

          if (!active) {
            return;
          }

          const savedRouteRecords = Array.isArray(response.routes)
            ? response.routes
            : [];

          const routes = savedRouteRecords
            .map(convertSavedRoute)
            .filter(Boolean);

          setAnalysedRoutes(routes);

          setRouteNameHistory(
            savedRouteRecords
              .map(function (route) {
                return route.route_name;
              })
              .filter(Boolean)
          );

          setRouteName(
            getNextRouteName(
              savedRouteRecords.map(function (route) {
                return route.route_name;
              })
            )
          );
        } catch (error) {
          if (active) {
            setSearchError(
              "Unable to load saved routes: " + error.message
            );
          }
        } finally {
          if (active) {
            setLoadingRoutes(false);
          }
        }
      }

      loadProjectRoutes();

      return function () {
        active = false;
      };
    },
    [selectedProjectId]
  );

  function addPoint(point) {
    if (!drawing) {
      return;
    }

    setPoints(function (previous) {
      return [...previous, point];
    });

    setBoundaryFinished(false);
  }

  function addRoutePoint(point) {
    if (!routeDrawing) {
      return;
    }

    setRoutePoints(function (previous) {
      return [...previous, point];
    });
  }

  function undoPoint() {
    setPoints(function (previous) {
      return previous.slice(0, -1);
    });

    setBoundaryFinished(false);
  }

  function clearPoints() {
    setSelectedProjectId("");
    setPoints([]);
    setDrawing(false);
    setBoundaryFinished(false);
    setRoutePoints([]);
    setRouteDrawing(false);
    setAnalysedRoutes([]);
    setRouteNameHistory([]);

    localStorage.removeItem(STORAGE_KEY);
  }

  function startDrawing() {
    setSelectedProjectId("");
    setAnalysedRoutes([]);
    setRouteNameHistory([]);
    setRouteDrawing(false);
    setRoutePoints([]);
    setPoints([]);
    setBoundaryFinished(false);
    setDrawing(true);

    localStorage.removeItem(STORAGE_KEY);
    setSearchError("");
  }

  async function finishBoundary() {
    const boundaryError = validateBoundary(points);

    if (boundaryError) {
      setSearchError(boundaryError);
      return;
    }

    if (!projectName.trim()) {
      setSearchError("Enter a project name before saving.");
      return;
    }

    const closedRing = points.map(function (point) {
      return [point[1], point[0]];
    });

    const firstPoint = closedRing[0];
    const lastPoint = closedRing[closedRing.length - 1];

    if (
      firstPoint[0] !== lastPoint[0] ||
      firstPoint[1] !== lastPoint[1]
    ) {
      closedRing.push(firstPoint);
    }

    const projectPayload = {
      name: projectName.trim(),
      description:
        "Development boundary created in ECOSPECTIVE Map Explorer.",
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

      setSavedProjects(function (previous) {
        return [savedProject, ...previous];
      });

      setSelectedProjectId(String(savedProject.id));

      const boundaryData = {
        points: points,
        areaSquareMeters: areaSquareMeters,
        areaHectares: areaHectares,
        areaSquareKm: areaSquareKm,
        createdAt: new Date().toISOString(),
        region: "Wayanad, Kerala, India",
        projectId: savedProject.id
      };

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(boundaryData)
      );

      setBoundaryFinished(true);
      setDrawing(false);
    } catch (error) {
      setSearchError(
        "Project was not saved to the database. " + error.message
      );
    } finally {
      setSavingProject(false);
    }
  }

  function loadSelectedProject(projectId) {
    setSelectedProjectId(projectId);
    setPoints([]);
    setBoundaryFinished(false);
    setDrawing(false);
    setRoutePoints([]);
    setRouteDrawing(false);
    setAnalysedRoutes([]);
    setRouteNameHistory([]);
    setSearchError("");

    if (!projectId) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }

    const project = savedProjects.find(function (item) {
      return String(item.id) === projectId;
    });

    if (!project || !project.boundary) {
      setPoints([]);
      setBoundaryFinished(false);
      return;
    }

    setProjectName(project.name || "Wayanad Development Project");

    const geometry = project.boundary;
    let ring;

    if (geometry.type === "Polygon") {
      ring = geometry.coordinates[0];
    } else if (geometry.type === "MultiPolygon") {
      ring = geometry.coordinates[0][0];
    } else {
      setSearchError("Unsupported project boundary geometry.");
      return;
    }

    if (!Array.isArray(ring) || ring.length < 4) {
      setSearchError("The selected project contains an invalid boundary ring.");
      return;
    }

    const openRing = ring.slice(0, -1);

    const restoredPoints = openRing.map(function (coordinate) {
      return [coordinate[1], coordinate[0]];
    });

    setPoints(restoredPoints);
    setBoundaryFinished(true);
    setDrawing(false);
  }

  function handleProjectSelection(event) {
    loadSelectedProject(event.target.value);
  }

  function toggleLayer(layerName) {
    setVisibleLayers(function (previous) {
      return {
        ...previous,
        [layerName]: !previous[layerName]
      };
    });
  }

  function startRouteDrawing() {
    if (!selectedProjectId) {
      setSearchError(
        "Select a saved database project before drawing a route."
      );
      return;
    }

    setDrawing(false);
    setRoutePoints([]);
    setRouteDrawing(true);
    setSearchError("");

    setRouteName(getNextRouteName(routeNameHistory));
  }

  function undoRoutePoint() {
    setRoutePoints(function (previous) {
      return previous.slice(0, -1);
    });
  }

  function clearCurrentRoute() {
    setRoutePoints([]);
    setRouteDrawing(false);
  }

  async function analyseCurrentRoute() {
    if (!selectedProjectId) {
      setSearchError(
        "Select a saved database project before analysing a route."
      );
      return;
    }

    if (routePoints.length < 2) {
      setSearchError(
        "Add at least two points to create a proposed route."
      );
      return;
    }

    if (!routeName.trim()) {
      setSearchError("Enter a route name.");
      return;
    }

    const threshold = Number(slopeThreshold);

    if (
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 90
    ) {
      setSearchError(
        "Slope threshold must be between 0 and 90 degrees."
      );
      return;
    }

    const coordinates = routePoints.map(function (point) {
      return [point[1], point[0]];
    });

    const routeGeometry = {
      type: "LineString",
      coordinates: coordinates
    };

    setAnalysingRoute(true);
    setSearchError("");
    setRouteDrawing(false);

    try {
      const result = await analyzeRoute(
        selectedProjectId,
        routeGeometry,
        threshold,
        routeName.trim()
      );

      const newRoute = {
        id: result.route_id,
        name: result.route_name,
        points: routePoints,
        result: result,
        saved: true,
        createdAt: result.created_at,
        slopeThreshold: result.slope_threshold_degrees
      };

      setAnalysedRoutes(function (previous) {
        return [...previous, newRoute];
      });

      setRouteNameHistory(function (previous) {
        return [
          ...previous,
          result.route_name || routeName.trim()
        ];
      });

      setRoutePoints([]);

      setRouteName(
        getNextRouteName([
          ...routeNameHistory,
          result.route_name || routeName.trim()
        ])
      );
    } catch (error) {
      setSearchError(
        "Route analysis failed: " + error.message
      );

      setRouteDrawing(false);
    } finally {
      setAnalysingRoute(false);
    }
  }

  function clearAnalysedRoutes() {
    setAnalysedRoutes([]);
    setRoutePoints([]);
    setRouteDrawing(false);
    setRouteName("Route 1");
    setSearchError("");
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
    setSearchResults([]);

    try {
      const params = new URLSearchParams({
        format: "jsonv2",
        limit: "5",
        q: `${query}, Wayanad, Kerala, India`,
        viewbox: WAYANAD_VIEWBOX,
        bounded: "1",
        addressdetails: "1"
      });

      const url =
        "https://nominatim.openstreetmap.org/search?" +
        params.toString();

      const response = await fetch(url, {
        headers: {
          Accept: "application/json"
        }
      });

      if (!response.ok) {
        throw new Error(
          "The location service is temporarily unavailable. Please try again."
        );
      }

      const results = await response.json();

      if (!results || results.length === 0) {
        setSearchError(
          "Location not found inside the Wayanad search area. Try a village, town or landmark in Wayanad."
        );
        return;
      }

      const validResults = results
        .filter(function (place) {
          return (
            Number.isFinite(Number(place.lat)) &&
            Number.isFinite(Number(place.lon))
          );
        })
        .map(function (place, index) {
          return {
            id: String(place.place_id || index),
            lat: Number(place.lat),
            lon: Number(place.lon),
            name: place.name || place.display_name,
            displayName: place.display_name,
            type: place.type || place.class || "Place"
          };
        });

      if (validResults.length === 0) {
        setSearchError(
          "The location service returned no usable coordinates. Try another place name."
        );
        return;
      }

      setSearchResults(validResults);

      if (validResults.length === 1) {
        chooseSearchResult(validResults[0]);
      }
    } catch (error) {
      setSearchError(
        error.message ||
        "Unable to search right now. Please try again."
      );
    } finally {
      setSearching(false);
    }
  }

  function chooseSearchResult(place) {
    setSelectedPlace({
      lat: place.lat,
      lon: place.lon,
      name: place.displayName || place.name
    });

    setSearchResults([]);
    setSearchError("");
  }

  function clearSearch() {
    setSearchText("");
    setSelectedPlace(null);
    setSearchResults([]);
    setSearchError("");
  }

  function renderEnvironmentLayer(entry) {
    const key = entry[0];
    const layer = entry[1];

    if (!visibleLayers[key]) {
      return null;
    }

    return layer.positions.map(function (polygon, index) {
      return (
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
      );
    });
  }

  function renderBoundaryPoint(point, index) {
    return (
      <CircleMarker
        key={`boundary-${index}`}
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
    );
  }

  function renderRoutePoint(point, index) {
    return (
      <CircleMarker
        key={`current-route-${index}`}
        center={point}
        radius={5}
        pathOptions={{
          color: "#ffffff",
          fillColor: "#ef8b3b",
          fillOpacity: 1,
          weight: 2
        }}
      >
        <Popup>
          Proposed route point {index + 1}
          <br />
          Latitude: {point[0].toFixed(5)}
          <br />
          Longitude: {point[1].toFixed(5)}
        </Popup>
      </CircleMarker>
    );
  }

  function renderAnalysedRoute(route, index) {
    return (
      <Polyline
        key={route.id}
        positions={route.points}
        pathOptions={{
          color: ROUTE_COLORS[index % ROUTE_COLORS.length],
          weight: 5,
          opacity: 0.9
        }}
      >
        <Popup>
          <strong>{route.name}</strong>
          <br />
          Length: {formatDistance(
            route.result.route_length_metres
          )}
          <br />
          Tree cover:{" "}
          {formatPercentage(
            route.result && route.result.tree_cover
              ? route.result.tree_cover.feature_overlap_percentage_of_total_route
              : null
          )}
          <br />
          Steep slope:{" "}
          {formatPercentage(
            route.result && route.result.steep_slope
              ? route.result.steep_slope.feature_overlap_percentage_of_total_route
              : null
          )}
        </Popup>
      </Polyline>
    );
  }

  function renderRouteResult(route, index) {
    return (
      <RouteResultCard
        key={route.id}
        route={route}
        index={index}
      />
    );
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
            Explore environmental features, define development boundaries
            and analyse proposed road routes.
          </p>
        </div>

        <div className="location-tag">
          <MapPin size={16} />
          {selectedPlace
            ? "Selected Wayanad Location"
            : "Wayanad, Kerala"}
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
              onClick={function () {
                setActiveLayer("street");
              }}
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
              onClick={function () {
                setActiveLayer("satellite");
              }}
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
              onClick={function () {
                setActiveLayer("terrain");
              }}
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
            Mapped rivers use HydroRIVERS. Tree cover uses ESA
            WorldCover-derived raster data. Slope and hazard overlays
            remain illustrative samples.
          </p>

          <div className="environment-layer-list">
            <label className="environment-layer-option">
              <span
                className="layer-color"
                style={{ backgroundColor: "#2e9d62" }}
              />
              <span className="layer-option-name">ESA tree cover</span>
              <input
                type="checkbox"
                checked={visibleLayers.vegetation}
                disabled={!treeCoverRaster}
                onChange={function () {
                  toggleLayer("vegetation");
                }}
              />
            </label>

            <label className="environment-layer-option">
              <span
                className="layer-color"
                style={{ backgroundColor: "#e6a23c" }}
              />
              <span className="layer-option-name">
                Terrain slope (degrees)
              </span>
              <input
                type="checkbox"
                checked={visibleLayers.slope}
                disabled={!slopeRaster}
                onChange={function () {
                  toggleLayer("slope");
                }}
              />
            </label>

            <label className="environment-layer-option">
              <span
                className="layer-color"
                style={{ backgroundColor: "#369de0" }}
              />
              <span className="layer-option-name">Mapped rivers</span>
              <input
                type="checkbox"
                checked={visibleLayers.water}
                disabled={!riverGeoJson}
                onChange={function () {
                  toggleLayer("water");
                }}
              />
            </label>

            {Object.entries(ENVIRONMENT_LAYERS).map(
              function (entry) {
                const key = entry[0];
                const layer = entry[1];

                return (
                  <label
                    className="environment-layer-option"
                    key={key}
                  >
                    <span
                      className="layer-color"
                      style={{
                        backgroundColor: layer.color
                      }}
                    />

                    <span className="layer-option-name">
                      {layer.name}
                    </span>

                    <input
                      type="checkbox"
                      checked={visibleLayers[key]}
                      onChange={function () {
                        toggleLayer(key);
                      }}
                    />
                  </label>
                );
              }
            )}
          </div>

          <p className="panel-description">
            {riverGeoJson
              ? `${riverGeoJson.features.length} mapped river features loaded.`
              : riverLayerError
                ? `River data unavailable: ${riverLayerError}`
                : "Loading mapped river data..."}
          </p>

          <p className="panel-description">
            {treeCoverRaster
              ? "ESA tree-cover raster loaded. Green pixels indicate mapped tree cover."
              : treeCoverError
                ? `Tree-cover raster unavailable: ${treeCoverError}`
                : treeCoverLoading
                  ? "Loading ESA tree-cover raster..."
                  : "Tree-cover raster not loaded."}
          </p>

          <p className="panel-description">
            {slopeRaster
              ? "Corrected 90m terrain-slope raster loaded. Colours show slope ranges in degrees."
              : slopeRasterError
                ? `Slope raster unavailable: ${slopeRasterError}`
                : slopeRasterLoading
                  ? "Loading corrected terrain-slope raster..."
                  : "Terrain-slope raster not loaded."}
          </p>

          <div className="panel-divider" />

          <div className="panel-heading">
            <MapPin size={19} />
            <h3>Development Boundary</h3>
          </div>

          <p className="panel-description">
            Draw a project boundary by clicking on the map.
          </p>

          <label
            className="panel-description"
            htmlFor="ecospective-project-name"
          >
            Project name
          </label>

          <input
            id="ecospective-project-name"
            className="map-project-name-input"
            type="text"
            value={projectName}
            onChange={function (event) {
              setProjectName(event.target.value);
            }}
            maxLength={150}
            placeholder="Enter project name"
          />

          <label
            className="panel-description"
            htmlFor="ecospective-saved-projects"
          >
            Saved database projects
          </label>

          <select
            id="ecospective-saved-projects"
            className="map-project-name-input"
            value={selectedProjectId}
            onChange={handleProjectSelection}
            disabled={
              loadingProjects ||
              savedProjects.length === 0
            }
          >
            <option value="">
              {loadingProjects
                ? "Loading projects..."
                : savedProjects.length === 0
                  ? "No saved projects yet"
                  : "Select a saved project"}
            </option>

            {savedProjects.map(function (project) {
              return (
                <option
                  key={project.id}
                  value={String(project.id)}
                >
                  {project.name}
                </option>
              );
            })}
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
            disabled={
              points.length < 3 ||
              !drawing ||
              savingProject
            }
            style={{
              width: "100%",
              justifyContent: "center",
              marginTop: "10px",
              background: boundaryFinished ? "#1d4937" : "#245d45",
              color: "#ffffff",
              border: "1px solid #367b5d"
            }}
          >
            <Save size={16} />
            {savingProject
              ? "Saving to database..."
              : boundaryFinished
                ? "Boundary Saved"
                : "Save Project to Database"}
          </button>

          <label className="boundary-toggle">
            <input
              type="checkbox"
              checked={showBoundary}
              onChange={function () {
                setShowBoundary(function (previous) {
                  return !previous;
                });
              }}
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
                <span className="info-label">
                  APPROXIMATE AREA
                </span>
                <strong>{areaHectares.toFixed(2)} ha</strong>
              </div>

              <div>
                <span className="info-label">
                  SQUARE KILOMETRES
                </span>
                <strong>{areaSquareKm.toFixed(4)} km²</strong>
              </div>
            </div>
          )}

          <div className="panel-divider" />

          <div className="panel-heading">
            <Route size={19} />
            <h3>Proposed Road Routes</h3>
          </div>

          <p className="panel-description">
            Select a saved project, then draw a route entirely inside its
            development boundary.
          </p>

          <label
            className="panel-description"
            htmlFor="ecospective-route-name"
          >
            Route name
          </label>

          <input
            id="ecospective-route-name"
            className="map-project-name-input"
            type="text"
            value={routeName}
            onChange={function (event) {
              setRouteName(event.target.value);
            }}
            maxLength={150}
            placeholder="Route name"
          />

          <label
            className="panel-description"
            htmlFor="ecospective-slope-threshold"
          >
            Steep slope threshold
          </label>

          <select
            id="ecospective-slope-threshold"
            className="map-project-name-input"
            value={slopeThreshold}
            onChange={function (event) {
              setSlopeThreshold(event.target.value);
            }}
          >
            <option value="5">5 degrees</option>
            <option value="10">10 degrees</option>
            <option value="15">15 degrees</option>
            <option value="20">20 degrees</option>
            <option value="25">25 degrees</option>
            <option value="30">30 degrees</option>
          </select>

          <button
            type="button"
            className="route-action-button"
            onClick={startRouteDrawing}
            disabled={
              !selectedProjectId ||
              analysingRoute ||
              loadingRoutes
            }
          >
            <Pencil size={16} />
            {analysedRoutes.length > 0
              ? "Draw Alternative Route"
              : "Draw Proposed Route"}
          </button>

          <div className="route-point-count">
            <span>Route points</span>
            <strong>{routePoints.length}</strong>
          </div>

          <div className="boundary-actions">
            <button
              type="button"
              className="secondary-map-button"
              onClick={undoRoutePoint}
              disabled={
                routePoints.length === 0 ||
                analysingRoute
              }
            >
              <Undo2 size={15} />
              Undo
            </button>

            <button
              type="button"
              className="secondary-map-button"
              onClick={clearCurrentRoute}
              disabled={
                routePoints.length === 0 ||
                analysingRoute
              }
            >
              <Trash2 size={15} />
              Clear
            </button>
          </div>

          <button
            type="button"
            className="route-analyse-button"
            onClick={analyseCurrentRoute}
            disabled={
              routePoints.length < 2 ||
              analysingRoute ||
              loadingRoutes
            }
          >
            <Activity size={16} />
            {analysingRoute
              ? "Analysing route..."
              : "Analyse Route"}
          </button>

          <div className="route-drawing-status">
            {!selectedProjectId
              ? "Select a saved project to enable route analysis."
              : loadingRoutes
                ? "Loading previously saved routes..."
                : routeDrawing
                  ? "Route drawing active. Click at least two points on the map."
                  : routePoints.length >= 2
                    ? "Route ready. Select Analyse Route."
                    : "Start drawing to create a proposed road route."}
          </div>

          {analysedRoutes.length > 0 && (
            <button
              type="button"
              className="route-clear-results-button"
              onClick={clearAnalysedRoutes}
            >
              <Trash2 size={15} />
              Clear displayed results
            </button>
          )}
        </aside>

        <section className="map-main-area">
          <div className="map-topbar">
            <div>
              <span className="map-topbar-label">
                CURRENT VIEW
              </span>
              <strong>{selectedLayer.name} Map</strong>
            </div>

            <span className="map-coordinate-label">
              {pointerCoordinates
                ? `Lat ${pointerCoordinates.lat.toFixed(5)} | Lon ${pointerCoordinates.lon.toFixed(5)}`
                : "Wayanad Research Area"}
            </span>
          </div>

          <form
            className="map-search-bar"
            onSubmit={searchLocation}
          >
            <Search size={20} className="search-icon" />

            <input
              type="text"
              placeholder="Search Wayanad: Kalpetta, Meppadi, Vythiri..."
              value={searchText}
              onChange={function (event) {
                setSearchText(event.target.value);
              }}
              aria-label="Search for a Wayanad location"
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

          {searchResults.length > 1 && (
            <div
              className="search-results-list"
              aria-label="Location search results"
            >
              <div className="search-results-heading">
                Select a matching location
              </div>

              {searchResults.map(function (place) {
                return (
                  <button
                    type="button"
                    className="search-result-option"
                    key={place.id}
                    onClick={function () {
                      chooseSearchResult(place);
                    }}
                  >
                    <MapPin size={16} />

                    <span>
                      <strong>{place.name}</strong>
                      <small>{place.displayName}</small>
                    </span>
                  </button>
                );
              })}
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
              minZoom={9}
              maxZoom={21}
              maxBounds={WAYANAD_MAP_BOUNDS}
              maxBoundsViscosity={1}
              scrollWheelZoom={true}
              className="research-map"
            >
              <TileLayer
                attribution={selectedLayer.attribution}
                url={selectedLayer.url}
                maxNativeZoom={selectedLayer.maxNativeZoom}
                maxZoom={21}
              />

              <MapClickHandler
                addPoint={addPoint}
                drawing={drawing}
                addRoutePoint={addRoutePoint}
                routeDrawing={routeDrawing}
                setPointerCoordinates={setPointerCoordinates}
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

              {visibleLayers.vegetation && treeCoverRaster && (
                <TreeCoverRasterOverlay
                  georaster={treeCoverRaster}
                />
              )}

              {visibleLayers.slope && slopeRaster && (
                <SlopeRasterOverlay georaster={slopeRaster} />
              )}

              {visibleLayers.water && riverGeoJson && (
                <GeoJSON
                  data={riverGeoJson}
                  style={function () {
                    return {
                      color: "#369de0",
                      weight: 2.5,
                      opacity: 0.9
                    };
                  }}
                  onEachFeature={function (feature, layer) {
                    const properties = feature.properties || {};
                    const order = properties.ORD_FLOW;

                    layer.bindPopup(
                      `<strong>Mapped river</strong>${
                        order !== undefined && order !== null
                          ? `<br/>Stream order: ${String(order)}`
                          : ""
                      }<br/>Source: HydroRIVERS v1.0`
                    );
                  }}
                />
              )}

              {Object.entries(ENVIRONMENT_LAYERS).map(
                renderEnvironmentLayer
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

              {points.map(renderBoundaryPoint)}

              {analysedRoutes.map(renderAnalysedRoute)}

              {routePoints.length >= 2 && (
                <Polyline
                  positions={routePoints}
                  pathOptions={{
                    color: "#ef8b3b",
                    weight: 5,
                    dashArray: routeDrawing ? "8 8" : null
                  }}
                />
              )}

              {routePoints.map(renderRoutePoint)}
            </MapContainer>

            <div className="map-instruction">
              <MapPin size={15} />

              {routeDrawing
                ? "Click on the map to add proposed road route points"
                : drawing
                  ? "Click on the map to add development boundary points"
                  : "Choose Draw Boundary or Draw Proposed Route to begin"}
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
              <span className="info-label">BOUNDARY POINTS</span>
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
              <span className="info-label">SAVED ROUTES</span>
              <strong>{analysedRoutes.length}</strong>
            </div>
          </div>

          {loadingRoutes && (
            <div className="route-drawing-status">
              Retrieving saved route analyses from the database...
            </div>
          )}

          {analysedRoutes.length > 0 && (
            <section className="route-results-section">
              <div className="route-results-heading">
                <div>
                  <span className="map-topbar-label">
                    ENVIRONMENTAL ASSESSMENT
                  </span>

                  <h3>Route Analysis Results</h3>

                  <p>
                    Saved route analyses retrieved from the project database.
                  </p>
                </div>

                <span className="route-results-count">
                  {analysedRoutes.length} route
                  {analysedRoutes.length === 1 ? "" : "s"}
                </span>
              </div>

              <div className="route-results-list">
                {analysedRoutes.map(renderRouteResult)}
              </div>

              {/* NEW: comparison table appears when at least two routes exist */}
              {analysedRoutes.length > 1 && (
                <RouteComparisonTable routes={analysedRoutes} />
              )}

              {analysedRoutes.length > 1 && (
                <div className="route-comparison-note">
                  <Activity size={17} />

                  <p>
                    Compare the exposure percentages and river distances
                    above. Lower exposure values may indicate lower
                    environmental interaction, but they do not establish
                    that a route is safe or approved.
                  </p>
                </div>
              )}

              <div className="route-limitations">
                <div className="panel-heading">
                  <AlertTriangle size={17} />
                  <h3>Interpretation and limitations</h3>
                </div>

                <ul>
                  <li>
                    Tree-cover overlap represents potential spatial
                    exposure, not confirmed vegetation removal.
                  </li>
                  <li>
                    Tree-cover data identifies mapped tree cover, not
                    legal forest boundaries.
                  </li>
                  <li>
                    Slope data has 90m resolution and is not suitable
                    for precise road engineering.
                  </li>
                  <li>
                    River proximity considers mapped HydroRIVERS
                    features only; smaller streams may be absent.
                  </li>
                  <li>
                    River distance is not a statutory setback or
                    regulatory clearance.
                  </li>
                  <li>
                    Rainfall and landslide susceptibility are not
                    included in this analysis.
                  </li>
                </ul>
              </div>
            </section>
          )}
        </section>
      </div>

      <div className="map-disclaimer">
        <AlertTriangle size={17} />

        <p>
          Search results are provided by OpenStreetMap Nominatim.
          Search and map navigation use an approximate Wayanad bounding
          envelope, not an official administrative polygon. Environmental
          sample overlays are illustrative, not verified measurements.
          Route analysis uses the selected saved project and available
          environmental raster and river datasets.
        </p>
      </div>
    </div>
  );
}
