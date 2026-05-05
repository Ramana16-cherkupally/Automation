const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');

const INDIGO_PNR_ERROR_RE = /error in fetching pnr/i;

class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}

class IndigoAirline extends BaseAirline {
  static get useRealBrowser() {
    return true;
  }

  get name() {
    return 'indigo';
  }

  async openSite() {
    if (!this.page) {
      if (!this.browser) {
        const err = new Error('openSite: browser not initialized');
        this.logger.error(err.message);
        throw err;
      }
      this.page = await this.browser.newPage();
    }

    try {
      await this._setupAdBlocking(this.page);
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: ad-blocking setup failed (non-fatal)');
    }

    // Pre-set IndiGo cookie-consent cookies so OneTrust/notification banners never appear.
    // These must be set before navigation so the page reads them on first load.
    const consentDate = new Date().toISOString();
    await this.page.setCookie(
      { name: 'OptanonAlertBoxClosed', value: consentDate, domain: '.goindigo.in', path: '/' },
      {
        name: 'OptanonConsent',
        value: `isGpcEnabled=0&datestamp=${encodeURIComponent(consentDate)}&version=6.31.0&isIABGlobal=false&hosts=&interactionCount=1&landingPath=NotLandingPage&groups=C0001%3A1%2CC0002%3A1%2CC0003%3A1%2CC0004%3A1`,
        domain: '.goindigo.in',
        path: '/',
      },
      { name: 'showCookieBanner', value: 'false', domain: '.goindigo.in', path: '/' },
    ).catch(e => this.logger.warn({ err: e.message }, 'openSite: setCookie failed (non-fatal)'));

    try {
      await this.page.goto('https://www.goindigo.in/web-check-in.html', {
        waitUntil: 'networkidle2',
        timeout: 60000,
      });
    } catch (e) {
      this.logger.error({ err: e.message }, 'openSite: navigation to web-check-in.html failed');
      throw e;
    }

    try {
      await this.humanWarmup();
    } catch (e) {
      this.logger.warn({ err: e.message }, 'openSite: humanWarmup failed (non-fatal)');
    }
  }

  // Primary: @cliqz/adblocker-puppeteer — same engine as uBlock Origin (EasyList + EasyPrivacy),
  // blocks 100k+ ad/tracker patterns and keeps filter lists updated automatically.
  // Fallback: CDP Network.setBlockedURLs with a curated manual list if the engine fails.
  async _setupAdBlocking(page) {
    try {
      const { PuppeteerBlocker } = require('@cliqz/adblocker-puppeteer');
      const blocker = await PuppeteerBlocker.fromPrebuiltAdsAndTracking(fetch);
      await blocker.enableBlockingInPage(page);
      this.logger.info('ad-blocking: @cliqz/adblocker-puppeteer active (EasyList + EasyPrivacy)');
      return;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'ad-blocking: @cliqz engine failed — using Network.setBlockedURLs fallback');
    }
    let client = null;
    try {
      client = await page.createCDPSession();
      await client.send('Network.enable');
      await client.send('Network.setBlockedURLs', {
        urls: [
          '*doubleclick.net*', '*googleadservices.com*', '*googlesyndication.com*',
          '*adservice.google.com*', '*amazon-adsystem.com*', '*google-analytics.com*',
          '*googletagmanager.com*', '*connect.facebook.net*', '*hotjar.com*',
          '*criteo.com*', '*outbrain.com*', '*taboola.com*', '*rubiconproject.com*',
          '*demdex.net*', '*omtrdc.net*', '*adobedtm.com*', '*mookie1.com*',
          '*adsrvr.org*', '*adnxs.com*', '*bidswitch.net*', '*openx.net*',
          '*pubmatic.com*', '*moatads.com*', '*scorecardresearch.com*',
        ],
      });
      this.logger.info('ad-blocking: Network.setBlockedURLs fallback active');
    } catch (e2) {
      this.logger.warn({ err: e2.message }, 'ad-blocking: setup failed (non-fatal)');
    } finally {
      if (client) await client.detach().catch(() => {});
    }
  }

  async humanWarmup() {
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

  // page.viewport() returns null in puppeteer-real-browser — read actual dimensions from the DOM
  async _realViewport() {
    return this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
      .catch(() => ({ w: 1280, h: 800 }));
  }

  // Moves mouse to the element's bounding box and fires a real physical click.
  // el.click() dispatches only a synthetic click event with no pointer-event chain (no
  // mouseover → mousedown → mouseup sequence) — that pattern is flagged by Akamai.
  async _humanClick(el) {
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

  // Types with variable inter-keystroke delay to match human rhythm.
  // keyboard.type(str, { delay: N }) uses a fixed interval per character — detectable by Akamai.
  async _humanType(value) {
    for (const ch of value) {
      await this.page.keyboard.type(ch);
      await randomDelay(100, 260);
    }
  }

  async _capturePageSnapshot(page) {
    return page.evaluate(() => ({
      url: window.location.href,
      title: document.title,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
      visibleErrors: Array.from(document.querySelectorAll(
        '[class*="error" i], [class*="alert" i], [class*="warning" i], [role="alert"]'
      )).filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).map(el => (el.innerText || '').trim().slice(0, 150)),
    })).catch(() => ({}));
  }

  // Capture form-level error messages (validation errors, invalid credentials, etc)
  async _captureFormErrors(page) {
    try {
      const errorText = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // Look for common error message selectors
        const errorSelectors = [
          '.error-message', '.error-text', '.validation-error', '.form-error',
          '.alert-danger', '.alert-error', '[role="alert"]',
          '[class*="error-message"]', '[class*="error-text"]', '[class*="validation"]',
          'span[style*="color:red"]', 'p[style*="color:red"]',
        ];

        for (const sel of errorSelectors) {
          const els = Array.from(document.querySelectorAll(sel)).filter(el => isVisible(el));
          for (const el of els) {
            const text = (el.innerText || el.textContent || '').trim();
            if (text.length > 5) return text.slice(0, 300);
          }
        }

        return null;
      });

      return errorText;
    } catch (e) {
      return null;
    }
  }

  // Detect and capture error popup messages (session expired, something went wrong, invalid credentials, etc)
  async _detectErrorPopup(page) {
    try {
      const errorInfo = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // 1. Look for modal/dialog/popup error messages
        const popups = Array.from(document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="alert"], ' +
          '.modal, .popup, .toast, .alert, .error, .message, ' +
          '[class*="modal"], [class*="popup"], [class*="dialog"], [class*="alert"], ' +
          '[class*="toast"], [class*="error"], [class*="message"], [class*="overlay"]'
        )).filter(el => isVisible(el));

        // 2. Also look for error text/messages in common locations
        const errorTexts = Array.from(document.querySelectorAll(
          '.error-message, .error-text, .validation-error, .alert-danger, ' +
          '[class*="error-message"], [class*="error-text"], [class*="validation"], ' +
          '[class*="invalid"], span[style*="color:red"], span[style*="color: red"]'
        )).filter(el => isVisible(el) && (el.innerText || '').trim().length > 0);

        const allElements = [...popups, ...errorTexts];
        if (allElements.length === 0) return null;

        // Extract error message from all elements
        const errorMessages = allElements
          .map(el => {
            const innerText = (el.innerText || '').trim();
            const textContent = (el.textContent || '').trim();
            const message = innerText || textContent;
            return {
              text: message.slice(0, 500),  // capture more content
              classes: el.className,
              role: el.getAttribute('role'),
              tag: el.tagName,
              type: popups.includes(el) ? 'popup' : 'inline-error',
            };
          })
          .filter(m => m.text.length > 10);  // filter out very short messages

        return errorMessages.length > 0 ? errorMessages[0] : null;
      });

      if (errorInfo) {
        this.logger.error({ errorInfo }, 'findBooking: ERROR MESSAGE DETECTED — capturing details');
        return errorInfo;  // return the error info, not just true/false
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  async findBooking({ pnr, lastName }) {
    // Validate inputs
    if (!pnr || !lastName) {
      const err = new Error('findBooking: pnr and lastName are required');
      this.logger.error(err.message);
      throw err;
    }

    this._lastPnr = pnr;
    this._lastLastName = lastName;
    const page = this.page;

    // Validate page
    if (!page) {
      const err = new Error('findBooking: page not initialized');
      this.logger.error(err.message);
      throw err;
    }

    const isEmail = /@/.test(lastName);
    const MAX_ATTEMPTS = 3;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        this.logger.warn({ attempt, pnr }, 'findBooking retry: re-navigating to check-in form');
        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2', timeout: 60000,
        }).catch(e => this.logger.warn({ err: e.message }, 'findBooking retry: navigation warning'));
        await this.humanWarmup();
      }

      try {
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

        // Don't wait full 60s for navigation — check for error popups immediately (every 1s for first 10s)
        // This allows us to detect and retry quickly instead of waiting for timeout
        let navigationComplete = false;
        let errorDetected = false;
        const navigationStartTime = Date.now();
        const maxWaitMs = 10000; // Only wait max 10s instead of 60s for early error detection

        while (Date.now() - navigationStartTime < maxWaitMs && !navigationComplete && !errorDetected) {
          await randomDelay(1000, 1000); // Check every 1s

          // Check for error popups immediately — don't wait for full navigation
          const errorPopup = await this._detectErrorPopup(page);
          if (errorPopup) {
            this.logger.error({ popup: errorPopup }, 'findBooking: ERROR POPUP DETECTED EARLY — retrying immediately');
            errorDetected = true;
            throw new Error(`IndiGo: error popup detected — ${errorPopup.text.slice(0, 200)}`);
          }

          // Check if URL changed (navigation happened)
          const currentUrl = page.url();
          if (!currentUrl.includes('web-check-in.html')) {
            navigationComplete = true;
            this.logger.info({ url: currentUrl }, 'findBooking: navigation detected');
          }
        }

        if (!navigationComplete && !errorDetected) {
          this.logger.warn('No full navigation after submit (waited 10s) — likely an SPA update, continuing.');
          await randomDelay(1500, 2500);
        }

        const postSubmit = await this._capturePageSnapshot(page);
        this.logger.info({ postSubmit }, 'findBooking: post-submit page state');

        if (INDIGO_PNR_ERROR_RE.test(postSubmit.text || '')) {
          throw new Error(`IndiGo: "Error in fetching PNR details" — PNR ${pnr} not found with provided credentials`);
        }
        if (postSubmit.url && postSubmit.url.includes('web-check-in.html')) {
          // Page stayed on form — check for error messages on form
          const formError = await this._captureFormErrors(page);

          // Also capture any visible error/alert elements for better diagnostics
          const pageErrors = await page.evaluate(() => {
            const errorEls = Array.from(document.querySelectorAll(
              '[role="alert"], [class*="error"], [class*="alert"], [class*="toast"], [class*="message"]'
            ));
            return errorEls
              .filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && (el.innerText || '').trim().length > 0;
              })
              .map(el => ({ text: (el.innerText || '').trim().slice(0, 200), tag: el.tagName, cls: el.className }))
              .slice(0, 5);
          }).catch(() => []);

          if (formError || pageErrors.length > 0) {
            this.logger.error({ formError, pageErrors }, 'findBooking: error message(s) captured');
            const errorMsg = formError || (pageErrors[0]?.text || 'Unknown error');
            throw new Error(`IndiGo: form error — ${errorMsg.slice(0, 200)}`);
          }

          throw new Error(`IndiGo: page stayed on form after submit — PNR ${pnr} credentials rejected or check-in window not open`);
        }

        this.logger.info('findBooking: form submitted. Page should now show booking details.');
        return;
      } catch (err) {
        const isErrorPopup = err.message && err.message.includes('error popup');
        const isSessionExpired = err.message && (err.message.includes('session') || err.message.includes('Session'));
        const isInvalidCredentials = err.message && /incorrect|invalid.*detail|verify your booking|error in fetching pnr|pnr.*not found/i.test(err.message);

        this.logger.error({
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          err: err.message,
          errorType: isErrorPopup ? 'popup' : isSessionExpired ? 'session' : isInvalidCredentials ? 'invalid-credentials' : 'other',
        }, 'findBooking: attempt failed');

        // 🔴 INVALID CREDENTIALS: Fail immediately, no retry
        if (isInvalidCredentials) {
          this.logger.error({ pnr, attempt, reason: 'Invalid credentials detected' }, 'findBooking: invalid credentials - not retrying');
          throw err;
        }

        if (attempt >= MAX_ATTEMPTS) {
          this.logger.error({ pnr, lastAttempt: attempt }, 'findBooking: max attempts exhausted');
          throw err;
        }

        // Capture error screenshot for critical errors (popup, form error, session expired)
        if (isErrorPopup || isSessionExpired) {
          const errorScreenshotType = isErrorPopup ? 'popup' : 'session-expired';
          await this._captureErrorScreenshot(this._currentRunId, `findBooking-${errorScreenshotType}-attempt${attempt}`).catch(() => {});
        }

        // Error popup detected early — retry immediately with minimal delay
        // Form submission failed — wait slightly longer before retry
        let delayTime = isErrorPopup ? 1000 : 3000 + attempt * 2000;

        this.logger.warn({
          attempt,
          nextRetryIn: delayTime,
          reason: isErrorPopup ? 'error popup — retrying immediately' : isSessionExpired ? 'session timeout' : 'form submission failed',
        }, 'findBooking: retrying');
        await randomDelay(delayTime, delayTime + 1000);
      }
    }
  }

  async findAndType(selectors, value, label, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    this.logger.info({ label, total: selectors.length, attempt, maxAttempts: MAX_ATTEMPTS }, 'selector-scan: findAndType start');
    try {
      for (let i = 0; i < selectors.length; i++) {
        const sel = selectors[i];
        this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
        const el = await this.page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — filling');
          await this._humanClick(el);
          await this._humanType(value);
          this.logger.info({ label, selector: sel }, 'selector-scan: filled OK');
          return;
        }
        this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
      }
      const err = new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
      this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors failed');
      throw err;
    } catch (err) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `findAndType: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 1000));
        return this.findAndType(selectors, value, label, attempt + 1);
      }
      throw err;
    }
  }

  async clickFirst(selectors, label) {
    this.logger.info({ label, total: selectors.length }, 'selector-scan: clickFirst start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ label, index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ label, selector: sel }, 'selector-scan: FOUND — clicking');
        await this._humanClick(el);
        this.logger.info({ label, selector: sel }, 'selector-scan: clicked OK');
        return;
      }
      this.logger.info({ label, selector: sel }, 'selector-scan: not found, trying next');
    }
    const err = new Error(`Could not locate ${label}. Tried: ${selectors.join(' | ')}`);
    this.logger.error({ label, tried: selectors }, 'selector-scan: all selectors failed');
    throw err;
  }

  async tryClick(selectors) {
    this.logger.info({ total: selectors.length }, 'selector-scan: tryClick start');
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      this.logger.info({ index: i + 1, total: selectors.length, selector: sel }, 'selector-scan: trying');
      const el = await this.page.$(sel).catch(() => null);
      if (el) {
        this.logger.info({ selector: sel }, 'selector-scan: FOUND — clicking');
        await this._humanClick(el);
        return true;
      }
      this.logger.info({ selector: sel }, 'selector-scan: not found, trying next');
    }
    this.logger.info({ tried: selectors }, 'selector-scan: optional toggle not found (non-fatal)');
    return false;
  }

  // Dismiss add-on / upsell modals IndiGo shows after clicking View Boarding Pass.
  // Only clicks explicit rejection buttons — never Continue / Add / Buy.
  async _dismissAddonModals(page, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const dismissSelectors = [
        'button::-p-text(No Thanks)',
        'button::-p-text(No, Thanks)',
        'a::-p-text(No Thanks)',
        'button::-p-text(Skip)',
        'a::-p-text(Skip)',
        '[aria-label="Close"]',
        '[aria-label="close"]',
        'button[class*="close"]',
        '[class*="modal"] [class*="close"]',
        '[class*="popup"] [class*="close"]',
        '[class*="overlay"] [class*="close"]',
      ];
      for (const sel of dismissSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, '_dismissAddonModals: closing add-on modal/offer');
          await el.click().catch(() => {});
          await new Promise(r => setTimeout(r, 700 + Math.random() * 400));
          return;
        }
      }
      this.logger.info('_dismissAddonModals: no add-on modal detected');
    } catch (err) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, err: err.message }, `_dismissAddonModals: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 1000));
        return this._dismissAddonModals(page, attempt + 1);
      }
      this.logger.error({ err: err.message }, '_dismissAddonModals: failed after all retries (non-fatal)');
    }
  }

  // After scrollIntoView repositions an element, reads its live viewport coordinates
  // and moves the mouse there with smooth steps — cursor lands exactly on the target.
  async _moveToElement(page, sel) {
    try {
      const box = await page.$eval(sel, el => {
        const r = el.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
      });
      const x = Math.round(box.cx + (Math.random() - 0.5) * Math.min(box.w * 0.25, 8));
      const y = Math.round(box.cy + (Math.random() - 0.5) * Math.min(box.h * 0.25, 5));
      await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 15) });
      return { x, y };
    } catch (_) { return null; }
  }

  // Captures available action buttons on the page for logging/diagnostics
  async _captureAvailableButtons(page) {
    try {
      return await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .filter(el => isVisible(el))
          .map(el => ({
            text: (el.innerText || '').trim().substring(0, 100),
            tag: el.tagName.toLowerCase(),
            classes: el.className,
          }))
          .slice(0, 20);
        return buttons;
      });
    } catch (_) {
      return [];
    }
  }

  // Detects the current visible segment's check-in state using element classes,
  // not full body text, so the active tab always drives the result.
  async _detectSegmentState(page, label, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const state = await page.evaluate(() => {
        const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

        // isClosed: visible banner carries the checkinClosed class
        const isClosed = Array.from(document.querySelectorAll('[class*="checkin-status"], [class*="webcheckin-infoalert"]'))
          .some(el => isVisible(el) && el.className.includes('checkinClosed'));

        // isAlreadyDone: visible card area mentions check-in done / boarding pass generated
        const cardEl = document.querySelector('[class*="flight-card"], [class*="booking-card"], [class*="checkin-card"], main') || document.body;
        const cardText = cardEl.innerText || '';
        const isAlreadyDone = /check-?in\s+done/i.test(cardText) || /boarding\s+pass\s+generated/i.test(cardText);

        // hasViewBoardingPass: a visible button/link with that exact text
        const hasViewBoardingPass = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .some(el => isVisible(el) && /view\s+boarding\s+pass/i.test(el.innerText || ''));

        // hasCheckInButton: a visible button/link with "Check-in" or "CHECK-IN" text
        const hasCheckInButton = Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .some(el => isVisible(el) && /check-?in\b/i.test(el.innerText || ''));

        return { isClosed, isAlreadyDone, hasViewBoardingPass, hasCheckInButton };
      });

      this.logger.info({ label, ...state, attempt }, 'checkIn: segment state detected');
      return state;
    } catch (e) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: e.message }, `_detectSegmentState: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 500));
        return this._detectSegmentState(page, label, attempt + 1);
      }
      this.logger.warn({ label, err: e.message }, '_detectSegmentState: failed after all retries (non-fatal)');
      return { isClosed: false, isAlreadyDone: false, hasViewBoardingPass: false, hasCheckInButton: false };
    }
  }

  // ─── RETURN JOURNEY CLICKER ────────────────────────────────────────────────
  // Directly clicks the return journey tab (2nd tab in journey wrapper).
  // Returns true if successfully clicked.
  async _clickReturnJourney(page) {
    if (!page) {
      this.logger.error('_clickReturnJourney: page not initialized');
      return false;
    }

    try {
      const result = await page.evaluate(() => {
        const txt = t => (t || '').replace(/\s+/g, ' ').trim().slice(0, 60);

        const wrapper = document.querySelector('.flight-journey-tab-wrapper') ||
                        document.querySelector('[class*="flight-journey-tab-wrapper"]');
        if (wrapper && wrapper.children.length >= 2) {
          const returnTab = wrapper.children[1];
          returnTab.click();
          return { clicked: true, method: 'flight-journey-tab-wrapper', tab: 'return', text: txt(returnTab.innerText) };
        }

        const fallbackWrappers = ['[class*="journey-tab-container"]', '[class*="segment-tab-container"]', '[class*="flight-tab-container"]'];
        for (const wSel of fallbackWrappers) {
          const w = document.querySelector(wSel);
          if (w && w.children.length >= 2) {
            const returnTab = w.children[1];
            returnTab.click();
            return { clicked: true, method: wSel, tab: 'return', text: txt(returnTab.innerText) };
          }
        }
        return { clicked: false };
      });

      if (result.clicked) {
        this.logger.info({ tab: result.tab, text: result.text }, 'checkIn: clicked return journey tab');
        return true;
      } else {
        this.logger.warn('checkIn: could not locate return journey tab');
        return false;
      }
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn: return journey click failed (non-fatal)');
      return false;
    }
  }

  // ─── SEGMENT SWITCHER ───────────────────────────────────────────────────────
  // Clicks the NON-active child tab inside flight-journey-tab-wrapper.
  // The wrapper holds exactly 2 children (left = outbound, right = return).
  // Returns true if a tab was found and clicked.
  async _switchToOtherSegment(page, attempt = 1) {
    const MAX_ATTEMPTS = 3;
    try {
      const result = await page.evaluate(() => {
        const txt = t => (t || '').replace(/\s+/g, ' ').trim().slice(0, 60);

        // PRIMARY: use the exact wrapper class confirmed in logs
        const wrapper = document.querySelector('.flight-journey-tab-wrapper') ||
                        document.querySelector('[class*="flight-journey-tab-wrapper"]');
        if (wrapper && wrapper.children.length >= 2) {
          const children = Array.from(wrapper.children);
          // Detect active child by class keywords; default to first being active
          let activeIdx = 0;
          for (let i = 0; i < children.length; i++) {
            const cls = children[i].className || '';
            if (cls.includes('active') || cls.includes('selected') || cls.includes('current')) {
              activeIdx = i;
              break;
            }
          }
          const targetIdx = activeIdx === 0 ? 1 : 0;
          const target = children[targetIdx];
          target.click();
          return {
            clicked: true,
            method: 'flight-journey-tab-wrapper child',
            activeIdx,
            targetIdx,
            text: txt(target.innerText),
            targetClass: target.className,
          };
        }

        // FALLBACK: look for elements directly inside any journey/segment tab container
        const fallbackWrappers = [
          '[class*="journey-tab-container"]',
          '[class*="segment-tab-container"]',
          '[class*="flight-tab-container"]',
          '[class*="tab-wrapper"]',
        ];
        for (const wSel of fallbackWrappers) {
          const w = document.querySelector(wSel);
          if (w && w.children.length >= 2) {
            const ch = Array.from(w.children);
            const target = ch[1]; // second tab
            target.click();
            return { clicked: true, method: wSel, targetIdx: 1, text: txt(target.innerText), targetClass: target.className };
          }
        }

        return { clicked: false };
      });

      if (result.clicked) {
        this.logger.info({ ...result, attempt }, 'checkIn: switched to other segment tab');
      } else {
        this.logger.warn({ attempt }, 'checkIn: could not locate segment tab children to click');
      }
      return result.clicked;
    } catch (e) {
      if (attempt < MAX_ATTEMPTS) {
        this.logger.warn({ attempt, maxAttempts: MAX_ATTEMPTS, err: e.message }, `_switchToOtherSegment: retrying (${attempt}/${MAX_ATTEMPTS})`);
        await new Promise(r => setTimeout(r, 500));
        return this._switchToOtherSegment(page, attempt + 1);
      }
      this.logger.warn({ err: e.message }, '_switchToOtherSegment: failed after all retries (non-fatal)');
      return false;
    }
  }

  // ─── VIEW BOARDING PASS / CHECK-IN CLICKER ─────────────────────────────────
  // Scans for "View Boarding Pass" or "Check-in" button on the current segment and clicks it.
  // Returns true on success, false if not found.
  async _clickViewBoardingPass(page, retryCount = 0) {
    const maxRetries = 3;
    const selectors = [
      'button::-p-text(View Boarding Pass)',
      'a::-p-text(View Boarding Pass)',
      'button::-p-text(view boarding pass)',
      'a::-p-text(view boarding pass)',
      '[class*="viewBoardingPass"]',
      '[class*="view-boarding-pass"]',
      'button[data-testid*="boarding"]',
      'a[data-testid*="boarding"]',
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

    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      try {
        await page.waitForSelector(sel, { timeout: 4000, visible: true });
        this.logger.info({ index: i + 1, total: selectors.length, selector: sel }, 'checkIn: button FOUND — scrolling into view');
        await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 800);
        const coords = await this._moveToElement(page, sel);
        await randomDelay(400, 900);
        if (coords) {
          await page.mouse.click(coords.x, coords.y);
        } else {
          await page.click(sel);
        }
        this.logger.info({ index: i + 1, selector: sel }, 'checkIn: button clicked OK');
        try {
          const vp = page.viewport() || { width: 1366, height: 768 };
          await page.mouse.move(
            Math.floor(vp.width * 0.3 + Math.random() * vp.width * 0.4),
            Math.floor(vp.height * 0.4 + Math.random() * vp.height * 0.2),
            { steps: 8 + Math.floor(Math.random() * 12) }
          );
        } catch (_) {}
        return true;
      } catch (_) {}
    }

    if (retryCount < maxRetries) {
      this.logger.info({ attempt: retryCount + 1, maxRetries }, 'checkIn: button not found — retrying immediately');
      await randomDelay(1500, 2500);
      return this._clickViewBoardingPass(page, retryCount + 1);
    }

    this.logger.warn({ tried: selectors, totalAttempts: retryCount + 1 }, 'checkIn: no Check-in or View Boarding Pass button found after all retries');
    return false;
  }

  async checkIn({ seatPreference, isGoingJourney = true, isReturnJourney = false, passenger } = {}) {
    const page = this.page;

    // Validate page exists
    if (!page) {
      const err = new Error('checkIn: page not initialized');
      this.logger.error(err.message);
      throw err;
    }

    // Initialize retry flags once per checkIn call
    if (!this._checkinRetryDepth) {
      this._checkinRetryDepth = 0;
      this._returnJourneyAttempted = false;
    }
    this._checkinRetryDepth++;
    if (this._checkinRetryDepth > 3) {
      const err = new Error('checkIn: max retry depth exceeded — possible infinite loop');
      this.logger.error(err.message);
      throw err;
    }

    // Handle passenger selection if specified
    if (passenger) {
      this.logger.info({ passenger }, 'checkIn: selecting specific passenger');
      try {
        const passengerClicked = await page.evaluate((passengerName) => {
          const passengers = Array.from(document.querySelectorAll('[class*="passenger"]'));
          for (let i = 0; i < passengers.length; i++) {
            const pax = passengers[i];
            const text = pax.innerText || '';
            if (text.toUpperCase().includes(passengerName.toUpperCase())) {
              const arrow = pax.querySelector('i.sky-icons.icon-accordion-left-24, [class*="arrow"], [class*="chevron"]');
              if (arrow) {
                arrow.click();
                return true;
              }
              pax.click();
              return true;
            }
          }
          return false;
        }, passenger).catch(() => false);

        if (passengerClicked) {
          this.logger.info({ passenger }, 'checkIn: passenger selected');
          this._selectedPassenger = passenger;
        } else {
          this.logger.warn({ passenger }, 'checkIn: passenger not found');
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'checkIn: passenger selection error');
      }
    }

    // ── JOURNEY SELECTION: Respect the command parameters ────────────────────────
    // If ONLY return journey requested (isReturnJourney=true, isGoingJourney=false)
    // → Click return journey tab DIRECTLY when page opens
    // If ONLY going journey requested (isGoingJourney=true, isReturnJourney=false)
    // → Process going journey (default)
    // If BOTH requested → Process going first, then return

    if (isReturnJourney && !isGoingJourney) {
      // Only return journey - click tab directly
      this.logger.info('checkIn: isReturnJourney=true (only) — clicking return journey tab when page opens');
    } else if (isGoingJourney) {
      this.logger.info('checkIn: isGoingJourney=true — processing going journey');
    }

    this.logger.info('checkIn: waiting for SPA to render booking details');
    await randomDelay(2000, 3500);

    // Scroll down to reveal booking details — use wheel events, not window.scrollBy
    this.logger.info('checkIn: performing human-like scroll and mouse warmup');
    await page.mouse.wheel({ deltaY: 350 });
    await randomDelay(900, 1500);
    await page.mouse.wheel({ deltaY: -120 });
    await randomDelay(600, 1100);

    // Mouse warmup: use real viewport dimensions (page.viewport() returns null in real-browser)
    try {
      const { w, h } = await this._realViewport();
      for (let i = 0; i < 7; i++) {
        const x = Math.floor(w * 0.2 + Math.random() * w * 0.6);
        const y = Math.floor(h * 0.15 + Math.random() * h * 0.35);
        await page.mouse.move(x, y, { steps: 14 + Math.floor(Math.random() * 20) });
        await randomDelay(250, 650);
      }
    } catch (_) {}

    // Scroll back to top so tabs and View Boarding Pass button are visible
    await page.mouse.wheel({ deltaY: -9999 });
    await randomDelay(500, 900);

    // Wait for actual booking content to appear before scanning state.
    // A blind randomDelay is not enough — the SPA may still be rendering.
    // If nothing appears in 12s, log what the page shows so we can diagnose Akamai blocks.
    const BOOKING_SELECTORS =
      '[class*="flight-card"], [class*="booking-card"], [class*="checkin-card"], ' +
      '[class*="flight-journey"], [class*="checkin-status"], [class*="webcheckin"], ' +
      '[class*="segment"], button::-p-text(View Boarding Pass), button::-p-text(Check In)';
    const contentAppeared = await page.waitForSelector(BOOKING_SELECTORS, { timeout: 12000 })
      .then(() => true)
      .catch(() => false);

    if (!contentAppeared) {
      const pageSnip = await page.evaluate(() =>
        (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500)
      ).catch(() => '');
      this.logger.warn({ url: page.url(), pageSnip }, 'checkIn: booking content did not appear — possible Akamai block or session issue');
    }

    // ── RETURN JOURNEY ONLY: If command is isReturnJourney=true and isGoingJourney=false ──
    // Wait for page to open, then CHECK if return journey tab is available
    // If available, click it. If not available, just continue (don't error)
    if (isReturnJourney && !isGoingJourney) {
      this.logger.info('checkIn: page loaded — checking if return journey tab is available');
      await randomDelay(1500, 2500);
      const clickedReturn = await this._clickReturnJourney(page);
      if (clickedReturn) {
        this.logger.info('checkIn: return journey tab found and clicked successfully');
        await randomDelay(2000, 3500);
      } else {
        this.logger.warn('checkIn: return journey tab not available on this booking (one-way flight only) — continuing with going journey');
      }
    }

    // ── STEP 1: Detect segment check-in state ────────────────────────────────
    this.logger.info('checkIn: detecting segment check-in state');
    let state = await this._detectSegmentState(page, 'checkIn-active-segment');

    // ── RETURN JOURNEY STRICT CHECK: If return journey and no View Boarding Pass, close ─
    if (isReturnJourney && !state.hasViewBoardingPass) {
      const reason = 'isReturnJourney=true but View Boarding Pass button not available on return journey';
      this.logger.warn({ reason, state }, 'checkIn: return journey mode — closing browser');
      throw new AlreadyCheckedInError(reason);
    }

    if (!state.isClosed && !state.isAlreadyDone && !state.hasViewBoardingPass) {
      const snap = await this._capturePageSnapshot(page);
      this.logger.warn({ snap }, 'checkIn: page state is all-false — logging page snapshot for diagnosis');

      // "Error in fetching PNR details" means IndiGo can't find the booking — retrying with the same credentials won't help
      if (INDIGO_PNR_ERROR_RE.test(snap.text || '')) {
        this.logger.error({ url: snap.url, visibleErrors: snap.visibleErrors }, 'checkIn: IndiGo returned "Error in fetching PNR details" — PNR or email is incorrect');
        throw new Error(`IndiGo: "Error in fetching PNR details" on ${snap.url} — verify PNR and email are correct for this booking`);
      }
      if (snap.url && snap.url.includes('web-check-in.html')) {
        this.logger.error({ url: snap.url }, 'checkIn: still on form page — IndiGo rejected the submission (wrong credentials or check-in not open yet)');
        throw new Error('IndiGo: form submission rejected — page still on web-check-in.html. Verify PNR and email are correct and check-in window is open (48hr to 60min before departure)');
      }

      // SPA may still be rendering — wait and re-detect before proceeding to the normal flow
      this.logger.info('checkIn: all-false, no known error — waiting 5s and re-detecting state');
      await randomDelay(4500, 6000);
      const reState = await this._detectSegmentState(page, 'checkIn-re-detect');
      if (reState.isClosed || reState.isAlreadyDone || reState.hasViewBoardingPass) {
        state = reState;
        this.logger.info({ state }, 'checkIn: state resolved after wait');
      }
    }

    // ── STEP 2: Handle "Web Check-in : Closed" on current segment ─────────────
    if (state.isClosed) {
      // Return journey mode: close immediately if check-in is closed
      if (isReturnJourney) {
        const reason = 'isReturnJourney=true but Web check-in is CLOSED — no boarding pass available';
        this.logger.warn({ reason }, 'checkIn: return journey mode — closing browser');
        throw new AlreadyCheckedInError(reason);
      }

      this.logger.warn('checkIn: Web check-in is CLOSED for current segment — no View Boarding Pass available here');
      this.logger.info('checkIn: attempting to switch to the other segment tab');

      const switched = await this._switchToOtherSegment(page);
      if (switched) {
        await randomDelay(1500, 2500);
        const altState = await this._detectSegmentState(page, 'checkIn-other-segment');

        if (altState.isClosed) {
          this.logger.warn('checkIn: other segment is also CLOSED — Web check-in closed for all segments');
        }

        if (altState.hasViewBoardingPass) {
          this.logger.info('checkIn: View Boarding Pass found on other segment — clicking');
          const clicked = await this._clickViewBoardingPass(page);
          if (clicked) return;
        }

        if (altState.isAlreadyDone) {
          this.logger.warn('checkIn: Check-in already done on other segment — boarding passes already generated. Closing browser.');
          throw new AlreadyCheckedInError('Check-in already done — boarding passes already generated on other segment');
        }
      }

      // If we still see "View Boarding Pass" on the original segment (edge case), try it
      if (state.hasViewBoardingPass) {
        this.logger.info('checkIn: check-in closed but View Boarding Pass still visible on original segment — clicking');
        const clicked = await this._clickViewBoardingPass(page);
        if (clicked) return;
      }

      this.logger.warn('checkIn: Web check-in is closed and no View Boarding Pass found on any segment. Closing browser.');
      throw new AlreadyCheckedInError('Web check-in is closed — no boarding passes available');
    }

    // ── STEP 3: Handle "Check-in already done" (boarding pass generated) ───────
    if (state.isAlreadyDone) {
      // Return journey mode: if already done but no View Boarding Pass, close
      if (isReturnJourney && !state.hasViewBoardingPass) {
        const reason = 'isReturnJourney=true but check-in already done with no View Boarding Pass available';
        this.logger.warn({ reason }, 'checkIn: return journey mode — closing browser');
        throw new AlreadyCheckedInError(reason);
      }

      this.logger.info('checkIn: check-in already completed — boarding pass already generated');

      if (state.hasViewBoardingPass) {
        this.logger.info('checkIn: View Boarding Pass button visible — clicking to download');
        const clicked = await this._clickViewBoardingPass(page);
        if (clicked) return;
      }

      // Try other segment in case View Boarding Pass is there (only for going journey mode)
      if (!isReturnJourney) {
        this.logger.info('checkIn: trying other segment for View Boarding Pass');
        const switched = await this._switchToOtherSegment(page);
        if (switched) {
          await randomDelay(1500, 2500);
          const altState = await this._detectSegmentState(page, 'checkIn-other-segment-alreadydone');
          if (altState.hasViewBoardingPass) {
            const clicked = await this._clickViewBoardingPass(page);
            if (clicked) return;
          }
        }
      }

      const reason = isReturnJourney
        ? 'isReturnJourney=true but View Boarding Pass button not found on return journey'
        : 'check-in already done but View Boarding Pass not clickable anywhere';
      this.logger.warn('checkIn: closing browser — ' + reason);
      throw new AlreadyCheckedInError(reason);
    }

    // ── STEP 4: Normal flow — look for View Boarding Pass (needs check-in) ─────
    this.logger.info('checkIn: looking for View Boarding Pass / Check-in button on current segment');
    const clicked = await this._clickViewBoardingPass(page);
    if (clicked) return;

    // Return journey mode: close immediately if View Boarding Pass not found
    if (isReturnJourney) {
      const reason = 'isReturnJourney=true but View Boarding Pass button not found on return journey';
      this.logger.error({ reason }, 'checkIn: return journey mode — closing browser');
      throw new AlreadyCheckedInError(reason);
    }

    // Last attempt: switch to other segment and try there (going journey mode only)
    this.logger.info('checkIn: not found on current segment — trying other segment');
    const switched = await this._switchToOtherSegment(page);
    if (switched) {
      await randomDelay(1500, 2500);
      const finalState = await this._detectSegmentState(page, 'checkIn-other-segment-normal');
      const clickedAlt = await this._clickViewBoardingPass(page);
      if (clickedAlt) return;
    }

    this.logger.error('checkIn: View Boarding Pass button not found on any segment');

    // ── FALLBACK: If on going journey, try return journey before giving up ─────
    if (isGoingJourney && !this._returnJourneyAttempted) {
      this._returnJourneyAttempted = true;
      this.logger.info('checkIn: View Boarding Pass not found on going journey — FALLBACK: trying return journey');
      await randomDelay(1000, 2000);
      const clickedReturn = await this._clickReturnJourney(page);
      if (clickedReturn) {
        this.logger.info('checkIn: successfully switched to return journey — detecting state');
        await randomDelay(2000, 3500);
        // Re-detect state on return journey
        const returnState = await this._detectSegmentState(page, 'checkIn-return-journey-fallback');
        // Try clicking View Boarding Pass on return journey
        this.logger.info('checkIn: searching for View Boarding Pass on return journey');
        const clickedReturnVbp = await this._clickViewBoardingPass(page);
        if (clickedReturnVbp) {
          this.logger.info('checkIn: ✓ successfully clicked View Boarding Pass on return journey fallback');
          return;
        }
        this.logger.warn('checkIn: return journey does not have View Boarding Pass available');
      } else {
        this.logger.warn('checkIn: could not click return journey tab');
      }
      this.logger.warn('checkIn: return journey fallback failed — proceeding with form re-entry retry');
    }

    // Retry by going back to the check-in form and re-entering details
    this._checkinRetryCount = (this._checkinRetryCount || 0) + 1;
    if (this._lastPnr && this._checkinRetryCount <= 2) {
      // Capture error state before retrying
      await this._captureErrorScreenshot(this._currentRunId, `checkIn-vbp-not-found-attempt${this._checkinRetryCount}`).catch(() => {});

      this.logger.warn({ attempt: this._checkinRetryCount, maxAttempts: 3 }, 'checkIn: RETRY — navigating back to check-in form');
      try {
        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2', timeout: 60000,
        });
      } catch (e) {
        this.logger.warn({ err: e.message }, 'checkIn retry: navigation failed');
        throw e;
      }
      await this.humanWarmup();
      this.logger.info({ pnr: this._lastPnr, attempt: this._checkinRetryCount }, 'checkIn: re-entering booking details');
      try {
        await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
      } catch (e) {
        this.logger.error({ err: e.message }, 'checkIn retry: findBooking failed');
        throw e;
      }
      return this.checkIn({ seatPreference, isGoingJourney, isReturnJourney });
    }

    const errorMsg = `checkIn: View Boarding Pass not found after ${this._checkinRetryCount} retries (max 3 attempts)`;
    // Capture final error state before throwing
    await this._captureErrorScreenshot(this._currentRunId, 'checkIn-vbp-final-fail').catch(() => {});
    this.logger.error({ retryCount: this._checkinRetryCount, maxAttempts: 3 }, errorMsg);
    throw new Error(errorMsg);
  }

  async downloadBoardingPass({ outputDir }) {
    const page = this.page;
    const fs = require('fs');
    const path = require('path');
    let client = null;

    // Validate inputs
    if (!page) {
      const err = new Error('downloadBoardingPass: page not initialized');
      this.logger.error(err.message);
      throw err;
    }
    if (!outputDir) {
      const err = new Error('downloadBoardingPass: outputDir is required');
      this.logger.error(err.message);
      throw err;
    }

    try {
      fs.mkdirSync(outputDir, { recursive: true });
    } catch (e) {
      this.logger.error({ err: e.message }, 'downloadBoardingPass: failed to create output directory');
      throw e;
    }

    this.logger.info('downloadBoardingPass: waiting for boarding pass page to load');
    await randomDelay(2000, 3000);

    // Dismiss any add-on / upsell modals IndiGo injects after View Boarding Pass click
    await this._dismissAddonModals(page);
    await randomDelay(500, 900);

    const currentUrl = page.url();
    this.logger.info({ url: currentUrl }, 'downloadBoardingPass: current page URL');

    // IndiGo sometimes lands on view.html (add-ons/extras page) instead of print.html.
    // Navigate through it to reach the boarding pass print page.
    if (currentUrl.includes('/checkin/view.html')) {
      this.logger.info('downloadBoardingPass: on view.html — scanning for navigation to print page');
      const viewNavSelectors = [
        'a[href*="print.html"]',
        'button::-p-text(Print Boarding Pass)',
        'a::-p-text(Print Boarding Pass)',
        'button::-p-text(Download Boarding Pass)',
        'a::-p-text(Download Boarding Pass)',
        'button::-p-text(View Boarding Pass)',
        'a::-p-text(View Boarding Pass)',
        'button::-p-text(Skip)',
        'a::-p-text(Skip)',
        'button::-p-text(No Thanks)',
      ];
      let navigated = false;
      for (const sel of viewNavSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, 'downloadBoardingPass: clicking view.html navigation element');
          await el.click().catch(() => {});
          await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15000 }).catch(() => {});
          await randomDelay(1500, 2500);
          navigated = true;
          break;
        }
      }
      const urlAfterNav = page.url();
      this.logger.info({ url: urlAfterNav, navigated }, 'downloadBoardingPass: URL after view.html handling');

      // If still on view.html, navigate directly to print.html (SPA keeps session state)
      if (urlAfterNav.includes('/checkin/view.html')) {
        this.logger.info('downloadBoardingPass: still on view.html — navigating directly to print.html');
        await page.goto('https://www.goindigo.in/checkin/print.html', {
          waitUntil: 'networkidle2',
          timeout: 30000,
        }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: direct navigation to print.html failed'));
        await randomDelay(2000, 3000);
        this.logger.info({ url: page.url() }, 'downloadBoardingPass: URL after direct navigation');
      }
    }

    try {
      client = await page.createCDPSession();
      await client.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: outputDir,
        eventsEnabled: true,
      }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP setDownloadBehavior failed (non-fatal)'));
      this.logger.info({ outputDir }, 'downloadBoardingPass: download behavior configured');

      // Cancel the cab-booking auto-redirect IndiGo fires after check-in
      this.logger.info('downloadBoardingPass: checking for cab-redirect banner');
      const cabCancelSelectors = [
        'a::-p-text(CANCEL)',
        'button::-p-text(CANCEL)',
        '[class*="cab"] a',
        '[class*="cab"] button',
        'a::-p-text(Cancel)',
        'button::-p-text(Cancel)',
      ];
      let cabCancelled = false;
      for (const sel of cabCancelSelectors) {
        const el = await page.$(sel).catch(() => null);
        if (el) {
          this.logger.info({ selector: sel }, 'downloadBoardingPass: cab-redirect banner found — clicking CANCEL');
          await el.click().catch(() => {});
          cabCancelled = true;
          break;
        }
      }
      if (!cabCancelled) {
        this.logger.info('downloadBoardingPass: no cab-redirect banner (already dismissed or not present)');
      }
      await randomDelay(500, 1000);

      const urlAfterCabCheck = page.url();
      this.logger.info({ url: urlAfterCabCheck }, 'downloadBoardingPass: page URL after cab-redirect check');

      // Network monitoring — IndiGo domains only
      const INDIGO_DOMAINS = ['goindigo.in', 'app-prod-skyplus6e.goindigo.in'];
      const SKIP_PREFIXES = ['data:', 'blob:'];
      const tracked = new Map();
      let pdfResponse = null;

      await client.send('Network.enable').catch(() => {});

      client.on('Network.requestWillBeSent', (ev) => {
        if (SKIP_PREFIXES.some(p => ev.request.url.startsWith(p))) return;
        if (!INDIGO_DOMAINS.some(d => ev.request.url.includes(d))) return;
        tracked.set(ev.requestId, ev.request.url);
      });

      client.on('Network.responseReceived', (ev) => {
        if (!tracked.has(ev.requestId)) return;
        const isPdf = (ev.response.mimeType || '').includes('pdf') ||
                      (ev.response.headers['content-type'] || '').includes('pdf');
        if (isPdf) {
          pdfResponse = { requestId: ev.requestId, url: ev.response.url };
          this.logger.info({ url: ev.response.url }, 'downloadBoardingPass: PDF response detected');
        }
      });

      // MutationObserver — track added/removed elements AND src/href attribute changes
      await page.evaluate(() => {
        window.__domLog = [];
        const obs = new MutationObserver(mutations => {
          mutations.forEach(m => {
            if (m.type === 'childList') {
              m.addedNodes.forEach(n => {
                if (n.nodeType === 1) window.__domLog.push({
                  type: 'added', tag: n.tagName, class: n.className, id: n.id,
                  src: n.src || n.getAttribute?.('src') || '',
                  text: (n.innerText || '').slice(0, 200),
                });
              });
              m.removedNodes.forEach(n => {
                if (n.nodeType === 1) window.__domLog.push({ type: 'removed', tag: n.tagName, class: n.className, id: n.id });
              });
            } else if (m.type === 'attributes') {
              window.__domLog.push({
                type: 'attr-change', tag: m.target.tagName, id: m.target.id,
                attr: m.attributeName,
                value: (m.target.getAttribute(m.attributeName) || '').slice(0, 200),
              });
            }
          });
        });
        obs.observe(document.body, {
          childList: true, subtree: true,
          attributes: true, attributeFilter: ['src', 'href', 'data'],
        });
        window.__domObserver = obs;
      });

      // Snapshot files already in outputDir so we can detect any new ones
      const beforeFiles = new Set(fs.readdirSync(outputDir));

      // TRACE: Detect and log all passengers on the boarding pass page
      const passengersOnPage = await page.evaluate(() => {
        const passengers = Array.from(document.querySelectorAll('[class*="passenger"]'));
        return passengers.map((pax, idx) => ({
          index: idx,
          text: (pax.innerText || '').substring(0, 200).trim(),
          className: pax.className,
          hasArrow: !!pax.querySelector('i.sky-icons.icon-accordion-left-24, [class*="arrow"], [class*="chevron"]'),
        }));
      }).catch(() => []);

      if (passengersOnPage.length > 0) {
        this.logger.info({ passengersOnPage }, 'downloadBoardingPass: TRACE - detected passengers on boarding pass page');
      }

      // ===== DOWNLOAD ATTEMPT LOOP =====
      // Try up to 3 times using the same puppeteer-real-browser session.
      // Each attempt does a full cycle: human warmup → print-intercept → click Download →
      // rapid-scan + popup handling → slow-poll.
      // On failure Akamai likely blocked the iframe injection — we scroll, move the mouse,
      // and pause before the next attempt so the behavioural score recovers.
        const downloadSelectors = [
        // Specific selectors for print.html action bar
        '.boarding-action-item:has(.icon-download)',
        '.boarding-pass-action-container .boarding-action-item:first-child',
        'i.icon-download',
        '[class*="boarding-action-item"]:first-child',
        // Broader selectors that worked in previous runs
        'button::-p-text(Download)',
        'a::-p-text(Download)',
        '[aria-label*="Download" i]',
        '[class*="download" i] span::-p-text(Download)',
        '[class*="download" i]',
        // view.html / alternate page selectors
        'button::-p-text(Print Boarding Pass)',
        'a::-p-text(Print Boarding Pass)',
        '[class*="print" i] button',
        '[class*="boardingpass" i]',
      ];

      let iframeSrc = null;
      let iframeBodyLength = 0;
      const MAX_DOWNLOAD_ATTEMPTS = 3;

      for (let dlAttempt = 1; dlAttempt <= MAX_DOWNLOAD_ATTEMPTS; dlAttempt++) {
        this.logger.info({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: attempt start');

        // --- Human warmup — scroll for Akamai signals, then return to top so button is findable ---
        const mouseMoves = 4 + (dlAttempt - 1) * 3;
        const scrollDown = 220 + (dlAttempt - 1) * 80;

        await page.evaluate((amt) => window.scrollBy({ top: amt, behavior: 'smooth' }), scrollDown);
        await randomDelay(600 + dlAttempt * 200, 1100 + dlAttempt * 300);
        // Scroll fully back — the button must be in its natural position before we look for it
        await page.evaluate((amt) => window.scrollBy({ top: -amt, behavior: 'smooth' }), scrollDown);
        await randomDelay(600, 1000);

        // Mouse warmup: keep movements in the upper-middle reading area only.
        // Never move into the action bar row or footer to avoid accidental hovers on other buttons.
        try {
          const vp = page.viewport() || { width: 1366, height: 768 };
          for (let i = 0; i < mouseMoves; i++) {
            await page.mouse.move(
              Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
              Math.floor(vp.height * 0.15 + Math.random() * vp.height * 0.35),
              { steps: 10 + Math.floor(Math.random() * 15) }
            );
            await randomDelay(200, 500);
          }
        } catch (_) {}

        this.logger.info({ dlAttempt, mouseMoves, scrollDown }, 'downloadBoardingPass: human warmup done');

        // --- Reset in-page state for this attempt ---
        await page.evaluate(() => {
          window.__domLog = [];
          window.__boardingPassPrintCalled = false;
          // Re-attach print interceptor for the iframe that is about to be injected
          if (window.__printInterceptObs) { try { window.__printInterceptObs.disconnect(); } catch (_) {} }
          const obs = new MutationObserver(muts => {
            for (const m of muts) {
              for (const node of m.addedNodes) {
                if (node.nodeType !== 1 || node.id !== 'printWindow') continue;
                const iv = setInterval(() => {
                  try {
                    if (node.contentWindow) {
                      clearInterval(iv);
                      node.contentWindow.print = () => { window.__boardingPassPrintCalled = true; };
                    }
                  } catch (_) {}
                }, 10);
              }
            }
          });
          obs.observe(document.body, { childList: true, subtree: true });
          window.__printInterceptObs = obs;
        }).catch(() => {});

        // --- Click Download button with immediate retry ---
        let clicked = false;
        let buttonRetryCount = 0;
        const maxButtonRetries = 2;

        while (!clicked && buttonRetryCount <= maxButtonRetries) {
          if (buttonRetryCount > 0) {
            this.logger.info({ dlAttempt, buttonRetryCount }, 'downloadBoardingPass: download button not found — retrying immediately');
            await randomDelay(1500, 2500);
          }

          for (const sel of downloadSelectors) {
            try {
              await page.waitForSelector(sel, { timeout: 5000, visible: true });
              this.logger.info({ selector: sel, dlAttempt, buttonRetryCount }, 'downloadBoardingPass: download button found — clicking');
              await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
              await randomDelay(500, 800);
              await this._moveToElement(page, sel);
              await randomDelay(300, 600);
              await page.click(sel);
              this.logger.info({ selector: sel, dlAttempt }, 'downloadBoardingPass: download button clicked OK');
              clicked = true;
              break;
            } catch (_) {}
          }
          buttonRetryCount++;
        }

        if (!clicked) {
          this.logger.warn({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS, totalButtonRetries: maxButtonRetries + 1 }, 'downloadBoardingPass: download button not found after all retries');
          if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) continue;

          // All download attempts exhausted — retry the full flow from the check-in form
          this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
          if (this._lastPnr && this._downloadRetryCount <= 2) {
            this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: download button not found — retrying from check-in form');
            await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 })
              .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass retry: navigation warning'));
            await this.humanWarmup();
            await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
            await this.checkIn({});
            return this.downloadBoardingPass({ outputDir });
          }

          const dlErr = new Error(`downloadBoardingPass: Download button not found after ${MAX_DOWNLOAD_ATTEMPTS} attempts`);
          this.logger.error({ tried: downloadSelectors }, 'downloadBoardingPass: all download selectors failed — giving up');
          // Capture error state before throwing
          await this._captureErrorScreenshot(this._currentRunId, 'download-button-not-found').catch(() => {});
          throw dlErr;
        }

        // --- 5s rapid scan after click: DOM mutations + iframe + popups + mouse drift ---
        this.logger.info({ dlAttempt }, 'popup-track: starting 5s rapid-scan (25 × 200ms)');
        let rapidIframeSrc = '';
        let rapidIframeBodyLen = 0;
        let firstPopupInfo = null;

        for (let tick = 0; tick < 25; tick++) {
          await randomDelay(200, 200);

          const mutations = await page.evaluate(() => {
            const log = window.__domLog || [];
            window.__domLog = [];
            return log;
          }).catch(() => []);
          if (mutations.length > 0) {
            this.logger.info({ dlAttempt, tick: tick + 1, mutations }, 'popup-track: DOM mutations');
          }

          const iframeState = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            if (!iframe) return null;
            return {
              src: iframe.src || iframe.getAttribute('src') || '',
              bodyLen: (iframe.contentDocument?.body?.innerHTML || '').length,
              hidden: iframe.hidden,
              display: iframe.style.display,
            };
          }).catch(() => null);

          if (iframeState) {
            rapidIframeSrc = iframeState.src;
            rapidIframeBodyLen = iframeState.bodyLen;
            if (iframeState.bodyLen > 100) {
              this.logger.info({ dlAttempt, tick: tick + 1, bodyLen: iframeState.bodyLen }, 'popup-track: iframe#printWindow has HTML content');
              break;
            }
            if (iframeState.src && (iframeState.src.startsWith('http') || iframeState.src.startsWith('blob:'))) {
              this.logger.info({ dlAttempt, tick: tick + 1, src: iframeState.src.slice(0, 80) }, 'popup-track: iframe#printWindow src resolved');
              break;
            }
          }

          if (!firstPopupInfo) {
            const popups = await page.evaluate(() =>
              [...document.querySelectorAll(
                '[role="dialog"], [class*="modal" i], [class*="popup" i], ' +
                '[class*="overlay" i]:not(header):not(nav), .skyplus-modal, ' +
                '[class*="bottom-sheet" i], [class*="drawer" i]'
              )]
                .filter(el => {
                  const r = el.getBoundingClientRect();
                  if (r.width <= 0 || r.height <= 0) return false;
                  // Exclude pure backdrop elements like headerv2__menu__overlay (no text, no buttons)
                  const hasText = (el.innerText || '').trim().length > 0;
                  const hasButtons = el.querySelectorAll('button, [role="button"], a, input').length > 0;
                  return hasText || hasButtons;
                })
                .map(el => ({
                  tag: el.tagName, id: el.id,
                  classes: el.className.slice(0, 120),
                  text: (el.innerText || '').slice(0, 400),
                  buttons: Array.from(el.querySelectorAll('button, [role="button"], a')).map(b => ({
                    tag: b.tagName,
                    text: (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 100),
                    classes: b.className,
                  })),
                }))
            ).catch(() => []);
            if (popups.length > 0) {
              this.logger.info({ dlAttempt, tick: tick + 1, popups }, 'popup-track: visible overlays/popups detected');
              firstPopupInfo = popups[0];
            }
          }

          if (tick % 5 === 2) {
            try {
              const vp = page.viewport() || { width: 1366, height: 768 };
              await page.mouse.move(
                Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
                Math.floor(vp.height * 0.2 + Math.random() * vp.height * 0.6),
                { steps: 6 + Math.floor(Math.random() * 10) }
              );
            } catch (_) {}
          }
        }

        // Final drain
        const domChanges = await page.evaluate(() => { const l = window.__domLog || []; window.__domLog = []; return l; }).catch(() => []);
        if (domChanges.length > 0) this.logger.info({ dlAttempt, changes: domChanges }, 'popup-track: DOM mutations (final drain)');

        this.logger.info(
          { dlAttempt, rapidIframeSrc: rapidIframeSrc.slice(0, 80), rapidIframeBodyLen },
          'popup-track: rapid-scan complete'
        );

        // --- Handle popup ---
        if (firstPopupInfo) {
          this.logger.info({ dlAttempt, popup: firstPopupInfo }, 'popup-track: handling popup');
          const confirmTexts = ['download', 'confirm', 'ok', 'yes', 'proceed', 'continue', 'accept', 'get', 'passenger', 'all'];
          let handled = false;
          for (const btn of (firstPopupInfo.buttons || [])) {
            if (confirmTexts.some(c => btn.text.toLowerCase().includes(c))) {
              this.logger.info({ button: btn }, 'popup-track: clicking confirm button');
              try {
                await page.evaluate((cls) => {
                  const el = Array.from(document.querySelectorAll('button, [role="button"], a')).find(b => b.className === cls);
                  if (el) el.click();
                }, btn.classes);
                this.logger.info({ button: btn }, 'popup-track: confirm button clicked');
                handled = true;
              } catch (e) {
                this.logger.warn({ err: e.message }, 'popup-track: confirm click failed');
              }
              break;
            }
          }
          if (!handled) this.logger.warn({ buttons: firstPopupInfo.buttons }, 'popup-track: no confirm button matched — all buttons logged');
          await randomDelay(1200, 2000);
        } else {
          this.logger.info({ dlAttempt }, 'popup-track: no popup detected');
        }

        // --- Seed iframe vars from rapid scan ---
        iframeSrc = (rapidIframeSrc && (rapidIframeSrc.startsWith('http') || rapidIframeSrc.startsWith('blob:')))
          ? rapidIframeSrc : null;
        iframeBodyLength = rapidIframeBodyLen > 100 ? rapidIframeBodyLen : 0;

        // --- Slow poll if rapid scan missed the iframe ---
        if (!iframeSrc && !iframeBodyLength) {
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: iframe not found in rapid scan — slow-polling up to 15s');
          await page.waitForSelector('iframe#printWindow', { timeout: 15000 }).catch(e => {
            this.logger.warn({ dlAttempt, err: e.message }, 'downloadBoardingPass: iframe#printWindow did not appear');
          });

          for (let poll = 0; poll < 20; poll++) {
            const result = await page.evaluate(() => {
              const iframe = document.getElementById('printWindow');
              if (!iframe) return { src: '', bodyLen: 0 };
              return {
                src: iframe.src || iframe.getAttribute('src') || '',
                bodyLen: (iframe.contentDocument?.body?.innerHTML || '').length,
              };
            }).catch(() => ({ src: '', bodyLen: 0 }));

            if (result.src && (result.src.startsWith('http') || result.src.startsWith('blob:'))) {
              iframeSrc = result.src;
              this.logger.info({ dlAttempt, iframeSrc: result.src.slice(0, 80) }, 'downloadBoardingPass: iframe src resolved');
              break;
            }
            if (result.bodyLen > 100) {
              iframeBodyLength = result.bodyLen;
              this.logger.info({ dlAttempt, bodyLen: result.bodyLen }, 'downloadBoardingPass: iframe has HTML content');
              break;
            }

            if (poll % 3 === 1) {
              try {
                const vp = page.viewport() || { width: 1366, height: 768 };
                await page.mouse.move(
                  Math.floor(vp.width * 0.2 + Math.random() * vp.width * 0.6),
                  Math.floor(vp.height * 0.2 + Math.random() * vp.height * 0.6),
                  { steps: 5 + Math.floor(Math.random() * 8) }
                );
              } catch (_) {}
            }

            await randomDelay(500, 500);
          }
        } else {
          this.logger.info({ dlAttempt, iframeSrc: iframeSrc?.slice(0, 80) || '', iframeBodyLength }, 'downloadBoardingPass: iframe resolved during rapid scan');
        }

        // --- Break if iframe found, otherwise prepare for next attempt ---
        if (iframeSrc || iframeBodyLength) {
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: iframe found — proceeding to PDF extraction');
          break;
        }

        this.logger.warn({ dlAttempt }, 'downloadBoardingPass: Akamai likely blocked iframe injection on this attempt');

        if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) {
          // Pause with extra scroll + mouse to rebuild Akamai behavioural score before retry
          this.logger.info({ dlAttempt }, 'downloadBoardingPass: pausing with human activity before retry');
          await page.evaluate(() => window.scrollBy({ top: -300, behavior: 'smooth' }));
          await randomDelay(1500, 2500);
          try {
            const vp = page.viewport() || { width: 1366, height: 768 };
            for (let i = 0; i < 5; i++) {
              await page.mouse.move(
                Math.floor(vp.width * 0.1 + Math.random() * vp.width * 0.8),
                Math.floor(vp.height * 0.1 + Math.random() * vp.height * 0.8),
                { steps: 15 + Math.floor(Math.random() * 20) }
              );
              await randomDelay(300, 700);
            }
          } catch (_) {}
          await page.evaluate(() => window.scrollBy({ top: 200, behavior: 'smooth' }));
          await randomDelay(1000, 2000);
        }
      }

      if (!iframeSrc && !iframeBodyLength) {
        this.logger.warn({ maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: iframe not found after all attempts — Akamai blocked; proceeding to HTML-extract fallback');
      }

      // --- Download via browser-context fetch (preserves session cookies, works headful) ---
      if (iframeSrc) {
        this.logger.info({ url: iframeSrc.startsWith('blob:') ? iframeSrc.slice(0, 80) + '…' : iframeSrc }, 'downloadBoardingPass: fetching iframe content via page.evaluate fetch');
        try {
          const base64Data = await page.evaluate(async (url) => {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`fetch failed: ${resp.status} ${resp.statusText}`);
            const buf = await resp.arrayBuffer();
            const bytes = new Uint8Array(buf);
            // Convert to base64 in chunks to avoid call stack overflow on large files
            const chunkSize = 8192;
            let binary = '';
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
            }
            return btoa(binary);
          }, iframeSrc);

          const fileName = `boarding-pass-${Date.now()}.pdf`;
          const filePath = path.join(outputDir, fileName);
          fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
          this.logger.info({ filePath }, 'downloadBoardingPass: iframe content saved via fetch');
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe fetch failed — trying next approach');
        }
      }

      // --- Fallback: get PDF body from CDP network response (if PDF URL was intercepted) ---
      if (pdfResponse) {
        this.logger.info({ url: pdfResponse.url }, 'downloadBoardingPass: fetching PDF body via CDP getResponseBody');
        try {
          const bodyResult = await client.send('Network.getResponseBody', { requestId: pdfResponse.requestId });
          const fileName = `boarding-pass-${Date.now()}.pdf`;
          const filePath = path.join(outputDir, fileName);
          fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
          this.logger.info({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody');
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP getResponseBody failed');
        }
      }

      // --- Fallback: navigate new page to iframe src URL (same browser session = same cookies) ---
      if (iframeSrc && iframeSrc.startsWith('http')) {
        this.logger.info({ url: iframeSrc }, 'downloadBoardingPass: opening new page to iframe src URL');
        let newPage = null;
        let newClient = null;
        try {
          newPage = await this.browser.newPage();
          newClient = await newPage.createCDPSession();
          await newClient.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: outputDir, eventsEnabled: true }).catch(() => {});
          await newClient.send('Network.enable').catch(() => {});
          let iframePdfRequestId = null;
          newClient.on('Network.responseReceived', ev => {
            const isPdf = (ev.response.mimeType || '').includes('pdf') || (ev.response.headers['content-type'] || '').includes('pdf');
            if (isPdf) iframePdfRequestId = ev.requestId;
          });

          await newPage.goto(iframeSrc, { waitUntil: 'networkidle2', timeout: 30000 });
          await randomDelay(2000, 3000);

          // Check if navigation triggered a browser download
          const afterFiles = fs.readdirSync(outputDir).filter(
            f => !beforeFiles.has(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp')
          );
          if (afterFiles.length > 0) {
            const file = path.join(outputDir, afterFiles[0]);
            this.logger.info({ file }, 'downloadBoardingPass: file downloaded via iframe URL navigation');
            if (newClient) await newClient.detach().catch(() => {});
            await newPage.close().catch(() => {});
            return file;
          }

          // Try CDP response body from the new page
          if (iframePdfRequestId) {
            const bodyResult = await newClient.send('Network.getResponseBody', { requestId: iframePdfRequestId }).catch(() => null);
            if (bodyResult) {
              const fileName = `boarding-pass-${Date.now()}.pdf`;
              const filePath = path.join(outputDir, fileName);
              fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
              this.logger.info({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody (new page)');
              if (newClient) await newClient.detach().catch(() => {});
              await newPage.close().catch(() => {});
              return filePath;
            }
          }

          // Print the new page as PDF using Puppeteer
          const fileName = `boarding-pass-${Date.now()}.pdf`;
          const filePath = path.join(outputDir, fileName);
          await newPage.pdf({ path: filePath, format: 'A4', printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
          this.logger.info({ filePath }, 'downloadBoardingPass: page printed to PDF via Puppeteer (new page)');
          if (newClient) await newClient.detach().catch(() => {});
          await newPage.close().catch(() => {});
          return filePath;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: new-page iframe navigation failed');
          if (newClient) await newClient.detach().catch(() => {});
          if (newPage) await newPage.close().catch(() => {});
        }
      }

      // --- PRIMARY: render iframe content in a new page → CDP Page.printToPDF ---
      // IndiGo injects a boarding pass into iframe#printWindow and calls
      // iframe.contentWindow.print(). We replicate what Chrome's print dialog does:
      // render the iframe HTML in a standalone page at the SAME viewport size as
      // the original iframe, then print to A4 with preferCSSPageSize:false so
      // Chrome scales to fill the paper exactly as the native dialog does.
      if (iframeBodyLength > 100) {
        this.logger.info({ iframeBodyLength }, 'downloadBoardingPass: rendering iframe boarding-pass HTML in new page');
        let bpPage = null;
        try {
          // Extract HTML + the iframe's actual rendered scroll dimensions in one call.
          // scrollWidth/scrollHeight reflect the true content size at desktop viewport,
          // which we'll use as the new page's viewport so CSS breakpoints fire identically.
          const { iframeHtml: rawHtml, iframeScrollW, iframeScrollH } = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            if (!iframe || !iframe.contentDocument) return { iframeHtml: '', iframeScrollW: 1200, iframeScrollH: 900 };
            const doc = iframe.contentDocument;
            return {
              iframeHtml: doc.documentElement.outerHTML || '',
              iframeScrollW: Math.round(doc.documentElement.scrollWidth || doc.body?.scrollWidth || 1200),
              iframeScrollH: Math.round(doc.documentElement.scrollHeight || doc.body?.scrollHeight || 900),
            };
          });

          this.logger.info({ iframeScrollW, iframeScrollH }, 'downloadBoardingPass: iframe content dimensions');

          let iframeHtml = rawHtml;
          if (iframeHtml && iframeHtml.length > 100) {
            // Add base href so all relative URLs (images, fonts, stylesheets) resolve correctly
            iframeHtml = iframeHtml.replace(/<head([^>]*)>/i, m => `${m}<base href="https://www.goindigo.in/">`);

            bpPage = await this.browser.newPage();
            let bpClient = await bpPage.createCDPSession();

            // Set viewport to match the iframe's original rendered width so:
            // 1) Desktop CSS breakpoints fire identically to the original iframe
            // 2) Any JS that reads window.innerWidth at load time gets the same value
            // 3) Fonts and element sizes match what Chrome's print dialog sees
            const vpWidth  = Math.max(iframeScrollW, 900);  // floor at 900 to stay in desktop CSS
            const vpHeight = Math.max(iframeScrollH, 900);
            await bpPage.setViewport({ width: vpWidth, height: vpHeight });

            // Navigate to goindigo.in BEFORE calling setContent to establish the right
            // security origin. IndiGo's CDN fonts have CORS headers allowing goindigo.in
            // but not null. Puppeteer v14+ setContent() uses document.open/write/close
            // directly (no about:blank navigation), so the page keeps the goindigo.in
            // origin and font CORS checks pass. Without this, every font request fails.
            this.logger.info('downloadBoardingPass: establishing goindigo.in origin for font CORS');
            await bpPage.goto('https://www.goindigo.in/', { waitUntil: 'domcontentloaded', timeout: 20000 })
              .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: origin-nav warning (non-fatal)'));

            this.logger.info({ vpWidth, vpHeight }, 'downloadBoardingPass: new page viewport set');
            // networkidle2 ensures IndiGo's CDN stylesheets and web fonts finish loading
            await bpPage.setContent(iframeHtml, { waitUntil: 'networkidle2', timeout: 45000 });

            // Inject minimal overrides AFTER all external stylesheets load.
            // Do NOT touch font-family on ::before/::after — IndiGo's icon font
            // renders the → arrow using Private Use Area codepoints; replacing it
            // causes → to show as □.
            await bpPage.evaluate(() => {
              const style = document.createElement('style');
              style.textContent = [
                '@page { margin: 0 !important; }',
                '* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }',
                'body { margin: 0 !important; padding: 0 !important; }',
              ].join('\n');
              document.head.appendChild(style);
            });

            // Pre-load ALL IndiGo font faces before printing.
            // Poppins-SemiBold / Medium / Light and BauhausStd-Medium are "unloaded"
            // at diagnostic time (browser hasn't rendered elements that need them yet),
            // but Chrome's print layout may request them for bold data values.
            // Forcing load now ensures they're ready before Page.printToPDF runs.
            await bpPage.evaluate(() => Promise.allSettled([
              document.fonts.load('1em Poppins-Regular'),
              document.fonts.load('1em Poppins-SemiBold'),
              document.fonts.load('1em Poppins-Medium'),
              document.fonts.load('1em Poppins-Light'),
              document.fonts.load('1em BauhausStd-Medium'),
              document.fonts.load('1em indigo-icons'),
            ])).catch(() => {});

            // Wait for all font loading to settle
            await bpPage.evaluate(() => document.fonts.ready).catch(() => {});

            // ── PDF diagnostics ──────────────────────────────────────────────────
            // Captures the exact browser state at print time so we can compare
            // font-family / font-size / font-weight / alignment against the manual PDF.
            // Full structured data lands in run.json (pino/file, no truncation).
            // Summary lines go to console for quick eyeballing.
            const pdfDiag = await bpPage.evaluate(() => {
              // ── 1. Stylesheets ────────────────────────────────────────────────
              const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(link => {
                let status = 'NOT_LOADED';
                let ruleCount = 0;
                const sheet = link.sheet;
                if (sheet) {
                  try { ruleCount = sheet.cssRules?.length || 0; status = 'SAME_ORIGIN'; }
                  catch (_) { status = 'CROSS_ORIGIN_LOADED'; } // CORS blocks JS read but browser applies styles
                }
                return { href: link.href || link.getAttribute('href') || '(no href)', status, ruleCount };
              });

              // ── 2. Inline <style> blocks ──────────────────────────────────────
              const inlineStyles = Array.from(document.querySelectorAll('style')).map((s, i) => {
                let rules = 0;
                try { rules = s.sheet?.cssRules?.length || 0; } catch (_) {}
                return { i, rules, snip: s.textContent?.trim().replace(/\s+/g, ' ').slice(0, 120) };
              });

              // ── 3. Font-face loading ──────────────────────────────────────────
              const fonts = [];
              document.fonts.forEach(f => {
                fonts.push({ family: f.family, weight: f.weight, style: f.style, status: f.status });
              });

              // ── 4. Key element computed styles ────────────────────────────────
              const elInfo = (sel) => {
                let el = null;
                try { el = document.querySelector(sel); } catch (_) { return { found: false, err: 'bad selector' }; }
                if (!el) return { found: false };
                const cs = window.getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return {
                  found: true,
                  tag: el.tagName,
                  cls: String(el.className || '').slice(0, 80),
                  text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                  fontFamily:    cs.fontFamily,
                  fontSize:      cs.fontSize,
                  fontWeight:    cs.fontWeight,
                  lineHeight:    cs.lineHeight,
                  letterSpacing: cs.letterSpacing,
                  textTransform: cs.textTransform,
                  textAlign:     cs.textAlign,
                  color:         cs.color,
                  rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
                };
              };

              const targets = [
                ['body',           'body'],
                ['h1',             'h1'],
                ['h2',             'h2'],
                ['h3',             'h3'],
                ['passenger-name', '[class*="passenger"][class*="name"],[class*="passengerName"],[class*="passenger-name"]'],
                ['pnr',            '[class*="pnr"],[class*="booking-ref"],[class*="bookingRef"],[class*="reference"]'],
                ['origin-city',    '[class*="origin"][class*="city"],[class*="originCity"],[class*="from-city"],[class*="fromCity"]'],
                ['dest-city',      '[class*="dest"][class*="city"],[class*="destCity"],[class*="to-city"],[class*="toCity"]'],
                ['iata-code',      '[class*="iata"],[class*="airport-code"],[class*="airportCode"]'],
                ['flight-number',  '[class*="flight-number"],[class*="flightNumber"],[class*="flight-no"],[class*="flightNo"]'],
                ['dep-time',       '[class*="departure-time"],[class*="departureTime"],[class*="dep-time"],[class*="depTime"]'],
                ['arr-time',       '[class*="arrival-time"],[class*="arrivalTime"],[class*="arr-time"],[class*="arrTime"]'],
                ['seat',           '[class*="seat-number"],[class*="seatNumber"],[class*="seat-no"],[class*="seat-num"]'],
                ['cabin-class',    '[class*="cabin-class"],[class*="cabinClass"],[class*="travel-class"],[class*="classType"]'],
                ['terminal',       '[class*="terminal"]'],
                ['gate',           '[class*="gate"]'],
                ['barcode',        '[class*="barcode"],canvas'],
                ['baggage',        '[class*="baggage"],[class*="luggage"]'],
                ['first-span',     'span:first-of-type'],
              ];
              const elements = {};
              for (const [label, sel] of targets) elements[label] = elInfo(sel);

              // ── 5. @page rule text (inline sheets only, CORS sheets inaccessible) ─
              const pageRules = [];
              document.querySelectorAll('style').forEach(s => {
                try {
                  for (const r of (s.sheet?.cssRules || [])) {
                    if (r.type === CSSRule.PAGE_RULE) pageRules.push(r.cssText.slice(0, 200));
                  }
                } catch (_) {}
              });

              // ── 6. Viewport / body layout ─────────────────────────────────────
              return {
                viewport: { w: window.innerWidth, h: window.innerHeight },
                body: { offsetW: document.body.offsetWidth, scrollW: document.body.scrollWidth, clientW: document.body.clientWidth },
                sheets, inlineStyles, fonts, elements, pageRules,
              };
            }).catch(e => ({ error: e.message }));

            // Log condensed diagnostics — sheets and inlineStyles omitted (too verbose)
            this.logger.info({
              pdfDiag: {
                viewport: pdfDiag.viewport,
                body: pdfDiag.body,
                fonts: pdfDiag.fonts,
                elements: pdfDiag.elements,
                pageRules: pdfDiag.pageRules,
              },
            }, 'pdf-diagnostics: full pre-print browser state');

            // Warn only if fonts failed to load — that's the only actionable outcome
            const errorFonts = (pdfDiag.fonts || []).filter(f => f.status === 'error');
            if (errorFonts.length > 0) {
              this.logger.warn({ errorFamilies: [...new Set(errorFonts.map(f => f.family))] }, 'pdf-diagnostics: font load errors — fallback font will render in PDF');
            }

            // ── MARGIN TRACE ─────────────────────────────────────────────────────
            // Captures exact margin/padding on every boarding pass container so we
            // can compute the on-paper whitespace and compare to the manual PDF.
            const marginTrace = await bpPage.evaluate(() => {
              const A4_W_PX = 793.7;   // A4 at 96dpi (8.27in × 96)
              const A4_H_PX = 1122.5;  // A4 at 96dpi (11.69in × 96)

              const traceEl = (sel) => {
                let el;
                try { el = document.querySelector(sel); } catch (_) { return null; }
                if (!el) return null;
                const cs  = window.getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return {
                  sel,
                  tag: el.tagName,
                  cls: String(el.className || '').slice(0, 80),
                  // bounding rect in screen pixels
                  rect: { x: Math.round(rect.left), y: Math.round(rect.top),
                          w: Math.round(rect.width), h: Math.round(rect.height) },
                  // computed box model (screen pixels)
                  margin:  { top: cs.marginTop,    right: cs.marginRight,
                             bottom: cs.marginBottom, left: cs.marginLeft },
                  padding: { top: cs.paddingTop,   right: cs.paddingRight,
                             bottom: cs.paddingBottom, left: cs.paddingLeft },
                  border:  { top: cs.borderTopWidth, right: cs.borderRightWidth,
                             bottom: cs.borderBottomWidth, left: cs.borderLeftWidth },
                };
              };

              // Candidates for the outermost boarding pass wrapper
              const containerSelectors = [
                'body',
                '[class*="boarding-pass-wrapper"]',
                '[class*="boarding-pass-container"]',
                '[class*="boarding-pass-card"]',
                '[class*="boardingPass"]:not(nav):not(header)',
                '[class*="print-container"]',
                '[class*="bp-container"]',
                '[class*="checkin-boarding"]',
                // first direct child of body that is a div
                'body > div:first-child',
                'body > div:nth-child(2)',
              ];

              const containers = containerSelectors
                .map(sel => traceEl(sel))
                .filter(Boolean);

              // Viewport and page dimensions
              const vpW = window.innerWidth;
              const vpH = window.innerHeight;
              // Scale factor when printing at zero paper margins to A4
              const scaleX = A4_W_PX / vpW;
              const scaleY = A4_H_PX / vpH;
              const printScale = Math.min(scaleX, scaleY); // Chrome uses min to preserve aspect

              // Derive on-paper margins (mm) for each container
              // 1px at 96dpi = 0.2646mm; after scaling, 1px_screen → printScale px_paper
              const pxToMm = px => parseFloat((parseFloat(px) * printScale * 0.2646).toFixed(2));

              const containersPaper = containers.map(c => ({
                sel: c.sel,
                tag: c.tag,
                cls: c.cls,
                rect_screen_px: c.rect,
                // Gap between element edge and body edge (screen pixels)
                gapFromBody: {
                  top:    c.rect.y,
                  left:   c.rect.x,
                  right:  vpW - (c.rect.x + c.rect.w),
                  bottom: vpH - (c.rect.y + c.rect.h),
                },
                // Same gaps converted to mm on printed A4 paper
                gapOnPaper_mm: {
                  top:    pxToMm(c.rect.y),
                  left:   pxToMm(c.rect.x),
                  right:  pxToMm(vpW - (c.rect.x + c.rect.w)),
                  bottom: pxToMm(vpH - (c.rect.y + c.rect.h)),
                },
                computedMargin:  c.margin,
                computedPadding: c.padding,
              }));

              return {
                viewport_px: { w: vpW, h: vpH },
                a4_px:       { w: Math.round(A4_W_PX), h: Math.round(A4_H_PX) },
                printScale:  Math.round(printScale * 10000) / 10000,
                note: 'gapOnPaper_mm = distance from element edge to paper edge in mm at zero CDP margins',
                containers: containersPaper,
              };
            }).catch(e => ({ error: e.message }));

            this.logger.info({
              marginTrace: {
                viewport_px: marginTrace.viewport_px,
                a4_px: marginTrace.a4_px,
                printScale: marginTrace.printScale,
                containers: (marginTrace.containers || []).map(c => ({
                  sel: c.sel,
                  rect: c.rect_screen_px,
                  gapOnPaper_mm: c.gapOnPaper_mm,
                })),
              },
            }, 'margin-trace: full data');
            // ── End margin trace ──────────────────────────────────────────────────

            await randomDelay(1500, 2500);

            this.logger.info('downloadBoardingPass: printing boarding pass page to PDF');
            const pdfData = await bpClient.send('Page.printToPDF', {
              printBackground: true,
              format: 'A4',
              marginTop: 0.197,        // 5mm — matches IndiGo manual print margins
              marginBottom: 0.197,
              marginLeft: 0.197,
              marginRight: 0.197,
              // false → Chrome scales content to fill the A4 paper, matching what
              // Chrome's native print dialog does. true would honour IndiGo's CSS
              // @page declaration (smaller size + margins) → ~14% smaller output.
              preferCSSPageSize: false,
              scale: 1,
            });

            if (pdfData && pdfData.data && pdfData.data.length > 200) {
              const fileName = `boarding-pass-${Date.now()}.pdf`;
              const filePath = path.join(outputDir, fileName);
              fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
              this.logger.info({ filePath }, 'downloadBoardingPass: boarding pass PDF saved (external CSS)');
              if (bpClient) await bpClient.detach().catch(() => {});
              await bpPage.close();
              return filePath;
            }
          }
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe-content PDF failed — falling back');
          if (bpClient) await bpClient.detach().catch(() => {});
          if (bpPage) await bpPage.close().catch(() => {});
        }
      }

      // --- AKAMAI BLOCK: extract boarding pass HTML → new tab in same browser → CDP printToPDF ---
      // When Akamai blocks iframe injection, print.html still has the boarding pass markup.
      // Open a new tab in the existing puppeteer-real-browser Chrome instance, load the extracted
      // HTML there, and print it via CDP — same technique used for the iframe path above.
      this.logger.info('downloadBoardingPass: Akamai-block path — extracting boarding pass HTML for new-tab render');
      let akamaiBypassPage = null;
      let abClient = null;
      try {
        const bpSectionSelectors = [
          '[class*="boarding-pass-card"]',
          '[class*="boarding-pass-container"]',
          '[class*="boardingPass"]:not(nav):not(header)',
          '[class*="bp-card"]',
          '[class*="print-section"]',
          '[class*="print-container"]',
          // Never use 'main' — it captures 250kb+ of ads and nav along with the boarding pass
        ];

        let bpHtml = null;
        for (const sel of bpSectionSelectors) {
          const el = await page.$(sel).catch(() => null);
          if (!el) continue;
          const html = await page.evaluate(e => e.outerHTML, el).catch(() => null);
          if (html && html.length > 500) {
            bpHtml = html;
            this.logger.info({ selector: sel, htmlLen: html.length }, 'downloadBoardingPass: boarding pass section extracted from print.html');
            break;
          }
        }

        if (!bpHtml) {
          // Strip ads/nav/footer before falling back to full-page HTML to keep the PDF clean
          bpHtml = await page.evaluate(() => {
            const clone = document.documentElement.cloneNode(true);
            const adSelectors = [
              'header', 'footer', 'nav',
              '[class*="header"]', '[class*="footer"]', '[class*="navbar"]',
              '[class*="banner"]', '[class*="advertisement"]', '[class*="promo"]',
              '[class*="cab"]', '[class*="upsell"]', '[class*="offer"]',
              '[class*="chatbot"]', '[class*="chat-"]', '[class*="whatsapp"]',
              'script', 'noscript', 'style[data-emotion]',
              '[class*="overlay"]', '[class*="modal"]', '[class*="popup"]',
            ];
            adSelectors.forEach(sel => {
              clone.querySelectorAll(sel).forEach(el => el.remove());
            });
            return clone.outerHTML;
          }).catch(() => null);
          this.logger.info({ htmlLen: bpHtml?.length || 0 }, 'downloadBoardingPass: using stripped full-page HTML for new-tab render');
        }

        if (bpHtml) {
          // Only two rules — do NOT override ::before/::after font-family.
          // IndiGo's icon font renders the → arrow via PUA codepoints; replacing it
          // with any system font causes the arrow to show as □.
          const cssfix = `<style>
  @page { margin: 0 !important; }
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { margin: 0 !important; padding: 0 !important; }
</style>`;
          const isFullDoc = bpHtml.trimStart().startsWith('<!') || bpHtml.trimStart().startsWith('<html');
          // base href goes early (after <head>) so resources resolve; cssfix goes before </head> so it wins cascade
          let htmlWithBase = isFullDoc
            ? bpHtml
                .replace(/<head([^>]*)>/i, m => `${m}<base href="https://www.goindigo.in/">`)
                .replace(/<\/head>/i, `${cssfix}</head>`)
            : `<!DOCTYPE html><html><head><base href="https://www.goindigo.in/">${cssfix}</head><body>${bpHtml}</body></html>`;

          akamaiBypassPage = await this.browser.newPage();
          // No fixed viewport — inherit browser window (1920px+) so desktop CSS applies,
          // same as manual print from the maximized Chrome window.
          abClient = await akamaiBypassPage.createCDPSession();

          // Same origin fix as the primary path — navigate to goindigo.in first.
          await akamaiBypassPage.goto('https://www.goindigo.in/', { waitUntil: 'domcontentloaded', timeout: 20000 })
            .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass (akamai-path): origin-nav warning (non-fatal)'));

          this.logger.info('downloadBoardingPass: loading extracted HTML in new tab');
          await akamaiBypassPage.setContent(htmlWithBase, { waitUntil: 'networkidle2', timeout: 30000 });

          await akamaiBypassPage.evaluate(() => Promise.allSettled([
            document.fonts.load('1em Poppins-Regular'),
            document.fonts.load('1em Poppins-SemiBold'),
            document.fonts.load('1em Poppins-Medium'),
            document.fonts.load('1em Poppins-Light'),
            document.fonts.load('1em BauhausStd-Medium'),
            document.fonts.load('1em indigo-icons'),
          ])).catch(() => {});
          await akamaiBypassPage.evaluate(() => document.fonts.ready).catch(() => {});

          // ── PDF diagnostics (Akamai bypass path) ─────────────────────────────
          const abDiag = await akamaiBypassPage.evaluate(() => {
            const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(link => {
              let status = 'NOT_LOADED', ruleCount = 0;
              const sheet = link.sheet;
              if (sheet) {
                try { ruleCount = sheet.cssRules?.length || 0; status = 'SAME_ORIGIN'; }
                catch (_) { status = 'CROSS_ORIGIN_LOADED'; }
              }
              return { href: link.href || link.getAttribute('href') || '(no href)', status, ruleCount };
            });
            const fonts = [];
            document.fonts.forEach(f => fonts.push({ family: f.family, weight: f.weight, style: f.style, status: f.status }));
            const elInfo = (sel) => {
              let el = null;
              try { el = document.querySelector(sel); } catch (_) { return { found: false }; }
              if (!el) return { found: false };
              const cs = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              return {
                found: true, tag: el.tagName,
                cls: String(el.className || '').slice(0, 80),
                text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
                fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
                lineHeight: cs.lineHeight, textTransform: cs.textTransform,
                textAlign: cs.textAlign, color: cs.color,
                rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
              };
            };
            const targets = [
              ['body','body'],['h1','h1'],['h2','h2'],
              ['passenger-name','[class*="passenger"][class*="name"],[class*="passengerName"],[class*="passenger-name"]'],
              ['pnr','[class*="pnr"],[class*="booking-ref"],[class*="bookingRef"]'],
              ['origin-city','[class*="origin"][class*="city"],[class*="originCity"],[class*="from-city"]'],
              ['dest-city','[class*="dest"][class*="city"],[class*="destCity"],[class*="to-city"]'],
              ['iata-code','[class*="iata"],[class*="airport-code"],[class*="airportCode"]'],
              ['flight-number','[class*="flight-number"],[class*="flightNumber"],[class*="flightNo"]'],
              ['dep-time','[class*="departure-time"],[class*="departureTime"],[class*="dep-time"]'],
              ['arr-time','[class*="arrival-time"],[class*="arrivalTime"],[class*="arr-time"]'],
              ['seat','[class*="seat-number"],[class*="seatNumber"],[class*="seat-no"]'],
              ['barcode','[class*="barcode"],canvas'],
            ];
            const elements = {};
            for (const [label, sel] of targets) elements[label] = elInfo(sel);
            const pageRules = [];
            document.querySelectorAll('style').forEach(s => {
              try { for (const r of (s.sheet?.cssRules||[])) { if (r.type===CSSRule.PAGE_RULE) pageRules.push(r.cssText.slice(0,200)); } } catch(_) {}
            });
            return {
              viewport: { w: window.innerWidth, h: window.innerHeight },
              body: { offsetW: document.body.offsetWidth, scrollW: document.body.scrollWidth },
              sheets, fonts, elements, pageRules,
            };
          }).catch(e => ({ error: e.message }));

          this.logger.info({ pdfDiag: abDiag }, 'pdf-diagnostics (akamai-path): full pre-print browser state');
          const abLoadedFonts   = (abDiag.fonts||[]).filter(f=>f.status==='loaded');
          const abErrorFonts    = (abDiag.fonts||[]).filter(f=>f.status==='error');
          const abUnloadedFonts = (abDiag.fonts||[]).filter(f=>f.status==='unloaded');
          const abFailedSheets  = (abDiag.sheets||[]).filter(s=>s.status==='NOT_LOADED');
          this.logger.info(
            { sheetsLoaded: (abDiag.sheets||[]).length - abFailedSheets.length, sheetsFailed: abFailedSheets.length,
              failedHrefs: abFailedSheets.map(s=>s.href),
              fontsLoaded: abLoadedFonts.length, fontsError: abErrorFonts.length, fontsUnloaded: abUnloadedFonts.length,
              loadedFamilies:   [...new Set(abLoadedFonts.map(f=>f.family))],
              errorFamilies:    [...new Set(abErrorFonts.map(f=>f.family))],
              unloadedFamilies: [...new Set(abUnloadedFonts.map(f=>f.family))],
              viewport: abDiag.viewport, body: abDiag.body, pageRules: abDiag.pageRules },
            'pdf-diagnostics (akamai-path): summary'
          );
          if (abErrorFonts.length > 0) {
            this.logger.warn({ abErrorFonts }, 'pdf-diagnostics (akamai-path): FONTS FAILED (error) — fallback font will render in PDF');
          }
          for (const [label, info] of Object.entries(abDiag.elements||{})) {
            if (!info || !info.found) continue;
            this.logger.info(
              { el: label, fontSize: info.fontSize, fontWeight: info.fontWeight, fontFamily: info.fontFamily, textAlign: info.textAlign, rect: info.rect, text: info.text },
              `pdf-diagnostics (akamai-path) element: ${label}`
            );
          }
          // ── End diagnostics ───────────────────────────────────────────────────

          await randomDelay(1200, 2000);

          this.logger.info('downloadBoardingPass: CDP printToPDF on extracted boarding pass HTML');
          const pdfData = await abClient.send('Page.printToPDF', {
            printBackground: true,
            format: 'A4',
            marginTop: 0.197,      // 5mm — matches Chrome's default print margin
            marginBottom: 0.197,
            marginLeft: 0.197,
            marginRight: 0.197,
            preferCSSPageSize: false,
            scale: 1,
          });

          await akamaiBypassPage.close();
          akamaiBypassPage = null;

          if (pdfData && pdfData.data && pdfData.data.length > 200) {
            const fileName = `boarding-pass-${Date.now()}.pdf`;
            const filePath = path.join(outputDir, fileName);
            fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
            this.logger.info({ filePath }, 'downloadBoardingPass: clean PDF saved from extracted page HTML (Akamai-block path)');
            if (abClient) await abClient.detach().catch(() => {});
            return filePath;
          }
          this.logger.warn('downloadBoardingPass: new-tab PDF was empty — falling back');
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: new-tab HTML render failed — falling back');
        if (abClient) await abClient.detach().catch(() => {});
        if (akamaiBypassPage) await akamaiBypassPage.close().catch(() => {});
        akamaiBypassPage = null;
      }

      // --- Fallback: CDP Page.printToPDF on the main boarding pass page ---
      // Chrome 112+ supports printToPDF in headful mode via raw CDP (Puppeteer blocks it, CDP doesn't).
      this.logger.info('downloadBoardingPass: trying CDP Page.printToPDF on main boarding pass page');
      try {
        await randomDelay(500, 800);
        const pdfData = await client.send('Page.printToPDF', {
          printBackground: true,
          format: 'A4',
          marginTop: 0.197,      // 5mm — matches Chrome's default print margin
          marginBottom: 0.197,
          marginLeft: 0.197,
          marginRight: 0.197,
          preferCSSPageSize: false,
          scale: 1,
        });
        if (pdfData && pdfData.data && pdfData.data.length > 200) {
          const fileName = `boarding-pass-${Date.now()}.pdf`;
          const filePath = path.join(outputDir, fileName);
          fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
          this.logger.info({ filePath }, 'downloadBoardingPass: main boarding pass page printed to PDF via CDP');
          return filePath;
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP Page.printToPDF on main page failed');
      }

      // --- Fallback: save iframe HTML for manual print ---
      if (iframeBodyLength > 100) {
        this.logger.info('downloadBoardingPass: saving iframe HTML as file (open in browser → print → Save as PDF)');
        try {
          const iframeHtml = await page.evaluate(() => {
            const iframe = document.getElementById('printWindow');
            return iframe?.contentDocument?.documentElement?.outerHTML || '';
          });
          if (iframeHtml && iframeHtml.length > 100) {
            const fileName = `boarding-pass-${Date.now()}.html`;
            const filePath = path.join(outputDir, fileName);
            fs.writeFileSync(filePath, iframeHtml, 'utf8');
            this.logger.info({ filePath }, 'downloadBoardingPass: iframe HTML saved');
            return filePath;
          }
        } catch (e) {
          this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe HTML extraction failed');
        }
      }

        // --- Last resort: poll outputDir for 30s in case a file does appear ---
        this.logger.info({ outputDir }, 'downloadBoardingPass: last resort — polling for downloaded file (30s)');
        const passFile = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Download timed out after 30s')), 30000);
          const poll = setInterval(() => {
            try {
              const newFiles = fs.readdirSync(outputDir).filter(
                f => !beforeFiles.has(f) && !f.endsWith('.crdownload') && !f.endsWith('.tmp')
              );
              if (newFiles.length > 0) {
                clearInterval(poll);
                clearTimeout(timeout);
                const file = path.join(outputDir, newFiles[0]);
                this.logger.info({ file }, 'downloadBoardingPass: new file detected via polling');
                resolve(file);
            }
          } catch (_) {}
        }, 500);
      });

      this.logger.info({ passFile }, 'downloadBoardingPass: file saved');
      return passFile;
    } finally {
      if (client) await client.detach().catch(() => {});
    }
  }
}

module.exports = IndigoAirline;
module.exports.AlreadyCheckedInError = AlreadyCheckedInError;
