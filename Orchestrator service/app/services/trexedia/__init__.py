"""Trexedia outbound flight-search integration.

Public API:
    search_flights              — POST /rest/obt/external/flight/search
    render_flight_options_html  — build the agent-internal-comment HTML body
"""
from app.services.trexedia.client import search_flights
from app.services.trexedia.renderer import render_flight_options_html

__all__ = ["search_flights", "render_flight_options_html"]
