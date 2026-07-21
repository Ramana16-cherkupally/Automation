import json
import logging
import time
from pathlib import Path
from typing import Any, Dict, Optional, cast

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from jwt.algorithms import RSAAlgorithm

logger = logging.getLogger(__name__)

# Stored at the project root (mounted as /app in Docker)
JWKS_CACHE_FILE = Path(__file__).parent.parent.parent.parent / "ZDeskKeys.json"

_JWKS_URL = "https://desk.zoho.in/.well-known/jwks.json"



def _load_cached_jwks() -> Optional[Dict[str, Any]]:
    if JWKS_CACHE_FILE.exists():
        try:
            data = json.loads(JWKS_CACHE_FILE.read_text())
            key_count = len(data.get("keys", []))
            kids = [k.get("kid") for k in data.get("keys", [])]
            logger.debug(f"[JWT] Loaded {key_count} key(s) from cache {JWKS_CACHE_FILE} | kids={kids}")
            return data
        except Exception as e:
            logger.warning(f"[JWT] Failed to read JWKS cache file ({JWKS_CACHE_FILE}): {e} — will refetch")
    else:
        logger.debug(f"[JWT] No JWKS cache file found at {JWKS_CACHE_FILE}")
    return None


async def _fetch_jwks(url: str) -> Optional[Dict[str, Any]]:
    """Fetch JWKS from a single URL, returning None on failure."""
    logger.debug(f"[JWT] Fetching JWKS from {url}")
    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(url, timeout=10)
            logger.debug(f"[JWT] JWKS fetch response status: {response.status_code} from {url}")
            response.raise_for_status()
            return response.json()
    except Exception as e:
        logger.warning(f"[JWT] Failed to fetch JWKS from {url}: {e}")
        return None


async def _fetch_and_cache_jwks() -> Dict[str, Any]:
    """Fetch JWKS from Zoho India and cache the result."""
    jwks = await _fetch_jwks(_JWKS_URL)
    if not jwks or not jwks.get("keys"):
        raise RuntimeError(f"Failed to fetch JWKS from {_JWKS_URL}")

    JWKS_CACHE_FILE.write_text(json.dumps(jwks, indent=2))
    kids = [k.get("kid") for k in jwks.get("keys", [])]
    logger.info(f"[JWT] Cached {len(jwks['keys'])} key(s) to {JWKS_CACHE_FILE} | kids={kids}")
    return jwks


def _find_key(jwks: Dict[str, Any], kid: str) -> Optional[Dict[str, Any]]:
    available_kids = [k.get("kid") for k in jwks.get("keys", [])]
    logger.debug(f"[JWT] Looking for kid='{kid}' in available kids={available_kids}")
    for key in jwks.get("keys", []):
        if key.get("kid") == kid:
            logger.debug(f"[JWT] Found matching key for kid='{kid}'")
            return key
    logger.debug(f"[JWT] No match for kid='{kid}' in current key set")
    return None


async def verify_zoho_jwt(token: str) -> Dict[str, Any]:
    """
    Verify a Zoho Desk JWT from the X-ZDesk-JWT header.

    Steps:
    1. Decode the header (unverified) to get the key ID (kid).
    2. Look up the matching public key in the local JWKS cache.
    3. If not found, refetch the JWKS from Zoho and update the cache.
    4. Verify the token signature using RS256 and return the decoded claims.

    Raises jwt.InvalidTokenError (or a subclass) if verification fails.
    """
    logger.debug(f"[JWT] Starting verification | token_prefix={token[:20]}...")

    # Decode header without verifying to extract kid and alg
    try:
        unverified_header = jwt.get_unverified_header(token)
    except Exception as e:
        logger.warning(f"[JWT] Failed to decode JWT header: {e}")
        raise

    kid = unverified_header.get("kid")
    alg = unverified_header.get("alg")
    logger.debug(f"[JWT] Header decoded | kid='{kid}', alg='{alg}', typ='{unverified_header.get('typ')}'")

    if not kid:
        logger.warning("[JWT] Rejected: 'kid' missing from JWT header")
        raise jwt.InvalidTokenError("Missing 'kid' in JWT header")

    # Decode unverified claims to extract iss (drives JWKS URL) and log context
    iss: Optional[str] = None
    try:
        unverified_claims = jwt.decode(token, options={"verify_signature": False})
        iss = unverified_claims.get("iss")
        exp = unverified_claims.get("exp")
        iat = unverified_claims.get("iat")
        now = int(time.time())
        logger.debug(
            f"[JWT] Unverified claims | iss='{iss}', "
            f"aud='{unverified_claims.get('aud')}', "
            f"iat={iat}, exp={exp}, now={now}, "
            f"expires_in={exp - now if exp else 'unknown'}s"
        )
    except Exception as e:
        logger.debug(f"[JWT] Could not decode unverified claims for logging: {e}")

    # Try the local cache first
    jwks = _load_cached_jwks()
    key_data = _find_key(jwks, kid) if jwks else None

    # If key not in cache, fetch fresh keys from Zoho (primary region + all fallbacks)
    if key_data is None:
        logger.debug(f"[JWT] kid='{kid}' not in cache — fetching fresh JWKS from Zoho")
        jwks = await _fetch_and_cache_jwks()
        key_data = _find_key(jwks, kid)

    if key_data is None:
        logger.warning(f"[JWT] Rejected: no public key found for kid='{kid}' even after refetch")
        raise jwt.InvalidTokenError(f"No public key found for kid='{kid}'")

    logger.debug(f"[JWT] Building RSA public key from JWK for kid='{kid}'")
    public_key = cast(RSAPublicKey, RSAAlgorithm.from_jwk(json.dumps(key_data)))

    # Verify signature and expiry; skip audience check since we don't
    # pre-configure the webhookId — the iss/aud are logged for visibility.
    try:
        claims = jwt.decode(
            token,
            public_key,
            algorithms=["RS256"],
            options={"verify_aud": False},
            leeway=60,
        )
    except jwt.ExpiredSignatureError:
        logger.warning(f"[JWT] Rejected: token has expired | kid='{kid}'")
        raise
    except jwt.InvalidSignatureError:
        logger.warning(f"[JWT] Rejected: invalid signature | kid='{kid}'")
        raise
    except jwt.InvalidTokenError as e:
        logger.warning(f"[JWT] Rejected: {type(e).__name__}: {e} | kid='{kid}'")
        raise

    logger.info(
        f"[JWT] Verification successful | iss='{claims.get('iss')}', "
        f"aud='{claims.get('aud')}', kid='{kid}'"
    )
    return claims
