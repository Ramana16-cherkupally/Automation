// Human click behavior and element finding

const { randomDelay } = require('../../../core/human-behavior');

async function _humanClick(el) {
  try {
    const box = await el.boundingBox();
    if (box && box.width > 0 && box.height > 0) {
      const x = box.x + box.width / 2 + (Math.random() - 0.5) * Math.min(box.width * 0.3, 10);
      const y = box.y + box.height / 2 + (Math.random() - 0.5) * Math.min(box.height * 0.3, 5);
      await this.page.mouse.move(x, y, { steps: 12 + Math.floor(Math.random() * 10) });
      await randomDelay(60, 160);
      await this.page.mouse.click(x, y);
      return;
    }
  } catch (_) {}
  await el.click().catch(() => {});
}

async function clickFirst(selectors, label) {
  for (const sel of selectors) {
    const el = await this.page.$(sel).catch(() => null);
    if (el) {
      await this._humanClick(el);
      return;
    }
  }
  this.logger.warn({ selectors, label }, `clickFirst: no element found for "${label}"`);
}

async function tryClick(selectors) {
  for (const sel of selectors) {
    const el = await this.page.$(sel).catch(() => null);
    if (el) {
      try {
        await el.click();
        return;
      } catch (_) {}
    }
  }
}

module.exports = { _humanClick, clickFirst, tryClick };
