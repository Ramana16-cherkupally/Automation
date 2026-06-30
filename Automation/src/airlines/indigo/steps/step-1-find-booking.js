// Find booking form submission with retry mechanism

const { randomDelay } = require('../../../core/human-behavior');
const { INDIGO_PNR_ERROR_RE } = require('../constants/error-patterns');

async function findBooking({ pnr, lastName }) {
// Validate inputs
if (!pnr || !lastName) {
  const err = new Error('findBooking: pnr and lastName are required');
  this.logger.error(err.message);
  throw err;
}

// Store original parameters for unified retry mechanism
this._originalParams.findBooking = { pnr, lastName };
this.logger.info({
  pnr,
  lastNameType: /@/.test(lastName) ? 'email' : 'name',
  storedAt: 'findBooking entry point'
}, '💾 Stored original findBooking parameters for retry chain');

this._lastPnr = pnr;
this._lastLastName = lastName;
const page = this.page;

// Validate page
if (!page) {
  const err = new Error('findBooking: page not initialized');
  this.logger.error(err.message);
  throw err;
}

const isEmail = /@/.test(lastName);
const MAX_ATTEMPTS = 3;
const BASE_CHECKIN_URL = 'https://www.goindigo.in/web-check-in.html';

// ┌─ RETRY LOOP: Attempt 1-3 ──────────────────────────────────────────────
// │ Each attempt: Check → Validate → Fill → Submit → Verify
// └────────────────────────────────────────────────────────────────────────
for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
  const currentUrl = page.url();
  const urlObj = new URL(currentUrl);
  const baseUrl = urlObj.origin + urlObj.pathname;
  const urlParams = new URLSearchParams(urlObj.search);
  const urlParamKeys = Array.from(urlParams.keys());
  const linkNav = urlParams.get('linkNav');

  // Log current state: Which attempt, what URL (with params), what page state
  this.logger.info({
    attempt,
    pnr,
    currentUrl,
    baseUrl,
    urlParams: urlParamKeys.length > 0 ? Object.fromEntries(urlParams) : null,
    linkNav,
    isEmail
  }, `findBooking: attempt ${attempt}/${MAX_ATTEMPTS} — checking page state`);

  // ┌─ ATTEMPT 2-3: Always navigate to clean base URL first
  // │ This handles: URL parameter issues, stale page state, form reset
  // │ Example: Previous attempt left us on ?linkNav=Check-in%7C%7CHeader
  // │          → Navigate to clean https://www.goindigo.in/web-check-in.html
  // │          → Log what parameters were stripped
  // └────────────────────────────────────────────────────────────────────
  if (attempt > 1) {
    // ┌─ RETRY MECHANISM: Form Submission Retry ──────────────────────────
    // │ Attempt: N/3
    // │ Reason: Form validation failed, field not found, or navigation error
    // │ Action: Navigate to clean base URL and try again
    // └───────────────────────────────────────────────────────────────────
    this.logger.warn({
      attempt,
      maxAttempts: MAX_ATTEMPTS,
      pnr,
      lastNameProvided: !!lastName,
      previousUrl: currentUrl,
      previousUrlParams: urlParamKeys.length > 0 ? urlParamKeys.join(', ') : 'none',
      retryUrl: BASE_CHECKIN_URL,
      reason: 'required field not found or validation failed'
    }, `RETRY MECHANISM #1: Form Submission Retry (attempt ${attempt}/${MAX_ATTEMPTS}) — navigating to clean base URL`);

    await page.goto(BASE_CHECKIN_URL, {
      waitUntil: 'networkidle2', timeout: 60000,
    }).catch(e => {
      this.logger.warn({ err: e.message, url: BASE_CHECKIN_URL }, 'findBooking: navigation to base form failed');
      throw e;
    });

    // ┌─ STRIP URL PARAMETERS added by IndiGo's SPA ──────────────────────────
    // │ After page.goto() completes, IndiGo's JavaScript adds linkNav parameter
    // │ This redirects to ads section instead of form page
    // │ Solution: Use history.replaceState() to remove parameters and reload
    // └───────────────────────────────────────────────────────────────────────
    const urlAfterGoto = page.url();
    if (urlAfterGoto.includes('?')) {
      const urlObj = new URL(urlAfterGoto);
      this.logger.warn({
        urlBefore: BASE_CHECKIN_URL,
        urlAfter: urlAfterGoto,
        parameters: Array.from(urlObj.searchParams.keys()).join(', ')
      }, 'findBooking: IndiGo added parameters after page.goto() — stripping them');

      // Remove parameters using browser history API
      await page.evaluate(() => {
        const cleanUrl = window.location.origin + window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      });

      await randomDelay(1000, 2000);
      this.logger.info({ cleanUrl: page.url() }, 'findBooking: URL parameters stripped, page reloaded to clean state');
    }

    await this.humanWarmup();

    // ┌─ CHECK FOR ERROR POPUPS on form page load ─────────────────────────
    // │ Some sessions may show error popups immediately upon page load
    // │ (e.g., "session expired", "please log in again", etc.)
    // │ Detect and retry if found
    // └───────────────────────────────────────────────────────────────────
    const loadErrorPopup = await this._detectErrorPopup(page);
    if (loadErrorPopup) {
      this.logger.error({ popup: loadErrorPopup }, 'findBooking: error popup detected on form page load — retrying');
      throw new Error(`IndiGo: error popup on form page — ${loadErrorPopup.text.slice(0, 200)}`);
    }
  }

  try {
    // ┌─ FIELD VALIDATION: Check if required form fields exist
    // │ Why: Page might not have fully loaded, or parameters redirected to wrong page
    // │ What we check:
    // │   ✓ PNR input field (any of: placeholder, name, id, aria-label matching "PNR")
    // │   ✓ Submit button (type="submit" or text matching "Check-in", etc.)
    // │ If missing: Throw error → Trigger retry on next iteration
    // └────────────────────────────────────────────────────────────────────
    const fieldsExist = await page.evaluate(() => {
      const pnrSelectors = [
        'input[placeholder*="PNR" i]',
        'input[placeholder*="Booking" i]',
        'input[name*="pnr" i]',
        'input[id*="pnr" i]',
        'input[aria-label*="PNR" i]',
      ];
      const pnrFound = pnrSelectors.some(s => document.querySelector(s));

      const submitSelectors = [
        'button[type="submit"]',
        'button::-p-text(Check-in)',
        'button::-p-text(Check In)',
        'button::-p-text(Check in)',
        'button::-p-text(Retrieve)',
        'button::-p-text(Search)',
        'button::-p-text(Continue)',
      ];
      const submitFound = submitSelectors.some(s => document.querySelector(s));

      return { pnrFound, submitFound };
    }).catch(() => ({ pnrFound: false, submitFound: false }));

    if (!fieldsExist.pnrFound || !fieldsExist.submitFound) {
      const missing = [];
      if (!fieldsExist.pnrFound) missing.push('PNR input');
      if (!fieldsExist.submitFound) missing.push('Submit button');
      throw new Error(`findBooking: required fields not found on page: ${missing.join(', ')}`);
    }

    await this.findAndType(
      [
        'input[placeholder*="PNR" i]',
        'input[placeholder*="Booking" i]',
        'input[name*="pnr" i]',
        'input[id*="pnr" i]',
        'input[aria-label*="PNR" i]',
      ],
      pnr,
      'PNR input'
    );
    await randomDelay(300, 700);

    if (isEmail) {
      await this.tryClick([
        'label::-p-text(Email)',
        'button::-p-text(Email)',
        '[role="tab"]::-p-text(Email)',
        'input[type="radio"][value*="email" i]',
      ]);
      await randomDelay(400, 900);
    }

    await this.findAndType(
      isEmail
        ? [
            'input[type="email"]',
            'input[placeholder*="Email" i]',
            'input[name*="email" i]',
            'input[id*="email" i]',
            'input[aria-label*="Email" i]',
          ]
        : [
            'input[placeholder*="Last" i]',
            'input[name*="last" i]',
            'input[name*="name" i]',
            'input[aria-label*="Last" i]',
          ],
      lastName,
      isEmail ? 'Email input' : 'Last name input'
    );
    await randomDelay(400, 900);

    await this.clickFirst(
      [
        'button[type="submit"]',
        'button::-p-text(Check-in)',
        'button::-p-text(Check In)',
        'button::-p-text(Check in)',
        'button::-p-text(Retrieve)',
        'button::-p-text(Search)',
        'button::-p-text(Continue)',
      ],
      'Check-in submit button'
    );

    // ┌─ DETAILED TRACE: Before Submit ───────────────────────────────────
    const preSubmitState = await this._capturePageSnapshot(page);
    this.logger.info({
      pnr,
      attempt,
      url: preSubmitState.url,
      pageTitle: preSubmitState.title
    }, 'TRACE: Form state BEFORE submit button click');

    // Don't wait full 60s for navigation — check for error popups immediately (every 1s for first 10s)
    // This allows us to detect and retry quickly instead of waiting for timeout
    let navigationComplete = false;
    let errorDetected = false;
    const navigationStartTime = Date.now();
    const maxWaitMs = 10000; // Only wait max 10s instead of 60s for early error detection
    let pollCount = 0;

    this.logger.info({
      pnr,
      attempt,
      maxWaitMs,
      pollInterval: 1000
    }, 'TRACE: Starting POST-SUBMIT navigation monitoring (polling every 1s)');

    while (Date.now() - navigationStartTime < maxWaitMs && !navigationComplete && !errorDetected) {
      await randomDelay(1000, 1000); // Check every 1s
      pollCount++;

      // Check for error popups immediately — don't wait for full navigation
      const errorPopup = await this._detectErrorPopup(page);
      if (errorPopup) {
        this.logger.error({
          pnr,
          attempt,
          pollCount,
          elapsedMs: Date.now() - navigationStartTime,
          popup: errorPopup
        }, 'findBooking: ERROR POPUP DETECTED EARLY — retrying immediately');
        errorDetected = true;
        throw new Error(`IndiGo: error popup detected — ${errorPopup.text.slice(0, 200)}`);
      }

      // Check if URL changed (navigation happened)
      const currentUrl = page.url();
      const currentSnapshot = await this._capturePageSnapshot(page);

      this.logger.info({
        pnr,
        attempt,
        pollCount,
        elapsedMs: Date.now() - navigationStartTime,
        url: currentUrl,
        pageTitle: currentSnapshot.title,
        onCheckInForm: currentUrl.includes('web-check-in.html')
      }, `TRACE: Poll #${pollCount} — Current page state after submit`);

      if (!currentUrl.includes('web-check-in.html')) {
        navigationComplete = true;
        this.logger.info({
          pnr,
          attempt,
          pollCount,
          elapsedMs: Date.now() - navigationStartTime,
          url: currentUrl,
          pageTitle: currentSnapshot.title
        }, 'TRACE: Navigation detected — URL changed away from web-check-in.html');
      }
    }

    if (!navigationComplete && !errorDetected) {
      this.logger.warn({
        pnr,
        attempt,
        pollCount,
        waitedMs: Date.now() - navigationStartTime
      }, 'No full navigation after submit (waited 10s) — likely an SPA update, continuing.');
      await randomDelay(1500, 2500);
    }

    const postSubmit = await this._capturePageSnapshot(page);
    this.logger.info({
      pnr,
      attempt,
      postSubmit,
      navigationComplete,
      errorDetected,
      totalWaitMs: Date.now() - navigationStartTime,
      pollCount
    }, 'TRACE: Post-submit page snapshot — FINAL STATE');

    if (INDIGO_PNR_ERROR_RE.test(postSubmit.text || '')) {
      throw new Error(`IndiGo: "Error in fetching PNR details" — PNR ${pnr} not found with provided credentials`);
    }
    if (postSubmit.url && postSubmit.url.includes('web-check-in.html')) {
      // Page stayed on form — check for error messages on form
      const formError = await this._captureFormErrors(page);

      // Also capture any visible error/alert elements for better diagnostics
      const pageErrors = await page.evaluate(() => {
        const errorEls = Array.from(document.querySelectorAll(
          '[role="alert"], [class*="error"], [class*="alert"], [class*="toast"], [class*="message"]'
        ));
        return errorEls
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
          })
          .map(el => ({ text: (el.innerText || '').trim().slice(0, 200), tag: el.tagName, cls: el.className }))
          .slice(0, 5);
      }).catch(() => []);

      if (formError || pageErrors.length > 0) {
        this.logger.error({ formError, pageErrors }, 'findBooking: error message(s) captured');
        const errorMsg = formError || (pageErrors[0]?.text || 'Unknown error');
        throw new Error(`IndiGo: form error — ${errorMsg.slice(0, 200)}`);
      }

      throw new Error(`IndiGo: page stayed on form after submit — PNR ${pnr} credentials rejected or check-in window not open`);
    }

    this.logger.info('findBooking: form submitted. Page should now show booking details.');
    return;
  } catch (err) {
    const isErrorPopup = err.message && err.message.includes('error popup');
    const isSessionExpired = err.message && (err.message.includes('session') || err.message.includes('Session'));
    const isInvalidCredentials = err.message && /incorrect|invalid.*detail|verify your booking|error in fetching pnr|pnr.*not found/i.test(err.message);
    const isPnrCancelled = err.message && /pnr.*cancel|cancel.*pnr|unable to display itinerary/i.test(err.message);

    this.logger.error({
      attempt,
      maxAttempts: MAX_ATTEMPTS,
      err: err.message,
      errorType: isPnrCancelled ? 'pnr-cancelled' : isErrorPopup ? 'popup' : isSessionExpired ? 'session' : isInvalidCredentials ? 'invalid-credentials' : 'other',
    }, 'findBooking: attempt failed');

    // 🔴 PNR CANCELLED: Fail immediately, no retry
    // This is a permanent error - the booking no longer exists on IndiGo's system
    if (isPnrCancelled) {
      this.logger.error({
        pnr,
        attempt,
        reason: 'PNR has been cancelled on IndiGo system',
        errorMessage: err.message,
        action: 'Returning error to Zoho - no retry needed'
      }, 'findBooking: PNR CANCELLED - NOT RETRYING (permanent error)');
      throw new Error(`pnr_cancelled_error: ${err.message}`);
    }

    // 🔴 INVALID CREDENTIALS: Fail immediately, no retry
    if (isInvalidCredentials) {
      this.logger.error({ pnr, attempt, reason: 'Invalid credentials detected' }, 'findBooking: invalid credentials - not retrying');
      throw err;
    }

    if (attempt >= MAX_ATTEMPTS) {
      this.logger.error({
        pnr,
        lastAttempt: attempt,
        maxAttempts: MAX_ATTEMPTS,
        lastError: err.message,
        errorType: isErrorPopup ? 'error-popup' : isSessionExpired ? 'session-expired' : isInvalidCredentials ? 'invalid-credentials' : 'form-submission-failed'
      }, 'findBooking: max attempts exhausted — automation_error');
      throw new Error(`form_submission_failed_automation: findBooking failed after ${MAX_ATTEMPTS} attempts — ${err.message}`);
    }

    // Capture error screenshot for critical errors (popup, form error, session expired)
    if (isErrorPopup || isSessionExpired) {
      const errorScreenshotType = isErrorPopup ? 'popup' : 'session-expired';
      await this._captureErrorScreenshot(this._currentRunId, `findBooking-${errorScreenshotType}-attempt${attempt}`).catch(() => {});
    }

    // Error popup detected early — retry immediately with minimal delay
    // Form submission failed — wait slightly longer before retry
    let delayTime = isErrorPopup ? 1000 : 3000 + attempt * 2000;

    this.logger.warn({
      attempt,
      nextRetryIn: delayTime,
      reason: isErrorPopup ? 'error popup — retrying immediately' : isSessionExpired ? 'session timeout' : 'form submission failed',
    }, 'findBooking: retrying');
    await randomDelay(delayTime, delayTime + 1000);
  }
}
}

module.exports = findBooking;
