const logger = require('../utils/logger');

async function notifySuccess({ airline, pnr, passFile }) {
  logger.info({ airline, pnr, passFile }, `[OK] ${airline} check-in for ${pnr}`);
}

async function notifyFailure({ airline, pnr, error }) {
  logger.error({ airline, pnr, err: error.message }, `[FAIL] ${airline} check-in for ${pnr}`);
}

module.exports = { notifySuccess, notifyFailure };
