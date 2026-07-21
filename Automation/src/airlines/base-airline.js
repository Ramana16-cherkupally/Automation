class BaseAirline {
  constructor({ browser, page, logger, config, runId }) {
    this.browser = browser;
    this.logger = logger;
    this.config = config;
    this.page = page || null;
    this._currentRunId = runId;  // Store runId for error screenshots
    if (this.logger) this.logger.debug({ runId }, '[AIRLINE] Base airline initialized');
  }

  get name() {
    throw new Error('Subclass must define static `name`');
  }

  async openSite() {
    throw new Error('Not implemented: openSite');
  }

  async findBooking({ pnr, lastName }) {
    throw new Error('Not implemented: findBooking');
  }

  async checkIn({ seatPreference } = {}) {
    throw new Error('Not implemented: checkIn');
  }

  async downloadBoardingPass({ outputDir }) {
    throw new Error('Not implemented: downloadBoardingPass');
  }

  async close() {
    if (this.page) await this.page.close().catch(() => {});
  }

  async _saveFailureScreenshot(runId) {
    if (!this.page) return null;
    try {
      const fs = require('fs');
      const path = require('path');
      const dir = path.join(__dirname, '..', '..', 'logs', runId);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'failure.png');
      await this.page.screenshot({ path: file, fullPage: false });
      this.logger.info({ file }, 'failure screenshot saved');
      return file;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'failure screenshot failed (non-fatal)');
      return null;
    }
  }

  // Capture error state screenshot for specific error cases (popup, form error, download error, etc)
  async _captureErrorScreenshot(runId, errorType) {
    if (!this.page) return null;
    try {
      const fs = require('fs');
      const path = require('path');
      const dir = path.join(__dirname, '..', '..', 'logs', runId);
      fs.mkdirSync(dir, { recursive: true });
      const timestamp = new Date().toISOString().slice(11, 19).replace(/:/g, '-');
      const file = path.join(dir, `error-${errorType}-${timestamp}.png`);
      await this.page.screenshot({ path: file, fullPage: false });
      this.logger.info({ file, errorType }, 'error screenshot captured');
      return file;
    } catch (e) {
      this.logger.warn({ err: e.message, errorType }, 'error screenshot failed (non-fatal)');
      return null;
    }
  }
}

module.exports = BaseAirline;
