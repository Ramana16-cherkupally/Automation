"""Zoho Desk client.

Public API:
    associate_tag         — attach one or more tags to a ticket.
    add_internal_comment  — post an agent-only (non-public) comment on a ticket.

Token management lives in `auth.py` and is shared across all operations through
a module-level cache, so callers never need to handle OAuth themselves.
"""
from app.services.zoho.comments import add_internal_comment
from app.services.zoho.tags import associate_tag

__all__ = ["associate_tag", "add_internal_comment"]
