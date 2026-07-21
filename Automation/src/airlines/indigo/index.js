const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');
const AlreadyCheckedInError = require('./errors');
const { INDIGO_PNR_ERROR_RE } = require('./constants/error-patterns');

// ═════════════════════════════════════════════════════════════════════════════
// INDIGO AIRLINE — COMPREHENSIVE CASE HANDLING MATRIX
// ═════════════════════════════════════════════════════════════════════════════
//
// WORKFLOW: openSite() → findBooking() → checkIn() → downloadBoardingPass()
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

    // Bind extracted methods (Step 2: Leaf methods)
    this._realViewport = require('./browser-setup/viewport').bind(this);
    this.humanWarmup = require('./browser-setup/human-warmup').bind(this);
    this._capturePageSnapshot = require('./page-utils/snapshots').bind(this);
    this._generatePdfFileName = require('./pdf-generation/file-naming').bind(this);

    // Bind extracted methods (Step 3: Page utilities)
    this._captureFormErrors = require('./page-utils/form-errors').bind(this);
    this._captureAvailableButtons = require('./page-utils/button-detection').bind(this);
    this._setupAdBlocking = require('./browser-setup/ad-blocking').bind(this);

    // Bind extracted methods (Step 4-5: Interaction methods)
    this._humanType = require('./interactions/typing-interactions').bind(this);
    const clickInteractions = require('./interactions/click-interactions');
    this._humanClick = clickInteractions._humanClick.bind(this);
    this.clickFirst = clickInteractions.clickFirst.bind(this);
    this.tryClick = clickInteractions.tryClick.bind(this);
    this.findAndType = require('./interactions/form-interactions').bind(this);
    this._moveToElement = require('./interactions/navigation').bind(this);
    const journeyInteractions = require('./interactions/journey-switching');
    this._clickReturnJourney = journeyInteractions._clickReturnJourney.bind(this);
    this._switchToOtherSegment = journeyInteractions._switchToOtherSegment.bind(this);

    // Bind extracted methods (Step 6-8: Strategy methods)
    this._detectErrorPopup = require('./strategies/error-detection').bind(this);
    this._dismissAddonModals = require('./strategies/modal-handling').bind(this);
    this._detectSegmentState = require('./strategies/segment-detection').bind(this);

    // Bind extracted methods (Step 9: Page utils & strategies - buttons/popups)
    this._clickViewBoardingPass = require('./page-utils/boarding-pass-button').bind(this);
    this._dismissErrorPopupInCheckIn = require('./strategies/error-popup-dismissal').bind(this);

    // Bind extracted methods (Step 10-13: Main workflow methods)
    this.findBooking = require('./steps/step-1-find-booking').bind(this);
    this.checkIn = require('./steps/step-2-check-in-routing').bind(this);
    this._handleCheckInFlow = require('./steps/step-3-form-filling').bind(this);
    const downloadMethods = require('./steps/step-4-download');
    this.downloadBoardingPass = downloadMethods.downloadBoardingPass.bind(this);
    this._downloadSinglePassengerBoardingPass = downloadMethods._downloadSinglePassengerBoardingPass.bind(this);
    this._downloadBoardingPassPDF = downloadMethods._downloadBoardingPassPDF.bind(this);
    this._uploadBoardingPassToS3 = downloadMethods._uploadBoardingPassToS3.bind(this);
  }

  async close() {
    this.logger.debug('VISUAL DEBUG: WORKFLOW_COMPLETE');
    if (String(process.env.KEEP_BROWSER_OPEN).toLowerCase() === 'true') {
      this.logger.debug('VISUAL DEBUG: Keeping browser open indefinitely for visual inspection...');
      await new Promise(() => {}); // Block forever
    }

    if (this.browser) {
      this.logger.debug('close: shutting down browser');
      await this.browser.close().catch(() => {});
    }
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

    // ┌─ NO User-Agent override ────────────────────────────────────────────────
      // A previous setUserAgent() call here pinned the UA + client hints to
      // Chrome/126.0.6478.127 (June 2024). On this Chrome/149 install that CDP
      // override (Network.setUserAgentOverride) replaced the genuine UA string,
      // sec-ch-ua AND fullVersionList all at once — so every request to
      // api-prod-checkin-skyplus6e.goindigo.in carried a 2-year-old fingerprint
      // that Akamai Bot Manager blocked (getjourneys → CORS/ERR_FAILED).
      // Removing it lets Chrome 149 present its native, internally consistent
      // UA, sec-ch-ua, TLS ciphers, Canvas and WebGL — indistinguishable from a
      // real user. Do NOT re-add a hardcoded UA: it must always match the binary.
      const realUserAgent = await this.page.browser().userAgent().catch(() => 'unknown');
      if (/headless/i.test(realUserAgent)) {
        // Chrome is running headless — its UA contains "HeadlessChrome", which Akamai blocks.
        // Root cause is almost always process.env.HEADLESS being set to a truthy string
        // (e.g. "false"), which chrome-launcher treats as truthy and adds --headless.
        this.logger.error({ realUserAgent, envHeadless: process.env.HEADLESS },
          'openSite: ⚠️ UA contains "HeadlessChrome" — Akamai WILL block. Ensure HEADLESS is unset in .env');
      } else {
        this.logger.debug({ realUserAgent }, 'openSite: using native browser User-Agent (no override)');
      }
      // └────────────────────────────────────────────────────────────────────────

      // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
      this.logger.debug('VISUAL DEBUG: OPEN_SITE');
      // └────────────────────────────────────────────────────────────────────────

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

      // ┌─ AKAMAI DIAGNOSTICS: Fingerprint & Cookies ────────────────────────────
      // Disabled: User-Agent and Fingerprint diagnostics removed to reduce log volume.
      // └────────────────────────────────────────────────────────────────────────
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



  // Detect and capture error popup messages (session expired, something went wrong, invalid credentials, etc)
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

  // Dismiss add-on / upsell modals IndiGo shows after clicking View Boarding Pass.
  // Only clicks explicit rejection buttons — never Continue / Add / Buy.
  // FUTURE-PROOF: Uses broad selectors + fallback generic modal blocker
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
}

module.exports = IndigoAirline;
module.exports.AlreadyCheckedInError = AlreadyCheckedInError;
