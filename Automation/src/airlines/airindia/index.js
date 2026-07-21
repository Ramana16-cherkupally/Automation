// ═══════════════════════════════════════════════════════════════════════════
// AIR INDIA AIRLINE — module shell
// ═══════════════════════════════════════════════════════════════════════════
// Workflow (driven by the orchestrator): openSite → findBooking → checkIn →
// downloadBoardingPass.
//
// Air India is behind Akamai Bot Manager (same as IndiGo) → useRealBrowser.
// Unlike IndiGo's single-SPA model, the Submit click does a FULL navigation from
// web-checkin.html → web-checkin.checkin.html (an Angular app). The frame-detach
// crash that the old single-file version hit is fixed in step-1 (URL-change
// polling instead of networkidle2). See ./steps and ./constants for details.
//
// This file is a THIN shell: it binds the extracted methods, then implements
// openSite() and close(). All real logic lives in the sub-modules so each file
// stays small and single-purpose. Nothing here touches the IndiGo module.

const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');
const { AlreadyCheckedInError } = require('./errors');
const { CHECKIN_FORM_URL, ORIGIN } = require('./constants/urls');
const { form } = require('./constants/selectors');

class AirIndiaAirline extends BaseAirline {
  static get useRealBrowser() {
    return true;
  }

  get name() {
    return 'airindia';
  }

  constructor(opts) {
    super(opts);

    // ── browser-setup ─────────────────────────────────────────────────────
    const permissions = require('./browser-setup/permissions');
    this._suppressPermsViaContext = permissions.suppressViaContext.bind(this);
    this._suppressPermsViaCDP = permissions.suppressViaCDP.bind(this);
    this._setupAdBlocking = require('./browser-setup/ad-blocking').bind(this);
    const banners = require('./browser-setup/banners');
    this._dismissCookieBanner = banners.dismissCookieBanner.bind(this);
    this._dismissInfoBanner = banners.dismissInfoBanner.bind(this);
    this.humanWarmup = require('./browser-setup/human-warmup').bind(this);

    // ── page-utils ────────────────────────────────────────────────────────
    this._tracePageUI = require('./page-utils/ui-tracer').bind(this);
    this._traceFullPage = require('./page-utils/full-page-tracer').bind(this);

    // ── interactions ──────────────────────────────────────────────────────
    const formI = require('./interactions/form-interactions');
    this.findAndType = formI.findAndType.bind(this);
    this.clickFirst = formI.clickFirst.bind(this);
    this.tryClick = formI.tryClick.bind(this);
    this._moveToElement = require('./interactions/navigation').moveToElement;

    // ── strategies ────────────────────────────────────────────────────────
    this._detectCheckinState = require('./strategies/checkin-state').bind(this);
    this._dismissModals = require('./strategies/modal-handling').bind(this);

    // ── pdf-generation ────────────────────────────────────────────────────
    this._generatePdfFileName = require('./pdf-generation/file-naming').bind(this);
    this._uploadBoardingPassToS3 = require('./pdf-generation/s3-upload').bind(this);

    // ── steps ─────────────────────────────────────────────────────────────
    const step1 = require('./steps/step-1-find-booking');
    this.findBooking = step1.findBooking.bind(this);
    this._waitForCheckinAppRender = step1._waitForCheckinAppRender.bind(this);
    this.checkIn = require('./steps/step-2-check-in').bind(this);
    const step3 = require('./steps/step-3-checkin-steps');
    this._handleCheckInSteps = step3.handleCheckInSteps.bind(this);
    this._selectSeat = step3._selectSeat.bind(this);
    const step4 = require('./steps/step-4-download');
    this.downloadBoardingPass = step4.downloadBoardingPass.bind(this);

    // ── Browser-health watch ──────────────────────────────────────────────
    // Akamai + puppeteer-real-browser intermittently crash Chrome at the submit
    // step (CDP connection lost). Flag it so steps can request a fresh-browser
    // retry instead of fruitlessly reloading a dead page. (Independent of the
    // orchestrator's own disconnect listener.)
    this._browserDead = false;
    if (this.browser && typeof this.browser.on === 'function') {
      this.browser.on('disconnected', () => { this._browserDead = true; });
    }
  }

  // ─── SETUP ────────────────────────────────────────────────────────────────
  // STEP 1 OF 4 — OPEN SITE, IN PLAIN ENGLISH:
  //   1. Open a new Chrome tab and go to Air India's web check-in form page.
  //   2. Wait for the page to finish loading and the PNR input box to appear
  //      (this is a JS-rendered Angular form, so it isn't there instantly).
  //   3. Close any cookie-consent / advisory pop-up banners that cover the form.
  //   4. Do a short "human warmup" — move the mouse and scroll a little, so
  //      Air India's bot-detection (Akamai) sees behaviour that looks human
  //      before we ever touch the form fields.
  //   5. Done — the form is now visible and ready for PNR/Last Name entry,
  //      which happens next in STEP 2 (findBooking).
  // Every log line below is tagged [STEP 1/4] and includes the current page
  // URL, so reading the console tells you exactly which of these 5 things
  // is happening at any moment.
  async openSite() {
    this.page = this.page || await this.browser.newPage();

    // Suppress native Chrome permission prompts (notifications/geolocation)
    // before AND after navigation.
    await this._suppressPermsViaContext();
    await this._suppressPermsViaCDP('pre-load');

    await this._setupAdBlocking(this.page);

    // Navigate DIRECTLY to the check-in form. We use domcontentloaded — the form
    // renders via JS after the DOM is ready, and the page never reaches
    // networkidle2 (continuous analytics/ad beacons).
    this.logger.info({ url: CHECKIN_FORM_URL }, '[STEP 1/4] openSite: opening Air India web check-in form');
    await this.page.goto(CHECKIN_FORM_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    this.logger.info({ url: this.page.url() }, '[STEP 1/4] openSite: page loaded — waiting for PNR input to appear');

    await this._suppressPermsViaCDP('post-load');

    // Wait for the PNR input to render (Angular hydration ~2-4s).
    await this.page.waitForSelector(form.pnr.join(', '), { timeout: 15000, visible: true })
      .catch(() => this.logger.warn('[STEP 1/4] openSite: PNR input did not appear in 15s — continuing anyway'));
    this.logger.info({ url: this.page.url() }, '[STEP 1/4] openSite: PNR input ready — dismissing banners');

    await this._dismissCookieBanner(this.page);
    await this._dismissInfoBanner(this.page);

    this.logger.info('[STEP 1/4] openSite: running human warmup (Akamai behavioural score)');
    await this.humanWarmup();
    this.logger.info('[STEP 1/4] openSite: ready — form is visible and interactive');
  }

  async close() {
    if (String(process.env.KEEP_BROWSER_OPEN).toLowerCase() === 'true') {
      this.logger.debug('close: KEEP_BROWSER_OPEN=true — leaving browser open for inspection');
      await new Promise(() => {});
    }
    if (this.page) await this.page.close().catch(() => {});
  }
}

module.exports = AirIndiaAirline;
module.exports.AlreadyCheckedInError = AlreadyCheckedInError;
