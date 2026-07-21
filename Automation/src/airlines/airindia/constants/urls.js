// ─── AIR INDIA URLS & API ENDPOINTS ────────────────────────────────────────
// Discovered from live network traces of the web check-in flow.
//
// FLOW (different from IndiGo's single-SPA model):
//   1. Form lives on  web-checkin.html
//   2. Submit triggers a FULL document navigation to  web-checkin.checkin.html
//      (an Angular SPA using hash routing: #/check-in/overview, #/check-in/journeys ...)
//   3. Booking data is served by JSON APIs on  api.airindia.com
//
// IMPORTANT: the checkin app page never reaches `networkidle2` (it fires a constant
// stream of analytics/ad beacons), so post-submit waiting MUST be driven by URL
// change + DOM-render polling, never networkidle.

const ORIGIN = 'https://www.airindia.com';

module.exports = {
  ORIGIN,

  // Page URLs
  CHECKIN_FORM_URL: `${ORIGIN}/in/en/manage/web-checkin.html`,
  // After Submit the browser navigates here (Angular app shell)
  CHECKIN_APP_URL: `${ORIGIN}/in/en/ibe/web-checkin.checkin.html`,
  // Hash routes inside the Angular app
  ROUTE_OVERVIEW: '#/check-in/overview',
  ROUTE_JOURNEYS: '#/check-in/journeys',

  // JSON API endpoints (api.airindia.com). Captured live; used only for
  // diagnostics / response observation — the UI flow drives the actual run.
  API_BASE: 'https://api.airindia.com',
  API: {
    INIT_V3: '/airline-journey/v3/checkin/init',          // returns init JWT + callbackUrl
    INIT_V2: '/airline-journey/v2/checkin/init',
    JOURNEYS: '/airline-journey/v1/checkin/journeys',     // journey list (gives jid)
    SUMMARY: '/airline-journey/v1/checkin/summary',
    TRAVELERS: '/airline-journey/v1/checkin/journeys/travelers', // ?jid=
    CARTS: '/airline-journey/v2/checkin/carts',           // ?jid=
  },

  // Matches any airindia check-in API call (for network logging)
  API_INTEREST_RE: /api\.airindia\.com\/(airline-journey|cbiz)/i,
};
