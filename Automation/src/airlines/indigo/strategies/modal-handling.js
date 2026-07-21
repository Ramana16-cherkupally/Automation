// Addon modal and popup dismissal

async function _dismissAddonModals(page, attempt = 1) {
  const MAX_ATTEMPTS = 3;
  try {
    const dismissSelectors = [
      // Explicit rejection buttons (highest priority)
      'button::-p-text(No Thanks)',
      'button::-p-text(No, Thanks)',
      'a::-p-text(No Thanks)',
      'button::-p-text(Skip)',
      'a::-p-text(Skip)',
      'button::-p-text(Decline)',
      'a::-p-text(Decline)',
      // Close buttons (modal/popup/overlay)
      '[aria-label="Close"]',
      '[aria-label="close"]',
      'button[class*="close"]',
      '[class*="modal"] [class*="close"]',
      '[class*="popup"] [class*="close"]',
      '[class*="overlay"] [class*="close"]',
      // Fallback: Generic negative buttons in modals (future-proof for new modals)
      '[class*="modal"] button::-p-text(No)',
      '[class*="popup"] button::-p-text(No)',
      '[class*="modal"] button::-p-text(Cancel)',
      '[class*="popup"] button::-p-text(Cancel)',
      '[role="dialog"] button::-p-text(No)',
      '[role="dialog"] button::-p-text(Cancel)',
    ];
    for (const sel of dismissSelectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        this.logger.debug({ selector: sel }, '_dismissAddonModals: closing add-on modal/offer');
        await el.click().catch(() => {});
        await new Promise(r => setTimeout(r, 700 + Math.random() * 400));
        return;
      }
    }
    this.logger.debug('_dismissAddonModals: no add-on modal detected');
  } catch (err) {
    if (attempt < MAX_ATTEMPTS) {
      this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `_dismissAddonModals: retrying (${attempt}/${MAX_ATTEMPTS})`);
      await new Promise(r => setTimeout(r, 1000));
      return this._dismissAddonModals(page, attempt + 1);
    }
    this.logger.error({ err: err.message }, '_dismissAddonModals: failed after all retries (non-fatal)');
  }
}

module.exports = _dismissAddonModals;
