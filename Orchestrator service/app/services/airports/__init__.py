"""City-name → IATA resolver backed by the `airportsdata` package."""
from app.services.airports.resolver import (
    AirportCandidate,
    AirportResolution,
    resolve_city,
)

__all__ = ["AirportCandidate", "AirportResolution", "resolve_city"]
