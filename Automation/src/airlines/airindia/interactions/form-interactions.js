// ─── FORM INTERACTIONS (human-paced) ───────────────────────────────────────
// Selector-scanning helpers with verbose logging AND deliberate human timing,
// mirroring IndiGo: no bare .click() — always move the mouse to the element with
// jitter + a pause first; type character-by-character; pause before/after every
// action so the automation never fires instantly. This both looks human (Akamai
// behavioural score) and keeps the flow from racing ahead of the Angular UI.

const { randomDelay } = require('../../../core/human-behavior');
const { waitForAnySelector } = require('./navigation');

// Move the mouse to an element handle (with human jitter) and click it. Falls
// back to a plain element click if the box can't be resolved.
async function _humanClick(el) {
  try {
    const box = await el.boundingBox();
    if (box && box.width > 0 && box.height > 0) {
      const x = box.x + box.width / 2 + (Math.random() - 0.5) * Math.min(box.width * 0.3, 10);
      const y = box.y + box.height / 2 + (Math.random() - 0.5) * Math.min(box.height * 0.3, 6);
      await this.page.mouse.move(x, y, { steps: 14 + Math.floor(Math.random() * 12) });
      await randomDelay(80, 200);
      await this.page.mouse.click(x, y);
      return;
    }
  } catch (_) {}
  await el.click({ delay: 60 }).catch(() => {});
}

// Type a value character-by-character with a human cadence.
async function _humanType(el, value) {
  const perChar = 60 + Math.floor(Math.random() * 60); // 60-120ms/char
  try {
    await el.type(value, { delay: perChar });
  } catch (_) {
    await this.page.keyboard.type(value, { delay: perChar });
  }
}

async function findAndType(selectors, value, label) {
  // BEGIN CHANGED — every log line now carries the page URL, so any log line
  // tells you which page the fill happened on without cross-referencing
  // other lines. Also removed the per-selector "trying" spam log (fired once
  // per candidate selector even when most never match) — kept only the
  // logs that mark an actual state change: found, filled, or failed.
  await waitForAnySelector(this.page, selectors, { timeoutMs: 20000, logger: this.logger, label });

  for (let i = 0; i < selectors.length; i++) {
    const sel = selectors[i];
    const el = await this.page.$(sel).catch(() => null);
    if (!el) continue;

    this.logger.info({ label, selector: sel, url: this.page.url() }, 'findAndType: field found — filling');
    // Scroll it into view, pause, move+click like a human, pause again.
    await this.page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
    await randomDelay(500, 1100);
    await _humanClick.call(this, el);
    await randomDelay(250, 600);

    // Clear any existing value, then type slowly, char-by-char.
    await this.page.keyboard.down('Control');
    await this.page.keyboard.press('KeyA');
    await this.page.keyboard.up('Control');
    await randomDelay(120, 260);
    await _humanType.call(this, el, value);
    await randomDelay(300, 700);

    let actual = await this.page.$eval(sel, e => e.value).catch(() => '');
    if (!actual) {
      actual = await this.page.evaluate((cssSelector, val) => {
        const e = document.querySelector(cssSelector);
        if (!e) return '';
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (nativeSetter) nativeSetter.call(e, val);
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
        e.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
        return e.value;
      }, sel, value).catch(() => '');
    }
    this.logger.info({ label, selector: sel, typed: value, actual, url: this.page.url() }, 'findAndType: filled OK');
    await randomDelay(400, 900);
    return;
  }
  // END CHANGED
  this.logger.error({ label, tried: selectors, url: this.page.url() }, 'findAndType: all selectors exhausted — FAILED');
  throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
}

async function clickFirst(selectors, label) {
  // BEGIN CHANGED — added url to every log line; removed the per-selector
  // "trying"/"start" spam logs, kept only found/clicked/failed (the lines
  // that mark an actual state change).
  await waitForAnySelector(this.page, selectors, { timeoutMs: 20000, logger: this.logger, label });

  for (let i = 0; i < selectors.length; i++) {
    const sel = selectors[i];
    const el = await this.page.$(sel).catch(() => null);
    if (!el) continue;

    const info = await this.page.$eval(sel, e => ({
      tag: e.tagName, text: (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 80),
      cls: (e.className || '').slice(0, 80), type: e.type || '', disabled: e.disabled,
    })).catch(() => ({}));
    this.logger.info({ label, selector: sel, buttonText: info.text, url: this.page.url() }, 'clickFirst: button found — clicking');

    // Deliberate, human-paced button click: scroll to centre, drift the mouse
    // around it, hover, pause, then click — like IndiGo's important-button flow.
    await this.page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
    await randomDelay(700, 1400);
    try {
      const box = await el.boundingBox();
      if (box) {
        for (let m = 0; m < 2; m++) {
          const mx = box.x + box.width / 2 + (Math.random() - 0.5) * box.width * 0.5;
          const my = box.y + box.height / 2 + (Math.random() - 0.5) * box.height * 0.5;
          await this.page.mouse.move(mx, my, { steps: 12 + Math.floor(Math.random() * 12) });
          await randomDelay(400, 900);
        }
      }
    } catch (_) {}
    await this.page.hover(sel).catch(() => {});
    await randomDelay(500, 1000);
    await _humanClick.call(this, el);
    this.logger.info({ label, selector: sel, buttonText: info.text, url: this.page.url() }, 'clickFirst: clicked OK');
    await randomDelay(600, 1200);
    return;
  }
  // END CHANGED
  this.logger.error({ label, tried: selectors, url: this.page.url() }, 'clickFirst: all selectors exhausted — FAILED');
  throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
}

// Non-fatal: clicks the first matching selector (human-paced), returns true/false.
async function tryClick(selectors, label = 'optional element') {
  // BEGIN CHANGED — added url + button text to every log line; removed the
  // "start" spam log, kept only found/clicked/not-found (state-change lines).
  for (const sel of selectors) {
    const el = await this.page.$(sel).catch(() => null);
    if (el) {
      const info = await this.page.$eval(sel, e => ({
        tag: e.tagName, text: (e.innerText || e.value || '').trim().slice(0, 60), cls: (e.className || '').slice(0, 60),
      })).catch(() => ({}));
      this.logger.info({ label, selector: sel, buttonText: info.text, url: this.page.url() }, 'tryClick: found — clicking');
      await this.page.$eval(sel, e => e.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
      await randomDelay(400, 900);
      await _humanClick.call(this, el);
      this.logger.info({ label, selector: sel, buttonText: info.text, url: this.page.url() }, 'tryClick: clicked OK');
      await randomDelay(500, 1100);
      return true;
    }
  }
  // END CHANGED
  this.logger.info({ label, tried: selectors, url: this.page.url() }, 'tryClick: not found (non-fatal)');
  return false;
}

module.exports = { findAndType, clickFirst, tryClick, _humanClick, _humanType };
