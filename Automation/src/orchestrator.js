const path = require('path');
const fs = require('fs/promises');
const airlinesConfig = require('./config/airlines.json');
const { launchBrowser } = require('./core/browser-factory');
const { launchRealBrowser } = require('./core/real-browser-factory');
const { notifySuccess, notifyFailure } = require('./services/notifier');
const { associateTag, notifyCheckInSuccess } = require('./services/zoho-desk');
const { tagsForError } = require('./services/error-tags');
const { retry } = require('./utils/retry');
const logger = require('./utils/logger');
const { createRunLogger } = logger;
const SQSProcessor = require('./services/sqs-processor');
const { AlreadyCheckedInError } = require('./airlines/indigo');
const ResourceMonitor = require('./utils/resource-monitor');
const { cleanupOldLogs } = require('./utils/log-rotation');
const { cleanupStaleChromeProcesses, cleanupLighthouseTempDirs, cleanupChromeTempDirs, preAutomationCleanup, midAutomationCleanup } = require('./utils/startup-cleanup');
const { updateBoardingPassSuccess, updateBoardingPassPending } = require('./services/db');
const { extractBoardingPassDetails } = require('./utils/pdf-extractor');
const isAlreadyCheckedInError = err => err instanceof AlreadyCheckedInError || err?.name === 'AlreadyCheckedInError';

//  Detect invalid credential errors (non-retryable, tag immediately)
const isInvalidCredentialsError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /error in fetching pnr|pnr.*not found|invalid.*pnr|pnr.*invalid|credentials.*rejected|credentials.*wrong|credentials.*invalid|form submission rejected|form error|invalid.*details|invalid.*booking|email.*not match|last name.*not match|details entered by you are incorrect|details.*incorrect|verify your booking|incorrect.*details|wrong.*pnr|wrong.*booking/.test(msg);
};

//  Detect boarding pass not available (retryable - wait for check-in window to open)
const isBoardingPassNotAvailableError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /no boarding pass available|boarding pass not visible|seat not allocated|check-in.*closed|web check-in.*not.*open/.test(msg);
};

//  Detect passenger selection failure (retryable - immediate retry for passenger click issues)
const isPassengerSelectionRetryError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /retry_required|passenger selection failed|passenger click might have failed/.test(msg);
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

const WORKFLOW_STEPS = ['openSite', 'findBooking', 'checkIn', 'downloadBoardingPass'];
function logStepStart(runLog, stepName, stepIndex) {
  const totalSteps = WORKFLOW_STEPS.length;
  runLog.info(`\n${'='.repeat(60)}`);
  runLog.info(`[${stepIndex + 1}/${totalSteps}] ▶ START: ${stepName}`);
  runLog.info(`${'='.repeat(60)}`);
}

function logStepEnd(runLog, stepName, stepIndex, details = {}) {
  const totalSteps = WORKFLOW_STEPS.length;
  runLog.info(`[${stepIndex + 1}/${totalSteps}] ✓ DONE: ${stepName}`, details);
  runLog.info(`${'-'.repeat(60)}\n`);
}

function logErrorTrace(runLog, errorType, stage, error, additionalContext = {}) {
  runLog.error(`\n${'!'.repeat(60)}`);
  runLog.error(`! ERROR TRACE`);
  runLog.error(`! Type: ${errorType}`);
  runLog.error(`! Stage: ${stage}`);
  runLog.error(`! Message: ${error?.message || 'Unknown error'}`);
  if (error?.stack) {
    runLog.error(`! Stack: ${error.stack.split('\n')[1]?.trim()}`);
  }
  if (Object.keys(additionalContext).length > 0) {
    runLog.error(`! Context:`, additionalContext);
  }
  runLog.error(`${'!'.repeat(60)}\n`);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// BOOKING ORCHESTRATOR - Main workflow coordinator
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Parameters:
//   - airline: airline code (indigo, spicejet, etc)
//   - pnr: booking reference number
//   - lastName: passenger last name for booking lookup
//   - passenger: OPTIONAL - specific passenger to download for (if multiple exist)
//   - seatPreference: preferred seat type (window, aisle, etc)
//   - stopAfter: stop execution at specific stage (for debugging)
//   - isGoingJourney: include outbound flight check-in
//   - isReturnJourney: include return flight check-in
//   - ticketId: optional ticket ID for Zoho Desk tagging
//   - _retryCount: internal counter for boarding pass availability retries
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
async function runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, isGoingJourney = true, isReturnJourney = false, mobile, email, ticketId, _retryCount = 0, ...allArgs }) {
  const MAX_BP_RETRIES = 3;
  if (_retryCount > 0) {
    const runId = makeRunId(airline, pnr);
    const runLog = createRunLogger(runId);
    runLog.info({ airline, pnr, retryCount: _retryCount, maxRetries: MAX_BP_RETRIES }, 'boarding pass retry attempt');
  }
  const runId = makeRunId(airline, pnr);
  const runLog = createRunLogger(runId);

  // 🧹 CRITICAL: PRE-AUTOMATION CLEANUP — Kill stale processes, clean temps, check resources
  // This prevents file descriptor exhaustion and frame detach errors
  await preAutomationCleanup(runLog);

  // ┌─ DYNAMIC PASSENGER DATA COLLECTION ────────────────────────────────────
  // │ Extract all mobile/email/name parameters for all passengers
  // │ Supports:
  // │   --passenger=NAME --mobile=xxx --email=yyy
  // │   --passenger2=NAME --mobile2=xxx --email2=yyy
  // │   --passenger3=NAME --mobile3=xxx --email3=yyy
  // │   etc. (up to 10 passengers)
  // │ Builds array: [
  // │   { name: "John", mobile, email },
  // │   { name: "Jane", mobile: mobile2, email: email2 },
  // │   ...
  // │ ]
  // └────────────────────────────────────────────────────────────────────────
  const passengersArray = [{
    name: passenger || 'Passenger 1',  // Use provided name or default
    mobile,
    email
  }];

  // Extract all additional passenger data (passenger2, mobile2, email2, etc.)
  for (let i = 2; i <= 10; i++) {  // Support up to 10 passengers
    const passengerName = allArgs[`passenger${i}`];
    const passengerMobile = allArgs[`mobile${i}`];
    const passengerEmail = allArgs[`email${i}`];

    // Add passenger if BOTH mobile and email are provided
    if (passengerMobile && passengerEmail) {
      passengersArray.push({
        name: passengerName || `Passenger ${i}`,  // Use provided name or default
        mobile: passengerMobile,
        email: passengerEmail
      });
      runLog.info({
        passengerNumber: i,
        name: passengerName || `Passenger ${i}`,
        mobile: passengerMobile,
        email: passengerEmail
      }, `Additional passenger ${i} data captured`);
    }
  }

  // Log workflow header
  runLog.info(`\n${'#'.repeat(60)}`);
  runLog.info(`# CHECK-IN WORKFLOW STARTED`);
  runLog.info(`# RunID: ${runId}`);
  runLog.info(`# Airline: ${airline} | PNR: ${pnr} | Name: ${lastName}`);
  runLog.info(`${'#'.repeat(60)}\n`);

  let stage = 'init';

  const { Module: AirlineClass, config } = loadAirline(airline);
  let browser;
  let preMadePage = null;

  // Check resources before launching
  const resourceMonitor = new ResourceMonitor(runLog);
  const resourceCheck = resourceMonitor.checkResources();
  if (!resourceCheck.safe) {
    runLog.error({ issues: resourceCheck.issues }, 'Resource limits exceeded — attempting cleanup');
    await resourceMonitor.aggressiveCleanup();
    const recheckResults = resourceMonitor.checkResources();
    if (!recheckResults.safe) {
      throw new Error(`Resource exhaustion: ${recheckResults.issues.join(', ')}`);
    }
  }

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
  try {
    stage = 'openSite';
    logStepStart(runLog, 'openSite', 0);
    await retry(() => instance.openSite(), { attempts: 3 });
    logStepEnd(runLog, 'openSite', 0);

    if (stopAfter === 'openSite') {
      runLog.info('stopAfter=openSite — workflow stopped after openSite stage');
      return { ok: true };
    }

    stage = 'findBooking';
    logStepStart(runLog, 'findBooking', 1);
    await instance.findBooking({ pnr, lastName });
    logStepEnd(runLog, 'findBooking', 1, { pnr, lastName });

    if (stopAfter === 'findBooking') {
      runLog.info('stopAfter=findBooking — workflow stopped after findBooking stage');
      return { ok: true };
    }

    stage = 'checkIn';
    logStepStart(runLog, 'checkIn', 2);

    // 🧹 MID-AUTOMATION RESOURCE CHECK — Before intensive check-in operations
    // Prevents frame detach errors by catching resource exhaustion early
    await midAutomationCleanup(runLog);

    // ┌─ PARAMETER NORMALIZATION LOGIC ───────────────────────────────────
    // │ Rule 1: isGoingJourney=true + isReturnJourney=true → Only GOING
    // │ Rule 2: isGoingJourney=false + isReturnJourney=false → Only RETURN
    // │ Otherwise: Use parameters as-is
    // └───────────────────────────────────────────────────────────────────
    let actualIsGoingJourney = isGoingJourney;
    let actualIsReturnJourney = isReturnJourney;

    if (isGoingJourney === true && isReturnJourney === true) {
      // Both true = Only check GOING journey
      actualIsGoingJourney = true;
      actualIsReturnJourney = false;
      runLog.info('Parameter normalization: both=true → checking GOING journey only');
    } else if (isGoingJourney === false && isReturnJourney === false) {
      // Both false = Only check RETURN journey
      actualIsGoingJourney = false;
      actualIsReturnJourney = true;
      runLog.info('Parameter normalization: both=false → checking RETURN journey only');
    }

    // Pass passenger parameter to checkIn method for potential passenger selection
    // Also pass passengers array with mobile/email for all passengers (check-in button flow)
    // CRITICAL: Must pass mobile & email for passenger 1, plus full passengersArray for passengers 2+
    await instance.checkIn({ seatPreference, isGoingJourney: actualIsGoingJourney, isReturnJourney: actualIsReturnJourney, passenger, passengersArray, mobile, email });
    logStepEnd(runLog, 'checkIn', 2, { seatPreference, isGoingJourney: actualIsGoingJourney, isReturnJourney: actualIsReturnJourney, passengerSelected: !!passenger, totalPassengers: passengersArray.length });

    if (stopAfter === 'checkIn') {
      runLog.info('stopAfter=checkIn — workflow stopped after checkIn stage');
      return { ok: true };
    }

    stage = 'downloadBoardingPass';
    logStepStart(runLog, 'downloadBoardingPass', 3);
    const outputDir = path.join(__dirname, '..', 'data', 'boarding-passes');
    const result = await instance.downloadBoardingPass({ outputDir });

    // ┌─ S3 RESULT HANDLING ────────────────────────────────────────────
    // downloadBoardingPass returns:
    //   - String: local file path (S3 disabled or failed)
    //   - Object: { s3Url, s3Key, bucket, region, ... }
    const passFile = typeof result === 'string' ? result : result?.s3Url || result;
    const s3Result = typeof result === 'object' ? result : null;

    // ┌─ LOG BOARDING PASS DOWNLOAD COMPLETION ─────────────────────────
    runLog.info({
      localPath: passFile,
      s3Key: s3Result?.s3Key || 'N/A',
      bucket: s3Result?.bucket || 'N/A',
    }, 'boarding pass download completed');

    logStepEnd(runLog, 'downloadBoardingPass', 3, {
      localPath: passFile,
      s3Backed: !!s3Result?.s3Key,
      s3Key: s3Result?.s3Key || 'N/A',
    });
    runLog.info(`\n${'*'.repeat(60)}`);
    runLog.info('✓ CHECK-IN COMPLETED SUCCESSFULLY');
    runLog.info(`${'*'.repeat(60)}\n`);

    await notifySuccess({ airline, pnr, passFile, s3Result });

    // ┌─ EXTRACT GATE & BOARDING TIME FROM PDF ────────────────────────
    let gate = null;
    let boardingTime = null;
    if (passFile) {
      try {
        const pdfDetails = await extractBoardingPassDetails(passFile);
        gate = pdfDetails.gate;
        boardingTime = pdfDetails.boardingTime;
        runLog.info({ gate, boardingTime }, '✅ Extracted gate and boarding time from PDF');
      } catch (pdfErr) {
        runLog.warn({ err: pdfErr.message }, '⚠️ Failed to extract PDF details (non-fatal)');
      }
    }

    // ┌─ UPDATE BOARDING PASS STATUS IN DATABASE ──────────────────────
    if (ticketId && s3Result?.s3Url) {
      try {
        await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);
        runLog.info({ ticketId, s3_url: s3Result.s3Url, gate, boardingTime }, '✅ Database updated: boarding_passes status = SUCCESS (with gate & boarding time)');
      } catch (dbErr) {
        runLog.warn({ ticketId, err: dbErr.message }, '⚠️ Failed to update boarding pass status (non-fatal)');
      }
    }

    // ┌─ NOTIFY ZOHO DESK OF SUCCESSFUL CHECK-IN ──────────────────────
    if (ticketId) {
      // 1. Add detailed message/comment to ticket
      await notifyCheckInSuccess(ticketId, {
        airline,
        pnr,
        s3Key: s3Result?.s3Key,
        localPath: passFile,
      });

      // 2. Add success tag for easy filtering
      await associateTag(ticketId, 'boarding-pass-downloaded');
      runLog.info({ ticketId }, 'Tagged ticket: boarding-pass-downloaded');
    }

    return { ok: true, passFile, s3Result };
  } catch (err) {
    if (isAlreadyCheckedInError(err)) {
      runLog.warn({ reason: err.message }, 'run ended early: check-in already done or web check-in closed — closing browser');
      // Still capture screenshot for expected-but-important states (web check-in closed, check-in already done, etc)
      await instance._saveFailureScreenshot(runId).catch(() => {});

      // Tag the error in Zoho Desk with appropriate category
      if (ticketId) {
        const errorInfo = tagsForError(err, { stage, airline });
        try {
          await associateTag(ticketId, errorInfo.tags);
          runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (early exit)');
        } catch (tagErr) {
          runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: true, skipped: true, reason: err.message };
    }

    // 🔴 CHECK IF INVALID CREDENTIALS (don't retry, tag immediately)
    if (isInvalidCredentialsError(err)) {
      logErrorTrace(runLog, 'INVALID_CREDENTIALS', stage, err, { pnr, airline });
      await instance._saveFailureScreenshot(runId).catch(() => {});
      const errorInfo = tagsForError(err, { stage, airline });

      if (ticketId) {
        try {
          await associateTag(ticketId, errorInfo.tags);
          runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (invalid credentials)');
        } catch (tagErr) {
          runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: false, error: err, reason: errorInfo.reason };
    }

    // 🔵 CHECK IF PASSENGER SELECTION FAILED (retryable - immediate retry)
    if (isPassengerSelectionRetryError(err)) {
      if (_retryCount < MAX_BP_RETRIES) {
        logErrorTrace(runLog, 'PASSENGER_SELECTION_FAILED', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'RETRYING' });
        await instance._saveFailureScreenshot(runId).catch(() => {});
        await instance.close().catch(() => {});
        await browser.close().catch(() => {});
        runLog.warn({ passengerRequested: passenger, attempt: _retryCount + 1 }, '🔄 Retrying passenger selection and check-in');
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, isGoingJourney, isReturnJourney, ticketId, _retryCount: _retryCount + 1 });
      } else {
        logErrorTrace(runLog, 'PASSENGER_SELECTION_FAILED', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'MAX_RETRIES_EXCEEDED' });
      }
    }

    // 🟡 CHECK IF BOARDING PASS NOT AVAILABLE YET (retryable - retry immediately)
    if (isBoardingPassNotAvailableError(err)) {
      if (_retryCount < MAX_BP_RETRIES) {
        logErrorTrace(runLog, 'BOARDING_PASS_UNAVAILABLE', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'RETRYING' });
        await instance._saveFailureScreenshot(runId).catch(() => {});
        await instance.close().catch(() => {});
        await browser.close().catch(() => {});
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, isGoingJourney, isReturnJourney, ticketId, _retryCount: _retryCount + 1 });
      } else {
        logErrorTrace(runLog, 'BOARDING_PASS_UNAVAILABLE', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'MAX_RETRIES_EXCEEDED' });
      }
    }

    logErrorTrace(runLog, 'GENERAL_ERROR', stage, err, { pnr, airline, runId });
    await instance._saveFailureScreenshot(runId).catch(() => {});
    await notifyFailure({ airline, pnr, error: err });

    // ┌─ UPDATE BOARDING PASS STATUS TO PENDING ────────────────────────
    if (ticketId) {
      try {
        await updateBoardingPassPending(ticketId, err.message || 'Check-in failed');
        runLog.info({ ticketId, reason: err.message }, '📌 Database updated: boarding_passes status = PENDING');
      } catch (dbErr) {
        runLog.warn({ ticketId, err: dbErr.message }, '⚠️ Failed to update boarding pass to pending (non-fatal)');
      }
    }

    if (ticketId) {
      const errorInfo = tagsForError(err, { stage, airline });
      try {
        await associateTag(ticketId, errorInfo.tags);
        runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, 'Zoho Desk ticket tagged (after error in general error handler)');
      } catch (tagErr) {
        runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, 'Zoho Desk tag association failed (non-fatal)');
      }
    } else {
      runLog.info('no ticketId provided — skipping Zoho Desk tag association');
    }
    // Final error summary
    runLog.error(`\n${'*'.repeat(60)}`);
    runLog.error('✗ CHECK-IN FAILED');
    runLog.error(`Stage: ${stage}`);
    runLog.error(`Error: ${err?.message || 'Unknown error'}`);
    runLog.error(`${'*'.repeat(60)}\n`);

    return { ok: false, error: err };
  } finally {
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

    // Clean up temp dirs and logs
    cleanupChromeTempDirs(runLog);
    await cleanupOldLogs(path.join(__dirname, '..', 'logs'), runLog).catch(() => {});

    runLog.info({ runId }, 'session ended');
  }
}

module.exports = { runBooking, loadAirline };
