import React from "react";
import {
  LayoutDashboard,
  Map,
  Mountain,
  Activity,
  FileText,
  Settings,
  Leaf
} from "lucide-react";

function Sidebar({ activePage, setActivePage }) {
  const menuItems = [
    { name: "Dashboard", icon: LayoutDashboard },
    { name: "Map Explorer", icon: Map },
    { name: "3D Terrain", icon: Mountain },
    { name: "Impact Simulator", icon: Activity },
    { name: "Reports", icon: FileText }
  ];

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-icon">
          <Leaf size={25} />
        </div>
        <div>
          <h2>ECOSPECTIVE</h2>
          <span>Environmental Intelligence</span>
        </div>
      </div>

      <div className="menu-label">WORKSPACE</div>

      <nav>
        {menuItems.map((item) => {
          const Icon = item.icon;

          return (
            <button
              key={item.name}
              className={`nav-item ${
                activePage === item.name ? "active" : ""
              }`}
              onClick={() => setActivePage(item.name)}
            >
              <Icon size={19} />
              <span>{item.name}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-bottom">
        <button className="nav-item">
          <Settings size={19} />
          <span>Settings</span>
        </button>

        <div className="pilot-card">
          <span className="pilot-dot"></span>
          <div>
            <strong>Research Pilot</strong>
            <p>Wayanad, Kerala</p>
          </div>
        </div>
      </div>
    </aside>
  );
}

export default Sidebar;