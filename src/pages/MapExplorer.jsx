
import React, { useEffect, useRef, useState } from "react";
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
  generateRouteRedesign,
  getSavedRoutes
} from "../services/api";

import {
  fetchRasterArrayBuffer,
  getCachedRaster
} from "../utils/rasterCache";

const TREE_COVER_RASTER_URL =
  "/data/Wayanad_TreeCover_Aligned.tif";

function loadTreeCoverGeoraster() {
  return getCachedRaster(
    `georaster:${TREE_COVER_RASTER_URL}`,
    async function () {
      const arrayBuffer = await fetchRasterArrayBuffer(
        TREE_COVER_RASTER_URL
      );
      const raster = await parseGeoraster(arrayBuffer);

      if (!raster || !raster.values || !raster.values[0]) {
        throw new Error(
          "The GeoTIFF does not contain a readable raster band."
        );
      }

      return raster;
    }
  );
}

const WAYANAD_CENTER = [11.6854, 76.132];
const STORAGE_KEY = "ecospectiveDevelopmentBoundary";
const PROJECT_SELECTED_EVENT = "ecospective-project-selected";

function isValidProjectId(value) {
  if (value === null || value === undefined || typeof value === "boolean") {
    return false;
  }

  const normalized = String(value).trim();
  if (!normalized || !/^\d+$/.test(normalized)) {
    return false;
  }

  const numericId = Number(normalized);
  return Number.isSafeInteger(numericId) && numericId > 0;
}

function clearBoundaryStorage() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.error("Unable to clear saved boundary:", error);
  }

  window.dispatchEvent(new Event(PROJECT_SELECTED_EVENT));
}

function syncBoundaryToStorage({
  projectId,
  points,
  region,
  createdAt
}) {
  if (
    !isValidProjectId(projectId) ||
    !Array.isArray(points) ||
    points.length < 3
  ) {
    clearBoundaryStorage();
    return false;
  }

  const areaSqM = calculateArea(points);
  const formattedRegion =
    typeof region === "string" && region.trim()
      ? region.includes("Kerala")
        ? region.trim()
        : `${region.trim()}, Kerala, India`
      : "Wayanad, Kerala, India";

  const boundaryData = {
    points: points,
    areaSquareMeters: areaSqM,
    areaHectares: areaSqM / 10000,
    areaSquareKm: areaSqM / 1000000,
    createdAt: createdAt || new Date().toISOString(),
    region: formattedRegion,
    projectId: Number(String(projectId).trim())
  };

  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(boundaryData)
    );
  } catch (error) {
    console.error("Unable to save boundary to localStorage:", error);
    return false;
  }

  window.dispatchEvent(new Event(PROJECT_SELECTED_EVENT));
  return true;
}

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

const REDESIGN_ORIGINAL_COLOR = "#f8fafc";
const REDESIGN_ALTERNATIVE_COLORS = [
  "#22d3ee",
  "#ff5cf0",
  "#b6ff5c"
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

/* ENVIRONMENTAL-AWARE ROAD REDESIGN STUDIO */

function convertRedesignGeometry(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) {
    return null;
  }

  function convertCoordinate(coordinate) {
    if (!Array.isArray(coordinate) || coordinate.length < 2) {
      return null;
    }

    const longitude = Number(coordinate[0]);
    const latitude = Number(coordinate[1]);

    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
      return null;
    }

    return [latitude, longitude];
  }

  if (geometry.type === "LineString") {
    const points = geometry.coordinates
      .map(convertCoordinate)
      .filter(Boolean);

    return points.length >= 2 ? points : null;
  }

  if (geometry.type === "MultiLineString") {
    const lines = geometry.coordinates
      .map(function (line) {
        if (!Array.isArray(line)) {
          return [];
        }

        return line.map(convertCoordinate).filter(Boolean);
      })
      .filter(function (line) {
        return line.length >= 2;
      });

    return lines.length > 0 ? lines : null;
  }

  return null;
}

function formatMetres(value) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  return `${number.toFixed(2)} m`;
}

function formatDecimal(value, digits = 2) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  return number.toFixed(digits);
}

function formatSignedMetres(value) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  const sign = number > 0 ? "+" : "";
  return `${sign}${number.toFixed(2)} m`;
}

function formatSignedPercentage(value) {
  if (value === null || value === undefined) {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  const sign = number > 0 ? "+" : "";
  return `${sign}${number.toFixed(2)}%`;
}

function getRedesignRoutes(result) {
  if (!result) {
    return [];
  }

  if (Array.isArray(result.routes) && result.routes.length > 0) {
    return result.routes;
  }

  const routes = [];

  if (result.original_route) {
    routes.push(result.original_route);
  }

  if (Array.isArray(result.alternatives)) {
    routes.push(...result.alternatives);
  }

  return routes;
}

function getRedesignMapRoutes(result) {
  if (!result) {
    return [];
  }

  const mapRoutes = [];
  const original =
    result.original_route ||
    getRedesignRoutes(result).find(function (route) {
      return route.role === "original";
    });

  const originalPoints = original
    ? convertRedesignGeometry(original.route_geometry)
    : null;

  if (original && originalPoints) {
    mapRoutes.push({
      key: "redesign-original",
      label: original.route_name || "Original route",
      roleLabel: "Original saved route",
      color: REDESIGN_ORIGINAL_COLOR,
      points: originalPoints,
      route: original
    });
  }

  const alternatives = Array.isArray(result.alternatives)
    ? result.alternatives
    : [];

  alternatives.forEach(function (alternative, index) {
    const points = convertRedesignGeometry(alternative.route_geometry);

    if (!points) {
      return;
    }

    mapRoutes.push({
      key: `redesign-alternative-${
        alternative.route_id || index + 1
      }-${index}`,
      label: alternative.route_name || `Alternative ${index + 1}`,
      roleLabel: "Generated alternative",
      color:
        REDESIGN_ALTERNATIVE_COLORS[
          index % REDESIGN_ALTERNATIVE_COLORS.length
        ],
      points: points,
      route: alternative
    });
  });

  return mapRoutes;
}

function getRedesignRouteColor(route, index, routes) {
  if (route.role === "original") {
    return REDESIGN_ORIGINAL_COLOR;
  }

  const alternatives = routes.filter(function (item) {
    return item.role !== "original";
  });
  const alternativeIndex = alternatives.findIndex(function (item) {
    return (
      item.route_name === route.route_name &&
      item.role === route.role
    );
  });

  const colorIndex =
    alternativeIndex >= 0 ? alternativeIndex : Math.max(0, index - 1);

  return (
    REDESIGN_ALTERNATIVE_COLORS[
      colorIndex % REDESIGN_ALTERNATIVE_COLORS.length
    ]
  );
}

function getRedesignCandidateStatus(route, ranking) {
  const status = ranking ? ranking.ranking_status : null;
  const isOriginal = route.role === "original";

  if (status === "winner_selected" && ranking.winner) {
    if (
      ranking.winner.route_name === route.route_name &&
      ranking.winner.route_role === route.role
    ) {
      return "Lowest screening index - selected candidate";
    }

    return isOriginal
      ? "Original route - not selected"
      : "Alternative - not selected";
  }

  if (
    status === "tie" &&
    Array.isArray(ranking.tied_candidates) &&
    ranking.tied_candidates.includes(route.route_name)
  ) {
    return "Tied lowest screening index";
  }

  if (status === "insufficient_coverage") {
    return "Not ranked - insufficient data coverage";
  }

  if (status === "incomparable_coverage") {
    return "Not ranked - coverage not comparable";
  }

  if (status === "no_alternatives") {
    return isOriginal
      ? "Original route only - no alternatives"
      : "Not ranked";
  }

  if (status === "tie") {
    return "Not selected - tie";
  }

  return "Not ranked";
}

const ANALYST_CLASSIFICATION_LABELS = {
  measured_result: "Measured evidence",
  calculated_indicator: "Calculated indicator",
  deterministic_rule_interpretation:
    "Deterministic rule interpretation",
  data_limitation: "Data limitation",
  ai_generated_interpretation:
    "AI-generated interpretation - not measured evidence"
};

function RedesignAnalystCitations({ item }) {
  const evidence = Array.isArray(item?.evidence) ? item.evidence : [];

  if (evidence.length === 0) {
    return null;
  }

  const shown = evidence.slice(0, 5);
  const remaining = evidence.length - shown.length;

  return (
    <div className="redesign-analyst-citations">
      <span className="redesign-analyst-citations-label">
        Evidence citations:
      </span>
      <ul>
        {shown.map(function (entry, index) {
          return (
            <li key={`${entry.id || entry.label}-${index}`}>
              <strong>{entry.label || entry.id}</strong>
              {entry.value !== null && entry.value !== undefined
                ? `: ${entry.value}`
                : ""}
              {entry.unit ? ` ${entry.unit}` : ""}
            </li>
          );
        })}

        {remaining > 0 && (
          <li>+{remaining} more cited value(s)</li>
        )}
      </ul>
    </div>
  );
}

function RedesignAnalystItemList({ items }) {
  if (!Array.isArray(items) || items.length === 0) {
    return (
      <p className="redesign-analyst-empty">
        No evidence-linked items were returned for this section.
      </p>
    );
  }

  return (
    <ul className="redesign-analyst-list">
      {items.map(function (item, index) {
        const classification =
          ANALYST_CLASSIFICATION_LABELS[item.classification] ||
          "Evidence-linked interpretation";

        return (
          <li
            className="redesign-analyst-item"
            key={`${item.statement}-${index}`}
          >
            {item.section_label && (
              <span className="redesign-analyst-item-section">
                {item.section_label}
              </span>
            )}
            <p>{item.statement}</p>
            <span
              className={`redesign-analyst-classification redesign-analyst-classification-${
                item.classification || "unknown"
              }`}
            >
              {classification}
            </span>
            <RedesignAnalystCitations item={item} />
          </li>
        );
      })}
    </ul>
  );
}

function RedesignAnalystPanel({ analyst }) {
  if (!analyst) {
    return null;
  }

  const source = analyst.explanation_source || {};
  const generativeAiUsed = analyst.generative_ai_used === true;
  const aiItems = Array.isArray(analyst.ai_generated_interpretations)
    ? analyst.ai_generated_interpretations
    : [];
  const candidates = Array.isArray(analyst.candidate_tradeoffs)
    ? analyst.candidate_tradeoffs
    : [];
  const basis = analyst.evidence_basis || {};
  const limitations = Array.isArray(analyst.limitations)
    ? analyst.limitations
    : [];

  return (
    <div
      className={`redesign-analyst-panel ${
        generativeAiUsed
          ? "redesign-analyst-panel-ai"
          : "redesign-analyst-panel-fallback"
      }`}
    >
      <div className="redesign-section-heading">
        <span className="map-topbar-label">
          OPTIONAL EVIDENCE-GROUNDED ANALYST
        </span>
        <h4>Environmental Analysis and Candidate Trade-offs</h4>
        <p>
          This panel interprets the redesign engine response. It does not
          change route geometries, measured values, screening indices or the
          candidate ranking.
        </p>
      </div>

      <div
        className={`redesign-analyst-source ${
          generativeAiUsed
            ? "redesign-analyst-source-ai"
            : "redesign-analyst-source-fallback"
        }`}
        role="status"
      >
        <div className="redesign-analyst-source-header">
          <div>
            <span className="redesign-analyst-source-label">
              EXPLANATION SOURCE
            </span>
            <strong>
              {source.label ||
                (generativeAiUsed
                  ? "AI-generated interpretation"
                  : "Deterministic evidence-based fallback")}
            </strong>
          </div>

          <span className="redesign-analyst-source-badge">
            {generativeAiUsed
              ? "AI-GENERATED - NOT MEASURED EVIDENCE"
              : "DETERMINISTIC FALLBACK - NO GENERATIVE AI"}
          </span>
        </div>

        {source.note && <p>{source.note}</p>}

        {!generativeAiUsed && analyst.fallback_reason && (
          <p className="redesign-analyst-fallback-reason">
            Fallback reason: {analyst.fallback_reason}
          </p>
        )}
      </div>

      <div className="redesign-analyst-basis">
        <strong>Read-only evidence basis</strong>
        <p>
          {basis.note ||
            "The analyst is read-only and cannot change route geometries, measurements, screening indices or ranking."}
        </p>
        <span>
          Source: {basis.source || "Route redesign engine response only"}
        </span>
        <span>
          Ranking status: {basis.ranking_status || "Unavailable"} | Winner:{
            " "}
          {basis.winner?.route_name || "No winner selected"}
        </span>
        <span>
          AI can change ranking: {basis.ai_can_modify_ranking === true ? "Yes" : "No"}{" "}
          | AI can change measurements:{" "}
          {basis.ai_can_modify_measurements === true ? "Yes" : "No"}
        </span>
      </div>

      {generativeAiUsed && aiItems.length > 0 && (
        <section className="redesign-analyst-section redesign-analyst-ai-interpretations">
          <div className="redesign-analyst-section-header">
            <h5>AI-generated interpretation</h5>
            <span className="redesign-analyst-not-measured">
              NOT MEASURED EVIDENCE
            </span>
          </div>
          <p className="redesign-analyst-section-note">
            The text below comes from the configured AI provider. It is not a
            measurement, probability, confidence score or validated
            prediction.
          </p>
          <RedesignAnalystItemList items={aiItems} />
        </section>
      )}

      <section className="redesign-analyst-section">
        <div className="redesign-analyst-section-header">
          <h5>Why the ranking result is as it is</h5>
          <span className="redesign-analyst-not-measured">
            MEASURED AND CALCULATED EVIDENCE
          </span>
        </div>
        <RedesignAnalystItemList items={analyst.ranking_explanation} />
      </section>

      <section className="redesign-analyst-section">
        <div className="redesign-analyst-section-header">
          <h5>Candidate trade-offs</h5>
          <span className="redesign-analyst-not-measured">
            MEASURED AND CALCULATED EVIDENCE
          </span>
        </div>

        {candidates.length > 0 ? (
          <div className="redesign-analyst-candidates">
            {candidates.map(function (candidate, index) {
              return (
                <div
                  className="redesign-analyst-candidate"
                  key={`${candidate.route_role}-${candidate.route_name}-${index}`}
                >
                  <div className="redesign-analyst-candidate-header">
                    <div>
                      <strong>{candidate.route_name}</strong>
                      <span>
                        {candidate.route_role === "original"
                          ? "Original saved route"
                          : "Generated alternative"}
                      </span>
                    </div>
                    <span className="redesign-analyst-candidate-index">
                      Index:{" "}
                      {candidate.screening_index === null ||
                      candidate.screening_index === undefined
                        ? "Unavailable"
                        : formatDecimal(candidate.screening_index, 2)}
                    </span>
                  </div>

                  {candidate.length_tradeoff && (
                    <p className="redesign-analyst-candidate-length">
                      {candidate.length_tradeoff}
                    </p>
                  )}

                  <div className="redesign-analyst-tradeoff-grid">
                    <div>
                      <span className="redesign-analyst-tradeoff-label">
                        Environmental advantages
                      </span>
                      {Array.isArray(candidate.advantages) &&
                      candidate.advantages.length > 0 ? (
                        <ul>
                          {candidate.advantages.map(function (item) {
                            return <li key={item}>{item}</li>;
                          })}
                        </ul>
                      ) : (
                        <p>No clear mapped advantage identified.</p>
                      )}
                    </div>

                    <div>
                      <span className="redesign-analyst-tradeoff-label">
                        Environmental disadvantages
                      </span>
                      {Array.isArray(candidate.disadvantages) &&
                      candidate.disadvantages.length > 0 ? (
                        <ul>
                          {candidate.disadvantages.map(function (item) {
                            return <li key={item}>{item}</li>;
                          })}
                        </ul>
                      ) : (
                        <p>No clear mapped disadvantage identified.</p>
                      )}
                    </div>
                  </div>

                  {Array.isArray(candidate.uncertainties) &&
                    candidate.uncertainties.length > 0 && (
                      <div className="redesign-analyst-candidate-uncertainties">
                        <span className="redesign-analyst-tradeoff-label">
                          Uncertainties
                        </span>
                        <ul>
                          {candidate.uncertainties.map(function (item) {
                            return <li key={item}>{item}</li>;
                          })}
                        </ul>
                      </div>
                    )}

                  <RedesignAnalystCitations item={candidate} />
                </div>
              );
            })}
          </div>
        ) : (
          <p className="redesign-analyst-empty">
            No candidate trade-offs were returned.
          </p>
        )}
      </section>

      <section className="redesign-analyst-section">
        <div className="redesign-analyst-section-header">
          <h5>Route length trade-offs</h5>
          <span className="redesign-analyst-not-measured">
            MEASURED AND CALCULATED EVIDENCE
          </span>
        </div>
        <RedesignAnalystItemList items={analyst.route_length_tradeoffs} />
      </section>

      <section className="redesign-analyst-section">
        <div className="redesign-analyst-section-header">
          <h5>Uncertainties and missing environmental data</h5>
          <span className="redesign-analyst-not-measured">
            DATA LIMITATIONS
          </span>
        </div>
        <RedesignAnalystItemList
          items={analyst.uncertainties_and_missing_data}
        />
      </section>

      <section className="redesign-analyst-section">
        <div className="redesign-analyst-section-header">
          <h5>Mitigation and further investigation</h5>
          <span className="redesign-analyst-not-measured">
            DETERMINISTIC RULE INTERPRETATION
          </span>
        </div>
        <RedesignAnalystItemList
          items={analyst.mitigation_recommendations}
        />
      </section>

      {limitations.length > 0 && (
        <section className="redesign-analyst-section">
          <div className="redesign-analyst-section-header">
            <h5>Interpretation limits</h5>
          </div>
          <ul className="redesign-analyst-limits">
            {limitations.map(function (limitation) {
              return <li key={limitation}>{limitation}</li>;
            })}
          </ul>
        </section>
      )}

      {analyst.disclaimer && (
        <p className="redesign-analyst-disclaimer">
          {analyst.disclaimer}
        </p>
      )}
    </div>
  );
}

function RedesignComparisonTable({ result }) {
  const routes = getRedesignRoutes(result);
  const ranking = result.ranking || {};
  const tradeoffs = Array.isArray(ranking.route_length_tradeoffs)
    ? ranking.route_length_tradeoffs
    : [];

  if (routes.length === 0) {
    return null;
  }

  function getTradeoff(route) {
    return (
      tradeoffs.find(function (item) {
        return (
          item.route_role === route.role &&
          item.route_name === route.route_name
        );
      }) || null
    );
  }

  function formatScreeningIndex(route) {
    if (
      route.screening_index !== null &&
      route.screening_index !== undefined &&
      Number.isFinite(Number(route.screening_index))
    ) {
      return Number(route.screening_index).toFixed(2);
    }

    if (route.screening_coverage_adequate === false) {
      return "Insufficient coverage";
    }

    return "Unavailable";
  }

  function formatLengthTradeoff(route) {
    if (route.role === "original") {
      return "Original baseline";
    }

    const tradeoff = getTradeoff(route);

    if (!tradeoff) {
      return "Unavailable";
    }

    return `${formatSignedMetres(
      tradeoff.length_difference_from_original_metres
    )} (${formatSignedPercentage(
      tradeoff.length_difference_from_original_percent
    )}) vs original`;
  }

  const comparisonRows = [
    {
      label: "Ranking / candidate status",
      getValue: function (route) {
        return getRedesignCandidateStatus(route, ranking);
      }
    },
    {
      label: "Route length (m)",
      getValue: function (route) {
        return (
          <span className="redesign-length-value">
            <strong>{formatMetres(route.route_length_metres)}</strong>
            <small>{formatLengthTradeoff(route)}</small>
          </span>
        );
      }
    },
    {
      label: "Route length trade-off vs original",
      getValue: function (route) {
        if (route.role === "original") {
          return "Original baseline";
        }

        const tradeoff = getTradeoff(route);

        if (!tradeoff) {
          return "Unavailable";
        }

        return `${formatSignedMetres(
          tradeoff.length_difference_from_original_metres
        )} (${formatSignedPercentage(
          tradeoff.length_difference_from_original_percent
        )})`;
      }
    },
    {
      label: "Tree-cover overlap (%)",
      getValue: function (route) {
        return formatPercentage(route.tree_cover_overlap_percentage);
      }
    },
    {
      label: "Tree-cover overlap (m)",
      getValue: function (route) {
        return formatMetres(route.tree_cover_overlap_length_metres);
      }
    },
    {
      label: "Steep-slope overlap (%)",
      getValue: function (route) {
        return formatPercentage(route.steep_slope_overlap_percentage);
      }
    },
    {
      label: "Steep-slope overlap (m)",
      getValue: function (route) {
        return formatMetres(route.steep_slope_overlap_length_metres);
      }
    },
    {
      label: "Nearest mapped river distance",
      getValue: function (route) {
        if (route.water_proximity_available === false) {
          return "Unavailable";
        }

        return formatDistance(route.nearest_mapped_river_distance_metres);
      }
    },
    {
      label: "Mapped river intersections",
      getValue: function (route) {
        if (route.water_proximity_available === false) {
          return "Unavailable";
        }

        return formatCount(route.mapped_river_intersection_count);
      }
    },
    {
      label: "Negative NDVI change overlap (%)",
      getValue: function (route) {
        if (route.ndvi_change_data_coverage_percentage === 0) {
          return "Insufficient coverage";
        }

        return formatPercentage(
          route.negative_ndvi_change_overlap_percentage
        );
      }
    },
    {
      label: "Negative NDVI change overlap (m)",
      getValue: function (route) {
        if (route.ndvi_change_data_coverage_percentage === 0) {
          return "Insufficient coverage";
        }

        return formatMetres(
          route.negative_ndvi_change_overlap_length_metres
        );
      }
    },
    {
      label: "Mean NDVI change",
      getValue: function (route) {
        if (route.ndvi_change_data_coverage_percentage === 0) {
          return "Insufficient coverage";
        }

        return formatDecimal(route.mean_ndvi_change_along_route, 4);
      }
    },
    {
      label: "NDVI valid-data coverage (%)",
      getValue: function (route) {
        return formatPercentage(
          route.ndvi_change_data_coverage_percentage
        );
      }
    },
    {
      label: "Tree-cover data coverage (%)",
      getValue: function (route) {
        return formatPercentage(
          route.tree_cover_data_coverage_percentage
        );
      }
    },
    {
      label: "Steep-slope data coverage (%)",
      getValue: function (route) {
        return formatPercentage(
          route.steep_slope_data_coverage_percentage
        );
      }
    },
    {
      label: "Heuristic screening index (0-100)",
      getValue: function (route) {
        return formatScreeningIndex(route);
      }
    }
  ];

  return (
    <div className="redesign-comparison-wrapper">
      <div className="redesign-section-heading">
        <span className="map-topbar-label">ENVIRONMENTAL COMPARISON</span>
        <h4>Original Route and Generated Alternatives</h4>
        <p>
          Values come directly from the redesign engine response. Missing
          measurements are not shown as zero. The screening index is a
          heuristic comparison measure under documented weights, not
          measured environmental risk or a machine-learning prediction.
        </p>
      </div>

      <div className="route-comparison-table-scroll">
        <table className="route-comparison-table redesign-comparison-table">
          <thead>
            <tr>
              <th scope="col">Environmental indicator</th>

              {routes.map(function (route, index) {
                return (
                  <th
                    scope="col"
                    key={`${route.role}-${route.route_name}-${index}`}
                  >
                    <span
                      className="comparison-route-marker"
                      style={{
                        backgroundColor: getRedesignRouteColor(
                          route,
                          index,
                          routes
                        )
                      }}
                    />

                    {route.route_name ||
                      (route.role === "original"
                        ? "Original route"
                        : `Alternative ${index}`)}

                    <span className="redesign-route-role">
                      {route.role === "original"
                        ? "ORIGINAL"
                        : "GENERATED ALTERNATIVE"}
                    </span>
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
                      <td
                        key={`${route.role}-${route.route_name}-${index}`}
                      >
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
        The heuristic screening index combines tree-cover overlap, steep-slope
        overlap, negative NDVI change overlap and mapped river proximity on a
        provisional 0 to 100 scale. Lower values mean less mapped overlap or
        proximity under the documented weights. Route length is shown
        separately and is not part of the index. No route is certified safe,
        legally compliant or environmentally approved.
      </p>
    </div>
  );
}

function RedesignRankingSummary({ result }) {
  const ranking = result.ranking || {};
  const status = ranking.ranking_status;
  const winner = ranking.winner;
  const definition = ranking.screening_index_definition || {};
  const tradeoffs = Array.isArray(ranking.route_length_tradeoffs)
    ? ranking.route_length_tradeoffs
    : [];
  const winnerTradeoff = winner
    ? tradeoffs.find(function (item) {
        return (
          item.route_name === winner.route_name &&
          item.route_role === winner.route_role
        );
      })
    : null;

  return (
    <div className="redesign-ranking-panel">
      <div className="redesign-section-heading">
        <span className="map-topbar-label">CANDIDATE SELECTION</span>
        <h4>Lowest-Screening-Index Candidate</h4>
      </div>

      {status === "winner_selected" && winner ? (
        <div className="redesign-winner-card">
          <span className="redesign-winner-label">
            Backend-confirmed lowest-heuristic-screening-index candidate
          </span>
          <strong>{winner.route_name}</strong>
          <span>
            Screening index: {formatDecimal(winner.screening_index, 2)}
            {" | "}
            Route length: {formatMetres(winner.route_length_metres)}
          </span>

          {winnerTradeoff && (
            <span>
              Length trade-off vs original:{" "}
              {formatSignedMetres(
                winnerTradeoff.length_difference_from_original_metres
              )}{" "}
              ({formatSignedPercentage(
                winnerTradeoff.length_difference_from_original_percent
              )})
            </span>
          )}

          {ranking.reason && <p>{ranking.reason}</p>}
        </div>
      ) : (
        <div className="redesign-no-winner-card">
          <strong>No lowest-index candidate was selected.</strong>
          <p>
            {ranking.reason ||
              "The backend did not confirm a winner for these routes."}
          </p>

          {status === "tie" &&
            Array.isArray(ranking.tied_candidates) &&
            ranking.tied_candidates.length > 0 && (
              <p>
                Tied candidates: {ranking.tied_candidates.join(", ")}
              </p>
            )}
        </div>
      )}

      {Array.isArray(ranking.notes) && ranking.notes.length > 0 && (
        <ul className="redesign-ranking-notes">
          {ranking.notes.map(function (note) {
            return <li key={note}>{note}</li>;
          })}
        </ul>
      )}

      {definition.interpretation && (
        <p className="redesign-ranking-definition">
          {definition.name || "Heuristic screening index"}:{" "}
          {definition.interpretation}
        </p>
      )}
    </div>
  );
}

function RedesignEvidencePanel({ result }) {
  const configuration = result.configuration || {};
  const datasets = configuration.dataset_resolution || {};
  const coverage = configuration.coverage_summary || {};
  const ranking = result.ranking || {};
  const definition = ranking.screening_index_definition || {};
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const limitations = Array.isArray(result.limitations)
    ? result.limitations
    : [];
  const rankingNotes = Array.isArray(ranking.notes) ? ranking.notes : [];
  const routes = getRedesignRoutes(result);
  const coverageIssues = [];

  routes.forEach(function (route) {
    (route.screening_coverage_issues || []).forEach(function (issue) {
      const label = `${route.route_name || "Route"}: ${issue}`;

      if (!coverageIssues.includes(label)) {
        coverageIssues.push(label);
      }
    });
  });

  const datasetOrder = [
    { key: "tree_cover", label: "Tree cover" },
    { key: "steep_slope", label: "Steep slope (90 m)" },
    { key: "negative_ndvi_change", label: "Negative NDVI change" },
    { key: "river_proximity", label: "Mapped rivers (HydroRIVERS)" }
  ];

  const allDatasetLimitations = [];

  datasetOrder.forEach(function (entry) {
    const info = datasets[entry.key] || {};

    (info.limitations || []).forEach(function (item) {
      if (!allDatasetLimitations.includes(item)) {
        allDatasetLimitations.push(item);
      }
    });
  });

  return (
    <div className="redesign-evidence-panel">
      <div className="redesign-section-heading">
        <span className="map-topbar-label">
          EVIDENCE, COVERAGE AND LIMITATIONS
        </span>
        <h4>Datasets, Data Coverage and Interpretation Limits</h4>
      </div>

      <div className="redesign-dataset-grid">
        {datasetOrder.map(function (entry) {
          const info = datasets[entry.key];

          if (!info) {
            return (
              <div className="redesign-dataset-card" key={entry.key}>
                <strong>{entry.label}</strong>
                <span>Dataset metadata unavailable.</span>
              </div>
            );
          }

          const resolution = Array.isArray(info.raster_resolution_metres)
            ? info.raster_resolution_metres.join(" x ") + " m"
            : null;
          const observationDates = info.observation_dates || null;

          return (
            <div className="redesign-dataset-card" key={entry.key}>
              <strong>{entry.label}</strong>
              <span>
                Dataset:{" "}
                {info.source_file || info.source || "Unavailable"}
              </span>

              <span>
                Spatial resolution:{" "}
                {resolution ||
                  (entry.key === "river_proximity"
                    ? "Vector river lines (PostGIS)"
                    : "Unavailable")}
              </span>

              <span>
                Observation dates:{" "}
                {observationDates && observationDates.earlier
                  ? `${observationDates.earlier} to ${
                      observationDates.later || "later date"
                    }`
                  : "Not provided in this response"}
              </span>

              <span>
                Status:{" "}
                {info.available === false
                  ? "Unavailable" + (info.error ? ` (${info.error})` : "")
                  : "Available"}
              </span>
            </div>
          );
        })}
      </div>

      <div className="redesign-evidence-block">
        <h5>Data coverage</h5>
        <div className="redesign-coverage-grid">
          <div>
            <span>Boundary grid cells</span>
            <strong>
              {formatCount(coverage.boundary_grid_cell_count)}
            </strong>
          </div>

          <div>
            <span>Tree-cover coverage</span>
            <strong>
              {formatPercentage(coverage.tree_cover_coverage_percent)}
            </strong>
          </div>

          <div>
            <span>Steep-slope coverage</span>
            <strong>
              {formatPercentage(coverage.steep_slope_coverage_percent)}
            </strong>
          </div>

          <div>
            <span>NDVI-change coverage</span>
            <strong>
              {formatPercentage(coverage.ndvi_change_coverage_percent)}
            </strong>
          </div>

          <div>
            <span>Tree-cover missing cells</span>
            <strong>
              {formatCount(coverage.tree_cover_missing_cells)}
            </strong>
          </div>

          <div>
            <span>Steep-slope missing cells</span>
            <strong>
              {formatCount(coverage.steep_slope_missing_cells)}
            </strong>
          </div>

          <div>
            <span>NDVI-change missing cells</span>
            <strong>
              {formatCount(coverage.ndvi_change_missing_cells)}
            </strong>
          </div>

          <div>
            <span>River proximity available</span>
            <strong>
              {coverage.river_proximity_available ? "Yes" : "No"}
            </strong>
          </div>
        </div>

        {coverage.missing_raster_handling && (
          <p>{coverage.missing_raster_handling}</p>
        )}
      </div>

      <div className="redesign-evidence-block">
        <h5>Missing data warnings</h5>

        {warnings.length > 0 ? (
          <ul>
            {warnings.map(function (warning) {
              return <li key={warning}>{warning}</li>;
            })}
          </ul>
        ) : (
          <p>No missing-data warnings were returned for this run.</p>
        )}

        {coverageIssues.length > 0 && (
          <ul>
            {coverageIssues.map(function (issue) {
              return <li key={issue}>{issue}</li>;
            })}
          </ul>
        )}
      </div>

      <div className="redesign-evidence-block">
        <h5>Environmental analysis and ranking limitations</h5>
        <ul>
          <li>
            Slope is based on coarse 90 m data and is not suitable for
            precise road engineering.
          </li>
          <li>
            HydroRIVERS may omit smaller streams and local drainage
            channels.
          </li>
          <li>
            NDVI change compares two observation dates and does not prove
            vegetation removal, deforestation or environmental damage.
          </li>
          <li>
            The generated routes are preliminary screening alternatives,
            not engineered road alignments.
          </li>
          <li>
            No route is certified safe, legally compliant or
            environmentally approved.
          </li>

          {limitations.map(function (limitation) {
            return <li key={limitation}>{limitation}</li>;
          })}

          {allDatasetLimitations.map(function (limitation) {
            if (!limitations.includes(limitation)) {
              return <li key={limitation}>{limitation}</li>;
            }

            return null;
          })}

          {rankingNotes.map(function (note) {
            if (!limitations.includes(note)) {
              return <li key={note}>{note}</li>;
            }

            return null;
          })}
        </ul>
      </div>

      <div className="redesign-evidence-block">
        <h5>Ranking coverage rules</h5>
        <p>
          Minimum layer coverage:{" "}
          {formatPercentage(definition.minimum_layer_coverage_percent)}.
          Maximum coverage spread between routes:{" "}
          {formatPercentage(definition.maximum_layer_coverage_spread_percent)}
          . A winner is selected only when every route has adequate
          coverage for all layers and coverage is comparable.
        </p>
        {definition.formula && (
          <p>Heuristic screening index formula: {definition.formula}</p>
        )}
      </div>

      <p className="redesign-not-saved-note">
        {result.auto_saved === false
          ? "Generated alternatives are not saved automatically. Existing saved routes are not changed."
          : "Generated alternatives are kept separately from existing saved routes."}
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

  const [redesignSourceRouteId, setRedesignSourceRouteId] = useState("");
  const [redesignMaxAlternatives, setRedesignMaxAlternatives] = useState("3");
  const [redesignGridSize, setRedesignGridSize] = useState("10");
  const [redesignSlopeThreshold, setRedesignSlopeThreshold] = useState("15");
  const [redesignResult, setRedesignResult] = useState(null);
  const [redesignLoading, setRedesignLoading] = useState(false);
  const [redesignError, setRedesignError] = useState("");
  const [redesignAnalyst, setRedesignAnalyst] = useState(null);
  const [redesignAnalystLoading, setRedesignAnalystLoading] = useState(false);
  const [redesignAnalystError, setRedesignAnalystError] = useState("");
  const redesignRequestIdRef = useRef(0);
  const redesignAnalystRequestIdRef = useRef(0);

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

  const redesignSourceRoute =
    analysedRoutes.find(function (route) {
      return String(route.id) === String(redesignSourceRouteId);
    }) || null;
  const redesignMapRoutes = getRedesignMapRoutes(redesignResult);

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
    if (!visibleLayers.vegetation || treeCoverRaster) {
      return undefined;
    }

    let active = true;

    Promise.resolve()
      .then(function () {
        if (active) {
          setTreeCoverLoading(true);
          setTreeCoverError("");
        }

        return loadTreeCoverGeoraster();
      })
      .then(function (raster) {
        if (active) {
          setTreeCoverRaster(raster);
          setTreeCoverError("");
        }
      })
      .catch(function (error) {
        if (active) {
          setTreeCoverError(
            error.message ||
              "Unable to load the tree-cover GeoTIFF."
          );
        }
      })
      .finally(function () {
        if (active) {
          setTreeCoverLoading(false);
        }
      });

    return function () {
      active = false;
    };
  }, [visibleLayers.vegetation, treeCoverRaster]);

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
          parsedBoundary &&
          typeof parsedBoundary === "object" &&
          Array.isArray(parsedBoundary.points) &&
          parsedBoundary.points.length >= 3
        ) {
          setPoints(parsedBoundary.points);
          setBoundaryFinished(true);
          setDrawing(false);

          if (isValidProjectId(parsedBoundary.projectId)) {
            setSelectedProjectId(
              String(parsedBoundary.projectId).trim()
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

  function clearRedesignAnalystState() {
    redesignAnalystRequestIdRef.current += 1;
    setRedesignAnalyst(null);
    setRedesignAnalystLoading(false);
    setRedesignAnalystError("");
  }

  function resetRedesignState() {
    redesignRequestIdRef.current += 1;
    clearRedesignAnalystState();
    setRedesignSourceRouteId("");
    setRedesignResult(null);
    setRedesignError("");
    setRedesignLoading(false);
  }

  function handleRedesignSourceChange(event) {
    const nextRouteId = event.target.value;
    redesignRequestIdRef.current += 1;
    clearRedesignAnalystState();
    setRedesignSourceRouteId(nextRouteId);
    setRedesignResult(null);
    setRedesignError("");
    setRedesignLoading(false);
  }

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
    resetRedesignState();
    setSelectedProjectId("");
    setPoints([]);
    setDrawing(false);
    setBoundaryFinished(false);
    setRoutePoints([]);
    setRouteDrawing(false);
    setAnalysedRoutes([]);
    setRouteNameHistory([]);

    clearBoundaryStorage();
  }

  function startDrawing() {
    resetRedesignState();
    setSelectedProjectId("");
    setAnalysedRoutes([]);
    setRouteNameHistory([]);
    setRouteDrawing(false);
    setRoutePoints([]);
    setPoints([]);
    setBoundaryFinished(false);
    setDrawing(true);

    clearBoundaryStorage();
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

      if (!savedProject || !isValidProjectId(savedProject.id)) {
        throw new Error(
          "The backend did not return a valid saved project ID."
        );
      }

      setSavedProjects(function (previous) {
        return [savedProject, ...previous];
      });

      resetRedesignState();
      setSelectedProjectId(String(savedProject.id));

      syncBoundaryToStorage({
        projectId: savedProject.id,
        points: points,
        region: savedProject.region,
        createdAt: savedProject.created_at
      });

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
    resetRedesignState();
    setPoints([]);
    setBoundaryFinished(false);
    setDrawing(false);
    setRoutePoints([]);
    setRouteDrawing(false);
    setAnalysedRoutes([]);
    setRouteNameHistory([]);
    setSearchError("");

    if (!projectId) {
      setSelectedProjectId("");
      clearBoundaryStorage();
      return;
    }

    if (!isValidProjectId(projectId)) {
      setSelectedProjectId("");
      clearBoundaryStorage();
      setSearchError("The selected project ID is invalid.");
      return;
    }

    const normalizedProjectId = String(projectId).trim();

    const project = savedProjects.find(function (item) {
      return (
        isValidProjectId(item?.id) &&
        String(item.id).trim() === normalizedProjectId
      );
    });

    if (!project || !project.boundary) {
      setSelectedProjectId("");
      clearBoundaryStorage();
      setSearchError(
        "The selected project could not be loaded because its boundary is missing."
      );
      return;
    }

    setSelectedProjectId(String(project.id));
    setProjectName(project.name || "Wayanad Development Project");

    const geometry = project.boundary;
    let ring;

    if (geometry.type === "Polygon") {
      ring = geometry.coordinates[0];
    } else if (geometry.type === "MultiPolygon") {
      ring = geometry.coordinates[0][0];
    } else {
      clearBoundaryStorage();
      setSearchError("Unsupported project boundary geometry.");
      return;
    }

    if (!Array.isArray(ring) || ring.length < 4) {
      clearBoundaryStorage();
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

    syncBoundaryToStorage({
      projectId: project.id,
      points: restoredPoints,
      region: project.region,
      createdAt: project.created_at
    });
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
    resetRedesignState();
    setAnalysedRoutes([]);
    setRoutePoints([]);
    setRouteDrawing(false);
    setRouteName("Route 1");
    setSearchError("");
  }

  async function generateRedesignAlternatives() {
    if (redesignLoading) {
      return;
    }

    if (!selectedProjectId) {
      setRedesignError(
        "Select a saved project before generating alternatives."
      );
      return;
    }

    if (!redesignSourceRoute) {
      setRedesignError(
        "Select a saved source route before generating alternatives."
      );
      return;
    }

    const maxAlternatives = Number(redesignMaxAlternatives);
    const gridSize = Number(redesignGridSize);
    const slopeThreshold = Number(redesignSlopeThreshold);

    if (
      !Number.isInteger(maxAlternatives) ||
      maxAlternatives < 1 ||
      maxAlternatives > 3
    ) {
      setRedesignError(
        "Maximum alternatives must be an integer between 1 and 3."
      );
      return;
    }

    if (
      !Number.isFinite(gridSize) ||
      gridSize < 5 ||
      gridSize > 100
    ) {
      setRedesignError(
        "Grid size must be between 5 and 100 metres."
      );
      return;
    }

    if (
      !Number.isFinite(slopeThreshold) ||
      slopeThreshold < 0 ||
      slopeThreshold > 90
    ) {
      setRedesignError(
        "Slope threshold must be between 0 and 90 degrees."
      );
      return;
    }

    const requestId = redesignRequestIdRef.current + 1;
    redesignRequestIdRef.current = requestId;

    clearRedesignAnalystState();
    setRedesignLoading(true);
    setRedesignError("");
    setRedesignResult(null);

    try {
      const result = await generateRouteRedesign(
        selectedProjectId,
        redesignSourceRoute.id,
        {
          max_alternatives: maxAlternatives,
          grid_size_metres: gridSize,
          slope_threshold_degrees: slopeThreshold
        }
      );

      if (requestId !== redesignRequestIdRef.current) {
        return;
      }

      setRedesignResult(result);
    } catch (error) {
      if (requestId !== redesignRequestIdRef.current) {
        return;
      }

      setRedesignResult(null);
      setRedesignError(
        error.message || "Route redesign failed. Try again later."
      );
    } finally {
      if (requestId === redesignRequestIdRef.current) {
        setRedesignLoading(false);
      }
    }
  }

  async function generateRedesignAnalyst() {
    if (redesignAnalystLoading || redesignLoading) {
      return;
    }

    if (!redesignResult) {
      setRedesignAnalystError(
        "Generate alternative corridors before requesting an AI environmental analysis."
      );
      return;
    }

    const projectId =
      redesignResult.project_id ?? selectedProjectId;
    const sourceRouteId =
      redesignResult.source_route?.route_id ??
      redesignResult.source_route?.id;
    const configuration = redesignResult.configuration || {};

    if (
      projectId === null ||
      projectId === undefined ||
      projectId === "" ||
      sourceRouteId === null ||
      sourceRouteId === undefined ||
      sourceRouteId === ""
    ) {
      setRedesignAnalystError(
        "The current redesign result has no source route to analyse."
      );
      return;
    }

    const requestId = redesignAnalystRequestIdRef.current + 1;
    redesignAnalystRequestIdRef.current = requestId;

    setRedesignAnalystLoading(true);
    setRedesignAnalystError("");
    setRedesignAnalyst(null);

    try {
      const result = await generateRouteRedesign(
        projectId,
        sourceRouteId,
        {
          include_analyst: true,
          max_alternatives:
            configuration.max_alternatives_requested,
          grid_size_metres: configuration.grid_size_metres,
          slope_threshold_degrees:
            configuration.slope_threshold_degrees
        }
      );

      if (requestId !== redesignAnalystRequestIdRef.current) {
        return;
      }

      if (!result || !result.ai_analyst) {
        throw new Error(
          "The analyst response did not include an explanation."
        );
      }

      setRedesignAnalyst(result.ai_analyst);
      // Keep the displayed deterministic measurements and ranking unchanged.
      // Attach the analyst response only for reference.
      setRedesignResult(function (previous) {
        if (!previous) {
          return previous;
        }

        return {
          ...previous,
          ai_analyst: result.ai_analyst
        };
      });
    } catch (error) {
      if (requestId !== redesignAnalystRequestIdRef.current) {
        return;
      }

      setRedesignAnalystError(
        error.message ||
          "AI environmental analysis failed. The deterministic comparison is unchanged."
      );
    } finally {
      if (requestId === redesignAnalystRequestIdRef.current) {
        setRedesignAnalystLoading(false);
      }
    }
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
                : treeCoverLoading && visibleLayers.vegetation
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

              {redesignMapRoutes.map(function (mapRoute) {
                const route = mapRoute.route || {};
                const isOriginal = route.role === "original";
                const screeningIndexText =
                  route.screening_index !== null &&
                  route.screening_index !== undefined &&
                  Number.isFinite(Number(route.screening_index))
                    ? formatDecimal(route.screening_index, 2)
                    : route.screening_coverage_adequate === false
                      ? "Insufficient coverage"
                      : "Unavailable";

                return (
                  <React.Fragment key={mapRoute.key}>
                    {isOriginal && (
                      <Polyline
                        positions={mapRoute.points}
                        pathOptions={{
                          color: "#0f172a",
                          weight: 12,
                          opacity: 0.7,
                          interactive: false
                        }}
                      />
                    )}

                    <Polyline
                      positions={mapRoute.points}
                      pathOptions={{
                        color: mapRoute.color,
                        weight: isOriginal ? 7 : 5,
                        opacity: 1
                      }}
                    >
                      <Popup>
                        <strong>{mapRoute.label}</strong>
                        <br />
                        {mapRoute.roleLabel}
                        {route.profile && route.profile.name ? (
                          <>
                            <br />
                            Cost profile: {route.profile.name}
                          </>
                        ) : null}
                        <br />
                        Route length: {formatMetres(route.route_length_metres)}
                        <br />
                        Tree cover:{" "}
                        {formatPercentage(
                          route.tree_cover_overlap_percentage
                        )}
                        <br />
                        Steep slope:{" "}
                        {formatPercentage(
                          route.steep_slope_overlap_percentage
                        )}
                        <br />
                        Screening index: {screeningIndexText}
                      </Popup>
                    </Polyline>
                  </React.Fragment>
                );
              })}
            </MapContainer>

            {redesignMapRoutes.length > 0 && (
              <div
                className="redesign-map-legend"
                aria-label="Redesign route legend"
              >
                <strong>Redesign Studio routes</strong>

                {redesignMapRoutes.map(function (mapRoute) {
                  return (
                    <div
                      className="redesign-legend-item"
                      key={mapRoute.key}
                    >
                      <span
                        className="redesign-legend-line"
                        style={{
                          backgroundColor: mapRoute.color,
                          height:
                            mapRoute.route.role === "original"
                              ? "5px"
                              : "4px"
                        }}
                      />
                      <span>{mapRoute.label}</span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="map-instruction">
              <MapPin size={15} />

              {routeDrawing
                ? "Click on the map to add proposed road route points"
                : drawing
                  ? "Click on the map to add development boundary points"
                  : "Choose Draw Boundary or Draw Proposed Route to begin"}
            </div>
          </div>

          <section
            className="redesign-studio-section"
            aria-labelledby="redesign-studio-title"
          >
            <div className="redesign-studio-header">
              <div>
                <span className="map-topbar-label">
                  ROAD REDESIGN STUDIO
                </span>
                <h3 id="redesign-studio-title">
                  Environmental-Aware Road Redesign Studio
                </h3>
                <p>
                  Generate preliminary alternative corridors for a saved
                  route. The engine searches for alternative corridors
                  using mapped tree-cover, steep-slope, negative NDVI
                  change and mapped river proximity cost surfaces.
                </p>
              </div>

              <span className="redesign-studio-badge">
                SCREENING PROTOTYPE
              </span>
            </div>

            <div className="redesign-controls-grid">
              <div className="redesign-control redesign-control-wide">
                <label htmlFor="redesign-source-route">
                  Source saved route
                </label>
                <select
                  id="redesign-source-route"
                  className="map-project-name-input"
                  value={redesignSourceRouteId}
                  onChange={handleRedesignSourceChange}
                  disabled={
                    !selectedProjectId ||
                    loadingRoutes ||
                    redesignLoading
                  }
                >
                  <option value="">
                    {!selectedProjectId
                      ? "Select a saved project first"
                      : loadingRoutes
                        ? "Loading saved routes..."
                        : analysedRoutes.length === 0
                          ? "No saved routes for this project"
                          : "Select a saved route"}
                  </option>

                  {analysedRoutes.map(function (route) {
                    return (
                      <option key={route.id} value={String(route.id)}>
                        {route.name} (Route ID: {route.id})
                      </option>
                    );
                  })}
                </select>

                <span className="redesign-control-help">
                  {redesignSourceRoute
                    ? `Selected route: ${redesignSourceRoute.name} | Route ID: ${redesignSourceRoute.id}`
                    : "Select the saved route to use as the redesign source."}
                </span>
              </div>

              <div className="redesign-control">
                <label htmlFor="redesign-max-alternatives">
                  Maximum alternatives
                </label>
                <select
                  id="redesign-max-alternatives"
                  className="map-project-name-input"
                  value={redesignMaxAlternatives}
                  onChange={function (event) {
                    setRedesignMaxAlternatives(event.target.value);
                  }}
                  disabled={redesignLoading}
                >
                  <option value="1">1 alternative</option>
                  <option value="2">2 alternatives</option>
                  <option value="3">3 alternatives</option>
                </select>
              </div>

              <div className="redesign-control">
                <label htmlFor="redesign-grid-size">
                  Grid size (metres)
                </label>
                <input
                  id="redesign-grid-size"
                  className="map-project-name-input"
                  type="number"
                  min="5"
                  max="100"
                  step="5"
                  value={redesignGridSize}
                  onChange={function (event) {
                    setRedesignGridSize(event.target.value);
                  }}
                  disabled={redesignLoading}
                />
              </div>

              <div className="redesign-control">
                <label htmlFor="redesign-slope-threshold">
                  Slope threshold (degrees)
                </label>
                <input
                  id="redesign-slope-threshold"
                  className="map-project-name-input"
                  type="number"
                  min="0"
                  max="90"
                  step="1"
                  value={redesignSlopeThreshold}
                  onChange={function (event) {
                    setRedesignSlopeThreshold(event.target.value);
                  }}
                  disabled={redesignLoading}
                />
              </div>
            </div>

            <div className="redesign-actions-row">
              <button
                type="button"
                className="redesign-generate-button"
                onClick={generateRedesignAlternatives}
                disabled={
                  !selectedProjectId ||
                  !redesignSourceRoute ||
                  redesignLoading ||
                  loadingRoutes
                }
              >
                <Activity size={17} />
                {redesignLoading
                  ? "Generating alternative corridors..."
                  : "Generate Alternative Corridors"}
              </button>
            </div>

            <p className="redesign-engine-note">
              The engine searches for alternative corridors on a grid inside
              the saved project boundary using environmental cost surfaces.
              Generated routes preserve the original endpoints, are shown
              separately from saved routes and are not saved automatically.
            </p>

            {redesignError && (
              <div className="redesign-error" role="alert">
                <AlertTriangle size={17} />
                <span>{redesignError}</span>
              </div>
            )}

            {redesignLoading && (
              <div className="redesign-loading" role="status">
                <span
                  className="redesign-loading-spinner"
                  aria-hidden="true"
                />
                Generating alternative corridors for the selected route. This
                can take a few seconds...
              </div>
            )}

            {!redesignLoading && !redesignResult && !redesignError && (
              <div className="redesign-empty-status">
                {!selectedProjectId
                  ? "Select a saved database project to load its saved routes."
                  : analysedRoutes.length === 0
                    ? "This project has no saved routes to redesign yet."
                    : "Select a source route and select Generate Alternative Corridors to start."}
              </div>
            )}

            {redesignResult && (
              <div className="redesign-results">
                <div className="redesign-result-banner">
                  <div>
                    <span className="map-topbar-label">
                      REDESIGN RESULT
                    </span>
                    <strong>
                      {redesignResult.status ===
                      "route_redesign_completed"
                        ? `${(redesignResult.alternatives || []).length} alternative corridor${
                            (redesignResult.alternatives || []).length === 1
                              ? ""
                              : "s"
                          } generated`
                        : "No distinct alternative corridors generated"}
                    </strong>
                    <p>
                      Source route:{" "}
                      {redesignResult.source_route?.route_name ||
                        "Unavailable"}{" "}
                      (Route ID:{" "}
                      {redesignResult.source_route?.route_id ??
                        "Unavailable"}
                      ) | Grid:{" "}
                      {formatDecimal(
                        redesignResult.configuration?.grid_size_metres,
                        1
                      )}{" "}
                      m | Slope threshold:{" "}
                      {formatDecimal(
                        redesignResult.configuration
                          ?.slope_threshold_degrees,
                        1
                      )}{" "}
                      degrees | Runtime:{" "}
                      {formatDecimal(
                        redesignResult.runtime_seconds,
                        2
                      )}{" "}
                      s
                    </p>
                  </div>

                  <span className="redesign-auto-saved">
                    {redesignResult.auto_saved === false
                      ? "NOT AUTO-SAVED"
                      : "READ-ONLY"}
                  </span>
                </div>

                {(!redesignResult.alternatives ||
                  redesignResult.alternatives.length === 0) && (
                  <div className="redesign-no-alternatives" role="status">
                    <strong>
                      No distinct alternative corridors were generated for
                      this route.
                    </strong>
                    <p>
                      {redesignResult.ranking?.reason ||
                        "The backend returned no alternative corridors. The original route is shown for reference."}
                    </p>
                  </div>
                )}

                <div className="redesign-analyst-action-card">
                  <div>
                    <span className="map-topbar-label">
                      OPTIONAL AI ENVIRONMENTAL ANALYSIS
                    </span>
                    <p>
                      Request an evidence-grounded explanation of this
                      redesign result. The analyst uses only the measurements
                      and metadata above. It cannot change the routes,
                      measurements, screening indices or ranking. If the AI
                      provider is unavailable, a deterministic evidence-based
                      fallback is returned and labelled.
                    </p>
                  </div>

                  <button
                    type="button"
                    className="redesign-analyst-button"
                    onClick={generateRedesignAnalyst}
                    disabled={
                      redesignAnalystLoading || redesignLoading
                    }
                  >
                    <Activity size={16} />
                    {redesignAnalystLoading
                      ? "Generating explanation..."
                      : "AI Environmental Analysis"}
                  </button>
                </div>

                {redesignAnalystError && (
                  <div className="redesign-error" role="alert">
                    <AlertTriangle size={17} />
                    <span>{redesignAnalystError}</span>
                  </div>
                )}

                {redesignAnalystLoading && (
                  <div className="redesign-loading" role="status">
                    <span
                      className="redesign-loading-spinner"
                      aria-hidden="true"
                    />
                    Generating the optional evidence-grounded environmental
                    analysis. The measured comparison stays available.
                  </div>
                )}

                {redesignAnalyst && (
                  <RedesignAnalystPanel analyst={redesignAnalyst} />
                )}

                <RedesignComparisonTable result={redesignResult} />
                <RedesignRankingSummary result={redesignResult} />
                <RedesignEvidencePanel result={redesignResult} />
              </div>
            )}
          </section>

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
