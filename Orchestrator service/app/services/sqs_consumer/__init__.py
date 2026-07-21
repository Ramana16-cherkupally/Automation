"""SQS message processor for the orchestrator inbox queue.

Re-exports the single public entry point used by ``app/poller.py`` (the
long-poll loop). The actual pipeline is split across modules under this
package; see each module's docstring for scope.

Modules:
    process         — top-level ``process_message`` entry point.
    context         — builds the Bedrock Converse ``messages`` array.
    persistence     — DynamoDB conversation-cache writes + TTL refresh.
    flight_options  — FLIGHT_OPTIONS post-extraction (search/render/reply).
    triage          — failure comments, agent triage emails, tag association.
    reply_cc        — CC-list composition for outbound customer replies.
    _utils          — small typing-coercion helpers.
"""
from app.services.sqs_consumer.process import process_message

__all__ = ["process_message"]
