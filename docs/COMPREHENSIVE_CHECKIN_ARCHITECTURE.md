# Complete checkIn() Architecture — End-to-End Flow

## Executive Summary

The `checkIn()` function (lines 3884–4523) is a comprehensive state machine that:
1. **Detects page state** using `_detectSegmentState()` at 3 different points
2. **Routes to 5 different cases** based on state flags
3. **Implements nested retry logic** (3×3 mechanism)
4. **Preserves parameters** through the entire retry chain
5. **Handles multi-passenger check-in** in a single form submission

This architecture is the template for how the **multi-passenger download loop** should work.

---

## State Detection: _detectSegmentState() — Lines 929–1057

Called at multiple points in checkIn() to detect which of the 5 cases applies.

### What Gets Detected (page.evaluate)

```javascript
const state = {
  isClosed: boolean,              // Page shows "Web Check-in: Closed" banner
  isAlreadyDone: boolean,         // Page text contains "check-in done" or "boarding pass generated"
  hasViewBoardingPass: boolean,   // Visible button with "View Boarding Pass" text
  hasCheckInButton: boolean,      // Visible button with "Check-in" text
  passengerCount: number,         // Detected via 5 methods (text, cards, names, elements, fallback)
  passengerText: string,          // Passenger names extracted from page
  passengerDetectionMethod: string // Which method succeeded
};
```

### Detection Methods (lines 957–1024)

1. **Text Pattern** (lines 958–964): "3 Passenger(s)" → extract number
2. **Passenger Cards** (lines 967–981): Count distinct `[class*="flight-card"]` elements
3. **Passenger Names** (lines 984–1001): Count distinct `[class*="passenger-name"]` blocks
4. **Passenger Elements** (lines 1004–1024): Count visible `[class*="passenger"]` elements
5. **Fallback** (lines 1010–1024): Use element count if all others fail

### Retry Logic (lines 1048–1056)

If evaluation throws error:
- Retry up to 3 times with 500ms delay between attempts
- If all fail: Return all-false state `{ isClosed: false, isAlreadyDone: false, ... }`

---

## checkIn() Flow — The Complete State Machine

### SETUP: Lines 3894–4048

1. **Parameter Extraction** (lines 3894–3942): Extract passenger data from `passengersArray`
2. **Retry Initialization** (lines 3944–3954): Set `_checkinRetryDepth`, validate max depth 3
3. **Journey Selection** (lines 3956–4037): Handle `isGoingJourney` / `isReturnJourney` parameters
4. **STEP 0.5 Validation** (lines 4039–4133): Check if page has required elements, retry if empty

### STEP 1: Initial State Detection — Line 4136

```javascript
let state = await this._detectSegmentState(page, 'checkIn-active-segment');
```

At this point, we know which of the 5 cases applies.

### STEP 1.5: Passenger Selection (if provided) — Lines 4138–4242

```javascript
if (passenger) {
  // 1. Click passenger expansion button
  // 2. Search for passenger name in expanded list
  // 3. Click passenger name
  // 4. RE-DETECT STATE (critical!)
  state = await this._detectSegmentState(page, 'checkIn-after-passenger-selection');
}
```

**Key**: After selecting a passenger, state is re-detected because page content changed.

### STEP 2: ALL-FALSE Fallback — Lines 4244–4266

If all state flags are false (no known case detected):

```javascript
if (!state.isClosed && !state.isAlreadyDone && !state.hasViewBoardingPass && !state.hasCheckInButton) {
  // 1. Check for "Error in fetching PNR details" or still-on-form errors
  // 2. If no errors, wait 4.5-6s for SPA to render
  // 3. RE-DETECT STATE
  state = await this._detectSegmentState(page, 'checkIn-re-detect');
}
```

---

## Five Cases: Sequential Checking & Routing

### CASE 1: Web Check-in CLOSED — Lines 4279–4282

**Detection**: `state.isClosed === true`

**Meaning**: Check-in window not open (too early or too late)

**Action**: 
```javascript
if (state.isClosed) {
  throw new AlreadyCheckedInError('Web check-in is closed — no boarding passes available');
}
```

**Result**: ❌ End of flow (no automatic segment switching)

---

### CASE 2: Already Checked-In — Lines 4296–4311

**Detection**: `state.isAlreadyDone === true`

**Meaning**: Passenger already checked in previously

**Two Subcases**:

#### CASE 2a: Already Done + Has View Boarding Pass — Lines 4299–4305
```javascript
if (state.isAlreadyDone) {
  if (state.hasViewBoardingPass) {
    const clicked = await this._clickViewBoardingPass(page);
    if (clicked === 'boarding_pass') return;  // ✓ SUCCESS, download
  }
}
```

**Action**: Click View Boarding Pass → return (downloadBoardingPass handles download)

**Result**: ✓ Proceed to download phase

#### CASE 2b: Already Done + NO View Boarding Pass — Lines 4308–4311
```javascript
if (state.isAlreadyDone) {
  // ... (no View Boarding Pass found)
  throw new AlreadyCheckedInError('check-in already done but View Boarding Pass not clickable');
}
```

**Action**: Throw error (no boarding pass available)

**Result**: ❌ End of flow

---

### CASE 3a: Passenger Was Selected — Lines 4326–4332

**Detection**: `this._selectedPassenger` is set (from STEP 1.5)

**Meaning**: Passenger was already selected and page shows download button

**Action**:
```javascript
if (this._selectedPassenger) {
  return;  // Skip View Boarding Pass click, let downloadBoardingPass handle it
}
```

**Result**: ✓ Proceed directly to download phase

---

### CASE 3: View Boarding Pass Button Found — Lines 4334–4341

**Detection**: `_clickViewBoardingPass()` returns `'boarding_pass'`

**Meaning**: Check-in window open, can view existing boarding pass

**Action**:
```javascript
const clicked = await this._clickViewBoardingPass(page);
if (clicked === 'boarding_pass') return;
```

**Result**: ✓ Return (downloadBoardingPass handles download)

---

### CASE 4: Check-In Button Found — Lines 4372–4423

**Detection**: `_clickViewBoardingPass()` returns `'check_in_found'`

**Meaning**: Seat not allocated, need mobile/email form

**Validation**: Both mobile AND email required

**Action**:
```javascript
if (clicked === 'check_in_found') {
  // VALIDATION: Check mobile + email present
  if (!hasMobile || !hasEmail) {
    throw new Error(`${errorTag}: ... missing ${missing.join(' and ')}`);
  }
  
  // MULTI-PASSENGER FLOW
  await this._handleCheckInFlow(page, mobile, email, 0, actualPassengersArray);
  return;
}
```

**What _handleCheckInFlow does** (lines 2793–2873):
- Loops through each passenger in `actualPassengersArray`
- P1: Match from form, fill mobile/email, submit
- P2+: Scroll, click accordion, expand, match, fill mobile/email, submit
- Each passenger's boarding pass auto-generated after submission

**Result**: ✓ All passengers checked-in (no download here, PHASE 2 handles it)

---

### CASE 5a: Return Journey + No Button — Lines 4429–4433

**Detection**: `isReturnJourney === true` AND button not found

**Meaning**: Cannot switch segments in return journey mode

**Action**:
```javascript
if (isReturnJourney) {
  throw new AlreadyCheckedInError('isReturnJourney=true but View Boarding Pass button not found');
}
```

**Result**: ❌ End of flow (no automatic segment switching)

---

### CASE 5b: Going Journey + No Button Found — Lines 4447–4522

**Detection**: Neither View Boarding Pass nor Check-in button found (and not isReturnJourney)

**Meaning**: Page state unknown, likely SPA still loading or error condition

**Retry Mechanism** (lines 4450–4516):

```javascript
this._checkinRetryCount++;
if (this._lastPnr && this._checkinRetryCount <= 2) {
  // 1. Capture error screenshot
  await this._captureErrorScreenshot(this._currentRunId, `checkIn-vbp-not-found-attempt${this._checkinRetryCount}`);
  
  // 2. Navigate back to form
  await page.goto('https://www.goindigo.in/web-check-in.html', { waitUntil: 'networkidle2' });
  
  // 3. Strip URL parameters (IndiGo adds linkNav parameter that causes redirects)
  const urlObj = new URL(page.url());
  if (page.url().includes('?')) {
    await page.evaluate(() => {
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    });
  }
  
  // 4. Re-enter booking details (using _lastPnr, _lastLastName from storage)
  await this.humanWarmup();
  await this.findBooking({ pnr: this._lastPnr, lastName: this._lastLastName });
  
  // 5. RECURSIVELY CALL checkIn() with ORIGINAL PARAMETERS
  return this.checkIn({
    seatPreference, isGoingJourney, isReturnJourney, passenger,
    mobile, email,
    passengersArray: actualPassengersArray  // 🔴 CRITICAL: Pass full array
  });
}

// If retries exhausted
throw new Error(`boarding_pass_button_not_available_failed_automation: ...after ${this._checkinRetryCount} retries`);
```

**Key Points**:
1. Max 2 retries = 3 total attempts (initial + retry 1 + retry 2)
2. Parameters preserved through recursion via `actualPassengersArray`
3. **This retry pattern is the template for multi-passenger download loop**

**Result**: Either retry succeeds → case resolved, OR fail → ❌ throw error

---

## Parameter Storage for Retry Chain

### Lines 3921–3938: Storage at Entry

```javascript
if (!this._checkinRetryDepth || this._checkinRetryDepth === 0) {
  this._originalParams.checkIn = {
    seatPreference,
    isGoingJourney,
    isReturnJourney,
    passenger,
    passengersArray: actualPassengersArray  // Full array stored
  };
}
```

### Line 4126: Retry from STEP 0.5 Failure

```javascript
return this.checkIn({
  seatPreference, isGoingJourney, isReturnJourney, passenger,
  mobile, email,
  passengersArray: actualPassengersArray
});
```

### Line 4515: Retry from CASE 5b Failure

```javascript
return this.checkIn({
  seatPreference, isGoingJourney, isReturnJourney, passenger,
  mobile, email,
  passengersArray: actualPassengersArray  // 🔴 Full array preserved
});
```

---

## Multi-Passenger Architecture in checkIn()

### Single Check-in Form, ALL Passengers Submitted Together

When CASE 4 detected (Check-in button found):

```
Page shows:
  ├─ Passenger 1 form (expanded)
  ├─ Passenger 2 accordion (collapsed)
  ├─ Passenger 3 accordion (collapsed)
  └─ Check In button

Flow:
  ├─ P1: Fill mobile/email → Click Continue (implicit form submission)
  │       ↓ Page navigates to /checkin/print.html
  │       ↓ P1 boarding pass auto-generated
  │
  ├─ P2: Scroll, click accordion, expand
  │       Extract name from form
  │       Match to actualPassengersArray[1]
  │       Fill mobile/email → Click Continue
  │       ↓ Page navigates to /checkin/print.html
  │       ↓ P2 boarding pass auto-generated
  │
  ├─ P3+: (repeat same as P2)
  │
  └─ Return from _handleCheckInFlow (all passengers checked-in)
```

**Key**: Each passenger's boarding pass is **auto-generated** after their form submission.

---

## Connection to Multi-Passenger Download Phase

After `checkIn()` returns (all passengers checked-in, all boarding passes generated):

```
Current Architecture:
  └─ Single downloadBoardingPass() call
     └─ Downloads only P1's pass (currently on /checkin/print.html with P1 showing)
     └─ P2, P3, P4+ passes NOT downloaded

NEW Architecture Needed:
  └─ Multi-passenger download loop
     ├─ P1: downloadBoardingPass()
     ├─ P2: _resetPageForNextPassenger() → findBooking() → _detectSegmentState() → route → downloadBoardingPass()
     ├─ P3+: (repeat same as P2)
     └─ Return array of results { successful: [...], failed: [...], partialSuccess: bool }
```

---

## The Genius Pattern for Download Loop

**In checkIn() CASE 5b retry (lines 4447–4522):**

```
Page state unknown
  → navigate back to form
  → call findBooking()
  → recursively call checkIn()
  → checkIn() detects state again
  → routes to correct case
```

**Same pattern for download loop:**

```
After P1 download complete
  → navigate back to form
  → call findBooking() [reuse, proven logic]
  → _detectSegmentState()
  → route to correct case (CASE 1/2a/2b/3/4)
  → handle accordingly
  → downloadBoardingPass() for this passenger
  → continue to next passenger
```

This means:
- ✅ No new navigation logic needed
- ✅ Reuse `findBooking()` (already proven)
- ✅ Reuse `_detectSegmentState()` (already proven)
- ✅ Use same case-routing logic (from checkIn)
- ✅ Only new: passenger selection logic (reuse accordion selectors from _handleCheckInFlow)

---

## Summary: 5 Cases in checkIn()

| CASE | Detection | Current Action | Location |
|------|-----------|-----------------|----------|
| **1** | `isClosed` | Throw error | Lines 4279–4282 |
| **2a** | `isAlreadyDone + hasViewBoardingPass` | Click VBP, return | Lines 4299–4305 |
| **2b** | `isAlreadyDone + !hasViewBoardingPass` | Throw error | Lines 4308–4311 |
| **3a** | `_selectedPassenger` set | Return directly | Lines 4328–4332 |
| **3** | `_clickViewBoardingPass() === 'boarding_pass'` | Return | Lines 4334–4341 |
| **4** | `_clickViewBoardingPass() === 'check_in_found'` | _handleCheckInFlow() | Lines 4372–4423 |
| **5a** | `isReturnJourney + no button` | Throw error | Lines 4429–4433 |
| **5b** | `!isReturnJourney + no button` | Retry (navigate, findBooking, checkIn) | Lines 4447–4522 |
