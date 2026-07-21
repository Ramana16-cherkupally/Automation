// Human behavior warmup - simulate human activity on page

const { randomDelay } = require('../../../core/human-behavior');

async function humanWarmup() {
  const page = this.page;
  await randomDelay(2500, 4500);
  try {
    // page.viewport() returns null in real-browser mode — read actual size from the DOM
    const { w, h } = await this._realViewport();
    for (let i = 0; i < 6; i++) {
      const x = Math.floor(Math.random() * (w - 100)) + 50;
      const y = Math.floor(Math.random() * (h - 100)) + 50;
      await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 20) });
      await randomDelay(300, 900);
    }
    // mouse.wheel fires real wheel events; window.scrollBy only fires scroll — Akamai checks wheel
    await page.mouse.wheel({ deltaY: 300 });
    await randomDelay(800, 1600);
    await page.mouse.wheel({ deltaY: -200 });
    await randomDelay(1200, 2400);
  } catch (e) {
    this.logger.warn(`Warmup step failed (non-fatal): ${e.message}`);
  }
}

module.exports = humanWarmup;
