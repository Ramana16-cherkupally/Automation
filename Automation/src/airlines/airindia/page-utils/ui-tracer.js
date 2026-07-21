// ─── UI TRACER ─────────────────────────────────────────────────────────────
// Dumps a structured snapshot of the page's interactive elements to the log.
// Call this whenever you need to know exactly what the browser is seeing
// (selector discovery, diagnosing the post-submit check-in app render, etc.).

async function tracePageUI(page, label) {
  try {
    const snap = await page.evaluate(() => {
      const isVisible = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const s = window.getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
      };
      const truncate = (s, n = 120) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const rectOf = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };

      const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4'))
        .filter(isVisible).map(h => ({ tag: h.tagName, text: truncate(h.innerText, 80) })).filter(x => x.text);

      const alerts = Array.from(document.querySelectorAll('[role="alert"], [class*="error" i], [class*="alert" i], [class*="message" i]'))
        .filter(el => isVisible(el) && (el.innerText || '').trim().length > 0).slice(0, 8)
        .map(el => ({ tag: el.tagName, cls: (el.className || '').slice(0, 80), text: truncate(el.innerText, 120) }));

      const forms = Array.from(document.querySelectorAll('form')).map(f => ({
        id: f.id || '', name: f.name || '', cls: (f.className || '').slice(0, 80),
        visible: isVisible(f), inputCount: f.querySelectorAll('input, select, textarea').length,
        buttonCount: f.querySelectorAll('button, input[type="submit"], input[type="button"]').length,
      }));

      const inputs = Array.from(document.querySelectorAll('input, select, textarea')).map(el => ({
        type: el.type || el.tagName, name: el.name || '', id: el.id || '',
        placeholder: el.placeholder || '', ariaLabel: el.getAttribute('aria-label') || '',
        value: el.value ? '(has value)' : '', cls: (el.className || '').slice(0, 70),
        visible: isVisible(el), rect: rectOf(el), required: el.required, disabled: el.disabled,
      }));

      const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'))
        .filter(isVisible).map(el => ({
          tag: el.tagName, type: el.type || '',
          text: truncate(el.innerText || el.value || el.getAttribute('aria-label') || '', 80),
          cls: (el.className || '').slice(0, 80), id: el.id || '', disabled: el.disabled || false, rect: rectOf(el),
        }));

      const links = Array.from(document.querySelectorAll('a[href]'))
        .filter(el => isVisible(el) && (el.innerText || '').trim().length > 0).slice(0, 30)
        .map(el => ({ text: truncate(el.innerText, 60), href: (el.href || '').slice(0, 100) }));

      const bodyTextSnip = (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);

      // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches
      // IndiGo's reference pattern), visible live in Chrome DevTools.
      console.log(`uiTracer: snapshot of ${window.location.href} — ${headings.length} headings, ${alerts.length} alerts, ${forms.length} forms, ${inputs.length} inputs, ${buttons.length} buttons, ${links.length} links`);
      // END ADDED

      return { url: window.location.href, title: document.title, headings, alerts, forms, inputs, buttons, links, bodyTextSnip };
    });

    this.logger.info({ label, url: snap.url, title: snap.title }, 'ui-trace: page identity');
    if (snap.headings.length) this.logger.info({ label, headings: snap.headings }, 'ui-trace: headings');
    if (snap.alerts.length) this.logger.warn({ label, alerts: snap.alerts }, 'ui-trace: alert/error elements');
    if (snap.forms.length) this.logger.info({ label, forms: snap.forms }, 'ui-trace: forms');

    const visible = snap.inputs.filter(i => i.visible);
    const hidden = snap.inputs.filter(i => !i.visible);
    this.logger.info({ label, total: snap.inputs.length, visible: visible.length, hidden: hidden.length, inputs: visible }, 'ui-trace: inputs (visible)');
    if (hidden.length) this.logger.info({ label, inputs: hidden }, 'ui-trace: inputs (hidden/off-screen)');

    this.logger.info({ label, total: snap.buttons.length, buttons: snap.buttons }, 'ui-trace: visible buttons');
    if (snap.links.length) this.logger.info({ label, links: snap.links }, 'ui-trace: visible links');
    this.logger.info({ label, text: snap.bodyTextSnip }, 'ui-trace: page body text (first 600 chars)');
  } catch (e) {
    this.logger.warn({ label, err: e.message }, 'ui-trace: failed (non-fatal)');
  }
}

module.exports = tracePageUI;
