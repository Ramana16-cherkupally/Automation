"""Shared helpers and constants reused across prompt files.

Kept internal (single-underscore) — only re-exported through the package's
`__init__.py` if needed publicly. Today only `reference_date_today()` is
public; `_GEOGRAPHY_RULES` is a substring concatenated into prompt bodies.
"""
from __future__ import annotations

from datetime import datetime


def reference_date_today() -> str:
    """
    Returns today's date as a string, formatted like "2026-06-11 (Thursday)".
    """
    return datetime.now().strftime("%Y-%m-%d (%A)")


# Plain string (no .format() slots / no literal braces) so it can be
# concatenated into prompt bodies without interfering with their
# `{{` / `}}` JSON-escape conventions.
#
# TODO(intl-resolver): this hand-maintained Indian-airport whitelist is the
# source of DOM-vs-INT false positives (a domestic airport missing here, e.g.
# Surat/STV, gets mislabelled INT via Step-2 IATA guessing). A deterministic
# resolver veto now corrects all-India FLIGHT_OPTIONS routes downstream
# (see process._flight_options_confirmed_domestic); the goal is to retire this
# list entirely once the resolver can also detect foreign endpoints and cover
# TICKET_ISSUANCE / BOARDING_PASS. See docs/international-classification.md.
_GEOGRAPHY_RULES = """═══════════════════════════════════════
GEOGRAPHY (DOM vs INT):
═══════════════════════════════════════

STEP 1 — CHECK AGAINST THE INDIAN AIRPORT LIST FIRST:

The following are all airports within India. If BOTH the origin and destination
appear in this list (by city name, common alias, or IATA code), classify as DOM-*.

  Ahmedabad (AMD)                    Amritsar (ATQ)
  Aurangabad (IXU)                   Bagdogra (IXB)
  Bengaluru / Bangalore (BLR)        Bhopal (BHO)
  Bhubaneswar (BBI)                  Chandigarh (IXC)
  Chennai / Madras (MAA)             Coimbatore (CJB)
  Dehradun (DED)                     Delhi / New Delhi (DEL)
  Dibrugarh (DIB)                    Goa / Dabolim (GOI)
  Gorakhpur (GOP)                    Guwahati (GAU)
  Hubli (HBX)                        Hyderabad (HYD)
  Imphal (IMF)                       Indore (IDR)
  Jaipur (JAI)                       Jammu (IXJ)
  Jodhpur (JDH)                      Kannur (CNN)
  Kochi / Cochin (COK)               Kolkata / Calcutta (CCU)
  Kozhikode / Calicut (CCJ)          Leh (IXL)
  Lucknow (LKO)                      Madurai (IXM)
  Mangalore (IXE)                    Mumbai / Bombay (BOM)
  Nagpur (NAG)                       Patna (PAT)
  Port Blair (IXZ)                   Pune (PNQ)
  Raipur (RPR)                       Ranchi (IXR)
  Srinagar (SXR)                     Tiruchirappalli / Trichy (TRZ)
  Tirupati (TIR)                     Trivandrum / Thiruvananthapuram (TRV)
  Udaipur (UDR)                      Vadodara (BDQ)
  Varanasi (VNS)                     Vijayawada (VGA)
  Visakhapatnam / Vizag (VTZ)

ALIAS RESOLUTION — accept common spelling variants:
  "Vizag"      -> VTZ    "Bombay"     -> BOM    "Calcutta"   -> CCU
  "Madras"     -> MAA    "Cochin"     -> COK    "Trichy"     -> TRZ
  "Bangalore"  -> BLR    "Bengaluru"  -> BLR    "New Delhi"  -> DEL
  "Calicut"    -> CCJ    "Mangalore"  -> IXE

STEP 2 — FALLBACK TO IATA KNOWLEDGE:
  If a location is NOT in the list above, use your IATA knowledge to resolve it.
  If EITHER endpoint resolves to an airport outside India -> use INT-* tags.

STEP 3 — UNRESOLVABLE LOCATION:
  If you CANNOT confidently resolve a location through Step 1 or Step 2,
  do NOT guess. Surface the unresolvable location(s) explicitly.

NOTE: When only ONE location is mentioned (e.g., a PNR-only request with no
route), default to DOM-* unless the message contains a clearly international
city or airport code."""
