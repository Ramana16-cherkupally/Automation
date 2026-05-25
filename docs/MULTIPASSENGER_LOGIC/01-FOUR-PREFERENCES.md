# Four Preferences - Complete Definition

## PREFERENCE 1: Direct Download (Fastest)

**When to use**: Passenger already has boarding pass visible on page

**Condition**: 
- Multiple passengers with boarding passes already generated
- View Boarding Pass button is visible and clickable
- No form filling needed

**What it does**:
```
For each passenger:
  1. Reset browser state
  2. Navigate back to form (findBooking)
  3. Try to click "View Boarding Pass" button
  4. If found and clicked:
     ├─ Page navigates to boarding pass page
     ├─ downloadBoardingPass() called
     └─ S3 upload
  5. If not found:
     └─ Move to PREFERENCE 2 or PREFERENCE 4 (state detection)
```

**Function used**: 
- `_clickViewBoardingPass(page)` → Returns 'boarding_pass', 'check_in_found', or false

**Result return value**:
```javascript
if (clicked === 'boarding_pass') {
  // SUCCESS: boarding pass page opened
  await downloadBoardingPass()
  passengerSuccess = true
}
```

**Speed**: Fastest (1-2 clicks per passenger)

**When NOT to use**: If boarding pass doesn't exist yet

---

## PREFERENCE 2: Check-in Form Flow (Generation)

**When to use**: Boarding passes not generated yet, need to fill form

**Condition**:
- Multiple passengers WITHOUT boarding passes
- Check-in button found on page
- Mobile and email available for form filling

**What it does**:
```
ONE AUTOMATION RUN for ALL passengers:

P1: Fill mobile/email → Click Continue → print.html (P1 pass generated)
P2: Expand accordion → Fill mobile/email → Click Continue → print.html (P2 pass generated)
P3: Expand accordion → Fill mobile/email → Click Continue → print.html (P3 pass generated)
P4: Expand accordion → Fill mobile/email → Click Continue → print.html (P4 pass generated)

Result: ALL passengers checked in, ALL passes generated
Page ends on: print.html (showing last passenger's pass)
```

**Function used**:
- `_handleCheckInFlow(page, mobile, email, passengerStartIndex, passengersArray)`
  - Lines 2793-2873 in index.js
  - Handles accordion expansion for P2+
  - Handles form filling for each passenger
  - Handles step navigation (meals, dangerous goods, seat confirmation, etc.)

**Key steps inside _handleCheckInFlow**:
```
Step 1: Click Check-in button
Step 2: Click "Next" (addon/seat page)
Step 3: Select meals (if required)
...
Step 11.5: Check for meal popup
Step 12: Click dangerous goods checkbox
Step 13: Click "Agree and Continue" button
  → Page navigates to print.html
  → Success log: "BOARDING PASS READY FOR DOWNLOAD"
```

**Success signal**:
```
After Step 13: ✅ "[Step 13] 'Agree and Continue' clicked successfully — BOARDING PASS READY FOR DOWNLOAD"
```

**Result**:
```javascript
// All passengers checked in
// All boarding passes GENERATED
// Page on print.html (last passenger)
// Ready for PREFERENCE 1 to download all
```

**Speed**: Slower (15-30 minutes for multiple passengers)

**Important**: 
- Does NOT download during form submission
- Only GENERATES boarding passes
- Must use PREFERENCE 1 after this to download

---

## PREFERENCE 3: Individual Click Iteration

**When to use**: PREFERENCE 1 & 2 buttons not found

**Condition**:
- View Boarding Pass button not found directly
- Check-in button not found
- But page might have buttons (detection issues)
- Need to manually click for each passenger

**What it does**:
```
For each passenger individually:
  1. Reset browser state
  2. Navigate back to form
  3. Try to find and click View Boarding Pass button
  4. If found:
     ├─ Click it
     └─ downloadBoardingPass()
  5. If not found:
     └─ Try PREFERENCE 4 (state detection)
```

**Function used**:
- `_clickViewBoardingPass(page, retryCount)`
  - Lines 1197-1292 in index.js
  - Has internal 3-retry logic
  - Looks for multiple selector variations

**Difference from PREFERENCE 1**:
```
PREFERENCE 1: 
  └─ Try once, if fails → error

PREFERENCE 3:
  └─ Try multiple times with internal retries
  └─ If still fails → Try PREFERENCE 4
```

**Speed**: Medium (5-10 minutes for multiple passengers)

**When to use**: 
- PREFERENCE 1 failed to find button
- But button might still exist (timing/DOM issues)

---

## PREFERENCE 4: State Detection (Error Handling - LAST RESORT)

**When to use**: ALL preferences above failed

**Condition**:
- No buttons found after PREFERENCE 1, 2, 3 attempts
- Need to classify error for Zoho tagging
- NO RETRY at this level (final classification)

**What it does**:
```
Call _detectSegmentState() to detect page state
Then route to appropriate CASE:
```

**Function used**:
- `_detectSegmentState(page, label, attempt)`
  - Lines 929-1057 in index.js
  - Has internal 3 retries
  - Returns: { isClosed, isAlreadyDone, hasViewBoardingPass, hasCheckInButton }

**The 5 Cases**:

### **CASE 1: Web Check-in CLOSED**
```javascript
if (state.isClosed) {
  // Page shows "checkinClosed" class
  
  Action: STOP loop completely
  Reason: Can't proceed without open window
  Zoho Tag: 'already_checked_in_indigo' or 'web_checkin_closed'
  DB Update: 'pending'
  
  // For THIS and remaining passengers:
  for (let j = currentIndex; j < passengersArray.length; j++) {
    results.failed.push({ status: 'closed' })
  }
  
  return results  // STOP completely
}
```

### **CASE 2a: Already Done + Has View Boarding Pass**
```javascript
if (state.isAlreadyDone && state.hasViewBoardingPass) {
  // Page shows "check-in done" AND button exists
  
  Action: Try clicking View Boarding Pass again
  if (clicked === 'boarding_pass') {
    await downloadBoardingPass()
    passengerSuccess = true
  }
}
```

### **CASE 2b: Already Done + NO View Boarding Pass**
```javascript
if (state.isAlreadyDone && !state.hasViewBoardingPass) {
  // Page shows "check-in done" but NO button
  
  Action: SKIP this passenger (expected outcome)
  Reason: Already checked in, no pass to download
  Zoho Tag: 'already_checked_in_indigo'
  DB Update: 'pending'
  
  continue  // Skip to next passenger
}
```

### **CASE 3: View Boarding Pass Found (state fallback)**
```javascript
if (state.hasViewBoardingPass && !state.isAlreadyDone) {
  // Button found in state detection
  
  Action: Try clicking it again
  if (clicked === 'boarding_pass') {
    await downloadBoardingPass()
    passengerSuccess = true
  }
}
```

### **CASE 4: Check-in Button Found (state fallback)**
```javascript
if (state.hasCheckInButton) {
  // Check-in button found in state detection
  
  Action: Select passenger + fill form
  const selected = await _selectPassengerForDownload(
    passengerIndex,
    passengerName
  )
  
  if (selected) {
    await downloadBoardingPass()
    passengerSuccess = true
  }
}
```

### **CASE 5: No Button Found**
```javascript
// None of the above cases match

Action: Log error
Reason: Unknown page state
Zoho Tag: 'automation_error_indigo'
DB Update: 'pending'

results.failed.push({ status: 'error' })
continue  // Continue to next passenger
```

**Speed**: Very slow (high error handling, no downloads)

**When to use**: 
- All other preferences failed
- Last resort for error classification

**⚠️ CRITICAL**: 
- **NO RETRY at PREFERENCE 4 level**
- Only for error classification
- Just tag Zoho + update DB
- Continue to next passenger

---

## Preference Priority Flowchart

```
For each passenger:
  
  Try PREFERENCE 1 (direct click)
  ├─ Success? → Download ✓
  └─ Fail? → Check PREFERENCE 2 condition
  
  Try PREFERENCE 2 (check-in form)
  ├─ Button found? → Run _handleCheckInFlow() for all passengers
  │  ├─ All passes generated
  │  └─ Go back to PREFERENCE 1 for downloads
  └─ Not found? → Continue
  
  Try PREFERENCE 3 (individual iteration)
  ├─ Button found with retry? → Download ✓
  └─ Not found? → Continue
  
  Try PREFERENCE 4 (state detection)
  ├─ Detect state
  ├─ Route by case (1-5)
  └─ Classify error + Zoho tag + DB update

Continue to next passenger
```

---

## Summary Table

| Preference | Use Case | Speed | Downloads | Retries | When to use |
|-----------|----------|-------|-----------|---------|------------|
| 1 | Direct click | Fast | Yes | Per-passenger | Normal flow |
| 2 | Form fill | Slow | No (just generates) | 3 internal | Passes not generated |
| 3 | Individual retry | Medium | Yes | Per-passenger | PREF 1 failed |
| 4 | State detect | Slowest | No | None | All others failed |

