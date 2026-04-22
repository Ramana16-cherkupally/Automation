const path = require('path');
const airlinesConfig = require('./config/airlines.json');
const { launchBrowser } = require('./core/browser-factory');
const { launchRealBrowser } = require('./core/real-browser-factory');
const { notifySuccess, notifyFailure } = require('./services/notifier');
const { saveBoardingPass } = require('./services/pdf');
const { retry } = require('./utils/retry');
const logger = require('./utils/logger');

function loadAirline(key) {
  const entry = airlinesConfig[key];
  if (!entry) throw new Error(`Unknown airline: ${key}`);
  const Module = require(entry.module);
  return { Module, config: entry };
}

async function runBooking({ airline, pnr, lastName, seatPreference, stopAfter }) {
  const { Module: AirlineClass, config } = loadAirline(airline);
  let browser;
  let preMadePage = null;
  if (AirlineClass.useRealBrowser) {
    logger.info(`${airline}: using puppeteer-real-browser (Akamai-grade evasion)`);
    const real = await launchRealBrowser();
    browser = real.browser;
    preMadePage = real.page;
  } else {
    browser = await launchBrowser({ headless: process.env.HEADLESS === 'true' });
  }

  const instance = new AirlineClass({ browser, page: preMadePage, logger, config });
  const keepOpen = stopAfter === 'findBooking';
  try {
    await retry(() => instance.openSite(), { attempts: 2 });
    await instance.findBooking({ pnr, lastName });
    if (keepOpen) {
      logger.info('stopAfter=findBooking — browser stays open for inspection. Press Ctrl+C to exit.');
      await new Promise(() => {});
      return { ok: true };
    }
    await instance.checkIn({ seatPreference });
    const outputDir = path.join(process.cwd(), 'data', 'boarding-passes');
    const passFile = await instance.downloadBoardingPass({ outputDir });
    await notifySuccess({ airline, pnr, passFile });
    return { ok: true, passFile };
  } catch (err) {
    await notifyFailure({ airline, pnr, error: err });
    if (keepOpen) {
      logger.warn('Error hit — browser stays open so you can see what happened. Press Ctrl+C to exit.');
      await new Promise(() => {});
    }
    return { ok: false, error: err };
  } finally {
    if (!keepOpen) {
      await instance.close();
      await browser.close();
    }
  }
}

module.exports = { runBooking, loadAirline };
