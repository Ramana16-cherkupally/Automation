# 4-Preference Architecture — Code Analysis

## PREFERENCE 1: Download All (Already Generated Passes)

**Condition**: Multiple passengers, ALL have boarding passes already generated

**What it does**: Download one-by-one with 3 retries each

**Existing Code Used**:

### Function: `downloadBoardingPass(outputDir)` — Lines 4645+
```javascript
async downloadBoardingPass({ outputDir }) {
  // Current: Handles SINGLE passenger download
  // - Dismisses add-on modals
  // - Validates print.html page
  // - Monitors network for PDF response
  // - Extracts PDF from iframe
  // - Uploads to S3
  // - Returns S3 result
}
```

**Current limitation**: Works for P1 only (already on print.html)

**What we need to build**:
```javascript
async multiPassengerDownloadLoop_Preference1(passengersArray, outputDir) {
  // P1: Direct download (already on print.html)
  await downloadBoardingPass({ outputDir });
  
  // P2+: For each passenger (3 retries per passenger)
  for (let i = 1; i < passengersArray.length; i++) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await _resetPageForNextPassenger();
        await findBooking({ pnr, lastName });  // Show all passengers
        
        // TRY: Click View Boarding Pass directly (no state check upfront)
        const clicked = await _clickViewBoardingPass(page);
        
        if (clicked === 'boarding_pass') {
          await downloadBoardingPass({ outputDir });  // Reuse existing function
          results.successful.push({ passenger: passengersArray[i] });
          break;  // Success, exit retry loop
        }
        
        // If failed, will retry or go to PREFERENCE 2/4
      } catch (e) {
        // Retry or error
      }
    }
    
    // After passenger done: Tag Zoho + Update DB
    await associateTag(ticketId, 'boarding-pass-downloaded-p${i}');
    await updateBoardingPassSuccess(ticketId, s3Result);
  }
}
```

---

## PREFERENCE 2: Check-In Flow (Generate Passes)

**Condition**: Multiple passengers, boarding passes NOT generated OR can't click

**What it does**: Run check-in form for ALL passengers, then go back to PREFERENCE 1

**Existing Code Used**:

### Function: `_handleCheckInFlow(page, mobile, email, 0, passengersArray)` — Lines 2793-2873

This is the EXISTING multi-passenger check-in logic! Let me show what it does:

```javascript
async _handleCheckInFlow(page, mobile, email, passengerStartIndex, passengersArray) {
  // PASSENGER 1: (lines 2745-2792)
  // - Extract form name
  // - Match to passengersArray[0]
  // - Fill mobile + email
  // - Click Continue → Navigates to print.html with P1 pass
  
  // PASSENGER 2+: (lines 2793-2873)
  for (let passengerIndex = 1; passengerIndex < passengersArray.length; passengerIndex++) {
    const passengerNumber = passengerIndex + 1;  // 2, 3, 4...
    const passengerData = passengersArray[passengerIndex];
    const { name, mobile: pMobile, email: pEmail } = passengerData;
    
    // STEP 1: Scroll to reveal section (line 2803-2806)
    await page.evaluate(() => window.scrollBy({ top: 280, behavior: 'smooth' }));
    
    // STEP 2: Click accordion header to expand (line 2828-2845)
    // Selectors: form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container
    await page.click(accordionSelector);
    
    // STEP 3: Extract passenger name from expanded section (line 2860-2873)
    const formPassengerInfo = await page.evaluate((passengerNum) => {
      const passengerDiv = document.querySelector(`form > div:nth-of-type(${passengerNum})`);
      const lines = passengerDiv.innerText.split('\n');
      return { fullName: lines[0].trim(), ... };
    });
    
    // STEP 4: Match form name to OUR data (3 strategies) (line 2884-2942)
    // Strategy 1: Full name word matching
    // Strategy 2: Exact last_name match
    // Strategy 3: First + Last name both present
    let matchedPassenger = null;
    // ... matching logic ...
    
    // STEP 5: Fill mobile field (matched passenger's mobile)
    // STEP 6: Fill email field (matched passenger's email)
    // STEP 7: Click Continue → Auto-submits form → Navigates to print.html with P(N) pass
  }
}
```

**Key insight**: After each `Click Continue`, page navigates to print.html showing that passenger's boarding pass ✓

**What we need to build**:

```javascript
async multiPassengerDownloadLoop_Preference2() {
  // CASE: Check-in button found, need to fill mobile/email
  
  // Use EXISTING _handleCheckInFlow()
  // This fills all passengers (P1, P2, P3...) one-by-one
  await _handleCheckInFlow(page, mobile, email, 0, actualPassengersArray);
  
  // After _handleCheckInFlow succeeds:
  // - All passengers have boarding passes generated ✓
  // - Page is on print.html showing last passenger's pass
  
  // NOW: Back to PREFERENCE 1
  // Call multiPassengerDownloadLoop_Preference1()
  // Download all passengers' passes (now they exist)
}
```

**Flow after Preference 2**:
```
Before: P1, P2, P3 have NO boarding passes
  ↓
Run _handleCheckInFlow() for all passengers:
  P1: Fill mobile/email → Click Continue → print.html (P1 pass generated) ✓
  P2: Scroll, expand accordion, fill mobile/email → Click Continue → print.html (P2 pass generated) ✓
  P3: Scroll, expand accordion, fill mobile/email → Click Continue → print.html (P3 pass generated) ✓
  ↓
After: P1, P2, P3 ALL have boarding passes ✓
  ↓
Back to PREFERENCE 1:
  Download P1, P2, P3 one-by-one
```

---

## PREFERENCE 3: Click View Boarding Pass (Download Iteration)

**Condition**: If PREFERENCE 1 & 2 not found

**What it does**: Loop through all passengers, click View Boarding Pass for each

**Existing Code Used**:

### Function: `_clickViewBoardingPass(page, retryCount)` — Lines 1197-1292

```javascript
async _clickViewBoardingPass(page, retryCount = 0) {
  const maxRetries = 3;
  
  // STEP 1: Look for View Boarding Pass buttons (lines 1229-1268)
  for (let i = 0; i < viewBoardingPassSelectors.length; i++) {
    const sel = viewBoardingPassSelectors[i];
    const elem = await page.$(sel);
    if (elem) {
      // Found View Boarding Pass button
      await page.click(sel);
      await page.waitForNavigation({ waitUntil: 'networkidle2' });
      return 'boarding_pass';  // ← SUCCESS
    }
  }
  
  // STEP 2: Look for Check-in buttons (lines 1271-1281)
  for (let i = 0; i < checkInSelectors.length; i++) {
    const sel = checkInSelectors[i];
    const elem = await page.$(sel);
    if (elem) {
      // Found Check-in button (don't click)
      return 'check_in_found';  // ← PREFERENCE 2 case
    }
  }
  
  // STEP 3: Neither found, retry (lines 1284-1288)
  if (retryCount < maxRetries) {
    await randomDelay(800, 1200);
    return this._clickViewBoardingPass(page, retryCount + 1);  // Recursively retry
  }
  
  return false;  // ← All attempts failed
}
```

**What we need to build**:

```javascript
async multiPassengerDownloadLoop_Preference3(passengersArray, outputDir) {
  // Loop: For each passenger (P1, P2, P3...)
  
  for (let i = 0; i < passengersArray.length; i++) {
    const passengerIndex = i;
    
    try {
      // For P2+: Navigate back and show all passengers
      if (i > 0) {
        await _resetPageForNextPassenger();
        await findBooking({ pnr, lastName });
      }
      
      // TRY: Click View Boarding Pass for this passenger
      const clicked = await _clickViewBoardingPass(page);
      
      if (clicked === 'boarding_pass') {
        // Already on boarding pass page
        await downloadBoardingPass({ outputDir });
        results.successful.push({ passenger: passengersArray[i] });
        
        // Tag Zoho + Update DB
        await associateTag(ticketId, `boarding-pass-downloaded-p${i}`);
        await updateBoardingPassSuccess(ticketId, s3Result);
      } else if (clicked === 'check_in_found') {
        // Found check-in button instead → Go to PREFERENCE 2
        throw new Error('check_in_button_found_go_to_preference2');
      } else {
        // Neither found → Go to PREFERENCE 4
        throw new Error('no_button_found_go_to_preference4');
      }
    } catch (e) {
      results.failed.push({ passenger: passengersArray[i], reason: e.message });
      await associateTag(ticketId, `boarding-pass-failed-p${i}`);
      await updateBoardingPassPending(ticketId, e.message);
    }
  }
}
```

---

## PREFERENCE 4: State Detection (Error Handling)

**Condition**: If PREFERENCE 1, 2, 3 all not found

**What it does**: Detect state for error classification, NO RETRY

**Existing Code Used**:

### Function: `_detectSegmentState(page, label)` — Lines 929-1057

```javascript
async _detectSegmentState(page, label, attempt = 1) {
  const state = await page.evaluate(() => {
    // isClosed: Element with 'checkinClosed' class
    const isClosed = Array.from(document.querySelectorAll('[class*="checkin-status"]'))
      .some(el => el.className.includes('checkinClosed'));
    
    // isAlreadyDone: Page text contains "check-in done" or "boarding pass generated"
    const cardText = document.body.innerText || '';
    const isAlreadyDone = /check-?in\s+done/i.test(cardText) || 
                          /boarding\s+pass\s+generated/i.test(cardText);
    
    // hasViewBoardingPass: Button text contains "View Boarding Pass"
    const hasViewBoardingPass = Array.from(document.querySelectorAll('button, a'))
      .some(el => /view\s+boarding\s+pass/i.test(el.innerText || ''));
    
    // hasCheckInButton: Button text contains "Check-in"
    const hasCheckInButton = Array.from(document.querySelectorAll('button, a'))
      .some(el => /check-?in\b/i.test(el.innerText || ''));
    
    return { isClosed, isAlreadyDone, hasViewBoardingPass, hasCheckInButton };
  });
  
  // Internal retries: 3 attempts (line 1049-1052)
  // If all fail: Returns all-false state (line 1055)
  return state;
}
```

**What we need to build**:

```javascript
async multiPassengerDownloadLoop_Preference4(passengersArray, outputDir) {
  // LAST RESORT: No buttons found, detect state for error classification
  
  const state = await _detectSegmentState(page, 'preference4-fallback');
  
  // CASE 1: Web Check-in CLOSED
  if (state.isClosed) {
    const errorInfo = tagsForError(
      new Error('Web check-in is closed'),
      { stage: 'download', airline: 'indigo' }
    );
    
    // For ALL remaining passengers
    for (let i = currentPassengerIndex; i < passengersArray.length; i++) {
      await associateTag(ticketId, errorInfo.tags);  // Tag Zoho
      await updateBoardingPassPending(ticketId, 'Web check-in closed');
      results.failed.push({ 
        passenger: passengersArray[i], 
        status: 'closed',
        reason: 'Web check-in window closed'
      });
    }
    
    return results;  // STOP completely, don't continue loop
  }
  
  // CASE 2: Already Done but no button
  if (state.isAlreadyDone && !state.hasViewBoardingPass) {
    const errorInfo = tagsForError(
      new Error('Already checked-in but no View Boarding Pass'),
      { stage: 'download', airline: 'indigo' }
    );
    
    await associateTag(ticketId, errorInfo.tags);
    await updateBoardingPassPending(ticketId, 'Already checked-in, no pass available');
    results.failed.push({
      passenger: passengersArray[currentPassengerIndex],
      status: 'skipped',
      reason: 'Already checked-in but no View Boarding Pass'
    });
    
    // Continue to next passenger (not critical error)
    continue;
  }
  
  // OTHER ERRORS: Unknown state
  const errorInfo = tagsForError(
    new Error('Unknown page state'),
    { stage: 'download', airline: 'indigo' }
  );
  
  await associateTag(ticketId, errorInfo.tags);
  await updateBoardingPassPending(ticketId, 'Unknown page state');
  results.failed.push({
    passenger: passengersArray[currentPassengerIndex],
    status: 'error',
    reason: 'Unknown page state - cannot proceed'
  });
}
```

**🔴 CRITICAL: NO RETRY at this level** — Just error classification and Zoho tagging

---

## COMPLETE FLOW DIAGRAM

```
multiPassengerDownloadLoop() {
  
  FOR each passenger P1, P2, P3...:
    FOR attempt 1-3:
      
      ├─ PREFERENCE 1: Direct try
      │  └─ _clickViewBoardingPass()
      │     ├─ If 'boarding_pass': downloadBoardingPass() → SUCCESS ✓
      │     ├─ If 'check_in_found': → Go to PREFERENCE 2
      │     └─ If false: → Continue (will retry or go to PREFERENCE 3/4)
      │
      ├─ PREFERENCE 2: Check-in flow (if not generated)
      │  └─ _handleCheckInFlow() for all passengers
      │     ├─ Fill mobile/email for each
      │     ├─ Click Continue → print.html for each
      │     ├─ All passes generated ✓
      │     └─ After: Go back to PREFERENCE 1
      │
      ├─ PREFERENCE 3: Download iteration (if PREFERENCE 1 can't find button)
      │  └─ _clickViewBoardingPass() for each passenger
      │     ├─ Click View Boarding Pass
      │     ├─ downloadBoardingPass()
      │     └─ Continue to next
      │
      └─ PREFERENCE 4: State detection error (if all above fail)
         └─ _detectSegmentState()
            ├─ if isClosed: STOP loop completely
            ├─ if isAlreadyDone + !hasVBP: SKIP this passenger, continue
            └─ else: ERROR, tag Zoho, continue or stop
    
    END FOR (3 attempts)
    
    ├─ On SUCCESS: Tag Zoho + Update DB → Continue to P2
    └─ On FAILURE: Tag Zoho + Update DB → Continue to P2
}
```

---

## IMPLEMENTATION STRUCTURE

```javascript
// MAIN LOOP
async multiPassengerDownloadLoop(passengersArray, outputDir) {
  
  // P1: Special case (already on print.html after checkIn)
  await downloadBoardingPass({ outputDir });
  
  // P2+: Standard case (need to navigate back, select, download)
  for (let passengerIndex = 1; passengerIndex < passengersArray.length; passengerIndex++) {
    let passengerSuccess = false;
    
    // 3 attempts per passenger
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // Reset browser state
        await _resetPageForNextPassenger();
        
        // Show all passengers
        await findBooking({ pnr, lastName });
        
        // TRY PREFERENCE 1: Direct action
        const clicked = await _clickViewBoardingPass(page);
        
        if (clicked === 'boarding_pass') {
          // SUCCESS: Download and exit retry loop
          await downloadBoardingPass({ outputDir });
          passengerSuccess = true;
          break;
        }
        
        if (clicked === 'check_in_found') {
          // PREFERENCE 2: Check-in flow
          // Handle check-in for this passenger or all?
          // Decision point...
        }
        
        if (clicked === false && attempt === 3) {
          // PREFERENCE 4: State detection (last attempt only)
          const state = await _detectSegmentState(page, `p${passengerIndex}-attempt${attempt}`);
          // Route based on state...
        }
        
      } catch (e) {
        if (attempt === 3) {
          passengerSuccess = false;
          lastError = e;
        }
      }
    }
    
    // After 3 attempts: Update Zoho + DB
    if (passengerSuccess) {
      await associateTag(ticketId, 'boarding-pass-downloaded');
      await updateBoardingPassSuccess(ticketId, s3Result);
    } else {
      await associateTag(ticketId, 'boarding-pass-failed');
      await updateBoardingPassPending(ticketId, lastError.message);
    }
  }
}
```

---

## KEY REALIZATIONS

✅ **PREFERENCE 1 & 3**: Use existing `downloadBoardingPass()` → Reusable
✅ **PREFERENCE 2**: Use existing `_handleCheckInFlow()` → Already handles all passengers!
✅ **PREFERENCE 4**: Use existing `_detectSegmentState()` → For error classification only
✅ **No retry at PREFERENCE 4 level** — Just error reporting

**The genius**: We're not building new logic, we're ORCHESTRATING existing functions in the right order with proper per-passenger error handling!

