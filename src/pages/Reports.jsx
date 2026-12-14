
import React, { useEffect, useState } from "react";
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
  RefreshCw
} from "lucide-react";

import "./Reports.css";

function formatNumber(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return "Unavailable";
  }

  return Number(value).toLocaleString("en-IN", {
    maximumFractionDigits: digits
  });
}

function formatDate(value) {
  if (!value) return "Date unavailable";

  return new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

function Reports() {
  const [report, setReport] = useState(null);

  function loadReport() {
    const saved = localStorage.getItem("ecospectiveAssessmentResult");

    if (!saved) {
      setReport(null);
      return;
    }

    try {
      setReport(JSON.parse(saved));
    } catch {
      setReport(null);
    }
  }

  useEffect(() => {
    loadReport();

    window.addEventListener("storage", loadReport);

    return () => {
      window.removeEventListener("storage", loadReport);
    };
  }, []);

  function printReport() {
    window.print();
  }

  if (!report) {
    return (
      <div className="reports-page">
        <div className="reports-container">
          <div className="reports-heading">
            <div className="reports-eyebrow">
              <FileText size={19} />
              Evidence and Documentation
            </div>

            <h1>Assessment Reports</h1>

            <p>
              Review your environmental assessment findings and generate
              a printable report.
            </p>
          </div>

          <div className="reports-empty">
            <div className="reports-empty-icon">
              <FileText size={34} />
            </div>

            <h2>No Assessment Reports Yet</h2>

            <p>
              Complete a preliminary assessment in the Development Impact
              Simulator. Your saved findings will appear here automatically.
            </p>

            <button
              type="button"
              className="reports-secondary-button"
              onClick={loadReport}
            >
              <RefreshCw size={16} />
              Check for saved report
            </button>
          </div>

          <div className="reports-transparency">
            <Info size={19} />
            <div>
              <strong>Transparent reporting</strong>
              <p>
                Reports will identify data sources, analysis methods,
                assumptions, unavailable layers and limitations. No
                unsupported environmental risk score will be generated.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const findings = report.findings || {};
  const tree = findings.treeCover;
  const slope = findings.slope;
  const elevation = findings.elevation;
  const area = report.boundary?.areaHectares;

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
            Your saved preliminary environmental assessment for the
            proposed development boundary.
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
              onClick={loadReport}
            >
              <RefreshCw size={16} />
              Refresh report
            </button>
          </div>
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
            <p>{report.activity}</p>
          </div>

          <div className="reports-meta-grid">
            <div>
              <Calendar size={16} />
              <span>Generated</span>
              <strong>{formatDate(report.createdAt)}</strong>
            </div>

            <div>
              <MapPin size={16} />
              <span>Study region</span>
              <strong>{report.region || "Wayanad, Kerala, India"}</strong>
            </div>

            <div>
              <FileText size={16} />
              <span>Mapped project area</span>
              <strong>{formatNumber(area)} hectares</strong>
            </div>
          </div>

          {report.description && (
            <section className="reports-section">
              <h3>Project Description</h3>
              <p>{report.description}</p>
            </section>
          )}

          <section className="reports-section">
            <h3>Environmental Findings</h3>

            <div className="reports-findings-grid">
              <div className="reports-finding-card">
                <div className="reports-finding-title">
                  <TreePine size={20} />
                  <strong>Tree-cover overlap</strong>
                </div>

                {tree ? (
                  <>
                    <div className="reports-metric">
                      {formatNumber(
                        tree.estimatedOverlapAreaHectares
                      )}{" "}
                      ha
                    </div>
                    <p>
                      Estimated tree-cover area within the proposed
                      boundary.
                    </p>
                    <p>
                      Share of analysed area:{" "}
                      {formatNumber(tree.percentageOfAnalysedArea)}%
                    </p>
                    {tree.sampled && (
                      <small>
                        Adaptive block sampling used (block size:{" "}
                        {tree.blockSize} pixels).
                      </small>
                    )}
                  </>
                ) : (
                  <p>Tree-cover analysis unavailable.</p>
                )}
              </div>

              <div className="reports-finding-card">
                <div className="reports-finding-title">
                  <Mountain size={20} />
                  <strong>Terrain slope</strong>
                </div>

                {slope ? (
                  <>
                    <div className="reports-metric">
                      {formatNumber(slope.meanDegrees)}°
                    </div>
                    <p>Mean slope within the proposed boundary.</p>
                    <ul>
                      <li>
                        Gentle (&lt;15°):{" "}
                        {formatNumber(
                          slope.gentleAreaSquareMeters / 10000
                        )}{" "}
                        ha
                      </li>
                      <li>
                        Moderate (15–30°):{" "}
                        {formatNumber(
                          slope.moderateAreaSquareMeters / 10000
                        )}{" "}
                        ha
                      </li>
                      <li>
                        Steep (&gt;30°):{" "}
                        {formatNumber(
                          slope.steepAreaSquareMeters / 10000
                        )}{" "}
                        ha
                      </li>
                    </ul>
                  </>
                ) : (
                  <p>Slope analysis unavailable.</p>
                )}
              </div>

              <div className="reports-finding-card">
                <div className="reports-finding-title">
                  <Mountain size={20} />
                  <strong>Elevation</strong>
                </div>

                {elevation ? (
                  <>
                    <div className="reports-metric">
                      {formatNumber(elevation.meanMeters)} m
                    </div>
                    <p>Mean elevation above sea level, as represented by the DEM.</p>
                    <p>
                      Range: {formatNumber(elevation.minimumMeters)} m to{" "}
                      {formatNumber(elevation.maximumMeters)} m
                    </p>
                  </>
                ) : (
                  <p>Elevation analysis unavailable.</p>
                )}
              </div>

              <div className="reports-finding-card reports-pending-card">
                <div className="reports-finding-title">
                  <Waves size={20} />
                  <strong>Water proximity</strong>
                </div>
                <div className="reports-status">Not available</div>
                <p>
                  Validated water-body data is not connected. No proximity
                  measurement has been calculated.
                </p>
              </div>

              <div className="reports-finding-card reports-pending-card">
                <div className="reports-finding-title">
                  <AlertTriangle size={20} />
                  <strong>Hazard information</strong>
                </div>
                <div className="reports-status">Not available</div>
                <p>
                  Validated hazard datasets are not connected. No hazard
                  intersection or risk score has been calculated.
                </p>
              </div>
            </div>
          </section>

          <section className="reports-section">
            <h3>Data Sources</h3>
            <ul className="reports-source-list">
              {(report.dataSources || []).map((source) => (
                <li key={source}>{source}</li>
              ))}
            </ul>
          </section>

          <section className="reports-section">
            <h3>Method and Limitations</h3>
            <ul className="reports-source-list">
              {(report.limitations || []).map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </section>

          {report.processingErrors?.length > 0 && (
            <section className="reports-section">
              <h3>Layers with Processing Errors</h3>
              <ul className="reports-source-list">
                {report.processingErrors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </section>
          )}

          <div className="reports-disclaimer">
            <Info size={18} />
            <p>
              This report is a preliminary spatial screening based on the
              available raster data and user-drawn boundary. It is not a
              statutory environmental clearance, detailed engineering
              survey, legal forest determination or substitute for
              field verification.
            </p>
          </div>

          <footer className="reports-document-footer">
            ECOSPECTIVE · Wayanad Pilot · Generated from saved assessment data
          </footer>
        </article>
      </div>
    </div>
  );
}

export default Reports;
