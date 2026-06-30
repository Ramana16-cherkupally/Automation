const pino = require('pino');
const path = require('path');
const fs = require('fs');

function createRunLogger(runId) {
  const logDir = path.join(__dirname, '..', '..', 'logs', runId);
  fs.mkdirSync(logDir, { recursive: true });
  const logFile  = path.join(logDir, 'run.log');   // human-readable
  const jsonFile = path.join(logDir, 'run.json');  // raw JSON lines — full data, no truncation
  console.log(`[LOGGER] Log session initialized for runId: ${runId}`);

  return pino(
    { level: process.env.LOG_LEVEL || 'info' },
    pino.transport({
      targets: [
        // Console — colourised, short timestamp
        {
          target: 'pino-pretty',
          level: process.env.LOG_LEVEL || 'info',
          options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
        },
        // run.log — human-readable, no colour
        {
          target: 'pino-pretty',
          level: process.env.LOG_LEVEL || 'info',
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
          level: process.env.LOG_LEVEL || 'info',
          options: { destination: jsonFile },
        },
      ],
    })
  );
}

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
  },
});

// Attach factory so callers can do: require('./utils/logger').createRunLogger(...)
logger.createRunLogger = createRunLogger;

module.exports = logger;
