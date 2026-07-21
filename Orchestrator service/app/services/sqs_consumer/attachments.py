"""Live-path attachment enrichment for the inbox pipeline.

Runs once near the top of ``process_message`` (before ``persist_user_turn``):
fetches + OCRs the current thread's attachments and folds the resulting text
into ``message.content``. Because every downstream consumer reads
``message.content`` — the DDB user-turn write, the classifier/extractor context,
and entity carry-forward — enriching it here makes attachment text flow through
the whole pipeline with no other call-site changes.

Quoted-tail order matters: ``persist_user_turn`` and ``envelope_message`` both
run ``extract_latest_reply`` on the content, which drops everything after a
quoted ``On … wrote:`` tail. So we strip the body to its new-reply portion FIRST,
then append the attachment blocks — a later idempotent ``extract_latest_reply``
finds no quote header in the appended text and leaves it intact.
"""
from __future__ import annotations

from typing import Any, Dict

from app.config import settings
from app.services.attachments import thread_attachment_text
from app.services.logging import TraceLogger
from app.services.sqs_consumer._utils import as_dict, as_str
from app.services.zoho import extract_latest_reply


async def enrich_with_attachments(envelope: Dict[str, Any], tl: TraceLogger) -> None:
    """Best-effort: append the current thread's attachment text to message.content.

    No-op when the feature is disabled, the thread id is unknown, the webhook
    signalled no attachments, or nothing extracted. Mutates ``envelope`` in place.
    """
    if not settings.attachments_enabled:
        return

    payload = as_dict(envelope.get("payload")) or envelope
    ticket_id = as_str(envelope.get("ticket_id")) or as_str(payload.get("ticket_id"))
    thread = as_dict(payload.get("thread"))
    thread_id = as_str(thread.get("thread_id"))
    if not (ticket_id and thread_id):
        return

    # Skip the API call only when the webhook explicitly reports BOTH no file
    # attachments AND no inline body images. A missing has_attach hint (None) is
    # ambiguous, so we still try. Inline images always set has_attach false but
    # carry has_inline true — they are not Zoho attachments (see
    # zoho.attachments.inline_images_from_thread_detail).
    if thread.get("has_attach") is False and not thread.get("has_inline"):
        return

    try:
        blocks = await thread_attachment_text(ticket_id, thread_id, tl)
    except Exception as e:  # noqa: BLE001 — never block the pipeline on attachments
        tl.warning(
            step="ATTACHMENT.ENRICH_FAILED",
            message="Attachment enrichment failed; continuing with text only",
            data={"ticket_id": ticket_id, "thread_id": thread_id, "error": f"{type(e).__name__}: {e}"},
        )
        return
    if not blocks:
        return

    message = as_dict(payload.get("message"))
    raw_body = as_str(message.get("content"))
    clean = extract_latest_reply(raw_body) if raw_body else ""
    message["content"] = f"{clean}\n\n{blocks}".strip() if clean else blocks
    payload["message"] = message
