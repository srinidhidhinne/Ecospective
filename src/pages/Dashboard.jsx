
import React, { useState, useEffect } from "react";

import {
  Leaf,
  Mountain,
  Droplets,
  Activity,
  ArrowUpRight,
  TreePine,
  Waves,
  Sprout,
  Map,
  FileText,
  ClipboardCheck,
  Route,
  ChevronRight,
  TrendingUp,
  AlertCircle
} from "lucide-react";

import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from "recharts";

import StatCard from "../components/StatCard";

const roadExposureData = [
  {
    zone: "0–50 m",
    treeCover: 88.83,
    steepSlope: 3.19
  },
  {
    zone: "50–100 m",
    treeCover: 90.24,
    steepSlope: 3.94
  },
  {
    zone: "100–250 m",
    treeCover: 87.79,
    steepSlope: 7.32
  }
];

function readLatestAssessment() {
  try {
    const saved = localStorage.getItem(
      "ecospectiveAssessmentResult"
    );

    if (!saved) {
      return null;
    }

    return JSON.parse(saved);
  } catch (error) {
    console.error("Unable to read saved assessment:", error);
    return null;
  }
}

function getSensitivity(report) {
  if (!report || !report.environmentalSensitivity) {
    return null;
  }

  const sensitivity = report.environmentalSensitivity;

  return {
    score:
      sensitivity.score ??
      sensitivity.sensitivityScore ??
      sensitivity.index ??
      null,

    category:
      sensitivity.category ??
      sensitivity.riskCategory ??
      "Not classified"
  };
}

function Dashboard({ setActivePage }) {
  const [latestAssessment, setLatestAssessment] = useState(null);

  const [selectedMetric, setSelectedMetric] = useState("treeCover");

  useEffect(function () {
    function loadAssessment() {
      setLatestAssessment(readLatestAssessment());
    }

    loadAssessment();

    window.addEventListener(
      "storage",
      loadAssessment
    );

    window.addEventListener(
      "ecospective-assessment-saved",
      loadAssessment
    );

    return function () {
      window.removeEventListener(
        "storage",
        loadAssessment
      );

      window.removeEventListener(
        "ecospective-assessment-saved",
        loadAssessment
      );
    };
  }, []);

  function navigateTo(page) {
    setActivePage(page);
  }

  function getChartValue(item) {
    if (selectedMetric === "treeCover") {
      return item.treeCover;
    }

    return item.steepSlope;
  }

  const sensitivity = getSensitivity(latestAssessment);

  const projectName =
    latestAssessment?.projectName ||
    latestAssessment?.project_name ||
    latestAssessment?.name ||
    "Latest project assessment";

  const metricLabel =
    selectedMetric === "treeCover"
      ? "Tree cover"
      : "Slope above 15°";

  return (
    <div className="dashboard">

      {/* HERO SECTION */}

      <section className="welcome-section">

        <div className="welcome-content">

          <div className="eyebrow">
            <span className="live-dot"></span>
            ENVIRONMENTAL RESEARCH WORKSPACE
          </div>

          <h1>
            Understand the land.
            <br />
            <span>Protect its future.</span>
          </h1>

          <p>
            Explore environmental conditions, examine
            road-related exposure and evaluate the
            potential impacts of development activities
            across Wayanad.
          </p>

          <div className="hero-actions">

            <button
              className="primary-button"
              onClick={function () {
                navigateTo("Map Explorer");
              }}
            >
              Explore Geographic Map
              <ArrowUpRight size={18} />
            </button>

            <button
              className="secondary-button"
              onClick={function () {
                navigateTo("Impact Simulator");
              }}
            >
              Start Assessment
              <ClipboardCheck size={17} />
            </button>

          </div>

        </div>

        <div className="hero-image">

          <div className="image-overlay">
            <span>SELECTED RESEARCH REGION</span>
            <h2>Wayanad</h2>
            <p>Western Ghats · Kerala, India</p>
          </div>

        </div>

      </section>

      {/* OVERVIEW */}

      <section className="section-heading">

        <div>
          <h2>Research Overview</h2>
          <p>
            District-wide road environmental exposure analysis
          </p>
        </div>

        <span className="data-badge">
          GIS analysis
        </span>

      </section>

      <section className="stats-grid">

        <StatCard
          title="Research Region"
          value="Wayanad"
          subtitle="Kerala, India"
          icon={Mountain}
        />

        <StatCard
          title="Mapped Road Network"
          value="5,811 km"
          subtitle="Total mapped road length"
          icon={Route}
        />

        <StatCard
          title="Road Features"
          value="12,435"
          subtitle="Mapped road segments"
          icon={Activity}
        />

        <StatCard
          title="Exposure Zones"
          value="03"
          subtitle="Road distance categories"
          icon={Leaf}
        />

      </section>

      {/* ROAD EXPOSURE ANALYSIS */}

      <section className="section-heading">

        <div>
          <h2>Environmental Exposure Analysis</h2>
          <p>
            Environmental indicators across road-distance zones
          </p>
        </div>

        <button
          className="text-action"
          onClick={function () {
            navigateTo("Reports");
          }}
        >
          View full analysis
          <ChevronRight size={16} />
        </button>

      </section>

      <section className="analysis-grid">

        <div className="panel vegetation-panel">

          <div className="panel-heading">

            <div>
              <h3>Road Proximity Indicators</h3>
              <p>
                Comparison across mapped road buffers
              </p>
            </div>

            <div className="chart-icon">
              <TrendingUp size={20} />
            </div>

          </div>

          <div className="metric-switch">

            <button
              className={
                selectedMetric === "treeCover"
                  ? "metric-button active"
                  : "metric-button"
              }
              onClick={function () {
                setSelectedMetric("treeCover");
              }}
            >
              Tree cover
            </button>

            <button
              className={
                selectedMetric === "steepSlope"
                  ? "metric-button active"
                  : "metric-button"
              }
              onClick={function () {
                setSelectedMetric("steepSlope");
              }}
            >
              Slope above 15°
            </button>

          </div>

          <div className="chart-container">

            <ResponsiveContainer width="100%" height="100%">

              <BarChart
                data={roadExposureData}
                margin={{
                  top: 10,
                  right: 12,
                  left: -15,
                  bottom: 5
                }}
              >

                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="#293B35"
                />

                <XAxis
                  dataKey="zone"
                  stroke="#81948A"
                  tick={{ fontSize: 11 }}
                />

                <YAxis
                  stroke="#81948A"
                  tick={{ fontSize: 10 }}
                  domain={[0, "auto"]}
                />

                <Tooltip
                  formatter={function (value) {
                    return [
                      `${Number(value).toFixed(2)}%`,
                      metricLabel
                    ];
                  }}
                  contentStyle={{
                    background: "#14251F",
                    border: "1px solid #345347",
                    borderRadius: "10px",
                    color: "#E8F0EB"
                  }}
                />

                <Bar
                  dataKey={getChartValue}
                  name={metricLabel}
                  fill="#42A987"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={55}
                />

              </BarChart>

            </ResponsiveContainer>

          </div>

          <span className="chart-footnote">
            Source: Completed Wayanad road exposure analysis.
            Values represent raster-derived percentages within
            each road-distance zone.
          </span>

        </div>

        {/* ANALYSIS SUMMARY */}

        <div className="panel land-panel">

          <div className="panel-heading">

            <div>
              <h3>District Analysis Summary</h3>
              <p>
                Key findings from the completed analysis
              </p>
            </div>

            <TreePine size={21} color="#42A987" />

          </div>

          <div className="summary-stat">

            <div className="summary-icon">
              <Leaf size={19} />
            </div>

            <div>
              <span>Tree cover · 0–50 m zone</span>
              <strong>88.83%</strong>
            </div>

          </div>

          <div className="summary-stat">

            <div className="summary-icon">
              <Mountain size={19} />
            </div>

            <div>
              <span>Mean slope · 0–50 m zone</span>
              <strong>6.10°</strong>
            </div>

          </div>

          <div className="summary-stat">

            <div className="summary-icon">
              <Waves size={19} />
            </div>

            <div>
              <span>Road length within 30 m of rivers</span>
              <strong>145.17 km</strong>
            </div>

          </div>

          <div className="summary-stat">

            <div className="summary-icon">
              <Route size={19} />
            </div>

            <div>
              <span>Mapped road-river intersections</span>
              <strong>1,037</strong>
            </div>

          </div>

          <button
            className="panel-link"
            onClick={function () {
              navigateTo("Reports");
            }}
          >
            Explore methodology and findings
            <ArrowUpRight size={15} />
          </button>

        </div>

      </section>

      {/* LATEST ASSESSMENT */}

      <section className="section-heading">

        <div>
          <h2>Latest Project Assessment</h2>
          <p>
            Your most recently saved development assessment
          </p>
        </div>

      </section>

      <section className="latest-assessment">

        {latestAssessment ? (

          <>

            <div className="assessment-main">

              <div className="assessment-icon">
                <ClipboardCheck size={23} />
              </div>

              <div>
                <span className="assessment-label">
                  SAVED PROJECT
                </span>

                <h3>{projectName}</h3>

                <p>
                  Environmental screening assessment
                </p>
              </div>

            </div>

            <div className="assessment-score">

              {sensitivity && sensitivity.score !== null ? (

                <>
                  <span>Environmental sensitivity</span>

                  <strong>
                    {sensitivity.score}
                    <small>/100</small>
                  </strong>

                  <span className="assessment-category">
                    {sensitivity.category}
                  </span>
                </>

              ) : (

                <>
                  <span>Environmental sensitivity</span>
                  <strong className="score-unavailable">
                    Unavailable
                  </strong>
                  <span className="assessment-category">
                    Assessment saved
                  </span>
                </>

              )}

            </div>

            <button
              className="assessment-button"
              onClick={function () {
                navigateTo("Reports");
              }}
            >
              Open report
              <ArrowUpRight size={17} />
            </button>

          </>

        ) : (

          <div className="empty-assessment">

            <div className="empty-assessment-icon">
              <AlertCircle size={23} />
            </div>

            <div>
              <h3>No saved assessment found</h3>
              <p>
                Start an environmental assessment to see
                your project results here.
              </p>
            </div>

            <button
              className="primary-button"
              onClick={function () {
                navigateTo("Impact Simulator");
              }}
            >
              Start assessment
              <ArrowUpRight size={16} />
            </button>

          </div>

        )}

      </section>

      {/* RESEARCH MODULES */}

      <section className="section-heading">

        <div>
          <h2>Explore Research Modules</h2>
          <p>
            Access the main environmental analysis tools
          </p>
        </div>

      </section>

      <section className="focus-grid">

        <button
          className="focus-card"
          onClick={function () {
            navigateTo("Map Explorer");
          }}
        >

          <TreePine size={23} />

          <h3>Geographic Explorer</h3>

          <p>
            Explore the study region, map development
            boundaries and examine spatial layers.
          </p>

          <span className="focus-link">
            Open map
            <ArrowUpRight size={14} />
          </span>

        </button>

        <button
          className="focus-card"
          onClick={function () {
            navigateTo("3D Terrain");
          }}
        >

          <Mountain size={23} />

          <h3>3D Terrain Analysis</h3>

          <p>
            Examine elevation, terrain form, slope
            and topographic characteristics.
          </p>

          <span className="focus-link">
            Explore terrain
            <ArrowUpRight size={14} />
          </span>

        </button>

        <button
          className="focus-card"
          onClick={function () {
            navigateTo("Impact Simulator");
          }}
        >

          <Activity size={23} />

          <h3>Impact Simulator</h3>

          <p>
            Assess a proposed development boundary
            against available environmental indicators.
          </p>

          <span className="focus-link">
            Run assessment
            <ArrowUpRight size={14} />
          </span>

        </button>

        <button
          className="focus-card"
          onClick={function () {
            navigateTo("Reports");
          }}
        >

          <FileText size={23} />

          <h3>Research Reports</h3>

          <p>
            Review spatial findings, methodology,
            limitations and assessment results.
          </p>

          <span className="focus-link">
            View reports
            <ArrowUpRight size={14} />
          </span>

        </button>

      </section>

      {/* FOOTER */}

      <footer className="dashboard-footer">

        <span>
          ECOSPECTIVE · Wayanad Research Pilot
        </span>

        <span>
          Environmental intelligence for informed decisions
        </span>

      </footer>

    </div>
  );
}

export default Dashboard;
