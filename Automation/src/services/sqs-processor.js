// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS PROCESSOR
// Continuously polls SQS, processes messages, and runs automation
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SQSConsumer = require('./sqs-consumer');
const logger = require('../utils/logger');
const { processMessage } = require('../workers/process-message');

class SQSProcessor {
  constructor(automationRunner) {
    this.consumer = new SQSConsumer();
    this.automationRunner = automationRunner;
    this.logger = logger;
    this.isRunning = false;

    // ── Batch (worker-pool) state — only used by startBatchPriorityConsumer ──
    this._pool = null;                 // the WorkerPool, once batch mode starts
    this._batchInFlight = new Set();   // in-flight task promises (for draining)
    this._batchDraining = false;       // set by drainBatch() to stop polling
  }

  // ┌─ START PROCESSING HIGH PRIORITY QUEUE ─────────────────────────
  async startHighPriorityConsumer() {
    const queueUrl = process.env.SQS_HIGH_PRIORITY_QUEUE_URL;
    if (!queueUrl) {
      this.logger.error('SQS_HIGH_PRIORITY_QUEUE_URL not configured');
      return;
    }

    this.logger.debug({ queue: 'high-priority' }, '🚀 Starting high priority SQS consumer');
    this._pollQueue(queueUrl, 'high-priority');
  }

  // ┌─ START PROCESSING LOW PRIORITY QUEUE ──────────────────────────
  async startLowPriorityConsumer() {
    const queueUrl = process.env.SQS_LOW_PRIORITY_QUEUE_URL;
    if (!queueUrl) {
      this.logger.error('SQS_LOW_PRIORITY_QUEUE_URL not configured');
      return;
    }

    this.logger.debug({ queue: 'low-priority' }, '🚀 Starting low priority SQS consumer');
    this._pollQueue(queueUrl, 'low-priority');
  }

  // ┌─ START PRIORITY CONSUMER (HIGH → LOW sequential polling) ────
  // Polls high-priority queue first. If empty, polls low-priority.
  // This ensures HIGH bookings are always processed before LOW ones.
  async startPriorityConsumer() {
    const highQueueUrl = process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL;
    const lowQueueUrl = process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL;

    if (!highQueueUrl || !lowQueueUrl) {
      this.logger.error({
        highQueue: highQueueUrl ? '✓' : '✗ Missing',
        lowQueue: lowQueueUrl ? '✓' : '✗ Missing',
      }, '❌ Checkin priority queues not configured');
      return;
    }

    this.logger.debug({
      highQueue: highQueueUrl,
      lowQueue: lowQueueUrl,
    }, '🚀 Starting priority consumer (HIGH → LOW sequential polling)');

    while (true) {
      try {
        // 1. Always try high-priority first
        const highMessages = await this.consumer.receiveMessages(highQueueUrl, 1);

        if (highMessages.length > 0) {
          for (const message of highMessages) {
            await this._processMessage(message, highQueueUrl, 'high-priority');
          }
          continue; // Loop back to check high-priority again
        }

        // 2. High queue empty → poll low-priority
        const lowMessages = await this.consumer.receiveMessages(lowQueueUrl, 1);

        if (lowMessages.length > 0) {
          for (const message of lowMessages) {
            await this._processMessage(message, lowQueueUrl, 'low-priority');
          }
        }

        // Both empty → long poll already waited 20s, loop back
      } catch (err) {
        this.logger.error({
          err: err.message,
        }, '❌ Priority consumer polling error — retrying in 5s');

        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  // ┌─ START BATCH PRIORITY CONSUMER (worker-thread pool) ─────────────
  // Concurrent variant of startPriorityConsumer. Dispatches up to N bookings
  // to a pool of worker threads at once (N = pool size), while preserving
  // HIGH-before-LOW priority. Gated by BATCH_WORKERS_ENABLED in the service.
  //
  // Each dispatched message runs the SAME per-message lifecycle (via the
  // worker, which calls the shared processMessage) — delete / DLQ / retry all
  // happen inside the worker. The main thread only schedules and keeps each
  // in-flight message's visibility timeout extended so it isn't re-delivered
  // mid-processing.
  async startBatchPriorityConsumer(pool) {
    const highQueueUrl = process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL;
    const lowQueueUrl = process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL;

    if (!highQueueUrl || !lowQueueUrl) {
      this.logger.error({
        highQueue: highQueueUrl ? '✓' : '✗ Missing',
        lowQueue: lowQueueUrl ? '✓' : '✗ Missing',
      }, '❌ Checkin priority queues not configured');
      return;
    }

    this._pool = pool;
    this._batchInFlight = new Set();
    this._batchDraining = false;
    const inFlight = this._batchInFlight;

    // Visibility heartbeat: keep the message hidden while a worker processes it.
    // A boarding-pass run can take up to ~5 min, far longer than the queue's
    // default visibility timeout, so we extend on dispatch and on an interval.
    const VISIBILITY_EXTEND_SECONDS = 120;
    const HEARTBEAT_INTERVAL_MS = 60 * 1000;

    const dispatch = (message, queueUrl, priority) => {
      const extend = () => this.consumer
        .changeMessageVisibility(queueUrl, message.ReceiptHandle, VISIBILITY_EXTEND_SECONDS)
        .catch(err => this.logger.warn({
          err: err.message,
          messageId: message.MessageId,
        }, '⚠️ Visibility heartbeat failed (non-fatal)'));

      // Hide immediately so a short queue visibility timeout can't re-deliver
      // before the first interval tick fires.
      extend();
      const heartbeat = setInterval(extend, HEARTBEAT_INTERVAL_MS);

      const task = pool.runTask({ message, queueUrl, priority })
        .catch(err => {
          // Worker crashed mid-task — processMessage never reached its terminal
          // SQS action, so the message stays in the queue and SQS re-delivers it
          // after the visibility timeout lapses.
          this.logger.error({
            messageId: message.MessageId,
            err: err.message,
          }, '❌ Worker crashed mid-task — message left for SQS re-delivery');
        })
        .finally(() => {
          clearInterval(heartbeat);
          inFlight.delete(task);
        });

      inFlight.add(task);
    };

    this.logger.debug({
      highQueue: highQueueUrl,
      lowQueue: lowQueueUrl,
      poolSize: pool.size,
    }, '🚀 Starting batch priority consumer (worker-thread pool, HIGH → LOW)');

    while (!this._batchDraining) {
      try {
        let capacity = pool.availableSlots();

        // Pool full → wait for any in-flight booking to finish before polling.
        if (capacity === 0) {
          await Promise.race(inFlight);
          continue;
        }

        // 1. Always drain HIGH first (up to free capacity, SQS max 10/call).
        const highMessages = await this.consumer.receiveMessages(highQueueUrl, Math.min(capacity, 10));
        // Stop point: a shutdown may have begun during the long-poll. Don't
        // dispatch newly-received messages — leave them for SQS re-delivery.
        if (this._batchDraining) break;
        for (const message of highMessages) {
          dispatch(message, highQueueUrl, 'high-priority');
        }
        capacity -= highMessages.length;

        // 2. Spare capacity → top up from LOW.
        if (capacity > 0) {
          const lowMessages = await this.consumer.receiveMessages(lowQueueUrl, Math.min(capacity, 10));
          if (this._batchDraining) break;
          for (const message of lowMessages) {
            dispatch(message, lowQueueUrl, 'low-priority');
          }
        }

        // Nothing received → loop (receiveMessages already long-polled 20s).
      } catch (err) {
        this.logger.error({
          err: err.message,
        }, '❌ Batch priority consumer polling error — retrying in 5s');

        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }

    this.logger.debug('Batch priority consumer loop stopped (draining)');
  }

  // ┌─ DRAIN BATCH (bounded graceful shutdown) ───────────────────────
  // Called from the service's signal handlers. Stops the scheduler from
  // accepting new work, waits up to `timeoutMs` for in-flight bookings to
  // finish on their own (they delete their SQS message + flush their trace +
  // close Chrome via runBooking's finally), then force-terminates the pool.
  // Any booking that doesn't finish in time is left in the queue and SQS
  // re-delivers it. No-op when batch mode isn't running.
  async drainBatch(timeoutMs) {
    if (!this._pool) return { drained: true, remaining: 0 };  // sequential mode — nothing to drain

    this._batchDraining = true;  // stop the scheduler loop from polling/dispatching

    const inFlightCount = this._batchInFlight.size;
    this.logger.info({ inFlight: inFlightCount, timeoutMs }, '🛑 Draining batch workers — waiting for in-flight bookings to finish');

    if (inFlightCount > 0) {
      // Snapshot settles when every current task completes; entries remove
      // themselves from the set via their .finally().
      const allSettled = Promise.allSettled([...this._batchInFlight]);
      const timeout = new Promise(resolve => setTimeout(() => resolve('timeout'), timeoutMs));
      const outcome = await Promise.race([allSettled.then(() => 'drained'), timeout]);

      if (outcome === 'timeout') {
        this.logger.warn({
          remaining: this._batchInFlight.size,
        }, '⏱️ Drain timeout reached — forcing termination; unfinished bookings will be re-delivered by SQS');
      } else {
        this.logger.info('✅ All in-flight bookings completed before shutdown');
      }
    }

    await this._pool.shutdown();
    return { drained: this._batchInFlight.size === 0, remaining: this._batchInFlight.size };
  }

  // ┌─ INTERNAL: POLLING LOOP ──────────────────────────────────────
  async _pollQueue(queueUrl, priority) {
    while (true) {
      try {
        // 1. Receive messages from SQS
        const messages = await this.consumer.receiveMessages(queueUrl, 1);

        if (messages.length === 0) {
          // No messages, continue polling
          continue;
        }

        // 2. Process each message
        for (const message of messages) {
          await this._processMessage(message, queueUrl, priority);
        }

      } catch (err) {
        this.logger.error({
          err: err.message,
          queue: priority,
        }, '❌ SQS polling error — retrying in 5s');

        // Wait before retrying
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  // ┌─ PROCESS SINGLE MESSAGE ──────────────────────────────────────
  // Thin delegate to the shared processMessage so the sequential path and the
  // worker-thread pool run identical per-message logic (single source of truth).
  async _processMessage(message, queueUrl, priority) {
    return processMessage(
      { consumer: this.consumer, automationRunner: this.automationRunner, logger: this.logger },
      message,
      queueUrl,
      priority
    );
  }
}

module.exports = SQSProcessor;
