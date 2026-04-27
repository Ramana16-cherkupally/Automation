import json
import logging
from typing import Any, Dict

logger = logging.getLogger(__name__)


async def process_message(body: str) -> None:
    """Process a single inbox-queue message.

    The orchestrator owns the main AI workflow / multi-step pipeline that runs
    on each validated message forwarded by the resolver service.

    Raises on failure so the caller (Lambda handler / local poller) can leave
    the message on the queue or report a partial batch failure.
    """
    payload: Dict[str, Any] = json.loads(body)
    logger.info(
        "Inbox message received:\n%s",
        json.dumps(payload, indent=2, ensure_ascii=False),
    )
    # TODO: pipeline steps go here
