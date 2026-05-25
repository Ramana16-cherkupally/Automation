# Multi-Passenger Download Loop — Correct Architecture

## Core Pattern: Try Actions FIRST, State Detection LAST

```
For each P2+ passenger:
  
  1. Reset + Navigate back
     ├─ _resetPageForNextPassenger()
     └─ findBooking({ pnr, lastName })
  
  2. TRY PRIMARY ACTION (no state check)
     └─ clicked = _clickViewBoardingPass()
  
  3. HANDLE if action succeeded
     ├─ if (clicked === 'boarding_pass'): Download ✓ → Continue
     ├─ if (clicked === 'check_in_found'): Download ✓ → Continue
     └─ if (clicked === false): Action failed → Go to step 4
  
  4. STATE DETECTION (only when action failed)
     └─ state = _detectSegmentState()
  
  5. ROUTE based on state (fallback handling)
     ├─ CASE 1 (isClosed): STOP loop
     ├─ CASE 2a (isAlreadyDone + hasViewBoardingPass): Try again
     ├─ CASE 2b (isAlreadyDone + !hasViewBoardingPass): Skip
     ├─ CASE 3 (hasViewBoardingPass without Done): Try again
     ├─ CASE 4 (hasCheckInButton): Select passenger + Download
     └─ CASE 5 (no button): Error, skip or stop
```

---

## Code Structure

### multiPassengerDownloadLoop()

```javascript
async multiPassengerDownloadLoop(passengersArray = [], outputDir) {
  const results = {
    totalProcessed: 0,
    successful: [],
    failed: [],
    partialSuccess: false
  };
  
  if (!passengersArray || passengersArray.length === 0) {
    return results;
  }
  
  this.logger.info({ totalPassengers: passengersArray.length }, 'Starting multi-passenger download loop');
  
  // ═══════════════════════════════════════════════════════════
  // PASSENGER 1: Special case (already on print.html)
  // ═══════════════════════════════════════════════════════════
  try {
    this.logger.info('[P1] Downloading boarding pass');
    await this.downloadBoardingPass({ outputDir });
    
    results.totalProcessed++;
    results.successful.push({
      index: 0,
      passenger: passengersArray[0],
      status: 'downloaded'
    });
    this.logger.info('[P1] ✓ Downloaded');
  } catch (e) {
    this.logger.error({ err: e.message }, '[P1] ✗ Download failed');
    results.failed.push({
      index: 0,
      passenger: passengersArray[0],
      status: 'error',
      reason: e.message
    });
  }
  
  // ═══════════════════════════════════════════════════════════
  // PASSENGERS 2+: Loop through remaining
  // ═══════════════════════════════════════════════════════════
  for (let i = 1; i < passengersArray.length; i++) {
    const passengerIndex = i;
    const passengerData = passengersArray[i];
    const passengerName = passengerData.name || `Passenger ${passengerIndex + 1}`;
    
    this.logger.info(
      { passengerIndex, name: passengerName },
      `[P${passengerIndex + 1}] Starting download`
    );
    
    try {
      // ─────────────────────────────────────────────────────
      // STEP 1: Reset browser state
      // ─────────────────────────────────────────────────────
      await this._resetPageForNextPassenger();
      
      // ─────────────────────────────────────────────────────
      // STEP 2: Navigate back to form (show all passengers)
      // ─────────────────────────────────────────────────────
      this.logger.info(`[P${passengerIndex + 1}] Navigating to form`);
      await this.findBooking({
        pnr: this._lastPnr,
        lastName: this._lastLastName
      });
      
      // ─────────────────────────────────────────────────────
      // STEP 3: TRY PRIMARY ACTION (no state detection yet)
      // ─────────────────────────────────────────────────────
      this.logger.info(`[P${passengerIndex + 1}] Attempting _clickViewBoardingPass`);
      const clicked = await this._clickViewBoardingPass(this.page);
      
      // ─────────────────────────────────────────────────────
      // STEP 4: Handle if action succeeded
      // ─────────────────────────────────────────────────────
      if (clicked === 'boarding_pass') {
        this.logger.info(`[P${passengerIndex + 1}] View Boarding Pass found and clicked`);
        await this.downloadBoardingPass({ outputDir });
        
        results.totalProcessed++;
        results.successful.push({
          index: passengerIndex,
          passenger: passengerData,
          status: 'downloaded'
        });
        this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded via View Boarding Pass`);
        continue;  // Next passenger
      }
      
      if (clicked === 'check_in_found') {
        this.logger.info(`[P${passengerIndex + 1}] Check-in button found`);
        
        // Select this passenger and fill check-in form
        const selected = await this._selectPassengerForDownload(
          passengerIndex,
          passengerName
        );
        
        if (selected) {
          await this.downloadBoardingPass({ outputDir });
          
          results.totalProcessed++;
          results.successful.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'downloaded'
          });
          this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded via Check-in`);
          continue;  // Next passenger
        } else {
          throw new Error('Could not select passenger for check-in');
        }
      }
      
      // ─────────────────────────────────────────────────────
      // STEP 5: ACTION FAILED - Detect state (last resort)
      // ─────────────────────────────────────────────────────
      this.logger.warn(`[P${passengerIndex + 1}] Button not found, detecting state`);
      const state = await this._detectSegmentState(
        this.page,
        `download-p${passengerIndex + 1}`
      );
      
      this.logger.info({ state }, `[P${passengerIndex + 1}] State detected`);
      
      // ─────────────────────────────────────────────────────
      // STEP 6: Route based on state (fallback)
      // ─────────────────────────────────────────────────────
      
      // CASE 1: Web check-in closed
      if (state.isClosed) {
        this.logger.warn(`[P${passengerIndex + 1}] Check-in window closed`);
        results.failed.push({
          index: passengerIndex,
          passenger: passengerData,
          status: 'closed',
          reason: 'Web check-in window closed'
        });
        results.partialSuccess = results.successful.length > 0;
        this.logger.info('Check-in window closed, stopping loop');
        return results;  // STOP - no more passengers can be processed
      }
      
      // CASE 2a: Already done with View Boarding Pass
      if (state.isAlreadyDone && state.hasViewBoardingPass) {
        this.logger.info(`[P${passengerIndex + 1}] Already done, View Boarding Pass available`);
        const clicked2 = await this._clickViewBoardingPass(this.page);
        if (clicked2 === 'boarding_pass') {
          await this.downloadBoardingPass({ outputDir });
          
          results.totalProcessed++;
          results.successful.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'downloaded'
          });
          this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded (state fallback)`);
          continue;
        }
      }
      
      // CASE 2b: Already done without View Boarding Pass
      if (state.isAlreadyDone && !state.hasViewBoardingPass) {
        this.logger.warn(`[P${passengerIndex + 1}] Already done but no View Boarding Pass`);
        results.failed.push({
          index: passengerIndex,
          passenger: passengerData,
          status: 'skipped',
          reason: 'Already checked-in but no View Boarding Pass available'
        });
        continue;  // Skip this passenger
      }
      
      // CASE 3: View Boarding Pass found (state fallback)
      if (state.hasViewBoardingPass && !state.isAlreadyDone) {
        this.logger.info(`[P${passengerIndex + 1}] View Boarding Pass found (state fallback)`);
        const clicked2 = await this._clickViewBoardingPass(this.page);
        if (clicked2 === 'boarding_pass') {
          await this.downloadBoardingPass({ outputDir });
          
          results.totalProcessed++;
          results.successful.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'downloaded'
          });
          this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded (state fallback)`);
          continue;
        }
      }
      
      // CASE 4: Check-in button found (state fallback)
      if (state.hasCheckInButton) {
        this.logger.info(`[P${passengerIndex + 1}] Check-in button found (state fallback)`);
        
        const selected = await this._selectPassengerForDownload(
          passengerIndex,
          passengerName
        );
        
        if (selected) {
          await this.downloadBoardingPass({ outputDir });
          
          results.totalProcessed++;
          results.successful.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'downloaded'
          });
          this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded (state fallback)`);
          continue;
        }
      }
      
      // CASE 5: No button found after state detection
      this.logger.error(`[P${passengerIndex + 1}] No button found (all cases failed)`);
      results.failed.push({
        index: passengerIndex,
        passenger: passengerData,
        status: 'error',
        reason: 'No View Boarding Pass or Check-in button found'
      });
      
    } catch (e) {
      this.logger.error(
        { err: e.message, passengerIndex },
        `[P${passengerIndex + 1}] ✗ Download failed`
      );
      
      results.failed.push({
        index: passengerIndex,
        passenger: passengerData,
        status: 'error',
        reason: e.message
      });
    }
  }
  
  results.partialSuccess = results.successful.length > 0 && results.failed.length > 0;
  
  this.logger.info({
    totalProcessed: results.totalProcessed,
    successful: results.successful.length,
    failed: results.failed.length,
    partialSuccess: results.partialSuccess
  }, 'Multi-passenger download loop completed');
  
  return results;
}
```

---

## New Helper Functions Needed

### 1. _resetPageForNextPassenger()

```javascript
async _resetPageForNextPassenger() {
  const page = this.page;
  
  try {
    // Clear timers and intervals set by IndiGo
    await page.evaluate(() => {
      // Clear all timeouts
      for (let i = 0; i < 10000; i++) {
        clearTimeout(i);
        clearInterval(i);
      }
      
      // Disconnect MutationObservers
      if (window.__domObserver) {
        window.__domObserver.disconnect();
      }
    });
    
    // Close extra pages
    const pages = await this.browser.pages();
    for (const p of pages) {
      if (p !== page) {
        await p.close().catch(() => {});
      }
    }
    
    await randomDelay(500, 1000);
    this.logger.info('_resetPageForNextPassenger: browser state cleaned');
  } catch (e) {
    this.logger.warn({ err: e.message }, '_resetPageForNextPassenger: cleanup error (non-fatal)');
  }
}
```

### 2. _selectPassengerForDownload(passengerIndex, passengerName)

```javascript
async _selectPassengerForDownload(passengerIndex, passengerName) {
  const page = this.page;
  const passengerNumber = passengerIndex + 1;
  
  try {
    this.logger.info(
      { passengerIndex, name: passengerName },
      '_selectPassengerForDownload: selecting'
    );
    
    // Scroll to reveal passenger section
    await page.evaluate(() => {
      window.scrollBy({ top: 280 });
    });
    await randomDelay(500, 800);
    
    // Try accordion selectors (same from _handleCheckInFlow)
    const accordionSelectors = [
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
      `form > div:nth-of-type(${passengerNumber}) [class*="accordion__header"]`,
    ];
    
    let expanded = false;
    for (const sel of accordionSelectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        await page.click(sel);
        await randomDelay(800, 1200);
        expanded = true;
        break;
      }
    }
    
    if (!expanded) {
      this.logger.warn({ passengerIndex }, '_selectPassengerForDownload: accordion not found');
      return false;
    }
    
    this.logger.info({ passengerIndex }, '_selectPassengerForDownload: expanded');
    return true;
    
  } catch (e) {
    this.logger.error({ err: e.message, passengerIndex }, '_selectPassengerForDownload: error');
    return false;
  }
}
```

---

## Integration in orchestrator.js

```javascript
// After checkIn() completes
if (actualPassengersArray && actualPassengersArray.length > 1) {
  // Multiple passengers - use download loop
  const downloadResults = await instance.multiPassengerDownloadLoop(
    actualPassengersArray,
    outputDir
  );
  
  // Handle results
  for (const success of downloadResults.successful) {
    // Tag Zoho: success
  }
  for (const failure of downloadResults.failed) {
    // Tag Zoho: failure with reason
  }
  
  if (downloadResults.partialSuccess) {
    // Some succeeded, some failed
  }
} else {
  // Single passenger
  await instance.downloadBoardingPass({ outputDir });
}
```

---

## Control Flow Summary

```
multiPassengerDownloadLoop()
├─ P1: downloadBoardingPass() directly
├─ P2+: For each passenger
│  ├─ Reset
│  ├─ findBooking()
│  ├─ Try _clickViewBoardingPass()
│  │  ├─ 'boarding_pass': Download → Continue
│  │  ├─ 'check_in_found': Select + Download → Continue
│  │  └─ false: Go to state detection
│  ├─ [STATE DETECTION ONLY IF BUTTON NOT FOUND]
│  ├─ Route by state:
│  │  ├─ isClosed: STOP loop
│  │  ├─ isAlreadyDone + hasVBP: Try click again
│  │  ├─ isAlreadyDone + !hasVBP: Skip
│  │  ├─ hasViewBoardingPass: Try click again
│  │  ├─ hasCheckInButton: Select + Download
│  │  └─ else: Error
│  └─ Continue to next passenger
└─ Return { successful, failed, partialSuccess }
```

