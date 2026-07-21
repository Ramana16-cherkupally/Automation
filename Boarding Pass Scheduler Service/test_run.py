"""
One-shot test runner — patches SQS so the scheduler runs without LocalStack.
Prints each ticket the scheduler would enqueue.
"""
import sys
import json
from unittest.mock import patch, MagicMock

queued = []

def mock_send(message: dict):
    queued.append(message)
    print(f"  [SQS MOCK] → {json.dumps(message)}")

with patch("app.queue.sqs.sqs", MagicMock()), \
     patch("app.queue.sqs.send_to_low_queue", side_effect=mock_send):

    from app.scheduler.service import run_scheduler
    run_scheduler()

print()
print(f"Total tickets queued: {len(queued)}")
for i, m in enumerate(queued, 1):
    print(f"  {i}. ticket_id={m['ticket_id']}  pnr={m['pnr']}  airline={m['airline']}")

sys.exit(0 if len(queued) == 3 else 1)
