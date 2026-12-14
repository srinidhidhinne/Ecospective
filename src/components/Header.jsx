import React from "react";
import { Search, Bell, MapPin } from "lucide-react";

function Header({ activePage }) {
  return (
    <header className="header">
      <div className="breadcrumb">
        <span>ECOSPECTIVE</span>
        <span>/</span>
        <strong>{activePage}</strong>
      </div>

      <div className="header-right">
        <div className="location-tag">
          <MapPin size={15} />
          Wayanad, Kerala
        </div>

        <button className="header-icon" aria-label="Search">
          <Search size={19} />
        </button>

        <button className="header-icon" aria-label="Notifications">
          <Bell size={19} />
        </button>

        <div className="profile">E</div>
      </div>
    </header>
  );
}

export default Header;