import { useEffect, useRef, useState } from "react";
import {
  Activity,
  TreePine,
  Mountain,
  Waves,
  Satellite,
  Compass,
  Construction,
  Route,
  Building2,
  AlertTriangle,
  Info,
  CheckCircle,
  Loader,
  TrendingUp,
  RefreshCw,
  Sparkles
} from "lucide-react";

import {
  listProjects,
  getEnvironmentalImpact,
  getNdviChange,
  getEnvironmentalAnalyst
} from "../services/api";
import "./ImpactSimulator.css";

const BOUNDARY_STORAGE_KEY = "ecospectiveDevelopmentBoundary";
const ASSESSMENT_STORAGE_KEY = "ecospectiveAssessmentResult";
const PROJECT_SELECTED_EVENT = "ecospective-project-selected";

const SLOPE_THRESHOLD_OPTIONS = [5, 10, 15, 20, 25, 30];
const HEURISTIC_SLOPE_THRESHOLD = 30;

const ASPECT_DIRECTIONS = [
  { key: "north", label: "North" },
  { key: "east", label: "East" },
  { key: "south", label: "South" },
  { key: "west", label: "West" }
];

const activities = [
  {
    name: "Road Construction",
    icon: Route,
    description:
      "Assess environmental indicators for constructing a new road."
  },
  {
    name: "Building Construction",
    icon: Building2,
    description:
      "Assess environmental indicators for residential or commercial development."
  },
  {
    name: "Mining Activity",
    icon: Construction,
    description:
      "Assess potential terrain and vegetation disturbance."
  }
];

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatNumber(value, digits = 2) {
  const number = toFiniteNumber(value);
  if (number === null) {
    return "Unavailable";
  }

  return number.toLocaleString("en-IN", {
    maximumFractionDigits: digits
  });
}

function formatDistance(value) {
  const number = toFiniteNumber(value);
  if (number === null) {
    return "Unavailable";
  }

  if (number >= 1000) {
    return `${formatNumber(number / 1000, 2)} km`;
  }

  return `${formatNumber(number, 2)} m`;
}

function formatResolution(resolution, unit) {
  if (!Array.isArray(resolution) || resolution.length < 2) {
    return "Unavailable";
  }

  const x = toFiniteNumber(resolution[0]);
  const y = toFiniteNumber(resolution[1]);
  if (x === null || y === null) {
    return "Unavailable";
  }

  const digits = unit === "°" ? 6 : 1;
  return `${formatNumber(Math.abs(x), digits)}${unit} × ${formatNumber(Math.abs(y), digits)}${unit}`;
}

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

function readStoredProjectId() {
  try {
    const saved = localStorage.getItem(BOUNDARY_STORAGE_KEY);
    if (!saved) {
      return "";
    }

    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object") {
      return "";
    }

    return isValidProjectId(parsed.projectId)
      ? String(parsed.projectId).trim()
      : "";
  } catch {
    return "";
  }
}

function resolveProjectId(projectList, storedProjectId, fallbackId = "") {
  if (
    storedProjectId &&
    projectList.some(
      project =>
        isValidProjectId(project?.id) &&
        String(project.id).trim() === storedProjectId
    )
  ) {
    return storedProjectId;
  }

  if (
    fallbackId &&
    projectList.some(
      project =>
        isValidProjectId(project?.id) &&
        String(project.id).trim() === String(fallbackId).trim()
    )
  ) {
    return String(fallbackId).trim();
  }

  const firstValid = projectList.find(project => isValidProjectId(project?.id));
  return firstValid ? String(firstValid.id).trim() : "";
}

/*
 * Rule-based environmental sensitivity estimator.
 *
 * Tree-cover exposure contributes 60% (tree_cover_percentage_of_valid_area).
 * Area with slope above 30 degrees contributes 40%
 * (steep_terrain_percentage_of_valid_area when slope_threshold_degrees === 30).
 *
 * This is a screening heuristic, not a trained ML model
 * or a validated risk prediction.
 */
function calculateSensitivity(apiResult) {
  const tree = apiResult?.tree_cover;
  const slope = apiResult?.slope;

  const treePercentage = toFiniteNumber(
    tree?.tree_cover_percentage_of_valid_area
  );
  const steepSlopePercentage = toFiniteNumber(
    slope?.steep_terrain_percentage_of_valid_area
  );
  const threshold = toFiniteNumber(slope?.slope_threshold_degrees);

  if (threshold !== HEURISTIC_SLOPE_THRESHOLD) {
    return {
      available: false,
      reason: `The existing 60/40 screening heuristic requires area with slope above ${HEURISTIC_SLOPE_THRESHOLD}°. Current analysis used ${threshold !== null ? `${threshold}°` : "an unknown threshold"}. Select ${HEURISTIC_SLOPE_THRESHOLD}° to calculate the heuristic without altering its formula.`
    };
  }

  if (treePercentage === null || steepSlopePercentage === null) {
    return {
      available: false,
      reason:
        "Both valid tree-cover percentage and valid steep-slope (>30°) percentage from the backend are required to calculate the sensitivity heuristic."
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
    "Check watercourses, protected areas and hazard information separately; these are not included in this heuristic index."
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
      steepSlopePercentage: Number(steepSlopePercentage.toFixed(2))
    },
    recommendations,
    limitations: [
      "The score is a rule-based screening heuristic, not a trained ML model, probability of damage, or validated risk prediction.",
      "Weights and category thresholds are heuristic assumptions and have not been calibrated against observed environmental outcomes.",
      "Tree-cover overlap does not establish actual tree removal.",
      "The index excludes water proximity, biodiversity, protected areas, landslide susceptibility, and construction methods.",
      "Terrain data resolution (~90 m) limits interpretation for small development boundaries."
    ]
  };
}

function buildWaterNote(water) {
  if (!water) {
    return "Water proximity result was not returned by the backend.";
  }

  const parts = [];
  const distance = toFiniteNumber(water.nearest_river_distance_m);
  const intersecting = toFiniteNumber(water.intersecting_river_features);
  const lengthInside = toFiniteNumber(water.total_river_length_inside_m);

  if (distance !== null) {
    parts.push(`Nearest mapped river: ${formatDistance(distance)}`);
  }
  if (intersecting !== null) {
    parts.push(`Intersecting river features: ${formatNumber(intersecting, 0)}`);
  }
  if (lengthInside !== null) {
    parts.push(`River length inside project: ${formatDistance(lengthInside)}`);
  }
  if (water.data_source) {
    parts.push(`Source: ${water.data_source}`);
  }

  return parts.length > 0
    ? parts.join(" · ")
    : "Water proximity record returned without distance metrics.";
}

function buildAssessmentRecord(apiResult, options) {
  const {
    activity,
    description,
    region,
    ndviResult,
    ndviError,
    analystResult,
    analystError
  } = options;

  const tree = apiResult.tree_cover || null;
  const slope = apiResult.slope || null;
  const elevation = apiResult.elevation || null;
  const aspect = apiResult.aspect || null;
  const water = apiResult.water || null;
  const sensitivity = calculateSensitivity(apiResult);

  const areaHectares = toFiniteNumber(apiResult.development_area_hectares);
  const treeAreaHa = toFiniteNumber(tree?.tree_cover_area_hectares);
  const slopeThreshold = toFiniteNumber(slope?.slope_threshold_degrees);
  const steepAreaHa = toFiniteNumber(slope?.steep_terrain_area_hectares);

  const dataSources = [];
  if (tree?.source_file) {
    dataSources.push(`Tree cover raster: ${tree.source_file}`);
  }
  if (slope?.source_file) {
    dataSources.push(`Slope raster: ${slope.source_file}`);
  }
  if (elevation?.source_file) {
    dataSources.push(`DEM raster: ${elevation.source_file}`);
  }
  if (aspect?.source_file) {
    dataSources.push(`Aspect raster: ${aspect.source_file}`);
  }
  if (water?.data_source) {
    dataSources.push(`River network: ${water.data_source}`);
  }

  const limitations = [];
  if (apiResult.analysis_method?.terrain_resolution_limitation) {
    limitations.push(apiResult.analysis_method.terrain_resolution_limitation);
  }
  if (slope?.warning) {
    limitations.push(slope.warning);
  }
  if (elevation?.warning) {
    limitations.push(elevation.warning);
  }
  if (aspect?.warning) {
    limitations.push(aspect.warning);
  }
  if (Array.isArray(water?.limitations)) {
    limitations.push(...water.limitations);
  } else if (!water) {
    limitations.push(
      "Water proximity results were not returned by the backend."
    );
  }
  limitations.push(
    "Tree-cover overlap represents mapped vegetation exposure, not confirmed tree removal or legally designated forest.",
    "Hazard analysis is unavailable because validated hazard datasets are not connected.",
    "The 60/40 sensitivity index is a rule-based screening heuristic, not a trained ML model or validated risk prediction.",
    "This is a preliminary spatial screening, not a statutory environmental clearance or engineering assessment."
  );

  const processingErrors = [];
  if (!tree) processingErrors.push("Tree-cover data was missing from the backend response.");
  if (!slope) processingErrors.push("Slope data was missing from the backend response.");
  if (!elevation) processingErrors.push("Elevation data was missing from the backend response.");
  if (!aspect) processingErrors.push("Aspect data was missing from the backend response.");
  if (!water) {
    processingErrors.push(
      "Water proximity data was not returned by the backend (check that the PostGIS water_rivers table is loaded)."
    );
  }
  if (ndviError) {
    processingErrors.push(`NDVI change analysis failed: ${ndviError}`);
  }
  if (analystError) {
    processingErrors.push(
      `Environmental Analyst request failed: ${analystError}`
    );
  }

  const aspectAreas = aspect?.direction_areas_hectares || null;
  const hasAspectAreas =
    aspectAreas &&
    Object.values(aspectAreas).some(value => {
      const n = toFiniteNumber(value);
      return n !== null && n > 0;
    });

  return {
    projectId: apiResult.project_id,
    projectName: apiResult.project_name,
    activity,
    description: description.trim(),
    region: region || "Wayanad, Kerala, India",
    createdAt: new Date().toISOString(),
    boundary: {
      areaHectares,
      areaSquareMeters: areaHectares !== null ? areaHectares * 10000 : null,
      areaSquareKm: areaHectares !== null ? areaHectares / 100 : null
    },
    findings: {
      treeCover: tree
        ? {
            estimatedOverlapAreaHectares: treeAreaHa,
            estimatedOverlapAreaSquareMeters:
              treeAreaHa !== null ? treeAreaHa * 10000 : null,
            percentageOfAnalysedArea: toFiniteNumber(
              tree.tree_cover_percentage_of_valid_area
            ),
            percentageOfDevelopmentArea: toFiniteNumber(
              tree.tree_cover_percentage_of_development_area
            ),
            validDataAreaHectares: toFiniteNumber(
              tree.valid_data_area_hectares
            ),
            dataCoveragePercentage: toFiniteNumber(
              tree.data_coverage_percentage
            ),
            validPixels: tree.valid_pixels,
            treeCoverPixels: tree.tree_cover_pixels,
            rasterResolutionDegrees: tree.raster_resolution_degrees,
            sourceFile: tree.source_file
          }
        : null,
      slope: slope
        ? {
            // Backend /environmental-impact returns threshold-based steep terrain only.
            meanDegrees: null,
            minimumDegrees: null,
            maximumDegrees: null,
            gentleAreaSquareMeters: null,
            moderateAreaSquareMeters: null,
            steepAreaSquareMeters:
              slopeThreshold === HEURISTIC_SLOPE_THRESHOLD && steepAreaHa !== null
                ? steepAreaHa * 10000
                : null,
            slopeThresholdDegrees: slopeThreshold,
            steepTerrainAreaHectares: steepAreaHa,
            steepTerrainPercentageOfDevelopmentArea: toFiniteNumber(
              slope.steep_terrain_percentage_of_development_area
            ),
            steepSlopePercentage: toFiniteNumber(
              slope.steep_terrain_percentage_of_valid_area
            ),
            validDataAreaHectares: toFiniteNumber(
              slope.valid_data_area_hectares
            ),
            dataCoveragePercentage: toFiniteNumber(
              slope.data_coverage_percentage
            ),
            validPixels: slope.valid_pixels,
            steepPixels: slope.steep_pixels,
            rasterResolutionMetres: slope.raster_resolution_metres,
            sourceFile: slope.source_file,
            warning: slope.warning || null
          }
        : null,
      elevation: elevation
        ? {
            meanMeters: toFiniteNumber(elevation.mean_elevation_metres),
            minimumMeters: toFiniteNumber(elevation.minimum_elevation_metres),
            maximumMeters: toFiniteNumber(elevation.maximum_elevation_metres),
            validDataAreaHectares: toFiniteNumber(
              elevation.valid_data_area_hectares
            ),
            dataCoveragePercentage: toFiniteNumber(
              elevation.data_coverage_percentage
            ),
            validPixels: elevation.valid_pixels,
            rasterResolutionMetres: elevation.raster_resolution_metres,
            sourceFile: elevation.source_file,
            warning: elevation.warning || null
          }
        : null,
      aspect: hasAspectAreas ? aspectAreas : null,
      water: water
        ? {
            status: "Available",
            note: buildWaterNote(water),
            ...water
          }
        : {
            status: "Unavailable",
            note:
              "Water proximity result was not returned by the backend."
          },
      hazards: {
        status: "Unavailable",
        note:
          "Validated hazard data has not yet been connected."
      }
    },
    aspectDetails: aspect,
    ndviChange: ndviResult || null,
    ndviError: ndviError || "",
    environmentalAnalyst: analystResult || null,
    analystError: analystError || "",
    analysisMethod: apiResult.analysis_method || null,
    environmentalSensitivity: sensitivity,
    dataSources,
    limitations,
    processingErrors,
    backendResponse: apiResult
  };
}

function NdviChangeSection({ ndvi, error }) {
  if (error) {
    return (
      <section className="impact-detail-card impact-ndvi-card">
        <h3>
          <Satellite size={18} color="#a3e635" />
          NDVI Change (Sentinel-2)
        </h3>
        <div className="impact-prediction-unavailable">
          <AlertTriangle size={18} />
          <p>NDVI change analysis was not available: {error}</p>
        </div>
      </section>
    );
  }

  if (!ndvi) {
    return (
      <section className="impact-detail-card impact-ndvi-card">
        <h3>
          <Satellite size={18} color="#a3e635" />
          NDVI Change (Sentinel-2)
        </h3>
        <p className="impact-unavailable-text">
          NDVI change data was not returned by the backend.
        </p>
      </section>
    );
  }

  const hasStatistics = ndvi.status === "ndvi_change_completed";
  const dates = ndvi.observation_dates || {};
  const limitations = Array.isArray(ndvi.limitations) ? ndvi.limitations : [];

  return (
    <section className="impact-detail-card impact-ndvi-card">
      <h3>
        <Satellite size={18} color="#a3e635" />
        NDVI Change (Sentinel-2)
      </h3>

      <dl className="impact-stat-list impact-water-grid">
        <div>
          <dt>Earlier observation</dt>
          <dd>{dates.earlier || "Unavailable"}</dd>
        </div>
        <div>
          <dt>Later observation</dt>
          <dd>{dates.later || "Unavailable"}</dd>
        </div>
        <div>
          <dt>Change definition</dt>
          <dd>{ndvi.change_definition || "Unavailable"}</dd>
        </div>
        <div>
          <dt>Valid pixels</dt>
          <dd>{formatNumber(ndvi.valid_pixel_count, 0)}</dd>
        </div>
        <div>
          <dt>Pixels inside boundary</dt>
          <dd>{formatNumber(ndvi.total_boundary_pixel_count, 0)}</dd>
        </div>
        <div>
          <dt>Valid-data coverage</dt>
          <dd>{formatNumber(ndvi.valid_data_coverage_percent)}%</dd>
        </div>
        <div>
          <dt>Valid area</dt>
          <dd>{formatNumber(ndvi.valid_area_hectares, 4)} ha</dd>
        </div>
      </dl>

      {hasStatistics ? (
        <>
          <dl
            className="impact-stat-list impact-water-grid"
            style={{ marginTop: "12px" }}
          >
            <div>
              <dt>Mean NDVI change</dt>
              <dd>{formatNumber(ndvi.mean_ndvi_change, 4)}</dd>
            </div>
            <div>
              <dt>Median NDVI change</dt>
              <dd>{formatNumber(ndvi.median_ndvi_change, 4)}</dd>
            </div>
            <div>
              <dt>Negative change</dt>
              <dd>{formatNumber(ndvi.negative_change_percent)}%</dd>
            </div>
            <div>
              <dt>Positive change</dt>
              <dd>{formatNumber(ndvi.positive_change_percent)}%</dd>
            </div>
            <div>
              <dt>Near-zero change</dt>
              <dd>{formatNumber(ndvi.near_zero_change_percent)}%</dd>
            </div>
            <div>
              <dt>Near-zero threshold</dt>
              <dd>±{formatNumber(ndvi.near_zero_threshold_ndvi, 2)} NDVI</dd>
            </div>
          </dl>
          <p className="impact-card-note">
            Negative change: value below -{formatNumber(ndvi.near_zero_threshold_ndvi, 2)}. Near-zero change: value between -{formatNumber(ndvi.near_zero_threshold_ndvi, 2)} and +{formatNumber(ndvi.near_zero_threshold_ndvi, 2)}. Positive change: value above +{formatNumber(ndvi.near_zero_threshold_ndvi, 2)}.
          </p>
        </>
      ) : (
        <div
          className="impact-prediction-unavailable"
          style={{ marginTop: "12px" }}
        >
          <AlertTriangle size={18} />
          <p>
            {ndvi.warning ||
              "Valid NDVI change coverage is insufficient. Statistics are not reported for this boundary."}
          </p>
        </div>
      )}

      <p className="impact-card-note">{ndvi.interpretation}</p>

      {limitations.length > 0 && (
        <ul className="impact-limitations-list">
          {limitations.map(item => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

const ANALYST_CLASS_LABELS = {
  measured_result: "Measured result",
  calculated_indicator: "Calculated indicator",
  deterministic_rule_interpretation: "Deterministic rule interpretation",
  ai_generated_interpretation: "AI-generated interpretation",
  data_limitation: "Data limitation",
  analysis_parameter: "Analysis parameter"
};

function AnalystItemList({ items }) {
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }

  return (
    <ul className="impact-analyst-list">
      {items.map((item, index) => (
        <li
          className="impact-analyst-item"
          key={`${index}-${item.statement}`}
        >
          <span
            className={`impact-analyst-badge ${item.classification || ""}`}
          >
            {ANALYST_CLASS_LABELS[item.classification] ||
              item.classification ||
              "Interpretation"}
          </span>

          <p>{item.statement}</p>

          {item.source && <small>Source: {item.source}</small>}

          {Array.isArray(item.evidence) && item.evidence.length > 0 && (
            <details className="impact-analyst-evidence">
              <summary>Evidence ({item.evidence.length})</summary>
              <ul>
                {item.evidence.map(evidence => (
                  <li key={evidence.id}>
                    {evidence.label}: {String(evidence.value)}
                    {evidence.unit &&
                    !["id", "status", "direction", "dates"].includes(
                      evidence.unit
                    )
                      ? ` ${evidence.unit}`
                      : ""}{" "}
                    ({evidence.id})
                  </li>
                ))}
              </ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

function EnvironmentalAnalystSection({ analyst, error }) {
  if (error) {
    return (
      <section className="impact-detail-card impact-analyst-card">
        <div className="impact-analyst-heading">
          <h3>
            <Sparkles size={18} color="#c084fc" />
            Environmental Analyst
          </h3>
        </div>

        <div className="impact-prediction-unavailable">
          <AlertTriangle size={18} />
          <p>
            Environmental Analyst results were not available: {error}
          </p>
        </div>
      </section>
    );
  }

  if (!analyst) {
    return (
      <section className="impact-detail-card impact-analyst-card">
        <div className="impact-analyst-heading">
          <h3>
            <Sparkles size={18} color="#c084fc" />
            Environmental Analyst
          </h3>
        </div>

        <p className="impact-unavailable-text">
          Environmental Analyst results were not saved in this assessment.
          Run a new assessment to generate the evidence-linked interpretation.
        </p>
      </section>
    );
  }

  const observations = analyst.key_environmental_observations || [];
  const concerns = analyst.environmental_concerns || [];
  const routeInsights = analyst.route_comparison_insights || [];
  const recommendations = analyst.mitigation_recommendations || [];
  const uncertainty = analyst.missing_data_and_uncertainty || [];
  const aiInterpretations = analyst.ai_generated_interpretations || [];
  const fallbackReason = analyst.ai_provider?.fallback_reason || "";
  const providerConfigured = Boolean(analyst.ai_provider?.configured);
  const providerLabel = analyst.ai_provider?.provider || "no provider";
  const providerStatus = analyst.ai_provider?.status || "unknown";

  return (
    <section className="impact-detail-card impact-analyst-card">
      <div className="impact-analyst-heading">
        <h3>
          <Sparkles size={18} color="#c084fc" />
          Environmental Analyst
        </h3>

        <span
          className={`impact-analyst-mode ${
            analyst.generative_ai_used ? "llm" : "fallback"
          }`}
        >
          {analyst.generative_ai_used
            ? "LLM-assisted interpretation"
            : "Deterministic evidence-based fallback"}
        </span>
      </div>

      <p className="impact-analyst-mode-note">
        {analyst.generative_ai_used
          ? `This section uses a configured LLM (${
              analyst.ai_provider?.model || "configured model"
            }) to interpret existing backend results. AI-generated statements are labelled and cite supplied evidence only. Measured values and calculations come from the existing analyses.`
          : providerConfigured
            ? `The configured LLM provider (${providerLabel}) did not return usable interpretations. This section uses a deterministic evidence-based fallback. Statements come from fixed rules applied to the existing backend results and cite their evidence. This fallback is not generative AI.`
            : "No generative AI provider is configured, so this section uses a deterministic evidence-based fallback. Statements come from fixed rules applied to the existing backend results and cite their evidence. This fallback is not generative AI."}
      </p>

      <p className="impact-card-note">
        AI provider status: {providerStatus}
        {analyst.ai_provider?.provider
          ? ` (${analyst.ai_provider.provider})`
          : ""}
      </p>

      {!analyst.generative_ai_used && fallbackReason && (
        <p className="impact-card-note">{fallbackReason}</p>
      )}

      {observations.length > 0 && (
        <div className="impact-analyst-block">
          <h4>Key environmental observations</h4>
          <AnalystItemList items={observations} />
        </div>
      )}

      {concerns.length > 0 && (
        <div className="impact-analyst-block">
          <h4>Concerns requiring further investigation</h4>
          <AnalystItemList items={concerns} />
        </div>
      )}

      <div className="impact-analyst-block">
        <h4>Route comparison insights</h4>
        {routeInsights.length > 0 ? (
          <AnalystItemList items={routeInsights} />
        ) : (
          <p className="impact-unavailable-text">
            No route comparison insight is available. At least two saved
            route analyses with comparable metrics are needed.
          </p>
        )}
      </div>

      {recommendations.length > 0 && (
        <div className="impact-analyst-block">
          <h4>Practical mitigation recommendations</h4>
          <AnalystItemList items={recommendations} />
        </div>
      )}

      {aiInterpretations.length > 0 && (
        <div className="impact-analyst-block">
          <h4>AI-generated interpretations (not measurements)</h4>
          <AnalystItemList items={aiInterpretations} />
        </div>
      )}

      {uncertainty.length > 0 && (
        <div className="impact-analyst-block">
          <h4>Missing data and uncertainty</h4>
          <AnalystItemList items={uncertainty} />
        </div>
      )}

      {analyst.disclaimer && (
        <p className="impact-analyst-disclaimer">{analyst.disclaimer}</p>
      )}
    </section>
  );
}

function ImpactSimulator() {
  const [activity, setActivity] = useState("Road Construction");
  const [projects, setProjects] = useState([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsError, setProjectsError] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const selectedProjectIdRef = useRef("");
  const [slopeThreshold, setSlopeThreshold] = useState(
    String(HEURISTIC_SLOPE_THRESHOLD)
  );
  const [description, setDescription] = useState("");
  const [assessment, setAssessment] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const selectedActivity = activities.find(
    item => item.name === activity
  );

  const selectedProject = projects.find(
    project => String(project.id) === String(selectedProjectId)
  );

  async function fetchProjects() {
    setLoadingProjects(true);
    setProjectsError("");

    try {
      const data = await listProjects();
      const projectList = Array.isArray(data)
        ? data.filter(project => isValidProjectId(project?.id))
        : [];
      setProjects(projectList);

      const storedProjectId = readStoredProjectId();
      const previousProjectId = selectedProjectIdRef.current;
      const nextProjectId = resolveProjectId(
        projectList,
        storedProjectId,
        previousProjectId
      );
      selectedProjectIdRef.current = nextProjectId;
      setSelectedProjectId(nextProjectId);
      if (nextProjectId !== previousProjectId) {
        setAssessment(null);
        setError("");
      }
    } catch (err) {
      setProjects([]);
      selectedProjectIdRef.current = "";
      setSelectedProjectId("");
      setProjectsError(
        err.message || "Unable to load saved projects from the backend."
      );
    } finally {
      setLoadingProjects(false);
    }
  }

  useEffect(() => {
    let active = true;

    async function loadProjects(preferredId = "") {
      try {
        const data = await listProjects();
        if (!active) return;

        const projectList = Array.isArray(data)
          ? data.filter(project => isValidProjectId(project?.id))
          : [];
        setProjects(projectList);

        const storedProjectId = preferredId || readStoredProjectId();
        const previousProjectId = selectedProjectIdRef.current;
        const nextProjectId = resolveProjectId(projectList, storedProjectId);
        selectedProjectIdRef.current = nextProjectId;
        setSelectedProjectId(nextProjectId);
        if (previousProjectId && nextProjectId !== previousProjectId) {
          setAssessment(null);
          setError("");
        }
        setProjectsError("");
      } catch (err) {
        if (!active) return;
        setProjects([]);
        selectedProjectIdRef.current = "";
        setSelectedProjectId("");
        setProjectsError(
          err.message || "Unable to load saved projects from the backend."
        );
      } finally {
        if (active) {
          setLoadingProjects(false);
        }
      }
    }

    function handleProjectSelectionSync(event) {
      if (
        event?.type === "storage" &&
        event.key !== null &&
        event.key !== BOUNDARY_STORAGE_KEY
      ) {
        return;
      }

      const storedProjectId = readStoredProjectId();
      if (!storedProjectId) {
        return;
      }

      loadProjects(storedProjectId);
    }

    loadProjects();

    window.addEventListener("storage", handleProjectSelectionSync);
    window.addEventListener(PROJECT_SELECTED_EVENT, handleProjectSelectionSync);

    return () => {
      active = false;
      window.removeEventListener("storage", handleProjectSelectionSync);
      window.removeEventListener(
        PROJECT_SELECTED_EVENT,
        handleProjectSelectionSync
      );
    };
  }, []);

  async function runAssessment(event) {
    event.preventDefault();

    setError("");
    setAssessment(null);

    if (!selectedProjectId) {
      setError(
        "No saved project selected. Draw and save a development boundary in Map Explorer first."
      );
      return;
    }

    const threshold = Number(slopeThreshold);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 90) {
      setError("Slope threshold must be between 0 and 90 degrees.");
      return;
    }

    setLoading(true);

    try {
      const apiResult = await getEnvironmentalImpact(
        selectedProjectId,
        threshold
      );

      let ndviResult = null;
      let ndviError = "";

      try {
        ndviResult = await getNdviChange(selectedProjectId);
      } catch (ndviRequestError) {
        ndviError =
          ndviRequestError.message || "NDVI change analysis failed.";
      }

      let analystResult = null;
      let analystError = "";

      try {
        analystResult = await getEnvironmentalAnalyst(
          selectedProjectId,
          threshold
        );
      } catch (analystRequestError) {
        analystError =
          analystRequestError.message ||
          "Environmental Analyst request failed.";
      }

      const result = buildAssessmentRecord(apiResult, {
        activity,
        description,
        region: selectedProject?.region
          ? `${selectedProject.region}, Kerala, India`
          : "Wayanad, Kerala, India",
        ndviResult,
        ndviError,
        analystResult,
        analystError
      });

      localStorage.setItem(
        ASSESSMENT_STORAGE_KEY,
        JSON.stringify(result)
      );

      setAssessment(result);
      window.dispatchEvent(new Event("ecospective-assessment-saved"));
    } catch (err) {
      setError(
        err.message || "The backend environmental assessment failed."
      );
    } finally {
      setLoading(false);
    }
  }

  const sensitivity = assessment?.environmentalSensitivity;
  const backend = assessment?.backendResponse;
  const tree = backend?.tree_cover;
  const slope = backend?.slope;
  const elevation = backend?.elevation;
  const aspect = backend?.aspect;
  const water = backend?.water;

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
            Run backend GIS and PostGIS screening for a saved development
            project boundary across Wayanad.
          </p>
        </div>

        <div className="impact-layout">
          <div className="impact-card">
            <h2>Project Configuration</h2>

            <form onSubmit={runAssessment} className="impact-form">
              <div className="impact-field">
                <div className="impact-label-row">
                  <label htmlFor="impact-project-select">
                    Saved Database Project
                  </label>
                  <button
                    type="button"
                    className="impact-refresh-button"
                    onClick={fetchProjects}
                    disabled={loadingProjects || loading}
                  >
                    <RefreshCw size={13} />
                    Refresh
                  </button>
                </div>

                <select
                  id="impact-project-select"
                  value={selectedProjectId}
                  onChange={event => {
                    const nextId = event.target.value;
                    selectedProjectIdRef.current = nextId;
                    setSelectedProjectId(nextId);
                    setAssessment(null);
                    setError("");
                  }}
                  disabled={loadingProjects || projects.length === 0}
                  required
                >
                  {loadingProjects && (
                    <option value="">Loading saved projects...</option>
                  )}
                  {!loadingProjects && projects.length === 0 && (
                    <option value="">No saved projects available</option>
                  )}
                  {!loadingProjects &&
                    projects.map(project => (
                      <option key={project.id} value={String(project.id)}>
                        {project.name} (ID #{project.id})
                      </option>
                    ))}
                </select>

                {projectsError && (
                  <p className="impact-inline-error">{projectsError}</p>
                )}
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

              <div className="impact-field">
                <label htmlFor="impact-slope-threshold">
                  Steep Slope Threshold
                </label>

                <select
                  id="impact-slope-threshold"
                  value={slopeThreshold}
                  onChange={event => setSlopeThreshold(event.target.value)}
                >
                  {SLOPE_THRESHOLD_OPTIONS.map(option => (
                    <option key={option} value={String(option)}>
                      {option}°
                      {option === HEURISTIC_SLOPE_THRESHOLD
                        ? " (used by 60/40 sensitivity heuristic)"
                        : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="impact-boundary-note">
                <Info size={18} />

                <div>
                  <strong>
                    Analysis runs on the FastAPI backend using PostGIS geometry
                  </strong>

                  <p>
                    Draw and save your project boundary in Map Explorer, then
                    select it above. No large GeoTIFF files are downloaded in
                    the browser for this assessment.
                  </p>
                </div>
              </div>

              <div className="impact-field">
                <label htmlFor="impact-description">
                  Project Description (optional)
                </label>

                <textarea
                  id="impact-description"
                  value={description}
                  onChange={event => setDescription(event.target.value)}
                  placeholder="Add notes about the proposed development..."
                  rows="3"
                />
              </div>

              <button
                type="submit"
                className="impact-submit"
                disabled={loading || loadingProjects || !selectedProjectId}
              >
                {loading ? (
                  <>
                    <Loader size={17} className="impact-spinner" />
                    Running Backend Analysis...
                  </>
                ) : (
                  "Run Preliminary Assessment"
                )}
              </button>
            </form>

            {error && (
              <div className="impact-error" role="alert">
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
                  <small>Backend rasterio · ESA WorldCover 2021</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Mountain size={25} color="#fbbf24" />

                <div>
                  <p>Terrain, Elevation &amp; Aspect</p>
                  <small>Backend rasterio · 90 m Copernicus DEM layers</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Waves size={25} color="#60a5fa" />

                <div>
                  <p>Water Proximity</p>
                  <small>
                    PostGIS · HydroRIVERS v1.0 (requires populated table)
                  </small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Satellite size={25} color="#a3e635" />

                <div>
                  <p>NDVI Change</p>
                  <small>Sentinel-2 · 2023-12-27 to 2025-12-13</small>
                </div>
              </div>

              <div className="impact-scope-item">
                <Sparkles size={25} color="#c084fc" />

                <div>
                  <p>Environmental Analyst</p>
                  <small>
                    Evidence-grounded interpretation · deterministic fallback or
                    optional LLM
                  </small>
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
                Project boundaries are analysed in the backend via{" "}
                <code>/api/v1/projects/&#123;project_id&#125;/environmental-impact</code>.
              </p>
            </div>
          </div>
        </div>

        {assessment && backend && (
          <div className="impact-result">
            <div className="impact-result-heading">
              <CheckCircle size={24} />
              <h2>Preliminary Assessment Completed</h2>
            </div>

            <p>
              Backend results saved to browser storage for the Reports page.
              Open Reports to review and print or save as PDF.
            </p>

            <div className="impact-result-grid">
              <div className="impact-result-item">
                <span>Project</span>
                <strong>
                  {backend.project_name} (#{backend.project_id})
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Activity</span>
                <strong>{assessment.activity}</strong>
              </div>

              <div className="impact-result-item">
                <span>Development Area</span>
                <strong>
                  {formatNumber(backend.development_area_hectares, 4)} ha
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Tree Cover (Valid Area)</span>
                <strong>
                  {tree?.tree_cover_percentage_of_valid_area !== null &&
                  tree?.tree_cover_percentage_of_valid_area !== undefined
                    ? `${formatNumber(tree.tree_cover_percentage_of_valid_area)}%`
                    : "Unavailable"}
                </strong>
              </div>

              <div className="impact-result-item">
                <span>
                  Slope &gt; {formatNumber(slope?.slope_threshold_degrees, 0)}°
                  (Valid Area)
                </span>
                <strong>
                  {slope?.steep_terrain_percentage_of_valid_area !== null &&
                  slope?.steep_terrain_percentage_of_valid_area !== undefined
                    ? `${formatNumber(slope.steep_terrain_percentage_of_valid_area)}%`
                    : "Unavailable"}
                </strong>
              </div>

              <div className="impact-result-item">
                <span>Mean Elevation</span>
                <strong>
                  {elevation?.mean_elevation_metres !== null &&
                  elevation?.mean_elevation_metres !== undefined
                    ? `${formatNumber(elevation.mean_elevation_metres)} m`
                    : "Unavailable"}
                </strong>
              </div>
            </div>

            <div className="impact-detail-grid">
              {/* TREE COVER */}
              <section className="impact-detail-card">
                <h3>
                  <TreePine size={18} color="#34d399" />
                  Tree Cover
                </h3>
                {tree ? (
                  <dl className="impact-stat-list">
                    <div>
                      <dt>Tree-cover area</dt>
                      <dd>{formatNumber(tree.tree_cover_area_hectares, 4)} ha</dd>
                    </div>
                    <div>
                      <dt>% of valid area</dt>
                      <dd>
                        {tree.tree_cover_percentage_of_valid_area !== null
                          ? `${formatNumber(tree.tree_cover_percentage_of_valid_area)}%`
                          : "Unavailable"}
                      </dd>
                    </div>
                    <div>
                      <dt>% of development area</dt>
                      <dd>
                        {formatNumber(
                          tree.tree_cover_percentage_of_development_area
                        )}
                        %
                      </dd>
                    </div>
                    <div>
                      <dt>Data coverage</dt>
                      <dd>{formatNumber(tree.data_coverage_percentage)}%</dd>
                    </div>
                    <div>
                      <dt>Valid data area</dt>
                      <dd>{formatNumber(tree.valid_data_area_hectares, 4)} ha</dd>
                    </div>
                    <div>
                      <dt>Pixels (tree / valid)</dt>
                      <dd>
                        {formatNumber(tree.tree_cover_pixels, 0)} /{" "}
                        {formatNumber(tree.valid_pixels, 0)}
                      </dd>
                    </div>
                    <div>
                      <dt>Resolution</dt>
                      <dd>
                        {formatResolution(tree.raster_resolution_degrees, "°")}
                      </dd>
                    </div>
                    <div>
                      <dt>Source file</dt>
                      <dd>{tree.source_file || "Unavailable"}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className="impact-unavailable-text">
                    Tree-cover data was not returned.
                  </p>
                )}
              </section>

              {/* SLOPE */}
              <section className="impact-detail-card">
                <h3>
                  <Mountain size={18} color="#fbbf24" />
                  Slope (&gt;{" "}
                  {formatNumber(slope?.slope_threshold_degrees, 0)}°)
                </h3>
                {slope ? (
                  <>
                    <dl className="impact-stat-list">
                      <div>
                        <dt>Threshold applied</dt>
                        <dd>
                          {formatNumber(slope.slope_threshold_degrees, 1)}°
                        </dd>
                      </div>
                      <div>
                        <dt>Steep terrain area</dt>
                        <dd>
                          {formatNumber(slope.steep_terrain_area_hectares, 4)} ha
                        </dd>
                      </div>
                      <div>
                        <dt>% of valid area</dt>
                        <dd>
                          {slope.steep_terrain_percentage_of_valid_area !== null
                            ? `${formatNumber(slope.steep_terrain_percentage_of_valid_area)}%`
                            : "Unavailable"}
                        </dd>
                      </div>
                      <div>
                        <dt>% of development area</dt>
                        <dd>
                          {formatNumber(
                            slope.steep_terrain_percentage_of_development_area
                          )}
                          %
                        </dd>
                      </div>
                      <div>
                        <dt>Data coverage</dt>
                        <dd>{formatNumber(slope.data_coverage_percentage)}%</dd>
                      </div>
                      <div>
                        <dt>Valid data area</dt>
                        <dd>
                          {formatNumber(slope.valid_data_area_hectares, 4)} ha
                        </dd>
                      </div>
                      <div>
                        <dt>Pixels (steep / valid)</dt>
                        <dd>
                          {formatNumber(slope.steep_pixels, 0)} /{" "}
                          {formatNumber(slope.valid_pixels, 0)}
                        </dd>
                      </div>
                      <div>
                        <dt>Resolution</dt>
                        <dd>
                          {formatResolution(slope.raster_resolution_metres, " m")}
                        </dd>
                      </div>
                      <div>
                        <dt>Source file</dt>
                        <dd>{slope.source_file || "Unavailable"}</dd>
                      </div>
                    </dl>
                    {slope.warning && (
                      <p className="impact-card-note">{slope.warning}</p>
                    )}
                    <p className="impact-card-note">
                      Mean, minimum, and maximum slope values are not returned
                      by this backend endpoint.
                    </p>
                  </>
                ) : (
                  <p className="impact-unavailable-text">
                    Slope data was not returned.
                  </p>
                )}
              </section>

              {/* ELEVATION */}
              <section className="impact-detail-card">
                <h3>
                  <Activity size={18} color="#38bdf8" />
                  Elevation
                </h3>
                {elevation ? (
                  <>
                    <dl className="impact-stat-list">
                      <div>
                        <dt>Mean elevation</dt>
                        <dd>
                          {elevation.mean_elevation_metres !== null
                            ? `${formatNumber(elevation.mean_elevation_metres)} m`
                            : "Unavailable"}
                        </dd>
                      </div>
                      <div>
                        <dt>Minimum elevation</dt>
                        <dd>
                          {elevation.minimum_elevation_metres !== null
                            ? `${formatNumber(elevation.minimum_elevation_metres)} m`
                            : "Unavailable"}
                        </dd>
                      </div>
                      <div>
                        <dt>Maximum elevation</dt>
                        <dd>
                          {elevation.maximum_elevation_metres !== null
                            ? `${formatNumber(elevation.maximum_elevation_metres)} m`
                            : "Unavailable"}
                        </dd>
                      </div>
                      <div>
                        <dt>Data coverage</dt>
                        <dd>
                          {formatNumber(elevation.data_coverage_percentage)}%
                        </dd>
                      </div>
                      <div>
                        <dt>Valid data area</dt>
                        <dd>
                          {formatNumber(elevation.valid_data_area_hectares, 4)} ha
                        </dd>
                      </div>
                      <div>
                        <dt>Valid pixels</dt>
                        <dd>{formatNumber(elevation.valid_pixels, 0)}</dd>
                      </div>
                      <div>
                        <dt>Resolution</dt>
                        <dd>
                          {formatResolution(
                            elevation.raster_resolution_metres,
                            " m"
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Source file</dt>
                        <dd>{elevation.source_file || "Unavailable"}</dd>
                      </div>
                    </dl>
                    {elevation.warning && (
                      <p className="impact-card-note">{elevation.warning}</p>
                    )}
                  </>
                ) : (
                  <p className="impact-unavailable-text">
                    Elevation data was not returned.
                  </p>
                )}
              </section>

              {/* ASPECT */}
              <section className="impact-detail-card">
                <h3>
                  <Compass size={18} color="#a78bfa" />
                  Aspect Distribution
                </h3>
                {aspect ? (
                  <>
                    <dl className="impact-stat-list">
                      <div>
                        <dt>Dominant direction</dt>
                        <dd>
                          {aspect.dominant_direction
                            ? aspect.dominant_direction.charAt(0).toUpperCase() +
                              aspect.dominant_direction.slice(1)
                            : "None (flat or no directional data)"}
                        </dd>
                      </div>
                      {ASPECT_DIRECTIONS.map(direction => {
                        const pct =
                          aspect.direction_percentages_of_directional_area?.[
                            direction.key
                          ];
                        const area =
                          aspect.direction_areas_hectares?.[direction.key];

                        return (
                          <div key={direction.key}>
                            <dt>{direction.label}</dt>
                            <dd>
                              {pct !== null && pct !== undefined
                                ? `${formatNumber(pct)}%`
                                : "Unavailable"}{" "}
                              ({formatNumber(area, 4)} ha)
                            </dd>
                          </div>
                        );
                      })}
                      <div>
                        <dt>
                          Flat terrain (≤{" "}
                          {formatNumber(aspect.flat_slope_threshold_degrees, 1)}°)
                        </dt>
                        <dd>
                          {aspect.flat_terrain_percentage_of_valid_area !== null
                            ? `${formatNumber(aspect.flat_terrain_percentage_of_valid_area)}%`
                            : "Unavailable"}{" "}
                          ({formatNumber(aspect.flat_terrain_area_hectares, 4)} ha)
                        </dd>
                      </div>
                      <div>
                        <dt>Directional coverage</dt>
                        <dd>
                          {formatNumber(
                            aspect.directional_data_coverage_percentage
                          )}
                          %
                        </dd>
                      </div>
                      <div>
                        <dt>Overall coverage</dt>
                        <dd>{formatNumber(aspect.data_coverage_percentage)}%</dd>
                      </div>
                      <div>
                        <dt>Resolution</dt>
                        <dd>
                          {formatResolution(aspect.raster_resolution_metres, " m")}
                        </dd>
                      </div>
                      <div>
                        <dt>Source file</dt>
                        <dd>{aspect.source_file || "Unavailable"}</dd>
                      </div>
                    </dl>
                    {aspect.warning && (
                      <p className="impact-card-note">{aspect.warning}</p>
                    )}
                  </>
                ) : (
                  <p className="impact-unavailable-text">
                    Aspect data was not returned.
                  </p>
                )}
              </section>
            </div>

            {/* WATER PROXIMITY */}
            <section className="impact-detail-card impact-water-card">
              <h3>
                <Waves size={18} color="#60a5fa" />
                Water Proximity (PostGIS)
              </h3>
              {water ? (
                <>
                  <dl className="impact-stat-list impact-water-grid">
                    <div>
                      <dt>Nearest mapped river distance</dt>
                      <dd>{formatDistance(water.nearest_river_distance_m)}</dd>
                    </div>
                    <div>
                      <dt>Nearest river ID</dt>
                      <dd>{water.nearest_river_id ?? "Unavailable"}</dd>
                    </div>
                    <div>
                      <dt>Intersecting river features</dt>
                      <dd>
                        {formatNumber(water.intersecting_river_features, 0)}
                      </dd>
                    </div>
                    <div>
                      <dt>River length inside project</dt>
                      <dd>{formatDistance(water.total_river_length_inside_m)}</dd>
                    </div>
                    <div>
                      <dt>Data source</dt>
                      <dd>{water.data_source || "Unavailable"}</dd>
                    </div>
                    <div>
                      <dt>Method</dt>
                      <dd>{water.analysis_method || "Unavailable"}</dd>
                    </div>
                  </dl>
                  {Array.isArray(water.limitations) &&
                    water.limitations.length > 0 && (
                      <ul className="impact-limitations-list">
                        {water.limitations.map(item => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    )}
                </>
              ) : (
                <div className="impact-prediction-unavailable">
                  <AlertTriangle size={18} />
                  <p>
                    Water proximity data was not returned by the backend. Check
                    that the PostGIS <code>water_rivers</code> table exists and
                    contains mapped river geometries.
                  </p>
                </div>
              )}
            </section>

            {/* NDVI CHANGE (SENTINEL-2) */}
            <NdviChangeSection
              ndvi={assessment.ndviChange}
              error={assessment.ndviError}
            />

            {/* ENVIRONMENTAL ANALYST */}
            <EnvironmentalAnalystSection
              analyst={assessment.environmentalAnalyst}
              error={assessment.analystError}
            />

            {/* SENSITIVITY HEURISTIC */}
            <section className="impact-prediction">
              <div className="impact-prediction-heading">
                <TrendingUp size={22} />
                <div>
                  <h3>Environmental Sensitivity Estimate</h3>
                  <p>
                    Rule-based screening heuristic (60% tree cover, 40% slope
                    above 30°). Not ML or a validated risk prediction.
                  </p>
                </div>
              </div>

              {sensitivity?.available ? (
                <>
                  <div className="impact-score-row">
                    <div>
                      <span className="impact-score-label">
                        Heuristic sensitivity index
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
                      <span>Tree-cover percentage (valid area)</span>
                      <strong>
                        {formatNumber(
                          sensitivity.indicators.treeCoverPercentage
                        )}
                        %
                      </strong>
                      <small>Weight: 60%</small>
                    </div>

                    <div>
                      <span>Area with slope above 30° (valid area)</span>
                      <strong>
                        {formatNumber(
                          sensitivity.indicators.steepSlopePercentage
                        )}
                        %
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
                      "The sensitivity heuristic could not be calculated."}
                  </p>
                </div>
              )}

              <p className="impact-prediction-disclaimer">
                This is a rule-based environmental sensitivity heuristic, not a
                trained ML model, probability of damage, or validated statutory
                risk classification. It excludes water proximity, hazards, and
                biodiversity.
              </p>
            </section>

            {/* METHOD & LIMITATIONS */}
            <div className="impact-warning">
              <AlertTriangle size={17} />
              <span>
                Hazard information is not available yet because validated hazard
                datasets are not connected.
              </span>
            </div>

            {assessment.processingErrors.length > 0 && (
              <div className="impact-processing-errors">
                <strong>Missing data reported by backend response:</strong>

                {assessment.processingErrors.map(item => (
                  <p key={item}>{item}</p>
                ))}
              </div>
            )}

            {assessment.limitations.length > 0 && (
              <section className="impact-detail-card impact-limitations-card">
                <h3>Analysis Limitations</h3>
                <ul className="impact-limitations-list">
                  {assessment.limitations.map(item => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        <div className="impact-info">
          <Info size={18} />

          <p>
            Preliminary spatial screening only. Tree-cover overlap is not proof
            of tree removal. Results depend on raster resolution, valid pixel
            coverage, mapped HydroRIVERS completeness, and the accuracy of the
            saved boundary.
          </p>
        </div>
      </div>
    </div>
  );
}

export default ImpactSimulator;
