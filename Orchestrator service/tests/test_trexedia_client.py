"""Tests for the Trexedia client's no-flights vs. genuine-failure distinction.

Trexedia returns ``status: "Failed"`` even when the search ran fine but the
sector simply has no flights — it still echoes the requested sector(s) with an
empty ``flightResBean``. ``search_flights`` must treat that as a valid empty
result (return it, so the renderer shows the normal "No flights available"
table) and only raise on genuine failures with no sector structure.
"""
from __future__ import annotations

from typing import Any, Dict
from unittest.mock import patch

import pytest

from app.services.logging import TraceLogger
from app.services.trexedia import client
from app.services.trexedia.client import search_flights


def _payload() -> Dict[str, Any]:
    return {
        "tripType": "oneWay",
        "fromCity": "AGR",
        "toCity": "BOM",
        "depDate": "2026-06-27",
        "noOfAdults": 1,
    }


def _no_flights_response() -> Dict[str, Any]:
    """The real Trexedia "no flights on this sector" shape (see no-options.json)."""
    return {
        "status": "Failed",
        "searchResults": [
            {
                "fromCity": "AGR",
                "toCity": "BOM",
                "departureDate": "2026-06-27",
                "sectorIndex": 0,
                "airlineMap": {},
                "flightResBean": [],
            }
        ],
        "currencyCode": "INR",
    }


def _partial_roundtrip_response() -> Dict[str, Any]:
    """Round trip where only the outbound sector has flights and the return is
    empty — Trexedia still flags the whole search ``status: "Failed"`` (trace
    c1f3f3f4). The outbound options must not be discarded."""
    return {
        "status": "Failed",
        "searchResults": [
            {
                "fromCity": "AGR",
                "toCity": "BOM",
                "departureDate": "2026-06-28",
                "sectorIndex": 0,
                "airlineMap": {"6E": "IndiGo"},
                "flightResBean": [{"segment": "AGR_BOM"}],
            },
            {
                "fromCity": "BOM",
                "toCity": "AGR",
                "departureDate": "2026-07-03",
                "sectorIndex": 1,
                "airlineMap": {},
                "flightResBean": [],
            },
        ],
        "currencyCode": "INR",
    }


class _FakeResponse:
    def __init__(self, data: Dict[str, Any]):
        self._data = data
        self.is_error = False
        self.status_code = 200
        self.text = ""

    def json(self) -> Dict[str, Any]:
        return self._data


class _FakeClient:
    def __init__(self, data: Dict[str, Any]):
        self._data = data

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, *args, **kwargs):
        return _FakeResponse(self._data)


def _patch_http(data: Dict[str, Any]):
    return patch.object(
        client.httpx, "AsyncClient", lambda *a, **k: _FakeClient(data)
    )


async def test_search_flights_returns_empty_result_instead_of_raising():
    tl = TraceLogger()
    with patch.object(client.settings, "trexedia_api_key", "k"), _patch_http(
        _no_flights_response()
    ):
        data = await search_flights(payload=_payload(), tl=tl)
    assert data["status"] == "Failed"
    assert data["searchResults"][0]["flightResBean"] == []


async def test_search_flights_returns_partial_roundtrip_instead_of_raising():
    # Regression for trace c1f3f3f4: status "Failed" because the return sector is
    # empty, but the outbound sector has flights — must be returned, not raised.
    tl = TraceLogger()
    with patch.object(client.settings, "trexedia_api_key", "k"), _patch_http(
        _partial_roundtrip_response()
    ):
        data = await search_flights(payload=_payload(), tl=tl)
    assert data["status"] == "Failed"
    assert len(data["searchResults"]) == 2
    assert data["searchResults"][0]["flightResBean"]
    assert data["searchResults"][1]["flightResBean"] == []


async def test_search_flights_raises_on_genuine_failure():
    tl = TraceLogger()
    with patch.object(client.settings, "trexedia_api_key", "k"), _patch_http(
        {"status": "Failed", "message": "Auth error"}
    ):
        with pytest.raises(RuntimeError, match="invalid response"):
            await search_flights(payload=_payload(), tl=tl)


async def test_search_flights_raises_on_empty_search_results():
    # A 200 body with an empty searchResults list is a genuine failure, not a
    # "no flights on this sector" answer (Trexedia echoes the sector even when
    # empty), so it must raise.
    tl = TraceLogger()
    with patch.object(client.settings, "trexedia_api_key", "k"), _patch_http( 
        {"status": "Failed", "searchResults": []}
    ):
        with pytest.raises(RuntimeError, match="invalid response"):
            await search_flights(payload=_payload(), tl=tl)
