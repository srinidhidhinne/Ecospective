"""
Evidence-grounded AI analyst for the Environmental-Aware Road Redesign Engine.

This service interprets only the response already produced by the route
redesign engine. It never changes route geometries, environmental
measurements, screening indices or candidate ranking.

The optional LLM uses the shared ECOSPECTIVE_LLM_* configuration from the
existing Environmental Analyst service. No API key configuration is
duplicated here.

If the configured LLM is unavailable, returns invalid output or fails, the
service returns a deterministic evidence-based explanation built from the
same redesign response and clearly marks it as a fallback.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

from app.services.environmental_analyst import (
    FORBIDDEN_AI_PHRASES,
    INTERPRETATION_TERMS,
    _as_dict,
    _fmt,
    _llm_config,
    _number,
    _text_value,
    _unique,
    request_llm_json,
)


REQUIRED_SECTIONS = (
    "ranking_explanation",
    "candidate_tradeoffs",
    "route_length_tradeoffs",
    "uncertainties_and_missing_data",
    "mitigation_recommendations",
)

SECTION_LABELS = {
    "ranking_explanation": "Ranking explanation",
    "candidate_tradeoffs": "Candidate trade-offs",
    "route_length_tradeoffs": "Route length trade-offs",
    "uncertainties_and_missing_data": "Uncertainties and missing data",
    "mitigation_recommendations": "Mitigation and further investigation",
}

FORBIDDEN_ANALYST_PHRASES = list(FORBIDDEN_AI_PHRASES) + [
    "confidence score",
    "confidence level",
    "confidence interval",
    "probability",
    "risk score",
    "certainty score",
    "certified safe",
    "legally compliant",
    "environmentally approved",
    "environmental approval",
    "guaranteed safe",
    "machine learning prediction",
    "ml prediction",
    "predicts landslide",
    "landslide risk",
    "disaster risk",
]

DATASET_LABELS = {
    "tree_cover": "Tree cover",
    "steep_slope": "Steep slope",
    "negative_ndvi_change": "Negative NDVI change",
    "river_proximity": "Mapped river proximity",
}

METRIC_LABELS = [
    ("tree_cover_overlap_percentage", "mapped tree-cover overlap"),
    ("steep_slope_overlap_percentage", "steep-slope overlap"),
    ("negative_ndvi_change_overlap_percentage", "negative NDVI change overlap"),
]


def _routes(result: dict) -> list[dict]:
    routes = result.get("routes")
    if isinstance(routes, list) and routes:
        return [route for route in routes if isinstance(route, dict)]

    collected: list[dict] = []
    if isinstance(result.get("original_route"), dict):
        collected.append(result["original_route"])
    alternatives = result.get("alternatives")
    if isinstance(alternatives, list):
        collected.extend(
            route for route in alternatives if isinstance(route, dict)
        )
    return collected


def _collect_numbers(value: Any, found: set[float]) -> None:
    if isinstance(value, bool) or value is None:
        return
    if isinstance(value, (int, float)):
        number = float(value)
        if math.isfinite(number):
            found.add(abs(number))
            found.add(-number)
        return
    if isinstance(value, dict):
        for item in value.values():
            _collect_numbers(item, found)
        return
    if isinstance(value, (list, tuple, set)):
        for item in value:
            _collect_numbers(item, found)
        return
    if isinstance(value, str):
        for token in re.findall(r"-?\d+(?:\.\d+)?", value):
            try:
                number = float(token)
            except ValueError:
                continue
            if math.isfinite(number):
                found.add(abs(number))
                found.add(-number)


def _number_is_grounded(token: str, allowed_numbers: set[float]) -> bool:
    try:
        value = float(token)
    except (TypeError, ValueError):
        return False
    if value in allowed_numbers:
        return True
    return any(abs(value - item) <= 1e-9 for item in allowed_numbers)


def _statement_numbers_grounded(
    statement: str, allowed_numbers: set[float]
) -> bool:
    for token in re.findall(r"-?\d+(?:\.\d+)?", statement):
        if not _number_is_grounded(token, allowed_numbers):
            return False
    return True


def _build_evidence(result: dict) -> tuple[list[dict], dict[str, dict]]:
    catalog: list[dict] = []
    by_id: dict[str, dict] = {}

    def add(
        evidence_id: str,
        label: str,
        value: Any,
        unit: str,
        classification: str,
        source: str,
    ) -> None:
        if value is None:
            return
        if isinstance(value, bool):
            value = "yes" if value else "no"
        if isinstance(value, str):
            value = value.strip()
            if not value:
                return
        entry = {
            "id": evidence_id,
            "label": label,
            "value": value,
            "unit": unit,
            "classification": classification,
            "source": source,
        }
        catalog.append(entry)
        by_id[evidence_id] = entry

    config = _as_dict(result.get("configuration"))
    ranking = _as_dict(result.get("ranking"))
    source_route = _as_dict(result.get("source_route"))
    routes = _routes(result)
    engine_source = "Route redesign engine response"

    add(
        "redesign.project_id",
        "Development project ID",
        result.get("project_id"),
        "id",
        "measured_result",
        "Saved project record",
    )
    add(
        "redesign.project_name",
        "Development project name",
        result.get("project_name"),
        "name",
        "measured_result",
        "Saved project record",
    )
    add(
        "redesign.status",
        "Redesign status",
        result.get("status"),
        "status",
        "calculated_indicator",
        engine_source,
    )
    add(
        "redesign.source_route_id",
        "Source saved route ID",
        source_route.get("route_id"),
        "id",
        "measured_result",
        "Saved source route",
    )
    add(
        "redesign.source_route_name",
        "Source saved route name",
        source_route.get("route_name"),
        "name",
        "measured_result",
        "Saved source route",
    )
    add(
        "redesign.grid_size_metres",
        "Redesign search grid size",
        config.get("grid_size_metres"),
        "metres",
        "analysis_parameter",
        "Redesign configuration",
    )
    add(
        "redesign.slope_threshold_degrees",
        "Slope threshold",
        config.get("slope_threshold_degrees"),
        "degrees",
        "analysis_parameter",
        "Redesign configuration",
    )
    add(
        "redesign.max_alternatives_requested",
        "Maximum alternatives requested",
        config.get("max_alternatives_requested"),
        "count",
        "analysis_parameter",
        "Redesign configuration",
    )
    add(
        "redesign.generated_alternative_count",
        "Generated alternative count",
        config.get("generated_alternative_count"),
        "count",
        "calculated_indicator",
        "Redesign configuration",
    )
    add(
        "redesign.route_count",
        "Routes evaluated",
        len(routes) if routes else None,
        "count",
        "calculated_indicator",
        engine_source,
    )
    add(
        "redesign.cost_formula",
        "Corridor cost formula",
        config.get("cost_formula"),
        "formula",
        "analysis_parameter",
        "Redesign configuration",
    )
    penalty_scaling = _as_dict(config.get("penalty_scaling"))
    add(
        "redesign.missing_data_penalty",
        "Missing-data neutral penalty",
        penalty_scaling.get("missing_data_neutral_penalty"),
        "penalty",
        "analysis_parameter",
        "Redesign configuration",
    )
    add(
        "redesign.runtime_seconds",
        "Redesign runtime",
        result.get("runtime_seconds"),
        "seconds",
        "measured_result",
        engine_source,
    )

    definition = _as_dict(ranking.get("screening_index_definition"))
    add(
        "ranking.screening_index_name",
        "Screening index name",
        definition.get("name"),
        "name",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    add(
        "ranking.screening_index_formula",
        "Heuristic screening index formula",
        definition.get("formula"),
        "formula",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    add(
        "ranking.minimum_layer_coverage_percent",
        "Minimum layer coverage for ranking",
        definition.get("minimum_layer_coverage_percent"),
        "percent",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    add(
        "ranking.maximum_layer_coverage_spread_percent",
        "Maximum coverage spread for ranking",
        definition.get("maximum_layer_coverage_spread_percent"),
        "percent",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    add(
        "ranking.screening_index_maximum",
        "Screening index maximum value",
        definition.get("maximum_value"),
        "index value",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    add(
        "ranking.screening_index_interpretation",
        "Screening index interpretation",
        definition.get("interpretation"),
        "text",
        "analysis_parameter",
        "Redesign ranking definition",
    )
    for key, value in _as_dict(definition.get("weights")).items():
        add(
            f"ranking.weight.{key}",
            f"Screening index weight: {key}",
            value,
            "weight",
            "analysis_parameter",
            "Redesign ranking definition",
        )
    for index, band in enumerate(
        definition.get("river_proximity_exposure_score") or []
    ):
        if not isinstance(band, dict):
            continue
        max_distance = band.get("max_distance_metres")
        band_label = (
            "beyond 50 m"
            if max_distance is None
            else f"<= {max_distance} m"
        )
        add(
            f"ranking.river_band.{index}",
            f"River proximity exposure score ({band_label})",
            band.get("score"),
            "score 0-100",
            "analysis_parameter",
            "Redesign ranking definition",
        )
    add(
        "ranking.status",
        "Ranking status",
        ranking.get("ranking_status"),
        "status",
        "calculated_indicator",
        "Redesign ranking result",
    )
    add(
        "ranking.reason",
        "Backend ranking reason",
        ranking.get("reason"),
        "text",
        "calculated_indicator",
        "Redesign ranking result",
    )
    add(
        "ranking.comparable_route_count",
        "Comparable route count",
        ranking.get("comparable_route_count"),
        "count",
        "calculated_indicator",
        "Redesign ranking result",
    )
    for index, note in enumerate(ranking.get("notes") or []):
        add(
            f"ranking.note.{index}",
            "Ranking note",
            str(note),
            "text",
            "analysis_parameter",
            "Redesign ranking notes",
        )
    winner = _as_dict(ranking.get("winner"))
    if winner:
        add(
            "ranking.winner_name",
            "Backend-selected candidate name",
            winner.get("route_name"),
            "name",
            "calculated_indicator",
            "Redesign ranking result",
        )
        add(
            "ranking.winner_role",
            "Backend-selected candidate role",
            winner.get("route_role"),
            "role",
            "calculated_indicator",
            "Redesign ranking result",
        )
        add(
            "ranking.winner_screening_index",
            "Backend-selected candidate screening index",
            winner.get("screening_index"),
            "index 0-100",
            "calculated_indicator",
            "Redesign ranking result",
        )
        add(
            "ranking.winner_route_length_metres",
            "Backend-selected candidate route length",
            winner.get("route_length_metres"),
            "metres",
            "measured_result",
            "Redesign ranking result",
        )

    coverage = _as_dict(config.get("coverage_summary"))
    coverage_fields = [
        ("boundary_grid_cell_count", "Boundary grid cell count", "count"),
        ("tree_cover_valid_cells", "Valid tree-cover grid cells", "count"),
        ("tree_cover_missing_cells", "Missing tree-cover grid cells", "count"),
        (
            "tree_cover_coverage_percent",
            "Tree-cover boundary grid coverage",
            "percent",
        ),
        ("steep_slope_valid_cells", "Valid steep-slope grid cells", "count"),
        (
            "steep_slope_missing_cells",
            "Missing steep-slope grid cells",
            "count",
        ),
        (
            "steep_slope_coverage_percent",
            "Steep-slope boundary grid coverage",
            "percent",
        ),
        ("ndvi_change_valid_cells", "Valid NDVI-change grid cells", "count"),
        (
            "ndvi_change_missing_cells",
            "Missing NDVI-change grid cells",
            "count",
        ),
        (
            "ndvi_change_coverage_percent",
            "NDVI-change boundary grid coverage",
            "percent",
        ),
        (
            "river_proximity_available",
            "River proximity availability",
            "status",
        ),
        (
            "river_proximity_missing_cells",
            "Missing river proximity grid cells",
            "count",
        ),
    ]
    for key, label, unit in coverage_fields:
        add(
            f"coverage.{key}",
            label,
            coverage.get(key),
            unit,
            "measured_result",
            "Redesign coverage summary",
        )
    add(
        "coverage.missing_raster_handling",
        "Missing raster handling",
        coverage.get("missing_raster_handling"),
        "text",
        "analysis_parameter",
        "Redesign coverage summary",
    )

    datasets = _as_dict(config.get("dataset_resolution"))
    for key, label in DATASET_LABELS.items():
        metadata = _as_dict(datasets.get(key))
        if not metadata:
            continue
        dataset_source = f"Redesign dataset metadata ({label})"
        add(
            f"dataset.{key}.name",
            f"{label} dataset",
            metadata.get("source_file") or metadata.get("source"),
            "source",
            "measured_result",
            dataset_source,
        )
        add(
            f"dataset.{key}.available",
            f"{label} availability",
            "available" if metadata.get("available") else "unavailable",
            "status",
            "measured_result",
            dataset_source,
        )
        resolution = metadata.get("raster_resolution_metres")
        if isinstance(resolution, list) and resolution:
            add(
                f"dataset.{key}.resolution_metres",
                f"{label} spatial resolution",
                " x ".join(str(value) for value in resolution) + " m",
                "metres",
                "measured_result",
                dataset_source,
            )
        dates = _as_dict(metadata.get("observation_dates"))
        if dates.get("earlier") or dates.get("later"):
            add(
                f"dataset.{key}.observation_dates",
                f"{label} observation dates",
                (
                    f"{dates.get('earlier') or 'unavailable'} to "
                    f"{dates.get('later') or 'unavailable'}"
                ),
                "dates",
                "measured_result",
                dataset_source,
            )
        if metadata.get("error"):
            add(
                f"dataset.{key}.error",
                f"{label} data error",
                metadata.get("error"),
                "text",
                "data_limitation",
                dataset_source,
            )
        for index, limitation in enumerate(metadata.get("limitations") or []):
            add(
                f"dataset.{key}.limitation.{index}",
                f"{label} limitation",
                str(limitation),
                "text",
                "data_limitation",
                dataset_source,
            )

    for index, warning in enumerate(result.get("warnings") or []):
        add(
            f"warning.{index}",
            "Missing data warning",
            str(warning),
            "text",
            "data_limitation",
            "Redesign engine warnings",
        )
    for index, limitation in enumerate(result.get("limitations") or []):
        add(
            f"limitation.{index}",
            "Analysis limitation",
            str(limitation),
            "text",
            "data_limitation",
            "Redesign engine limitations",
        )

    for index, route in enumerate(routes):
        name = _text_value(route.get("route_name")) or f"Route {index + 1}"
        role = _text_value(route.get("role")) or "route"
        route_source = f"Route evaluation ({role}: {name})"
        prefix = f"route.{index}"

        add(
            f"{prefix}.role",
            f"Route role: {name}",
            role,
            "role",
            "calculated_indicator",
            route_source,
        )
        add(
            f"{prefix}.name",
            "Route name",
            name,
            "name",
            "measured_result",
            route_source,
        )
        add(
            f"{prefix}.length_metres",
            f"Route length: {name}",
            route.get("route_length_metres"),
            "metres",
            "measured_result",
            route_source,
        )
        metric_fields = [
            (
                "tree_cover_overlap_percentage",
                "Tree-cover overlap percent of valid route",
                "percent",
            ),
            (
                "tree_cover_overlap_length_metres",
                "Tree-cover overlap length",
                "metres",
            ),
            (
                "tree_cover_data_coverage_percentage",
                "Tree-cover data coverage",
                "percent",
            ),
            (
                "steep_slope_overlap_percentage",
                "Steep-slope overlap percent of valid route",
                "percent",
            ),
            (
                "steep_slope_overlap_length_metres",
                "Steep-slope overlap length",
                "metres",
            ),
            (
                "steep_slope_data_coverage_percentage",
                "Steep-slope data coverage",
                "percent",
            ),
            (
                "nearest_mapped_river_distance_metres",
                "Nearest mapped river distance",
                "metres",
            ),
            (
                "mapped_river_intersection_count",
                "Mapped river intersections",
                "count",
            ),
            (
                "negative_ndvi_change_overlap_percentage",
                "Negative NDVI change overlap percent of valid route",
                "percent",
            ),
            (
                "negative_ndvi_change_overlap_length_metres",
                "Negative NDVI change overlap length",
                "metres",
            ),
            (
                "mean_ndvi_change_along_route",
                "Mean NDVI change along route",
                "NDVI change units",
            ),
            (
                "ndvi_change_data_coverage_percentage",
                "NDVI-change data coverage",
                "percent",
            ),
        ]
        for field, label, unit in metric_fields:
            add(
                f"{prefix}.{field}",
                f"{label}: {name}",
                route.get(field),
                unit,
                "measured_result",
                route_source,
            )
        add(
            f"{prefix}.water_proximity_available",
            f"Water proximity availability: {name}",
            "available" if route.get("water_proximity_available") else "unavailable",
            "status",
            "measured_result",
            route_source,
        )
        add(
            f"{prefix}.screening_index",
            f"Heuristic screening index: {name}",
            route.get("screening_index"),
            "index 0-100",
            "calculated_indicator",
            "Heuristic screening index",
        )
        components = _as_dict(route.get("screening_index_components"))
        component_labels = [
            (
                "tree_cover_overlap_percent_of_valid_route",
                "Tree-cover index component",
            ),
            (
                "steep_slope_overlap_percent_of_valid_route",
                "Steep-slope index component",
            ),
            (
                "negative_ndvi_overlap_percent_of_valid_route",
                "Negative NDVI change index component",
            ),
            (
                "heuristic_river_proximity_exposure_score",
                "River proximity exposure score",
            ),
        ]
        for key, label in component_labels:
            add(
                f"{prefix}.screening_component.{key}",
                f"{label}: {name}",
                components.get(key),
                "score 0-100",
                "calculated_indicator",
                "Heuristic screening index components",
            )
        add(
            f"{prefix}.screening_coverage_adequate",
            f"Screening coverage adequate: {name}",
            (
                "adequate"
                if route.get("screening_coverage_adequate")
                else "inadequate"
            ),
            "status",
            "calculated_indicator",
            route_source,
        )
        for issue_index, issue in enumerate(
            route.get("screening_coverage_issues") or []
        ):
            add(
                f"{prefix}.coverage_issue.{issue_index}",
                f"Coverage issue: {name}",
                str(issue),
                "text",
                "data_limitation",
                route_source,
            )
        profile = _as_dict(route.get("profile"))
        if profile:
            add(
                f"{prefix}.profile_name",
                f"Cost profile: {name}",
                profile.get("name"),
                "name",
                "analysis_parameter",
                route_source,
            )
            add(
                f"{prefix}.profile_description",
                f"Cost profile description: {name}",
                profile.get("description"),
                "text",
                "analysis_parameter",
                route_source,
            )

    for index, tradeoff in enumerate(
        ranking.get("route_length_tradeoffs") or []
    ):
        if not isinstance(tradeoff, dict):
            continue
        route_name = _text_value(tradeoff.get("route_name")) or "Route"
        add(
            f"tradeoff.{index}.route_name",
            "Length trade-off route",
            route_name,
            "name",
            "calculated_indicator",
            "Route length trade-off",
        )
        add(
            f"tradeoff.{index}.route_length_metres",
            f"Route length: {route_name}",
            tradeoff.get("route_length_metres"),
            "metres",
            "measured_result",
            "Route length trade-off",
        )
        add(
            f"tradeoff.{index}.difference_metres",
            f"Length difference from original: {route_name}",
            tradeoff.get("length_difference_from_original_metres"),
            "metres",
            "calculated_indicator",
            "Route length trade-off",
        )
        add(
            f"tradeoff.{index}.difference_percent",
            f"Length difference percent from original: {route_name}",
            tradeoff.get("length_difference_from_original_percent"),
            "percent",
            "calculated_indicator",
            "Route length trade-off",
        )

    return catalog, by_id


def _validate_section_items(
    raw: Any,
    evidence_by_id: dict[str, dict],
    allowed_numbers: set[float],
) -> list[dict]:
    if not isinstance(raw, list):
        return []
    valid: list[dict] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        statement = entry.get("statement")
        evidence_ids = entry.get("evidence_ids")
        if not isinstance(statement, str) or not statement.strip():
            continue
        if not isinstance(evidence_ids, list) or not evidence_ids:
            continue
        normalized_ids = [
            str(item) for item in evidence_ids if str(item) in evidence_by_id
        ]
        if len(normalized_ids) != len(evidence_ids):
            continue
        lowered = statement.lower()
        if any(phrase in lowered for phrase in FORBIDDEN_ANALYST_PHRASES):
            continue
        if not _statement_numbers_grounded(statement, allowed_numbers):
            continue
        valid.append({
            "statement": statement.strip(),
            "evidence_ids": normalized_ids,
        })
    return valid


def _call_redesign_llm(
    llm_config: dict,
    evidence_catalog: list[dict],
    evidence_by_id: dict[str, dict],
    allowed_numbers: set[float],
) -> tuple[dict[str, list[dict]] | None, str | None]:
    compact_catalog = [
        [entry["id"], entry["value"]]
        for entry in evidence_catalog
    ]
    prompt = (
        "You are an environmental planning analyst interpreting one "
        "Environmental-Aware Road Redesign Engine response. Use only the "
        "evidence catalog below. Never invent measurements, environmental "
        "conditions, locations, recommendations, probabilities or confidence "
        "scores. Do not add any number that is not present in the evidence "
        "catalog. Copy every numeric value exactly as listed; do not round or "
        "combine values. Do not claim environmental approval, engineering "
        "safety or legal compliance. Do not use words such as probability, "
        "confidence, approval, safety or compliance. Do not change route "
        "geometries, metrics, screening indices or ranking.\n"
        "Return strict JSON only with exactly these keys, each containing a "
        "JSON array of 1 to 2 items: ranking_explanation, "
        "candidate_tradeoffs, route_length_tradeoffs, "
        "uncertainties_and_missing_data, mitigation_recommendations. "
        "Cover the evaluated routes briefly and combine routes if needed. "
        "Each statement must be one or two short sentences, at most 35 words. "
        "Each item must be "
        '{"statement": "short evidence-grounded explanation", '
        '"evidence_ids": ["existing id"]}. Every item must cite at least one '
        "existing evidence id. Use only ids from the catalog.\n\n"
        "Evidence catalog as [id, value] pairs:\n"
        + json.dumps(compact_catalog, default=str)
    )
    parsed, reason = request_llm_json(
        llm_config,
        prompt,
        (
            "You only summarize supplied route redesign evidence. Never "
            "invent data, measurements, predictions, probabilities or "
            "confidence scores. Return strict JSON."
        ),
        timeout=20,
    )
    if reason:
        return None, reason
    if not isinstance(parsed, dict):
        return (
            None,
            "LLM response was not a JSON object; deterministic fallback used.",
        )

    validated: dict[str, list[dict]] = {}
    for section in REQUIRED_SECTIONS:
        items = _validate_section_items(
            parsed.get(section),
            evidence_by_id,
            allowed_numbers,
        )
        if not items:
            return (
                None,
                (
                    "LLM response had no valid evidence-linked items for "
                    f"'{section}'; deterministic fallback used."
                ),
            )
        validated[section] = items[:4]
    return validated, None


def generate_route_redesign_analyst(result: dict) -> dict:
    """
    Interpret a route redesign engine response without modifying it.
    """
    if not isinstance(result, dict):
        result = {}

    evidence_catalog, evidence_by_id = _build_evidence(result)
    allowed_numbers: set[float] = set()
    _collect_numbers(result, allowed_numbers)
    _collect_numbers(evidence_catalog, allowed_numbers)

    config = _as_dict(result.get("configuration"))
    ranking = _as_dict(result.get("ranking"))
    coverage = _as_dict(config.get("coverage_summary"))
    datasets = _as_dict(config.get("dataset_resolution"))
    routes = _routes(result)
    raw_tradeoffs = [
        item
        for item in (ranking.get("route_length_tradeoffs") or [])
        if isinstance(item, dict)
    ]

    def make_item(
        statement: str,
        classification: str,
        evidence_ids: list[str] | None = None,
        source: str | None = None,
    ) -> dict:
        ids = [
            item for item in (evidence_ids or []) if item in evidence_by_id
        ]
        referenced = [evidence_by_id[item] for item in ids]
        resolved_source = source or "; ".join(
            _unique([entry["source"] for entry in referenced])
        )
        if not resolved_source:
            resolved_source = "Route redesign engine response"
        return {
            "statement": statement,
            "classification": classification,
            "evidence_ids": ids,
            "evidence": [
                {
                    "id": entry["id"],
                    "label": entry["label"],
                    "value": entry["value"],
                    "unit": entry["unit"],
                    "source": entry["source"],
                }
                for entry in referenced
            ],
            "source": resolved_source,
        }

    def route_index(route: dict | None) -> int | None:
        if route is None:
            return None
        for index, candidate in enumerate(routes):
            if candidate is route:
                return index
        return None

    def tradeoff_for_route(route: dict) -> dict | None:
        for item in raw_tradeoffs:
            if (
                item.get("route_name") == route.get("route_name")
                and item.get("route_role") == route.get("role")
            ):
                return item
        return None

    # ---------------------------------------------------------------
    # Ranking explanation (deterministic, evidence-linked)
    # ---------------------------------------------------------------
    ranking_items: list[dict] = []
    ranking_status = _text_value(ranking.get("ranking_status")) or "unavailable"
    winner = _as_dict(ranking.get("winner"))

    if ranking_status == "winner_selected" and winner:
        winner_name = _text_value(winner.get("route_name")) or "Selected route"
        winner_role = _text_value(winner.get("route_role")) or "route"
        winner_index = _number(winner.get("screening_index"))
        winner_route = None
        for route in routes:
            if (
                route.get("route_name") == winner.get("route_name")
                and route.get("role") == winner.get("route_role")
            ):
                winner_route = route
                break
        winner_position = route_index(winner_route)
        components = (
            _as_dict(winner_route.get("screening_index_components"))
            if winner_route
            else {}
        )
        component_parts = []
        for key, label in (
            ("tree_cover_overlap_percent_of_valid_route", "tree-cover overlap"),
            ("steep_slope_overlap_percent_of_valid_route", "steep-slope overlap"),
            ("negative_ndvi_overlap_percent_of_valid_route", "negative NDVI change overlap"),
            ("heuristic_river_proximity_exposure_score", "river proximity score"),
        ):
            value = _number(components.get(key))
            if value is not None:
                component_parts.append(f"{label} {_fmt(value, 2)}")

        comparable_count = (
            _number(ranking.get("comparable_route_count"))
            or len(routes)
        )
        statement = (
            f"'{winner_name}' ({winner_role}) has the lowest heuristic "
            f"environmental screening index ({_fmt(winner_index, 2)}) among "
            f"{_fmt(comparable_count, 0)} routes with adequate, comparably "
            "covered data. The screening index is a heuristic comparison "
            "measure, not measured environmental risk or a machine-learning "
            "prediction, and route length is not part of the index."
        )
        if component_parts:
            statement += (
                " Its index components on the 0 to 100 scale are: "
                + ", ".join(component_parts)
                + "."
            )
        backend_reason = _text_value(ranking.get("reason"))
        if backend_reason:
            statement += f" Backend ranking note: {backend_reason}"

        ranking_ids = [
            "ranking.status",
            "ranking.reason",
            "ranking.winner_name",
            "ranking.winner_role",
            "ranking.winner_screening_index",
            "ranking.winner_route_length_metres",
            "ranking.comparable_route_count",
            "ranking.minimum_layer_coverage_percent",
            "ranking.maximum_layer_coverage_spread_percent",
        ]
        if winner_position is not None:
            ranking_ids.extend([
                f"route.{winner_position}.screening_index",
                f"route.{winner_position}.screening_component.tree_cover_overlap_percent_of_valid_route",
                f"route.{winner_position}.screening_component.steep_slope_overlap_percent_of_valid_route",
                f"route.{winner_position}.screening_component.negative_ndvi_overlap_percent_of_valid_route",
                f"route.{winner_position}.screening_component.heuristic_river_proximity_exposure_score",
            ])
        ranking_items.append(
            make_item(
                statement,
                "calculated_indicator",
                ranking_ids,
                source="Heuristic screening index and ranking from measured route metrics",
            )
        )
    else:
        reason = _text_value(ranking.get("reason")) or (
            "The backend did not confirm a lowest-index candidate."
        )
        ranking_items.append(
            make_item(
                (
                    "No lowest-index candidate was selected. Ranking status is "
                    f"'{ranking_status}'. {reason} The screening index is a "
                    "heuristic comparison measure, not measured environmental "
                    "risk or a machine-learning prediction."
                ),
                "calculated_indicator",
                ["ranking.status", "ranking.reason"],
                source="Redesign ranking result",
            )
        )

    # ---------------------------------------------------------------
    # Candidate trade-offs (advantages, disadvantages, uncertainties)
    # ---------------------------------------------------------------
    original_route = None
    for route in routes:
        if route.get("role") == "original":
            original_route = route
            break

    index_values = [
        _number(route.get("screening_index")) for route in routes
    ]
    valid_indices = [value for value in index_values if value is not None]
    minimum_index = min(valid_indices) if valid_indices else None
    original_index = (
        _number(original_route.get("screening_index"))
        if original_route is not None
        else None
    )
    original_length = (
        _number(original_route.get("route_length_metres"))
        if original_route is not None
        else None
    )

    candidate_items: list[dict] = []
    for index, route in enumerate(routes):
        name = _text_value(route.get("route_name")) or f"Route {index + 1}"
        role = _text_value(route.get("role")) or "route"
        role_label = "original saved route" if role == "original" else "generated alternative"
        screening_index = _number(route.get("screening_index"))
        length = _number(route.get("route_length_metres"))
        advantages: list[str] = []
        disadvantages: list[str] = []
        uncertainties: list[str] = []
        evidence_ids = [f"route.{index}.screening_index", f"route.{index}.length_metres"]

        if screening_index is None:
            uncertainties.append(
                "Heuristic screening index is unavailable because coverage is inadequate or not comparable."
            )
        else:
            if (
                minimum_index is not None
                and len(valid_indices) > 1
                and abs(screening_index - minimum_index) < 1e-9
            ):
                advantages.append(
                    "Heuristic screening index is the lowest among evaluated routes "
                    f"({_fmt(screening_index, 2)})."
                )
            elif minimum_index is not None and len(valid_indices) > 1:
                disadvantages.append(
                    f"Heuristic screening index is {_fmt(screening_index, 2)}, "
                    f"above the lowest value ({_fmt(minimum_index, 2)})."
                )
            if (
                role != "original"
                and original_index is not None
                and screening_index is not None
            ):
                if screening_index < original_index:
                    advantages.append(
                        "Lower heuristic screening index than the original route "
                        f"({_fmt(screening_index, 2)} vs {_fmt(original_index, 2)})."
                    )
                elif screening_index > original_index:
                    disadvantages.append(
                        "Higher heuristic screening index than the original route "
                        f"({_fmt(screening_index, 2)} vs {_fmt(original_index, 2)})."
                    )

        for field, label in METRIC_LABELS:
            value = _number(route.get(field))
            evidence_ids.append(f"route.{index}.{field}")
            if value is None:
                continue
            available_values = [
                _number(item.get(field)) for item in routes
            ]
            available_values = [
                item for item in available_values if item is not None
            ]
            if len(available_values) >= 2:
                lowest = min(available_values)
                highest = max(available_values)
                if abs(value - lowest) < 1e-9 and highest > lowest:
                    advantages.append(
                        f"Lowest {label} among evaluated routes "
                        f"({_fmt(value, 2)}% of valid route)."
                    )
                elif abs(value - highest) < 1e-9 and highest > lowest:
                    disadvantages.append(
                        f"Highest {label} among evaluated routes "
                        f"({_fmt(value, 2)}% of valid route)."
                    )

        if route.get("water_proximity_available") is False:
            uncertainties.append("Water proximity data is unavailable for this route.")
        else:
            distance = _number(
                route.get("nearest_mapped_river_distance_metres")
            )
            intersections = (
                _number(route.get("mapped_river_intersection_count")) or 0.0
            )
            evidence_ids.extend([
                f"route.{index}.nearest_mapped_river_distance_metres",
                f"route.{index}.mapped_river_intersection_count",
                f"route.{index}.water_proximity_available",
            ])
            if intersections > 0:
                disadvantages.append(
                    f"{_fmt(intersections, 0)} mapped river intersection(s)."
                )
            if distance is not None:
                if distance <= 50.0:
                    disadvantages.append(
                        f"Nearest mapped river is {_fmt(distance, 2)} m away, "
                        "within the 50 m river proximity cost range."
                    )
                else:
                    advantages.append(
                        f"Nearest mapped river is {_fmt(distance, 2)} m away, "
                        "beyond the 50 m river proximity cost range."
                    )
                river_values = [
                    _number(item.get("nearest_mapped_river_distance_metres"))
                    for item in routes
                    if item.get("water_proximity_available") is not False
                ]
                river_values = [
                    item for item in river_values if item is not None
                ]
                if len(river_values) >= 2:
                    nearest = min(river_values)
                    farthest = max(river_values)
                    if abs(distance - farthest) < 1e-9 and farthest > nearest:
                        advantages.append(
                            "Farthest nearest-mapped-river distance among "
                            f"evaluated routes ({_fmt(distance, 2)} m)."
                        )
                    elif abs(distance - nearest) < 1e-9 and farthest > nearest:
                        disadvantages.append(
                            "Nearest mapped river distance is the smallest among "
                            f"evaluated routes ({_fmt(distance, 2)} m)."
                        )

        tradeoff = tradeoff_for_route(route)
        tradeoff_statement = ""
        if role == "original":
            tradeoff_statement = (
                f"Original baseline route length is {_fmt(length, 2)} m."
            )
        elif tradeoff:
            difference = _number(
                tradeoff.get("length_difference_from_original_metres")
            )
            percent = _number(
                tradeoff.get("length_difference_from_original_percent")
            )
            if difference is not None and difference > 0:
                disadvantages.append(
                    f"Route length is {_fmt(difference, 2)} m "
                    f"({_fmt(percent, 2)}%) longer than the original route."
                )
                tradeoff_statement = (
                    f"Route length is {_fmt(difference, 2)} m "
                    f"({_fmt(percent, 2)}%) longer than the original route."
                )
            elif difference is not None and difference < 0:
                advantages.append(
                    f"Route length is {_fmt(abs(difference), 2)} m "
                    f"({_fmt(abs(percent), 2)}%) shorter than the original route."
                )
                tradeoff_statement = (
                    f"Route length is {_fmt(abs(difference), 2)} m "
                    f"({_fmt(abs(percent), 2)}%) shorter than the original route."
                )
            else:
                tradeoff_statement = (
                    "Route length is the same as the original route."
                )
            for trade_index, item in enumerate(raw_tradeoffs):
                if item is tradeoff:
                    evidence_ids.extend([
                        f"tradeoff.{trade_index}.difference_metres",
                        f"tradeoff.{trade_index}.difference_percent",
                        f"tradeoff.{trade_index}.route_length_metres",
                    ])
                    break
        else:
            tradeoff_statement = (
                f"Route length is {_fmt(length, 2)} m; route length trade-off "
                "against the original route is unavailable."
            )

        coverage_values = [
            (
                "Tree-cover coverage",
                _number(route.get("tree_cover_data_coverage_percentage")),
            ),
            (
                "Steep-slope coverage",
                _number(route.get("steep_slope_data_coverage_percentage")),
            ),
            (
                "NDVI-change coverage",
                _number(route.get("ndvi_change_data_coverage_percentage")),
            ),
        ]
        reported_coverage = [
            f"{label.lower()} {_fmt(value, 2)}%"
            for label, value in coverage_values
            if value is not None
        ]
        if any(value is not None and value < 100.0 for _, value in coverage_values):
            uncertainties.append(
                "Valid-data coverage is below 100% for at least one raster layer ("
                + ", ".join(reported_coverage)
                + ")."
            )
        for issue in route.get("screening_coverage_issues") or []:
            uncertainties.append(str(issue))
        evidence_ids.extend([
            f"route.{index}.tree_cover_data_coverage_percentage",
            f"route.{index}.steep_slope_data_coverage_percentage",
            f"route.{index}.ndvi_change_data_coverage_percentage",
        ])

        advantage_text = (
            " ".join(advantages)
            if advantages
            else "No clear mapped environmental advantage was identified from the available metrics."
        )
        disadvantage_text = (
            " ".join(disadvantages)
            if disadvantages
            else "No clear mapped environmental disadvantage was identified from the available metrics."
        )
        uncertainty_text = (
            " ".join(uncertainties)
            if uncertainties
            else "No additional missing-data uncertainty is reported for this candidate beyond the listed dataset limitations."
        )
        screening_text = (
            _fmt(screening_index, 2)
            if screening_index is not None
            else "Unavailable (insufficient coverage)"
        )
        statement = (
            f"Candidate '{name}' ({role_label}). Heuristic screening index: "
            f"{screening_text}. Advantages: {advantage_text} Disadvantages: "
            f"{disadvantage_text} {tradeoff_statement} Uncertainties: "
            f"{uncertainty_text}"
        )
        item = make_item(
            statement,
            "calculated_indicator",
            evidence_ids,
            source="Comparison of measured route metrics from the redesign engine response",
        )
        item.update({
            "route_name": name,
            "route_role": role,
            "screening_index": screening_index,
            "route_length_metres": length,
            "advantages": advantages,
            "disadvantages": disadvantages,
            "uncertainties": uncertainties,
            "length_tradeoff": tradeoff_statement,
        })
        candidate_items.append(item)

    if not candidate_items:
        candidate_items.append(
            make_item(
                "No candidate route metrics were available to compare.",
                "data_limitation",
                ["redesign.route_count"],
                source="Route redesign engine response",
            )
        )

    # ---------------------------------------------------------------
    # Route length trade-offs
    # ---------------------------------------------------------------
    length_items: list[dict] = []
    for index, tradeoff in enumerate(raw_tradeoffs):
        route_name = _text_value(tradeoff.get("route_name")) or "Route"
        role = _text_value(tradeoff.get("route_role")) or "route"
        length = _number(tradeoff.get("route_length_metres"))
        difference = _number(
            tradeoff.get("length_difference_from_original_metres")
        )
        percent = _number(
            tradeoff.get("length_difference_from_original_percent")
        )
        matching_position = None
        for route_position, route in enumerate(routes):
            if (
                route.get("route_name") == tradeoff.get("route_name")
                and route.get("role") == tradeoff.get("route_role")
            ):
                matching_position = route_position
                break
        ids = [
            f"tradeoff.{index}.route_name",
            f"tradeoff.{index}.route_length_metres",
            f"tradeoff.{index}.difference_metres",
            f"tradeoff.{index}.difference_percent",
        ]
        if matching_position is not None:
            ids.append(f"route.{matching_position}.length_metres")

        if role == "original" or (
            difference is not None and abs(difference) < 1e-9
        ):
            statement = (
                f"'{route_name}' is the original baseline route "
                f"({_fmt(length, 2)} m). Route length is reported separately "
                "and is not part of the heuristic screening index."
            )
            classification = "measured_result"
        elif difference is not None and difference > 0:
            statement = (
                f"'{route_name}' is {_fmt(length, 2)} m long. It is "
                f"{_fmt(difference, 2)} m ({_fmt(percent, 2)}%) longer than "
                "the original route. Route length is not included in the "
                "heuristic screening index."
            )
            classification = "calculated_indicator"
        elif difference is not None and difference < 0:
            statement = (
                f"'{route_name}' is {_fmt(length, 2)} m long. It is "
                f"{_fmt(abs(difference), 2)} m ({_fmt(abs(percent), 2)}%) "
                "shorter than the original route. Route length is not "
                "included in the heuristic screening index."
            )
            classification = "calculated_indicator"
        else:
            statement = (
                f"'{route_name}' route length trade-off is unavailable."
            )
            classification = "data_limitation"

        length_items.append(
            make_item(
                statement,
                classification,
                ids,
                source="Route length trade-off and route length measurements",
            )
        )

    if not length_items:
        length_items.append(
            make_item(
                "No route length trade-offs are available because fewer than two routes were evaluated.",
                "data_limitation",
                ["redesign.route_count"],
                source="Route redesign engine response",
            )
        )

    # ---------------------------------------------------------------
    # Uncertainties and missing environmental data
    # ---------------------------------------------------------------
    uncertainty_items: list[dict] = []

    for index, warning in enumerate(result.get("warnings") or []):
        uncertainty_items.append(
            make_item(
                str(warning),
                "data_limitation",
                [f"warning.{index}"],
                source="Redesign engine missing-data warning",
            )
        )

    for index, route in enumerate(routes):
        name = _text_value(route.get("route_name")) or f"Route {index + 1}"
        for issue_index, issue in enumerate(
            route.get("screening_coverage_issues") or []
        ):
            uncertainty_items.append(
                make_item(
                    f"{name}: {issue}",
                    "data_limitation",
                    [f"route.{index}.coverage_issue.{issue_index}"],
                    source="Route evaluation coverage check",
                )
            )

    missing_parts = []
    for key, label in (
        ("tree_cover_missing_cells", "tree-cover"),
        ("steep_slope_missing_cells", "steep-slope"),
        ("ndvi_change_missing_cells", "NDVI-change"),
    ):
        missing_value = _number(coverage.get(key))
        if missing_value is not None and missing_value > 0:
            missing_parts.append(f"{_fmt(missing_value, 0)} {label} cells")
    if missing_parts:
        handling = _text_value(coverage.get("missing_raster_handling")) or (
            "Missing cells reduce coverage and are not treated as zero exposure."
        )
        uncertainty_items.append(
            make_item(
                "The boundary grid includes missing or NoData cost cells: "
                + ", ".join(missing_parts)
                + f". {handling}",
                "data_limitation",
                [
                    "coverage.tree_cover_missing_cells",
                    "coverage.steep_slope_missing_cells",
                    "coverage.ndvi_change_missing_cells",
                    "coverage.missing_raster_handling",
                ],
                source="Redesign coverage summary",
            )
        )

    for key, label in DATASET_LABELS.items():
        metadata = _as_dict(datasets.get(key))
        if metadata and metadata.get("available") is False:
            uncertainty_items.append(
                make_item(
                    f"{label} dataset was unavailable for this run: "
                    f"{metadata.get('error') or 'unknown error'}.",
                    "data_limitation",
                    [
                        f"dataset.{key}.available",
                        f"dataset.{key}.error",
                    ],
                    source=f"Redesign dataset metadata ({label})",
                )
            )
        for limitation_index, limitation in enumerate(
            metadata.get("limitations") or []
        ):
            uncertainty_items.append(
                make_item(
                    str(limitation),
                    "data_limitation",
                    [f"dataset.{key}.limitation.{limitation_index}"],
                    source=f"Redesign dataset metadata ({label})",
                )
            )

    if any(
        route.get("water_proximity_available") is False for route in routes
    ):
        uncertainty_items.append(
            make_item(
                "Water proximity results are unavailable for at least one route, so river-related metrics are incomplete.",
                "data_limitation",
                [
                    f"route.{index}.water_proximity_available"
                    for index, route in enumerate(routes)
                    if route.get("water_proximity_available") is False
                ],
                source="Route evaluation water proximity availability",
            )
        )

    for index, limitation in enumerate(result.get("limitations") or []):
        uncertainty_items.append(
            make_item(
                str(limitation),
                "data_limitation",
                [f"limitation.{index}"],
                source="Redesign engine limitations",
            )
        )

    explicit_limits = [
        (
            "Slope is based on coarse 90 m data and is not suitable for precise road engineering.",
            ["dataset.steep_slope.resolution_metres"],
        ),
        (
            "HydroRIVERS may omit smaller streams and local drainage channels.",
            ["dataset.river_proximity.limitation.0"],
        ),
        (
            "Negative NDVI change compares two observation dates and does not prove vegetation removal, deforestation or environmental damage.",
            ["dataset.negative_ndvi_change.limitation.0"],
        ),
        (
            "Generated routes are preliminary screening alternatives, not engineered road alignments, and no route is certified safe, legally compliant or environmentally approved.",
            ["limitation.0"],
        ),
    ]
    existing_statements = {
        item["statement"].strip().lower() for item in uncertainty_items
    }
    for statement, ids in explicit_limits:
        if statement.lower() not in existing_statements:
            uncertainty_items.append(
                make_item(
                    statement,
                    "data_limitation",
                    ids,
                    source="ECOSPECTIVE interpretation limits",
                )
            )

    if not uncertainty_items:
        uncertainty_items.append(
            make_item(
                "No missing-data warnings were returned, but results remain preliminary spatial screening and require field verification.",
                "data_limitation",
                ["redesign.status"],
                source="ECOSPECTIVE interpretation limits",
            )
        )

    # ---------------------------------------------------------------
    # Mitigation and further-investigation recommendations
    # ---------------------------------------------------------------
    recommendation_items: list[dict] = []
    target_route = None
    target_position = None
    if ranking_status == "winner_selected" and winner:
        for index, route in enumerate(routes):
            if (
                route.get("route_name") == winner.get("route_name")
                and route.get("role") == winner.get("route_role")
            ):
                target_route = route
                target_position = index
                break
    if target_route is None and original_route is not None:
        target_route = original_route
        target_position = route_index(original_route)
    if target_route is None and routes:
        target_route = routes[0]
        target_position = 0

    if target_route is not None:
        name = _text_value(target_route.get("route_name")) or "Candidate route"
        prefix = (
            f"route.{target_position}" if target_position is not None else None
        )
        target_ids = [prefix] if prefix else []

        tree_overlap = _number(
            target_route.get("tree_cover_overlap_percentage")
        )
        if tree_overlap is not None and tree_overlap > 0:
            recommendation_items.append(
                make_item(
                    f"Field-verify mapped tree-cover overlap ({_fmt(tree_overlap, 2)}% of valid route) along '{name}' before earthworks or clearing. Avoid sensitive patches where practicable and obtain any required ecological assessment.",
                    "deterministic_rule_interpretation",
                    [
                        f"{prefix}.tree_cover_overlap_percentage",
                        f"{prefix}.tree_cover_overlap_length_metres",
                    ],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )
        else:
            recommendation_items.append(
                make_item(
                    f"Field-verify mapped tree cover and ground conditions along '{name}'. No mapped tree-cover overlap is not confirmation that vegetation is absent.",
                    "deterministic_rule_interpretation",
                    [f"{prefix}.tree_cover_overlap_percentage"],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )

        steep_overlap = _number(
            target_route.get("steep_slope_overlap_percentage")
        )
        if steep_overlap is not None and steep_overlap > 0:
            recommendation_items.append(
                make_item(
                    f"Commission a site-specific slope-stability, drainage and erosion assessment for '{name}', which has {_fmt(steep_overlap, 2)}% steep-slope overlap. This is not a landslide prediction.",
                    "deterministic_rule_interpretation",
                    [
                        f"{prefix}.steep_slope_overlap_percentage",
                        f"{prefix}.steep_slope_overlap_length_metres",
                        "dataset.steep_slope.resolution_metres",
                    ],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )

        river_distance = _number(
            target_route.get("nearest_mapped_river_distance_metres")
        )
        river_intersections = (
            _number(target_route.get("mapped_river_intersection_count"))
            or 0.0
        )
        if river_intersections > 0 or (
            river_distance is not None and river_distance <= 50.0
        ):
            recommendation_items.append(
                make_item(
                    f"Verify mapped and unmapped streams, drainage and applicable river setback requirements for '{name}' with the competent authority. Apply erosion and silt controls during construction.",
                    "deterministic_rule_interpretation",
                    [
                        f"{prefix}.nearest_mapped_river_distance_metres",
                        f"{prefix}.mapped_river_intersection_count",
                    ],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )
        elif target_route.get("water_proximity_available") is False:
            recommendation_items.append(
                make_item(
                    f"Collect water proximity data for '{name}' and verify local drainage before design.",
                    "deterministic_rule_interpretation",
                    [f"{prefix}.water_proximity_available"],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )

        negative_ndvi = _number(
            target_route.get("negative_ndvi_change_overlap_percentage")
        )
        if negative_ndvi is not None and negative_ndvi > 0:
            recommendation_items.append(
                make_item(
                    f"Check seasonal, agricultural and land-management causes of negative NDVI change along '{name}' ({_fmt(negative_ndvi, 2)}% overlap) and verify conditions on the ground.",
                    "deterministic_rule_interpretation",
                    [
                        f"{prefix}.negative_ndvi_change_overlap_percentage",
                        f"{prefix}.mean_ndvi_change_along_route",
                    ],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )

        target_tradeoff = tradeoff_for_route(target_route)
        if target_tradeoff and target_route.get("role") != "original":
            difference = _number(
                target_tradeoff.get("length_difference_from_original_metres")
            )
            percent = _number(
                target_tradeoff.get("length_difference_from_original_percent")
            )
            if difference is not None and difference > 0:
                recommendation_items.append(
                    make_item(
                        f"Review the {_fmt(difference, 2)} m ({_fmt(percent, 2)}%) route length increase for '{name}' against access, construction and cost considerations alongside the environmental metrics.",
                        "deterministic_rule_interpretation",
                        [
                            f"{prefix}.length_metres",
                            "ranking.screening_index_interpretation",
                        ],
                        source="ECOSPECTIVE deterministic redesign rules",
                    )
                )
            elif difference is not None and difference < 0:
                recommendation_items.append(
                    make_item(
                        f"Review the {_fmt(abs(difference), 2)} m ({_fmt(abs(percent), 2)}%) shorter route length for '{name}' together with its environmental metrics before selecting it.",
                        "deterministic_rule_interpretation",
                        [
                            f"{prefix}.length_metres",
                            "ranking.screening_index_interpretation",
                        ],
                        source="ECOSPECTIVE deterministic redesign rules",
                    )
                )

        if (
            target_route.get("screening_coverage_adequate") is False
            or (result.get("warnings") or [])
            or any(
                _number(target_route.get(field)) is not None
                and _number(target_route.get(field)) < 80.0
                for field in (
                    "tree_cover_data_coverage_percentage",
                    "steep_slope_data_coverage_percentage",
                    "ndvi_change_data_coverage_percentage",
                )
            )
        ):
            recommendation_items.append(
                make_item(
                    f"Collect missing data or re-run the redesign comparison for uncovered areas before relying on '{name}' for planning decisions.",
                    "deterministic_rule_interpretation",
                    [
                        "ranking.minimum_layer_coverage_percent",
                        "ranking.maximum_layer_coverage_spread_percent",
                        f"{prefix}.screening_coverage_adequate",
                    ],
                    source="ECOSPECTIVE deterministic redesign rules",
                )
            )

    recommendation_items.append(
        make_item(
            "Collect field verification data and re-run the redesign comparison with current datasets and the saved development boundary before finalising a route.",
            "deterministic_rule_interpretation",
            ["redesign.status", "limitation.0"],
            source="ECOSPECTIVE deterministic redesign rules",
        )
    )
    recommendation_items.append(
        make_item(
            "Check route feasibility, applicable legal and regulatory requirements and environmental conditions with the competent authorities and qualified professionals.",
            "deterministic_rule_interpretation",
            ["ranking.screening_index_interpretation"],
            source="ECOSPECTIVE deterministic redesign rules",
        )
    )
    recommendation_items.append(
        make_item(
            "Treat generated corridors as preliminary screening alternatives, not engineered road alignments. No route is certified safe, legally compliant or environmentally approved.",
            "deterministic_rule_interpretation",
            ["limitation.0", "ranking.note.0"],
            source="ECOSPECTIVE deterministic redesign rules",
        )
    )

    # ---------------------------------------------------------------
    # Optional LLM interpretation
    # ---------------------------------------------------------------
    llm_config = _llm_config()
    validated_sections: dict[str, list[dict]] | None = None
    fallback_reason = None

    if evidence_catalog:
        validated_sections, fallback_reason = _call_redesign_llm(
            llm_config,
            evidence_catalog,
            evidence_by_id,
            allowed_numbers,
        )
    else:
        fallback_reason = (
            "No redesign evidence was available to interpret; deterministic "
            "fallback used."
        )

    generative_ai_used = bool(validated_sections)
    provider = llm_config.get("provider") or "openai_compatible"
    model = llm_config.get("model")

    ai_items: list[dict] = []
    if generative_ai_used and validated_sections:
        for section in REQUIRED_SECTIONS:
            for entry in validated_sections[section]:
                item = make_item(
                    entry["statement"],
                    "ai_generated_interpretation",
                    entry["evidence_ids"],
                    source=(
                        f"LLM interpretation via {provider} ({model}); "
                        "not a measurement"
                    ),
                )
                item["section"] = section
                item["section_label"] = SECTION_LABELS[section]
                ai_items.append(item)
        fallback_reason = None

    if generative_ai_used:
        provider_label = (
            "Groq" if provider == "groq" else provider.replace("_", " ")
        )
        source_label = f"{provider_label} AI interpretation ({model})"
        source_type = "llm_generated_interpretation"
        source_note = (
            "AI-generated interpretation from the redesign evidence catalog. "
            "It is not measured evidence, a probability or a confidence score."
        )
    else:
        source_label = "Deterministic evidence-based fallback"
        source_type = "deterministic_evidence_based_fallback"
        source_note = (
            "Generated by fixed ECOSPECTIVE rules from the redesign engine "
            "response. No generative AI was used for this explanation."
        )

    limitations = _unique(
        [
            (
                "This analyst interprets the route redesign engine response "
                "only. It does not calculate new measurements or change route "
                "geometries, screening indices or candidate ranking."
            ),
            (
                "AI-generated interpretation is not measured evidence, not a "
                "probability and not a validated prediction."
            ),
            (
                "Route redesign outputs are preliminary screening "
                "alternatives, not engineered road alignments, and are not "
                "certified safe, legally compliant or environmentally approved."
            ),
            (
                "Slope uses coarse 90 m data; HydroRIVERS may omit smaller "
                "streams; negative NDVI change does not prove vegetation "
                "removal."
            ),
        ]
    )

    return {
        "status": "route_redesign_analyst_generated",
        "analyst_mode": (
            "llm_assisted_evidence_grounded"
            if generative_ai_used
            else "deterministic_evidence_based_fallback"
        ),
        "generative_ai_used": generative_ai_used,
        "fallback_used": not generative_ai_used,
        "fallback_reason": None if generative_ai_used else fallback_reason,
        "explanation_source": {
            "type": source_type,
            "label": source_label,
            "provider": provider if generative_ai_used else None,
            "model": model if generative_ai_used else None,
            "note": source_note,
        },
        "ai_provider": {
            "configured": llm_config["configured"],
            "status": (
                "used"
                if generative_ai_used
                else (
                    "fallback_after_error"
                    if llm_config["configured"]
                    else "not_configured"
                )
            ),
            "provider": provider if llm_config["configured"] else None,
            "model": model if llm_config["configured"] else None,
            "api_key_env": "ECOSPECTIVE_LLM_API_KEY",
            "api_key_configured": llm_config["configured"],
            "api_key_included": False,
            "fallback_reason": None if generative_ai_used else fallback_reason,
        },
        "evidence_basis": {
            "source": "Route redesign engine response only",
            "redesign_status": result.get("status"),
            "ranking_status": ranking.get("ranking_status"),
            "winner": ranking.get("winner"),
            "route_count": len(routes),
            "ai_can_modify_geometries": False,
            "ai_can_modify_measurements": False,
            "ai_can_modify_screening_indices": False,
            "ai_can_modify_ranking": False,
            "note": (
                "The analyst is read-only. It does not modify route "
                "geometries, environmental measurements, screening indices "
                "or candidate ranking."
            ),
        },
        "evidence_catalog": evidence_catalog,
        "ranking_explanation": ranking_items,
        "candidate_tradeoffs": candidate_items,
        "route_length_tradeoffs": length_items,
        "uncertainties_and_missing_data": uncertainty_items,
        "mitigation_recommendations": recommendation_items,
        "ai_generated_interpretations": ai_items,
        "interpretation_terms": INTERPRETATION_TERMS,
        "limitations": limitations,
        "disclaimer": (
            "Preliminary environmental screening only. Not statutory "
            "environmental clearance, an engineering design, a field survey "
            "or validated environmental risk. AI-generated interpretation is "
            "not measured evidence."
        ),
    }
