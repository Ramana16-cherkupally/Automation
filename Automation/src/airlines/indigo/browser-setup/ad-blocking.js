// existing code---success
// Ad blocking setup - Cliqz adblocker + fallback CDP Network blocking

async function _setupAdBlocking(page) {
  try {
    const { PuppeteerBlocker } = require('@cliqz/adblocker-puppeteer');
    const blocker = await PuppeteerBlocker.fromPrebuiltAdsAndTracking(fetch);
    await blocker.enableBlockingInPage(page);
    this.logger.info('ad-blocking: @cliqz/adblocker-puppeteer active (EasyList + EasyPrivacy)');
    return;
  } catch (e) {
    this.logger.warn({ err: e.message }, 'ad-blocking: @cliqz engine failed — using Network.setBlockedURLs fallback');
  }
  let client = null;
  try {
    client = await page.createCDPSession();
    await client.send('Network.enable');
    await client.send('Network.setBlockedURLs', {
      urls: [
        '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
        '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
        '*googletagmanager.com*', '*connect.facebook.net*', '*hotjar.com*',
        '*criteo.com*', '*outbrain.com*', '*taboola.com*', '*rubiconproject.com*',
        '*demdex.net*', '*omtrdc.net*', '*adobedtm.com*', '*mookie1.com*',
        '*adsrvr.org*', '*adnxs.com*', '*bidswitch.net*', '*openx.net*',
        '*pubmatic.com*', '*moatads.com*', '*scorecardresearch.com*',
      ],
    });
    this.logger.info('ad-blocking: Network.setBlockedURLs fallback active');
  } catch (e2) {
    this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
  } finally {
    if (client) await client.detach().catch(() => {});
  }
}

module.exports = _setupAdBlocking;


// latest code--failing
// async function _setupAdBlocking(page) {
//   // Puppeteer's request interception (used by @cliqz/adblocker-puppeteer) 
//   // is known to cause ERR_HTTP2_PROTOCOL_ERROR (ERR_FAILED) on strict HTTP/2 servers like Akamai.
//   // We MUST use CDP Network.setBlockedURLs for ad-blocking in Docker.
//   let client = null;
//   try {
//     client = await page.createCDPSession();
//     await client.send('Network.enable');
//     await client.send('Network.setBlockedURLs', {
//       urls: [
//         '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
//         '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
//         '*googletagmanager.com*', '*connect.facebook.net*', '*hotjar.com*',
//         '*criteo.com*', '*outbrain.com*', '*taboola.com*', '*rubiconproject.com*',
//         '*demdex.net*', '*omtrdc.net*', '*adobedtm.com*', '*mookie1.com*',
//         '*adsrvr.org*', '*adnxs.com*', '*bidswitch.net*', '*openx.net*',
//         '*pubmatic.com*', '*moatads.com*', '*scorecardresearch.com*',
//       ],
//     });
//     this.logger.debug('ad-blocking: Network.setBlockedURLs fallback active');
//   } catch (e2) {
//     this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
//   } finally {
//     if (client) await client.detach().catch(() => { });
//   }
// }

// module.exports = _setupAdBlocking;