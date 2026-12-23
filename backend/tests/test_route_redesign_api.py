from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from shapely.geometry import LineString, box


import app.main as main_module
from app.db import get_db
from conftest import (
    X0,
    Y0,
    to_wgs84_geojson,
)


@pytest.fixture
def api_client(synthetic_environment, monkeypatch):
    monkeypatch.setattr(
        main_module,
        "Base",
        SimpleNamespace(
            metadata=SimpleNamespace(create_all=lambda **_kwargs: None)
        ),
    )

    def override_get_db():
        yield synthetic_environment.db

    main_module.app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(main_module.app) as client:
            yield client, synthetic_environment
    finally:
        main_module.app.dependency_overrides.clear()


def _redesign_url(project_id, route_id):
    return f"/api/v1/projects/{project_id}/routes/{route_id}/redesign"


def test_api_success_returns_full_response(api_client):
    client, env = api_client
    response = client.post(_redesign_url(101, 202), json={})

    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "route_redesign_completed"
    assert data["project_id"] == 101
    assert data["source_route"]["route_id"] == 202
    assert data["auto_saved"] is False
    assert 1 <= len(data["alternatives"]) <= 3
    assert len(data["routes"]) == 1 + len(data["alternatives"])
    assert "attachment" not in data
    for key in (
        "original_route",
        "alternatives",
        "routes",
        "ranking",
        "configuration",
        "limitations",
        "warnings",
    ):
        assert key in data
    assert "dataset_resolution" in data["configuration"]
    assert "coverage_summary" in data["configuration"]
    assert "screening_index_definition" in data["ranking"]
    assert env.db.write_operations == 0


def test_api_default_request_without_body(api_client):
    client, _ = api_client
    response = client.post(_redesign_url(101, 202))
    assert response.status_code == 200
    data = response.json()
    assert data["configuration"]["max_alternatives_requested"] == 3
    assert data["configuration"]["grid_size_metres"] == 10.0


def test_api_project_not_found(api_client):
    client, _ = api_client
    response = client.post(_redesign_url(999, 202), json={})
    assert response.status_code == 404
    assert "project" in response.json()["detail"].lower()


def test_api_route_not_found(api_client):
    client, _ = api_client
    response = client.post(_redesign_url(101, 999), json={})
    assert response.status_code == 404
    assert "route" in response.json()["detail"].lower()


def test_api_route_belongs_to_other_project(api_client):
    client, env = api_client
    db = env.make_db()
    db.add_project(555, env.boundary_geojson)
    db.add_route(303, 555, env.route_geojson)
    env.db = db

    response = client.post(_redesign_url(101, 303), json={})
    assert response.status_code == 404


def test_api_invalid_source_geometry(api_client):
    client, env = api_client
    bowtie = {
        "type": "LineString",
        "coordinates": [
            [76.0, 11.0],
            [76.002, 11.002],
            [76.002, 11.0],
            [76.0, 11.002],
        ],
    }
    env.db = env.make_db(route_geojson_override=bowtie)

    response = client.post(_redesign_url(101, 202), json={})
    assert response.status_code == 422


@pytest.mark.parametrize(
    "payload",
    [
        {"max_alternatives": 4},
        {"max_alternatives": -1},
        {"grid_size_metres": 1},
        {"grid_size_metres": 101},
        {"slope_threshold_degrees": 95},
        {"slope_threshold_degrees": -1},
    ],
)
def test_api_parameter_validation(api_client, payload):
    client, _ = api_client
    response = client.post(_redesign_url(101, 202), json=payload)
    assert response.status_code == 422


def _strip_run_specific(payload):
    cleaned = dict(payload)
    cleaned.pop("runtime_seconds", None)
    cleaned.pop("ai_analyst", None)
    return cleaned


def test_api_default_response_has_no_ai_analyst(api_client):
    client, _ = api_client
    response = client.post(_redesign_url(101, 202), json={})
    assert response.status_code == 200
    assert "ai_analyst" not in response.json()


def test_api_include_analyst_returns_deterministic_fallback(
    api_client, monkeypatch
):
    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    client, env = api_client
    response = client.post(
        _redesign_url(101, 202), json={"include_analyst": True}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["auto_saved"] is False
    assert env.db.write_operations == 0
    analyst = data["ai_analyst"]
    assert analyst["generative_ai_used"] is False
    assert analyst["fallback_used"] is True
    assert analyst["analyst_mode"] == "deterministic_evidence_based_fallback"
    assert analyst["explanation_source"]["label"] == (
        "Deterministic evidence-based fallback"
    )
    assert analyst["ai_provider"]["status"] == "not_configured"
    assert analyst["ai_provider"]["api_key_included"] is False
    assert analyst["fallback_reason"]
    assert analyst["ranking_explanation"]
    assert len(analyst["candidate_tradeoffs"]) == len(data["routes"])
    assert analyst["route_length_tradeoffs"]
    assert analyst["uncertainties_and_missing_data"]
    assert analyst["mitigation_recommendations"]
    assert analyst["ai_generated_interpretations"] == []


def test_api_ai_analyst_cannot_change_metrics_or_ranking(
    api_client, monkeypatch
):
    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    client, env = api_client
    normal = client.post(_redesign_url(101, 202), json={})
    with_analyst = client.post(
        _redesign_url(101, 202), json={"include_analyst": True}
    )
    assert normal.status_code == 200
    assert with_analyst.status_code == 200

    normal_data = normal.json()
    analyst_data = with_analyst.json()

    assert _strip_run_specific(normal_data) == _strip_run_specific(
        analyst_data
    )
    assert analyst_data["original_route"]["route_geometry"] == (
        normal_data["original_route"]["route_geometry"]
    )
    assert analyst_data["ranking"] == normal_data["ranking"]
    assert analyst_data["auto_saved"] is False
    assert env.db.write_operations == 0

    basis = analyst_data["ai_analyst"]["evidence_basis"]
    assert basis["ai_can_modify_geometries"] is False
    assert basis["ai_can_modify_measurements"] is False
    assert basis["ai_can_modify_screening_indices"] is False
    assert basis["ai_can_modify_ranking"] is False
    assert basis["winner"] == analyst_data["ranking"]["winner"]


def test_api_include_analyst_uses_llm_when_valid(api_client, monkeypatch):
    import app.services.route_redesign_analyst as analyst_service

    secret = "gsk_test_secret_value_should_not_leak"
    monkeypatch.setenv("ECOSPECTIVE_LLM_API_KEY", secret)
    monkeypatch.setenv("ECOSPECTIVE_LLM_BASE_URL", "https://api.groq.com/openai/v1")
    monkeypatch.setenv("ECOSPECTIVE_LLM_MODEL", "test-groq-model")

    def fake_request(config, prompt, system_content, *, timeout=20):
        assert config["api_key"] == secret
        assert config["provider"] == "groq"
        return (
            {
                "ranking_explanation": [
                    {
                        "statement": (
                            "The backend-selected candidate has the lowest "
                            "heuristic screening index among the compared routes."
                        ),
                        "evidence_ids": ["ranking.winner_screening_index"],
                    }
                ],
                "candidate_tradeoffs": [
                    {
                        "statement": (
                            "Candidate comparisons use the measured overlap "
                            "and length metrics in the evidence catalog."
                        ),
                        "evidence_ids": ["route.0.length_metres"],
                    }
                ],
                "route_length_tradeoffs": [
                    {
                        "statement": (
                            "Route length differences are reported separately "
                            "from the heuristic screening index."
                        ),
                        "evidence_ids": ["tradeoff.0.difference_metres"],
                    }
                ],
                "uncertainties_and_missing_data": [
                    {
                        "statement": (
                            "Data coverage and dataset limitations should be "
                            "checked before planning use."
                        ),
                        "evidence_ids": [
                            "coverage.tree_cover_coverage_percent"
                        ],
                    }
                ],
                "mitigation_recommendations": [
                    {
                        "statement": (
                            "Field verification is needed before using a "
                            "preliminary screening corridor."
                        ),
                        "evidence_ids": ["limitation.0"],
                    }
                ],
            },
            None,
        )

    monkeypatch.setattr(
        analyst_service, "request_llm_json", fake_request
    )
    client, _ = api_client
    response = client.post(
        _redesign_url(101, 202), json={"include_analyst": True}
    )
    assert response.status_code == 200
    assert secret not in response.text
    data = response.json()
    analyst = data["ai_analyst"]
    assert analyst["generative_ai_used"] is True
    assert analyst["fallback_used"] is False
    assert analyst["analyst_mode"] == "llm_assisted_evidence_grounded"
    assert analyst["ai_provider"]["status"] == "used"
    assert analyst["ai_provider"]["provider"] == "groq"
    assert analyst["ai_provider"]["model"] == "test-groq-model"
    assert "Groq AI interpretation" in analyst["explanation_source"]["label"]
    assert len(analyst["ai_generated_interpretations"]) == 5
    for item in analyst["ai_generated_interpretations"]:
        assert item["classification"] == "ai_generated_interpretation"
        assert "not a measurement" in item["source"]
        assert item["section"] in {
            "ranking_explanation",
            "candidate_tradeoffs",
            "route_length_tradeoffs",
            "uncertainties_and_missing_data",
            "mitigation_recommendations",
        }
    assert analyst["ranking_explanation"]


def test_api_include_analyst_invalid_llm_output_falls_back(
    api_client, monkeypatch
):
    import app.services.route_redesign_analyst as analyst_service

    secret = "gsk_test_secret_value_should_not_leak"
    monkeypatch.setenv("ECOSPECTIVE_LLM_API_KEY", secret)
    monkeypatch.setattr(
        analyst_service,
        "request_llm_json",
        lambda config, prompt, system_content, *, timeout=20: (
            {
                "ranking_explanation": [
                    {
                        "statement": (
                            "This candidate has a 999% confidence score."
                        ),
                        "evidence_ids": ["not-a-real-evidence-id"],
                    }
                ]
            },
            None,
        ),
    )
    client, _ = api_client
    response = client.post(
        _redesign_url(101, 202), json={"include_analyst": True}
    )
    assert response.status_code == 200
    assert secret not in response.text
    data = response.json()
    analyst = data["ai_analyst"]
    assert analyst["generative_ai_used"] is False
    assert analyst["fallback_used"] is True
    assert analyst["ai_provider"]["status"] == "fallback_after_error"
    assert analyst["fallback_reason"]
    assert analyst["ai_generated_interpretations"] == []
    assert analyst["ranking_explanation"]
    assert analyst["candidate_tradeoffs"]
    assert analyst["mitigation_recommendations"]
    assert data["auto_saved"] is False


def test_api_include_analyst_llm_failure_falls_back(api_client, monkeypatch):
    import app.services.route_redesign_analyst as analyst_service

    monkeypatch.setenv("ECOSPECTIVE_LLM_API_KEY", "gsk_test_secret")
    monkeypatch.setattr(
        analyst_service,
        "request_llm_json",
        lambda config, prompt, system_content, *, timeout=20: (
            None,
            "LLM request failed (HTTP 503); deterministic fallback used.",
        ),
    )
    client, _ = api_client
    response = client.post(
        _redesign_url(101, 202), json={"include_analyst": True}
    )
    assert response.status_code == 200
    analyst = response.json()["ai_analyst"]
    assert analyst["generative_ai_used"] is False
    assert analyst["fallback_used"] is True
    assert analyst["ai_provider"]["status"] == "fallback_after_error"
    assert "HTTP 503" in analyst["fallback_reason"]
    assert analyst["ranking_explanation"]


def test_api_does_not_expose_filesystem_paths_or_secrets(api_client):
    client, env = api_client
    missing = env.tmp_path / "missing_tree_cover.tif"
    env.set_rasters(tree=missing)

    response = client.post(_redesign_url(101, 202), json={})
    assert response.status_code == 200
    body = response.text
    assert str(env.tmp_path) not in body
    assert str(env.tmp_path).replace("\\", "\\\\") not in body
    assert "C:\\\\" not in body
    data = response.json()
    assert data["configuration"]["dataset_resolution"]["tree_cover"][
        "available"
    ] is False
    assert data["ranking"]["winner"] is None


def test_api_small_boundary_handled(api_client):
    client, env = api_client
    small_boundary = box(X0 + 50.0, Y0 + 50.0, X0 + 80.0, Y0 + 65.0)
    small_route = LineString(
        [(X0 + 55.0, Y0 + 57.0), (X0 + 75.0, Y0 + 57.0)]
    )
    env.db = env.make_db(
        boundary=to_wgs84_geojson(small_boundary),
        route_geojson_override=to_wgs84_geojson(small_route),
    )

    response = client.post(_redesign_url(101, 202), json={})
    assert response.status_code == 200
    data = response.json()
    assert data["alternatives"] == []
    assert data["ranking"]["winner"] is None
    assert data["auto_saved"] is False
