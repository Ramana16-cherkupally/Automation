const path = require('path');
const airlinesConfig = require('./config/airlines.json');
const { launchBrowser } = require('./core/browser-factory');
const { launchRealBrowser } = require('./core/real-browser-factory');
const { notifySuccess, notifyFailure } = require('./services/notifier');
const { saveBoardingPass } = require('./services/pdf');
const { associateTag } = require('./services/zoho-desk');
const { tagsForError } = require('./services/error-tags');
const { retry } = require('./utils/retry');
const logger = require('./utils/logger');
const { createRunLogger } = logger;
const { AlreadyCheckedInError } = require('./airlines/indigo');
const isAlreadyCheckedInError = err => err instanceof AlreadyCheckedInError || err?.name === 'AlreadyCheckedInError';
const { cleanupStaleChromeProcesses, cleanupLighthouseTempDirs } = require('./utils/startup-cleanup');

// 🔴 Detect invalid credential errors (non-retryable, tag immediately)
const isInvalidCredentialsError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /error in fetching pnr|pnr.*not found|invalid.*pnr|pnr.*invalid|credentials.*rejected|credentials.*wrong|credentials.*invalid|form submission rejected|form error|invalid.*details|invalid.*booking|email.*not match|last name.*not match|details entered by you are incorrect|details.*incorrect|verify your booking|incorrect.*details|wrong.*pnr|wrong.*booking/.test(msg);
};

function loadAirline(key) {
  const entry = airlinesConfig[key];
  if (!entry) throw new Error(`Unknown airline: ${key}`);
  const Module = require(entry.module);
  return { Module, config: entry };
}

function makeRunId(airline, pnr) {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `${date}_${time}_${airline}_${pnr}`;
}

async function runBooking({ airline, pnr, lastName, seatPreference, stopAfter, isGoingJourney = true, isReturnJourney = false, ticketId }) {
  const runId = makeRunId(airline, pnr);
  const runLog = createRunLogger(runId);
  runLog.info({ runId, airline, pnr, lastName, isGoingJourney, isReturnJourney, ticketId }, 'run started');
  let stage = 'init';

  const { Module: AirlineClass, config } = loadAirline(airline);
  let browser;
  let preMadePage = null;

  // Kill stale Chrome processes + clean lighthouse temp dirs before every launch.
  // Prevents zombie Chrome accumulation when running 100s of bookings in sequence.
  cleanupStaleChromeProcesses(runLog);
  cleanupLighthouseTempDirs(runLog);

  runLog.info({ useRealBrowser: !!AirlineClass.useRealBrowser }, 'launching browser');
  if (AirlineClass.useRealBrowser) {
    runLog.info('using puppeteer-real-browser (Akamai-grade evasion)');
    const real = await launchRealBrowser();
    browser = real.browser;
    preMadePage = real.page;
  } else {
    browser = await launchBrowser({ headless: process.env.HEADLESS === 'true' });
  }
  runLog.info('browser launched');

  const instance = new AirlineClass({ browser, page: preMadePage, logger: runLog, config, runId });
  const keepOpen = stopAfter === 'findBooking' || stopAfter === 'checkIn';
  try {
    stage = 'openSite';
    runLog.info('step: openSite');
    await retry(() => instance.openSite(), { attempts: 3 });
    runLog.info('step: openSite — done');

    stage = 'findBooking';
    runLog.info({ pnr, lastName }, 'step: findBooking');
    await instance.findBooking({ pnr, lastName });
    runLog.info('step: findBooking — done');

    if (stopAfter === 'findBooking') {
      runLog.info('stopAfter=findBooking — browser stays open for inspection. Press Ctrl+C to exit.');
      await new Promise(() => {});
      return { ok: true };
    }

    stage = 'checkIn';
    runLog.info({ seatPreference, isGoingJourney, isReturnJourney }, 'step: checkIn');
    await instance.checkIn({ seatPreference, isGoingJourney, isReturnJourney });
    runLog.info('step: checkIn — done');

    if (stopAfter === 'checkIn') {
      runLog.info('stopAfter=checkIn — browser stays open for inspection. Press Ctrl+C to exit.');
      await new Promise(() => {});
      return { ok: true };
    }

    stage = 'downloadBoardingPass';
    runLog.info('step: downloadBoardingPass');
    const outputDir = path.join(__dirname, '..', 'data', 'boarding-passes');
    const passFile = await instance.downloadBoardingPass({ outputDir });
    runLog.info({ passFile }, 'step: downloadBoardingPass — done');

    await notifySuccess({ airline, pnr, passFile });
    runLog.info({ runId, passFile }, 'run completed successfully');
    return { ok: true, passFile };
  } catch (err) {
    if (isAlreadyCheckedInError(err)) {
      runLog.warn({ reason: err.message }, 'run ended early: check-in already done or web check-in closed — closing browser');
      // Still capture screenshot for expected-but-important states (web check-in closed, check-in already done, etc)
      await instance._saveFailureScreenshot(runId).catch(() => {});
      return { ok: true, skipped: true, reason: err.message };
    }

    // 🔴 CHECK IF INVALID CREDENTIALS (don't retry, tag immediately)
    if (isInvalidCredentialsError(err)) {
      runLog.error({ err: err.message, stage }, 'INVALID CREDENTIALS DETECTED - not retrying, tagging immediately');
      await instance._saveFailureScreenshot(runId).catch(() => {});
      const errorInfo = tagsForError(err, { stage, airline });

      if (ticketId) {
        try {
          await associateTag(ticketId, errorInfo.tags);
          runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, 'Zoho Desk ticket tagged immediately (invalid credentials)');
        } catch (tagErr) {
          runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, 'Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: false, error: err, reason: errorInfo.reason };
    }

    runLog.error({ err: err.message, stack: err.stack, stage }, 'run failed');
    await instance._saveFailureScreenshot(runId).catch(() => {});
    await notifyFailure({ airline, pnr, error: err });

    if (ticketId) {
      const errorInfo = tagsForError(err, { stage, isAfterRetry: true, airline });
      try {
        await associateTag(ticketId, errorInfo.tags);
        runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason, retryCount, maxRetries }, 'Zoho Desk ticket tagged (after retry attempts exhausted)');
      } catch (tagErr) {
        runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, 'Zoho Desk tag association failed (non-fatal)');
      }
    } else {
      runLog.info('no ticketId provided — skipping Zoho Desk tag association');
    }
    if (keepOpen) {
      runLog.warn('Error hit — browser stays open so you can see what happened. Press Ctrl+C to exit.');
      await new Promise(() => {});
    }
    return { ok: false, error: err };
  } finally {
    if (!keepOpen) {
      runLog.info('closing browser');
      await instance.close().catch(err => {
        if (err?.code === 'EPERM') runLog.warn({ err: err.message }, 'instance.close() EPERM (non-fatal)');
        else throw err;
      });
      // Small delay lets Chrome release temp file handles on Windows before chrome-launcher destroyTmp runs
      await new Promise(r => setTimeout(r, 400));
      await browser.close().catch(err => {
        if (err?.code === 'EPERM' || (err?.message && err.message.includes('EPERM'))) {
          runLog.warn({ err: err.message }, 'browser.close() EPERM (non-fatal Windows cleanup)');
        } else {
          throw err;
        }
      });
      runLog.info({ runId }, 'session ended');
    }
  }
}

module.exports = { runBooking, loadAirline };
