// ─── NAVIGATION HELPERS ────────────────────────────────────────────────────

// Move the mouse to the centre of an element with a small human jitter, so the
// subsequent click has a realistic pointer trajectory (Akamai behavioural score).
async function moveToElement(page, sel) {
  try {
    const box = await page.$eval(sel, el => {
      const r = el.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
    });
    const x = Math.round(box.cx + (Math.random() - 0.5) * Math.min(box.w * 0.25, 8));
    const y = Math.round(box.cy + (Math.random() - 0.5) * Math.min(box.h * 0.25, 5));
    await page.mouse.move(x, y, { steps: 18 + Math.floor(Math.random() * 15) });
  } catch (_) {}
}

// Poll page.url() until it changes away from `fromUrl` (or timeout). Used after
// the Submit click — Air India does a FULL document navigation there, so we must
// NOT hold the old frame or wait on networkidle2 (the page never settles).
// Returns the new url, or null if no change before timeout.
//
// BEGIN ADDED — optional onTick early-exit check
// Why: previously, if Air India showed a "Check-in could not be completed /
// unable to process your request" banner WITHOUT changing the URL, this
// function still waited out the full timeoutMs (default 45s) before the
// caller got a chance to look at the page content at all — wasting up to
// 45s doing nothing useful on every single occurrence of that error.
// onTick(page) is now called on EVERY poll tick (every pollMs, same cadence
// as the URL check). If it resolves truthy, we return { earlyExit: true,
// reason } immediately instead of waiting for the URL or the timeout.
// Callers that don't pass onTick see no behavior change at all.
// END ADDED
async function waitForUrlChange(page, fromUrl, { timeoutMs = 45000, pollMs = 1000, logger, onTick } = {}) {
  const deadline = Date.now() + timeoutMs;
  let ticks = 0;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, pollMs));
    ticks++;
    let u;
    try { u = page.url(); } catch (e) {
      if (logger) logger.warn({ err: e.message }, 'waitForUrlChange: page.url() threw (frame in flux) — continuing');
      continue;
    }
    if (u && u !== fromUrl) {
      if (logger) logger.info({ from: fromUrl, to: u, afterSec: ticks }, 'waitForUrlChange: URL changed');
      return u;
    }
    // BEGIN ADDED — early-exit check, same cadence as the URL poll above
    if (onTick) {
      const early = await onTick(page).catch(() => null);
      if (early) {
        if (logger) logger.info({ url: u, afterSec: ticks, reason: early }, 'waitForUrlChange: early exit via onTick');
        return { earlyExit: true, reason: early, url: u };
      }
    }
    // END ADDED
    if (logger && ticks % 5 === 0) logger.debug({ url: u, afterSec: ticks }, 'waitForUrlChange: still on same url');
  }
  if (logger) logger.warn({ fromUrl, timeoutMs }, 'waitForUrlChange: no URL change before timeout');
  return null;
}

// Wait until at least one of the given selectors is present AND visible (has a
// real box) — i.e. the page has FULLY rendered the target. Polls until timeout.
// Crucial on retries / after navigation, where the element isn't there instantly.
// Returns the matching ElementHandle, or null on timeout.
// BEGIN CHANGED — replaced the bare "target present & visible" message
// (no explanation of what that means or why it matters) with one that
// says what was being waited for and what happens right after.
async function waitForAnySelector(page, selectors, { timeoutMs = 20000, pollMs = 400, logger, label } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const sel of selectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        const box = await el.boundingBox().catch(() => null);
        if (box && box.width > 0 && box.height > 0) {
          // "label" is what we were looking for (e.g. "PNR input", "Download
          // button"); finding it here means the page has fully rendered this
          // element and it's safe to click/type into it — the caller does
          // that immediately after this returns.
          if (logger) logger.info({ label, selector: sel }, `waitForAnySelector: "${label}" has appeared on the page and is ready to use — proceeding to interact with it`);
          return el;
        }
      }
    }
    await new Promise(r => setTimeout(r, pollMs));
  }
  // Timed out — the caller (findAndType/clickFirst/etc.) will treat this as
  // "element not found" and either retry the whole step or fail with an error.
  if (logger) logger.warn({ label, timeoutMs }, `waitForAnySelector: "${label}" never appeared within ${timeoutMs}ms — giving up, caller will retry/fail`);
  return null;
}
// END CHANGED

module.exports = { moveToElement, waitForUrlChange, waitForAnySelector };
