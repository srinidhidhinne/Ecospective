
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
  Loader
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
  slope: "/data/Wayanad_Slope.tif",
  dem: "/data/Wayanad_Clipped_DEM.tif",
  aspect: "/data/Wayanad_Aspect.tif"
};

function pointInPolygon(latitude, longitude, polygon) {
  let inside = false;

  for (
    let i = 0, j = polygon.length - 1;
    i < polygon.length;
    j = i++
  ) {
    const [latI, lonI] = polygon[i];
    const [latJ, lonJ] = polygon[j];

    const intersects =
      lonI > longitude !== lonJ > longitude &&
      latitude <
        ((latJ - latI) * (longitude - lonI)) /
          (lonJ - lonI) +
          latI;

    if (intersects) inside = !inside;
  }

  return inside;
}

function getPolygonBounds(points) {
  const latitudes = points.map((point) => Number(point[0]));
  const longitudes = points.map((point) => Number(point[1]));

  return [
    Math.min(...longitudes),
    Math.min(...latitudes),
    Math.max(...longitudes),
    Math.max(...latitudes)
  ];
}

function getCellArea(latitude, longitudeStep, latitudeStep) {
  const latMeters = latitudeStep * 111132;
  const lonMeters =
    longitudeStep * 111320 * Math.cos((latitude * Math.PI) / 180);

  return Math.abs(latMeters * lonMeters);
}

function isValidRasterValue(value, noData) {
  if (!Number.isFinite(value)) return false;

  if (noData !== null && noData !== undefined) {
    if (value === Number(noData)) return false;
  }

  return true;
}

function analyseRaster(raster, polygon, type, maxSamples = 1000000) {
  const { values, width, height, bounds, noData } = raster;

  const [minLon, minLat, maxLon, maxLat] = bounds;

  const longitudeStep = (maxLon - minLon) / width;
  const latitudeStep = (maxLat - minLat) / height;

  const totalPixels = width * height;
  const blockSize =
    type === "tree"
      ? Math.max(1, Math.ceil(Math.sqrt(totalPixels / maxSamples)))
      : 1;

  const result = {
    validPixels: 0,
    sampledPixels: 0,
    estimatedArea: 0,
    sum: 0,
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

      const latitude =
        maxLat - (sampleRow + 0.5) * latitudeStep;

      const longitude =
        minLon + (sampleCol + 0.5) * longitudeStep;

      if (!pointInPolygon(latitude, longitude, polygon)) continue;

      const index = sampleRow * width + sampleCol;
      const value = Number(values[index]);

      if (!isValidRasterValue(value, noData)) continue;

      const weight = actualRows * actualCols;
      const cellArea = getCellArea(
        latitude,
        longitudeStep,
        latitudeStep
      );

      const weightedArea = cellArea * weight;

      result.validPixels += weight;
      result.sampledPixels += 1;
      result.estimatedArea += weightedArea;
      result.sum += value * weight;
      result.min = Math.min(result.min, value);
      result.max = Math.max(result.max, value);

      if (type === "tree" && value === 1) {
        result.treeArea += weightedArea;
      }

      if (type === "slope") {
        if (value < 15) result.gentleArea += weightedArea;
        else if (value <= 30) result.moderateArea += weightedArea;
        else result.steepArea += weightedArea;
      }

      if (type === "aspect" && value >= 0 && value <= 360) {
        const directionIndex =
          Math.round(value / 45) % 8;
        const direction = directions[directionIndex];

        result.aspectDirections[direction] =
          (result.aspectDirections[direction] || 0) + weight;
      }
    }
  }

  if (result.validPixels === 0) {
    throw new Error("No valid raster pixels were found inside the boundary.");
  }

  result.mean = result.sum / result.validPixels;

  if (result.min === Infinity) result.min = null;
  if (result.max === -Infinity) result.max = null;

  return {
    ...result,
    downsampled: blockSize > 1,
    blockSize
  };
}

function formatNumber(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "Unavailable";
  }

  return Number(value).toLocaleString("en-IN", {
    maximumFractionDigits: digits
  });
}

function ImpactSimulator() {
  const [activity, setActivity] = useState("Road Construction");
  const [projectName, setProjectName] = useState("");
  const [description, setDescription] = useState("");
  const [assessment, setAssessment] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const selectedActivity = activities.find(
    (item) => item.name === activity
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
      setError("The saved boundary could not be read. Please draw it again.");
      return;
    }

    const polygon = boundary.points;

    if (!Array.isArray(polygon) || polygon.length < 3) {
      setError(
        "The saved boundary does not contain enough points. Please draw and save it again."
      );
      return;
    }

    setLoading(true);

    try {
      const geoBounds = getPolygonBounds(polygon);

      const [treeResult, slopeResult, demResult, aspectResult] =
        await Promise.allSettled([
          loadGeoTiff(DATA_FILES.tree, { geoBounds }),
          loadGeoTiff(DATA_FILES.slope, { geoBounds }),
          loadGeoTiff(DATA_FILES.dem, { geoBounds }),
          loadGeoTiff(DATA_FILES.aspect, { geoBounds })
        ]);

      const findings = {};
      const errors = [];

      if (treeResult.status === "fulfilled") {
        try {
          findings.tree = analyseRaster(
            treeResult.value,
            polygon,
            "tree"
          );
        } catch (err) {
          errors.push(`Tree cover: ${err.message}`);
        }
      } else {
        errors.push(`Tree cover: ${treeResult.reason.message}`);
      }

      if (slopeResult.status === "fulfilled") {
        try {
          findings.slope = analyseRaster(
            slopeResult.value,
            polygon,
            "slope"
          );
        } catch (err) {
          errors.push(`Slope: ${err.message}`);
        }
      } else {
        errors.push(`Slope: ${slopeResult.reason.message}`);
      }

      if (demResult.status === "fulfilled") {
        try {
          findings.elevation = analyseRaster(
            demResult.value,
            polygon,
            "dem"
          );
        } catch (err) {
          errors.push(`Elevation: ${err.message}`);
        }
      } else {
        errors.push(`Elevation: ${demResult.reason.message}`);
      }

      if (aspectResult.status === "fulfilled") {
        try {
          findings.aspect = analyseRaster(
            aspectResult.value,
            polygon,
            "aspect"
          );
        } catch (err) {
          errors.push(`Aspect: ${err.message}`);
        }
      } else {
        errors.push(`Aspect: ${aspectResult.reason.message}`);
      }

      const polygonArea =
        Number(boundary.areaSquareMeters) ||
        Number(boundary.areaHectares) * 10000 ||
        null;

      const treeCoverPercentage =
        findings.tree && findings.tree.estimatedArea > 0
          ? (findings.tree.treeArea / findings.tree.estimatedArea) * 100
          : null;

      const result = {
        projectName,
        activity,
        description,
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
                percentageOfAnalysedArea: treeCoverPercentage,
                sampled: findings.tree.downsampled,
                blockSize: findings.tree.blockSize,
                sampledPixels: findings.tree.sampledPixels
              }
            : null,
          slope: findings.slope
            ? {
                meanDegrees: findings.slope.mean,
                minimumDegrees: findings.slope.min,
                maximumDegrees: findings.slope.max,
                gentleAreaSquareMeters: findings.slope.gentleArea,
                moderateAreaSquareMeters: findings.slope.moderateArea,
                steepAreaSquareMeters: findings.slope.steepArea
              }
            : null,
          elevation: findings.elevation
            ? {
                meanMeters: findings.elevation.mean,
                minimumMeters: findings.elevation.min,
                maximumMeters: findings.elevation.max
              }
            : null,
          aspect: findings.aspect
            ? findings.aspect.aspectDirections
            : null,
          water: {
            status: "Unavailable",
            note: "Validated water-body data has not yet been connected."
          },
          hazards: {
            status: "Unavailable",
            note: "Validated hazard data has not yet been connected."
          }
        },
        dataSources: [
          "ESA WorldCover 2021, class 10 (tree cover)",
          "Copernicus DEM-derived slope and elevation",
          "Aspect derived from elevation data"
        ],
        limitations: [
          "Tree-cover overlap is an estimate within the proposed boundary; it does not establish actual tree removal or legally designated forest.",
          "Tree-cover results may be block-sampled to reduce processing time.",
          "The clipped DEM has an approximate pixel size of 0.0008333 degrees, around 90 metres at this latitude.",
          "Water proximity and hazard analysis are unavailable because validated datasets are not connected.",
          "This is a preliminary spatial screening, not a statutory environmental clearance or engineering assessment."
        ],
        processingErrors: errors
      };

      localStorage.setItem(
        "ecospectiveAssessmentResult",
        JSON.stringify(result)
      );

      setAssessment(result);
    } catch (err) {
      setError(
        err.message || "The assessment could not be completed."
      );
    } finally {
      setLoading(false);
    }
  }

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
                  onChange={(event) => setProjectName(event.target.value)}
                  placeholder="Enter your project name"
                  required
                />
              </div>

              <div className="impact-field">
                <label>Development Activity</label>

                <div className="impact-activity-grid">
                  {activities.map((item) => {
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
                  <strong>Project area comes from your mapped boundary</strong>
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
                  onChange={(event) => setDescription(event.target.value)}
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
                    <Loader size={17} className="impact-spinner" />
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
                <h2 style={{ margin: 0 }}>Study Region</h2>
              </div>

              <p className="impact-region">Wayanad, Kerala, India</p>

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
                        assessment.findings.treeCover.estimatedOverlapAreaHectares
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

            <div className="impact-warning">
              <AlertTriangle size={17} />
              Water and hazard analysis are not available yet. No overall
              environmental risk score has been calculated.
            </div>

            {assessment.processingErrors.length > 0 && (
              <div className="impact-processing-errors">
                <strong>Some layers could not be analysed:</strong>
                {assessment.processingErrors.map((item) => (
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
