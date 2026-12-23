import app.services.route_redesign as rr
import app.services.route_redesign_analyst as analyst_service
from app.services.route_redesign_analyst import (
    _build_evidence,
    _statement_numbers_grounded,
    _validate_section_items,
    generate_route_redesign_analyst,
)


def test_analyst_fallback_without_api_key(synthetic_environment, monkeypatch):
    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    result = rr.generate_route_redesign(synthetic_environment.db, 101, 202)
    analyst = generate_route_redesign_analyst(result)

    assert analyst["status"] == "route_redesign_analyst_generated"
    assert analyst["analyst_mode"] == "deterministic_evidence_based_fallback"
    assert analyst["generative_ai_used"] is False
    assert analyst["fallback_used"] is True
    assert analyst["fallback_reason"]
    assert analyst["explanation_source"]["label"] == (
        "Deterministic evidence-based fallback"
    )
    assert analyst["ai_provider"]["status"] == "not_configured"
    assert analyst["ai_provider"]["api_key_included"] is False
    assert analyst["ai_generated_interpretations"] == []
    assert analyst["evidence_basis"]["ai_can_modify_ranking"] is False
    assert analyst["evidence_basis"]["ai_can_modify_measurements"] is False
    assert analyst["evidence_basis"]["ai_can_modify_geometries"] is False
    assert analyst["evidence_catalog"]

    assert analyst["ranking_explanation"]
    assert len(analyst["candidate_tradeoffs"]) == len(result["routes"])
    assert analyst["route_length_tradeoffs"]
    assert analyst["uncertainties_and_missing_data"]
    assert analyst["mitigation_recommendations"]

    valid_ids = {entry["id"] for entry in analyst["evidence_catalog"]}
    for section in (
        "ranking_explanation",
        "candidate_tradeoffs",
        "route_length_tradeoffs",
        "uncertainties_and_missing_data",
        "mitigation_recommendations",
    ):
        for item in analyst[section]:
            assert item["statement"]
            assert item["evidence_ids"]
            assert set(item["evidence_ids"]) <= valid_ids
            assert item["classification"] != "ai_generated_interpretation"


def test_analyst_explanation_mentions_winner_and_tradeoffs(
    synthetic_environment, monkeypatch
):
    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    result = rr.generate_route_redesign(synthetic_environment.db, 101, 202)
    analyst = generate_route_redesign_analyst(result)

    winner = result["ranking"]["winner"]
    ranking_text = " ".join(
        item["statement"] for item in analyst["ranking_explanation"]
    )
    if winner:
        assert winner["route_name"] in ranking_text
    length_text = " ".join(
        item["statement"] for item in analyst["route_length_tradeoffs"]
    )
    assert "length" in length_text.lower()
    assert "not included in the heuristic screening index" in length_text

    candidate = analyst["candidate_tradeoffs"][0]
    assert "advantages" in candidate
    assert "disadvantages" in candidate
    assert "uncertainties" in candidate
    assert "length_tradeoff" in candidate

    uncertainty_text = " ".join(
        item["statement"] for item in analyst["uncertainties_and_missing_data"]
    )
    assert "HydroRIVERS may omit smaller streams" in uncertainty_text
    assert "Negative NDVI change" in uncertainty_text
    assert "90 m" in uncertainty_text

    recommendation_text = " ".join(
        item["statement"] for item in analyst["mitigation_recommendations"]
    )
    assert "Field" in recommendation_text or "field" in recommendation_text
    assert "not engineered road alignments" in recommendation_text
    assert "No route is certified safe" in recommendation_text


def test_analyst_handles_no_alternatives_without_inventing_data(
    synthetic_environment, monkeypatch
):
    from shapely.geometry import LineString, box

    from conftest import X0, Y0, to_wgs84_geojson

    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    small_boundary = box(X0 + 50.0, Y0 + 50.0, X0 + 70.0, Y0 + 60.0)
    small_route = LineString(
        [(X0 + 52.0, Y0 + 55.0), (X0 + 68.0, Y0 + 55.0)]
    )
    db = synthetic_environment.make_db(
        boundary=to_wgs84_geojson(small_boundary),
        route_geojson_override=to_wgs84_geojson(small_route),
    )
    result = rr.generate_route_redesign(db, 101, 202)
    assert result["alternatives"] == []

    analyst = generate_route_redesign_analyst(result)
    assert "No lowest-index candidate was selected" in (
        analyst["ranking_explanation"][0]["statement"]
    )
    assert len(analyst["candidate_tradeoffs"]) == 1
    length_statement = analyst["route_length_tradeoffs"][0]["statement"].lower()
    assert (
        "unavailable" in length_statement
        or "no route length trade-offs" in length_statement
    )
    assert analyst["uncertainties_and_missing_data"]
    assert analyst["mitigation_recommendations"]


def test_analyst_validates_llm_items_and_number_grounding(
    synthetic_environment, monkeypatch
):
    monkeypatch.delenv("ECOSPECTIVE_LLM_API_KEY", raising=False)
    result = rr.generate_route_redesign(synthetic_environment.db, 101, 202)
    _, by_id = _build_evidence(result)
    any_id = next(iter(by_id))

    valid = _validate_section_items(
        [
            {
                "statement": "A plain evidence-linked statement.",
                "evidence_ids": [any_id],
            }
        ],
        by_id,
        {50.0},
    )
    assert len(valid) == 1

    unknown_id = _validate_section_items(
        [{"statement": "Statement.", "evidence_ids": ["missing-id"]}],
        by_id,
        set(),
    )
    assert unknown_id == []

    invented_number = _validate_section_items(
        [
            {
                "statement": "This invented value is 99999 percent.",
                "evidence_ids": [any_id],
            }
        ],
        by_id,
        {50.0},
    )
    assert invented_number == []

    forbidden = _validate_section_items(
        [
            {
                "statement": "This route has a high confidence score.",
                "evidence_ids": [any_id],
            }
        ],
        by_id,
        set(),
    )
    assert forbidden == []

    assert _statement_numbers_grounded(
        "The measured overlap is 50 percent.", {50.0}
    ) is True
    assert _statement_numbers_grounded(
        "The invented value is 84.", {50.0}
    ) is False


def test_analyst_llm_success_marks_ai_interpretation(
    synthetic_environment, monkeypatch
):
    monkeypatch.setenv("ECOSPECTIVE_LLM_API_KEY", "gsk_test_secret")
    monkeypatch.setenv(
        "ECOSPECTIVE_LLM_BASE_URL", "https://api.groq.com/openai/v1"
    )
    monkeypatch.setenv("ECOSPECTIVE_LLM_MODEL", "test-model")
    result = rr.generate_route_redesign(synthetic_environment.db, 101, 202)

    def fake_request(config, prompt, system_content, *, timeout=20):
        assert config["provider"] == "groq"
        return (
            {
                "ranking_explanation": [
                    {
                        "statement": (
                            "The backend-selected route has the lowest "
                            "heuristic screening index among the compared routes."
                        ),
                        "evidence_ids": ["ranking.winner_screening_index"],
                    }
                ],
                "candidate_tradeoffs": [
                    {
                        "statement": (
                            "Candidate comparison uses the measured route "
                            "lengths and overlap metrics."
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
                            "Dataset limitations and coverage should be "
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

    monkeypatch.setattr(analyst_service, "request_llm_json", fake_request)
    analyst = generate_route_redesign_analyst(result)
    assert analyst["generative_ai_used"] is True
    assert analyst["fallback_used"] is False
    assert analyst["analyst_mode"] == "llm_assisted_evidence_grounded"
    assert analyst["ai_provider"]["provider"] == "groq"
    assert analyst["ai_provider"]["status"] == "used"
    assert "Groq AI interpretation" in analyst["explanation_source"]["label"]
    assert len(analyst["ai_generated_interpretations"]) == 5
    for item in analyst["ai_generated_interpretations"]:
        assert item["classification"] == "ai_generated_interpretation"
        assert "not a measurement" in item["source"]
    assert analyst["ranking_explanation"]
    assert analyst["candidate_tradeoffs"]
    assert analyst["mitigation_recommendations"]


def test_analyst_forbidden_llm_output_falls_back(
    synthetic_environment, monkeypatch
):
    monkeypatch.setenv("ECOSPECTIVE_LLM_API_KEY", "gsk_test_secret")
    result = rr.generate_route_redesign(synthetic_environment.db, 101, 202)
    monkeypatch.setattr(
        analyst_service,
        "request_llm_json",
        lambda config, prompt, system_content, *, timeout=20: (
            {
                "ranking_explanation": [
                    {
                        "statement": "This route is certified safe.",
                        "evidence_ids": ["ranking.winner_screening_index"],
                    }
                ]
            },
            None,
        ),
    )
    analyst = generate_route_redesign_analyst(result)
    assert analyst["generative_ai_used"] is False
    assert analyst["fallback_used"] is True
    assert analyst["ai_provider"]["status"] == "fallback_after_error"
    assert analyst["ai_generated_interpretations"] == []
    assert analyst["ranking_explanation"]
    assert analyst["fallback_reason"]
