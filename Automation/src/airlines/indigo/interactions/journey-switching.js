// Journey and segment switching

async function _clickReturnJourney(page) {
  if (!page) {
    this.logger.error('_clickReturnJourney: page not initialized');
    return false;
  }

  try {
    const result = await page.evaluate(() => {
      const txt = t => (t || '').replace(/\s+/g, ' ').trim().slice(0, 60);

      // ┌─ DEBUG: Collect page structure info ──────────────────────────────
      const debugInfo = {
        flightJourneyTabWrapper: !!document.querySelector('.flight-journey-tab-wrapper'),
        flightJourneyTabWrapperAny: !!document.querySelector('[class*="flight-journey-tab-wrapper"]'),
        journeyTabContainer: !!document.querySelector('[class*="journey-tab-container"]'),
        segmentTabContainer: !!document.querySelector('[class*="segment-tab-container"]'),
        flightTabContainer: !!document.querySelector('[class*="flight-tab-container"]'),
        tabElements: document.querySelectorAll('[role="tab"]').length,
        flightCards: document.querySelectorAll('[class*="flight-card"]').length,
        segments: document.querySelectorAll('[class*="segment"]').length,
        // Check all possible tab/button containers
        divContainers: document.querySelectorAll('div[class*="tab"], div[class*="segment"]').length,
        buttons: document.querySelectorAll('button').length,
      };

      // Try primary selector
      const wrapper = document.querySelector('.flight-journey-tab-wrapper') ||
                      document.querySelector('[class*="flight-journey-tab-wrapper"]');
      if (wrapper && wrapper.children.length >= 2) {
        const returnTab = wrapper.children[1];
        returnTab.click();
        return { clicked: true, method: 'flight-journey-tab-wrapper', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
      }

      // Try fallback selectors
      const fallbackWrappers = [
        '[class*="journey-tab-container"]',
        '[class*="segment-tab-container"]',
        '[class*="flight-tab-container"]',
        'div[class*="tab-wrapper"]',
        'div[class*="tab-container"]',
        'div[class*="flight-tabs"]'
      ];
      for (const wSel of fallbackWrappers) {
        const w = document.querySelector(wSel);
        if (w && w.children.length >= 2) {
          const returnTab = w.children[1];
          returnTab.click();
          return { clicked: true, method: wSel, tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
        }
      }

      // Try finding tabs by role="tab"
      const tabs = document.querySelectorAll('[role="tab"]');
      if (tabs.length >= 2) {
        const returnTab = tabs[1]; // Second tab should be return
        returnTab.click();
        return { clicked: true, method: 'role=tab', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
      }

      // Try looking for elements with text containing "Return" or "MAA" or "HYD" (city codes)
      const allDivs = document.querySelectorAll('div, button, span');
      for (let elem of allDivs) {
        const text = elem.innerText || elem.textContent || '';
        if (text.includes('Return') || text.includes('MAA') || text.includes('HYD')) {
          if (elem.parentElement && elem.parentElement.children.length >= 2) {
            // Found a container with potential tabs
            const returnTab = elem.parentElement.children[1];
            if (returnTab && returnTab !== elem) {
              returnTab.click();
              return { clicked: true, method: 'text-based-parent', tab: 'return', text: txt(returnTab.innerText), debug: debugInfo };
            }
          }
        }
      }

      return { clicked: false, debug: debugInfo };
    });

    // Log detailed debug info
    if (result.debug) {
      this.logger.debug({ debugElements: result.debug }, 'checkIn: _clickReturnJourney debug info');
    }

    if (result.clicked) {
      this.logger.debug({ tab: result.tab, text: result.text, method: result.method }, 'checkIn: clicked return journey tab');
      return true;
    } else {
      this.logger.warn({ debugInfo: result.debug }, 'checkIn: could not locate return journey tab');
      return false;
    }
  } catch (e) {
    this.logger.warn({ err: e.message }, 'checkIn: return journey click failed (non-fatal)');
    return false;
  }
}

async function _switchToOtherSegment(page, attempt = 1) {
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
      this.logger.debug({ ...result, attempt }, 'checkIn: switched to other segment tab');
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

module.exports = { _clickReturnJourney, _switchToOtherSegment };
