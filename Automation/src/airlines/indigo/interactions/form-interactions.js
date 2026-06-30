// Form field finding and typing

async function findAndType(selectors, value, label, attempt = 1) {
  const MAX_ATTEMPTS = 3;
  this.logger.info({ label, total: selectors.length, attempt, maxAttempts: MAX_ATTEMPTS }, 'selector-scan: findAndType start');
  try {
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — filling');
        await this._humanClick(el);
        await this._humanType(value);
        this.logger.info({ label, selector: sel }, 'selector-scan: filled OK');
        return;
      }
      this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
    }
    const err = new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
    this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors failed');
    throw err;
  } catch (err) {
    if (attempt < MAX_ATTEMPTS) {
      this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `findAndType: retrying (${attempt}/${MAX_ATTEMPTS})`);
      await new Promise(r => setTimeout(r, 1000));
      return this.findAndType(selectors, value, label, attempt + 1);
    }
    throw err;
  }
}

module.exports = findAndType;
