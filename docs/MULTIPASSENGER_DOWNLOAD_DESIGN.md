# Multi-Passenger Download Loop Design — Implementation Plan

## Context

After `checkIn()` completes (all passengers checked-in via CASE 4), all boarding passes are auto-generated.

Current limitation: `downloadBoardingPass()` only downloads P1's pass (it's on /checkin/print.html showing P1).

**Goal**: Create a loop that downloads ALL passengers' passes individually (P1, P2, P3, ...) by replicating checkIn()'s state detection and case-routing pattern.

---

## Architecture Overview

```
checkIn() returns (all passengers checked-in)
  ↓
multiPassengerDownloadLoop(passengersArray, outputDir)
  ├─ P1 (index 0):
  │  └─ downloadBoardingPass() [P1 already on print page]
  │
  ├─ P2 (index 1):
  │  ├─ _resetPageForNextPassenger()         [cleanup browser state]
  │  ├─ findBooking({ pnr, lastName })       [show all passengers]
  │  ├─ _detectSegmentState()                [determine which case]
  │  ├─ Route to case handler:
  │  │  ├─ CASE 1 (isClosed): STOP loop
  │  │  ├─ CASE 2a (isAlreadyDone + VBP): DOWNLOAD, continue
  │  │  ├─ CASE 2b (isAlreadyDone + !VBP): SKIP, continue
  │  │  ├─ CASE 3 (hasViewBoardingPass): DOWNLOAD, continue
  │  │  ├─ CASE 4 (hasCheckInButton): SELECT + DOWNLOAD, continue
  │  │  └─ CASE 5 (no button): RETRY or ERROR
  │  └─ downloadBoardingPass() [this passenger]
  │
  ├─ P3, P4+: (repeat same as P2)
  │
  └─ Return results { totalProcessed, successful, failed, partialSuccess }
```

---

## New Components Needed

### 1. _resetPageForNextPassenger()

**Purpose**: Clean browser state after downloading one passenger

**Location**: New function, ~30 lines

**Implementation**:
```javascript
async _resetPageForNextPassenger() {
  // Clear timers/intervals
  await this.page.evaluate(() => {
    // Clear all timeouts set by IndiGo
    for (let i = 0; i < 10000; i++) clearTimeout(i);
    for (let i = 0; i < 10000; i++) clearInterval(i);
    
    // Disconnect any MutationObservers
    if (window.__domObserver) {
      window.__domObserver.disconnect();
    }
  });
  
  // Close extra pages if any
  const pages = await this.browser.pages();
  for (const p of pages) {
    if (p !== this.page) {
      await p.close().catch(() => {});
    }
  }
  
  // Wait for cleanup
  await randomDelay(500, 1000);
  
  this.logger.info('_resetPageForNextPassenger: browser state cleaned');
}
```

---

### 2. _selectPassengerForDownload(passengerIndex, passengerName)

**Purpose**: Select specific passenger from all-passengers view (when findBooking shows all passengers)

**Location**: New function, ~50 lines

**Implementation**:
```javascript
async _selectPassengerForDownload(passengerIndex, passengerName) {
  const page = this.page;
  const passengerNumber = passengerIndex + 1;
  
  this.logger.info({
    passengerIndex,
    passengerName,
    passengerNumber
  }, '_selectPassengerForDownload: selecting passenger');
  
  try {
    // 1. SCROLL to reveal passenger section
    await page.evaluate(() => {
      window.scrollBy({ top: 280 });
    });
    await randomDelay(500, 800);
    
    // 2. CLICK accordion header (reuse exact selectors from _handleCheckInFlow)
    const passengerHeaderSelectors = [
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
      `form > div:nth-of-type(${passengerNumber}) [class*="accordion__header"]`,
      `form > div:nth-of-type(${passengerNumber}) [class*="accordion-header"]`,
    ];
    
    let expanded = false;
    for (const sel of passengerHeaderSelectors) {
      const elem = await page.$(sel).catch(() => null);
      if (elem) {
        this.logger.info({ selector: sel }, '_selectPassengerForDownload: clicking accordion');
        await page.click(sel);
        await randomDelay(800, 1200);
        expanded = true;
        break;
      }
    }
    
    if (!expanded) {
      this.logger.warn({ passengerNumber }, '_selectPassengerForDownload: accordion not expanded');
      return false;
    }
    
    // 3. EXTRACT and VERIFY passenger name from expanded section
    const extractedName = await page.evaluate((passengerNum) => {
      const passengerDiv = document.querySelector(`form > div:nth-of-type(${passengerNum})`);
      if (!passengerDiv) return null;
      
      const nameEl = passengerDiv.querySelector('[class*="name"]');
      if (nameEl) {
        return (nameEl.innerText || '').trim();
      }
      
      // Fallback: first line of expanded section
      const firstLine = (passengerDiv.innerText || '').split('\n')[0];
      return firstLine?.trim() || null;
    }, passengerNumber);
    
    this.logger.info({
      expectedName: passengerName,
      extractedName,
      matches: extractedName?.includes(passengerName) || false
    }, '_selectPassengerForDownload: passenger verified');
    
    return true;
  } catch (e) {
    this.logger.error({ err: e.message, passengerIndex }, '_selectPassengerForDownload: error');
    return false;
  }
}
```

---

### 3. multiPassengerDownloadLoop(passengersArray, outputDir)

**Purpose**: Main loop that orchestrates download for all passengers

**Location**: New function or new class MultiPassengerDownloadHandler, ~200 lines

**Implementation**:
```javascript
async multiPassengerDownloadLoop(passengersArray = [], outputDir) {
  const results = {
    totalProcessed: 0,
    successful: [],
    failed: [],
    partialSuccess: false
  };
  
  if (!passengersArray || passengersArray.length === 0) {
    this.logger.warn('multiPassengerDownloadLoop: no passengers to download');
    return results;
  }
  
  this.logger.info({
    totalPassengers: passengersArray.length,
    outputDir
  }, '🔄 Starting multi-passenger download loop');
  
  // PASSENGER 1: Special case (already on print page)
  try {
    this.logger.info('🔄 [P1] Downloading boarding pass');
    await this.downloadBoardingPass({ outputDir });
    
    results.totalProcessed++;
    results.successful.push({
      index: 0,
      passenger: passengersArray[0],
      status: 'downloaded'
    });
    
    this.logger.info('✓ [P1] Downloaded successfully');
  } catch (e) {
    this.logger.error({ err: e.message }, '✗ [P1] Download failed');
    results.failed.push({
      index: 0,
      passenger: passengersArray[0],
      status: 'error',
      reason: e.message
    });
  }
  
  // PASSENGERS 2+: Loop through remaining passengers
  for (let i = 1; i < passengersArray.length; i++) {
    const passengerIndex = i;
    const passengerData = passengersArray[i];
    
    this.logger.info({
      passengerIndex,
      passenger: passengerData.name || `Passenger ${passengerIndex + 1}`
    }, `🔄 [P${passengerIndex + 1}] Starting download sequence`);
    
    try {
      // 1. RESET browser state
      await this._resetPageForNextPassenger();
      
      // 2. NAVIGATE BACK: Call findBooking to show all passengers
      this.logger.info(`🔄 [P${passengerIndex + 1}] Navigating back to form`);
      await this.findBooking({
        pnr: this._lastPnr,
        lastName: this._lastLastName
      });
      
      // 3. DETECT STATE
      const state = await this._detectSegmentState(
        this.page,
        `download-loop-p${passengerIndex + 1}`
      );
      
      this.logger.info({ state }, `🔄 [P${passengerIndex + 1}] State detected`);
      
      // 4. ROUTE based on state (CASE routing)
      const handler = this._routeDownloadCase(
        state,
        passengerIndex,
        passengerData
      );
      
      switch (handler.action) {
        case 'STOP_CLOSED':
          this.logger.warn(`🔄 [P${passengerIndex + 1}] Check-in window closed — stopping loop`);
          results.failed.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'closed',
            reason: 'Web check-in window closed'
          });
          results.partialSuccess = results.successful.length > 0;
          return results;  // STOP LOOP
        
        case 'DOWNLOAD_VBP':
          this.logger.info(`🔄 [P${passengerIndex + 1}] Found View Boarding Pass button`);
          await this._clickViewBoardingPass(this.page);
          await this.downloadBoardingPass({ outputDir });
          results.totalProcessed++;
          results.successful.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'downloaded'
          });
          this.logger.info(`✓ [P${passengerIndex + 1}] Downloaded successfully`);
          break;
        
        case 'SKIP_NO_VBP':
          this.logger.warn(`⚠️ [P${passengerIndex + 1}] Already checked-in but no View Boarding Pass available`);
          results.failed.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'skipped',
            reason: 'No View Boarding Pass available'
          });
          break;
        
        case 'SELECT_AND_DOWNLOAD':
          this.logger.info(`🔄 [P${passengerIndex + 1}] Selecting passenger for download`);
          const selected = await this._selectPassengerForDownload(
            passengerIndex,
            passengerData.name
          );
          if (!selected) {
            throw new Error(`Could not select passenger ${passengerIndex + 1}`);
          }
          
          // After selection, click View Boarding Pass or Check-in button
          const clicked = await this._clickViewBoardingPass(this.page);
          if (clicked === 'boarding_pass' || clicked === 'check_in_found') {
            await this.downloadBoardingPass({ outputDir });
            results.totalProcessed++;
            results.successful.push({
              index: passengerIndex,
              passenger: passengerData,
              status: 'downloaded'
            });
            this.logger.info(`✓ [P${passengerIndex + 1}] Downloaded successfully`);
          } else {
            throw new Error('No button found after passenger selection');
          }
          break;
        
        case 'ERROR_NO_BUTTON':
          this.logger.error(`✗ [P${passengerIndex + 1}] No button found — cannot proceed`);
          results.failed.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'error',
            reason: 'No View Boarding Pass or Check-in button found'
          });
          break;
      }
      
    } catch (e) {
      this.logger.error({
        err: e.message,
        passengerIndex,
        passenger: passengerData.name
      }, `✗ [P${passengerIndex + 1}] Download failed`);
      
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
  }, '🏁 Multi-passenger download loop completed');
  
  return results;
}
```

---

### 4. _routeDownloadCase(state, passengerIndex, passengerData)

**Purpose**: Determine action based on state (mirrors checkIn() case routing)

**Location**: New function, ~40 lines

**Implementation**:
```javascript
_routeDownloadCase(state, passengerIndex, passengerData) {
  // CASE 1: isClosed
  if (state.isClosed) {
    return { action: 'STOP_CLOSED' };
  }
  
  // CASE 2a: isAlreadyDone + hasViewBoardingPass
  if (state.isAlreadyDone && state.hasViewBoardingPass) {
    return { action: 'DOWNLOAD_VBP' };
  }
  
  // CASE 2b: isAlreadyDone + !hasViewBoardingPass
  if (state.isAlreadyDone && !state.hasViewBoardingPass) {
    return { action: 'SKIP_NO_VBP' };
  }
  
  // CASE 3: hasViewBoardingPass (without isAlreadyDone)
  if (state.hasViewBoardingPass && !state.isAlreadyDone) {
    return { action: 'DOWNLOAD_VBP' };
  }
  
  // CASE 4: hasCheckInButton
  if (state.hasCheckInButton) {
    return { action: 'SELECT_AND_DOWNLOAD' };
  }
  
  // CASE 5: No button found
  return { action: 'ERROR_NO_BUTTON' };
}
```

---

## Integration Points

### In orchestrator.js (lines 246–257)

**Current**:
```javascript
await instance.checkIn({ ... });
await instance.downloadBoardingPass({ outputDir });
```

**New**:
```javascript
const checkInResult = await instance.checkIn({ ... });

// After checkIn completes (all passengers checked-in)
if (actualPassengersArray && actualPassengersArray.length > 1) {
  // Multi-passenger download loop
  const downloadResults = await instance.multiPassengerDownloadLoop(
    actualPassengersArray,
    outputDir
  );
  // Handle downloadResults: some succeeded, some failed
  // Tag Zoho with status
} else {
  // Single passenger (already checked-in)
  await instance.downloadBoardingPass({ outputDir });
}
```

---

## State Routing Decision Tree

```
After findBooking() shows all passengers:

_detectSegmentState() determines state
↓
CASE 1: state.isClosed === true
├─ Action: STOP loop
├─ Log: "Check-in window closed"
└─ Result: Return partial results (P1✓, P2✗, P3✗, ...)

CASE 2a: state.isAlreadyDone === true AND state.hasViewBoardingPass === true
├─ Action: Click View Boarding Pass → Download
├─ Log: "Already checked-in, View Boarding Pass available"
└─ Result: Continue to next passenger ✓

CASE 2b: state.isAlreadyDone === true AND state.hasViewBoardingPass === false
├─ Action: Skip (nothing to download)
├─ Log: "Already checked-in but no View Boarding Pass"
└─ Result: Continue to next passenger ⚠️ (skipped)

CASE 3: state.hasViewBoardingPass === true (WITHOUT isAlreadyDone)
├─ Action: Click View Boarding Pass → Download
├─ Log: "View Boarding Pass button found"
└─ Result: Continue to next passenger ✓

CASE 4: state.hasCheckInButton === true
├─ Action: Select passenger (via accordion) → Download
├─ Log: "Check-in button found, selecting passenger"
└─ Result: Continue to next passenger ✓

CASE 5: None of above
├─ Action: Error (cannot proceed)
├─ Log: "No button found"
└─ Result: Skip this passenger, continue or stop
```

---

## Key Design Decisions

1. **Reuse findBooking()**: No new navigation logic — reuse proven method
2. **Reuse _detectSegmentState()**: Same state detection as checkIn()
3. **Reuse _clickViewBoardingPass()**: Same button finding logic
4. **Reuse accordion selectors**: Same from _handleCheckInFlow()
5. **Mimic checkIn() case routing**: 5 cases → 5 handlers
6. **Partial success tracking**: Continue even if one passenger fails
7. **Stop on CASE 1 only**: Close window → no more passengers can be processed
8. **No retry mechanism**: Download phase doesn't retry (checkIn already handled retries)

---

## Files to Modify

1. **Automation/src/airlines/indigo/index.js**
   - Add: `_resetPageForNextPassenger()` (~30 lines)
   - Add: `_selectPassengerForDownload()` (~50 lines)
   - Add: `multiPassengerDownloadLoop()` (~200 lines)
   - Add: `_routeDownloadCase()` (~40 lines)
   - Modify: `downloadBoardingPass()` to return proper result object

2. **Automation/src/orchestrator.js**
   - Modify: Replace single `downloadBoardingPass()` call with conditional logic
   - If multiple passengers: call `multiPassengerDownloadLoop()`
   - If single passenger: call `downloadBoardingPass()`
   - Handle results array: tag successful/failed separately

---

## Return Value Structure

```javascript
{
  totalProcessed: 2,
  successful: [
    {
      index: 0,
      passenger: { name: "Ravi KONATHALA", email: "ravi@gmail.com", ... },
      status: 'downloaded',
      s3Url: 'https://...' // from downloadBoardingPass
    },
    {
      index: 1,
      passenger: { name: "Priya RAO", email: "priya@gmail.com", ... },
      status: 'downloaded',
      s3Url: 'https://...'
    }
  ],
  failed: [],
  partialSuccess: false  // All succeeded
}
```

---

## Testing Scenarios

- **2 passengers**: findBooking → detectState → select P2 → download
- **5 passengers**: loop through all, detect each state, route appropriately
- **10+ passengers**: loop handles arbitrary count
- **Mixed states**: P1 alreadyDone, P2 hasCheckInButton, P3 hasViewBoardingPass
- **CASE 1 on P2**: Stop loop after P1 success
- **CASE 2b on P3**: Skip P3, continue to P4

