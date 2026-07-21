// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// BOOKING WORKER (worker_threads entry point)
// One persistent worker thread that runs the full per-message boarding-pass
// flow in isolation. The WorkerPool dispatches one task at a time:
//   { message, queueUrl, priority }  →  processMessage(...)
// and the worker posts back { type: 'done' | 'error', messageId }.
//
// Crash isolation: if Chrome segfaults or processMessage throws fatally, only
// this thread dies — the pool respawns a replacement and the SQS message
// (not deleted) is re-delivered after its visibility timeout.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();

const { parentPort, threadId } = require('worker_threads');
const logger = require('../utils/logger');
const SQSConsumer = require('../services/sqs-consumer');
const { automationRunner } = require('../services/automation-runner');
const { processMessage } = require('./process-message');

if (!parentPort) {
  throw new Error('booking-worker.js must be run as a worker thread');
}

// Worker-local dependencies (each thread owns its own SQS client + logger).
const log = logger.child({ component: 'booking-worker', threadId });
const consumer = new SQSConsumer();
const deps = { consumer, automationRunner, logger: log };

log.debug({ threadId }, '🧵 Booking worker ready');

parentPort.on('message', async (task) => {
  const { message, queueUrl, priority } = task || {};
  const messageId = message?.MessageId;

  try {
    // processMessage owns the terminal SQS action (delete / DLQ / leave-for-retry)
    // and the trace flush, exactly as the sequential path does.
    await processMessage(deps, message, queueUrl, priority);
    parentPort.postMessage({ type: 'done', messageId });
  } catch (err) {
    // processMessage handles its own errors internally; this only catches
    // catastrophic failures. Report back so the pool frees the slot — the
    // message is left in the queue for SQS re-delivery.
    log.error({ messageId, err: err.message }, '💥 Worker task failed');
    parentPort.postMessage({ type: 'error', messageId, error: err.message });
  }
});

// Surface fatal thread-level errors; the pool listens for 'exit'/'error'.
process.on('uncaughtException', (err) => {
  log.error({ threadId, err: err.message, stack: err.stack }, '💥 Worker uncaughtException — thread exiting');
  process.exit(1);
});
