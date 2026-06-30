"""Step 2 of the orchestration pipeline: per-intent entity extraction.

Given a validated `IntentClassification`, dispatch each intent to its
corresponding extraction prompt, parse the model response, and return one
`EntityExtractionResult` per intent.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Callable, Dict, List, Optional

from pydantic import BaseModel, Field

from app.prompts import (
    BOARDING_PASS_PROMPT,
    FLIGHT_OPTIONS_PROMPT,
    OUT_OF_SCOPE_PROMPT,
    TICKET_ISSUANCE_PROMPT,
    reference_date_today,
)
from app.services.airports import AirportCandidate, AirportResolution, resolve_city
from app.services.llm import Conversation
from app.services.logging import TraceLogger
from app.services.pipeline.intent import IntentClassification, IntentResult

logger = logging.getLogger(__name__)


_PROMPT_BUILDERS: Dict[str, Callable[[], str]] = {
    "FLIGHT_OPTIONS": lambda: FLIGHT_OPTIONS_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "TICKET_ISSUANCE": lambda: TICKET_ISSUANCE_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "BOARDING_PASS": lambda: BOARDING_PASS_PROMPT.format(),
    "OUT_OF_SCOPE": lambda: OUT_OF_SCOPE_PROMPT.format(),
}

_CONVO_NAMES = {
    "FLIGHT_OPTIONS": "flight_options",
    "TICKET_ISSUANCE": "ticket_issuance",
    "BOARDING_PASS": "boarding_pass",
    "OUT_OF_SCOPE": "out_of_scope",
}


class EntityExtractionResult(BaseModel):
    intent: str
    payload: Dict[str, Any]
    usage: Dict[str, int] = Field(default_factory=dict)


class EntityExtraction(BaseModel):
    results: List[EntityExtractionResult]

    @property
    def by_intent(self) -> Dict[str, EntityExtractionResult]:
        return {r.intent: r for r in self.results}

    @property
    def usage_total(self) -> Dict[str, int]:
        total: Dict[str, int] = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}
        for r in self.results:
            for k, v in r.usage.items():
                total[k] = total.get(k, 0) + v
        return total


async def extract_entities(
    *,
    classification: IntentClassification,
    messages: List[Dict[str, Any]],
    tl: TraceLogger,
) -> EntityExtraction:
    """Run entity extraction for every intent in the classification.

    `messages` is the same Bedrock Converse-shaped list passed to
    `classify_intent` — alternating user/assistant turns ending with the
    latest customer ``user`` turn.
    """
    results: List[EntityExtractionResult] = []
    for r in classification.results:
        if r.intent not in _PROMPT_BUILDERS:
            tl.warning(
                step="ENTITY.SKIP",
                message=f"No extractor wired for intent {r.intent}; skipping",
                data={"intent": r.intent},
            )
            continue
        results.append(await _extract_for_intent(r, messages=messages, tl=tl))
    return EntityExtraction(results=results)


async def _extract_for_intent(
    r: IntentResult, *, messages: List[Dict[str, Any]], tl: TraceLogger
) -> EntityExtractionResult:
    intent = r.intent
    system_prompt = _PROMPT_BUILDERS[intent]()
    convo_name = _CONVO_NAMES[intent]

    intent_messages = _project_assistant_for_intent(messages, intent)

    tl.info(
        step=f"ENTITY.{intent}.START",
        message=f"Starting entity extraction for {intent}",
        data={"intent": intent, "tags": r.tags, "message_count": len(intent_messages)},
    )

    convo = Conversation(name=f"entity.{convo_name}", system=system_prompt, tl=tl)
    raw = await convo.send_with_history(intent_messages)
    payload = _parse_json_object(raw, tl=tl, intent=intent)
    # Defensive: if the model regressed and produced our storage wrapper as
    # its response, drill past it to recover the flat schema. With the
    # per-intent assistant projection this path should be unreachable, but
    # it's cheap insurance against future prompt/model regressions that
    # would otherwise escalate every result to FLIGHT_OPTIONS_UNKNOWN triage.
    payload = _unwrap_intent_payload(payload, intent)
    if not isinstance(payload, dict):
        tl.error(
            step=f"ENTITY.{intent}.PARSE",
            message="Extractor returned a non-object payload after unwrap",
            data={"intent": intent, "type": type(payload).__name__},
        )
        raise ValueError(f"{intent} extraction produced non-object payload")

    if intent == "FLIGHT_OPTIONS":
        _resolve_flight_option_iatas(payload, tl=tl)

    tl.info(
        step=f"ENTITY.{intent}.DONE",
        message=f"Entity extraction complete for {intent}",
        data={"intent": intent, "payload": payload, "usage": convo.usage_total},
    )

    return EntityExtractionResult(
        intent=intent,
        payload=payload,
        usage=convo.usage_total,
    )


def _resolve_flight_option_iatas(payload: Dict[str, Any], *, tl: TraceLogger) -> None:
    """Fill fromCity/toCity/isInternational/iataConfidence from city names.

    Mutates `payload` in place. The resolver always returns a single IATA for
    matched cities — for multi-airport cities (e.g. "Hyderabad" → HYD) the
    heuristic pick lives inside `resolve_city`. When a city matches no
    airport, the response is marked FAILED so an agent reviews it; no
    message is sent to the traveler.
    """
    payloads = payload.get("payloads") or []
    if not isinstance(payloads, list):
        return

    resolver_failures: List[Dict[str, Any]] = []

    for p in payloads:
        if not isinstance(p, dict):
            continue
        idx = p.get("payloadIndex")
        # Default to India when the LLM didn't extract an explicit country —
        # the agency is India-focused for now, so resolver should not silently
        # match same-named airports abroad (e.g. Hyderabad, PK).
        from_res = resolve_city(p.get("fromCityName"), country_hint=p.get("fromCountry") or "IN")
        to_res = resolve_city(p.get("toCityName"), country_hint=p.get("toCountry") or "IN")

        p["fromCity"] = from_res.iata
        p["toCity"] = to_res.iata
        if from_res.country and to_res.country:
            p["isInternational"] = from_res.country != to_res.country
        p["iataConfidence"] = (
            "high" if from_res.confidence == "high" and to_res.confidence == "high" else "low"
        )

        unresolved_fields: List[str] = []
        notes: List[str] = []
        for endpoint, res in (("fromCity", from_res), ("toCity", to_res)):
            if res.confidence == "unknown":
                unresolved_fields.append(endpoint)
                notes.append(f"{endpoint}={res.city!r} could not be resolved to any airport")
            elif res.confidence == "ambiguous":
                tl.info(
                    step="ENTITY.FLIGHT_OPTIONS.IATA_HEURISTIC_PICK",
                    message="Multiple airports matched; resolver picked one via heuristic",
                    data={
                        "payloadIndex": idx,
                        "endpoint": endpoint,
                        "city": res.city,
                        "picked": res.iata,
                        "alternates": [c.iata for c in res.candidates if c.iata != res.iata],
                    },
                )

        if unresolved_fields:
            resolver_failures.append(
                {
                    "payloadIndex": idx,
                    "fields": unresolved_fields,
                    "notes": notes,
                    "fromCityName": p.get("fromCityName"),
                    "toCityName": p.get("toCityName"),
                }
            )

    if not resolver_failures:
        return

    tl.info(
        step="ENTITY.FLIGHT_OPTIONS.IATA_UNRESOLVED",
        message=f"IATA resolution failed for {len(resolver_failures)} payload(s)",
        data={
            "failures": [
                {
                    "payloadIndex": f["payloadIndex"],
                    "fields": f["fields"],
                    "notes": f["notes"],
                }
                for f in resolver_failures
            ]
        },
    )

    existing_missing = payload.get("missingFields") or []
    if not isinstance(existing_missing, list):
        existing_missing = []
    by_index: Dict[Any, Dict[str, Any]] = {
        m.get("payloadIndex"): m for m in existing_missing if isinstance(m, dict)
    }
    for f in resolver_failures:
        entry = by_index.setdefault(f["payloadIndex"], {"payloadIndex": f["payloadIndex"], "fields": []})
        for field_name in f["fields"]:
            if field_name not in entry["fields"]:
                entry["fields"].append(field_name)
    payload["missingFields"] = list(by_index.values())

    payload["result"] = "FAILED"
    payload["message"] = (
        f"Missing required entities in {len(payload['missingFields'])} payload(s). "
        "Cannot call Flight Search API."
    )
    payload["agentNotes"] = _build_resolver_agent_notes(resolver_failures)
    # Escalate to agent directly, so no userMessage is sent
    # payload["userMessage"] is intentionally left unset


def _build_resolver_agent_notes(failures: List[Dict[str, Any]]) -> str:
    """Compose a structured agent-facing note for unresolved/ambiguous cities."""
    lines: List[str] = []
    for f in failures:
        lines.append(f"Payload {f['payloadIndex']}: fields={f['fields']}")
        for note in f["notes"]:
            lines.append(f"  - {note}")
        lines.append(
            f"  raw: fromCityName={f.get('fromCityName')!r}, toCityName={f.get('toCityName')!r}"
        )
    lines.append("Suggested action: confirm city/airport with traveler or pick from candidates.")
    return "\n".join(lines)



def _project_assistant_for_intent(
    messages: List[Dict[str, Any]], intent: str
) -> List[Dict[str, Any]]:
    """Rewrite each assistant turn to expose only the prior extraction payload
    for ``intent``, in the same shape the extractor is expected to output.

    Why: assistant turns persisted by the conversation cache carry our storage
    wrapper ``{"classification": {...}, "extraction": {"entities": {INTENT: payload}}}``.
    The extractor LLM, asked to output a payload following its system-prompt
    schema, sees that wrapper in history and imitates it — producing a nested
    ``{classification, extraction}`` object as its "payload" instead of the
    flat schema the prompt asks for. Projecting the assistant turn down to
    just the relevant intent's prior payload eliminates that imitation: the
    model now sees an in-context example matching the expected output shape.

    Falls through for:
    - assistant turns that aren't valid JSON (e.g. Zoho-fallback HTML),
    - turns whose JSON doesn't contain this intent (left as a short
      placeholder so the alternation stays clean).
    """
    out: List[Dict[str, Any]] = []
    for m in messages:
        if m.get("role") != "assistant":
            out.append(m)
            continue
        text = "".join(
            block.get("text", "")
            for block in (m.get("content") or [])
            if isinstance(block, dict) and "text" in block
        )
        if not text.strip():
            out.append(m)
            continue
        try:
            data = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            out.append(m)
            continue

        entities = _entities_from_agent_content(data)
        if entities is None or intent not in entities:
            out.append({
                "role": "assistant",
                "content": [{"text": f"(no prior {intent} extraction in this turn)"}],
            })
            continue

        payload = _unwrap_intent_payload(entities[intent], intent)
        payload = _scrub_system_filled_for_history(payload, intent)
        out.append({
            "role": "assistant",
            "content": [{"text": json.dumps(payload, ensure_ascii=False)}],
        })
    return out


# Fields the FLIGHT_OPTIONS prompt declares SYSTEM-FILLED — populated by the
# resolver after extraction. They must appear as null in assistant history so
# the LLM doesn't see them as resolvable state on a follow-up turn and then
# flag them in missingFields when it can't reproduce the values itself.
_FLIGHT_OPTIONS_SYSTEM_FILLED_FIELDS = (
    "fromCity",
    "toCity",
    "isInternational",
    "iataConfidence",
)


def _scrub_system_filled_for_history(payload: Any, intent: str) -> Any:
    if intent != "FLIGHT_OPTIONS" or not isinstance(payload, dict):
        return payload
    entries = payload.get("payloads")
    if not isinstance(entries, list):
        return payload
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        for field in _FLIGHT_OPTIONS_SYSTEM_FILLED_FIELDS:
            if field in entry:
                entry[field] = None
    return payload


def _entities_from_agent_content(data: Any) -> Optional[Dict[str, Any]]:
    """Extract the ``entities`` map from an agent-turn JSON blob. Accepts both
    the persisted shape (``{"classification": ..., "extraction": {"entities": ...}}``)
    and the user's example shape (``{"intents": ..., "entities": ...}``)."""
    if not isinstance(data, dict):
        return None
    extraction = data.get("extraction")
    if isinstance(extraction, dict):
        entities = extraction.get("entities")
        if isinstance(entities, dict):
            return entities
    entities = data.get("entities")
    if isinstance(entities, dict):
        return entities
    return None


def _unwrap_intent_payload(payload: Any, intent: str, _depth: int = 0) -> Any:
    """Defensively unwrap a payload that may itself be our storage wrapper.

    Before the assistant-turn projection landed, the extractor LLM imitated
    our ``{"classification": ..., "extraction": ...}`` wrapper as its
    response, producing intent payloads that nested another wrapper inside.
    Items written during that window remain in DynamoDB until their TTL
    expires; this helper drills past those nested wrappers to recover the
    flat intent payload the next extractor call should see in context.
    """
    if _depth >= 8 or not isinstance(payload, dict):
        return payload
    if "classification" in payload and "extraction" in payload:
        inner = _entities_from_agent_content(payload)
        if inner is not None and intent in inner:
            return _unwrap_intent_payload(inner[intent], intent, _depth + 1)
    return payload


_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _parse_json_object(text: str, *, tl: TraceLogger, intent: str) -> Dict[str, Any]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = _FENCE_RE.sub("", cleaned).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end == -1 or end <= start:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
        try:
            return json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
