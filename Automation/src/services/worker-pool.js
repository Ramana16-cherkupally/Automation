// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WORKER POOL
// Manages a fixed pool of persistent booking-worker threads. Each worker runs
// one booking (one SQS message) at a time. The batch consumer feeds tasks to
// idle workers and awaits capacity when the pool is full.
//
// Crash recovery: a worker that exits/errors while busy has its in-flight task
// rejected (so the SQS message is NOT deleted and gets re-delivered), and a
// replacement worker is spawned to keep the pool size constant.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const path = require('path');
const { Worker } = require('worker_threads');
const logger = require('../utils/logger');

const WORKER_PATH = path.join(__dirname, '..', 'workers', 'booking-worker.js');

class WorkerPool {
  constructor(size) {
    this.size = Math.max(1, parseInt(size, 10) || 1);
    this.log = logger.child({ component: 'worker-pool' });
    this.shuttingDown = false;
    // Each slot: { worker, busy, current, _replaced }
    //   current = { messageId, resolve, reject } for the in-flight task
    this.slots = [];

    for (let i = 0; i < this.size; i++) {
      this._spawn(i);
    }

    this.log.info({ size: this.size }, '🧵 Worker pool initialized');
  }

  // ┌─ SPAWN (or RESPAWN) A WORKER FOR A SLOT ──────────────────────
  _spawn(index) {
    const worker = new Worker(WORKER_PATH);
    const slot = { worker, busy: false, current: null, _replaced: false };
    this.slots[index] = slot;

    worker.on('message', (msg) => {
      // A task finished (done or error). processMessage handles its own SQS
      // outcome internally, so both resolve the slot's promise — the message
      // lifecycle is already settled inside the worker.
      const current = slot.current;
      slot.busy = false;
      slot.current = null;
      if (current) current.resolve({ ok: msg?.type === 'done', messageId: msg?.messageId });
    });

    worker.on('error', (err) => {
      if (this.shuttingDown) return;  // expected during pool shutdown
      this.log.error({ index, err: err.message }, '💥 Worker errored — respawning');
      this._handleExit(index, slot, err);
    });

    worker.on('exit', (code) => {
      if (this.shuttingDown || code === 0) return;  // intentional terminate() — not a crash
      this.log.error({ index, code }, '💥 Worker exited unexpectedly — respawning');
      this._handleExit(index, slot, new Error(`Worker exited with code ${code}`));
    });
  }

  // ┌─ HANDLE A CRASHED WORKER ──────────────────────────────────────
  // Reject the in-flight task (so the SQS message stays in the queue and is
  // re-delivered after its visibility timeout) and spawn a replacement.
  _handleExit(index, slot, err) {
    if (slot._replaced) return;  // guard against error+exit firing twice
    slot._replaced = true;

    const current = slot.current;
    slot.busy = false;
    slot.current = null;
    if (current) {
      current.reject(Object.assign(err, { messageId: current.messageId, workerCrashed: true }));
    }

    this._spawn(index);  // keep pool size constant
  }

  // ┌─ CAPACITY ─────────────────────────────────────────────────────
  availableSlots() {
    return this.slots.filter(s => s && !s.busy).length;
  }

  // ┌─ RUN ONE TASK ON AN IDLE WORKER ───────────────────────────────
  // Returns a promise that settles when the worker reports done/error, or
  // rejects if the worker crashes mid-task. Caller must ensure capacity via
  // availableSlots() first.
  runTask(task) {
    const slot = this.slots.find(s => s && !s.busy);
    if (!slot) {
      return Promise.reject(new Error('No idle worker available'));
    }

    return new Promise((resolve, reject) => {
      slot.busy = true;
      slot.current = { messageId: task?.message?.MessageId, resolve, reject };
      slot.worker.postMessage(task);
    });
  }

  // ┌─ GRACEFUL SHUTDOWN ────────────────────────────────────────────
  async shutdown() {
    this.shuttingDown = true;  // stop exit/error handlers from respawning
    await Promise.all(
      this.slots.map(s => (s && s.worker ? s.worker.terminate() : Promise.resolve()))
    );
    this.log.info('🧵 Worker pool shut down');
  }
}

module.exports = WorkerPool;
