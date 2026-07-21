// ─── BROWSER HEALTH ────────────────────────────────────────────────────────
// Air India sits behind Akamai; puppeteer-real-browser intermittently loses the
// CDP connection (Chrome renderer/process crash) right at the submit→navigation
// step. When that happens the browser is DEAD — reloading the page cannot help,
// every op throws "detached Frame" / "Session closed". The only recovery is a
// FRESH browser, which the orchestrator does when an error is classified
// retryable (its isPassengerSelectionRetryError matches /retry_required/).
//
// So we detect dead-browser conditions and re-throw a `retry_required:` error,
// causing runBooking() to relaunch a clean browser and retry the whole flow.
// (This touches Air India only — no IndiGo / shared-factory changes.)

const DEAD_RE = /detached frame|session closed|target closed|connection closed|websocket|protocol error \(.*\)|browser has disconnected|most likely the page has been closed/i;

function isBrowserDeadError(err) {
  return DEAD_RE.test(err && (err.message || String(err)) || '');
}

// Throws a retry_required error if the browser has died (either the disconnect
// flag set by index.js, or the passed error looks like a dead-browser error).
// Returns false otherwise so callers can keep their normal handling.
// BEGIN CHANGED — added "next" narration.
function throwIfBrowserDead(self, err, stage) {
  if (self._browserDead || isBrowserDeadError(err)) {
    self.logger.error({ stage, err: err && err.message, url: self.page ? self.page.url() : 'unknown' },
      `browser-health: Chrome/CDP died during ${stage} — next: orchestrator will relaunch a fresh browser and retry the whole flow`);
    throw new Error(`retry_required: Air India browser crashed (CDP connection lost) during ${stage} — relaunch and retry`);
  }
  return false;
}
// END CHANGED

module.exports = { isBrowserDeadError, throwIfBrowserDead };
