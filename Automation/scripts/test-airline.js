require('dotenv').config();
const { loadAirline } = require('../src/orchestrator');
const { launchBrowser } = require('../src/core/browser-factory');
const logger = require('../src/utils/logger');

(async () => {
  const airline = process.argv[2];
  if (!airline) {
    console.error('Usage: node scripts/test-airline.js <indigo|airindia|spicejet|vistara>');
    process.exit(1);
  }
  const { Module, config } = loadAirline(airline);
  const browser = await launchBrowser({ headless: false });
  const instance = new Module({ browser, logger, config });
  try {
    await instance.openSite();
    logger.info(`Opened ${airline} check-in page. Inspect, then Ctrl+C.`);
    await new Promise(() => {});
  } catch (err) {
    logger.error(err);
    await browser.close();
    process.exit(1);
  }
})();
