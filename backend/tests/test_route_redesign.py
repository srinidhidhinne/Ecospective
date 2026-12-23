import json

import numpy as np
import pytest
from pyproj import Transformer
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import transform as transform_geometry


import app.services.route_redesign as rr
from conftest import (
    BOUNDARY_UTM,
    ROUTE_END_UTM,
    ROUTE_START_UTM,
    X0,
    Y0,
    to_wgs84_geojson,
)


_TO_UTM = Transformer.from_crs("EPSG:4326", "EPSG:32643", always_xy=True)


def _utm(geometry):
    return transform_geometry(_TO_UTM.transform, shape(geometry))


def _evaluated_route(
    name,
    *,
    index=10.0,
    tree_cov=100.0,
    slope_cov=100.0,
    ndvi_cov=100.0,
    issues=None,
    role="alternative",
):
    return {
        "route_name": name,
        "role": role,
        "route_length_metres": 100.0,
        "screening_index": index,
        "screening_coverage_issues": issues or [],
        "per_layer_data_coverage": {
            "tree_cover_percent": tree_cov,
            "steep_slope_percent": slope_cov,
            "negative_ndvi_change_percent": ndvi_cov,
            "water_proximity_available": True,
        },
    }


def test_successful_generation_with_suitable_project(synthetic_environment):
    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )

    assert result["status"] == "route_redesign_completed"
    assert result["project_id"] == 101
    assert result["source_route"]["route_id"] == 202
    assert 1 <= len(result["alternatives"]) <= 3
    assert result["configuration"]["max_alternatives_requested"] == 3
    assert result["configuration"]["generated_alternative_count"] == len(
        result["alternatives"]
    )
    assert result["auto_saved"] is False
    assert result["original_route"]["role"] == "original"
    assert result["ranking"]["ranking_status"] in {
        "winner_selected",
        "tie",
        "insufficient_coverage",
        "incomparable_coverage",
    }
    for alternative in result["alternatives"]:
        assert alternative["route_id"] is None
        assert alternative["role"] == "alternative"
        assert alternative["profile"]["cost_formula"]


def test_max_alternatives_is_enforced(synthetic_environment):
    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202, max_alternatives=1
    )
    assert len(result["alternatives"]) <= 1


def test_boundary_containment(synthetic_environment):
    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    boundary_tolerant = BOUNDARY_UTM.buffer(0.01)
    for alternative in result["alternatives"]:
        route_utm = _utm(alternative["route_geometry"])
        assert boundary_tolerant.covers(route_utm)
        assert alternative["geometry_validation"][
            "containment_validated_after_simplification"
        ] is True


def test_exact_endpoint_preservation(synthetic_environment):
    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    start = synthetic_environment.route_start_lonlat
    end = synthetic_environment.route_end_lonlat
    for alternative in result["alternatives"]:
        coordinates = alternative["route_geometry"]["coordinates"]
        assert coordinates[0] == start
        assert coordinates[-1] == end
        validation = alternative["geometry_validation"]
        assert validation["endpoint_preservation"][
            "exact_original_start_preserved"
        ] is True
        assert validation["endpoint_preservation"][
            "exact_original_end_preserved"
        ] is True


def test_valid_geojson_output(synthetic_environment):
    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    for route in result["routes"]:
        geometry = route["route_geometry"]
        assert geometry["type"] == "LineString"
        assert len(geometry["coordinates"]) >= 2
        serialized = json.dumps(geometry)
        parsed = json.loads(serialized)
        line = shape(parsed)
        assert line.geom_type == "LineString"
        assert line.is_valid
        assert not line.is_empty
        assert line.length > 0
        for position in geometry["coordinates"]:
            assert len(position) == 2
            assert all(isinstance(value, (int, float)) for value in position)
            assert np.isfinite(position).all()


def test_missing_project(synthetic_environment):
    with pytest.raises(rr.RouteRedesignNotFoundError):
        rr.generate_route_redesign(synthetic_environment.db, 999, 202)


def test_missing_source_route(synthetic_environment):
    with pytest.raises(rr.RouteRedesignNotFoundError):
        rr.generate_route_redesign(synthetic_environment.db, 101, 999)


def test_route_belonging_to_different_project(synthetic_environment):
    db = synthetic_environment.make_db()
    db.add_project(555, synthetic_environment.boundary_geojson)
    db.add_route(303, 555, synthetic_environment.route_geojson)
    with pytest.raises(rr.RouteRedesignNotFoundError):
        rr.generate_route_redesign(db, 101, 303)


@pytest.mark.parametrize(
    "geometry",
    [
        {
            "type": "LineString",
            "coordinates": [
                [76.0, 11.0],
                [76.002, 11.002],
                [76.002, 11.0],
                [76.0, 11.002],
            ],
        },
        {"type": "Point", "coordinates": [76.0, 11.0]},
    ],
)
def test_invalid_source_geometry(synthetic_environment, geometry):
    db = synthetic_environment.make_db(route_geojson_override=geometry)
    with pytest.raises(rr.RouteRedesignValidationError):
        rr.generate_route_redesign(db, 101, 202)


def test_duplicate_alternative_rejection(synthetic_environment):
    small_boundary_utm = box(X0 + 50.0, Y0 + 50.0, X0 + 80.0, Y0 + 65.0)
    small_route_utm = LineString(
        [(X0 + 55.0, Y0 + 57.0), (X0 + 75.0, Y0 + 57.0)]
    )
    db = synthetic_environment.make_db(
        boundary=to_wgs84_geojson(small_boundary_utm),
        route_geojson_override=to_wgs84_geojson(small_route_utm),
    )
    result = rr.generate_route_redesign(db, 101, 202)

    assert result["alternatives"] == []
    assert result["status"] == "route_redesign_no_distinct_alternatives"
    assert any("near-duplicate" in warning for warning in result["warnings"])
    assert result["ranking"]["ranking_status"] == "no_alternatives"
    assert result["ranking"]["winner"] is None


def test_near_duplicate_helper_thresholds():
    base = {1, 2, 3, 4, 5}
    duplicate, jaccard, overlap = rr._paths_are_near_duplicates(
        base, {1, 2, 3, 4, 5}
    )
    assert duplicate is True
    assert jaccard == 1.0
    assert overlap == 1.0

    distinct, _, _ = rr._paths_are_near_duplicates(
        base, {10, 11, 12, 13, 14}
    )
    assert distinct is False


def test_no_alternative_available_for_small_boundaries(synthetic_environment):
    small_boundary_utm = box(X0 + 50.0, Y0 + 50.0, X0 + 70.0, Y0 + 60.0)
    small_route_utm = LineString(
        [(X0 + 52.0, Y0 + 55.0), (X0 + 68.0, Y0 + 55.0)]
    )
    db = synthetic_environment.make_db(
        boundary=to_wgs84_geojson(small_boundary_utm),
        route_geojson_override=to_wgs84_geojson(small_route_utm),
    )
    result = rr.generate_route_redesign(db, 101, 202)

    assert result["alternatives"] == []
    assert result["status"] == "route_redesign_no_distinct_alternatives"
    assert result["ranking"]["ranking_status"] == "no_alternatives"
    assert result["configuration"]["grid_dimensions"]["boundary_cell_count"] <= 4


@pytest.mark.parametrize(
    "layer, keyword, metadata_key",
    [
        ("tree_cover", "tree", "tree_cover"),
        ("steep_slope", "slope", "steep_slope"),
        ("negative_ndvi_change", "ndvi", "negative_ndvi_change"),
    ],
)
def test_missing_raster_is_reported_without_zero_exposure(
    synthetic_environment, layer, keyword, metadata_key
):
    missing_path = synthetic_environment.tmp_path / f"missing_{keyword}.tif"
    synthetic_environment.set_rasters(**{keyword: missing_path})

    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )

    metadata = result["configuration"]["dataset_resolution"][metadata_key]
    assert metadata["available"] is False
    assert any(
        "neutral 0.5 penalty" in warning
        for warning in result["warnings"]
    )
    coverage = result["configuration"]["coverage_summary"]
    missing_key = {
        "tree_cover": "tree_cover_missing_cells",
        "steep_slope": "steep_slope_missing_cells",
        "negative_ndvi_change": "ndvi_change_missing_cells",
    }[layer]
    assert coverage[missing_key] == coverage["boundary_grid_cell_count"]
    assert coverage["boundary_grid_cell_count"] > 0
    assert result["ranking"]["winner"] is None
    assert result["ranking"]["ranking_status"] != "winner_selected"
    for route in result["routes"]:
        assert route["screening_index"] is None
        assert route["screening_coverage_adequate"] is False


def test_partial_ndvi_coverage_prevents_winner(synthetic_environment):
    partial_ndvi = synthetic_environment.ndvi_array[:, :32]
    partial_path = synthetic_environment.write_raster(
        synthetic_environment.tmp_path / "ndvi_partial.tif",
        partial_ndvi,
    )
    synthetic_environment.set_rasters(ndvi=partial_path)

    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )

    original = result["original_route"]
    assert 0.0 < original["ndvi_change_data_coverage_percentage"] < 80.0
    assert original["screening_index"] is None
    assert original["screening_coverage_adequate"] is False
    coverage = result["configuration"]["coverage_summary"]
    assert coverage["ndvi_change_valid_cells"] > 0
    assert coverage["ndvi_change_missing_cells"] > 0
    assert result["ranking"]["winner"] is None
    assert result["ranking"]["ranking_status"] == "insufficient_coverage"


def test_nodata_cells_receive_neutral_penalty_not_zero(synthetic_environment):
    values = np.array([[1.0, 0.0, 0.0]], dtype="float32")
    valid = np.array([[True, True, False]])
    allowed = np.array([[True, True, True]])
    penalty, missing = rr._penalty_array(
        "tree_cover", values, valid, allowed, 15.0
    )
    assert penalty[0, 0] == 1.0
    assert penalty[0, 1] == 0.0
    assert penalty[0, 2] == rr.MISSING_DATA_PENALTY
    assert bool(missing[0, 2]) is True
    assert int(missing.sum()) == 1

    nodata_tree = synthetic_environment.tree_array.copy()
    nodata_tree[:, 32:] = -9999.0
    nodata_path = synthetic_environment.write_raster(
        synthetic_environment.tmp_path / "tree_nodata.tif",
        nodata_tree,
    )
    synthetic_environment.set_rasters(tree=nodata_path)

    result = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    coverage = result["configuration"]["coverage_summary"]
    assert coverage["tree_cover_valid_cells"] > 0
    assert coverage["tree_cover_missing_cells"] > 0
    original = result["original_route"]
    assert 0.0 < original["tree_cover_data_coverage_percentage"] < 100.0
    assert original["screening_index"] is None
    assert result["ranking"]["winner"] is None


def test_insufficient_coverage_prevents_winner():
    routes = [
        _evaluated_route(
            "Original",
            index=None,
            tree_cov=50.0,
            issues=["Tree-cover coverage is 50.0% (minimum 80.0%)."],
            role="original",
        ),
        _evaluated_route("Alternative 1", index=5.0),
    ]
    ranking = rr._build_ranking(routes, 100.0)
    assert ranking["ranking_status"] == "insufficient_coverage"
    assert ranking["winner"] is None


def test_incomparable_coverage_prevents_winner():
    routes = [
        _evaluated_route("Original", index=10.0, tree_cov=100.0, role="original"),
        _evaluated_route("Alternative 1", index=5.0, tree_cov=70.0),
    ]
    ranking = rr._build_ranking(routes, 100.0)
    assert ranking["ranking_status"] == "incomparable_coverage"
    assert ranking["winner"] is None
    assert "tree-cover" in ranking["reason"]


def test_deterministic_results_for_identical_inputs(synthetic_environment):
    first = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    second = rr.generate_route_redesign(
        synthetic_environment.db, 101, 202
    )
    first_without_runtime = {
        key: value for key, value in first.items() if key != "runtime_seconds"
    }
    second_without_runtime = {
        key: value for key, value in second.items() if key != "runtime_seconds"
    }
    assert first_without_runtime == second_without_runtime


def test_river_proximity_penalties_at_meaningful_distances():
    grid = rr._build_grid(BOUNDARY_UTM, 10.0)
    river_line = LineString(
        [(X0 + 200.0, Y0), (X0 + 200.0, Y0 + 300.0)]
    )
    distances, valid = rr._river_distances_for_grid(
        grid,
        [river_line],
        {"available": True},
    )
    allowed = grid["allowed"]
    assert valid[allowed].all()

    near_row, near_col = np.nonzero(
        allowed & (np.abs(grid["xx"] - (X0 + 195.0)) < 0.1)
    )
    far_row, far_col = np.nonzero(
        allowed & (np.abs(grid["xx"] - (X0 + 5.0)) < 0.1)
    )
    assert near_row.size > 0 and far_row.size > 0
    assert distances[near_row[0], near_col[0]] < 15.0
    assert distances[far_row[0], far_col[0]] > 50.0

    penalty, missing = rr._penalty_array(
        "river_proximity",
        np.zeros_like(distances),
        valid,
        allowed,
        15.0,
        river_distances=distances,
    )
    assert penalty[near_row[0], near_col[0]] == 1.0
    assert penalty[far_row[0], far_col[0]] == 0.0
    assert missing.sum() == 0

    band_values = np.array([[10.0, 20.0, 40.0, 100.0, 100.0]])
    band_valid = np.array([[True, True, True, True, False]])
    band_allowed = np.ones_like(band_valid)
    band_penalty, band_missing = rr._penalty_array(
        "river_proximity",
        np.zeros_like(band_values),
        band_valid,
        band_allowed,
        15.0,
        river_distances=band_values,
    )
    assert band_penalty[0, 0] == 1.0
    assert band_penalty[0, 1] == 0.65
    assert band_penalty[0, 2] == 0.30
    assert band_penalty[0, 3] == 0.0
    assert band_penalty[0, 4] == rr.MISSING_DATA_PENALTY
    assert bool(band_missing[0, 4]) is True


def test_river_penalty_is_applied_during_generation(synthetic_environment):
    river_line = LineString(
        [(X0 + 200.0, Y0), (X0 + 200.0, Y0 + 300.0)]
    )
    db = synthetic_environment.make_db(
        rivers=[
            {
                "hyriv_id": "river-in-boundary",
                "geom": json.dumps(
                    {
                        "type": "LineString",
                        "coordinates": list(river_line.coords),
                    }
                ),
            }
        ],
        water_distance=0.0,
    )
    result = rr.generate_route_redesign(db, 101, 202)
    assert result["configuration"]["coverage_summary"][
        "river_proximity_available"
    ] is True
    assert result["original_route"]["nearest_mapped_river_distance_metres"] == 0.0
    assert (
        result["original_route"]["screening_index_components"][
            "heuristic_river_proximity_exposure_score"
        ]
        == 100.0
    )


def test_large_grid_is_rejected_to_bound_runtime():
    huge_boundary = box(X0, Y0, X0 + 6000.0, Y0 + 6000.0)
    with pytest.raises(rr.RouteRedesignValidationError):
        rr._build_grid(huge_boundary, 5.0)


def test_invalid_request_parameters(synthetic_environment):
    with pytest.raises(rr.RouteRedesignValidationError):
        rr.generate_route_redesign(
            synthetic_environment.db, 101, 202, max_alternatives=4
        )
    with pytest.raises(rr.RouteRedesignValidationError):
        rr.generate_route_redesign(
            synthetic_environment.db, 101, 202, grid_size_metres=1.0
        )
    with pytest.raises(rr.RouteRedesignValidationError):
        rr.generate_route_redesign(
            synthetic_environment.db,
            101,
            202,
            slope_threshold_degrees=95.0,
        )
