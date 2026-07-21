// ─── STEP 1: FIND BOOKING ──────────────────────────────────────────────────
// Fills the PNR + Last Name form and submits. The Air India check-in flow does
// a FULL document navigation from web-checkin.html → web-checkin.checkin.html
// (an Angular SPA), triggered by api.airindia.com/airline-journey/v3/checkin/init.
//
// NAVIGATION-FRAME FIX (vs the old single-file version):
//   The old code did `waitForNavigation({waitUntil:'networkidle2'})` after Submit.
//   This page NEVER reaches networkidle2 (endless ad/analytics beacons) and the
//   full-page navigation DETACHES the frame Puppeteer holds → "Attempted to use
//   detached Frame" crash. Here we poll page.url() for the change instead.
//
// RESILIENCE FIX:
//   The Submit → navigation step is Akamai-gated and FLAKY: the same valid PNR
//   can navigate on one run and silently do nothing on another (the bot-score
//   token gates the init API). So we retry the whole fill→submit→wait cycle up
//   to MAX_ATTEMPTS, reloading a clean form between tries — mirroring IndiGo.
//   A network listener inspects the checkin/init response so a genuinely invalid
//   PNR fails fast (no pointless retries) while a flaky no-nav is retried.

const { randomDelay } = require('../../../core/human-behavior');
const { form } = require('../constants/selectors');
const { CHECKIN_FORM_URL, API } = require('../constants/urls');
const { waitForUrlChange, waitForAnySelector } = require('../interactions/navigation');
const { throwIfBrowserDead } = require('../interactions/browser-health');
const hasBlockingProcessingError = require('../strategies/processing-error');

const MAX_ATTEMPTS = 3;

async function findBooking({ pnr, lastName }) {
  if (!pnr || !lastName) {
    const err = new Error('findBooking: pnr and lastName are required');
    this.logger.error(err.message);
    throw err;
  }
  const page = this.page;
  this._lastPnr = pnr;
  this._lastLastName = lastName;

  // ── Capture the checkin/init API result so we can classify failures ────────
  // Reset per call; the listener updates _initResult as responses arrive.
  this._initResult = null;
  if (!this._initListenerAttached) {
    this._initListenerAttached = true;
    page.on('response', async (res) => {
      try {
        const u = res.url();
        if (u.includes(API.INIT_V3) || u.includes('/checkin/init')) {
          if (res.request().method() === 'OPTIONS') return;
          const status = res.status();
          let body = '';
          try { body = await res.text(); } catch (_) {}
          this._initResult = { status, body: (body || '').slice(0, 600), at: Date.now() };
          this.logger.info({ status, url: u.slice(0, 90), bodySnip: this._initResult.body.slice(0, 200) },
            'findBooking: checkin/init API response observed');
        }
      } catch (_) {}
    });
  }

  // STEP 2 OF 4 — FIND BOOKING, IN PLAIN ENGLISH:
  //   1. On the check-in form page from STEP 1, type the PNR (booking
  //      reference, e.g. "0984846891619") into the PNR box — shown below
  //      in the logs as `pnr`, the actual value passed in for this run.
  //   2. Type the Last Name (e.g. "BEGUM") into the Last Name box — the
  //      exact value from users.json / the incoming booking data.
  //   3. Click Submit and wait for the page to navigate away — Air India
  //      does a full page reload here (not a same-page update), so we poll
  //      the URL until it changes instead of waiting for "page loaded".
  //   4. If Submit succeeds → we land on Air India's check-in app (either
  //      straight to the overview if already checked-in, or via a Plusgrade
  //      upgrade-offer page + a short wizard if not yet checked-in).
  //   5. If Submit does NOT navigate (still on the same form page) → check
  //      why: a real "invalid PNR/name" error stops immediately (no point
  //      retrying), anything else retries the whole step from the top, up
  //      to MAX_ATTEMPTS times.
  // Every log line below is tagged [STEP 2/4] with the current URL, so the
  // console shows exactly which of these 5 things is happening, with the
  // real PNR/Last Name values that were typed.
  // ── Retry loop ─────────────────────────────────────────────────────────────
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    this.logger.info({ attempt, maxAttempts: MAX_ATTEMPTS, pnr, url: page.url() },
      `[STEP 2/4] findBooking: attempt ${attempt}/${MAX_ATTEMPTS} — on Air India check-in form`);

    try {
      throwIfBrowserDead(this, null, 'findBooking');

      if (attempt > 1) {
        this._initResult = null;
        this.logger.warn({ attempt, url: CHECKIN_FORM_URL }, '[STEP 2/4] findBooking: reloading check-in form for retry');
        await page.goto(CHECKIN_FORM_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForSelector(form.pnr.join(', '), { timeout: 15000, visible: true })
          .catch(() => this.logger.warn('[STEP 2/4] findBooking: PNR input did not reappear on reload'));
        this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: form reloaded — filling details');
      } else {
        await this._dismissCookieBanner(page).catch(() => {});
        this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: filling PNR and last name');
      }

      await this.findAndType(form.pnr, String(pnr).toUpperCase(), 'PNR / Booking Reference input');
      await randomDelay(700, 1400);
      await this.findAndType(form.lastName, lastName, 'Last Name input');
      await randomDelay(700, 1400);

      this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: clicking Submit — waiting for page navigation');
      const urlBefore = page.url();
      await this.clickFirst(form.submit, 'Check-in submit button');
      // BEGIN CHANGED — check for Air India's "Check-in could not be completed /
      // unable to process your request" banner on EVERY poll tick (every ~1s)
      // while waiting for navigation, instead of only after the full 45s
      // timeout elapsed. The moment the banner appears (even with no URL
      // change), waitForUrlChange now returns early with { earlyExit: true }.
      const navResult = await waitForUrlChange(page, urlBefore, {
        timeoutMs: 45000,
        logger: this.logger,
        onTick: async (p) => {
          const t = await p.evaluate(() => (document.body.innerText || '').toLowerCase()).catch(() => '');
          if (/unable to process your request/.test(t) || /check-?in could not be completed/.test(t) || /please try again later/.test(t)) {
            return 'processing-error';
          }
          return null;
        },
      });

      throwIfBrowserDead(this, null, 'findBooking-submit');

      // If the early-exit fired (still on the same page, error banner visible),
      // scroll to reveal it, screenshot, and retry immediately — no delay.
      if (navResult && typeof navResult === 'object' && navResult.earlyExit) {
        this.logger.warn({ attempt, url: navResult.url },
          '[STEP 2/4] findBooking: "Check-in could not be completed / unable to process request" detected mid-wait (no navigation) — scrolling for screenshot then retrying immediately');
        await page.evaluate(() => window.scrollBy({ top: 500, behavior: 'auto' })).catch(() => {});
        await page.evaluate(() => window.scrollBy({ top: -500, behavior: 'auto' })).catch(() => {});
        await this._captureErrorScreenshot(this._currentRunId, `findBooking-processing-error-nonav-attempt${attempt}`).catch(() => {});
        if (attempt >= MAX_ATTEMPTS) {
          throw new Error(`form_submission_failed_automation: Air India "unable to process your request" (no navigation) persisted after ${MAX_ATTEMPTS} attempts`);
        }
        continue;
      }
      const newUrl = navResult;
      // END CHANGED

      if (newUrl) {
        this.logger.info({ url: newUrl, attempt }, '[STEP 2/4] findBooking: navigated to Air India check-in app');
        await this._dismissCookieBanner(page).catch(() => {});

        await randomDelay(2500, 4000);
        if (await _isOfferInterstitial(page)) {
          this.logger.warn({ url: page.url() }, '[STEP 2/4] findBooking: Plusgrade upgrade-offer page detected — dismissing "No thanks"');
          const dismissed = await _dismissOfferInterstitial.call(this, page);
          if (!dismissed) {
            this.logger.error({ attempt }, '[STEP 2/4] findBooking: could not dismiss Plusgrade offer — retrying from scratch');
            await this._captureErrorScreenshot(this._currentRunId, `findBooking-offer-dismiss-fail-attempt${attempt}`).catch(() => {});
            if (attempt >= MAX_ATTEMPTS) {
              throw new Error(`form_submission_failed_automation: could not dismiss Plusgrade upgrade offer after ${MAX_ATTEMPTS} attempts`);
            }
            await randomDelay(2000, 3500);
            continue;
          }
          this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: offer dismissed — running check-in wizard (journeys -> dangerous-goods -> overview)');
          await this._dismissCookieBanner(page).catch(() => {});
          await _runCheckinWizard.call(this, page);
        }

        this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: waiting for check-in app to fully render booking content');
        const rendered = await this._waitForCheckinAppRender(page, 40000);

        if (rendered === 'error') {
          this.logger.warn({ attempt, url: page.url() }, '[STEP 2/4] findBooking: "unable to process your request" error detected — retrying from scratch');
          await this._captureErrorScreenshot(this._currentRunId, `findBooking-processing-error-attempt${attempt}`).catch(() => {});
          if (attempt >= MAX_ATTEMPTS) {
            throw new Error(`form_submission_failed_automation: Air India "unable to process your request" persisted after ${MAX_ATTEMPTS} attempts`);
          }
          await randomDelay(2000, 3500);
          continue;
        }

        if (!rendered) {
          this.logger.warn({ url: page.url() }, '[STEP 2/4] findBooking: booking content did not render in 40s — proceeding anyway, checkIn will re-verify');
        } else {
          this.logger.info({ url: page.url() }, '[STEP 2/4] findBooking: booking content rendered — moving to check-in state detection');
        }
        this.logger.info({ attempt, url: page.url() }, '[STEP 2/4] findBooking: done');
        return;
      }

      // NOTE: the "still on same page + processing-error banner" case is now
      // caught EARLY via the onTick check inside waitForUrlChange above (see
      // the navResult.earlyExit branch) — no separate post-wait check needed
      // here anymore, since that would only re-check after the full 45s
      // timeout already elapsed.

      const terminal = await _classifyNoNav.call(this, page);
      if (terminal) {
        this.logger.error({ pnr, reason: terminal, url: page.url() }, '[STEP 2/4] findBooking: invalid PNR or last name — not retrying');
        throw new Error(`Air India: ${terminal}`);
      }

      this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, url: page.url(), initStatus: this._initResult?.status || 'none' },
        '[STEP 2/4] findBooking: Submit clicked but no page navigation detected (Akamai gate) — will retry');
      await this._captureErrorScreenshot(this._currentRunId, `findBooking-nonav-attempt${attempt}`).catch(() => {});
      await randomDelay(2000, 3500);
    } catch (err) {
      throwIfBrowserDead(this, err, 'findBooking');
      if (/^Air India: |^retry_required:/.test(err.message)) throw err;
      this.logger.error({ attempt, err: err.message, url: page.url() }, '[STEP 2/4] findBooking: attempt failed');
      if (attempt >= MAX_ATTEMPTS) throw err;
      await randomDelay(2000, 3500);
    }
  }

  this.logger.error({ pnr, attempts: MAX_ATTEMPTS }, '[STEP 2/4] findBooking: all attempts exhausted — giving up');
  throw new Error(`form_submission_failed_automation: Air India check-in form did not advance after ${MAX_ATTEMPTS} attempts (Akamai gate or page error)`);
}

// True if we've landed on the Plusgrade third-party upgrade-offer interstitial
// (by URL host or its tell-tale "No thanks, continue to check-in" / offer text).
async function _isOfferInterstitial(page) {
  try {
    if (/plusgrade\.com/i.test(page.url())) return true;
    return await page.evaluate(() => {
      const t = (document.body.innerText || '');
      return /no thanks,\s*continue to check-?in/i.test(t) || /exclusive offer!/i.test(t);
    }).catch(() => false);
  } catch (_) { return false; }
}

// Dismiss the Plusgrade upgrade offer by clicking "No thanks, continue to
// check-in". The trace showed TWO targets: a nav-bar LINK at the top (always
// visible, no scroll) and a BUTTON near the bottom. Strategy per requirement:
//   1. Try the nav-bar link FIRST (top of page — no scroll needed).
//   2. If it's missing OR the click doesn't return us to Air India, slowly
//      scroll down, find the button, and click that instead.
//   3. Last resort: any element carrying the text.
// Returns true once we're redirected back onto airindia.com.
async function _dismissOfferInterstitial(page) {
  const offerUrl = page.url();
  const NAV_LINK = 'a.MuiLink-root::-p-text(continue to check-in)'; // top nav-bar link
  const BUTTON = 'a.MuiButton-root::-p-text(continue to check-in)'; // button lower down
  const ANY = 'a::-p-text(continue to check-in)';

  // BEGIN CHANGED — wait for the Plusgrade page to actually render before
  // checking for its button, instead of a single instant page.$(sel) check.
  // BEFORE: page.$(sel) fires once, immediately — if this slow third-party
  // page hasn't rendered the button yet (confirmed via a blank screenshot on
  // a real failed run), the check fails right away and every fallback case
  // is exhausted in under a second, well before the button ever appears.
  // This made the whole dismissal a race condition — worked or failed
  // depending on how fast Plusgrade's page happened to load that run.
  // AFTER: waitForAnySelector polls (checks presence + real visibility) for
  // up to timeoutMs before giving up — the same pattern already used
  // everywhere else in this codebase for Air India's own pages.
  // END CHANGED
  const clickAndVerify = async (sel, label, scrollFirst, timeoutMs = 12000) => {
    const el = await waitForAnySelector(page, [sel], { timeoutMs, pollMs: 400, logger: this.logger, label });
    if (!el) { this.logger.info({ label, sel }, 'offer-dismiss: target not present'); return false; }
    if (scrollFirst) {
      await page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
      await randomDelay(600, 1200);
    }
    this.logger.info({ label, sel }, 'offer-dismiss: clicking "No thanks, continue to check-in"');
    await randomDelay(400, 900);
    await el.click({ delay: 60 }).catch(() => {});
    const gone = await _waitForOfferGone.call(this, page, offerUrl);
    this.logger.info({ label, gone }, 'offer-dismiss: post-click redirect check');
    return gone;
  };

  // Case 1: nav-bar link first (top — no scroll).
  this.logger.info('offer-dismiss: [case 1] trying nav-bar link first');
  if (await clickAndVerify(NAV_LINK, 'nav-bar link', false)) return true;

  // Case 2: slowly scroll down to reveal the button, then click it.
  this.logger.warn('offer-dismiss: [case 2] nav-bar link missing/failed — slow-scrolling to the button');
  const scrollH = await page.evaluate(() => document.body.scrollHeight).catch(() => 2500);
  for (let y = 0; y <= scrollH; y += 300) {
    await page.evaluate(sy => window.scrollTo(0, sy), y).catch(() => {});
    await randomDelay(450, 800);
    if (await page.$(BUTTON).catch(() => null)) { this.logger.info({ scrollY: y }, 'offer-dismiss: button reached'); break; }
  }
  if (await clickAndVerify(BUTTON, 'button', true)) return true;

  // Fallback: any matching element.
  this.logger.warn('offer-dismiss: [fallback] trying any "continue to check-in" element');
  if (await clickAndVerify(ANY, 'generic', true)) return true;

  this.logger.error('offer-dismiss: all targets failed');
  return false;
}

// Wait until we're redirected off the Plusgrade offer page back onto airindia.
async function _waitForOfferGone(page, offerUrl) {
  for (let i = 0; i < 25; i++) {
    await randomDelay(1000, 1000);
    let u; try { u = page.url(); } catch (_) { continue; }
    if (u && u !== offerUrl && !/plusgrade\.com/i.test(u) && /airindia\.com/i.test(u)) {
      this.logger.info({ url: u, afterSec: i + 1 }, 'offer-dismiss: redirected back to Air India check-in app');
      return true;
    }
  }
  return false;
}

// Drive the not-yet-checked-in wizard: seat page → "Continue" → services page →
// "Proceed To Check-in", tracing each page (full-page, footer included) and
// checking the URL before/after every hop. Clicks ONLY the two action buttons —
// never the seat map / meals / marketing toggle. Throws a retryable error if a
// step's button can't be clicked.
// Drive the not-yet-checked-in wizard purely by URL — one action per page:
//   #/check-in/journeys        → click "Continue"
//   #/check-in/dangerous-goods → click "Agree & Continue"
//   #/check-in/services        → click "Proceed To Check-in"
//   #/check-in/overview        → done (check-in complete → caller downloads)
// A blocking processing error on any page restarts the whole flow from scratch.
async function _runCheckinWizard(page) {
  for (let step = 0; step < 8; step++) {
    await randomDelay(2500, 4000);

    if (await hasBlockingProcessingError(page)) {
      throw new Error('airindia_retry_from_scratch: "unable to process / something went wrong" during check-in wizard — restarting from scratch');
    }

    const url = page.url();
    this.logger.info({ step: step + 1, url }, '[STEP 2/4] wizard: routing by current URL');

    if (/#\/check-in\/overview/i.test(url)) {
      this.logger.info({ url }, '[STEP 2/4] wizard: reached overview — check-in complete, ready to download');
      return;
    }
    if (/#\/check-in\/journeys/i.test(url)) {
      this.logger.info({ url }, '[STEP 2/4] wizard: on journeys page — clicking Continue');
      if (!await _clickWizardButton.call(this, page, ['button.ai-action-btn::-p-text(Continue)', 'button::-p-text(Continue)'], 'Continue'))
        throw new Error('retry_required: Air India — "Continue" not clickable on journeys page');
      continue;
    }
    if (/#\/check-in\/dangerous-goods/i.test(url)) {
      this.logger.info({ url }, '[STEP 2/4] wizard: on dangerous-goods page — clicking Agree & Continue');
      if (!await _clickWizardButton.call(this, page, ['button::-p-text(Agree & Continue)', 'button::-p-text(Agree and Continue)'], 'Agree & Continue'))
        throw new Error('retry_required: Air India — "Agree & Continue" not clickable on dangerous-goods page');
      continue;
    }
    if (/#\/check-in\/services/i.test(url)) {
      this.logger.info({ url }, '[STEP 2/4] wizard: on services page — clicking Proceed To Check-in');
      if (!await _clickProceedToCheckin.call(this, page))
        throw new Error('retry_required: Air India — "Proceed To Check-in" not clickable on services page');
      continue;
    }

    this.logger.warn({ url }, '[STEP 2/4] wizard: unrecognised route — waiting once more');
    await randomDelay(2500, 3500);
  }
  throw new Error('retry_required: Air India check-in wizard did not reach the overview after routing steps');
}

// Clicks the "Proceed To Check-in" action button on the services/add-ons page.
// Only invoked when the URL router lands on #/check-in/services.
async function _clickProceedToCheckin(page) {
  return _clickWizardButton.call(this, page, [
    'button.ai-action-btn::-p-text(Proceed To Check-in)',
    'button::-p-text(Proceed To Check-in)',
    'button::-p-text(Proceed to Check-in)',
  ], 'Proceed To Check-in');
}

// Click a single wizard action button (by exact text), logging the URL before
// and after. Clicks nothing else. Returns true if clicked.
async function _clickWizardButton(page, selectors, label) {
  const urlBefore = page.url();
  this.logger.info({ url: urlBefore, label }, `wizard-click: URL BEFORE "${label}"`);

  // Wait for the page to FULLY render the button before clicking it.
  await waitForAnySelector(page, selectors, { timeoutMs: 20000, logger: this.logger, label });

  let clicked = false;
  for (const sel of selectors) {
    const el = await page.$(sel).catch(() => null);
    if (!el) continue;
    this.logger.info({ label, sel }, `wizard-click: found "${label}" — scroll into view + click (ONLY this button)`);
    await page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
    await randomDelay(700, 1400);
    await el.click({ delay: 60 }).catch(() => {});
    clicked = true;
    break;
  }
  if (!clicked) {
    this.logger.error({ label, selectors }, `wizard-click: "${label}" button not found`);
    return false;
  }
  const newUrl = await waitForUrlChange(page, urlBefore, { timeoutMs: 30000, logger: this.logger });
  this.logger.info({ label, urlBefore, urlAfter: page.url(), navigated: !!newUrl }, `wizard-click: URL AFTER "${label}"`);
  return true;
}

// Inspect the page + the captured checkin/init API response to decide whether
// the no-navigation is a TERMINAL error (invalid PNR/last name → return a string
// reason) or a RETRYABLE flake (→ return false).
async function _classifyNoNav(page) {
  // 1) API said the booking is invalid → terminal.
  const init = this._initResult;
  if (init && init.status >= 400) {
    if (/not\s*found|invalid|no\s*record|incorrect|mismatch/i.test(init.body)) {
      return `invalid PNR/last name — checkin/init returned ${init.status}`;
    }
    // 4xx/5xx without a clear "invalid" message is more likely a gate/transient → retry.
    this.logger.info({ status: init.status }, 'findBooking: init API error without invalid-marker — treating as retryable');
  }

  // 2) Visible booking-error text on the form → terminal.
  // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches IndiGo's
  // reference pattern), visible live in Chrome DevTools.
  const pageErr = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('[role="alert"], [class*="error" i]:not(form), [class*="invalid-feedback" i]'));
    console.log(`classifyNoNav: scanning ${els.length} error-like element(s) on the form page`);
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (r.width > 0 && r.height > 0 && t && /pnr|booking|last name|details|not found|invalid|incorrect|no record/i.test(t)) {
        console.log(`classifyNoNav: MATCH — terminal booking error text found: "${t.slice(0, 100)}"`);
        return t.slice(0, 200);
      }
    }
    console.log('classifyNoNav: no terminal booking-error text found — likely a transient Akamai gate, will retry');
    return '';
  }).catch(() => '');
  // END ADDED
  if (pageErr) return `booking lookup error — ${pageErr}`;

  return false; // retryable
}

// Polls until the REAL booking content has rendered — i.e. an ai-journey /
// ai-passenger / ai-flight container is present AND carries visible text. We do
// NOT key off body-text length: the promo carousel ("Recommended for you")
// renders instantly and would falsely satisfy a length threshold while the
// journey/passenger data is still loading. Keeps dismissing the OneTrust banner
// which re-opens on the new page.
async function _waitForCheckinAppRender(page, timeoutMs = 40000) {
  const { checkinApp } = require('../constants/selectors');
  const deadline = Date.now() + timeoutMs;
  let tick = 0;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
    tick++;
    for (const sel of ['#onetrust-accept-btn-handler', 'button[aria-label="Close"]', '.ot-pc-refuse-all-handler']) {
      const el = await page.$(sel).catch(() => null);
      if (el) { await el.click().catch(() => {}); this.logger.info({ selector: sel }, 'checkin-render: dismissed consent UI'); }
    }
    // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches
    // IndiGo's reference pattern), visible live in Chrome DevTools.
    const ready = await page.evaluate((sels) => {
      const lower = (document.body.innerText || '').toLowerCase();
      // Air India's post-submit backend failure — retry the whole flow. GUARD:
      // if check-in is completed AND a Download is available, the error is a
      // non-blocking sub-widget glitch (pass is ready) → NOT a retry.
      const hasErr =
        /unable to process your request/.test(lower) ||
        /something went wrong/.test(lower) ||
        /check-?in could not be completed/.test(lower) ||
        /please try again later/.test(lower);
      const doneWithDownload = /check-?in\s*completed/.test(lower) && /\bdownload\b/.test(lower);
      const processingError = hasErr && !doneWithDownload;
      if (processingError) console.log('checkinAppRender: BLOCKING processing error detected — will retry from scratch');
      // Require a real booking container with non-trivial visible text.
      for (const s of sels) {
        for (const el of document.querySelectorAll(s)) {
          const r = el.getBoundingClientRect();
          const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (r.width > 0 && r.height > 0 && txt.length > 10) {
            console.log(`checkinAppRender: real booking content found via selector "${s}" — hash=${location.hash}`);
            return { ready: true, processingError, hash: location.hash, sample: txt.slice(0, 80) };
          }
        }
      }
      console.log(`checkinAppRender: no booking content rendered yet — hash=${location.hash}`);
      return { ready: false, processingError, hash: location.hash, sample: '' };
    }, checkinApp.appReady).catch(() => ({ ready: false, processingError: false, hash: '', sample: '' }));
    // END ADDED

    // BEGIN CHANGED — clearer messages explaining what "tick" means (one
    // poll = one second of waiting) and what happens next in each case.
    // The "unable to process / try again later" error takes priority — bail out
    // early so findBooking can retry from scratch instead of waiting the full timeout.
    if (ready.processingError) {
      this.logger.warn({ secondsWaited: tick, hash: ready.hash },
        `checkinAppRender: Air India showed "Check-in could not be completed" after waiting ${tick}s for the page to render — next: findBooking will restart the whole flow from the form`);
      return 'error';
    }
    if (tick % 5 === 0) this.logger.debug({ secondsWaited: tick, hash: ready.hash, timeoutSec: timeoutMs / 1000 }, `checkinAppRender: still waiting for real booking content to appear (${tick}s elapsed of up to ${timeoutMs / 1000}s allowed)`);
    if (ready.ready) {
      // "hash" is the Angular route we ended up on (e.g. #/check-in/overview
      // or #/check-in/journeys) — it can differ depending on whether this
      // booking is already checked-in or still needs the wizard.
      this.logger.info({ secondsWaited: tick, hash: ready.hash, sample: ready.sample },
        `checkinAppRender: booking content appeared after ${tick}s on route "${ready.hash}" — next: read the check-in state on this page`);
      await new Promise(r => setTimeout(r, 2500));
      return true;
    }
    // END CHANGED
  }
  this.logger.warn({ timeoutMs }, 'checkin-render: booking content did not render in time');
  return false;
}

module.exports = { findBooking, _waitForCheckinAppRender };
