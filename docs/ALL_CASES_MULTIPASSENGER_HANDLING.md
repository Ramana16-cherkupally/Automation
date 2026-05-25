# All 5 Cases - Multi-Passenger Download Loop Handling

## Current CASE 2 Handling in index.js (Lines 4296-4311)

```javascript
// ────────────────────────────────────────────────────────────────────────
// STEP 3: CASE 2 — "Check-in already done" (boarding pass generated)
// ────────────────────────────────────────────────────────────────────────
if (state.isAlreadyDone) {
  this.logger.info('checkIn: check-in already completed — boarding pass already generated');

  // SUBCASE 2a: Already done + has View Boarding Pass → Try to download
  if (state.hasViewBoardingPass) {
    this.logger.info('checkIn: View Boarding Pass button visible — clicking to download');
    const clicked = await this._clickViewBoardingPass(page);
    if (clicked === 'boarding_pass') return;  // ← SUCCESS, download
    if (clicked === 'check_in_found') throw new Error(...);
  }

  // SUBCASE 2b: Already done + no View Boarding Pass → Close
  this.logger.warn('checkIn: closing browser — check-in already done but View Boarding Pass not available');
  throw new AlreadyCheckedInError(...);  // ← FAILURE, no download possible
}
```

**KEY INSIGHT:** CASE 2 IS A FALLBACK/RECOVERY CASE
- It's NOT the primary path
- It appears when check-in is already done
- It has 2 subcases depending on View Boarding Pass availability

---

## Detection Logic: _detectSegmentState() (Lines 929-1057)

```javascript
async _detectSegmentState(page, label, attempt = 1) {
  const state = await page.evaluate(() => {
    
    // CASE 1 DETECTION: isClosed
    const isClosed = Array.from(document.querySelectorAll('[class*="checkin-status"]...'))
      .some(el => el.className.includes('checkinClosed'));
    
    // CASE 2 DETECTION: isAlreadyDone
    const cardText = (document.body.innerText || '');
    const isAlreadyDone = /check-?in\s+done/i.test(cardText) || 
                          /boarding\s+pass\s+generated/i.test(cardText);
    
    // CASE 3 DETECTION: hasViewBoardingPass
    const hasViewBoardingPass = Array.from(document.querySelectorAll('button, a, [role="button"]'))
      .some(el => /view\s+boarding\s+pass/i.test(el.innerText || ''));
    
    // CASE 4 DETECTION: hasCheckInButton
    const hasCheckInButton = Array.from(document.querySelectorAll('button, a, [role="button"]'))
      .some(el => /check-?in\b/i.test(el.innerText || ''));
    
    return { isClosed, isAlreadyDone, hasViewBoardingPass, hasCheckInButton, ... };
  });
  return state;
}
```

---

## ALL 5 CASES - How to Handle in Multi-Passenger Loop

### CASE 1: Web Check-in: Closed
```
Detection: state.isClosed === true

Current code (lines 4279-4282):
  if (state.isClosed) {
    throw new AlreadyCheckedInError('Web check-in is closed — no boarding passes available');
  }

Multi-Passenger Handling:
  ├─ This passenger CANNOT be checked-in
  ├─ Remaining passengers also CANNOT be checked-in
  ├─ Log: "Check-in window closed, stopping multi-passenger loop"
  ├─ Return: PARTIAL RESULTS (P1✓, P2✓, P3✗ onwards)
  └─ Status: isAlreadyDone = true (auto), status = 'closed'
```

**Action:** Stop loop, return results so far

---

### CASE 2: Already Checked-In (with View Boarding Pass available)
```
Detection: state.isAlreadyDone === true AND state.hasViewBoardingPass === true

Current code (lines 4296-4306):
  if (state.isAlreadyDone) {
    if (state.hasViewBoardingPass) {
      const clicked = await this._clickViewBoardingPass(page);
      if (clicked === 'boarding_pass') return;  // SUCCESS
    }
  }

Multi-Passenger Handling:
  ├─ This passenger IS already checked-in
  ├─ Boarding pass is available
  ├─ Click View Boarding Pass button
  ├─ Download this passenger's pass ✓
  └─ Continue to next passenger
```

**Action:** Download, continue loop

---

### CASE 2b: Already Checked-In (WITHOUT View Boarding Pass)
```
Detection: state.isAlreadyDone === true AND state.hasViewBoardingPass === false

Current code (lines 4308-4310):
  if (state.isAlreadyDone) {
    // ... (no View Boarding Pass found)
    throw new AlreadyCheckedInError('check-in already done but View Boarding Pass not clickable');
  }

Multi-Passenger Handling:
  ├─ This passenger IS already checked-in
  ├─ But View Boarding Pass button NOT available
  ├─ Cannot download this passenger
  ├─ Log warning: "Passenger checked-in but boarding pass not accessible"
  └─ Status: 'already_done_no_pass' (skipped)
```

**Action:** Skip passenger, continue loop

---

### CASE 3: View Boarding Pass Button Found
```
Detection: state.hasViewBoardingPass === true (WITHOUT isAlreadyDone)

Current code (lines 4334-4341):
  const clicked = await this._clickViewBoardingPass(page);
  if (clicked === 'boarding_pass') return;  // SUCCESS

Multi-Passenger Handling:
  ├─ View Boarding Pass button is visible
  ├─ Click it
  ├─ Page shows boarding pass
  ├─ Download this passenger's pass ✓
  └─ Continue to next passenger
```

**Action:** Download, continue loop

---

### CASE 4: Check-In Button Found (Seat Not Allocated)
```
Detection: state.hasCheckInButton === true (but NOT isAlreadyDone, NOT isClosed)

Current code (lines 4372-4423):
  if (clicked === 'check_in_found') {
    const hasMobile = !!mobile;
    const hasEmail = !!email;
    if (!hasMobile || !hasEmail) {
      throw new Error('missing mobile/email');
    }
    await this._handleCheckInFlow(page, mobile, email, 0, actualPassengersArray);
    return;  // SUCCESS
  }

Multi-Passenger Handling:
  ├─ Check-in button is available (seat not allocated)
  ├─ Requires mobile + email (MUST have both!)
  ├─ Call _handleCheckInFlow() for this passenger
  ├─ Select this passenger's accordion section
  ├─ Fill mobile + email
  ├─ Click Continue
  ├─ Boarding pass generated ✓
  ├─ Download this passenger's pass ✓
  └─ Continue to next passenger
```

**Action:** Check-in + Download, continue loop

---

### CASE 5: No Button Found
```
Detection: !state.hasViewBoardingPass AND !state.hasCheckInButton AND 
           !state.isClosed AND !state.isAlreadyDone

Current code (lines 4447-4522):
  // Retry by going back to form and re-entering details
  this._checkinRetryCount++;
  if (this._lastPnr && this._checkinRetryCount <= 2) {
    // Navigate back, re-enter PNR, retry checkIn()
  }
  throw new Error('View Boarding Pass button not found after retries');

Multi-Passenger Handling:
  ├─ Page state is unknown (no expected buttons)
  ├─ Retry: navigate back to form
  ├─ Call findBooking() again (has retry logic)
  ├─ If state still unknown after retry:
  │  ├─ Log error
  │  ├─ Mark passenger status = 'error'
  │  └─ Continue or stop loop
  └─ If state recovers to CASE 3/4:
     └─ Continue normal flow
```

**Action:** Retry or error, decide if continue or stop

---

## Decision Tree: Multi-Passenger Download Loop

```
FOR EACH PASSENGER IN passengersArray:
  
  If FIRST passenger:
    └─ Download directly (already on print page)
  
  ELSE (P2, P3, P4+):
    
    1. _resetPageForNextPassenger()
    
    2. findBooking({ pnr, lastName })
    
    3. state = _detectSegmentState()
    
    4. ROUTE based on state:
       
       IF state.isClosed:
         ├─ Log: "Check-in window closed for passenger N"
         ├─ Return { successful: [...], failed: [...] }
         └─ STOP LOOP ❌
       
       ELSE IF state.isAlreadyDone:
         ├─ IF state.hasViewBoardingPass:
         │  ├─ Click View Boarding Pass
         │  ├─ Download
         │  └─ Continue to next ✓
         └─ ELSE:
            ├─ Log: "Already done, no pass available"
            ├─ Mark status = 'skipped'
            └─ Continue to next ⚠️
       
       ELSE IF state.hasViewBoardingPass:
         ├─ Click View Boarding Pass
         ├─ Download
         └─ Continue to next ✓
       
       ELSE IF state.hasCheckInButton:
         ├─ _selectPassenger(index)
         ├─ _handleCheckInFlow()
         ├─ Download
         └─ Continue to next ✓
       
       ELSE (CASE 5 - No button):
         ├─ Retry: navigate back → findBooking()
         ├─ Re-detect state
         ├─ If still CASE 5 after retry:
         │  ├─ Mark status = 'error'
         │  ├─ Log error
         │  └─ Continue or STOP (configurable)
         └─ If recovers to known case:
            └─ Follow that case's logic

END FOR

RETURN {
  totalProcessed: count,
  successful: [ {passenger, s3Url, status: 'downloaded'}, ... ],
  failed: [ {passenger, status: 'error/skipped/closed', reason}, ... ],
  partialSuccess: boolean
}
```

---

## Summary Table

| CASE | Detection | Current Action | Multi-Pass Action |
|------|-----------|-----------------|-------------------|
| **1** | `isClosed` | Throw error | Stop loop, return partial |
| **2a** | `isAlreadyDone + hasVBP` | Download via VBP | Download, continue |
| **2b** | `isAlreadyDone + !hasVBP` | Throw error | Skip, continue |
| **3** | `hasViewBoardingPass` | Download via VBP | Download, continue |
| **4** | `hasCheckInButton` | Check-in flow | Select + Check-in + Download |
| **5** | None of above | Retry or throw | Retry or error |

---

## Implementation Requirements

### 1. State Detection (REUSE)
```javascript
const state = await this._detectSegmentState(page, label);
```
✅ Already exists, proven, with 3 retry attempts

### 2. Case Routing (NEW)
```javascript
async routePassengerCase(state, passengerIndex, passengerData) {
  if (state.isClosed) {
    return { action: 'STOP', reason: 'check_in_closed' };
  }
  if (state.isAlreadyDone && state.hasViewBoardingPass) {
    return { action: 'DOWNLOAD', method: 'view_boarding_pass' };
  }
  if (state.isAlreadyDone && !state.hasViewBoardingPass) {
    return { action: 'SKIP', reason: 'no_vbp' };
  }
  if (state.hasViewBoardingPass && !state.isAlreadyDone) {
    return { action: 'DOWNLOAD', method: 'view_boarding_pass' };
  }
  if (state.hasCheckInButton) {
    return { action: 'CHECKIN_THEN_DOWNLOAD', method: 'check_in_form' };
  }
  // CASE 5
  return { action: 'RETRY_OR_ERROR', reason: 'no_button_found' };
}
```

### 3. Download Handler (EXISTING)
- `_clickViewBoardingPass()` - download via View Boarding Pass
- `downloadBoardingPass()` - actual PDF download

### 4. Check-in Handler (EXISTING)
- `_selectPassenger()` - select from accordion
- `_handleCheckInFlow()` - fill form and check-in

### 5. Page Reset (NEW)
- Clear timers, disconnect observers, close stray pages
