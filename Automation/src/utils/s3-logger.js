// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// S3 DEDICATED LOGGER
// Two-tier logging system:
// 1. Global S3 log: logs/s3-uploads/ (all uploads across all bookings)
// 2. Per-run S3 log: logs/RUN_ID/s3-upload.log (single booking's S3 operations)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const pino = require('pino');
const path = require('path');
const fs = require('fs');

// ┌─ GLOBAL S3 LOG (all uploads tracked here) ──────────────────────────
const globalS3LogPath = path.join(__dirname, '..', '..', 'logs', 's3-uploads', 's3-uploads.log');
const globalS3JsonPath = path.join(__dirname, '..', '..', 'logs', 's3-uploads', 's3-uploads.json');

// Ensure global S3 log directory exists
fs.mkdirSync(path.dirname(globalS3LogPath), { recursive: true });

// ┌─ GLOBAL S3 LOGGER (human-readable + JSON) ────────────────────────────
const globalS3Logger = pino(
  { level: process.env.LOG_LEVEL || 'info' },
  pino.transport({
    targets: [
      // Console output
      {
        target: 'pino-pretty',
        level: process.env.LOG_LEVEL || 'info',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
      },
      // Global S3 upload log (human-readable)
      {
        target: 'pino-pretty',
        level: process.env.LOG_LEVEL || 'info',
        options: {
          colorize: false,
          translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
          destination: globalS3LogPath,
        },
      },
      // Global S3 upload JSON log (raw data)
      {
        target: 'pino/file',
        level: process.env.LOG_LEVEL || 'info',
        options: { destination: globalS3JsonPath },
      },
    ],
  })
);

// ┌─ PER-RUN S3 LOGGER FACTORY ────────────────────────────────────────────
/**
 * Create a run-specific S3 logger (one logger per booking)
 * Logs to: logs/RUN_ID/s3-upload.log
 *        + logs/RUN_ID/s3-upload.json
 *
 * Separate from airline automation logs for easy debugging
 */
function createS3RunLogger(runId) {
  // ┌─ CREATE RUN-SPECIFIC LOG DIRECTORY ────────────────────────────
  const logDir = path.join(__dirname, '..', '..', 'logs', runId);
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 's3-upload.log');
  const jsonFile = path.join(logDir, 's3-upload.json');

  // ┌─ RETURN PINO LOGGER (human-readable + JSON) ──────────────────
  return pino(
    { level: process.env.LOG_LEVEL || 'info' },
    pino.transport({
      targets: [
        // Console
        {
          target: 'pino-pretty',
          level: process.env.LOG_LEVEL || 'info',
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
        },
        // Run-specific S3 log (human-readable)
        {
          target: 'pino-pretty',
          level: process.env.LOG_LEVEL || 'info',
          options: {
            colorize: false,
            translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
            destination: logFile,
          },
        },
        // Run-specific S3 JSON log
        {
          target: 'pino/file',
          level: process.env.LOG_LEVEL || 'info',
          options: { destination: jsonFile },
        },
      ],
    })
  );
}

// ┌─ EXPORT S3 LOGGER FUNCTIONS ──────────────────────────────────────────
module.exports = {
  globalS3Logger,      // Global S3 logger (all uploads)
  createS3RunLogger,   // Factory function (per-run S3 logger)
};
