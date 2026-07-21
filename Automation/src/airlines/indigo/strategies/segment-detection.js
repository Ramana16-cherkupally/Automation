// Segment state detection (check-in closed, already done, buttons available)

async function _detectSegmentState(page, label, attempt = 1) {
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

      // Extract passenger count from page — multiple detection methods
      let passengerCount = 0;
      let passengerText = '';
      let detectionMethod = 'none';

      // METHOD 1: Look for text pattern "N Passenger(s)" in visible text
      const pageText = document.body.innerText || '';
      const passengerMatches = pageText.match(/(\d+)\s*passenger/i);
      if (passengerMatches) {
        passengerCount = parseInt(passengerMatches[1], 10);
        passengerText = passengerMatches[0];
        detectionMethod = 'text-pattern';
      }

      // METHOD 2: Count distinct passenger flight cards (flight-card, booking-card, etc.)
      if (passengerCount === 0) {
        const passengerCards = document.querySelectorAll(
          '[class*="flight-card"], [class*="booking-card"], [class*="passenger-card"], [class*="segment"]'
        );
        const distinctCards = Array.from(passengerCards).filter(el => {
          const text = el.innerText || '';
          // Card should have flight/seat info to be valid
          return /flight|seat|time|gate/i.test(text) && isVisible(el);
        });
        if (distinctCards.length > 0) {
          passengerCount = distinctCards.length;
          passengerText = `${passengerCount} passenger card(s)`;
          detectionMethod = 'passenger-cards';
        }
      }

      // METHOD 3: Count passenger name blocks (boarding-detail__passenger-name, passenger-name, etc.)
      if (passengerCount === 0) {
        const nameBlocks = document.querySelectorAll(
          '[class*="passenger-name"], [class*="pax-name"], [class*="traveler"], [class*="passenger-block"]'
        );
        const distinctNames = Array.from(nameBlocks)
          .filter(el => {
            const text = (el.innerText || '').trim();
            // Must have actual name (at least 3 chars, looks like a name)
            return text.length >= 3 && /[A-Z]/.test(text) && !/boarding|pass|check/i.test(text) && isVisible(el);
          })
          .map(el => (el.innerText || '').trim());
        const uniqueNames = [...new Set(distinctNames)];
        if (uniqueNames.length > 0) {
          passengerCount = uniqueNames.length;
          passengerText = uniqueNames.join(', ').slice(0, 100);
          detectionMethod = 'passenger-names';
        }
      }

      // METHOD 4: Count visible passenger-related elements and extract any names
      const passengerElements = document.querySelectorAll('[class*="passenger"]');
      const passengersFound = Array.from(passengerElements)
        .filter(el => isVisible(el))
        .map(el => (el.innerText || '').trim())
        .filter(t => t.length > 0 && t.length < 200);

      // METHOD 5: If still zero, use visible passenger element count as fallback
      // (IndiGo doesn't display "1 Passenger" text, just shows the card silently)
      if (passengerCount === 0 && passengersFound.length > 0) {
        // Count distinct passenger name blocks (filter out duplicates and non-name text)
        const distinctPassengers = new Set(
          passengersFound
            .filter(t => /[A-Z]{2,}/.test(t) && !/boarding|pass|check|generated/i.test(t))
            .slice(0, 5) // Cap at first 5 unique passenger entries
        );
        if (distinctPassengers.size > 0) {
          passengerCount = Math.min(distinctPassengers.size, 5); // Max 5 passengers per booking
          passengerText = Array.from(distinctPassengers).join(', ').slice(0, 150);
          detectionMethod = 'passenger-elements-fallback';
        }
      }

      return {
        isClosed,
        isAlreadyDone,
        hasViewBoardingPass,
        hasCheckInButton,
        passengerCount,
        passengerText,
        passengerDetectionMethod: detectionMethod,
        visiblePassengerElements: passengersFound
      };
    });

    if (state.isClosed || state.isAlreadyDone) {
      this.logger.debug({
        label,
        isClosed: state.isClosed,
        isAlreadyDone: state.isAlreadyDone,
        hasViewBoardingPass: state.hasViewBoardingPass,
        hasCheckInButton: state.hasCheckInButton
      }, 'checkIn: segment state detected');
    }
    return state;
  } catch (e) {
    if (attempt < MAX_ATTEMPTS) {
      this.logger.warn({ label, attempt, maxAttempts: MAX_ATTEMPTS, err: e.message }, `_detectSegmentState: retrying (${attempt}/${MAX_ATTEMPTS})`);
      await new Promise(r => setTimeout(r, 500));
      return this._detectSegmentState(page, label, attempt + 1);
    }
    this.logger.warn({ label, err: e.message }, '_detectSegmentState: failed after all retries (non-fatal)');
    return { isClosed: false, isAlreadyDone: false, hasViewBoardingPass: false, hasCheckInButton: false, passengerCount: 0, passengerText: '', visiblePassengerElements: [] };
  }
}

module.exports = _detectSegmentState;
