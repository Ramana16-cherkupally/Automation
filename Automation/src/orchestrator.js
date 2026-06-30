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
//   - is_onward_journey: true=going journey, false=return journey (defaults to true if not passed)
//   - ticketId: optional ticket ID for Zoho Desk tagging
//   - _retryCount: internal counter for boarding pass availability retries
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
async function runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey = true, mobile, email, ticketId, _retryCount = 0, ...allArgs }) {
  const MAX_BP_RETRIES = 3;
  if (_retryCount > 0) {
    const runId = makeRunId(airline, pnr);
    const runLog = createRunLogger(runId);
    runLog.info({ airline, pnr, retryCount: _retryCount, maxRetries: MAX_BP_RETRIES }, 'boarding pass retry attempt');
  }
  const runId = makeRunId(airline, pnr);
  const runLog = createRunLogger(runId);
  const emailService = new EmailService();

  // ┌─ DEBUG: Log journey parameter received ─────────────────────────────────
  runLog.info({ is_onward_journey, airline, pnr }, '[runBooking] RECEIVED journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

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
    email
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
        email: passengerEmail
      });
      runLog.info({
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

      runLog.info({ is_onward_journey }, '[checkIn] Journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

      const checkInResult = await instance.checkIn({ seatPreference, is_onward_journey, passenger, passengersArray, mobile, email, outputDir: outputDir });
      logStepEnd(runLog, 'checkIn', 2, { is_onward_journey, journey: is_onward_journey ? 'going' : 'return', passengerSelected: !!passenger, totalPassengers: passengersArray.length });

      if (stopAfter === 'checkIn') {
        runLog.info('stopAfter=checkIn — workflow stopped after checkIn stage');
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
      runLog.info({ totalPassengers: passengersArray.length }, `🔄 MULTI-PASSENGER MODE: Processing ${passengersArray.length} passengers sequentially`);

      // ┌─ STEP 1: FORM FILL & "AGREE AND CONTINUE" (ONCE FOR ALL PASSENGERS) ─
      // │ Pass FULL passengersArray so _handleCheckInFlow knows the total count
      // │ _handleCheckInFlow will fill form ONCE and detect multiple passengers
      // │ Result: Success popup, then navigate back to booking page (no download)
      // └────────────────────────────────────────────────────────────────────────
      stage = 'checkIn';
      logStepStart(runLog, 'checkIn', 2);
      await midAutomationCleanup(runLog);

      runLog.info({ is_onward_journey }, '[checkIn] Journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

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

      if (stopAfter === 'checkIn') {
        runLog.info('stopAfter=checkIn — workflow stopped after checkIn stage');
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

        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `\n🔄 ═══════════════════════════════════════════════════════════`);
        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `📍 [ITERATION ${passengerNumber}/${passengersArray.length}] Starting download for: ${currentPassenger.name}`);
        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `🔄 ═══════════════════════════════════════════════════════════`);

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
          runLog.info({ passengerNumber }, `⏳ Adding human-like delays and scrolling on view.html before next passenger`);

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
          runLog.info({ iteration: passengerNumber, passengerName: currentPassenger.name }, `🔍 [ITERATION ${passengerNumber}] Selecting passenger: ${currentPassenger.name}`);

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
              runLog.info({ iteration: passengerNumber, passengerName: currentPassenger.name, result: clickedPassenger }, `✅ [ITERATION ${passengerNumber}] Passenger expansion clicked`);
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
        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length, passengerName: currentPassenger.name }, `⬇️ [ITERATION ${passengerNumber}/${passengersArray.length}] Downloading boarding pass...`);

        let downloadAttempt = 0;
        let downloadResult = null;
        const maxDownloadAttempts = 3;

        while (downloadAttempt < maxDownloadAttempts) {
          downloadAttempt++;
          try {
            runLog.info({ iteration: passengerNumber, attempt: downloadAttempt, maxAttempts: maxDownloadAttempts }, `📥 [ITERATION ${passengerNumber}] Download attempt ${downloadAttempt}/${maxDownloadAttempts}`);
            downloadResult = await instance.downloadBoardingPass({ outputDir });

            if (downloadResult && downloadResult.s3Key) {
              runLog.info({ iteration: passengerNumber, attempt: downloadAttempt, s3Key: downloadResult.s3Key }, `✅ [ITERATION ${passengerNumber}] Download SUCCESSFUL - s3Key: ${downloadResult.s3Key}`);
              break;
            }
          } catch (downloadErr) {
            runLog.warn({ iteration: passengerNumber, attempt: downloadAttempt, error: downloadErr.message }, `⚠️ [ITERATION ${passengerNumber}] Download attempt ${downloadAttempt} failed`);
            if (downloadAttempt < maxDownloadAttempts) {
              await new Promise(resolve => setTimeout(resolve, 2000));
            }
          }
        }

        if (!downloadResult || !downloadResult.s3Key) {
          runLog.error({ iteration: passengerNumber, passengerName: currentPassenger.name }, `❌ [ITERATION ${passengerNumber}] Download FAILED after ${maxDownloadAttempts} attempts`);
          downloadResult = { ok: false, error: 'Download failed after max attempts' };
        }

        logStepEnd(runLog, 'downloadBoardingPass', 3, { iteration: passengerNumber, passengerName: currentPassenger.name, s3Key: downloadResult.s3Key || 'N/A' });

        // Check if download was successful (has s3Url or valid path)
        const hasS3Url = downloadResult?.s3Url || (typeof downloadResult === 'string' && downloadResult.includes('s3'));
        const downloadSuccess = downloadResult?.ok || hasS3Url || typeof downloadResult === 'string';

        if (downloadSuccess) {
          allResults.push(downloadResult);
          runLog.info({ passengerNumber, passengerName: currentPassenger.name }, `✅ [${passengerNumber}/${passengersArray.length}] Download SUCCEEDED: ${currentPassenger.name}`);
        } else {
          allResults.push({ ok: false, error: 'Download failed after max attempts' });
          runLog.warn({ passengerNumber, passengerName: currentPassenger.name }, `⚠️ [${passengerNumber}/${passengersArray.length}] Download FAILED: ${currentPassenger.name}`);
        }

        // ─ NAVIGATE BACK FOR NEXT PASSENGER (if not the last one) ──────────────
        if (passengerIndex < passengersArray.length - 1) {
          const nextPassenger = passengerIndex + 2;
          runLog.info({ iteration: passengerNumber, nextPassenger }, `🔄 [ITERATION ${passengerNumber}] Complete - navigating back to booking page for next passenger (${nextPassenger}/${passengersArray.length})`);

          try {
            await instance.page.goto('https://www.goindigo.in/checkin/view.html', {
              waitUntil: 'networkidle2',
              timeout: 30000
            });

            // Verify page fully loaded
            const viewPageLoaded = await instance.page.evaluate(() => {
              return document.readyState === 'complete';
            }).catch(() => false);

            runLog.info({ iteration: passengerNumber, nextPassenger, pageLoaded: viewPageLoaded }, `✅ [ITERATION ${passengerNumber}] Back at view.html - ready for passenger ${nextPassenger}`);
          } catch (navErr) {
            runLog.warn({ iteration: passengerNumber, error: navErr.message }, `⚠️ [ITERATION ${passengerNumber}] Navigation back to view.html failed (continuing anyway)`);
          }

          // Add human-like delay before next iteration
          await new Promise(resolve => setTimeout(resolve, 1500));
        }

        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ ═════════════════════════════════════════════════════════════`);
        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ [ITERATION ${passengerNumber}/${passengersArray.length}] COMPLETED: ${currentPassenger.name}`);
        runLog.info({ iteration: passengerNumber, totalPassengers: passengersArray.length }, `✅ ═════════════════════════════════════════════════════════════`);
      }

      runLog.info({ totalPassengers: passengersArray.length }, `\n🎉 MULTI-PASSENGER COMPLETE: All ${passengersArray.length} passengers processed`);
    }

    // ─ HANDLE RESULT (different logic for single vs multi-passenger) ────────
    // ┌─ SINGLE PASSENGER: One result ──────────────────────────────────────
    if (allResults.length === 1) {
      const result = allResults[0];
      const passFile = typeof result === 'string' ? result : result?.s3Url || result;
      const s3Result = typeof result === 'object' ? result : null;

      // ┌─ LOG BOARDING PASS DOWNLOAD COMPLETION ─────────────────────────
      runLog.info({
        localPath: passFile,
        s3Key: s3Result?.s3Key || 'N/A',
        bucket: s3Result?.bucket || 'N/A',
      }, 'boarding pass download completed (single-passenger)');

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

    return { ok: true, passFile, s3Result };

    // ┌─ MULTI PASSENGER: Multiple results (one per passenger) ──────────────
    } else {
      runLog.info({ totalPassengers: allResults.length }, `\n${'*'.repeat(60)}`);
      runLog.info(`✓ MULTI-PASSENGER CHECK-IN COMPLETED SUCCESSFULLY - ${allResults.length} passengers processed`);
      runLog.info(`${'*'.repeat(60)}\n`);

      // Process each passenger's result
      for (let i = 0; i < allResults.length; i++) {
        const result = allResults[i];
        const passengerNumber = i + 1;
        const currentPassenger = passengersArray[i];

        const passFile = typeof result === 'string' ? result : result?.s3Url || result;
        const s3Result = typeof result === 'object' ? result : null;

        runLog.info({
          passengerNumber,
          passengerName: currentPassenger.name,
          localPath: passFile,
          s3Key: s3Result?.s3Key || 'N/A',
          bucket: s3Result?.bucket || 'N/A',
        }, `[${passengerNumber}/${allResults.length}] boarding pass download completed`);

        // ┌─ EXTRACT GATE & BOARDING TIME FROM PDF (per passenger) ─────────
        let gate = null;
        let boardingTime = null;
        if (passFile) {
          try {
            const pdfDetails = await extractBoardingPassDetails(passFile);
            gate = pdfDetails.gate;
            boardingTime = pdfDetails.boardingTime;
            runLog.info({ passengerNumber, gate, boardingTime }, `✅ [${passengerNumber}/${allResults.length}] Extracted gate and boarding time from PDF`);
          } catch (pdfErr) {
            runLog.warn({ passengerNumber, err: pdfErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to extract PDF details (non-fatal)`);
          }
        }

        // ┌─ UPDATE DATABASE (per passenger with ticket_id) ────────────────
        // Note: For multi-passenger, each passenger has a different ticket_id
        // The orchestrator should pass ticketId as an array or handle individually
        if (ticketId && s3Result?.s3Url) {
          try {
            await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);
            runLog.info({ passengerNumber, ticketId, s3_url: s3Result.s3Url, gate, boardingTime }, `✅ [${passengerNumber}/${allResults.length}] Database updated for passenger`);
          } catch (dbErr) {
            runLog.warn({ passengerNumber, ticketId, err: dbErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to update database (non-fatal)`);
          }
        }

        // ┌─ NOTIFY SUCCESS (per passenger) ────────────────────────────────
        try {
          await notifySuccess({ airline, pnr, passFile, s3Result, passengerName: currentPassenger.name, passengerNumber });
          runLog.info({ passengerNumber }, `✅ [${passengerNumber}/${allResults.length}] Notification sent`);
        } catch (notifyErr) {
          runLog.warn({ passengerNumber, err: notifyErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Notification failed (non-fatal)`);
        }

        // ┌─ NOTIFY ZOHO DESK (per passenger) ─────────────────────────────
        if (ticketId) {
          try {
            await notifyCheckInSuccess(ticketId, {
              airline,
              pnr,
              s3Key: s3Result?.s3Key,
              localPath: passFile,
              passengerName: currentPassenger.name,
              passengerNumber
            });
            await associateTag(ticketId, 'boarding-pass-downloaded');
            runLog.info({ passengerNumber, ticketId }, `✅ [${passengerNumber}/${allResults.length}] Zoho Desk ticket tagged`);
          } catch (zohoErr) {
            runLog.warn({ passengerNumber, ticketId, err: zohoErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Zoho notification failed (non-fatal)`);
          }
        }

        // ┌─ SEND SUCCESS EMAIL TO TRIAGE TEAM (SES, per passenger) ─────────
        try {
          const s3Url = s3Result?.s3Url || passFile;
          if (s3Url && currentPassenger.email) {
            await emailService.sendSuccessNotification({
              pnr,
              passengerName: currentPassenger.name,
              customerEmail: currentPassenger.email,
              s3Url,
              airline,
              runId,
              downloadedAt: new Date().toISOString()
            });
            runLog.info({ passengerNumber }, `✅ [${passengerNumber}/${allResults.length}] Success email sent`);
          }
        } catch (emailErr) {
          runLog.warn({ passengerNumber, error: emailErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Failed to send email (non-fatal)`);
        }
      }

      // Return all passenger results
      return { ok: true, multiPassenger: true, totalPassengers: allResults.length, results: allResults };
    }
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

    // 🟠 CHECK IF SKIP SEAT POPUP (don't retry, user must select or system allocates)
    if (isSkipSeatError(err)) {
      logErrorTrace(runLog, 'SKIP_SEAT_POPUP', stage, err, { pnr, airline });
      await instance._saveFailureScreenshot(runId).catch(() => {});
      const errorInfo = tagsForError(err, { stage, airline });

      if (ticketId) {
        try {
          await associateTag(ticketId, errorInfo.tags);
          runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (skip seat popup)');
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
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey, ticketId, _retryCount: _retryCount + 1 });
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
        return runBooking({ airline, pnr, lastName, passenger, seatPreference, stopAfter, is_onward_journey, ticketId, _retryCount: _retryCount + 1 });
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

    // ┌─ SEND FAILURE ALERT TO SUPPORT TEAM (SES) ──────────────────────
    try {
      const errorInfo = tagsForError(err, { stage, airline });
      await emailService.sendFailureAlert({
        pnr,
        passengerName: passenger,
        customerEmail: email,
        airline,
        errorMessage: err?.message || 'Unknown error',
        errorType: err?.constructor?.name || 'GENERAL_ERROR',
        errorTag: errorInfo.tags || 'check-in-failed',
        runId,
        failedAt: new Date().toISOString(),
        url: instance?.page?.url?.() || 'N/A'
      });
      runLog.info('📧 Failure alert email sent');
    } catch (emailErr) {
      runLog.warn({ error: emailErr.message }, '⚠️ Failed to send failure alert email (non-fatal)');
    }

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
