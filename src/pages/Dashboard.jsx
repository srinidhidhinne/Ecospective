import React from "react";
import {
  Leaf,
  Mountain,
  Droplets,
  Activity,
  ArrowUpRight,
  TreePine,
  Waves,
  Sprout
} from "lucide-react";

import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell
} from "recharts";

import { wayanadData } from "../data/wayanadData";
import StatCard from "../components/StatCard";

const COLORS = ["#23866A", "#81B29A", "#D8B66A", "#526B60"];

function Dashboard() {
  return (
    <div className="dashboard">

      <section className="welcome-section">
        <div>
          <div className="eyebrow">
            <span className="live-dot"></span>
            ENVIRONMENTAL RESEARCH WORKSPACE
          </div>

          <h1>Understand the land.<br />
            <span>Protect its future.</span>
          </h1>

          <p>
            Explore environmental conditions and evaluate
            the potential impacts of development activities
            across Wayanad.
          </p>

          <button className="primary-button">
            Explore Geographic Map
            <ArrowUpRight size={18} />
          </button>
        </div>

        <div className="hero-image">
          <div className="image-overlay">
            <span>SELECTED RESEARCH REGION</span>
            <h2>Wayanad</h2>
            <p>Western Ghats · Kerala, India</p>
          </div>
        </div>
      </section>

      <section className="section-heading">
        <div>
          <h2>Research Overview</h2>
          <p>Current status of the Wayanad pilot project</p>
        </div>
        <span className="data-badge">Prototype data</span>
      </section>

      <section className="stats-grid">
        <StatCard
          title="Research Region"
          value="Wayanad"
          subtitle="Selected pilot location"
          icon={Mountain}
        />

        <StatCard
          title="Environmental Layers"
          value="05"
          subtitle="Planned data categories"
          icon={Leaf}
        />

        <StatCard
          title="Assessment Modules"
          value="03"
          subtitle="Development scenarios"
          icon={Activity}
        />

        <StatCard
          title="Water & Terrain"
          value="02"
          subtitle="Key analysis categories"
          icon={Droplets}
        />
      </section>

      <section className="analysis-grid">

        <div className="panel vegetation-panel">
          <div className="panel-heading">
            <div>
              <h3>Vegetation Indicator</h3>
              <p>Illustrative vegetation index trend</p>
            </div>
            <div className="chart-icon">
              <Sprout size={20} />
            </div>
          </div>

          <div className="chart-container">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={wayanadData.vegetation}>
                <defs>
                  <linearGradient
                    id="vegetationGradient"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#42A987"
                      stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#42A987"
                      stopOpacity={0} />
                  </linearGradient>
                </defs>

                <CartesianGrid strokeDasharray="3 3"
                  stroke="#293B35" />

                <XAxis dataKey="month"
                  stroke="#81948A" />

                <YAxis stroke="#81948A" />

                <Tooltip
                  contentStyle={{
                    background: "#14251F",
                    border: "1px solid #345347",
                    borderRadius: "10px"
                  }}
                />

                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="#42A987"
                  strokeWidth={3}
                  fill="url(#vegetationGradient)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <span className="chart-footnote">
            Illustrative values · Not observed satellite measurements
          </span>
        </div>

        <div className="panel land-panel">
          <div className="panel-heading">
            <div>
              <h3>Land Use Distribution</h3>
              <p>Illustrative category breakdown</p>
            </div>
            <TreePine size={21} color="#42A987" />
          </div>

          <div className="pie-container">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={wayanadData.landUse}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={65}
                  outerRadius={95}
                  paddingAngle={4}
                >
                  {wayanadData.landUse.map((entry, index) => (
                    <Cell
                      key={entry.name}
                      fill={COLORS[index]}
                    />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="legend">
            {wayanadData.landUse.map((item, index) => (
              <div className="legend-item" key={item.name}>
                <span
                  className="legend-dot"
                  style={{ background: COLORS[index] }}
                />
                <span>{item.name}</span>
                <strong>{item.value}%</strong>
              </div>
            ))}
          </div>
          <span className="chart-footnote">
            Illustrative values · Not verified land-cover statistics
          </span>
        </div>
      </section>

      <section className="section-heading">
        <div>
          <h2>Environmental Research Focus</h2>
          <p>Key indicators considered in the assessment framework</p>
        </div>
      </section>

      <section className="focus-grid">
        <div className="focus-card">
          <TreePine size={23} />
          <h3>Vegetation</h3>
          <p>Forest cover, vegetation health and potential disturbance.</p>
        </div>

        <div className="focus-card">
          <Mountain size={23} />
          <h3>Terrain & Slope</h3>
          <p>Elevation, steep slopes and terrain sensitivity.</p>
        </div>

        <div className="focus-card">
          <Waves size={23} />
          <h3>Water Resources</h3>
          <p>Water bodies, drainage and proximity analysis.</p>
        </div>

        <div className="focus-card">
          <Activity size={23} />
          <h3>Natural Hazards</h3>
          <p>Hazard exposure and potential development conflicts.</p>
        </div>
      </section>

      <footer className="dashboard-footer">
        ECOSPECTIVE · Wayanad Research Pilot
        <span>Environmental intelligence for informed decisions</span>
      </footer>

    </div>
  );
}

export default Dashboard;