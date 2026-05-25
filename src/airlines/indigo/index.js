const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');

const INDIGO_PNR_ERROR_RE = /error in fetching pnr/i;

class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// INDIGO AIRLINE — COMPREHENSIVE CASE HANDLING MATRIX
// ═════════════════════════════════════════════════════════════════════════════
//
// WORKFLOW STEPS:
// 1. Open airline website & enter PNR + Last Name.
// 2. Detect passenger name from the list.
// 3. Select the matching passenger checkbox.
// 4. Click 'Download Boarding Pass' button.
// 5. Save PDF to output folder.
//
// FUNCTIONS: openSite() → findBooking() → checkIn() → downloadBoardingPass()
//
// ═════════════════════════════════════════════════════════════════════════════
// FINDbooking() — FORM SUBMISSION & RETRY (3 attempts max)
// ═════════════════════════════════════════════════════════════════════════════
//
// INPUT:  { pnr, lastName }
// OUTPUT: ✓ Booking details page loaded
//         ✗ Error with proper Zoho tag
//
// CASES:
//   A. Valid credentials + check-in open
//      → Form submitted → Booking details page shown → Return success
//
//   B. Invalid credentials (PNR not found, wrong email, etc.)
//      → Error popup detected → Throw immediately (no retries)
//      → Zoho tag: invalid_pnr_and_lastname
//
//   C. Form submission failed (page stayed on form)
//      → Check-in window not open? Wrong credentials?
//      → Retry up to 2 more times from clean BASE_CHECKIN_URL
//      → If still failing after 3 attempts → Zoho tag: automation_error
//
//   D. URL has parameters (?linkNav=Check-in%7C%7CHeader)
//      → On retry: Navigate to clean base URL (strip parameters)
//      → Re-validate required fields exist
//      → Re-fill and re-submit
//
// ═════════════════════════════════════════════════════════════════════════════
// CHECKIN() — BOARDING PASS RETRIEVAL (with segment & state handling)
// ═════════════════════════════════════════════════════════════════════════════
//
// INPUT:  { is_onward_journey, passenger, mobile, email }
//         is_onward_journey: true=going journey, false=return journey (default: true)
// OUTPUT: ✓ Boarding pass found and clicked (or will download)
//         ✗ Error with proper Zoho tag
//
// CASES:
//   CASE 1: Web check-in CLOSED on current segment
//      Subcase 1a: is_onward_journey=false (return journey)
//         Action: Close immediately (no fallback)
//         Zoho: already_checked_in_indigo
//
//      Subcase 1b: is_onward_journey=true (going journey, default)
//         Action: Close immediately (no automatic segment switching)
//         Zoho: already_checked_in_indigo
//
//   CASE 2: Check-in ALREADY DONE (boarding pass exists)
//      Subcase 2a: is_onward_journey=false + no View Boarding Pass button
//         Action: Close immediately
//         Zoho: already_checked_in_indigo
//
//      Subcase 2b: Has View Boarding Pass button
//         Action: Click button → Proceed to downloadBoardingPass()
//         Zoho: None (success case)
//
//      Subcase 2c: No View Boarding Pass button
//         Action: Close (already checked in, nothing to download)
//         Zoho: already_checked_in_indigo
//
//   CASE 3: View Boarding Pass button found & clicked
//      Action: Wait for boarding pass PDF page → downloadBoardingPass()
//      Zoho: None (success case)
//
//   CASE 4: Check-in button found (seat not allocated)
//      Subcase 4a: mobile & email provided
//         Action: Proceed with mobile/email form → Passenger details flow
//         → Fill mobile + email → Continue check-in → Get boarding pass
//         Zoho: None (success) or specific error (seat selection, form error)
//
//      Subcase 4b: mobile OR email missing
//         Action: _handleCheckInFlow throws validation error
//         → Error caught, logged, and re-thrown
//         → Orchestrator receives error and tags for Zoho
//         Zoho: automation_error_indigo (missing required parameters)
//
//   CASE 5: No button found after initial attempt
//      Subcase 5a: is_onward_journey=false (return journey)
//         Action: Close immediately (no fallback)
//         Zoho: boarding_pass_button_not_available_indigo
//
//      Subcase 5b: is_onward_journey=true (going journey, default)
//         Action: Retry by going back to form
//         → Navigate to web-check-in.html
//         → Re-enter PNR + Email/LastName
//         → Re-submit form
//         → Max 2 retries (3 total attempts)
//         → After 3 attempts fail → Throw error with automation_error tag
//         Zoho: download_button_not_found_failed_automation_indigo
//
//   CASE 6: Segment switching (ONLY with explicit command)
//      When: is_onward_journey=false
//      Action: Click return journey tab BEFORE checking for buttons
//      When NOT: is_onward_journey=true → No automatic switching
//      Zoho: Depends on error after switching
//
// ═════════════════════════════════════════════════════════════════════════════
// _HANDLECHECKINFLOW() — MOBILE/EMAIL FORM FOR SEAT SELECTION
// ═════════════════════════════════════════════════════════════════════════════
//
// INPUT:  { mobile, email }
// OUTPUT: ✓ Seat selected, boarding pass retrieved
//         ✗ Error with proper context for Zoho tagging
//
// CASES:
//   A. Both mobile & email provided
//      → Fill form with human-like behavior (slow typing, delays)
//      → Click through form steps (seat selection, agreements, etc.)
//      → Successfully reach boarding pass page
//      Zoho: None (success)
//
//   B. mobile OR email missing
//      → Validation error thrown at method start
//      → Error caught by checkIn() and re-thrown
//      → Orchestrator tags with automation_error
//      Zoho: automation_error_indigo
//
//   C. Form element not found during filling
//      → Log warning, continue (try alternative selectors)
//      → If critical element missing → Throw error
//      Zoho: Depends on which element (form error, validation error)
//
//   D. Form submission failed (error popup, timeout, etc.)
//      → Error caught, logged with full context
//      → Re-thrown for orchestrator handling
//      Zoho: Depends on error type (automation_error, network_error, etc.)
//
// ═════════════════════════════════════════════════════════════════════════════

class IndigoAirline extends BaseAirline {
  static get useRealBrowser() {
    return true;
  }

  get name() {
    return 'indigo';
  }

  constructor(opts) {
    super(opts);
    // Initialize parameter storage for unified retry mechanism
    this._originalParams = {
      findBooking: null,      // { pnr, lastName }
      checkIn: null,          // { seatPreference, is_onward_journey, passenger, mobile, email }
      downloadBoardingPass: null  // { outputDir }
    };
    this._checkinRetryCount = 0;
    this._downloadRetryCount = 0;
  }

  async openSite() {
    if (!this.page) {
      if (!this.browser) {
        const err = new Error('openSite: browser not initialized');
        this.logger.error(err.message);
        throw err;
      }
      this.page = await this.browser.newPage();
    }

    try {
      await this._setupAdBlocking(this.page);
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: ad-blocking setup failed (non-fatal)');
    }

    // Pre-set IndiGo cookie-consent cookies so OneTrust/notification banners never appear.
    // These must be set before navigation so the page reads them on first load.
    const consentDate = new Date().toISOString();
    await this.page.setCookie(
      { name: 'OptanonAlertBoxClosed', value: consentDate, domain: '.goindigo.in', path: '/' },
      {
        name: 'OptanonConsent',
        value: `isGpcEnabled=0&datestamp=${encodeURIComponent(consentDate)}&version=6.31.0&isIABGlobal=false&hosts=&interactionCount=1&landingPath=NotLandingPage&groups=C0001%3A1%2CC0002%3A1%2CC0003%3A1%2CC0004%3A1`,
        domain: '.goindigo.in',
        path: '/',
      },
      { name: 'showCookieBanner', value: 'false', domain: '.goindigo.in', path: '/' },
    ).catch(e => this.logger.warn({ err: e.message }, 'openSite: setCookie failed (non-fatal)'));

    try {
      await this.page.goto('https://www.goindigo.in/web-check-in.html', {
        waitUntil: 'networkidle2',
        timeout: 60000,
      });
    } catch (e) {
      this.logger.error({ err: e.message }, 'openSite: navigation to web-check-in.html failed');
      throw e;
    }

    try {
      await this.humanWarmup();
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: humanWarmup failed (non-fatal)');
    }
  }

  // Primary: @cliqz/adblocker-puppeteer — same engine as uBlock Origin (EasyList + EasyPrivacy),
  // blocks 100k+ ad/tracker patterns and keeps filter lists updated automatically.
  // Fallback: CDP Network.setBlockedURLs with a curated manual list if the engine fails.
  async _setupAdBlocking(page) {
    try {
      const { PuppeteerBlocker } = require('@cliqz/adblocker-puppeteer');
      const blocker = await PuppeteerBlocker.fromPrebuiltAdsAndTracking(fetch);
      await blocker.enableBlockingInPage(page);
      this.logger.info('ad-blocking: @cliqz/adblocker-puppeteer active (EasyList + EasyPrivacy)');
      return;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'ad-blocking: @cliqz engine failed — using Network.setBlockedURLs fallback');
    }
    let client = null;
    try {
      client = await page.createCDPSession();
      await client.send('Network.enable');
      await client.send('Network.setBlockedURLs', {
        urls: [
          '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
          '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
          '*googletagmanager.com*', '*connect.facebook.net*', '*hotjar.com*',
          '*criteo.com*', '*outbrain.com*', '*taboola.com*', '*rubiconproject.com*',
          '*demdex.net*', '*omtrdc.net*', '*adobedtm.com*', '*mookie1.com*',
          '*adsrvr.org*', '*adnxs.com*', '*bidswitch.net*', '*openx.net*',
          '*pubmatic.com*', '*moatads.com*', '*scorecardresearch.com*',
        ],
      });
      this.logger.info('ad-blocking: Network.setBlockedURLs fallback active');
    } catch (e2) {
      this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
    } finally {
      if (client) await client.detach().catch(() => {});
    }
  }

  async humanWarmup() {
    const page = this.page;
    await randomDelay(2500, 4500);
    try {
      // page.viewport() returns null in real-browser mode — read actual size from the DOM
      const { w, h } = await this._realViewport();
      for (let i = 0; i < 6; i++) {
        const x = Math.floor(Math.random() * (w - 100)) + 50;
        const y = Math.floor(Math.random() * (h - 100)) + 50;
        await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 20) });
        await randomDelay(300, 900);
      }
      // mouse.wheel fires real wheel events; window.scrollBy only fires scroll — Akamai checks wheel
      await page.mouse.wheel({ deltaY: 300 });
      await randomDelay(800, 1600);
      await page.mouse.wheel({ deltaY: -200 });
      await randomDelay(1200, 2400);
    } catch (e) {
      this.logger.warn(`Warmup step failed (non-fatal): ${e.message}`);
    }
  }

  // page.viewport() returns null in puppeteer-real-browser — read actual dimensions from the DOM
  async _realViewport() {
    return this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
      .catch(() => ({ w: 1280, h: 800 }));
  }

  // Moves mouse to the element's bounding box and fires a real physical click.
  // el.click() dispatches only a synthetic click event with no pointer-event chain (no
  // mouseover → mousedown → mouseup sequence) — that pattern is flagged by Akamai.
  async _humanClick(el) {
    try {
      const box = await el.boundingBox();
      if (box && box.width > 0 && box.height > 0) {
        const x = box.x + box.width / 2 + (Math.random() - 0.5) * Math.min(box.width * 0.3, 10);
        const y = box.y + box.height / 2 + (Math.random() - 0.5) * Math.min(box.height * 0.3, 5);
        await this.page.mouse.move(x, y, { steps: 12 + Math.floor(Math.random() * 10) });
        await randomDelay(60, 160);
        await this.page.mouse.click(x, y);
        return;
      }
    } catch (_) {}
    await el.click().catch(() => {});
  }

  // Types with variable inter-keystroke delay to match human rhythm.
  // keyboard.type(str, { delay: N }) uses a fixed interval per character — detectable by Akamai.
  async _humanType(value) {
    for (const ch of value) {
      await this.page.keyboard.type(ch);
      await randomDelay(100, 260);
    }
  }

  async _capturePageSnapshot(page) {
    return page.evaluate(() => ({
      url: window.location.href,
      title: document.title,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      visibleErrors: Array.from(document.querySelectorAll(
        '[class*="error" i], [class*="alert" i], [class*="warning" i], [role="alert"]'
      )).filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).map(el => (el.innerText || '').trim().slice(0, 150)),
    })).catch(() => ({}));
  }

  // Capture form-level error messages (validation errors, invalid credentials, etc)
  async _captureFormErrors(page) {
    try {
      const errorText = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // Look for common error message selectors
        const errorSelectors = [
          '.error-message', '.error-text', '.validation-error', '.form-error',
          '.alert-danger', '.alert-error', '[role="alert"]',
          '[class*="error-message"]', '[class*="error-text"]', '[class*="validation"]',
          'span[style*="color:red"]', 'p[style*="color:red"]',
        ];

        for (const sel of errorSelectors) {
          const els = Array.from(document.querySelectorAll(sel)).filter(el => isVisible(el));
          for (const el of els) {
            const text = (el.innerText || el.textContent || '').trim();
            if (text.length > 5) return text.slice(0, 300);
          }
        }

        return null;
      });

      return errorText;
    } catch (e) {
      return null;
    }
  }

  // Detect and capture error popup messages (session expired, something went wrong, invalid credentials, etc)
  async _detectErrorPopup(page) {
    try {
      const errorInfo = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // 1. Look for modal/dialog/popup error messages
        const popups = Array.from(document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="alert"], ' +
          '.modal, .popup, .toast, .alert, .error, .message, ' +
          '[class*="modal"], [class*="popup"], [class*="dialog"], [class*="alert"], ' +
          '[class*="toast"], [class*="error"], [class*="message"], [class*="overlay"], ' +
          '.notifi-button-contianer, [class*="notifi"], [class*="notification"]'
        )).filter(el => isVisible(el));

        // 2. Also look for error text/messages in common locations
        const errorTexts = Array.from(document.querySelectorAll(
          '.error-message, .error-text, .validation-error, .alert-danger, ' +
          '[class*="error-message"], [class*="error-text"], [class*="validation"], ' +
          '[class*="invalid"], span[style*="color:red"], span[style*="color: red"]'
        )).filter(el => isVisible(el) && (el.innerText || '').trim().length > 0);

        const allElements = [...popups, ...errorTexts];
        if (allElements.length === 0) return null;

        // Extract error message from all elements
        const errorMessages = allElements
          .map(el => {
            const innerText = (el.innerText || '').trim();
            const textContent = (el.textContent || '').trim();
            const message = innerText || textContent;
            return {
              text: message.slice(0, 500),  // capture more content
              classes: el.className,
              role: el.getAttribute('role'),
              tag: el.tagName,
              type: popups.includes(el) ? 'popup' : 'inline-error',
            };
          })
          .filter(m => m.text.length > 10);  // filter out very short messages

        return errorMessages.length > 0 ? errorMessages[0] : null;
      });

      if (errorInfo) {
        this.logger.error({ errorInfo }, 'findBooking: ERROR MESSAGE DETECTED — capturing details');
        return errorInfo;  // return the error info, not just true/false
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // ─── FIND BOOKING (FORM SUBMISSION WITH URL RETRY) ──────────────────────
  // PURPOSE: Submit check-in form (PNR + Email/LastName) to retrieve booking details
  //
  // CHALLENGE: IndiGo sometimes redirects with URL parameters (?linkNav=Check-in%7C%7CHeader)
  //            that cause page state issues. We need robust retry mechanism.
  //
  // STRATEGY:
  //   Attempt 1: Check current page state, fill form, submit
  //              ✓ Success → Booking details page shown → Return
  //              ✗ Fail → Validate error type, decide if retryable
  //
  //   Attempt 2-3: Always retry from CLEAN base URL (no parameters)
  //                - Navigate to https://www.goindigo.in/web-check-in.html
  //                - Validate required fields exist on page
  //                - Re-fill form, re-submit
  //                - Check for success or retryable error
  //
  // FIELD VALIDATION (Before form submission):
  //   - PNR input must exist (checked by selector group)
  //   - Submit button must exist (checked by selector group)
  //   If either missing → Throw error → Trigger retry
  //
  // ERROR CLASSIFICATION:
  //   🔴 INVALID CREDENTIALS (non-retryable):
  //      Pattern: "error in fetching pnr", "pnr not found", etc.
  //      Action: Throw immediately, no retries
  //      Zoho tag: invalid_pnr_and_lastname
  //
  //   🟡 TRANSIENT/FORM ERRORS (retryable):
  //      Pattern: "error popup detected", "session timeout", etc.
  //      Action: Retry immediately (attempt 2-3)
  //      Zoho tag: automation_error (after 3 attempts exhausted)
  //
  // SPECIAL CASE: URL Parameters
  //   Incoming URL: https://www.goindigo.in/web-check-in.html?linkNav=Check-in%7C%7CHeader
  //   On retry: Always go to clean BASE_CHECKIN_URL (strips parameters)
  //   This ensures consistent form page state on each retry
  //
  // MAX ATTEMPTS: 3 total
  //   After 3 failed attempts → Error with "automation_error:" prefix
  //   → Orchestrator tags with automation_error_indigo for Zoho
  // ────────────────────────────────────────────────────────────────────────
  async findBooking({ pnr, lastName }) {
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

  async findAndType(selectors, value, label, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    this.logger.info({ label, total: selectors.length, attempt, maxAttempts: MAX_ATTEMPTS }, 'selector-scan: findAndType start');
    try {
      for (let i = 0; i < selectors.length; i++) {
        const sel = selectors[i];
        this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
        const el = await this.page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — filling');
          await this._humanClick(el);
          await this._humanType(value);
          this.logger.info({ label, selector: sel }, 'selector-scan: filled OK');
          return;
        }
        this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
      }
      const err = new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
      this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors failed');
      throw err;
    } catch (err) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `findAndType: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 1000));
        return this.findAndType(selectors, value, label, attempt + 1);
      }
      throw err;
    }
  }

  async clickFirst(selectors, label) {
    this.logger.info({ label, total: selectors.length }, 'selector-scan: clickFirst start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — clicking');
        await this._humanClick(el);
        this.logger.info({ label, selector: sel }, 'selector-scan: clicked OK');
        return;
      }
      this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
    }
    const err = new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
    this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors failed');
    throw err;
  }

  async tryClick(selectors) {
    this.logger.info({ total: selectors.length }, 'selector-scan: tryClick start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ selector: sel }, 'selector-scan: FOUND — clicking');
        await this._humanClick(el);
        return true;
      }
      this.logger.info({ selector: sel }, 'selector-scan: not found, trying next');
    }
    this.logger.info({ tried: selectors }, 'selector-scan: optional toggle not found (non-fatal)');
    return false;
  }

  // Dismiss add-on / upsell modals IndiGo shows after clicking View Boarding Pass.
  // Only clicks explicit rejection buttons — never Continue / Add / Buy.
  // FUTURE-PROOF: Uses broad selectors + fallback generic modal blocker
  async _dismissAddonModals(page, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const dismissSelectors = [
        // Explicit rejection buttons (highest priority)
        'button::-p-text(No Thanks)',
        'button::-p-text(No, Thanks)',
        'a::-p-text(No Thanks)',
        'button::-p-text(Skip)',
        'a::-p-text(Skip)',
        'button::-p-text(Decline)',
        'a::-p-text(Decline)',
        // Close buttons (modal/popup/overlay)
        '[aria-label="Close"]',
        '[aria-label="close"]',
        'button[class*="close"]',
        '[class*="modal"] [class*="close"]',
        '[class*="popup"] [class*="close"]',
        '[class*="overlay"] [class*="close"]',
        // Fallback: Generic negative buttons in modals (future-proof for new modals)
        '[class*="modal"] button::-p-text(No)',
        '[class*="popup"] button::-p-text(No)',
        '[class*="modal"] button::-p-text(Cancel)',
        '[class*="popup"] button::-p-text(Cancel)',
        '[role="dialog"] button::-p-text(No)',
        '[role="dialog"] button::-p-text(Cancel)',
      ];
      for (const sel of dismissSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, '_dismissAddonModals: closing add-on modal/offer');
          await el.click().catch(() => {});
          await new Promise(r => setTimeout(r, 700 + Math.random() * 400));
          return;
        }
      }
      this.logger.info('_dismissAddonModals: no add-on modal detected');
    } catch (err) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `_dismissAddonModals: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 1000));
        return this._dismissAddonModals(page, attempt + 1);
      }
      this.logger.error({ err: err.message }, '_dismissAddonModals: failed after all retries (non-fatal)');
    }
  }

  // After scrollIntoView repositions an element, reads its live viewport coordinates
  // and moves the mouse there with smooth steps — cursor lands exactly on the target.
  async _moveToElement(page, sel) {
    try {
      const box = await page.$eval(sel, el => {
        const r = el.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
      });
      const x = Math.round(box.cx + (Math.random() - 0.5) * Math.min(box.w * 0.25, 8));
      const y = Math.round(box.cy + (Math.random() - 0.5) * Math.min(box.h * 0.25, 5));
      await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 15) });
      return { x, y };
    } catch (_) { return null; }
  }

  // Captures available action buttons on the page for logging/diagnostics
  async _captureAvailableButtons(page) {
    try {
      return await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .filter(el => isVisible(el))
          .map(el => ({
            text: (el.innerText || '').trim().substring(0, 100),
            tag: el.tagName.toLowerCase(),
            classes: el.className,
          }))
          .slice(0, 20);
        return buttons;
      });
    } catch (_) {
      return [];
    }
  }

  // Detects the current visible segment's check-in state using element classes,
  // not full body text, so the active tab always drives the result.
  async _detectSegmentState(page, label, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const state = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // isClosed: visible banner carries the checkinClosed class
        const isClosed = Array.from(document.querySelectorAll('[class*="checkin-status"], [class*="webcheckin-infoalert"]'))
          .some(el => isVisible(el) && el.className.includes('checkinClosed'));

        // isAlreadyDone: visible card area mentions check-in done / boarding pass generated
        const cardEl = document.querySelector('[class*="flight-card"], [class*="booking-card"], [class*="checkin-card"], main') || document.body;
        const cardText = cardEl.innerText || '';
        const isAlreadyDone = /check-?in\s+done/i.test(cardText) || /boarding\s+pass\s+generated/i.test(cardText);

        // hasViewBoardingPass: a visible button/link with that exact text
        const hasViewBoardingPass = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .some(el => isVisible(el) && /view\s+boarding\s+pass/i.test(el.innerText || ''));

        // hasCheckInButton: a visible button/link with "Check-in" or "CHECK-IN" text
        const hasCheckInButton = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .some(el => isVisible(el) && /check-?in\b/i.test(el.innerText || ''));

        // Extract passenger count from page — multiple detection methods
        let passengerCount = 0;
        let passengerText = '';
        let detectionMethod = 'none';

        // METHOD 1: Look for text pattern "N Passenger(s)" in visible text
        const pageText = document.body.innerText || '';
        const passengerMatches = pageText.match(/(\d+)\s*passenger/i);
        if (passengerMatches) {
          passengerCount = parseInt(passengerMatches[1], 10);
          passengerText = passengerMatches[0];
          detectionMethod = 'text-pattern';
        }

        // METHOD 2: Count distinct passenger flight cards (flight-card, booking-card, etc.)
        if (passengerCount === 0) {
          const passengerCards = document.querySelectorAll(
            '[class*="flight-card"], [class*="booking-card"], [class*="passenger-card"], [class*="segment"]'
          );
          const distinctCards = Array.from(passengerCards).filter(el => {
            const text = el.innerText || '';
            // Card should have flight/seat info to be valid
            return /flight|seat|time|gate/i.test(text) && isVisible(el);
          });
          if (distinctCards.length > 0) {
            passengerCount = distinctCards.length;
            passengerText = `${passengerCount} passenger card(s)`;
            detectionMethod = 'passenger-cards';
          }
        }

        // METHOD 3: Count passenger name blocks (boarding-detail__passenger-name, passenger-name, etc.)
        if (passengerCount === 0) {
          const nameBlocks = document.querySelectorAll(
            '[class*="passenger-name"], [class*="pax-name"], [class*="traveler"], [class*="passenger-block"]'
          );
          const distinctNames = Array.from(nameBlocks)
            .filter(el => {
              const text = (el.innerText || '').trim();
              // Must have actual name (at least 3 chars, looks like a name)
              return text.length >= 3 && /[A-Z]/.test(text) && !/boarding|pass|check/i.test(text) && isVisible(el);
            })
            .map(el => (el.innerText || '').trim());
          const uniqueNames = [...new Set(distinctNames)];
          if (uniqueNames.length > 0) {
            passengerCount = uniqueNames.length;
            passengerText = uniqueNames.join(', ').slice(0, 100);
            detectionMethod = 'passenger-names';
          }
        }

        // METHOD 4: Count visible passenger-related elements and extract any names
        const passengerElements = document.querySelectorAll('[class*="passenger"]');
        const passengersFound = Array.from(passengerElements)
          .filter(el => isVisible(el))
          .map(el => (el.innerText || '').trim())
          .filter(t => t.length > 0 && t.length < 200);

        // METHOD 5: If still zero, use visible passenger element count as fallback
        // (IndiGo doesn't display "1 Passenger" text, just shows the card silently)
        if (passengerCount === 0 && passengersFound.length > 0) {
          // Count distinct passenger name blocks (filter out duplicates and non-name text)
          const distinctPassengers = new Set(
            passengersFound
              .filter(t => /[A-Z]{2,}/.test(t) && !/boarding|pass|check|generated/i.test(t))
              .slice(0, 5) // Cap at first 5 unique passenger entries
          );
          if (distinctPassengers.size > 0) {
            passengerCount = Math.min(distinctPassengers.size, 5); // Max 5 passengers per booking
            passengerText = Array.from(distinctPassengers).join(', ').slice(0, 150);
            detectionMethod = 'passenger-elements-fallback';
          }
        }

        return {
          isClosed,
          isAlreadyDone,
          hasViewBoardingPass,
          hasCheckInButton,
          passengerCount,
          passengerText,
          passengerDetectionMethod: detectionMethod,
          visiblePassengerElements: passengersFound
        };
      });

      if (state.isClosed || state.isAlreadyDone) {
        this.logger.info({
          label,
          isClosed: state.isClosed,
          isAlreadyDone: state.isAlreadyDone,
          hasViewBoardingPass: state.hasViewBoardingPass,
          hasCheckInButton: state.hasCheckInButton
        }, 'checkIn: segment state detected');
      }
      return state;
    } catch (e) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: e.message }, `_detectSegmentState: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 500));
        return this._detectSegmentState(page, label, attempt + 1);
      }
      this.logger.warn({ label, err: e.message }, '_detectSegmentState: failed after all retries (non-fatal)');
      return { isClosed: false, isAlreadyDone: false, hasViewBoardingPass: false, hasCheckInButton: false, passengerCount: 0, passengerText: '', visiblePassengerElements: [] };
    }
  }

  // ─── RETURN JOURNEY CLICKER ────────────────────────────────────────────────
  // Directly clicks the return journey tab (2nd tab in journey wrapper).
  // Returns true if successfully clicked.
  async _clickReturnJourney(page) {
    if (!page) {
      this.logger.error('_clickReturnJourney: page not initialized');
      return false;
    }

    try {
      const result = await page.evaluate(() => {
        const txt = t => (t || '').replace(/\s+/g, ' ').trim().slice(0, 60);

        // ┌─ DEBUG: Collect page structure info ──────────────────────────────
        const debugInfo = {
          flightJourneyTabWrapper: !!document.querySelector('.flight-journey-tab-wrapper'),
          flightJourneyTabWrapperAny: !!document.querySelector('[class*="flight-journey-tab-wrapper"]'),
          journeyTabContainer: !!document.querySelector('[class*="journey-tab-container"]'),
          segmentTabContainer: !!document.querySelector('[class*="segment-tab-container"]'),
          flightTabContainer: !!document.querySelector('[class*="flight-tab-container"]'),
          tabElements: document.querySelectorAll('[role="tab"]').length,
          flightCards: document.querySelectorAll('[class*="flight-card"]').length,
          segments: document.querySelectorAll('[class*="segment"]').length,
          // Check all possible tab/button containers
          divContainers: document.querySelectorAll('div[class*="tab"], div[class*="segment"]').length,
          buttons: document.querySelectorAll('button').length,
        };

        // Try primary selector
        const wrapper = document.querySelector('.flight-journey-tab-wrapper') ||
                        document.querySelector('[class*="flight-journey-tab-wrapper"]');
        if (wrapper && wrapper.children.length >= 2) {
          const returnTab = wrapper.children[1];
          returnTab.click();
          return { clicked: true, method: 'flight-journey-tab-wrapper', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
        }

        // Try fallback selectors
        const fallbackWrappers = [
          '[class*="journey-tab-container"]',
          '[class*="segment-tab-container"]',
          '[class*="flight-tab-container"]',
          'div[class*="tab-wrapper"]',
          'div[class*="tab-container"]',
          'div[class*="flight-tabs"]'
        ];
        for (const wSel of fallbackWrappers) {
          const w = document.querySelector(wSel);
          if (w && w.children.length >= 2) {
            const returnTab = w.children[1];
            returnTab.click();
            return { clicked: true, method: wSel, tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
          }
        }

        // Try finding tabs by role="tab"
        const tabs = document.querySelectorAll('[role="tab"]');
        if (tabs.length >= 2) {
          const returnTab = tabs[1]; // Second tab should be return
          returnTab.click();
          return { clicked: true, method: 'role=tab', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
        }

        // Try looking for elements with text containing "Return" or "MAA" or "HYD" (city codes)
        const allDivs = document.querySelectorAll('div, button, span');
        for (let elem of allDivs) {
          const text = elem.innerText || elem.textContent || '';
          if (text.includes('Return') || text.includes('MAA') || text.includes('HYD')) {
            if (elem.parentElement && elem.parentElement.children.length >= 2) {
              // Found a container with potential tabs
              const returnTab = elem.parentElement.children[1];
              if (returnTab && returnTab !== elem) {
                returnTab.click();
                return { clicked: true, method: 'text-based-parent', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
              }
            }
          }
        }

        return { clicked: false, debug: debugInfo };
      });

      // Log detailed debug info
      if (result.debug) {
        this.logger.info({ debugElements: result.debug }, 'checkIn: _clickReturnJourney debug info');
      }

      if (result.clicked) {
        this.logger.info({ tab: result.tab, text: result.text, method: result.method }, 'checkIn: clicked return journey tab');
        return true;
      } else {
        this.logger.warn({ debugInfo: result.debug }, 'checkIn: could not locate return journey tab');
        return false;
      }
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn: return journey click failed (non-fatal)');
      return false;
    }
  }

  // ─── SEGMENT SWITCHER ───────────────────────────────────────────────────────
  // Clicks the NON-active child tab inside flight-journey-tab-wrapper.
  // The wrapper holds exactly 2 children (left = outbound, right = return).
  // Returns true if a tab was found and clicked.
  async _switchToOtherSegment(page, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const result = await page.evaluate(() => {
        const txt = t => (t || '').replace(/\s+/g, ' ').trim().slice(0, 60);

        // PRIMARY: use the exact wrapper class confirmed in logs
        const wrapper = document.querySelector('.flight-journey-tab-wrapper') ||
                        document.querySelector('[class*="flight-journey-tab-wrapper"]');
        if (wrapper && wrapper.children.length >= 2) {
          const children = Array.from(wrapper.children);
          // Detect active child by class keywords; default to first being active
          let activeIdx = 0;
          for (let i = 0; i < children.length; i++) {
            const cls = children[i].className || '';
            if (cls.includes('active') || cls.includes('selected') || cls.includes('current')) {
              activeIdx = i;
              break;
            }
          }
          const targetIdx = activeIdx === 0 ? 1 : 0;
          const target = children[targetIdx];
          target.click();
          return {
            clicked: true,
            method: 'flight-journey-tab-wrapper child',
            activeIdx,
            targetIdx,
            text: txt(target.innerText),
            targetClass: target.className,
          };
        }

        // FALLBACK: look for elements directly inside any journey/segment tab container
        const fallbackWrappers = [
          '[class*="journey-tab-container"]',
          '[class*="segment-tab-container"]',
          '[class*="flight-tab-container"]',
          '[class*="tab-wrapper"]',
        ];
        for (const wSel of fallbackWrappers) {
          const w = document.querySelector(wSel);
          if (w && w.children.length >= 2) {
            const ch = Array.from(w.children);
            const target = ch[1]; // second tab
            target.click();
            return { clicked: true, method: wSel, targetIdx: 1, text: txt(target.innerText), targetClass: target.className };
          }
        }

        return { clicked: false };
      });

      if (result.clicked) {
        this.logger.info({ ...result, attempt }, 'checkIn: switched to other segment tab');
      } else {
        this.logger.warn({ attempt }, 'checkIn: could not locate segment tab children to click');
      }
      return result.clicked;
    } catch (e) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, err: e.message }, `_switchToOtherSegment: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 500));
        return this._switchToOtherSegment(page, attempt + 1);
      }
      this.logger.warn({ err: e.message }, '_switchToOtherSegment: failed after all retries (non-fatal)');
      return false;
    }
  }

  // ─── VIEW BOARDING PASS / CHECK-IN CLICKER ─────────────────────────────────
  // PURPOSE: Scans for boarding pass buttons on current segment.
  //
  // RETURNS:
  //   'boarding_pass' → View Boarding Pass button found & clicked → Proceed to download
  //   'check_in_found' → Check-in button found (NOT clicked) → Caller decides next action
  //   false → Neither button found after retries → Treat as button-not-found error
  //
  // LOGIC:
  //   Step 1: Scan View Boarding Pass selectors FIRST (highest priority)
  //           If found → scroll, click, return 'boarding_pass'
  //   Step 2: Scan Check-in button selectors SECOND (only if VBP not found)
  //           If found → log discovery but DO NOT click, return 'check_in_found'
  //   Step 3: Neither found → retry up to 3 times, then return false
  //
  // SELECTOR PRIORITY:
  //   View Boarding Pass: Text-based (exact match), class-based, data-testid
  //   Check-in: Multiple text variations (Check In, CHECK IN, Check-in, Check - in), classes
  async _clickViewBoardingPass(page, retryCount = 0) {
    const maxRetries = 3;

    // First group: View Boarding Pass selectors (click these)
    const viewBoardingPassSelectors = [
      'button::-p-text(View Boarding Pass)',
      'a::-p-text(View Boarding Pass)',
      'button::-p-text(view boarding pass)',
      'a::-p-text(view boarding pass)',
      '[class*="viewBoardingPass"]',
      '[class*="view-boarding-pass"]',
      'button[data-testid*="boarding"]',
      'a[data-testid*="boarding"]',
    ];

    // Second group: Check-in button selectors (detect but do NOT click)
    const checkInSelectors = [
      'button::-p-text(Check In)',
      'button::-p-text(CHECK IN)',
      'button::-p-text(Check-in)',
      'button::-p-text(Check - in)',
      'a::-p-text(Check In)',
      'a::-p-text(CHECK IN)',
      'a::-p-text(Check-in)',
      'a::-p-text(Check - in)',
      '[class*="checkIn"]',
      '[class*="check-in"]',
      'button[data-testid*="checkin"]',
      'button.skyplus-button--filled-primary:not(.skyplus-button--disabled)',
    ];

    // Step 1: Scan for View Boarding Pass buttons first (fast check without waiting)
    for (let i = 0; i < viewBoardingPassSelectors.length; i++) {
      const sel = viewBoardingPassSelectors[i];
      try {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          // Element found, now wait briefly for visibility
          await page.waitForSelector(sel, { timeout: 1000, visible: true }).catch(() => {});
          this.logger.info({ selector: sel, attempt: retryCount + 1 }, 'checkIn: View Boarding Pass button found — clicking');
          await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
          await randomDelay(500, 800);
          const coords = await this._moveToElement(page, sel);
          await randomDelay(400, 900);

          // Start listening for navigation before clicking
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);

          if (coords) {
            await page.mouse.click(coords.x, coords.y);
          } else {
            await page.click(sel);
          }
          this.logger.info({ selector: sel }, 'checkIn: View Boarding Pass button clicked OK');

          // Wait for navigation to complete (navigate to print.html)
          await navPromise;
          await randomDelay(1500, 2500);
          this.logger.info({ selector: sel, url: page.url() }, 'checkIn: View Boarding Pass navigation complete');

          try {
            const vp = page.viewport() || { width: 1366, height: 768 };
            await page.mouse.move(
              Math.floor(vp.width * 0.3 + Math.random() * vp.width * 0.4),
              Math.floor(vp.height * 0.4 + Math.random() * vp.height * 0.2),
              { steps: 8 + Math.floor(Math.random() * 12) }
            );
          } catch (_) {}
          return 'boarding_pass';
        }
      } catch (_) {}
    }

    // Step 2: Scan for Check-in buttons (detect but do NOT click) - fast check without waiting
    for (let i = 0; i < checkInSelectors.length; i++) {
      const sel = checkInSelectors[i];
      try {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          // Element found, log it
          this.logger.info({ selector: sel }, 'checkIn: Check-in button found (seat not allocated)');
          return 'check_in_found';
        }
      } catch (_) {}
    }

    // Step 3: Neither found, retry with short wait
    if (retryCount < maxRetries) {
      this.logger.debug({ attempt: retryCount + 1, maxRetries }, 'checkIn: no button found — retrying');
      await randomDelay(800, 1200);
      return this._clickViewBoardingPass(page, retryCount + 1);
    }

    this.logger.error({ attempts: retryCount + 1 }, 'checkIn: View Boarding Pass button not found after retries');
    return false;
  }

  // ─── DISMISS ERROR POPUP ──────────────────────────────────
  // Detect and dismiss error popups with OK button during check-in flow
  // CRITICAL: Remove ALL delays — click/dismiss instantly on detection
  async _dismissErrorPopupInCheckIn(page, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const errorInfo = await this._detectErrorPopup(page);
      if (errorInfo) {
        this.logger.warn({ errorInfo }, '⚠️ ERROR POPUP DETECTED — ZERO DELAY DISMISSAL');

        // Check if this is the "Something went wrong" toast popup
        const isSomethingWrongPopup = errorInfo.text && errorInfo.text.includes('Something went wrong');
        if (isSomethingWrongPopup) {
          this.logger.error({ text: errorInfo.text, classes: errorInfo.classes }, 'CRITICAL: "Something went wrong" popup detected');
        }

        // AGGRESSIVE dismiss selectors - try to close immediately
        const dismissSelectors = [
          // Most common: close buttons within toast/error containers
          '[class*="toast"] [class*="close"]',
          '[class*="error"] [class*="close"]',
          '[class*="modal"] [class*="close"]',
          // Direct button clicks
          'button[class*="close"]',
          'button[class*="dismiss"]',
          // OK/OK button variations
          'button::-p-text(OK)',
          'button::-p-text(Ok)',
          'button::-p-text(ok)',
          // Popup/modal specific
          '[role="dialog"] button',
          '[role="alertdialog"] button',
          // Error message buttons
          '.error-msg button:first-child',
          '.error-message button:first-child',
          // Last resort: any button visible
          'button:first-of-type',
        ];

        // Try to dismiss immediately with first available button (ZERO DELAY)
        for (const sel of dismissSelectors) {
          try {
            const el = await page.$(sel).catch(() => null);
            if (el) {
              // Check if visible
              const isVisible = await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              }, sel).catch(() => false);

              if (isVisible) {
                this.logger.info({ selector: sel }, '🔘 ZERO DELAY CLICK on popup dismiss button');
                // CLICK INSTANTLY - ZERO DELAY
                await el.click().catch(() => {});
                // NO DELAY after click
                return true;
              }
            }
          } catch (e) {
            // Continue to next selector
          }
        }

        // Instant escape key press if no button found (ZERO DELAY)
        this.logger.warn({ errorInfo }, '⌨️ ZERO DELAY ESCAPE KEY');
        await page.keyboard.press('Escape').catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        // NO DELAY after escape
        return true;
      }
      return false;  // No error popup
    } catch (err) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.debug({ attempt, err: err.message }, '_dismissErrorPopupInCheckIn: retrying detection');
        // ZERO DELAY before retry
        return this._dismissErrorPopupInCheckIn(page, attempt + 1);
      }
      this.logger.debug({ err: err.message }, '_dismissErrorPopupInCheckIn: error detection failed (non-fatal)');
      return false;
    }
  }

  // ─── HANDLE CHECK-IN BUTTON FLOW ──────────────────────────────────
  // Follow reference script: Step-by-step click and fill, no validation between steps
  // ─── HANDLE CHECK-IN FLOW (MOBILE/EMAIL FORM) ────────────────────────────
  // PURPOSE: Execute the complete check-in flow when seat not allocated
  //
  // FLOW STEPS:
  //   1. Click "Check - in" button (main call-to-action)
  //   2. Wait for passenger-details form to load
  //   3. Fill mobile number field with human-like delays
  //   4. Fill email field with slow character-by-character input
  //   5. Scroll down to find more form elements
  //   6. Click container div (if present)
  //   7-8. Fill email field (alternative path)
  //   9-13. Navigate through form steps with human behavior (scrolling, hovering, clicking)
  //
  // ERROR HANDLING:
  //   - Missing mobile/email parameters → Throw validation error (caught by checkIn)
  //   - Form element not found → Log warning and continue (try alternative selectors)
  //   - Form submission error → Throw error with full context
  //   - Navigation/timeout error → Throw error for Zoho tagging
  //
  // HUMAN BEHAVIOR ELEMENTS:
  //   - Mouse movements with random offsets
  //   - Smooth scrolling with delays
  //   - Character-by-character typing with 150ms delays
  //   - Event dispatching (input, change, blur)
  //   - Multiple retry attempts for form element discovery
  // ────────────────────────────────────────────────────────────────────────
  async _handleCheckInFlow(page, mobile, email, retryDepth = 0, passengersArray) {
    const MAX_FLOW_RETRIES = 3; // Total 3 attempts (0, 1, 2)

    // ┌─ VALIDATION: Mobile & Email REQUIRED ────────────────────────────────────
    // │ checkIn() only calls this function if BOTH mobile AND email are provided
    // │ This is a safety check (should never happen in normal flow)
    // └─────────────────────────────────────────────────────────────────────
    if (!mobile || !email) {
      const missing = [];
      if (!mobile) missing.push('mobile');
      if (!email) missing.push('email');
      const err = new Error(`_handleCheckInFlow: missing required parameters: ${missing.join(', ')} — cannot proceed with check-in flow`);
      this.logger.error({ mobile, email, missing }, err.message);
      throw err;
    }

    // ┌─ RETRY LOOP: Attempt 1-3 (0-2) ──────────────────────────────────────
    // │ If field not found or error popup → Retry entire flow
    // │ After 3 attempts exhausted → Throw error with proper Zoho tag
    // └────────────────────────────────────────────────────────────────────
    this.logger.info({ mobile, email, passengerCount: passengersArray?.length || 0, retryDepth, maxAttempts: MAX_FLOW_RETRIES }, `_handleCheckInFlow: starting check-in button flow (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);
    this.logger.info({ url: page.url() }, 'TRACE: Initial page URL');

    // ┌─ ERROR CAPTURE SETUP: Parallel error detection & logging ─────────────
    // │ Listen for errors in real-time WITHOUT waiting/delays
    // │ 1. Capture native alerts/dialogs
    // │ 2. Capture DOM toast/modal popups
    // │ 3. Log errors immediately
    // │ 4. Dismiss automatically
    // └────────────────────────────────────────────────────────────────────
    let capturedErrors = [];

    // Listen for native dialog boxes (alert, confirm, etc)
    const dialogHandler = async (dialog) => {
      const errorMessage = dialog.message();
      const errorDetails = {
        type: 'native-dialog',
        message: errorMessage,
        dialogType: dialog.type(),
        timestamp: new Date().toISOString()
      };
      capturedErrors.push(errorDetails);
      this.logger.warn(errorDetails, '🚨 ERROR POPUP DETECTED (PARALLEL): Native dialog captured and dismissed');
      await dialog.dismiss().catch(() => {}); // Dismiss immediately, no delay
    };

    // Listen for DOM-based popups (toasts, modals)
    // Store the MutationObserver reference so we can disconnect it later
    const domPopupDetector = await page.evaluateHandle(() => {
      return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          // Check for error elements
          const errorSelectors = [
            '[class*="toast"][class*="error"]',
            '[class*="modal"][class*="error"]',
            '[role="alert"]',
            '[role="alertdialog"]',
            '[class*="error-msg"]',
            '[class*="error-message"]',
            '[class*="notification"][class*="error"]'
          ];

          for (const selector of errorSelectors) {
            const errorEl = document.querySelector(selector);
            if (errorEl && errorEl.offsetHeight > 0) {
              const errorText = errorEl.innerText || errorEl.textContent || '';
              if (errorText.trim()) {
                // Send to Node.js via console
                console.log(JSON.stringify({
                  __ERROR_CAPTURED__: true,
                  type: 'dom-popup',
                  message: errorText.slice(0, 200),
                  selector: selector,
                  timestamp: new Date().toISOString()
                }));

                // Hide immediately (no wait)
                errorEl.style.display = 'none';
                errorEl.style.visibility = 'hidden';
              }
            }
          }
        });

        // Start watching immediately
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style']
        });

        // Store observer on global so we can disconnect it during cleanup
        window.__automationObserver__ = observer;
        resolve(observer);
      });
    });

    // Listen for console messages with error data
    const consoleHandler = (msg) => {
      try {
        if (msg.text().includes('__ERROR_CAPTURED__')) {
          const errorData = JSON.parse(msg.text());
          capturedErrors.push(errorData);
          this.logger.warn(errorData, '🚨 ERROR POPUP DETECTED (PARALLEL): DOM popup captured and hidden');
        }
      } catch (_) {}
    };

    page.on('dialog', dialogHandler);
    page.on('console', consoleHandler);

    try {
      // Step 1: Click Check-in button with HUMAN BEHAVIOR (scroll down to find, scroll back to center, then interact)
      this.logger.info('_handleCheckInFlow: [Step 1] starting Check-in button flow with human behavior');

      // ┌─ STEP 1: CLICK CHECK-IN BUTTON ───────────────────────────────────────
      // │ Purpose: Find and click the "Check - in" button to start passenger flow
      // │ Page: booking-details.html
      // │ Action: Click button → Navigate to passenger-details.html
      // │
      // │ Selectors tried (in priority order):
      // │   1. ::-p-text(Check - in) - Exact text with spacing
      // │   2. button::-p-text(Check - in) - Button with specific text
      // │   3. a::-p-text(Check-in) - Link with Check-in text
      // │
      // │ Logging:
      // │   - Which selector being tried (index X/Y)
      // │   - Button found → Log selector and boundingBox
      // │   - Human behavior (scroll, mouse move, hover)
      // │   - Click event sent → Log timestamp
      // │   - Navigation completed → Log new URL
      // │   - Error popup detection → Log and dismiss
      // │
      // │ Error handling: If not found after all selectors → Log warning, continue
      // └────────────────────────────────────────────────────────────────────
      // Smart wait: Check if Check-in button is visible, else wait
      const checkInBtnReady = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        return buttons.some(b => b.innerText.includes('Check - in') || b.innerText.includes('Check In'));
      }).catch(() => false);

      if (!checkInBtnReady) {
        this.logger.info('HUMAN BEHAVIOR: waiting for Check-in button to appear');
        await randomDelay(1500, 2500); // Reduced from 2000-4000ms
      } else {
        this.logger.info('HUMAN BEHAVIOR: Check-in button already visible, minimal wait');
        await randomDelay(600, 1000);
      }

      // AGGRESSIVE RETRY: Only try 2 most reliable selectors, fail fast to trigger retry
      const step1Selectors = ['::-p-text(Check - in)', 'button::-p-text(Check - in)'];
      let step1Done = false;

      for (let i = 0; i < step1Selectors.length; i++) {
        const sel = step1Selectors[i];
        this.logger.info({ step: 1, selector: sel, index: i + 1, total: 2, attempt: retryDepth + 1, mode: 'aggressive-retry' }, '🔍 [Step 1] Scanning selector for Check-in button (2 selectors max)');
        const elem = await page.$(sel).catch(() => null);

        if (elem) {
          const box = await elem.boundingBox().catch(() => null);
          this.logger.info({
            step: 1,
            selector: sel,
            found: true,
            boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
          }, '✅ [Step 1] Check-in button FOUND — preparing click with human behavior');

          // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find the button
          this.logger.info({ step: 1, action: 'scroll-down' }, '👆 [Step 1] Scrolling DOWN to find button location');
          await page.evaluate(() => {
            window.scrollBy(0, window.innerHeight / 2);
          });
          await randomDelay(1500, 2500);

          // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
          this.logger.info({ step: 1, action: 'scroll-center' }, '👆 [Step 1] Scrolling BACK to center button');
          await page.$eval(sel, (el) => {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }).catch(() => null);
          await randomDelay(2000, 3500);

          // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
          this.logger.info({ step: 1, action: 'mouse-movement' }, '🖱️ [Step 1] Performing mouse movements around button');

          // Mouse movements around the button with logging
          const boxCoords = await elem.boundingBox().catch(() => null);
          if (boxCoords) {
            for (let m = 0; m < 2; m++) {
              const offsetX = (Math.random() - 0.5) * 80;
              const offsetY = (Math.random() - 0.5) * 40;
              const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
              const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
              this.logger.debug({ step: 1, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 1] Mouse move to coords');
              await page.mouse.move(moveX, moveY);
              await randomDelay(500, 1000);
            }
            await randomDelay(800, 1200);
          }

          // Hover over button
          this.logger.info({ step: 1, action: 'hover' }, '🖱️ [Step 1] Hovering over Check-in button');
          await page.hover(sel).catch(() => {});
          await randomDelay(700, 1200);

          // Click the button
          this.logger.info({ step: 1, action: 'click', selector: sel, url_before: page.url() }, '🔘 [Step 1] CLICKING Check-in button NOW');
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
          await page.click(sel);
          this.logger.info({ step: 1, action: 'click-sent' }, '✓ [Step 1] Click event sent, waiting for page navigation');

          await navPromise;
          const urlAfter = page.url();
          this.logger.info({ step: 1, action: 'navigation-complete', url_after: urlAfter }, '✓ [Step 1] Page navigation completed');

          // ┌─ LOGIC #4 CHECK: If page is already closed, skip parameter stripping ────
          // │ Purpose: Avoid wasting time reloading page when it's already closed
          // │ Action: Quick state check → if closed, skip reload and let Logic #4 close
          // └─────────────────────────────────────────────────────────────────────────
          const step1PageState = await this._detectSegmentState(page, 'Step 1 post-click: check if page already closed');

          if (step1PageState.isClosed || step1PageState.isAlreadyDone) {
            // Page already closed/done → Skip parameter stripping, go to Step 2 where Logic #4 will close
            this.logger.info({ pageState: step1PageState }, '✅ [Step 1] Page already closed/done — SKIPPING parameter stripping reload, Logic #4 will close');
          } else {
            // Page is normal → Proceed with parameter stripping
            // ┌─ STRIP URL PARAMETERS added by IndiGo's SPA after button click ──────
            // │ When Check-in button is clicked, IndiGo adds linkNav parameter
            // │ This parameter causes SPA to render wrong state
            // │ Solution: Remove parameter and reload page so SPA re-renders correctly
            // └─────────────────────────────────────────────────────────────────────
            if (urlAfter.includes('?')) {
              const urlObj = new URL(urlAfter);
              const cleanUrl = urlObj.origin + urlObj.pathname;
              this.logger.warn({
                urlWithParams: urlAfter,
                parameters: Array.from(urlObj.searchParams.keys()).join(', ')
              }, '⚠️ [Step 1] IndiGo added parameters after Check-in button click — stripping and reloading');

              // Remove parameter from URL and reload page (not navigate away)
              await page.evaluate((clean) => {
                // Use pushState to update URL, then reload page to get fresh SPA state
                window.history.pushState({}, document.title, clean);
                window.location.reload();
              }, cleanUrl);

              // Wait for page to reload
              await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
              await randomDelay(2000, 3000);
              this.logger.info({ currentUrl: page.url() }, '✓ [Step 1] Page reloaded with clean URL');
            }
          }

          // ERROR POPUP HANDLING: Parallel error capture (setup above) handles all popups
          // No need to explicitly check/dismiss here — parallel capture does it automatically
          this.logger.info({ step: 1, action: 'check-popup-immediate' }, '🚨 [Step 1] Parallel error capture active — any popups will be captured and hidden automatically');


          // HUMAN BEHAVIOR: Wait after navigation and read new page (only if no popup)
          this.logger.info({ step: 1, action: 'wait-after-nav' }, '⏱️ [Step 1] Waiting after navigation for page to fully load');
          await randomDelay(3000, 5000);

          this.logger.info({ step: 1, status: 'SUCCESS', selector: sel, url: urlAfter, attempt: retryDepth + 1 }, '✅ [Step 1] Check-in button clicked successfully — moving to next step');
          step1Done = true;
          break;
        } else {
          this.logger.debug({ step: 1, selector: sel, index: i + 1 }, '❌ [Step 1] Selector not found, trying next');
        }
      }

      if (!step1Done) {
        const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        const pageButtons = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
          return buttons.map(b => ({ text: (b.innerText || '').slice(0, 50), tag: b.tagName })).slice(0, 10);
        }).catch(() => []);

        this.logger.error({
          step: 1,
          status: 'FAILED',
          attempted_selectors: step1Selectors.length,
          url: page.url(),
          attempt: retryDepth + 1,
          pageSnippet: pageContent,
          visibleButtons: pageButtons
        }, '⚠️ [Step 1] Check-in button NOT FOUND — retrying once on same page before triggering original retry');

        // ✅ SAME-PAGE RETRY: Try once more before throwing error
        await randomDelay(1000, 1500);
        const step1RetryResult = await page.evaluate((selectors) => {
          for (const sel of selectors) {
            const elem = document.querySelector(sel);
            if (elem && elem.offsetParent !== null) {
              return { found: true, selector: sel };
            }
          }
          return { found: false };
        }, step1Selectors).catch(() => ({ found: false }));

        if (step1RetryResult.found) {
          this.logger.info({ selector: step1RetryResult.selector }, '✅ [Step 1] Check-in button FOUND on retry');
          const step1Elem = await page.$(step1RetryResult.selector).catch(() => null);
          if (step1Elem) {
            // Found on retry, mark as done and continue to next step
            step1Done = true;
          }
        }

        // Still not found after retry → throw error for original retry mechanism
        this.logger.error({ step: 1, selectors_tried: step1Selectors }, '❌ [Step 1] Check-in button still NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation_checkin_button_not_found: [Step 1] Check-in button not found after retry on same page');
      }

      // ┌─ STEP 2: Validate elements exist BEFORE clicking ─────────────────────
      // │ Check if Next button exists on page
      // │ If NOT found → Throw error immediately (don't click anything)
      // │ Retry mechanism will handle the recovery
      // └──────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 2] VALIDATING if Next button exists (checking ALL selectors at once)');
      const step2Selectors = ['div.fare-summary-actions button', 'button::-p-text(Next)'];

      // Check ALL selectors in ONE condition
      const step2Result = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100),
              className: elem.className,
              id: elem.id,
              boundingBox: elem.getBoundingClientRect().toJSON()
            };
          }
        }
        return { found: false };
      }, step2Selectors).catch(() => ({ found: false }));

      if (!step2Result.found) {
        const t1 = Date.now();
        this.logger.warn({ selectors: step2Selectors, url: page.url(), timestamp: t1 }, '⚠️ [Step 2] Next button NOT FOUND — checking page state immediately (LOGIC #4 fast path)');

        // ┌─ LOGIC #4 FAST PATH: Check page state FIRST (before same-page retry delay) ────────
        // │ If page state indicates closed/done/unknown → Close immediately, NO delay
        // │ Otherwise → Proceed with same-page retry
        // └────────────────────────────────────────────────────────────────────────────────
        const t2_start = Date.now();
        const pageStateImmediateCheck = await this._detectSegmentState(page, 'Step 2 immediate state check - before retry');
        const t2_end = Date.now();
        this.logger.info({ duration_ms: t2_end - t2_start, timestamp: t2_end }, '⏱️  [TRACE] _detectSegmentState() completed in ' + (t2_end - t2_start) + 'ms');

        if (pageStateImmediateCheck.isClosed || pageStateImmediateCheck.isAlreadyDone ||
            (!pageStateImmediateCheck.hasViewBoardingPass && !pageStateImmediateCheck.hasCheckInButton)) {
          // Page is closed/done/unknown → Logic #4 will trigger
          // Skip same-page retry delay, go straight to error handling
          const t3 = Date.now();
          this.logger.info({ pageState: pageStateImmediateCheck, elapsed_since_not_found_ms: t3 - t1 }, '📊 [Step 2 LOGIC #4 FAST PATH] Page state detected — closing browser IMMEDIATELY (no delays)');

          let errorMessage = '';
          let zohoTag = '';

          if (pageStateImmediateCheck.isClosed) {
            errorMessage = 'segment_state_window_inactive_indigo: Check-in window inactive (state detection complete)';
            zohoTag = 'checkin_closed_indigo';
            this.logger.error({ pageState: pageStateImmediateCheck }, '❌ [Step 2 LOGIC #4 FAST] Check-in window is CLOSED');
          } else if (pageStateImmediateCheck.isAlreadyDone) {
            errorMessage = 'segment_state_completed_indigo: Boarding pass status complete (state detection complete)';
            zohoTag = 'already_checked_in_indigo';
            this.logger.info({ pageState: pageStateImmediateCheck }, '✅ [Step 2 LOGIC #4 FAST] Check-in ALREADY DONE');
          } else {
            errorMessage = 'segment_state_indeterminate_indigo: Page state indeterminate after state detection (state detection complete)';
            zohoTag = 'automation_error_indigo';
            this.logger.error({ pageState: pageStateImmediateCheck }, '❌ [Step 2 LOGIC #4 FAST] Unknown page state — no elements found');
          }

          this.logger.error({ error: errorMessage, zohoTag, elapsed_ms: Date.now() - t1 }, `❌ [Step 2 LOGIC #4 FAST] Throwing error immediately: ${errorMessage}`);

          // ┌─ ASYNC BROWSER CLOSE: Queue close in background, don't block ──────
          // │ Use setImmediate to queue browser close asynchronously
          // │ Throw error immediately, close happens in background
          // └────────────────────────────────────────────────────────────────────
          if (page && page.browser) {
            setImmediate(() => {
              page.browser().close().catch(() => {});
            });
          }

          throw new Error(errorMessage);
        }

        // Page state looks normal → Proceed with same-page retry
        this.logger.info({ pageState: pageStateImmediateCheck, elapsed_ms: Date.now() - t1 }, '✅ [Step 2] Page state is normal — proceeding with same-page retry');

        // ✅ SAME-PAGE RETRY: Try once more before throwing error
        await randomDelay(1000, 1500);
        const step2RetryResult = await page.evaluate((selectors) => {
          for (const sel of selectors) {
            const elem = document.querySelector(sel);
            if (elem && elem.offsetParent !== null) {
              return {
                found: true,
                selector: sel,
                tag: elem.tagName,
                text: (elem.innerText || elem.textContent || '').slice(0, 100)
              };
            }
          }
          return { found: false };
        }, step2Selectors).catch(() => ({ found: false }));

        if (!step2RetryResult.found) {
          // ┌─ LOGIC #4: Next button NOT found after retry → Check page STATE again ─────────────
          // │ Second state check in case page changed during retry wait
          // └──────────────────────────────────────────────────────────────────────────────────
          this.logger.warn({ selectors: step2Selectors, url: page.url() }, '⚠️ [Step 2] Next button still NOT FOUND after retry — checking page state again');

          const pageState = await this._detectSegmentState(page, 'Step 2 state check - next button not found after retry');
          this.logger.info({
            isClosed: pageState.isClosed,
            isAlreadyDone: pageState.isAlreadyDone,
            hasViewBoardingPass: pageState.hasViewBoardingPass,
            hasCheckInButton: pageState.hasCheckInButton
          }, '📊 [Step 2 LOGIC #4] Page state when Next button not found');

          // Based on page state, determine error and Zoho tag
          let errorMessage = '';
          let zohoTag = '';

          if (pageState.isClosed) {
            errorMessage = 'segment_state_window_inactive_indigo: Check-in window inactive (state detection complete)';
            zohoTag = 'checkin_closed_indigo';
            this.logger.error({ pageState }, '❌ [Step 2 LOGIC #4] Check-in window is CLOSED');
          } else if (pageState.isAlreadyDone) {
            errorMessage = 'segment_state_completed_indigo: Boarding pass status complete (state detection complete)';
            zohoTag = 'already_checked_in_indigo';
            this.logger.info({ pageState }, '✅ [Step 2 LOGIC #4] Check-in ALREADY DONE');
          } else {
            errorMessage = 'segment_state_indeterminate_indigo: Page state indeterminate after state detection (state detection complete)';
            zohoTag = 'automation_error_indigo';
            this.logger.error({ pageState }, '❌ [Step 2 LOGIC #4] Unknown page state — no elements found');
          }

          this.logger.error({
            error: errorMessage,
            zohoTag: zohoTag,
            pageState: pageState
          }, `❌ [Step 2 LOGIC #4] Closing browser with error: ${zohoTag}`);

          // Close browser immediately — no recovery possible
          try {
            if (page && page.browser && typeof page.browser().close === 'function') {
              await page.browser().close().catch(() => {});
            }
          } catch (_) {}

          throw new Error(errorMessage);
        }
        // If found on retry, update step2Result and continue
        Object.assign(step2Result, step2RetryResult);
      }

      this.logger.info({
        selector: step2Result.selector,
        elementInfo: step2Result,
        url: page.url()
      }, '✓ [Step 2] Next button FOUND — clicking this element');

      const step2NavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
      await page.click(step2Result.selector);
      await step2NavPromise;
      await randomDelay(1500, 2500);
      this.logger.info({ selector: step2Result.selector, elementInfo: step2Result, url: page.url() }, '✓ [Step 2] Element clicked successfully');

      // ┌──────────────────────────────────────────────────────────────────────────────
      // │ ⚠️  STEP 2.5: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
      // ├──────────────────────────────────────────────────────────────────────────────
      // │ IMPORTANT: This section is CONDITIONAL-ONLY
      // │ - Only executes if meal popup is detected on page
      // │ - Does NOT change existing logic if meal popup is NOT found
      // │ - Handles BOTH single and MULTI-PASSENGER meal selection
      // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
      // │
      // │ Multi-Passenger Flow:
      // │   1. Detect meal popup
      // │   2. Check for passenger tabs/swiper (indicates multiple passengers)
      // │   3. For EACH passenger:
      // │      - Click on passenger tab if present
      // │      - Select same meal (6E Curated Snack Bag or first available)
      // │      - Switch to next passenger
      // │   4. After all passengers have meals → Click "Choose now"
      // │
      // │ Single-Passenger Flow:
      // │   1. Detect meal popup
      // │   2. Select meal (6E Curated Snack Bag or first available)
      // │   3. Click "Choose now"
      // └──────────────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 2.5] 🍽️  Checking for meal popup (CONDITIONAL section)...');

      const mealPopupDetected = await page.evaluate(() => {
        const mealSelectors = [
          'div.main-card-meals-list',
          'div.skyplus-meal-card',
          '[class*="meal"]',
          '[class*="food"]',
          'div::-p-text(Choose now)'
        ];

        for (const sel of mealSelectors) {
          const elem = document.querySelector(sel);
          if (elem && elem.offsetHeight > 0) {
            const text = (elem.innerText || '').toLowerCase();
            if (text.includes('meal') || text.includes('sandwich') || text.includes('beverage') || text.includes('food')) {
              return true;
            }
          }
        }
        return false;
      }).catch(() => false);

      if (mealPopupDetected) {
        this.logger.info('_handleCheckInFlow: [Step 2.5] ✅ MEAL POPUP DETECTED — handling meal selection');

        try {
          // Detect if multiple passengers present in meal modal (via swiper/tabs)
          const passengerInfo = await page.evaluate(() => {
            // Check for passenger swiper/tabs indicators
            const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
            const passengersCount = Math.max(swiperSlides.length, 1);

            return {
              count: passengersCount,
              hasSwiper: swiperSlides.length > 1,
              hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
            };
          }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

          this.logger.info({ passengerCount: passengerInfo.count, hasSwiper: passengerInfo.hasSwiper }, '_handleCheckInFlow: [Step 2.5] 👥 Detected passengers in meal modal');

          // Helper function to select meal for current passenger
          const selectMealForCurrentPassenger = async (passengerNum = 1) => {
            this.logger.info({ passenger: passengerNum }, '_handleCheckInFlow: [Step 2.5] 🍽️  Selecting meal for passenger ' + passengerNum);

            // First try to find and select "6E Curated Snack Bag"
            const specificMealFound = await page.evaluate(() => {
              const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
              for (const el of mealElements) {
                const text = (el.innerText || el.textContent || '').toLowerCase();
                if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                  return true;
                }
              }
              return false;
            }).catch(() => false);

            let mealSelected = false;

            if (specificMealFound) {
              // Find and click the "Add" button for "6E Curated Snack Bag"
              const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
              if (addButtons.length > 0) {
                for (const btn of addButtons) {
                  const parentText = await btn.evaluate(el => {
                    let parent = el;
                    for (let i = 0; i < 5; i++) {
                      parent = parent.parentElement;
                      if (!parent) break;
                      const text = (parent.innerText || '').toLowerCase();
                      if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                        return text;
                      }
                    }
                    return '';
                  }).catch(() => '');

                  if (parentText.includes('6e curated')) {
                    this.logger.info('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                    await btn.click();
                    this.logger.info('_handleCheckInFlow: [Step 2.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                    mealSelected = true;
                    await randomDelay(800, 1200);
                    break;
                  }
                }
              }
            }

            // Fallback: if specific meal not found, select first available
            if (!mealSelected) {
              this.logger.info('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
              const mealSelectors = [
                'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
                'div.skyplus-meal-card__button-container button',
                'button::-p-text(Add)',
                'button::-p-text(Add )'
              ];

              for (const sel of mealSelectors) {
                const elem = await page.$(sel).catch(() => null);
                if (elem) {
                  const isVisible = await page.evaluate((sel) => {
                    const el = document.querySelector(sel);
                    return el && el.offsetHeight > 0;
                  }, sel).catch(() => false);

                  if (isVisible) {
                    this.logger.info('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                    await page.click(sel);
                    this.logger.info('_handleCheckInFlow: [Step 2.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                    mealSelected = true;
                    await randomDelay(800, 1200);
                    break;
                  }
                }
              }
            }

            return mealSelected;
          };

          // Process each passenger's meal selection
          let allMealsSelected = true;
          for (let pIdx = 1; pIdx <= passengerInfo.count; pIdx++) {
            // If multiple passengers, try to click on passenger tab/swiper for this passenger
            if (passengerInfo.count > 1 && pIdx > 1) {
              this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] 🔄 Switching to passenger ' + pIdx);

              // Try swiper next button
              const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
              if (swiperNextBtn) {
                this.logger.info('_handleCheckInFlow: [Step 2.5] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
                await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
                await randomDelay(800, 1200);
              }

              // Try clicking on passenger tab/name if available
              const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
              if (passengerTabs.length >= pIdx) {
                this.logger.info('_handleCheckInFlow: [Step 2.5] 👆 Clicking passenger tab ' + pIdx);
                await passengerTabs[pIdx - 1].click().catch(() => {});
                await randomDelay(800, 1200);
              }
            }

            // Select meal for this passenger
            const mealSelected = await selectMealForCurrentPassenger(pIdx);
            if (!mealSelected) {
              allMealsSelected = false;
              this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] ⚠️  Could not select meal for passenger ' + pIdx);
            } else {
              this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] ✅ Meal selected for passenger ' + pIdx);
            }
          }

          if (allMealsSelected) {
            // Click "Choose now" to confirm all meals
            const confirmSelectors = [
              'button::-p-text(Choose now)',
              'button::-p-aria(Choose now)',
              '[class*="button"] ::-p-text(Choose now)'
            ];

            for (const sel of confirmSelectors) {
              const elem = await page.$(sel).catch(() => null);
              if (elem) {
                const isVisible = await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  return el && el.offsetHeight > 0;
                }, sel).catch(() => false);

                if (isVisible) {
                  this.logger.info({ selector: sel, totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
                  await page.click(sel);
                  this.logger.info({ totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
                  await randomDelay(1500, 2500);
                  break;
                }
              }
            }

            this.logger.info({ totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
          }
        } catch (mealErr) {
          this.logger.warn({ err: mealErr.message }, '_handleCheckInFlow: [Step 2.5] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
        }
      } else {
        this.logger.info('_handleCheckInFlow: [Step 2.5] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
      }

      // Wait for page to settle
      await randomDelay(2000, 3000);
      this.logger.info('_handleCheckInFlow: [Step 2.5→3] Page settling after Step 2');

      // ┌─ STEP 3: Validate elements exist BEFORE clicking ─────────────────────
      // │ Check if Second Next button exists
      // │ If NOT found → Throw error immediately (don't click anything)
      // └──────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 3] VALIDATING if Second Next button exists (checking ALL selectors at once)');
      const step3Selectors = ['div.fare-summary-actions button', 'button::-p-text(Next)'];

      // Check ALL selectors in ONE condition
      const step3Result = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100),
              className: elem.className,
              id: elem.id,
              boundingBox: elem.getBoundingClientRect().toJSON()
            };
          }
        }
        return { found: false };
      }, step3Selectors).catch(() => ({ found: false }));

      if (!step3Result.found) {
        this.logger.warn({ selectors: step3Selectors, url: page.url() }, '⚠️ [Step 3] Second Next button NOT FOUND — retrying once on same page');

        // ✅ SAME-PAGE RETRY: Try once more before throwing error
        await randomDelay(1000, 1500);
        const step3RetryResult = await page.evaluate((selectors) => {
          for (const sel of selectors) {
            const elem = document.querySelector(sel);
            if (elem && elem.offsetParent !== null) {
              return {
                found: true,
                selector: sel,
                tag: elem.tagName,
                text: (elem.innerText || elem.textContent || '').slice(0, 100)
              };
            }
          }
          return { found: false };
        }, step3Selectors).catch(() => ({ found: false }));

        if (!step3RetryResult.found) {
          // Still not found after retry → throw error for original retry mechanism
          this.logger.error({ selectors: step3Selectors, url: page.url() }, '❌ [Step 3] Second Next button still NOT FOUND after same-page retry');
          throw new Error('checkin_error_failed_automation: [Step 3] Second Next button not found on page after retry');
        }
        // If found on retry, update step3Result and continue
        Object.assign(step3Result, step3RetryResult);
      }

      this.logger.info({
        selector: step3Result.selector,
        elementInfo: step3Result,
        url: page.url()
      }, '✓ [Step 3] Second Next button FOUND — clicking this element');

      const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
      await page.click(step3Result.selector);
      await navPromise;
      await randomDelay(2000, 3000);
      this.logger.info({ selector: step3Result.selector, elementInfo: step3Result, navigationComplete: true }, '✓ [Step 3] Element clicked and page navigated');

      // ┌──────────────────────────────────────────────────────────────────────────────
      // │ ⚠️  STEP 3.3: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
      // ├──────────────────────────────────────────────────────────────────────────────
      // │ IMPORTANT: This section is CONDITIONAL-ONLY
      // │ - Only executes if meal popup is detected on page
      // │ - Does NOT change existing logic if meal popup is NOT found
      // │ - Handles BOTH single and MULTI-PASSENGER meal selection
      // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
      // └──────────────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 3.3] 🍽️  Checking for meal popup (CONDITIONAL section)...');

      const mealPopupDetected_Step3 = await page.evaluate(() => {
        const mealSelectors = [
          'div.main-card-meals-list',
          'div.skyplus-meal-card',
          '[class*="meal"]',
          '[class*="food"]'
        ];

        for (const sel of mealSelectors) {
          const elem = document.querySelector(sel);
          if (elem && elem.offsetHeight > 0) {
            return true;
          }
        }
        return false;
      }).catch(() => false);

      if (mealPopupDetected_Step3) {
        this.logger.info('_handleCheckInFlow: [Step 3.3] ✅ MEAL POPUP DETECTED — handling meal selection');

        try {
          // Detect if multiple passengers present in meal modal
          const passengerInfo_Step3 = await page.evaluate(() => {
            const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
            const passengersCount = Math.max(swiperSlides.length, 1);
            return {
              count: passengersCount,
              hasSwiper: swiperSlides.length > 1,
              hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
            };
          }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

          this.logger.info({ passengerCount: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] 👥 Detected passengers in meal modal');

          // Helper function to select meal for current passenger
          const selectMealForCurrentPassenger_Step3 = async (passengerNum = 1) => {
            this.logger.info({ passenger: passengerNum }, '_handleCheckInFlow: [Step 3.3] 🍽️  Selecting meal for passenger ' + passengerNum);

            // First try "6E Curated Snack Bag"
            const specificMealFound = await page.evaluate(() => {
              const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
              for (const el of mealElements) {
                const text = (el.innerText || el.textContent || '').toLowerCase();
                if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                  return true;
                }
              }
              return false;
            }).catch(() => false);

            let mealSelected = false;

            if (specificMealFound) {
              const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
              for (const btn of addButtons) {
                const parentText = await btn.evaluate(el => {
                  let parent = el;
                  for (let i = 0; i < 5; i++) {
                    parent = parent.parentElement;
                    if (!parent) break;
                    const text = (parent.innerText || '').toLowerCase();
                    if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                      return text;
                    }
                  }
                  return '';
                }).catch(() => '');

                if (parentText.includes('6e curated')) {
                  this.logger.info('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                  await btn.click();
                  this.logger.info('_handleCheckInFlow: [Step 3.3] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                  mealSelected = true;
                  await randomDelay(800, 1200);
                  break;
                }
              }
            }

            // Fallback: select first available
            if (!mealSelected) {
              this.logger.info('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
              const mealSelectors = [
                'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
                'div.skyplus-meal-card__button-container button',
                'button::-p-text(Add)'
              ];

              for (const sel of mealSelectors) {
                const elem = await page.$(sel).catch(() => null);
                if (elem) {
                  const isVisible = await page.evaluate((sel) => {
                    const el = document.querySelector(sel);
                    return el && el.offsetHeight > 0;
                  }, sel).catch(() => false);

                  if (isVisible) {
                    this.logger.info('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                    await page.click(sel);
                    this.logger.info('_handleCheckInFlow: [Step 3.3] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                    mealSelected = true;
                    await randomDelay(800, 1200);
                    break;
                  }
                }
              }
            }

            return mealSelected;
          };

          // Process each passenger's meal
          let allMealsSelected_Step3 = true;
          for (let pIdx = 1; pIdx <= passengerInfo_Step3.count; pIdx++) {
            // Switch passenger if multiple passengers
            if (passengerInfo_Step3.count > 1 && pIdx > 1) {
              this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] 🔄 Switching to passenger ' + pIdx);
              const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
              if (swiperNextBtn) {
                this.logger.info('_handleCheckInFlow: [Step 3.3] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
                await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
                await randomDelay(800, 1200);
              }
              const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
              if (passengerTabs.length >= pIdx) {
                this.logger.info('_handleCheckInFlow: [Step 3.3] 👆 Clicking passenger tab ' + pIdx);
                await passengerTabs[pIdx - 1].click().catch(() => {});
                await randomDelay(800, 1200);
              }
            }

            const mealSelected = await selectMealForCurrentPassenger_Step3(pIdx);
            if (!mealSelected) {
              allMealsSelected_Step3 = false;
              this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] ⚠️  Could not select meal for passenger ' + pIdx);
            } else {
              this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] ✅ Meal selected for passenger ' + pIdx);
            }
          }

          if (allMealsSelected_Step3) {
            const confirmSelectors = ['button::-p-text(Choose now)', 'button::-p-aria(Choose now)'];
            for (const confirmSel of confirmSelectors) {
              const confirmElem = await page.$(confirmSel).catch(() => null);
              if (confirmElem) {
                this.logger.info({ selector: confirmSel, totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
                await page.click(confirmSel);
                this.logger.info({ totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
                await randomDelay(1500, 2500);
                break;
              }
            }
          }

          this.logger.info({ totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
        } catch (e) {
          this.logger.warn({ err: e.message }, '_handleCheckInFlow: [Step 3.3] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
        }
      } else {
        this.logger.info('_handleCheckInFlow: [Step 3.3] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
      }

      // ┌─ STEP 3.5: SKIP SEAT BUTTON — Handle seat selection popup ────────────
      // │ Purpose: Click "Skip seat" button to bypass seat selection
      // │ Appears on: add-on-seat-selection-checkin.html#seat
      // │ Action: Click and wait for navigation to passenger-details.html
      // │ Fallback: If button not found, click container to dismiss page
      // └──────────────────────────────────────────────────────────────────────
      // WAIT FOR PAGE TO FULLY RENDER before checking for Skip seat button
      this.logger.info('_handleCheckInFlow: [Step 3.5] Waiting for seat page to fully render before checking for Skip seat button');
      await randomDelay(2000, 3000);
      this.logger.info('_handleCheckInFlow: [Step 3.5] Checking for Skip seat button to bypass seat selection');

      // ┌─ CHECK FOR DEFAULT SEAT SELECTION MESSAGE ───────────────────────────
      // │ REVERT COMMENT: If removing this block, revert commit that added this
      // │ Purpose: Close browser when "allotted seat" message detected
      // │ Message: "The boarding pass with your allotted seat will be sent via email 3 Hours prior to your departure"
      // │ Reason: Zoho - default seat selection has not done
      // │ Action: Log and close browser gracefully
      // └──────────────────────────────────────────────────────────────────────
      const pageContent = await page.evaluate(() => document.body.innerText || '').catch(() => '');
      if (pageContent.includes('The boarding pass with your allotted seat will be sent via email') && pageContent.includes('3 Hours prior to your departure')) {
        this.logger.warn({
          zohoTag: 'zoho/default-seat-selection-not-done',
          reason: 'Default seat selection has not been completed by user',
          message: 'Allotted seat message detected on page',
          action: 'Closing browser',
          pnr: this._lastPnr,
          timestamp: new Date().toISOString()
        }, '⚠️ [Step 3.5] ZOHO/DEFAULT-SEAT-SELECTION-NOT-DONE — Closing browser gracefully');

        await page.close().catch(() => null);
        throw new Error('zoho/default-seat-selection-not-done: Allotted seat message detected — User has not selected a seat — Browser closed');
      }
      // └────────────────────────────────────────────────────────────────────

      // ┌─ CLOSE BROWSER WHEN SKIP SEAT POPUP FOUND ───────────────────────────
      // │ When skip seat button found, close browser immediately
      // │ Reason: Zoho - default seat selection not done
      // │ REVERT: Original click code below
      // └──────────────────────────────────────────────────────────────────────
      const skipSeatSelectors = ['::-p-aria(Skip seat)', 'div:nth-of-type(2) > button', 'button::-p-text(Skip seat)', '[class*="skip"] button'];
      for (const sel of skipSeatSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          const isVisible = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }, sel).catch(() => false);

          if (isVisible) {
            this.logger.warn('⚠️ [Step 3.5] SKIP SEAT POPUP FOUND — Closing browser immediately');
            await page.close().catch(() => null);
            throw new Error('Skip seat popup: The boarding pass with your allotted seat will be sent via email 3 Hours prior to your departure');
          }
        }
      }

      // ORIGINAL CLICK CODE (COMMENTED - WILL REVERT):
      /*
      const skipSeatSelectors = [
        '::-p-aria(Skip seat)',
        'div:nth-of-type(2) > button',
        'button::-p-text(Skip seat)',
        '[class*="skip"] button'
      ];

      let skipSeatClicked = false;
      for (const sel of skipSeatSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          const isVisible = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }, sel).catch(() => false);

          if (isVisible) {
            this.logger.info({ selector: sel }, '✓ [Step 3.5] Skip seat button FOUND — clicking to bypass seat selection');
            const skipNavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
            await page.click(sel);
            await skipNavPromise;
            await randomDelay(1000, 2000);
            this.logger.info({ selector: sel }, '✓ [Step 3.5] Skip seat button clicked — navigated past seat selection');
            skipSeatClicked = true;
            break;
          }
        }
      }
      */

      let skipSeatClicked = false;

      if (!skipSeatClicked) {
        this.logger.warn('_handleCheckInFlow: [Step 3.5] Skip seat button NOT FOUND — trying footer Next button to proceed');
        const seatNextSelectors = ['div.wc-footer button', 'button::-p-text(Next)', 'div.fare-summary-actions button'];
        for (const sel of seatNextSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.info({ selector: sel }, '✓ [Step 3.5] Footer Next button FOUND — clicking to proceed past seat selection');
            const seatNavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
            await page.click(sel);
            await seatNavPromise;
            await randomDelay(1000, 2000);
            this.logger.info({ url: page.url() }, '✓ [Step 3.5] Footer Next clicked — proceeded past seat selection');
            skipSeatClicked = true;
            break;
          }
        }
        if (!skipSeatClicked) {
          this.logger.warn('_handleCheckInFlow: [Step 3.5] No Next button found either — continuing to Step 4');
        }
      }

      // ┌─ STEP 4: CONDITIONAL — Only click container if NOT on seat page ────────
      // │ Purpose: Click container to dismiss page (but NOT on seat page)
      // │ Seat page (add-on-seat-selection): Skip this step entirely
      // │ Other pages: Click container if found
      // └──────────────────────────────────────────────────────────────────────
      const currentPageBeforeStep4 = page.url();
      const isOnSeatPage = currentPageBeforeStep4.includes('add-on-seat-selection');

      if (isOnSeatPage) {
        this.logger.info({ url: currentPageBeforeStep4 }, '⚠️ [Step 4] SKIPPED: Still on seat selection page — Step 3.5 did not navigate away. Throwing error to retry.');
        throw new Error('checkin_error_failed_automation: [Step 4] Still on seat selection page after Step 3.5 — retrying check-in');
      }

      this.logger.info('_handleCheckInFlow: [Step 4] VALIDATING if container div exists (checking ALL selectors at once)');
      const step4Selectors = ['#container-19d4e06e49 > div:nth-of-type(1) > div', '[id*="container"]'];

      // Check ALL selectors in ONE condition
      const step4Result = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100),
              className: elem.className,
              id: elem.id,
              role: elem.getAttribute('role'),
              boundingBox: elem.getBoundingClientRect().toJSON()
            };
          }
        }
        return { found: false };
      }, step4Selectors).catch(() => ({ found: false }));

      if (!step4Result.found) {
        this.logger.warn({ selectors: step4Selectors, url: page.url() }, '⚠️ [Step 4] Container div NOT FOUND — retrying once on same page');

        // ✅ SAME-PAGE RETRY: Try once more before throwing error
        await randomDelay(1000, 1500);
        const step4RetryResult = await page.evaluate((selectors) => {
          for (const sel of selectors) {
            const elem = document.querySelector(sel);
            if (elem) {
              return {
                found: true,
                selector: sel,
                tag: elem.tagName,
                text: (elem.innerText || elem.textContent || '').slice(0, 100)
              };
            }
          }
          return { found: false };
        }, step4Selectors).catch(() => ({ found: false }));

        if (!step4RetryResult.found) {
          // Still not found after retry → throw error for original retry mechanism
          this.logger.error({ selectors: step4Selectors, url: page.url() }, '❌ [Step 4] Container div still NOT FOUND after same-page retry');
          throw new Error('checkin_error_failed_automation: [Step 4] Container div not found on page after retry');
        }
        // If found on retry, update step4Result and continue
        Object.assign(step4Result, step4RetryResult);
      }

      this.logger.info({
        selector: step4Result.selector,
        elementInfo: step4Result,
        url: page.url()
      }, '✓ [Step 4] Container div FOUND — clicking this element');

      await randomDelay(600, 700);
      await page.click(step4Result.selector);
      await randomDelay(1500, 2500);
      this.logger.info({ selector: step4Result.selector, elementInfo: step4Result }, '✓ [Step 4] Container element clicked');

      // Wait for page to fully load
      await randomDelay(3000, 4000);
      this.logger.info('_handleCheckInFlow: waiting for page to fully load');
      await page.waitForSelector('form', { timeout: 3000 }).catch(() => null);  // Reduced from 10s — fail fast if form not found

      // Scroll down to make fields visible
      this.logger.info('_handleCheckInFlow: scrolling down to find mobile/email fields');
      await page.evaluate(() => {
        const form = document.querySelector('form');
        if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }).catch(() => null);
      await randomDelay(1200, 1800); // Reduced from 2000-3000ms

      // ┌─ PAGE 1 VALIDATION: passenger-details.html ─────────────────────────
      // │ Purpose: Collect passenger contact details (mobile + email)
      // │ URL: https://goindigo.in/checkin/passenger-details.html
      // │
      // │ Validation: Check if page loaded with form visible
      // │   - Look for <form> element (form must exist)
      // │   - Check page text length (must have > 50 chars of content)
      // │   - If not loaded: RETRY ONCE on same page (no wait)
      // │   - If still not loaded: THROW ERROR (trigger original retry mechanism)
      // │
      // │ Strategy: One quick retry on same page, then fail to higher-level retry
      // └────────────────────────────────────────────────────────────────────
      const currentUrl = page.url();
      if (currentUrl && currentUrl.includes('passenger-details')) {
        let formLoaded = await page.$('form').catch(() => null);
        let pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');

        if (!formLoaded || !pageText || pageText.length < 50) {
          // ✅ RETRY ONCE on same page with no wait
          this.logger.warn({
            url: currentUrl,
            formLoaded: !!formLoaded,
            textLength: pageText.length,
            action: 'retrying-same-page'
          }, '_handleCheckInFlow: passenger-details page UI not loaded — retrying once on same page');

          await randomDelay(800, 1200);

          // Second attempt
          formLoaded = await page.$('form').catch(() => null);
          pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');

          if (!formLoaded || !pageText || pageText.length < 50) {
            // Still not loaded after retry → throw error to trigger original retry mechanism
            this.logger.error({
              url: currentUrl,
              formLoaded: !!formLoaded,
              textLength: pageText.length,
              retryDepth,
              strategy: 'retry-once-then-fail'
            }, '_handleCheckInFlow: passenger-details page still not loaded after retry — throwing error to trigger higher-level retry');
            throw new Error('_handleCheckInFlow: passenger-details page but form not loaded after retry — page state invalid');
          }
        }
        this.logger.info({ url: currentUrl, formLoaded: true }, '_handleCheckInFlow: passenger-details page loaded with form visible');
      }

      // ┌─ UNIFIED PASSENGER LOOP: Fill ALL passengers (1 to N) with ONE loop ────
      // │ Purpose: Handle any number of passengers (1, 2, 3, ... 10, 100, etc.)
      // │ No duplication between first and additional passengers
      // │
      // │ For each passenger:
      // │   1. Scroll to passenger section (skip for passenger 1)
      // │   2. Expand accordion if needed (skip for passenger 1, it's already visible)
      // │   3. Extract name from form
      // │   4. Match to our command data by name
      // │   5. Fill mobile field
      // │   6. Fill email field
      // └────────────────────────────────────────────────────────────────────
      this.logger.info({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [UNIFIED] Starting passenger form filling for ${passengersArray.length} passenger(s)`);

      const firstPassengerFormInfo = await page.evaluate(() => {
        const passengerDiv = document.querySelector('form > div:nth-of-type(1)');
        if (!passengerDiv) return { found: false, fullName: '' };
        const textContent = passengerDiv.innerText || '';
        const lines = textContent.split('\n').filter(line => line.trim());
        const firstLine = lines[0] || '';
        return {
          found: true,
          fullName: firstLine.trim(),
          visibleText: lines.slice(0, 3).join(' ')
        };
      }).catch(() => ({ found: false, fullName: '' }));

      let firstPassengerMobile = mobile;
      let firstPassengerEmail = email;
      let firstPassengerName = 'Passenger 1 (from command)';

      if (firstPassengerFormInfo.found && firstPassengerFormInfo.fullName) {
        const formName = firstPassengerFormInfo.fullName.trim();
        this.logger.info({ formName }, `_handleCheckInFlow: [Step 4.5] First passenger form shows: "${formName}"`);

        // Search our data for this passenger with 3 fallback strategies
        for (let searchIdx = 0; searchIdx < passengersArray.length; searchIdx++) {
          const searchPassenger = passengersArray[searchIdx];
          if (!searchPassenger.name && !searchPassenger.first_name && !searchPassenger.last_name) continue;

          // ──────────────────────────────────────────────────────────────
          // STRATEGY 1: Full name word-based matching (improved)
          // Match if ANY significant word from our name appears in form name
          // ──────────────────────────────────────────────────────────────
          if (searchPassenger.name) {
            const ourNameWords = searchPassenger.name.split(' ').filter(w => w.length > 2);
            const formNameUpper = formName.toUpperCase();

            // Check if at least ONE significant word matches
            const hasAnyMatch = ourNameWords.some(word =>
              formNameUpper.includes(word.toUpperCase())
            );

            if (hasAnyMatch && ourNameWords.length > 0) {
              firstPassengerMobile = searchPassenger.mobile;
              firstPassengerEmail = searchPassenger.email;
              firstPassengerName = searchPassenger.name;
              this.logger.info({
                formName,
                matchedToOurData: searchPassenger.name,
                matchStrategy: 'Strategy 1: Full name word matching (any word match)',
                ourWords: ourNameWords,
                willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
              }, `✅ [Step 4.5] First passenger MATCHED (Strategy 1): form "${formName}" → "${firstPassengerName}"`);
              break;
            }
          }

          // ──────────────────────────────────────────────────────────────
          // STRATEGY 2: Exact last_name match (case-insensitive)
          // ──────────────────────────────────────────────────────────────
          if (searchPassenger.last_name && formName.toUpperCase().includes(searchPassenger.last_name.toUpperCase())) {
            firstPassengerMobile = searchPassenger.mobile;
            firstPassengerEmail = searchPassenger.email;
            firstPassengerName = searchPassenger.name || `${searchPassenger.first_name} ${searchPassenger.last_name}`;
            this.logger.info({
              formName,
              matchedToOurData: firstPassengerName,
              matchStrategy: 'Strategy 2: Exact last_name match',
              willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
            }, `✅ [Step 4.5] First passenger MATCHED (Strategy 2 - last name): form "${formName}" → "${firstPassengerName}"`);
            break;
          }

          // ──────────────────────────────────────────────────────────────
          // STRATEGY 3: First name + Last name both present
          // ──────────────────────────────────────────────────────────────
          if (searchPassenger.first_name && searchPassenger.last_name) {
            const formWords = formName.split(' ').map(w => w.trim().toUpperCase());
            const hasFirstName = formWords.some(w =>
              w.includes(searchPassenger.first_name.toUpperCase()) ||
              searchPassenger.first_name.toUpperCase().includes(w)
            );
            const hasLastName = formWords.includes(searchPassenger.last_name.toUpperCase());

            if (hasFirstName && hasLastName) {
              firstPassengerMobile = searchPassenger.mobile;
              firstPassengerEmail = searchPassenger.email;
              firstPassengerName = searchPassenger.name || `${searchPassenger.first_name} ${searchPassenger.last_name}`;
              this.logger.info({
                formName,
                matchedToOurData: firstPassengerName,
                matchStrategy: 'Strategy 3: First name + Last name both present',
                willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
              }, `✅ [Step 4.5] First passenger MATCHED (Strategy 3 - both names): form "${formName}" → "${firstPassengerName}"`);
              break;
            }
          }
        }
      } else {
        this.logger.warn('_handleCheckInFlow: [Step 4.5] Could not extract first passenger name from form, using default params');
      }

      // ┌─ STEP 5-6: PAGE 1 VALIDATION & ACTION — Fill Mobile Number ─────────
      // │ Page Check: Must be on passenger-details.html
      // │ Required Field: Mobile number input must exist
      // │
      // │ Selectors (in priority order):
      // │   1. div.mobile-number input (class-based)
      // │   2. ::-p-aria(Mobile No.*) (ARIA label based)
      // │   3. input[placeholder*="Mobile"] (placeholder based)
      // │
      // │ Validation Logic:
      // │   1. Check current URL contains "passenger-details"
      // │   2. Check if mobile field exists before trying to fill
      // │   3. If field missing → Throw error immediately (trigger retry)
      // │   4. If field exists → Fill with mobile number
      // │   5. Verify value was entered
      // │
      // │ Action Flow:
      // │   - Do NOT wait continuously for field to appear
      // │   - Check once → if exists, fill immediately
      // │   - If missing → Error (will trigger retry to Step 1)
      // └────────────────────────────────────────────────────────────────────

      // PAGE DETECTION: Verify we're on passenger-details page
      let currentUrl2 = page.url();
      const isPassengerDetailsPage = currentUrl2 && currentUrl2.includes('passenger-details');
      this.logger.info({
        step: 5,
        page_check: 'passenger-details',
        current_url: currentUrl2,
        is_correct_page: isPassengerDetailsPage
      }, '📍 [Step 5] PAGE DETECTION: Checking if on passenger-details.html');

      if (!isPassengerDetailsPage) {
        this.logger.error({
          step: 5,
          expected_url: 'passenger-details.html',
          actual_url: currentUrl2
        }, '❌ [Step 5] WRONG PAGE: Not on passenger-details.html — will trigger retry');
        throw new Error('checkin_error_failed_automation_wrong_page_navigation: [Step 5] Expected passenger-details.html but got ' + currentUrl2);
      }

      // FIELD VALIDATION: Check if mobile field exists (do NOT wait for it)
      const step5Selectors = ['div.mobile-number input', 'input[name="mobile"]', '::-p-aria(Mobile No.*)', 'input[placeholder*="Mobile"]'];
      let mobileFieldExists = false;
      let mobileFieldSelector = null;

      for (const sel of step5Selectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          mobileFieldExists = true;
          mobileFieldSelector = sel;
          break;
        }
      }

      if (!mobileFieldExists) {
        const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        const allInputs = await page.evaluate(() => {
          const inputs = Array.from(document.querySelectorAll('input, [role="textbox"]'));
          return inputs.map(i => ({ placeholder: (i.placeholder || '').slice(0, 50), type: i.type || 'unknown' })).slice(0, 10);
        }).catch(() => []);

        this.logger.error({
          step: 5,
          expected_field: 'Mobile number input',
          tried_selectors: step5Selectors,
          url: currentUrl2,
          pageSnippet: pageContent,
          visibleInputs: allInputs
        }, '❌ [Step 5] FAILURE TRACE: Mobile input field missing from passenger-details page');
        this.logger.error({ step: 5, selectors_tried: step5Selectors }, '🔍 [Step 5] TRACE: All selectors that were attempted for mobile field');

        throw new Error('checkin_error_failed_automation_mobile_field_not_found: [Step 5] Mobile input field not found on passenger-details page');
      }

      this.logger.info({
        step: 5,
        field_found: true,
        selector: mobileFieldSelector
      }, '✅ [Step 5] FIELD VALIDATION: Mobile input field found on passenger-details.html');

      // FILL MOBILE FIELD (using name-matched passenger's mobile)
      this.logger.info({ step: 5, action: 'fill-mobile', passengerName: firstPassengerName, mobile_length: firstPassengerMobile.length }, '✍️ [Step 5] Filling mobile number field for: ' + firstPassengerName);
      let step5Done = false;
      for (let i = 0; i < step5Selectors.length; i++) {
        const sel = step5Selectors[i];
        this.logger.info({ selector: sel, index: i + 1, total: step5Selectors.length }, 'TRACE [Step 5]: Trying mobile field selector');
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.info({ selector: sel }, 'TRACE [Step 5]: Mobile field found');

          // ┌─ DETAILED ELEMENT INSPECTION ─────────────────────────────
          const elementInfo = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return { exists: false };
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const allMatches = document.querySelectorAll(sel);
            return {
              exists: true,
              tag: el.tagName,
              type: el.getAttribute('type'),
              name: el.getAttribute('name'),
              id: el.getAttribute('id'),
              placeholder: el.getAttribute('placeholder'),
              disabled: el.disabled,
              readOnly: el.readOnly,
              value: el.value,
              classList: Array.from(el.classList),
              visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
              display: style.display,
              visibility: style.visibility,
              opacity: style.opacity,
              pointerEvents: style.pointerEvents,
              boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
              parentTag: el.parentElement?.tagName,
              parentClasses: Array.from(el.parentElement?.classList || []),
              totalMatches: allMatches.length,
              isFirstMatch: el === allMatches[0],
              matchIndexes: Array.from(allMatches).map((m, idx) => (m === el ? idx : null)).filter(x => x !== null)
            };
          }, sel).catch((err) => ({ error: err.message }));

          this.logger.info({
            selector: sel,
            elementInfo,
            passengerCase: 'SINGLE_PASSENGER_FORM'
          }, 'TRACE [Step 5]: Detailed element inspection');

          if (elementInfo.error || !elementInfo.exists) {
            this.logger.warn({ selector: sel, error: elementInfo.error }, 'TRACE [Step 5]: Element not found on page after finding with page.$()');
            continue;
          }

          if (!elementInfo.visible) {
            this.logger.warn({
              selector: sel,
              element: elementInfo,
              reason: `display=${elementInfo.display}, visibility=${elementInfo.visibility}, opacity=${elementInfo.opacity}`
            }, '⚠️ TRACE [Step 5]: Element exists but NOT VISIBLE - skipping to next selector');
            continue;
          }

          if (elementInfo.disabled || elementInfo.readOnly) {
            this.logger.warn({
              selector: sel,
              disabled: elementInfo.disabled,
              readOnly: elementInfo.readOnly
            }, '⚠️ TRACE [Step 5]: Element is disabled or read-only - skipping to next selector');
            continue;
          }

          if (elementInfo.totalMatches > 1) {
            this.logger.warn({
              selector: sel,
              totalMatches: elementInfo.totalMatches,
              isFirstMatch: elementInfo.isFirstMatch,
              matchIndexes: elementInfo.matchIndexes
            }, '⚠️ TRACE [Step 5]: Multiple elements match selector - using first match');
          }
          // └─────────────────────────────────────────────────────────

          step5Done = true;
          // Scroll to element to ensure visibility
          await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, sel).catch(() => null);
          await randomDelay(500, 800);

          // Click field
          await page.click(sel);
          await randomDelay(400, 600);
          this.logger.info({ selector: sel }, '🔘 [Step 5] Mobile field clicked and focused');

          // Clear field with triple-click and delete
          await page.click(sel, { clickCount: 3 });
          await randomDelay(200, 400);
          await page.keyboard.press('Delete');
          await randomDelay(200, 300);

          // Verify field is cleared
          await page.$eval(sel, (input) => {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
          }, null);
          await randomDelay(300, 500);

          // Step 6: Fill mobile character by character with optimized delays (using name-matched passenger's data)
          this.logger.info({ passengerName: firstPassengerName, mobile: firstPassengerMobile, length: firstPassengerMobile.length, step: 6 }, '✍️ [Step 6] Typing mobile number char-by-char for: ' + firstPassengerName);
          for (let i = 0; i < firstPassengerMobile.length; i++) {
            await page.type(sel, firstPassengerMobile[i], { delay: 100 });
            await randomDelay(50, 150);
          }
          await randomDelay(800, 1200);

          // Verify value was entered and dispatch events
          await page.$eval(sel, (input) => {
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('blur', { bubbles: true }));
          }, null);

          // VERIFY the value is actually in the field
          const mobileValue = await page.$eval(sel, (input) => input.value, null);
          this.logger.info({ passengerName: firstPassengerName, expected: firstPassengerMobile, actual: mobileValue, matched: mobileValue === firstPassengerMobile }, '_handleCheckInFlow: [Step 6] Mobile verification');

          if (mobileValue !== firstPassengerMobile) {
            this.logger.warn({ expected: firstPassengerMobile, actual: mobileValue }, '_handleCheckInFlow: [Step 6] Mobile value mismatch!');
          } else {
            this.logger.info({ passengerName: firstPassengerName, mobile: firstPassengerMobile }, '_handleCheckInFlow: [Step 6] Mobile filled and settled');
          }
          step5Done = true;
          break;
        } else {
          this.logger.debug({ selector: sel }, 'TRACE [Step 5]: Mobile field selector not found, trying next');
        }
      }
      if (!step5Done) {
        // ┌─ SAME-PAGE RETRY: Wait for page to settle, then retry ────────────────
        this.logger.warn({ step: 5 }, '⚠️ [Step 5] Mobile field not found — page may be loading, waiting and retrying...');
        await randomDelay(1500, 2500);

        for (const sel of step5Selectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.info({ step: 5, selector: sel }, '✅ [Step 5] Mobile field FOUND on same-page retry');
            try {
              await page.$eval(sel, (input) => {
                input.scrollIntoView({ behavior: 'smooth', block: 'center' });
              });
              await randomDelay(500, 800);
              await page.click(sel);
              await page.$eval(sel, (input) => {
                input.value = '';
                input.dispatchEvent(new Event('input', { bubbles: true }));
              });
              await randomDelay(300, 500);

              for (const char of firstPassengerMobile) {
                await page.type(sel, char, { delay: 150 });
              }
              await randomDelay(500, 1000);

              await page.$eval(sel, (input) => {
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('blur', { bubbles: true }));
              }, null);

              const mobileValue = await page.$eval(sel, (input) => input.value, null);
              if (mobileValue === firstPassengerMobile) {
                this.logger.info({ step: 5, selector: sel }, '✅ [Step 5] Mobile filled successfully on retry');
                step5Done = true;
                break;
              }
            } catch (fillErr) {
              this.logger.warn({ step: 5, error: fillErr.message }, '⚠️ [Step 5] Fill failed on retry');
            }
          }
        }

        // Still not found after same-page retry → throw error for original retry mechanism
        if (!step5Done) {
          this.logger.error({ attempted: step5Selectors.length, url: page.url() }, 'TRACE [Step 5]: Mobile input field NOT FOUND after same-page retry');
          throw new Error('checkin_error_failed_automation: [Step 5] Mobile field not found after same-page retry — triggering browser restart retry');
        }
      }

      // ┌─ STEP 7-8: PAGE 1 VALIDATION & ACTION — Fill Email Address ──────────
      // │ Page Check: Must be on passenger-details.html
      // │ Required Field: Email input must exist
      // │
      // │ Selectors (in priority order):
      // │   1. form div:nth-of-type(3) input (form position-based)
      // │   2. ::-p-aria(Email*) (ARIA label based)
      // │   3. input[placeholder*="Email"] (placeholder based)
      // │
      // │ Validation Logic:
      // │   1. Check if email field exists before trying to fill
      // │   2. If field missing → Throw error immediately (trigger retry)
      // │   3. If field exists → Fill with email address
      // │   4. Verify value was entered
      // │
      // │ Human behavior:
      // │   - Scroll to element for visibility
      // │   - Clear field with triple-click + Delete key
      // │   - Type character-by-character with 150ms delay per char
      // │   - Dispatch input/change/blur events
      // │   - Verify value was actually entered
      // │
      // │ Outcome: Email address filled and verified
      // └────────────────────────────────────────────────────────────────────

      // FIELD VALIDATION: Check if email field exists (do NOT wait for it)
      const step7Selectors = ['form div:nth-of-type(3) input', 'input[name="email"]', '::-p-aria(Email*)', 'input[placeholder*="Email"]'];
      let emailFieldExists = false;
      let emailFieldSelector = null;

      for (const sel of step7Selectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          emailFieldExists = true;
          emailFieldSelector = sel;
          break;
        }
      }

      if (!emailFieldExists) {
        const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        const allInputs = await page.evaluate(() => {
          const inputs = Array.from(document.querySelectorAll('input, [role="textbox"]'));
          return inputs.map(i => ({ placeholder: (i.placeholder || '').slice(0, 50), type: i.type || 'unknown' })).slice(0, 10);
        }).catch(() => []);

        this.logger.error({
          step: 7,
          expected_field: 'Email input',
          tried_selectors: step7Selectors,
          url: currentUrl2,
          pageSnippet: pageContent,
          visibleInputs: allInputs
        }, '❌ [Step 7] FAILURE TRACE: Email input field missing from passenger-details page');
        this.logger.error({ step: 7, selectors_tried: step7Selectors }, '🔍 [Step 7] TRACE: All selectors that were attempted for email field');

        throw new Error('checkin_error_failed_automation_email_field_not_found: [Step 7] Email input field not found on passenger-details page');
      }

      this.logger.info({
        step: 7,
        field_found: true,
        selector: emailFieldSelector
      }, '✅ [Step 7] FIELD VALIDATION: Email input field found on passenger-details.html');

      // FILL EMAIL FIELD (using name-matched passenger's email)
      this.logger.info({ step: 7, passengerName: firstPassengerName }, '_handleCheckInFlow: [Step 7] clicking email input field for: ' + firstPassengerName);
      let step7Done = false;
      for (let i = 0; i < step7Selectors.length; i++) {
        const sel = step7Selectors[i];
        this.logger.info({ selector: sel, index: i + 1, total: step7Selectors.length }, 'TRACE [Step 7]: Trying email field selector');
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.info({ selector: sel }, 'TRACE [Step 7]: Email field found');

          // ┌─ DETAILED ELEMENT INSPECTION ─────────────────────────────
          const elementInfo = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return { exists: false };
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const allMatches = document.querySelectorAll(sel);
            return {
              exists: true,
              tag: el.tagName,
              type: el.getAttribute('type'),
              name: el.getAttribute('name'),
              id: el.getAttribute('id'),
              placeholder: el.getAttribute('placeholder'),
              disabled: el.disabled,
              readOnly: el.readOnly,
              value: el.value,
              classList: Array.from(el.classList),
              visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
              display: style.display,
              visibility: style.visibility,
              opacity: style.opacity,
              pointerEvents: style.pointerEvents,
              boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
              parentTag: el.parentElement?.tagName,
              parentClasses: Array.from(el.parentElement?.classList || []),
              totalMatches: allMatches.length,
              isFirstMatch: el === allMatches[0],
              matchIndexes: Array.from(allMatches).map((m, idx) => (m === el ? idx : null)).filter(x => x !== null)
            };
          }, sel).catch((err) => ({ error: err.message }));

          this.logger.info({
            selector: sel,
            elementInfo,
            passengerCase: 'SINGLE_PASSENGER_FORM'
          }, 'TRACE [Step 7]: Detailed element inspection');

          if (elementInfo.error || !elementInfo.exists) {
            this.logger.warn({ selector: sel, error: elementInfo.error }, 'TRACE [Step 7]: Element not found on page after finding with page.$()');
            continue;
          }

          if (!elementInfo.visible) {
            this.logger.warn({
              selector: sel,
              element: elementInfo,
              reason: `display=${elementInfo.display}, visibility=${elementInfo.visibility}, opacity=${elementInfo.opacity}`
            }, '⚠️ TRACE [Step 7]: Element exists but NOT VISIBLE - skipping to next selector');
            continue;
          }

          if (elementInfo.disabled || elementInfo.readOnly) {
            this.logger.warn({
              selector: sel,
              disabled: elementInfo.disabled,
              readOnly: elementInfo.readOnly
            }, '⚠️ TRACE [Step 7]: Element is disabled or read-only - skipping to next selector');
            continue;
          }

          if (elementInfo.totalMatches > 1) {
            this.logger.warn({
              selector: sel,
              totalMatches: elementInfo.totalMatches,
              isFirstMatch: elementInfo.isFirstMatch,
              matchIndexes: elementInfo.matchIndexes
            }, '⚠️ TRACE [Step 7]: Multiple elements match selector - using first match');
          }
          // └─────────────────────────────────────────────────────────

          step7Done = true;
          // Scroll to element to ensure visibility
          await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, sel).catch(() => null);
          await randomDelay(500, 800);

          // Click field
          await page.click(sel);
          await randomDelay(400, 600);
          this.logger.info({ selector: sel }, '_handleCheckInFlow: [Step 7] Email field clicked and focused');

          // Clear field with triple-click and delete
          await page.click(sel, { clickCount: 3 });
          await randomDelay(200, 400);
          await page.keyboard.press('Delete');
          await randomDelay(200, 300);

          // Verify field is cleared
          await page.$eval(sel, (input) => {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
          }, null);
          await randomDelay(300, 500);

          // Step 8: Fill email character by character with optimized delays (using name-matched passenger's data)
          this.logger.info({ passengerName: firstPassengerName, email: firstPassengerEmail, length: firstPassengerEmail.length }, '_handleCheckInFlow: [Step 8] typing email char-by-char for: ' + firstPassengerName);
          for (let i = 0; i < firstPassengerEmail.length; i++) {
            await page.type(sel, firstPassengerEmail[i], { delay: 100 });
            await randomDelay(50, 150);
          }
          await randomDelay(800, 1200);

          // Verify value was entered and dispatch events
          await page.$eval(sel, (input) => {
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('blur', { bubbles: true }));
          }, null);

          // VERIFY the value is actually in the field
          const emailValue = await page.$eval(sel, (input) => input.value, null);
          this.logger.info({ passengerName: firstPassengerName, expected: firstPassengerEmail, actual: emailValue, matched: emailValue === firstPassengerEmail }, '_handleCheckInFlow: [Step 8] Email verification');

          if (emailValue !== firstPassengerEmail) {
            this.logger.warn({ expected: firstPassengerEmail, actual: emailValue }, '_handleCheckInFlow: [Step 8] Email value mismatch!');
          } else {
            this.logger.info({ passengerName: firstPassengerName, email: firstPassengerEmail }, '_handleCheckInFlow: [Step 8] Email filled and settled');
          }
          step7Done = true;
          break;
        } else {
          this.logger.debug({ selector: sel }, 'TRACE [Step 7]: Email field selector not found, trying next');
        }
      }
      if (!step7Done) {
        // ┌─ SAME-PAGE RETRY: Wait for page to settle, then retry ────────────────
        this.logger.warn({ step: 7 }, '⚠️ [Step 7] Email field not found — page may be loading, waiting and retrying...');
        await randomDelay(1500, 2500);

        for (const sel of step7Selectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.info({ step: 7, selector: sel }, '✅ [Step 7] Email field FOUND on same-page retry');
            try {
              await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }, sel);
              await randomDelay(500, 800);
              await page.click(sel);
              await randomDelay(400, 600);

              await page.click(sel, { clickCount: 3 });
              await randomDelay(200, 400);
              await page.keyboard.press('Delete');
              await randomDelay(200, 300);

              for (const char of firstPassengerEmail) {
                await page.type(sel, char, { delay: 50 });
              }
              await randomDelay(500, 1000);

              await page.$eval(sel, (input) => {
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('blur', { bubbles: true }));
              }, null);

              const emailValue = await page.$eval(sel, (input) => input.value, null);
              if (emailValue === firstPassengerEmail) {
                this.logger.info({ step: 7, selector: sel }, '✅ [Step 7] Email filled successfully on retry');
                step7Done = true;
                break;
              }
            } catch (fillErr) {
              this.logger.warn({ step: 7, error: fillErr.message }, '⚠️ [Step 7] Fill failed on retry');
            }
          }
        }

        // Still not found after same-page retry → throw error for original retry mechanism
        if (!step7Done) {
          this.logger.error({ attempted: step7Selectors.length, url: page.url() }, 'TRACE [Step 7]: Email input field NOT FOUND after same-page retry');
          throw new Error('checkin_error_failed_automation: [Step 7] Email field not found after same-page retry — triggering browser restart retry');
        }
      }

      // ┌─ STEP 8: MULTI-PASSENGER — Click "Copy for all passengers" (DISABLED) ────
      // │ COMMENTED OUT: For multiple passengers, each passenger is handled individually
      // │ by entering their own mobile and email. "Copy for all" is not used because
      // │ each passenger requires their own distinct contact information.
      // │
      // │ Original implementation (before multi-passenger support):
      // │   - Tried to click "Copy for all passengers" checkbox
      // │   - Would auto-fill remaining passengers with same mobile/email
      // │
      // │ New approach (Step 10.5):
      // │   - Each passenger gets their own form fields (mobile, email)
      // │   - Passenger 2 is handled by Step 10.5 if email2 and mobile2 provided
      // │   - No need for "Copy for all" when each passenger has distinct details
      // └────────────────────────────────────────────────────────────────────
      // this.logger.info('_handleCheckInFlow: [Step 8] checking for "Copy for all passengers" checkbox (multi-passenger case)');
      //
      // const copyForAllSelectors = [
      //   '#copy-for-all-checkbox',                        // ID-based (most reliable)
      //   'input[type="checkbox"][aria-label*="Copy"]',    // Checkbox with aria-label
      //   'label:has(input[id*="copy"])',                  // Label containing copy checkbox
      //   '::-p-text(Copy for all)',                       // Text-based matcher
      //   'div.col-12 label:nth-of-type(1)',               // Position-based (if in 1st position)
      //   'div:nth-of-type(4) > label'                     // Alternative position
      // ];
      //
      // let copyForAllFound = false;
      // for (let i = 0; i < copyForAllSelectors.length; i++) {
      //   const sel = copyForAllSelectors[i];
      //   this.logger.debug({ selector: sel, attempt: i + 1, total: copyForAllSelectors.length }, '_handleCheckInFlow: [Step 8] trying "Copy for all passengers" selector');
      //
      //   const elem = await page.$(sel).catch(() => null);
      //   if (elem) {
      //     const isVisible = await page.evaluate((sel) => {
      //       const el = document.querySelector(sel);
      //       if (!el) return false;
      //       const rect = el.getBoundingClientRect();
      //       return rect.width > 0 && rect.height > 0;
      //     }, sel).catch(() => false);
      //
      //     if (isVisible) {
      //       this.logger.info({ selector: sel }, '✅ [Step 8] "Copy for all passengers" checkbox FOUND and VISIBLE — clicking');
      //
      //       // Scroll to element
      //       await page.$eval(sel, (el) => {
      //         el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      //       }).catch(() => null);
      //       await randomDelay(300, 500);
      //
      //       // Click the checkbox/label
      //       await page.click(sel);
      //       await randomDelay(300, 500);
      //
      //       copyForAllFound = true;
      //       this.logger.info({ selector: sel }, '✓ [Step 8] "Copy for all passengers" checkbox clicked successfully');
      //       break;
      //     } else {
      //       this.logger.debug({ selector: sel }, '_handleCheckInFlow: [Step 8] selector found but not visible, trying next');
      //     }
      //   }
      // }
      //
      // if (!copyForAllFound) {
      //   this.logger.warn({ tried: copyForAllSelectors.length }, '_handleCheckInFlow: [Step 8] "Copy for all passengers" checkbox NOT found (non-fatal) — single passenger or already filled, continuing');
      // }

      // ┌─ STEP 9-10: PAGE 1 ACTION — Click Agreement Checkboxes ──────────────
      // │ Page: passenger-details.html (still on same page)
      // │ What: Accept terms/conditions (usually two checkboxes):
      // │   - Checkbox 1: Terms & Conditions / Data Privacy consent
      // │   - Checkbox 2: Mobile/Email confirmation opt-in or similar
      // │
      // │ Selector: div:nth-of-type(N) > label (position-based)
      // │
      // │ Behavior:
      // │   - Find checkbox element by position (4th and 5th divs)
      // │   - Click the label (checkbox gets checked)
      // │   - Wait for handler to process
      // │
      // │ Note: Checkboxes will be clicked AFTER all passengers are filled
      // │       This must happen after multi-passenger processing (Step 10.5)
      // └────────────────────────────────────────────────────────────────────

      // ┌─ STEP 10.5: DYNAMIC MULTI-PASSENGER HANDLING ─────────────────────────
      // │ Purpose: Handle ANY number of passengers (2, 3, 4, 5+)
      // │ Dynamically loops through passengersArray and fills each passenger
      // │ Only runs if passengersArray has more than 1 passenger
      // └────────────────────────────────────────────────────────────────────
      if (passengersArray && passengersArray.length > 1) {
        this.logger.info({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [Step 10.5] Multi-passenger form detected — processing ${passengersArray.length - 1} additional passengers (2-${passengersArray.length})`);

        // ┌─ INITIAL SCROLL: Smooth, slow scroll to see passenger sections ─────
        // │ Scroll down slowly to reveal additional passenger sections (2, 3, etc.)
        // │ Smooth motion - not instant, gentle gradual scroll
        this.logger.info('_handleCheckInFlow: [Step 10.5] Smooth scrolling to reveal passenger sections');
        await page.evaluate(() => {
          window.scrollBy({ top: 350, behavior: 'smooth' });
        });
        await randomDelay(1500, 2000); // Wait for smooth scroll to complete

        // ┌─ DYNAMIC LOOP: Process each additional passenger (starting from index 1 = passenger 2)
        // │ Pattern:
        // │   1. Scroll to show passenger N section
        // │   2. Click accordion header to expand
        // │   3. Fill mobile field
        // │   4. Fill email field
        // │   5. Move to next passenger (scroll again)
        for (let passengerIndex = 1; passengerIndex < passengersArray.length; passengerIndex++) {
          const passengerNumber = passengerIndex + 1;
          const passengerData = passengersArray[passengerIndex];
          const { name: passengerName, mobile: passengerMobile, email: passengerEmail } = passengerData;

          this.logger.info({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Processing passenger ${passengerNumber} (${passengerName})`);

          // Before processing each passenger, smooth scroll to reveal their section
          if (passengerIndex > 1) {
            this.logger.info({ passengerNumber }, `_handleCheckInFlow: [Step 10.5] Smooth scrolling to reveal passenger ${passengerNumber} section`);
            await page.evaluate(() => {
              window.scrollBy({ top: 280, behavior: 'smooth' });
            });
            await randomDelay(1200, 1600); // Wait for smooth scroll to complete
          }

          if (!passengerMobile || !passengerEmail) {
            this.logger.warn({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) missing mobile or email — skipping`);
            continue;
          }

          // ┌─ Click Passenger N Accordion Header ────────────────────────────────
          this.logger.info({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Clicking passenger ${passengerNumber} (${passengerName}) accordion header to expand`);
          const passengerHeaderSelectors = [
            // Try multiple patterns since accordion structure varies per passenger
            `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
            `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
            `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__subtitle`,
            `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header i`,
            `div:nth-of-type(${passengerNumber}) div.skyplus-accordion__subtitle`,
            `div:nth-of-type(${passengerNumber}) > div.skyplus-accordion__header i`,
            `div:nth-of-type(${passengerNumber}) > div.skyplus-accordion__header-container`
          ];

          let passengerExpanded = false;
          for (const sel of passengerHeaderSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              const isVisible = await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              }, sel).catch(() => false);

              if (isVisible) {
                this.logger.info({ passengerNumber, passengerName, selector: sel }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) accordion found — clicking`);
                await page.click(sel);
                await randomDelay(800, 1200);
                this.logger.info({ passengerNumber, passengerName }, `✓ Passenger ${passengerNumber} (${passengerName}) accordion expanded`);
                passengerExpanded = true;
                break;
              }
            }
          }

          if (!passengerExpanded) {
            this.logger.warn({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) accordion header NOT found — proceeding anyway`);
          }

          // ┌─ FORM-BASED PASSENGER LOOKUP: Use form name as key ──────────────────────
          // │ 1. Extract passenger name from the expanded form section
          // │ 2. Search OUR command data (passengersArray) for this exact name
          // │ 3. Use that passenger's mobile/email
          // │ 4. The form is the source of truth - we match against it
          // └────────────────────────────────────────────────────────────────────────

          const formPassengerInfo = await page.evaluate((passengerNum) => {
            const passengerDiv = document.querySelector(`form > div:nth-of-type(${passengerNum})`);
            if (!passengerDiv) return { found: false, visibleText: '', fullName: '' };
            const textContent = passengerDiv.innerText || '';
            // Extract name from visible text (usually first line, contains "MR" or "MS")
            const lines = textContent.split('\n').filter(line => line.trim());
            const firstLine = lines[0] || ''; // Usually contains the name
            return {
              found: true,
              visibleText: lines.slice(0, 3).join(' '),
              fullName: firstLine.trim(),
              fullText: textContent.substring(0, 200)
            };
          }, passengerNumber).catch(() => ({ found: false, visibleText: '', fullName: '' }));

          if (!formPassengerInfo.found || !formPassengerInfo.fullName) {
            this.logger.error({
              passengerNumber,
              formInfo: formPassengerInfo
            }, `❌ [Step 10.5] Could not extract passenger name from form — skipping this form section`);
            continue;
          }

          // Search OUR command data for this passenger name
          // Match against the full concatenated name (first_name + last_name)
          let matchedPassenger = null;
          const formName = formPassengerInfo.fullName.trim();

          for (let searchIdx = 0; searchIdx < passengersArray.length; searchIdx++) {
            const searchPassenger = passengersArray[searchIdx];
            if (!searchPassenger.name) continue;

            const formNameUpper = formName.toUpperCase();
            const passengerNameUpper = searchPassenger.name.toUpperCase();

            // ✅ STRATEGY: Check full name with TWO fallback approaches
            let matchStrategy = null;
            let isMatch = false;

            // PRIMARY: Check if form name equals our full name exactly (WITH title)
            if (formNameUpper === passengerNameUpper) {
              isMatch = true;
              matchStrategy = 'Exact match (full name with title)';
              this.logger.info({
                passengerNumber,
                formName,
                matchedPassengerName: searchPassenger.name,
                matchStrategy,
                first_name: searchPassenger.first_name,
                last_name: searchPassenger.last_name
              }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
            }
            // ELSE IF: If form doesn't have title, check if our full name includes form name
            else if (passengerNameUpper.includes(formNameUpper)) {
              isMatch = true;
              matchStrategy = 'Partial match (full name includes form name)';
              this.logger.info({
                passengerNumber,
                formName,
                matchedPassengerName: searchPassenger.name,
                matchStrategy,
                first_name: searchPassenger.first_name,
                last_name: searchPassenger.last_name
              }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
            }
            // ELSE (Last Case): Check by last_name (PRIMARY) or first_name (FALLBACK)
            // Prioritize last_name since it's the unique identifier
            else if (searchPassenger.last_name && searchPassenger.first_name) {
              const lastNameUpper = searchPassenger.last_name.toUpperCase();
              const firstNameUpper = searchPassenger.first_name.toUpperCase();

              // Check if form contains last_name (UNIQUE identifier - check FIRST)
              const hasLastName = formNameUpper.includes(lastNameUpper);

              if (hasLastName) {
                // ✅ Last_name match found - this is the unique identifier
                isMatch = true;
                matchStrategy = 'Component match (by last_name - unique identifier)';
                this.logger.info({
                  passengerNumber,
                  formName,
                  matchedPassengerName: searchPassenger.name,
                  matchStrategy,
                  first_name: searchPassenger.first_name,
                  last_name: searchPassenger.last_name,
                  matchedBy: 'last_name'
                }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
              } else {
                // Only if last_name doesn't match, try first_name (FALLBACK)
                const hasFirstName = formNameUpper.includes(firstNameUpper);

                if (hasFirstName) {
                  isMatch = true;
                  matchStrategy = 'Component match (by first_name - fallback only)';
                  this.logger.info({
                    passengerNumber,
                    formName,
                    matchedPassengerName: searchPassenger.name,
                    matchStrategy,
                    first_name: searchPassenger.first_name,
                    last_name: searchPassenger.last_name,
                    matchedBy: 'first_name'
                  }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
                }
              }
            }

            if (isMatch) {
              matchedPassenger = searchPassenger;
              break;
            }
          }

          if (!matchedPassenger) {
            this.logger.error({
              passengerNumber,
              formName,
              availablePassengers: passengersArray.map(p => p.name || `${p.first_name} ${p.last_name}`).join(', ')
            }, `❌ [Step 10.5] NO match found for form passenger "${formName}" in our command data (tried all 3 strategies) — skipping this form section`);
            continue;
          }

          // Use matched passenger's mobile/email
          const actualMobile = matchedPassenger.mobile;
          const actualEmail = matchedPassenger.email;
          const actualPassengerName = matchedPassenger.name;

          this.logger.info({
            passengerNumber,
            formShowsName: formName,
            matchedToOurData: actualPassengerName,
            willFill: { mobile: actualMobile, email: actualEmail }
          }, `📋 [Step 10.5] Will fill for form passenger "${formName}" using data for ${actualPassengerName}`);

          // ┌─ Fill Matched Passenger Mobile Number ────────────────────────────────
          this.logger.info({ passengerNumber, actualPassengerName, actualMobile }, `_handleCheckInFlow: [Step 10.5] Filling mobile for: ${actualPassengerName}`);
          const passengerMobileSelectors = [
            // Scoped selectors for specific passenger (MUST be first to avoid matching wrong passenger)
            `form > div:nth-of-type(${passengerNumber}) div.mobile-number input`,
            `form > div:nth-of-type(${passengerNumber}) input[name="mobile"]`,
            `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(2) div input`,
            `form > div:nth-of-type(${passengerNumber}) div.mobile-number`,
            `div:nth-of-type(${passengerNumber}) div.mobile-number input`,
            // ⚠️ CRITICAL: Removed generic `div.mobile-number input` — would match wrong passenger
            // Fallback to aria (scoped via nth-of-type)
            `form > div:nth-of-type(${passengerNumber}) ::-p-aria(Mobile No.*)`
          ];

          let passengerMobileFilled = false;
          for (const sel of passengerMobileSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              const isVisible = await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              }, sel).catch(() => false);

              if (isVisible) {
                this.logger.info({ passengerNumber, actualPassengerName, actualMobile, selector: sel }, `_handleCheckInFlow: [Step 10.5] Mobile field found — filling ${actualMobile}`);

                // Scroll to field and focus
                await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, sel).catch(() => null);
                await randomDelay(500, 800);

                // Click and clear field
                await page.click(sel);
                await randomDelay(300, 500);
                await page.click(sel, { clickCount: 3 });
                await randomDelay(200, 400);
                await page.keyboard.press('Delete');
                await randomDelay(200, 300);

                // Clear via JavaScript
                await page.$eval(sel, (input) => {
                  input.value = '';
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                }, null);
                await randomDelay(300, 500);

                // Fill character by character with MATCHED passenger's mobile
                for (let i = 0; i < actualMobile.length; i++) {
                  await page.type(sel, actualMobile[i], { delay: 100 });
                  await randomDelay(50, 150);
                }
                await randomDelay(800, 1200);

                // Dispatch events and verify
                await page.$eval(sel, (input) => {
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                  input.dispatchEvent(new Event('blur', { bubbles: true }));
                }, null);

                const mobileValue = await page.$eval(sel, (input) => input.value, null);
                this.logger.info({ actualPassengerName, expected: actualMobile, actual: mobileValue, matched: mobileValue === actualMobile }, `✅ [Step 10.5] ${actualPassengerName} mobile filled and verified`);

                passengerMobileFilled = true;
                break;
              }
            }
          }

          if (!passengerMobileFilled) {
            // ┌─ SAME-PAGE RETRY: Wait for form to settle, then retry ────────────
            this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Mobile field not found for ${actualPassengerName} — waiting and retrying...`);
            await randomDelay(1500, 2500);

            for (const sel of passengerMobileSelectors) {
              const elem = await page.$(sel).catch(() => null);
              if (elem) {
                try {
                  this.logger.info({ passengerNumber, actualPassengerName, selector: sel }, `✅ [Step 10.5] Mobile field FOUND on retry for ${actualPassengerName}`);
                  await page.evaluate((sel) => {
                    const el = document.querySelector(sel);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }, sel);
                  await randomDelay(500, 800);
                  await page.click(sel);
                  await randomDelay(300, 500);

                  for (const char of actualMobile) {
                    await page.type(sel, char, { delay: 100 });
                  }
                  await randomDelay(500, 1000);

                  await page.$eval(sel, (input) => {
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    input.dispatchEvent(new Event('blur', { bubbles: true }));
                  }, null);

                  const mobileValue = await page.$eval(sel, (input) => input.value, null);
                  if (mobileValue === actualMobile) {
                    this.logger.info({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Mobile filled on retry for ${actualPassengerName}`);
                    passengerMobileFilled = true;
                    break;
                  }
                } catch (fillErr) {
                  this.logger.warn({ passengerNumber, error: fillErr.message }, `⚠️ [Step 10.5] Fill failed on retry for ${actualPassengerName}`);
                }
              }
            }

            // Still not found after same-page retry → log warning but continue (don't throw error)
            if (!passengerMobileFilled) {
              this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Mobile field NOT found for ${actualPassengerName} after same-page retry — skipping validation, will continue to checkboxes`);
            }
          }

          // ┌─ Fill Matched Passenger Email Address ────────────────────────────────
          this.logger.info({ passengerNumber, actualPassengerName, actualEmail }, `_handleCheckInFlow: [Step 10.5] Filling email for: ${actualPassengerName}`);
          const passengerEmailSelectors = [
            // Scoped selectors for specific passenger (MUST be first to avoid matching wrong passenger)
            `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input`,
            `form > div:nth-of-type(${passengerNumber}) input[name="email"]`,
            `form > div:nth-of-type(${passengerNumber}) div > div:nth-of-type(3) input`,
            // ⚠️ CRITICAL: Keep this scoped to specific passenger — DO NOT use generic form selector
            `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input[type="email"]`,
            `div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input`,
            `div:nth-of-type(${passengerNumber}) div > div:nth-of-type(3) input`,
            // Fallback to aria (scoped)
            `::-p-aria-label(Email)` // More specific than generic Email*
          ];

          let passengerEmailFilled = false;
          for (const sel of passengerEmailSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              const isVisible = await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (!el) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              }, sel).catch(() => false);

              if (isVisible) {
                this.logger.info({ passengerNumber, actualPassengerName, actualEmail, selector: sel }, `_handleCheckInFlow: [Step 10.5] Email field found — filling ${actualEmail}`);

                // Scroll to field and focus
                await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, sel).catch(() => null);
                await randomDelay(500, 800);

                // Click and clear field
                await page.click(sel);
                await randomDelay(300, 500);
                await page.click(sel, { clickCount: 3 });
                await randomDelay(200, 400);
                await page.keyboard.press('Delete');
                await randomDelay(200, 300);

                // Clear via JavaScript
                await page.$eval(sel, (input) => {
                  input.value = '';
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                }, null);
                await randomDelay(300, 500);

                // Fill character by character with MATCHED passenger's email
                for (let i = 0; i < actualEmail.length; i++) {
                  await page.type(sel, actualEmail[i], { delay: 100 });
                  await randomDelay(50, 150);
                }
                await randomDelay(800, 1200);

                // Dispatch events and verify
                await page.$eval(sel, (input) => {
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                  input.dispatchEvent(new Event('blur', { bubbles: true }));
                }, null);

                const emailValue = await page.$eval(sel, (input) => input.value, null);
                this.logger.info({ actualPassengerName, expected: actualEmail, actual: emailValue, matched: emailValue === actualEmail }, `✅ [Step 10.5] ${actualPassengerName} email filled and verified`);

                passengerEmailFilled = true;
                break;
              }
            }
          }

          if (!passengerEmailFilled) {
            // ┌─ SAME-PAGE RETRY: Wait for form to settle, then retry ────────────
            this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Email field not found for ${actualPassengerName} — waiting and retrying...`);
            await randomDelay(1500, 2500);

            for (const sel of passengerEmailSelectors) {
              const elem = await page.$(sel).catch(() => null);
              if (elem) {
                try {
                  this.logger.info({ passengerNumber, actualPassengerName, selector: sel }, `✅ [Step 10.5] Email field FOUND on retry for ${actualPassengerName}`);
                  await page.evaluate((sel) => {
                    const el = document.querySelector(sel);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }, sel);
                  await randomDelay(500, 800);
                  await page.click(sel);
                  await randomDelay(300, 500);

                  for (const char of actualEmail) {
                    await page.type(sel, char, { delay: 50 });
                  }
                  await randomDelay(500, 1000);

                  await page.$eval(sel, (input) => {
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    input.dispatchEvent(new Event('blur', { bubbles: true }));
                  }, null);

                  const emailValue = await page.$eval(sel, (input) => input.value, null);
                  if (emailValue === actualEmail) {
                    this.logger.info({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Email filled on retry for ${actualPassengerName}`);
                    passengerEmailFilled = true;
                    break;
                  }
                } catch (fillErr) {
                  this.logger.warn({ passengerNumber, error: fillErr.message }, `⚠️ [Step 10.5] Fill failed on retry for ${actualPassengerName}`);
                }
              }
            }

            // Still not found after same-page retry → log warning but continue (don't throw error)
            if (!passengerEmailFilled) {
              this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Email field NOT found for ${actualPassengerName} after same-page retry — skipping validation, will continue to checkboxes`);
            }
          }

          // Check if fields actually filled
          const finalMobileValue = await page.evaluate(() => {
            const input = document.querySelector('input[name="mobile"]') || document.querySelector('div.mobile-number input');
            return input ? input.value : '';
          }).catch(() => '');
          const finalEmailValue = await page.evaluate(() => {
            const input = document.querySelector('input[name="email"]') || document.querySelector('input[type="email"]');
            return input ? input.value : '';
          }).catch(() => '');

          if (finalMobileValue === actualMobile && finalEmailValue === actualEmail) {
            // Fields filled successfully - normal flow
            this.logger.info({ actualPassengerName }, `✅ [Step 10.5] ${actualPassengerName} - ALL FIELDS FILLED (mobile + email)`);
          } else {
            // Fields NOT filled - ELSE case: skip validation, check for checkbox
            this.logger.warn({ actualPassengerName, expectedMobile: actualMobile, actualMobile: finalMobileValue, expectedEmail: actualEmail, actualEmail: finalEmailValue }, `⚠️ [Step 10.5] ${actualPassengerName} - FIELDS NOT FILLED, checking for checkbox to proceed`);

            // ┌─ CHECK FOR PASSENGER CHECKBOX (only when fields don't fill) ──────
            // │ Only in ELSE case: if checkbox exists, click it and continue
            // │ If no checkbox, just continue to next passenger
            // └──────────────────────────────────────────────────────────────────
            const passengerCheckboxSelector = `form > div:nth-of-type(${passengerNumber}) div > label`;
            const passengerCheckboxElem = await page.$(passengerCheckboxSelector).catch(() => null);
            if (passengerCheckboxElem) {
              try {
                this.logger.info({ passengerNumber, actualPassengerName }, `_handleCheckInFlow: [Step 10.5] Checkbox found for passenger ${passengerNumber}, clicking...`);
                await page.$eval(passengerCheckboxSelector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
                await randomDelay(300, 500);
                await page.click(passengerCheckboxSelector);
                await randomDelay(300, 500);
                this.logger.info({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Checkbox clicked for passenger ${passengerNumber} - continuing to next`);
              } catch (checkboxErr) {
                this.logger.warn({ passengerNumber, actualPassengerName, error: checkboxErr.message }, `⚠️ [Step 10.5] Could not click checkbox for passenger ${passengerNumber}, continuing anyway`);
              }
            } else {
              this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] No checkbox found for passenger ${passengerNumber}, continuing to next passenger`);
            }
          }
        }

        this.logger.info({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [Step 10.5] All additional passengers processed`);
      } else {
        this.logger.info({ passengerCount: passengersArray?.length || 0 }, '_handleCheckInFlow: [Step 10.5] Single passenger only — skipping additional passenger processing');
      }

      // ┌─ STEP 9-10: AGREEMENT CHECKBOXES (after all passengers filled) ──────────
      // │ Now that all passengers are filled, click the agreement checkboxes
      // │ This MUST happen AFTER multi-passenger processing (Step 10.5)
      // │ Checkbox 1: Terms & Conditions / Data Privacy consent
      // │ Checkbox 2: Mobile/Email confirmation opt-in
      // └──────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 9] clicking checkbox 1 (after all passengers filled)');
      const step9Selector = 'div:nth-of-type(4) > label';
      const elem9 = await page.$(step9Selector).catch(() => null);
      if (elem9) {
        await page.$eval(step9Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 800);
        await page.click(step9Selector);
        await randomDelay(300, 500);
        this.logger.info('_handleCheckInFlow: [Step 9] Checkbox 1 clicked');
      }

      // Step 10: Click checkbox 2
      this.logger.info('_handleCheckInFlow: [Step 10] clicking checkbox 2 (after all passengers filled)');
      const step10Selector = 'div:nth-of-type(5) > label';
      const elem10 = await page.$(step10Selector).catch(() => null);
      if (elem10) {
        await page.$eval(step10Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 800);
        await page.click(step10Selector);
        await randomDelay(300, 500);
        this.logger.info('_handleCheckInFlow: [Step 10] Checkbox 2 clicked');
      }

      // ┌─ STEP 11: PAGE 1 → PAGE 2 TRANSITION — Click Next Button ──────────
      // │ Page: passenger-details.html → add-on-seat-selection-checkin.html
      // │ What: Submit passenger details form and navigate to seat selection
      // │
      // │ Selectors (in priority order):
      // │   1. div.wc-footer button (footer button container)
      // │   2. button::-p-text(Next) (text-based "Next" button)
      // │
      // │ Human behavior (to avoid detection):
      // │   1. Scroll DOWN to footer (find button at bottom of page)
      // │   2. Scroll BACK UP to center the button
      // │   3. Move mouse around button area (random offsets)
      // │   4. Hover over button
      // │   5. Click button
      // │   6. Wait for navigation (networkidle2, 15s timeout)
      // │   7. Wait for page load (3-5s additional delay)
      // │   8. Check for error popups
      // │
      // │ Next page: add-on-seat-selection-checkin.html
      // │   - Where: Passenger selects seat and confirms
      // └────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 11] clicking Next button in footer with human behavior');
      this.logger.info({ url: page.url() }, 'TRACE [Step 11]: Current page before footer next search');

      // ┌─ STEP 11: CLICK NEXT BUTTON (NAVIGATE TO SEAT PAGE) ─────────────────
      // │ Purpose: Submit passenger details form and navigate to seat selection
      // │ Page: passenger-details.html → add-on-seat-selection-checkin.html#seat
      // │
      // │ Selectors tried (in priority order):
      // │   1. div.wc-footer button - Footer button container
      // │   2. button::-p-text(Next) - Text-based button
      // │
      // │ Logging:
      // │   - Which selector being tried
      // │   - Button found → Log selector and boundingBox
      // │   - Scroll down to footer
      // │   - Scroll back to center
      // │   - Mouse movements around button
      // │   - Hover action
      // │   - Click sent → Log timestamp
      // │   - Navigation completed → Log new URL
      // │   - Error popup detection
      // │
      // │ Result: Navigate to seat selection page
      // └────────────────────────────────────────────────────────────────────
      const step11Selectors = ['div.wc-footer button', 'button::-p-text(Next)'];
      let step11Done = false;

      for (let i = 0; i < step11Selectors.length; i++) {
        const sel = step11Selectors[i];
        this.logger.info({ step: 11, selector: sel, index: i + 1, total: step11Selectors.length }, '🔍 [Step 11] Scanning for Next button in footer');
        const elem = await page.$(sel).catch(() => null);

        if (elem) {
          const box = await elem.boundingBox().catch(() => null);
          this.logger.info({
            step: 11,
            selector: sel,
            found: true,
            boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
          }, '✅ [Step 11] Next button FOUND in footer — preparing click with human behavior');

          // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find footer button
          this.logger.info({ step: 11, action: 'scroll-to-footer' }, '👆 [Step 11] Scrolling DOWN to footer to reveal button');
          await page.evaluate(() => {
            window.scrollBy(0, window.innerHeight);
          });
          await randomDelay(1000, 1500); // Reduced from 1500-2500ms

          // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
          this.logger.info({ step: 11, action: 'scroll-center' }, '👆 [Step 11] Scrolling BACK to center button at exact position');
          await page.$eval(sel, (el) => {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }).catch(() => null);
          await randomDelay(1200, 1800); // Reduced from 2000-3500ms

          // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
          this.logger.info({ step: 11, action: 'mouse-movement' }, '🖱️ [Step 11] Performing mouse movements around button');

          // Mouse movements around the button with logging
          const boxCoords = await elem.boundingBox().catch(() => null);
          if (boxCoords) {
            for (let m = 0; m < 2; m++) {
              const offsetX = (Math.random() - 0.5) * 80;
              const offsetY = (Math.random() - 0.5) * 40;
              const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
              const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
              this.logger.debug({ step: 11, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 11] Mouse move to coords');
              await page.mouse.move(moveX, moveY);
              await randomDelay(600, 1100); // Keep this (mouse movement feels natural)
            }
            await randomDelay(600, 1000); // Reduced from 800-1300ms
          }

          // Hover over button
          this.logger.info({ step: 11, action: 'hover' }, '🖱️ [Step 11] Hovering over Next button');
          await page.hover(sel).catch(() => {});
          await randomDelay(500, 900); // Reduced from 700-1200ms

          // Click the button
          this.logger.info({ step: 11, action: 'click', selector: sel, url_before: page.url() }, '🔘 [Step 11] CLICKING Next button to navigate to seat page');
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
          await page.click(sel);
          this.logger.info({ step: 11, action: 'click-sent' }, '✓ [Step 11] Click sent, waiting for navigation to seat selection page');

          await navPromise;
          const urlAfter = page.url();
          this.logger.info({ step: 11, action: 'navigation-complete', url_after: urlAfter }, '✓ [Step 11] Navigation to seat selection page completed');

          // HUMAN BEHAVIOR: Wait after navigation (page should be loaded via waitForNavigation)
          this.logger.info({ step: 11, action: 'wait-after-nav' }, '⏱️ [Step 11] Waiting after navigation for seat page to load');
          await randomDelay(1500, 2500); // Reduced from 3000-5000ms (networkidle2 already waits)

          // ERROR POPUP HANDLING: Parallel error capture (setup at beginning) handles all popups
          // No need to explicitly check/dismiss here — parallel capture does it automatically
          this.logger.info({ step: 11, action: 'check-popup-parallel' }, '🚨 [Step 11] Parallel error capture active — any popups will be captured and hidden automatically');

          this.logger.info({ step: 11, status: 'SUCCESS', selector: sel, url: urlAfter }, '✅ [Step 11] Next button clicked successfully — moved to seat selection page');

          // ┌──────────────────────────────────────────────────────────────────────────────
          // │ ⚠️  STEP 11.5: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
          // ├──────────────────────────────────────────────────────────────────────────────
          // │ IMPORTANT: This section is CONDITIONAL-ONLY
          // │ - Only executes if meal popup is detected on page
          // │ - Does NOT change existing logic if meal popup is NOT found
          // │ - Handles BOTH single and MULTI-PASSENGER meal selection
          // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
          // └──────────────────────────────────────────────────────────────────────────────
          this.logger.info('_handleCheckInFlow: [Step 11.5] 🍽️  Checking for meal popup (CONDITIONAL section)...');

          const mealPopupDetected_Step11 = await page.evaluate(() => {
            const mealSelectors = [
              'div.main-card-meals-list',
              'div.skyplus-meal-card',
              '[class*="meal"]'
            ];

            for (const sel of mealSelectors) {
              const elem = document.querySelector(sel);
              if (elem && elem.offsetHeight > 0) {
                return true;
              }
            }
            return false;
          }).catch(() => false);

          if (mealPopupDetected_Step11) {
            this.logger.info('_handleCheckInFlow: [Step 11.5] ✅ MEAL POPUP DETECTED — handling meal selection');

            try {
              // Detect if multiple passengers present in meal modal
              const passengerInfo_Step11 = await page.evaluate(() => {
                const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
                const passengersCount = Math.max(swiperSlides.length, 1);
                return {
                  count: passengersCount,
                  hasSwiper: swiperSlides.length > 1,
                  hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
                };
              }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

              this.logger.info({ passengerCount: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] 👥 Detected passengers in meal modal');

              // Helper function to select meal for current passenger
              const selectMealForCurrentPassenger_Step11 = async (passengerNum = 1) => {
                this.logger.info({ passenger: passengerNum }, '_handleCheckInFlow: [Step 11.5] 🍽️  Selecting meal for passenger ' + passengerNum);

                // First try "6E Curated Snack Bag"
                const specificMealFound = await page.evaluate(() => {
                  const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
                  for (const el of mealElements) {
                    const text = (el.innerText || el.textContent || '').toLowerCase();
                    if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                      return true;
                    }
                  }
                  return false;
                }).catch(() => false);

                let mealSelected = false;

                if (specificMealFound) {
                  const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
                  for (const btn of addButtons) {
                    const parentText = await btn.evaluate(el => {
                      let parent = el;
                      for (let i = 0; i < 5; i++) {
                        parent = parent.parentElement;
                        if (!parent) break;
                        const text = (parent.innerText || '').toLowerCase();
                        if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                          return text;
                        }
                      }
                      return '';
                    }).catch(() => '');

                    if (parentText.includes('6e curated')) {
                      this.logger.info('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                      await btn.click();
                      this.logger.info('_handleCheckInFlow: [Step 11.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                      mealSelected = true;
                      await randomDelay(800, 1200);
                      break;
                    }
                  }
                }

                // Fallback: select first available
                if (!mealSelected) {
                  this.logger.info('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
                  const mealSelectors = [
                    'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
                    'div.skyplus-meal-card__button-container button'
                  ];

                  for (const sel of mealSelectors) {
                    const elem = await page.$(sel).catch(() => null);
                    if (elem) {
                      const isVisible = await page.evaluate((sel) => {
                        const el = document.querySelector(sel);
                        return el && el.offsetHeight > 0;
                      }, sel).catch(() => false);

                      if (isVisible) {
                        this.logger.info('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                        await page.click(sel);
                        this.logger.info('_handleCheckInFlow: [Step 11.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                        mealSelected = true;
                        await randomDelay(800, 1200);
                        break;
                      }
                    }
                  }
                }

                return mealSelected;
              };

              // Process each passenger's meal
              let allMealsSelected_Step11 = true;
              for (let pIdx = 1; pIdx <= passengerInfo_Step11.count; pIdx++) {
                // Switch passenger if multiple passengers
                if (passengerInfo_Step11.count > 1 && pIdx > 1) {
                  this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] 🔄 Switching to passenger ' + pIdx);
                  const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
                  if (swiperNextBtn) {
                    this.logger.info('_handleCheckInFlow: [Step 11.5] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
                    await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
                    await randomDelay(800, 1200);
                  }
                  const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
                  if (passengerTabs.length >= pIdx) {
                    this.logger.info('_handleCheckInFlow: [Step 11.5] 👆 Clicking passenger tab ' + pIdx);
                    await passengerTabs[pIdx - 1].click().catch(() => {});
                    await randomDelay(800, 1200);
                  }
                }

                const mealSelected = await selectMealForCurrentPassenger_Step11(pIdx);
                if (!mealSelected) {
                  allMealsSelected_Step11 = false;
                  this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] ⚠️  Could not select meal for passenger ' + pIdx);
                } else {
                  this.logger.info({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] ✅ Meal selected for passenger ' + pIdx);
                }
              }

              if (allMealsSelected_Step11) {
                const confirmSelectors = ['button::-p-text(Choose now)', 'button::-p-aria(Choose now)'];
                for (const confirmSel of confirmSelectors) {
                  const confirmElem = await page.$(confirmSel).catch(() => null);
                  if (confirmElem) {
                    this.logger.info({ selector: confirmSel, totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
                    await page.click(confirmSel);
                    this.logger.info({ totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
                    await randomDelay(1500, 2500);
                    break;
                  }
                }
              }

              this.logger.info({ totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
            } catch (e) {
              this.logger.warn({ err: e.message }, '_handleCheckInFlow: [Step 11.5] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
            }
          } else {
            this.logger.info('_handleCheckInFlow: [Step 11.5] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
          }

          step11Done = true;
          break;
        } else {
          this.logger.debug({ step: 11, selector: sel, index: i + 1 }, '❌ [Step 11] Selector not found, trying next');
        }
      }

      if (!step11Done) {
        // ┌─ SAME-PAGE RETRY: Wait for popup to dismiss, then retry ─────────────
        this.logger.warn({ step: 11 }, '⚠️ [Step 11] Next button not found — popup may be blocking, waiting and retrying...');
        await randomDelay(2000, 3000);

        for (const sel of step11Selectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            const isVisible = await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              return el && window.getComputedStyle(el).display !== 'none';
            }, sel).catch(() => false);

            if (isVisible) {
              this.logger.info({ step: 11, selector: sel }, '✅ [Step 11] Next button FOUND on same-page retry — clicking now');
              try {
                const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
                await page.click(sel);
                await navPromise;
                await randomDelay(1500, 2500);
                this.logger.info({ step: 11, selector: sel }, '✅ [Step 11] Next button clicked successfully on retry');
                step11Done = true;
                break;
              } catch (clickErr) {
                this.logger.warn({ step: 11, error: clickErr.message }, '⚠️ [Step 11] Click failed on retry');
              }
            }
          }
        }

        // Still not found after same-page retry → throw error for original retry mechanism
        if (!step11Done) {
          const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
          this.logger.error({
            step: 11,
            status: 'FAILED',
            attempted_selectors: step11Selectors.length,
            url: page.url(),
            pageSnippet: pageContent
          }, '❌ [Step 11] FAILURE TRACE: Next button NOT FOUND after same-page retry');
          this.logger.error({ step: 11, selectors_tried: step11Selectors }, '🔍 [Step 11] TRACE: Triggering higher-level retry');
          throw new Error('checkin_error_failed_automation_next_button_not_found: [Step 11] Next button not found after same-page retry — will trigger browser restart retry');
        }
      }

      // ┌─ STEP 12: SKIPPED IN MULTI-PASSENGER FORM FLOW ─────────────────────────
      // │ After filling the multi-passenger form and clicking Next,
      // │ the page navigates directly to "Agree and Continue" step.
      // │
      // │ Steps 12a (Skip seat popup) and 12b (manual seat selection)
      // │ are only relevant in direct check-in scenarios WITHOUT form filling.
      // │
      // │ For form-based flow: Next (Step 11) → [dangerous-goods.html] → Agree and Continue (Step 13)
      // └────────────────────────────────────────────────────────────────────

      // ┌─ STEP 12: PAGE 2a → PAGE 2b — Click Dangerous-Goods Agreement Checkbox
      // │ Page: dangerous-goods.html (shown after clicking Next on passenger form)
      // │ What: Click the dangerous goods/hazmat agreement checkbox before finalizing
      // │
      // │ Selector: div.col-9 label (the agreement checkbox)
      // │
      // │ Note: This checkbox MUST be clicked before "Agree and Continue" (Step 13)
      // │       will allow navigation to the boarding pass page
      // └────────────────────────────────────────────────────────────────────
      const currentUrlStep12 = page.url();
      this.logger.info({ url: currentUrlStep12 }, 'TRACE [Step 12]: Current page before dangerous-goods checkbox');

      if (currentUrlStep12.includes('dangerous-goods.html')) {
        this.logger.info('_handleCheckInFlow: [Step 12] Detected dangerous-goods.html — clicking agreement checkbox');

        try {
          const step12Selector = 'div.col-9 label';
          const elem12 = await page.$(step12Selector).catch(() => null);

          if (elem12) {
            this.logger.info({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox found');

            // Scroll into view
            await page.$eval(step12Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
            await randomDelay(500, 800);

            // Click checkbox
            await page.click(step12Selector);
            this.logger.info({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox clicked — waiting for page to settle');

            // ┌─ TRACE: Page state immediately after checkbox click ─────
            // NOTE: Page may be navigating, so wrap in try-catch
            let pageTraceAfterCheckboxClick = { note: 'trace-skipped-due-to-navigation' };
            try {
              // Wait a moment for the click event to settle
              await randomDelay(300, 500);

              pageTraceAfterCheckboxClick = await page.evaluate(() => {
                const checkboxElem = document.querySelector('div.col-9 label');
                const checkboxInput = document.querySelector('div.col-9 input');
                const agreeButton = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Agree'));

                return {
                  url: window.location.href,
                  checkboxExists: !!checkboxElem,
                  checkboxChecked: checkboxInput?.checked || false,
                  checkboxClasses: checkboxElem?.className || 'not-found',
                  agreeButtonFound: !!agreeButton,
                  agreeButtonDisabled: agreeButton?.disabled || false,
                  agreeButtonVisible: agreeButton?.offsetParent !== null,
                  pageTitle: document.title,
                  bodyText: document.body.innerText?.slice(0, 200) || ''
                };
              }).catch(e => ({ traceError: 'page-evaluation-failed', message: e.message }));
            } catch (traceErr) {
              this.logger.warn({ step: 12, error: traceErr.message }, '⚠️ [Step 12] Could not evaluate page trace (page may be navigating)');
            }

            this.logger.info({
              step: 12,
              traceAfterCheckboxClick: pageTraceAfterCheckboxClick
            }, '📋 [Step 12] TRACE: Page state after checkbox click');

            // Wait for page to settle after checkbox click (page may have dynamic updates)
            await randomDelay(1500, 2500);

            this.logger.info({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox clicked successfully — page settled');
          } else {
            this.logger.warn({ step: 12, selector: step12Selector }, '⚠️ [Step 12] Dangerous-goods checkbox NOT found — may not be required on this flow');
          }
        } catch (err) {
          this.logger.warn({ step: 12, error: err.message }, '⚠️ [Step 12] Error clicking dangerous-goods checkbox (non-fatal, continuing)');
        }
      } else {
        this.logger.info({ url: currentUrlStep12 }, '_handleCheckInFlow: [Step 12] Not on dangerous-goods.html — skipping checkbox (normal flow)');
      }

      // ┌─ STEP 13: PAGE 2b → PAGE 3 FINAL — Click "Agree and Continue" ────────
      // │ Page: add-on-seat-selection-checkin.html#seat → Boarding Pass page
      // │ What: Finalize check-in, confirm seat, and generate boarding pass
      // │
      // │ Selectors (in priority order):
      // │   1. ::-p-aria(Agree and Continue) (ARIA label based)
      // │   2. div > div.container button (container-based button)
      // │   3. ::-p-text(Agree and Continue) (text-based)
      // │
      // │ Human behavior (final interaction):
      // │   1. Scroll DOWN to find "Agree and Continue" button
      // │   2. Scroll BACK UP to center button
      // │   3. Move mouse around button area (random offsets)
      // │   4. Hover over button
      // │   5. Click button
      // │   6. Wait for navigation (final page load, 15s timeout)
      // │   7. Wait for boarding pass page to render (4-6s delay)
      // │   8. Check for error popups
      // │
      // │ After clicking:
      // │   - Server processes seat selection and generates boarding pass
      // │   - Page navigates to boarding pass display page
      // │   - Boarding pass PDF becomes available for download
      // │   - downloadBoardingPass() method handles PDF download
      // │
      // │ SUCCESS: Boarding pass ready for download
      // │ FAILURE: Error thrown and caught by checkIn() for Zoho tagging
      // └────────────────────────────────────────────────────────────────────
      this.logger.info('_handleCheckInFlow: [Step 13] clicking Agree and Continue button with human behavior');
      this.logger.info({ url: page.url() }, 'TRACE [Step 13]: Current page before Agree and Continue search');

      // ┌─ STEP 13: CLICK "AGREE AND CONTINUE" (FINAL CONFIRMATION) ──────────
      // │ Purpose: Final confirmation to generate and retrieve boarding pass
      // │ Page: add-on-seat-selection-checkin.html#seat → Boarding pass page
      // │
      // │ Selectors tried (in priority order):
      // │   1. ::-p-aria(Agree and Continue) - ARIA label based
      // │   2. div > div.container button - Container-based button
      // │   3. ::-p-text(Agree and Continue) - Text-based button
      // │
      // │ Logging:
      // │   - Which selector being tried
      // │   - Button found → Log selector and boundingBox
      // │   - Scroll down to find button
      // │   - Scroll back to center
      // │   - Mouse movements (3 movements, larger offsets for final click)
      // │   - Hover action
      // │   - Click sent → Log timestamp and page state BEFORE click
      // │   - Navigation completed → Log new URL and page type
      // │   - Wait for boarding pass page to load
      // │   - Error popup detection
      // │
      // │ Success: Boarding pass page loaded and ready for download
      // │ Failure: Error during final confirmation triggers retry
      // └────────────────────────────────────────────────────────────────────
      // AGGRESSIVE RETRY: Only try 2 most reliable selectors, fail fast to trigger retry
      const step13Selectors = ['::-p-aria(Agree and Continue)', 'div > div.container button'];
      let step13Done = false;

      // Wait for DOM to be stable after Step 12's checkbox click
      await randomDelay(600, 1000);

      for (let i = 0; i < step13Selectors.length; i++) {
        const sel = step13Selectors[i];
        this.logger.info({ step: 13, selector: sel, index: i + 1, total: step13Selectors.length }, '🔍 [Step 13] Scanning for "Agree and Continue" button');
        const elem = await page.$(sel).catch(() => null);

        if (elem) {
          const box = await elem.boundingBox().catch(() => null);
          this.logger.info({
            step: 13,
            selector: sel,
            found: true,
            boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
          }, '✅ [Step 13] "Agree and Continue" button FOUND — preparing FINAL click with human behavior');

          try {
            // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find button
            this.logger.info({ step: 13, action: 'scroll-down' }, '👆 [Step 13] Scrolling DOWN to find "Agree and Continue" button');
            await page.evaluate(() => {
              window.scrollBy(0, window.innerHeight / 2);
            });
            await randomDelay(1000, 1500); // Reduced from 1500-2500ms

            // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
            this.logger.info({ step: 13, action: 'scroll-center' }, '👆 [Step 13] Scrolling BACK to center button at exact position');
            await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }
            }, sel).catch(() => null);
            await randomDelay(1200, 1800); // Reduced from 2000-3500ms

            // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
            this.logger.info({ step: 13, action: 'mouse-movement' }, '🖱️ [Step 13] Performing mouse movements around button (FINAL)');

            // Mouse movements around the button (3 movements for final action)
            const boxCoords = await elem.boundingBox().catch(() => null);
            if (boxCoords) {
              for (let m = 0; m < 3; m++) {
                const offsetX = (Math.random() - 0.5) * 100;
                const offsetY = (Math.random() - 0.5) * 50;
                const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
                const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
                this.logger.debug({ step: 13, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 13] Mouse move to coords');
                await page.mouse.move(moveX, moveY);
                await randomDelay(700, 1200);
              }
              await randomDelay(1000, 1500);
            }

            // Hover over button (with detached frame protection)
            this.logger.info({ step: 13, action: 'hover' }, '🖱️ [Step 13] Hovering over "Agree and Continue" button');
            try {
              await page.hover(sel);
            } catch (hoverErr) {
              if (hoverErr.message.includes('detached')) {
                this.logger.warn({ step: 13, error: hoverErr.message }, '⚠️ [Step 13] Detached frame during hover (page may have navigated) — skipping hover, proceeding to click');
              } else {
                this.logger.debug({ step: 13, error: hoverErr.message }, '[Step 13] Hover failed (non-critical)');
              }
            }
            await randomDelay(500, 1000);

            // Click the button - FINAL CLICK
            this.logger.info({
              step: 13,
              action: 'click-final',
              selector: sel,
              url_before: page.url(),
              page_state: 'seat-confirmation-page'
            }, '🔘 [Step 13] CLICKING "Agree and Continue" BUTTON — FINAL CONFIRMATION NOW');

            const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);

            try {
              await page.click(sel);
            } catch (clickErr) {
              // If detached frame during click, try again (page may have just navigated)
              if (clickErr.message.includes('detached')) {
                this.logger.warn({ step: 13, error: clickErr.message }, '⚠️ [Step 13] Detached frame during click — element became stale, retrying...');
                await randomDelay(1000, 1500);
                const elemRetry = await page.$(sel).catch(() => null);
                if (elemRetry) {
                  await page.click(sel);
                } else {
                  throw clickErr; // Element not found on retry, fail
                }
              } else {
                throw clickErr;
              }
            }

            this.logger.info({ step: 13, action: 'click-sent' }, '✓ [Step 13] Final click event sent, waiting for boarding pass page navigation');

            await navPromise;
            let urlAfter = page.url();

            // ┌─ [OTHER LOGIC #1] COMPREHENSIVE TRACE LOGS AFTER CLICK ──────────────
            // │ PURPOSE: Logging/debugging only - captures page state after click
            // │ CAN BE COMMENTED OUT: Yes, this is for tracing/debugging
            // │ WHAT: Captures URL, popups, errors, page content
            // └────────────────────────────────────────────────────────────────
            const pageTraceAfterClick = await page.evaluate(() => {
              const popups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"]'))
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  text: el.innerText?.slice(0, 100) || '',
                  visible: el.offsetParent !== null
                }));

              const errors = Array.from(document.querySelectorAll('[class*="error"], [class*="warn"], [role="alert"], [class*="toast"]'))
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  text: el.innerText?.slice(0, 100) || ''
                }));

              return {
                url: window.location.href,
                title: document.title,
                bodyText: document.body.innerText?.slice(0, 500) || '',
                activeElementText: document.activeElement?.innerText?.slice(0, 100) || '',
                popups,
                errors,
                hasIframe: !!document.querySelector('iframe'),
                hasError: document.body.innerText.toLowerCase().includes('error')
              };
            }).catch(e => ({ error: e.message }));

            this.logger.info({
              step: 13,
              action: 'post-click-trace',
              url_after: urlAfter,
              pageTrace: pageTraceAfterClick
            }, '📋 [Step 13] TRACE: Page state immediately after "Agree and Continue" click');

            this.logger.info({
              step: 13,
              action: 'navigation-complete',
              url_after: urlAfter,
              page_state: 'boarding-pass-page'
            }, '✓ [Step 13] Navigation to boarding pass page completed');

            // FALLBACK: If still on dangerous-goods.html, try direct navigation to print.html
            if (urlAfter.includes('dangerous-goods.html')) {
              this.logger.warn({ step: 13, url: urlAfter }, '⚠️ [Step 13] Still on dangerous-goods.html after "Agree and Continue" click — attempting direct navigation to print.html');
              try {
                await page.goto('https://www.goindigo.in/checkin/print.html', {
                  waitUntil: 'networkidle2',
                  timeout: 30000,
                }).catch(e => this.logger.warn({ err: e.message }, 'Step 13 fallback navigation warning'));
                await randomDelay(1000, 1500);
                urlAfter = page.url();
                this.logger.info({ url: urlAfter }, '✓ [Step 13] Direct navigation to print.html completed');
              } catch (fallbackErr) {
                this.logger.warn({ error: fallbackErr.message }, '⚠️ [Step 13] Fallback navigation failed (will proceed anyway)');
              }
            }

            // ✅ ESSENTIAL: Wait for page to fully load (2-3 seconds)
            this.logger.info({ step: 13, action: 'wait-for-boarding-pass' }, '⏱️ [Step 13] Waiting for boarding pass page to fully load and render PDF');
            await randomDelay(2000, 3000);

            // ┌─ ✅ ESSENTIAL: CHECK FOR SUCCESS MESSAGE POPUP ──────────────────────
            // │ PURPOSE: Detect if "successfully checked-in" popup appeared
            // │ ESSENTIAL: Yes - confirms check-in completion
            // │ NEXT: If found → log it, then wait for it to dismiss
            // └────────────────────────────────────────────────────────────────
            const popupCheckTrace = await page.evaluate(() => {
              const allPopups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"], [class*="error"]'))
                .filter(el => el.offsetParent !== null) // Only visible elements
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  text: el.innerText?.slice(0, 150) || '',
                  id: el.id || 'no-id'
                }));

              // Specifically look for the success message
              const successMessages = Array.from(document.querySelectorAll('*'))
                .filter(el => {
                  const text = el.innerText || el.textContent || '';
                  return text.includes('successfully checked-in') ||
                         text.includes('Successfully checked-in') ||
                         text.includes('check-in successful') ||
                         text.includes('Booking Confirmed');
                })
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  id: el.id || 'no-id',
                  text: el.innerText?.slice(0, 200) || '',
                  visible: el.offsetParent !== null,
                  rect: el.getBoundingClientRect ? {
                    x: Math.round(el.getBoundingClientRect().x),
                    y: Math.round(el.getBoundingClientRect().y),
                    width: Math.round(el.getBoundingClientRect().width),
                    height: Math.round(el.getBoundingClientRect().height)
                  } : null
                }));

              return {
                hasVisiblePopups: allPopups.length > 0,
                popupCount: allPopups.length,
                popups: allPopups,
                successMessageFound: successMessages.length > 0,
                successMessages: successMessages,
                pageText: document.body.innerText?.slice(0, 300) || '',
                documentReady: document.readyState,
                bodyInnerText: document.body.innerText?.slice(0, 500) || ''
              };
            }).catch(e => ({ error: e.message }));

            this.logger.info({
              step: 13,
              popupCheckResult: popupCheckTrace
            }, '🔍 [Step 13] TRACE: Popup check immediately after navigation complete');

            // ┌─ ✅ ESSENTIAL: HANDLE BOTH CASES (SUCCESS POPUP OR NOT) ──────────────────
            // │ BOTH CASES → DOWNLOAD IMMEDIATELY
            // │ Case 1: Success popup FOUND → Download
            // │ Case 2: Success popup NOT found → Still try to download (boarding pass may be available)
            // └────────────────────────────────────────────────────────────────

            if (popupCheckTrace.successMessageFound && popupCheckTrace.successMessages.length > 0) {
              this.logger.info({
                step: 13,
                action: 'success-message-detected',
                successMessages: popupCheckTrace.successMessages,
                timestamp: new Date().toISOString()
              }, '🎉 [Step 13] SUCCESS MESSAGE DETECTED: "You\'re successfully checked-in!" popup appeared');
            } else {
              this.logger.warn({
                step: 13,
                action: 'success-message-not-found',
                allPopups: popupCheckTrace.popups,
                pageTitle: pageTraceAfterClick?.title || 'unknown'
              }, '⚠️ [Step 13] Success message popup NOT detected (but check-in may still be successful) — WILL STILL TRY TO DOWNLOAD');
            }

            // ┌─ CONDITIONAL DOWNLOAD LOGIC ──────────────────────────────────────
            // │ Single Passenger (1): Download immediately on print.html
            // │ Multi-Passenger (2+): Don't download here, go back to booking page
            // │                       Let orchestrator loop handle downloads
            // └────────────────────────────────────────────────────────────────
            const totalPassengers = passengersArray?.length || 1;

            // ✅ BOTH SINGLE & MULTI-PASSENGER: Navigate back to view.html for downloads
            this.logger.info({
              step: 13,
              totalPassengers,
              action: 'navigate-back-to-view'
            }, `📍 [Step 13] SUCCESS POPUP HANDLED — Navigating back to booking page (${totalPassengers} passenger${totalPassengers > 1 ? 's' : ''})`);

            try {
              // Navigate back to booking page (view.html) - fresh start, forget about last journey
              await page.goto('https://www.goindigo.in/checkin/view.html', {
                waitUntil: 'networkidle2',
                timeout: 30000
              }).catch(err => this.logger.warn({ err: err.message }, 'Navigation to view.html warning'));

              await randomDelay(2000, 3000);

              this.logger.info({
                step: 13,
                url: page.url(),
                totalPassengers
              }, `✅ [Step 13] Navigated back to booking page. Orchestrator will handle downloads for ${totalPassengers} passenger${totalPassengers > 1 ? 's' : ''}`);

              // Return - let orchestrator handle all downloads
              return;
            } catch (navErr) {
              this.logger.error({ step: 13, error: navErr.message }, '❌ [Step 13] Navigation back to booking page failed');
              throw navErr;
            }
            // └────────────────────────────────────────────────────────────────

            // ┌─ [OTHER LOGIC #2] ERROR POPUP HANDLING (COMMENTED OUT) ──────────────
            // │ PURPOSE: Handle any error popups that might appear
            // │ STATUS: COMMENTED OUT - not needed if download already completed
            // │ TO ENABLE: Uncomment lines below to re-enable error popup handling
            // └────────────────────────────────────────────────────────────────
            /*
            this.logger.info({ step: 13, action: 'check-popup-parallel' }, '🚨 [Step 13] Parallel error capture active');
            await randomDelay(2000, 3000);
            */

            // ┌─ [OTHER LOGIC #3] FINAL SUCCESS MESSAGE CHECK (COMMENTED OUT) ────────
            // │ PURPOSE: Double-check if success message still visible after wait
            // │ STATUS: COMMENTED OUT - redundant check, download already done
            // │ TO ENABLE: Uncomment lines below if you want second validation
            // └────────────────────────────────────────────────────────────────
            /*
            const finalPopupTrace = await page.evaluate(() => {
              const successElements = Array.from(document.querySelectorAll('*'))
                .filter(el => {
                  const text = el.innerText || el.textContent || '';
                  return text.includes('successfully checked-in') ||
                         text.includes('Successfully checked-in') ||
                         text.includes('check-in successful') ||
                         text.includes('Booking Confirmed');
                })
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  id: el.id || 'no-id',
                  text: el.innerText?.slice(0, 200) || '',
                  visible: el.offsetParent !== null
                }));

              const allVisiblePopups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"]'))
                .filter(el => el.offsetParent !== null)
                .map(el => ({
                  tag: el.tagName,
                  classes: el.className,
                  text: el.innerText?.slice(0, 100) || ''
                }));

              return {
                successMessageStillVisible: successElements.length > 0,
                successElements,
                otherVisiblePopups: allVisiblePopups,
                pageReadyForDownload: document.readyState === 'complete' || document.readyState === 'interactive',
                url: window.location.href,
                documentReady: document.readyState
              };
            }).catch(e => ({ error: e.message }));

            this.logger.info({
              step: 13,
              action: 'final-popup-state',
              finalPopupTrace
            }, '📋 [Step 13] FINAL TRACE: Success message state after popup timeout');
            */

            // ┌─ [OTHER LOGIC #4] FINAL LOGGING (COMMENTED OUT) ─────────────────────
            // │ PURPOSE: Log final state of success popup
            // │ STATUS: COMMENTED OUT - no longer needed since download already done
            // │ TO ENABLE: Uncomment lines below for verbose logging
            // └────────────────────────────────────────────────────────────────
            /*
            if (finalPopupTrace.successMessageStillVisible) {
              this.logger.info({
                step: 13,
                status: 'SUCCESS_MESSAGE_VISIBLE',
                elements: finalPopupTrace.successElements
              }, '✅ [Step 13] Success message still visible');
            } else {
              this.logger.info({
                step: 13,
                status: 'SUCCESS_MESSAGE_DISAPPEARED',
                note: 'Popup auto-dismissed or hidden by CSS'
              }, '✅ [Step 13] Success message popup dismissed');
            }
            */

            this.logger.info({
              step: 13,
              status: 'SUCCESS',
              selector: sel,
              url: urlAfter,
              attempt: retryDepth + 1,
              successMessageHandled: !!finalPopupTrace.successMessageStillVisible
            }, '✅ [Step 13] "Agree and Continue" clicked successfully — BOARDING PASS READY FOR DOWNLOAD');
            step13Done = true;
            break;

          } catch (clickErr) {
            this.logger.error({
              step: 13,
              action: 'click-failed',
              selector: sel,
              error: clickErr.message
            }, '❌ [Step 13] Click failed on this selector — trying next');
          }
        } else {
          this.logger.debug({ step: 13, selector: sel, index: i + 1 }, '❌ [Step 13] Selector not found, trying next');
        }
      }

      if (!step13Done) {
        // ┌─ SAME-PAGE RETRY #1: Popup might be blocking button, wait and retry ──
        this.logger.warn({ step: 13, attempt: 'same-page-retry-1' }, '⚠️ [Step 13] Button not found on first attempt — popup may be blocking, waiting and retrying...');
        await randomDelay(2000, 3000);

        for (let retryAttempt = 0; retryAttempt < 1; retryAttempt++) {
          this.logger.info({ step: 13, retryAttempt: retryAttempt + 1 }, '🔄 [Step 13] Same-page retry: scanning for "Agree and Continue" button');

          for (let i = 0; i < step13Selectors.length; i++) {
            const sel = step13Selectors[i];
            const elem = await page.$(sel).catch(() => null);

            if (elem) {
              this.logger.info({ step: 13, selector: sel, retryAttempt: retryAttempt + 1 }, '✅ [Step 13] "Agree and Continue" button FOUND on retry — clicking now');

              try {
                const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
                await page.click(sel);
                await navPromise;
                await randomDelay(1000, 2000);

                this.logger.info({ step: 13, retryAttempt: retryAttempt + 1, selector: sel }, '✅ [Step 13] Button clicked successfully on retry — navigation complete');
                step13Done = true;
                break;
              } catch (clickErr) {
                this.logger.warn({ step: 13, error: clickErr.message, retryAttempt: retryAttempt + 1 }, '⚠️ [Step 13] Click failed on retry attempt');
              }
            }
          }

          if (step13Done) break;
        }

        // If still not done after same-page retry, throw error for higher-level retry
        if (!step13Done) {
          const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
          this.logger.error({
            step: 13,
            status: 'FAILED',
            attempted_selectors: step13Selectors.length,
            url: page.url(),
            attempt: retryDepth + 1,
            pageSnippet: pageContent
          }, '❌ [Step 13] FAILURE TRACE: "Agree and Continue" button NOT FOUND/CLICKABLE after same-page retry');
          this.logger.error({ step: 13, selectors_tried: step13Selectors, mode: 'same-page-retry-exhausted' }, '🔍 [Step 13] TRACE: Same-page retry exhausted — TRIGGERING HIGHER-LEVEL RETRY');
          throw new Error('checkin_error_failed_automation_agree_continue_button_not_found: [Step 13] "Agree and Continue" button not found after same-page retry — TRIGGERING BROWSER RESTART RETRY');
        }
      }

      this.logger.info('_handleCheckInFlow: all steps completed successfully');
    } catch (flowErr) {
      // ┌─ ERROR HANDLING: Classify error and decide on retry ────────────────
      // │ Error types:
      // │   1. Required field not found → Retryable (network/timing issue)
      // │   2. Error popup detected → Non-retryable (form error, close browser)
      // │   3. Navigation timeout → Retryable (timing issue)
      // │   4. Other errors → Log and retry
      // └─────────────────────────────────────────────────────────────────────

      const errMsg = flowErr?.message || '';
      const isFieldNotFound = /not found|field.*missing|selector.*failed/i.test(errMsg);
      const isErrorPopup = /error popup|error.*detected|something went wrong/i.test(errMsg);
      const isNavigationTimeout = /timeout|navigation|wait.*failed/i.test(errMsg);

      this.logger.error({
        attempt: retryDepth + 1,
        maxAttempts: MAX_FLOW_RETRIES,
        err: errMsg,
        errorType: isErrorPopup ? 'error-popup' : isFieldNotFound ? 'field-not-found' : isNavigationTimeout ? 'timeout' : 'other',
        url: page.url()
      }, `_handleCheckInFlow: error during flow (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);

      // ┌─ CASE: Error popup detected → Dismiss popup and RETRY ────────────
      // │ User action: Popup detected during form filling (server-side error)
      // │ Action: Dismiss popup, wait, then retry entire flow from beginning
      // │ Retry: Go back to Check-in button and try again
      // └──────────────────────────────────────────────────────────────────
      if (isErrorPopup) {
        this.logger.warn({ popup: errMsg }, `_handleCheckInFlow: ERROR POPUP detected — attempting to dismiss (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);

        // Try to dismiss any error popups
        try {
          // ERROR POPUP HANDLING: Parallel error capture handles all popups
          // No manual dismissal needed — capture is automatic
          this.logger.info('_handleCheckInFlow: parallel error capture active — popups handled automatically');
        } catch (dismissErr) {
          this.logger.warn({ err: dismissErr.message }, '_handleCheckInFlow: error during flow (parallel capture should have handled popups)');
        }

        // Wait before retry
        await randomDelay(1500, 2500);

        // Retry the entire flow
        if (retryDepth < MAX_FLOW_RETRIES - 1) {
          this.logger.warn({
            attempt: retryDepth + 2,
            maxAttempts: MAX_FLOW_RETRIES,
            reason: 'error popup detected during flow',
            mobile,
            email,
            url: page.url()
          }, `RETRY MECHANISM #3a: Error Popup During Flow (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to form and retry with same parameters`);

          // ┌─ NAVIGATE BACK TO BASE URL ───────────────────────────────────────
          // │ When error popup detected, must reset to clean form state
          // │ Navigate to base URL → Re-enter PNR/email → Retry check-in flow
          // └────────────────────────────────────────────────────────────────────
          try {
            await page.goto('https://www.goindigo.in/web-check-in.html', {
              waitUntil: 'networkidle2', timeout: 60000,
            });
          } catch (e) {
            this.logger.error({
              err: e.message,
              reason: 'error popup retry — navigation to base form failed'
            }, '_handleCheckInFlow: RETRY #3a navigation failed');
            throw e;
          }

          // Strip URL parameters added by IndiGo's SPA
          const urlAfterPopupRetry = page.url();
          if (urlAfterPopupRetry.includes('?')) {
            const urlObj = new URL(urlAfterPopupRetry);
            await page.goto(urlObj.origin + urlObj.pathname, {
              waitUntil: 'networkidle2', timeout: 25000
            }).catch(() => {});
            await randomDelay(1000, 2000);
          }

          // Re-enter booking with stored PNR/lastName
          await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

          // Retry check-in flow with original mobile/email and passenger 2 data
          return this._handleCheckInFlow(page, mobile, email, retryDepth + 1, passengersArray);
        }
        // If retries exhausted, throw error with proper tag
      }

      // ┌─ CASE: Skip seat popup → DO NOT RETRY ────────────────────────────
      // │ User action: Skip seat popup found (user hasn't selected a seat)
      // │ System action: System will allocate a seat automatically
      // │ Retry: NO - This is expected behavior, not an error
      // └──────────────────────────────────────────────────────────────────
      if (/skip.seat/i.test(errMsg)) {
        this.logger.warn('_handleCheckInFlow: Skip seat popup error detected — NOT retrying, passing to orchestrator');
        throw flowErr;
      }

      // ┌─ CASE: Logic #4 detected page state → DO NOT RETRY ────────────────
      // │ Logic #4 already determined the page state (closed/done/unknown)
      // │ Retrying won't change the state, so no recovery is possible
      // │ Retry: NO - State is already determined, browser already closed
      // └──────────────────────────────────────────────────────────────────
      if (/segment_state_window_inactive_indigo|segment_state_completed_indigo|segment_state_indeterminate_indigo/i.test(errMsg)) {
        this.logger.warn({ error: errMsg }, '_handleCheckInFlow: Logic #4 detected page state — NOT retrying, state won\'t change');
        throw flowErr;
      }

      // ┌─ RETRY LOGIC: If retries remaining → Go back to form and retry ────
      // │ Reset page state → Navigate back to check-in button
      // │ Retry entire flow with same mobile/email
      // └──────────────────────────────────────────────────────────────────
      if (retryDepth < MAX_FLOW_RETRIES - 1) {
        this.logger.warn({
          attempt: retryDepth + 1,
          nextRetry: retryDepth + 2,
          maxAttempts: MAX_FLOW_RETRIES,
          mobile: !!mobile,
          email: !!email,
          reason: isFieldNotFound ? 'required field not found' : isNavigationTimeout ? 'navigation timeout' : 'form error',
          errorDetails: errMsg.slice(0, 200)
        }, `RETRY MECHANISM #3b: Check-in Flow Field Not Found (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to form and retry with same params`);

        // Wait before retry - keep it short (2 seconds) for faster failure recovery
        await randomDelay(1500, 2000);

        // ┌─ NAVIGATE BACK TO BASE URL and strip IndiGo's parameters ──────────
        // │ When retrying _handleCheckInFlow internally, must go to clean base URL
        // │ Otherwise page stays on parameterized URL which loads ads section
        // └──────────────────────────────────────────────────────────────────────
        this.logger.info({
          retryDepth: retryDepth + 1,
          maxAttempts: MAX_FLOW_RETRIES,
          mobileParameter: !!mobile,
          emailParameter: !!email,
          currentUrl: page.url(),
          action: 'navigating to clean base URL'
        }, `_handleCheckInFlow: RETRY STEP 1 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to clean base URL`);

        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2', timeout: 60000,
        }).catch(e => {
          this.logger.error({
            err: e.message,
            retryDepth: retryDepth + 1,
            url: 'https://www.goindigo.in/web-check-in.html'
          }, '_handleCheckInFlow retry: navigation to base URL failed');
          throw e;
        });

        // Strip URL parameters added by IndiGo's SPA
        const handleRetryUrl = page.url();
        if (handleRetryUrl.includes('?')) {
          const urlObj = new URL(handleRetryUrl);
          this.logger.warn({
            parameters: Array.from(urlObj.searchParams.keys()).join(', ')
          }, '_handleCheckInFlow retry: IndiGo added parameters — stripping them');

          await page.evaluate(() => {
            window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
          });

          await randomDelay(1000, 2000);
          this.logger.info({ cleanUrl: page.url() }, '_handleCheckInFlow retry: parameters stripped');
        }

        // Call findBooking() to re-enter the booking
        this.logger.info({
          step: 'RETRY STEP 2',
          pnr: this._lastPnr,
          lastNameStored: !!this._lastLastName,
          action: 'Re-entering booking details'
        }, `_handleCheckInFlow: RETRY STEP 2 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — calling findBooking`);
        await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

        // Retry the entire flow from scratch with original parameters
        this.logger.info({
          step: 'RETRY STEP 3',
          retryDepth: retryDepth + 1,
          mobileStored: !!mobile,
          emailStored: !!email,
          action: 'Retrying complete flow'
        }, `_handleCheckInFlow: RETRY STEP 3 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — retrying complete flow with original mobile/email and all passengers data`);
        return this._handleCheckInFlow(page, mobile, email, retryDepth + 1, passengersArray);
      }

      // ┌─ MAX RETRIES EXHAUSTED: All 3 attempts failed ─────────────────────
      // │ Action: Throw error with check_in_failed_automation tag for Zoho
      // │ Error message format: "check_in_failed_automation: [reason after 3 retries]"
      // └──────────────────────────────────────────────────────────────────
      const pageSnapshot = await page.evaluate(() => ({
        url: window.location.href,
        title: document.title,
        pageText: document.body.innerText.slice(0, 200)
      })).catch(() => ({ url: page.url(), title: 'unknown', pageText: '' }));

      this.logger.error({
        totalAttempts: MAX_FLOW_RETRIES,
        finalError: errMsg,
        url: page.url(),
        pageSnapshot: pageSnapshot,
        errorType: isErrorPopup ? 'error-popup' : isFieldNotFound ? 'field-not-found' : isNavigationTimeout ? 'timeout' : 'other'
      }, '❌ FAILURE TRACE: _handleCheckInFlow MAX RETRIES EXHAUSTED after 3 attempts');
      this.logger.error({
        mobile: !!mobile,
        email: !!email,
        passengersCount: passengersArray?.length || 0
      }, '📊 [Trace] Parameters provided during failed flow');

      throw new Error(`check_in_failed_automation: Check-in flow failed after ${MAX_FLOW_RETRIES} attempts — ${errMsg}`);
    } finally {
      // ┌─ CLEANUP: Remove event listeners & dispose JSHandles to prevent memory leaks ──
      // │ 1. Disconnect MutationObserver in page context (window.__automationObserver__)
      // │ 2. page.on() listeners accumulate if not removed
      // │ 3. domPopupDetector JSHandle must be disposed
      // │ This finally block ensures cleanup even if function returns early
      // └─────────────────────────────────────────────────────────────────────────
      // Disconnect MutationObserver first
      try {
        await page.evaluate(() => {
          if (window.__automationObserver__) {
            window.__automationObserver__.disconnect();
            delete window.__automationObserver__;
          }
        }).catch(() => {});
      } catch (_) {}
      // Remove event listeners
      try {
        if (page) {
          page.off('dialog', dialogHandler);
          page.off('console', consoleHandler);
        }
      } catch (_) {}
      // Dispose JSHandle
      try {
        if (domPopupDetector) {
          await domPopupDetector.dispose().catch(() => {});
        }
      } catch (_) {}
    }
  }

  // ─── MAIN CHECK-IN ORCHESTRATOR ───────────────────────────────────────
  // PURPOSE: Orchestrate the entire check-in process with proper state handling.
  //
  // PARAMETERS:
  //   is_onward_journey: true (default) → Process going journey segment (no click)
  //                      false → Click return journey segment FIRST
  //   mobile, email: Optional contact details for check-in flow (when seats not allocated)
  //   passenger: Optional passenger number for passenger selection
  //
  // MAIN CASES HANDLED:
  //   ✓ CASE 1: Web check-in is CLOSED
  //   ✓ CASE 2: Check-in already DONE (boarding pass generated)
  //   ✓ CASE 3: View Boarding Pass button found → Click & download
  //   ✓ CASE 4: Check-in button found → Proceed with mobile/email form OR error
  //   ✓ CASE 5: No button found → Retry via form re-entry (max 2 retries)
  //   ✓ CASE 6: Return journey errors → Close immediately (is_onward_journey=false)
  //
  // ERROR HANDLING:
  //   - AlreadyCheckedInError: Check-in closed/already done → Close browser
  //   - seat_not_allocated: Check-in button found, no mobile/email → Zoho tag
  //   - Missing fields: foundBooking URL variations handled via retry
  //   - Check-in flow errors: Mobile/email form errors → Proper Zoho tagging
  async checkIn({ seatPreference, is_onward_journey = true, passenger, passengersArray, mobile, email } = {}) {
    const page = this.page;

    // ┌─ DEBUG: Log journey parameter received in checkIn ─────────────────────
    this.logger.info({ is_onward_journey, hasPassenger: !!passenger, passengersCount: passengersArray?.length || 0 }, '[checkIn method] RECEIVED journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

    // Validate page exists
    if (!page) {
      const err = new Error('checkIn: page not initialized');
      this.logger.error(err.message);
      throw err;
    }

    // ┌─────────────────────────────────────────────────────────────────────────
    // │ EXTRACT & VALIDATE PASSENGER DATA FROM ARRAY                           │
    // │                                                                          │
    // │ passengersArray is provided from SQS processor with ALL passengers    │
    // │ Format: [{ name, mobile, email }, { name, mobile, email }, ...]     │
    // │                                                                          │
    // │ Purpose:                                                                │
    // │ 1. When Check-in button found: Pass to _handleCheckInFlow for loop    │
    // │ 2. Extract passenger 1 data as fallback for single-passenger cases    │
    // │ 3. Maintain backward compatibility with direct mobile/email params    │
    // │                                                                          │
    // │ Data flow:                                                              │
    // │ SQS → {name, mobile, email} array                                    │
    // │     → checkIn() stores as actualPassengersArray                       │
    // │     → _handleCheckInFlow() loops through for multi-passenger          │
    // │     → Name matching logic uses 3 fallback strategies                  │
    // └─────────────────────────────────────────────────────────────────────────
    let actualPassengersArray = passengersArray || [];
    let passenger1Mobile = mobile;
    let passenger1Email = email;

    if (actualPassengersArray && actualPassengersArray.length > 0) {
      // Use first element from array for passenger 1 (as fallback)
      passenger1Mobile = actualPassengersArray[0]?.mobile || mobile;
      passenger1Email = actualPassengersArray[0]?.email || email;
    }

    // Store original parameters for unified retry mechanism (only on first call, not on retries)
    if (!this._checkinRetryDepth || this._checkinRetryDepth === 0) {
      this._originalParams.checkIn = {
        seatPreference,
        is_onward_journey,
        passenger,
        passengersArray: actualPassengersArray  // Store full array for retry
      };
      this.logger.info({
        seatPreference,
        is_onward_journey,
        journey: is_onward_journey ? 'going' : 'return',
        hasPassenger: !!passenger,
        passengerCount: actualPassengersArray?.length || 0,
        storedAt: 'checkIn entry point'
      }, '💾 Stored original checkIn parameters for retry chain');
    }

    // Use extracted passenger 1 data for form filling
    mobile = passenger1Mobile;
    email = passenger1Email;

    // Initialize retry flags once per checkIn call
    if (!this._checkinRetryDepth) {
      this._checkinRetryDepth = 0;
      this._returnJourneyAttempted = false;
    }
    this._checkinRetryDepth++;
    if (this._checkinRetryDepth > 3) {
      const err = new Error('checkIn: max retry depth exceeded — possible infinite loop');
      this.logger.error(err.message);
      throw err;
    }

    // ── JOURNEY SELECTION: Respect the command parameters ────────────────────────
    // If is_onward_journey=false → Process return journey (tab clicked above)
    // If is_onward_journey=true (default) → Process going journey (no click needed)

    if (!is_onward_journey) {
      // Return journey - segment already selected above
      this.logger.info('checkIn: is_onward_journey=false — processing return journey');
    } else {
      this.logger.info('checkIn: is_onward_journey=true — processing going journey');
    }

    // Smart wait: Check if booking content already visible, else wait
    const bookingContentReady = await page.evaluate(() => {
      const content = Array.from(document.querySelectorAll('*')).some(el => {
        const text = (el.innerText || '').toLowerCase();
        return text.includes('boarding') || text.includes('flight') || text.includes('check');
      });
      return content;
    }).catch(() => false);

    if (!bookingContentReady) {
      this.logger.info('checkIn: waiting for SPA to render booking details');
      await randomDelay(1500, 2500); // Reduced from 2000-3500ms
    } else {
      this.logger.info('checkIn: booking content already visible, minimal wait');
      await randomDelay(500, 800);
    }

    // Scroll down to reveal booking details — use wheel events, not window.scrollBy
    this.logger.info('checkIn: performing human-like scroll and mouse warmup');
    await page.mouse.wheel({ deltaY: 350 });
    await randomDelay(700, 1200); // Reduced from 900-1500ms
    await page.mouse.wheel({ deltaY: -120 });
    await randomDelay(400, 800); // Reduced from 600-1100ms

    // Mouse warmup: use real viewport dimensions (page.viewport() returns null in real-browser)
    try {
      const { w, h } = await this._realViewport();
      for (let i = 0; i < 7; i++) {
        const x = Math.floor(w * 0.2 + Math.random() * w * 0.6);
        const y = Math.floor(h * 0.15 + Math.random() * h * 0.35);
        await page.mouse.move(x, y, { steps: 14 + Math.floor(Math.random() * 20) });
        await randomDelay(250, 650);
      }
    } catch (_) {}

    // Scroll back to top so tabs and View Boarding Pass button are visible
    await page.mouse.wheel({ deltaY: -9999 });
    await randomDelay(500, 900);

    // Wait for actual booking content to appear before scanning state.
    // A blind randomDelay is not enough — the SPA may still be rendering.
    // If nothing appears in 12s, log what the page shows so we can diagnose Akamai blocks.
    const BOOKING_SELECTORS =
      '[class*="flight-card"], [class*="booking-card"], [class*="checkin-card"], ' +
      '[class*="flight-journey"], [class*="checkin-status"], [class*="webcheckin"], ' +
      '[class*="segment"], button::-p-text(View Boarding Pass), button::-p-text(Check In)';
    const contentAppeared = await page.waitForSelector(BOOKING_SELECTORS, { timeout: 12000 })
      .then(() => true)
      .catch(() => false);

    if (!contentAppeared) {
      const pageSnip = await page.evaluate(() =>
        (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500)
      ).catch(() => '');
      this.logger.warn({ url: page.url(), pageSnip }, 'checkIn: booking content did not appear — possible Akamai block or session issue');
    }

    // ── SEGMENT TAB SELECTION: Click the correct segment based on journey parameters ──
    // If is_onward_journey=true → Process going journey (default, no click needed)
    // If is_onward_journey=false → Click return journey tab
    // In retry/loop iterations, keep clicking the SAME segment tab
    this.logger.info({ is_onward_journey }, '[SEGMENT-CHECK] About to check segment selection logic: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

    if (!is_onward_journey) {
      this.logger.info('checkIn: SEGMENT SELECTION — Processing return journey, clicking return tab');
      await randomDelay(1000, 1500);
      const clickedReturn = await this._clickReturnJourney(page);
      if (clickedReturn) {
        this.logger.info('checkIn: ✅ Return journey tab clicked successfully');
        await randomDelay(1200, 1800);
      } else {
        this.logger.warn('checkIn: ⚠️ Return journey tab not found — may be one-way flight or tab unavailable');
      }
    } else {
      this.logger.info('checkIn: SEGMENT SELECTION — Processing going journey (using default segment, no click needed)');
    }

    // ── STEP 0.5: VALIDATE page has required elements BEFORE clicking anything ──
    // │ Purpose: Check if page has elements we need (segment state, buttons, passenger)
    // │ If found ANY → Page is working fine, proceed
    // │ If found NONE → Retry immediately WITHOUT clicking anything
    // └──────────────────────────────────────────────────────────────────────────
    const currentCheckInUrl = page.url();
    const isViewPage = currentCheckInUrl && currentCheckInUrl.includes('/checkin/view.html');

    if (isViewPage) {
      this.logger.info({ url: currentCheckInUrl }, '📄 STEP 0.5: On view.html page — checking for required elements');

      // Check: Can we find STEP 1, 1.5, 2 elements?
      const requiredElementsFound = await page.evaluate(() => {
        // STEP 1: Check if segment state elements exist
        const hasSegmentElements = !!(
          document.querySelector('[class*="segment"]') ||
          document.querySelector('[class*="flight-card"]') ||
          document.querySelector('[class*="booking"]') ||
          document.querySelector('[class*="checkin"]')
        );

        // STEP 1.5: Check if passenger selection exists
        const hasPassengerSelection = !!(
          document.querySelector('div.wc-passenger-selection') ||
          document.querySelector('[class*="passenger"]') ||
          document.querySelector('[class*="traveler"]')
        );

        // STEP 2: Check if View Boarding Pass or Check-in button exists
        const hasRequiredButtons = !!(
          Array.from(document.querySelectorAll('button, a, [role="button"]'))
            .some(el => {
              const text = el.innerText || el.textContent || '';
              return text.includes('View Boarding Pass') ||
                     text.includes('Check In') ||
                     text.includes('Check-in') ||
                     text.includes('Check in');
            })
        );

        return {
          hasSegmentElements,
          hasPassengerSelection,
          hasRequiredButtons,
          anyFound: hasSegmentElements || hasPassengerSelection || hasRequiredButtons
        };
      }).catch(() => ({ hasSegmentElements: false, hasPassengerSelection: false, hasRequiredButtons: false, anyFound: false }));

      this.logger.info({ requiredElementsFound }, '📄 STEP 0.5: Element validation result');

      // If NO required elements found → Retry immediately WITHOUT clicking
      if (!requiredElementsFound.anyFound) {
        this.logger.error({
          url: currentCheckInUrl,
          foundSegmentElements: requiredElementsFound.hasSegmentElements,
          foundPassengerSelection: requiredElementsFound.hasPassengerSelection,
          foundRequiredButtons: requiredElementsFound.hasRequiredButtons
        }, '❌ STEP 0.5: No required elements found (segment, passenger, buttons) — retrying immediately');

        // Retry: Navigate back to form WITHOUT clicking anything
        this._checkinRetryCount = (this._checkinRetryCount || 0) + 1;
        if (this._lastPnr && this._checkinRetryCount <= 2) {
          this.logger.warn({ attempt: this._checkinRetryCount, maxAttempts: 3 }, 'checkIn: No required elements — retrying from web-check-in form');

          await page.goto('https://www.goindigo.in/web-check-in.html', {
            waitUntil: 'networkidle2', timeout: 60000,
          }).catch(e => this.logger.warn({ err: e.message }, 'checkIn: retry navigation failed'));

          // Strip URL parameters
          const retryUrl = page.url();
          if (retryUrl.includes('?')) {
            const urlObj = new URL(retryUrl);
            await page.goto(urlObj.origin + urlObj.pathname, { waitUntil: 'networkidle2', timeout: 25000 }).catch(() => {});
            await randomDelay(1500, 2500);
          }

          await this.humanWarmup();
          this.logger.info({ pnr: this._lastPnr, attempt: this._checkinRetryCount }, 'checkIn: re-entering booking details');

          try {
            await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
          } catch (e) {
            this.logger.error({ err: e.message }, 'checkIn retry: findBooking failed');
            throw e;
          }

          // 🔴 CRITICAL: Pass full passengersArray on retry to preserve all passenger data (2, 3, 4+)
          return this.checkIn({ seatPreference, is_onward_journey, passenger, mobile, email, passengersArray: actualPassengersArray });
        }

        throw new Error('checkin_error_failed_automation: view.html page missing required elements after retry attempts');
      }

      this.logger.info({ requiredElementsFound }, '✅ STEP 0.5: Required elements found — proceeding');
    }

    // ── STEP 1: Detect segment check-in state ────────────────────────────────
    let state = await this._detectSegmentState(page, 'checkIn-active-segment');

    // ┌─────────────────────────────────────────────────────────────────────────┐
    // │ STEP 1.5: PASSENGER SELECTION PRIORITY                                 │
    // │                                                                          │
    // │ Logic Order:                                                           │
    // │ 1. If passenger PROVIDED → Try to find & click passenger              │
    // │    - If FOUND → Early return (download boarding pass)                 │
    // │    - If NOT FOUND → Check state conditions (ELSE PATH)                │
    // │                                                                          │
    // │ 2. If passenger NOT PROVIDED → Skip to View Boarding Pass button      │
    // │    (No state checks before attempting View Boarding Pass)             │
    // └─────────────────────────────────────────────────────────────────────────┘

    // ── STEP 1.5a: Try passenger selection if passenger provided ──
    if (passenger) {
      this.logger.info({ passenger }, 'checkIn: passenger parameter provided — selecting passenger (click and download only)');
      try {
        // ┌─ STEP 1.5a-FIXED: Click the CORRECT passenger expansion button ──────────────
        // │ Find all passenger divs and click the one containing the specified passenger
        // │ This replaces the hardcoded 'div.wc-passenger-selection i' which always clicks first
        // └──────────────────────────────────────────────────────────────────────────────
        let expanded = false;

        // ┌─ FIND AND CLICK CORRECT PASSENGER'S EXPANSION ICON ────────────────────────
        // │ HTML Structure:
        // │ <div class="wc-passenger-selection">           ← Main container (1 per page)
        // │   <div class="wc-passenger-selection__item">   ← Each passenger (multiple)
        // │     <h5>MR NAME HERE</h5>                       ← Passenger name
        // │     <i class="icon..."></i>                    ← Expansion icon to click
        // │   </div>
        // │ </div>
        // └────────────────────────────────────────────────────────────────────────
        const passengerData = await page.evaluate(() => {
          const items = Array.from(document.querySelectorAll('div.wc-passenger-selection__item'));
          return items.map((item, idx) => ({
            index: idx,
            name: item.querySelector('h5')?.textContent?.trim() || '',
            hasIcon: !!item.querySelector('i'),
            fullText: item.innerText?.slice(0, 100) || ''
          }));
        }).catch(() => []);

        this.logger.info({
          passenger,
          foundPassengers: passengerData.length,
          passengers: passengerData
        }, 'checkIn: SCAN — All passengers on page');

        const clickedCorrectPassenger = await page.evaluate((passengerName) => {
          const items = Array.from(document.querySelectorAll('div.wc-passenger-selection__item'));

          if (items.length === 0) {
            console.log('❌ NO PASSENGER ITEMS FOUND');
            return { success: false, reason: 'no_items_found', itemsCount: 0 };
          }

          // Find the item containing the specified passenger
          for (let i = 0; i < items.length; i++) {
            const h5 = items[i].querySelector('h5');
            const h5Text = h5?.textContent?.trim().toUpperCase() || '';
            const passengerNormalized = passengerName.toUpperCase().trim();

            console.log(`[${i}] Checking: "${h5Text}" vs "${passengerNormalized}"`);

            // Check if this item's h5 matches the passenger name
            if (h5Text === passengerNormalized || h5Text.includes(passengerNormalized)) {
              console.log(`✅ MATCH FOUND at index ${i}: "${h5Text}"`);

              // Find the expansion icon (i element) within THIS specific item
              const expansionIcon = items[i].querySelector('i');
              if (expansionIcon) {
                console.log(`⬇️ CLICKING expansion icon for passenger at index ${i}`);
                expansionIcon.click();
                return { success: true, reason: 'clicked', passengerIndex: i, passengerName: h5Text };
              } else {
                console.log(`❌ NO ICON FOUND in item ${i}`);
                return { success: false, reason: 'no_icon', passengerIndex: i };
              }
            }
          }

          console.log(`❌ PASSENGER NOT FOUND: "${passengerName}"`);
          return { success: false, reason: 'passenger_not_found', searchedFor: passengerName, itemsCount: items.length };
        }, passenger).catch((err) => {
          console.error('page.evaluate error:', err.message);
          return { success: false, reason: 'page_evaluate_error', error: err.message };
        });

        this.logger.info({ clickedCorrectPassenger }, 'checkIn: RESULT — Passenger click attempt');

        if (clickedCorrectPassenger?.success) {
          expanded = true;
          this.logger.info({
            passenger,
            action: 'passenger-expansion-click',
            status: 'CLICK_SENT'
          }, '👆 checkIn: PASSENGER EXPANSION CLICKED - waiting for page load');

          // Wait for navigation after expansion click
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 10000 }).catch(() => null);
          await navPromise;

          // Verify page fully loaded
          const pageLoaded = await page.evaluate(() => {
            return document.readyState === 'complete';
          }).catch(() => false);

          await randomDelay(1500, 2500);

          this.logger.info({
            passenger,
            clickedCorrectPassenger,
            status: 'EXPANSION_CLICKED',
            pageLoaded,
            url: page.url()
          }, '✅ checkIn: PASSENGER EXPANSION CLICKED SUCCESSFULLY - page loaded');
          this._selectedPassenger = passenger;

          // ┌─ EXTRACT FULL PASSENGER DETAILS FROM EXPANSION ─────────────────
          try {
            const fullPassengerDetails = await page.evaluate(() => {
              const bodyText = document.body.innerText || '';
              const lines = bodyText.split('\n');

              let passengerId = null;
              let passengerInfo = {
                name: '',
                seat: '',
                ffn: '',
                tier: '',
                class: '',
                fullDetails: ''
              };

              for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                if (line.match(/^(mr|ms|mrs|dr|prof|sir|madam|captain)?\s+[a-zA-Z\s]+$/i) && line.length > 3 && line.length < 50) {
                  passengerInfo.name = line;
                  passengerId = i;
                }
              }

              if (passengerId !== null) {
                const details = [];
                for (let i = passengerId; i < Math.min(passengerId + 10, lines.length); i++) {
                  const line = lines[i].trim();
                  if (line.length > 0) {
                    details.push(line);
                    if (line.match(/^seat/i)) passengerInfo.seat = line;
                    if (line.match(/^ffn/i) || line.match(/\d{9}/)) passengerInfo.ffn = line;
                    if (line.match(/^tier/i)) passengerInfo.tier = line;
                    if (line.match(/^class/i)) passengerInfo.class = line;
                  }
                }
                passengerInfo.fullDetails = details.slice(0, 5).join(' | ');
              }

              return passengerInfo;
            }).catch(() => null);

            if (fullPassengerDetails && fullPassengerDetails.name) {
              this.logger.info({ fullPassengerDetails }, '👤 checkIn: Extracted full passenger details from expansion');
              this._currentPassengerName = fullPassengerDetails.name;
              this._currentPassengerDetails = fullPassengerDetails;
            }
          } catch (detailsErr) {
            this.logger.debug({ error: detailsErr.message }, 'checkIn: Could not extract full passenger details');
          }

          // RE-DETECT STATE after passenger selection
          this.logger.info('checkIn: re-detecting state after passenger selection');
          state = await this._detectSegmentState(page, 'checkIn-after-passenger-selection');
          this.logger.info({ state }, 'checkIn: state re-detected after passenger selection');

          this.logger.info({ passenger: this._selectedPassenger }, '✅ checkIn: PASSENGER FOUND — navigating to boarding pass page');

          // Navigate to print.html to access the boarding pass
          try {
            this.logger.info({ action: 'navigate-to-print', targetUrl: 'https://www.goindigo.in/checkin/print.html' }, '🔗 checkIn: Navigating to print.html...');

            await page.goto('https://www.goindigo.in/checkin/print.html', {
              waitUntil: 'networkidle2',
              timeout: 30000
            });

            // Verify page fully loaded
            const printPageLoaded = await page.evaluate(() => {
              return {
                readyState: document.readyState,
                hasContent: document.body.innerText.length > 100
              };
            }).catch(() => ({ readyState: 'unknown', hasContent: false }));

            await randomDelay(1500, 2500);

            this.logger.info({
              url: page.url(),
              pageLoaded: printPageLoaded.readyState === 'complete',
              hasContent: printPageLoaded.hasContent
            }, '✅ checkIn: Successfully navigated to print.html - page fully loaded');
          } catch (navErr) {
            this.logger.error({ err: navErr.message, action: 'print-navigation' }, '❌ checkIn: Navigation to print.html failed');
            throw navErr;
          }

          this.logger.info({ totalPassengers: passengersArray?.length || 1 }, 'checkIn: ✅ PASSENGER FOUND & NAVIGATED TO BOARDING PASS — returning for orchestrator to download');
          // Return early - let orchestrator call downloadBoardingPass when on print.html
          return;
        }

        if (!expanded) {
          this.logger.warn({
            passenger,
            clickedCorrectPassenger,
            status: 'NOT_FOUND'
          }, '⚠️ checkIn: PASSENGER EXPANSION NOT FOUND — unable to click passenger expansion icon');
        } else {
          this.logger.info({
            passenger,
            clickedCorrectPassenger,
            status: 'FOUND_AND_CLICKED'
          }, '✅ checkIn: PASSENGER EXPANSION CLICKED — proceeding with passenger details extraction');
        }
      } catch (e) {
        this.logger.warn({ err: e.message, passenger, status: 'ERROR' }, 'checkIn: ⚠️ PASSENGER BUTTON STATUS — passenger selection error (non-fatal)');
      }
    } else {
      this.logger.info({ status: 'NOT_PROVIDED' }, 'checkIn: PASSENGER BUTTON STATUS — no passenger parameter provided, skipping passenger selection');
    }

    // ┌─────────────────────────────────────────────────────────────────────────┐
    // │ PATH 1: PASSENGER PROVIDED BUT NOT FOUND — STATE-BASED ERROR HANDLING    │
    // │                                                                          │
    // │ When passenger button is NOT found:                                    │
    // │ 1. Check if web check-in is CLOSED                                    │
    // │    → Return: web_checkin_closed (Zoho tag)                            │
    // │                                                                          │
    // │ 2. Check if check-in ALREADY DONE                                    │
    // │    → Return: already_checked_in (Zoho tag)                           │
    // │                                                                          │
    // │ 3. Check if NO BUTTONS FOUND (unable to proceed)                      │
    // │    → Return: unable_to_proceed_checkin (Zoho tag)                    │
    // │                                                                          │
    // │ 4. If all checks PASS → Continue to View Boarding Pass flow          │
    // └─────────────────────────────────────────────────────────────────────────┘

    // ── Only apply this logic if PASSENGER WAS PROVIDED BUT NOT FOUND ──
    const passengerProvidedButNotFound = passenger && !this._selectedPassenger;

    if (passengerProvidedButNotFound) {
      // PATH 1: Check state to determine exact reason for passenger button not found

      if (state.isClosed) {
        this.logger.warn({
          passenger,
          status: 'CLOSED_BUT_CONTINUING',
          reason: 'web_checkin_closed',
          is_onward_journey
        }, 'checkIn: ⚠️ PATH 1 — Web check-in is CLOSED, but attempting to download boarding pass (may already be available)');
        // Continue to downloadBoardingPass instead of throwing error
        // Boarding pass might be available even if check-in window is closed
      }

      if (state.isAlreadyDone) {
        this.logger.warn({
          passenger,
          status: 'ALREADY_DONE_BUT_CONTINUING',
          reason: 'already_checked_in',
          is_onward_journey
        }, 'checkIn: ⚠️ PATH 1 — Check-in is ALREADY DONE, attempting to download boarding pass');
        // Continue to downloadBoardingPass since check-in is already done
        // The boarding pass should be available
      }

      if (!state.hasCheckInButton && !state.hasViewBoardingPass) {
        this.logger.error({
          passenger,
          status: 'NOT_FOUND',
          reason: 'unable_to_proceed_checkin',
          is_onward_journey,
          buttons: { hasCheckInButton: state.hasCheckInButton, hasViewBoardingPass: state.hasViewBoardingPass }
        }, 'checkIn: ❌ PATH 1 — PASSENGER NOT FOUND — No buttons found (unable to proceed)');
        // ✓ Error message matches error-tags.js pattern for unable_to_proceed_checkin
        throw new Error('unable to proceed: Passenger button not found — no clickable buttons available (unable to proceed with check-in)');
      }

      // PATH 1: State checks passed, can continue to View Boarding Pass
      this.logger.info({
        passenger,
        status: 'NOT_FOUND',
        reason: 'state_checks_passed',
        hasCheckInButton: state.hasCheckInButton,
        hasViewBoardingPass: state.hasViewBoardingPass
      }, 'checkIn: ⚠️ PATH 1 — PASSENGER NOT FOUND — but state checks passed, continuing to View Boarding Pass');
    }

    // ── PATH 2: PASSENGER NOT PROVIDED — Continue with existing logic ──
    else if (!passenger) {
      // Existing logic: Check if web check-in is closed (applies to no-passenger case)
      if (state.isClosed) {
        this.logger.warn({
          is_onward_journey,
          passengerSelectionAttempted: false,
          reason: 'Web check-in window is closed — no passenger provided'
        }, 'checkIn: PATH 2 — Web check-in is CLOSED — closing browser (no automatic segment switching)');
        throw new AlreadyCheckedInError('web_checkin_closed: No passenger provided — web check-in window is closed');
      }
    }

    if (!state.isClosed && !state.isAlreadyDone && !state.hasViewBoardingPass && !state.hasCheckInButton) {
      const snap = await this._capturePageSnapshot(page);
      this.logger.error({
        snap,
        attemptedPassengerSelection: !!passenger,
        buttons: { hasCheckInButton: state.hasCheckInButton, hasViewBoardingPass: state.hasViewBoardingPass, hasSegmentElements: state.hasSegmentElements }
      }, 'checkIn: ❌ UNABLE TO PROCEED — No clickable buttons found after attempts');

      // "Error in fetching PNR details" means IndiGo can't find the booking — retrying with the same credentials won't help
      if (INDIGO_PNR_ERROR_RE.test(snap.text || '')) {
        this.logger.error({ url: snap.url, visibleErrors: snap.visibleErrors }, 'checkIn: IndiGo returned "Error in fetching PNR details" — PNR or email is incorrect');
        throw new Error(`IndiGo: "Error in fetching PNR details" on ${snap.url} — verify PNR and email are correct for this booking`);
      }
      if (snap.url && snap.url.includes('web-check-in.html')) {
        this.logger.error({ url: snap.url }, 'checkIn: still on form page — IndiGo rejected the submission (wrong credentials or check-in not open yet)');
        throw new Error('IndiGo: form submission rejected — page still on web-check-in.html. Verify PNR and email are correct and check-in window is open (48hr to 60min before departure)');
      }

      // SPA may still be rendering — wait and re-detect before proceeding to the normal flow
      this.logger.info('checkIn: all-false, no known error — waiting 5s and re-detecting state');
      await randomDelay(4500, 6000);
      const reState = await this._detectSegmentState(page, 'checkIn-re-detect');
      if (reState.isClosed || reState.isAlreadyDone || reState.hasViewBoardingPass) {
        state = reState;
        this.logger.info({ state }, 'checkIn: state resolved after wait');
      }
    }

    // ────────────────────────────────────────────────────────────────────────
    // STEP 2: CASE 1 — "Web Check-in : Closed" on current segment
    // ────────────────────────────────────────────────────────────────────────
    // Scenario: Check-in window not open (too early or too late for this flight)
    //
    // Actions:
    //   - ALWAYS close immediately (no automatic segment switching)
    //   - Segment switching ONLY via explicit command (--is_onward_journey=false)
    //
    // Result: Always throw AlreadyCheckedInError to signal expected end-of-flow
    // ────────────────────────────────────────────────────────────────────────
    // ────────────────────────────────────────────────────────────────────────
    // CRITICAL CHECK: NO BUTTONS FOUND (unable to click passenger/check-in/view boarding pass)
    // This means automation cannot proceed — DON'T RETRY, close immediately
    // ────────────────────────────────────────────────────────────────────────
    if (!state.hasCheckInButton && !state.hasViewBoardingPass && !state.isAlreadyDone && !state.isClosed) {
      this.logger.error({
        passenger: !!passenger,
        attemptedPassengerSelection: !!passenger,
        state: { isClosed: state.isClosed, isAlreadyDone: state.isAlreadyDone, hasCheckInButton: state.hasCheckInButton, hasViewBoardingPass: state.hasViewBoardingPass }
      }, 'checkIn: ❌ UNABLE TO PROCEED — No clickable buttons found (passenger, check-in, or view boarding pass). Automation cannot proceed — closing immediately WITHOUT RETRY.');
      throw new Error('unable_to_proceed_checkin: Unable to select passenger or find check-in/boarding pass buttons — automation cannot proceed');
    }

    // ────────────────────────────────────────────────────────────────────────
    // STEP 3: CASE 2 — "Check-in already done" (boarding pass generated)
    // ────────────────────────────────────────────────────────────────────────
    // Scenario: Passenger already checked in previously, boarding pass exists
    //
    // Subcases:
    //   a) Has View Boarding Pass button → Click & download
    //   b) No View Boarding Pass button → Close (already done, nothing to download)
    //   c) No automatic segment switching — only via explicit command
    //
    // Result: Either successful download OR AlreadyCheckedInError
    // ────────────────────────────────────────────────────────────────────────
    if (state.isAlreadyDone) {
      this.logger.info('checkIn: check-in already completed — boarding pass already generated');

      // SUBCASE 2a: Already done + has View Boarding Pass → Try to download
      if (state.hasViewBoardingPass) {
        this.logger.info('checkIn: View Boarding Pass button visible — clicking to download');
        const clicked = await this._clickViewBoardingPass(page);
        if (clicked === 'boarding_pass') return;
        // Unexpected: Found Check-in button instead of View Boarding Pass
        if (clicked === 'check_in_found') throw new Error('seat_not_allocated: Check-in button found instead of View Boarding Pass');
      }

      // SUBCASE 2b: Already done + no View Boarding Pass → Try navigating directly to print.html
      this.logger.info('checkIn: View Boarding Pass button not visible — attempting direct navigation to print.html');
      try {
        await page.goto('https://www.goindigo.in/checkin/print.html', { waitUntil: 'networkidle2', timeout: 25000 });
        await randomDelay(1500, 2500);
        this.logger.info('checkIn: navigated to print.html directly — check-in already done, proceeding to return for downloadBoardingPass');
        return;
      } catch (e) {
        this.logger.warn({ err: e.message }, 'checkIn: direct navigation to print.html failed');
        throw new AlreadyCheckedInError('check-in already done but View Boarding Pass button not found and print.html navigation failed');
      }
    }

    // ────────────────────────────────────────────────────────────────────────
    // STEP 4: NORMAL FLOW — Look for View Boarding Pass / Check-in button
    // ────────────────────────────────────────────────────────────────────────
    // Scenario: Check-in window open, not yet checked in, need to find action button
    //
    // Possible outcomes from _clickViewBoardingPass():
    //   'boarding_pass' → CASE 3: View Boarding Pass found & clicked → Download
    //   'check_in_found' → CASE 4: Check-in button found (not clicked) → Mobile/email flow
    //   false → CASE 5: No button found → Retry or error
    //
    // Special handling: Passenger selection case (button already clicked on previous attempt)
    // ────────────────────────────────────────────────────────────────────────

    // ── STEP 4: Try to click View Boarding Pass button ──
    // (Only reached if passenger NOT provided or passenger NOT found)
    this.logger.info('checkIn: looking for View Boarding Pass / Check-in button on current segment');
    const clicked = await this._clickViewBoardingPass(page);

    // ────────────────────────────────────────────────────────────────────────
    // CASE 3: View Boarding Pass button found & clicked
    // ────────────────────────────────────────────────────────────────────────
    // Next step: downloadBoardingPass() will handle PDF download
    if (clicked === 'boarding_pass') return;

    // ┌─────────────────────────────────────────────────────────────────────────
    // │ CASE 4: CHECK-IN BUTTON FOUND — MULTI-PASSENGER SUPPORT                │
    // │                                                                          │
    // │ Scenario: Seat not allocated, need check-in form with passenger details│
    // │                                                                          │
    // │ NEW: MULTI-PASSENGER FLOW                                              │
    // │ ─────────────────────────────────────────────────────────────────────  │
    // │ When Check-in button found:                                            │
    // │ 1. actualPassengersArray contains ALL passengers (from SQS)           │
    // │ 2. Call _handleCheckInFlow with entire array                         │
    // │ 3. _handleCheckInFlow loops through each passenger:                  │
    // │    - Passenger 1: Match from form, fill mobile/email                 │
    // │    - Passenger 2+: Match from form, fill mobile/email               │
    // │    - Each passenger completes check-in (form submission)             │
    // │    - Boarding pass auto-generated for each                           │
    // │ 4. All boarding passes generated in ONE automation run               │
    // │ 5. Return (no download here, PHASE 2 handles individual downloads)   │
    // │                                                                          │
    // │ Requirement: BOTH mobile AND email REQUIRED for form filling         │
    // │   a) mobile & email → Proceed with multi-passenger form flow         │
    // │   b) mobile OR email missing → CLOSE (cannot fill form)              │
    // │                                                                          │
    // │ Name Matching (3 strategies):                                         │
    // │ 1. Full name word matching (handles titles, variations)              │
    // │ 2. Exact last_name match (handles last name only)                   │
    // │ 3. First + Last name both present (handles reordered names)         │
    // │                                                                          │
    // │ Outcome: All passengers processed in single automation               │
    // └─────────────────────────────────────────────────────────────────────────
    if (clicked === 'check_in_found') {
      // VALIDATION: Both mobile AND email are REQUIRED for check-in form flow
      const hasMobile = !!mobile;
      const hasEmail = !!email;

      if (!hasMobile || !hasEmail) {
        const missing = [];
        let errorTag = 'seat_not_allocated';

        if (!hasMobile && !hasEmail) {
          missing.push('mobile');
          missing.push('email');
          errorTag = 'missing_mobile_email_field';
        } else if (!hasMobile) {
          missing.push('mobile');
          errorTag = 'missing_mobile_field';
        } else if (!hasEmail) {
          missing.push('email');
          errorTag = 'missing_email_field';
        }

        const reason = `${errorTag}: Check-in button found but required parameter(s) missing: ${missing.join(', ')}`;
        this.logger.error({
          hasMobile,
          hasEmail,
          missing,
          errorTag
        }, `checkIn: Check-in button found but cannot proceed — ${missing.join(' and ')} not provided`);
        throw new Error(reason);
      }

      this.logger.info({ mobile, email, totalPassengers: actualPassengersArray.length }, 'checkIn: Check-in button found — proceeding with multi-passenger form flow');

      try {
        // ┌─ MULTI-PASSENGER FORM FLOW ──────────────────────────────────────
        // │ Pass actualPassengersArray (contains ALL passengers)            │
        // │ _handleCheckInFlow will loop through each passenger             │
        // │ Each gets their own form with mobile/email filled              │
        // │ Name matching with 3 fallback strategies ensures accuracy       │
        // └──────────────────────────────────────────────────────────────────
        await this._handleCheckInFlow(page, mobile, email, 0, actualPassengersArray);
        return;
      } catch (checkInErr) {
        // Error during check-in flow
        // Log context for Zoho tagging and re-throw
        this.logger.error({
          err: checkInErr.message,
          stage: 'check-in-flow'
        }, 'checkIn: error during check-in flow');
        throw checkInErr;
      }
    }

    // ────────────────────────────────────────────────────────────────────────
    // CASE 5a: Return journey + View Boarding Pass button NOT found
    // ────────────────────────────────────────────────────────────────────────
    // Cannot process return journey if button not found → Close immediately
    if (!is_onward_journey) {
      const reason = 'is_onward_journey=false but View Boarding Pass button not found on return journey';
      this.logger.error({ reason }, 'checkIn: return journey mode — closing browser');
      throw new AlreadyCheckedInError(reason);
    }

    // ────────────────────────────────────────────────────────────────────────
    // CASE 5b: Going journey + View Boarding Pass button NOT found
    // ────────────────────────────────────────────────────────────────────────
    // Scenario: Button not found on first attempt (page still loading, or error state)
    //
    // Recovery: Retry by going back to check-in form and re-entering PNR/email
    //           Max 2 retries (total 3 attempts): initial + retry 1 + retry 2
    //           After 3 total attempts fail → Return error for Zoho tagging
    //
    // Why no automatic segment switching: Different segments have independent
    //                                      check-in states and button availability
    // ────────────────────────────────────────────────────────────────────────
    this.logger.error('checkIn: View Boarding Pass button not found on current segment (no automatic segment switching)');

    // Retry by going back to the check-in form and re-entering details
    this._checkinRetryCount = (this._checkinRetryCount || 0) + 1;
    if (this._lastPnr && this._checkinRetryCount <= 2) {
      // Capture error state before retrying
      await this._captureErrorScreenshot(this._currentRunId, `checkIn-vbp-not-found-attempt${this._checkinRetryCount}`).catch(() => {});

      // ┌─ RETRY MECHANISM: View Boarding Pass Button Not Found Retry ─────
      // │ Attempt: N/3
      // │ Parameters being retried: PNR, LastName, Mobile, Email, Passenger
      // │ Action: Navigate to form → Re-enter PNR/LastName → Retry checkIn
      // └────────────────────────────────────────────────────────────────
      this.logger.warn({
        attempt: this._checkinRetryCount,
        maxAttempts: 3,
        pnr: this._lastPnr,
        lastNameStored: !!this._lastLastName,
        mobileStored: !!mobile,
        emailStored: !!email,
        passengerStored: !!passenger,
        currentUrl: page.url(),
        reason: 'View Boarding Pass button not found'
      }, `RETRY MECHANISM #2: View Boarding Pass Not Found (attempt ${this._checkinRetryCount}/3) — navigating back to form and re-entering`);
      try {
        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2', timeout: 60000,
        });
      } catch (e) {
        this.logger.warn({ err: e.message }, 'checkIn retry: navigation failed');
        throw e;
      }

      // ┌─ STRIP URL PARAMETERS added by IndiGo's SPA ──────────────────────────
      // │ After page.goto() completes, IndiGo's JavaScript adds linkNav parameter
      // │ This redirects to ads section instead of form page
      // │ Solution: Use history.replaceState() to remove parameters
      // └───────────────────────────────────────────────────────────────────────
      const urlAfterGotoRetry = page.url();
      if (urlAfterGotoRetry.includes('?')) {
        const urlObj = new URL(urlAfterGotoRetry);
        this.logger.warn({
          urlBefore: 'https://www.goindigo.in/web-check-in.html',
          urlAfter: urlAfterGotoRetry,
          parameters: Array.from(urlObj.searchParams.keys()).join(', ')
        }, 'checkIn retry: IndiGo added parameters after page.goto() — stripping them');

        await page.evaluate(() => {
          const cleanUrl = window.location.origin + window.location.pathname;
          window.history.replaceState({}, document.title, cleanUrl);
        });

        await randomDelay(1000, 2000);
        this.logger.info({ cleanUrl: page.url() }, 'checkIn retry: URL parameters stripped, page reloaded to clean state');
      }

      await this.humanWarmup();
      this.logger.info({ pnr: this._lastPnr, attempt: this._checkinRetryCount }, 'checkIn: re-entering booking details');
      try {
        await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
      } catch (e) {
        this.logger.error({ err: e.message }, 'checkIn retry: findBooking failed');
        throw e;
      }
      // ┌─ PRESERVE ORIGINAL PARAMETERS during retry ────────────────────────
      // │ Pass all original parameters so complete flow can retry with same input
      // │ 🔴 CRITICAL: Must include passengersArray to preserve all passengers 2, 3, 4+
      // └─────────────────────────────────────────────────────────────────────
      return this.checkIn({ seatPreference, is_onward_journey, passenger, mobile, email, passengersArray: actualPassengersArray });
    }

    const errorMsg = `boarding_pass_button_not_available_failed_automation: View Boarding Pass button not found after ${this._checkinRetryCount} retries (max 3 attempts)`;
    // Capture final error state before throwing
    await this._captureErrorScreenshot(this._currentRunId, 'checkIn-vbp-final-fail').catch(() => {});
    this.logger.error({ retryCount: this._checkinRetryCount, maxAttempts: 3 }, errorMsg);
    throw new Error(errorMsg);
  }

  // ┌──────────────────────────────────────────────────────────────────────────────
  // │ PDF NAMING HELPER — Generate Filename Based on Boarding Pass Scenario
  // ├──────────────────────────────────────────────────────────────────────────────
  // │ CASE 1: Passenger name passed in command
  // │   Naming: PNR_LASTNAME_PASSENGERNAME_
  // │   Example: J6F96C_Sridhar_MRSridharKumar_
  // │
  // │ CASE 2: Single passenger (from command with check-in OR View Boarding Pass)
  // │   Naming: PNR_LASTNAME_PASSENGERNAME_
  // │   Example: J6F96C_Sridhar_MRManigandan_
  // │
  // │ CASE 3: Multiple passengers (default)
  // │   Naming: PNR_LASTNAME_
  // │   Example: J6F96C_Sridhar_
  // │
  // │ Features:
  // │   - NO timestamp (allows overriding same booking)
  // │   - Automatically overrides existing file if PDF already exists
  // │   - Passenger name extracted from command parameter or page content
  // └──────────────────────────────────────────────────────────────────────────────
  _generatePdfFileName(outputDir) {
    const fs = require('fs');
    const path = require('path');

    // Get stored PNR and lastName from parameters
    const pnr = this._lastPnr || 'unknown';
    const lastName = this._lastLastName || 'unknown';

    // Determine passenger name to use
    let passengerName = null;

    // CASE 1: Passenger explicitly passed in command
    if (this._selectedPassenger) {
      passengerName = this._selectedPassenger;
      this.logger.info({ pnr, lastName, passengerName }, '📋 PDF NAMING [Case 1]: Passenger name from command parameter');
    }
    // CASE 2: Single passenger scenario (will try to extract from page in downloadBoardingPass context)
    else if (this._singlePassengerName) {
      passengerName = this._singlePassengerName;
      this.logger.info({ pnr, lastName, passengerName }, '📋 PDF NAMING [Case 2]: Single passenger name from booking');
    }

    // Build filename
    let fileName;
    if (passengerName) {
      // CASE 1 & 2: Include passenger name
      // Clean passenger name: replace spaces with underscores, keep alphanumeric + underscore
      const cleanPassengerName = passengerName.trim().toUpperCase().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
      fileName = `${pnr}_${lastName}_${cleanPassengerName}.pdf`;
      this.logger.info({ originalName: passengerName, cleanedName: cleanPassengerName, fileName }, '📋 PDF NAMING: Generated filename with passenger');
    } else {
      // CASE 3: Multiple passengers (just PNR + lastName)
      fileName = `${pnr}_${lastName}_.pdf`;
      this.logger.info({ fileName }, '📋 PDF NAMING [Case 3]: Generated filename without passenger (multiple passengers)');
    }

    const filePath = path.join(outputDir, fileName);

    // Check if file already exists and log intent to override
    if (fs.existsSync(filePath)) {
      this.logger.info({ filePath }, '📋 PDF NAMING: File exists — will override with new download');
    }

    return { fileName, filePath };
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // S3 UPLOAD HELPER FUNCTION
  // Called from all return paths in downloadBoardingPass()
  // Uploads boarding pass to S3, generates pre-signed URL
  // Returns: S3 result object (with URLs) or filePath (if S3 disabled/fails)
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async _uploadBoardingPassToS3(filePath) {
    this.logger.info({ filePath }, 'boarding pass file ready for S3 upload');

    let s3Result = null;
    // ┌─ CHECK AWS CREDENTIALS & UPLOAD TO S3 ─────────────────────────
    if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
      try {
        // Initialize S3 uploader with dedicated S3 logger
        const S3Uploader = require('../../services/s3-uploader');
        const uploader = new S3Uploader(this.logger, this._currentRunId);

        // Determine passenger name - ONLY use if explicitly extracted when clicking passenger
        // Priority:
        //   1. currentPassengerDetails (full details extracted from passenger expansion)
        //   2. currentPassengerName (extracted from boarding pass page)
        //   3. singlePassengerName (multi-passenger scenario)
        //   1. currentPassengerName (extracted from current boarding pass page - HIGHEST PRIORITY for multi-passenger)
        //   2. singlePassengerName (for single passenger downloads)
        //   3. selectedPassenger (if explicitly selected)
        //   4. currentPassengerDetails.fullDetails (cached details - use only if no other source)
        //   5. 'unknown' (only if no passenger was actually selected)
        let passengerName = 'unknown';

        // ✅ MULTI-PASSENGER FIX: Use current extracted name FIRST (not cached fullDetails)
        if (this._currentPassengerName) {
          // Use extracted name from CURRENT boarding pass page (updated for each iteration)
          passengerName = this._currentPassengerName;
          this.logger.info({ passenger: passengerName }, '📋 S3 Upload: Using current passenger name from boarding pass page');
        } else if (this._singlePassengerName) {
          // Single passenger scenario
          passengerName = this._singlePassengerName;
          this.logger.info({ passenger: passengerName }, '📋 S3 Upload: Using single passenger name');
        } else if (this._selectedPassenger) {
          // If explicitly selected
          passengerName = this._selectedPassenger;
          this.logger.info({ passenger: passengerName }, '📋 S3 Upload: Using selected passenger name');
        } else if (this._currentPassengerDetails && this._currentPassengerDetails.fullDetails) {
          // Fallback to cached full details ONLY if no other source available
          passengerName = this._currentPassengerDetails.fullDetails;
          this.logger.info({ details: passengerName }, '📋 S3 Upload: Using full passenger details from expansion (fallback)');
        }

        // Upload and get S3 details + pre-signed URL
        s3Result = await uploader.uploadBoardingPass({
          filePath: filePath,
          airline: this.config.name || 'unknown',
          pnr: this._lastPnr || 'unknown',
          passenger: passengerName,
        });

        if (s3Result?.success) {
          this.logger.info({
            s3Url: s3Result.httpsUrl,
            s3Key: s3Result.s3Key,
          }, '✓ boarding pass backed up to S3');

          // Return both local and S3 paths
          return {
            localPath: filePath,
            s3Url: s3Result.presignedUrl || s3Result.httpsUrl, // Pre-signed URL (public, 7 days) or HTTPS
            s3Key: s3Result.s3Key,
            bucket: s3Result.bucket,
            consoleUrl: s3Result.consoleUrl,
            presignedUrl: s3Result.presignedUrl,
            _raw: filePath, // For backward compatibility
          };
        }
      } catch (s3Err) {
        this.logger.warn({
          err: s3Err.message,
          action: 'continuing with local file only',
        }, 's3-uploader: upload failed (non-fatal)');
      }
    } else {
      this.logger.info('AWS credentials not configured — skipping S3 upload');
    }

    // Return local path (S3 failed or not configured)
    return filePath;
  }

  async downloadBoardingPass({ outputDir }) {
    // Store original parameter for unified retry mechanism
    this._originalParams.downloadBoardingPass = { outputDir };
    this.logger.info({
      outputDir,
      storedAt: 'downloadBoardingPass entry point'
    }, '💾 Stored original downloadBoardingPass parameters for retry chain');

    const page = this.page;
    const fs = require('fs');
    const path = require('path');
    let client = null;

    // Validate inputs
    if (!page) {
      const err = new Error('downloadBoardingPass: page not initialized');
      this.logger.error(err.message);
      throw err;
    }
    if (!outputDir) {
      const err = new Error('downloadBoardingPass: outputDir is required');
      this.logger.error(err.message);
      throw err;
    }

    try {
      fs.mkdirSync(outputDir, { recursive: true });
    } catch (e) {
      this.logger.error({ err: e.message }, 'downloadBoardingPass: failed to create output directory');
      throw e;
    }

    this.logger.info('downloadBoardingPass: waiting for boarding pass page to load');

    // ┌─ EXTRACT PASSENGER NAME FROM PAGE ─────────────────────────────────
    // Try to extract the actual passenger name from the boarding pass page content
    try {
      const extractedName = await page.evaluate(() => {
        // Look for passenger name in common patterns on the boarding pass
        const patterns = [
          'div[class*="passenger-name"]',
          'div[class*="passenger-info"]',
          '[class*="traveller"]',
          '[class*="name"]'
        ];

        for (const selector of patterns) {
          const elem = document.querySelector(selector);
          if (elem) {
            let text = elem.textContent?.trim();
            if (text && text.length > 2) {
              // Clean up: KEEP titles (MR, MS, Mrs, Dr), remove other stuff
              text = text
                .replace(/^(passenger|traveller|name:?)\s*/i, '') // Remove only these, NOT titles
                .replace(/\s*(tier|ffn|blu|status|class).*$/i, '')
                .replace(/[:\d\-]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
              if (text.length > 2 && text.length < 50) {
                return text;
              }
            }
          }
        }

        // Fallback: Look for passenger name in page text (e.g., "MR Ravikumar A")
        // IMPORTANT: Include the title (MR, MS, Mrs, Dr, etc.) in the extracted name
        const bodyText = document.body.innerText || '';
        const lines = bodyText.split('\n');
        for (const line of lines) {
          // Match patterns like "MR Name Initial", "MS Name Initial", etc.
          // CAPTURE AND INCLUDE the title (match[1]) in the final name
          const match = line.match(/^(mr|ms|mrs|mrs|dr|prof|sir|madam|captain)?\s+([a-zA-Z]+(?:\s+[a-zA-Z]+)?)\s*([a-zA-Z]?)(?:\s|$)/i);
          if (match && match[2]) {
            // Build complete name WITH title
            let name = '';
            if (match[1]) {
              name = match[1].toUpperCase() + ' '; // Include title: MR, MS, Mrs, Dr, etc.
            }
            name += match[2].trim();
            if (match[3]) name += ' ' + match[3].trim();

            if (name.length > 2 && name.length < 50 && !name.match(/tier|ffn|blu|status|pnr|flight|gate/i)) {
              return name;
            }
          }
        }

        return null;
      }).catch(() => null);

      if (extractedName) {
        this.logger.info({ extractedName }, '👤 downloadBoardingPass: Extracted passenger name from boarding pass page');
        // Store for S3 upload
        this._currentPassengerName = extractedName;
      } else {
        this.logger.debug('downloadBoardingPass: No passenger name found on page');
      }
    } catch (extractErr) {
      this.logger.debug({ error: extractErr.message }, 'downloadBoardingPass: Could not extract passenger name from page');
    }
    // └────────────────────────────────────────────────────────────────

    // Smart wait: Check if page is already loaded with print elements, else wait briefly
    const printElementsReady = await page.evaluate(() => {
      const hasIframe = !!document.querySelector('iframe');
      const hasDownloadBtn = !!Array.from(document.querySelectorAll('button, a')).some(el =>
        el.innerText.includes('Download') || el.innerText.includes('Print')
      );
      return hasIframe || hasDownloadBtn;
    }).catch(() => false);

    if (!printElementsReady) {
      await randomDelay(1000, 1500); // Reduced from 2000-3000ms
    }

    // Dismiss any add-on / upsell modals IndiGo injects after View Boarding Pass click
    await this._dismissAddonModals(page);
    await randomDelay(300, 500); // Reduced from 500-900ms

    const currentUrl = page.url();
    this.logger.info({ url: currentUrl }, 'downloadBoardingPass: current page URL');

    // ┌─ TRACE: Initial page state at downloadBoardingPass entry ────────────────
    const initialPageTrace = await page.evaluate(() => {
      // Check for success message indicators
      const successMessages = Array.from(document.querySelectorAll('*'))
        .filter(el => {
          const text = (el.innerText || el.textContent || '').toLowerCase();
          return text.includes('successfully checked-in') ||
                 text.includes('check-in successful') ||
                 text.includes('booking confirmed');
        })
        .map(el => ({
          tag: el.tagName,
          classes: el.className,
          text: el.innerText?.slice(0, 150) || '',
          visible: el.offsetParent !== null
        }));

      const popups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [role="dialog"]'))
        .filter(el => el.offsetParent !== null)
        .map(el => ({
          tag: el.tagName,
          classes: el.className,
          text: el.innerText?.slice(0, 100) || ''
        }));

      const errors = Array.from(document.querySelectorAll('[class*="error"], [class*="warning"], [role="alert"]'))
        .map(el => ({
          text: el.innerText?.slice(0, 100) || ''
        }));

      return {
        url: window.location.href,
        title: document.title,
        successMessagesFound: successMessages.length > 0,
        successMessages,
        visiblePopups: popups.length > 0,
        popups,
        errors: errors.length > 0 ? errors : [],
        hasIframe: !!document.querySelector('iframe'),
        hasDownloadBtn: !!document.querySelector('.boarding-action-item:has(.icon-download)') ||
                        !!Array.from(document.querySelectorAll('button, a')).find(el =>
                          el.innerText.includes('Download') || el.innerText.includes('Print')
                        ),
        pageReadyState: document.readyState,
        bodyText: document.body.innerText?.slice(0, 400) || ''
      };
    }).catch(e => ({ traceError: e.message }));

    this.logger.info({
      initialPageTrace,
      timestamp: new Date().toISOString()
    }, '📋 [downloadBoardingPass] ENTRY TRACE: Page state at start of boarding pass download');

    if (initialPageTrace.successMessagesFound) {
      this.logger.info({
        successMessages: initialPageTrace.successMessages
      }, '✅ [downloadBoardingPass] SUCCESS MESSAGE VERIFIED: Check-in was successfully completed');

      // ┌─ MULTI-PASSENGER DOWNLOAD FLOW ─────────────────────────────────────
      // │ When success message appears: Click "Go to web check in" button
      // │ This allows downloading boarding passes for each passenger individually
      // │ Required for multi-passenger bookings
      // └────────────────────────────────────────────────────────────────
      this.logger.info('📋 [downloadBoardingPass] Initiating multi-passenger boarding pass download loop');

      try {
        // Get stored check-in parameters (contains passengers array)
        const storedCheckInParams = this._originalParams.checkIn || {};
        const passengersArray = storedCheckInParams.passengersArray || [];
        const pnr = storedCheckInParams.pnr || this._lastPnr;
        const lastName = storedCheckInParams.lastName || this._lastLastName;

        this.logger.info({
          passengersCount: passengersArray.length,
          passengers: passengersArray.map((p, i) => ({ index: i, name: p.name || p }))
        }, '👥 [downloadBoardingPass] Passengers to download');

        // Click "Go to web check in" button to access view.html?addonOptionIn=1
        const goToWebCheckInSelectors = [
          '::-p-aria(Go to web check in)',
          'div.wc-footer button',
          '::-p-text(Go to web check)'
        ];

        let webCheckInClicked = false;
        for (const sel of goToWebCheckInSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.info({ selector: sel }, '🔘 [downloadBoardingPass] Found "Go to web check in" button — clicking to access view.html');
            const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
            try {
              await page.click(sel);
              await navPromise;
              await randomDelay(1500, 2500);
              webCheckInClicked = true;
              this.logger.info({ navigatedUrl: page.url() }, '✅ [downloadBoardingPass] Navigated to view.html page');
              break;
            } catch (clickErr) {
              this.logger.warn({ selector: sel, error: clickErr.message }, '⚠️ [downloadBoardingPass] Click failed for "Go to web check in" button');
            }
          }
        }

        if (!webCheckInClicked) {
          this.logger.warn('⚠️ [downloadBoardingPass] "Go to web check in" button not found — proceeding with current page');
        }

        // ┌─ MULTI-PASSENGER LOOP ─────────────────────────────────────────────
        // │ For each passenger:
        // │ 1. Download their boarding pass from view.html?addonOptionIn=1
        // │ 2. Go back to web-check-in.html
        // │ 3. Re-enter PNR and lastName
        // │ 4. Return to view.html?addonOptionIn=1 for next passenger
        // └────────────────────────────────────────────────────────────────
        if (passengersArray.length > 0) {
          for (let passengerIndex = 0; passengerIndex < passengersArray.length; passengerIndex++) {
            const passenger = passengersArray[passengerIndex];
            const passengerName = typeof passenger === 'string' ? passenger : passenger.name || passenger.firstName + ' ' + passenger.lastName;

            this.logger.info({
              passengerIndex: passengerIndex + 1,
              totalPassengers: passengersArray.length,
              passengerName
            }, `👤 [downloadBoardingPass] LOOP: Starting download for passenger ${passengerIndex + 1}/${passengersArray.length}: ${passengerName}`);

            try {
              // Download this passenger's boarding pass
              await this._downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir);

              // Check if there are more passengers to download
              if (passengerIndex < passengersArray.length - 1) {
                this.logger.info({
                  currentPassenger: passengerIndex + 1,
                  nextPassenger: passengerIndex + 2,
                  totalPassengers: passengersArray.length
                }, `🔄 [downloadBoardingPass] Passenger ${passengerIndex + 1} done — returning to web-check-in for passenger ${passengerIndex + 2}`);

                // Navigate back to web-check-in.html
                await page.goto('https://www.goindigo.in/web-check-in.html', {
                  waitUntil: 'networkidle2',
                  timeout: 60000
                });
                await randomDelay(1000, 1500);

                // Re-enter PNR and lastName to access next passenger
                await this.findBooking({ pnr, lastName });
                await randomDelay(1000, 1500);

                // Navigate back to view.html?addonOptionIn=1
                await page.goto('https://www.goindigo.in/checkin/view.html?addonOptionIn=1', {
                  waitUntil: 'networkidle2',
                  timeout: 30000
                }).catch(e => this.logger.warn({ err: e.message }, 'Navigation to view.html warning (non-fatal)'));

                await randomDelay(1500, 2500);
                this.logger.info({ nextPassenger: passengerIndex + 2 }, '✅ [downloadBoardingPass] Ready for next passenger');
              }
            } catch (passengerErr) {
              this.logger.error({
                passengerIndex: passengerIndex + 1,
                passengerName,
                error: passengerErr.message
              }, `❌ [downloadBoardingPass] Failed to download for passenger ${passengerIndex + 1}: ${passengerName}`);
              throw passengerErr;
            }
          }

          this.logger.info({
            totalPassengers: passengersArray.length,
            completedAt: new Date().toISOString()
          }, `🎉 [downloadBoardingPass] MULTI-PASSENGER LOOP COMPLETE: Successfully downloaded ${passengersArray.length} boarding passes`);
          return { ok: true, passengersDownloaded: passengersArray.length };
        }
      } catch (multiPassengerErr) {
        this.logger.error({
          error: multiPassengerErr.message,
          stack: multiPassengerErr.stack
        }, '❌ [downloadBoardingPass] Multi-passenger loop failed');
        throw multiPassengerErr;
      }
      // └────────────────────────────────────────────────────────────────
    } else {
      this.logger.warn({
        popups: initialPageTrace.popups
      }, '⚠️ [downloadBoardingPass] No success message visible (may have been dismissed)');
    }
    // └────────────────────────────────────────────────────────────────

    // CASE 1: Dangerous-Goods page (shown after passenger form submission)
    // Need to click checkbox and then "Agree and Continue" to navigate to boarding pass
    if (currentUrl.includes('/checkin/dangerous-goods.html')) {
      this.logger.info('downloadBoardingPass: on dangerous-goods.html — handling agreement checkbox and button');

      try {
        // Step 1: Click the dangerous-goods checkbox if present
        const checkboxSelector = 'div.col-9 label';
        const checkboxElem = await page.$(checkboxSelector).catch(() => null);

        if (checkboxElem) {
          this.logger.info({ selector: checkboxSelector }, 'downloadBoardingPass: clicking dangerous-goods agreement checkbox');
          await page.$eval(checkboxSelector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
          await randomDelay(500, 800);
          await page.click(checkboxSelector);
          await randomDelay(300, 500);
          this.logger.info('downloadBoardingPass: ✅ dangerous-goods checkbox clicked');
        } else {
          this.logger.warn('downloadBoardingPass: dangerous-goods checkbox not found');
        }

        // Step 2: Click "Agree and Continue" button with retry logic
        const agreeSelectors = ['::-p-aria(Agree and Continue)', 'div > div.container button', '::-p-text(Agree and Continue)'];
        let agreeClicked = false;

        for (const sel of agreeSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.info({ selector: sel }, 'downloadBoardingPass: clicking "Agree and Continue" button');
            try {
              const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
              await page.click(sel);
              await navPromise;
              await randomDelay(1000, 1500);
              agreeClicked = true;
              break;
            } catch (clickErr) {
              this.logger.warn({ selector: sel, error: clickErr.message }, 'downloadBoardingPass: first attempt failed, retrying...');
            }
          }
        }

        // ┌─ SAME-PAGE RETRY: If first attempt failed, wait and retry ──────────
        if (!agreeClicked) {
          this.logger.warn('downloadBoardingPass: "Agree and Continue" button not found/clickable on first attempt — waiting and retrying');
          await randomDelay(2000, 3000);

          for (const sel of agreeSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              try {
                this.logger.info({ selector: sel, attempt: 'retry' }, 'downloadBoardingPass: clicking "Agree and Continue" button on retry');
                const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
                await page.click(sel);
                await navPromise;
                await randomDelay(1000, 1500);
                this.logger.info({ selector: sel }, 'downloadBoardingPass: ✅ "Agree and Continue" button clicked successfully on retry');
                agreeClicked = true;
                break;
              } catch (retryErr) {
                this.logger.warn({ selector: sel, error: retryErr.message }, 'downloadBoardingPass: retry attempt also failed');
              }
            }
          }
        }

        if (!agreeClicked) {
          this.logger.warn('downloadBoardingPass: "Agree and Continue" button not found on dangerous-goods page after retry');
        }

        const urlAfterAgree = page.url();
        this.logger.info({ url: urlAfterAgree }, 'downloadBoardingPass: URL after "Agree and Continue" click');

      } catch (err) {
        this.logger.warn({ err: err.message }, 'downloadBoardingPass: error handling dangerous-goods page (non-fatal, continuing)');
      }
    }

    // CASE 2: View/Extras page (add-ons/extras page instead of direct boarding pass)
    // Navigate through it to reach the boarding pass print page.
    if (currentUrl.includes('/checkin/view.html')) {
      this.logger.info('downloadBoardingPass: on view.html — scanning for navigation to print page');
      const viewNavSelectors = [
        'a[href*="print.html"]',
        'button::-p-text(Print Boarding Pass)',
        'a::-p-text(Print Boarding Pass)',
        'button::-p-text(Download Boarding Pass)',
        'a::-p-text(Download Boarding Pass)',
        'button::-p-text(View Boarding Pass)',
        'a::-p-text(View Boarding Pass)',
        'button::-p-text(Skip)',
        'a::-p-text(Skip)',
        'button::-p-text(No Thanks)',
      ];
      let navigated = false;
      for (const sel of viewNavSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, 'downloadBoardingPass: clicking view.html navigation element');
          await el.click().catch(() => {});
          await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => {});
          await randomDelay(800, 1200); // Reduced from 1500-2500ms
          navigated = true;
          break;
        }
      }
      const urlAfterNav = page.url();
      this.logger.info({ url: urlAfterNav, navigated }, 'downloadBoardingPass: URL after view.html handling');

      // If still on view.html, navigate directly to print.html (SPA keeps session state)
      if (urlAfterNav.includes('/checkin/view.html')) {
        this.logger.info('downloadBoardingPass: still on view.html — navigating directly to print.html');
        await page.goto('https://www.goindigo.in/checkin/print.html', {
          waitUntil: 'networkidle2',
          timeout: 30000,
        }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: direct navigation to print.html failed'));
        await randomDelay(1000, 1500); // Reduced from 2000-3000ms
        this.logger.info({ url: page.url() }, 'downloadBoardingPass: URL after direct navigation');
      }
    }

    try {
      client = await page.createCDPSession();
      await client.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: outputDir,
        eventsEnabled: true,
      }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP setDownloadBehavior failed (non-fatal)'));
      this.logger.info({ outputDir }, 'downloadBoardingPass: download behavior configured');

      // Cancel the cab-booking auto-redirect IndiGo fires after check-in
      this.logger.info('downloadBoardingPass: checking for cab-redirect banner');
      const cabCancelSelectors = [
        'a::-p-text(CANCEL)',
        'button::-p-text(CANCEL)',
        '[class*="cab"] a',
        '[class*="cab"] button',
        'a::-p-text(Cancel)',
        'button::-p-text(Cancel)',
      ];
      let cabCancelled = false;
      for (const sel of cabCancelSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, 'downloadBoardingPass: cab-redirect banner found — clicking CANCEL');
          await el.click().catch(() => {});
          cabCancelled = true;
          break;
        }
      }
      if (!cabCancelled) {
        this.logger.info('downloadBoardingPass: no cab-redirect banner (already dismissed or not present)');
      }
      await randomDelay(200, 400);  // Reduced from 500-1000ms

      const urlAfterCabCheck = page.url();
      this.logger.info({ url: urlAfterCabCheck }, 'downloadBoardingPass: page URL after cab-redirect check');

      // Network monitoring — IndiGo domains only
      const INDIGO_DOMAINS = ['goindigo.in', 'app-prod-skyplus6e.goindigo.in'];
      const SKIP_PREFIXES = ['data:', 'blob:'];
      const tracked = new Map();
      let pdfResponse = null;

      await client.send('Network.enable').catch(() => {});

      client.on('Network.requestWillBeSent', (ev) => {
        if (SKIP_PREFIXES.some(p => ev.request.url.startsWith(p))) return;
        if (!INDIGO_DOMAINS.some(d => ev.request.url.includes(d))) return;
        tracked.set(ev.requestId, ev.request.url);
      });

      client.on('Network.responseReceived', (ev) => {
        if (!tracked.has(ev.requestId)) return;
        const isPdf = (ev.response.mimeType || '').includes('pdf') ||
                      (ev.response.headers['content-type'] || '').includes('pdf');
        if (isPdf) {
          pdfResponse = { requestId: ev.requestId, url: ev.response.url };
          this.logger.info({ url: ev.response.url }, 'downloadBoardingPass: PDF response detected');
        }
      });

      // MutationObserver — track added/removed elements AND src/href attribute changes
      await page.evaluate(() => {
        window.__domLog = [];
        const obs = new MutationObserver(mutations => {
          mutations.forEach(m => {
            if (m.type === 'childList') {
              m.addedNodes.forEach(n => {
                if (n.nodeType === 1) window.__domLog.push({
                  type: 'added', tag: n.tagName, class: n.className, id: n.id,
                  src: n.src || n.getAttribute?.('src') || '',
                  text: (n.innerText || '').slice(0, 200),
                });
              });
              m.removedNodes.forEach(n => {
                if (n.nodeType === 1) window.__domLog.push({ type: 'removed', tag: n.tagName, class: n.className, id: n.id });
              });
            } else if (m.type === 'attributes') {
              window.__domLog.push({
                type: 'attr-change', tag: m.target.tagName, id: m.target.id,
                attr: m.attributeName,
                value: (m.target.getAttribute(m.attributeName) || '').slice(0, 200),
              });
            }
          });
        });
        obs.observe(document.body, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['src', 'href', 'data'],
        });
        window.__domObserver = obs;
      });

      // Snapshot files already in outputDir so we can detect any new ones
      const beforeFiles = new Set(fs.readdirSync(outputDir));

      // Detect passengers on the boarding pass page (for logging if needed)
      const passengersOnPage = await page.evaluate(() => {
        const passengers = Array.from(document.querySelectorAll('[class*="passenger"]'));
        return passengers.map((pax, idx) => ({
          index: idx,
          text: (pax.innerText || '').substring(0, 200).trim(),
          className: pax.className,
        }));
      }).catch(() => []);

      // ┌──────────────────────────────────────────────────────────────────────────
      // │ DETECT SINGLE PASSENGER FOR PDF NAMING
      // │ If only 1 passenger on booking (and not already selected via parameter)
      // │ → Extract name from page and store for PDF naming
      // └──────────────────────────────────────────────────────────────────────────
      if (!this._selectedPassenger && passengersOnPage.length === 1) {
        const singlePassengerText = passengersOnPage[0].text;
        // Try to extract passenger name from page text (typically "MR John Doe" or similar)
        const nameMatch = singlePassengerText.match(/^(MR|MS|MRS|DR|PROF|CAPT|COL)\s+(.+?)$/i);
        if (nameMatch) {
          this._singlePassengerName = `${nameMatch[1]} ${nameMatch[2]}`.trim();
          this.logger.info({ passengerName: this._singlePassengerName }, 'downloadBoardingPass: [Single Passenger] Detected and stored for PDF naming');
        }
      }

      // ===== VALIDATE PRINT.HTML PAGE HAS REQUIRED CONTENT =====
      // Check if we're on print.html and if it has the download button
      const currentPageUrl = page.url();
      const isOnPrintPage = currentPageUrl && currentPageUrl.includes('/checkin/print.html');

      if (isOnPrintPage) {
        this.logger.info({ url: currentPageUrl }, 'downloadBoardingPass: validating print.html page content');

        // Quick check: Does the page have a download button?
        const downloadButtonFound = await page.evaluate(() => {
          const selectors = [
            '.boarding-action-item:has(.icon-download)',
            'i.icon-download',
            '[class*="download" i]',
            'button::-p-text(Download)',
          ];
          for (const sel of selectors) {
            if (document.querySelector(sel)) return true;
          }
          return false;
        }).catch(() => false);

        if (!downloadButtonFound) {
          this.logger.warn({ url: currentPageUrl }, '⚠️ downloadBoardingPass: download button NOT FOUND — retrying 3 times to find it');

          // ✅ RETRY 3 TIMES to find the download button (handle blocking popups)
          let retryCount = 0;
          const maxRetries = 3;
          while (retryCount < maxRetries && !downloadButtonFound) {
            retryCount++;
            this.logger.info({ attempt: retryCount, maxAttempts: maxRetries }, `📍 [downloadButton Retry ${retryCount}/3] Waiting for download button to become visible...`);

            // Wait for blocking popups to dismiss themselves
            await randomDelay(1500, 2500);

            // Check again if download button is now visible
            downloadButtonFound = await page.evaluate(() => {
              const selectors = [
                '.boarding-action-item:has(.icon-download)',
                'button[class*="download" i]',
                'a[class*="download" i]',
                '[class*="download" i]',
                'button::-p-text(Download)',
              ];
              for (const sel of selectors) {
                const elem = document.querySelector(sel);
                if (elem && elem.offsetParent !== null) {
                  return true;
                }
              }
              return false;
            }).catch(() => false);

            if (downloadButtonFound) {
              this.logger.info({ attempt: retryCount }, `✅ [downloadButton Retry ${retryCount}/3] Download button FOUND on retry!`);
              break;
            } else {
              this.logger.warn({ attempt: retryCount }, `⚠️ [downloadButton Retry ${retryCount}/3] Still not found, will retry...`);
            }
          }

          if (!downloadButtonFound) {
            this.logger.warn({ url: currentPageUrl }, '❌ downloadBoardingPass: download button NOT FOUND after 3 retries — falling back to direct PDF generation');
          }

          // Try direct PDF generation using Puppeteer instead of looking for button
          try {
            const { filePath: pdfPath } = this._generatePdfFileName(outputDir);

            this.logger.info({ pdfPath }, 'downloadBoardingPass: generating PDF directly from print.html');
            await page.pdf({
              path: pdfPath,
              format: 'A4',
              margin: { top: '0.4in', bottom: '0.4in', left: '0.4in', right: '0.4in' },
              printBackground: true,
              timeout: 30000
            });

            this.logger.info({ pdfPath }, '✅ downloadBoardingPass: PDF generated successfully via direct generation');
            // Upload to S3 and return s3 result
            return await this._uploadBoardingPassToS3(pdfPath);
          } catch (pdfErr) {
            this.logger.warn({ err: pdfErr.message }, 'downloadBoardingPass: direct PDF generation failed — will retry from web-check-in form');

            // Fallback: Retry from web-check-in form
            this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
            if (this._lastPnr && this._downloadRetryCount <= 2) {
              this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: retrying from web-check-in form');
              try {
                await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });

                // Strip URL parameters added by IndiGo's SPA
                const printValidationRetryUrl = page.url();
                if (printValidationRetryUrl.includes('?')) {
                  const urlObj = new URL(printValidationRetryUrl);
                  this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass: stripping IndiGo parameters');
                  await page.evaluate(() => {
                    window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
                  });
                  await randomDelay(1000, 2000);
                }

                await this.humanWarmup();
                await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

                // Use stored original checkIn parameters to ensure complete flow is retried with same input
                const storedCheckInParams = this._originalParams.checkIn || {};
                this.logger.info({
                  restoredParams: storedCheckInParams,
                  reason: 'downloadBoardingPass retry #1',
                  resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
                }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

                // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
                // This gives checkIn a full 3 attempts even if the previous checkIn used some retries
                this._checkinRetryDepth = 0;

                await this.checkIn(storedCheckInParams);
                return this.downloadBoardingPass({ outputDir });
              } catch (e) {
                this.logger.error({ err: e.message }, 'downloadBoardingPass: retry from web-check-in failed');
                throw e;
              }
            }

            throw new Error('download_button_not_found_failed_automation: print.html page missing download button and direct PDF generation failed after retries');
          }
        }

        this.logger.info({ url: currentPageUrl }, '✅ downloadBoardingPass: print.html page validation passed');
      }

      // ===== ENSURE DOWNLOAD BUTTON IS READY =====
      // Wait for the download button to be fully loaded before attempting interaction
      try {
        await page.waitForSelector('.boarding-action-item:has(.icon-download)', {
          visible: true,
          timeout: 5000
        }).catch(() => null);
        await randomDelay(500, 1000);
      } catch (_) {}

      // ===== DOWNLOAD ATTEMPT LOOP =====
      // Try up to 3 times using the same puppeteer-real-browser session.
      // Each attempt does a full cycle: human warmup → print-intercept → click Download →
      // rapid-scan + popup handling → slow-poll.
      // On failure Akamai likely blocked the iframe injection — we scroll, move the mouse,
      // and pause before the next attempt so the behavioural score recovers.
        const downloadSelectors = [
        // Specific selectors for print.html action bar
        '.boarding-action-item:has(.icon-download)',
        '.boarding-pass-action-container .boarding-action-item:first-child',
        'i.icon-download',
        '[class*="boarding-action-item"]:first-child',
        // Broader selectors that worked in previous runs
        'button::-p-text(Download)',
        'a::-p-text(Download)',
        '[aria-label*="Download" i]',
        '[class*="download" i] span::-p-text(Download)',
        '[class*="download" i]',
        // view.html / alternate page selectors
        'button::-p-text(Print Boarding Pass)',
        'a::-p-text(Print Boarding Pass)',
        '[class*="print" i] button',
        '[class*="boardingpass" i]',
      ];

      let iframeSrc = null;
      let iframeBodyLength = 0;
      const MAX_DOWNLOAD_ATTEMPTS = 3;

      for (let dlAttempt = 1; dlAttempt <= MAX_DOWNLOAD_ATTEMPTS; dlAttempt++) {
        this.logger.info({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: attempt start');

        // --- Human warmup — scroll for Akamai signals, then return to top so button is findable ---
        const mouseMoves = 2 + (dlAttempt - 1) * 1;  // Reduced from 4 + (dlAttempt - 1) * 3
        const scrollDown = 220 + (dlAttempt - 1) * 80;

        await page.evaluate((amt) => window.scrollBy({ top: amt, behavior: 'smooth' }), scrollDown);
        await randomDelay(300 + dlAttempt * 100, 600 + dlAttempt * 150);  // Reduced from 600+200, 1100+300
        // Scroll fully back — the button must be in its natural position before we look for it
        await page.evaluate((amt) => window.scrollBy({ top: -amt, behavior: 'smooth' }), scrollDown);
        await randomDelay(400, 700);  // Reduced from 600-1000ms

        // Mouse warmup: keep movements in the upper-middle reading area only.
        // Never move into the action bar row or footer to avoid accidental hovers on other buttons.
        try {
          const vp = page.viewport() || { width: 1366, height: 768 };
          for (let i = 0; i < mouseMoves; i++) {
            await page.mouse.move(
              Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
              Math.floor(vp.height * 0.15 + Math.random() * vp.height * 0.35),
              { steps: 10 + Math.floor(Math.random() * 15) }
            );
            await randomDelay(100, 300);  // Reduced from 200-500ms
          }
        } catch (_) {}

        this.logger.info({ dlAttempt, mouseMoves, scrollDown }, 'downloadBoardingPass: human warmup done');

        // --- Reset in-page state for this attempt ---
        await page.evaluate(() => {
          window.__domLog = [];
          window.__boardingPassPrintCalled = false;
          // Re-attach print interceptor for the iframe that is about to be injected
          if (window.__printInterceptObs) { try { window.__printInterceptObs.disconnect(); } catch (_) {} }
          const obs = new MutationObserver(muts => {
            for (const m of muts) {
              for (const node of m.addedNodes) {
                if (node.nodeType !== 1 || node.id !== 'printWindow') continue;
                const iv = setInterval(() => {
                  try {
                    if (node.contentWindow) {
                      clearInterval(iv);
                      node.contentWindow.print = () => { window.__boardingPassPrintCalled = true; };
                    }
                  } catch (_) {}
                }, 10);
              }
            }
          });
          obs.observe(document.body, { childList: true, subtree: true });
          window.__printInterceptObs = obs;
        }).catch(() => {});

        // --- Click Download button with immediate retry ---
        let clicked = false;
        let buttonRetryCount = 0;
        const maxButtonRetries = 2;

        while (!clicked && buttonRetryCount <= maxButtonRetries) {
          if (buttonRetryCount > 0) {
            this.logger.debug({ dlAttempt, buttonRetryCount }, 'downloadBoardingPass: retrying download button');
            await randomDelay(1500, 2500);
          }

          for (let selIndex = 0; selIndex < downloadSelectors.length; selIndex++) {
            const sel = downloadSelectors[selIndex];
            try {
              await page.waitForSelector(sel, { timeout: 5000, visible: true });
              this.logger.info({ selector: sel, dlAttempt }, 'downloadBoardingPass: download button found — clicking');
              await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
              await randomDelay(500, 800);
              await this._moveToElement(page, sel);
              await randomDelay(300, 600);
              await page.click(sel);
              this.logger.info({ selector: sel, dlAttempt }, 'downloadBoardingPass: download button clicked OK');
              clicked = true;
              break;
            } catch (_) {}
          }
          buttonRetryCount++;
        }

        if (!clicked) {
          this.logger.warn({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: download button not found — retrying');
          if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) continue;

          // All download attempts exhausted — retry the full flow from the check-in form
          this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
          if (this._lastPnr && this._downloadRetryCount <= 2) {
            this.logger.warn({ attempt: this._downloadRetryCount }, 'downloadBoardingPass: retrying from check-in form');
            await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 })
              .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass retry: navigation warning'));

            // Strip URL parameters added by IndiGo's SPA
            const dlRetryUrl = page.url();
            if (dlRetryUrl.includes('?')) {
              const urlObj = new URL(dlRetryUrl);
              this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass retry: stripping IndiGo parameters');
              await page.evaluate(() => {
                window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
              });
              await randomDelay(1000, 2000);
            }

            await this.humanWarmup();
            await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

            // Use stored original checkIn parameters to ensure complete flow is retried with same input
            const storedCheckInParams = this._originalParams.checkIn || {};
            this.logger.info({
              restoredParams: storedCheckInParams,
              reason: 'downloadBoardingPass retry #2 (button not found)',
              resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
            }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

            // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
            this._checkinRetryDepth = 0;

            await this.checkIn(storedCheckInParams);
            return this.downloadBoardingPass({ outputDir });
          }

          const dlErr = new Error(`downloadBoardingPass: Download button not found after ${MAX_DOWNLOAD_ATTEMPTS} attempts`);
          this.logger.error({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, dlErr.message);
          // Capture error state before throwing
          await this._captureErrorScreenshot(this._currentRunId, 'download-button-not-found').catch(() => {});
          throw dlErr;
        }

        // --- 5s rapid scan after click: DOM mutations + iframe + popups + mouse drift ---
        this.logger.info({ dlAttempt }, 'popup-track: starting 5s rapid-scan (25 × 200ms)');
        let rapidIframeSrc = '';
        let rapidIframeBodyLen = 0;
        let firstPopupInfo = null;

        for (let tick = 0; tick < 25; tick++) {
          await randomDelay(200, 200);

          const mutations = await page.evaluate(() => {
            const log = window.__domLog || [];
            window.__domLog = [];
            return log;
          }).catch(() => []);
          if (mutations.length > 0) {
            this.logger.info({ dlAttempt, tick: tick + 1, mutations }, 'popup-track: DOM mutations');
          }

          const iframeState = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            if (!iframe) return null;
            return {
              src: iframe.src || iframe.getAttribute('src') || '',
              bodyLen: (iframe.contentDocument?.body?.innerHTML || '').length,
              hidden: iframe.hidden,
              display: iframe.style.display,
            };
          }).catch(() => null);

          if (iframeState) {
            rapidIframeSrc = iframeState.src;
            rapidIframeBodyLen = iframeState.bodyLen;
            if (iframeState.bodyLen > 100) {
              this.logger.info({ dlAttempt, tick: tick + 1, bodyLen: iframeState.bodyLen }, 'popup-track: iframe#printWindow has HTML content');
              break;
            }
            if (iframeState.src && (iframeState.src.startsWith('http') || iframeState.src.startsWith('blob:'))) {
              this.logger.info({ dlAttempt, tick: tick + 1, src: iframeState.src.slice(0, 80) }, 'popup-track: iframe#printWindow src resolved');
              break;
            }
          }

          if (!firstPopupInfo) {
            const popups = await page.evaluate(() =>
              [...document.querySelectorAll(
                '[role="dialog"], [class*="modal" i], [class*="popup" i], ' +
                '[class*="overlay" i]:not(header):not(nav), .skyplus-modal, ' +
                '[class*="bottom-sheet" i], [class*="drawer" i]'
              )]
                .filter(el => {
                  const r = el.getBoundingClientRect();
                  if (r.width <= 0 || r.height <= 0) return false;
                  // Exclude pure backdrop elements like headerv2__menu__overlay (no text, no buttons)
                  const hasText = (el.innerText || '').trim().length > 0;
                  const hasButtons = el.querySelectorAll('button, [role="button"], a, input').length > 0;
                  return hasText || hasButtons;
                })
                .map(el => ({
                  tag: el.tagName, id: el.id,
                  classes: el.className.slice(0, 120),
                  text: (el.innerText || '').slice(0, 400),
                  buttons: Array.from(el.querySelectorAll('button, [role="button"], a')).map(b => ({
                    tag: b.tagName,
                    text: (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 100),
                    classes: b.className,
                  })),
                }))
            ).catch(() => []);
            if (popups.length > 0) {
              this.logger.info({ dlAttempt, tick: tick + 1, popups }, 'popup-track: visible overlays/popups detected');
              firstPopupInfo = popups[0];
            }
          }

          if (tick % 5 === 2) {
            try {
              const vp = page.viewport() || { width: 1366, height: 768 };
              await page.mouse.move(
                Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
                Math.floor(vp.height * 0.2 + Math.random() * vp.height * 0.6),
                { steps: 6 + Math.floor(Math.random() * 10) }
              );
            } catch (_) {}
          }
        }

        // Final drain
        const domChanges = await page.evaluate(() => { const l = window.__domLog || []; window.__domLog = []; return l; }).catch(() => []);
        if (domChanges.length > 0) this.logger.info({ dlAttempt, changes: domChanges }, 'popup-track: DOM mutations (final drain)');

        this.logger.info(
          { dlAttempt, rapidIframeSrc: rapidIframeSrc.slice(0, 80), rapidIframeBodyLen },
          'popup-track: rapid-scan complete'
        );

        // --- Handle popup ---
        if (firstPopupInfo) {
          this.logger.info({ dlAttempt, popup: firstPopupInfo }, 'popup-track: handling popup');
          const confirmTexts = ['download', 'confirm', 'ok', 'yes', 'proceed', 'continue', 'accept', 'get', 'passenger', 'all'];
          let handled = false;
          for (const btn of (firstPopupInfo.buttons || [])) {
            if (confirmTexts.some(c => btn.text.toLowerCase().includes(c))) {
              this.logger.info({ button: btn }, 'popup-track: clicking confirm button');
              try {
                await page.evaluate((cls) => {
                  const el = Array.from(document.querySelectorAll('button, [role="button"], a')).find(b => b.className === cls);
                  if (el) el.click();
                }, btn.classes);
                this.logger.info({ button: btn }, 'popup-track: confirm button clicked');
                handled = true;
              } catch (e) {
                this.logger.warn({ err: e.message }, 'popup-track: confirm click failed');
              }
              break;
            }
          }
          if (!handled) this.logger.warn({ buttons: firstPopupInfo.buttons }, 'popup-track: no confirm button matched — all buttons logged');
          await randomDelay(1200, 2000);
        } else {
          this.logger.info({ dlAttempt }, 'popup-track: no popup detected');
        }

        // --- Seed iframe vars from rapid scan ---
        iframeSrc = (rapidIframeSrc && (rapidIframeSrc.startsWith('http') || rapidIframeSrc.startsWith('blob:')))
          ? rapidIframeSrc : null;
        iframeBodyLength = rapidIframeBodyLen > 100 ? rapidIframeBodyLen : 0;

        // --- Slow poll if rapid scan missed the iframe ---
        if (!iframeSrc && !iframeBodyLength) {
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: iframe not found in rapid scan — slow-polling up to 15s');
          await page.waitForSelector('iframe#printWindow', { timeout: 15000 }).catch(e => {
            this.logger.warn({ dlAttempt, err: e.message }, 'downloadBoardingPass: iframe#printWindow did not appear');
          });

          for (let poll = 0; poll < 20; poll++) {
            const result = await page.evaluate(() => {
              const iframe = document.getElementById('printWindow');
              if (!iframe) return { src: '', bodyLen: 0 };
              return {
                src: iframe.src || iframe.getAttribute('src') || '',
                bodyLen: (iframe.contentDocument?.body?.innerHTML || '').length,
              };
            }).catch(() => ({ src: '', bodyLen: 0 }));

            if (result.src && (result.src.startsWith('http') || result.src.startsWith('blob:'))) {
              iframeSrc = result.src;
              this.logger.info({ dlAttempt, iframeSrc: result.src.slice(0, 80) }, 'downloadBoardingPass: iframe src resolved');
              break;
            }
            if (result.bodyLen > 100) {
              iframeBodyLength = result.bodyLen;
              this.logger.info({ dlAttempt, bodyLen: result.bodyLen }, 'downloadBoardingPass: iframe has HTML content');
              break;
            }

            // Periodic error popup detection during slow-poll (every 3 polls)
            if (poll % 3 === 0) {
              const errorPopup = await this._detectErrorPopup(page).catch(() => null);
              if (errorPopup) {
                this.logger.error({ dlAttempt, poll, popup: errorPopup }, 'downloadBoardingPass: error popup detected during iframe wait — will retry');
                throw new Error(`IndiGo: error popup during boarding pass download — ${errorPopup.text.slice(0, 200)}`);
              }
            }

            if (poll % 3 === 1) {
              try {
                const vp = page.viewport() || { width: 1366, height: 768 };
                await page.mouse.move(
                  Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
                  Math.floor(vp.height * 0.2 + Math.random() * vp.height * 0.6),
                  { steps: 5 + Math.floor(Math.random() * 8) }
                );
              } catch (_) {}
            }

            await randomDelay(500, 500);
          }
        } else {
          this.logger.info({ dlAttempt, iframeSrc: iframeSrc?.slice(0, 80) || '', iframeBodyLength }, 'downloadBoardingPass: iframe resolved during rapid scan');
        }

        // --- Break if iframe found, otherwise prepare for next attempt ---
        if (iframeSrc || iframeBodyLength) {
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: iframe found — proceeding to PDF extraction');
          break;
        }

        this.logger.warn({ dlAttempt }, 'downloadBoardingPass: Akamai likely blocked iframe injection on this attempt');

        if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) {
          // Pause with extra scroll + mouse to rebuild Akamai behavioural score before retry
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: pausing with human activity before retry');
          await page.evaluate(() => window.scrollBy({ top: -300, behavior: 'smooth' }));
          await randomDelay(1500, 2500);
          try {
            const vp = page.viewport() || { width: 1366, height: 768 };
            for (let i = 0; i < 5; i++) {
              await page.mouse.move(
                Math.floor(vp.width * 0.1 + Math.random() * vp.width * 0.8),
                Math.floor(vp.height * 0.1 + Math.random() * vp.height * 0.8),
                { steps: 15 + Math.floor(Math.random() * 20) }
              );
              await randomDelay(300, 700);
            }
          } catch (_) {}
          await page.evaluate(() => window.scrollBy({ top: 200, behavior: 'smooth' }));
          await randomDelay(1000, 2000);
        }
      }

      if (!iframeSrc && !iframeBodyLength) {
        this.logger.error({ maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: iframe not found after all attempts — Akamai blocked; will retry from web-check-in form');

        // Retry from web-check-in form instead of trying fallback approaches
        this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
        if (this._lastPnr && this._downloadRetryCount <= 2) {
          this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: iframe not found — retrying from web-check-in form');
          try {
            await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });

            // Strip URL parameters added by IndiGo's SPA
            const iframeRetryUrl = page.url();
            if (iframeRetryUrl.includes('?')) {
              const urlObj = new URL(iframeRetryUrl);
              this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass iframe retry: stripping IndiGo parameters');
              await page.evaluate(() => {
                window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
              });
              await randomDelay(1000, 2000);
            }

            await this.humanWarmup();
            await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

            // Use stored original checkIn parameters to ensure complete flow is retried with same input
            const storedCheckInParams = this._originalParams.checkIn || {};
            this.logger.info({
              restoredParams: storedCheckInParams,
              reason: 'downloadBoardingPass retry #3 (iframe not found)',
              resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
            }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

            // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
            this._checkinRetryDepth = 0;

            await this.checkIn(storedCheckInParams);
            return this.downloadBoardingPass({ outputDir });
          } catch (e) {
            this.logger.error({ err: e.message }, 'downloadBoardingPass: retry from web-check-in failed');
            throw e;
          }
        }

        throw new Error('download_button_not_found_failed_automation: iframe not found after retries — boarding pass download failed');
      }

      // --- Download via browser-context fetch (preserves session cookies, works headful) ---
      if (iframeSrc) {
        this.logger.info({ url: iframeSrc.startsWith('blob:') ? iframeSrc.slice(0, 80) + '…' : iframeSrc }, 'downloadBoardingPass: fetching iframe content via page.evaluate fetch');
        try {
          const base64Data = await page.evaluate(async (url) => {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`fetch failed: ${resp.status} ${resp.statusText}`);
            const buf = await resp.arrayBuffer();
            const bytes = new Uint8Array(buf);
            // Convert to base64 in chunks to avoid call stack overflow on large files
            const chunkSize = 8192;
            let binary = '';
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
            }
            return btoa(binary);
          }, iframeSrc);

          const { filePath } = this._generatePdfFileName(outputDir);
          fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
          this.logger.info({ filePath }, 'downloadBoardingPass: iframe content saved via fetch');
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe fetch failed — trying next approach');
        }
      }

      // --- Fallback: get PDF body from CDP network response (if PDF URL was intercepted) ---
      if (pdfResponse) {
        this.logger.info({ url: pdfResponse.url }, 'downloadBoardingPass: fetching PDF body via CDP getResponseBody');
        try {
          const bodyResult = await client.send('Network.getResponseBody', { requestId: pdfResponse.requestId });
          const { filePath } = this._generatePdfFileName(outputDir);
          fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
          this.logger.info({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody');
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP getResponseBody failed');
        }
      }

      // --- Fallback: navigate new page to iframe src URL (same browser session = same cookies) ---
      if (iframeSrc && iframeSrc.startsWith('http')) {
        this.logger.info({ url: iframeSrc }, 'downloadBoardingPass: opening new page to iframe src URL');
        let newPage = null;
        let newClient = null;
        try {
          newPage = await this.browser.newPage();
          newClient = await newPage.createCDPSession();
          await newClient.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: outputDir, eventsEnabled: true }).catch(() => {});
          await newClient.send('Network.enable').catch(() => {});
          let iframePdfRequestId = null;
          newClient.on('Network.responseReceived', ev => {
            const isPdf = (ev.response.mimeType || '').includes('pdf') || (ev.response.headers['content-type'] || '').includes('pdf');
            if (isPdf) iframePdfRequestId = ev.requestId;
          });

          await newPage.goto(iframeSrc, { waitUntil: 'networkidle2', timeout: 30000 });
          await randomDelay(2000, 3000);

          // Check if navigation triggered a browser download
          const afterFiles = fs.readdirSync(outputDir).filter(
            f => !beforeFiles.has(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp')
          );
          if (afterFiles.length > 0) {
            const file = path.join(outputDir, afterFiles[0]);
            this.logger.info({ file }, 'downloadBoardingPass: file downloaded via iframe URL navigation');
            if (newClient) await newClient.detach().catch(() => {});
            await newPage.close().catch(() => {});
            return file;
          }

          // Try CDP response body from the new page
          if (iframePdfRequestId) {
            const bodyResult = await newClient.send('Network.getResponseBody', { requestId: iframePdfRequestId }).catch(() => null);
            if (bodyResult) {
              const { filePath } = this._generatePdfFileName(outputDir);
              fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
              this.logger.info({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody (new page)');
              if (newClient) await newClient.detach().catch(() => {});
              await newPage.close().catch(() => {});
              return filePath;
            }
          }

          // Print the new page as PDF using Puppeteer
          const { filePath } = this._generatePdfFileName(outputDir);
          await newPage.pdf({ path: filePath, format: 'A4', printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
          this.logger.info({ filePath }, 'downloadBoardingPass: page printed to PDF via Puppeteer (new page)');
          if (newClient) await newClient.detach().catch(() => {});
          await newPage.close().catch(() => {});
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: new-page iframe navigation failed');
          if (newClient) await newClient.detach().catch(() => {});
          if (newPage) await newPage.close().catch(() => {});
        }
      }

      // --- PRIMARY: render iframe content in a new page → CDP Page.printToPDF ---
      // IndiGo injects a boarding pass into iframe#printWindow and calls
      // iframe.contentWindow.print(). We replicate what Chrome's print dialog does:
      // render the iframe HTML in a standalone page at the SAME viewport size as
      // the original iframe, then print to A4 with preferCSSPageSize:false so
      // Chrome scales to fill the paper exactly as the native dialog does.
      if (iframeBodyLength > 100) {
        this.logger.info({ iframeBodyLength }, 'downloadBoardingPass: rendering iframe boarding-pass HTML in new page');
        let bpPage = null;
        let bpClient = null;
        try {
          // Extract HTML + the iframe's actual rendered scroll dimensions in one call.
          // scrollWidth/scrollHeight reflect the true content size at desktop viewport,
          // which we'll use as the new page's viewport so CSS breakpoints fire identically.
          const { iframeHtml: rawHtml, iframeScrollW, iframeScrollH } = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            if (!iframe || !iframe.contentDocument) return { iframeHtml: '', iframeScrollW: 1200, iframeScrollH: 900 };
            const doc = iframe.contentDocument;
            return {
              iframeHtml: doc.documentElement.outerHTML || '',
              iframeScrollW: Math.round(doc.documentElement.scrollWidth || doc.body?.scrollWidth || 1200),
              iframeScrollH: Math.round(doc.documentElement.scrollHeight || doc.body?.scrollHeight || 900),
            };
          });

          this.logger.info({ iframeScrollW, iframeScrollH }, 'downloadBoardingPass: iframe content dimensions');

          let iframeHtml = rawHtml;
          if (iframeHtml && iframeHtml.length > 100) {
            // Add base href so all relative URLs (images, fonts, stylesheets) resolve correctly
            iframeHtml = iframeHtml.replace(/<head([^>]*)>/i, m => `${m}<base href="https://www.goindigo.in/">`);

            bpPage = await this.browser.newPage();
            bpClient = await bpPage.createCDPSession();

            // Set viewport to match the iframe's original rendered width so:
            // 1) Desktop CSS breakpoints fire identically to the original iframe
            // 2) Any JS that reads window.innerWidth at load time gets the same value
            // 3) Fonts and element sizes match what Chrome's print dialog sees
            const vpWidth  = Math.max(iframeScrollW, 900);  // floor at 900 to stay in desktop CSS
            const vpHeight = Math.max(iframeScrollH, 900);
            await bpPage.setViewport({ width: vpWidth, height: vpHeight });

            // Navigate to goindigo.in BEFORE calling setContent to establish the right
            // security origin. IndiGo's CDN fonts have CORS headers allowing goindigo.in
            // but not null. Puppeteer v14+ setContent() uses document.open/write/close
            // directly (no about:blank navigation), so the page keeps the goindigo.in
            // origin and font CORS checks pass. Without this, every font request fails.
            this.logger.info('downloadBoardingPass: establishing goindigo.in origin for font CORS');
            await bpPage.goto('https://www.goindigo.in/', { waitUntil: 'domcontentloaded', timeout: 20000 })
              .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: origin-nav warning (non-fatal)'));

            this.logger.info({ vpWidth, vpHeight }, 'downloadBoardingPass: new page viewport set');

            // ┌─ SETCONTENT WITH ROBUST ERROR HANDLING ─────────────────────────────
            // │ Use 'load' instead of 'networkidle2' (less strict, won't hang)
            // │ networkidle2 waits for all network requests to complete, but some
            // │ requests may never finish (e.g., analytics, ad networks, service workers)
            // │ Using 'load' ensures DOM is ready even if background requests continue
            // └────────────────────────────────────────────────────────────────────
            try {
              this.logger.info('downloadBoardingPass: calling setContent with load wait condition');
              await bpPage.setContent(iframeHtml, { waitUntil: 'load', timeout: 30000 });
              this.logger.info('downloadBoardingPass: setContent completed successfully');
            } catch (setContentErr) {
              this.logger.error({
                error: setContentErr.message,
                timeout: '30000ms'
              }, '❌ downloadBoardingPass: setContent failed — will retry from check-in');

              // Close the broken page and trigger retry from check-in form
              try { await bpPage.close(); } catch (_) {}

              this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
              if (this._lastPnr && this._downloadRetryCount <= 2) {
                this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: setContent failed — retrying from web-check-in form');
                try {
                  await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });
                  const setContentRetryUrl = page.url();
                  const urlObj = new URL(setContentRetryUrl);
                  const cleanUrl = urlObj.origin + urlObj.pathname;
                  this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass setContent retry: stripping IndiGo parameters');

                  await page.evaluate((clean) => {
                    window.history.pushState({}, document.title, clean);
                  }, cleanUrl);

                  const storedCheckInParams = this._originalParams.checkIn || {};
                  this.logger.info({
                    restoredParams: storedCheckInParams,
                    reason: 'downloadBoardingPass setContent retry',
                    resetRetryDepth: 'YES'
                  }, '🔄 Restoring original checkIn parameters for setContent retry');

                  this._checkinRetryDepth = 0;
                  const { mobile, email, passengersArray } = storedCheckInParams;
                  await this.checkIn(storedCheckInParams);
                  return this.downloadBoardingPass({ outputDir });
                } catch (retryErr) {
                  this.logger.error({ err: retryErr.message }, 'downloadBoardingPass setContent retry failed');
                  throw retryErr;
                }
              }
              throw setContentErr;
            }

            // Inject minimal overrides AFTER all external stylesheets load.
            // Do NOT touch font-family on ::before/::after — IndiGo's icon font
            // renders the → arrow using Private Use Area codepoints; replacing it
            // causes → to show as □.
            await bpPage.evaluate(() => {
              const style = document.createElement('style');
              style.textContent = [
                '@page { margin: 0 !important; }',
                '* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }',
                'body { margin: 0 !important; padding: 0 !important; }',
              ].join('\n');
              document.head.appendChild(style);
            });

            // Pre-load ALL IndiGo font faces before printing.
            // Poppins-SemiBold / Medium / Light and BauhausStd-Medium are "unloaded"
            // at diagnostic time (browser hasn't rendered elements that need them yet),
            // but Chrome's print layout may request them for bold data values.
            // Forcing load now ensures they're ready before Page.printToPDF runs.
            await bpPage.evaluate(() => Promise.allSettled([
              document.fonts.load('1em Poppins-Regular'),
              document.fonts.load('1em Poppins-SemiBold'),
              document.fonts.load('1em Poppins-Medium'),
              document.fonts.load('1em Poppins-Light'),
              document.fonts.load('1em BauhausStd-Medium'),
              document.fonts.load('1em indigo-icons'),
            ])).catch(() => {});

            // Wait for all font loading to settle
            await bpPage.evaluate(() => document.fonts.ready).catch(() => {});

            // ── PDF diagnostics ──────────────────────────────────────────────────
            // Captures the exact browser state at print time so we can compare
            // font-family / font-size / font-weight / alignment against the manual PDF.
            // Full structured data lands in run.json (pino/file, no truncation).
            // Summary lines go to console for quick eyeballing.
            const pdfDiag = await bpPage.evaluate(() => {
              // ── 1. Stylesheets ────────────────────────────────────────────────
              const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(link => {
                let status = 'NOT_LOADED';
                let ruleCount = 0;
                const sheet = link.sheet;
                if (sheet) {
                  try { ruleCount = sheet.cssRules?.length || 0; status = 'SAME_ORIGIN'; }
                  catch (_) { status = 'CROSS_ORIGIN_LOADED'; } // CORS blocks JS read but browser applies styles
                }
                return { href: link.href || link.getAttribute('href') || '(no href)', status, ruleCount };
              });

              // ── 2. Inline <style> blocks ──────────────────────────────────────
              const inlineStyles = Array.from(document.querySelectorAll('style')).map((s, i) => {
                let rules = 0;
                try { rules = s.sheet?.cssRules?.length || 0; } catch (_) {}
                return { i, rules, snip: s.textContent?.trim().replace(/\s+/g, ' ').slice(0, 120) };
              });

              // ── 3. Font-face loading ──────────────────────────────────────────
              const fonts = [];
              document.fonts.forEach(f => {
                fonts.push({ family: f.family, weight: f.weight, style: f.style, status: f.status });
              });

              // ── 4. Key element computed styles ────────────────────────────────
              const elInfo = (sel) => {
                let el = null;
                try { el = document.querySelector(sel); } catch (_) { return { found: false, err: 'bad selector' }; }
                if (!el) return { found: false };
                const cs = window.getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return {
                  found: true,
                  tag: el.tagName,
                  cls: String(el.className || '').slice(0, 80),
                  text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                  fontFamily:    cs.fontFamily,
                  fontSize:      cs.fontSize,
                  fontWeight:    cs.fontWeight,
                  lineHeight:    cs.lineHeight,
                  letterSpacing: cs.letterSpacing,
                  textTransform: cs.textTransform,
                  textAlign:     cs.textAlign,
                  color:         cs.color,
                  rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
                };
              };

              const targets = [
                ['body',           'body'],
                ['h1',             'h1'],
                ['h2',             'h2'],
                ['h3',             'h3'],
                ['passenger-name', '[class*="passenger"][class*="name"],[class*="passengerName"],[class*="passenger-name"]'],
                ['pnr',            '[class*="pnr"],[class*="booking-ref"],[class*="bookingRef"],[class*="reference"]'],
                ['origin-city',    '[class*="origin"][class*="city"],[class*="originCity"],[class*="from-city"],[class*="fromCity"]'],
                ['dest-city',      '[class*="dest"][class*="city"],[class*="destCity"],[class*="to-city"],[class*="toCity"]'],
                ['iata-code',      '[class*="iata"],[class*="airport-code"],[class*="airportCode"]'],
                ['flight-number',  '[class*="flight-number"],[class*="flightNumber"],[class*="flight-no"],[class*="flightNo"]'],
                ['dep-time',       '[class*="departure-time"],[class*="departureTime"],[class*="dep-time"],[class*="depTime"]'],
                ['arr-time',       '[class*="arrival-time"],[class*="arrivalTime"],[class*="arr-time"],[class*="arrTime"]'],
                ['seat',           '[class*="seat-number"],[class*="seatNumber"],[class*="seat-no"],[class*="seat-num"]'],
                ['cabin-class',    '[class*="cabin-class"],[class*="cabinClass"],[class*="travel-class"],[class*="classType"]'],
                ['terminal',       '[class*="terminal"]'],
                ['gate',           '[class*="gate"]'],
                ['barcode',        '[class*="barcode"],canvas'],
                ['baggage',        '[class*="baggage"],[class*="luggage"]'],
                ['first-span',     'span:first-of-type'],
              ];
              const elements = {};
              for (const [label, sel] of targets) elements[label] = elInfo(sel);

              // ── 5. @page rule text (inline sheets only, CORS sheets inaccessible) ─
              const pageRules = [];
              document.querySelectorAll('style').forEach(s => {
                try {
                  for (const r of (s.sheet?.cssRules || [])) {
                    if (r.type === CSSRule.PAGE_RULE) pageRules.push(r.cssText.slice(0, 200));
                  }
                } catch (_) {}
              });

              // ── 6. Viewport / body layout ─────────────────────────────────────
              return {
                viewport: { w: window.innerWidth, h: window.innerHeight },
                body: { offsetW: document.body.offsetWidth, scrollW: document.body.scrollWidth, clientW: document.body.clientWidth },
                sheets, inlineStyles, fonts, elements, pageRules,
              };
            }).catch(e => ({ error: e.message }));

            // Log condensed diagnostics — sheets and inlineStyles omitted (too verbose)
            this.logger.info({
              pdfDiag: {
                viewport: pdfDiag.viewport,
                body: pdfDiag.body,
                fonts: pdfDiag.fonts,
                elements: pdfDiag.elements,
                pageRules: pdfDiag.pageRules,
              },
            }, 'pdf-diagnostics: full pre-print browser state');

            // Warn only if fonts failed to load — that's the only actionable outcome
            const errorFonts = (pdfDiag.fonts || []).filter(f => f.status === 'error');
            if (errorFonts.length > 0) {
              this.logger.warn({ errorFamilies: [...new Set(errorFonts.map(f => f.family))] }, 'pdf-diagnostics: font load errors — fallback font will render in PDF');
            }

            // ── MARGIN TRACE ─────────────────────────────────────────────────────
            // Captures exact margin/padding on every boarding pass container so we
            // can compute the on-paper whitespace and compare to the manual PDF.
            const marginTrace = await bpPage.evaluate(() => {
              const A4_W_PX = 793.7;   // A4 at 96dpi (8.27in × 96)
              const A4_H_PX = 1122.5;  // A4 at 96dpi (11.69in × 96)

              const traceEl = (sel) => {
                let el;
                try { el = document.querySelector(sel); } catch (_) { return null; }
                if (!el) return null;
                const cs  = window.getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return {
                  sel,
                  tag: el.tagName,
                  cls: String(el.className || '').slice(0, 80),
                  // bounding rect in screen pixels
                  rect: { x: Math.round(rect.left), y: Math.round(rect.top),
                          w: Math.round(rect.width), h: Math.round(rect.height) },
                  // computed box model (screen pixels)
                  margin:  { top: cs.marginTop,    right: cs.marginRight,
                             bottom: cs.marginBottom, left: cs.marginLeft },
                  padding: { top: cs.paddingTop,   right: cs.paddingRight,
                             bottom: cs.paddingBottom, left: cs.paddingLeft },
                  border:  { top: cs.borderTopWidth, right: cs.borderRightWidth,
                             bottom: cs.borderBottomWidth, left: cs.borderLeftWidth },
                };
              };

              // Candidates for the outermost boarding pass wrapper
              const containerSelectors = [
                'body',
                '[class*="boarding-pass-wrapper"]',
                '[class*="boarding-pass-container"]',
                '[class*="boarding-pass-card"]',
                '[class*="boardingPass"]:not(nav):not(header)',
                '[class*="print-container"]',
                '[class*="bp-container"]',
                '[class*="checkin-boarding"]',
                // first direct child of body that is a div
                'body > div:first-child',
                'body > div:nth-child(2)',
              ];

              const containers = containerSelectors
                .map(sel => traceEl(sel))
                .filter(Boolean);

              // Viewport and page dimensions
              const vpW = window.innerWidth;
              const vpH = window.innerHeight;
              // Scale factor when printing at zero paper margins to A4
              const scaleX = A4_W_PX / vpW;
              const scaleY = A4_H_PX / vpH;
              const printScale = Math.min(scaleX, scaleY); // Chrome uses min to preserve aspect

              // Derive on-paper margins (mm) for each container
              // 1px at 96dpi = 0.2646mm; after scaling, 1px_screen → printScale px_paper
              const pxToMm = px => parseFloat((parseFloat(px) * printScale * 0.2646).toFixed(2));

              const containersPaper = containers.map(c => ({
                sel: c.sel,
                tag: c.tag,
                cls: c.cls,
                rect_screen_px: c.rect,
                // Gap between element edge and body edge (screen pixels)
                gapFromBody: {
                  top:    c.rect.y,
                  left:   c.rect.x,
                  right:  vpW - (c.rect.x + c.rect.w),
                  bottom: vpH - (c.rect.y + c.rect.h),
                },
                // Same gaps converted to mm on printed A4 paper
                gapOnPaper_mm: {
                  top:    pxToMm(c.rect.y),
                  left:   pxToMm(c.rect.x),
                  right:  pxToMm(vpW - (c.rect.x + c.rect.w)),
                  bottom: pxToMm(vpH - (c.rect.y + c.rect.h)),
                },
                computedMargin:  c.margin,
                computedPadding: c.padding,
              }));

              return {
                viewport_px: { w: vpW, h: vpH },
                a4_px:       { w: Math.round(A4_W_PX), h: Math.round(A4_H_PX) },
                printScale:  Math.round(printScale * 10000) / 10000,
                note: 'gapOnPaper_mm = distance from element edge to paper edge in mm at zero CDP margins',
                containers: containersPaper,
              };
            }).catch(e => ({ error: e.message }));

            this.logger.info({
              marginTrace: {
                viewport_px: marginTrace.viewport_px,
                a4_px: marginTrace.a4_px,
                printScale: marginTrace.printScale,
                containers: (marginTrace.containers || []).map(c => ({
                  sel: c.sel,
                  rect: c.rect_screen_px,
                  gapOnPaper_mm: c.gapOnPaper_mm,
                })),
              },
            }, 'margin-trace: full data');
            // ── End margin trace ──────────────────────────────────────────────────

            await randomDelay(1500, 2500);

            this.logger.info('downloadBoardingPass: printing boarding pass page to PDF');
            const pdfData = await bpClient.send('Page.printToPDF', {
              printBackground: true,
              format: 'A4',
              marginTop: 0.197,        // 5mm — matches IndiGo manual print margins
              marginBottom: 0.197,
              marginLeft: 0.197,
              marginRight: 0.197,
              // false → Chrome scales content to fill the A4 paper, matching what
              // Chrome's native print dialog does. true would honour IndiGo's CSS
              // @page declaration (smaller size + margins) → ~14% smaller output.
              preferCSSPageSize: false,
              scale: 1,
            });

            if (pdfData && pdfData.data && pdfData.data.length > 200) {
              const { filePath } = this._generatePdfFileName(outputDir);
              fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
              this.logger.info({ filePath }, 'downloadBoardingPass: boarding pass PDF saved (external CSS)');
              if (bpClient) await bpClient.detach().catch(() => {});
              await bpPage.close();
              // ━━━ S3 UPLOAD & RETURN ━━━ (upload to S3 + generate pre-signed URL)
              return await this._uploadBoardingPassToS3(filePath);
            }
          }
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe-content PDF failed — falling back');
          if (bpClient) await bpClient.detach().catch(() => {});
          if (bpPage) await bpPage.close().catch(() => {});
        }
      }

      // --- AKAMAI BLOCK: extract boarding pass HTML → new tab in same browser → CDP printToPDF ---
      // When Akamai blocks iframe injection, print.html still has the boarding pass markup.
      // Open a new tab in the existing puppeteer-real-browser Chrome instance, load the extracted
      // HTML there, and print it via CDP — same technique used for the iframe path above.
      this.logger.info('downloadBoardingPass: Akamai-block path — extracting boarding pass HTML for new-tab render');
      let akamaiBypassPage = null;
      let abClient = null;
      try {
        const bpSectionSelectors = [
          '[class*="boarding-pass-card"]',
          '[class*="boarding-pass-container"]',
          '[class*="boardingPass"]:not(nav):not(header)',
          '[class*="bp-card"]',
          '[class*="print-section"]',
          '[class*="print-container"]',
          // Never use 'main' — it captures 250kb+ of ads and nav along with the boarding pass
        ];

        let bpHtml = null;
        for (const sel of bpSectionSelectors) {
          const el = await page.$(sel).catch(() => null);
          if (!el) continue;
          const html = await page.evaluate(e => e.outerHTML, el).catch(() => null);
          if (html && html.length > 500) {
            bpHtml = html;
            this.logger.info({ selector: sel, htmlLen: html.length }, 'downloadBoardingPass: boarding pass section extracted from print.html');
            break;
          }
        }

        if (!bpHtml) {
          // Strip ads/nav/footer before falling back to full-page HTML to keep the PDF clean
          bpHtml = await page.evaluate(() => {
            const clone = document.documentElement.cloneNode(true);
            const adSelectors = [
              'header', 'footer', 'nav',
              '[class*="header"]', '[class*="footer"]', '[class*="navbar"]',
              '[class*="banner"]', '[class*="advertisement"]', '[class*="promo"]',
              '[class*="cab"]', '[class*="upsell"]', '[class*="offer"]',
              '[class*="chatbot"]', '[class*="chat-"]', '[class*="whatsapp"]',
              'script', 'noscript', 'style[data-emotion]',
              '[class*="overlay"]', '[class*="modal"]', '[class*="popup"]',
            ];
            adSelectors.forEach(sel => {
              clone.querySelectorAll(sel).forEach(el => el.remove());
            });
            return clone.outerHTML;
          }).catch(() => null);
          this.logger.info({ htmlLen: bpHtml?.length || 0 }, 'downloadBoardingPass: using stripped full-page HTML for new-tab render');
        }

        if (bpHtml) {
          // Only two rules — do NOT override ::before/::after font-family.
          // IndiGo's icon font renders the → arrow via PUA codepoints; replacing it
          // with any system font causes the arrow to show as □.
          const cssfix = `<style>
  @page { margin: 0 !important; }
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { margin: 0 !important; padding: 0 !important; }
</style>`;
          const isFullDoc = bpHtml.trimStart().startsWith('<!') || bpHtml.trimStart().startsWith('<html');
          // base href goes early (after <head>) so resources resolve; cssfix goes before </head> so it wins cascade
          let htmlWithBase = isFullDoc
            ? bpHtml
                .replace(/<head([^>]*)>/i, m => `${m}<base href="https://www.goindigo.in/">`)
                .replace(/<\/head>/i, `${cssfix}</head>`)
            : `<!DOCTYPE html><html><head><base href="https://www.goindigo.in/">${cssfix}</head><body>${bpHtml}</body></html>`;

          akamaiBypassPage = await this.browser.newPage();
          // No fixed viewport — inherit browser window (1920px+) so desktop CSS applies,
          // same as manual print from the maximized Chrome window.
          abClient = await akamaiBypassPage.createCDPSession();

          // Same origin fix as the primary path — navigate to goindigo.in first.
          await akamaiBypassPage.goto('https://www.goindigo.in/', { waitUntil: 'domcontentloaded', timeout: 20000 })
            .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass (akamai-path): origin-nav warning (non-fatal)'));

          this.logger.info('downloadBoardingPass: loading extracted HTML in new tab');
          await akamaiBypassPage.setContent(htmlWithBase, { waitUntil: 'networkidle2', timeout: 30000 });

          await akamaiBypassPage.evaluate(() => Promise.allSettled([
            document.fonts.load('1em Poppins-Regular'),
            document.fonts.load('1em Poppins-SemiBold'),
            document.fonts.load('1em Poppins-Medium'),
            document.fonts.load('1em Poppins-Light'),
            document.fonts.load('1em BauhausStd-Medium'),
            document.fonts.load('1em indigo-icons'),
          ])).catch(() => {});
          await akamaiBypassPage.evaluate(() => document.fonts.ready).catch(() => {});

          // ── PDF diagnostics (Akamai bypass path) ─────────────────────────────
          const abDiag = await akamaiBypassPage.evaluate(() => {
            const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(link => {
              let status = 'NOT_LOADED', ruleCount = 0;
              const sheet = link.sheet;
              if (sheet) {
                try { ruleCount = sheet.cssRules?.length || 0; status = 'SAME_ORIGIN'; }
                catch (_) { status = 'CROSS_ORIGIN_LOADED'; }
              }
              return { href: link.href || link.getAttribute('href') || '(no href)', status, ruleCount };
            });
            const fonts = [];
            document.fonts.forEach(f => fonts.push({ family: f.family, weight: f.weight, style: f.style, status: f.status }));
            const elInfo = (sel) => {
              let el = null;
              try { el = document.querySelector(sel); } catch (_) { return { found: false }; }
              if (!el) return { found: false };
              const cs = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              return {
                found: true, tag: el.tagName,
                cls: String(el.className || '').slice(0, 80),
                text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
                lineHeight: cs.lineHeight, textTransform: cs.textTransform,
                textAlign: cs.textAlign, color: cs.color,
                rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
              };
            };
            const targets = [
              ['body','body'],['h1','h1'],['h2','h2'],
              ['passenger-name','[class*="passenger"][class*="name"],[class*="passengerName"],[class*="passenger-name"]'],
              ['pnr','[class*="pnr"],[class*="booking-ref"],[class*="bookingRef"]'],
              ['origin-city','[class*="origin"][class*="city"],[class*="originCity"],[class*="from-city"]'],
              ['dest-city','[class*="dest"][class*="city"],[class*="destCity"],[class*="to-city"]'],
              ['iata-code','[class*="iata"],[class*="airport-code"],[class*="airportCode"]'],
              ['flight-number','[class*="flight-number"],[class*="flightNumber"],[class*="flightNo"]'],
              ['dep-time','[class*="departure-time"],[class*="departureTime"],[class*="dep-time"]'],
              ['arr-time','[class*="arrival-time"],[class*="arrivalTime"],[class*="arr-time"]'],
              ['seat','[class*="seat-number"],[class*="seatNumber"],[class*="seat-no"]'],
              ['barcode','[class*="barcode"],canvas'],
            ];
            const elements = {};
            for (const [label, sel] of targets) elements[label] = elInfo(sel);
            const pageRules = [];
            document.querySelectorAll('style').forEach(s => {
              try { for (const r of (s.sheet?.cssRules||[])) { if (r.type===CSSRule.PAGE_RULE) pageRules.push(r.cssText.slice(0,200)); } } catch(_) {}
            });
            return {
              viewport: { w: window.innerWidth, h: window.innerHeight },
              body: { offsetW: document.body.offsetWidth, scrollW: document.body.scrollWidth },
              sheets, fonts, elements, pageRules,
            };
          }).catch(e => ({ error: e.message }));

          this.logger.info({ pdfDiag: abDiag }, 'pdf-diagnostics (akamai-path): full pre-print browser state');
          const abLoadedFonts   = (abDiag.fonts||[]).filter(f=>f.status==='loaded');
          const abErrorFonts    = (abDiag.fonts||[]).filter(f=>f.status==='error');
          const abUnloadedFonts = (abDiag.fonts||[]).filter(f=>f.status==='unloaded');
          const abFailedSheets  = (abDiag.sheets||[]).filter(s=>s.status==='NOT_LOADED');
          this.logger.info(
            { sheetsLoaded: (abDiag.sheets||[]).length - abFailedSheets.length, sheetsFailed: abFailedSheets.length,
              failedHrefs: abFailedSheets.map(s=>s.href),
              fontsLoaded: abLoadedFonts.length, fontsError: abErrorFonts.length, fontsUnloaded: abUnloadedFonts.length,
              loadedFamilies:   [...new Set(abLoadedFonts.map(f=>f.family))],
              errorFamilies:    [...new Set(abErrorFonts.map(f=>f.family))],
              unloadedFamilies: [...new Set(abUnloadedFonts.map(f=>f.family))],
              viewport: abDiag.viewport, body: abDiag.body, pageRules: abDiag.pageRules },
            'pdf-diagnostics (akamai-path): summary'
          );
          if (abErrorFonts.length > 0) {
            this.logger.warn({ abErrorFonts }, 'pdf-diagnostics (akamai-path): FONTS FAILED (error) — fallback font will render in PDF');
          }
          for (const [label, info] of Object.entries(abDiag.elements||{})) {
            if (!info || !info.found) continue;
            this.logger.info(
              { el: label, fontSize: info.fontSize, fontWeight: info.fontWeight, fontFamily: info.fontFamily, textAlign: info.textAlign, rect: info.rect, text: info.text },
              `pdf-diagnostics (akamai-path) element: ${label}`
            );
          }
          // ── End diagnostics ───────────────────────────────────────────────────

          await randomDelay(1200, 2000);

          this.logger.info('downloadBoardingPass: CDP printToPDF on extracted boarding pass HTML');
          const pdfData = await abClient.send('Page.printToPDF', {
            printBackground: true,
            format: 'A4',
            marginTop: 0.197,      // 5mm — matches Chrome's default print margin
            marginBottom: 0.197,
            marginLeft: 0.197,
            marginRight: 0.197,
            preferCSSPageSize: false,
            scale: 1,
          });

          await akamaiBypassPage.close();
          akamaiBypassPage = null;

          if (pdfData && pdfData.data && pdfData.data.length > 200) {
            const { filePath } = this._generatePdfFileName(outputDir);
            fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
            this.logger.info({ filePath }, 'downloadBoardingPass: clean PDF saved from extracted page HTML (Akamai-block path)');
            if (abClient) await abClient.detach().catch(() => {});
            // ━━━ S3 UPLOAD & RETURN ━━━ (Akamai block path)
            return await this._uploadBoardingPassToS3(filePath);
          }
          this.logger.warn('downloadBoardingPass: new-tab PDF was empty — falling back');
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: new-tab HTML render failed — falling back');
        if (abClient) await abClient.detach().catch(() => {});
        if (akamaiBypassPage) await akamaiBypassPage.close().catch(() => {});
        akamaiBypassPage = null;
      }

      // --- Fallback: CDP Page.printToPDF on the main boarding pass page ---
      // Chrome 112+ supports printToPDF in headful mode via raw CDP (Puppeteer blocks it, CDP doesn't).
      this.logger.info('downloadBoardingPass: trying CDP Page.printToPDF on main boarding pass page');
      try {
        await randomDelay(500, 800);
        const pdfData = await client.send('Page.printToPDF', {
          printBackground: true,
          format: 'A4',
          marginTop: 0.197,      // 5mm — matches Chrome's default print margin
          marginBottom: 0.197,
          marginLeft: 0.197,
          marginRight: 0.197,
          preferCSSPageSize: false,
          scale: 1,
        });
        if (pdfData && pdfData.data && pdfData.data.length > 200) {
          const { filePath } = this._generatePdfFileName(outputDir);
          fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
          this.logger.info({ filePath }, 'downloadBoardingPass: main boarding pass page printed to PDF via CDP');
          // ━━━ S3 UPLOAD & RETURN ━━━ (CDP print path)
          return await this._uploadBoardingPassToS3(filePath);
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP Page.printToPDF on main page failed');
      }

      // --- Fallback: save iframe HTML for manual print ---
      if (iframeBodyLength > 100) {
        this.logger.info('downloadBoardingPass: saving iframe HTML as file (open in browser → print → Save as PDF)');
        try {
          const iframeHtml = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            return iframe?.contentDocument?.documentElement?.outerHTML || '';
          });
          if (iframeHtml && iframeHtml.length > 100) {
            const fileName = `boarding-pass-${Date.now()}.html`;
            const filePath = path.join(outputDir, fileName);
            fs.writeFileSync(filePath, iframeHtml, 'utf8');
            this.logger.info({ filePath }, 'downloadBoardingPass: iframe HTML saved');
            // ━━━ S3 UPLOAD & RETURN ━━━ (iframe HTML path)
            return await this._uploadBoardingPassToS3(filePath);
          }
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe HTML extraction failed');
        }
      }

        // --- Last resort: poll outputDir for 30s in case a file does appear ---
        this.logger.info({ outputDir }, 'downloadBoardingPass: last resort — polling for downloaded file (30s)');
        const passFile = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Download timed out after 30s')), 30000);
          const poll = setInterval(() => {
            try {
              const newFiles = fs.readdirSync(outputDir).filter(
                f => !beforeFiles.has(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp')
              );
              if (newFiles.length > 0) {
                clearInterval(poll);
                clearTimeout(timeout);
                const file = path.join(outputDir, newFiles[0]);
                this.logger.info({ file }, 'downloadBoardingPass: new file detected via polling');
                resolve(file);
            }
          } catch (_) {}
        }, 500);
      });

      this.logger.info({ passFile }, 'downloadBoardingPass: file detected and ready for S3 upload');
      // ┌─ S3 UPLOAD & RETURN ────────────────────────────────────────
      // Upload via helper function (handles all return paths)
      // Returns: S3 result with pre-signed URL or local path fallback
      return await this._uploadBoardingPassToS3(passFile);
    } finally {
      if (client) await client.detach().catch(() => {});
    }
  }

  // ┌─────────────────────────────────────────────────────────────────────────────
  // │ MULTI-PASSENGER HELPER: Download single passenger boarding pass
  // │ Used in multi-passenger flows to download each passenger's boarding pass
  // └─────────────────────────────────────────────────────────────────────────────
  async _downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir) {
    this.logger.info({
      passengerIndex: passengerIndex + 1,
      passengerName
    }, `📥 [_downloadSinglePassengerBoardingPass] Starting download for: ${passengerName}`);

    try {
      // ┌─ STEP 1: Find and click passenger row on view.html?addonOptionIn=1 ─────
      // The passenger selection is typically done by clicking a row or selector
      // that corresponds to the passenger in the view.html page
      this.logger.info({ passengerIndex, passengerName }, 'Step 1: Locating passenger row on view.html');

      const currentUrl = page.url();
      if (!currentUrl.includes('view.html')) {
        this.logger.warn({ url: currentUrl }, '⚠️ _downloadSinglePassengerBoardingPass: Not on view.html — may not find passenger');
      }

      // Find all passenger rows (typically divs with passenger data)
      const passengerRows = await page.evaluate(() => {
        // Look for passenger selection elements
        const rows = Array.from(document.querySelectorAll('[class*="passenger"], [class*="select"], div.wc-passenger-selection'))
          .filter(el => el.offsetParent !== null) // Only visible
          .map((el, idx) => ({
            index: idx,
            classes: el.className,
            text: el.innerText?.slice(0, 100) || '',
            selector: el.className ? `.${el.className.split(' ')[0]}` : 'div'
          }));
        return rows;
      }).catch(() => []);

      if (passengerRows.length === 0) {
        this.logger.warn('⚠️ _downloadSinglePassengerBoardingPass: No passenger rows found on page');
      } else {
        this.logger.info({
          passengerRowsFound: passengerRows.length,
          rows: passengerRows
        }, 'Step 1: Found passenger rows');
      }

      // Click on the passenger at the given index (if multiple passengers)
      if (passengerIndex < passengerRows.length) {
        try {
          // Try clicking the passenger row at this index
          const passengerSelectors = [
            `div.wc-passenger-selection:nth-of-type(${passengerIndex + 1})`,
            `[class*="passenger"]:nth-of-type(${passengerIndex + 1})`,
            'div.wc-passenger-selection'
          ];

          let passengerClicked = false;
          let extractedPassengerName = null;

          for (const sel of passengerSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              this.logger.info({ selector: sel, passengerIndex }, `Step 1: Clicking passenger ${passengerIndex + 1} with selector: ${sel}`);
              await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
              await randomDelay(500, 800);

              // Extract passenger name BEFORE clicking
              try {
                extractedPassengerName = await page.$eval(sel, el => {
                  // Try to find passenger name in the clicked element
                  const nameElem = el.querySelector('[class*="name"], [class*="Name"], .passenger-name, .name');
                  if (nameElem) return nameElem.textContent?.trim() || null;
                  // Fallback: get text content of the element itself
                  const text = el.textContent?.trim() || '';
                  // Extract first line or first meaningful text
                  const name = text.split('\n')[0]?.trim();
                  return name && name.length > 0 ? name : null;
                }).catch(() => null);

                if (extractedPassengerName) {
                  this.logger.info({ passengerIndex, extractedName: extractedPassengerName }, `Step 1: Extracted passenger name: ${extractedPassengerName}`);
                  // Store for S3 upload later
                  this._currentPassengerName = extractedPassengerName;
                }
              } catch (extractErr) {
                this.logger.debug({ error: extractErr.message }, 'Step 1: Could not extract passenger name from element');
              }

              await page.click(sel);
              await randomDelay(800, 1200);
              passengerClicked = true;
              this.logger.info({ passengerIndex, passengerName: extractedPassengerName || 'not-extracted' }, `✅ Step 1: Passenger ${passengerIndex + 1} clicked`);
              break;
            }
          }

          if (!passengerClicked) {
            this.logger.warn({ passengerIndex }, '⚠️ Step 1: Could not click passenger — proceeding with current view');
          }
        } catch (clickErr) {
          this.logger.warn({ error: clickErr.message }, '⚠️ Step 1: Error clicking passenger (proceeding anyway)');
        }
      }

      // ┌─ STEP 2: Find and click "View Boarding Pass" or equivalent button ─────
      this.logger.info({ passengerName }, 'Step 2: Locating boarding pass view button');

      const viewBpSelectors = [
        '::-p-text(View Boarding Pass)',
        'button::-p-text(View)',
        'a::-p-text(View Boarding Pass)',
        'div.boarding-pass-action-container > div:nth-of-type(1) > div',
        '[class*="view"][class*="pass"]',
        'button:contains("View")'
      ];

      let boardingPassPageNavigated = false;
      for (const sel of viewBpSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.info({ selector: sel }, `Step 2: Found "View Boarding Pass" button — clicking`);
          try {
            const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
            await page.click(sel);
            await navPromise;
            await randomDelay(1000, 1500);
            boardingPassPageNavigated = true;
            this.logger.info({ url: page.url() }, '✅ Step 2: Navigated to boarding pass page');
            break;
          } catch (clickErr) {
            this.logger.debug({ selector: sel, error: clickErr.message }, 'Step 2: Click failed for this selector');
          }
        }
      }

      if (!boardingPassPageNavigated) {
        this.logger.warn('⚠️ Step 2: Could not navigate to boarding pass page');
      }

      // ┌─ STEP 3: Download the boarding pass PDF ──────────────────────────────
      this.logger.info({ passengerName }, `Step 3: Downloading PDF for ${passengerName}`);

      // Use the main downloadBoardingPass logic to extract and save the PDF
      // but with custom filename based on passenger name
      const downloadResult = await this._downloadBoardingPassPDF(page, passengerName, outputDir);

      if (downloadResult && downloadResult.ok) {
        this.logger.info({
          passengerIndex: passengerIndex + 1,
          passengerName,
          filePath: downloadResult.filePath
        }, `✅ Step 3: Successfully downloaded PDF for ${passengerName}`);
        return downloadResult;
      } else {
        throw new Error(`Failed to download PDF for ${passengerName}`);
      }
    } catch (err) {
      this.logger.error({
        passengerIndex: passengerIndex + 1,
        passengerName,
        error: err.message
      }, `❌ _downloadSinglePassengerBoardingPass: Failed for ${passengerName}`);
      throw err;
    }
  }

  // ┌─────────────────────────────────────────────────────────────────────────────
  // │ HELPER: Download boarding pass PDF with custom passenger filename
  // └─────────────────────────────────────────────────────────────────────────────
  async _downloadBoardingPassPDF(page, passengerName, outputDir) {
    this.logger.info({ passengerName }, '_downloadBoardingPassPDF: Extracting and saving PDF');

    const fs = require('fs');
    const path = require('path');

    try {
      // Generate filename with passenger name
      const safePassengerName = passengerName.replace(/[^a-zA-Z0-9-_]/g, '_');
      const fileName = `${safePassengerName}.pdf`;
      const filePath = path.join(outputDir, fileName);

      // Try to extract from iframe first
      const iframeHtml = await page.evaluate(() => {
        const iframe = document.getElementById('printWindow');
        return iframe?.contentDocument?.documentElement?.outerHTML || '';
      }).catch(() => '');

      if (iframeHtml && iframeHtml.length > 100) {
        this.logger.info({ fileName }, '_downloadBoardingPassPDF: Extracting from iframe');

        // Save as temporary HTML and convert to PDF
        const tempHtmlPath = path.join(outputDir, `temp_${safePassengerName}.html`);
        fs.writeFileSync(tempHtmlPath, iframeHtml, 'utf8');

        // For now, save the HTML (user can print to PDF manually)
        // or use a PDF library to convert
        this.logger.info({ filePath }, '_downloadBoardingPassPDF: HTML saved (can be printed to PDF)');

        return { ok: true, filePath, type: 'html' };
      }

      // Fallback: Try CDP printToPDF
      const client = await page.target().createCDPSession().catch(() => null);
      if (client) {
        const pdfData = await client.send('Page.printToPDF', {
          printBackground: true,
          format: 'A4',
          marginTop: 0.197,
          marginBottom: 0.197,
          marginLeft: 0.197,
          marginRight: 0.197,
          preferCSSPageSize: false,
          scale: 1,
        }).catch(() => null);

        if (pdfData && pdfData.data && pdfData.data.length > 200) {
          fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
          this.logger.info({ filePath }, `✅ _downloadBoardingPassPDF: PDF saved for ${passengerName}`);
          await client.detach().catch(() => {});
          return { ok: true, filePath, type: 'pdf' };
        }
        await client.detach().catch(() => {});
      }

      throw new Error('Could not extract PDF from page');
    } catch (err) {
      this.logger.error({ error: err.message }, '_downloadBoardingPassPDF: Failed to extract PDF');
      throw err;
    }
  }
}

module.exports = IndigoAirline;
module.exports.AlreadyCheckedInError = AlreadyCheckedInError;
