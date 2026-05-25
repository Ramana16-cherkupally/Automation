# Complete Code Review — Understanding All Patterns

After reviewing the entire codebase, here's what I need to understand for implementation:

---

## 1. ERROR POPUP DETECTION & HANDLING

### _detectErrorPopup(page) — Lines 350-401

**Purpose**: Detect and capture error popups/messages on IndiGo pages

**What it detects**:
```javascript
// Modal/dialog/popup elements
[role="dialog"], [role="alertdialog"], [role="alert"]
.modal, .popup, .toast, .alert, .error, .message
[class*="modal"], [class*="popup"], [class*="dialog"], [class*="alert"]
[class*="toast"], [class*="error"], [class*="message"]

// Error text elements
.error-message, .error-text, .validation-error
[class*="error-message"], [class*="error-text"], [class*="validation"]
```

**Returns**:
```javascript
{
  text: "Error message text",
  classes: "modal-class",
  role: "dialog",
  tag: "DIV",
  type: "popup" | "inline-error"
}
// OR null if no error found
```

**Usage in findBooking()** (lines 559-562, 672-677):
- After navigation, check for error popups immediately
- If found: Throw error with message → Retry (non-fatal)
- Invalid credentials errors are thrown and caught as non-retryable

---

## 2. ERROR CLASSIFICATION & RETRYABILITY

### In orchestrator.js (lines 22-37)

```javascript
// INVALID CREDENTIALS (non-retryable, fail immediately)
isInvalidCredentialsError(err) {
  return /error in fetching pnr|pnr.*not found|invalid.*pnr|
          credentials.*rejected|invalid.*details|verify your booking/i.test(msg);
}
// Action: Tag Zoho immediately, don't retry, return { ok: false }

// BOARDING PASS NOT AVAILABLE (retryable, wait for check-in window)
isBoardingPassNotAvailableError(err) {
  return /no boarding pass available|seat not allocated|
          check-in.*closed|web check-in.*not.*open/i.test(msg);
}
// Action: Retry entire booking (max 3 times)

// PASSENGER SELECTION FAILED (retryable, immediate retry)
isPassengerSelectionRetryError(err) {
  return /retry_required|passenger selection failed|
          passenger click might have failed/i.test(msg);
}
// Action: Retry entire booking (max 3 times)
```

### Error Handling Flow in orchestrator.js (lines 324-419)

```
try {
  // Run booking workflow
} catch (err) {
  if (isAlreadyCheckedInError(err)) {
    // Tag Zoho (already_checked_in)
    // Save screenshot
    // Return { ok: true, skipped: true }  ← Expected outcome
  }
  
  if (isInvalidCredentialsError(err)) {
    // Tag Zoho (invalid_credentials)
    // Save screenshot
    // Update DB to PENDING
    // Return { ok: false }  ← Don't retry
  }
  
  if (isPassengerSelectionRetryError(err)) {
    if (retryCount < 3) {
      // Save screenshot
      // Close browser
      // Recursively call runBooking with retryCount++
      return runBooking({ ..., _retryCount: retryCount + 1 })
    }
  }
  
  if (isBoardingPassNotAvailableError(err)) {
    if (retryCount < 3) {
      // Same retry logic as above
      return runBooking({ ..., _retryCount: retryCount + 1 })
    }
  }
  
  // General error: tag Zoho, update DB
  tagZohoDeskTicket(ticketId, errorTags)
  updateBoardingPassPending(ticketId, error.message)
  return { ok: false }
}
```

---

## 3. ZOHO DESK TAGGING

### associateTag(ticketId, tags) — From services/zoho-desk.js

**Usage** (orchestrator.js lines 319, 334, 351, 404):
```javascript
// Success
await associateTag(ticketId, 'boarding-pass-downloaded');

// Error
const errorInfo = tagsForError(err, { stage, airline });
await associateTag(ticketId, errorInfo.tags);  // Can be string or array
```

**tagsForError()** — Converts error message to Zoho tags:
```javascript
// Example mappings:
// "Error in fetching PNR" → 'invalid_pnr_and_lastname'
// "Web check-in is closed" → 'already_checked_in_indigo'
// "form_submission_failed_automation" → 'automation_error_indigo'
```

### For Multi-Passenger, we need:
```javascript
// Per-passenger success
await associateTag(ticketId, 'boarding-pass-downloaded-p1');
await associateTag(ticketId, 'boarding-pass-downloaded-p2');

// Per-passenger failure
const errorInfo = tagsForError(err, { stage: 'download', airline, passenger: 'P3' });
await associateTag(ticketId, errorInfo.tags);
```

---

## 4. DATABASE UPDATES

### updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime)

**Usage** (orchestrator.js lines 299-305):
```javascript
if (ticketId && s3Result?.s3Url) {
  await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);
  // Sets: status = 'downloaded', s3_url = '...', gate = '...', boarding_time = '...'
}
```

### updateBoardingPassPending(ticketId, reason)

**Usage** (orchestrator.js lines 392-397):
```javascript
if (ticketId) {
  await updateBoardingPassPending(ticketId, err.message || 'Check-in failed');
  // Sets: status = 'pending', reason = '...'
}
```

### For Multi-Passenger, we need:
```javascript
// Per-passenger success (P1, P2, P3...)
await updateBoardingPassSuccess(ticketId + '-p1', s3Result, gate, boardingTime);
await updateBoardingPassSuccess(ticketId + '-p2', s3Result, gate, boardingTime);

// Per-passenger failure
await updateBoardingPassPending(ticketId + '-p3', 'Failed after 3 attempts: ...');
```

---

## 5. SCREENSHOT CAPTURE

### _saveFailureScreenshot(runId) — From base-airline.js

**Usage** (orchestrator.js lines 328, 346, 364, 378, 388):
```javascript
await instance._saveFailureScreenshot(runId).catch(() => {});
// Saves screenshot to logs/screenshots/${runId}_*.png
// Non-fatal - always catches errors
```

### For Multi-Passenger errors:
```javascript
// On each passenger failure/retry
await instance._saveFailureScreenshot(`${runId}-p${passengerIndex}-attempt${attempt}`).catch(() => {});
```

---

## 6. HELPER FUNCTIONS ALREADY AVAILABLE

### humanWarmup() — Lines 249-269
- **Purpose**: Simulate human mouse movements and scrolling
- **Usage**: Called before form submission, between navigation steps
- **Needed**: For each passenger's download attempt

### _dismissAddonModals(page, attempt) — Lines 845-890
- **Purpose**: Close add-on/upsell modals (No Thanks, Skip, Cancel buttons)
- **Returns**: None (void)
- **Needed**: After clicking View Boarding Pass (already used in downloadBoardingPass)

### _capturePageSnapshot(page) — Lines 304-316
- **Purpose**: Capture visible page URL, title, text, and error elements
- **Returns**: `{ url, title, text, visibleErrors[] }`
- **Usage**: For logging/diagnostics

### _captureFormErrors(page) — Lines 319-347
- **Purpose**: Extract form-level error messages
- **Returns**: Error text or null
- **Usage**: After form submission failure

### _detectSegmentState(page, label, attempt) — Lines 929-1057
- **Purpose**: Detect page state (isClosed, isAlreadyDone, hasViewBoardingPass, hasCheckInButton)
- **Returns**: State object with flags + passenger count
- **Retries**: 3 attempts internally with 500ms delay
- **Fallback**: Returns all-false state if all attempts fail
- **Needed**: For multi-passenger fallback routing

---

## 7. PARAMETER PRESERVATION SYSTEM

### In checkIn() (lines 3921-3938):
```javascript
// Store original parameters for retry chain
if (!this._checkinRetryDepth || this._checkinRetryDepth === 0) {
  this._originalParams.checkIn = {
    seatPreference,
    isGoingJourney,
    isReturnJourney,
    passenger,
    passengersArray: actualPassengersArray  // 🔴 CRITICAL: Full array stored
  };
}
```

### In retry calls (lines 4126, 4515):
```javascript
// Pass full passengersArray to preserve all passengers
return this.checkIn({
  seatPreference, isGoingJourney, isReturnJourney, passenger,
  mobile, email,
  passengersArray: actualPassengersArray  // All passengers preserved
});
```

### For Multi-Passenger Download, we should:
```javascript
// Store per-passenger state
this._currentPassengerIndex = passengerIndex;
this._currentPassengerData = passengerData;
this._downloadAttempt = attempt;

// If retry needed for specific passenger
return this.multiPassengerDownloadLoop(
  passengersArray,
  outputDir
);
// OR individually retry that passenger's download
```

---

## 8. RETRY MECHANISMS ACROSS LAYERS

### Layer 1: findBooking() — 3 attempts per submission (lines 479-773)
- **Attempt 1**: Check page state, fill form, submit
- **Attempt 2-3**: Navigate to clean URL, validate fields, fill form, submit
- **Invalid credentials**: Throw immediately (non-retryable)
- **Other errors**: Retry with delay (1000ms for popups, 3000+ms for form errors)

### Layer 2: checkIn() — 3×3 retry mechanism (lines 3945-3954)
- **Outer attempts**: 3 total (initial + 2 retries) via _checkinRetryCount
- **Inner**: findBooking() has 3 attempts each time
- **Total**: Max 9 form submission attempts across 3 outer checkIn retries

### Layer 3: Orchestrator — 3 end-to-end retries (lines 99, 362-381)
- **For boarding pass unavailable**: Retry entire runBooking() up to 3 times
- **For passenger selection failed**: Same retry logic
- **For invalid credentials**: Don't retry

### For Multi-Passenger Download, we need:
```javascript
// Per-passenger: 3 attempts
for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    // Reset + findBooking + detect + route + download
  } catch (e) {
    if (isCriticalError(e)) break;  // Don't retry
    if (attempt < 3) retry();        // Try again
  }
}

// After passenger fails: Update Zoho/DB immediately
// Don't retry at orchestrator level (multi-passenger handled internally)
```

---

## 9. RANDOM DELAYS FOR ANTI-BOT EVASION

### randomDelay(min, max) — Used throughout:
```javascript
// Examples from code:
await randomDelay(1500, 2500);   // Between major steps
await randomDelay(500, 1000);    // Between minor steps
await randomDelay(300, 700);     // Between field fills
await randomDelay(100, 260);     // Between keystrokes in _humanType()
```

**For multi-passenger loop**:
```javascript
// After downloading P1, before resetting for P2
await randomDelay(2000, 3500);

// After reset, before findBooking for P2
await randomDelay(1000, 2000);

// Between retry attempts for same passenger
await randomDelay(2000, 3000);
```

---

## 10. WHAT NOT TO DO

### ❌ Don't:
1. **Skip error popup detection** — Akamai sends errors that look like legitimate page elements
2. **Detect state before trying action** — Try action first, only detect state on fallback
3. **Retry on AlreadyCheckedInError** — This is expected, not an error to retry
4. **Use synchronous delays** — Always use randomDelay() for anti-bot evasion
5. **Capture screenshots with errors** — Always `.catch(() => {})` to keep flow running
6. **Forget passengersArray in recursion** — Parameter preservation is critical
7. **Update Zoho/DB in try block** — Do it AFTER the attempt result is known
8. **Mix retries at multiple levels** — Clear separation: findBooking (3) → checkIn (3) → orchestrator (3)

### ✓ Do:
1. **Try actions directly first** — _clickViewBoardingPass() for every passenger
2. **Detect state only on failure** — When button not found
3. **Tag Zoho after attempt finishes** — Per-passenger tagging immediately
4. **Log everything for diagnostics** — Screenshots, errors, state, decisions
5. **Handle errors as expected outcomes** — AlreadyCheckedInError is normal
6. **Use helper functions** — humanWarmup(), _dismissAddonModals(), etc.
7. **Preserve parameters through retries** — passengersArray is critical
8. **Separate success from failure paths** — Clear branching logic

---

## 11. IMPLEMENTATION CHECKLIST

For multi-passenger download loop, I need:

✓ **Error Detection**:
  - [ ] Detect error popups via _detectErrorPopup()
  - [ ] Classify errors (invalid credentials, temporary, etc.)
  - [ ] Decide retry vs skip vs stop based on error type

✓ **State Detection**:
  - [ ] Call _detectSegmentState() only when button not found
  - [ ] Route to appropriate handler (CASE 1-5)

✓ **Zoho Tagging**:
  - [ ] Tag per passenger (success or failure with reason)
  - [ ] Use proper error tags from tagsForError()

✓ **Database Updates**:
  - [ ] Update per passenger after attempt completes
  - [ ] Success: updateBoardingPassSuccess()
  - [ ] Failure: updateBoardingPassPending()

✓ **Screenshots**:
  - [ ] Capture on critical errors (non-fatal)
  - [ ] Name with passenger index and attempt number

✓ **Retry Logic**:
  - [ ] 3 attempts per passenger independently
  - [ ] Break/continue based on result
  - [ ] After 3 attempts: Update Zoho/DB, move to next passenger

✓ **Human-Like Behavior**:
  - [ ] randomDelay() between steps
  - [ ] humanWarmup() at appropriate points
  - [ ] _dismissAddonModals() after navigation

---

## Ready to Implement?

I've reviewed:
- ✓ checkIn() architecture (lines 3884-4523)
- ✓ findBooking() with retries (lines 445-773)
- ✓ Error detection (lines 350-401)
- ✓ Helper functions (lines 249-890)
- ✓ State detection (lines 929-1057)
- ✓ Orchestrator error handling (lines 22-419)
- ✓ Database patterns (updateBoardingPassSuccess, updateBoardingPassPending)
- ✓ Zoho tagging (associateTag, tagsForError)

**Confirm I should proceed with implementation?**

