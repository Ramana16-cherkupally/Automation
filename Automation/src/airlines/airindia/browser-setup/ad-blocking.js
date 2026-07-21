// ─── AD / TRACKER BLOCKING ─────────────────────────────────────────────────
// Air India fires a heavy, never-ending stream of analytics/ad beacons
// (DoubleClick, Google, Facebook, Twitter, Bing). Blocking them:
//   • stops the page from ever reaching networkidle (which is why we never wait
//     on networkidle2 anyway), and
//   • frees resources / reduces frame-detach noise.
// Primary: @cliqz/adblocker-puppeteer (EasyList + EasyPrivacy).
// Fallback: CDP Network.setBlockedURLs with a curated manual list.

async function setupAdBlocking(page) {
  try {
    const { PuppeteerBlocker } = require('@cliqz/adblocker-puppeteer');
    const blocker = await PuppeteerBlocker.fromPrebuiltAdsAndTracking(fetch);
    await blocker.enableBlockingInPage(page);
    this.logger.info('ad-blocking: @cliqz/adblocker-puppeteer active');
    return;
  } catch (e) {
    this.logger.warn({ err: e.message }, 'ad-blocking: @cliqz engine failed — using CDP fallback');
  }

  try {
    const client = await page.createCDPSession();
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', {
      urls: [
        '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
        '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
        '*googletagmanager.com*', '*connect.facebook.net*', '*facebook.com/tr*',
        '*hotjar.com*', '*criteo.com*', '*outbrain.com*', '*taboola.com*',
        '*analytics.twitter.com*', '*t.co/*', '*bat.bing.com*', '*adsrvr.org*',
      ],
    });
    this.logger.info('ad-blocking: CDP Network.setBlockedURLs fallback active');
  } catch (e2) {
    this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
  }
}

module.exports = setupAdBlocking;
