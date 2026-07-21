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
  this.logger.debug({
    pnr,
    lastNameType: /@/.test(lastName) ? 'email' : 'name',
    storedAt: 'findBooking entry point'
  }, '💾 Stored original findBooking parameters for retry chain');

  this._lastPnr = pnr;
  this._lastLastName = lastName;
  const page = this.page;
  page.on('requestfailed', request => {
    let parsed;
    try { parsed = new URL(request.url()); } catch { return; }
    // Match on HOST, not a substring of the whole URL — google/ads trackers embed
    // the goindigo.in page URL in their `dl=` query param and were being flagged
    // as IndiGo request failures.
    if (!parsed.hostname.endsWith('goindigo.in')) return;
    if (!/retrieve|checkin|booking/.test(parsed.pathname)) return;
    // ad-blocking aborts tracker/analytics requests on purpose (net::ERR_ABORTED) —
    // those are expected, not failures.
    if ((request.failure()?.errorText || '').includes('ERR_ABORTED')) return;
    this.logger.debug({
      url: request.url(),
      method: request.method(),
      failure: request.failure(),
    }, 'REQUEST FAILED');
  });

  if (process.env.DEBUG_MODE_CHECKIN === 'true') {
    page.on('request', request => {
      const url = request.url();
      if (url.includes('/Booking/retrieve')) {
        this.logger.debug({
          url,
          method: request.method(),
          headers: request.headers(),
          postData: request.postData()
        }, 'BOOKING RETRIEVE REQUEST');
      }
    });

    page.on('response', async (response) => {
      try {
        const url = response.url();
        if (url.includes('checkin') || url.includes('booking') || url.includes('pnr') || url.includes('retrieve')) {
          this.logger.debug({
            method: response.request().method(),
            status: response.status(),
            url
          }, 'API RESPONSE METADATA');

          const text = await response.text().catch(() => '');
          this.logger.debug({
            url,
            body: text.substring(0, 5000)
          }, 'API RESPONSE BODY');
        }
      } catch (err) {
        // ignore
      }
    });
  }

  // Third-party tracker/ad CSP and load noise — never relevant to check-in, but it floods
  // the logs (facebook, criteo, doubleclick, google ads, etc.). Skip it.
  const CONSOLE_NOISE_RE = /Content Security Policy|doubleclick|criteo|facebook|googleadservices|google-analytics|googletagmanager|ga-audiences|ERR_BLOCKED_BY_CLIENT|onetag|securiti\.ai|appsflyer|clarity\.ms/i;
  page.on('console', msg => {
    // Only log warnings/errors, and drop known third-party noise.
    if (msg.type() === 'error' || msg.type() === 'warning') {
      const text = msg.text();
      if (CONSOLE_NOISE_RE.test(text)) return;
      this.logger.debug({ type: msg.type(), text }, 'BROWSER CONSOLE');
    }
  });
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
    this.logger.debug({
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
        this.logger.debug({ cleanUrl: page.url() }, 'findBooking: URL parameters stripped, page reloaded to clean state');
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

        // ⏳ DEBUGGING PAUSE for "Something went wrong" — wait before reloading
        if (loadErrorPopup.text && loadErrorPopup.text.includes('Something went wrong')) {
          this.logger.warn('⏳ "Something went wrong" on page load — PAUSING 20s so you can inspect DevTools Network tab...');
          await new Promise(resolve => setTimeout(resolve, 20000));
          this.logger.warn('▶️ 20s pause complete — reloading page now');
        }

        throw new Error(`IndiGo: error popup on form page — ${loadErrorPopup.text.slice(0, 200)}`);
      }

    }

    try {
      // ┌─ WAIT FOR DOM RENDER ──────────────────────────────────────────────
      // │ puppeteer-real-browser sometimes returns from goto() before React 
      // │ has actually injected the form into the DOM. Wait for it.
      // └────────────────────────────────────────────────────────────────────
      this.logger.debug({
        url: page.url(),
        title: await page.title().catch(() => 'Unknown')
      }, 'PAGE STATE: Before Selector Wait');
      await page.waitForSelector('input[placeholder="PNR / Booking Reference"], input[name*="pnr" i]', {
        timeout: 15000
      }).catch(() => this.logger.warn('findBooking: timeout waiting for PNR input to render'));

      // ┌─ FIELD VALIDATION: Check if required form fields exist
      // │ Why: Page might not have fully loaded, or parameters redirected to wrong page
      // │ What we check:
      // │   ✓ PNR input field (any of: placeholder, name, id, aria-label matching "PNR")
      // │   ✓ Submit button (type="submit" or text matching "Check-in", etc.)
      // │ If missing: Throw error → Trigger retry on next iteration
      // └────────────────────────────────────────────────────────────────────
      const fieldsExist = await page.evaluate(() => {
        const pnrSelectors = [
          'input[placeholder="PNR / Booking Reference"]',
          'input[placeholder*="PNR" i]',
          'input[placeholder*="Booking" i]',
          'input[name*="pnr" i]',
          'input[id*="pnr" i]',
          'input[aria-label*="PNR" i]',
        ];
        const pnrFound = pnrSelectors.some(s => document.querySelector(s));

        const submitSelectors = [
          'button[title="Web check-in"]',
          'button[type="submit"]',
          'button.skyplus-button--filled-primary',
          'button::-p-text(Web check-in)',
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

        const pageText = await page.evaluate(() => document.body.innerText).catch(() => '');
        if (pageText.includes('Something went wrong') && pageText.includes('customer support')) {
          throw new Error('AKAMAI_FAILOVER_PAGE: IndiGo blocked access and served a generic error page.');
        }

        // DEBUG: Capture what the browser is actually seeing
        this.logger.warn('Fields missing! Capturing screenshot and DOM to see what loaded...');
        await page.screenshot({ path: `missing-fields-attempt-${attempt}.png` }).catch(() => { });
        const bodyHTML = await page.evaluate(() => document.body.innerHTML.substring(0, 2000));
        this.logger.warn({ bodyHTML }, 'DOM snapshot (first 2000 chars)');

        throw new Error(`findBooking: required fields not found on page: ${missing.join(', ')}`);
      }

      // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
      this.logger.debug('VISUAL DEBUG: FIND_BOOKING (booking page loaded)');
      await page.screenshot({ path: `visual_debug_1_booking_page_loaded.png` }).catch(() => { });
      // └────────────────────────────────────────────────────────────────────────

      await this.findAndType(
        [
          'input[placeholder="PNR / Booking Reference"]',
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

      // IndiGo now uses a single combined field for both Email and Last Name
      // No tab switching needed — just type directly into the unified field
      await this.findAndType(
        [
          'input[placeholder="Email ID / Last Name"]',
          'input[placeholder*="Email ID" i]',
          'input[type="email"]',
          'input[placeholder*="Email" i]',
          'input[placeholder*="Last" i]',
          'input[name*="email" i]',
          'input[name*="last" i]',
          'input[name*="name" i]',
          'input[aria-label*="Email" i]',
          'input[aria-label*="Last" i]',
        ],
        lastName,
        'Email / Last Name input'
      );
      await randomDelay(400, 900);

      await this.clickFirst(
        [
          'button[title="Web check-in"]',
          'button.skyplus-button--filled-primary',
          'button[type="submit"]',
          'button::-p-text(Web check-in)',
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
      this.logger.debug({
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

      this.logger.debug({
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

          // ⏳ DEBUGGING PAUSE for "Something went wrong" — wait before reloading
          if (errorPopup.text && errorPopup.text.includes('Something went wrong')) {
            this.logger.warn('⏳ "Something went wrong" detected — PAUSING 20s so you can inspect DevTools Network tab...');
            await new Promise(resolve => setTimeout(resolve, 20000));
            this.logger.warn('▶️ 20s pause complete — reloading page now');
          }

          throw new Error(`IndiGo: error popup detected — ${errorPopup.text.slice(0, 200)}`);
        }


        // Check if URL changed (navigation happened)
        const currentUrl = page.url();
        const currentSnapshot = await this._capturePageSnapshot(page);

        this.logger.debug({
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
          this.logger.debug({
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
      this.logger.debug({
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

        // ⏳ DEBUGGING PAUSE — page stayed on form (Something went wrong / API error)
        this.logger.warn({
          formError,
          pageErrors,
          url: postSubmit.url,
        }, '⏳ Page stayed on check-in form after submit — PAUSING 20s for DevTools inspection...');
        await new Promise(resolve => setTimeout(resolve, 15000));
        this.logger.warn('▶️ 20s pause complete — proceeding with retry/reload');

        throw new Error(`IndiGo: page stayed on form after submit — PNR ${pnr} credentials rejected or check-in window not open`);
      }

      this.logger.debug('findBooking: form submitted. Page should now show booking details.');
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
        await this._captureErrorScreenshot(this._currentRunId, `findBooking-${errorScreenshotType}-attempt${attempt}`).catch(() => { });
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
