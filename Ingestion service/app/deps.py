import logging
from typing import Any, Dict

import jwt
from fastapi import HTTPException, Request, status

from app.services.jwt_verifier import verify_zoho_jwt

logger = logging.getLogger(__name__)


async def require_zoho_jwt(request: Request) -> Dict[str, Any]:
    """
    FastAPI dependency that authenticates incoming Zoho Desk webhook requests.

    Extracts the X-ZDesk-JWT header, verifies the JWT signature against Zoho's
    public keys, and returns the verified claims.  Raises HTTP 401 on any failure.
    """
    client_ip = request.headers.get("cf-connecting-ip") or (
        request.client.host if request.client else "unknown"
    )
    logger.info(
        f"[AUTH] Incoming webhook | ip={client_ip}, "
        f"user-agent={request.headers.get('user-agent')}"
    )

    token = request.headers.get("x-zdesk-jwt")
    if not token:
        logger.warning(f"[AUTH] Rejected: X-ZDesk-JWT header missing | ip={client_ip}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-ZDesk-JWT header",
        )

    logger.debug(f"[AUTH] X-ZDesk-JWT present | token_prefix={token[:20]}...")
    try:
        claims = await verify_zoho_jwt(token)
    except jwt.InvalidTokenError as e:
        logger.warning(
            f"[AUTH] Rejected: JWT verification failed | ip={client_ip} | "
            f"error={type(e).__name__}: {e}"
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired JWT",
        )

    logger.info(f"[AUTH] Request authenticated | ip={client_ip}")
    return claims
