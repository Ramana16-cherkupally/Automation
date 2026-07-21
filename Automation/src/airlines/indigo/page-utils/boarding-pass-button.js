// View Boarding Pass and Check-in button detection and clicking

const { randomDelay } = require('../../../core/human-behavior');

async function _clickViewBoardingPass(page, retryCount = 0) {
  const maxRetries = 3;

  // First group: View Boarding Pass selectors (click these)
  const viewBoardingPassSelectors = [
    'button::-p-text(View Boarding Pass)',
    'a::-p-text(View Boarding Pass)',
    'button::-p-text(view boarding pass)',
    'a::-p-text(view boarding pass)',
    '[class*="viewBoardingPass"]',
    '[class*="view-boarding-pass"]',
    'button[data-testid*="boarding"]',
    'a[data-testid*="boarding"]',
  ];

  // Second group: Check-in button selectors (detect but do NOT click)
  const checkInSelectors = [
    'button::-p-text(Check In)',
    'button::-p-text(CHECK IN)',
    'button::-p-text(Check-in)',
    'button::-p-text(Check - in)',
    'a::-p-text(Check In)',
    'a::-p-text(CHECK IN)',
    'a::-p-text(Check-in)',
    'a::-p-text(Check - in)',
    '[class*="checkIn"]',
    '[class*="check-in"]',
    'button[data-testid*="checkin"]',
    'button.skyplus-button--filled-primary:not(.skyplus-button--disabled)',
  ];

  // Step 1: Scan for View Boarding Pass buttons first (fast check without waiting)
  for (let i = 0; i < viewBoardingPassSelectors.length; i++) {
    const sel = viewBoardingPassSelectors[i];
    try {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        // Element found, now wait briefly for visibility
        await page.waitForSelector(sel, { timeout: 1000, visible: true }).catch(() => {});
        this.logger.debug({ selector: sel, attempt: retryCount + 1 }, 'checkIn: View Boarding Pass button found — clicking');
        await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 800);
        const coords = await this._moveToElement(page, sel);
        await randomDelay(400, 900);

        // Start listening for navigation before clicking
        const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);

        if (coords) {
          await page.mouse.click(coords.x, coords.y);
        } else {
          await page.click(sel);
        }
        this.logger.debug({ selector: sel }, 'checkIn: View Boarding Pass button clicked OK');

        // Wait for navigation to complete (navigate to print.html)
        await navPromise;
        await randomDelay(1500, 2500);
        this.logger.debug({ selector: sel, url: page.url() }, 'checkIn: View Boarding Pass navigation complete');

        try {
          const vp = page.viewport() || { width: 1366, height: 768 };
          await page.mouse.move(
            Math.floor(vp.width * 0.3 + Math.random() * vp.width * 0.4),
            Math.floor(vp.height * 0.4 + Math.random() * vp.height * 0.2),
            { steps: 8 + Math.floor(Math.random() * 12) }
          );
        } catch (_) {}
        return 'boarding_pass';
      }
    } catch (_) {}
  }

  // Step 2: Scan for Check-in buttons (detect but do NOT click) - fast check without waiting
  for (let i = 0; i < checkInSelectors.length; i++) {
    const sel = checkInSelectors[i];
    try {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        // Element found, log it
        this.logger.debug({ selector: sel }, 'checkIn: Check-in button found (seat not allocated)');
        return 'check_in_found';
      }
    } catch (_) {}
  }

  // Step 3: Neither found, retry with short wait
  if (retryCount < maxRetries) {
    this.logger.debug({ attempt: retryCount + 1, maxRetries }, 'checkIn: no button found — retrying');
    await randomDelay(800, 1200);
    return this._clickViewBoardingPass(page, retryCount + 1);
  }

  this.logger.error({ attempts: retryCount + 1 }, 'checkIn: View Boarding Pass button not found after retries');
  return false;
}

module.exports = _clickViewBoardingPass;
