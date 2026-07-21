# DOM vs INT classification

How the orchestrator decides whether a request is domestic or international, why
the current design is a hybrid, and what is still TODO.

## The bug that motivated this

Trace `71424337` — a **Hyderabad → Surat** round trip (both in India) — was
handed over as INTERNATIONAL. Root cause: the LLM intent tagger decides DOM/INT
from a hand-maintained Indian-airport whitelist in
[`app/prompts/_shared.py`](../app/prompts/_shared.py). Hyderabad (HYD) is in that
list, but **Surat (STV) is not**, so the model fell through to its own IATA
knowledge (Step 2 of the geography rules), mis-resolved Surat to a non-Indian
airport, and emitted `INT-OPTIONS` / `INT-FLIGHT-FARE`. The
`IntentClassification.is_international` property then short-circuited the whole
ticket to agent handover.

The whitelist will never be complete, so "add Surat to the list" only defers the
next occurrence (Rajkot, Jamnagar, …).

## Current design (hybrid)

DOM/INT is decided in two places, by the component competent for each half:

| Signal | Decided by | Reliability |
| --- | --- | --- |
| `INT-*` tag | LLM tagger + prompt whitelist | Fragile — whitelist is incomplete |
| `isInternational` per FLIGHT_OPTIONS leg | `resolve_city` → `airportsdata` country lookup | Deterministic, worldwide dataset |

The resolver-stamped flag lives on each FLIGHT_OPTIONS payload
([`entity_extractor._resolve_flight_option_iatas`](../app/services/pipeline/entity_extractor.py)).
Entity extraction now runs **before** the INTERNATIONAL gate so that flag is
available, and
[`process._flight_options_confirmed_domestic`](../app/services/sqs_consumer/process.py)
**vetoes** a false-positive `INT-*` tag when:

- the `INT-*` tag rides *only* on FLIGHT_OPTIONS, and
- every FLIGHT_OPTIONS leg resolved to `isInternational is False` (both
  endpoints confidently inside India).

For the Surat trace both legs resolve to `IN`, so the veto fires and the request
is processed as domestic.

### Why a veto and not a full replacement

`resolve_city` is **India-hinted** (`country_hint="IN"`): for a foreign city it
returns `confidence="unknown"` rather than the foreign country, deliberately, so
a domestic city that shares a name with a foreign airport (e.g. "Hyderabad, PK")
is never silently matched abroad. Consequence: the resolver can reliably
**confirm** a route is domestic, but it cannot independently **detect** that a
route is international. So genuine INT detection still relies on the LLM tag, and
the veto only ever downgrades INT → DOM, never the reverse.

## TODO(intl-resolver)

Goal: make DOM/INT fully deterministic and retire the prompt whitelist.

1. **Foreign-endpoint detection.** Give the resolver a way to report a confident
   foreign country (e.g. a second, un-hinted pass when the India-hinted pass
   returns `unknown`, guarded against the same-name-abroad ambiguity). Then INT
   can be derived from the route instead of the LLM tag.
2. **Cover the other intents.** TICKET_ISSUANCE and BOARDING_PASS are not
   resolver-checked today, so their `INT-*` tags are still trusted verbatim.
   Either resolve their routes too, or — for genuinely route-less requests
   (PNR-only seat/meal/boarding-pass) — keep the deterministic **"no resolvable
   route → DOM"** default (this is "Option 1"; "Option 2" would run a
   lightweight endpoint extraction for them).
3. **Retire the whitelist.** Once 1 + 2 land, drop `_GEOGRAPHY_RULES` from the
   prompts and have the tagger emit bare semantic tags (`OPTIONS`, `REISSUE`,
   `ANC-SEAT`, …) with the `DOM-`/`INT-` prefix stamped in code.
4. **Avoid wasted extraction.** Extraction now runs even for genuinely
   international FLIGHT_OPTIONS (which then hand over anyway). Cheap, but once
   detection is deterministic the gate can move back ahead of extraction.
