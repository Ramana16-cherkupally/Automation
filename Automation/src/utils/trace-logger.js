// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TRACE LOGGER — Structured in-memory log buffer
//
// JavaScript port of the Python TraceLogger used across Orchestrator,
// Ingestion, and Ticket Resolver services.
//
// Key behaviours:
//   1. Buffers structured log entries { seq, timestamp, level, step, message, data }
//   2. Echoes to console via Pino — full `data` only in "local" env or for
//      WARNING/ERROR, keeping CloudWatch ingestion cheap.
//   3. Auto-captures error stack traces for WARNING/ERROR entries.
//   4. Serialises to JSON matching the Python trace format for S3 upload.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { randomUUID } = require('crypto');
const pino = require('pino');

// Dedicated pino instance for trace log echoing (console only, no file transports).
// This is the MILESTONE channel — it stays at INFO in deployed envs so the
// ~10-15 workflow breadcrumbs per run remain findable in CloudWatch, while the
// chatty runLog/root diagnostics (see logger.js) are gated to warn+ there.
//   local        → debug  (also echo traceLogger.debug + full `data` payloads)
//   dev/uat/prod → info   (milestones only; debug breadcrumbs suppressed)
const _ECHO_ENV = process.env.ENVIRONMENT || 'development';
const _echo = pino({
  level: process.env.LOG_LEVEL || (_ECHO_ENV === 'local' ? 'debug' : 'info'),
  transport: {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
  },
});

// Map string levels to pino numeric levels for comparison.
const LEVEL_MAP = {
  DEBUG: 20,
  INFO: 30,
  WARNING: 40,
  WARN: 40,
  ERROR: 50,
};

class TraceLogger {
  /**
   * @param {string} service       — e.g. 'automation-service'
   * @param {object} [opts]
   * @param {string} [opts.environment]   — 'local' | 'development' | 'production'
   * @param {string} [opts.traceId]       — propagated trace id from upstream SQS envelope
   * @param {string} [opts.invocationId]  — unique per-run id
   */
  constructor(service = 'automation-service', opts = {}) {
    this.service = service;
    this.environment = opts.environment || process.env.ENVIRONMENT || 'development';
    this.traceId = opts.traceId || randomUUID();
    this.invocationId = opts.invocationId || randomUUID();
    this.startedAt = new Date();
    this.endedAt = null;
    this.outcome = null;
    this.ticketId = null;    // Zoho ticket id (for S3 key bucketing)
    this.pnr = null;         // PNR for summary line
    this.errorSummary = null;
    this.data = null;        // optional top-level metadata attached to the trace
    this._seq = 0;
    this._logs = [];
  }

  /**
   * Core log method — buffers entry + echoes to console.
   *
   * @param {'DEBUG'|'INFO'|'WARNING'|'ERROR'} level
   * @param {string} step   — workflow milestone (e.g. 'OPEN_SITE', 'CHECK_IN')
   * @param {string} message
   * @param {object} [data] — structured payload (full object stored in S3, echoed only locally or for warnings)
   * @param {Error}  [error] — optional error object (stack captured for WARNING/ERROR)
   */
  log(level, step, message, data = null, error = null) {
    this._seq += 1;
    const pinoLevel = LEVEL_MAP[level] || 30;

    const entry = {
      seq: this._seq,
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, (m) => m), // keep ms precision
      level,
      step,
      message,
    };

    if (data !== null && data !== undefined) {
      entry.data = data;
    }

    // Auto-capture stack traces for WARNING/ERROR entries.
    if (pinoLevel >= 40 && error instanceof Error) {
      entry.exception = error.stack || `${error.name}: ${error.message}`;
    }

    this._logs.push(entry);

    // ── Console echo with CloudWatch cost control ──────────────────────
    // Full `data` echoed only in local env or for WARNING/ERROR.
    // INFO breadcrumbs stay one-line so CloudWatch ingestion stays cheap;
    // full payloads live in the S3 trace. dev/uat are deployed envs — they
    // get one-line milestones only (set ENVIRONMENT=local for full payloads).
    const isLocal = this.environment === 'local';
    const echoData = (isLocal || pinoLevel >= 40) ? data : null;

    const tracePrefix = `[${this.traceId.slice(0, 8)}]`;
    const stepTag = `[${step}]`;

    if (pinoLevel >= 50) {
      _echo.error(echoData || {}, `${tracePrefix} ${stepTag} ${message}`);
    } else if (pinoLevel >= 40) {
      _echo.warn(echoData || {}, `${tracePrefix} ${stepTag} ${message}`);
    } else if (pinoLevel >= 30) {
      if (echoData) {
        _echo.info(echoData, `${tracePrefix} ${stepTag} ${message}`);
      } else {
        _echo.info(`${tracePrefix} ${stepTag} ${message}`);
      }
    } else {
      if (echoData) {
        _echo.debug(echoData, `${tracePrefix} ${stepTag} ${message}`);
      } else {
        _echo.debug(`${tracePrefix} ${stepTag} ${message}`);
      }
    }
  }

  // ── Convenience methods ───────────────────────────────────────────────

  info(step, message, data = null) {
    this.log('INFO', step, message, data);
  }

  warn(step, message, data = null, error = null) {
    this.log('WARNING', step, message, data, error);
  }

  error(step, message, data = null, error = null) {
    this.log('ERROR', step, message, data, error);
  }

  /**
   * Debug logs go to console only — NOT buffered for S3.
   * Use for verbose development-time tracing that has no audit value.
   */
  debug(step, message, data = null) {
    const tracePrefix = `[${this.traceId.slice(0, 8)}]`;
    const stepTag = `[${step}]`;
    if (data) {
      _echo.debug(data, `${tracePrefix} ${stepTag} ${message}`);
    } else {
      _echo.debug(`${tracePrefix} ${stepTag} ${message}`);
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────

  /**
   * Mark the trace as complete.
   * @param {'SUCCESS'|'PARTIAL_SUCCESS'|'FAILURE'|'SKIPPED'|'PROCESSING_FAILURE'} outcome
   * @param {string} [errorSummary]
   */
  finalize(outcome, errorSummary = null) {
    this.endedAt = new Date();
    this.outcome = outcome;
    this.errorSummary = errorSummary;
  }

  // ── Serialisation ─────────────────────────────────────────────────────

  /**
   * Serialize to a JSON-ready object matching the Python TraceLogger format.
   */
  toJSON() {
    const ended = this.endedAt || new Date();
    const durationMs = ended.getTime() - this.startedAt.getTime();

    const result = {
      metadata: {
        trace_id: this.traceId,
        service: this.service,
        invocation_id: this.invocationId,
        started_at: this.startedAt.toISOString(),
        ended_at: ended.toISOString(),
        duration_ms: durationMs,
        outcome: this.outcome,
        ticket_id: this.ticketId,
        pnr: this.pnr,
        error_summary: this.errorSummary,
      },
      logs: this._logs,
    };

    if (this.data !== null) {
      result.data = this.data;
    }

    return result;
  }

  /**
   * Generate the S3 object key matching the Python convention.
   *
   * Format: {env}/logs/{ticket_id|no-ticket}/{trace_id}/automation-service/{timestamp}.json
   */
  s3Key() {
    const ended = this.endedAt || new Date();
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const ts = `${ended.getUTCFullYear()}${pad(ended.getUTCMonth() + 1)}${pad(ended.getUTCDate())}T` +
      `${pad(ended.getUTCHours())}${pad(ended.getUTCMinutes())}${pad(ended.getUTCSeconds())}` +
      `${pad(ended.getUTCMilliseconds(), 3)}Z`;

    const bucket = this.ticketId || 'no-ticket';
    return `${this.environment}/logs/${bucket}/${this.traceId}/${this.service}/${ts}.json`;
  }

  /**
   * Duration in milliseconds (for summary line).
   */
  get durationMs() {
    const ended = this.endedAt || new Date();
    return ended.getTime() - this.startedAt.getTime();
  }
}

module.exports = TraceLogger;
