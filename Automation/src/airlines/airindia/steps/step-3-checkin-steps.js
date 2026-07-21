// ─── STEP 3: CHECK-IN STEPS (when not yet checked-in) ──────────────────────
// Walks the Air India check-in wizard from the overview page when the booking
// still needs to be checked in: click Check-In, accept terms, (optionally) pick
// a seat, then proceed through the remaining steps until a boarding pass is
// available. Each click is non-fatal and traced.
//
// NOTE: the test bookings available so far were ALREADY checked-in, so this
// wizard path is built from the generic Air India control vocabulary and will
// be refined against a live not-yet-checked-in booking. The seat/proceed loop
// is intentionally defensive (bounded iterations, every step optional).

const { randomDelay } = require('../../../core/human-behavior');

async function handleCheckInSteps(page, seatPreference) {
  this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: starting check-in wizard — clicking Check-In button');

  // 1) Click the primary Check-In call-to-action
  const started = await this.tryClick(
    [
      'button::-p-text(Check In)',
      'button::-p-text(Check-in)',
      'button::-p-text(Check-In)',
      '[class*="ai-action-btn"]::-p-text(Check)',
      '[class*="checkin" i] button',
    ],
    'Check-In button'
  );
  if (started) {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: Check-In clicked — waiting for next page');
    await randomDelay(2000, 3500);
  } else {
    this.logger.warn({ url: page.url() }, '[STEP 3/4] checkInSteps: Check-In button not found — continuing anyway');
  }

  // 2) Accept terms / dangerous-goods agreement if shown
  this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: checking for terms/agreement to accept');
  const accepted = await this.tryClick(
    [
      'button::-p-text(Accept)',
      'button::-p-text(I Accept)',
      'button::-p-text(Agree)',
      'button::-p-text(Agree and Continue)',
      'button::-p-text(Confirm)',
      'input[type="checkbox"][id*="terms" i]',
      'input[type="checkbox"][id*="agree" i]',
    ],
    'accept/agree terms'
  );
  if (accepted) {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: terms accepted — waiting for next page');
    await randomDelay(1200, 2200);
  } else {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: no terms/agreement page detected');
  }

  // 3) Seat selection (optional)
  const seatMap = await page.$('[class*="seat-map" i], [class*="seatmap" i], [class*="ai-seat" i]').catch(() => null);
  if (seatMap) {
    this.logger.info({ seatPreference, url: page.url() }, '[STEP 3/4] checkInSteps: seat selection page detected');
    await _selectSeat.call(this, page, seatPreference);
  } else {
    this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: no seat selection page — skipping');
  }

  // 4) Proceed through remaining steps (bounded)
  for (let step = 0; step < 4; step++) {
    this.logger.info({ step: step + 1, url: page.url() }, '[STEP 3/4] checkInSteps: looking for Proceed/Continue/Next button');
    const proceeded = await this.tryClick(
      [
        'button::-p-text(Proceed)',
        'button::-p-text(Continue)',
        'button::-p-text(Next)',
        'button::-p-text(Confirm Check-in)',
        'button::-p-text(Confirm Check In)',
        '[class*="ai-action-btn"]',
      ],
      `proceed step ${step + 1}`
    );
    if (!proceeded) {
      this.logger.info({ step: step + 1, url: page.url() }, '[STEP 3/4] checkInSteps: no proceed button found — wizard complete');
      break;
    }
    this.logger.info({ step: step + 1, url: page.url() }, '[STEP 3/4] checkInSteps: proceed clicked — waiting for next page');
    await randomDelay(1500, 3000);

    const state = await this._detectCheckinState(page);
    if (state.hasBoardingPass || state.isAlreadyDone) {
      this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: boarding pass available — wizard done');
      break;
    }
  }
  this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: done — proceeding to download');
}

async function _selectSeat(page, seatPreference) {
  try {
    if (!seatPreference) {
      this.logger.info({ url: page.url() }, '[STEP 3/4] checkInSteps: no seat preference — skipping seat selection');
      const skipped = await this.tryClick(
        ['button::-p-text(Skip)', 'button::-p-text(No Thanks)', 'a::-p-text(Skip)', 'button::-p-text(Maybe Later)'],
        'skip seat selection'
      );
      if (skipped) await randomDelay(1000, 1800);
      return;
    }

    // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches
    // IndiGo's reference pattern), visible live in Chrome DevTools.
    const picked = await page.evaluate((pref) => {
      const seats = Array.from(document.querySelectorAll('[class*="seat" i][class*="available" i], [data-seat-status="available"]'));
      console.log(`selectSeat: found ${seats.length} available seat(s), preference="${pref}"`);
      if (!seats.length) { console.log('selectSeat: no available seats — cannot select'); return false; }
      const p = String(pref).toLowerCase();
      let target = null;
      if (p === 'window' || p === 'w') target = seats.find(s => (s.className || '').toLowerCase().includes('window')) || seats[0];
      else if (p === 'aisle' || p === 'a') target = seats.find(s => (s.className || '').toLowerCase().includes('aisle')) || seats[0];
      else target = seats[0];
      if (target) { console.log('selectSeat: clicking matched seat'); target.click(); return true; }
      console.log('selectSeat: no target seat resolved');
      return false;
    }, seatPreference);
    // END ADDED

    if (picked) {
      this.logger.info({ seatPreference, url: page.url() }, '[STEP 3/4] checkInSteps: seat selected');
      await randomDelay(800, 1500);
    } else {
      this.logger.warn({ url: page.url() }, '[STEP 3/4] checkInSteps: no available seat matched preference — skipping');
    }
  } catch (e) {
    this.logger.warn({ err: e.message, url: page.url() }, '[STEP 3/4] checkInSteps: seat selection failed (non-fatal)');
  }
}

module.exports = { handleCheckInSteps, _selectSeat };
