"""Live-Bedrock prompt-eval harness for the intent + flight-options prompts.

Each scenario in ``tests/scenarios/flight_options_eval.yaml`` is fed through the
REAL pipeline prompts and asserted on the structured output:

  - intent label(s)            -> classify_intent  (INTENT_PROMPT)
  - extracted FLIGHT_OPTIONS    -> extract_entities (FLIGHT_OPTIONS_PROMPT)

This suite makes live Bedrock Converse calls, so it is gated behind the ``llm``
marker and the ``RUN_LLM_EVALS`` env flag (see conftest.py) — a normal
``pytest`` run skips it. It never touches Zoho/SES/Trexedia; only Bedrock
inference and the local airport resolver are exercised.

Run it:

    pip install -r tests/requirements-test.txt
    RUN_LLM_EVALS=1 python -m pytest -m llm -v        # all scenarios
    RUN_LLM_EVALS=1 python -m pytest -m llm -k relative-dates -v   # one case

Add a scenario by appending a record to the YAML — no code change required.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, List

import pytest
import yaml

from app.services.logging import TraceLogger
from app.services.pipeline import entity_extractor
from app.services.pipeline.entity_extractor import extract_entities
from app.services.pipeline.intent.classifier import classify_intent
from app.services.pipeline.intent.models import IntentClassification, IntentResult

_SCENARIOS_PATH = Path(__file__).parent / "scenarios" / "flight_options_eval.yaml"


def load_scenarios() -> List[Dict[str, Any]]:
    """Read the scenario corpus. Returns [] if the file is missing/empty so the
    collection step never errors when the suite is skipped."""
    if not _SCENARIOS_PATH.exists():
        return []
    with _SCENARIOS_PATH.open(encoding="utf-8") as fh:
        data = yaml.safe_load(fh) or []
    return [s for s in data if isinstance(s, dict) and s.get("id")]


def _scenario_params() -> List[Any]:
    """Wrap each scenario in a pytest.param so per-scenario annotations apply.

    A scenario may carry an ``xfail`` key (a string reason). It marks the case
    as expected-to-fail with ``strict=False`` so a non-deterministic model flake
    neither fails the suite (xfail) nor errors when the model happens to get it
    right (xpass) — the case keeps running and stays visible instead of being
    deleted or commented out."""
    params: List[Any] = []
    for scenario in load_scenarios():
        marks = []
        reason = scenario.get("xfail")
        if reason:
            marks.append(pytest.mark.xfail(reason=str(reason), strict=False))
        params.append(pytest.param(scenario, id=scenario["id"], marks=marks))
    return params


def _build_messages(scenario: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Turn a scenario's optional `history` + `email` into a Bedrock
    Converse-shaped message list ending with the latest customer `user` turn."""
    messages: List[Dict[str, Any]] = []
    for turn in scenario.get("history") or []:
        messages.append(
            {"role": turn["role"], "content": [{"text": turn["text"]}]}
        )
    messages.append({"role": "user", "content": [{"text": scenario["email"]}]})
    return messages


def _assert_subset(actual: Any, expected: Any, path: str = "") -> None:
    """Assert that `expected` is a structural subset of `actual`.

    - dict: every key in `expected` must exist in `actual` and match recursively.
      Keys absent from `expected` are ignored (so a scenario asserts only the
      fields it cares about).
    - list: index-aligned; `actual` must be at least as long as `expected`.
    - scalar: exact equality.
    """
    if isinstance(expected, dict):
        assert isinstance(actual, dict), f"{path or '<root>'}: expected object, got {type(actual).__name__}"
        for key, exp_val in expected.items():
            child = f"{path}.{key}" if path else key
            assert key in actual, f"{child}: missing from extracted payload"
            _assert_subset(actual[key], exp_val, child)
    elif isinstance(expected, list):
        assert isinstance(actual, list), f"{path or '<root>'}: expected list, got {type(actual).__name__}"
        assert len(actual) >= len(expected), (
            f"{path or '<root>'}: expected at least {len(expected)} item(s), got {len(actual)}"
        )
        for i, exp_item in enumerate(expected):
            _assert_subset(actual[i], exp_item, f"{path}[{i}]")
    else:
        assert actual == expected, f"{path or '<root>'}: expected {expected!r}, got {actual!r}"


@pytest.mark.llm
@pytest.mark.parametrize("scenario", _scenario_params())
async def test_prompt_scenario(scenario: Dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    # Pin the extractor's notion of "today" to the scenario's reference date so
    # relative phrases ("next Monday", "+2 days") resolve deterministically.
    ref = scenario.get("reference_date")
    if ref:
        monkeypatch.setattr(entity_extractor, "reference_date_today", lambda: ref)

    messages = _build_messages(scenario)
    tl = TraceLogger(environment="local")

    # ── Intent ───────────────────────────────────────────────────────────────
    classification = await classify_intent(messages=messages, tl=tl)
    actual_intents = sorted(r.intent for r in classification.results)
    expected_intents = sorted(scenario["expect_intents"])
    assert actual_intents == expected_intents, (
        f"intent mismatch: expected {expected_intents}, got {actual_intents} "
        f"(raw: {classification.raw_response!r})"
    )

    # ── Extraction (only when the scenario asserts FLIGHT_OPTIONS fields) ─────
    expect = scenario.get("expect")
    if not expect:
        return

    # Decouple the extraction assertion from the classifier: drive extraction
    # from a synthetic FLIGHT_OPTIONS classification so a classifier miss does
    # not also fail the extraction case (and vice versa).
    synthetic = IntentClassification(
        results=[IntentResult(intent="FLIGHT_OPTIONS")],
        raw_response="",
        usage={},
    )
    extraction = await extract_entities(classification=synthetic, messages=messages, tl=tl)
    result = extraction.by_intent.get("FLIGHT_OPTIONS")
    assert result is not None, "no FLIGHT_OPTIONS extraction returned"

    try:
        _assert_subset(result.payload, expect)
    except AssertionError as exc:
        dump = json.dumps(result.payload, indent=2, default=str, ensure_ascii=False)
        exp = json.dumps(expect, indent=2, default=str, ensure_ascii=False)
        raise AssertionError(
            f"{exc}\n\n--- EXPECTED (subset) ---\n{exp}\n\n--- ACTUAL ---\n{dump}"
        ) from exc
