const { randomDelay } = require('../../../core/human-behavior');
const AlreadyCheckedInError = require('../errors');

async function checkIn({ seatPreference, is_onward_journey = true, passenger, passengersArray, mobile, email } = {}) {
  const page = this.page;

  // ┌─ DEBUG: Log journey parameter received in checkIn ─────────────────────
  this.logger.debug({ is_onward_journey, hasPassenger: !!passenger, passengersCount: passengersArray?.length || 0 }, '[checkIn method] RECEIVED journey parameter: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

  // Validate page exists
  if (!page) {
    const err = new Error('checkIn: page not initialized');
    this.logger.error(err.message);
    throw err;
  }

  // ┌─────────────────────────────────────────────────────────────────────────
  // │ EXTRACT & VALIDATE PASSENGER DATA FROM ARRAY                           │
  // │                                                                          │
  // │ passengersArray is provided from SQS processor with ALL passengers    │
  // │ Format: [{ name, mobile, email }, { name, mobile, email }, ...]     │
  // │                                                                          │
  // │ Purpose:                                                                │
  // │ 1. When Check-in button found: Pass to _handleCheckInFlow for loop    │
  // │ 2. Extract passenger 1 data as fallback for single-passenger cases    │
  // │ 3. Maintain backward compatibility with direct mobile/email params    │
  // │                                                                          │
  // │ Data flow:                                                              │
  // │ SQS → {name, mobile, email} array                                    │
  // │     → checkIn() stores as actualPassengersArray                       │
  // │     → _handleCheckInFlow() loops through for multi-passenger          │
  // │     → Name matching logic uses 3 fallback strategies                  │
  // └─────────────────────────────────────────────────────────────────────────
  let actualPassengersArray = passengersArray || [];
  let passenger1Mobile = mobile;
  let passenger1Email = email;

  if (actualPassengersArray && actualPassengersArray.length > 0) {
    // Use first element from array for passenger 1 (as fallback)
    passenger1Mobile = actualPassengersArray[0]?.mobile || mobile;
    passenger1Email = actualPassengersArray[0]?.email || email;
  }

  // Store original parameters for unified retry mechanism (only on first call, not on retries)
  if (!this._checkinRetryDepth || this._checkinRetryDepth === 0) {
    this._originalParams.checkIn = {
      seatPreference,
      is_onward_journey,
      passenger,
      passengersArray: actualPassengersArray  // Store full array for retry
    };
    this.logger.debug({
      seatPreference,
      is_onward_journey,
      journey: is_onward_journey ? 'going' : 'return',
      hasPassenger: !!passenger,
      passengerCount: actualPassengersArray?.length || 0,
      storedAt: 'checkIn entry point'
    }, '💾 Stored original checkIn parameters for retry chain');
  }

  // Use extracted passenger 1 data for form filling
  mobile = passenger1Mobile;
  email = passenger1Email;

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

  // ── JOURNEY SELECTION: Respect the command parameters ────────────────────────
  // If is_onward_journey=false → Process return journey (tab clicked above)
  // If is_onward_journey=true (default) → Process going journey (no click needed)

  if (!is_onward_journey) {
    // Return journey - segment already selected above
    this.logger.debug('checkIn: is_onward_journey=false — processing return journey');
  } else {
    this.logger.debug('checkIn: is_onward_journey=true — processing going journey');
  }

  // Smart wait: Check if booking content already visible, else wait
  const bookingContentReady = await page.evaluate(() => {
    const content = Array.from(document.querySelectorAll('*')).some(el => {
      const text = (el.innerText || '').toLowerCase();
      return text.includes('boarding') || text.includes('flight') || text.includes('check');
    });
    return content;
  }).catch(() => false);

  if (!bookingContentReady) {
    this.logger.debug('checkIn: waiting for SPA to render booking details');
    await randomDelay(1500, 2500); // Reduced from 2000-3500ms
  } else {
    this.logger.debug('checkIn: booking content already visible, minimal wait');
    await randomDelay(500, 800);
  }

  // Scroll down to reveal booking details — use wheel events, not window.scrollBy
  this.logger.debug('checkIn: performing human-like scroll and mouse warmup');
  await page.mouse.wheel({ deltaY: 350 });
  await randomDelay(700, 1200); // Reduced from 900-1500ms
  await page.mouse.wheel({ deltaY: -120 });
  await randomDelay(400, 800); // Reduced from 600-1100ms

  // Mouse warmup: use real viewport dimensions (page.viewport() returns null in real-browser)
  try {
    const { w, h } = await this._realViewport();
    for (let i = 0; i < 7; i++) {
      const x = Math.floor(w * 0.2 + Math.random() * w * 0.6);
      const y = Math.floor(h * 0.15 + Math.random() * h * 0.35);
      await page.mouse.move(x, y, { steps: 14 + Math.floor(Math.random() * 20) });
      await randomDelay(250, 650);
    }
  } catch (_) { }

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

  // ┌─ DIAGNOSTIC & HARD FAILURE: Verify SPA rendering state ─────────────────
  const currentCheckInUrl = page.url();
  const isViewPage = currentCheckInUrl && currentCheckInUrl.includes('/checkin/view.html');

  if (isViewPage) {
    try {
      // Wait up to 30s for journey cards or passenger cards to appear
      const cookies = await page.cookies();
      const hasAuthCookie = cookies.some(c => c.name.toLowerCase().includes('auth') || c.name.toLowerCase().includes('session'));
      const hasToken = cookies.some(c => c.name.toLowerCase().includes('token'));

      // Wait up to 30s for journey cards or passenger cards to appear
      let spaState = { passengerCardsFound: 0, journeyCardsFound: 0, seatSelectionFound: 0, title: '' };
      const maxWaitTime = 30000;
      const pollInterval = 1000;
      let waited = 0;

      while (waited < maxWaitTime) {
        spaState = await page.evaluate(() => {
          return {
            title: document.title,
            passengerCardsFound: document.querySelectorAll('[class*="passenger"], [class*="traveler"], .wc-passenger-selection__item').length,
            journeyCardsFound: document.querySelectorAll('[class*="flight-card"], [class*="segment"], [class*="journey"]').length,
            seatSelectionFound: document.querySelectorAll('[class*="seat"]').length
          };
        });

        if (spaState.journeyCardsFound > 0 || spaState.passengerCardsFound > 0) {
          break;
        }

        await new Promise(resolve => setTimeout(resolve, pollInterval));
        waited += pollInterval;
      }

      this.logger.debug({
        url: currentCheckInUrl,
        title: spaState.title,
        passengerCardsFound: spaState.passengerCardsFound,
        journeyCardsFound: spaState.journeyCardsFound,
        seatSelectionFound: spaState.seatSelectionFound,
        waitedMs: waited,
        cookieSummary: { count: cookies.length, hasAuthCookie, hasToken }
      }, 'DIAGNOSTIC: SPA CHECK-IN STATE AND COOKIES');

      // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
      this.logger.debug('VISUAL DEBUG: CHECKIN_PAGE_LOADED');
      await page.screenshot({ path: `visual_debug_2_checkin_page_loaded.png` }).catch(() => { });
      await page.screenshot({ path: `checkin-before-passenger-scan.png` }).catch(() => { });
      // └────────────────────────────────────────────────────────────────────────
    } catch (e) {
      if (e.message.includes('CHECKIN_PAGE_INCOMPLETE_GETJOURNEYS_FAILED')) {
        throw e; // rethrow hard failures
      }
    }
  }
  // └───────────────────────────────────────────────────────────────────────

  // ── SEGMENT TAB SELECTION: Click the correct segment based on journey parameters ──
  // If is_onward_journey=true → Process going journey (default, no click needed)
  // If is_onward_journey=false → Click return journey tab
  // In retry/loop iterations, keep clicking the SAME segment tab
  this.logger.debug({ is_onward_journey }, '[SEGMENT-CHECK] About to check segment selection logic: is_onward_journey=' + (is_onward_journey ? 'going' : 'return'));

  if (!is_onward_journey) {
    this.logger.debug('checkIn: SEGMENT SELECTION — Processing return journey, clicking return tab');
    await randomDelay(1000, 1500);
    const clickedReturn = await this._clickReturnJourney(page);
    if (clickedReturn) {
      this.logger.debug('checkIn: ✅ Return journey tab clicked successfully');
      await randomDelay(1200, 1800);
    } else {
      this.logger.warn('checkIn: ⚠️ Return journey tab not found — may be one-way flight or tab unavailable');
    }
  } else {
    this.logger.debug('checkIn: SEGMENT SELECTION — Processing going journey (using default segment, no click needed)');
  }

  // ── STEP 0.5: VALIDATE page has required elements BEFORE clicking anything ──
  // │ Purpose: Check if page has elements we need (segment state, buttons, passenger)
  // │ If found ANY → Page is working fine, proceed
  // │ If found NONE → Retry immediately WITHOUT clicking anything
  // └──────────────────────────────────────────────────────────────────────────

  if (isViewPage) {
    this.logger.debug({ url: currentCheckInUrl }, '📄 STEP 0.5: On view.html page — checking for required elements');

    // Check: Can we find STEP 1, 1.5, 2 elements?
    const requiredElementsFound = await page.evaluate(() => {
      // STEP 1: Check if segment state elements exist
      const hasSegmentElements = !!(
        document.querySelector('[class*="segment"]') ||
        document.querySelector('[class*="flight-card"]') ||
        document.querySelector('[class*="booking"]') ||
        document.querySelector('[class*="checkin"]')
      );

      // STEP 1.5: Check if passenger selection exists
      const hasPassengerSelection = !!(
        document.querySelector('div.wc-passenger-selection') ||
        document.querySelector('[class*="passenger"]') ||
        document.querySelector('[class*="traveler"]')
      );

      // STEP 2: Check if View Boarding Pass or Check-in button exists
      const hasRequiredButtons = !!(
        Array.from(document.querySelectorAll('button, a, [role="button"]'))
          .some(el => {
            const text = el.innerText || el.textContent || '';
            return text.includes('View Boarding Pass') ||
              text.includes('Check In') ||
              text.includes('Check-in') ||
              text.includes('Check in');
          })
      );

      return {
        hasSegmentElements,
        hasPassengerSelection,
        hasRequiredButtons,
        anyFound: hasSegmentElements || hasPassengerSelection || hasRequiredButtons
      };
    }).catch(() => ({ hasSegmentElements: false, hasPassengerSelection: false, hasRequiredButtons: false, anyFound: false }));

    this.logger.debug({ requiredElementsFound }, '📄 STEP 0.5: Element validation result');

    // If NO required elements found → Retry immediately WITHOUT clicking
    if (!requiredElementsFound.anyFound) {
      this.logger.error({
        url: currentCheckInUrl,
        foundSegmentElements: requiredElementsFound.hasSegmentElements,
        foundPassengerSelection: requiredElementsFound.hasPassengerSelection,
        foundRequiredButtons: requiredElementsFound.hasRequiredButtons
      }, '❌ STEP 0.5: No required elements found (segment, passenger, buttons) — retrying immediately');

      // Retry: Navigate back to form WITHOUT clicking anything
      this._checkinRetryCount = (this._checkinRetryCount || 0) + 1;
      if (this._lastPnr && this._checkinRetryCount <= 2) {
        this.logger.warn({ attempt: this._checkinRetryCount, maxAttempts: 3 }, 'checkIn: No required elements — retrying from web-check-in form');

        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2', timeout: 60000,
        }).catch(e => this.logger.warn({ err: e.message }, 'checkIn: retry navigation failed'));

        // Strip URL parameters
        const retryUrl = page.url();
        if (retryUrl.includes('?')) {
          const urlObj = new URL(retryUrl);
          await page.goto(urlObj.origin + urlObj.pathname, { waitUntil: 'networkidle2', timeout: 25000 }).catch(() => { });
          await randomDelay(1500, 2500);
        }

        await this.humanWarmup();
        this.logger.debug({ pnr: this._lastPnr, attempt: this._checkinRetryCount }, 'checkIn: re-entering booking details');

        try {
          await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
        } catch (e) {
          this.logger.error({ err: e.message }, 'checkIn retry: findBooking failed');
          throw e;
        }

        // 🔴 CRITICAL: Pass full passengersArray on retry to preserve all passenger data (2, 3, 4+)
        return this.checkIn({ seatPreference, is_onward_journey, passenger, mobile, email, passengersArray: actualPassengersArray });
      }

      throw new Error('checkin_error_failed_automation: view.html page missing required elements after retry attempts');
    }

    this.logger.debug({ requiredElementsFound }, '✅ STEP 0.5: Required elements found — proceeding');
  }

  // ── STEP 1: Detect segment check-in state ────────────────────────────────
  let state = await this._detectSegmentState(page, 'checkIn-active-segment');

  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ STEP 1.5: PASSENGER SELECTION PRIORITY                                 │
  // │                                                                          │
  // │ Logic Order:                                                           │
  // │ 1. If passenger PROVIDED → Try to find & click passenger              │
  // │    - If FOUND → Early return (download boarding pass)                 │
  // │    - If NOT FOUND → Check state conditions (ELSE PATH)                │
  // │                                                                          │
  // │ 2. If passenger NOT PROVIDED → Skip to View Boarding Pass button      │
  // │    (No state checks before attempting View Boarding Pass)             │
  // └─────────────────────────────────────────────────────────────────────────┘

  // ── STEP 1.5a: Try passenger selection if passenger provided ──
  if (passenger) {
    this.logger.debug({ passenger }, 'checkIn: passenger parameter provided — selecting passenger (click and download only)');
    try {
      // ┌─ STEP 1.5a-FIXED: Click the CORRECT passenger expansion button ──────────────
      // │ Find all passenger divs and click the one containing the specified passenger
      // │ This replaces the hardcoded 'div.wc-passenger-selection i' which always clicks first
      // └──────────────────────────────────────────────────────────────────────────────
      let expanded = false;

      // ┌─ FIND AND CLICK CORRECT PASSENGER'S EXPANSION ICON ────────────────────────
      // │ HTML Structure:
      // │ <div class="wc-passenger-selection">           ← Main container (1 per page)
      // │   <div class="wc-passenger-selection__item">   ← Each passenger (multiple)
      // │     <h5>MR NAME HERE</h5>                       ← Passenger name
      // │     <i class="icon..."></i>                    ← Expansion icon to click
      // │   </div>
      // │ </div>
      // └────────────────────────────────────────────────────────────────────────
      const passengerData = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('div.wc-passenger-selection__item'));
        return items.map((item, idx) => ({
          index: idx,
          name: item.querySelector('h5')?.textContent?.trim() || '',
          hasIcon: !!item.querySelector('i'),
          fullText: item.innerText?.slice(0, 100) || ''
        }));
      }).catch(() => []);

      this.logger.debug({
        passenger,
        foundPassengers: passengerData.length,
        passengers: passengerData
      }, 'checkIn: SCAN — All passengers on page');

      const clickedCorrectPassenger = await page.evaluate((passengerName) => {
        const items = Array.from(document.querySelectorAll('div.wc-passenger-selection__item'));

        if (items.length === 0) {
          console.log('❌ NO PASSENGER ITEMS FOUND');
          return { success: false, reason: 'no_items_found', itemsCount: 0 };
        }

        // Find the item containing the specified passenger
        for (let i = 0; i < items.length; i++) {
          const h5 = items[i].querySelector('h5');
          const h5Text = h5?.textContent?.trim().toUpperCase() || '';
          const passengerNormalized = passengerName.toUpperCase().trim();

          console.log(`[${i}] Checking: "${h5Text}" vs "${passengerNormalized}"`);

          // Check if this item's h5 matches the passenger name
          if (h5Text === passengerNormalized || h5Text.includes(passengerNormalized)) {
            console.log(`✅ MATCH FOUND at index ${i}: "${h5Text}"`);

            // Find the expansion icon (i element) within THIS specific item
            const expansionIcon = items[i].querySelector('i');
            if (expansionIcon) {
              console.log(`⬇️ CLICKING expansion icon for passenger at index ${i}`);
              expansionIcon.click();
              return { success: true, reason: 'clicked', passengerIndex: i, passengerName: h5Text };
            } else {
              console.log(`❌ NO ICON FOUND in item ${i}`);
              return { success: false, reason: 'no_icon', passengerIndex: i };
            }
          }
        }

        console.log(`❌ PASSENGER NOT FOUND: "${passengerName}"`);
        return { success: false, reason: 'passenger_not_found', searchedFor: passengerName, itemsCount: items.length };
      }, passenger).catch((err) => {
        console.error('page.evaluate error:', err.message);
        return { success: false, reason: 'page_evaluate_error', error: err.message };
      });

      this.logger.debug({ clickedCorrectPassenger }, 'checkIn: RESULT — Passenger click attempt');

      if (clickedCorrectPassenger?.success) {
        expanded = true;
        this.logger.debug({
          passenger,
          action: 'passenger-expansion-click',
          status: 'CLICK_SENT'
        }, '👆 checkIn: PASSENGER EXPANSION CLICKED - waiting for page load');

        // Wait for navigation after expansion click
        const navPromise = page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 10000 }).catch(() => null);
        await navPromise;

        // Verify page fully loaded
        const pageLoaded = await page.evaluate(() => {
          return document.readyState === 'complete';
        }).catch(() => false);

        await randomDelay(1500, 2500);

        this.logger.debug({
          passenger,
          clickedCorrectPassenger,
          status: 'EXPANSION_CLICKED',
          pageLoaded,
          url: page.url()
        }, '✅ checkIn: PASSENGER EXPANSION CLICKED SUCCESSFULLY - page loaded');
        this._selectedPassenger = passenger;

        // ┌─ EXTRACT FULL PASSENGER DETAILS FROM EXPANSION ─────────────────
        try {
          const fullPassengerDetails = await page.evaluate(() => {
            const bodyText = document.body.innerText || '';
            const lines = bodyText.split('\n');

            let passengerId = null;
            let passengerInfo = {
              name: '',
              seat: '',
              ffn: '',
              tier: '',
              class: '',
              fullDetails: ''
            };

            for (let i = 0; i < lines.length; i++) {
              const line = lines[i].trim();
              if (line.match(/^(mr|ms|mrs|dr|prof|sir|madam|captain)?\s+[a-zA-Z\s]+$/i) && line.length > 3 && line.length < 50) {
                passengerInfo.name = line;
                passengerId = i;
              }
            }

            if (passengerId !== null) {
              const details = [];
              for (let i = passengerId; i < Math.min(passengerId + 10, lines.length); i++) {
                const line = lines[i].trim();
                if (line.length > 0) {
                  details.push(line);
                  if (line.match(/^seat/i)) passengerInfo.seat = line;
                  if (line.match(/^ffn/i) || line.match(/\d{9}/)) passengerInfo.ffn = line;
                  if (line.match(/^tier/i)) passengerInfo.tier = line;
                  if (line.match(/^class/i)) passengerInfo.class = line;
                }
              }
              passengerInfo.fullDetails = details.slice(0, 5).join(' | ');
            }

            return passengerInfo;
          }).catch(() => null);

          if (fullPassengerDetails && fullPassengerDetails.name) {
            this.logger.debug({ fullPassengerDetails }, '👤 checkIn: Extracted full passenger details from expansion');

            // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
            this.logger.debug('VISUAL DEBUG: PASSENGER_SELECTED');
            await page.screenshot({ path: `visual_debug_3_passenger_selected.png` }).catch(() => { });
            // └────────────────────────────────────────────────────────────────────────

            this._currentPassengerName = fullPassengerDetails.name;
            this._currentPassengerDetails = fullPassengerDetails;
          }
        } catch (detailsErr) {
          this.logger.debug({ error: detailsErr.message }, 'checkIn: Could not extract full passenger details');
        }

        // RE-DETECT STATE after passenger selection
        this.logger.debug('checkIn: re-detecting state after passenger selection');
        state = await this._detectSegmentState(page, 'checkIn-after-passenger-selection');
        this.logger.debug({ state }, 'checkIn: state re-detected after passenger selection');

        this.logger.debug({ passenger: this._selectedPassenger }, '✅ checkIn: PASSENGER FOUND — navigating to boarding pass page');

        // Navigate to print.html to access the boarding pass
        try {
          this.logger.debug({ action: 'navigate-to-print', targetUrl: 'https://www.goindigo.in/checkin/print.html' }, '🔗 checkIn: Navigating to print.html...');

          await page.goto('https://www.goindigo.in/checkin/print.html', {
            waitUntil: 'networkidle2',
            timeout: 30000
          });

          // Verify page fully loaded
          const printPageLoaded = await page.evaluate(() => {
            return {
              readyState: document.readyState,
              hasContent: document.body.innerText.length > 100
            };
          }).catch(() => ({ readyState: 'unknown', hasContent: false }));

          await randomDelay(1500, 2500);

          this.logger.debug({
            url: page.url(),
            pageLoaded: printPageLoaded.readyState === 'complete',
            hasContent: printPageLoaded.hasContent
          }, '✅ checkIn: Successfully navigated to print.html - page fully loaded');

          // ┌─ VISUAL DEBUG MILESTONE ───────────────────────────────────────────────
          this.logger.debug('VISUAL DEBUG: BOARDING_PASS_PAGE_OPENED');
          await page.screenshot({ path: `visual_debug_4_boarding_pass_page_opened.png` }).catch(() => { });
          // └────────────────────────────────────────────────────────────────────────
        } catch (navErr) {
          this.logger.error({ err: navErr.message, action: 'print-navigation' }, '❌ checkIn: Navigation to print.html failed');
          throw navErr;
        }

        this.logger.debug({ totalPassengers: passengersArray?.length || 1 }, 'checkIn: ✅ PASSENGER FOUND & NAVIGATED TO BOARDING PASS — returning for orchestrator to download');
        // Return early - let orchestrator call downloadBoardingPass when on print.html
        return;
      }

      if (!expanded) {
        this.logger.warn({
          passenger,
          clickedCorrectPassenger,
          status: 'NOT_FOUND'
        }, '⚠️ checkIn: PASSENGER EXPANSION NOT FOUND — unable to click passenger expansion icon');
      } else {
        this.logger.debug({
          passenger,
          clickedCorrectPassenger,
          status: 'FOUND_AND_CLICKED'
        }, '✅ checkIn: PASSENGER EXPANSION CLICKED — proceeding with passenger details extraction');
      }
    } catch (e) {
      this.logger.warn({ err: e.message, passenger, status: 'ERROR' }, 'checkIn: ⚠️ PASSENGER BUTTON STATUS — passenger selection error (non-fatal)');
    }
  } else {
    this.logger.debug({ status: 'NOT_PROVIDED' }, 'checkIn: PASSENGER BUTTON STATUS — no passenger parameter provided, skipping passenger selection');
  }

  await page.screenshot({ path: `checkin-after-passenger-scan.png` }).catch(() => { });

  // ┌─────────────────────────────────────────────────────────────────────────┐
  // │ PATH 1: PASSENGER PROVIDED BUT NOT FOUND — STATE-BASED ERROR HANDLING    │
  // │                                                                          │
  // │ When passenger button is NOT found:                                    │
  // │ 1. Check if web check-in is CLOSED                                    │
  // │    → Return: web_checkin_closed (Zoho tag)                            │
  // │                                                                          │
  // │ 2. Check if check-in ALREADY DONE                                    │
  // │    → Return: already_checked_in (Zoho tag)                           │
  // │                                                                          │
  // │ 3. Check if NO BUTTONS FOUND (unable to proceed)                      │
  // │    → Return: unable_to_proceed_checkin (Zoho tag)                    │
  // │                                                                          │
  // │ 4. If all checks PASS → Continue to View Boarding Pass flow          │
  // └─────────────────────────────────────────────────────────────────────────┘

  // ── Only apply this logic if PASSENGER WAS PROVIDED BUT NOT FOUND ──
  const passengerProvidedButNotFound = passenger && !this._selectedPassenger;

  if (passengerProvidedButNotFound) {
    // PATH 1: Check state to determine exact reason for passenger button not found

    // ┌─────────────────────────────────────────────────────────────────────────
    // │ PASSENGER NOT FOUND — Check state to understand why
    // │ Only throw error when NO buttons are clickable at all
    // └─────────────────────────────────────────────────────────────────────────

    // Check if buttons are available
    const hasAnyButton = state.hasCheckInButton || state.hasViewBoardingPass;

    if (!hasAnyButton) {
      // NO BUTTONS FOUND — Check for expansion icons and disabled buttons to determine reason

      // FALLBACK CHECK 1: Check for expansion icons
      // FALLBACK CHECK 2: Check if buttons are disabled
      const pageState = await page.evaluate(() => {
        const expansionIcons = document.querySelectorAll('i.icon-accordion-left-24, [class*="accordion"]');
        const allButtons = Array.from(document.querySelectorAll('button'));
        const checkInButton = allButtons.find(b => /check-?in/i.test(b.textContent));
        const viewBoardingPassButton = allButtons.find(b => /boarding\s+pass|view\s+boarding/i.test(b.textContent));

        return {
          hasExpansionIcons: expansionIcons.length > 0,
          checkInButtonExists: !!checkInButton,
          checkInButtonDisabled: checkInButton ? checkInButton.hasAttribute('disabled') : false,
          viewBoardingPassButtonExists: !!viewBoardingPassButton,
          viewBoardingPassButtonDisabled: viewBoardingPassButton ? viewBoardingPassButton.hasAttribute('disabled') : false
        };
      }).catch(() => ({
        hasExpansionIcons: false,
        checkInButtonExists: false,
        checkInButtonDisabled: false,
        viewBoardingPassButtonExists: false,
        viewBoardingPassButtonDisabled: false
      }));

      this.logger.error({
        passenger,
        status: 'NOT_FOUND',
        reason: 'no_clickable_buttons',
        is_onward_journey,
        pageState,
        state: {
          isClosed: state.isClosed,
          isAlreadyDone: state.isAlreadyDone,
          hasCheckInButton: state.hasCheckInButton,
          hasViewBoardingPass: state.hasViewBoardingPass
        }
      }, 'checkIn: ❌ PATH 1 — PASSENGER NOT FOUND — No clickable buttons found');

      // Determine proper error reason based on findings
      let errorReason = 'unable_to_proceed_checkin';
      let errorMessage = 'unable to proceed: Passenger button not found — no clickable buttons available';

      // ── FALLBACK: NO EXPANSION ICONS ──
      if (!pageState.hasExpansionIcons) {
        errorReason = 'web_checkin_closed';
        errorMessage = 'web_checkin_closed: No passenger expansion icons — journey is closed/expired';
      }
      // ── FALLBACK: BUTTON DISABLED ──
      else if ((pageState.checkInButtonDisabled) || (pageState.viewBoardingPassButtonDisabled)) {
        errorReason = 'web_checkin_closed';
        errorMessage = 'web_checkin_closed: Button exists but is disabled — journey is closed/expired';
      }
      // ── STATE-BASED REASON ──
      else if (state.isClosed && !state.isAlreadyDone) {
        // Check-in window is closed and no check-in done yet
        errorReason = 'web_checkin_closed';
        errorMessage = 'web_checkin_closed: Check-in window is closed — cannot proceed';
      } else if (state.isAlreadyDone) {
        // Check-in already done but no View Boarding Pass button
        errorReason = 'already_checked_in';
        errorMessage = 'already_checked_in: Check-in completed but View Boarding Pass button not found';
      }

      throw new AlreadyCheckedInError(errorMessage);
    }

    // At least one button is available — can continue
    this.logger.debug({
      passenger,
      status: 'BUTTONS_AVAILABLE',
      hasCheckInButton: state.hasCheckInButton,
      hasViewBoardingPass: state.hasViewBoardingPass
    }, 'checkIn: ✅ PATH 1 — Buttons available, can proceed to click');

    // PATH 1: State checks passed, can continue to View Boarding Pass
    this.logger.debug({
      passenger,
      status: 'NOT_FOUND',
      reason: 'state_checks_passed',
      hasCheckInButton: state.hasCheckInButton,
      hasViewBoardingPass: state.hasViewBoardingPass
    }, 'checkIn: ⚠️ PATH 1 — PASSENGER NOT FOUND — but state checks passed, continuing to View Boarding Pass');
  }

  // ── PATH 2: PASSENGER NOT PROVIDED — Continue with existing logic ──
  else if (!passenger) {
    // Existing logic: Check if web check-in is closed (applies to no-passenger case)
    if (state.isClosed) {
      this.logger.warn({
        is_onward_journey,
        passengerSelectionAttempted: false,
        reason: 'Web check-in window is closed — no passenger provided'
      }, 'checkIn: PATH 2 — Web check-in is CLOSED — closing browser (no automatic segment switching)');
      throw new AlreadyCheckedInError('web_checkin_closed: No passenger provided — web check-in window is closed');
    }
  }

  if (!state.isClosed && !state.isAlreadyDone && !state.hasViewBoardingPass && !state.hasCheckInButton) {
    const snap = await this._capturePageSnapshot(page);
    this.logger.error({
      snap,
      attemptedPassengerSelection: !!passenger,
      buttons: { hasCheckInButton: state.hasCheckInButton, hasViewBoardingPass: state.hasViewBoardingPass, hasSegmentElements: state.hasSegmentElements }
    }, 'checkIn: ❌ UNABLE TO PROCEED — No clickable buttons found after attempts');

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
    this.logger.debug('checkIn: all-false, no known error — waiting 5s and re-detecting state');
    await randomDelay(4500, 6000);
    const reState = await this._detectSegmentState(page, 'checkIn-re-detect');
    if (reState.isClosed || reState.isAlreadyDone || reState.hasViewBoardingPass) {
      state = reState;
      this.logger.debug({ state }, 'checkIn: state resolved after wait');
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // STEP 2: CASE 1 — "Web Check-in : Closed" on current segment
  // ────────────────────────────────────────────────────────────────────────
  // Scenario: Check-in window not open (too early or too late for this flight)
  //
  // Actions:
  //   - ALWAYS close immediately (no automatic segment switching)
  //   - Segment switching ONLY via explicit command (--is_onward_journey=false)
  //
  // Result: Always throw AlreadyCheckedInError to signal expected end-of-flow
  // ────────────────────────────────────────────────────────────────────────
  // ────────────────────────────────────────────────────────────────────────
  // CRITICAL CHECK: NO BUTTONS FOUND (unable to click passenger/check-in/view boarding pass)
  // This means automation cannot proceed — DON'T RETRY, close immediately
  // ────────────────────────────────────────────────────────────────────────
  if (!state.hasCheckInButton && !state.hasViewBoardingPass && !state.isAlreadyDone && !state.isClosed) {
    this.logger.error({
      passenger: !!passenger,
      attemptedPassengerSelection: !!passenger,
      state: { isClosed: state.isClosed, isAlreadyDone: state.isAlreadyDone, hasCheckInButton: state.hasCheckInButton, hasViewBoardingPass: state.hasViewBoardingPass }
    }, 'checkIn: ❌ UNABLE TO PROCEED — No clickable buttons found (passenger, check-in, or view boarding pass). Automation cannot proceed — closing immediately WITHOUT RETRY.');
    throw new Error('unable_to_proceed_checkin: Unable to select passenger or find check-in/boarding pass buttons — automation cannot proceed');
  }

  // ────────────────────────────────────────────────────────────────────────
  // STEP 3: CASE 2 — "Check-in already done" (boarding pass generated)
  // ────────────────────────────────────────────────────────────────────────
  // Scenario: Passenger already checked in previously, boarding pass exists
  //
  // Subcases:
  //   a) Has View Boarding Pass button → Click & download
  //   b) No View Boarding Pass button → Close (already done, nothing to download)
  //   c) No automatic segment switching — only via explicit command
  //
  // Result: Either successful download OR AlreadyCheckedInError
  // ────────────────────────────────────────────────────────────────────────
  if (state.isAlreadyDone) {
    this.logger.debug('checkIn: check-in already completed — boarding pass already generated');

    // SUBCASE 2a: Already done + has View Boarding Pass → Try to download
    if (state.hasViewBoardingPass) {
      this.logger.debug('checkIn: View Boarding Pass button visible — clicking to download');
      const clicked = await this._clickViewBoardingPass(page);
      if (clicked === 'boarding_pass') return;
      // Unexpected: Found Check-in button instead of View Boarding Pass
      if (clicked === 'check_in_found') throw new Error('seat_not_allocated: Check-in button found instead of View Boarding Pass');
    }

    // SUBCASE 2b: Already done + no View Boarding Pass → Try navigating directly to print.html
    this.logger.debug('checkIn: View Boarding Pass button not visible — attempting direct navigation to print.html');
    try {
      await page.goto('https://www.goindigo.in/checkin/print.html', { waitUntil: 'networkidle2', timeout: 25000 });
      await randomDelay(1500, 2500);
      this.logger.debug('checkIn: navigated to print.html directly — check-in already done, proceeding to return for downloadBoardingPass');
      return;
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn: direct navigation to print.html failed');
      throw new AlreadyCheckedInError('check-in already done but View Boarding Pass button not found and print.html navigation failed');
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // STEP 4: NORMAL FLOW — Look for View Boarding Pass / Check-in button
  // ────────────────────────────────────────────────────────────────────────
  // Scenario: Check-in window open, not yet checked in, need to find action button
  //
  // Possible outcomes from _clickViewBoardingPass():
  //   'boarding_pass' → CASE 3: View Boarding Pass found & clicked → Download
  //   'check_in_found' → CASE 4: Check-in button found (not clicked) → Mobile/email flow
  //   false → CASE 5: No button found → Retry or error
  //
  // Special handling: Passenger selection case (button already clicked on previous attempt)
  // ────────────────────────────────────────────────────────────────────────

  // ── STEP 4: Try to click View Boarding Pass button ──
  // (Only reached if passenger NOT provided or passenger NOT found)
  this.logger.debug('checkIn: looking for View Boarding Pass / Check-in button on current segment');
  const clicked = await this._clickViewBoardingPass(page);

  // ────────────────────────────────────────────────────────────────────────
  // CASE 3: View Boarding Pass button found & clicked
  // ────────────────────────────────────────────────────────────────────────
  // Next step: downloadBoardingPass() will handle PDF download
  if (clicked === 'boarding_pass') return;

  // ┌─────────────────────────────────────────────────────────────────────────
  // │ CASE 4: CHECK-IN BUTTON FOUND — MULTI-PASSENGER SUPPORT                │
  // │                                                                          │
  // │ Scenario: Seat not allocated, need check-in form with passenger details│
  // │                                                                          │
  // │ NEW: MULTI-PASSENGER FLOW                                              │
  // │ ─────────────────────────────────────────────────────────────────────  │
  // │ When Check-in button found:                                            │
  // │ 1. actualPassengersArray contains ALL passengers (from SQS)           │
  // │ 2. Call _handleCheckInFlow with entire array                         │
  // │ 3. _handleCheckInFlow loops through each passenger:                  │
  // │    - Passenger 1: Match from form, fill mobile/email                 │
  // │    - Passenger 2+: Match from form, fill mobile/email               │
  // │    - Each passenger completes check-in (form submission)             │
  // │    - Boarding pass auto-generated for each                           │
  // │ 4. All boarding passes generated in ONE automation run               │
  // │ 5. Return (no download here, PHASE 2 handles individual downloads)   │
  // │                                                                          │
  // │ Requirement: BOTH mobile AND email REQUIRED for form filling         │
  // │   a) mobile & email → Proceed with multi-passenger form flow         │
  // │   b) mobile OR email missing → CLOSE (cannot fill form)              │
  // │                                                                          │
  // │ Name Matching (3 strategies):                                         │
  // │ 1. Full name word matching (handles titles, variations)              │
  // │ 2. Exact last_name match (handles last name only)                   │
  // │ 3. First + Last name both present (handles reordered names)         │
  // │                                                                          │
  // │ Outcome: All passengers processed in single automation               │
  // └─────────────────────────────────────────────────────────────────────────
  if (clicked === 'check_in_found') {
    // VALIDATION: Both mobile AND email are REQUIRED for check-in form flow
    const hasMobile = !!mobile;
    const hasEmail = !!email;

    if (!hasMobile || !hasEmail) {
      const missing = [];
      let errorTag = 'seat_not_allocated';

      if (!hasMobile && !hasEmail) {
        missing.push('mobile');
        missing.push('email');
        errorTag = 'missing_mobile_email_field';
      } else if (!hasMobile) {
        missing.push('mobile');
        errorTag = 'missing_mobile_field';
      } else if (!hasEmail) {
        missing.push('email');
        errorTag = 'missing_email_field';
      }

      const reason = `${errorTag}: Check-in button found but required parameter(s) missing: ${missing.join(', ')}`;
      this.logger.error({
        hasMobile,
        hasEmail,
        missing,
        errorTag
      }, `checkIn: Check-in button found but cannot proceed — ${missing.join(' and ')} not provided`);
      throw new Error(reason);
    }

    this.logger.debug({ mobile, email, totalPassengers: actualPassengersArray.length }, 'checkIn: Check-in button found — proceeding with multi-passenger form flow');

    // ┌─ FALLBACK CHECK: Before form filling, check if journey is closed/expired ──
    // │ Condition: NO expansion icons AND button is disabled                     │
    // └─────────────────────────────────────────────────────────────────────────
    const preFormFallbackState = await page.evaluate(() => {
      // Check for expansion icons
      const expansionIcons = document.querySelectorAll('i.icon-accordion-left-24, [class*="accordion"]');
      const hasExpansionIcons = expansionIcons.length > 0;

      // Check if any button is disabled
      const allButtons = Array.from(document.querySelectorAll('button, a[role="button"]'));
      const anyButtonDisabled = allButtons.some(b => b.hasAttribute('disabled'));
      const checkinClosedClass = !!document.querySelector('[class*="checkinClosed"]');

      return {
        hasExpansionIcons,
        anyButtonDisabled,
        checkinClosedClass,
        totalButtons: allButtons.length,
        disabledButtons: allButtons.filter(b => b.hasAttribute('disabled')).map(b => b.textContent.trim()).slice(0, 3)
      };
    }).catch(() => ({
      hasExpansionIcons: true,  // Default safe: proceed with form
      anyButtonDisabled: false,
      checkinClosedClass: false,
      totalButtons: 0,
      disabledButtons: []
    }));

    this.logger.debug({
      preFormFallbackState,
      is_onward_journey
    }, 'checkIn: FALLBACK CHECK — before form filling');

    // Close if button is disabled AND checkinClosed banner exists (journey is closed/expired)
    // If no checkinClosed banner exists, it's likely already checked in but getjourneys failed
    if (preFormFallbackState.anyButtonDisabled) {
      if (!preFormFallbackState.checkinClosedClass) {
        this.logger.warn({
          reason: 'button_disabled_but_no_closed_banner',
          ...preFormFallbackState,
          is_onward_journey
        }, '⚠️ checkIn: Button is disabled but NO checkinClosed banner. getjourneys likely failed. Assuming already checked in and proceeding to print.html');
        try {
          await page.goto('https://www.goindigo.in/checkin/print.html', { waitUntil: 'networkidle2', timeout: 25000 });
          await randomDelay(1500, 2500);
          return;
        } catch (e) {
          this.logger.warn({ err: e.message }, 'checkIn: direct navigation to print.html failed after fallback');
          throw new Error('check-in already done but print.html navigation failed');
        }
      }

      this.logger.error({
        reason: 'button_disabled_journey_closed',
        ...preFormFallbackState,
        is_onward_journey
      }, '❌ checkIn: CLOSE BROWSER (NO RETRY) — Button is DISABLED — journey is closed/expired');
      throw new AlreadyCheckedInError('web_checkin_closed: Button is disabled — journey is closed or expired');
    }


    try {
      // ┌─ MULTI-PASSENGER FORM FLOW ──────────────────────────────────────
      // │ Pass actualPassengersArray (contains ALL passengers)            │
      // │ _handleCheckInFlow will loop through each passenger             │
      // │ Each gets their own form with mobile/email filled              │
      // │ Name matching with 3 fallback strategies ensures accuracy       │
      // └──────────────────────────────────────────────────────────────────
      await this._handleCheckInFlow(page, mobile, email, 0, actualPassengersArray);
      return;
    } catch (checkInErr) {
      // Error during check-in flow
      // Log context for Zoho tagging and re-throw
      this.logger.error({
        err: checkInErr.message,
        stage: 'check-in-flow'
      }, 'checkIn: error during check-in flow');
      throw checkInErr;
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // CASE 5a: Return journey + View Boarding Pass button NOT found
  // ────────────────────────────────────────────────────────────────────────
  // Cannot process return journey if button not found → Close immediately
  if (!is_onward_journey) {
    const reason = 'is_onward_journey=false but View Boarding Pass button not found on return journey';
    this.logger.error({ reason }, 'checkIn: return journey mode — closing browser');
    throw new AlreadyCheckedInError(reason);
  }

  // ────────────────────────────────────────────────────────────────────────
  // CASE 5b: Going journey + View Boarding Pass button NOT found
  // ────────────────────────────────────────────────────────────────────────
  // Scenario: Button not found on first attempt (page still loading, or error state)
  //
  // Recovery: Retry by going back to check-in form and re-entering PNR/email
  //           Max 2 retries (total 3 attempts): initial + retry 1 + retry 2
  //           After 3 total attempts fail → Return error for Zoho tagging
  //
  // Why no automatic segment switching: Different segments have independent
  //                                      check-in states and button availability
  // ────────────────────────────────────────────────────────────────────────
  this.logger.error('checkIn: View Boarding Pass button not found on current segment (no automatic segment switching)');

  // ┌─ FALLBACK CHECK: Before retrying, check if journey is closed/expired ──────────
  // │ If NO expansion icons OR buttons are DISABLED → Don't retry, just close
  // └────────────────────────────────────────────────────────────────────────────────
  const fallbackPageState = await page.evaluate(() => {
    const expansionIcons = document.querySelectorAll('i.icon-accordion-left-24, [class*="accordion"]');
    const allButtons = Array.from(document.querySelectorAll('button'));
    const checkInButton = allButtons.find(b => /check-?in/i.test(b.textContent));
    const viewBoardingPassButton = allButtons.find(b => /boarding\s+pass|view\s+boarding/i.test(b.textContent));

    return {
      hasExpansionIcons: expansionIcons.length > 0,
      checkInButtonDisabled: checkInButton ? checkInButton.hasAttribute('disabled') : false,
      viewBoardingPassButtonDisabled: viewBoardingPassButton ? viewBoardingPassButton.hasAttribute('disabled') : false,
      checkinClosedVisible: !!document.querySelector('[class*="checkinClosed"]')
    };
  }).catch(() => ({
    hasExpansionIcons: false,
    checkInButtonDisabled: false,
    viewBoardingPassButtonDisabled: false,
    checkinClosedVisible: false
  }));

  this.logger.debug({
    fallbackPageState,
    state: { isClosed: state.isClosed, isAlreadyDone: state.isAlreadyDone }
  }, 'checkIn: FALLBACK STATE CHECK — checking for closed/expired journey indicators');

  // ── CLOSE BROWSER: NO EXPANSION ICONS AND BUTTON DISABLED ──
  // Both conditions must be true to confirm journey is closed/expired
  const hasButtonDisabled = fallbackPageState.checkInButtonDisabled || fallbackPageState.viewBoardingPassButtonDisabled;
  const noExpansionIcons = !fallbackPageState.hasExpansionIcons;

  if (noExpansionIcons && hasButtonDisabled) {
    this.logger.error({
      reason: 'no_expansion_icons_and_button_disabled',
      hasExpansionIcons: fallbackPageState.hasExpansionIcons,
      checkInButtonDisabled: fallbackPageState.checkInButtonDisabled,
      viewBoardingPassButtonDisabled: fallbackPageState.viewBoardingPassButtonDisabled,
      checkinClosedVisible: fallbackPageState.checkinClosedVisible,
      is_onward_journey
    }, '❌ checkIn: CLOSE BROWSER (NO RETRY) — No expansion icons AND button is DISABLED — journey is closed/expired');
    throw new AlreadyCheckedInError('web_checkin_closed: No expansion icons and button disabled — journey is closed or expired');
  }

  // ── PROCEED WITH RETRY: If not both conditions ──
  this.logger.debug({
    hasExpansionIcons: fallbackPageState.hasExpansionIcons,
    hasButtonDisabled,
    reason: 'not_all_closed_indicators_present'
  }, 'checkIn: Not all closed indicators present — proceeding with retry logic');

  // Retry by going back to the check-in form and re-entering details
  this._checkinRetryCount = (this._checkinRetryCount || 0) + 1;
  if (this._lastPnr && this._checkinRetryCount <= 2) {
    // Capture error state before retrying
    await this._captureErrorScreenshot(this._currentRunId, `checkIn-vbp-not-found-attempt${this._checkinRetryCount}`).catch(() => { });

    // ┌─ RETRY MECHANISM: View Boarding Pass Button Not Found Retry ─────
    // │ Attempt: N/3
    // │ Parameters being retried: PNR, LastName, Mobile, Email, Passenger
    // │ Action: Navigate to form → Re-enter PNR/LastName → Retry checkIn
    // └────────────────────────────────────────────────────────────────
    this.logger.warn({
      attempt: this._checkinRetryCount,
      maxAttempts: 3,
      pnr: this._lastPnr,
      lastNameStored: !!this._lastLastName,
      mobileStored: !!mobile,
      emailStored: !!email,
      passengerStored: !!passenger,
      currentUrl: page.url(),
      reason: 'View Boarding Pass button not found'
    }, `RETRY MECHANISM #2: View Boarding Pass Not Found (attempt ${this._checkinRetryCount}/3) — navigating back to form and re-entering`);
    try {
      await page.goto('https://www.goindigo.in/web-check-in.html', {
        waitUntil: 'networkidle2', timeout: 60000,
      });
    } catch (e) {
      this.logger.warn({ err: e.message }, 'checkIn retry: navigation failed');
      throw e;
    }

    // ┌─ STRIP URL PARAMETERS added by IndiGo's SPA ──────────────────────────
    // │ After page.goto() completes, IndiGo's JavaScript adds linkNav parameter
    // │ This redirects to ads section instead of form page
    // │ Solution: Use history.replaceState() to remove parameters
    // └───────────────────────────────────────────────────────────────────────
    const urlAfterGotoRetry = page.url();
    if (urlAfterGotoRetry.includes('?')) {
      const urlObj = new URL(urlAfterGotoRetry);
      this.logger.warn({
        urlBefore: 'https://www.goindigo.in/web-check-in.html',
        urlAfter: urlAfterGotoRetry,
        parameters: Array.from(urlObj.searchParams.keys()).join(', ')
      }, 'checkIn retry: IndiGo added parameters after page.goto() — stripping them');

      await page.evaluate(() => {
        const cleanUrl = window.location.origin + window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      });

      await randomDelay(1000, 2000);
      this.logger.debug({ cleanUrl: page.url() }, 'checkIn retry: URL parameters stripped, page reloaded to clean state');
    }

    await this.humanWarmup();
    this.logger.debug({ pnr: this._lastPnr, attempt: this._checkinRetryCount }, 'checkIn: re-entering booking details');
    try {
      await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
    } catch (e) {
      this.logger.error({ err: e.message }, 'checkIn retry: findBooking failed');
      throw e;
    }
    // ┌─ PRESERVE ORIGINAL PARAMETERS during retry ────────────────────────
    // │ Pass all original parameters so complete flow can retry with same input
    // │ 🔴 CRITICAL: Must include passengersArray to preserve all passengers 2, 3, 4+
    // └─────────────────────────────────────────────────────────────────────
    return this.checkIn({ seatPreference, is_onward_journey, passenger, mobile, email, passengersArray: actualPassengersArray });
  }

  const errorMsg = `boarding_pass_button_not_available_failed_automation: View Boarding Pass button not found after ${this._checkinRetryCount} retries (max 3 attempts)`;
  // Capture final error state before throwing
  await this._captureErrorScreenshot(this._currentRunId, 'checkIn-vbp-final-fail').catch(() => { });
  this.logger.error({ retryCount: this._checkinRetryCount, maxAttempts: 3 }, errorMsg);
  throw new Error(errorMsg);
}

module.exports = checkIn;
