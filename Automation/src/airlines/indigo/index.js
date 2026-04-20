const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');

class IndigoAirline extends BaseAirline {
  static get useRealBrowser() {
    return true;
  }

  get name() {
    return 'indigo';
  }

  async openSite() {
    if (!this.page) this.page = await this.browser.newPage();
    await this.page.goto('https://www.goindigo.in/web-check-in.html', {
      waitUntil: 'networkidle2',
      timeout: 60000,
    });
    await this.humanWarmup();
  }

  async humanWarmup() {
    const page = this.page;
    await randomDelay(2500, 4500);
    try {
      const vp = await page.viewport();
      const w = vp?.width || 1280;
      const h = vp?.height || 800;
      for (let i = 0; i < 6; i++) {
        const x = Math.floor(Math.random() * (w - 100)) + 50;
        const y = Math.floor(Math.random() * (h - 100)) + 50;
        await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 20) });
        await randomDelay(300, 900);
      }
      await page.evaluate(() => window.scrollBy(0, 300));
      await randomDelay(800, 1600);
      await page.evaluate(() => window.scrollBy(0, -200));
      await randomDelay(1200, 2400);
    } catch (e) {
      this.logger.warn(`Warmup step failed (non-fatal): ${e.message}`);
    }
  }

  async findBooking({ pnr, lastName }) {
    const page = this.page;
    const isEmail = /@/.test(lastName);

    await this.findAndType(
      [
        'input[placeholder*="PNR" i]',
        'input[placeholder*="Booking" i]',
        'input[name*="pnr" i]',
        'input[id*="pnr" i]',
        'input[aria-label*="PNR" i]',
      ],
      pnr,
      'PNR input'
    );
    await randomDelay(300, 700);

    if (isEmail) {
      await this.tryClick([
        'label::-p-text(Email)',
        'button::-p-text(Email)',
        '[role="tab"]::-p-text(Email)',
        'input[type="radio"][value*="email" i]',
      ]);
      await randomDelay(400, 900);
    }

    await this.findAndType(
      isEmail
        ? [
            'input[type="email"]',
            'input[placeholder*="Email" i]',
            'input[name*="email" i]',
            'input[id*="email" i]',
            'input[aria-label*="Email" i]',
          ]
        : [
            'input[placeholder*="Last" i]',
            'input[name*="last" i]',
            'input[name*="name" i]',
            'input[aria-label*="Last" i]',
          ],
      lastName,
      isEmail ? 'Email input' : 'Last name input'
    );
    await randomDelay(400, 900);

    await this.clickFirst(
      [
        'button[type="submit"]',
        'button::-p-text(Check-in)',
        'button::-p-text(Check In)',
        'button::-p-text(Check in)',
        'button::-p-text(Retrieve)',
        'button::-p-text(Search)',
        'button::-p-text(Continue)',
      ],
      'Check-in submit button'
    );

    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {
      this.logger.warn('No full navigation after submit — likely an SPA update, continuing.');
    });
    await randomDelay(2500, 4500);
    this.logger.info('findBooking: form submitted. Page should now show booking details.');
  }

  async findAndType(selectors, value, label) {
    for (const sel of selectors) {
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        await el.click({ delay: 50 }).catch(() => {});
        await this.page.keyboard.type(value, { delay: 80 });
        this.logger.info(`Filled ${label} using: ${sel}`);
        return;
      }
    }
    throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
  }

  async clickFirst(selectors, label) {
    for (const sel of selectors) {
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        await el.click({ delay: 50 }).catch(() => {});
        this.logger.info(`Clicked ${label} using: ${sel}`);
        return;
      }
    }
    throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
  }

  async tryClick(selectors) {
    for (const sel of selectors) {
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        await el.click({ delay: 50 }).catch(() => {});
        this.logger.info(`Clicked optional toggle: ${sel}`);
        return true;
      }
    }
    return false;
  }

  async checkIn({ seatPreference } = {}) {
    throw new Error('TODO: implement IndiGo checkIn');
  }

  async downloadBoardingPass({ outputDir }) {
    throw new Error('TODO: implement IndiGo downloadBoardingPass');
  }
}

module.exports = IndigoAirline;
