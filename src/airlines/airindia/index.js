const path = require('path');
const fs = require('fs');
const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');

class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}

class AirIndiaAirline extends BaseAirline {
  static get useRealBrowser() {
    return true;
  }

  get name() {
    return 'airindia';
  }

  // ─── UI TRACER ─────────────────────────────────────────────────────────────
  // Dumps a full snapshot of the page's interactive elements to the log.
  // Call this whenever you need to know exactly what the browser is seeing.
  async _tracePageUI(page, label) {
    try {
      const snap = await page.evaluate(() => {
        const isVisible = el => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
        };

        const truncate = (s, n = 120) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);

        // ── URL + title ────────────────────────────────────────────────────
        const url = window.location.href;
        const title = document.title;

        // ── Headings (h1, h2) ─────────────────────────────────────────────
        const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .filter(isVisible)
          .map(h => ({ tag: h.tagName, text: truncate(h.innerText, 80) }));

        // ── Error / alert banners ──────────────────────────────────────────
        const alerts = Array.from(document.querySelectorAll(
          '[role="alert"], [class*="error" i], [class*="alert" i], [class*="message" i]'
        ))
          .filter(el => isVisible(el) && (el.innerText || '').trim().length > 0)
          .slice(0, 8)
          .map(el => ({
            tag: el.tagName,
            cls: (el.className || '').slice(0, 80),
            text: truncate(el.innerText, 120),
          }));

        // ── All <form> elements ────────────────────────────────────────────
        const forms = Array.from(document.querySelectorAll('form'))
          .map(f => ({
            id: f.id || '',
            name: f.name || '',
            action: (f.action || '').slice(0, 80),
            method: f.method || '',
            cls: (f.className || '').slice(0, 80),
            visible: isVisible(f),
            inputCount: f.querySelectorAll('input, select, textarea').length,
            buttonCount: f.querySelectorAll('button, input[type="submit"], input[type="button"]').length,
          }));

        // ── All <input> elements ───────────────────────────────────────────
        const inputs = Array.from(document.querySelectorAll('input'))
          .map(el => ({
            type: el.type || 'text',
            name: el.name || '',
            id: el.id || '',
            placeholder: el.placeholder || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            value: el.value ? '(has value)' : '',
            cls: (el.className || '').slice(0, 80),
            visible: isVisible(el),
            rect: (() => {
              const r = el.getBoundingClientRect();
              return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
            })(),
            required: el.required,
            disabled: el.disabled,
            readOnly: el.readOnly,
          }));

        // ── All <select> elements ──────────────────────────────────────────
        const selects = Array.from(document.querySelectorAll('select'))
          .map(el => ({
            name: el.name || '',
            id: el.id || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            cls: (el.className || '').slice(0, 60),
            visible: isVisible(el),
            selectedValue: el.value || '',
            optionCount: el.options.length,
          }));

        // ── All <textarea> elements ────────────────────────────────────────
        const textareas = Array.from(document.querySelectorAll('textarea'))
          .map(el => ({
            name: el.name || '',
            id: el.id || '',
            placeholder: el.placeholder || '',
            visible: isVisible(el),
          }));

        // ── All visible buttons ────────────────────────────────────────────
        const buttons = Array.from(document.querySelectorAll(
          'button, input[type="submit"], input[type="button"], [role="button"]'
        ))
          .filter(isVisible)
          .map(el => ({
            tag: el.tagName,
            type: el.type || '',
            text: truncate(el.innerText || el.value || el.getAttribute('aria-label') || '', 80),
            cls: (el.className || '').slice(0, 80),
            id: el.id || '',
            ariaLabel: el.getAttribute('aria-label') || '',
            disabled: el.disabled || false,
            rect: (() => {
              const r = el.getBoundingClientRect();
              return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
            })(),
          }));

        // ── All visible links with meaningful text ─────────────────────────
        const links = Array.from(document.querySelectorAll('a[href]'))
          .filter(el => isVisible(el) && (el.innerText || '').trim().length > 0)
          .slice(0, 30)
          .map(el => ({
            text: truncate(el.innerText, 60),
            href: (el.href || '').slice(0, 100),
            cls: (el.className || '').slice(0, 60),
          }));

        // ── Visible page text summary (first 400 chars) ────────────────────
        const bodyTextSnip = (document.body.innerText || '')
          .replace(/\s+/g, ' ').trim().slice(0, 400);

        return {
          url, title, headings, alerts,
          forms, inputs, selects, textareas,
          buttons, links, bodyTextSnip,
        };
      });

      // Log each category separately so they appear as structured pino objects
      this.logger.info({ label, url: snap.url, title: snap.title }, 'ui-trace: page identity');

      if (snap.headings.length > 0) {
        this.logger.info({ label, headings: snap.headings }, 'ui-trace: headings');
      }

      if (snap.alerts.length > 0) {
        this.logger.warn({ label, alerts: snap.alerts }, 'ui-trace: alert/error elements');
      }

      if (snap.forms.length > 0) {
        this.logger.info({ label, forms: snap.forms }, 'ui-trace: forms');
      }

      const visibleInputs = snap.inputs.filter(i => i.visible);
      const hiddenInputs = snap.inputs.filter(i => !i.visible);
      this.logger.info(
        { label, total: snap.inputs.length, visible: visibleInputs.length, hidden: hiddenInputs.length, inputs: visibleInputs },
        'ui-trace: inputs (visible)'
      );
      if (hiddenInputs.length > 0) {
        this.logger.info({ label, inputs: hiddenInputs }, 'ui-trace: inputs (hidden/off-screen)');
      }

      if (snap.selects.length > 0) {
        this.logger.info({ label, selects: snap.selects }, 'ui-trace: select dropdowns');
      }

      this.logger.info(
        { label, total: snap.buttons.length, buttons: snap.buttons },
        'ui-trace: visible buttons'
      );

      if (snap.links.length > 0) {
        this.logger.info({ label, links: snap.links }, 'ui-trace: visible links');
      }

      this.logger.info({ label, text: snap.bodyTextSnip }, 'ui-trace: page body text (first 400 chars)');
    } catch (e) {
      this.logger.warn({ label, err: e.message }, 'ui-trace: failed (non-fatal)');
    }
  }

  // ─── SETUP ─────────────────────────────────────────────────────────────────

  async openSite() {
    this.page = await this.browser.newPage();

    // ── Suppress ALL browser-level permission prompts before any navigation ────
    // Chrome shows "Allow notifications?" / "Know your location?" popups on first
    // visit. These are native Chrome UI — not DOM elements — so they must be
    // suppressed via two complementary APIs:
    //   1. context.overridePermissions  — standard Puppeteer API
    //   2. Browser.grantPermissions CDP — direct Chrome protocol, works even when
    //      puppeteer-real-browser's connect() wraps an existing Chrome process
    //      where defaultBrowserContext() may not behave identically.
    const AI_ORIGIN = 'https://www.airindia.com';

    // Layer 1: Puppeteer BrowserContext API — covers notifications + geolocation
    try {
      const context = this.browser.defaultBrowserContext();
      await context.overridePermissions(AI_ORIGIN, ['notifications', 'geolocation']);
      this.logger.info('openSite: permissions suppressed via BrowserContext.overridePermissions');
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: BrowserContext.overridePermissions failed (non-fatal)');
    }

    // Layer 2: CDP Browser.grantPermissions — note: CDP uses different names to Puppeteer
    // ('notifications', 'geolocation' are valid; 'camera'/'microphone' are NOT — CDP uses
    // 'videoCapture'/'audioCapture' instead).
    try {
      const cdpClient = await this.page.createCDPSession();
      await cdpClient.send('Browser.grantPermissions', {
        permissions: ['notifications', 'geolocation'],
        origin: AI_ORIGIN,
      });
      await cdpClient.detach().catch(() => {});
      this.logger.info('openSite: permissions suppressed via CDP Browser.grantPermissions');
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: CDP Browser.grantPermissions failed (non-fatal)');
    }

    await this._setupAdBlocking(this.page);

    // Navigate directly to the check-in page — confirmed URL from previous trace.
    // We skip the homepage entirely: it never reaches networkidle2 (continuous
    // analytics/GTM scripts), causes a 60s timeout, and we don't need it anymore.
    const CHECKIN_URL = 'https://www.airindia.com/in/en/manage/web-checkin.html';
    this.logger.info({ url: CHECKIN_URL }, 'openSite: navigating directly to check-in page');

    // Use domcontentloaded — the form renders via JS after DOM is ready.
    // networkidle2 never fires on airindia.com due to continuous background scripts.
    await this.page.goto(CHECKIN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    this.logger.info({ url: this.page.url() }, 'openSite: check-in page DOM loaded');

    // Grant permissions AFTER the page origin is established — more reliable
    // than before navigation for some Chrome configurations.
    try {
      const cdpClient = await this.page.createCDPSession();
      await cdpClient.send('Browser.grantPermissions', {
        permissions: ['notifications', 'geolocation'],
        origin: 'https://www.airindia.com',
      });
      await cdpClient.detach().catch(() => {});
      this.logger.info('openSite: post-load permissions granted via CDP');
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: post-load CDP permission grant failed (non-fatal)');
    }

    // Wait for the check-in form inputs to render (Angular hydration takes ~2-4s)
    await this.page.waitForSelector('#checkin-pnr-ip-id, input[name="checkin-pnr-ip"]', {
      timeout: 15000, visible: true,
    }).catch(() => this.logger.warn('openSite: PNR input did not appear in 15s — continuing anyway'));

    // Dismiss cookie banner and any overlays that block form interaction
    await this._dismissCookieBanner(this.page);
    await this._dismissInfoBanner(this.page);

    await this.humanWarmup();

    // Trace the check-in landing page so we know what form fields exist
    await this._tracePageUI(this.page, 'openSite:checkin-page');
  }

  // Dismisses any top-of-page info/advisory banners (travel notices, cookie notices)
  async _dismissInfoBanner(page) {
    const bannerSelectors = [
      // Travel advisory close button
      '[class*="info-message"] [class*="close" i]',
      '[class*="advisory"] [class*="close" i]',
      '[class*="banner"] button[class*="close" i]',
      '[class*="notification"] button[class*="close" i]',
      // Generic close icons
      'button[aria-label="Close"]',
      'button[aria-label="close"]',
      '.close-button',
      '.btn-close',
    ];
    for (const sel of bannerSelectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ selector: sel }, 'info-banner: closing top banner');
        await el.click({ delay: 30 }).catch(() => {});
        await randomDelay(300, 600);
        return;
      }
    }
    this.logger.info('info-banner: no banner to close');
  }

  // Dismisses the OneTrust "Set your cookies" banner that appears at the bottom of
  // every Air India page. Safe to call multiple times — no-ops if already dismissed.
  async _dismissCookieBanner(page) {
    // Try the primary OneTrust selector with a longer wait first —
    // the consent script can take 5-8s to inject the banner after domcontentloaded.
    const primarySel = '#onetrust-accept-btn-handler';
    try {
      await page.waitForSelector(primarySel, { timeout: 8000, visible: true });
      const el = await page.$(primarySel).catch(() => null);
      if (el) {
        this.logger.info({ selector: primarySel }, 'cookie-banner: dismissing OneTrust cookie consent');
        await el.click({ delay: 50 }).catch(() => {});
        await randomDelay(600, 1000);
        this.logger.info('cookie-banner: dismissed');
        return;
      }
    } catch (_) {}

    // Fallback selectors — try quickly since primary already timed out
    const fallbackSelectors = [
      '#accept-recommended-btn-handler',
      'button::-p-text(Accept All)',
      'button::-p-text(Accept Cookies)',
      'button::-p-text(I Accept)',
      'button::-p-text(Accept)',
    ];
    for (const sel of fallbackSelectors) {
      try {
        await page.waitForSelector(sel, { timeout: 2000, visible: true });
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, 'cookie-banner: dismissing via fallback selector');
          await el.click({ delay: 50 }).catch(() => {});
          await randomDelay(600, 1000);
          this.logger.info('cookie-banner: dismissed');
          return;
        }
      } catch (_) {}
    }
    this.logger.info('cookie-banner: not present (already dismissed or not shown)');
  }

  async _setupAdBlocking(page) {
    try {
      const { PuppeteerBlocker } = require('@cliqz/adblocker-puppeteer');
      const blocker = await PuppeteerBlocker.fromPrebuiltAdsAndTracking(fetch);
      await blocker.enableBlockingInPage(page);
      this.logger.info('ad-blocking: @cliqz/adblocker-puppeteer active');
      return;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'ad-blocking: @cliqz engine failed — using Network.setBlockedURLs fallback');
    }
    try {
      const client = await page.createCDPSession();
      await client.send('Network.enable');
      await client.send('Network.setBlockedURLs', {
        urls: [
          '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
          '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
          '*googletagmanager.com*', '*connect.facebook.net*', '*hotjar.com*',
          '*criteo.com*', '*outbrain.com*', '*taboola.com*', '*rubiconproject.com*',
        ],
      });
      this.logger.info('ad-blocking: Network.setBlockedURLs fallback active');
    } catch (e2) {
      this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
    }
  }

  async humanWarmup() {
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
      this.logger.warn(`humanWarmup failed (non-fatal): ${e.message}`);
    }
  }

  // ─── FORM HELPERS ──────────────────────────────────────────────────────────

  async findAndType(selectors, value, label) {
    this.logger.info({ label, total: selectors.length }, 'selector-scan: findAndType start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — filling');
        await el.click({ delay: 50 }).catch(() => {});
        await this.page.keyboard.down('Control');
        await this.page.keyboard.press('KeyA');
        await this.page.keyboard.up('Control');
        await randomDelay(80, 150);
        await this.page.keyboard.type(value, { delay: 80 });

        // Read back value — if empty, the field uses Angular/React synthetic events
        // and keyboard.type() didn't trigger change detection. Force it via native setter.
        let actual = await this.page.$eval(sel, el => el.value).catch(() => '');
        if (!actual) {
          this.logger.info({ label, selector: sel }, 'selector-scan: value empty after keyboard.type — using Angular native setter');
          actual = await this.page.evaluate((cssSelector, val) => {
            const el = document.querySelector(cssSelector);
            if (!el) return '';
            // Trigger Angular/React change detection via native prototype setter
            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            if (nativeSetter) nativeSetter.call(el, val);
            el.dispatchEvent(new Event('input',  { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
            return el.value;
          }, sel, value).catch(() => '');
        }

        this.logger.info({ label, selector: sel, typed: value, actual }, 'selector-scan: filled OK');
        return;
      }
      this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
    }
    this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors exhausted — FAILED');
    throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
  }

  async clickFirst(selectors, label) {
    this.logger.info({ label, total: selectors.length }, 'selector-scan: clickFirst start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        // Log what the element looks like before we click it
        const elInfo = await this.page.$eval(sel, el => ({
          tag: el.tagName,
          text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80),
          cls: (el.className || '').slice(0, 80),
          type: el.type || '',
          rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
          disabled: el.disabled,
        })).catch(() => ({}));
        this.logger.info({ label, selector: sel, element: elInfo }, 'selector-scan: FOUND — clicking');
        await el.click({ delay: 50 }).catch(() => {});
        this.logger.info({ label, selector: sel }, 'selector-scan: clicked OK');
        return;
      }
      this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
    }
    this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors exhausted — FAILED');
    throw new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
  }

  async tryClick(selectors, label = 'optional element') {
    this.logger.info({ label, total: selectors.length }, 'selector-scan: tryClick start');
    for (const sel of selectors) {
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        const elInfo = await this.page.$eval(sel, el => ({
          tag: el.tagName,
          text: (el.innerText || el.value || '').trim().slice(0, 60),
          cls: (el.className || '').slice(0, 60),
        })).catch(() => ({}));
        this.logger.info({ label, selector: sel, element: elInfo }, 'selector-scan: FOUND — clicking');
        await el.click({ delay: 50 }).catch(() => {});
        this.logger.info({ label, selector: sel }, 'selector-scan: clicked OK');
        return true;
      }
    }
    this.logger.info({ label, tried: selectors }, 'selector-scan: not found (non-fatal)');
    return false;
  }

  async _moveToElement(page, sel) {
    try {
      const box = await page.$eval(sel, el => {
        const r = el.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
      });
      const x = Math.round(box.cx + (Math.random() - 0.5) * Math.min(box.w * 0.25, 8));
      const y = Math.round(box.cy + (Math.random() - 0.5) * Math.min(box.h * 0.25, 5));
      await page.mouse.move(x, y, { steps: 18 + Math.floor(Math.random() * 15) });
    } catch (_) {}
  }

  async _dismissModals(page) {
    const dismissSelectors = [
      'button::-p-text(No Thanks)',
      'button::-p-text(Not Now)',
      'button::-p-text(Skip)',
      'button::-p-text(Dismiss)',
      '[aria-label="Close"]',
      '[aria-label="close"]',
      'button[class*="close"]',
      '[class*="modal"] [class*="close"]',
      '[class*="popup"] button[class*="close"]',
      '[class*="overlay"] button[class*="close"]',
      '.modal-close',
      '.btn-close',
    ];
    for (const sel of dismissSelectors) {
      const el = await page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ selector: sel }, '_dismissModals: closing modal/offer');
        await el.click().catch(() => {});
        await randomDelay(600, 1000);
        return true;
      }
    }
    this.logger.info('_dismissModals: no modal detected');
    return false;
  }

  // ─── FIND BOOKING ──────────────────────────────────────────────────────────

  async findBooking({ pnr, lastName }) {
    const page = this.page;

    // Dismiss cookie banner one more time — it can reappear after SPA navigation
    await this._dismissCookieBanner(page);

    // Trace before we touch anything — key diagnostic for selector discovery
    this.logger.info({ pnr }, 'findBooking: starting — tracing page before form fill');
    await this._tracePageUI(page, 'findBooking:before-form-fill');

    // ── PNR field ──────────────────────────────────────────────────────────────
    // Exact selectors confirmed from trace: name="checkin-pnr-ip", id="checkin-pnr-ip-id"
    await this.findAndType(
      [
        '#checkin-pnr-ip-id',
        'input[name="checkin-pnr-ip"]',
        'input[placeholder*="JFDE2V" i]',
        'input[id*="pnr" i]',
        'input[id*="checkin" i]',
        'input[name*="pnr" i]',
        'input[placeholder*="PNR" i]',
        'input[placeholder*="Booking" i]',
        'input[aria-label*="PNR" i]',
        'input[aria-label*="Booking" i]',
      ],
      pnr.toUpperCase(),
      'PNR / Booking Reference input'
    );
    await randomDelay(400, 800);

    // Trace after PNR — some Angular SPAs reveal the next field only after PNR is entered
    await this._tracePageUI(page, 'findBooking:after-pnr-typed');

    // ── Last Name field ────────────────────────────────────────────────────────
    // Air India check-in form has ONE "Last Name" field for both last names AND emails.
    // Confirmed from trace: name="Last Name", id="lastname-ip-id", placeholder="Last Name"
    // Do NOT target input[name*="email"] — that matches the hidden login form's field.
    await this.findAndType(
      [
        '#lastname-ip-id',
        'input[name="Last Name"]',
        'input[placeholder="Last Name"]',
        'input[aria-label="Last Name"]',
        'input[id*="lastname" i]',
        'input[id*="last-name" i]',
        'input[name*="surname" i]',
        'input[placeholder*="Surname" i]',
      ],
      lastName,
      'Last Name input'
    );
    await randomDelay(400, 900);

    // Trace before submit — confirms both fields filled, shows the exact submit button
    await this._tracePageUI(page, 'findBooking:before-submit');

    // ── Submit button ──────────────────────────────────────────────────────────
    // Confirmed from trace: cls="form-btn booking-flight-btn", text="Submit"
    // Must NOT match button[type="submit"] blindly — that hits the hidden "Send OTP"
    // button in the login flyout first (which has x:0,y:0 = off-screen).
    await this.clickFirst(
      [
        'button.form-btn.booking-flight-btn',
        'button.form-btn',
        'button.booking-flight-btn',
        'button::-p-text(Submit)',
        '.ai-web-check-in-form-wrapper button[type="submit"]',
        '[class*="web-check-in" i] button',
        '[class*="checkin-form" i] button',
      ],
      'Check-in submit button'
    );

    await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 }).catch(() => {
      this.logger.warn('findBooking: no full navigation after submit — likely SPA update, continuing');
    });
    await randomDelay(2500, 4500);

    // Wait for spinners to clear
    await page.waitForFunction(
      () => !document.querySelector('[class*="spinner" i], [class*="loading" i][style*="display: block"], [class*="loader" i]'),
      { timeout: 15000 }
    ).catch(() => {});
    await randomDelay(1000, 2000);

    // Full page trace after submit — shows booking result, error messages, next buttons
    this.logger.info('findBooking: form submitted — tracing result page');
    await this._tracePageUI(page, 'findBooking:after-submit');
    this.logger.info('findBooking: done');
  }

  // ─── CHECK-IN STATE DETECTION ──────────────────────────────────────────────

  async _detectCheckinState(page) {
    try {
      const state = await page.evaluate(() => {
        const bodyText = (document.body.innerText || '').toLowerCase();
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        const isNotOpen = /check.?in opens/i.test(bodyText) ||
          /online check.?in (is )?not (yet )?available/i.test(bodyText) ||
          /check.?in not (yet )?open/i.test(bodyText) ||
          /check.?in opens .{0,30}hours before/i.test(bodyText) ||
          /too early/i.test(bodyText);

        const isAlreadyDone = /check.?in (is )?completed/i.test(bodyText) ||
          /check.?in (is )?done/i.test(bodyText) ||
          /boarding pass (has been )?(generated|issued|ready)/i.test(bodyText) ||
          /you.{0,20}(already|have) checked.{0,5}in/i.test(bodyText);

        const isClosed = /check.?in (is )?closed/i.test(bodyText) ||
          /web check.?in (is )?closed/i.test(bodyText) ||
          /check.?in (window )?(has )?(now )?closed/i.test(bodyText);

        const allInteractables = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        const visibleInteractables = allInteractables.filter(isVisible);

        const hasDownloadBP = visibleInteractables
          .some(el => /download\s+boarding\s+pass/i.test(el.innerText || ''));
        const hasCheckInButton = visibleInteractables
          .some(el => /^check.?in$/i.test((el.innerText || '').trim()));
        const hasPrintBP = visibleInteractables
          .some(el => /print\s+boarding\s+pass/i.test(el.innerText || ''));

        // Capture every visible interactable label for the log
        const visibleButtonLabels = visibleInteractables
          .map(el => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60))
          .filter(Boolean)
          .slice(0, 25);

        // Capture visible text snippets near "check-in" to spot state phrases
        const stateTextSnip = (document.body.innerText || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300);

        return {
          isNotOpen, isAlreadyDone, isClosed,
          hasDownloadBP, hasCheckInButton, hasPrintBP,
          visibleButtonLabels, stateTextSnip,
        };
      });

      this.logger.info({
        isNotOpen: state.isNotOpen,
        isAlreadyDone: state.isAlreadyDone,
        isClosed: state.isClosed,
        hasDownloadBP: state.hasDownloadBP,
        hasCheckInButton: state.hasCheckInButton,
        hasPrintBP: state.hasPrintBP,
        visibleButtonLabels: state.visibleButtonLabels,
      }, 'checkIn: state detected');
      this.logger.info({ stateTextSnip: state.stateTextSnip }, 'checkIn: page text snippet');
      return state;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn: state detection failed (non-fatal)');
      return { isNotOpen: false, isAlreadyDone: false, isClosed: false, hasDownloadBP: false, hasCheckInButton: false, hasPrintBP: false };
    }
  }

  // ─── CHECK-IN ──────────────────────────────────────────────────────────────

  async checkIn({ seatPreference } = {}) {
    const page = this.page;

    this.logger.info('checkIn: waiting for page to settle after booking retrieval');
    await randomDelay(2000, 3500);

    // Human warmup
    await page.evaluate(() => window.scrollBy({ top: 300, behavior: 'smooth' }));
    await randomDelay(800, 1400);
    try {
      const vp = page.viewport() || { width: 1366, height: 768 };
      for (let i = 0; i < 5; i++) {
        await page.mouse.move(
          Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
          Math.floor(vp.height * 0.15 + Math.random() * vp.height * 0.4),
          { steps: 12 + Math.floor(Math.random() * 18) }
        );
        await randomDelay(250, 600);
      }
    } catch (_) {}
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await randomDelay(600, 1000);

    await this._dismissModals(page);
    await randomDelay(500, 900);

    // Full UI trace before state detection
    await this._tracePageUI(page, 'checkIn:before-state-detect');

    const state = await this._detectCheckinState(page);

    if (state.isNotOpen) {
      this.logger.warn('checkIn: Web check-in not yet open — too far before departure');
      throw new AlreadyCheckedInError('Web check-in not yet open — window opens 48 hours before departure');
    }

    if (state.isClosed) {
      if (state.hasDownloadBP || state.hasPrintBP) {
        this.logger.info('checkIn: check-in closed but boarding pass available — proceeding to download');
        return;
      }
      this.logger.warn('checkIn: Web check-in is closed and no boarding pass available');
      throw new AlreadyCheckedInError('Web check-in closed — check-in window has ended');
    }

    if (state.isAlreadyDone || state.hasDownloadBP || state.hasPrintBP) {
      this.logger.info('checkIn: check-in already completed — boarding pass is available');
      return;
    }

    if (state.hasCheckInButton) {
      this.logger.info('checkIn: Check-In button found — clicking to proceed');
      const clicked = await this.tryClick(
        [
          'button::-p-text(Check In)',
          'button::-p-text(Check-in)',
          'button::-p-text(Check-In)',
          '[class*="checkin" i] button',
          '[class*="check-in" i] button',
        ],
        'Check In button'
      );
      if (clicked) {
        await randomDelay(2000, 3500);
        await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
        await randomDelay(1500, 2500);
        // Trace again after clicking check-in — new step may have appeared
        await this._tracePageUI(page, 'checkIn:after-checkin-click');
      }
    }

    await this._handleCheckInSteps(page, seatPreference);

    this.logger.info('checkIn: done');
  }

  async _handleCheckInSteps(page, seatPreference) {
    const accepted = await this.tryClick(
      [
        'button::-p-text(Accept)',
        'button::-p-text(I Accept)',
        'button::-p-text(Agree)',
        'button::-p-text(Confirm)',
        'input[type="checkbox"][id*="terms" i]',
      ],
      'accept/confirm terms'
    );
    if (accepted) {
      await randomDelay(1000, 2000);
      await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
      await randomDelay(1000, 2000);
      await this._tracePageUI(page, 'checkIn:after-terms-accept');
    }

    const hasSeatSelection = await page.$('[class*="seat-map" i], [class*="seatmap" i], [class*="seat-selection" i]').catch(() => null);
    if (hasSeatSelection) {
      this.logger.info({ seatPreference }, 'checkIn: seat map found — tracing and attempting seat selection');
      await this._tracePageUI(page, 'checkIn:seat-selection-page');
      await this._selectSeat(page, seatPreference);
    }

    for (let step = 0; step < 4; step++) {
      const proceeded = await this.tryClick(
        [
          'button::-p-text(Proceed)',
          'button::-p-text(Continue)',
          'button::-p-text(Next)',
          'button::-p-text(Confirm Check-in)',
          'button::-p-text(Confirm Check In)',
          'button[class*="proceed" i]',
          'button[class*="continue" i]',
        ],
        `proceed step ${step + 1}`
      );
      if (!proceeded) break;
      await randomDelay(1500, 3000);
      await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
      await randomDelay(1000, 2000);
      await this._tracePageUI(page, `checkIn:after-proceed-step-${step + 1}`);

      const state = await this._detectCheckinState(page);
      if (state.hasDownloadBP || state.hasPrintBP) {
        this.logger.info('checkIn: boarding pass now available after check-in steps');
        break;
      }
    }
  }

  async _selectSeat(page, seatPreference) {
    try {
      if (!seatPreference) {
        this.logger.info('checkIn: no seatPreference — skipping seat selection');
        const skipped = await this.tryClick(
          ['button::-p-text(Skip)', 'button::-p-text(No Thanks)', 'a::-p-text(Skip)'],
          'skip seat selection'
        );
        if (skipped) await randomDelay(1000, 1800);
        return;
      }

      const picked = await page.evaluate((pref) => {
        const available = Array.from(document.querySelectorAll('[class*="seat" i][class*="available" i], [data-seat-status="available"]'));
        if (available.length === 0) return false;
        let target = null;
        if (pref === 'window') {
          target = available.find(s => (s.className || '').toLowerCase().includes('window')) || available[0];
        } else if (pref === 'aisle') {
          target = available.find(s => (s.className || '').toLowerCase().includes('aisle')) || available[0];
        } else {
          target = available[0];
        }
        if (target) { target.click(); return true; }
        return false;
      }, seatPreference);

      if (picked) {
        this.logger.info({ seatPreference }, 'checkIn: seat selected');
        await randomDelay(800, 1500);
      } else {
        this.logger.warn('checkIn: no available seat found matching preference — skipping');
      }
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn: seat selection failed (non-fatal) — continuing');
    }
  }

  // ─── DOWNLOAD BOARDING PASS ────────────────────────────────────────────────

  async downloadBoardingPass({ outputDir }) {
    const page = this.page;

    fs.mkdirSync(outputDir, { recursive: true });

    this.logger.info('downloadBoardingPass: waiting for boarding pass page to settle');
    await randomDelay(2000, 3000);

    await this._dismissModals(page);
    await randomDelay(500, 900);

    // Full trace so we know exactly what download/print buttons are on this page
    await this._tracePageUI(page, 'downloadBoardingPass:before-click');

    const currentUrl = page.url();
    this.logger.info({ url: currentUrl }, 'downloadBoardingPass: current page URL');

    const client = await page.createCDPSession();
    await client.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: outputDir,
      eventsEnabled: true,
    }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: setDownloadBehavior failed (non-fatal)'));
    this.logger.info({ outputDir }, 'downloadBoardingPass: download behavior configured');

    const newPagePromise = new Promise(resolve => {
      this.browser.once('targetcreated', async (target) => {
        if (target.type() === 'page') resolve(await target.page());
      });
    });

    const beforeFiles = new Set(fs.readdirSync(outputDir));

    // Human warmup
    await page.evaluate(() => window.scrollBy({ top: 200, behavior: 'smooth' }));
    await randomDelay(600, 1000);
    await page.evaluate(() => window.scrollBy({ top: -200, behavior: 'smooth' }));
    await randomDelay(500, 800);
    try {
      const vp = page.viewport() || { width: 1366, height: 768 };
      for (let i = 0; i < 3; i++) {
        await page.mouse.move(
          Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
          Math.floor(vp.height * 0.2 + Math.random() * vp.height * 0.4),
          { steps: 10 + Math.floor(Math.random() * 12) }
        );
        await randomDelay(250, 500);
      }
    } catch (_) {}

    const downloadSelectors = [
      'button::-p-text(Download Boarding Pass)',
      'a::-p-text(Download Boarding Pass)',
      '[class*="download" i]::-p-text(Boarding Pass)',
      'button::-p-text(Print Boarding Pass)',
      'a::-p-text(Print Boarding Pass)',
      'button::-p-text(Download All)',
      'button::-p-text(Download)',
      'a[href*="boarding-pass"]',
      'a[href*="boardingpass"]',
      '[aria-label*="Download Boarding Pass" i]',
      '[aria-label*="boarding pass" i]',
      'button[class*="boarding" i]',
      'a[class*="boarding" i]',
    ];

    this.logger.info({ total: downloadSelectors.length }, 'downloadBoardingPass: scanning for download button');

    let clicked = false;
    for (let i = 0; i < downloadSelectors.length; i++) {
      const sel = downloadSelectors[i];
      this.logger.info({ index: i + 1, total: downloadSelectors.length, selector: sel }, 'downloadBoardingPass: trying selector');
      try {
        await page.waitForSelector(sel, { timeout: 4000, visible: true });
        const elInfo = await page.$eval(sel, el => ({
          tag: el.tagName,
          text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
          href: el.href || '',
          cls: (el.className || '').slice(0, 80),
          rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
        })).catch(() => ({}));
        this.logger.info({ selector: sel, element: elInfo }, 'downloadBoardingPass: FOUND — scrolling and clicking');
        await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 900);
        await this._moveToElement(page, sel);
        await randomDelay(300, 600);
        await page.click(sel);
        this.logger.info({ selector: sel }, 'downloadBoardingPass: clicked OK');
        clicked = true;
        break;
      } catch (_) {
        this.logger.info({ selector: sel }, 'downloadBoardingPass: not found, trying next');
      }
    }

    if (!clicked) {
      // Final trace on failure so we can see exactly what was on screen
      await this._tracePageUI(page, 'downloadBoardingPass:all-selectors-failed');
      this.logger.error({ tried: downloadSelectors }, 'downloadBoardingPass: all selectors exhausted');
      throw new Error('downloadBoardingPass: Download Boarding Pass button not found');
    }

    // Trace after click — log any dialog/popup that appeared
    await randomDelay(800, 1200);
    await this._tracePageUI(page, 'downloadBoardingPass:after-click');

    // ── Strategy 1: Direct file download ────────────────────────────────────
    this.logger.info('downloadBoardingPass: polling for downloaded PDF file');
    const pdfFile = await this._waitForNewPdf(outputDir, beforeFiles, 20000);
    if (pdfFile) {
      this.logger.info({ filePath: pdfFile }, 'downloadBoardingPass: PDF file download detected');
      return pdfFile;
    }

    // ── Strategy 2: New tab ──────────────────────────────────────────────────
    this.logger.info('downloadBoardingPass: no direct download — checking for new tab');
    let boardingPassPage = null;
    try {
      boardingPassPage = await Promise.race([
        newPagePromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);
    } catch (_) {}

    if (boardingPassPage) {
      this.logger.info({ url: boardingPassPage.url() }, 'downloadBoardingPass: new tab opened');
      await randomDelay(2000, 3000);
      await this._tracePageUI(boardingPassPage, 'downloadBoardingPass:new-tab');
      const filePath = await this._printPageToPdf(boardingPassPage, outputDir);
      await boardingPassPage.close().catch(() => {});
      return filePath;
    }

    // ── Strategy 3: Print current page ──────────────────────────────────────
    this.logger.info('downloadBoardingPass: no new tab — printing current page to PDF');
    return await this._printPageToPdf(page, outputDir);
  }

  async _waitForNewPdf(outputDir, beforeFiles, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await randomDelay(500, 500);
      const nowFiles = fs.readdirSync(outputDir);
      for (const f of nowFiles) {
        if (beforeFiles.has(f)) continue;
        const lower = f.toLowerCase();
        if (lower.endsWith('.pdf') || lower.endsWith('.crdownload')) {
          const fullPath = path.join(outputDir, f);
          if (lower.endsWith('.crdownload')) {
            this.logger.info({ file: f }, 'downloadBoardingPass: .crdownload detected — waiting for completion');
            const pdfPath = fullPath.replace(/\.crdownload$/, '');
            const crDeadline = Date.now() + 15000;
            while (Date.now() < crDeadline) {
              await randomDelay(1000, 1000);
              if (fs.existsSync(pdfPath)) return pdfPath;
            }
          } else {
            return fullPath;
          }
        }
      }
    }
    return null;
  }

  async _printPageToPdf(page, outputDir) {
    this.logger.info('downloadBoardingPass: printing page to PDF');

    await page.evaluate(() => {
      const style = document.createElement('style');
      style.textContent = [
        '@page { margin: 0.197in !important; }',
        '* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }',
        'body { margin: 0 !important; padding: 0 !important; }',
        '[class*="header" i]:not([class*="boarding" i]) { display: none !important; }',
        '[class*="footer" i]:not([class*="boarding" i]) { display: none !important; }',
        '[class*="nav" i] { display: none !important; }',
        '[class*="cookie" i], [class*="banner" i] { display: none !important; }',
      ].join('\n');
      document.head.appendChild(style);
    }).catch(() => {});

    const bpClient = await page.createCDPSession();
    const pdfData = await bpClient.send('Page.printToPDF', {
      printBackground: true,
      format: 'A4',
      marginTop: 0.197,
      marginBottom: 0.197,
      marginLeft: 0.197,
      marginRight: 0.197,
      preferCSSPageSize: false,
      scale: 1,
    });

    const fileName = `boarding-pass-${Date.now()}.pdf`;
    const filePath = path.join(outputDir, fileName);
    fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
    this.logger.info({ filePath }, 'downloadBoardingPass: PDF saved via printToPDF');
    return filePath;
  }
}

module.exports = AirIndiaAirline;
module.exports.AlreadyCheckedInError = AlreadyCheckedInError;
