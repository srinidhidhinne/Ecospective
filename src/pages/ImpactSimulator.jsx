
import React, { useState } from "react";
import {
  Activity,
  TreePine,
  Mountain,
  Waves,
  Construction,
  Route,
  Building2,
  AlertTriangle,
  Info,
  CheckCircle,
  Loader,
  TrendingUp
} from "lucide-react";

import { loadGeoTiff } from "../utils/loadGeoTiff";
import "./ImpactSimulator.css";

const activities = [
  {
    name: "Road Construction",
    icon: Route,
    description:
      "Assess environmental impacts caused by constructing a new road."
  },
  {
    name: "Building Construction",
    icon: Building2,
    description:
      "Assess impacts caused by residential or commercial development."
  },
  {
    name: "Mining Activity",
    icon: Construction,
    description:
      "Assess potential terrain and vegetation disturbance."
  }
];

const DATA_FILES = {
  tree: "/data/Wayanad_TreeCover_Aligned.tif",
  slope: "/data/Wayanad_Slope_Corrected.tif",
  dem: "/data/Wayanad_Clipped_DEM.tif",
  aspect: "/data/Wayanad_Aspect_Corrected.tif"
};

// WGS84 longitude/latitude to UTM Zone 43N.
function lonLatToUTM43(lon, lat) {
  const a = 6378137;
  const e2 = 0.00669438;
  const k0 = 0.9996;
  const ep2 = e2 / (1 - e2);

  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const lonOrigin = (75 * Math.PI) / 180;

  const N =
    a / Math.sqrt(1 - e2 * Math.sin(latRad) ** 2);

  const T = Math.tan(latRad) ** 2;
  const C = ep2 * Math.cos(latRad) ** 2;
  const A = Math.cos(latRad) * (lonRad - lonOrigin);

  const M =
    a *
    (
      (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) *
        latRad -
      (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) *
        Math.sin(2 * latRad) +
      (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) *
        Math.sin(4 * latRad) -
      (35 * e2 ** 3 / 3072) * Math.sin(6 * latRad)
    );

  const easting =
    k0 *
      N *
      (
        A +
        (1 - T + C) * A ** 3 / 6 +
        (5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) *
          A ** 5 / 120
      ) +
    500000;

  const northing =
    k0 *
    (
      M +
      N *
        Math.tan(latRad) *
        (
          A ** 2 / 2 +
          (5 - T + 9 * C + 4 * C ** 2) * A ** 4 / 24 +
          (61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) *
            A ** 6 / 720
        )
    );

  return [easting, northing];
}

// Polygon coordinates used by this file are [latitude, longitude].
function getRasterPolygon(polygon, crs) {
  if (crs === "EPSG:4326" || crs === "EPSG:4269") {
    return polygon.map(([lat, lon]) => [lon, lat]);
  }

  if (crs === "EPSG:32643") {
    return polygon.map(([lat, lon]) => {
      const [easting, northing] = lonLatToUTM43(lon, lat);
      return [easting, northing];
    });
  }

  throw new Error(
    `Unsupported raster coordinate system: ${crs || "Unknown"}`
  );
}

function getPolygonBounds(points) {
  const latitudes = points.map(point => Number(point[0]));
  const longitudes = points.map(point => Number(point[1]));

  return [
    Math.min(...longitudes),
    Math.min(...latitudes),
    Math.max(...longitudes),
    Math.max(...latitudes)
  ];
}

function isValidRasterValue(value, noData) {
  if (!Number.isFinite(value)) return false;

  if (noData !== null && noData !== undefined) {
    if (value === Number(noData)) return false;
  }

  return true;
}

/*
 * Clip a polygon against an axis-aligned rectangle.
 * Coordinates are [x, y].
 */
function clipPolygonToRectangle(polygon, xMin, yMin, xMax, yMax) {
  let output = polygon.map(point => [point[0], point[1]]);

  const boundaries = [
    {
      inside: point => point[0] >= xMin,
      intersect: (a, b) => {
        const t = (xMin - a[0]) / (b[0] - a[0]);
        return [xMin, a[1] + t * (b[1] - a[1])];
      }
    },
    {
      inside: point => point[0] <= xMax,
      intersect: (a, b) => {
        const t = (xMax - a[0]) / (b[0] - a[0]);
        return [xMax, a[1] + t * (b[1] - a[1])];
      }
    },
    {
      inside: point => point[1] >= yMin,
      intersect: (a, b) => {
        const t = (yMin - a[1]) / (b[1] - a[1]);
        return [a[0] + t * (b[0] - a[0]), yMin];
      }
    },
    {
      inside: point => point[1] <= yMax,
      intersect: (a, b) => {
        const t = (yMax - a[1]) / (b[1] - a[1]);
        return [a[0] + t * (b[1] - a[1]), yMax];
      }
    }
  ];

  for (const boundary of boundaries) {
    if (output.length === 0) break;

    const input = output;
    output = [];

    let previous = input[input.length - 1];
    let previousInside = boundary.inside(previous);

    for (const current of input) {
      const currentInside = boundary.inside(current);

      if (currentInside) {
        if (!previousInside) {
          output.push(boundary.intersect(previous, current));
        }
        output.push(current);
      } else if (previousInside) {
        output.push(boundary.intersect(previous, current));
      }

      previous = current;
      previousInside = currentInside;
    }
  }

  return output;
}

function polygonAreaInSquareMeters(points, crs) {
  if (!points || points.length < 3) return 0;

  let projectedPoints;

  if (crs === "EPSG:32643") {
    projectedPoints = points;
  } else if (crs === "EPSG:4326" || crs === "EPSG:4269") {
    projectedPoints = points.map(([lon, lat]) =>
      lonLatToUTM43(lon, lat)
    );
  } else {
    throw new Error(
      `Cannot calculate area for unsupported CRS: ${crs || "Unknown"}`
    );
  }

  let twiceArea = 0;

  for (let i = 0; i < projectedPoints.length; i++) {
    const current = projectedPoints[i];
    const next = projectedPoints[(i + 1) % projectedPoints.length];

    twiceArea +=
      current[0] * next[1] -
      next[0] * current[1];
  }

  return Math.abs(twiceArea) / 2;
}

function getCellIntersectionArea(
  rasterPolygon,
  xMin,
  yMin,
  xMax,
  yMax,
  crs
) {
  const clippedPolygon = clipPolygonToRectangle(
    rasterPolygon,
    xMin,
    yMin,
    xMax,
    yMax
  );

  if (clippedPolygon.length < 3) return 0;

  return polygonAreaInSquareMeters(clippedPolygon, crs);
}

function analyseRaster(
  raster,
  polygon,
  type,
  maxSamples = 1000000
) {
  const {
    values,
    width,
    height,
    nativeBounds,
    noData,
    crs
  } = raster;

  if (
    !values ||
    !width ||
    !height ||
    values.length < width * height
  ) {
    throw new Error("Raster data is incomplete or invalid.");
  }

  if (!nativeBounds || nativeBounds.length !== 4) {
    throw new Error("Raster coordinate bounds are unavailable.");
  }

  const rasterPolygon = getRasterPolygon(polygon, crs);
  const [minX, minY, maxX, maxY] = nativeBounds;

  const xStep = (maxX - minX) / width;
  const yStep = (maxY - minY) / height;

  if (
    !Number.isFinite(xStep) ||
    !Number.isFinite(yStep) ||
    xStep <= 0 ||
    yStep <= 0
  ) {
    throw new Error("Invalid raster pixel dimensions.");
  }

  const totalPixels = width * height;

  const blockSize =
    type === "tree"
      ? Math.max(
          1,
          Math.ceil(Math.sqrt(totalPixels / maxSamples))
        )
      : 1;

  const result = {
    validPixels: 0,
    sampledPixels: 0,
    estimatedArea: 0,
    weightedValueSum: 0,
    min: Infinity,
    max: -Infinity,
    treeArea: 0,
    gentleArea: 0,
    moderateArea: 0,
    steepArea: 0,
    aspectDirections: {}
  };

  const directions = [
    "North",
    "North-East",
    "East",
    "South-East",
    "South",
    "South-West",
    "West",
    "North-West"
  ];

  for (let row = 0; row < height; row += blockSize) {
    for (let col = 0; col < width; col += blockSize) {
      const actualRows = Math.min(blockSize, height - row);
      const actualCols = Math.min(blockSize, width - col);

      const sampleRow = row + Math.floor(actualRows / 2);
      const sampleCol = col + Math.floor(actualCols / 2);

      const cellXMin = minX + col * xStep;
      const cellXMax = minX + (col + actualCols) * xStep;

      const cellYMax = maxY - row * yStep;
      const cellYMin = maxY - (row + actualRows) * yStep;

      const overlapArea = getCellIntersectionArea(
        rasterPolygon,
        cellXMin,
        cellYMin,
        cellXMax,
        cellYMax,
        crs
      );

      if (overlapArea <= 0) continue;

      const index = sampleRow * width + sampleCol;
      const value = Number(values[index]);

      if (!isValidRasterValue(value, noData)) {
        continue;
      }

      result.validPixels += actualRows * actualCols;
      result.sampledPixels += 1;
      result.estimatedArea += overlapArea;
      result.weightedValueSum += value * overlapArea;

      result.min = Math.min(result.min, value);
      result.max = Math.max(result.max, value);

      if (type === "tree" && value === 1) {
        result.treeArea += overlapArea;
      }

      if (type === "slope") {
        if (value < 15) {
          result.gentleArea += overlapArea;
        } else if (value <= 30) {
          result.moderateArea += overlapArea;
        } else {
          result.steepArea += overlapArea;
        }
      }

      if (
        type === "aspect" &&
        value >= 0 &&
        value <= 360
      ) {
        const directionIndex =
          Math.round(value / 45) % 8;

        const direction = directions[directionIndex];

        result.aspectDirections[direction] =
          (result.aspectDirections[direction] || 0) +
          overlapArea;
      }
    }
  }

  if (result.validPixels === 0 || result.estimatedArea <= 0) {
    throw new Error(
      "No valid raster pixels overlap the project boundary."
    );
  }

  result.mean =
    result.weightedValueSum / result.estimatedArea;

  if (result.min === Infinity) result.min = null;
  if (result.max === -Infinity) result.max = null;

  return {
    ...result,
    downsampled: blockSize > 1,
    blockSize,
    crs
  };
}

function formatNumber(value, digits = 2) {
  if (
    value === null ||
    value === undefined ||
    !Number.isFinite(value)
  ) {
    return "Unavailable";
  }

  return Number(value).toLocaleString("en-IN", {
    maximumFractionDigits: digits
  });
}

function getErrorMessage(reason) {
  if (reason instanceof Error) return reason.message;
  return String(reason || "Unknown error");
}

/*
 * Rule-based environmental sensitivity estimator.
 *
 * Tree-cover exposure contributes 60%.
 * Area with slope above 30 degrees contributes 40%.
 *
 * This is a screening heuristic, not a trained ML model
 * or a probability of environmental damage.
 */
function calculateSensitivity(findings) {
  if (!findings.tree || !findings.slope) {
    return {
      available: false,
      reason:
        "Both tree-cover and slope data are required to calculate the sensitivity index."
    };
  }

  const treeArea = findings.tree.estimatedArea;
  const slopeArea = findings.slope.estimatedArea;

  if (treeArea <= 0 || slopeArea <= 0) {
    return {
      available: false,
      reason: "Insufficient valid raster coverage."
    };
  }

  const treePercentage =
    (findings.tree.treeArea / treeArea) * 100;

  const steepSlopePercentage =
    (findings.slope.steepArea / slopeArea) * 100;

  if (
    !Number.isFinite(treePercentage) ||
    !Number.isFinite(steepSlopePercentage)
  ) {
    return {
      available: false,
      reason: "The environmental indicators could not be calculated."
    };
  }

  const score = Math.round(
    0.6 * treePercentage +
    0.4 * steepSlopePercentage
  );

  let category;

  if (score < 33) {
    category = "Low";
  } else if (score < 66) {
    category = "Moderate";
  } else {
    category = "High";
  }

  const recommendations = [];

  if (treePercentage >= 50) {
    recommendations.push(
      "The mapped boundary has substantial tree-cover overlap. Examine alternatives that avoid tree-covered areas and obtain an appropriate ecological assessment."
    );
  } else {
    recommendations.push(
      "Review tree-cover patches within the proposed boundary before finalising the development footprint."
    );
  }

  if (steepSlopePercentage >= 10) {
    recommendations.push(
      "A notable portion of the analysed area has slopes above 30 degrees. Obtain detailed terrain and slope-stability assessment before construction."
    );
  } else {
    recommendations.push(
      "Review local terrain conditions and drainage before finalising construction plans."
    );
  }

  recommendations.push(
    "Check watercourses, protected areas and hazard information separately; these are not included in this index."
  );

  return {
    available: true,
    score,
    category,
    method: "Rule-based environmental sensitivity screening",
    modelType: "Weighted indicator heuristic",
    weights: {
      treeCoverPercentage: 60,
      steepSlopePercentage: 40
    },
    indicators: {
      treeCoverPercentage: Number(treePercentage.toFixed(2)),
      steepSlopePercentage: Number(
        steepSlopePercentage.toFixed(2)
      )
    },
    recommendations,
    limitations: [
      "The score is a screening index, not a probability of environmental damage.",
      "Weights and category thresholds are heuristic assumptions and have not been calibrated against observed environmental outcomes.",
      "Tree-cover overlap does not establish actual tree removal.",
      "The index does not include water proximity, biodiversity, protected areas, landslide susceptibility or construction methods.",
      "Terrain data resolution limits interpretation for small development boundaries."
    ]
  };
}

function ImpactSimulator() {
  const [activity, setActivity] = useState("Road Construction");
  const [projectName, setProjectName] = useState("");
  const [description, setDescription] = useState("");
  const [assessment, setAssessment] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const selectedActivity = activities.find(
    item => item.name === activity
  );

  async function runAssessment(event) {
    event.preventDefault();

    setError("");
    setAssessment(null);

    const savedBoundary = localStorage.getItem(
      "ecospectiveDevelopmentBoundary"
    );

    if (!savedBoundary) {
      setError(
        "No development boundary found. Draw and save your project boundary in Map Explorer first."
      );
      return;
    }

    let boundary;

    try {
      boundary = JSON.parse(savedBoundary);
    } catch {
      setError(
        "The saved boundary could not be read. Please draw it again."
      );
      return;
    }

    const polygon = boundary.points;

    if (
      !Array.isArray(polygon) ||
      polygon.length < 3 ||
      polygon.some(
        point =>
          !Array.isArray(point) ||
          point.length < 2 ||
          !Number.isFinite(Number(point[0])) ||
          !Number.isFinite(Number(point[1]))
      )
    ) {
      setError(
        "The saved boundary is invalid. Please draw and save it again."
      );
      return;
    }

    setLoading(true);

    try {
      const geoBounds = getPolygonBounds(polygon);

      const [
        treeResult,
        slopeResult,
        demResult,
        aspectResult
      ] = await Promise.allSettled([
        loadGeoTiff(DATA_FILES.tree, { geoBounds }),
        loadGeoTiff(DATA_FILES.slope, { geoBounds }),
        loadGeoTiff(DATA_FILES.dem, { geoBounds }),
        loadGeoTiff(DATA_FILES.aspect, { geoBounds })
      ]);

      const findings = {};
      const errors = [];

      const rasterJobs = [
        {
          name: "tree",
          label: "Tree cover",
          result: treeResult,
          type: "tree"
        },
        {
          name: "slope",
          label: "Slope",
          result: slopeResult,
          type: "slope"
        },
        {
          name: "elevation",
          label: "Elevation",
          result: demResult,
          type: "dem"
        },
        {
          name: "aspect",
          label: "Aspect",
          result: aspectResult,
          type: "aspect"
        }
      ];

      for (const job of rasterJobs) {
        if (job.result.status !== "fulfilled") {
          errors.push(
            `${job.label}: ${getErrorMessage(job.result.reason)}`
          );
          continue;
        }

        try {
          findings[job.name] = analyseRaster(
            job.result.value,
            polygon,
            job.type
          );
        } catch (err) {
          errors.push(`${job.label}: ${getErrorMessage(err)}`);
        }
      }

      const polygonArea =
        Number(boundary.areaSquareMeters) ||
        Number(boundary.areaHectares) * 10000 ||
        null;

      const treeCoverPercentage =
        findings.tree &&
        findings.tree.estimatedArea > 0
          ? (
              findings.tree.treeArea /
              findings.tree.estimatedArea
            ) * 100
          : null;

      const sensitivity = calculateSensitivity(findings);

      const result = {
        projectName: projectName.trim(),
        activity,
        description: description.trim(),
        region: boundary.region || "Wayanad, Kerala, India",
        createdAt: new Date().toISOString(),

        boundary: {
          points: polygon,
          areaSquareMeters: polygonArea,
          areaHectares: polygonArea
            ? polygonArea / 10000
            : Number(boundary.areaHectares) || null,
          areaSquareKm: polygonArea
            ? polygonArea / 1000000
            : Number(boundary.areaSquareKm) || null
        },

        findings: {
          treeCover: findings.tree
            ? {
                estimatedOverlapAreaSquareMeters:
                  findings.tree.treeArea,

                estimatedOverlapAreaHectares:
                  findings.tree.treeArea / 10000,

                percentageOfAnalysedArea:
                  treeCoverPercentage,

                sampled: findings.tree.downsampled,
                blockSize: findings.tree.blockSize,
                sampledPixels: findings.tree.sampledPixels,
                analysedAreaSquareMeters:
                  findings.tree.estimatedArea
              }
            : null,

          slope: findings.slope
            ? {
                meanDegrees: findings.slope.mean,
                minimumDegrees: findings.slope.min,
                maximumDegrees: findings.slope.max,
                gentleAreaSquareMeters:
                  findings.slope.gentleArea,
                moderateAreaSquareMeters:
                  findings.slope.moderateArea,
                steepAreaSquareMeters:
                  findings.slope.steepArea,
                steepSlopePercentage:
                  findings.slope.estimatedArea > 0
                    ? (
                        findings.slope.steepArea /
                        findings.slope.estimatedArea
                      ) * 100
                    : null,
                analysedAreaSquareMeters:
                  findings.slope.estimatedArea
              }
            : null,

          elevation: findings.elevation
            ? {
                meanMeters: findings.elevation.mean,
                minimumMeters: findings.elevation.min,
                maximumMeters: findings.elevation.max,
                analysedAreaSquareMeters:
                  findings.elevation.estimatedArea
              }
            : null,

          aspect: findings.aspect
            ? findings.aspect.aspectDirections
            : null,

          water: {
            status: "Unavailable",
            note:
              "Validated water-body data has not yet been connected."
          },

          hazards: {
            status: "Unavailable",
            note:
              "Validated hazard data has not yet been connected."
          }
        },

        environmentalSensitivity: sensitivity,

        dataSources: [
          "ESA WorldCover 2021, class 10 (tree cover)",
          "Copernicus DEM-derived slope and elevation",
          "Aspect derived from elevation data"
        ],

        limitations: [
          "Tree-cover overlap is an estimate within the proposed boundary; it does not establish actual tree removal or legally designated forest.",
          "Tree-cover results may be block-sampled to reduce processing time. Sampled block estimates are approximate.",
          "Terrain layers have approximately 90-metre resolution. Values are area-weighted over the portion of each raster cell intersecting the project boundary and remain coarse contextual estimates for small boundaries.",
          "Water proximity and hazard analysis are unavailable because validated datasets are not connected.",
          "The environmental sensitivity index is a rule-based screening heuristic, not a trained machine-learning prediction or probability of damage.",
          "This is a preliminary spatial screening, not a statutory environmental clearance or engineering assessment."
        ],

        processingErrors: errors
      };

      localStorage.setItem(
        "ecospectiveAssessmentResult",
        JSON.stringify(result)
      );

      setAssessment(result);
      window.dispatchEvent(
        new Event("ecospective-assessment-saved")
      );
    } catch (err) {
      setError(
        err.message || "The assessment could not be completed."
      );
    } finally {
      setLoading(false);
    }
  }

  const sensitivity = assessment?.environmentalSensitivity;

  return (
    <div className="impact-page">
      <div className="impact-container">
        <div className="impact-heading">
          <div className="impact-eyebrow">
            <Activity size={20} />
            Environmental Analysis
          </div>

          <h1>Development Impact Simulator</h1>

          <p>
            Evaluate a proposed development boundary using available
            environmental raster data for Wayanad.
          </p>
        </div>

        <div className="impact-layout">
          <div className="impact-card">
            <h2>Project Configuration</h2>

            <form onSubmit={runAssessment} className="impact-form">
              <div className="impact-field">
                <label>Project Name</label>

                <input
                  type="text"
                  value={projectName}
                  onChange={event =>
                    setProjectName(event.target.value)
                  }
                  placeholder="Enter your project name"
                  required
                />
              </div>

              <div className="impact-field">
                <label>Development Activity</label>

                <div className="impact-activity-grid">
                  {activities.map(item => {
                    const Icon = item.icon;

                    return (
                      <button
                        key={item.name}
                        type="button"
                        onClick={() => setActivity(item.name)}
                        className={`impact-activity ${
                          activity === item.name ? "active" : ""
                        }`}
                      >
                        <Icon size={24} />
                        <p>{item.name}</p>
                      </button>
                    );
                  })}
                </div>

                <p className="impact-description">
                  {selectedActivity.description}
                </p>
              </div>

              <div className="impact-boundary-note">
                <Info size={18} />

                <div>
                  <strong>
                    Project area comes from your mapped boundary
                  </strong>

                  <p>
                    Draw and save the project boundary in Map Explorer
                    before running this assessment.
                  </p>
                </div>
              </div>

              <div className="impact-field">
                <label>Project Description</label>

                <textarea
                  value={description}
                  onChange={event =>
                    setDescription(event.target.value)
                  }
                  placeholder="Describe the proposed development..."
                  rows="4"
                />
              </div>

              <button
                type="submit"
                className="impact-submit"
                disabled={loading}
              >
                {loading ? (
                  <>
                    <Loader
                      size={17}
                      className="impact-spinner"
                    />
                    Analysing GIS Data...
                  </>
                ) : (
                  "Run Preliminary Assessment"
                )}
              </button>
            </form>

            {error && (
              <div className="impact-error">
                <AlertTriangle size={18} />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div>
            <div className="impact-card">
              <h2>Assessment Scope</h2>

              <div className="impact-scope-item">
                <TreePine size={25} color="#34d399" />

                <div>
                  <p>Tree Cover</p>
                  <small>ESA WorldCover 2021 · Class 10</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Mountain size={25} color="#fbbf24" />

                <div>
                  <p>Terrain and Elevation</p>
                  <small>Copernicus DEM-derived layers</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Waves size={25} color="#60a5fa" />

                <div>
                  <p>Water Proximity</p>
                  <small>Not available yet</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <AlertTriangle size={25} color="#f87171" />

                <div>
                  <p>Hazard Information</p>
                  <small>Not available yet</small>
                </div>
              </div>
            </div>

            <div className="impact-card">
              <div className="impact-scope-item">
                <Info size={22} color="#60a5fa" />

                <h2 style={{ margin: 0 }}>
                  Study Region
                </h2>
              </div>

              <p className="impact-region">
                Wayanad, Kerala, India
              </p>

              <p className="impact-region-note">
                This prototype currently focuses on the Wayanad pilot area.
              </p>
            </div>
          </div>
        </div>

        {assessment && (
          <div className="impact-result">
            <div className="impact-result-heading">
              <CheckCircle size={24} />
              <h2>Preliminary Assessment Completed</h2>
            </div>

            <p>
              Your assessment has been saved. Open the Reports page to
              review the findings and print or save the report as a PDF.
            </p>

            <div className="impact-result-grid">
              <div className="impact-result-item">
                <span>Project</span>
                <strong>{assessment.projectName}</strong>
              </div>

              <div className="impact-result-item">
                <span>Activity</span>
                <strong>{assessment.activity}</strong>
              </div>

              <div className="impact-result-item">
                <span>Mapped Area</span>
                <strong>
                  {formatNumber(assessment.boundary.areaHectares)} ha
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Tree-cover overlap</span>
                <strong>
                  {assessment.findings.treeCover
                    ? `${formatNumber(
                        assessment.findings.treeCover
                          .estimatedOverlapAreaHectares
                      )} ha`
                    : "Unavailable"}
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Mean slope</span>
                <strong>
                  {assessment.findings.slope
                    ? `${formatNumber(
                        assessment.findings.slope.meanDegrees
                      )}°`
                    : "Unavailable"}
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Mean elevation</span>
                <strong>
                  {assessment.findings.elevation
                    ? `${formatNumber(
                        assessment.findings.elevation.meanMeters
                      )} m`
                    : "Unavailable"}
                </strong>
              </div>
            </div>

            <section className="impact-prediction">
              <div className="impact-prediction-heading">
                <TrendingUp size={22} />
                <div>
                  <h3>Environmental Sensitivity Estimate</h3>
                  <p>
                    Rule-based screening using tree cover and steep terrain.
                  </p>
                </div>
              </div>

              {sensitivity?.available ? (
                <>
                  <div className="impact-score-row">
                    <div>
                      <span className="impact-score-label">
                        Sensitivity index
                      </span>

                      <div className="impact-score">
                        {sensitivity.score}
                        <small>/100</small>
                      </div>
                    </div>

                    <span
                      className={`impact-risk-badge ${sensitivity.category.toLowerCase()}`}
                    >
                      {sensitivity.category} sensitivity
                    </span>
                  </div>

                  <div className="impact-score-track">
                    <div
                      className={`impact-score-fill ${sensitivity.category.toLowerCase()}`}
                      style={{ width: `${sensitivity.score}%` }}
                    />
                  </div>

                  <div className="impact-indicators">
                    <div>
                      <span>Tree-cover percentage</span>
                      <strong>
                        {formatNumber(
                          sensitivity.indicators.treeCoverPercentage
                        )}%
                      </strong>
                      <small>Weight: 60%</small>
                    </div>

                    <div>
                      <span>Area with slope above 30°</span>
                      <strong>
                        {formatNumber(
                          sensitivity.indicators.steepSlopePercentage
                        )}%
                      </strong>
                      <small>Weight: 40%</small>
                    </div>
                  </div>

                  <h4>Screening recommendations</h4>

                  <ul className="impact-recommendations">
                    {sensitivity.recommendations.map(item => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <div className="impact-prediction-unavailable">
                  <AlertTriangle size={18} />
                  <p>
                    {sensitivity?.reason ||
                      "The sensitivity index could not be calculated."}
                  </p>
                </div>
              )}

              <p className="impact-prediction-disclaimer">
                This is a heuristic environmental sensitivity index,
                not a trained ML model, probability of damage or
                statutory environmental risk classification. It excludes
                water, hazards and biodiversity.
              </p>
            </section>

            <div className="impact-warning">
              <AlertTriangle size={17} />

              Water and hazard analysis are not available yet. They are
              not included in the sensitivity index.
            </div>

            {assessment.processingErrors.length > 0 && (
              <div className="impact-processing-errors">
                <strong>
                  Some layers could not be analysed:
                </strong>

                {assessment.processingErrors.map(item => (
                  <p key={item}>{item}</p>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="impact-info">
          <Info size={18} />

          <p>
            Preliminary spatial screening only. Tree-cover overlap is not
            proof of tree removal. Results depend on raster resolution,
            data quality and the accuracy of the drawn boundary.
          </p>
        </div>
      </div>
    </div>
  );
}

export default ImpactSimulator;
