// ============================================================
// resetPageForNextPassenger() - Browser State Cleanup
// ============================================================
// Purpose: Clean browser state between passengers
// Called: Before navigating to next passenger
//
// What it does:
//   1. Clear all timers/intervals set by IndiGo
//   2. Disconnect MutationObservers
//   3. Close extra browser pages
//   4. Wait 500-1000ms for cleanup to complete

const { randomDelay } = require('../../../core/human-behavior');

async function resetPageForNextPassenger(page, browser, logger) {
  try {
    // STEP 1: Clear JavaScript timers and intervals
    await page.evaluate(() => {
      // Clear all timeouts
      for (let i = 0; i < 10000; i++) {
        clearTimeout(i);
        clearInterval(i);
      }

      // Disconnect MutationObservers if any
      if (window.__domObserver) {
        window.__domObserver.disconnect();
      }
    });

    // STEP 2: Close extra pages (keep main page only)
    const pages = await browser.pages();
    for (const p of pages) {
      if (p !== page) {
        await p.close().catch(() => {});
      }
    }

    // STEP 3: Wait for cleanup to complete
    await randomDelay(500, 1000);

    logger.info('_resetPageForNextPassenger: ✓ Browser state cleaned');

  } catch (e) {
    logger.warn(
      { err: e.message },
      '_resetPageForNextPassenger: ⚠️ Cleanup error (non-fatal, continuing)'
    );
    // Don't throw - cleanup issues are non-fatal
  }
}

module.exports = { resetPageForNextPassenger };
