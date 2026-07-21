const { randomDelay } = require('../../../core/human-behavior');

async function downloadBoardingPass({ outputDir, passengerName }) {
  // Store original parameter for unified retry mechanism
  this._originalParams.downloadBoardingPass = { outputDir, passengerName };

  // Known passenger identity from the orchestrator's multi-passenger loop. Page name
  // extraction is unreliable for the 2nd+ passenger (collapses to 'unknown'), which
  // makes every such passenger share the same S3 key and overwrite each other. When
  // the caller knows who this download is for, use it as the authoritative S3 name.
  if (passengerName) this._knownPassengerName = passengerName;
  this.logger.debug({
    outputDir,
    storedAt: 'downloadBoardingPass entry point'
  }, '💾 Stored original downloadBoardingPass parameters for retry chain');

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

  this.logger.debug('downloadBoardingPass: waiting for boarding pass page to load');

  // ┌─ EXTRACT PASSENGER NAME FROM PAGE ─────────────────────────────────
  // Try to extract the actual passenger name from the boarding pass page content
  try {
    const extractedName = await page.evaluate(() => {
      // Look for passenger name in common patterns on the boarding pass
      const patterns = [
        'div[class*="passenger-name"]',
        'div[class*="passenger-info"]',
        '[class*="traveller"]',
        '[class*="name"]'
      ];

      for (const selector of patterns) {
        const elem = document.querySelector(selector);
        if (elem) {
          let text = elem.textContent?.trim();
          if (text && text.length > 2) {
            // Clean up: KEEP titles (MR, MS, Mrs, Dr), remove other stuff
            text = text
              .replace(/^(passenger|traveller|name:?)\s*/i, '') // Remove only these, NOT titles
              .replace(/\s*(tier|ffn|blu|status|class).*$/i, '')
              .replace(/[:\d\-]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (text.length > 2 && text.length < 50) {
              return text;
            }
          }
        }
      }

      // Fallback: Look for passenger name in page text (e.g., "MR Ravikumar A")
      // IMPORTANT: Include the title (MR, MS, Mrs, Dr, etc.) in the extracted name
      const bodyText = document.body.innerText || '';
      const lines = bodyText.split('\n');
      for (const line of lines) {
        // Match patterns like "MR Name Initial", "MS Name Initial", etc.
        // CAPTURE AND INCLUDE the title (match[1]) in the final name
        const match = line.match(/^(mr|ms|mrs|mrs|dr|prof|sir|madam|captain)?\s+([a-zA-Z]+(?:\s+[a-zA-Z]+)?)\s*([a-zA-Z]?)(?:\s|$)/i);
        if (match && match[2]) {
          // Build complete name WITH title
          let name = '';
          if (match[1]) {
            name = match[1].toUpperCase() + ' '; // Include title: MR, MS, Mrs, Dr, etc.
          }
          name += match[2].trim();
          if (match[3]) name += ' ' + match[3].trim();

          if (name.length > 2 && name.length < 50 && !name.match(/tier|ffn|blu|status|pnr|flight|gate/i)) {
            return name;
          }
        }
      }

      return null;
    }).catch(() => null);

    if (extractedName) {
      this.logger.debug({ extractedName }, '👤 downloadBoardingPass: Extracted passenger name from boarding pass page');
      // Store for S3 upload
      this._currentPassengerName = extractedName;
    } else {
      this.logger.debug('downloadBoardingPass: No passenger name found on page');
    }
  } catch (extractErr) {
    this.logger.debug({ error: extractErr.message }, 'downloadBoardingPass: Could not extract passenger name from page');
  }
  // └────────────────────────────────────────────────────────────────

  // Smart wait: Check if page is already loaded with print elements, else wait briefly
  const printElementsReady = await page.evaluate(() => {
    const hasIframe = !!document.querySelector('iframe');
    const hasDownloadBtn = !!Array.from(document.querySelectorAll('button, a')).some(el =>
      el.innerText.includes('Download') || el.innerText.includes('Print')
    );
    return hasIframe || hasDownloadBtn;
  }).catch(() => false);

  if (!printElementsReady) {
    await randomDelay(1000, 1500); // Reduced from 2000-3000ms
  }

  // Dismiss any add-on / upsell modals IndiGo injects after View Boarding Pass click
  await this._dismissAddonModals(page);
  await randomDelay(300, 500); // Reduced from 500-900ms

  const currentUrl = page.url();
  this.logger.debug({ url: currentUrl }, 'downloadBoardingPass: current page URL');

  // ┌─ TRACE: Initial page state at downloadBoardingPass entry ────────────────
  const initialPageTrace = await page.evaluate(() => {
    // Check for success message indicators
    const successMessages = Array.from(document.querySelectorAll('*'))
      .filter(el => {
        const text = (el.innerText || el.textContent || '').toLowerCase();
        return text.includes('successfully checked-in') ||
               text.includes('check-in successful') ||
               text.includes('booking confirmed');
      })
      .map(el => ({
        tag: el.tagName,
        classes: el.className,
        text: el.innerText?.slice(0, 150) || '',
        visible: el.offsetParent !== null
      }));

    const popups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [role="dialog"]'))
      .filter(el => el.offsetParent !== null)
      .map(el => ({
        tag: el.tagName,
        classes: el.className,
        text: el.innerText?.slice(0, 100) || ''
      }));

    const errors = Array.from(document.querySelectorAll('[class*="error"], [class*="warning"], [role="alert"]'))
      .map(el => ({
        text: el.innerText?.slice(0, 100) || ''
      }));

    return {
      url: window.location.href,
      title: document.title,
      successMessagesFound: successMessages.length > 0,
      successMessages,
      visiblePopups: popups.length > 0,
      popups,
      errors: errors.length > 0 ? errors : [],
      hasIframe: !!document.querySelector('iframe'),
      hasDownloadBtn: !!document.querySelector('.boarding-action-item:has(.icon-download)') ||
                      !!Array.from(document.querySelectorAll('button, a')).find(el =>
                        el.innerText.includes('Download') || el.innerText.includes('Print')
                      ),
      pageReadyState: document.readyState,
      bodyText: document.body.innerText?.slice(0, 400) || ''
    };
  }).catch(e => ({ traceError: e.message }));

  this.logger.debug({
    initialPageTrace,
    timestamp: new Date().toISOString()
  }, '📋 [downloadBoardingPass] ENTRY TRACE: Page state at start of boarding pass download');

  if (initialPageTrace.successMessagesFound) {
    this.logger.debug({
      successMessages: initialPageTrace.successMessages
    }, '✅ [downloadBoardingPass] SUCCESS MESSAGE VERIFIED: Check-in was successfully completed');

    // ┌─ MULTI-PASSENGER DOWNLOAD FLOW ─────────────────────────────────────
    // │ When success message appears: Click "Go to web check in" button
    // │ This allows downloading boarding passes for each passenger individually
    // │ Required for multi-passenger bookings
    // └────────────────────────────────────────────────────────────────
    this.logger.debug('📋 [downloadBoardingPass] Initiating multi-passenger boarding pass download loop');

    try {
      // Get stored check-in parameters (contains passengers array)
      const storedCheckInParams = this._originalParams.checkIn || {};
      const passengersArray = storedCheckInParams.passengersArray || [];
      const pnr = storedCheckInParams.pnr || this._lastPnr;
      const lastName = storedCheckInParams.lastName || this._lastLastName;

      this.logger.debug({
        passengersCount: passengersArray.length,
        passengers: passengersArray.map((p, i) => ({ index: i, name: p.name || p }))
      }, '👥 [downloadBoardingPass] Passengers to download');

      // Click "Go to web check in" button to access view.html?addonOptionIn=1
      const goToWebCheckInSelectors = [
        '::-p-aria(Go to web check in)',
        'div.wc-footer button',
        '::-p-text(Go to web check)'
      ];

      let webCheckInClicked = false;
      for (const sel of goToWebCheckInSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.debug({ selector: sel }, '🔘 [downloadBoardingPass] Found "Go to web check in" button — clicking to access view.html');
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
          try {
            await page.click(sel);
            await navPromise;
            await randomDelay(1500, 2500);
            webCheckInClicked = true;
            this.logger.debug({ navigatedUrl: page.url() }, '✅ [downloadBoardingPass] Navigated to view.html page');
            break;
          } catch (clickErr) {
            this.logger.warn({ selector: sel, error: clickErr.message }, '⚠️ [downloadBoardingPass] Click failed for "Go to web check in" button');
          }
        }
      }

      if (!webCheckInClicked) {
        this.logger.warn('⚠️ [downloadBoardingPass] "Go to web check in" button not found — proceeding with current page');
      }

      // ┌─ MULTI-PASSENGER LOOP ─────────────────────────────────────────────
      // │ For each passenger:
      // │ 1. Download their boarding pass from view.html?addonOptionIn=1
      // │ 2. Go back to web-check-in.html
      // │ 3. Re-enter PNR and lastName
      // │ 4. Return to view.html?addonOptionIn=1 for next passenger
      // └────────────────────────────────────────────────────────────────
      if (passengersArray.length > 0) {
        for (let passengerIndex = 0; passengerIndex < passengersArray.length; passengerIndex++) {
          const passenger = passengersArray[passengerIndex];
          const passengerName = typeof passenger === 'string' ? passenger : passenger.name || passenger.firstName + ' ' + passenger.lastName;

          this.logger.debug({
            passengerIndex: passengerIndex + 1,
            totalPassengers: passengersArray.length,
            passengerName
          }, `👤 [downloadBoardingPass] LOOP: Starting download for passenger ${passengerIndex + 1}/${passengersArray.length}: ${passengerName}`);

          try {
            // Download this passenger's boarding pass
            await this._downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir);

            // Check if there are more passengers to download
            if (passengerIndex < passengersArray.length - 1) {
              this.logger.debug({
                currentPassenger: passengerIndex + 1,
                nextPassenger: passengerIndex + 2,
                totalPassengers: passengersArray.length
              }, `🔄 [downloadBoardingPass] Passenger ${passengerIndex + 1} done — returning to web-check-in for passenger ${passengerIndex + 2}`);

              // Navigate back to web-check-in.html
              await page.goto('https://www.goindigo.in/web-check-in.html', {
                waitUntil: 'networkidle2',
                timeout: 60000
              });
              await randomDelay(1000, 1500);

              // Re-enter PNR and lastName to access next passenger
              await this.findBooking({ pnr, lastName });
              await randomDelay(1000, 1500);

              // Navigate back to view.html?addonOptionIn=1
              await page.goto('https://www.goindigo.in/checkin/view.html?addonOptionIn=1', {
                waitUntil: 'networkidle2',
                timeout: 30000
              }).catch(e => this.logger.warn({ err: e.message }, 'Navigation to view.html warning (non-fatal)'));

              await randomDelay(1500, 2500);
              this.logger.debug({ nextPassenger: passengerIndex + 2 }, '✅ [downloadBoardingPass] Ready for next passenger');
            }
          } catch (passengerErr) {
            this.logger.error({
              passengerIndex: passengerIndex + 1,
              passengerName,
              error: passengerErr.message
            }, `❌ [downloadBoardingPass] Failed to download for passenger ${passengerIndex + 1}: ${passengerName}`);
            throw passengerErr;
          }
        }

        this.logger.debug({
          totalPassengers: passengersArray.length,
          completedAt: new Date().toISOString()
        }, `🎉 [downloadBoardingPass] MULTI-PASSENGER LOOP COMPLETE: Successfully downloaded ${passengersArray.length} boarding passes`);
        return { ok: true, passengersDownloaded: passengersArray.length };
      }
    } catch (multiPassengerErr) {
      this.logger.error({
        error: multiPassengerErr.message,
        stack: multiPassengerErr.stack
      }, '❌ [downloadBoardingPass] Multi-passenger loop failed');
      throw multiPassengerErr;
    }
    // └────────────────────────────────────────────────────────────────
  } else {
    this.logger.warn({
      popups: initialPageTrace.popups
    }, '⚠️ [downloadBoardingPass] No success message visible (may have been dismissed)');
  }
  // └────────────────────────────────────────────────────────────────

  // CASE 1: Dangerous-Goods page (shown after passenger form submission)
  // Need to click checkbox and then "Agree and Continue" to navigate to boarding pass
  if (currentUrl.includes('/checkin/dangerous-goods.html')) {
    this.logger.debug('downloadBoardingPass: on dangerous-goods.html — handling agreement checkbox and button');

    try {
      // Step 1: Click the dangerous-goods checkbox if present
      const checkboxSelector = 'div.col-9 label';
      const checkboxElem = await page.$(checkboxSelector).catch(() => null);

      if (checkboxElem) {
        this.logger.debug({ selector: checkboxSelector }, 'downloadBoardingPass: clicking dangerous-goods agreement checkbox');
        await page.$eval(checkboxSelector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
        await randomDelay(500, 800);
        await page.click(checkboxSelector);
        await randomDelay(300, 500);
        this.logger.debug('downloadBoardingPass: ✅ dangerous-goods checkbox clicked');
      } else {
        this.logger.warn('downloadBoardingPass: dangerous-goods checkbox not found');
      }

      // Step 2: Click "Agree and Continue" button with retry logic
      const agreeSelectors = ['::-p-aria(Agree and Continue)', 'div > div.container button', '::-p-text(Agree and Continue)'];
      let agreeClicked = false;

      for (const sel of agreeSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.debug({ selector: sel }, 'downloadBoardingPass: clicking "Agree and Continue" button');
          try {
            const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
            await page.click(sel);
            await navPromise;
            await randomDelay(1000, 1500);
            agreeClicked = true;
            break;
          } catch (clickErr) {
            this.logger.warn({ selector: sel, error: clickErr.message }, 'downloadBoardingPass: first attempt failed, retrying...');
          }
        }
      }

      // ┌─ SAME-PAGE RETRY: If first attempt failed, wait and retry ──────────
      if (!agreeClicked) {
        this.logger.warn('downloadBoardingPass: "Agree and Continue" button not found/clickable on first attempt — waiting and retrying');
        await randomDelay(2000, 3000);

        for (const sel of agreeSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            try {
              this.logger.debug({ selector: sel, attempt: 'retry' }, 'downloadBoardingPass: clicking "Agree and Continue" button on retry');
              const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
              await page.click(sel);
              await navPromise;
              await randomDelay(1000, 1500);
              this.logger.debug({ selector: sel }, 'downloadBoardingPass: ✅ "Agree and Continue" button clicked successfully on retry');
              agreeClicked = true;
              break;
            } catch (retryErr) {
              this.logger.warn({ selector: sel, error: retryErr.message }, 'downloadBoardingPass: retry attempt also failed');
            }
          }
        }
      }

      if (!agreeClicked) {
        this.logger.warn('downloadBoardingPass: "Agree and Continue" button not found on dangerous-goods page after retry');
      }

      const urlAfterAgree = page.url();
      this.logger.debug({ url: urlAfterAgree }, 'downloadBoardingPass: URL after "Agree and Continue" click');

    } catch (err) {
      this.logger.warn({ err: err.message }, 'downloadBoardingPass: error handling dangerous-goods page (non-fatal, continuing)');
    }
  }

  // CASE 2: View/Extras page (add-ons/extras page instead of direct boarding pass)
  // Navigate through it to reach the boarding pass print page.
  if (currentUrl.includes('/checkin/view.html')) {
    this.logger.debug('downloadBoardingPass: on view.html — scanning for navigation to print page');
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
        this.logger.debug({ selector: sel }, 'downloadBoardingPass: clicking view.html navigation element');
        await el.click().catch(() => {});
        await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => {});
        await randomDelay(800, 1200); // Reduced from 1500-2500ms
        navigated = true;
        break;
      }
    }
    const urlAfterNav = page.url();
    this.logger.debug({ url: urlAfterNav, navigated }, 'downloadBoardingPass: URL after view.html handling');

    // If still on view.html, navigate directly to print.html (SPA keeps session state)
    if (urlAfterNav.includes('/checkin/view.html')) {
      this.logger.debug('downloadBoardingPass: still on view.html — navigating directly to print.html');
      await page.goto('https://www.goindigo.in/checkin/print.html', {
        waitUntil: 'networkidle2',
        timeout: 30000,
      }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: direct navigation to print.html failed'));
      await randomDelay(1000, 1500); // Reduced from 2000-3000ms
      this.logger.debug({ url: page.url() }, 'downloadBoardingPass: URL after direct navigation');
    }
  }

  try {
    client = await page.createCDPSession();
    await client.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: outputDir,
      eventsEnabled: true,
    }).catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP setDownloadBehavior failed (non-fatal)'));
    this.logger.debug({ outputDir }, 'downloadBoardingPass: download behavior configured');

    // Cancel the cab-booking auto-redirect IndiGo fires after check-in
    this.logger.debug('downloadBoardingPass: checking for cab-redirect banner');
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
        this.logger.debug({ selector: sel }, 'downloadBoardingPass: cab-redirect banner found — clicking CANCEL');
        await el.click().catch(() => {});
        cabCancelled = true;
        break;
      }
    }
    if (!cabCancelled) {
      this.logger.debug('downloadBoardingPass: no cab-redirect banner (already dismissed or not present)');
    }
    await randomDelay(200, 400);  // Reduced from 500-1000ms

    const urlAfterCabCheck = page.url();
    this.logger.debug({ url: urlAfterCabCheck }, 'downloadBoardingPass: page URL after cab-redirect check');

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
        this.logger.debug({ url: ev.response.url }, 'downloadBoardingPass: PDF response detected');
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

    // Detect passengers on the boarding pass page (for logging if needed)
    const passengersOnPage = await page.evaluate(() => {
      const passengers = Array.from(document.querySelectorAll('[class*="passenger"]'));
      return passengers.map((pax, idx) => ({
        index: idx,
        text: (pax.innerText || '').substring(0, 200).trim(),
        className: pax.className,
      }));
    }).catch(() => []);

    // ┌──────────────────────────────────────────────────────────────────────────
    // │ DETECT SINGLE PASSENGER FOR PDF NAMING
    // │ If only 1 passenger on booking (and not already selected via parameter)
    // │ → Extract name from page and store for PDF naming
    // └──────────────────────────────────────────────────────────────────────────
    if (!this._selectedPassenger && passengersOnPage.length === 1) {
      const singlePassengerText = passengersOnPage[0].text;
      // Try to extract passenger name from page text (typically "MR John Doe" or similar)
      const nameMatch = singlePassengerText.match(/^(MR|MS|MRS|DR|PROF|CAPT|COL)\s+(.+?)$/i);
      if (nameMatch) {
        this._singlePassengerName = `${nameMatch[1]} ${nameMatch[2]}`.trim();
        this.logger.debug({ passengerName: this._singlePassengerName }, 'downloadBoardingPass: [Single Passenger] Detected and stored for PDF naming');
      }
    }

    // ===== VALIDATE PRINT.HTML PAGE HAS REQUIRED CONTENT =====
    // Check if we're on print.html and if it has the download button
    const currentPageUrl = page.url();
    const isOnPrintPage = currentPageUrl && currentPageUrl.includes('/checkin/print.html');

    if (isOnPrintPage) {
      this.logger.debug({ url: currentPageUrl }, 'downloadBoardingPass: validating print.html page content');

      // Quick check: Does the page have a download button?
      let downloadButtonFound = await page.evaluate(() => {
        const selectors = [
          '.boarding-action-item:has(.icon-download)',
          'i.icon-download',
          '[class*="download" i]',
          'button::-p-text(Download)',
        ];
        for (const sel of selectors) {
          if (document.querySelector(sel)) return true;
        }
        return false;
      }).catch(() => false);

      if (!downloadButtonFound) {
        this.logger.warn({ url: currentPageUrl }, '⚠️ downloadBoardingPass: download button NOT FOUND — retrying 3 times to find it');

        // ✅ RETRY 3 TIMES to find the download button (handle blocking popups)
        let retryCount = 0;
        const maxRetries = 3;
        while (retryCount < maxRetries && !downloadButtonFound) {
          retryCount++;
          this.logger.debug({ attempt: retryCount, maxAttempts: maxRetries }, `📍 [downloadButton Retry ${retryCount}/3] Waiting for download button to become visible...`);

          // Wait for blocking popups to dismiss themselves
          await randomDelay(1500, 2500);

          // Check again if download button is now visible
          downloadButtonFound = await page.evaluate(() => {
            const selectors = [
              '.boarding-action-item:has(.icon-download)',
              'button[class*="download" i]',
              'a[class*="download" i]',
              '[class*="download" i]',
              'button::-p-text(Download)',
            ];
            for (const sel of selectors) {
              const elem = document.querySelector(sel);
              if (elem && elem.offsetParent !== null) {
                return true;
              }
            }
            return false;
          }).catch(() => false);

          if (downloadButtonFound) {
            this.logger.debug({ attempt: retryCount }, `✅ [downloadButton Retry ${retryCount}/3] Download button FOUND on retry!`);
            break;
          } else {
            this.logger.warn({ attempt: retryCount }, `⚠️ [downloadButton Retry ${retryCount}/3] Still not found, will retry...`);
          }
        }

        if (!downloadButtonFound) {
          this.logger.warn({ url: currentPageUrl }, '❌ downloadBoardingPass: download button NOT FOUND after 3 retries — falling back to direct PDF generation');
        }

        // Try direct PDF generation using Puppeteer instead of looking for button
        try {
          const { filePath: pdfPath } = this._generatePdfFileName(outputDir);

          this.logger.debug({ pdfPath }, 'downloadBoardingPass: generating PDF directly from print.html');
          await page.pdf({
            path: pdfPath,
            format: 'A4',
            margin: { top: '0.4in', bottom: '0.4in', left: '0.4in', right: '0.4in' },
            printBackground: true,
            timeout: 30000
          });

          this.logger.debug({ pdfPath }, '✅ downloadBoardingPass: PDF generated successfully via direct generation');
          // Upload to S3 and return s3 result
          return await this._uploadBoardingPassToS3(pdfPath);
        } catch (pdfErr) {
          this.logger.warn({ err: pdfErr.message }, 'downloadBoardingPass: direct PDF generation failed — will retry from web-check-in form');

          // Fallback: Retry from web-check-in form
          this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
          if (this._lastPnr && this._downloadRetryCount <= 2) {
            this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: retrying from web-check-in form');
            try {
              await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });

              // Strip URL parameters added by IndiGo's SPA
              const printValidationRetryUrl = page.url();
              if (printValidationRetryUrl.includes('?')) {
                const urlObj = new URL(printValidationRetryUrl);
                this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass: stripping IndiGo parameters');
                await page.evaluate(() => {
                  window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
                });
                await randomDelay(1000, 2000);
              }

              await this.humanWarmup();
              await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

              // Use stored original checkIn parameters to ensure complete flow is retried with same input
              const storedCheckInParams = this._originalParams.checkIn || {};
              this.logger.debug({
                restoredParams: storedCheckInParams,
                reason: 'downloadBoardingPass retry #1',
                resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
              }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

              // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
              // This gives checkIn a full 3 attempts even if the previous checkIn used some retries
              this._checkinRetryDepth = 0;

              await this.checkIn(storedCheckInParams);
              return this.downloadBoardingPass({ outputDir });
            } catch (e) {
              this.logger.error({ err: e.message }, 'downloadBoardingPass: retry from web-check-in failed');
              throw e;
            }
          }

          throw new Error('download_button_not_found_failed_automation: print.html page missing download button and direct PDF generation failed after retries');
        }
      }

      this.logger.debug({ url: currentPageUrl }, '✅ downloadBoardingPass: print.html page validation passed');
    }

    // ===== ENSURE DOWNLOAD BUTTON IS READY =====
    // Wait for the download button to be fully loaded before attempting interaction
    try {
      await page.waitForSelector('.boarding-action-item:has(.icon-download)', {
        visible: true,
        timeout: 5000
      }).catch(() => null);
      await randomDelay(500, 1000);
    } catch (_) {}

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
      this.logger.debug({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: attempt start');

      // --- Human warmup — scroll for Akamai signals, then return to top so button is findable ---
      const mouseMoves = 2 + (dlAttempt - 1) * 1;  // Reduced from 4 + (dlAttempt - 1) * 3
      const scrollDown = 220 + (dlAttempt - 1) * 80;

      await page.evaluate((amt) => window.scrollBy({ top: amt, behavior: 'smooth' }), scrollDown);
      await randomDelay(300 + dlAttempt * 100, 600 + dlAttempt * 150);  // Reduced from 600+200, 1100+300
      // Scroll fully back — the button must be in its natural position before we look for it
      await page.evaluate((amt) => window.scrollBy({ top: -amt, behavior: 'smooth' }), scrollDown);
      await randomDelay(400, 700);  // Reduced from 600-1000ms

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
          await randomDelay(100, 300);  // Reduced from 200-500ms
        }
      } catch (_) {}

      this.logger.debug({ dlAttempt, mouseMoves, scrollDown }, 'downloadBoardingPass: human warmup done');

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
          this.logger.debug({ dlAttempt, buttonRetryCount }, 'downloadBoardingPass: retrying download button');
          await randomDelay(1500, 2500);
        }

        for (let selIndex = 0; selIndex < downloadSelectors.length; selIndex++) {
          const sel = downloadSelectors[selIndex];
          try {
            await page.waitForSelector(sel, { timeout: 5000, visible: true });
            this.logger.debug({ selector: sel, dlAttempt }, 'downloadBoardingPass: download button found — clicking');
            await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
            await randomDelay(500, 800);
            await this._moveToElement(page, sel);
            await randomDelay(300, 600);
            await page.click(sel);
            this.logger.debug({ selector: sel, dlAttempt }, 'downloadBoardingPass: download button clicked OK');
            clicked = true;
            break;
          } catch (_) {}
        }
        buttonRetryCount++;
      }

      if (!clicked) {
        this.logger.warn({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: download button not found — retrying');
        if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) continue;

        // All download attempts exhausted — retry the full flow from the check-in form
        this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
        if (this._lastPnr && this._downloadRetryCount <= 2) {
          this.logger.warn({ attempt: this._downloadRetryCount }, 'downloadBoardingPass: retrying from check-in form');
          await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 })
            .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass retry: navigation warning'));

          // Strip URL parameters added by IndiGo's SPA
          const dlRetryUrl = page.url();
          if (dlRetryUrl.includes('?')) {
            const urlObj = new URL(dlRetryUrl);
            this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass retry: stripping IndiGo parameters');
            await page.evaluate(() => {
              window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
            });
            await randomDelay(1000, 2000);
          }

          await this.humanWarmup();
          await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

          // Use stored original checkIn parameters to ensure complete flow is retried with same input
          const storedCheckInParams = this._originalParams.checkIn || {};
          this.logger.debug({
            restoredParams: storedCheckInParams,
            reason: 'downloadBoardingPass retry #2 (button not found)',
            resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
          }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

          // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
          this._checkinRetryDepth = 0;

          await this.checkIn(storedCheckInParams);
          return this.downloadBoardingPass({ outputDir });
        }

        const dlErr = new Error(`downloadBoardingPass: Download button not found after ${MAX_DOWNLOAD_ATTEMPTS} attempts`);
        this.logger.error({ dlAttempt, maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, dlErr.message);
        // Capture error state before throwing
        await this._captureErrorScreenshot(this._currentRunId, 'download-button-not-found').catch(() => {});
        throw dlErr;
      }

      // --- 5s rapid scan after click: DOM mutations + iframe + popups + mouse drift ---
      this.logger.debug({ dlAttempt }, 'popup-track: starting 5s rapid-scan (25 × 200ms)');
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
          this.logger.debug({ dlAttempt, tick: tick + 1, mutations }, 'popup-track: DOM mutations');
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
            this.logger.debug({ dlAttempt, tick: tick + 1, bodyLen: iframeState.bodyLen }, 'popup-track: iframe#printWindow has HTML content');
            break;
          }
          if (iframeState.src && (iframeState.src.startsWith('http') || iframeState.src.startsWith('blob:'))) {
            this.logger.debug({ dlAttempt, tick: tick + 1, src: iframeState.src.slice(0, 80) }, 'popup-track: iframe#printWindow src resolved');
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
            this.logger.debug({ dlAttempt, tick: tick + 1, popups }, 'popup-track: visible overlays/popups detected');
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
      if (domChanges.length > 0) this.logger.debug({ dlAttempt, changes: domChanges }, 'popup-track: DOM mutations (final drain)');

      this.logger.debug(
        { dlAttempt, rapidIframeSrc: rapidIframeSrc.slice(0, 80), rapidIframeBodyLen },
        'popup-track: rapid-scan complete'
      );

      // --- Handle popup ---
      if (firstPopupInfo) {
        this.logger.debug({ dlAttempt, popup: firstPopupInfo }, 'popup-track: handling popup');
        const confirmTexts = ['download', 'confirm', 'ok', 'yes', 'proceed', 'continue', 'accept', 'get', 'passenger', 'all'];
        let handled = false;
        for (const btn of (firstPopupInfo.buttons || [])) {
          if (confirmTexts.some(c => btn.text.toLowerCase().includes(c))) {
            this.logger.debug({ button: btn }, 'popup-track: clicking confirm button');
            try {
              await page.evaluate((cls) => {
                const el = Array.from(document.querySelectorAll('button, [role="button"], a')).find(b => b.className === cls);
                if (el) el.click();
              }, btn.classes);
              this.logger.debug({ button: btn }, 'popup-track: confirm button clicked');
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
        this.logger.debug({ dlAttempt }, 'popup-track: no popup detected');
      }

      // --- Seed iframe vars from rapid scan ---
      iframeSrc = (rapidIframeSrc && (rapidIframeSrc.startsWith('http') || rapidIframeSrc.startsWith('blob:')))
        ? rapidIframeSrc : null;
      iframeBodyLength = rapidIframeBodyLen > 100 ? rapidIframeBodyLen : 0;

      // --- Slow poll if rapid scan missed the iframe ---
      if (!iframeSrc && !iframeBodyLength) {
        this.logger.debug({ dlAttempt }, 'downloadBoardingPass: iframe not found in rapid scan — slow-polling up to 15s');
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
            this.logger.debug({ dlAttempt, iframeSrc: result.src.slice(0, 80) }, 'downloadBoardingPass: iframe src resolved');
            break;
          }
          if (result.bodyLen > 100) {
            iframeBodyLength = result.bodyLen;
            this.logger.debug({ dlAttempt, bodyLen: result.bodyLen }, 'downloadBoardingPass: iframe has HTML content');
            break;
          }

          // Periodic error popup detection during slow-poll (every 3 polls)
          if (poll % 3 === 0) {
            const errorPopup = await this._detectErrorPopup(page).catch(() => null);
            if (errorPopup) {
              this.logger.error({ dlAttempt, poll, popup: errorPopup }, 'downloadBoardingPass: error popup detected during iframe wait — will retry');
              throw new Error(`IndiGo: error popup during boarding pass download — ${errorPopup.text.slice(0, 200)}`);
            }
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
        this.logger.debug({ dlAttempt, iframeSrc: iframeSrc?.slice(0, 80) || '', iframeBodyLength }, 'downloadBoardingPass: iframe resolved during rapid scan');
      }

      // --- Break if iframe found, otherwise prepare for next attempt ---
      if (iframeSrc || iframeBodyLength) {
        this.logger.debug({ dlAttempt }, 'downloadBoardingPass: iframe found — proceeding to PDF extraction');
        break;
      }

      this.logger.warn({ dlAttempt }, 'downloadBoardingPass: Akamai likely blocked iframe injection on this attempt');

      if (dlAttempt < MAX_DOWNLOAD_ATTEMPTS) {
        // Pause with extra scroll + mouse to rebuild Akamai behavioural score before retry
        this.logger.debug({ dlAttempt }, 'downloadBoardingPass: pausing with human activity before retry');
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
      this.logger.error({ maxAttempts: MAX_DOWNLOAD_ATTEMPTS }, 'downloadBoardingPass: iframe not found after all attempts — Akamai blocked; will retry from web-check-in form');

      // Retry from web-check-in form instead of trying fallback approaches
      this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
      if (this._lastPnr && this._downloadRetryCount <= 2) {
        this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: iframe not found — retrying from web-check-in form');
        try {
          await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });

          // Strip URL parameters added by IndiGo's SPA
          const iframeRetryUrl = page.url();
          if (iframeRetryUrl.includes('?')) {
            const urlObj = new URL(iframeRetryUrl);
            this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass iframe retry: stripping IndiGo parameters');
            await page.evaluate(() => {
              window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
            });
            await randomDelay(1000, 2000);
          }

          await this.humanWarmup();
          await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

          // Use stored original checkIn parameters to ensure complete flow is retried with same input
          const storedCheckInParams = this._originalParams.checkIn || {};
          this.logger.debug({
            restoredParams: storedCheckInParams,
            reason: 'downloadBoardingPass retry #3 (iframe not found)',
            resetRetryDepth: 'YES - Fresh checkIn call from downloadBoardingPass'
          }, '🔄 Restoring original checkIn parameters from storage & resetting retry counter');

          // CRITICAL: Reset retry counter for fresh checkIn call from downloadBoardingPass context
          this._checkinRetryDepth = 0;

          await this.checkIn(storedCheckInParams);
          return this.downloadBoardingPass({ outputDir });
        } catch (e) {
          this.logger.error({ err: e.message }, 'downloadBoardingPass: retry from web-check-in failed');
          throw e;
        }
      }

      throw new Error('download_button_not_found_failed_automation: iframe not found after retries — boarding pass download failed');
    }

    // --- Download via browser-context fetch (preserves session cookies, works headful) ---
    if (iframeSrc) {
      this.logger.debug({ url: iframeSrc.startsWith('blob:') ? iframeSrc.slice(0, 80) + '…' : iframeSrc }, 'downloadBoardingPass: fetching iframe content via page.evaluate fetch');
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

        const { filePath } = this._generatePdfFileName(outputDir);
        fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
        this.logger.debug({ filePath }, 'downloadBoardingPass: iframe content saved via fetch');
        return filePath;
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe fetch failed — trying next approach');
      }
    }

    // --- Fallback: get PDF body from CDP network response (if PDF URL was intercepted) ---
    if (pdfResponse) {
      this.logger.debug({ url: pdfResponse.url }, 'downloadBoardingPass: fetching PDF body via CDP getResponseBody');
      try {
        const bodyResult = await client.send('Network.getResponseBody', { requestId: pdfResponse.requestId });
        const { filePath } = this._generatePdfFileName(outputDir);
        fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
        this.logger.debug({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody');
        return filePath;
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP getResponseBody failed');
      }
    }

    // --- Fallback: navigate new page to iframe src URL (same browser session = same cookies) ---
    if (iframeSrc && iframeSrc.startsWith('http')) {
      this.logger.debug({ url: iframeSrc }, 'downloadBoardingPass: opening new page to iframe src URL');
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
          this.logger.debug({ file }, 'downloadBoardingPass: file downloaded via iframe URL navigation');
          if (newClient) await newClient.detach().catch(() => {});
          await newPage.close().catch(() => {});
          return file;
        }

        // Try CDP response body from the new page
        if (iframePdfRequestId) {
          const bodyResult = await newClient.send('Network.getResponseBody', { requestId: iframePdfRequestId }).catch(() => null);
          if (bodyResult) {
            const { filePath } = this._generatePdfFileName(outputDir);
            fs.writeFileSync(filePath, Buffer.from(bodyResult.body, bodyResult.base64Encoded ? 'base64' : 'utf8'));
            this.logger.debug({ filePath }, 'downloadBoardingPass: PDF saved via CDP getResponseBody (new page)');
            if (newClient) await newClient.detach().catch(() => {});
            await newPage.close().catch(() => {});
            return filePath;
          }
        }

        // Print the new page as PDF using Puppeteer
        const { filePath } = this._generatePdfFileName(outputDir);
        await newPage.pdf({ path: filePath, format: 'A4', printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
        this.logger.debug({ filePath }, 'downloadBoardingPass: page printed to PDF via Puppeteer (new page)');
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
      this.logger.debug({ iframeBodyLength }, 'downloadBoardingPass: rendering iframe boarding-pass HTML in new page');
      let bpPage = null;
      let bpClient = null;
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

        this.logger.debug({ iframeScrollW, iframeScrollH }, 'downloadBoardingPass: iframe content dimensions');

        let iframeHtml = rawHtml;
        if (iframeHtml && iframeHtml.length > 100) {
          // Add base href so all relative URLs (images, fonts, stylesheets) resolve correctly
          iframeHtml = iframeHtml.replace(/<head([^>]*)>/i, m => `${m}<base href="https://www.goindigo.in/">`);

          bpPage = await this.browser.newPage();
          bpClient = await bpPage.createCDPSession();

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
          this.logger.debug('downloadBoardingPass: establishing goindigo.in origin for font CORS');
          await bpPage.goto('https://www.goindigo.in/', { waitUntil: 'domcontentloaded', timeout: 20000 })
            .catch(e => this.logger.warn({ err: e.message }, 'downloadBoardingPass: origin-nav warning (non-fatal)'));

          this.logger.debug({ vpWidth, vpHeight }, 'downloadBoardingPass: new page viewport set');

          // ┌─ SETCONTENT WITH ROBUST ERROR HANDLING ─────────────────────────────
          // │ Use 'load' instead of 'networkidle2' (less strict, won't hang)
          // │ networkidle2 waits for all network requests to complete, but some
          // │ requests may never finish (e.g., analytics, ad networks, service workers)
          // │ Using 'load' ensures DOM is ready even if background requests continue
          // └────────────────────────────────────────────────────────────────────
          try {
            this.logger.debug('downloadBoardingPass: calling setContent with load wait condition');
            await bpPage.setContent(iframeHtml, { waitUntil: 'load', timeout: 30000 });
            this.logger.debug('downloadBoardingPass: setContent completed successfully');
          } catch (setContentErr) {
            this.logger.error({
              error: setContentErr.message,
              timeout: '30000ms'
            }, '❌ downloadBoardingPass: setContent failed — will retry from check-in');

            // Close the broken page and trigger retry from check-in form
            try { await bpPage.close(); } catch (_) {}

            this._downloadRetryCount = (this._downloadRetryCount || 0) + 1;
            if (this._lastPnr && this._downloadRetryCount <= 2) {
              this.logger.warn({ attempt: this._downloadRetryCount, maxAttempts: 3 }, 'downloadBoardingPass: setContent failed — retrying from web-check-in form');
              try {
                await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2', timeout: 60000 });
                const setContentRetryUrl = page.url();
                const urlObj = new URL(setContentRetryUrl);
                const cleanUrl = urlObj.origin + urlObj.pathname;
                this.logger.warn({ parameters: Array.from(urlObj.searchParams.keys()).join(', ') }, 'downloadBoardingPass setContent retry: stripping IndiGo parameters');

                await page.evaluate((clean) => {
                  window.history.pushState({}, document.title, clean);
                }, cleanUrl);

                const storedCheckInParams = this._originalParams.checkIn || {};
                this.logger.debug({
                  restoredParams: storedCheckInParams,
                  reason: 'downloadBoardingPass setContent retry',
                  resetRetryDepth: 'YES'
                }, '🔄 Restoring original checkIn parameters for setContent retry');

                this._checkinRetryDepth = 0;
                const { mobile, email, passengersArray } = storedCheckInParams;
                await this.checkIn(storedCheckInParams);
                return this.downloadBoardingPass({ outputDir });
              } catch (retryErr) {
                this.logger.error({ err: retryErr.message }, 'downloadBoardingPass setContent retry failed');
                throw retryErr;
              }
            }
            throw setContentErr;
          }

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
          this.logger.debug({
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

          this.logger.debug({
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

          this.logger.debug('downloadBoardingPass: printing boarding pass page to PDF');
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
            const { filePath } = this._generatePdfFileName(outputDir);
            fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
            this.logger.debug({ filePath }, 'downloadBoardingPass: boarding pass PDF saved (external CSS)');
            // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
            this.logger.debug('VISUAL DEBUG: PDF_GENERATED');
            // └────────────────────────────────────────────────────────────────────────
            if (bpClient) await bpClient.detach().catch(() => {});
            await bpPage.close();
            // ━━━ S3 UPLOAD & RETURN ━━━ (upload to S3 + generate pre-signed URL)
            return await this._uploadBoardingPassToS3(filePath);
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
    this.logger.debug('downloadBoardingPass: Akamai-block path — extracting boarding pass HTML for new-tab render');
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
          this.logger.debug({ selector: sel, htmlLen: html.length }, 'downloadBoardingPass: boarding pass section extracted from print.html');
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
        this.logger.debug({ htmlLen: bpHtml?.length || 0 }, 'downloadBoardingPass: using stripped full-page HTML for new-tab render');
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

        this.logger.debug('downloadBoardingPass: loading extracted HTML in new tab');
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

        this.logger.debug({ pdfDiag: abDiag }, 'pdf-diagnostics (akamai-path): full pre-print browser state');
        const abLoadedFonts   = (abDiag.fonts||[]).filter(f=>f.status==='loaded');
        const abErrorFonts    = (abDiag.fonts||[]).filter(f=>f.status==='error');
        const abUnloadedFonts = (abDiag.fonts||[]).filter(f=>f.status==='unloaded');
        const abFailedSheets  = (abDiag.sheets||[]).filter(s=>s.status==='NOT_LOADED');
        this.logger.debug(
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
          this.logger.debug(
            { el: label, fontSize: info.fontSize, fontWeight: info.fontWeight, fontFamily: info.fontFamily, textAlign: info.textAlign, rect: info.rect, text: info.text },
            `pdf-diagnostics (akamai-path) element: ${label}`
          );
        }
        // ── End diagnostics ───────────────────────────────────────────────────

        await randomDelay(1200, 2000);

        this.logger.debug('downloadBoardingPass: CDP printToPDF on extracted boarding pass HTML');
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
          const { filePath } = this._generatePdfFileName(outputDir);
          fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
          this.logger.debug({ filePath }, 'downloadBoardingPass: clean PDF saved from extracted page HTML (Akamai-block path)');
          // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
          this.logger.debug('VISUAL DEBUG: PDF_GENERATED');
          // └────────────────────────────────────────────────────────────────────────
          if (abClient) await abClient.detach().catch(() => {});
          // ━━━ S3 UPLOAD & RETURN ━━━ (Akamai block path)
          return await this._uploadBoardingPassToS3(filePath);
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
    this.logger.debug('downloadBoardingPass: trying CDP Page.printToPDF on main boarding pass page');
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
        const { filePath } = this._generatePdfFileName(outputDir);
        fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
        this.logger.debug({ filePath }, 'downloadBoardingPass: main boarding pass page printed to PDF via CDP');
        // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
        this.logger.debug('VISUAL DEBUG: PDF_GENERATED');
        // └────────────────────────────────────────────────────────────────────────
        // ━━━ S3 UPLOAD & RETURN ━━━ (CDP print path)
        return await this._uploadBoardingPassToS3(filePath);
      }
    } catch (e) {
      this.logger.warn({ err: e.message }, 'downloadBoardingPass: CDP Page.printToPDF on main page failed');
    }

    // --- Fallback: save iframe HTML for manual print ---
    if (iframeBodyLength > 100) {
      this.logger.debug('downloadBoardingPass: saving iframe HTML as file (open in browser → print → Save as PDF)');
      try {
        const iframeHtml = await page.evaluate(() => {
          const iframe = document.getElementById('printWindow');
          return iframe?.contentDocument?.documentElement?.outerHTML || '';
        });
        if (iframeHtml && iframeHtml.length > 100) {
          const fileName = `boarding-pass-${Date.now()}.html`;
          const filePath = path.join(outputDir, fileName);
          fs.writeFileSync(filePath, iframeHtml, 'utf8');
          this.logger.debug({ filePath }, 'downloadBoardingPass: iframe HTML saved');
          // ━━━ S3 UPLOAD & RETURN ━━━ (iframe HTML path)
          return await this._uploadBoardingPassToS3(filePath);
        }
      } catch (e) {
        this.logger.warn({ err: e.message }, 'downloadBoardingPass: iframe HTML extraction failed');
      }
    }

      // --- Last resort: poll outputDir for 30s in case a file does appear ---
      this.logger.debug({ outputDir }, 'downloadBoardingPass: last resort — polling for downloaded file (30s)');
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
              this.logger.debug({ file }, 'downloadBoardingPass: new file detected via polling');
              resolve(file);
          }
        } catch (_) {}
      }, 500);
    });

    this.logger.debug({ passFile }, 'downloadBoardingPass: file detected and ready for S3 upload');
    // ┌─ S3 UPLOAD & RETURN ────────────────────────────────────────
    // Upload via helper function (handles all return paths)
    // Returns: S3 result with pre-signed URL or local path fallback
    return await this._uploadBoardingPassToS3(passFile);
  } finally {
    if (client) await client.detach().catch(() => {});
  }
}

// ┌─────────────────────────────────────────────────────────────────────────────
// │ MULTI-PASSENGER HELPER: Download single passenger boarding pass
// │ Used in multi-passenger flows to download each passenger's boarding pass
// └─────────────────────────────────────────────────────────────────────────────
async function _downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir) {
  this.logger.debug({
    passengerIndex: passengerIndex + 1,
    passengerName
  }, `📥 [_downloadSinglePassengerBoardingPass] Starting download for: ${passengerName}`);

  try {
    // ┌─ STEP 1: Find and click passenger row on view.html?addonOptionIn=1 ─────
    // The passenger selection is typically done by clicking a row or selector
    // that corresponds to the passenger in the view.html page
    this.logger.debug({ passengerIndex, passengerName }, 'Step 1: Locating passenger row on view.html');

    const currentUrl = page.url();
    if (!currentUrl.includes('view.html')) {
      this.logger.warn({ url: currentUrl }, '⚠️ _downloadSinglePassengerBoardingPass: Not on view.html — may not find passenger');
    }

    // Find all passenger rows (typically divs with passenger data)
    const passengerRows = await page.evaluate(() => {
      // Look for passenger selection elements
      const rows = Array.from(document.querySelectorAll('[class*="passenger"], [class*="select"], div.wc-passenger-selection'))
        .filter(el => el.offsetParent !== null) // Only visible
        .map((el, idx) => ({
          index: idx,
          classes: el.className,
          text: el.innerText?.slice(0, 100) || '',
          selector: el.className ? `.${el.className.split(' ')[0]}` : 'div'
        }));
      return rows;
    }).catch(() => []);

    if (passengerRows.length === 0) {
      this.logger.warn('⚠️ _downloadSinglePassengerBoardingPass: No passenger rows found on page');
    } else {
      this.logger.debug({
        passengerRowsFound: passengerRows.length,
        rows: passengerRows
      }, 'Step 1: Found passenger rows');
    }

    // Click on the passenger at the given index (if multiple passengers)
    if (passengerIndex < passengerRows.length) {
      try {
        // Try clicking the passenger row at this index
        const passengerSelectors = [
          `div.wc-passenger-selection:nth-of-type(${passengerIndex + 1})`,
          `[class*="passenger"]:nth-of-type(${passengerIndex + 1})`,
          'div.wc-passenger-selection'
        ];

        let passengerClicked = false;
        let extractedPassengerName = null;

        for (const sel of passengerSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            this.logger.debug({ selector: sel, passengerIndex }, `Step 1: Clicking passenger ${passengerIndex + 1} with selector: ${sel}`);
            await page.$eval(sel, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
            await randomDelay(500, 800);

            // Extract passenger name BEFORE clicking
            try {
              extractedPassengerName = await page.$eval(sel, el => {
                // Try to find passenger name in the clicked element
                const nameElem = el.querySelector('[class*="name"], [class*="Name"], .passenger-name, .name');
                if (nameElem) return nameElem.textContent?.trim() || null;
                // Fallback: get text content of the element itself
                const text = el.textContent?.trim() || '';
                // Extract first line or first meaningful text
                const name = text.split('\n')[0]?.trim();
                return name && name.length > 0 ? name : null;
              }).catch(() => null);

              if (extractedPassengerName) {
                this.logger.debug({ passengerIndex, extractedName: extractedPassengerName }, `Step 1: Extracted passenger name: ${extractedPassengerName}`);
                // Store for S3 upload later
                this._currentPassengerName = extractedPassengerName;
              }
            } catch (extractErr) {
              this.logger.debug({ error: extractErr.message }, 'Step 1: Could not extract passenger name from element');
            }

            await page.click(sel);
            await randomDelay(800, 1200);
            passengerClicked = true;
            this.logger.debug({ passengerIndex, passengerName: extractedPassengerName || 'not-extracted' }, `✅ Step 1: Passenger ${passengerIndex + 1} clicked`);
            break;
          }
        }

        if (!passengerClicked) {
          this.logger.warn({ passengerIndex }, '⚠️ Step 1: Could not click passenger — proceeding with current view');
        }
      } catch (clickErr) {
        this.logger.warn({ error: clickErr.message }, '⚠️ Step 1: Error clicking passenger (proceeding anyway)');
      }
    }

    // ┌─ STEP 2: Find and click "View Boarding Pass" or equivalent button ─────
    this.logger.debug({ passengerName }, 'Step 2: Locating boarding pass view button');

    const viewBpSelectors = [
      '::-p-text(View Boarding Pass)',
      'button::-p-text(View)',
      'a::-p-text(View Boarding Pass)',
      'div.boarding-pass-action-container > div:nth-of-type(1) > div',
      '[class*="view"][class*="pass"]',
      'button:contains("View")'
    ];

    let boardingPassPageNavigated = false;
    for (const sel of viewBpSelectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        this.logger.debug({ selector: sel }, `Step 2: Found "View Boarding Pass" button — clicking`);
        try {
          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
          await page.click(sel);
          await navPromise;
          await randomDelay(1000, 1500);
          boardingPassPageNavigated = true;
          this.logger.debug({ url: page.url() }, '✅ Step 2: Navigated to boarding pass page');
          break;
        } catch (clickErr) {
          this.logger.debug({ selector: sel, error: clickErr.message }, 'Step 2: Click failed for this selector');
        }
      }
    }

    if (!boardingPassPageNavigated) {
      this.logger.warn('⚠️ Step 2: Could not navigate to boarding pass page');
    }

    // ┌─ STEP 3: Download the boarding pass PDF ──────────────────────────────
    this.logger.debug({ passengerName }, `Step 3: Downloading PDF for ${passengerName}`);

    // Use the main downloadBoardingPass logic to extract and save the PDF
    // but with custom filename based on passenger name
    const downloadResult = await this._downloadBoardingPassPDF(page, passengerName, outputDir);

    if (downloadResult && downloadResult.ok) {
      this.logger.debug({
        passengerIndex: passengerIndex + 1,
        passengerName,
        filePath: downloadResult.filePath
      }, `✅ Step 3: Successfully downloaded PDF for ${passengerName}`);
      return downloadResult;
    } else {
      throw new Error(`Failed to download PDF for ${passengerName}`);
    }
  } catch (err) {
    this.logger.error({
      passengerIndex: passengerIndex + 1,
      passengerName,
      error: err.message
    }, `❌ _downloadSinglePassengerBoardingPass: Failed for ${passengerName}`);
    throw err;
  }
}

// ┌─────────────────────────────────────────────────────────────────────────────
// │ HELPER: Download boarding pass PDF with custom passenger filename
// └─────────────────────────────────────────────────────────────────────────────
async function _downloadBoardingPassPDF(page, passengerName, outputDir) {
  this.logger.debug({ passengerName }, '_downloadBoardingPassPDF: Extracting and saving PDF');

  const fs = require('fs');
  const path = require('path');

  try {
    // Generate filename with passenger name
    const safePassengerName = passengerName.replace(/[^a-zA-Z0-9-_]/g, '_');
    const fileName = `${safePassengerName}.pdf`;
    const filePath = path.join(outputDir, fileName);

    // Try to extract from iframe first
    const iframeHtml = await page.evaluate(() => {
      const iframe = document.getElementById('printWindow');
      return iframe?.contentDocument?.documentElement?.outerHTML || '';
    }).catch(() => '');

    if (iframeHtml && iframeHtml.length > 100) {
      this.logger.debug({ fileName }, '_downloadBoardingPassPDF: Extracting from iframe');

      // Save as temporary HTML and convert to PDF
      const tempHtmlPath = path.join(outputDir, `temp_${safePassengerName}.html`);
      fs.writeFileSync(tempHtmlPath, iframeHtml, 'utf8');

      // For now, save the HTML (user can print to PDF manually)
      // or use a PDF library to convert
      this.logger.debug({ filePath }, '_downloadBoardingPassPDF: HTML saved (can be printed to PDF)');

      return { ok: true, filePath, type: 'html' };
    }

    // Fallback: Try CDP printToPDF
    const client = await page.target().createCDPSession().catch(() => null);
    if (client) {
      const pdfData = await client.send('Page.printToPDF', {
        printBackground: true,
        format: 'A4',
        marginTop: 0.197,
        marginBottom: 0.197,
        marginLeft: 0.197,
        marginRight: 0.197,
        preferCSSPageSize: false,
        scale: 1,
      }).catch(() => null);

      if (pdfData && pdfData.data && pdfData.data.length > 200) {
        fs.writeFileSync(filePath, Buffer.from(pdfData.data, 'base64'));
        this.logger.debug({ filePath }, `✅ _downloadBoardingPassPDF: PDF saved for ${passengerName}`);
        await client.detach().catch(() => {});
        return { ok: true, filePath, type: 'pdf' };
      }
      await client.detach().catch(() => {});
    }

    throw new Error('Could not extract PDF from page');
  } catch (err) {
    this.logger.error({ error: err.message }, '_downloadBoardingPassPDF: Failed to extract PDF');
    throw err;
  }
}

async function _uploadBoardingPassToS3(filePath) {
  this.logger.debug({ filePath }, 'boarding pass file ready for S3 upload');

  let s3Result = null;
  // ┌─ CHECK AWS CREDENTIALS & UPLOAD TO S3 ─────────────────────────
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    try {
      // Initialize S3 uploader with dedicated S3 logger
      const S3Uploader = require('../../../services/s3-uploader');
      const uploader = new S3Uploader(this.logger, this._currentRunId);

      // Determine passenger name - ONLY use if explicitly extracted when clicking passenger
      // Priority:
      //   0. knownPassengerName (authoritative identity passed by the orchestrator)
      //   1. currentPassengerName (extracted from current boarding pass page)
      //   2. singlePassengerName (for single passenger downloads)
      //   3. selectedPassenger (if explicitly selected)
      //   4. currentPassengerDetails.fullDetails (cached details - use only if no other source)
      //   5. 'unknown' (only if no passenger was actually selected)
      let passengerName = 'unknown';

      // ✅ MULTI-PASSENGER FIX: Prefer the known identity from the orchestrator over
      // page-extracted names. Extraction fails for the 2nd+ passenger and collapses to
      // 'unknown', so multiple passengers would share one S3 key and overwrite each other.
      if (this._knownPassengerName) {
        passengerName = this._knownPassengerName;
        this.logger.debug({ passenger: passengerName }, '📋 S3 Upload: Using known passenger name from orchestrator');
      } else if (this._currentPassengerName) {
        // Use extracted name from CURRENT boarding pass page (updated for each iteration)
        passengerName = this._currentPassengerName;
        this.logger.debug({ passenger: passengerName }, '📋 S3 Upload: Using current passenger name from boarding pass page');
      } else if (this._singlePassengerName) {
        // Single passenger scenario
        passengerName = this._singlePassengerName;
        this.logger.debug({ passenger: passengerName }, '📋 S3 Upload: Using single passenger name');
      } else if (this._selectedPassenger) {
        // If explicitly selected
        passengerName = this._selectedPassenger;
        this.logger.debug({ passenger: passengerName }, '📋 S3 Upload: Using selected passenger name');
      } else if (this._currentPassengerDetails && this._currentPassengerDetails.fullDetails) {
        // Fallback to cached full details ONLY if no other source available
        passengerName = this._currentPassengerDetails.fullDetails;
        this.logger.debug({ details: passengerName }, '📋 S3 Upload: Using full passenger details from expansion (fallback)');
      }

      // Upload and get S3 details + pre-signed URL
      s3Result = await uploader.uploadBoardingPass({
        filePath: filePath,
        airline: this.config.name || 'unknown',
        pnr: this._lastPnr || 'unknown',
        passenger: passengerName,
      });

      if (s3Result?.success) {
        this.logger.debug({
          s3Url: s3Result.httpsUrl,
          s3Key: s3Result.s3Key,
        }, '✓ boarding pass backed up to S3');

        // Return both local and S3 paths
        return {
          localPath: filePath,
          s3Url: s3Result.presignedUrl || s3Result.httpsUrl, // Pre-signed URL (public, 7 days) or HTTPS
          s3Key: s3Result.s3Key,
          bucket: s3Result.bucket,
          consoleUrl: s3Result.consoleUrl,
          presignedUrl: s3Result.presignedUrl,
          _raw: filePath, // For backward compatibility
        };
      }
    } catch (s3Err) {
      this.logger.warn({
        err: s3Err.message,
        action: 'continuing with local file only',
      }, 's3-uploader: upload failed (non-fatal)');
    }
  } else {
    this.logger.debug('AWS credentials not configured — skipping S3 upload');
  }

  // Return local path (S3 failed or not configured)
  return filePath;
}

module.exports = { downloadBoardingPass, _downloadSinglePassengerBoardingPass, _downloadBoardingPassPDF, _uploadBoardingPassToS3 };
