// ─── STEP 4: DOWNLOAD BOARDING PASS ────────────────────────────────────────
// By here the booking is checked-in and the boarding pass is available on the
// Air India check-in app. We obtain the PDF using a layered strategy:
//   Strategy 1: click a Download/View Boarding Pass control → wait for a real
//               file download (CDP Browser.setDownloadBehavior).
//   Strategy 2: a new tab opens with the pass → print THAT tab to PDF.
//   Strategy 3: print the current boarding-pass view to PDF (always works for an
//               already-rendered pass — the most reliable fallback for an SPA).
// Then upload to S3 and return the orchestrator contract object.
//
// NOTE: the exact Download control on Air India's overview is still being
// confirmed (the page lazily renders the BP view behind a spinner), so Strategy
// 3 is the dependable path and runs whenever 1 & 2 don't yield a file.

const { randomDelay } = require('../../../core/human-behavior');
const { boardingPass } = require('../constants/selectors');
const { waitForAnySelector } = require('../interactions/navigation');

// STEP 4 OF 4 — DOWNLOAD BOARDING PASS, IN PLAIN ENGLISH:
//   1. We're on Air India's overview page and the boarding pass is ready.
//      First, grab the passenger's name from the page if we don't already
//      know it (shown below in the logs as the extracted value).
//   2. Wait for the "Download" button to fully appear on the page, then
//      click it — this is the SAME button a real person would click.
//   3. Air India generates the PDF on their server and Chrome saves it to
//      our local boarding-passes folder — we watch that folder for the new
//      file to show up (can take a few seconds).
//   4. If a "download failed" popup appears instead, dismiss it and try the
//      click one more time on the same page before giving up.
//   5. Once the PDF is confirmed saved locally, upload a copy to S3 for
//      backup/audit — this is a bonus step: if S3 fails or isn't configured,
//      the check-in still counts as a success with just the local file.
// Every log line below is tagged [STEP 4/4] with the current URL, and shows
// the real file path / passenger name for this specific run.
async function downloadBoardingPass({ outputDir, passengerName } = {}) {
  const page = this.page;
  const fs = require('fs');
  const path = require('path');

  if (!page) throw new Error('downloadBoardingPass: page not initialized');
  if (!outputDir) throw new Error('downloadBoardingPass: outputDir is required');
  if (passengerName) this._knownPassengerName = passengerName;

  fs.mkdirSync(outputDir, { recursive: true });
  this._originalParams = this._originalParams || {};
  this._originalParams.downloadBoardingPass = { outputDir, passengerName };

  // Boarding-pass page is already rendered. Grab the passenger name, configure
  // the download dir, do a single quick scroll down+up to settle the view, then
  // click Download — no extra delays.
  await this._dismissModals(page);
  if (!this._knownPassengerName && !this._singlePassengerName) {
    // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches
    // IndiGo's reference pattern), visible live in Chrome DevTools.
    const name = await page.evaluate(() => {
      const t = sel => (document.querySelector(sel)?.innerText || '').replace(/\s+/g, ' ').trim();
      const found = t('.ai-passenger-title') || t('.ai-check-passenger') || '';
      console.log(`downloadBoardingPass: extracted passenger name from page = "${found}"`);
      return found;
    }).catch(() => '');
    // END ADDED
    if (name) { this._singlePassengerName = name; this.logger.info({ passenger: name }, '[STEP 4/4] downloadBoardingPass: extracted passenger name'); }
  }

  const client = await page.createCDPSession().catch(() => null);
  if (client) {
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: outputDir, eventsEnabled: true })
      .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: setDownloadBehavior failed (non-fatal)'));
  }

  // BEGIN CHANGED — #/check-in/overview same-page retry (EXACTLY ONE retry).
  // MANDATORY behaviour:
  //   1. Land on overview, check if the Download button is there.
  //   2. If found on this FIRST look → click it immediately, no reload, no retry.
  //   3. If NOT found on the first look → reload THIS SAME overview URL ONE
  //      time and check again.
  //   4. If STILL not found after that one same-page reload → THEN (and only
  //      then) fall back to the main retry mechanism: throw retry_required,
  //      which makes findBooking restart the whole flow from the base
  //      check-in form (re-type PNR/Last Name, re-submit, re-navigate the
  //      wizard). That full restart is deliberately the LAST resort — a
  //      same-page reload is much faster when the booking is already loaded.
  const overviewUrl = page.url();
  const OVERVIEW_RELOAD_ATTEMPTS = 2; // 1 = initial look, 2 = the one same-page retry
  let downloaded = null;

  for (let reloadAttempt = 1; reloadAttempt <= OVERVIEW_RELOAD_ATTEMPTS && !downloaded; reloadAttempt++) {
    if (reloadAttempt > 1) {
      this.logger.warn({ reloadAttempt, maxReloadAttempts: OVERVIEW_RELOAD_ATTEMPTS, url: overviewUrl },
        `[STEP 4/4] downloadBoardingPass: Download button still not found — reloading THIS SAME overview page (attempt ${reloadAttempt}/${OVERVIEW_RELOAD_ATTEMPTS}) instead of restarting the whole check-in flow`);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => {
        this.logger.warn({ err: e.message, url: overviewUrl }, '[STEP 4/4] downloadBoardingPass: page.reload() failed (non-fatal) — will still try to find the button');
      });
      await randomDelay(1500, 2500);
      await this._dismissModals(page).catch(() => {});
    }

    // Wait for the boarding-pass page to FULLY render the Download button before
    // we do anything — don't act on a half-loaded page.
    this.logger.info({ url: page.url(), reloadAttempt }, '[STEP 4/4] downloadBoardingPass: on Air India overview — waiting for Download button to appear');
    const buttonFound = await waitForAnySelector(page, boardingPass.download, { timeoutMs: 25000, logger: this.logger, label: 'Download button' });

    if (!buttonFound) {
      // Button never rendered at all on this reload — go straight to the next
      // reload attempt (no point clicking below if nothing was found here).
      this.logger.warn({ reloadAttempt, url: page.url() }, '[STEP 4/4] downloadBoardingPass: Download button did not appear within 25s on this page load');
      continue;
    }

    // Scroll down then up (settles the pass view), then click.
    await page.evaluate(() => window.scrollBy({ top: 500, behavior: 'smooth' })).catch(() => {});
    await randomDelay(600, 1000);
    await page.evaluate(() => window.scrollBy({ top: -500, behavior: 'smooth' })).catch(() => {});
    await randomDelay(500, 900);

    const beforeFiles = new Set(fs.readdirSync(outputDir));

    // ── Click Air India's native "Download" button ────────────────────────────
    // This is the SAME button a human clicks — it downloads the real, correctly
    // formatted boarding pass (ai-<pnr>-<name>-<jid>-<ts>.pdf) to the download dir.
    // The PDF is generated server-side, so it can take 20-45s to appear on disk.
    // There is NO print-to-PDF fallback: the native download is the source of
    // truth. Two click attempts per page-load (the button occasionally needs
    // a second click) before this reload iteration gives up and reloads again.
    for (let attempt = 1; attempt <= 2 && !downloaded; attempt++) {
      let clicked = false;
      // Use non-blocking $() — waitForAnySelector already confirmed the button is
      // present and visible, so there is no need for per-selector 3s timeouts here.
      for (const sel of boardingPass.download) {
        const el = await page.$(sel).catch(() => null);
        if (!el) continue;
        const box = await el.boundingBox().catch(() => null);
        if (!box || box.width === 0 || box.height === 0) continue;
        // NOTE: Air India's Download control is often a plain <div>/icon
        // container with no visible text (element.text can legitimately be
        // "" here) — clicking works the same regardless; the selector match
        // is what confirms this is the right element, not its text label.
        const info = await page.$eval(sel, e => ({
          tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 60) || '(no visible text — icon/container button)', cls: (e.className || '').slice(0, 70),
        })).catch(() => ({}));
        this.logger.info({ attempt, reloadAttempt, selector: sel, element: info, url: page.url() }, `[STEP 4/4] downloadBoardingPass: found the Download control (click attempt ${attempt}/2, page reload ${reloadAttempt}/${OVERVIEW_RELOAD_ATTEMPTS}) — clicking it now`);
        await page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(250, 500);
        await page.click(sel).catch(() => {});
        clicked = true;
        break;
      }
      if (!clicked) {
        this.logger.warn({ attempt, reloadAttempt, url: page.url() }, '[STEP 4/4] downloadBoardingPass: Download button disappeared before it could be clicked');
        await randomDelay(1500, 2500);
        continue;
      }
      await randomDelay(300, 600);

      // Air India generates the boarding-pass PDF on their SERVER after the
      // click (not instantly in the browser), so it can take anywhere from a
      // few seconds up to 45s to actually land in our download folder. We poll
      // that folder while ALSO watching for a "download failed" popup, so we
      // can react the moment either one happens instead of always waiting the
      // full 45s.
      this.logger.info({ attempt, reloadAttempt, url: page.url() }, `[STEP 4/4] downloadBoardingPass: click sent — now waiting up to 45s for Air India's server to generate the PDF and Chrome to save it`);
      const result = await _waitForDownloadResult.call(this, page, outputDir, beforeFiles, 45000);
      if (result.file) { downloaded = result.file; break; }

      // Neither a PDF nor a failure popup showed up in time (or a failure
      // popup did appear). This SAME page-load gets ONE more click try
      // (attempt < 2 below) before we move on to reloading the overview page.
      if (result.failed) {
        this.logger.warn({ attempt, reloadAttempt, url: page.url() }, `[STEP 4/4] downloadBoardingPass: Air India showed a "download failed" popup — dismissing it, then trying the click again`);
        await _dismissDownloadFailedPopup.call(this, page);
      } else {
        this.logger.warn({ attempt, reloadAttempt, url: page.url() }, `[STEP 4/4] downloadBoardingPass: waited 45s but no PDF file appeared and no failure popup shown either — will try clicking again`);
      }
      if (attempt < 2) {
        this.logger.info({ url: page.url() }, '[STEP 4/4] downloadBoardingPass: retrying the click ONCE on the same page load');
        await randomDelay(1500, 2500);
      }
    }
  }
  // END CHANGED

  if (downloaded) {
    this.logger.info({ filePath: downloaded, url: page.url() }, '[STEP 4/4] downloadBoardingPass: native boarding-pass PDF downloaded successfully');
    return await this._uploadBoardingPassToS3(downloaded);
  }

  // Button was not found on the first look AND not found after the one
  // same-page retry either — only NOW do we fall back to the main retry
  // mechanism: restart the whole flow from scratch (findBooking will reload
  // the base check-in form). Deliberately NO print-to-PDF fallback (would
  // produce a cluttered page dump).
  await this._captureErrorScreenshot(this._currentRunId, 'download-no-native-pdf').catch(() => {});
  throw new Error('retry_required: Air India boarding pass did not download after landing on the overview page + one same-page retry — relaunch and retry from scratch');
}

// Poll for the downloaded PDF, ALSO watching for a "download failed" popup so we
// can fail fast and retry on the same page. Returns { file } on success,
// { failed: true } if the failure popup appears, or {} on timeout.
async function _waitForDownloadResult(page, outputDir, beforeFiles, timeoutMs) {
  const fs = require('fs');
  const path = require('path');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 700));

    // 1) New PDF / .crdownload on disk?
    for (const f of fs.readdirSync(outputDir)) {
      if (beforeFiles.has(f)) continue;
      const lower = f.toLowerCase();
      const full = path.join(outputDir, f);
      if (lower.endsWith('.pdf')) return { file: full };
      if (lower.endsWith('.crdownload')) {
        const pdfPath = full.replace(/\.crdownload$/i, '');
        const crDeadline = Date.now() + 15000;
        while (Date.now() < crDeadline) {
          await new Promise(r => setTimeout(r, 1000));
          if (fs.existsSync(pdfPath)) return { file: pdfPath };
        }
      }
    }

    // 2) "Download failed" popup/toast?
    // BEGIN ADDED — console.log tracing INSIDE page.evaluate.
    const failed = await page.evaluate(() => {
      const t = (document.body.innerText || '').toLowerCase();
      const isFailed = /download failed|failed to download|unable to download|download could not|couldn.?t download|error downloading/.test(t);
      if (isFailed) console.log('waitForDownloadResult: "download failed" popup/toast text detected on page');
      return isFailed;
    }).catch(() => false);
    // END ADDED
    if (failed) return { failed: true };
  }
  return {};
}

// Dismiss the "download failed" popup/toast so the same-page retry click isn't
// blocked by it.
async function _dismissDownloadFailedPopup(page) {
  const selectors = [
    'button::-p-text(OK)', 'button::-p-text(Ok)', 'button::-p-text(Close)',
    'button::-p-text(Dismiss)', 'button::-p-text(Try Again)', 'button::-p-text(Retry)',
    '.mat-mdc-snack-bar-container button', '[class*="snackbar" i] button',
    '[class*="toast" i] [class*="close" i]', '[aria-label="Close"]', '.btn-close',
  ];
  for (const sel of selectors) {
    const el = await page.$(sel).catch(() => null);
    if (el) {
      this.logger.info({ selector: sel }, 'downloadBoardingPass: dismissing download-failed popup');
      await el.click().catch(() => {});
      await randomDelay(400, 800);
      return;
    }
  }
}

module.exports = { downloadBoardingPass };
