// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TRACE FLUSHER — Upload TraceLogger buffer to S3 audit bucket
//
// Mirrors the Python `flush_logs_to_s3()` used in the other services.
// Called once per SQS message (after `traceLogger.finalize()`), it also
// emits the per-message summary line so every outcome is findable from
// CloudWatch alone.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const pino = require('pino');

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
  },
}).child({ component: 'trace-flusher' });

// Lazy-init S3 client (created on first call, reused across flushes).
let _s3Client = null;

function getS3Client() {
  if (_s3Client) return _s3Client;

  const region = process.env.AWS_S3_REGION || process.env.AWS_REGION || 'ap-south-2';
  const endpoint = process.env.S3_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL || null;

  _s3Client = new S3Client({
    region,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  });

  return _s3Client;
}

/**
 * Flush the TraceLogger buffer to the S3 audit bucket.
 *
 * Swallows errors so message processing / HTTP response is never blocked.
 * Emits a per-message summary line after flush — same shape as the
 * Orchestrator / Ingestion / Ticket Resolver services — making every
 * outcome findable from CloudWatch alone.
 *
 * @param {import('./trace-logger')} traceLogger
 */
async function flushTraceToS3(traceLogger) {
  const bucket = process.env.S3_AUDIT_BUCKET || 'uniglobe-audit';

  try {
    const key = traceLogger.s3Key();
    const body = JSON.stringify(traceLogger.toJSON(), null, 2);

    const s3 = getS3Client();
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/json',
    }));

    logger.debug({ key, bucket }, `Flushed trace to s3://${bucket}/${key}`);
  } catch (err) {
    logger.error({ err: err.message, bucket }, 'Failed to flush trace logs to S3');
  }

  // ── Per-message summary line (CloudWatch findable) ──────────────────
  // One structured line so any outcome is searchable without opening S3.
  const ended = traceLogger.endedAt || new Date();
  const durationMs = ended.getTime() - traceLogger.startedAt.getTime();

  logger.info(
    `trace=${traceLogger.traceId} ` +
    `pnr=${traceLogger.pnr || 'N/A'} ` +
    `outcome=${traceLogger.outcome || 'UNKNOWN'} ` +
    `duration_ms=${durationMs} ` +
    `s3=s3://${bucket}/${traceLogger.s3Key()}`
  );
}

module.exports = { flushTraceToS3 };
