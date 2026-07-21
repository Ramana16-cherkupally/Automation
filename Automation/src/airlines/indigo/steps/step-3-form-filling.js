const { randomDelay } = require('../../../core/human-behavior');

async function _handleCheckInFlow(page, mobile, email, retryDepth = 0, passengersArray) {
  const MAX_FLOW_RETRIES = 3; // Total 3 attempts (0, 1, 2)

  // ┌─ VALIDATION: Mobile & Email REQUIRED ────────────────────────────────────
  // │ checkIn() only calls this function if BOTH mobile AND email are provided
  // │ This is a safety check (should never happen in normal flow)
  // └─────────────────────────────────────────────────────────────────────
  if (!mobile || !email) {
    const missing = [];
    if (!mobile) missing.push('mobile');
    if (!email) missing.push('email');
    const err = new Error(`_handleCheckInFlow: missing required parameters: ${missing.join(', ')} — cannot proceed with check-in flow`);
    this.logger.error({ mobile, email, missing }, err.message);
    throw err;
  }

  // ┌─ RETRY LOOP: Attempt 1-3 (0-2) ──────────────────────────────────────
  // │ If field not found or error popup → Retry entire flow
  // │ After 3 attempts exhausted → Throw error with proper Zoho tag
  // └────────────────────────────────────────────────────────────────────
  this.logger.debug({ mobile, email, passengerCount: passengersArray?.length || 0, retryDepth, maxAttempts: MAX_FLOW_RETRIES }, `_handleCheckInFlow: starting check-in button flow (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);
  this.logger.debug({ url: page.url() }, 'TRACE: Initial page URL');

  // ┌─ ERROR CAPTURE SETUP: Parallel error detection & logging ─────────────
  // │ Listen for errors in real-time WITHOUT waiting/delays
  // │ 1. Capture native alerts/dialogs
  // │ 2. Capture DOM toast/modal popups
  // │ 3. Log errors immediately
  // │ 4. Dismiss automatically
  // └────────────────────────────────────────────────────────────────────
  let capturedErrors = [];

  // Listen for native dialog boxes (alert, confirm, etc)
  const dialogHandler = async (dialog) => {
    const errorMessage = dialog.message();
    const errorDetails = {
      type: 'native-dialog',
      message: errorMessage,
      dialogType: dialog.type(),
      timestamp: new Date().toISOString()
    };
    capturedErrors.push(errorDetails);
    this.logger.warn(errorDetails, '🚨 ERROR POPUP DETECTED (PARALLEL): Native dialog captured and dismissed');
    await dialog.dismiss().catch(() => {}); // Dismiss immediately, no delay
  };

  // Listen for DOM-based popups (toasts, modals)
  const domPopupDetector = await page.evaluateHandle(() => {
    return new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        // Check for error elements
        const errorSelectors = [
          '[class*="toast"][class*="error"]',
          '[class*="modal"][class*="error"]',
          '[role="alert"]',
          '[role="alertdialog"]',
          '[class*="error-msg"]',
          '[class*="error-message"]',
          '[class*="notification"][class*="error"]'
        ];

        for (const selector of errorSelectors) {
          const errorEl = document.querySelector(selector);
          if (errorEl && errorEl.offsetHeight > 0) {
            const errorText = errorEl.innerText || errorEl.textContent || '';
            if (errorText.trim()) {
              // Send to Node.js via console
              console.log(JSON.stringify({
                __ERROR_CAPTURED__: true,
                type: 'dom-popup',
                message: errorText.slice(0, 200),
                selector: selector,
                timestamp: new Date().toISOString()
              }));

              // Hide immediately (no wait)
              errorEl.style.display = 'none';
              errorEl.style.visibility = 'hidden';
            }
          }
        }
      });

      // Start watching immediately
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style']
      });

      resolve(observer);
    });
  });

  // Listen for console messages with error data
  const consoleHandler = (msg) => {
    try {
      if (msg.text().includes('__ERROR_CAPTURED__')) {
        const errorData = JSON.parse(msg.text());
        capturedErrors.push(errorData);
        this.logger.warn(errorData, '🚨 ERROR POPUP DETECTED (PARALLEL): DOM popup captured and hidden');
      }
    } catch (_) {}
  };

  page.on('dialog', dialogHandler);
  page.on('console', consoleHandler);

  try {
    // Step 1: Click Check-in button with HUMAN BEHAVIOR (scroll down to find, scroll back to center, then interact)
    this.logger.debug('_handleCheckInFlow: [Step 1] starting Check-in button flow with human behavior');

    // ┌─ STEP 1: CLICK CHECK-IN BUTTON ───────────────────────────────────────
    // │ Purpose: Find and click the "Check - in" button to start passenger flow
    // │ Page: booking-details.html
    // │ Action: Click button → Navigate to passenger-details.html
    // │
    // │ Selectors tried (in priority order):
    // │   1. ::-p-text(Check - in) - Exact text with spacing
    // │   2. button::-p-text(Check - in) - Button with specific text
    // │   3. a::-p-text(Check-in) - Link with Check-in text
    // │
    // │ Logging:
    // │   - Which selector being tried (index X/Y)
    // │   - Button found → Log selector and boundingBox
    // │   - Human behavior (scroll, mouse move, hover)
    // │   - Click event sent → Log timestamp
    // │   - Navigation completed → Log new URL
    // │   - Error popup detection → Log and dismiss
    // │
    // │ Error handling: If not found after all selectors → Log warning, continue
    // └────────────────────────────────────────────────────────────────────
    // Smart wait: Check if Check-in button is visible, else wait
    const checkInBtnReady = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
      return buttons.some(b => b.innerText.includes('Check - in') || b.innerText.includes('Check In'));
    }).catch(() => false);

    if (!checkInBtnReady) {
      this.logger.debug('HUMAN BEHAVIOR: waiting for Check-in button to appear');
      await randomDelay(1500, 2500); // Reduced from 2000-4000ms
    } else {
      this.logger.debug('HUMAN BEHAVIOR: Check-in button already visible, minimal wait');
      await randomDelay(600, 1000);
    }

    // IMPROVED SELECTORS: Try multiple variations to match different IndiGo page layouts
    const step1Selectors = [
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
    ];
    let step1Done = false;

    for (let i = 0; i < step1Selectors.length; i++) {
      const sel = step1Selectors[i];
      this.logger.debug({ step: 1, selector: sel, index: i + 1, total: step1Selectors.length, attempt: retryDepth + 1, mode: 'aggressive-retry' }, `🔍 [Step 1] Scanning selector for Check-in button (${step1Selectors.length} selectors)`);
      const elem = await page.$(sel).catch(() => null);

      if (elem) {
        const box = await elem.boundingBox().catch(() => null);
        this.logger.debug({
          step: 1,
          selector: sel,
          found: true,
          boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
        }, '✅ [Step 1] Check-in button FOUND — preparing click with human behavior');

        // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find the button
        this.logger.debug({ step: 1, action: 'scroll-down' }, '👆 [Step 1] Scrolling DOWN to find button location');
        await page.evaluate(() => {
          window.scrollBy(0, window.innerHeight / 2);
        });
        await randomDelay(1500, 2500);

        // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
        this.logger.debug({ step: 1, action: 'scroll-center' }, '👆 [Step 1] Scrolling BACK to center button');
        await page.$eval(sel, (el) => {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }).catch(() => null);
        await randomDelay(2000, 3500);

        // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
        this.logger.debug({ step: 1, action: 'mouse-movement' }, '🖱️ [Step 1] Performing mouse movements around button');

        // Mouse movements around the button with logging
        const boxCoords = await elem.boundingBox().catch(() => null);
        if (boxCoords) {
          for (let m = 0; m < 2; m++) {
            const offsetX = (Math.random() - 0.5) * 80;
            const offsetY = (Math.random() - 0.5) * 40;
            const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
            const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
            this.logger.debug({ step: 1, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 1] Mouse move to coords');
            await page.mouse.move(moveX, moveY);
            await randomDelay(500, 1000);
          }
          await randomDelay(800, 1200);
        }

        // Hover over button
        this.logger.debug({ step: 1, action: 'hover' }, '🖱️ [Step 1] Hovering over Check-in button');
        await page.hover(sel).catch(() => {});
        await randomDelay(700, 1200);

        // Click the button
        this.logger.debug({ step: 1, action: 'click', selector: sel, url_before: page.url() }, '🔘 [Step 1] CLICKING Check-in button NOW');
        const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
        await page.click(sel);
        this.logger.debug({ step: 1, action: 'click-sent' }, '✓ [Step 1] Click event sent, waiting for page navigation');

        await navPromise;
        const urlAfter = page.url();
        this.logger.debug({ step: 1, action: 'navigation-complete', url_after: urlAfter }, '✓ [Step 1] Page navigation completed');

        // ┌─ STRIP URL PARAMETERS added by IndiGo's SPA after button click ──────
        // │ When Check-in button is clicked, IndiGo adds linkNav parameter
        // │ This parameter causes SPA to render wrong state
        // │ Solution: Remove parameter and reload page so SPA re-renders correctly
        // └─────────────────────────────────────────────────────────────────────
        if (urlAfter.includes('?')) {
          const urlObj = new URL(urlAfter);
          const cleanUrl = urlObj.origin + urlObj.pathname;
          this.logger.warn({
            urlWithParams: urlAfter,
            parameters: Array.from(urlObj.searchParams.keys()).join(', ')
          }, '⚠️ [Step 1] IndiGo added parameters after Check-in button click — stripping and reloading');

          // Remove parameter from URL and reload page (not navigate away)
          await page.evaluate((clean) => {
            // Use pushState to update URL, then reload page to get fresh SPA state
            window.history.pushState({}, document.title, clean);
            window.location.reload();
          }, cleanUrl);

          // Wait for page to reload
          await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
          await randomDelay(2000, 3000);
          this.logger.debug({ currentUrl: page.url() }, '✓ [Step 1] Page reloaded with clean URL');
        }

        // ERROR POPUP HANDLING: Parallel error capture (setup above) handles all popups
        // No need to explicitly check/dismiss here — parallel capture does it automatically
        this.logger.debug({ step: 1, action: 'check-popup-immediate' }, '🚨 [Step 1] Parallel error capture active — any popups will be captured and hidden automatically');


        // HUMAN BEHAVIOR: Wait after navigation and read new page (only if no popup)
        this.logger.debug({ step: 1, action: 'wait-after-nav' }, '⏱️ [Step 1] Waiting after navigation for page to fully load');
        await randomDelay(3000, 5000);

        this.logger.debug({ step: 1, status: 'SUCCESS', selector: sel, url: urlAfter, attempt: retryDepth + 1 }, '✅ [Step 1] Check-in button clicked successfully — moving to next step');
        step1Done = true;
        break;
      } else {
        this.logger.debug({ step: 1, selector: sel, index: i + 1 }, '❌ [Step 1] Selector not found, trying next');
      }
    }

    if (!step1Done) {
      const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
      const pageButtons = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        return buttons.map(b => ({ text: (b.innerText || '').slice(0, 50), tag: b.tagName })).slice(0, 10);
      }).catch(() => []);

      this.logger.error({
        step: 1,
        status: 'FAILED',
        attempted_selectors: step1Selectors.length,
        url: page.url(),
        attempt: retryDepth + 1,
        pageSnippet: pageContent,
        visibleButtons: pageButtons
      }, '⚠️ [Step 1] Check-in button NOT FOUND — retrying once on same page before triggering original retry');

      // ✅ SAME-PAGE RETRY: Try once more before throwing error
      await randomDelay(1000, 1500);
      const step1RetryResult = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem && elem.offsetParent !== null) {
            return { found: true, selector: sel };
          }
        }
        return { found: false };
      }, step1Selectors).catch(() => ({ found: false }));

      if (step1RetryResult.found) {
        this.logger.debug({ selector: step1RetryResult.selector }, '✅ [Step 1] Check-in button FOUND on retry');
        const step1Elem = await page.$(step1RetryResult.selector).catch(() => null);
        if (step1Elem) {
          // Found on retry, continue with click
          return; // This will cause the function to loop and retry the button click
        }
      }

      // Still not found after retry → throw error for original retry mechanism
      this.logger.error({ step: 1, selectors_tried: step1Selectors }, '❌ [Step 1] Check-in button still NOT FOUND after same-page retry');
      throw new Error('checkin_error_failed_automation_checkin_button_not_found: [Step 1] Check-in button not found after retry on same page');
    }

    // ┌─ STEP 2: Validate elements exist BEFORE clicking ─────────────────────
    // │ Check if Next button exists on page
    // │ If NOT found → Throw error immediately (don't click anything)
    // │ Retry mechanism will handle the recovery
    // └──────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 2] VALIDATING if Next button exists (checking ALL selectors at once)');
    const step2Selectors = ['div.fare-summary-actions button', 'button::-p-text(Next)'];

    // Check ALL selectors in ONE condition
    const step2Result = await page.evaluate((selectors) => {
      for (const sel of selectors) {
        const elem = document.querySelector(sel);
        if (elem) {
          return {
            found: true,
            selector: sel,
            tag: elem.tagName,
            text: (elem.innerText || elem.textContent || '').slice(0, 100),
            className: elem.className,
            id: elem.id,
            boundingBox: elem.getBoundingClientRect().toJSON()
          };
        }
      }
      return { found: false };
    }, step2Selectors).catch(() => ({ found: false }));

    if (!step2Result.found) {
      this.logger.warn({ selectors: step2Selectors, url: page.url() }, '⚠️ [Step 2] Next button NOT FOUND — retrying once on same page');

      // ✅ SAME-PAGE RETRY: Try once more before throwing error
      await randomDelay(1000, 1500);
      const step2RetryResult = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem && elem.offsetParent !== null) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100)
            };
          }
        }
        return { found: false };
      }, step2Selectors).catch(() => ({ found: false }));

      if (!step2RetryResult.found) {
        // Still not found after retry → throw error for original retry mechanism
        this.logger.error({ selectors: step2Selectors, url: page.url() }, '❌ [Step 2] Next button still NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation_addon_seat_selection_page: [Step 2] Next button not found on page after retry');
      }
      // If found on retry, update step2Result and continue
      Object.assign(step2Result, step2RetryResult);
    }

    this.logger.debug({
      selector: step2Result.selector,
      elementInfo: step2Result,
      url: page.url()
    }, '✓ [Step 2] Next button FOUND — clicking this element');

    const step2NavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
    await page.click(step2Result.selector);
    await step2NavPromise;
    await randomDelay(1500, 2500);
    this.logger.debug({ selector: step2Result.selector, elementInfo: step2Result, url: page.url() }, '✓ [Step 2] Element clicked successfully');

    // ┌──────────────────────────────────────────────────────────────────────────────
    // │ ⚠️  STEP 2.5: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
    // ├──────────────────────────────────────────────────────────────────────────────
    // │ IMPORTANT: This section is CONDITIONAL-ONLY
    // │ - Only executes if meal popup is detected on page
    // │ - Does NOT change existing logic if meal popup is NOT found
    // │ - Handles BOTH single and MULTI-PASSENGER meal selection
    // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
    // │
    // │ Multi-Passenger Flow:
    // │   1. Detect meal popup
    // │   2. Check for passenger tabs/swiper (indicates multiple passengers)
    // │   3. For EACH passenger:
    // │      - Click on passenger tab if present
    // │      - Select same meal (6E Curated Snack Bag or first available)
    // │      - Switch to next passenger
    // │   4. After all passengers have meals → Click "Choose now"
    // │
    // │ Single-Passenger Flow:
    // │   1. Detect meal popup
    // │   2. Select meal (6E Curated Snack Bag or first available)
    // │   3. Click "Choose now"
    // └──────────────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 2.5] 🍽️  Checking for meal popup (CONDITIONAL section)...');

    const mealPopupDetected = await page.evaluate(() => {
      const mealSelectors = [
        'div.main-card-meals-list',
        'div.skyplus-meal-card',
        '[class*="meal"]',
        '[class*="food"]',
        'div::-p-text(Choose now)'
      ];

      for (const sel of mealSelectors) {
        const elem = document.querySelector(sel);
        if (elem && elem.offsetHeight > 0) {
          const text = (elem.innerText || '').toLowerCase();
          if (text.includes('meal') || text.includes('sandwich') || text.includes('beverage') || text.includes('food')) {
            return true;
          }
        }
      }
      return false;
    }).catch(() => false);

    if (mealPopupDetected) {
      this.logger.debug('_handleCheckInFlow: [Step 2.5] ✅ MEAL POPUP DETECTED — handling meal selection');

      try {
        // Detect if multiple passengers present in meal modal (via swiper/tabs)
        const passengerInfo = await page.evaluate(() => {
          // Check for passenger swiper/tabs indicators
          const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
          const passengersCount = Math.max(swiperSlides.length, 1);

          return {
            count: passengersCount,
            hasSwiper: swiperSlides.length > 1,
            hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
          };
        }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

        this.logger.debug({ passengerCount: passengerInfo.count, hasSwiper: passengerInfo.hasSwiper }, '_handleCheckInFlow: [Step 2.5] 👥 Detected passengers in meal modal');

        // Helper function to select meal for current passenger
        const selectMealForCurrentPassenger = async (passengerNum = 1) => {
          this.logger.debug({ passenger: passengerNum }, '_handleCheckInFlow: [Step 2.5] 🍽️  Selecting meal for passenger ' + passengerNum);

          // First try to find and select "6E Curated Snack Bag"
          const specificMealFound = await page.evaluate(() => {
            const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
            for (const el of mealElements) {
              const text = (el.innerText || el.textContent || '').toLowerCase();
              if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                return true;
              }
            }
            return false;
          }).catch(() => false);

          let mealSelected = false;

          if (specificMealFound) {
            // Find and click the "Add" button for "6E Curated Snack Bag"
            const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
            if (addButtons.length > 0) {
              for (const btn of addButtons) {
                const parentText = await btn.evaluate(el => {
                  let parent = el;
                  for (let i = 0; i < 5; i++) {
                    parent = parent.parentElement;
                    if (!parent) break;
                    const text = (parent.innerText || '').toLowerCase();
                    if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                      return text;
                    }
                  }
                  return '';
                }).catch(() => '');

                if (parentText.includes('6e curated')) {
                  this.logger.debug('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                  await btn.click();
                  this.logger.debug('_handleCheckInFlow: [Step 2.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                  mealSelected = true;
                  await randomDelay(800, 1200);
                  break;
                }
              }
            }
          }

          // Fallback: if specific meal not found, select first available
          if (!mealSelected) {
            this.logger.debug('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
            const mealSelectors = [
              'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
              'div.skyplus-meal-card__button-container button',
              'button::-p-text(Add)',
              'button::-p-text(Add )'
            ];

            for (const sel of mealSelectors) {
              const elem = await page.$(sel).catch(() => null);
              if (elem) {
                const isVisible = await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  return el && el.offsetHeight > 0;
                }, sel).catch(() => false);

                if (isVisible) {
                  this.logger.debug('_handleCheckInFlow: [Step 2.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                  await page.click(sel);
                  this.logger.debug('_handleCheckInFlow: [Step 2.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                  mealSelected = true;
                  await randomDelay(800, 1200);
                  break;
                }
              }
            }
          }

          return mealSelected;
        };

        // Process each passenger's meal selection
        let allMealsSelected = true;
        for (let pIdx = 1; pIdx <= passengerInfo.count; pIdx++) {
          // If multiple passengers, try to click on passenger tab/swiper for this passenger
          if (passengerInfo.count > 1 && pIdx > 1) {
            this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] 🔄 Switching to passenger ' + pIdx);

            // Try swiper next button
            const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
            if (swiperNextBtn) {
              this.logger.debug('_handleCheckInFlow: [Step 2.5] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
              await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
              await randomDelay(800, 1200);
            }

            // Try clicking on passenger tab/name if available
            const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
            if (passengerTabs.length >= pIdx) {
              this.logger.debug('_handleCheckInFlow: [Step 2.5] 👆 Clicking passenger tab ' + pIdx);
              await passengerTabs[pIdx - 1].click().catch(() => {});
              await randomDelay(800, 1200);
            }
          }

          // Select meal for this passenger
          const mealSelected = await selectMealForCurrentPassenger(pIdx);
          if (!mealSelected) {
            allMealsSelected = false;
            this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] ⚠️  Could not select meal for passenger ' + pIdx);
          } else {
            this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 2.5] ✅ Meal selected for passenger ' + pIdx);
          }
        }

        if (allMealsSelected) {
          // Click "Choose now" to confirm all meals
          const confirmSelectors = [
            'button::-p-text(Choose now)',
            'button::-p-aria(Choose now)',
            '[class*="button"] ::-p-text(Choose now)'
          ];

          for (const sel of confirmSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              const isVisible = await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                return el && el.offsetHeight > 0;
              }, sel).catch(() => false);

              if (isVisible) {
                this.logger.debug({ selector: sel, totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
                await page.click(sel);
                this.logger.debug({ totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
                await randomDelay(1500, 2500);
                break;
              }
            }
          }

          this.logger.debug({ totalPassengers: passengerInfo.count }, '_handleCheckInFlow: [Step 2.5] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
        }
      } catch (mealErr) {
        this.logger.warn({ err: mealErr.message }, '_handleCheckInFlow: [Step 2.5] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
      }
    } else {
      this.logger.debug('_handleCheckInFlow: [Step 2.5] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
    }

    // Wait for page to settle
    await randomDelay(2000, 3000);
    this.logger.debug('_handleCheckInFlow: [Step 2.5→3] Page settling after Step 2');

    // ┌─ STEP 3: Validate elements exist BEFORE clicking ─────────────────────
    // │ Check if Second Next button exists
    // │ If NOT found → Throw error immediately (don't click anything)
    // └──────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 3] VALIDATING if Second Next button exists (checking ALL selectors at once)');
    const step3Selectors = ['div.fare-summary-actions button', 'button::-p-text(Next)'];

    // Check ALL selectors in ONE condition
    const step3Result = await page.evaluate((selectors) => {
      for (const sel of selectors) {
        const elem = document.querySelector(sel);
        if (elem) {
          return {
            found: true,
            selector: sel,
            tag: elem.tagName,
            text: (elem.innerText || elem.textContent || '').slice(0, 100),
            className: elem.className,
            id: elem.id,
            boundingBox: elem.getBoundingClientRect().toJSON()
          };
        }
      }
      return { found: false };
    }, step3Selectors).catch(() => ({ found: false }));

    if (!step3Result.found) {
      this.logger.warn({ selectors: step3Selectors, url: page.url() }, '⚠️ [Step 3] Second Next button NOT FOUND — retrying once on same page');

      // ✅ SAME-PAGE RETRY: Try once more before throwing error
      await randomDelay(1000, 1500);
      const step3RetryResult = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem && elem.offsetParent !== null) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100)
            };
          }
        }
        return { found: false };
      }, step3Selectors).catch(() => ({ found: false }));

      if (!step3RetryResult.found) {
        // Still not found after retry → throw error for original retry mechanism
        this.logger.error({ selectors: step3Selectors, url: page.url() }, '❌ [Step 3] Second Next button still NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation: [Step 3] Second Next button not found on page after retry');
      }
      // If found on retry, update step3Result and continue
      Object.assign(step3Result, step3RetryResult);
    }

    this.logger.debug({
      selector: step3Result.selector,
      elementInfo: step3Result,
      url: page.url()
    }, '✓ [Step 3] Second Next button FOUND — clicking this element');

    const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
    await page.click(step3Result.selector);
    await navPromise;
    await randomDelay(2000, 3000);
    this.logger.debug({ selector: step3Result.selector, elementInfo: step3Result, navigationComplete: true }, '✓ [Step 3] Element clicked and page navigated');

    // ┌──────────────────────────────────────────────────────────────────────────────
    // │ ⚠️  STEP 3.3: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
    // ├──────────────────────────────────────────────────────────────────────────────
    // │ IMPORTANT: This section is CONDITIONAL-ONLY
    // │ - Only executes if meal popup is detected on page
    // │ - Does NOT change existing logic if meal popup is NOT found
    // │ - Handles BOTH single and MULTI-PASSENGER meal selection
    // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
    // └──────────────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 3.3] 🍽️  Checking for meal popup (CONDITIONAL section)...');

    const mealPopupDetected_Step3 = await page.evaluate(() => {
      const mealSelectors = [
        'div.main-card-meals-list',
        'div.skyplus-meal-card',
        '[class*="meal"]',
        '[class*="food"]'
      ];

      for (const sel of mealSelectors) {
        const elem = document.querySelector(sel);
        if (elem && elem.offsetHeight > 0) {
          return true;
        }
      }
      return false;
    }).catch(() => false);

    if (mealPopupDetected_Step3) {
      this.logger.debug('_handleCheckInFlow: [Step 3.3] ✅ MEAL POPUP DETECTED — handling meal selection');

      try {
        // Detect if multiple passengers present in meal modal
        const passengerInfo_Step3 = await page.evaluate(() => {
          const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
          const passengersCount = Math.max(swiperSlides.length, 1);
          return {
            count: passengersCount,
            hasSwiper: swiperSlides.length > 1,
            hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
          };
        }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

        this.logger.debug({ passengerCount: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] 👥 Detected passengers in meal modal');

        // Helper function to select meal for current passenger
        const selectMealForCurrentPassenger_Step3 = async (passengerNum = 1) => {
          this.logger.debug({ passenger: passengerNum }, '_handleCheckInFlow: [Step 3.3] 🍽️  Selecting meal for passenger ' + passengerNum);

          // First try "6E Curated Snack Bag"
          const specificMealFound = await page.evaluate(() => {
            const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
            for (const el of mealElements) {
              const text = (el.innerText || el.textContent || '').toLowerCase();
              if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                return true;
              }
            }
            return false;
          }).catch(() => false);

          let mealSelected = false;

          if (specificMealFound) {
            const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
            for (const btn of addButtons) {
              const parentText = await btn.evaluate(el => {
                let parent = el;
                for (let i = 0; i < 5; i++) {
                  parent = parent.parentElement;
                  if (!parent) break;
                  const text = (parent.innerText || '').toLowerCase();
                  if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                    return text;
                  }
                }
                return '';
              }).catch(() => '');

              if (parentText.includes('6e curated')) {
                this.logger.debug('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                await btn.click();
                this.logger.debug('_handleCheckInFlow: [Step 3.3] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                mealSelected = true;
                await randomDelay(800, 1200);
                break;
              }
            }
          }

          // Fallback: select first available
          if (!mealSelected) {
            this.logger.debug('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
            const mealSelectors = [
              'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
              'div.skyplus-meal-card__button-container button',
              'button::-p-text(Add)'
            ];

            for (const sel of mealSelectors) {
              const elem = await page.$(sel).catch(() => null);
              if (elem) {
                const isVisible = await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  return el && el.offsetHeight > 0;
                }, sel).catch(() => false);

                if (isVisible) {
                  this.logger.debug('_handleCheckInFlow: [Step 3.3] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                  await page.click(sel);
                  this.logger.debug('_handleCheckInFlow: [Step 3.3] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                  mealSelected = true;
                  await randomDelay(800, 1200);
                  break;
                }
              }
            }
          }

          return mealSelected;
        };

        // Process each passenger's meal
        let allMealsSelected_Step3 = true;
        for (let pIdx = 1; pIdx <= passengerInfo_Step3.count; pIdx++) {
          // Switch passenger if multiple passengers
          if (passengerInfo_Step3.count > 1 && pIdx > 1) {
            this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] 🔄 Switching to passenger ' + pIdx);
            const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
            if (swiperNextBtn) {
              this.logger.debug('_handleCheckInFlow: [Step 3.3] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
              await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
              await randomDelay(800, 1200);
            }
            const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
            if (passengerTabs.length >= pIdx) {
              this.logger.debug('_handleCheckInFlow: [Step 3.3] 👆 Clicking passenger tab ' + pIdx);
              await passengerTabs[pIdx - 1].click().catch(() => {});
              await randomDelay(800, 1200);
            }
          }

          const mealSelected = await selectMealForCurrentPassenger_Step3(pIdx);
          if (!mealSelected) {
            allMealsSelected_Step3 = false;
            this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] ⚠️  Could not select meal for passenger ' + pIdx);
          } else {
            this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 3.3] ✅ Meal selected for passenger ' + pIdx);
          }
        }

        if (allMealsSelected_Step3) {
          const confirmSelectors = ['button::-p-text(Choose now)', 'button::-p-aria(Choose now)'];
          for (const confirmSel of confirmSelectors) {
            const confirmElem = await page.$(confirmSel).catch(() => null);
            if (confirmElem) {
              this.logger.debug({ selector: confirmSel, totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
              await page.click(confirmSel);
              this.logger.debug({ totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
              await randomDelay(1500, 2500);
              break;
            }
          }
        }

        this.logger.debug({ totalPassengers: passengerInfo_Step3.count }, '_handleCheckInFlow: [Step 3.3] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
      } catch (e) {
        this.logger.warn({ err: e.message }, '_handleCheckInFlow: [Step 3.3] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
      }
    } else {
      this.logger.debug('_handleCheckInFlow: [Step 3.3] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
    }

    // ┌─ STEP 3.5: SKIP SEAT BUTTON — Handle seat selection popup ────────────
    // │ Purpose: Click "Skip seat" button to bypass seat selection
    // │ Appears on: add-on-seat-selection-checkin.html#seat
    // │ Action: Click and wait for navigation to passenger-details.html
    // │ Fallback: If button not found, click container to dismiss page
    // └──────────────────────────────────────────────────────────────────────
    // WAIT FOR PAGE TO FULLY RENDER before checking for Skip seat button
    this.logger.debug('_handleCheckInFlow: [Step 3.5] Waiting for seat page to fully render before checking for Skip seat button');
    await randomDelay(2000, 3000);
    this.logger.debug('_handleCheckInFlow: [Step 3.5] Checking for Skip seat button to bypass seat selection');

    // SKIP SEAT BUTTON HANDLING (COMMENTED - Using footer Next button instead):
    /*
    const skipSeatSelectors = [
      '::-p-aria(Skip seat)',
      'div:nth-of-type(2) > button',
      'button::-p-text(Skip seat)',
      '[class*="skip"] button'
    ];

    let skipSeatClicked = false;
    for (const sel of skipSeatSelectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        const isVisible = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }, sel).catch(() => false);

        if (isVisible) {
          this.logger.debug({ selector: sel }, '✓ [Step 3.5] Skip seat button FOUND — clicking to bypass seat selection');
          const skipNavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
          await page.click(sel);
          await skipNavPromise;
          await randomDelay(1000, 2000);
          this.logger.debug({ selector: sel }, '✓ [Step 3.5] Skip seat button clicked — navigated past seat selection');
          skipSeatClicked = true;
          break;
        }
      }
    }
    */

    let skipSeatClicked = false;

    if (!skipSeatClicked) {
      this.logger.warn('_handleCheckInFlow: [Step 3.5] Skip seat button NOT FOUND — trying footer Next button to proceed');
      const seatNextSelectors = ['div.wc-footer button', 'button::-p-text(Next)', 'div.fare-summary-actions button'];
      for (const sel of seatNextSelectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.debug({ selector: sel }, '✓ [Step 3.5] Footer Next button FOUND — clicking to proceed past seat selection');
          const seatNavPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
          await page.click(sel);
          await seatNavPromise;
          await randomDelay(1000, 2000);
          this.logger.debug({ url: page.url() }, '✓ [Step 3.5] Footer Next clicked — proceeded past seat selection');
          skipSeatClicked = true;
          break;
        }
      }
      if (!skipSeatClicked) {
        this.logger.warn('_handleCheckInFlow: [Step 3.5] No Next button found either — continuing to Step 4');
      }
    }

    // ┌─ STEP 4: CONDITIONAL — Only click container if NOT on seat page ────────
    // │ Purpose: Click container to dismiss page (but NOT on seat page)
    // │ Seat page (add-on-seat-selection): Skip this step entirely
    // │ Other pages: Click container if found
    // └──────────────────────────────────────────────────────────────────────
    const currentPageBeforeStep4 = page.url();
    const isOnSeatPage = currentPageBeforeStep4.includes('add-on-seat-selection');

    if (isOnSeatPage) {
      this.logger.debug({ url: currentPageBeforeStep4 }, '⚠️ [Step 4] SKIPPED: Still on seat selection page — Step 3.5 did not navigate away. Throwing error to retry.');
      throw new Error('checkin_error_failed_automation: [Step 4] Still on seat selection page after Step 3.5 — retrying check-in');
    }

    this.logger.debug('_handleCheckInFlow: [Step 4] VALIDATING if container div exists (checking ALL selectors at once)');
    const step4Selectors = ['#container-19d4e06e49 > div:nth-of-type(1) > div', '[id*="container"]'];

    // Check ALL selectors in ONE condition
    const step4Result = await page.evaluate((selectors) => {
      for (const sel of selectors) {
        const elem = document.querySelector(sel);
        if (elem) {
          return {
            found: true,
            selector: sel,
            tag: elem.tagName,
            text: (elem.innerText || elem.textContent || '').slice(0, 100),
            className: elem.className,
            id: elem.id,
            role: elem.getAttribute('role'),
            boundingBox: elem.getBoundingClientRect().toJSON()
          };
        }
      }
      return { found: false };
    }, step4Selectors).catch(() => ({ found: false }));

    if (!step4Result.found) {
      this.logger.warn({ selectors: step4Selectors, url: page.url() }, '⚠️ [Step 4] Container div NOT FOUND — retrying once on same page');

      // ✅ SAME-PAGE RETRY: Try once more before throwing error
      await randomDelay(1000, 1500);
      const step4RetryResult = await page.evaluate((selectors) => {
        for (const sel of selectors) {
          const elem = document.querySelector(sel);
          if (elem) {
            return {
              found: true,
              selector: sel,
              tag: elem.tagName,
              text: (elem.innerText || elem.textContent || '').slice(0, 100)
            };
          }
        }
        return { found: false };
      }, step4Selectors).catch(() => ({ found: false }));

      if (!step4RetryResult.found) {
        // Still not found after retry → throw error for original retry mechanism
        this.logger.error({ selectors: step4Selectors, url: page.url() }, '❌ [Step 4] Container div still NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation: [Step 4] Container div not found on page after retry');
      }
      // If found on retry, update step4Result and continue
      Object.assign(step4Result, step4RetryResult);
    }

    this.logger.debug({
      selector: step4Result.selector,
      elementInfo: step4Result,
      url: page.url()
    }, '✓ [Step 4] Container div FOUND — clicking this element');

    await randomDelay(600, 700);
    await page.click(step4Result.selector);
    await randomDelay(1500, 2500);
    this.logger.debug({ selector: step4Result.selector, elementInfo: step4Result }, '✓ [Step 4] Container element clicked');

    // Wait for page to fully load
    await randomDelay(3000, 4000);
    this.logger.debug('_handleCheckInFlow: waiting for page to fully load');
    await page.waitForSelector('form', { timeout: 3000 }).catch(() => null);  // Reduced from 10s — fail fast if form not found

    // Scroll down to make fields visible
    this.logger.debug('_handleCheckInFlow: scrolling down to find mobile/email fields');
    await page.evaluate(() => {
      const form = document.querySelector('form');
      if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }).catch(() => null);
    await randomDelay(1200, 1800); // Reduced from 2000-3000ms

    // ┌─ PAGE 1 VALIDATION: passenger-details.html ─────────────────────────
    // │ Purpose: Collect passenger contact details (mobile + email)
    // │ URL: https://goindigo.in/checkin/passenger-details.html
    // │
    // │ Validation: Check if page loaded with form visible
    // │   - Look for <form> element (form must exist)
    // │   - Check page text length (must have > 50 chars of content)
    // │   - If not loaded: RETRY ONCE on same page (no wait)
    // │   - If still not loaded: THROW ERROR (trigger original retry mechanism)
    // │
    // │ Strategy: One quick retry on same page, then fail to higher-level retry
    // └────────────────────────────────────────────────────────────────────
    const currentUrl = page.url();
    if (currentUrl && currentUrl.includes('passenger-details')) {
      let formLoaded = await page.$('form').catch(() => null);
      let pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');

      if (!formLoaded || !pageText || pageText.length < 50) {
        // ✅ RETRY ONCE on same page with no wait
        this.logger.warn({
          url: currentUrl,
          formLoaded: !!formLoaded,
          textLength: pageText.length,
          action: 'retrying-same-page'
        }, '_handleCheckInFlow: passenger-details page UI not loaded — retrying once on same page');

        await randomDelay(800, 1200);

        // Second attempt
        formLoaded = await page.$('form').catch(() => null);
        pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');

        if (!formLoaded || !pageText || pageText.length < 50) {
          // Still not loaded after retry → throw error to trigger original retry mechanism
          this.logger.error({
            url: currentUrl,
            formLoaded: !!formLoaded,
            textLength: pageText.length,
            retryDepth,
            strategy: 'retry-once-then-fail'
          }, '_handleCheckInFlow: passenger-details page still not loaded after retry — throwing error to trigger higher-level retry');
          throw new Error('_handleCheckInFlow: passenger-details page but form not loaded after retry — page state invalid');
        }
      }
      this.logger.debug({ url: currentUrl, formLoaded: true }, '_handleCheckInFlow: passenger-details page loaded with form visible');
    }

    // ┌─ UNIFIED PASSENGER LOOP: Fill ALL passengers (1 to N) with ONE loop ────
    // │ Purpose: Handle any number of passengers (1, 2, 3, ... 10, 100, etc.)
    // │ No duplication between first and additional passengers
    // │
    // │ For each passenger:
    // │   1. Scroll to passenger section (skip for passenger 1)
    // │   2. Expand accordion if needed (skip for passenger 1, it's already visible)
    // │   3. Extract name from form
    // │   4. Match to our command data by name
    // │   5. Fill mobile field
    // │   6. Fill email field
    // └────────────────────────────────────────────────────────────────────
    this.logger.debug({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [UNIFIED] Starting passenger form filling for ${passengersArray.length} passenger(s)`);

    const firstPassengerFormInfo = await page.evaluate(() => {
      const passengerDiv = document.querySelector('form > div:nth-of-type(1)');
      if (!passengerDiv) return { found: false, fullName: '' };
      const textContent = passengerDiv.innerText || '';
      const lines = textContent.split('\n').filter(line => line.trim());
      const firstLine = lines[0] || '';
      return {
        found: true,
        fullName: firstLine.trim(),
        visibleText: lines.slice(0, 3).join(' ')
      };
    }).catch(() => ({ found: false, fullName: '' }));

    let firstPassengerMobile = mobile;
    let firstPassengerEmail = email;
    let firstPassengerName = 'Passenger 1 (from command)';

    if (firstPassengerFormInfo.found && firstPassengerFormInfo.fullName) {
      const formName = firstPassengerFormInfo.fullName.trim();
      this.logger.debug({ formName }, `_handleCheckInFlow: [Step 4.5] First passenger form shows: "${formName}"`);

      // Search our data for this passenger with 3 fallback strategies
      for (let searchIdx = 0; searchIdx < passengersArray.length; searchIdx++) {
        const searchPassenger = passengersArray[searchIdx];
        if (!searchPassenger.name && !searchPassenger.first_name && !searchPassenger.last_name) continue;

        // ──────────────────────────────────────────────────────────────
        // STRATEGY 1: Full name word-based matching (improved)
        // Match if ANY significant word from our name appears in form name
        // ──────────────────────────────────────────────────────────────
        if (searchPassenger.name) {
          const ourNameWords = searchPassenger.name.split(' ').filter(w => w.length > 2);
          const formNameUpper = formName.toUpperCase();

          // Check if at least ONE significant word matches
          const hasAnyMatch = ourNameWords.some(word =>
            formNameUpper.includes(word.toUpperCase())
          );

          if (hasAnyMatch && ourNameWords.length > 0) {
            firstPassengerMobile = searchPassenger.mobile;
            firstPassengerEmail = searchPassenger.email;
            firstPassengerName = searchPassenger.name;
            this.logger.debug({
              formName,
              matchedToOurData: searchPassenger.name,
              matchStrategy: 'Strategy 1: Full name word matching (any word match)',
              ourWords: ourNameWords,
              willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
            }, `✅ [Step 4.5] First passenger MATCHED (Strategy 1): form "${formName}" → "${firstPassengerName}"`);
            break;
          }
        }

        // ──────────────────────────────────────────────────────────────
        // STRATEGY 2: Exact last_name match (case-insensitive)
        // ──────────────────────────────────────────────────────────────
        if (searchPassenger.last_name && formName.toUpperCase().includes(searchPassenger.last_name.toUpperCase())) {
          firstPassengerMobile = searchPassenger.mobile;
          firstPassengerEmail = searchPassenger.email;
          firstPassengerName = searchPassenger.name || `${searchPassenger.first_name} ${searchPassenger.last_name}`;
          this.logger.debug({
            formName,
            matchedToOurData: firstPassengerName,
            matchStrategy: 'Strategy 2: Exact last_name match',
            willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
          }, `✅ [Step 4.5] First passenger MATCHED (Strategy 2 - last name): form "${formName}" → "${firstPassengerName}"`);
          break;
        }

        // ──────────────────────────────────────────────────────────────
        // STRATEGY 3: First name + Last name both present
        // ──────────────────────────────────────────────────────────────
        if (searchPassenger.first_name && searchPassenger.last_name) {
          const formWords = formName.split(' ').map(w => w.trim().toUpperCase());
          const hasFirstName = formWords.some(w =>
            w.includes(searchPassenger.first_name.toUpperCase()) ||
            searchPassenger.first_name.toUpperCase().includes(w)
          );
          const hasLastName = formWords.includes(searchPassenger.last_name.toUpperCase());

          if (hasFirstName && hasLastName) {
            firstPassengerMobile = searchPassenger.mobile;
            firstPassengerEmail = searchPassenger.email;
            firstPassengerName = searchPassenger.name || `${searchPassenger.first_name} ${searchPassenger.last_name}`;
            this.logger.debug({
              formName,
              matchedToOurData: firstPassengerName,
              matchStrategy: 'Strategy 3: First name + Last name both present',
              willFill: { mobile: firstPassengerMobile, email: firstPassengerEmail }
            }, `✅ [Step 4.5] First passenger MATCHED (Strategy 3 - both names): form "${formName}" → "${firstPassengerName}"`);
            break;
          }
        }
      }
    } else {
      this.logger.warn('_handleCheckInFlow: [Step 4.5] Could not extract first passenger name from form, using default params');
    }

    // ┌─ STEP 5-6: PAGE 1 VALIDATION & ACTION — Fill Mobile Number ─────────
    // │ Page Check: Must be on passenger-details.html
    // │ Required Field: Mobile number input must exist
    // │
    // │ Selectors (in priority order):
    // │   1. div.mobile-number input (class-based)
    // │   2. ::-p-aria(Mobile No.*) (ARIA label based)
    // │   3. input[placeholder*="Mobile"] (placeholder based)
    // │
    // │ Validation Logic:
    // │   1. Check current URL contains "passenger-details"
    // │   2. Check if mobile field exists before trying to fill
    // │   3. If field missing → Throw error immediately (trigger retry)
    // │   4. If field exists → Fill with mobile number
    // │   5. Verify value was entered
    // │
    // │ Action Flow:
    // │   - Do NOT wait continuously for field to appear
    // │   - Check once → if exists, fill immediately
    // │   - If missing → Error (will trigger retry to Step 1)
    // └────────────────────────────────────────────────────────────────────

    // PAGE DETECTION: Verify we're on passenger-details page
    let currentUrl2 = page.url();
    const isPassengerDetailsPage = currentUrl2 && currentUrl2.includes('passenger-details');
    this.logger.debug({
      step: 5,
      page_check: 'passenger-details',
      current_url: currentUrl2,
      is_correct_page: isPassengerDetailsPage
    }, '📍 [Step 5] PAGE DETECTION: Checking if on passenger-details.html');

    if (!isPassengerDetailsPage) {
      this.logger.error({
        step: 5,
        expected_url: 'passenger-details.html',
        actual_url: currentUrl2
      }, '❌ [Step 5] WRONG PAGE: Not on passenger-details.html — will trigger retry');
      throw new Error('checkin_error_failed_automation_wrong_page_navigation: [Step 5] Expected passenger-details.html but got ' + currentUrl2);
    }

    // FIELD VALIDATION: Check if mobile field exists (do NOT wait for it)
    const step5Selectors = ['div.mobile-number input', 'input[name="mobile"]', '::-p-aria(Mobile No.*)', 'input[placeholder*="Mobile"]'];
    let mobileFieldExists = false;
    let mobileFieldSelector = null;

    for (const sel of step5Selectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        mobileFieldExists = true;
        mobileFieldSelector = sel;
        break;
      }
    }

    if (!mobileFieldExists) {
      const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
      const allInputs = await page.evaluate(() => {
        const inputs = Array.from(document.querySelectorAll('input, [role="textbox"]'));
        return inputs.map(i => ({ placeholder: (i.placeholder || '').slice(0, 50), type: i.type || 'unknown' })).slice(0, 10);
      }).catch(() => []);

      this.logger.error({
        step: 5,
        expected_field: 'Mobile number input',
        tried_selectors: step5Selectors,
        url: currentUrl2,
        pageSnippet: pageContent,
        visibleInputs: allInputs
      }, '❌ [Step 5] FAILURE TRACE: Mobile input field missing from passenger-details page');
      this.logger.error({ step: 5, selectors_tried: step5Selectors }, '🔍 [Step 5] TRACE: All selectors that were attempted for mobile field');

      throw new Error('checkin_error_failed_automation_mobile_field_not_found: [Step 5] Mobile input field not found on passenger-details page');
    }

    this.logger.debug({
      step: 5,
      field_found: true,
      selector: mobileFieldSelector
    }, '✅ [Step 5] FIELD VALIDATION: Mobile input field found on passenger-details.html');

    // FILL MOBILE FIELD (using name-matched passenger's mobile)
    this.logger.debug({ step: 5, action: 'fill-mobile', passengerName: firstPassengerName, mobile_length: firstPassengerMobile.length }, '✍️ [Step 5] Filling mobile number field for: ' + firstPassengerName);
    let step5Done = false;
    for (let i = 0; i < step5Selectors.length; i++) {
      const sel = step5Selectors[i];
      this.logger.debug({ selector: sel, index: i + 1, total: step5Selectors.length }, 'TRACE [Step 5]: Trying mobile field selector');
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        this.logger.debug({ selector: sel }, 'TRACE [Step 5]: Mobile field found');

        // ┌─ DETAILED ELEMENT INSPECTION ─────────────────────────────
        const elementInfo = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { exists: false };
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const allMatches = document.querySelectorAll(sel);
          return {
            exists: true,
            tag: el.tagName,
            type: el.getAttribute('type'),
            name: el.getAttribute('name'),
            id: el.getAttribute('id'),
            placeholder: el.getAttribute('placeholder'),
            disabled: el.disabled,
            readOnly: el.readOnly,
            value: el.value,
            classList: Array.from(el.classList),
            visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
            display: style.display,
            visibility: style.visibility,
            opacity: style.opacity,
            pointerEvents: style.pointerEvents,
            boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            parentTag: el.parentElement?.tagName,
            parentClasses: Array.from(el.parentElement?.classList || []),
            totalMatches: allMatches.length,
            isFirstMatch: el === allMatches[0],
            matchIndexes: Array.from(allMatches).map((m, idx) => (m === el ? idx : null)).filter(x => x !== null)
          };
        }, sel).catch((err) => ({ error: err.message }));

        this.logger.debug({
          selector: sel,
          elementInfo,
          passengerCase: 'SINGLE_PASSENGER_FORM'
        }, 'TRACE [Step 5]: Detailed element inspection');

        if (elementInfo.error || !elementInfo.exists) {
          this.logger.warn({ selector: sel, error: elementInfo.error }, 'TRACE [Step 5]: Element not found on page after finding with page.$()');
          continue;
        }

        if (!elementInfo.visible) {
          this.logger.warn({
            selector: sel,
            element: elementInfo,
            reason: `display=${elementInfo.display}, visibility=${elementInfo.visibility}, opacity=${elementInfo.opacity}`
          }, '⚠️ TRACE [Step 5]: Element exists but NOT VISIBLE - skipping to next selector');
          continue;
        }

        if (elementInfo.disabled || elementInfo.readOnly) {
          this.logger.warn({
            selector: sel,
            disabled: elementInfo.disabled,
            readOnly: elementInfo.readOnly
          }, '⚠️ TRACE [Step 5]: Element is disabled or read-only - skipping to next selector');
          continue;
        }

        if (elementInfo.totalMatches > 1) {
          this.logger.warn({
            selector: sel,
            totalMatches: elementInfo.totalMatches,
            isFirstMatch: elementInfo.isFirstMatch,
            matchIndexes: elementInfo.matchIndexes
          }, '⚠️ TRACE [Step 5]: Multiple elements match selector - using first match');
        }
        // └─────────────────────────────────────────────────────────

        step5Done = true;
        // Scroll to element to ensure visibility
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, sel).catch(() => null);
        await randomDelay(500, 800);

        // Click field
        await page.click(sel);
        await randomDelay(400, 600);
        this.logger.debug({ selector: sel }, '🔘 [Step 5] Mobile field clicked and focused');

        // Clear field with triple-click and delete
        await page.click(sel, { clickCount: 3 });
        await randomDelay(200, 400);
        await page.keyboard.press('Delete');
        await randomDelay(200, 300);

        // Verify field is cleared
        await page.$eval(sel, (input) => {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, null);
        await randomDelay(300, 500);

        // Step 6: Fill mobile character by character with optimized delays (using name-matched passenger's data)
        this.logger.debug({ passengerName: firstPassengerName, mobile: firstPassengerMobile, length: firstPassengerMobile.length, step: 6 }, '✍️ [Step 6] Typing mobile number char-by-char for: ' + firstPassengerName);
        for (let i = 0; i < firstPassengerMobile.length; i++) {
          await page.type(sel, firstPassengerMobile[i], { delay: 100 });
          await randomDelay(50, 150);
        }
        await randomDelay(800, 1200);

        // Verify value was entered and dispatch events
        await page.$eval(sel, (input) => {
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('blur', { bubbles: true }));
        }, null);

        // VERIFY the value is actually in the field
        const mobileValue = await page.$eval(sel, (input) => input.value, null);
        this.logger.debug({ passengerName: firstPassengerName, expected: firstPassengerMobile, actual: mobileValue, matched: mobileValue === firstPassengerMobile }, '_handleCheckInFlow: [Step 6] Mobile verification');

        if (mobileValue !== firstPassengerMobile) {
          this.logger.warn({ expected: firstPassengerMobile, actual: mobileValue }, '_handleCheckInFlow: [Step 6] Mobile value mismatch!');
        } else {
          this.logger.debug({ passengerName: firstPassengerName, mobile: firstPassengerMobile }, '_handleCheckInFlow: [Step 6] Mobile filled and settled');
        }
        step5Done = true;
        break;
      } else {
        this.logger.debug({ selector: sel }, 'TRACE [Step 5]: Mobile field selector not found, trying next');
      }
    }
    if (!step5Done) {
      // ┌─ SAME-PAGE RETRY: Wait for page to settle, then retry ────────────────
      this.logger.warn({ step: 5 }, '⚠️ [Step 5] Mobile field not found — page may be loading, waiting and retrying...');
      await randomDelay(1500, 2500);

      for (const sel of step5Selectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.debug({ step: 5, selector: sel }, '✅ [Step 5] Mobile field FOUND on same-page retry');
          try {
            await page.$eval(sel, (input) => {
              input.scrollIntoView({ behavior: 'smooth', block: 'center' });
            });
            await randomDelay(500, 800);
            await page.click(sel);
            await page.$eval(sel, (input) => {
              input.value = '';
              input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await randomDelay(300, 500);

            for (const char of firstPassengerMobile) {
              await page.type(sel, char, { delay: 150 });
            }
            await randomDelay(500, 1000);

            await page.$eval(sel, (input) => {
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              input.dispatchEvent(new Event('blur', { bubbles: true }));
            }, null);

            const mobileValue = await page.$eval(sel, (input) => input.value, null);
            if (mobileValue === firstPassengerMobile) {
              this.logger.debug({ step: 5, selector: sel }, '✅ [Step 5] Mobile filled successfully on retry');
              step5Done = true;
              break;
            }
          } catch (fillErr) {
            this.logger.warn({ step: 5, error: fillErr.message }, '⚠️ [Step 5] Fill failed on retry');
          }
        }
      }

      // Still not found after same-page retry → throw error for original retry mechanism
      if (!step5Done) {
        this.logger.error({ attempted: step5Selectors.length, url: page.url() }, 'TRACE [Step 5]: Mobile input field NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation: [Step 5] Mobile field not found after same-page retry — triggering browser restart retry');
      }
    }

    // ┌─ STEP 7-8: PAGE 1 VALIDATION & ACTION — Fill Email Address ──────────
    // │ Page Check: Must be on passenger-details.html
    // │ Required Field: Email input must exist
    // │
    // │ Selectors (in priority order):
    // │   1. form div:nth-of-type(3) input (form position-based)
    // │   2. ::-p-aria(Email*) (ARIA label based)
    // │   3. input[placeholder*="Email"] (placeholder based)
    // │
    // │ Validation Logic:
    // │   1. Check if email field exists before trying to fill
    // │   2. If field missing → Throw error immediately (trigger retry)
    // │   3. If field exists → Fill with email address
    // │   4. Verify value was entered
    // │
    // │ Human behavior:
    // │   - Scroll to element for visibility
    // │   - Clear field with triple-click + Delete key
    // │   - Type character-by-character with 150ms delay per char
    // │   - Dispatch input/change/blur events
    // │   - Verify value was actually entered
    // │
    // │ Outcome: Email address filled and verified
    // └────────────────────────────────────────────────────────────────────

    // FIELD VALIDATION: Check if email field exists (do NOT wait for it)
    const step7Selectors = ['form div:nth-of-type(3) input', 'input[name="email"]', '::-p-aria(Email*)', 'input[placeholder*="Email"]'];
    let emailFieldExists = false;
    let emailFieldSelector = null;

    for (const sel of step7Selectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        emailFieldExists = true;
        emailFieldSelector = sel;
        break;
      }
    }

    if (!emailFieldExists) {
      const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
      const allInputs = await page.evaluate(() => {
        const inputs = Array.from(document.querySelectorAll('input, [role="textbox"]'));
        return inputs.map(i => ({ placeholder: (i.placeholder || '').slice(0, 50), type: i.type || 'unknown' })).slice(0, 10);
      }).catch(() => []);

      this.logger.error({
        step: 7,
        expected_field: 'Email input',
        tried_selectors: step7Selectors,
        url: currentUrl2,
        pageSnippet: pageContent,
        visibleInputs: allInputs
      }, '❌ [Step 7] FAILURE TRACE: Email input field missing from passenger-details page');
      this.logger.error({ step: 7, selectors_tried: step7Selectors }, '🔍 [Step 7] TRACE: All selectors that were attempted for email field');

      throw new Error('checkin_error_failed_automation_email_field_not_found: [Step 7] Email input field not found on passenger-details page');
    }

    this.logger.debug({
      step: 7,
      field_found: true,
      selector: emailFieldSelector
    }, '✅ [Step 7] FIELD VALIDATION: Email input field found on passenger-details.html');

    // FILL EMAIL FIELD (using name-matched passenger's email)
    this.logger.debug({ step: 7, passengerName: firstPassengerName }, '_handleCheckInFlow: [Step 7] clicking email input field for: ' + firstPassengerName);
    let step7Done = false;
    for (let i = 0; i < step7Selectors.length; i++) {
      const sel = step7Selectors[i];
      this.logger.debug({ selector: sel, index: i + 1, total: step7Selectors.length }, 'TRACE [Step 7]: Trying email field selector');
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        this.logger.debug({ selector: sel }, 'TRACE [Step 7]: Email field found');

        // ┌─ DETAILED ELEMENT INSPECTION ─────────────────────────────
        const elementInfo = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { exists: false };
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const allMatches = document.querySelectorAll(sel);
          return {
            exists: true,
            tag: el.tagName,
            type: el.getAttribute('type'),
            name: el.getAttribute('name'),
            id: el.getAttribute('id'),
            placeholder: el.getAttribute('placeholder'),
            disabled: el.disabled,
            readOnly: el.readOnly,
            value: el.value,
            classList: Array.from(el.classList),
            visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
            display: style.display,
            visibility: style.visibility,
            opacity: style.opacity,
            pointerEvents: style.pointerEvents,
            boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            parentTag: el.parentElement?.tagName,
            parentClasses: Array.from(el.parentElement?.classList || []),
            totalMatches: allMatches.length,
            isFirstMatch: el === allMatches[0],
            matchIndexes: Array.from(allMatches).map((m, idx) => (m === el ? idx : null)).filter(x => x !== null)
          };
        }, sel).catch((err) => ({ error: err.message }));

        this.logger.debug({
          selector: sel,
          elementInfo,
          passengerCase: 'SINGLE_PASSENGER_FORM'
        }, 'TRACE [Step 7]: Detailed element inspection');

        if (elementInfo.error || !elementInfo.exists) {
          this.logger.warn({ selector: sel, error: elementInfo.error }, 'TRACE [Step 7]: Element not found on page after finding with page.$()');
          continue;
        }

        if (!elementInfo.visible) {
          this.logger.warn({
            selector: sel,
            element: elementInfo,
            reason: `display=${elementInfo.display}, visibility=${elementInfo.visibility}, opacity=${elementInfo.opacity}`
          }, '⚠️ TRACE [Step 7]: Element exists but NOT VISIBLE - skipping to next selector');
          continue;
        }

        if (elementInfo.disabled || elementInfo.readOnly) {
          this.logger.warn({
            selector: sel,
            disabled: elementInfo.disabled,
            readOnly: elementInfo.readOnly
          }, '⚠️ TRACE [Step 7]: Element is disabled or read-only - skipping to next selector');
          continue;
        }

        if (elementInfo.totalMatches > 1) {
          this.logger.warn({
            selector: sel,
            totalMatches: elementInfo.totalMatches,
            isFirstMatch: elementInfo.isFirstMatch,
            matchIndexes: elementInfo.matchIndexes
          }, '⚠️ TRACE [Step 7]: Multiple elements match selector - using first match');
        }
        // └─────────────────────────────────────────────────────────

        step7Done = true;
        // Scroll to element to ensure visibility
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, sel).catch(() => null);
        await randomDelay(500, 800);

        // Click field
        await page.click(sel);
        await randomDelay(400, 600);
        this.logger.debug({ selector: sel }, '_handleCheckInFlow: [Step 7] Email field clicked and focused');

        // Clear field with triple-click and delete
        await page.click(sel, { clickCount: 3 });
        await randomDelay(200, 400);
        await page.keyboard.press('Delete');
        await randomDelay(200, 300);

        // Verify field is cleared
        await page.$eval(sel, (input) => {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, null);
        await randomDelay(300, 500);

        // Step 8: Fill email character by character with optimized delays (using name-matched passenger's data)
        this.logger.debug({ passengerName: firstPassengerName, email: firstPassengerEmail, length: firstPassengerEmail.length }, '_handleCheckInFlow: [Step 8] typing email char-by-char for: ' + firstPassengerName);
        for (let i = 0; i < firstPassengerEmail.length; i++) {
          await page.type(sel, firstPassengerEmail[i], { delay: 100 });
          await randomDelay(50, 150);
        }
        await randomDelay(800, 1200);

        // Verify value was entered and dispatch events
        await page.$eval(sel, (input) => {
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('blur', { bubbles: true }));
        }, null);

        // VERIFY the value is actually in the field
        const emailValue = await page.$eval(sel, (input) => input.value, null);
        this.logger.debug({ passengerName: firstPassengerName, expected: firstPassengerEmail, actual: emailValue, matched: emailValue === firstPassengerEmail }, '_handleCheckInFlow: [Step 8] Email verification');

        if (emailValue !== firstPassengerEmail) {
          this.logger.warn({ expected: firstPassengerEmail, actual: emailValue }, '_handleCheckInFlow: [Step 8] Email value mismatch!');
        } else {
          this.logger.debug({ passengerName: firstPassengerName, email: firstPassengerEmail }, '_handleCheckInFlow: [Step 8] Email filled and settled');
        }
        step7Done = true;
        break;
      } else {
        this.logger.debug({ selector: sel }, 'TRACE [Step 7]: Email field selector not found, trying next');
      }
    }
    if (!step7Done) {
      // ┌─ SAME-PAGE RETRY: Wait for page to settle, then retry ────────────────
      this.logger.warn({ step: 7 }, '⚠️ [Step 7] Email field not found — page may be loading, waiting and retrying...');
      await randomDelay(1500, 2500);

      for (const sel of step7Selectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          this.logger.debug({ step: 7, selector: sel }, '✅ [Step 7] Email field FOUND on same-page retry');
          try {
            await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, sel);
            await randomDelay(500, 800);
            await page.click(sel);
            await randomDelay(400, 600);

            await page.click(sel, { clickCount: 3 });
            await randomDelay(200, 400);
            await page.keyboard.press('Delete');
            await randomDelay(200, 300);

            for (const char of firstPassengerEmail) {
              await page.type(sel, char, { delay: 50 });
            }
            await randomDelay(500, 1000);

            await page.$eval(sel, (input) => {
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              input.dispatchEvent(new Event('blur', { bubbles: true }));
            }, null);

            const emailValue = await page.$eval(sel, (input) => input.value, null);
            if (emailValue === firstPassengerEmail) {
              this.logger.debug({ step: 7, selector: sel }, '✅ [Step 7] Email filled successfully on retry');
              step7Done = true;
              break;
            }
          } catch (fillErr) {
            this.logger.warn({ step: 7, error: fillErr.message }, '⚠️ [Step 7] Fill failed on retry');
          }
        }
      }

      // Still not found after same-page retry → throw error for original retry mechanism
      if (!step7Done) {
        this.logger.error({ attempted: step7Selectors.length, url: page.url() }, 'TRACE [Step 7]: Email input field NOT FOUND after same-page retry');
        throw new Error('checkin_error_failed_automation: [Step 7] Email field not found after same-page retry — triggering browser restart retry');
      }
    }

    // ┌─ STEP 8: MULTI-PASSENGER — Click "Copy for all passengers" (DISABLED) ────
    // │ COMMENTED OUT: For multiple passengers, each passenger is handled individually
    // │ by entering their own mobile and email. "Copy for all" is not used because
    // │ each passenger requires their own distinct contact information.
    // │
    // │ Original implementation (before multi-passenger support):
    // │   - Tried to click "Copy for all passengers" checkbox
    // │   - Would auto-fill remaining passengers with same mobile/email
    // │
    // │ New approach (Step 10.5):
    // │   - Each passenger gets their own form fields (mobile, email)
    // │   - Passenger 2 is handled by Step 10.5 if email2 and mobile2 provided
    // │   - No need for "Copy for all" when each passenger has distinct details
    // └────────────────────────────────────────────────────────────────────
    // this.logger.debug('_handleCheckInFlow: [Step 8] checking for "Copy for all passengers" checkbox (multi-passenger case)');
    //
    // const copyForAllSelectors = [
    //   '#copy-for-all-checkbox',                        // ID-based (most reliable)
    //   'input[type="checkbox"][aria-label*="Copy"]',    // Checkbox with aria-label
    //   'label:has(input[id*="copy"])',                  // Label containing copy checkbox
    //   '::-p-text(Copy for all)',                       // Text-based matcher
    //   'div.col-12 label:nth-of-type(1)',               // Position-based (if in 1st position)
    //   'div:nth-of-type(4) > label'                     // Alternative position
    // ];
    //
    // let copyForAllFound = false;
    // for (let i = 0; i < copyForAllSelectors.length; i++) {
    //   const sel = copyForAllSelectors[i];
    //   this.logger.debug({ selector: sel, attempt: i + 1, total: copyForAllSelectors.length }, '_handleCheckInFlow: [Step 8] trying "Copy for all passengers" selector');
    //
    //   const elem = await page.$(sel).catch(() => null);
    //   if (elem) {
    //     const isVisible = await page.evaluate((sel) => {
    //       const el = document.querySelector(sel);
    //       if (!el) return false;
    //       const rect = el.getBoundingClientRect();
    //       return rect.width > 0 && rect.height > 0;
    //     }, sel).catch(() => false);
    //
    //     if (isVisible) {
    //       this.logger.debug({ selector: sel }, '✅ [Step 8] "Copy for all passengers" checkbox FOUND and VISIBLE — clicking');
    //
    //       // Scroll to element
    //       await page.$eval(sel, (el) => {
    //         el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    //       }).catch(() => null);
    //       await randomDelay(300, 500);
    //
    //       // Click the checkbox/label
    //       await page.click(sel);
    //       await randomDelay(300, 500);
    //
    //       copyForAllFound = true;
    //       this.logger.debug({ selector: sel }, '✓ [Step 8] "Copy for all passengers" checkbox clicked successfully');
    //       break;
    //     } else {
    //       this.logger.debug({ selector: sel }, '_handleCheckInFlow: [Step 8] selector found but not visible, trying next');
    //     }
    //   }
    // }
    //
    // if (!copyForAllFound) {
    //   this.logger.warn({ tried: copyForAllSelectors.length }, '_handleCheckInFlow: [Step 8] "Copy for all passengers" checkbox NOT found (non-fatal) — single passenger or already filled, continuing');
    // }

    // ┌─ STEP 9-10: PAGE 1 ACTION — Click Agreement Checkboxes ──────────────
    // │ Page: passenger-details.html (still on same page)
    // │ What: Accept terms/conditions (usually two checkboxes):
    // │   - Checkbox 1: Terms & Conditions / Data Privacy consent
    // │   - Checkbox 2: Mobile/Email confirmation opt-in or similar
    // │
    // │ Selector: div:nth-of-type(N) > label (position-based)
    // │
    // │ Behavior:
    // │   - Find checkbox element by position (4th and 5th divs)
    // │   - Click the label (checkbox gets checked)
    // │   - Wait for handler to process
    // │
    // │ Note: Checkboxes will be clicked AFTER all passengers are filled
    // │       This must happen after multi-passenger processing (Step 10.5)
    // └────────────────────────────────────────────────────────────────────

    // ┌─ STEP 10.5: DYNAMIC MULTI-PASSENGER HANDLING ─────────────────────────
    // │ Purpose: Handle ANY number of passengers (2, 3, 4, 5+)
    // │ Dynamically loops through passengersArray and fills each passenger
    // │ Only runs if passengersArray has more than 1 passenger
    // └────────────────────────────────────────────────────────────────────
    if (passengersArray && passengersArray.length > 1) {
      this.logger.debug({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [Step 10.5] Multi-passenger form detected — processing ${passengersArray.length - 1} additional passengers (2-${passengersArray.length})`);

      // ┌─ INITIAL SCROLL: Smooth, slow scroll to see passenger sections ─────
      // │ Scroll down slowly to reveal additional passenger sections (2, 3, etc.)
      // │ Smooth motion - not instant, gentle gradual scroll
      this.logger.debug('_handleCheckInFlow: [Step 10.5] Smooth scrolling to reveal passenger sections');
      await page.evaluate(() => {
        window.scrollBy({ top: 350, behavior: 'smooth' });
      });
      await randomDelay(1500, 2000); // Wait for smooth scroll to complete

      // ┌─ DYNAMIC LOOP: Process each additional passenger (starting from index 1 = passenger 2)
      // │ Pattern:
      // │   1. Scroll to show passenger N section
      // │   2. Click accordion header to expand
      // │   3. Fill mobile field
      // │   4. Fill email field
      // │   5. Move to next passenger (scroll again)
      for (let passengerIndex = 1; passengerIndex < passengersArray.length; passengerIndex++) {
        const passengerNumber = passengerIndex + 1;
        const passengerData = passengersArray[passengerIndex];
        const { name: passengerName, mobile: passengerMobile, email: passengerEmail } = passengerData;

        this.logger.debug({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Processing passenger ${passengerNumber} (${passengerName})`);

        // Before processing each passenger, smooth scroll to reveal their section
        if (passengerIndex > 1) {
          this.logger.debug({ passengerNumber }, `_handleCheckInFlow: [Step 10.5] Smooth scrolling to reveal passenger ${passengerNumber} section`);
          await page.evaluate(() => {
            window.scrollBy({ top: 280, behavior: 'smooth' });
          });
          await randomDelay(1200, 1600); // Wait for smooth scroll to complete
        }

        if (!passengerMobile || !passengerEmail) {
          this.logger.warn({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) missing mobile or email — skipping`);
          continue;
        }

        // ┌─ Click Passenger N Accordion Header ────────────────────────────────
        this.logger.debug({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Clicking passenger ${passengerNumber} (${passengerName}) accordion header to expand`);
        const passengerHeaderSelectors = [
          // Try multiple patterns since accordion structure varies per passenger
          `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
          `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
          `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__subtitle`,
          `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header i`,
          `div:nth-of-type(${passengerNumber}) div.skyplus-accordion__subtitle`,
          `div:nth-of-type(${passengerNumber}) > div.skyplus-accordion__header i`,
          `div:nth-of-type(${passengerNumber}) > div.skyplus-accordion__header-container`
        ];

        let passengerExpanded = false;
        for (const sel of passengerHeaderSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            const isVisible = await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (!el) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            }, sel).catch(() => false);

            if (isVisible) {
              this.logger.debug({ passengerNumber, passengerName, selector: sel }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) accordion found — clicking`);
              await page.click(sel);
              await randomDelay(800, 1200);
              this.logger.debug({ passengerNumber, passengerName }, `✓ Passenger ${passengerNumber} (${passengerName}) accordion expanded`);
              passengerExpanded = true;
              break;
            }
          }
        }

        if (!passengerExpanded) {
          this.logger.warn({ passengerNumber, passengerName }, `_handleCheckInFlow: [Step 10.5] Passenger ${passengerNumber} (${passengerName}) accordion header NOT found — proceeding anyway`);
        }

        // ┌─ FORM-BASED PASSENGER LOOKUP: Use form name as key ──────────────────────
        // │ 1. Extract passenger name from the expanded form section
        // │ 2. Search OUR command data (passengersArray) for this exact name
        // │ 3. Use that passenger's mobile/email
        // │ 4. The form is the source of truth - we match against it
        // └────────────────────────────────────────────────────────────────────────

        const formPassengerInfo = await page.evaluate((passengerNum) => {
          const passengerDiv = document.querySelector(`form > div:nth-of-type(${passengerNum})`);
          if (!passengerDiv) return { found: false, visibleText: '', fullName: '' };
          const textContent = passengerDiv.innerText || '';
          // Extract name from visible text (usually first line, contains "MR" or "MS")
          const lines = textContent.split('\n').filter(line => line.trim());
          const firstLine = lines[0] || ''; // Usually contains the name
          return {
            found: true,
            visibleText: lines.slice(0, 3).join(' '),
            fullName: firstLine.trim(),
            fullText: textContent.substring(0, 200)
          };
        }, passengerNumber).catch(() => ({ found: false, visibleText: '', fullName: '' }));

        if (!formPassengerInfo.found || !formPassengerInfo.fullName) {
          this.logger.error({
            passengerNumber,
            formInfo: formPassengerInfo
          }, `❌ [Step 10.5] Could not extract passenger name from form — skipping this form section`);
          continue;
        }

        // Search OUR command data for this passenger name
        // Match against the full concatenated name (first_name + last_name)
        let matchedPassenger = null;
        const formName = formPassengerInfo.fullName.trim();

        for (let searchIdx = 0; searchIdx < passengersArray.length; searchIdx++) {
          const searchPassenger = passengersArray[searchIdx];
          if (!searchPassenger.name) continue;

          const formNameUpper = formName.toUpperCase();
          const passengerNameUpper = searchPassenger.name.toUpperCase();

          // ✅ STRATEGY: Check full name with TWO fallback approaches
          let matchStrategy = null;
          let isMatch = false;

          // PRIMARY: Check if form name equals our full name exactly (WITH title)
          if (formNameUpper === passengerNameUpper) {
            isMatch = true;
            matchStrategy = 'Exact match (full name with title)';
            this.logger.debug({
              passengerNumber,
              formName,
              matchedPassengerName: searchPassenger.name,
              matchStrategy,
              first_name: searchPassenger.first_name,
              last_name: searchPassenger.last_name
            }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
          }
          // ELSE IF: If form doesn't have title, check if our full name includes form name
          else if (passengerNameUpper.includes(formNameUpper)) {
            isMatch = true;
            matchStrategy = 'Partial match (full name includes form name)';
            this.logger.debug({
              passengerNumber,
              formName,
              matchedPassengerName: searchPassenger.name,
              matchStrategy,
              first_name: searchPassenger.first_name,
              last_name: searchPassenger.last_name
            }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
          }
          // ELSE (Last Case): Check by last_name (PRIMARY) or first_name (FALLBACK)
          // Prioritize last_name since it's the unique identifier
          else if (searchPassenger.last_name && searchPassenger.first_name) {
            const lastNameUpper = searchPassenger.last_name.toUpperCase();
            const firstNameUpper = searchPassenger.first_name.toUpperCase();

            // Check if form contains last_name (UNIQUE identifier - check FIRST)
            const hasLastName = formNameUpper.includes(lastNameUpper);

            if (hasLastName) {
              // ✅ Last_name match found - this is the unique identifier
              isMatch = true;
              matchStrategy = 'Component match (by last_name - unique identifier)';
              this.logger.debug({
                passengerNumber,
                formName,
                matchedPassengerName: searchPassenger.name,
                matchStrategy,
                first_name: searchPassenger.first_name,
                last_name: searchPassenger.last_name,
                matchedBy: 'last_name'
              }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
            } else {
              // Only if last_name doesn't match, try first_name (FALLBACK)
              const hasFirstName = formNameUpper.includes(firstNameUpper);

              if (hasFirstName) {
                isMatch = true;
                matchStrategy = 'Component match (by first_name - fallback only)';
                this.logger.debug({
                  passengerNumber,
                  formName,
                  matchedPassengerName: searchPassenger.name,
                  matchStrategy,
                  first_name: searchPassenger.first_name,
                  last_name: searchPassenger.last_name,
                  matchedBy: 'first_name'
                }, `✅ [Step 10.5] Form passenger "${formName}" MATCHED to our data: ${searchPassenger.name}`);
              }
            }
          }

          if (isMatch) {
            matchedPassenger = searchPassenger;
            break;
          }
        }

        if (!matchedPassenger) {
          this.logger.error({
            passengerNumber,
            formName,
            availablePassengers: passengersArray.map(p => p.name || `${p.first_name} ${p.last_name}`).join(', ')
          }, `❌ [Step 10.5] NO match found for form passenger "${formName}" in our command data (tried all 3 strategies) — skipping this form section`);
          continue;
        }

        // Use matched passenger's mobile/email
        const actualMobile = matchedPassenger.mobile;
        const actualEmail = matchedPassenger.email;
        const actualPassengerName = matchedPassenger.name;

        this.logger.debug({
          passengerNumber,
          formShowsName: formName,
          matchedToOurData: actualPassengerName,
          willFill: { mobile: actualMobile, email: actualEmail }
        }, `📋 [Step 10.5] Will fill for form passenger "${formName}" using data for ${actualPassengerName}`);

        // ┌─ Fill Matched Passenger Mobile Number ────────────────────────────────
        this.logger.debug({ passengerNumber, actualPassengerName, actualMobile }, `_handleCheckInFlow: [Step 10.5] Filling mobile for: ${actualPassengerName}`);
        const passengerMobileSelectors = [
          // Scoped selectors for specific passenger (MUST be first to avoid matching wrong passenger)
          `form > div:nth-of-type(${passengerNumber}) div.mobile-number input`,
          `form > div:nth-of-type(${passengerNumber}) input[name="mobile"]`,
          `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(2) div input`,
          `form > div:nth-of-type(${passengerNumber}) div.mobile-number`,
          `div:nth-of-type(${passengerNumber}) div.mobile-number input`,
          // ⚠️ CRITICAL: Removed generic `div.mobile-number input` — would match wrong passenger
          // Fallback to aria (scoped via nth-of-type)
          `form > div:nth-of-type(${passengerNumber}) ::-p-aria(Mobile No.*)`
        ];

        let passengerMobileFilled = false;
        for (const sel of passengerMobileSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            const isVisible = await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (!el) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            }, sel).catch(() => false);

            if (isVisible) {
              this.logger.debug({ passengerNumber, actualPassengerName, actualMobile, selector: sel }, `_handleCheckInFlow: [Step 10.5] Mobile field found — filling ${actualMobile}`);

              // Scroll to field and focus
              await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }, sel).catch(() => null);
              await randomDelay(500, 800);

              // Click and clear field
              await page.click(sel);
              await randomDelay(300, 500);
              await page.click(sel, { clickCount: 3 });
              await randomDelay(200, 400);
              await page.keyboard.press('Delete');
              await randomDelay(200, 300);

              // Clear via JavaScript
              await page.$eval(sel, (input) => {
                input.value = '';
                input.dispatchEvent(new Event('input', { bubbles: true }));
              }, null);
              await randomDelay(300, 500);

              // Fill character by character with MATCHED passenger's mobile
              for (let i = 0; i < actualMobile.length; i++) {
                await page.type(sel, actualMobile[i], { delay: 100 });
                await randomDelay(50, 150);
              }
              await randomDelay(800, 1200);

              // Dispatch events and verify
              await page.$eval(sel, (input) => {
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('blur', { bubbles: true }));
              }, null);

              const mobileValue = await page.$eval(sel, (input) => input.value, null);
              this.logger.debug({ actualPassengerName, expected: actualMobile, actual: mobileValue, matched: mobileValue === actualMobile }, `✅ [Step 10.5] ${actualPassengerName} mobile filled and verified`);

              passengerMobileFilled = true;
              break;
            }
          }
        }

        if (!passengerMobileFilled) {
          // ┌─ SAME-PAGE RETRY: Wait for form to settle, then retry ────────────
          this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Mobile field not found for ${actualPassengerName} — waiting and retrying...`);
          await randomDelay(1500, 2500);

          for (const sel of passengerMobileSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              try {
                this.logger.debug({ passengerNumber, actualPassengerName, selector: sel }, `✅ [Step 10.5] Mobile field FOUND on retry for ${actualPassengerName}`);
                await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, sel);
                await randomDelay(500, 800);
                await page.click(sel);
                await randomDelay(300, 500);

                for (const char of actualMobile) {
                  await page.type(sel, char, { delay: 100 });
                }
                await randomDelay(500, 1000);

                await page.$eval(sel, (input) => {
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                  input.dispatchEvent(new Event('blur', { bubbles: true }));
                }, null);

                const mobileValue = await page.$eval(sel, (input) => input.value, null);
                if (mobileValue === actualMobile) {
                  this.logger.debug({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Mobile filled on retry for ${actualPassengerName}`);
                  passengerMobileFilled = true;
                  break;
                }
              } catch (fillErr) {
                this.logger.warn({ passengerNumber, error: fillErr.message }, `⚠️ [Step 10.5] Fill failed on retry for ${actualPassengerName}`);
              }
            }
          }

          // Still not found after same-page retry → log warning but continue (don't throw error)
          if (!passengerMobileFilled) {
            this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Mobile field NOT found for ${actualPassengerName} after same-page retry — skipping validation, will continue to checkboxes`);
          }
        }

        // ┌─ Fill Matched Passenger Email Address ────────────────────────────────
        this.logger.debug({ passengerNumber, actualPassengerName, actualEmail }, `_handleCheckInFlow: [Step 10.5] Filling email for: ${actualPassengerName}`);
        const passengerEmailSelectors = [
          // Scoped selectors for specific passenger (MUST be first to avoid matching wrong passenger)
          `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input`,
          `form > div:nth-of-type(${passengerNumber}) input[name="email"]`,
          `form > div:nth-of-type(${passengerNumber}) div > div:nth-of-type(3) input`,
          // ⚠️ CRITICAL: Keep this scoped to specific passenger — DO NOT use generic form selector
          `form > div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input[type="email"]`,
          `div:nth-of-type(${passengerNumber}) div:nth-of-type(3) input`,
          `div:nth-of-type(${passengerNumber}) div > div:nth-of-type(3) input`,
          // Fallback to aria (scoped)
          `::-p-aria-label(Email)` // More specific than generic Email*
        ];

        let passengerEmailFilled = false;
        for (const sel of passengerEmailSelectors) {
          const elem = await page.$(sel).catch(() => null);
          if (elem) {
            const isVisible = await page.evaluate((sel) => {
              const el = document.querySelector(sel);
              if (!el) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            }, sel).catch(() => false);

            if (isVisible) {
              this.logger.debug({ passengerNumber, actualPassengerName, actualEmail, selector: sel }, `_handleCheckInFlow: [Step 10.5] Email field found — filling ${actualEmail}`);

              // Scroll to field and focus
              await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }, sel).catch(() => null);
              await randomDelay(500, 800);

              // Click and clear field
              await page.click(sel);
              await randomDelay(300, 500);
              await page.click(sel, { clickCount: 3 });
              await randomDelay(200, 400);
              await page.keyboard.press('Delete');
              await randomDelay(200, 300);

              // Clear via JavaScript
              await page.$eval(sel, (input) => {
                input.value = '';
                input.dispatchEvent(new Event('input', { bubbles: true }));
              }, null);
              await randomDelay(300, 500);

              // Fill character by character with MATCHED passenger's email
              for (let i = 0; i < actualEmail.length; i++) {
                await page.type(sel, actualEmail[i], { delay: 100 });
                await randomDelay(50, 150);
              }
              await randomDelay(800, 1200);

              // Dispatch events and verify
              await page.$eval(sel, (input) => {
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('blur', { bubbles: true }));
              }, null);

              const emailValue = await page.$eval(sel, (input) => input.value, null);
              this.logger.debug({ actualPassengerName, expected: actualEmail, actual: emailValue, matched: emailValue === actualEmail }, `✅ [Step 10.5] ${actualPassengerName} email filled and verified`);

              passengerEmailFilled = true;
              break;
            }
          }
        }

        if (!passengerEmailFilled) {
          // ┌─ SAME-PAGE RETRY: Wait for form to settle, then retry ────────────
          this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Email field not found for ${actualPassengerName} — waiting and retrying...`);
          await randomDelay(1500, 2500);

          for (const sel of passengerEmailSelectors) {
            const elem = await page.$(sel).catch(() => null);
            if (elem) {
              try {
                this.logger.debug({ passengerNumber, actualPassengerName, selector: sel }, `✅ [Step 10.5] Email field FOUND on retry for ${actualPassengerName}`);
                await page.evaluate((sel) => {
                  const el = document.querySelector(sel);
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, sel);
                await randomDelay(500, 800);
                await page.click(sel);
                await randomDelay(300, 500);

                for (const char of actualEmail) {
                  await page.type(sel, char, { delay: 50 });
                }
                await randomDelay(500, 1000);

                await page.$eval(sel, (input) => {
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                  input.dispatchEvent(new Event('blur', { bubbles: true }));
                }, null);

                const emailValue = await page.$eval(sel, (input) => input.value, null);
                if (emailValue === actualEmail) {
                  this.logger.debug({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Email filled on retry for ${actualPassengerName}`);
                  passengerEmailFilled = true;
                  break;
                }
              } catch (fillErr) {
                this.logger.warn({ passengerNumber, error: fillErr.message }, `⚠️ [Step 10.5] Fill failed on retry for ${actualPassengerName}`);
              }
            }
          }

          // Still not found after same-page retry → log warning but continue (don't throw error)
          if (!passengerEmailFilled) {
            this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] Email field NOT found for ${actualPassengerName} after same-page retry — skipping validation, will continue to checkboxes`);
          }
        }

        // Check if fields actually filled
        const finalMobileValue = await page.evaluate(() => {
          const input = document.querySelector('input[name="mobile"]') || document.querySelector('div.mobile-number input');
          return input ? input.value : '';
        }).catch(() => '');
        const finalEmailValue = await page.evaluate(() => {
          const input = document.querySelector('input[name="email"]') || document.querySelector('input[type="email"]');
          return input ? input.value : '';
        }).catch(() => '');

        if (finalMobileValue === actualMobile && finalEmailValue === actualEmail) {
          // Fields filled successfully - normal flow
          this.logger.debug({ actualPassengerName }, `✅ [Step 10.5] ${actualPassengerName} - ALL FIELDS FILLED (mobile + email)`);
        } else {
          // Fields NOT filled - ELSE case: skip validation, check for checkbox
          this.logger.warn({ actualPassengerName, expectedMobile: actualMobile, actualMobile: finalMobileValue, expectedEmail: actualEmail, actualEmail: finalEmailValue }, `⚠️ [Step 10.5] ${actualPassengerName} - FIELDS NOT FILLED, checking for checkbox to proceed`);

          // ┌─ CHECK FOR PASSENGER CHECKBOX (only when fields don't fill) ──────
          // │ Only in ELSE case: if checkbox exists, click it and continue
          // │ If no checkbox, just continue to next passenger
          // └──────────────────────────────────────────────────────────────────
          const passengerCheckboxSelector = `form > div:nth-of-type(${passengerNumber}) div > label`;
          const passengerCheckboxElem = await page.$(passengerCheckboxSelector).catch(() => null);
          if (passengerCheckboxElem) {
            try {
              this.logger.debug({ passengerNumber, actualPassengerName }, `_handleCheckInFlow: [Step 10.5] Checkbox found for passenger ${passengerNumber}, clicking...`);
              await page.$eval(passengerCheckboxSelector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
              await randomDelay(300, 500);
              await page.click(passengerCheckboxSelector);
              await randomDelay(300, 500);
              this.logger.debug({ passengerNumber, actualPassengerName }, `✅ [Step 10.5] Checkbox clicked for passenger ${passengerNumber} - continuing to next`);
            } catch (checkboxErr) {
              this.logger.warn({ passengerNumber, actualPassengerName, error: checkboxErr.message }, `⚠️ [Step 10.5] Could not click checkbox for passenger ${passengerNumber}, continuing anyway`);
            }
          } else {
            this.logger.warn({ passengerNumber, actualPassengerName }, `⚠️ [Step 10.5] No checkbox found for passenger ${passengerNumber}, continuing to next passenger`);
          }
        }
      }

      this.logger.debug({ totalPassengers: passengersArray.length }, `_handleCheckInFlow: [Step 10.5] All additional passengers processed`);
    } else {
      this.logger.debug({ passengerCount: passengersArray?.length || 0 }, '_handleCheckInFlow: [Step 10.5] Single passenger only — skipping additional passenger processing');
    }

    // ┌─ STEP 9-10: AGREEMENT CHECKBOXES (after all passengers filled) ──────────
    // │ Now that all passengers are filled, click the agreement checkboxes
    // │ This MUST happen AFTER multi-passenger processing (Step 10.5)
    // │ Checkbox 1: Terms & Conditions / Data Privacy consent
    // │ Checkbox 2: Mobile/Email confirmation opt-in
    // └──────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 9] clicking checkbox 1 (after all passengers filled)');
    const step9Selector = 'div:nth-of-type(4) > label';
    const elem9 = await page.$(step9Selector).catch(() => null);
    if (elem9) {
      await page.$eval(step9Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
      await randomDelay(500, 800);
      await page.click(step9Selector);
      await randomDelay(300, 500);
      this.logger.debug('_handleCheckInFlow: [Step 9] Checkbox 1 clicked');
    }

    // Step 10: Click checkbox 2
    this.logger.debug('_handleCheckInFlow: [Step 10] clicking checkbox 2 (after all passengers filled)');
    const step10Selector = 'div:nth-of-type(5) > label';
    const elem10 = await page.$(step10Selector).catch(() => null);
    if (elem10) {
      await page.$eval(step10Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
      await randomDelay(500, 800);
      await page.click(step10Selector);
      await randomDelay(300, 500);
      this.logger.debug('_handleCheckInFlow: [Step 10] Checkbox 2 clicked');
    }

    // ┌─ STEP 11: PAGE 1 → PAGE 2 TRANSITION — Click Next Button ──────────
    // │ Page: passenger-details.html → add-on-seat-selection-checkin.html
    // │ What: Submit passenger details form and navigate to seat selection
    // │
    // │ Selectors (in priority order):
    // │   1. div.wc-footer button (footer button container)
    // │   2. button::-p-text(Next) (text-based "Next" button)
    // │
    // │ Human behavior (to avoid detection):
    // │   1. Scroll DOWN to footer (find button at bottom of page)
    // │   2. Scroll BACK UP to center the button
    // │   3. Move mouse around button area (random offsets)
    // │   4. Hover over button
    // │   5. Click button
    // │   6. Wait for navigation (networkidle2, 15s timeout)
    // │   7. Wait for page load (3-5s additional delay)
    // │   8. Check for error popups
    // │
    // │ Next page: add-on-seat-selection-checkin.html
    // │   - Where: Passenger selects seat and confirms
    // └────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 11] clicking Next button in footer with human behavior');
    this.logger.debug({ url: page.url() }, 'TRACE [Step 11]: Current page before footer next search');

    // ┌─ STEP 11: CLICK NEXT BUTTON (NAVIGATE TO SEAT PAGE) ─────────────────
    // │ Purpose: Submit passenger details form and navigate to seat selection
    // │ Page: passenger-details.html → add-on-seat-selection-checkin.html#seat
    // │
    // │ Selectors tried (in priority order):
    // │   1. div.wc-footer button - Footer button container
    // │   2. button::-p-text(Next) - Text-based button
    // │
    // │ Logging:
    // │   - Which selector being tried
    // │   - Button found → Log selector and boundingBox
    // │   - Scroll down to footer
    // │   - Scroll back to center
    // │   - Mouse movements around button
    // │   - Hover action
    // │   - Click sent → Log timestamp
    // │   - Navigation completed → Log new URL
    // │   - Error popup detection
    // │
    // │ Result: Navigate to seat selection page
    // └────────────────────────────────────────────────────────────────────
    const step11Selectors = ['div.wc-footer button', 'button::-p-text(Next)'];
    let step11Done = false;

    for (let i = 0; i < step11Selectors.length; i++) {
      const sel = step11Selectors[i];
      this.logger.debug({ step: 11, selector: sel, index: i + 1, total: step11Selectors.length }, '🔍 [Step 11] Scanning for Next button in footer');
      const elem = await page.$(sel).catch(() => null);

      if (elem) {
        const box = await elem.boundingBox().catch(() => null);
        this.logger.debug({
          step: 11,
          selector: sel,
          found: true,
          boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
        }, '✅ [Step 11] Next button FOUND in footer — preparing click with human behavior');

        // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find footer button
        this.logger.debug({ step: 11, action: 'scroll-to-footer' }, '👆 [Step 11] Scrolling DOWN to footer to reveal button');
        await page.evaluate(() => {
          window.scrollBy(0, window.innerHeight);
        });
        await randomDelay(1000, 1500); // Reduced from 1500-2500ms

        // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
        this.logger.debug({ step: 11, action: 'scroll-center' }, '👆 [Step 11] Scrolling BACK to center button at exact position');
        await page.$eval(sel, (el) => {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }).catch(() => null);
        await randomDelay(1200, 1800); // Reduced from 2000-3500ms

        // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
        this.logger.debug({ step: 11, action: 'mouse-movement' }, '🖱️ [Step 11] Performing mouse movements around button');

        // Mouse movements around the button with logging
        const boxCoords = await elem.boundingBox().catch(() => null);
        if (boxCoords) {
          for (let m = 0; m < 2; m++) {
            const offsetX = (Math.random() - 0.5) * 80;
            const offsetY = (Math.random() - 0.5) * 40;
            const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
            const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
            this.logger.debug({ step: 11, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 11] Mouse move to coords');
            await page.mouse.move(moveX, moveY);
            await randomDelay(600, 1100); // Keep this (mouse movement feels natural)
          }
          await randomDelay(600, 1000); // Reduced from 800-1300ms
        }

        // Hover over button
        this.logger.debug({ step: 11, action: 'hover' }, '🖱️ [Step 11] Hovering over Next button');
        await page.hover(sel).catch(() => {});
        await randomDelay(500, 900); // Reduced from 700-1200ms

        // Click the button
        this.logger.debug({ step: 11, action: 'click', selector: sel, url_before: page.url() }, '🔘 [Step 11] CLICKING Next button to navigate to seat page');
        const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
        await page.click(sel);
        this.logger.debug({ step: 11, action: 'click-sent' }, '✓ [Step 11] Click sent, waiting for navigation to seat selection page');

        await navPromise;
        const urlAfter = page.url();
        this.logger.debug({ step: 11, action: 'navigation-complete', url_after: urlAfter }, '✓ [Step 11] Navigation to seat selection page completed');

        // HUMAN BEHAVIOR: Wait after navigation (page should be loaded via waitForNavigation)
        this.logger.debug({ step: 11, action: 'wait-after-nav' }, '⏱️ [Step 11] Waiting after navigation for seat page to load');
        await randomDelay(1500, 2500); // Reduced from 3000-5000ms (networkidle2 already waits)

        // ERROR POPUP HANDLING: Parallel error capture (setup at beginning) handles all popups
        // No need to explicitly check/dismiss here — parallel capture does it automatically
        this.logger.debug({ step: 11, action: 'check-popup-parallel' }, '🚨 [Step 11] Parallel error capture active — any popups will be captured and hidden automatically');

        this.logger.debug({ step: 11, status: 'SUCCESS', selector: sel, url: urlAfter }, '✅ [Step 11] Next button clicked successfully — moved to seat selection page');

        // ┌──────────────────────────────────────────────────────────────────────────────
        // │ ⚠️  STEP 11.5: CONDITIONAL MEAL POPUP HANDLING (ONLY IF POPUP APPEARS)
        // ├──────────────────────────────────────────────────────────────────────────────
        // │ IMPORTANT: This section is CONDITIONAL-ONLY
        // │ - Only executes if meal popup is detected on page
        // │ - Does NOT change existing logic if meal popup is NOT found
        // │ - Handles BOTH single and MULTI-PASSENGER meal selection
        // │ - Selects SAME MEAL for all passengers (6E Curated Snack Bag or fallback)
        // └──────────────────────────────────────────────────────────────────────────────
        this.logger.debug('_handleCheckInFlow: [Step 11.5] 🍽️  Checking for meal popup (CONDITIONAL section)...');

        const mealPopupDetected_Step11 = await page.evaluate(() => {
          const mealSelectors = [
            'div.main-card-meals-list',
            'div.skyplus-meal-card',
            '[class*="meal"]'
          ];

          for (const sel of mealSelectors) {
            const elem = document.querySelector(sel);
            if (elem && elem.offsetHeight > 0) {
              return true;
            }
          }
          return false;
        }).catch(() => false);

        if (mealPopupDetected_Step11) {
          this.logger.debug('_handleCheckInFlow: [Step 11.5] ✅ MEAL POPUP DETECTED — handling meal selection');

          try {
            // Detect if multiple passengers present in meal modal
            const passengerInfo_Step11 = await page.evaluate(() => {
              const swiperSlides = document.querySelectorAll('.swiper-slide, [class*="swiper"], [class*="passenger-tab"], [class*="passenger-slide"]');
              const passengersCount = Math.max(swiperSlides.length, 1);
              return {
                count: passengersCount,
                hasSwiper: swiperSlides.length > 1,
                hasPassengerTabs: !!document.querySelector('[class*="passenger-tab"], [class*="tab-container"]')
              };
            }).catch(() => ({ count: 1, hasSwiper: false, hasPassengerTabs: false }));

            this.logger.debug({ passengerCount: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] 👥 Detected passengers in meal modal');

            // Helper function to select meal for current passenger
            const selectMealForCurrentPassenger_Step11 = async (passengerNum = 1) => {
              this.logger.debug({ passenger: passengerNum }, '_handleCheckInFlow: [Step 11.5] 🍽️  Selecting meal for passenger ' + passengerNum);

              // First try "6E Curated Snack Bag"
              const specificMealFound = await page.evaluate(() => {
                const mealElements = Array.from(document.querySelectorAll('[class*="meal"], div'));
                for (const el of mealElements) {
                  const text = (el.innerText || el.textContent || '').toLowerCase();
                  if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                    return true;
                  }
                }
                return false;
              }).catch(() => false);

              let mealSelected = false;

              if (specificMealFound) {
                const addButtons = await page.$$('button::-p-text(Add)').catch(() => []);
                for (const btn of addButtons) {
                  const parentText = await btn.evaluate(el => {
                    let parent = el;
                    for (let i = 0; i < 5; i++) {
                      parent = parent.parentElement;
                      if (!parent) break;
                      const text = (parent.innerText || '').toLowerCase();
                      if (text.includes('6e curated snack bag') || text.includes('6e curated')) {
                        return text;
                      }
                    }
                    return '';
                  }).catch(() => '');

                  if (parentText.includes('6e curated')) {
                    this.logger.debug('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for "6E Curated Snack Bag"');
                    await btn.click();
                    this.logger.debug('_handleCheckInFlow: [Step 11.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for "6E Curated Snack Bag" meal');
                    mealSelected = true;
                    await randomDelay(800, 1200);
                    break;
                  }
                }
              }

              // Fallback: select first available
              if (!mealSelected) {
                this.logger.debug('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': "6E Curated Snack Bag" not found, selecting first available meal');
                const mealSelectors = [
                  'div.main-card-meals-list > div > div:nth-of-type(2) div.skyplus-meal-card__button-container button',
                  'div.skyplus-meal-card__button-container button'
                ];

                for (const sel of mealSelectors) {
                  const elem = await page.$(sel).catch(() => null);
                  if (elem) {
                    const isVisible = await page.evaluate((sel) => {
                      const el = document.querySelector(sel);
                      return el && el.offsetHeight > 0;
                    }, sel).catch(() => false);

                    if (isVisible) {
                      this.logger.debug('_handleCheckInFlow: [Step 11.5] 🍽️  Passenger ' + passengerNum + ': clicking "Add" button for first available meal');
                      await page.click(sel);
                      this.logger.debug('_handleCheckInFlow: [Step 11.5] ✅ Passenger ' + passengerNum + ': "Add" button clicked for fallback meal option');
                      mealSelected = true;
                      await randomDelay(800, 1200);
                      break;
                    }
                  }
                }
              }

              return mealSelected;
            };

            // Process each passenger's meal
            let allMealsSelected_Step11 = true;
            for (let pIdx = 1; pIdx <= passengerInfo_Step11.count; pIdx++) {
              // Switch passenger if multiple passengers
              if (passengerInfo_Step11.count > 1 && pIdx > 1) {
                this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] 🔄 Switching to passenger ' + pIdx);
                const swiperNextBtn = await page.$('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => null);
                if (swiperNextBtn) {
                  this.logger.debug('_handleCheckInFlow: [Step 11.5] 👆 Clicking swiper/tab next button for passenger ' + pIdx);
                  await page.click('.swiper-button-next, [class*="swiper-button-next"], [class*="next-passenger"]').catch(() => {});
                  await randomDelay(800, 1200);
                }
                const passengerTabs = await page.$$('[class*="passenger"], [class*="tab-item"], li[role="tab"]').catch(() => []);
                if (passengerTabs.length >= pIdx) {
                  this.logger.debug('_handleCheckInFlow: [Step 11.5] 👆 Clicking passenger tab ' + pIdx);
                  await passengerTabs[pIdx - 1].click().catch(() => {});
                  await randomDelay(800, 1200);
                }
              }

              const mealSelected = await selectMealForCurrentPassenger_Step11(pIdx);
              if (!mealSelected) {
                allMealsSelected_Step11 = false;
                this.logger.warn({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] ⚠️  Could not select meal for passenger ' + pIdx);
              } else {
                this.logger.debug({ passenger: pIdx }, '_handleCheckInFlow: [Step 11.5] ✅ Meal selected for passenger ' + pIdx);
              }
            }

            if (allMealsSelected_Step11) {
              const confirmSelectors = ['button::-p-text(Choose now)', 'button::-p-aria(Choose now)'];
              for (const confirmSel of confirmSelectors) {
                const confirmElem = await page.$(confirmSel).catch(() => null);
                if (confirmElem) {
                  this.logger.debug({ selector: confirmSel, totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] 🍽️  Meal popup active — clicking "Choose now" to confirm all passengers meals');
                  await page.click(confirmSel);
                  this.logger.debug({ totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] ✅ "Choose now" clicked — all passengers meals selected and confirmed');
                  await randomDelay(1500, 2500);
                  break;
                }
              }
            }

            this.logger.debug({ totalPassengers: passengerInfo_Step11.count }, '_handleCheckInFlow: [Step 11.5] ✅ Meal popup handled successfully for all passengers — continuing with normal check-in flow');
          } catch (e) {
            this.logger.warn({ err: e.message }, '_handleCheckInFlow: [Step 11.5] ⚠️  Meal popup handling failed (non-fatal, continuing with normal flow)');
          }
        } else {
          this.logger.debug('_handleCheckInFlow: [Step 11.5] ✅ No meal popup detected — continuing with normal check-in flow (no changes to existing logic)');
        }

        step11Done = true;
        break;
      } else {
        this.logger.debug({ step: 11, selector: sel, index: i + 1 }, '❌ [Step 11] Selector not found, trying next');
      }
    }

    if (!step11Done) {
      // ┌─ SAME-PAGE RETRY: Wait for popup to dismiss, then retry ─────────────
      this.logger.warn({ step: 11 }, '⚠️ [Step 11] Next button not found — popup may be blocking, waiting and retrying...');
      await randomDelay(2000, 3000);

      for (const sel of step11Selectors) {
        const elem = await page.$(sel).catch(() => null);
        if (elem) {
          const isVisible = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            return el && window.getComputedStyle(el).display !== 'none';
          }, sel).catch(() => false);

          if (isVisible) {
            this.logger.debug({ step: 11, selector: sel }, '✅ [Step 11] Next button FOUND on same-page retry — clicking now');
            try {
              const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 25000 }).catch(() => null);
              await page.click(sel);
              await navPromise;
              await randomDelay(1500, 2500);
              this.logger.debug({ step: 11, selector: sel }, '✅ [Step 11] Next button clicked successfully on retry');
              step11Done = true;
              break;
            } catch (clickErr) {
              this.logger.warn({ step: 11, error: clickErr.message }, '⚠️ [Step 11] Click failed on retry');
            }
          }
        }
      }

      // Still not found after same-page retry → throw error for original retry mechanism
      if (!step11Done) {
        const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        this.logger.error({
          step: 11,
          status: 'FAILED',
          attempted_selectors: step11Selectors.length,
          url: page.url(),
          pageSnippet: pageContent
        }, '❌ [Step 11] FAILURE TRACE: Next button NOT FOUND after same-page retry');
        this.logger.error({ step: 11, selectors_tried: step11Selectors }, '🔍 [Step 11] TRACE: Triggering higher-level retry');
        throw new Error('checkin_error_failed_automation_next_button_not_found: [Step 11] Next button not found after same-page retry — will trigger browser restart retry');
      }
    }

    // ┌─ STEP 12: SKIPPED IN MULTI-PASSENGER FORM FLOW ─────────────────────────
    // │ After filling the multi-passenger form and clicking Next,
    // │ the page navigates directly to "Agree and Continue" step.
    // │
    // │ Steps 12a (Skip seat popup) and 12b (manual seat selection)
    // │ are only relevant in direct check-in scenarios WITHOUT form filling.
    // │
    // │ For form-based flow: Next (Step 11) → [dangerous-goods.html] → Agree and Continue (Step 13)
    // └────────────────────────────────────────────────────────────────────

    // ┌─ STEP 12: PAGE 2a → PAGE 2b — Click Dangerous-Goods Agreement Checkbox
    // │ Page: dangerous-goods.html (shown after clicking Next on passenger form)
    // │ What: Click the dangerous goods/hazmat agreement checkbox before finalizing
    // │
    // │ Selector: div.col-9 label (the agreement checkbox)
    // │
    // │ Note: This checkbox MUST be clicked before "Agree and Continue" (Step 13)
    // │       will allow navigation to the boarding pass page
    // └────────────────────────────────────────────────────────────────────
    const currentUrlStep12 = page.url();
    this.logger.debug({ url: currentUrlStep12 }, 'TRACE [Step 12]: Current page before dangerous-goods checkbox');

    if (currentUrlStep12.includes('dangerous-goods.html')) {
      this.logger.debug('_handleCheckInFlow: [Step 12] Detected dangerous-goods.html — clicking agreement checkbox');

      try {
        const step12Selector = 'div.col-9 label';
        const elem12 = await page.$(step12Selector).catch(() => null);

        if (elem12) {
          this.logger.debug({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox found');

          // Scroll into view
          await page.$eval(step12Selector, el => el.scrollIntoView({ behavior: 'smooth', block: 'center' })).catch(() => {});
          await randomDelay(500, 800);

          // Click checkbox
          await page.click(step12Selector);
          this.logger.debug({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox clicked — waiting for page to settle');

          // ┌─ TRACE: Page state immediately after checkbox click ─────
          // NOTE: Page may be navigating, so wrap in try-catch
          let pageTraceAfterCheckboxClick = { note: 'trace-skipped-due-to-navigation' };
          try {
            // Wait a moment for the click event to settle
            await randomDelay(300, 500);

            pageTraceAfterCheckboxClick = await page.evaluate(() => {
              const checkboxElem = document.querySelector('div.col-9 label');
              const checkboxInput = document.querySelector('div.col-9 input');
              const agreeButton = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Agree'));

              return {
                url: window.location.href,
                checkboxExists: !!checkboxElem,
                checkboxChecked: checkboxInput?.checked || false,
                checkboxClasses: checkboxElem?.className || 'not-found',
                agreeButtonFound: !!agreeButton,
                agreeButtonDisabled: agreeButton?.disabled || false,
                agreeButtonVisible: agreeButton?.offsetParent !== null,
                pageTitle: document.title,
                bodyText: document.body.innerText?.slice(0, 200) || ''
              };
            }).catch(e => ({ traceError: 'page-evaluation-failed', message: e.message }));
          } catch (traceErr) {
            this.logger.warn({ step: 12, error: traceErr.message }, '⚠️ [Step 12] Could not evaluate page trace (page may be navigating)');
          }

          this.logger.debug({
            step: 12,
            traceAfterCheckboxClick: pageTraceAfterCheckboxClick
          }, '📋 [Step 12] TRACE: Page state after checkbox click');

          // Wait for page to settle after checkbox click (page may have dynamic updates)
          await randomDelay(1500, 2500);

          this.logger.debug({ step: 12, selector: step12Selector }, '✅ [Step 12] Dangerous-goods checkbox clicked successfully — page settled');
        } else {
          this.logger.warn({ step: 12, selector: step12Selector }, '⚠️ [Step 12] Dangerous-goods checkbox NOT found — may not be required on this flow');
        }
      } catch (err) {
        this.logger.warn({ step: 12, error: err.message }, '⚠️ [Step 12] Error clicking dangerous-goods checkbox (non-fatal, continuing)');
      }
    } else {
      this.logger.debug({ url: currentUrlStep12 }, '_handleCheckInFlow: [Step 12] Not on dangerous-goods.html — skipping checkbox (normal flow)');
    }

    // ┌─ STEP 13: PAGE 2b → PAGE 3 FINAL — Click "Agree and Continue" ────────
    // │ Page: add-on-seat-selection-checkin.html#seat → Boarding Pass page
    // │ What: Finalize check-in, confirm seat, and generate boarding pass
    // │
    // │ Selectors (in priority order):
    // │   1. ::-p-aria(Agree and Continue) (ARIA label based)
    // │   2. div > div.container button (container-based button)
    // │   3. ::-p-text(Agree and Continue) (text-based)
    // │
    // │ Human behavior (final interaction):
    // │   1. Scroll DOWN to find "Agree and Continue" button
    // │   2. Scroll BACK UP to center button
    // │   3. Move mouse around button area (random offsets)
    // │   4. Hover over button
    // │   5. Click button
    // │   6. Wait for navigation (final page load, 15s timeout)
    // │   7. Wait for boarding pass page to render (4-6s delay)
    // │   8. Check for error popups
    // │
    // │ After clicking:
    // │   - Server processes seat selection and generates boarding pass
    // │   - Page navigates to boarding pass display page
    // │   - Boarding pass PDF becomes available for download
    // │   - downloadBoardingPass() method handles PDF download
    // │
    // │ SUCCESS: Boarding pass ready for download
    // │ FAILURE: Error thrown and caught by checkIn() for Zoho tagging
    // └────────────────────────────────────────────────────────────────────
    this.logger.debug('_handleCheckInFlow: [Step 13] clicking Agree and Continue button with human behavior');
    this.logger.debug({ url: page.url() }, 'TRACE [Step 13]: Current page before Agree and Continue search');

    // ┌─ STEP 13: CLICK "AGREE AND CONTINUE" (FINAL CONFIRMATION) ──────────
    // │ Purpose: Final confirmation to generate and retrieve boarding pass
    // │ Page: add-on-seat-selection-checkin.html#seat → Boarding pass page
    // │
    // │ Selectors tried (in priority order):
    // │   1. ::-p-aria(Agree and Continue) - ARIA label based
    // │   2. div > div.container button - Container-based button
    // │   3. ::-p-text(Agree and Continue) - Text-based button
    // │
    // │ Logging:
    // │   - Which selector being tried
    // │   - Button found → Log selector and boundingBox
    // │   - Scroll down to find button
    // │   - Scroll back to center
    // │   - Mouse movements (3 movements, larger offsets for final click)
    // │   - Hover action
    // │   - Click sent → Log timestamp and page state BEFORE click
    // │   - Navigation completed → Log new URL and page type
    // │   - Wait for boarding pass page to load
    // │   - Error popup detection
    // │
    // │ Success: Boarding pass page loaded and ready for download
    // │ Failure: Error during final confirmation triggers retry
    // └────────────────────────────────────────────────────────────────────
    // AGGRESSIVE RETRY: Only try 2 most reliable selectors, fail fast to trigger retry
    const step13Selectors = ['::-p-aria(Agree and Continue)', 'div > div.container button'];
    let step13Done = false;

    // Wait for DOM to be stable after Step 12's checkbox click
    await randomDelay(600, 1000);

    for (let i = 0; i < step13Selectors.length; i++) {
      const sel = step13Selectors[i];
      this.logger.debug({ step: 13, selector: sel, index: i + 1, total: step13Selectors.length }, '🔍 [Step 13] Scanning for "Agree and Continue" button');
      const elem = await page.$(sel).catch(() => null);

      if (elem) {
        const box = await elem.boundingBox().catch(() => null);
        this.logger.debug({
          step: 13,
          selector: sel,
          found: true,
          boundingBox: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null
        }, '✅ [Step 13] "Agree and Continue" button FOUND — preparing FINAL click with human behavior');

        try {
          // HUMAN BEHAVIOR: Step 1 - Scroll DOWN to find button
          this.logger.debug({ step: 13, action: 'scroll-down' }, '👆 [Step 13] Scrolling DOWN to find "Agree and Continue" button');
          await page.evaluate(() => {
            window.scrollBy(0, window.innerHeight / 2);
          });
          await randomDelay(1000, 1500); // Reduced from 1500-2500ms

          // HUMAN BEHAVIOR: Step 2 - Scroll BACK to center the button at exact position
          this.logger.debug({ step: 13, action: 'scroll-center' }, '👆 [Step 13] Scrolling BACK to center button at exact position');
          await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          }, sel).catch(() => null);
          await randomDelay(1200, 1800); // Reduced from 2000-3500ms

          // HUMAN BEHAVIOR: Step 3 - Perform action at exact position
          this.logger.debug({ step: 13, action: 'mouse-movement' }, '🖱️ [Step 13] Performing mouse movements around button (FINAL)');

          // Mouse movements around the button (3 movements for final action)
          const boxCoords = await elem.boundingBox().catch(() => null);
          if (boxCoords) {
            for (let m = 0; m < 3; m++) {
              const offsetX = (Math.random() - 0.5) * 100;
              const offsetY = (Math.random() - 0.5) * 50;
              const moveX = Math.round(boxCoords.x + boxCoords.width / 2 + offsetX);
              const moveY = Math.round(boxCoords.y + boxCoords.height / 2 + offsetY);
              this.logger.debug({ step: 13, move: m + 1, x: moveX, y: moveY }, '🖱️ [Step 13] Mouse move to coords');
              await page.mouse.move(moveX, moveY);
              await randomDelay(700, 1200);
            }
            await randomDelay(1000, 1500);
          }

          // Hover over button (with detached frame protection)
          this.logger.debug({ step: 13, action: 'hover' }, '🖱️ [Step 13] Hovering over "Agree and Continue" button');
          try {
            await page.hover(sel);
          } catch (hoverErr) {
            if (hoverErr.message.includes('detached')) {
              this.logger.warn({ step: 13, error: hoverErr.message }, '⚠️ [Step 13] Detached frame during hover (page may have navigated) — skipping hover, proceeding to click');
            } else {
              this.logger.debug({ step: 13, error: hoverErr.message }, '[Step 13] Hover failed (non-critical)');
            }
          }
          await randomDelay(500, 1000);

          // Click the button - FINAL CLICK
          this.logger.debug({
            step: 13,
            action: 'click-final',
            selector: sel,
            url_before: page.url(),
            page_state: 'seat-confirmation-page'
          }, '🔘 [Step 13] CLICKING "Agree and Continue" BUTTON — FINAL CONFIRMATION NOW');

          const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);

          try {
            await page.click(sel);
          } catch (clickErr) {
            // If detached frame during click, try again (page may have just navigated)
            if (clickErr.message.includes('detached')) {
              this.logger.warn({ step: 13, error: clickErr.message }, '⚠️ [Step 13] Detached frame during click — element became stale, retrying...');
              await randomDelay(1000, 1500);
              const elemRetry = await page.$(sel).catch(() => null);
              if (elemRetry) {
                await page.click(sel);
              } else {
                throw clickErr; // Element not found on retry, fail
              }
            } else {
              throw clickErr;
            }
          }

          this.logger.debug({ step: 13, action: 'click-sent' }, '✓ [Step 13] Final click event sent, waiting for boarding pass page navigation');

          await navPromise;
          let urlAfter = page.url();

          // ┌─ [OTHER LOGIC #1] COMPREHENSIVE TRACE LOGS AFTER CLICK ──────────────
          // │ PURPOSE: Logging/debugging only - captures page state after click
          // │ CAN BE COMMENTED OUT: Yes, this is for tracing/debugging
          // │ WHAT: Captures URL, popups, errors, page content
          // └────────────────────────────────────────────────────────────────
          const pageTraceAfterClick = await page.evaluate(() => {
            const popups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"]'))
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                text: el.innerText?.slice(0, 100) || '',
                visible: el.offsetParent !== null
              }));

            const errors = Array.from(document.querySelectorAll('[class*="error"], [class*="warn"], [role="alert"], [class*="toast"]'))
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                text: el.innerText?.slice(0, 100) || ''
              }));

            return {
              url: window.location.href,
              title: document.title,
              bodyText: document.body.innerText?.slice(0, 500) || '',
              activeElementText: document.activeElement?.innerText?.slice(0, 100) || '',
              popups,
              errors,
              hasIframe: !!document.querySelector('iframe'),
              hasError: document.body.innerText.toLowerCase().includes('error')
            };
          }).catch(e => ({ error: e.message }));

          this.logger.debug({
            step: 13,
            action: 'post-click-trace',
            url_after: urlAfter,
            pageTrace: pageTraceAfterClick
          }, '📋 [Step 13] TRACE: Page state immediately after "Agree and Continue" click');

          this.logger.debug({
            step: 13,
            action: 'navigation-complete',
            url_after: urlAfter,
            page_state: 'boarding-pass-page'
          }, '✓ [Step 13] Navigation to boarding pass page completed');

          // FALLBACK: If still on dangerous-goods.html, try direct navigation to print.html
          if (urlAfter.includes('dangerous-goods.html')) {
            this.logger.warn({ step: 13, url: urlAfter }, '⚠️ [Step 13] Still on dangerous-goods.html after "Agree and Continue" click — attempting direct navigation to print.html');
            try {
              await page.goto('https://www.goindigo.in/checkin/print.html', {
                waitUntil: 'networkidle2',
                timeout: 30000,
              }).catch(e => this.logger.warn({ err: e.message }, 'Step 13 fallback navigation warning'));
              await randomDelay(1000, 1500);
              urlAfter = page.url();
              this.logger.debug({ url: urlAfter }, '✓ [Step 13] Direct navigation to print.html completed');
            } catch (fallbackErr) {
              this.logger.warn({ error: fallbackErr.message }, '⚠️ [Step 13] Fallback navigation failed (will proceed anyway)');
            }
          }

          // ✅ ESSENTIAL: Wait for page to fully load (2-3 seconds)
          this.logger.debug({ step: 13, action: 'wait-for-boarding-pass' }, '⏱️ [Step 13] Waiting for boarding pass page to fully load and render PDF');
          await randomDelay(2000, 3000);

          // ┌─ ✅ ESSENTIAL: CHECK FOR SUCCESS MESSAGE POPUP ──────────────────────
          // │ PURPOSE: Detect if "successfully checked-in" popup appeared
          // │ ESSENTIAL: Yes - confirms check-in completion
          // │ NEXT: If found → log it, then wait for it to dismiss
          // └────────────────────────────────────────────────────────────────
          const popupCheckTrace = await page.evaluate(() => {
            const allPopups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"], [class*="error"]'))
              .filter(el => el.offsetParent !== null) // Only visible elements
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                text: el.innerText?.slice(0, 150) || '',
                id: el.id || 'no-id'
              }));

            // Specifically look for the success message
            const successMessages = Array.from(document.querySelectorAll('*'))
              .filter(el => {
                const text = el.innerText || el.textContent || '';
                return text.includes('successfully checked-in') ||
                       text.includes('Successfully checked-in') ||
                       text.includes('check-in successful') ||
                       text.includes('Booking Confirmed');
              })
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                id: el.id || 'no-id',
                text: el.innerText?.slice(0, 200) || '',
                visible: el.offsetParent !== null,
                rect: el.getBoundingClientRect ? {
                  x: Math.round(el.getBoundingClientRect().x),
                  y: Math.round(el.getBoundingClientRect().y),
                  width: Math.round(el.getBoundingClientRect().width),
                  height: Math.round(el.getBoundingClientRect().height)
                } : null
              }));

            return {
              hasVisiblePopups: allPopups.length > 0,
              popupCount: allPopups.length,
              popups: allPopups,
              successMessageFound: successMessages.length > 0,
              successMessages: successMessages,
              pageText: document.body.innerText?.slice(0, 300) || '',
              documentReady: document.readyState,
              bodyInnerText: document.body.innerText?.slice(0, 500) || ''
            };
          }).catch(e => ({ error: e.message }));

          this.logger.debug({
            step: 13,
            popupCheckResult: popupCheckTrace
          }, '🔍 [Step 13] TRACE: Popup check immediately after navigation complete');

          // ┌─ ✅ ESSENTIAL: HANDLE BOTH CASES (SUCCESS POPUP OR NOT) ──────────────────
          // │ BOTH CASES → DOWNLOAD IMMEDIATELY
          // │ Case 1: Success popup FOUND → Download
          // │ Case 2: Success popup NOT found → Still try to download (boarding pass may be available)
          // └────────────────────────────────────────────────────────────────

          if (popupCheckTrace.successMessageFound && popupCheckTrace.successMessages.length > 0) {
            this.logger.debug({
              step: 13,
              action: 'success-message-detected',
              successMessages: popupCheckTrace.successMessages,
              timestamp: new Date().toISOString()
            }, '🎉 [Step 13] SUCCESS MESSAGE DETECTED: "You\'re successfully checked-in!" popup appeared');
          } else {
            this.logger.warn({
              step: 13,
              action: 'success-message-not-found',
              allPopups: popupCheckTrace.popups,
              pageTitle: pageTraceAfterClick?.title || 'unknown'
            }, '⚠️ [Step 13] Success message popup NOT detected (but check-in may still be successful) — WILL STILL TRY TO DOWNLOAD');
          }

          // ┌─ CONDITIONAL DOWNLOAD LOGIC ──────────────────────────────────────
          // │ Single Passenger (1): Download immediately on print.html
          // │ Multi-Passenger (2+): Don't download here, go back to booking page
          // │                       Let orchestrator loop handle downloads
          // └────────────────────────────────────────────────────────────────
          const totalPassengers = passengersArray?.length || 1;

          // ✅ BOTH SINGLE & MULTI-PASSENGER: Navigate back to view.html for downloads
          this.logger.debug({
            step: 13,
            totalPassengers,
            action: 'navigate-back-to-view'
          }, `📍 [Step 13] SUCCESS POPUP HANDLED — Navigating back to booking page (${totalPassengers} passenger${totalPassengers > 1 ? 's' : ''})`);

          try {
            // Navigate back to booking page (view.html) - fresh start, forget about last journey
            await page.goto('https://www.goindigo.in/checkin/view.html', {
              waitUntil: 'networkidle2',
              timeout: 30000
            }).catch(err => this.logger.warn({ err: err.message }, 'Navigation to view.html warning'));

            await randomDelay(2000, 3000);

            this.logger.debug({
              step: 13,
              url: page.url(),
              totalPassengers
            }, `✅ [Step 13] Navigated back to booking page. Orchestrator will handle downloads for ${totalPassengers} passenger${totalPassengers > 1 ? 's' : ''}`);

            // Return - let orchestrator handle all downloads
            return;
          } catch (navErr) {
            this.logger.error({ step: 13, error: navErr.message }, '❌ [Step 13] Navigation back to booking page failed');
            throw navErr;
          }
          // └────────────────────────────────────────────────────────────────

          // ┌─ [OTHER LOGIC #2] ERROR POPUP HANDLING (COMMENTED OUT) ──────────────
          // │ PURPOSE: Handle any error popups that might appear
          // │ STATUS: COMMENTED OUT - not needed if download already completed
          // │ TO ENABLE: Uncomment lines below to re-enable error popup handling
          // └────────────────────────────────────────────────────────────────
          /*
          this.logger.debug({ step: 13, action: 'check-popup-parallel' }, '🚨 [Step 13] Parallel error capture active');
          await randomDelay(2000, 3000);
          */

          // ┌─ [OTHER LOGIC #3] FINAL SUCCESS MESSAGE CHECK (COMMENTED OUT) ────────
          // │ PURPOSE: Double-check if success message still visible after wait
          // │ STATUS: COMMENTED OUT - redundant check, download already done
          // │ TO ENABLE: Uncomment lines below if you want second validation
          // └────────────────────────────────────────────────────────────────
          /*
          const finalPopupTrace = await page.evaluate(() => {
            const successElements = Array.from(document.querySelectorAll('*'))
              .filter(el => {
                const text = el.innerText || el.textContent || '';
                return text.includes('successfully checked-in') ||
                       text.includes('Successfully checked-in') ||
                       text.includes('check-in successful') ||
                       text.includes('Booking Confirmed');
              })
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                id: el.id || 'no-id',
                text: el.innerText?.slice(0, 200) || '',
                visible: el.offsetParent !== null
              }));

            const allVisiblePopups = Array.from(document.querySelectorAll('[class*="popup"], [class*="modal"], [class*="toast"], [class*="dialog"], [role="dialog"], [role="alert"]'))
              .filter(el => el.offsetParent !== null)
              .map(el => ({
                tag: el.tagName,
                classes: el.className,
                text: el.innerText?.slice(0, 100) || ''
              }));

            return {
              successMessageStillVisible: successElements.length > 0,
              successElements,
              otherVisiblePopups: allVisiblePopups,
              pageReadyForDownload: document.readyState === 'complete' || document.readyState === 'interactive',
              url: window.location.href,
              documentReady: document.readyState
            };
          }).catch(e => ({ error: e.message }));

          this.logger.debug({
            step: 13,
            action: 'final-popup-state',
            finalPopupTrace
          }, '📋 [Step 13] FINAL TRACE: Success message state after popup timeout');
          */

          // ┌─ [OTHER LOGIC #4] FINAL LOGGING (COMMENTED OUT) ─────────────────────
          // │ PURPOSE: Log final state of success popup
          // │ STATUS: COMMENTED OUT - no longer needed since download already done
          // │ TO ENABLE: Uncomment lines below for verbose logging
          // └────────────────────────────────────────────────────────────────
          /*
          if (finalPopupTrace.successMessageStillVisible) {
            this.logger.debug({
              step: 13,
              status: 'SUCCESS_MESSAGE_VISIBLE',
              elements: finalPopupTrace.successElements
            }, '✅ [Step 13] Success message still visible');
          } else {
            this.logger.debug({
              step: 13,
              status: 'SUCCESS_MESSAGE_DISAPPEARED',
              note: 'Popup auto-dismissed or hidden by CSS'
            }, '✅ [Step 13] Success message popup dismissed');
          }
          */

          this.logger.debug({
            step: 13,
            status: 'SUCCESS',
            selector: sel,
            url: urlAfter,
            attempt: retryDepth + 1,
            successMessageHandled: !!finalPopupTrace.successMessageStillVisible
          }, '✅ [Step 13] "Agree and Continue" clicked successfully — BOARDING PASS READY FOR DOWNLOAD');
          step13Done = true;
          break;

        } catch (clickErr) {
          this.logger.error({
            step: 13,
            action: 'click-failed',
            selector: sel,
            error: clickErr.message
          }, '❌ [Step 13] Click failed on this selector — trying next');
        }
      } else {
        this.logger.debug({ step: 13, selector: sel, index: i + 1 }, '❌ [Step 13] Selector not found, trying next');
      }
    }

    if (!step13Done) {
      // ┌─ SAME-PAGE RETRY #1: Popup might be blocking button, wait and retry ──
      this.logger.warn({ step: 13, attempt: 'same-page-retry-1' }, '⚠️ [Step 13] Button not found on first attempt — popup may be blocking, waiting and retrying...');
      await randomDelay(2000, 3000);

      for (let retryAttempt = 0; retryAttempt < 1; retryAttempt++) {
        this.logger.debug({ step: 13, retryAttempt: retryAttempt + 1 }, '🔄 [Step 13] Same-page retry: scanning for "Agree and Continue" button');

        for (let i = 0; i < step13Selectors.length; i++) {
          const sel = step13Selectors[i];
          const elem = await page.$(sel).catch(() => null);

          if (elem) {
            this.logger.debug({ step: 13, selector: sel, retryAttempt: retryAttempt + 1 }, '✅ [Step 13] "Agree and Continue" button FOUND on retry — clicking now');

            try {
              const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
              await page.click(sel);
              await navPromise;
              await randomDelay(1000, 2000);

              this.logger.debug({ step: 13, retryAttempt: retryAttempt + 1, selector: sel }, '✅ [Step 13] Button clicked successfully on retry — navigation complete');
              step13Done = true;
              break;
            } catch (clickErr) {
              this.logger.warn({ step: 13, error: clickErr.message, retryAttempt: retryAttempt + 1 }, '⚠️ [Step 13] Click failed on retry attempt');
            }
          }
        }

        if (step13Done) break;
      }

      // If still not done after same-page retry, throw error for higher-level retry
      if (!step13Done) {
        const pageContent = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
        this.logger.error({
          step: 13,
          status: 'FAILED',
          attempted_selectors: step13Selectors.length,
          url: page.url(),
          attempt: retryDepth + 1,
          pageSnippet: pageContent
        }, '❌ [Step 13] FAILURE TRACE: "Agree and Continue" button NOT FOUND/CLICKABLE after same-page retry');
        this.logger.error({ step: 13, selectors_tried: step13Selectors, mode: 'same-page-retry-exhausted' }, '🔍 [Step 13] TRACE: Same-page retry exhausted — TRIGGERING HIGHER-LEVEL RETRY');
        throw new Error('checkin_error_failed_automation_agree_continue_button_not_found: [Step 13] "Agree and Continue" button not found after same-page retry — TRIGGERING BROWSER RESTART RETRY');
      }
    }

    this.logger.debug('_handleCheckInFlow: all steps completed successfully');
  } catch (flowErr) {
    // ┌─ ERROR HANDLING: Classify error and decide on retry ────────────────
    // │ Error types:
    // │   1. Required field not found → Retryable (network/timing issue)
    // │   2. Error popup detected → Non-retryable (form error, close browser)
    // │   3. Navigation timeout → Retryable (timing issue)
    // │   4. Other errors → Log and retry
    // └─────────────────────────────────────────────────────────────────────

    const errMsg = flowErr?.message || '';
    const isFieldNotFound = /not found|field.*missing|selector.*failed/i.test(errMsg);
    const isErrorPopup = /error popup|error.*detected|something went wrong/i.test(errMsg);
    const isNavigationTimeout = /timeout|navigation|wait.*failed/i.test(errMsg);

    this.logger.error({
      attempt: retryDepth + 1,
      maxAttempts: MAX_FLOW_RETRIES,
      err: errMsg,
      errorType: isErrorPopup ? 'error-popup' : isFieldNotFound ? 'field-not-found' : isNavigationTimeout ? 'timeout' : 'other',
      url: page.url()
    }, `_handleCheckInFlow: error during flow (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);

    // ┌─ CASE: Error popup detected → Dismiss popup and RETRY ────────────
    // │ User action: Popup detected during form filling (server-side error)
    // │ Action: Dismiss popup, wait, then retry entire flow from beginning
    // │ Retry: Go back to Check-in button and try again
    // └──────────────────────────────────────────────────────────────────
    if (isErrorPopup) {
      this.logger.warn({ popup: errMsg }, `_handleCheckInFlow: ERROR POPUP detected — attempting to dismiss (attempt ${retryDepth + 1}/${MAX_FLOW_RETRIES})`);

      // Try to dismiss any error popups
      try {
        // ERROR POPUP HANDLING: Parallel error capture handles all popups
        // No manual dismissal needed — capture is automatic
        this.logger.debug('_handleCheckInFlow: parallel error capture active — popups handled automatically');
      } catch (dismissErr) {
        this.logger.warn({ err: dismissErr.message }, '_handleCheckInFlow: error during flow (parallel capture should have handled popups)');
      }

      // Wait before retry
      await randomDelay(1500, 2500);

      // Retry the entire flow
      if (retryDepth < MAX_FLOW_RETRIES - 1) {
        this.logger.warn({
          attempt: retryDepth + 2,
          maxAttempts: MAX_FLOW_RETRIES,
          reason: 'error popup detected during flow',
          mobile,
          email,
          url: page.url()
        }, `RETRY MECHANISM #3a: Error Popup During Flow (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to form and retry with same parameters`);

        // ┌─ NAVIGATE BACK TO BASE URL ───────────────────────────────────────
        // │ When error popup detected, must reset to clean form state
        // │ Navigate to base URL → Re-enter PNR/email → Retry check-in flow
        // └────────────────────────────────────────────────────────────────────
        try {
          await page.goto('https://www.goindigo.in/web-check-in.html', {
            waitUntil: 'networkidle2', timeout: 60000,
          });
        } catch (e) {
          this.logger.error({
            err: e.message,
            reason: 'error popup retry — navigation to base form failed'
          }, '_handleCheckInFlow: RETRY #3a navigation failed');
          throw e;
        }

        // Strip URL parameters added by IndiGo's SPA
        const urlAfterPopupRetry = page.url();
        if (urlAfterPopupRetry.includes('?')) {
          const urlObj = new URL(urlAfterPopupRetry);
          await page.goto(urlObj.origin + urlObj.pathname, {
            waitUntil: 'networkidle2', timeout: 25000
          }).catch(() => {});
          await randomDelay(1000, 2000);
        }

        // Re-enter booking with stored PNR/lastName
        await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

        // Retry check-in flow with original mobile/email and passenger 2 data
        return this._handleCheckInFlow(page, mobile, email, retryDepth + 1, passengersArray);
      }
      // If retries exhausted, throw error with proper tag
    }

    // ┌─ CASE: Skip seat popup → DO NOT RETRY ────────────────────────────
    // │ User action: Skip seat popup found (user hasn't selected a seat)
    // │ System action: System will allocate a seat automatically
    // │ Retry: NO - This is expected behavior, not an error
    // └──────────────────────────────────────────────────────────────────
    if (/skip.seat/i.test(errMsg)) {
      this.logger.warn('_handleCheckInFlow: Skip seat popup error detected — NOT retrying, passing to orchestrator');
      throw flowErr;
    }

    // ═════════════════════════════════════════════════════════════════════════
    // FALLBACK CASE: Before retrying, check if page is in a closed/bad state
    // ═════════════════════════════════════════════════════════════════════════
    // If journey is closed/expired → Don't retry, close immediately
    // ═════════════════════════════════════════════════════════════════════════

    const fallbackCheckState = await page.evaluate(() => {
      const bodyText = document.body?.innerText || '';
      const expansionIcons = document.querySelectorAll('i.icon-accordion-left-24, [class*="accordion"]');
      const allButtons = Array.from(document.querySelectorAll('button'));
      const checkInButton = allButtons.find(b => /check-?in/i.test(b.textContent));
      const viewBoardingPassButton = allButtons.find(b => /boarding\s+pass|view\s+boarding/i.test(b.textContent));

      return {
        // TEXT-BASED: "Web Check-in : Closed" visible on page
        textSaysClosed: /Web Check-in.*Closed|Check-in.*Closed|Check-in.*already|Boarding pass.*generated/i.test(bodyText),

        // CLASS-BASED: Button disabled or checkinClosed class
        hasExpansionIcons: expansionIcons.length > 0,
        checkInButtonDisabled: checkInButton ? checkInButton.hasAttribute('disabled') : false,
        viewBoardingPassButtonDisabled: viewBoardingPassButton ? viewBoardingPassButton.hasAttribute('disabled') : false,
        checkinClosedClass: !!document.querySelector('[class*="checkinClosed"]')
      };
    }).catch(() => ({
      textSaysClosed: false,
      hasExpansionIcons: true,
      checkInButtonDisabled: false,
      viewBoardingPassButtonDisabled: false,
      checkinClosedClass: false
    }));

    // Detect if journey is closed/expired
    const textIndicatesClosed = fallbackCheckState.textSaysClosed;
    const buttonsDisabled = fallbackCheckState.checkInButtonDisabled || fallbackCheckState.viewBoardingPassButtonDisabled;
    const noExpansionIcons = !fallbackCheckState.hasExpansionIcons;
    const classSaysClosed = fallbackCheckState.checkinClosedClass;

    // If ANY indicator shows journey is closed → Close immediately (NO RETRY)
    if (textIndicatesClosed || classSaysClosed || (noExpansionIcons && buttonsDisabled)) {
      this.logger.error({
        reason: 'page_state_indicates_closed_journey',
        textSaysClosed: textIndicatesClosed,
        buttonsDisabled,
        noExpansionIcons,
        classSaysClosed,
        attemptedRetry: retryDepth + 1,
        maxAttempts: MAX_FLOW_RETRIES
      }, '❌ FALLBACK CASE: Journey appears closed/expired — closing immediately WITHOUT retry');

      let fallbackMessage = 'web_checkin_closed: Web check-in is closed or expired — cannot proceed';
      if (textIndicatesClosed) {
        fallbackMessage = 'web_checkin_closed: Page shows "Web Check-in : Closed" — journey is not available';
      }

      throw new AlreadyCheckedInError(fallbackMessage);
    }

    // ┌─ RETRY LOGIC: If retries remaining → Go back to form and retry ────
    // │ Reset page state → Navigate back to check-in button
    // │ Retry entire flow with same mobile/email
    // └──────────────────────────────────────────────────────────────────
    if (retryDepth < MAX_FLOW_RETRIES - 1) {
      this.logger.warn({
        attempt: retryDepth + 1,
        nextRetry: retryDepth + 2,
        maxAttempts: MAX_FLOW_RETRIES,
        mobile: !!mobile,
        email: !!email,
        reason: isFieldNotFound ? 'required field not found' : isNavigationTimeout ? 'navigation timeout' : 'form error',
        errorDetails: errMsg.slice(0, 200)
      }, `RETRY MECHANISM #3b: Check-in Flow Field Not Found (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to form and retry with same params`);

      // Wait before retry - keep it short (2 seconds) for faster failure recovery
      await randomDelay(1500, 2000);

      // ┌─ NAVIGATE BACK TO BASE URL and strip IndiGo's parameters ──────────
      // │ When retrying _handleCheckInFlow internally, must go to clean base URL
      // │ Otherwise page stays on parameterized URL which loads ads section
      // └──────────────────────────────────────────────────────────────────────
      this.logger.debug({
        retryDepth: retryDepth + 1,
        maxAttempts: MAX_FLOW_RETRIES,
        mobileParameter: !!mobile,
        emailParameter: !!email,
        currentUrl: page.url(),
        action: 'navigating to clean base URL'
      }, `_handleCheckInFlow: RETRY STEP 1 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — navigate to clean base URL`);

      await page.goto('https://www.goindigo.in/web-check-in.html', {
        waitUntil: 'networkidle2', timeout: 60000,
      }).catch(e => {
        this.logger.error({
          err: e.message,
          retryDepth: retryDepth + 1,
          url: 'https://www.goindigo.in/web-check-in.html'
        }, '_handleCheckInFlow retry: navigation to base URL failed');
        throw e;
      });

      // Strip URL parameters added by IndiGo's SPA
      const handleRetryUrl = page.url();
      if (handleRetryUrl.includes('?')) {
        const urlObj = new URL(handleRetryUrl);
        this.logger.warn({
          parameters: Array.from(urlObj.searchParams.keys()).join(', ')
        }, '_handleCheckInFlow retry: IndiGo added parameters — stripping them');

        await page.evaluate(() => {
          window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
        });

        await randomDelay(1000, 2000);
        this.logger.debug({ cleanUrl: page.url() }, '_handleCheckInFlow retry: parameters stripped');
      }

      // Call findBooking() to re-enter the booking
      this.logger.debug({
        step: 'RETRY STEP 2',
        pnr: this._lastPnr,
        lastNameStored: !!this._lastLastName,
        action: 'Re-entering booking details'
      }, `_handleCheckInFlow: RETRY STEP 2 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — calling findBooking`);
      await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });

      // Retry the entire flow from scratch with original parameters
      this.logger.debug({
        step: 'RETRY STEP 3',
        retryDepth: retryDepth + 1,
        mobileStored: !!mobile,
        emailStored: !!email,
        action: 'Retrying complete flow'
      }, `_handleCheckInFlow: RETRY STEP 3 (attempt ${retryDepth + 2}/${MAX_FLOW_RETRIES}) — retrying complete flow with original mobile/email and all passengers data`);
      return this._handleCheckInFlow(page, mobile, email, retryDepth + 1, passengersArray);
    }

    // ┌─ MAX RETRIES EXHAUSTED: All 3 attempts failed ─────────────────────
    // │ Action: Throw error with check_in_failed_automation tag for Zoho
    // │ Error message format: "check_in_failed_automation: [reason after 3 retries]"
    // └──────────────────────────────────────────────────────────────────
    const pageSnapshot = await page.evaluate(() => ({
      url: window.location.href,
      title: document.title,
      pageText: document.body.innerText.slice(0, 200)
    })).catch(() => ({ url: page.url(), title: 'unknown', pageText: '' }));

    this.logger.error({
      totalAttempts: MAX_FLOW_RETRIES,
      finalError: errMsg,
      url: page.url(),
      pageSnapshot: pageSnapshot,
      errorType: isErrorPopup ? 'error-popup' : isFieldNotFound ? 'field-not-found' : isNavigationTimeout ? 'timeout' : 'other'
    }, '❌ FAILURE TRACE: _handleCheckInFlow MAX RETRIES EXHAUSTED after 3 attempts');
    this.logger.error({
      mobile: !!mobile,
      email: !!email,
      passengersCount: passengersArray?.length || 0
    }, '📊 [Trace] Parameters provided during failed flow');

    throw new Error(`check_in_failed_automation: Check-in flow failed after ${MAX_FLOW_RETRIES} attempts — ${errMsg}`);
  }
}

// ─── MAIN CHECK-IN ORCHESTRATOR ───────────────────────────────────────
// PURPOSE: Orchestrate the entire check-in process with proper state handling.
//
// PARAMETERS:
//   is_onward_journey: true (default) → Process going journey segment (no click)
//                      false → Click return journey segment FIRST
//   mobile, email: Optional contact details for check-in flow (when seats not allocated)
//   passenger: Optional passenger number for passenger selection
//
// MAIN CASES HANDLED:
//   ✓ CASE 1: Web check-in is CLOSED
//   ✓ CASE 2: Check-in already DONE (boarding pass generated)
//   ✓ CASE 3: View Boarding Pass button found → Click & download
//   ✓ CASE 4: Check-in button found → Proceed with mobile/email form OR error
//   ✓ CASE 5: No button found → Retry via form re-entry (max 2 retries)
//   ✓ CASE 6: Return journey errors → Close immediately (is_onward_journey=false)
//
// ERROR HANDLING:
//   - AlreadyCheckedInError: Check-in closed/already done → Close browser
//   - seat_not_allocated: Check-in button found, no mobile/email → Zoho tag
//   - Missing fields: foundBooking URL variations handled via retry
//   - Check-in flow errors: Mobile/email form errors → Proper Zoho tagging

module.exports = _handleCheckInFlow;
