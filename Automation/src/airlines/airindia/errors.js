// ─── AIR INDIA ERRORS ──────────────────────────────────────────────────────
// Custom error types thrown by the Air India airline module. The orchestrator
// recognises AlreadyCheckedInError by NAME (err.name === 'AlreadyCheckedInError'),
// so this stays compatible with the existing runBooking() early-exit handling
// WITHOUT importing anything from IndiGo.

class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}

module.exports = { AlreadyCheckedInError };
