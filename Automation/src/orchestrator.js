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
const EmailService = require('./services/email-service');
const isAlreadyCheckedInError = err => err instanceof AlreadyCheckedInError || err?.name === 'AlreadyCheckedInError';

//  Detect invalid credential errors (non-retryable, tag immediately)
const isInvalidCredentialsError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /error in fetching pnr|pnr.*not found|invalid.*pnr|pnr.*invalid|credentials.*rejected|credentials.*wrong|credentials.*invalid|form submission rejected|form error|invalid.*details|invalid.*booking|email.*not match|last name.*not match|details entered by you are incorrect|details.*incorrect|verify your booking|incorrect.*details|wrong.*pnr|wrong.*booking/.test(msg);
};

//  Detect skip seat popup (non-retryable - user must select seat or system allocates)
const isSkipSeatError = (err) => {
  const msg = (err?.message || '').toLowerCase();
  return /skip.seat|default.seat.selection/.test(msg);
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
  runLog.debug(`\n${'='.repeat(60)}`);
  runLog.debug(`[${stepIndex + 1}/${totalSteps}] ▶ START: ${stepName}`);
  runLog.debug(`${'='.repeat(60)}`);
}

function logStepEnd(runLog, stepName, stepIndex, details = {}) {
  const totalSteps = WORKFLOW_STEPS.length;
  runLog.debug(`[${stepIndex + 1}/${totalSteps}] ✓ DONE: ${stepName}`, details);
  runLog.debug(`${'-'.repeat(60)}\n`);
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
//   - is_onward_journey: true=going journey, false=return journey (defaults to true if not passed)
//   - ticketId: airline_tickets UUID — used for the boarding_passes DB writes (FK)
//   - zohoTicketId: numeric Zoho Desk ticket id — used ONLY for Zoho Desk tagging/comments
//   - _retryCount: internal counter for boarding pass availability retries
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
async function runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey = true, mobile, email, ticketId, zohoTicketId, _retryCount = 0, traceLogger, passengersArray: incomingSqsPassengers = [], ...allArgs }) {
  const MAX_BP_RETRIES = 3;
  // BEGIN CHANGED — force full run.log/run.json file logging for Air India
  // in every environment (not just ENVIRONMENT=local). IndiGo is untouched —
  // it keeps the original environment-based behavior.
  const forceFileLogging = airline === 'airindia';
  if (_retryCount > 0) {
    const runId = makeRunId(airline, pnr);
    const runLog = createRunLogger(runId, forceFileLogging);
    runLog.debug({ airline, pnr, retryCount: _retryCount, maxRetries: MAX_BP_RETRIES }, 'boarding pass retry attempt');
  }
  const runId = makeRunId(airline, pnr);
  const runLog = createRunLogger(runId, forceFileLogging);
  // END CHANGED
  const emailService = new EmailService();

  // ┌─ DEBUG: Log journey parameter received ─────────────────────────────────
  runLog.debug({ is_onward_journey, airline, pnr }, '[runBooking] RECEIVED journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

  // ── TRACE LOGGER: workflow init ─────────────────────────────────────────
  if (traceLogger) {
    traceLogger.info('INIT', 'Automation workflow started', {
      airline, pnr, runId, is_onward_journey,
      passengerCount: 1, // updated below after passengersArray is built
      retryCount: _retryCount,
    });
  }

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
  // Parse passenger 1 name to extract first_name and last_name, then concatenate back
  const passenger1FullName = passenger || 'Passenger 1';
  const passenger1NameParts = passenger1FullName.trim().split(/\s+/);
  const passenger1LastName = passenger1NameParts.length > 1 ? passenger1NameParts[passenger1NameParts.length - 1] : '';
  const passenger1FirstName = passenger1NameParts.slice(0, -1).join(' ');
  const passenger1ConcatenatedName = passenger1FirstName && passenger1LastName
    ? `${passenger1FirstName} ${passenger1LastName}`
    : passenger1FullName;

  const passengersArray = [{
    name: passenger1ConcatenatedName,
    first_name: passenger1FirstName || passenger1FullName,
    last_name: passenger1LastName,
    mobile,
    email,
    // airline_tickets UUID for this passenger's boarding_passes DB write. Sourced from
    // the SQS passengers array (carries one ticket_id per passenger); falls back to the
    // booking-level ticketId (passenger 1's) for the CLI path that has no SQS array.
    ticket_id: incomingSqsPassengers[0]?.ticket_id || ticketId,
  }];

  // Extract all additional passenger data (passenger2, mobile2, email2, etc.)
  // ✅ FIX: Support UNLIMITED passengers (not just 1-10)
  // Loop until we find a passenger number with missing mobile or email
  for (let i = 2; ; i++) {
    const passengerName = allArgs[`passenger${i}`];
    const passengerMobile = allArgs[`mobile${i}`];
    const passengerEmail = allArgs[`email${i}`];

    // Stop if BOTH mobile and email are missing (no more passengers)
    if (!passengerMobile && !passengerEmail) {
      break;  // Exit loop when we hit the first missing passenger
    }

    // Add passenger if BOTH mobile and email are provided
    if (passengerMobile && passengerEmail) {
      // Parse name to extract first_name and last_name, then concatenate back
      const fullName = passengerName || `Passenger ${i}`;
      const nameParts = fullName.trim().split(/\s+/);
      const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : '';
      const firstName = nameParts.slice(0, -1).join(' ');
      const concatenatedName = firstName && lastName
        ? `${firstName} ${lastName}`
        : fullName;

      passengersArray.push({
        name: concatenatedName,
        first_name: firstName || fullName,
        last_name: lastName,
        mobile: passengerMobile,
        email: passengerEmail,
        // Per-passenger airline_tickets UUID. The SQS array index for passenger number i
        // is i-1 (i starts at 2). Index-aligned so each boarding_passes row is updated
        // against its OWN ticket, not passenger 1's.
        ticket_id: incomingSqsPassengers[i - 1]?.ticket_id,
      });
      runLog.debug({
        passengerNumber: i,
        name: concatenatedName,
        first_name: firstName || fullName,
        last_name: lastName,
        mobile: passengerMobile,
        email: passengerEmail
      }, `Additional passenger ${i} data captured`);
    } else if (passengerMobile && !passengerEmail) {
      // Warn if mobile exists but email is missing
      runLog.warn({
        passengerNumber: i,
        name: passengerName || `Passenger ${i}`,
        hasMobile: !!passengerMobile,
        hasEmail: !!passengerEmail
      }, `⚠️ Passenger ${i} has mobile but missing email — skipping (both required)`);
    } else if (!passengerMobile && passengerEmail) {
      // Warn if email exists but mobile is missing
      runLog.warn({
        passengerNumber: i,
        name: passengerName || `Passenger ${i}`,
        hasMobile: !!passengerMobile,
        hasEmail: !!passengerEmail
      }, `⚠️ Passenger ${i} has email but missing mobile — skipping (both required)`);
    }
  }

  // Log workflow header
  runLog.debug(`\n${'#'.repeat(60)}`);
  runLog.debug(`# CHECK-IN WORKFLOW STARTED`);
  runLog.debug(`# RunID: ${runId}`);
  runLog.debug(`# Airline: ${airline} | PNR: ${pnr} | Name: ${lastName}`);
  runLog.debug(`${'#'.repeat(60)}\n`);

  let stage = 'init';

  const { Module: AirlineClass, config } = loadAirline(airline);
  let browser;
  let preMadePage = null;
  let intentionalClose = false;  // set before we close the browser in `finally`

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

  // USE_REAL_BROWSER env var allows overriding the airline's default.
  // Set USE_REAL_BROWSER=false in .env to force standard puppeteer (visible window on Windows).
  const useReal = process.env.USE_REAL_BROWSER === 'false'
    ? false
    : !!AirlineClass.useRealBrowser;

  runLog.debug({ useRealBrowser: useReal, airlineDefault: !!AirlineClass.useRealBrowser, envOverride: process.env.USE_REAL_BROWSER || 'not set' }, 'launching browser');

  if (useReal) {
    runLog.debug('using puppeteer-real-browser (Akamai-grade evasion)');
    const real = await launchRealBrowser();
    browser = real.browser;
    preMadePage = real.page;
  } else {
    runLog.debug('using puppeteer-extra with stealth (visible browser window)');
    browser = await launchBrowser({ headless: process.env.HEADLESS === 'true' });
  }
  runLog.debug('browser launched');

  // Log only the meaningful lifecycle event — an unexpected CDP disconnect (Chrome crash).
  // Per-target created/destroyed events fire for every ad/tracker iframe and are pure noise.
  browser.on('disconnected', () => {
    // Disconnect during our own teardown is expected — only a mid-run disconnect
    // (Chrome crash) is an actual error worth surfacing in dev/uat.
    if (intentionalClose) {
      runLog.debug('browser disconnected (intentional teardown)');
    } else {
      runLog.error('browser disconnected — CDP connection lost');
    }
  });

  const instance = new AirlineClass({ browser, page: preMadePage, logger: runLog, config, runId });
  try {
    stage = 'openSite';
    logStepStart(runLog, 'openSite', 0);
    await retry(() => instance.openSite(), { attempts: 3 });
    logStepEnd(runLog, 'openSite', 0);
    if (traceLogger) traceLogger.info('OPEN_SITE', 'Airline site opened successfully');

    if (stopAfter === 'openSite') {
      runLog.debug('stopAfter=openSite — workflow stopped after openSite stage');
      return { ok: true };
    }

    stage = 'findBooking';
    logStepStart(runLog, 'findBooking', 1);
    await instance.findBooking({ pnr, lastName });
    logStepEnd(runLog, 'findBooking', 1, { pnr, lastName });
    if (traceLogger) traceLogger.info('FIND_BOOKING', 'Booking found', { pnr, lastName });

    if (stopAfter === 'findBooking') {
      runLog.debug('stopAfter=findBooking — workflow stopped after findBooking stage');
      return { ok: true };
    }

    // ┌─────────────────────────────────────────────────────────────────────────┐
    // │ MULTI-PASSENGER LOOP STRUCTURE                                          │
    // │                                                                          │
    // │ If passengersArray.length === 1: Use current working single-passenger   │
    // │ If passengersArray.length > 1: Use new multi-passenger loop             │
    // └─────────────────────────────────────────────────────────────────────────┘

    const outputDir = path.join(__dirname, '..', 'data', 'boarding-passes');
    const allResults = [];

    // ┌─ SINGLE PASSENGER PATH (Original Working Code) ────────────────────────
    // │ checkIn() calls _handleCheckInFlow which:
    // │   1. Fills form with mobile/email
    // │   2. Clicks "Agree and Continue"
    // │   3. Success popup appears
    // │   4. Detects single-passenger → calls downloadBoardingPass immediately
    // │   5. Returns download result
    // └────────────────────────────────────────────────────────────────────────
    if (passengersArray.length === 1) {
      stage = 'checkIn';
      logStepStart(runLog, 'checkIn', 2);
      await midAutomationCleanup(runLog);

      runLog.debug({ is_onward_journey }, '[checkIn] Journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

      const checkInResult = await instance.checkIn({ seatPreference, is_onward_journey, passenger, passengersArray, mobile, email, outputDir: outputDir });
      logStepEnd(runLog, 'checkIn', 2, { is_onward_journey, journey: is_onward_journey ? 'going' : 'return', passengerSelected: !!passenger, totalPassengers: passengersArray.length });
      if (traceLogger) traceLogger.info('CHECK_IN', 'Check-in completed (single passenger)', { is_onward_journey });

      if (stopAfter === 'checkIn') {
        runLog.debug('stopAfter=checkIn — workflow stopped after checkIn stage');
        return { ok: true };
      }

      // ─ SINGLE-PASSENGER DOWNLOAD (after checkIn navigated to print.html) ─
      logStepStart(runLog, 'downloadBoardingPass', 3);
      const downloadResult = await instance.downloadBoardingPass({ outputDir });
      logStepEnd(runLog, 'downloadBoardingPass', 3, { totalPassengers: passengersArray.length });
      allResults.push(downloadResult);
    }
    // ┌─ MULTI-PASSENGER LOOP PATH (New Feature) ──────────────────────────────
    else {
      runLog.debug({ totalPassengers: passengersArray.length }, `🔄 MULTI-PASSENGER MODE: Processing ${passengersArray.length} passengers sequentially`);

      // ┌─ STEP 1: FORM FILL & "AGREE AND CONTINUE" (ONCE FOR ALL PASSENGERS) ─
      // │ Pass FULL passengersArray so _handleCheckInFlow knows the total count
      // │ _handleCheckInFlow will fill form ONCE and detect multiple passengers
      // │ Result: Success popup, then navigate back to booking page (no download)
      // └────────────────────────────────────────────────────────────────────────
      stage = 'checkIn';
      logStepStart(runLog, 'checkIn', 2);
      await midAutomationCleanup(runLog);

      runLog.debug({ is_onward_journey }, '[checkIn] Journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

      // Call checkIn ONCE with FULL passengersArray
      // This fills the form once and generates boarding passes for all passengers
      await instance.checkIn({
        seatPreference,
        is_onward_journey,
        passenger: passengersArray[0].name,  // First passenger name (needed to trigger check-in flow)
        passengersArray: passengersArray,  // FULL array - tells _handleCheckInFlow about all passengers
        mobile: passengersArray[0].mobile,  // Use first passenger's contact details for form
        email: passengersArray[0].email,
        outputDir: outputDir  // Pass outputDir for single-passenger download
      });
      logStepEnd(runLog, 'checkIn', 2, { totalPassengers: passengersArray.length });
      if (traceLogger) traceLogger.info('CHECK_IN', 'Check-in completed (multi-passenger)', { totalPassengers: passengersArray.length });

      if (stopAfter === 'checkIn') {
        runLog.debug('stopAfter=checkIn — workflow stopped after checkIn stage');
        return { ok: true };
      }

      // ┌─ STEP 2: LOOP DOWNLOADS ONLY (FOR EACH PASSENGER) ───────────────────
      // │ At this point:
      // │   - Form has been filled ONCE (in checkIn above)
      // │   - "Agree and Continue" has been clicked ONCE
      // │   - Boarding passes for ALL passengers have been generated
      // │   - Page is back at booking page (view.html)
      // │
      // │ Loop purpose: Download each passenger's boarding pass individually
      // │ Strategy:
      // │   1. SELECT passenger by name FIRST (click their row)
      // │   2. If passenger not found → FALLBACK: click first "View Boarding Pass"
      // │   3. Then call downloadBoardingPass()
      // └────────────────────────────────────────────────────────────────────────
      for (let passengerIndex = 0; passengerIndex < passengersArray.length; passengerIndex++) {
        const currentPassenger = passengersArray[passengerIndex];
        const passengerNumber = passengerIndex + 1;

        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `\n🔄 ═══════════════════════════════════════════════════════════`);
        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `📍 [ITERATION ${passengerNumber}/${passengersArray.length}] Starting download for: ${currentPassenger.name}`);
        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `🔄 ═══════════════════════════════════════════════════════════`);

        // ─ SEGMENT CHECK FOR THIS ITERATION (only on view.html) ─
        const pageUrl = instance.page.url();
        if (pageUrl && pageUrl.includes('/checkin/view.html') && !is_onward_journey) {
          try {
            await instance._clickReturnJourney(instance.page);
          } catch (err) {
            // Non-fatal
          }
        }

        // ─ HUMAN-LIKE DELAY & SCROLL ON VIEW.HTML (before clicking passenger expansion) ─
        if (passengerIndex > 0) {
          runLog.debug({ passengerNumber }, `⏳ Adding human-like delays and scrolling on view.html before next passenger`);

          // Random delay between 2-5 seconds
          const delayMs = 2000 + Math.random() * 3000;
          await new Promise(resolve => setTimeout(resolve, delayMs));

          // Scroll page to simulate human behavior
          try {
            await instance.page.evaluate(() => {
              window.scrollBy(0, 200 + Math.random() * 200);
            });
            await new Promise(resolve => setTimeout(resolve, 500));
            await instance.page.evaluate(() => {
              window.scrollBy(0, -150 + Math.random() * -100);
            });
          } catch (scrollErr) {
            runLog.debug({ error: scrollErr.message }, 'Scroll behavior non-critical, continuing');
          }
        }

        // ─ STEP 2A: SELECT PASSENGER FOR THIS ITERATION (if not first) ──────────
        // Click the passenger expansion icon to load their boarding pass
        if (passengerIndex > 0) {
          runLog.debug({ iteration: passengerNumber, passengerName: currentPassenger.name }, `🔍 [ITERATION ${passengerNumber}] Selecting passenger: ${currentPassenger.name}`);

          try {
            // Use same logic as checkIn: find div.wc-passenger-selection__item and click the i element
            const clickedPassenger = await instance.page.evaluate((targetPassengerName) => {
              const items = Array.from(document.querySelectorAll('div.wc-passenger-selection__item'));

              if (items.length === 0) {
                return { success: false, reason: 'no_items_found', itemsCount: 0 };
              }

              // Find the item containing the specified passenger
              for (let i = 0; i < items.length; i++) {
                const h5 = items[i].querySelector('h5');
                const h5Text = h5?.textContent?.trim().toUpperCase() || '';
                const passengerNormalized = targetPassengerName.toUpperCase().trim();

                // Check if this item's h5 matches the passenger name
                if (h5Text === passengerNormalized || h5Text.includes(passengerNormalized)) {
                  // Find the expansion icon (i element) within THIS specific item
                  const expansionIcon = items[i].querySelector('i');
                  if (expansionIcon) {
                    expansionIcon.click();
                    return { success: true, reason: 'clicked', passengerIndex: i, passengerName: h5Text };
                  } else {
                    return { success: false, reason: 'no_icon', passengerIndex: i };
                  }
                }
              }

              return { success: false, reason: 'passenger_not_found', itemsCount: items.length };
            }, currentPassenger.name);

            if (clickedPassenger.success) {
              runLog.debug({ iteration: passengerNumber, passengerName: currentPassenger.name, result: clickedPassenger }, `✅ [ITERATION ${passengerNumber}] Passenger expansion clicked`);
              // Wait for page to load the new passenger's boarding pass
              await new Promise(resolve => setTimeout(resolve, 2000));
            } else {
              runLog.warn({ iteration: passengerNumber, passengerName: currentPassenger.name, result: clickedPassenger }, `⚠️ [ITERATION ${passengerNumber}] Could not click passenger expansion (continuing with fallback)`);
            }
          } catch (selectErr) {
            runLog.warn({ iteration: passengerNumber, error: selectErr.message }, `⚠️ [ITERATION ${passengerNumber}] Error during passenger selection (continuing)`);
          }
        }

        // ─ DOWNLOAD FOR THIS PASSENGER (downloadBoardingPass has built-in retry: 3 attempts) ─
        stage = 'downloadBoardingPass';
        logStepStart(runLog, 'downloadBoardingPass', 3);
        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `⬇️ [ITERATION ${passengerNumber}/${passengersArray.length}] Downloading boarding pass...`);

        let downloadAttempt = 0;
        let downloadResult = null;
        const maxDownloadAttempts = 3;

        while (downloadAttempt < maxDownloadAttempts) {
          downloadAttempt++;
          try {
            runLog.debug({ iteration: passengerNumber, attempt: downloadAttempt, maxAttempts: maxDownloadAttempts }, `📥 [ITERATION ${passengerNumber}] Download attempt ${downloadAttempt}/${maxDownloadAttempts}`);
            downloadResult = await instance.downloadBoardingPass({ outputDir, passengerName: currentPassenger.name });

            if (downloadResult && (downloadResult.s3Key || downloadResult.localPath || typeof downloadResult === 'string')) {
              runLog.debug({ iteration: passengerNumber, attempt: downloadAttempt, s3Key: downloadResult.s3Key || 'N/A', localPath: downloadResult.localPath || downloadResult }, `✅ [ITERATION ${passengerNumber}] Download SUCCESSFUL`);
              break;
            }
          } catch (downloadErr) {
            runLog.warn({ iteration: passengerNumber, attempt: downloadAttempt, error: downloadErr.message }, `⚠️ [ITERATION ${passengerNumber}] Download attempt ${downloadAttempt} failed`);
            if (downloadAttempt < maxDownloadAttempts) {
              await new Promise(resolve => setTimeout(resolve, 2000));
            }
          }
        }

        if (!downloadResult || (!downloadResult.s3Key && !downloadResult.localPath && typeof downloadResult !== 'string')) {
          runLog.error({ iteration: passengerNumber, passengerName: currentPassenger.name }, `❌ [ITERATION ${passengerNumber}] Download FAILED after ${maxDownloadAttempts} attempts`);
          downloadResult = { ok: false, error: 'Download failed after max attempts' };
        }

        logStepEnd(runLog, 'downloadBoardingPass', 3, { iteration: passengerNumber, passengerName: currentPassenger.name, s3Key: downloadResult.s3Key || 'N/A' });

        // Check if download was successful (has s3Url or valid path)
        const hasS3Url = downloadResult?.s3Url || (typeof downloadResult === 'string' && downloadResult.includes('s3'));
        const downloadSuccess = downloadResult?.ok || hasS3Url || typeof downloadResult === 'string';

        if (downloadSuccess) {
          allResults.push(downloadResult);
          runLog.debug({ passengerNumber, passengerName: currentPassenger.name }, `✅ [${passengerNumber}/${passengersArray.length}] Download SUCCEEDED: ${currentPassenger.name}`);
        } else {
          allResults.push({ ok: false, error: 'Download failed after max attempts' });
          runLog.warn({ passengerNumber, passengerName: currentPassenger.name }, `⚠️ [${passengerNumber}/${passengersArray.length}] Download FAILED: ${currentPassenger.name}`);
        }

        // ─ NAVIGATE BACK FOR NEXT PASSENGER (if not the last one) ──────────────
        if (passengerIndex < passengersArray.length - 1) {
          const nextPassenger = passengerIndex + 2;
          runLog.debug({ iteration: passengerNumber, nextPassenger }, `🔄 [ITERATION ${passengerNumber}] Complete - navigating back to booking page for next passenger (${nextPassenger}/${passengersArray.length})`);

          try {
            await instance.page.goto('https://www.goindigo.in/checkin/view.html', {
              waitUntil: 'networkidle2',
              timeout: 30000
            });

            // Verify page fully loaded
            const viewPageLoaded = await instance.page.evaluate(() => {
              return document.readyState === 'complete';
            }).catch(() => false);

            runLog.debug({ iteration: passengerNumber, nextPassenger, pageLoaded: viewPageLoaded }, `✅ [ITERATION ${passengerNumber}] Back at view.html - ready for passenger ${nextPassenger}`);
          } catch (navErr) {
            runLog.warn({ iteration: passengerNumber, error: navErr.message }, `⚠️ [ITERATION ${passengerNumber}] Navigation back to view.html failed (continuing anyway)`);
          }

          // Add human-like delay before next iteration
          await new Promise(resolve => setTimeout(resolve, 1500));
        }

        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ ═════════════════════════════════════════════════════════════`);
        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ [ITERATION ${passengerNumber}/${passengersArray.length}] COMPLETED: ${currentPassenger.name}`);
        runLog.debug({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ ═════════════════════════════════════════════════════════════`);
      }

      runLog.debug({ totalPassengers: passengersArray.length }, `\n🎉 MULTI-PASSENGER COMPLETE: All ${passengersArray.length} passengers processed`);
    }

    // ─ HANDLE RESULT (different logic for single vs multi-passenger) ────────
    // ┌─ SINGLE PASSENGER: One result ──────────────────────────────────────
    if (allResults.length === 1) {
      const result = allResults[0];
      const passFile = typeof result === 'string' ? result : result?.s3Url || result;
      const s3Result = typeof result === 'object' ? result : null;
      // PDF extraction must read the LOCAL file, not the S3/http URL. _uploadBoardingPassToS3
      // returns { localPath } (the on-disk PDF); when S3 is skipped the result is the path string.
      const localFilePath = typeof result === 'string' ? result : (result?.localPath || result?._raw || null);

      // ┌─ LOG BOARDING PASS DOWNLOAD COMPLETION ─────────────────────────
      runLog.debug({
        localPath: localFilePath,
        s3Url: s3Result?.s3Url || 'N/A',
        s3Key: s3Result?.s3Key || 'N/A',
        bucket: s3Result?.bucket || 'N/A',
      }, 'boarding pass download completed (single-passenger)');

      // Milestone: the boarding pass itself — the deliverable of the whole run.
      if (traceLogger) traceLogger.info('BOARDING_PASS', 'Boarding pass downloaded', {
        s3Key: s3Result?.s3Key || null,
        s3Url: s3Result?.s3Url || null,
        localPath: localFilePath,
      });

      logStepEnd(runLog, 'downloadBoardingPass', 3, {
        localPath: passFile,
        s3Backed: !!s3Result?.s3Key,
        s3Key: s3Result?.s3Key || 'N/A',
      });
      runLog.debug(`\n${'*'.repeat(60)}`);
      runLog.debug('✓ CHECK-IN COMPLETED SUCCESSFULLY');
      runLog.debug(`${'*'.repeat(60)}\n`);

      await notifySuccess({ airline, pnr, passFile, s3Result });

      // ┌─ EXTRACT GATE & BOARDING TIME FROM PDF ────────────────────────
      let gate = null;
      let boardingTime = null;
      if (localFilePath) {
        try {
          const pdfDetails = await extractBoardingPassDetails(localFilePath);
          gate = pdfDetails.gate;
          boardingTime = pdfDetails.boardingTime;
          runLog.debug({ gate, boardingTime }, '✅ Extracted gate and boarding time from PDF');
        } catch (pdfErr) {
          runLog.warn({ err: pdfErr.message }, '⚠️ Failed to extract PDF details (non-fatal)');
        }
      }

      // ┌─ UPDATE BOARDING PASS STATUS IN DATABASE ──────────────────────
      if (ticketId && s3Result?.s3Url) {
        try {
          await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);
          runLog.debug({ ticketId, s3_url: s3Result.s3Url, gate, boardingTime }, '✅ Database updated: boarding_passes status = SUCCESS (with gate & boarding time)');
          if (traceLogger) traceLogger.info('DB_UPDATE', 'Database updated: SUCCESS', { ticketId, gate, boardingTime });
        } catch (dbErr) {
          runLog.warn({ ticketId, err: dbErr.message }, '⚠️ Failed to update boarding pass status (non-fatal)');
        }
      }

      // ┌─ NOTIFY ZOHO DESK OF SUCCESSFUL CHECK-IN ──────────────────────
      if (zohoTicketId) {
        // 1. Add detailed message/comment to ticket
        await notifyCheckInSuccess(zohoTicketId, {
          airline,
          pnr,
          s3Key: s3Result?.s3Key,
          localPath: passFile,
        });

        // 2. Add success tag for easy filtering
        await associateTag(zohoTicketId, 'boarding-pass-downloaded');
        runLog.debug({ zohoTicketId }, 'Tagged ticket: boarding-pass-downloaded');
        if (traceLogger) traceLogger.info('ZOHO_TAG', 'Zoho Desk tagged: boarding-pass-downloaded', { zohoTicketId });
      }

      // ┌─ SEND SUCCESS EMAIL TO TRIAGE TEAM (SES) ──────────────────────
      try {
        const s3Url = s3Result?.s3Url || passFile;
        if (s3Url && email) {
          await emailService.sendSuccessNotification({
            pnr,
            passengerName: passenger,
            customerEmail: email,
            s3Url,
            airline,
            runId,
            downloadedAt: new Date().toISOString()
          });
        }
      } catch (emailErr) {
        runLog.warn({ error: emailErr.message }, '⚠️ Failed to send success email (non-fatal)');
      }

      // ┌─ SEND BOARDING PASS TO THE PASSENGER (SES, env-gated) ──────────
      // prod → the real passenger; non-prod → SES_NONPROD_RECIPIENTS.
      try {
        const s3Url = s3Result?.s3Url || passFile;
        if (s3Url && email) {
          await emailService.sendCustomerEmail({
            customerEmail: email,
            passengerName: passenger,
            pnr,
            s3Url,
            airline,
          });
        }
      } catch (custErr) {
        runLog.warn({ error: custErr.message }, '⚠️ Failed to send passenger boarding-pass email (non-fatal)');
      }

      return { ok: true, passFile, s3Result, totalSuccess: 1, totalFailed: 0, checkInResults: [{ passengerName: passenger, status: 'success', ticketId }] };


      // ┌─ MULTI PASSENGER: Multiple results (one per passenger) ──────────────
    } else {
      runLog.debug({ totalPassengers: allResults.length }, `\n${'*'.repeat(60)}`);
      runLog.debug(`✓ MULTI-PASSENGER CHECK-IN COMPLETED SUCCESSFULLY - ${allResults.length} passengers processed`);
      runLog.debug(`${'*'.repeat(60)}\n`);

      // Process each passenger's result
      for (let i = 0; i < allResults.length; i++) {
        const result = allResults[i];
        const passengerNumber = i + 1;
        const currentPassenger = passengersArray[i];

        const passFile = typeof result === 'string' ? result : result?.s3Url || result;
        const s3Result = typeof result === 'object' ? result : null;
        // Local on-disk PDF path for extraction (NOT the S3/http URL).
        const localFilePath = typeof result === 'string' ? result : (result?.localPath || result?._raw || null);

        runLog.debug({
          passengerNumber,
          passengerName: currentPassenger.name,
          localPath: localFilePath,
          s3Url: s3Result?.s3Url || 'N/A',
          s3Key: s3Result?.s3Key || 'N/A',
          bucket: s3Result?.bucket || 'N/A',
        }, `[${passengerNumber}/${allResults.length}] boarding pass download completed`);

        // Milestone per passenger — each boarding pass is a deliverable.
        if (traceLogger) traceLogger.info('BOARDING_PASS', `Boarding pass downloaded (${passengerNumber}/${allResults.length})`, {
          passengerNumber,
          passengerName: currentPassenger.name,
          s3Key: s3Result?.s3Key || null,
          s3Url: s3Result?.s3Url || null,
        });

        // ┌─ EXTRACT GATE & BOARDING TIME FROM PDF (per passenger) ─────────
        let gate = null;
        let boardingTime = null;
        if (localFilePath) {
          try {
            const pdfDetails = await extractBoardingPassDetails(localFilePath);
            gate = pdfDetails.gate;
            boardingTime = pdfDetails.boardingTime;
            runLog.debug({ passengerNumber, gate, boardingTime }, `✅ [${passengerNumber}/${allResults.length}] Extracted gate and boarding time from PDF`);
          } catch (pdfErr) {
            runLog.warn({ passengerNumber, err: pdfErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to extract PDF details (non-fatal)`);
          }
        }

        // ┌─ UPDATE DATABASE (per passenger with their OWN ticket_id) ───────
        // Each passenger has a distinct airline_tickets UUID (threaded onto
        // passengersArray from the SQS message). Use it so every passenger's
        // boarding_passes row is marked SUCCESS — not just passenger 1's.
        const perTicketId = currentPassenger.ticket_id || ticketId;
        if (perTicketId && s3Result?.s3Url) {
          try {
            await updateBoardingPassSuccess(perTicketId, s3Result, gate, boardingTime);
            runLog.debug({ passengerNumber, ticketId: perTicketId, s3_url: s3Result.s3Url, gate, boardingTime }, `✅ [${passengerNumber}/${allResults.length}] Database updated for passenger`);
          } catch (dbErr) {
            runLog.warn({ passengerNumber, ticketId: perTicketId, err: dbErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to update database (non-fatal)`);
          }
        }

        // ┌─ NOTIFY SUCCESS (per passenger) ────────────────────────────────
        try {
          await notifySuccess({ airline, pnr, passFile, s3Result, passengerName: currentPassenger.name, passengerNumber });
          runLog.debug({ passengerNumber }, `✅ [${passengerNumber}/${allResults.length}] Notification sent`);
        } catch (notifyErr) {
          runLog.warn({ passengerNumber, err: notifyErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Notification failed (non-fatal)`);
        }

        // ┌─ NOTIFY ZOHO DESK (per passenger) ─────────────────────────────
        if (zohoTicketId) {
          try {
            await notifyCheckInSuccess(zohoTicketId, {
              airline,
              pnr,
              s3Key: s3Result?.s3Key,
              localPath: passFile,
              passengerName: currentPassenger.name,
              passengerNumber
            });
            await associateTag(zohoTicketId, 'boarding-pass-downloaded');
            runLog.debug({ passengerNumber, zohoTicketId }, `✅ [${passengerNumber}/${allResults.length}] Zoho Desk ticket tagged`);
          } catch (zohoErr) {
            runLog.warn({ passengerNumber, zohoTicketId, err: zohoErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Zoho notification failed (non-fatal)`);
          }
        }

        // ┌─ SEND SUCCESS EMAIL TO TRIAGE TEAM (SES, per passenger) ─────────
        try {
          const s3Url = s3Result?.s3Url || passFile;
          if (s3Url && currentPassenger.email) {
            const emailResult = await emailService.sendSuccessNotification({
              pnr,
              passengerName: currentPassenger.name,
              customerEmail: currentPassenger.email,
              s3Url,
              airline,
              runId,
              downloadedAt: new Date().toISOString()
            });
            // sendSuccessNotification catches its own errors and returns {ok:false} — don't
            // log success unless it actually sent.
            if (emailResult?.ok && !emailResult.skipped) {
              runLog.debug({ passengerNumber }, `✅ [${passengerNumber}/${allResults.length}] Success email sent`);
            } else {
              runLog.warn({ passengerNumber, reason: emailResult?.error || 'skipped' }, `⚠️ [${passengerNumber}/${allResults.length}] Success email not sent`);
            }
          }
        } catch (emailErr) {
          runLog.warn({ passengerNumber, error: emailErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to send email (non-fatal)`);
        }

        // ┌─ SEND BOARDING PASS TO THE PASSENGER (SES, env-gated, per passenger) ─
        // prod → the real passenger; non-prod → SES_NONPROD_RECIPIENTS.
        try {
          const s3Url = s3Result?.s3Url || passFile;
          if (s3Url && currentPassenger.email) {
            await emailService.sendCustomerEmail({
              customerEmail: currentPassenger.email,
              passengerName: currentPassenger.name,
              pnr,
              s3Url,
              airline,
            });
          }
        } catch (custErr) {
          runLog.warn({ passengerNumber, error: custErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to send passenger boarding-pass email (non-fatal)`);
        }
      }

      // Return all passenger results
      const successCount = allResults.filter(r => r && (r.s3Key || r.s3Url || r.localPath || typeof r === 'string')).length;
      const failCount = allResults.length - successCount;
      const checkInResults = passengersArray.map((p, i) => {
        const r = allResults[i];
        const isSuccess = r && (r.s3Key || r.s3Url || r.localPath || typeof r === 'string');
        return { passengerName: p.name, status: isSuccess ? 'success' : 'automation_error', ticketId: p.ticket_id };
      });
      if (traceLogger) traceLogger.info('COMPLETE', `Multi-passenger workflow completed`, { totalPassengers: allResults.length, totalSuccess: successCount, totalFailed: failCount });
      return { ok: true, multiPassenger: true, totalPassengers: allResults.length, totalSuccess: successCount, totalFailed: failCount, checkInResults, results: allResults };
    }
  } catch (err) {
    // Build a failure-alert payload (closure over pnr/passenger/email/airline/runId/instance).
    // NOTE: the failure EMAIL is intentionally NOT sent from here anymore. We only
    // classify the failure (failureClass: 'business' | 'code') and attach the payload
    // to the returned result. process-message.js decides WHEN to send it (only on the
    // final SQS attempt, or immediately for a terminal state) and TO WHOM (business →
    // SES_TRIAGE_RECIPIENTS, code → SES_SYSTEM_ALERT_RECIPIENTS) — so a failing message
    // no longer emails on every redelivery.
    const makeAlert = (e, info = {}) => ({
      pnr,
      passengerName: passenger,
      customerEmail: email,
      airline,
      errorMessage: e?.message || 'Unknown error',
      errorType: e?.constructor?.name || 'GENERAL_ERROR',
      errorTag: info.tags || 'check-in-failed',
      reason: info.reason,
      runId,
      failedAt: new Date().toISOString(),
      url: (instance?.page?.url?.()) || 'N/A',
    });

    if (isAlreadyCheckedInError(err)) {
      runLog.warn({ reason: err.message }, 'run ended early: check-in already done or web check-in closed — closing browser');
      // Still capture screenshot for expected-but-important states (web check-in closed, check-in already done, etc)
      await instance._saveFailureScreenshot(runId).catch(() => { });

      // Tag the error in Zoho Desk with appropriate category
      if (zohoTicketId) {
        const errorInfo = tagsForError(err, { stage, airline });
        try {
          await associateTag(zohoTicketId, errorInfo.tags);
          runLog.debug({ zohoTicketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (early exit)');
        } catch (tagErr) {
          runLog.warn({ zohoTicketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: true, skipped: true, reason: err.message, failureClass: 'business', alert: makeAlert(err, tagsForError(err, { stage, airline })) };
    }

    // 🔴 CHECK IF INVALID CREDENTIALS (don't retry, tag immediately)
    if (isInvalidCredentialsError(err)) {
      logErrorTrace(runLog, 'INVALID_CREDENTIALS', stage, err, { pnr, airline });
      await instance._saveFailureScreenshot(runId).catch(() => { });
      const errorInfo = tagsForError(err, { stage, airline });

      if (zohoTicketId) {
        try {
          await associateTag(zohoTicketId, errorInfo.tags);
          runLog.debug({ zohoTicketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (invalid credentials)');
        } catch (tagErr) {
          runLog.warn({ zohoTicketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: false, error: err, reason: errorInfo.reason, failureClass: 'business', alert: makeAlert(err, errorInfo) };
    }

    // 🟠 CHECK IF SKIP SEAT POPUP (don't retry, user must select or system allocates)
    if (isSkipSeatError(err)) {
      logErrorTrace(runLog, 'SKIP_SEAT_POPUP', stage, err, { pnr, airline });
      await instance._saveFailureScreenshot(runId).catch(() => { });
      const errorInfo = tagsForError(err, { stage, airline });

      if (zohoTicketId) {
        try {
          await associateTag(zohoTicketId, errorInfo.tags);
          runLog.debug({ zohoTicketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (skip seat popup)');
        } catch (tagErr) {
          runLog.warn({ zohoTicketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
        }
      }
      return { ok: false, error: err, reason: errorInfo.reason, failureClass: 'business', alert: makeAlert(err, errorInfo) };
    }

    // 🔵 CHECK IF PASSENGER SELECTION FAILED (retryable - immediate retry)
    if (isPassengerSelectionRetryError(err)) {
      if (_retryCount < MAX_BP_RETRIES) {
        logErrorTrace(runLog, 'PASSENGER_SELECTION_FAILED', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'RETRYING' });
        await instance._saveFailureScreenshot(runId).catch(() => { });
        await instance.close().catch(() => { });
        await browser.close().catch(() => { });
        runLog.warn({ passengerRequested: passenger, attempt: _retryCount + 1 }, '🔄 Retrying passenger selection and check-in');
        // BEGIN CHANGED — retry now carries forward ALL original args
        // BEFORE: only a hand-picked subset was passed on retry (airline, pnr,
        // lastName, passenger, seatPreference, stopAfter, is_onward_journey,
        // ticketId, zohoTicketId). mobile, email, traceLogger, and
        // passengersArray (multi-passenger list) were silently dropped —
        // passengers 2+ on a multi-passenger booking lost their mobile/email/
        // ticket_id on retry and could be skipped with no error surfaced.
        // AFTER: spread the original args object (...allArgs covers mobile,
        // email, traceLogger, passengersArray, and anything added later) so
        // nothing is forgotten on retry, only _retryCount is bumped.
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey, mobile, email, ticketId, zohoTicketId, traceLogger, passengersArray: incomingSqsPassengers, ...allArgs, _retryCount: _retryCount + 1 });
        // END CHANGED
      } else {
        logErrorTrace(runLog, 'PASSENGER_SELECTION_FAILED', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'MAX_RETRIES_EXCEEDED' });
      }
    }

    // 🟡 CHECK IF BOARDING PASS NOT AVAILABLE YET (retryable - retry immediately)
    if (isBoardingPassNotAvailableError(err)) {
      if (_retryCount < MAX_BP_RETRIES) {
        logErrorTrace(runLog, 'BOARDING_PASS_UNAVAILABLE', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'RETRYING' });
        await instance._saveFailureScreenshot(runId).catch(() => { });
        await instance.close().catch(() => { });
        await browser.close().catch(() => { });
        // BEGIN CHANGED — same fix as the passenger-selection retry above:
        // carry forward mobile/email/traceLogger/passengersArray (+ any future
        // fields via ...allArgs) instead of dropping them on retry.
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey, mobile, email, ticketId, zohoTicketId, traceLogger, passengersArray: incomingSqsPassengers, ...allArgs, _retryCount: _retryCount + 1 });
        // END CHANGED
      } else {
        logErrorTrace(runLog, 'BOARDING_PASS_UNAVAILABLE', stage, err, { retryCount: _retryCount, maxRetries: MAX_BP_RETRIES, action: 'MAX_RETRIES_EXCEEDED' });
      }
    }

    logErrorTrace(runLog, 'GENERAL_ERROR', stage, err, { pnr, airline, runId });
    if (traceLogger) traceLogger.error('ERROR', `Check-in failed at stage: ${stage}`, {
      error: `${err.constructor?.name || 'Error'}: ${err.message}`,
      stage, pnr, airline,
    }, err);
    await instance._saveFailureScreenshot(runId).catch(() => { });
    await notifyFailure({ airline, pnr, error: err });

    // ┌─ UPDATE BOARDING PASS STATUS TO PENDING ────────────────────────
    if (ticketId) {
      try {
        await updateBoardingPassPending(ticketId, err.message || 'Check-in failed');
        runLog.debug({ ticketId, reason: err.message }, '📌 Database updated: boarding_passes status = PENDING');
        if (traceLogger) traceLogger.info('DB_PENDING', 'Boarding pass marked PENDING (will retry)', { ticketId, reason: err.message });
      } catch (dbErr) {
        runLog.warn({ ticketId, err: dbErr.message }, '⚠️ Failed to update boarding pass to pending (non-fatal)');
      }
    }

    if (zohoTicketId) {
      const errorInfo = tagsForError(err, { stage, airline });
      try {
        await associateTag(zohoTicketId, errorInfo.tags);
        runLog.debug({ zohoTicketId, tags: errorInfo.tags, reason: errorInfo.reason }, 'Zoho Desk ticket tagged (after error in general error handler)');
      } catch (tagErr) {
        runLog.warn({ zohoTicketId, tags: errorInfo.tags, err: tagErr.message }, 'Zoho Desk tag association failed (non-fatal)');
      }
    } else {
      runLog.debug('no zohoTicketId provided — skipping Zoho Desk tag association');
    }
    // Final error summary
    runLog.error(`\n${'*'.repeat(60)}`);
    runLog.error('✗ CHECK-IN FAILED');
    runLog.error(`Stage: ${stage}`);
    runLog.error(`Error: ${err?.message || 'Unknown error'}`);
    runLog.error(`${'*'.repeat(60)}\n`);

    // NOTE: the failure-alert EMAIL is no longer sent here. We classify this as a
    // CODE failure and hand the payload back; process-message.js sends the alert to
    // SES_SYSTEM_ALERT_RECIPIENTS only on the final SQS attempt (not on every retry).
    return { ok: false, error: err, failureClass: 'code', alert: makeAlert(err, tagsForError(err, { stage, airline })) };
  } finally {
    runLog.debug('closing browser');
    intentionalClose = true;  // suppress the 'disconnected' error from our own teardown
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
    await cleanupOldLogs(path.join(__dirname, '..', 'logs'), runLog).catch(() => { });

    runLog.debug({ runId }, 'session ended');
  }
}

module.exports = { runBooking, loadAirline };
