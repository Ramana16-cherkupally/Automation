// ─── COOKIE / INFO BANNER DISMISSAL ────────────────────────────────────────
// Air India shows the OneTrust "Set your cookies" banner at the bottom of every
// page (it re-appears after the post-submit navigation, so this is called again
// on the check-in app page) plus a top advisory banner. Both block form/UI
// interaction. Safe to call multiple times — no-ops if already dismissed.

const { randomDelay } = require('../../../core/human-behavior');
const { banners } = require('../constants/selectors');

// Dismiss the OneTrust cookie consent. The consent script can take 5-8s to
// inject the banner after domcontentloaded, so the primary selector waits.
async function dismissCookieBanner(page) {
  // BEGIN CHANGED — added url + "next" narration to every branch, so the
  // logs read as a story: what we're checking, what we found, what's next.
  const primary = '#onetrust-accept-btn-handler';
  this.logger.info({ url: page.url() }, 'cookie-banner: checking if OneTrust consent banner needs dismissing');
  // Quick non-blocking check first — avoids an 8s waitForSelector timeout when
  // the banner is already gone (common on retries where it was dismissed earlier).
  const quickEl = await page.$(primary).catch(() => null);
  if (quickEl) {
    const box = await quickEl.boundingBox().catch(() => null);
    if (box && box.width > 0 && box.height > 0) {
      this.logger.info({ selector: primary, url: page.url() }, 'cookie-banner: found — clicking Accept, next: continue with form');
      await quickEl.click({ delay: 50 }).catch(() => {});
      await randomDelay(600, 1000);
      this.logger.info({ url: page.url() }, 'cookie-banner: dismissed — continuing');
      return;
    }
  }

  // Not immediately visible — wait briefly in case the consent script is still injecting.
  try {
    await page.waitForSelector(primary, { timeout: 3000, visible: true });
    const el = await page.$(primary).catch(() => null);
    if (el) {
      this.logger.info({ selector: primary, url: page.url() }, 'cookie-banner: appeared after short wait — clicking Accept, next: continue with form');
      await el.click({ delay: 50 }).catch(() => {});
      await randomDelay(600, 1000);
      this.logger.info({ url: page.url() }, 'cookie-banner: dismissed — continuing');
      return;
    }
  } catch (_) {}

  for (const sel of banners.cookieAccept.slice(1)) {
    const el = await page.$(sel).catch(() => null);
    if (el) {
      const box = await el.boundingBox().catch(() => null);
      if (box && box.width > 0 && box.height > 0) {
        this.logger.info({ selector: sel, url: page.url() }, 'cookie-banner: found via fallback selector — clicking, next: continue with form');
        await el.click({ delay: 50 }).catch(() => {});
        await randomDelay(600, 1000);
        this.logger.info({ url: page.url() }, 'cookie-banner: dismissed — continuing');
        return;
      }
    }
  }
  this.logger.info({ url: page.url() }, 'cookie-banner: not present (already dismissed or not shown) — continuing without action');
  // END CHANGED
}

// Dismiss top-of-page advisory / notification banners.
async function dismissInfoBanner(page) {
  // BEGIN CHANGED — added url + "next" narration.
  this.logger.info({ url: page.url() }, 'info-banner: checking for top advisory banner');
  for (const sel of banners.infoClose) {
    const el = await page.$(sel).catch(() => null);
    if (el) {
      this.logger.info({ selector: sel, url: page.url() }, 'info-banner: found — closing, next: continue with form');
      await el.click({ delay: 30 }).catch(() => {});
      await randomDelay(300, 600);
      return;
    }
  }
  this.logger.info({ url: page.url() }, 'info-banner: no banner to close — continuing without action');
  // END CHANGED
}

module.exports = { dismissCookieBanner, dismissInfoBanner };
