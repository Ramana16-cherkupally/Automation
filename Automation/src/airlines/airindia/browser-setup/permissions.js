// ─── PERMISSION SUPPRESSION ────────────────────────────────────────────────
// Chrome shows native "Allow notifications? / Know your location?" prompts on
// first visit. These are native UI (not DOM), so we suppress them via two
// complementary APIs before AND after navigation:
//   1. BrowserContext.overridePermissions  (standard Puppeteer)
//   2. CDP Browser.grantPermissions         (works even when real-browser wraps
//      an existing Chrome process)
// NOTE: CDP uses 'notifications'/'geolocation' (NOT 'camera'/'microphone').

const { ORIGIN } = require('../constants/urls');

// BEGIN CHANGED — added "next" narration; url omitted here on purpose since
// suppressViaContext/CDP('pre-load') run BEFORE any page navigation exists.
async function suppressViaContext() {
  try {
    const context = this.browser.defaultBrowserContext();
    await context.overridePermissions(ORIGIN, ['notifications', 'geolocation']);
    this.logger.info('permissions: notification/geolocation popups suppressed (BrowserContext) — next: navigate to Air India');
  } catch (e) {
    this.logger.warn({ err: e.message }, 'permissions: BrowserContext.overridePermissions failed (non-fatal) — continuing anyway');
  }
}

async function suppressViaCDP(label = 'pre-load') {
  try {
    const cdp = await this.page.createCDPSession();
    await cdp.send('Browser.grantPermissions', {
      permissions: ['notifications', 'geolocation'],
      origin: ORIGIN,
    });
    await cdp.detach().catch(() => {});
    this.logger.info({ label, url: this.page.url() }, 'permissions: notification/geolocation popups suppressed (CDP) — next: continue with page load');
  } catch (e) {
    this.logger.warn({ label, err: e.message, url: this.page.url() }, 'permissions: CDP Browser.grantPermissions failed (non-fatal) — continuing anyway');
  }
}
// END CHANGED

module.exports = { suppressViaContext, suppressViaCDP };
