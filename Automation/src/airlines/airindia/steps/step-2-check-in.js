// ─── STEP 2: CHECK-IN ROUTING ──────────────────────────────────────────────
// By the time we reach here, findBooking has navigated to the check-in app
// (web-checkin.checkin.html#/check-in/overview) and waited for it to render.
// We detect the booking state and route accordingly.
//
// CASES:
//   1. Web check-in NOT yet open        → AlreadyCheckedInError (retryable upstream)
//   2. Already checked-in / BP available → return (downloadBoardingPass next)
//   3. Web check-in CLOSED + BP present  → return (still downloadable)
//   4. Web check-in CLOSED + no BP       → AlreadyCheckedInError
//   5. Check-in button present (not done)→ run the check-in steps, then return
//
// is_onward_journey is accepted for signature parity with the orchestrator.
// Air India shows the relevant journey on the overview; multi-segment handling
// is a future enhancement (logged when a return journey is requested).

const { randomDelay } = require('../../../core/human-behavior');
const { AlreadyCheckedInError } = require('../errors');
const { checkinApp } = require('../constants/selectors');
const hasBlockingProcessingError = require('../strategies/processing-error');

// STEP 3 OF 4 — CHECK-IN, IN PLAIN ENGLISH:
//   1. We arrive on Air India's "overview" page for this booking (either
//      landed here directly, or after STEP 2's Plusgrade-offer/wizard flow).
//   2. Read the page and figure out which of 5 situations we're in:
//        - Check-in window not open yet → stop (nothing to do until it opens)
//        - Already checked-in, boarding pass ready → go straight to STEP 4 (Download)
//        - Check-in window closed, but a boarding pass still exists → go to STEP 4 anyway
//        - Check-in window closed, no boarding pass → stop (too late)
//        - A "Check-In" button is visible (not done yet) → run the check-in
//          wizard first (accept terms, pick a seat if needed), then re-check
//   3. Whatever the outcome, we log the passenger name/seat/flight found on
//      the page (shown below as dynamic values from THIS booking), plus
//      which of the 5 situations matched and what happens next.
// Every log line below is tagged [STEP 3/4] with the current URL.
async function checkIn({ seatPreference, is_onward_journey = true } = {}) {
  const page = this.page;
  this._isOnwardJourney = is_onward_journey;

  this.logger.info({ is_onward_journey, journey: is_onward_journey ? 'going' : 'return', url: page.url() },
    '[STEP 3/4] checkIn: starting — detecting check-in state on Air India overview');
  if (!is_onward_journey) {
    this.logger.warn('[STEP 3/4] checkIn: return journey requested — Air India multi-segment switching is not yet implemented; processing the journey shown on overview');
  }

  await _ensureOverview.call(this, page);

  await page.evaluate(() => window.scrollBy({ top: 250, behavior: 'smooth' })).catch(() => {});
  await randomDelay(600, 1000);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })).catch(() => {});
  await randomDelay(400, 800);
  await this._dismissModals(page);

  if (await hasBlockingProcessingError(page)) {
    throw new Error('retry_required: Air India "unable to process / something went wrong" on check-in page — relaunch and retry');
  }

  this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: reading page state');
  const state = await this._detectCheckinState(page);

  if (state.isNotOpen) {
    this.logger.warn({ url: page.url() }, '[STEP 3/4] checkIn: web check-in not yet open');
    throw new AlreadyCheckedInError('Web check-in not yet open — window opens 48 hours before departure');
  }

  if (state.isAlreadyDone || state.hasBoardingPass) {
    this.logger.info({ passenger: state.passengerName, seat: state.seat, flight: state.flight, url: page.url() },
      '[STEP 3/4] checkIn: already checked-in — boarding pass available, proceeding to download');
    if (state.passengerName) this._singlePassengerName = state.passengerName;
    return;
  }

  if (state.isClosed) {
    if (state.hasBoardingPass) {
      this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: check-in closed but boarding pass available — proceeding to download');
      if (state.passengerName) this._singlePassengerName = state.passengerName;
      return;
    }
    this.logger.warn({ url: page.url() }, '[STEP 3/4] checkIn: web check-in closed and no boarding pass available');
    throw new AlreadyCheckedInError('Web check-in closed — check-in window has ended');
  }

  if (state.hasCheckInButton) {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: Check-In button found — running check-in steps');
    await this._handleCheckInSteps(page, seatPreference);
    if (state.passengerName) this._singlePassengerName = state.passengerName;
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: check-in steps complete');
    return;
  }

  this.logger.warn({ url: page.url() }, '[STEP 3/4] checkIn: no actionable state detected — waiting 5s and re-checking');
  await randomDelay(4500, 6000);
  const re = await this._detectCheckinState(page);
  if (re.isAlreadyDone || re.hasBoardingPass || re.isClosed && re.hasBoardingPass) {
    if (re.passengerName) this._singlePassengerName = re.passengerName;
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: state resolved after wait — proceeding to download');
    return;
  }
  if (re.hasCheckInButton) {
    await this._handleCheckInSteps(page, seatPreference);
    return;
  }

  // Landed on a specific journey (e.g. #/check-in/journeys/<token>) rather than
  // the journeys LIST — this is the seat-selection/passenger-selection wizard
  // page (checkboxes + "Select Seat" + "Continue", no literal "Check-In" button
  // for detectCheckinState's strict text match to find). Treat it as the
  // not-yet-checked-in wizard case instead of giving up: _handleCheckInSteps
  // already knows how to click Continue/Proceed/seat-map through to the end.
  const onSpecificJourney = /#\/check-in\/journeys\/[^/]+/i.test(page.url());
  if (onSpecificJourney) {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: on specific-journey wizard page (seat/passenger selection) — running check-in steps');
    await this._handleCheckInSteps(page, seatPreference);
    if (re.passengerName) this._singlePassengerName = re.passengerName;
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkIn: check-in steps complete');
    return;
  }

  await this._captureErrorScreenshot(this._currentRunId, 'checkin-no-state').catch(() => {});
  throw new Error('retry_required: no boarding pass / check-in action found on Air India overview page — relaunch and retry');
}

// Ensure we're on the overview detail (passenger/seat/boarding-pass) rather than
// the #/check-in/journeys list. Strategy:
//   1. If real overview content is already present, done.
//   2. Otherwise wait — the app often auto-redirects journeys → overview once the
//      journeys API resolves.
//   3. If still on the journeys list, click the journey card to open the overview.
//   4. Re-wait for the overview content to render.
async function _ensureOverview(page) {
  // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches IndiGo's
  // reference pattern), visible live in Chrome DevTools.
  const hasOverviewContent = async () => page.evaluate((sels) => {
    for (const s of sels) {
      for (const el of document.querySelectorAll(s)) {
        const r = el.getBoundingClientRect();
        const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
        // Real booking content mentions a flight/seat/check-in — not the promo carousel.
        if (r.width > 0 && r.height > 0 && /check-?in|seat|boarding|passenger|flight|\bAI ?\d/i.test(txt)) {
          console.log(`ensureOverview: real booking content found via selector "${s}"`);
          return true;
        }
      }
    }
    console.log('ensureOverview: no real booking content found yet (still promo carousel or loading)');
    return false;
  }, checkinApp.appReady).catch(() => false);
  // END ADDED

  const url = page.url();
  this.logger.info({ url }, '[STEP 3/4] _ensureOverview: current route');

  // NOTE: hasOverviewContent()'s selectors/regex also match the #/check-in/journeys
  // LIST page (it legitimately contains "check-in", "flight", "AI 418" text for
  // each card), so it is NOT reliable proof we've reached the per-journey overview.
  // Only trust it once the URL has actually left the journeys list — otherwise a
  // booking with multiple journeys (one closed, one open) gets misread as "already
  // on overview" while still sitting on the list, and state detection then reads
  // the WHOLE list's text (including a different journey's "closed" card).
  const onJourneysList = () => page.url().includes('/check-in/journeys');

  if (!onJourneysList() && await hasOverviewContent()) { this.logger.info({ url: page.url() }, '[STEP 3/4] _ensureOverview: overview content already present'); return; }

  // Wait up to 15s for an auto-redirect / late render — but skip this wait
  // entirely while still on the journeys list (it will never self-redirect
  // when there's more than one journey; go straight to card selection).
  if (!onJourneysList()) {
    for (let i = 0; i < 15; i++) {
      await randomDelay(1000, 1000);
      if (await hasOverviewContent()) { this.logger.info({ waitedSec: i + 1, url: page.url() }, '[STEP 3/4] _ensureOverview: content appeared after wait'); return; }
    }
  }

  // On the journeys list — click the OPEN journey card. A booking can list
  // multiple journeys (going + return), each with its own state ("Check-in is
  // closed" vs "Start Check-In"). Clicking the first card blindly can select
  // an already-closed leg while another leg on the same page is still
  // checkable — so prefer a card that has a check-in action button, falling
  // back to the first card only if none qualify.
  if (onJourneysList()) {
    this.logger.warn({ url: page.url() }, '[STEP 3/4] _ensureOverview: on journeys list — selecting an open journey card');
    const clicked = await _clickOpenJourneyCard.call(this, page)
      || await this.tryClick(checkinApp.journeyCard, 'journey card');
    if (clicked) {
      await randomDelay(2000, 3000);
      for (let i = 0; i < 15; i++) {
        await randomDelay(1000, 1000);
        if (!onJourneysList() && await hasOverviewContent()) { this.logger.info({ url: page.url() }, '[STEP 3/4] _ensureOverview: content appeared after journey-card click'); return; }
      }
    }
  }

  this.logger.warn({ url: page.url() }, '[STEP 3/4] _ensureOverview: could not confirm overview content — proceeding; state detection will re-check');
}

// On the #/check-in/journeys list, find the journey card that is actually
// checkable (has a "Start Check-In" / "Check-In" action, not a "closed" /
// locked card) and click it. Returns true if a matching card was clicked,
// false if no open card was found (caller falls back to clicking the first
// card, same as the old behaviour).
async function _clickOpenJourneyCard(page) {
  const cardInfo = await page.evaluate((cardSels) => {
    const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const cards = [];
    for (const sel of cardSels) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        if (cards.some(c => c.el === el)) continue;
        cards.push({ el });
      }
    }
    const results = cards.map((c, i) => {
      const text = (c.el.innerText || '').replace(/\s+/g, ' ').trim();
      const isClosed = /check-?in (is )?closed/i.test(text);
      const hasStartButton = /start check-?in/i.test(text) || /^check-?in$/im.test(text);
      c.el.setAttribute('data-ai-journey-idx', String(i));
      return { idx: i, text: text.slice(0, 120), isClosed, hasStartButton };
    });
    return results;
  }, checkinApp.journeyCard).catch(() => []);

  this.logger.info({ cards: cardInfo }, '[STEP 3/4] _clickOpenJourneyCard: scanned journey cards');

  const openCard = cardInfo.find(c => c.hasStartButton && !c.isClosed);
  if (!openCard) {
    this.logger.warn('[STEP 3/4] _clickOpenJourneyCard: no open/checkable journey card found');
    return false;
  }

  // Click the actual "Start Check-In" / "Check-In" BUTTON inside the card, not
  // the card container and NOT the "Flight Details" link that also lives
  // inside the same card — clicking either of those is inert (no navigation)
  // or goes to the wrong place; the Angular app only routes to the wizard via
  // the check-in action button's own click handler.
  const cardSel = `[data-ai-journey-idx="${openCard.idx}"]`;
  const buttonSel = `${cardSel} button::-p-text(Start Check-In), ${cardSel} button::-p-text(Check-In), ${cardSel} a::-p-text(Start Check-In)`;
  this.logger.info({ selector: buttonSel, text: openCard.text }, '[STEP 3/4] _clickOpenJourneyCard: clicking Start Check-In button inside open journey card');
  const clickedButton = await this.tryClick([buttonSel], 'open journey card — Start Check-In button');
  if (clickedButton) return true;

  this.logger.warn({ selector: cardSel }, '[STEP 3/4] _clickOpenJourneyCard: Start Check-In button not found inside card — falling back to clicking the card itself');
  return this.tryClick([cardSel], 'open journey card');
}

module.exports = checkIn;
