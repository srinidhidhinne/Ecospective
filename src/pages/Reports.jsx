
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";

import {
  FileText,
  Download,
  TreePine,
  Mountain,
  Waves,
  AlertTriangle,
  Info,
  Calendar,
  MapPin,
  RefreshCw,
  CheckCircle2,
  Database,
  Ruler,
  Activity,
  Compass,
  Route,
  Layers,
  TrendingUp,
  Satellite
} from "lucide-react";

import { getNdviChange } from "../services/api";

import "./Reports.css";

const STORAGE_KEY = "ecospectiveAssessmentResult";

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

function formatNumber(value, digits = 2) {
  if (value === null || value === undefined || value === "") {
    return "Unavailable";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    return "Unavailable";
  }

  return number.toLocaleString("en-IN", {
    maximumFractionDigits: digits
  });
}

function formatDate(value) {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Date unavailable";
  }

  return date.toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function formatObservationDate(value) {
  if (!value) return "Date unavailable";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Date unavailable";
  }

  return date.toLocaleDateString("en-IN", {
    dateStyle: "medium"
  });
}

function formatPercent(value, digits = 2) {
  const number = toFiniteNumber(value);

  return number === null
    ? "Unavailable"
    : `${formatNumber(number, digits)}%`;
}

function getReportProjectId(report) {
  const candidates = [];

  if (
    report &&
    report.projectId !== null &&
    report.projectId !== undefined
  ) {
    candidates.push(report.projectId);
  }

  try {
    const savedBoundary = window.localStorage.getItem(
      "ecospectiveDevelopmentBoundary"
    );

    if (savedBoundary) {
      const parsed = JSON.parse(savedBoundary);

      if (
        parsed &&
        parsed.projectId !== null &&
        parsed.projectId !== undefined
      ) {
        candidates.push(parsed.projectId);
      }
    }
  } catch {
    // Ignore unreadable boundary storage.
  }

  for (const candidate of candidates) {
    const normalized = String(candidate).trim();

    if (/^\d+$/.test(normalized) && Number(normalized) > 0) {
      return normalized;
    }
  }

  return "";
}

function readSavedReport() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);

    if (!saved) {
      return { report: null, error: null };
    }

    const parsed = JSON.parse(saved);

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return {
        report: null,
        error:
          "The saved assessment data is not in a readable format. Run the assessment again to generate a new report."
      };
    }

    return { report: parsed, error: null };
  } catch {
    return {
      report: null,
      error:
        "The saved assessment could not be read from browser storage."
    };
  }
}

function hasValue(value) {
  return value !== null && value !== undefined && value !== "";
}

function toFiniteNumber(value) {
  if (!hasValue(value)) return null;

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function ReportMetric(props) {
  return (
    <div className="reports-finding-card">
      <div className="reports-finding-title">
        {props.icon}
        <strong>{props.title}</strong>
      </div>

      <div className="reports-metric">{props.metric}</div>

      <p>{props.description}</p>

      {props.children}

      {props.note && <small>{props.note}</small>}
    </div>
  );
}

function PendingMetric(props) {
  return (
    <div className="reports-finding-card reports-pending-card">
      <div className="reports-finding-title">
        {props.icon}
        <strong>{props.title}</strong>
      </div>

      <div className="reports-status">
        {props.status || "Not available"}
      </div>

      <p>{props.description}</p>
    </div>
  );
}

function getAreaConsistencyMessages(report, findings) {
  const messages = [];

  const mappedAreaHectares = toFiniteNumber(
    report.boundary && report.boundary.areaHectares
  );

  const mappedAreaSquareMeters =
    mappedAreaHectares !== null
      ? mappedAreaHectares * 10000
      : null;

  if (
    mappedAreaSquareMeters === null ||
    mappedAreaSquareMeters <= 0
  ) {
    messages.push(
      "The mapped project area is missing or invalid. Area comparisons cannot be verified."
    );

    return messages;
  }

  const tree = findings.treeCover;

  const treeArea = toFiniteNumber(
    tree && tree.estimatedOverlapAreaSquareMeters
  );

  if (treeArea !== null) {
    if (treeArea < 0) {
      messages.push(
        "The reported tree-cover overlap area is negative."
      );
    } else if (treeArea > mappedAreaSquareMeters * 1.02) {
      messages.push(
        "Tree-cover overlap exceeds the mapped project area. Review the raster analysis before relying on this value."
      );
    }

    const percentage = toFiniteNumber(
      tree && tree.percentageOfAnalysedArea
    );

    if (
      percentage !== null &&
      (percentage < 0 || percentage > 100)
    ) {
      messages.push(
        "The tree-cover percentage is outside the valid 0–100% range."
      );
    }
  }

  const slope = findings.slope;

  if (slope) {
    const gentle = toFiniteNumber(slope.gentleAreaSquareMeters);
    const moderate = toFiniteNumber(slope.moderateAreaSquareMeters);
    const steep = toFiniteNumber(slope.steepAreaSquareMeters);

    const available = [gentle, moderate, steep].filter(
      value => value !== null
    );

    if (available.length > 0) {
      const classifiedArea = available.reduce(
        (sum, value) => sum + value,
        0
      );

      if (classifiedArea > mappedAreaSquareMeters * 1.02) {
        messages.push(
          "The combined slope-category area exceeds the mapped project area. Review the terrain analysis."
        );
      }

      if (available.some(value => value < 0)) {
        messages.push(
          "One or more slope-category areas are negative."
        );
      }
    }
  }

  return messages;
}

function getAspectSummary(aspect) {
  if (
    !aspect ||
    typeof aspect !== "object" ||
    Array.isArray(aspect)
  ) {
    return null;
  }

  const entries = Object.entries(aspect)
    .map(([direction, value]) => [
      direction,
      toFiniteNumber(value)
    ])
    .filter(([, value]) => value !== null && value > 0);

  const total = entries.reduce(
    (sum, [, value]) => sum + value,
    0
  );

  if (total <= 0) return null;

  return entries
    .map(([direction, value]) => ({
      direction,
      percentage: (value / total) * 100
    }))
    .sort((a, b) => b.percentage - a.percentage);
}

function getSensitivityDetails(sensitivity) {
  if (
    !sensitivity ||
    typeof sensitivity !== "object" ||
    Array.isArray(sensitivity)
  ) {
    return null;
  }

  const score = toFiniteNumber(
    sensitivity.score ??
    sensitivity.sensitivityScore ??
    sensitivity.index
  );

  const indicators = sensitivity.indicators || {};
  const weights = sensitivity.weights || {};

  const treePercentage = toFiniteNumber(
    indicators.treePercentage ??
    indicators.treeCoverPercentage ??
    indicators.treeCover ??
    sensitivity.treePercentage
  );

  const steepPercentage = toFiniteNumber(
    indicators.steepSlopePercentage ??
    indicators.slopeAbove30Percentage ??
    indicators.steepSlope ??
    sensitivity.steepSlopePercentage
  );

  const recommendations = Array.isArray(
    sensitivity.recommendations
  )
    ? sensitivity.recommendations
    : [];

  const limitations = Array.isArray(sensitivity.limitations)
    ? sensitivity.limitations
    : [];

  if (
    score === null &&
    treePercentage === null &&
    steepPercentage === null
  ) {
    return null;
  }

  const category =
    sensitivity.category ||
    sensitivity.riskCategory ||
    (
      score === null
        ? "Unavailable"
        : score < 33
          ? "Low sensitivity"
          : score < 66
            ? "Moderate sensitivity"
            : "High sensitivity"
    );

  return {
    score,
    category,
    method: sensitivity.method,
    modelType: sensitivity.modelType,
    treePercentage,
    steepPercentage,
    treeWeight: toFiniteNumber(
      weights.treeCover ?? weights.tree ?? 60
    ),
    slopeWeight: toFiniteNumber(
      weights.steepSlope ?? weights.slope ?? 40
    ),
    recommendations,
    limitations
  };
}

function EnvironmentalSensitivitySection(props) {
  const sensitivity = props.sensitivity;

  if (!sensitivity) {
    return (
      <section className="reports-section reports-sensitivity-section">
        <h3>
          <TrendingUp size={19} />
          Environmental Sensitivity Estimate
        </h3>

        <div className="reports-quality-note">
          <Info size={18} />

          <p>
            No environmental sensitivity estimate was found in
            the saved assessment. Run the preliminary assessment
            again to generate and save the screening result.
          </p>
        </div>
      </section>
    );
  }

  const scoreIsValid =
    sensitivity.score !== null &&
    sensitivity.score >= 0 &&
    sensitivity.score <= 100;

  const scoreColor =
    sensitivity.category.toLowerCase().includes("high")
      ? "high"
      : sensitivity.category.toLowerCase().includes("low")
        ? "low"
        : "moderate";

  return (
    <section className="reports-section reports-sensitivity-section">
      <h3>
        <TrendingUp size={19} />
        Environmental Sensitivity Estimate
      </h3>

      <p className="reports-section-intro">
        Rule-based screening using tree-cover overlap and
        steep terrain within the mapped project boundary.
      </p>

      <div className="reports-sensitivity-card">
        <div className="reports-sensitivity-heading">
          <div>
            <span className="reports-sensitivity-label">
              Sensitivity index
            </span>

            <div className="reports-sensitivity-score">
              {scoreIsValid
                ? `${formatNumber(sensitivity.score, 0)}/100`
                : "Unavailable"}
            </div>
          </div>

          <span
            className={`reports-sensitivity-category ${scoreColor}`}
          >
            {sensitivity.category}
          </span>
        </div>

        {scoreIsValid && (
          <div
            className="reports-sensitivity-track"
            role="img"
            aria-label={`Environmental sensitivity index ${sensitivity.score} out of 100`}
          >
            <div
              className={`reports-sensitivity-fill ${scoreColor}`}
              style={{
                width: `${sensitivity.score}%`
              }}
            />
          </div>
        )}

        <div className="reports-sensitivity-indicators">
          <div className="reports-sensitivity-indicator">
            <TreePine size={19} />

            <div>
              <strong>
                {sensitivity.treePercentage !== null
                  ? `${formatNumber(sensitivity.treePercentage)}%`
                  : "Unavailable"}
              </strong>

              <span>Tree-cover percentage</span>

              <small>
                Weight: {formatNumber(sensitivity.treeWeight, 0)}%
              </small>
            </div>
          </div>

          <div className="reports-sensitivity-indicator">
            <Mountain size={19} />

            <div>
              <strong>
                {sensitivity.steepPercentage !== null
                  ? `${formatNumber(sensitivity.steepPercentage)}%`
                  : "Unavailable"}
              </strong>

              <span>Area with slope above 30°</span>

              <small>
                Weight: {formatNumber(sensitivity.slopeWeight, 0)}%
              </small>
            </div>
          </div>
        </div>

        {sensitivity.recommendations.length > 0 && (
          <div className="reports-sensitivity-recommendations">
            <h4>Screening recommendations</h4>

            <ul className="reports-source-list">
              {sensitivity.recommendations.map(
                (recommendation, index) => (
                  <li key={`${index}-${recommendation}`}>
                    {recommendation}
                  </li>
                )
              )}
            </ul>
          </div>
        )}

        {sensitivity.limitations.length > 0 && (
          <div className="reports-sensitivity-limitations">
            <strong>Screening limitations</strong>

            <ul className="reports-source-list">
              {sensitivity.limitations.map(
                (limitation, index) => (
                  <li key={`${index}-${limitation}`}>
                    {limitation}
                  </li>
                )
              )}
            </ul>
          </div>
        )}

        <div className="reports-sensitivity-disclaimer">
          <Info size={17} />

          <p>
            This is a heuristic environmental sensitivity index,
            not a trained machine-learning model, probability of
            damage or statutory environmental risk classification.
            It excludes water, hazards and biodiversity.
          </p>
        </div>
      </div>
    </section>
  );
}

function NdviChangeSection(props) {
  const ndvi = props.ndvi;
  const dates = (ndvi && ndvi.observation_dates) || {};
  const hasStatistics =
    ndvi && ndvi.status === "ndvi_change_completed";
  const threshold = ndvi
    ? toFiniteNumber(ndvi.near_zero_threshold_ndvi)
    : null;
  const limitations =
    ndvi && Array.isArray(ndvi.limitations)
      ? ndvi.limitations
      : [];
  const resolution =
    ndvi && Array.isArray(ndvi.raster_resolution_metres)
      ? `${ndvi.raster_resolution_metres
          .map(value => formatNumber(value))
          .join(" m × ")} m`
      : "Unavailable";

  return (
    <section className="reports-section reports-ndvi-section">
      <div className="reports-ndvi-heading">
        <div>
          <h3>
            <Satellite size={19} />
            Sentinel-2 NDVI Change
          </h3>

          <p className="reports-section-intro">
            NDVI change between two Sentinel-2 observation dates,
            calculated from the existing processed raster inside
            the saved project boundary.
          </p>
        </div>

        {ndvi && !props.loading && !props.error && (
          <span
            className={`reports-ndvi-status ${
              hasStatistics ? "available" : "insufficient"
            }`}
          >
            {hasStatistics
              ? "NDVI change available"
              : "Insufficient valid coverage"}
          </span>
        )}
      </div>

      {props.loading && (
        <div className="reports-quality-note">
          <RefreshCw size={18} />

          <p>
            Loading Sentinel-2 NDVI change results for the saved
            project...
          </p>
        </div>
      )}

      {!props.loading && props.error && (
        <div className="reports-quality-note reports-ndvi-error">
          <AlertTriangle size={18} />

          <div>
            <strong>NDVI change results could not be loaded</strong>

            <p>{props.error}</p>

            <p>
              Check that the backend is running and that the saved
              project boundary exists in the database. The other
              report sections are not affected.
            </p>
          </div>
        </div>
      )}

      {!props.loading && !props.error && !ndvi && (
        <div className="reports-quality-note">
          <Info size={18} />

          <p>
            No saved project is available for NDVI change analysis.
            Save a project boundary in Map Explorer and run the
            assessment in the Development Impact Simulator to link
            the report to a saved project.
          </p>
        </div>
      )}

      {!props.loading && !props.error && ndvi && (
        <>
          <div className="reports-road-overview reports-ndvi-overview">
            <div>
              <span>Earlier observation</span>
              <strong>
                {formatObservationDate(dates.earlier)}
              </strong>
            </div>

            <div>
              <span>Later observation</span>
              <strong>
                {formatObservationDate(dates.later)}
              </strong>
            </div>

            <div>
              <span>Valid-data coverage</span>
              <strong>
                {formatPercent(ndvi.valid_data_coverage_percent)}
              </strong>
            </div>

            <div>
              <span>Valid pixels</span>
              <strong>
                {formatNumber(ndvi.valid_pixel_count, 0)}
              </strong>
            </div>
          </div>

          {hasStatistics ? (
            <div className="reports-road-overview reports-ndvi-overview">
              <div>
                <span>Mean NDVI change</span>
                <strong>
                  {formatNumber(ndvi.mean_ndvi_change, 4)}
                </strong>
              </div>

              <div>
                <span>Median NDVI change</span>
                <strong>
                  {formatNumber(ndvi.median_ndvi_change, 4)}
                </strong>
              </div>

              <div>
                <span>Negative change</span>
                <strong>
                  {formatPercent(ndvi.negative_change_percent)}
                </strong>
              </div>

              <div>
                <span>Near-zero change</span>
                <strong>
                  {formatPercent(ndvi.near_zero_change_percent)}
                </strong>
              </div>

              <div>
                <span>Positive change</span>
                <strong>
                  {formatPercent(ndvi.positive_change_percent)}
                </strong>
              </div>
            </div>
          ) : (
            <div className="reports-quality-note reports-ndvi-error">
              <AlertTriangle size={18} />

              <div>
                <strong>Insufficient valid coverage</strong>

                <p>
                  {ndvi.warning ||
                    "Valid NDVI change coverage is insufficient. Statistics are not reported for this boundary."}
                </p>

                <p>
                  Mean change, median change and change-class
                  percentages are not reported for this boundary.
                </p>
              </div>
            </div>
          )}

          {threshold !== null && hasStatistics && (
            <p className="reports-ndvi-threshold">
              Negative change: value below -
              {formatNumber(threshold, 2)}. Near-zero change: value
              between -{formatNumber(threshold, 2)} and +
              {formatNumber(threshold, 2)}. Positive change: value
              above +{formatNumber(threshold, 2)}. Classes do not
              overlap and sum to 100% of valid pixels.
            </p>
          )}

          <div className="reports-ndvi-meta">
            <div>
              <span>Change definition</span>
              <strong>
                {ndvi.change_definition || "Unavailable"}
              </strong>
            </div>

            <div>
              <span>Raster resolution</span>
              <strong>{resolution}</strong>
            </div>

            <div>
              <span>Raster CRS</span>
              <strong>{ndvi.raster_crs || "Unavailable"}</strong>
            </div>

            <div>
              <span>Data source</span>
              <strong>{ndvi.data_source || "Unavailable"}</strong>
            </div>

            <div>
              <span>Source file</span>
              <strong>{ndvi.source_file || "Unavailable"}</strong>
            </div>

            <div>
              <span>Pixel inclusion rule</span>
              <strong>
                {ndvi.pixel_inclusion_rule || "Unavailable"}
              </strong>
            </div>
          </div>

          <div className="reports-quality-note reports-ndvi-interpretation">
            <Info size={18} />

            <div>
              <strong>What NDVI change means</strong>

              <p>
                NDVI change measures vegetation greenness change
                between the two observation dates. It does not prove
                deforestation, construction or environmental damage.
                A negative value can come from seasonal variation,
                agriculture, harvesting, land management or other
                factors.
              </p>

              {ndvi.interpretation && (
                <p>{ndvi.interpretation}</p>
              )}
            </div>
          </div>

          {limitations.length > 0 && (
            <div className="reports-ndvi-limitations">
              <h4>NDVI data limitations</h4>

              <ul className="reports-source-list">
                {limitations.map(function (limitation, index) {
                  return (
                    <li key={`${index}-${limitation}`}>
                      {limitation}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}

      {!props.loading && !ndvi && (
        <div className="reports-quality-note reports-ndvi-interpretation">
          <Info size={18} />

          <p>
            NDVI change measures vegetation greenness change between
            the observation dates. It does not prove deforestation,
            construction or environmental damage.
          </p>
        </div>
      )}
    </section>
  );
}

function RoadExposureSection(props) {
  const report = props.report;

  if (!report) {
    return (
      <section className="reports-section reports-road-section">
        <h3>
          <Route size={19} />
          District-wide Road Environmental Exposure
        </h3>

        <div className="reports-quality-note">
          <Info size={18} />

          <p>
            The precomputed road environmental exposure report
            could not be loaded. Check that the backend is running
            and that the road report JSON exists.
            {props.error ? ` ${props.error}` : ""}
          </p>
        </div>
      </section>
    );
  }

  const zones = [
    {
      key: "0_50m",
      label: "0–50 metres",
      tree: report.tree_cover?.["0_50m"],
      slope: report.slope?.["0_50m"],
      built: report.ghsl_built_up_change_2015_2020?.["0_50m"]
    },
    {
      key: "50_100m",
      label: "50–100 metres",
      tree: report.tree_cover?.["50_100m"],
      slope: report.slope?.["50_100m"],
      built: report.ghsl_built_up_change_2015_2020?.["50_100m"]
    },
    {
      key: "100_250m",
      label: "100–250 metres",
      tree: report.tree_cover?.["100_250m"],
      slope: report.slope?.["100_250m"],
      built: report.ghsl_built_up_change_2015_2020?.["100_250m"]
    }
  ];

  const roadNetwork = report.road_network || {};
  const rivers = report.rivers || {};
  const bufferAreas = report.buffer_zone_areas_km2 || {};
  const limitations = Array.isArray(report.limitations)
    ? report.limitations
    : [];

  return (
    <section className="reports-section reports-road-section">
      <div className="reports-road-heading">
        <div>
          <h3>
            <Route size={19} />
            District-wide Road Environmental Exposure
          </h3>

          <p className="reports-section-intro">
            Spatial analysis of the mapped road network and
            environmental characteristics within three distance
            bands across Wayanad district.
          </p>
        </div>

        <span className="reports-road-status">
          Analysis available
        </span>
      </div>

      <div className="reports-road-overview">
        <div>
          <span>Mapped road length</span>
          <strong>
            {formatNumber(roadNetwork.total_road_length_km)} km
          </strong>
        </div>

        <div>
          <span>Road line features</span>
          <strong>
            {formatNumber(roadNetwork.line_features, 0)}
          </strong>
        </div>

        <div>
          <span>River features</span>
          <strong>
            {formatNumber(rivers.river_features, 0)}
          </strong>
        </div>

        <div>
          <span>Road length within 30m of rivers</span>
          <strong>
            {formatNumber(
              rivers.road_length_within_30m_of_rivers_km
            )} km
          </strong>
        </div>
      </div>

      <h4 className="reports-road-subheading">
        Environmental characteristics by road-distance band
      </h4>

      <div className="reports-road-table-wrapper">
        <table className="reports-road-table">
          <thead>
            <tr>
              <th>Distance band</th>
              <th>Zone area (km²)</th>
              <th>Tree cover (%)</th>
              <th>Mean slope</th>
              <th>Slope above 15°</th>
              <th>Built-up change (ha)</th>
            </tr>
          </thead>

          <tbody>
            {zones.map(zone => (
              <tr key={zone.key}>
                <td>{zone.label}</td>

                <td>
                  {formatNumber(bufferAreas[zone.key])}
                </td>

                <td>
                  {formatNumber(
                    zone.tree?.tree_cover_percent
                  )}%
                </td>

                <td>
                  {formatNumber(zone.slope?.mean)}°
                </td>

                <td>
                  {formatNumber(
                    zone.slope?.above_15_degrees_percent
                  )}%
                </td>

                <td>
                  {formatNumber(
                    zone.built?.net_change_hectares
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="reports-road-detail-grid">
        {zones.map(zone => (
          <div
            className="reports-finding-card"
            key={`${zone.key}-detail`}
          >
            <div className="reports-finding-title">
              <Layers size={19} />
              <strong>{zone.label}</strong>
            </div>

            <div className="reports-road-detail-item">
              <TreePine size={16} />
              <span>
                Tree-cover pixels above threshold:{" "}
                {formatNumber(
                  zone.tree?.tree_cover_percent
                )}%
              </span>
            </div>

            <div className="reports-road-detail-item">
              <Mountain size={16} />
              <span>
                Mean slope: {formatNumber(zone.slope?.mean)}°
              </span>
            </div>

            <div className="reports-road-detail-item">
              <Mountain size={16} />
              <span>
                Above 30°:{" "}
                {formatNumber(
                  zone.slope?.above_30_degrees_percent
                )}%
              </span>
            </div>

            <div className="reports-road-detail-item">
              <Activity size={16} />
              <span>
                GHSL net built-up change:{" "}
                {formatNumber(
                  zone.built?.net_change_hectares
                )} ha
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="reports-road-river-note">
        <Waves size={18} />

        <div>
          <strong>Road–river spatial relationship</strong>

          <p>
            {formatNumber(
              rivers.roads_intersecting_rivers,
              0
            )} mapped road features intersect river features.
            Approximately{" "}
            {formatNumber(
              rivers.road_length_within_30m_of_rivers_km
            )} km of mapped roads lie within{" "}
            {formatNumber(
              rivers.river_buffer_distance_m,
              0
            )} metres of rivers. These are spatial proximity
            measurements, not evidence of pollution or ecological
            damage.
          </p>
        </div>
      </div>

      <div className="reports-road-method">
        <h4>Methodology and interpretation</h4>

        <ul className="reports-source-list">
          <li>
            Road network: OpenStreetMap mapped roads clipped
            to the Wayanad district boundary.
          </li>

          <li>
            Distance bands: non-overlapping road buffers of
            0–50m, 50–100m and 100–250m, clipped to the district
            boundary.
          </li>

          <li>
            Analysis coordinate system:{" "}
            {report.analysis_crs || "Not specified"}.
          </li>

          <li>
            Tree cover: ESA WorldCover 2021 classification;
            percentages are based on valid raster pixels with
            tree-cover values above 0.5.
          </li>

          <li>
            Slope: terrain raster statistics, with approximately
            90-metre raster resolution.
          </li>

          <li>
            Built-up change: GHSL estimated built-up surface
            change between 2015 and 2020 within the road-distance
            bands.
          </li>

          <li>
            Raster sampling uses pixel-centre inclusion.
          </li>
        </ul>
      </div>

      <div className="reports-quality-note">
        <AlertTriangle size={18} />

        <div>
          <strong>Important interpretation limitations</strong>

          <ul className="reports-source-list">
            {limitations.map((limitation, index) => (
              <li key={`${index}-${limitation}`}>
                {limitation}
              </li>
            ))}
          </ul>

          <p>
            These results describe spatial exposure around
            currently mapped roads. They do not establish when
            roads were constructed or prove that roads caused
            vegetation loss or built-up expansion.
          </p>
        </div>
      </div>
    </section>
  );
}

function Reports() {
  const [report, setReport] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lastRefreshed, setLastRefreshed] = useState(null);

  const [roadReport, setRoadReport] = useState(null);
  const [roadError, setRoadError] = useState(null);
  const [roadLoading, setRoadLoading] = useState(true);

  const [ndviData, setNdviData] = useState(null);
  const [ndviError, setNdviError] = useState(null);
  const [ndviLoading, setNdviLoading] = useState(false);
  const ndviRequestRef = useRef(0);

  const loadNdviReport = useCallback(async function (projectId) {
    const requestId = ndviRequestRef.current + 1;
    ndviRequestRef.current = requestId;

    if (!projectId) {
      setNdviData(null);
      setNdviError(null);
      setNdviLoading(false);
      return;
    }

    setNdviLoading(true);
    setNdviError(null);

    try {
      const data = await getNdviChange(projectId);

      if (ndviRequestRef.current !== requestId) return;

      setNdviData(data);
    } catch (error) {
      if (ndviRequestRef.current !== requestId) return;

      setNdviData(null);
      setNdviError(
        error.message || "Unable to load NDVI change results."
      );
    } finally {
      if (ndviRequestRef.current === requestId) {
        setNdviLoading(false);
      }
    }
  }, []);

  const loadReport = useCallback(function () {
    const result = readSavedReport();

    setReport(result.report);
    setLoadError(result.error);
    setLastRefreshed(new Date());
    loadNdviReport(getReportProjectId(result.report));
  }, [loadNdviReport]);

  const loadRoadReport = useCallback(async function () {
    setRoadLoading(true);
    setRoadError(null);

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/v1/reports/road-exposure`
      );

      if (!response.ok) {
        let message = "Road exposure report could not be loaded.";

        try {
          const errorData = await response.json();
          message = errorData.detail || message;
        } catch {
          // Keep the default error message.
        }

        throw new Error(message);
      }

      const data = await response.json();

      setRoadReport(data);
    } catch (error) {
      setRoadReport(null);
      setRoadError(
        error.message || "Unable to connect to the backend."
      );
    } finally {
      setRoadLoading(false);
    }
  }, []);

  const refreshAll = useCallback(function () {
    loadReport();
    loadRoadReport();
  }, [loadReport, loadRoadReport]);

  useEffect(function () {
    refreshAll();

    function handleStorage(event) {
      if (!event || event.key === STORAGE_KEY || event.key === null) {
        loadReport();
      }
    }

    function handleAssessmentSaved() {
      loadReport();
    }

    window.addEventListener("storage", handleStorage);

    window.addEventListener(
      "ecospective-assessment-saved",
      handleAssessmentSaved
    );

    return function () {
      window.removeEventListener("storage", handleStorage);

      window.removeEventListener(
        "ecospective-assessment-saved",
        handleAssessmentSaved
      );
    };
  }, [refreshAll, loadReport]);

  const findings = useMemo(function () {
    return report &&
      report.findings &&
      typeof report.findings === "object"
      ? report.findings
      : {};
  }, [report]);

  const consistencyMessages = useMemo(
    function () {
      return report
        ? getAreaConsistencyMessages(report, findings)
        : [];
    },
    [report, findings]
  );

  const aspectSummary = useMemo(
    function () {
      return getAspectSummary(findings.aspect);
    },
    [findings.aspect]
  );

  const sensitivityDetails = useMemo(
    function () {
      return report
        ? getSensitivityDetails(report.environmentalSensitivity)
        : null;
    },
    [report]
  );

  function printReport() {
    window.print();
  }

  if (!report) {
    return (
      <div className="reports-page">
        <div className="reports-container">
          <div className="reports-heading reports-no-print">
            <div className="reports-eyebrow">
              <FileText size={19} />
              Evidence and Documentation
            </div>

            <h1>Assessment Reports</h1>

            <p>
              Review environmental assessment findings and
              district-wide road exposure evidence.
            </p>

            <div className="reports-actions">
              <button
                type="button"
                className="reports-secondary-button"
                onClick={refreshAll}
              >
                <RefreshCw size={16} />
                Refresh reports
              </button>

              <button
                type="button"
                className="reports-primary-button"
                onClick={printReport}
                disabled={!roadReport}
              >
                <Download size={17} />
                Save road report as PDF
              </button>
            </div>
          </div>

          <div className="reports-empty">
            <div className="reports-empty-icon">
              <FileText size={34} />
            </div>

            <h2>
              {loadError
                ? "Saved Assessment Could Not Be Loaded"
                : "No Project-Boundary Assessment Yet"}
            </h2>

            <p>
              {loadError ||
                "Complete and save a preliminary assessment in the Development Impact Simulator to display its project-specific findings here."}
            </p>

            <button
              type="button"
              className="reports-secondary-button"
              onClick={loadReport}
            >
              <RefreshCw size={16} />
              Check saved assessment
            </button>
          </div>

          {roadLoading ? (
            <div className="reports-loading">
              Loading district-wide road exposure report...
            </div>
          ) : (
            <article className="reports-document">
              <div className="reports-document-header">
                <div>
                  <div className="reports-document-brand">
                    ECOSPECTIVE
                  </div>

                  <p className="reports-document-subtitle">
                    Wayanad Road Environmental Exposure Report
                  </p>
                </div>

                <div className="reports-document-label">
                  DISTRICT ANALYSIS
                </div>
              </div>

              <RoadExposureSection
                report={roadReport}
                error={roadError}
              />

              <div className="reports-disclaimer">
                <Info size={18} />

                <p>
                  This is a spatial screening report, not statutory
                  environmental clearance or proof of environmental
                  causation.
                </p>
              </div>

              <footer className="reports-document-footer">
                ECOSPECTIVE · Wayanad Pilot · Road Environmental Exposure
              </footer>
            </article>
          )}

          <div className="reports-transparency">
            <Info size={19} />

            <div>
              <strong>Transparent reporting</strong>

              <p>
                Reports distinguish measured findings from
                unavailable layers, assumptions and data limitations.
                No unsupported environmental risk score is generated.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const tree = findings.treeCover;
  const slope = findings.slope;
  const elevation = findings.elevation;

  const area =
    report.boundary && report.boundary.areaHectares;

  const dataSources = Array.isArray(report.dataSources)
    ? report.dataSources
    : [];

  const limitations = Array.isArray(report.limitations)
    ? report.limitations
    : [];

  const processingErrors = Array.isArray(report.processingErrors)
    ? report.processingErrors
    : [];

  const generatedAt = report.createdAt || report.generatedAt;

  const treeArea = tree && tree.estimatedOverlapAreaHectares;
  const treePercentage = tree && tree.percentageOfAnalysedArea;

  const gentleArea = slope && slope.gentleAreaSquareMeters;
  const moderateArea = slope && slope.moderateAreaSquareMeters;
  const steepArea = slope && slope.steepAreaSquareMeters;

  const waterUnavailable =
    !findings.water ||
    String(findings.water.status || "").toLowerCase() ===
      "unavailable";

  const hazardsUnavailable =
    !findings.hazards ||
    String(findings.hazards.status || "").toLowerCase() ===
      "unavailable";

  return (
    <div className="reports-page">
      <div className="reports-container">
        <div className="reports-heading reports-no-print">
          <div className="reports-eyebrow">
            <FileText size={19} />
            Evidence and Documentation
          </div>

          <h1>Assessment Reports</h1>

          <p>
            Saved project-boundary assessment and district-wide
            road environmental exposure evidence.
          </p>

          <div className="reports-actions">
            <button
              type="button"
              className="reports-primary-button"
              onClick={printReport}
            >
              <Download size={17} />
              Save as PDF
            </button>

            <button
              type="button"
              className="reports-secondary-button"
              onClick={refreshAll}
            >
              <RefreshCw size={16} />
              Refresh reports
            </button>
          </div>

          {lastRefreshed && (
            <p className="reports-refresh-note">
              <CheckCircle2 size={13} />
              Last checked: {formatDate(lastRefreshed)}
            </p>
          )}
        </div>

        <article className="reports-document">
          <div className="reports-document-header">
            <div>
              <div className="reports-document-brand">
                ECOSPECTIVE
              </div>

              <p className="reports-document-subtitle">
                Preliminary Environmental Assessment Report
              </p>
            </div>

            <div className="reports-document-label">
              PRELIMINARY REPORT
            </div>
          </div>

          <div className="reports-title-block">
            <h2>{report.projectName || "Untitled Project"}</h2>

            <p>
              {report.activity || "Development activity not specified"}
            </p>

            {report.description && (
              <p className="reports-project-description">
                {report.description}
              </p>
            )}
          </div>

          <div className="reports-meta-grid">
            <div>
              <Calendar size={16} />
              <span>Generated</span>
              <strong>{formatDate(generatedAt)}</strong>
            </div>

            <div>
              <MapPin size={16} />
              <span>Study region</span>
              <strong>
                {report.region || "Wayanad, Kerala, India"}
              </strong>
            </div>

            <div>
              <Ruler size={16} />
              <span>Mapped project area</span>
              <strong>
                {formatNumber(area)} hectares
              </strong>
            </div>
          </div>

          <section className="reports-section">
            <h3>Project-Boundary Environmental Findings</h3>

            <p className="reports-section-intro">
              Values below are reproduced from the saved assessment.
              “Unavailable” means the corresponding result was not
              present in the saved data.
            </p>

            <div className="reports-findings-grid">
              {tree ? (
                <ReportMetric
                  icon={<TreePine size={20} />}
                  title="Tree-cover overlap"
                  metric={
                    hasValue(treeArea)
                      ? `${formatNumber(treeArea)} ha`
                      : "Unavailable"
                  }
                  description="Estimated mapped tree-cover area within the proposed boundary. This is exposure, not confirmed vegetation loss."
                  note={
                    tree.sampled
                      ? `Adaptive block sampling used (block size: ${formatNumber(
                          tree.blockSize,
                          0
                        )} pixels).`
                      : null
                  }
                >
                  <p>
                    Share of analysed area:{" "}
                    {hasValue(treePercentage)
                      ? `${formatNumber(treePercentage)}%`
                      : "Unavailable"}
                  </p>
                </ReportMetric>
              ) : (
                <PendingMetric
                  icon={<TreePine size={20} />}
                  title="Tree-cover overlap"
                  description="Tree-cover analysis was not included in the saved assessment."
                />
              )}

              {slope ? (
                <ReportMetric
                  icon={<Mountain size={20} />}
                  title="Terrain slope"
                  metric={
                    hasValue(slope.meanDegrees)
                      ? `${formatNumber(slope.meanDegrees)}°`
                      : "Unavailable"
                  }
                  description="Mean slope within the proposed boundary, based on the available terrain raster."
                >
                  <ul>
                    <li>
                      Gentle (&lt;15°):{" "}
                      {hasValue(gentleArea)
                        ? `${formatNumber(Number(gentleArea) / 10000)} ha`
                        : "Unavailable"}
                    </li>

                    <li>
                      Moderate (15–30°):{" "}
                      {hasValue(moderateArea)
                        ? `${formatNumber(Number(moderateArea) / 10000)} ha`
                        : "Unavailable"}
                    </li>

                    <li>
                      Steep (&gt;30°):{" "}
                      {hasValue(steepArea)
                        ? `${formatNumber(Number(steepArea) / 10000)} ha`
                        : "Unavailable"}
                    </li>
                  </ul>
                </ReportMetric>
              ) : (
                <PendingMetric
                  icon={<Mountain size={20} />}
                  title="Terrain slope"
                  description="Slope analysis was not included in the saved assessment."
                />
              )}

              {elevation ? (
                <ReportMetric
                  icon={<Activity size={20} />}
                  title="Elevation"
                  metric={
                    hasValue(elevation.meanMeters)
                      ? `${formatNumber(elevation.meanMeters)} m`
                      : "Unavailable"
                  }
                  description="Mean elevation above sea level as represented by the available digital elevation model."
                >
                  <p>
                    Range: {formatNumber(elevation.minimumMeters)} m
                    {" "}to {formatNumber(elevation.maximumMeters)} m
                  </p>
                </ReportMetric>
              ) : (
                <PendingMetric
                  icon={<Activity size={20} />}
                  title="Elevation"
                  description="Elevation analysis was not included in the saved assessment."
                />
              )}

              {aspectSummary ? (
                <ReportMetric
                  icon={<Compass size={20} />}
                  title="Terrain aspect"
                  metric={aspectSummary[0].direction}
                  description="Most represented slope-facing direction in the available aspect raster."
                >
                  <ul>
                    {aspectSummary.slice(0, 3).map(item => (
                      <li key={item.direction}>
                        {item.direction}:{" "}
                        {formatNumber(item.percentage)}%
                      </li>
                    ))}
                  </ul>
                </ReportMetric>
              ) : (
                <PendingMetric
                  icon={<Compass size={20} />}
                  title="Terrain aspect"
                  description="Aspect analysis was not included in the saved assessment."
                />
              )}

              {waterUnavailable ? (
                <PendingMetric
                  icon={<Waves size={20} />}
                  title="Water proximity"
                  description={
                    (findings.water && findings.water.note) ||
                    "A validated water-body proximity result was not included in this saved assessment. No distance or setback conclusion is reported."
                  }
                />
              ) : (
                <ReportMetric
                  icon={<Waves size={20} />}
                  title="Water proximity"
                  metric="Result recorded"
                  description={
                    findings.water.note ||
                    "A water-proximity result is present in the saved assessment."
                  }
                />
              )}

              {hazardsUnavailable ? (
                <PendingMetric
                  icon={<AlertTriangle size={20} />}
                  title="Hazard information"
                  description={
                    (findings.hazards && findings.hazards.note) ||
                    "Validated hazard datasets and a hazard-intersection result were not included. No hazard risk score is reported."
                  }
                />
              ) : (
                <ReportMetric
                  icon={<AlertTriangle size={20} />}
                  title="Hazard information"
                  metric="Result recorded"
                  description={
                    findings.hazards.note ||
                    "A hazard result is present in the saved assessment."
                  }
                />
              )}
            </div>
          </section>

          <EnvironmentalSensitivitySection
            sensitivity={sensitivityDetails}
          />

          <NdviChangeSection
            ndvi={ndviData}
            loading={ndviLoading}
            error={ndviError}
          />

          <RoadExposureSection
            report={roadReport}
            error={
              roadLoading
                ? "The report is still loading."
                : roadError
            }
          />

          {consistencyMessages.length > 0 && (
            <section className="reports-section">
              <h3>Data Consistency Checks</h3>

              <div className="reports-quality-note">
                <AlertTriangle size={17} />

                <div>
                  <strong>Review required</strong>

                  <ul>
                    {consistencyMessages.map((message, index) => (
                      <li key={`${index}-${message}`}>
                        {message}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          )}

          <section className="reports-section">
            <h3>Project Assessment Data Sources</h3>

            {dataSources.length > 0 ? (
              <ul className="reports-source-list">
                {dataSources.map(function (source, index) {
                  return (
                    <li key={`${index}-${String(source)}`}>
                      {String(source)}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>
                Data-source details were not recorded in the
                saved assessment.
              </p>
            )}
          </section>

          <section className="reports-section">
            <h3>Project Assessment Method and Limitations</h3>

            {limitations.length > 0 ? (
              <ul className="reports-source-list">
                {limitations.map(function (limitation, index) {
                  return (
                    <li key={`${index}-${String(limitation)}`}>
                      {String(limitation)}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>
                Method and limitation notes were not recorded in
                the saved assessment. Interpret all results as
                preliminary screening only.
              </p>
            )}
          </section>

          {processingErrors.length > 0 && (
            <section className="reports-section">
              <h3>Layers with Processing Errors</h3>

              <ul className="reports-source-list">
                {processingErrors.map(function (error, index) {
                  return (
                    <li key={`${index}-${String(error)}`}>
                      {String(error)}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className="reports-section reports-quality-section">
            <h3>Interpretation Notes</h3>

            <div className="reports-quality-note">
              <Database size={17} />

              <p>
                Project-boundary findings reflect the assessment
                object saved in this browser. The district-wide
                road exposure report is loaded separately from the
                backend's precomputed JSON output. Refreshing does
                not rerun GIS raster analysis.
              </p>
            </div>

            {consistencyMessages.length === 0 && (
              <div className="reports-quality-note">
                <CheckCircle2 size={17} />

                <p>
                  Basic area consistency checks did not identify
                  an obvious mismatch between the mapped project
                  area and the reported tree-cover and
                  slope-category areas. This is an automated
                  plausibility check, not independent GIS validation.
                </p>
              </div>
            )}
          </section>

          <div className="reports-disclaimer">
            <Info size={18} />

            <p>
              This report is a preliminary spatial screening based
              on available raster data and the user-drawn boundary.
              It is not statutory environmental clearance, a
              detailed engineering survey, a legal forest
              determination or a substitute for field verification.
              Spatial proximity does not establish environmental
              causation.
            </p>
          </div>

          <footer className="reports-document-footer">
            ECOSPECTIVE · Wayanad Pilot · Environmental Evidence Report
          </footer>
        </article>
      </div>
    </div>
  );
}

export default Reports;
