// ─── FULL-PAGE SCROLL TRACER ───────────────────────────────────────────────
// For pages we don't fully control (e.g. the third-party Plusgrade upgrade-offer
// interstitial that Air India injects after Submit), scroll top-to-bottom to
// trigger any lazy-rendered content, then dump EVERY clickable element (buttons,
// links, role=button, MUI buttons) across the whole page — not just the viewport
// — plus the full body text. Also flags the "No thanks / continue to check-in"
// targets specifically (there are two: a top nav-bar link and a button below).

async function traceFullPage(page, label) {
  try {
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.body.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    this.logger.info({ label, ...metrics }, 'full-page-trace: page metrics — scrolling top→bottom');

    // Scroll down in steps to force lazy content to render, logging each stop.
    const step = Math.max(300, Math.floor(metrics.innerHeight * 0.75));
    for (let y = 0; y <= metrics.scrollHeight; y += step) {
      await page.evaluate(sy => window.scrollTo(0, sy), y).catch(() => {});
      await new Promise(r => setTimeout(r, 450));
      this.logger.debug({ label, scrollY: y }, 'full-page-trace: scrolled');
    }
    // Back to top.
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await new Promise(r => setTimeout(r, 400));

    const dump = await page.evaluate(() => {
      const t = (s, n = 100) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const rectOf = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };

      const clickables = Array.from(document.querySelectorAll(
        'button, a, [role="button"], [class*="MuiButton" i], [onclick]'
      ))
        .map(el => ({
          tag: el.tagName,
          text: t(el.innerText || el.getAttribute('aria-label') || el.value, 90),
          href: el.getAttribute('href') || '',
          cls: t(el.className, 100),
          id: el.id || '',
          visible: vis(el),
          rect: rectOf(el),
        }))
        .filter(x => x.text || x.href);

      // The two dismiss targets we care about (nav-bar link + button).
      const dismiss = clickables.filter(c => /no thanks|continue to check-?in/i.test(c.text));

      // The "Continue" action button on the not-yet-checked-in seat/journey page
      // (below the footer). Match "Continue" but NOT "continue to check-in".
      const continueTargets = clickables.filter(c =>
        /\bcontinue\b/i.test(c.text) && !/check-?in/i.test(c.text)
      );

      return {
        url: location.href,
        title: document.title,
        totalClickables: clickables.length,
        clickables: clickables.slice(0, 120),
        dismissTargets: dismiss,
        continueTargets,
        bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2500),
      };
    });

    this.logger.info({ label, url: dump.url, title: dump.title, totalClickables: dump.totalClickables }, 'full-page-trace: identity');
    this.logger.warn({ label, dismissTargets: dump.dismissTargets }, 'full-page-trace: "No thanks / continue to check-in" targets (nav-bar link + button)');
    this.logger.warn({ label, continueTargets: dump.continueTargets }, 'full-page-trace: "Continue" action button target(s)');
    this.logger.info({ label, clickables: dump.clickables }, 'full-page-trace: ALL clickables (whole page)');
    this.logger.info({ label, bodyText: dump.bodyText }, 'full-page-trace: full body text (2500 chars)');
    return dump;
  } catch (e) {
    this.logger.warn({ label, err: e.message }, 'full-page-trace: failed (non-fatal)');
    return null;
  }
}

module.exports = traceFullPage;
