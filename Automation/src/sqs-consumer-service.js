#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS CONSUMER SERVICE - Auto-start on server boot
// Continuously polls SQS queue and processes boarding pass automation requests
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();

const logger = require('./utils/logger');
const SQSProcessor = require('./services/sqs-processor');
const WorkerPool = require('./services/worker-pool');
const { automationRunner } = require('./services/automation-runner');

// ┌─ INITIALIZE LOGGER ───────────────────────────────────────────────────
const log = logger.child({ component: 'sqs-consumer-service' });

log.info({
  environment: process.env.ENVIRONMENT,
  region: process.env.AWS_REGION,
}, '🚀 SQS Consumer Service Initializing');

// ── Silence noisy SDK loggers in non-local environments ─────────────────
// Matches the Python services pattern (botocore/httpx silencing).
// AWS SDK debug chatter + per-request noise costs real CloudWatch $$.
const ENVIRONMENT = process.env.ENVIRONMENT || 'development';
if (ENVIRONMENT !== 'local') {
  // Pino doesn't have named child loggers we can silence per-module,
  // but we can set the root log level higher to suppress debug noise.
  // AWS SDK v3 uses its own logger — silence it via env vars.
  process.env.AWS_SDK_JS_LOG_LEVEL = process.env.AWS_SDK_JS_LOG_LEVEL || 'warn';
  log.info('Non-local environment: noisy SDK loggers silenced');
}

// ┌─ VALIDATION ──────────────────────────────────────────────────────────
if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
  log.error('❌ AWS credentials missing in .env file');
  process.exit(1);
}

if (!process.env.SQS_LOW_PRIORITY_QUEUE_URL && !process.env.SQS_HIGH_PRIORITY_QUEUE_URL) {
  log.error('❌ No SQS queue URLs configured');
  process.exit(1);
}

// NOTE: The per-message adapter (SQS passengers array → runBooking params) now
// lives in services/automation-runner.js so the sequential consumer AND the
// worker-thread pool share the exact same logic.

// Module-scope ref so the shutdown handlers can drain the worker pool
// (the pool itself is held on the processor as processor._pool).
let processor = null;

// ┌─ START SQS CONSUMER ──────────────────────────────────────────────────
async function startSQSConsumer() {
  try {
    processor = new SQSProcessor(automationRunner);

    log.info('🔄 SQS Processor initialized — Starting queue consumers');

    // Start both queues if configured
    if (process.env.SQS_HIGH_PRIORITY_QUEUE_URL) {
      log.info('📨 Starting HIGH PRIORITY queue consumer');
      processor.startHighPriorityConsumer();
    }

    if (process.env.SQS_LOW_PRIORITY_QUEUE_URL) {
      log.info('📨 Starting LOW PRIORITY queue consumer');
      processor.startLowPriorityConsumer();
    }

    // ┌─ CHECKIN PRIORITY CONSUMER (HIGH → LOW) ──
    // BATCH_WORKERS_ENABLED selects how check-in bookings are processed:
    //   • on (default): a pool of worker threads runs WORKER_POOL_SIZE bookings
    //                   concurrently (default pool size 3), HIGH drained first.
    //   • off:          set BATCH_WORKERS_ENABLED=false to force sequential —
    //                   one booking at a time on the main thread.
    if (process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL && process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL) {
      // Worker-thread pool is the default; opt out explicitly with =false.
      const batchEnabled = process.env.BATCH_WORKERS_ENABLED !== 'false';

      if (batchEnabled) {
        const poolSize = parseInt(process.env.WORKER_POOL_SIZE, 10) || 3;
        log.info({ poolSize }, '📨 Starting CHECKIN BATCH consumer (worker-thread pool, HIGH → LOW)');
        const pool = new WorkerPool(poolSize);
        processor.startBatchPriorityConsumer(pool);
      } else {
        log.info('📨 Starting CHECKIN priority consumer (HIGH → LOW sequential)');
        processor.startPriorityConsumer();
      }
    }

    log.info({
      startTime: new Date().toISOString(),
      processId: process.pid,
    }, '✅ SQS Consumer Service STARTED - listening for messages...');

  } catch (err) {
    log.error({
      error: err.message,
      stack: err.stack,
    }, '❌ Failed to start SQS consumer');

    process.exit(1);
  }
}

// ┌─ GRACEFUL SHUTDOWN ──────────────────────────────────────────────────
// On SIGTERM/SIGINT, drain the worker pool (bounded): stop accepting new
// bookings, let in-flight ones finish within SHUTDOWN_DRAIN_TIMEOUT_MS, then
// terminate and exit. In sequential mode drainBatch is a no-op and we exit
// immediately, preserving the previous behavior.
//
// IMPORTANT: the drain timeout must be < the container's stop grace period
// (docker-compose `stop_grace_period`), otherwise the platform SIGKILLs us
// mid-drain. Defaults: drain 120s, grace 150s.
let isShuttingDown = false;
async function gracefulShutdown(signal) {
  if (isShuttingDown) return;  // ignore repeated signals
  isShuttingDown = true;
  log.info({ signal }, '🛑 Shutting down gracefully');

  try {
    if (processor) {
      const timeoutMs = parseInt(process.env.SHUTDOWN_DRAIN_TIMEOUT_MS, 10) || 120000;
      const result = await processor.drainBatch(timeoutMs);
      log.info(result, '✅ Drain complete');
    }
  } catch (err) {
    log.error({ err: err.message }, '⚠️ Error during drain (exiting anyway)');
  }

  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', (err) => {
  log.error({
    error: err.message,
    stack: err.stack,
  }, '💥 Uncaught Exception - exiting');
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  log.error({
    reason,
    promise: String(promise),
  }, '⚠️ Unhandled Rejection');
});

// ┌─ START SERVICE ───────────────────────────────────────────────────────
startSQSConsumer();
