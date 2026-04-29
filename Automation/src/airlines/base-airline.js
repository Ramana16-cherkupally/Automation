class BaseAirline {
  constructor({ browser, page, logger, config }) {
    this.browser = browser;
    this.logger = logger;
    this.config = config;
    this.page = page || null;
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
      const dir = path.join(process.cwd(), 'logs', runId);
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
}

module.exports = BaseAirline;
