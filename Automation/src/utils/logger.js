const pino = require('pino');
const path = require('path');
const fs = require('fs');

const ENVIRONMENT = process.env.ENVIRONMENT || 'development';
const isLocal = ENVIRONMENT === 'local';

// Level for the DIAGNOSTIC channel (runLog breadcrumbs + root logger). The
// per-run milestone signal lives on the TraceLogger (see trace-logger.js),
// which stays at INFO everywhere — so here we can stay quiet in deployed envs:
//   local        → debug  (developers see every breadcrumb + file transports)
//   dev/uat/prod → warn   (only warnings/errors; ~10-15 milestones come from
//                          the TraceLogger, keeping CloudWatch ingestion cheap)
// Set LOG_LEVEL explicitly to override (e.g. LOG_LEVEL=info on a dev box to
// temporarily get the full breadcrumb stream back).
const LEVEL = process.env.LOG_LEVEL || (isLocal ? 'debug' : 'warn');

// BEGIN CHANGED — forceFileLogging: when true, ALWAYS writes run.log/run.json
// to disk regardless of ENVIRONMENT. Added so Air India runs capture full
// logs in every environment (local/development/uat/production) — previously
// only ENVIRONMENT=local wrote files; anything else silently wrote to
// stdout only, which is why run.log was missing for recent Air India runs
// once ENVIRONMENT wasn't explicitly "local". IndiGo callers that don't pass
// this flag keep the exact original environment-based behavior — unchanged.
function createRunLogger(runId, forceFileLogging = false) {
  // In non-local environments, skip file transports entirely — the TraceLogger
  // handles structured S3 logging and CloudWatch gets one-line summaries only.
  // UNLESS forceFileLogging is set (used by Air India — see orchestrator.js).
  if (!isLocal && !forceFileLogging) {
    return pino(
      { level: LEVEL },
      pino.transport({
        targets: [
          // Console — raw JSON (cheaper CloudWatch ingestion than pino-pretty)
          {
            target: 'pino/file',
            level: LEVEL,
            options: { destination: 1 },  // stdout
          },
        ],
      })
    ).child({ runId });
  }

  // ── Local / Development / forceFileLogging: full dev-friendly transports ──
  // END CHANGED
  const logDir = path.join(__dirname, '..', '..', 'logs', runId);
  fs.mkdirSync(logDir, { recursive: true });
  const logFile  = path.join(logDir, 'run.log');   // human-readable
  const jsonFile = path.join(logDir, 'run.json');  // raw JSON lines — full data, no truncation
  console.log(`[LOGGER] Log session initialized for runId: ${runId}`);

  return pino(
    { level: LEVEL },
    pino.transport({
      targets: [
        // Console — colourised, short timestamp
        {
          target: 'pino-pretty',
          level: LEVEL,
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
        },
        // run.log — human-readable, no colour
        {
          target: 'pino-pretty',
          level: LEVEL,
          options: {
            colorize: false,
            translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
            destination: logFile,
          },
        },
        // run.json — raw JSON lines, complete nested objects, no truncation
        // Use this to trace network-track / popup-track / selector-scan events in full
        {
          target: 'pino/file',
          level: LEVEL,
          options: { destination: jsonFile },
        },
      ],
    })
  );
}

// ── Root logger (used by sqs-consumer-service, sqs-processor, etc.) ─────
const logger = isLocal
  ? pino({
      level: LEVEL,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
      },
    })
  : pino({
      level: LEVEL,
      // Raw JSON to stdout — cheapest CloudWatch ingestion format.
    });

// Attach factory so callers can do: require('./utils/logger').createRunLogger(...)
logger.createRunLogger = createRunLogger;

module.exports = logger;

