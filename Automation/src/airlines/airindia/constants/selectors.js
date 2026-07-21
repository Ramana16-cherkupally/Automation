// ─── AIR INDIA SELECTORS ───────────────────────────────────────────────────
// Confirmed from live UI traces. Air India is an Angular Material (mat-mdc) app;
// the post-submit check-in app uses `ai-`-prefixed component classes.

module.exports = {
  // ── Form page (web-checkin.html) ──────────────────────────────────────────
  form: {
    pnr: [
      '#checkin-pnr-ip-id',
      'input[name="checkin-pnr-ip"]',
      'input[placeholder*="JFDE2V" i]',
      'input[id*="pnr" i]',
      'input[name*="pnr" i]',
    ],
    // ONE field accepts both Last Name AND surname; do NOT target email inputs
    // (those belong to the hidden sign-in flyout).
    lastName: [
      '#lastname-ip-id',
      'input[name="Last Name"]',
      'input[placeholder="Last Name"]',
      'input[aria-label="Last Name"]',
      'input[id*="lastname" i]',
    ],
    submit: [
      'button.form-btn.booking-flight-btn',
      'button.form-btn',
      'button.booking-flight-btn',
      'button::-p-text(Submit)',
      '.ai-web-check-in-form-wrapper button[type="submit"]',
    ],
  },

  // ── Cookie / advisory banners ─────────────────────────────────────────────
  banners: {
    cookieAccept: [
      '#onetrust-accept-btn-handler',
      '#accept-recommended-btn-handler',
      'button::-p-text(Accept All)',
      'button::-p-text(Accept Cookies)',
      'button::-p-text(I Accept)',
      'button::-p-text(Accept)',
    ],
    infoClose: [
      '[class*="info-message"] [class*="close" i]',
      '[class*="advisory"] [class*="close" i]',
      '[class*="banner"] button[class*="close" i]',
      'button[aria-label="Close"]',
      'button[aria-label="close"]',
      '.close-button',
      '.btn-close',
    ],
  },

  // ── Check-in app page (web-checkin.checkin.html) ──────────────────────────
  // The Angular SPA renders these once the booking is loaded. NOTE: the page
  // first shows a promo carousel ("Recommended for you" / "NAVIGATE THROUGH THE
  // AIRPORT FASTER") which loads INSTANTLY — readiness must key off the real
  // booking content (ai-journey / ai-passenger / ai-flight), never page text
  // length, or we proceed while only the carousel has rendered.
  checkinApp: {
    // Real booking content — presence of any means the app has actually loaded
    // the journey/passenger data (works on both #/check-in/journeys and /overview).
    appReady: [
      '[class*="ai-journey-summary" i]',
      '[class*="ai-passenger-list" i]',
      '[class*="ai-journey-card" i]',
      '[class*="ai-flight-detail" i]',
      '[class*="ai-journey-info" i]',
      '[class*="ai-passenger-detail" i]',
      '[class*="ai-check-passenger" i]',
    ],
    // Journey cards on the #/check-in/journeys list (click to reach the overview)
    journeyCard: [
      '[class*="ai-journey-card" i]',
      '[class*="ai-journey-info-wrapper" i]',
      '[class*="journey-card" i]',
      '.ai-journey-card-container',
    ],
    passengerItem: '.ai-passenger-detail',
    passengerTitle: '.ai-passenger-title',
    passengerStatus: '.ai-passenger-panel-header',     // text contains CHECKED-IN
    seatNumber: '.ai-pass-seat-num',
    journeySummary: '.ai-journey-summary',             // text contains CHECK-IN COMPLETED
    flightNumber: '.ai-flight-num',
  },

  // ── Boarding-pass download controls ───────────────────────────────────────
  // NOTE: candidate selectors. The overview page lazily renders the boarding-pass
  // view (a spinner shows while it loads), so these are scanned with retries and
  // a print-to-PDF fallback is always available. Refine once confirmed on a live
  // already-checked-in run.
  boardingPass: {
    download: [
      'button::-p-text(Download Boarding Pass)',
      'a::-p-text(Download Boarding Pass)',
      'button::-p-text(View Boarding Pass)',
      'a::-p-text(View Boarding Pass)',
      'button::-p-text(Boarding Pass)',
      '[class*="boarding-pass" i] button',
      '[class*="ai-boarding" i]',
      'a[href*="boarding"]',
      '[aria-label*="boarding pass" i]',
    ],
  },

  // ── Generic dismiss (offers / modals) ─────────────────────────────────────
  dismiss: [
    'button::-p-text(No Thanks)',
    'button::-p-text(Not Now)',
    'button::-p-text(Skip)',
    'button::-p-text(Dismiss)',
    '[aria-label="Close"]',
    'button[class*="close"]',
    '.mat-mdc-dialog-container [class*="close" i]',
  ],
};
