
import React, { useState } from "react";

import Sidebar from "./components/Sidebar";
import Header from "./components/Header";

import Dashboard from "./pages/Dashboard";
import MapExplorer from "./pages/MapExplorer";
import TerrainExplorer from "./pages/TerrainExplorer";
import ImpactSimulator from "./pages/ImpactSimulator";
import Reports from "./pages/Reports";

import "./App.css";

function App() {
  const [activePage, setActivePage] = useState("Dashboard");

  function renderPage() {
    switch (activePage) {
      case "Dashboard":
        return <Dashboard setActivePage={setActivePage} />;

      case "Map Explorer":
        return <MapExplorer />;

      case "3D Terrain":
        return <TerrainExplorer />;

      case "Impact Simulator":
        return <ImpactSimulator />;

      case "Reports":
        return <Reports />;

      default:
        return <Dashboard setActivePage={setActivePage} />;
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
