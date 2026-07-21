// Error popup detection and dismissal during check-in flow

async function _dismissErrorPopupInCheckIn(page, attempt = 1) {
  const MAX_ATTEMPTS = 3;
  try {
    const errorInfo = await this._detectErrorPopup(page);
    if (errorInfo) {
      this.logger.warn({ errorInfo }, '⚠️ ERROR POPUP DETECTED — ZERO DELAY DISMISSAL');

      // Check if this is the "Something went wrong" toast popup
      const isSomethingWrongPopup = errorInfo.text && errorInfo.text.includes('Something went wrong');
      if (isSomethingWrongPopup) {
        this.logger.error({ text: errorInfo.text, classes: errorInfo.classes }, 'CRITICAL: "Something went wrong" popup detected');
        // ⏳ DEBUGGING PAUSE: Wait 20s so you can inspect network responses in DevTools
        this.logger.warn('⏳ PAUSING 20s — open DevTools Network tab now to inspect the failed request before dismissal...');
        await new Promise(resolve => setTimeout(resolve, 20000));
        this.logger.warn('▶️ 20s pause complete — continuing with dismissal');
      }


      // AGGRESSIVE dismiss selectors - try to close immediately
      const dismissSelectors = [
        // Most common: close buttons within toast/error containers
        '[class*="toast"] [class*="close"]',
        '[class*="error"] [class*="close"]',
        '[class*="modal"] [class*="close"]',
        // Direct button clicks
        'button[class*="close"]',
        'button[class*="dismiss"]',
        // OK/OK button variations
        'button::-p-text(OK)',
        'button::-p-text(Ok)',
        'button::-p-text(ok)',
        // Popup/modal specific
        '[role="dialog"] button',
        '[role="alertdialog"] button',
        // Error message buttons
        '.error-msg button:first-child',
        '.error-message button:first-child',
        // Last resort: any button visible
        'button:first-of-type',
      ];

      // Try to dismiss immediately with first available button (ZERO DELAY)
      for (const sel of dismissSelectors) {
        try {
          const el = await page.$(sel).catch(() => null);
          if (el) {
            // Check if visible
            const isVisible = await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (!el) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            }, sel).catch(() => false);

            if (isVisible) {
              this.logger.debug({ selector: sel }, '🔘 ZERO DELAY CLICK on popup dismiss button');
              // CLICK INSTANTLY - ZERO DELAY
              await el.click().catch(() => {});
              // NO DELAY after click
              return true;
            }
          }
        } catch (e) {
          // Continue to next selector
        }
      }

      // Instant escape key press if no button found (ZERO DELAY)
      this.logger.warn({ errorInfo }, '⌨️ ZERO DELAY ESCAPE KEY');
      await page.keyboard.press('Escape').catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      // NO DELAY after escape
      return true;
    }
    return false;  // No error popup
  } catch (err) {
    if (attempt < MAX_ATTEMPTS) {
      this.logger.debug({ attempt, err: err.message }, '_dismissErrorPopupInCheckIn: retrying detection');
      // ZERO DELAY before retry
      return this._dismissErrorPopupInCheckIn(page, attempt + 1);
    }
    this.logger.debug({ err: err.message }, '_dismissErrorPopupInCheckIn: error detection failed (non-fatal)');
    return false;
  }
}

module.exports = _dismissErrorPopupInCheckIn;
