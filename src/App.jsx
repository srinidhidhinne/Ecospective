
import React, { useState } from "react";

import Sidebar from "./components/Sidebar";
import Header from "./components/Header";

import Dashboard from "./Pages/Dashboard";
import MapExplorer from "./Pages/MapExplorer";
import TerrainExplorer from "./Pages/TerrainExplorer";
import ImpactSimulator from "./Pages/ImpactSimulator";
import Reports from "./Pages/Reports";

import "./App.css";

function App() {
  const [activePage, setActivePage] = useState("Dashboard");

  function renderPage() {
    switch (activePage) {
      case "Dashboard":
        return <Dashboard />;

      case "Map Explorer":
        return <MapExplorer />;

      case "3D Terrain":
        return <TerrainExplorer />;

      case "Impact Simulator":
        return <ImpactSimulator />;

      case "Reports":
        return <Reports />;

      default:
        return <Dashboard />;
    }
  }

  return (
    <div className="app-layout">
      <Sidebar
        activePage={activePage}
        setActivePage={setActivePage}
      />

      <main className="main-content">
        <Header activePage={activePage} />
        {renderPage()}
      </main>
    </div>
  );
}

export default App;
