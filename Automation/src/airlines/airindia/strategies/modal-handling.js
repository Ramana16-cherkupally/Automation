// ─── MODAL / OFFER DISMISSAL ───────────────────────────────────────────────
// Air India injects upsell / offer modals (meals, seat, "Recommended for you")
// over the check-in app. Only clicks explicit dismiss buttons — never a
// Continue / Add / Buy action.

const { randomDelay } = require('../../../core/human-behavior');
const { dismiss } = require('../constants/selectors');

async function dismissModals(page) {
  // BEGIN CHANGED — added url + button text to both log lines.
  for (const sel of dismiss) {
    const el = await page.$(sel).catch(() => null);
    if (el) {
      const buttonText = await page.$eval(sel, e => (e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 60)).catch(() => '');
      this.logger.info({ selector: sel, buttonText, url: page.url() }, 'dismissModals: closing modal/offer');
      await el.click().catch(() => {});
      await randomDelay(600, 1000);
      return true;
    }
  }
  this.logger.info({ url: page.url() }, 'dismissModals: no modal detected');
  // END CHANGED
  return false;
}

module.exports = dismissModals;
