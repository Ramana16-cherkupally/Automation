// ─── HUMAN WARM-UP ─────────────────────────────────────────────────────────
// Mouse drift + scroll to build a positive Akamai behavioural score before
// interacting with the form. Air India is behind Akamai Bot Manager (confirmed:
// _abck / ak_bmsc cookies, /akam/ sensor script), same as IndiGo.

const { randomDelay } = require('../../../core/human-behavior');

async function humanWarmup() {
  const page = this.page;
  await randomDelay(2500, 4500);
  try {
    const vp = await page.viewport();
    const w = vp?.width || 1280;
    const h = vp?.height || 800;
    for (let i = 0; i < 5; i++) {
      const x = Math.floor(Math.random() * (w - 100)) + 50;
      const y = Math.floor(Math.random() * (h - 100)) + 50;
      await page.mouse.move(x, y, { steps: 15 + Math.floor(Math.random() * 20) });
      await randomDelay(300, 800);
    }
    await page.evaluate(() => window.scrollBy(0, 250));
    await randomDelay(800, 1400);
    await page.evaluate(() => window.scrollBy(0, -150));
    await randomDelay(1000, 2000);
  } catch (e) {
    this.logger.warn({ err: e.message }, 'humanWarmup failed (non-fatal)');
  }
}

module.exports = humanWarmup;
