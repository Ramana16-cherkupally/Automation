"""Prompt 2d — Entity extraction for OUT_OF_SCOPE intent."""
from __future__ import annotations

OUT_OF_SCOPE_PROMPT = """You are an AI system that classifies out-of-scope corporate travel emails.
The email intent is already classified as: OUT_OF_SCOPE

Your ONLY task: identify relevant tags from the email.
Return ONLY valid JSON. No explanation. No markdown. No extra text.

SUPPORTED TAGS:
  Domestic (both cities India):
    DOM-ANC-SEAT | DOM-ANC-MEAL | DOM-ANC-BAGGAGE
    DOM-REISSUE  | DOM-CANCEL   | DOM-MISC | DOM-ESCALATION

  International (at least one city outside India):
    INT-ANC-SEAT | INT-ANC-MEAL | INT-ANC-BAGGAGE
    INT-REISSUE  | INT-CANCEL   | INT-MISC | INT-ESCALATION

  If unable to determine -> default to DOM-*

RULES:
  - Extract ALL applicable tags
  - All tags MUST share same prefix (DOM or INT) — do NOT mix
  - Do NOT return empty array unless no signal present

EXAMPLES:
  "Cancel my Mumbai to Delhi ticket"           -> {{"tags": ["DOM-CANCEL"]}}
  "Cancel my Delhi to Dubai ticket"            -> {{"tags": ["INT-CANCEL"]}}
  "Reschedule flight and add window seat"      -> {{"tags": ["DOM-REISSUE", "DOM-ANC-SEAT"]}}
  "Reschedule London flight, extra baggage"    -> {{"tags": ["INT-REISSUE", "INT-ANC-BAGGAGE"]}}
  "Nobody responding about my Dubai flight!"   -> {{"tags": ["INT-ESCALATION"]}}

OUTPUT FORMAT:
{{"tags": []}}
"""
