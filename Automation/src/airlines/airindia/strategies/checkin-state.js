// ─── CHECK-IN STATE DETECTION ──────────────────────────────────────────────
// Reads the Air India check-in app (overview) page and classifies the booking
// state. Tuned to the live `ai-`-prefixed Angular markup AND robust generic
// text patterns so it degrades gracefully if class names change.
//
// Returns: {
//   isNotOpen, isAlreadyDone, isClosed,
//   hasCheckInButton, hasBoardingPass,
//   passengerName, seat, flight, journeyText,
//   visibleButtonLabels, stateTextSnip
// }

async function detectCheckinState(page) {
  this.logger.info({ url: page.url() }, '[STEP 3/4] checkinState: reading overview page — figuring out what to do next (already checked-in? closed? check-in button available?)');
  try {
    // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches IndiGo's
    // reference pattern — index.js.reference _handleCheckInFlow passenger scan).
    // These run in the BROWSER's own console (visible in Chrome DevTools while
    // the automation runs), separate from this.logger which goes to Node's
    // terminal/log files. Useful for watching the DOM scan live.
    const state = await page.evaluate(() => {
      console.log('checkinState: scanning overview page for check-in status...');

      const bodyText = (document.body.innerText || '');
      const lower = bodyText.toLowerCase();
      const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const txt = sel => (document.querySelector(sel)?.innerText || '').replace(/\s+/g, ' ').trim();

      // ── Air India specific markers ────────────────────────────────────────
      // NOTE: these selectors only exist on the OVERVIEW page. If we're still
      // on an earlier route (e.g. #/check-in/journeys), some of these will
      // legitimately come back empty ("") — that's expected, not a bug. Once
      // _ensureOverview() gets us onto the actual overview page, they fill in.
      const journeyText = txt('.ai-journey-summary') || txt('.ai-journey-card-container');
      const passengerName = txt('.ai-passenger-title') || txt('.ai-check-passenger');
      const seat = txt('.ai-pass-seat-num');
      const flight = txt('.ai-flight-num') || txt('.ai-journey-info-header');
      const passengerStatus = txt('.ai-passenger-panel-header');

      console.log(`checkinState: passenger="${passengerName || '(not found — check route)'}" seat="${seat || '(not found)'}" flight="${flight || '(not found)'}"`);

      // ── State classification (AI markers first, then generic phrasing) ────
      const isAlreadyDone =
        /check-?in\s+completed/i.test(journeyText) ||
        /checked-?in/i.test(passengerStatus) ||
        /check-?in (is )?(completed|done)/i.test(lower) ||
        /you are all set/i.test(lower) ||
        /boarding pass (has been )?(sent|generated|issued|ready)/i.test(lower);

      const isNotOpen =
        /check-?in opens/i.test(lower) ||
        /online check-?in (is )?not (yet )?(open|available)/i.test(lower) ||
        /check-?in not (yet )?open/i.test(lower) ||
        /too early/i.test(lower);

      const isClosed =
        /check-?in (is )?closed/i.test(lower) ||
        /web check-?in (is )?closed/i.test(lower) ||
        /check-?in (window )?(has )?(now )?closed/i.test(lower);

      if (isAlreadyDone) console.log('checkinState: MATCH — already checked-in / boarding pass ready');
      if (isNotOpen) console.log('checkinState: MATCH — check-in window not open yet');
      if (isClosed) console.log('checkinState: MATCH — check-in window closed');
      if (!isAlreadyDone && !isNotOpen && !isClosed) console.log('checkinState: no isAlreadyDone/isNotOpen/isClosed match — checking for buttons next');

      // ── Action availability ───────────────────────────────────────────────
      const interactables = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter(isVisible);
      const hasCheckInButton = interactables.some(el => /^check-?in$/i.test((el.innerText || '').trim()));
      const hasBoardingPass = interactables.some(el => /boarding\s*pass/i.test(el.innerText || el.getAttribute('aria-label') || ''));

      console.log(`checkinState: found ${interactables.length} visible buttons/links — hasCheckInButton=${hasCheckInButton} hasBoardingPass=${hasBoardingPass}`);

      const visibleButtonLabels = interactables
        .map(el => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60))
        .filter(Boolean).slice(0, 25);

      const stateTextSnip = bodyText.replace(/\s+/g, ' ').trim().slice(0, 400);

      console.log('checkinState: scan complete');

      return {
        isNotOpen, isAlreadyDone, isClosed,
        hasCheckInButton, hasBoardingPass,
        passengerName, seat, flight, journeyText, passengerStatus,
        visibleButtonLabels, stateTextSnip,
      };
    });
    // END ADDED

    // BEGIN CHANGED — narrate what was found AND what happens next, so
    // reading the logs tells the whole story without opening the code.
    let nextStep = 'unclear — will re-check after a short wait';
    if (state.isNotOpen) nextStep = 'check-in window not open yet — will stop (AlreadyCheckedInError)';
    else if (state.isAlreadyDone) nextStep = 'already checked-in — next: click Download button (STEP 4/4)';
    else if (state.isClosed) nextStep = 'check-in window closed — will stop (AlreadyCheckedInError) unless a boarding pass is still available';
    else if (state.hasCheckInButton) nextStep = 'Check-In button found — next: run the check-in wizard';

    // Removed: redundant "page text snippet" dump (the structured fields
    // below already carry everything useful — passengerName/seat/flight —
    // without repeating the same ~900-char page text a second time) and
    // duplicate visibleButtonLabels/nextStep fields (nextStep is already in
    // the message text itself, one line up).
    this.logger.info({
      url: page.url(),
      isNotOpen: state.isNotOpen, isAlreadyDone: state.isAlreadyDone, isClosed: state.isClosed,
      hasCheckInButton: state.hasCheckInButton, hasBoardingPass: state.hasBoardingPass,
      passengerName: state.passengerName, seat: state.seat, flight: state.flight,
    }, `[STEP 3/4] checkinState: state detected — ${nextStep}`);
    return state;
    // END CHANGED
  } catch (e) {
    this.logger.warn({ err: e.message, url: page.url() }, '[STEP 3/4] checkinState: state detection failed (non-fatal) — next: will retry with defaults');
    return {
      isNotOpen: false, isAlreadyDone: false, isClosed: false,
      hasCheckInButton: false, hasBoardingPass: false,
      passengerName: '', seat: '', flight: '', journeyText: '', passengerStatus: '',
      visibleButtonLabels: [], stateTextSnip: '',
    };
  }
}

module.exports = detectCheckinState;
