import json
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import rasterio
from pyproj import Transformer
from rasterio.transform import from_origin
from shapely.geometry import LineString, box, mapping
from shapely.ops import transform as transform_geometry


BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


UTM_CRS = "EPSG:32643"
WGS84_CRS = "EPSG:4326"
RASTER_RES = 10.0
X0 = 500000.0
Y0 = 1100000.0
BOUNDARY_UTM = box(X0, Y0, X0 + 400.0, Y0 + 300.0)
ROUTE_START_UTM = (X0 + 40.0, Y0 + 150.0)
ROUTE_END_UTM = (X0 + 360.0, Y0 + 150.0)

RASTER_X0 = X0 - 100.0
RASTER_TOP = Y0 + 400.0
RASTER_WIDTH = 60
RASTER_HEIGHT = 50

_TO_WGS84 = Transformer.from_crs(UTM_CRS, WGS84_CRS, always_xy=True)


def to_wgs84_geojson(geometry):
    projected = transform_geometry(_TO_WGS84.transform, geometry)
    return json.loads(json.dumps(mapping(projected)))


def write_raster(path, array, *, x0=RASTER_X0, top=RASTER_TOP, res=RASTER_RES, nodata=-9999.0):
    rows, cols = array.shape
    profile = {
        "driver": "GTiff",
        "height": rows,
        "width": cols,
        "count": 1,
        "dtype": "float32",
        "crs": UTM_CRS,
        "transform": from_origin(x0, top, res, res),
        "nodata": nodata,
    }
    with rasterio.open(path, "w", **profile) as destination:
        destination.write(np.asarray(array, dtype="float32"), 1)
    return path


def base_raster_arrays():
    xs = RASTER_X0 + (np.arange(RASTER_WIDTH) + 0.5) * RASTER_RES
    ys = RASTER_TOP - (np.arange(RASTER_HEIGHT) + 0.5) * RASTER_RES
    xx, yy = np.meshgrid(xs, ys)
    strip = (xx >= X0 + 170.0) & (xx <= X0 + 230.0)

    tree = np.where(
        strip & (yy >= Y0) & (yy <= Y0 + 105.0),
        1.0,
        0.0,
    )
    slope = np.where(
        strip & (yy > Y0 + 105.0) & (yy <= Y0 + 195.0),
        35.0,
        5.0,
    )
    ndvi = np.where(
        strip & (yy > Y0 + 195.0) & (yy <= Y0 + 300.0),
        -0.3,
        0.2,
    )
    return tree, slope, ndvi


def make_water_result(distance=300.0, river_id="synthetic-river"):
    return {
        "nearest_river_id": river_id,
        "nearest_river_distance_metres": distance,
        "intersecting_river_features": 0,
        "total_river_length_inside_route_metres": 0.0,
        "analysis_method": "Synthetic test result.",
        "data_source": "Synthetic test river.",
        "limitations": ["Synthetic river data for tests."],
    }


class FakeResult:
    def __init__(self, rows):
        self._rows = list(rows)

    def mappings(self):
        return self

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return list(self._rows)

    def one(self):
        if not self._rows:
            raise AssertionError("No rows returned by fake query.")
        return self._rows[0]


class FakeDatabase:
    """Small in-memory stand-in for a SQLAlchemy Session."""

    def __init__(self):
        self.projects = {}
        self.routes = {}
        self.rivers = []
        self.write_operations = 0

    def add_project(self, project_id, boundary_geojson, name="Synthetic Project"):
        self.projects[project_id] = {
            "name": name,
            "boundary": boundary_geojson,
        }

    def add_route(
        self,
        route_id,
        project_id,
        route_geojson,
        route_name="Synthetic Route",
        slope_threshold_degrees=15,
    ):
        self.routes[route_id] = {
            "project_id": project_id,
            "route_name": route_name,
            "geometry": route_geojson,
            "slope_threshold_degrees": slope_threshold_degrees,
        }

    def execute(self, statement, params=None):
        sql = " ".join(str(statement).split())
        params = params or {}

        if "FROM water_rivers" in sql:
            return FakeResult(self.rivers)

        if "JOIN proposed_routes" in sql:
            project_id = params.get("project_id")
            route_id = params.get("route_id")
            route = self.routes.get(route_id)
            project = self.projects.get(project_id)
            if (
                route is None
                or project is None
                or route["project_id"] != project_id
            ):
                return FakeResult([])
            return FakeResult(
                [
                    {
                        "project_id": project_id,
                        "project_name": project["name"],
                        "boundary": json.dumps(project["boundary"]),
                        "route_id": route_id,
                        "route_name": route["route_name"],
                        "route_geometry": json.dumps(route["geometry"]),
                        "slope_threshold_degrees": route[
                            "slope_threshold_degrees"
                        ],
                        "analysis_results": {},
                    }
                ]
            )

        if "FROM development_projects" in sql:
            project_id = params.get("project_id")
            if project_id in self.projects:
                return FakeResult([{"id": project_id}])
            return FakeResult([])

        if "FROM proposed_routes" in sql:
            route_id = params.get("route_id")
            project_id = params.get("project_id")
            route = self.routes.get(route_id)
            if route is not None and route["project_id"] == project_id:
                return FakeResult([{"id": route_id}])
            return FakeResult([])

        raise AssertionError(f"Unexpected SQL in fake database: {sql}")

    def rollback(self):
        return None

    def close(self):
        return None


@pytest.fixture
def synthetic_environment(tmp_path, monkeypatch):
    tree_array, slope_array, ndvi_array = base_raster_arrays()
    tree_path = write_raster(tmp_path / "tree.tif", tree_array)
    slope_path = write_raster(tmp_path / "slope.tif", slope_array)
    ndvi_path = write_raster(tmp_path / "ndvi.tif", ndvi_array)

    import app.routers.analysis as analysis_router
    import app.services.environmental_analysis as env_service
    import app.services.route_redesign as rr

    monkeypatch.setattr(rr, "TREE_COVER_FILE", tree_path)
    monkeypatch.setattr(rr, "SLOPE_FILE", slope_path)
    monkeypatch.setattr(rr, "NDVI_CHANGE_FILE", ndvi_path)
    monkeypatch.setattr(env_service, "TREE_COVER_FILE", tree_path)
    monkeypatch.setattr(env_service, "SLOPE_FILE", slope_path)
    monkeypatch.setattr(
        analysis_router,
        "analyze_route_water_proximity",
        lambda db, route_geojson: make_water_result(),
    )

    boundary_geojson = to_wgs84_geojson(BOUNDARY_UTM)
    route_geojson = to_wgs84_geojson(
        LineString([ROUTE_START_UTM, ROUTE_END_UTM])
    )

    def make_db(
        *,
        boundary=None,
        route_geojson_override=None,
        project_id=101,
        route_id=202,
        route_project_id=None,
        include_project=True,
        include_route=True,
        rivers="default",
        water_distance=300.0,
    ):
        db = FakeDatabase()
        if include_project:
            db.add_project(
                project_id,
                boundary if boundary is not None else boundary_geojson,
            )
        if include_route:
            db.add_route(
                route_id,
                route_project_id if route_project_id is not None else project_id,
                (
                    route_geojson_override
                    if route_geojson_override is not None
                    else route_geojson
                ),
            )
        if rivers == "default":
            river_geometry = LineString(
                [(X0 - 100.0, Y0 + 600.0), (X0 + 500.0, Y0 + 600.0)]
            )
            db.rivers = [
                {
                    "hyriv_id": "synthetic-river",
                    "geom": json.dumps(mapping(river_geometry)),
                }
            ]
        elif rivers is not None:
            db.rivers = rivers
        monkeypatch.setattr(
            analysis_router,
            "analyze_route_water_proximity",
            lambda _db, _route, distance=water_distance: make_water_result(
                distance=distance
            ),
        )
        return db

    def set_rasters(*, tree=tree_path, slope=slope_path, ndvi=ndvi_path):
        monkeypatch.setattr(rr, "TREE_COVER_FILE", tree)
        monkeypatch.setattr(env_service, "TREE_COVER_FILE", tree)
        monkeypatch.setattr(rr, "SLOPE_FILE", slope)
        monkeypatch.setattr(env_service, "SLOPE_FILE", slope)
        monkeypatch.setattr(rr, "NDVI_CHANGE_FILE", ndvi)

    environment = SimpleNamespace(
        tmp_path=tmp_path,
        tree_path=tree_path,
        slope_path=slope_path,
        ndvi_path=ndvi_path,
        tree_array=tree_array,
        slope_array=slope_array,
        ndvi_array=ndvi_array,
        boundary_utm=BOUNDARY_UTM,
        boundary_geojson=boundary_geojson,
        route_geojson=route_geojson,
        route_start_lonlat=route_geojson["coordinates"][0],
        route_end_lonlat=route_geojson["coordinates"][-1],
        write_raster=write_raster,
        make_db=make_db,
        set_rasters=set_rasters,
    )
    environment.db = make_db()
    return environment
