# Complete Scenarios Cross-Check: CheckIn → Multi-Passenger Download

## Phase 1: CheckIn() - ALL CASES (Lines 3884-4523)

### CASE 1: Web Check-in CLOSED
**Scenario:** Check-in window not open (too early or too late)
```
Input: PNR + LastName
↓
Page shows: "Web Check-in: Closed"
↓
Action: Throw AlreadyCheckedInError (NO retries, NO segment switching)
↓
Result: ✗ End of flow
```
**Retry:** NO (final state)

---

### CASE 2: Check-in Already Done (Boarding Pass Exists)
**Scenario:** Passenger already checked in, boarding pass generated
```
Input: PNR + LastName
↓
Page shows: "Check-in Already Done" + View Boarding Pass button (optional)
↓
Subcase 2a: View Boarding Pass button found
  → Click button
  → Page shows boarding pass
  → Return (downloadBoardingPass handles download)
  
Subcase 2b: View Boarding Pass button NOT found
  → Throw AlreadyCheckedInError (nothing to download)
  
Result: ✓ (if 2a) or ✗ (if 2b)
```
**Retry:** NO (final state)

---

### CASE 3: View Boarding Pass Button Found
**Scenario:** Check-in window open, passenger can view existing pass
```
Input: PNR + LastName
↓
Page shows: "View Boarding Pass" button
↓
Action: Click button
↓
Page navigates to: /checkin/print.html
↓
Result: ✓ Return (downloadBoardingPass handles download)
```
**Retry:** NO (successful, move to download phase)

---

### CASE 4: Check-In Button Found (Seat Not Allocated) — MULTI-PASSENGER
**Scenario:** Seat not allocated, need mobile/email form
```
Input: PNR + LastName + Mobile + Email + PassengersArray
↓
Page shows: "Check In" button
↓
VALIDATION: Mobile AND Email REQUIRED
  ├─ If missing → Throw error
  └─ If present → Proceed
↓
ACTION: _handleCheckInFlow(page, mobile, email, 0, actualPassengersArray)
  │
  ├─ PASSENGER 1:
  │  ├─ Extract form name from page
  │  ├─ Match to passengersArray using 3 strategies:
  │  │  1. Full name word matching
  │  │  2. Exact last_name match
  │  │  3. First + Last name both present
  │  ├─ Fill mobile field
  │  ├─ Fill email field
  │  └─ Click Continue/Agree
  │     Page navigates to /checkin/print.html
  │     P1 boarding pass auto-generated
  │
  ├─ PASSENGER 2:
  │  ├─ Scroll to reveal P2 section (accordion)
  │  ├─ Click accordion header to expand
  │  ├─ Extract form name from expanded section
  │  ├─ Match to passengersArray
  │  ├─ Fill mobile field
  │  ├─ Fill email field
  │  └─ Click Continue
  │     Page navigates to /checkin/print.html (or shows P2 pass)
  │     P2 boarding pass auto-generated
  │
  ├─ PASSENGER 3+: (repeat same as P2)
  │
  └─ Return (all passengers checked-in)

Result: ✓ All passengers checked-in, ALL boarding passes generated
```
**Retry:** YES (3×3 mechanism)
- If form fill fails at any step → Retry entire checkIn()
- If Continue button not found → Retry
- If navigation fails → Retry

---

### CASE 5: No Button Found
**Scenario:** View Boarding Pass button NOT found, Check-in button NOT found
```
Input: PNR + LastName (+ mobile/email if provided)
↓
Page shows: Nothing recognizable
↓
Action: Retry by navigating back to form
  Attempt: 1/3
  → Navigate to /web-check-in.html
  → Strip URL parameters
  → Call findBooking() again
  → Call checkIn() again (fresh attempt)
  
Result: If still fails after 3 attempts → Throw error
```
**Retry:** YES (max 3 attempts total)

---

## Phase 2: DownloadBoardingPass() - CURRENT ARCHITECTURE

### CURRENT: Single Passenger Download
```
Input: OutputDir
↓
Page state: Already on /checkin/print.html with P1 showing
↓
Action: Download P1's boarding pass
  1. Click Download button (3 attempts)
  2. Extract PDF from iframe
  3. Save to file
  4. Upload to S3
  5. Generate filename
↓
Result: ✓ One PDF file
```
**Returns:** FilePath or S3 result

---

## WHAT WE NEED TO ADD: Phase 2 Enhanced - Multi-Passenger Download

### NEW: Multi-Passenger Download Loop
```
Input: OutputDir + PassengersArray
↓
Loop for each passenger in passengersArray:
  
  ┌─ PASSENGER 1 (Index 0):
  │  Page state: Already on /checkin/print.html with P1 showing
  │  ├─ Download P1's boarding pass (lines 4645+)
  │  ├─ Upload to S3
  │  └─ Continue to P2
  │
  ├─ PASSENGER 2+ (Index 1+):
  │  ├─ RESET PAGE STATE (NEW FUNCTION)
  │  │  ├─ Clear timers/intervals
  │  │  ├─ Disconnect MutationObservers
  │  │  └─ Close stray pages
  │  │
  │  ├─ NAVIGATE BACK TO FORM (NEW FUNCTION - using findBooking())
  │  │  ├─ Call findBooking({ pnr, lastName })
  │  │     (This shows ALL passengers again)
  │  │  └─ findBooking() has proven retry logic (3×3)
  │  │
  │  ├─ SELECT SPECIFIC PASSENGER (NEW FUNCTION)
  │  │  ├─ Scroll to reveal accordion section
  │  │  ├─ Click accordion header to expand
  │  │  ├─ Verify passenger name in expanded section
  │  │  └─ [Page now shows this passenger's details]
  │  │
  │  ├─ TRIGGER DOWNLOAD (after passenger selected)
  │  │  ├─ Check-in button will be available
  │  │  ├─ Or View Boarding Pass if already checked-in
  │  │  └─ Follow CASE 4 / CASE 3 logic
  │  │     (But for this specific passenger)
  │  │
  │  ├─ DOWNLOAD P(N)'s boarding pass
  │  ├─ Upload to S3
  │  └─ Continue to P(N+1)
  │
  └─ Return results for ALL passengers

Result: ✓ Multiple PDF files (one per passenger)
Returns: Array of S3 results
```

---

## KEY MAPPING: CheckIn Logic → Download Logic

### How Passengers Are Selected in CheckIn (Lines 2793-2873)

```javascript
// For loop: Each additional passenger
for (let passengerIndex = 1; passengerIndex < passengersArray.length; passengerIndex++) {
  // 1. SCROLL to passenger section
  await page.evaluate(() => window.scrollBy({ top: 280 }));
  
  // 2. CLICK accordion header
  const passengerHeaderSelectors = [
    `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
    `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
    // ... more selectors
  ];
  await page.click(sel);
  
  // 3. EXTRACT passenger name from expanded section
  const formPassengerInfo = await page.evaluate((passengerNum) => {
    const passengerDiv = document.querySelector(`form > div:nth-of-type(${passengerNum})`);
    return { fullName: firstLine.trim() };
  });
  
  // 4. MATCH to our data (3 strategies)
  // 5. FILL mobile + email
}
```

### Same Logic Should Apply in Download (NEW)

**After calling findBooking() which shows all passengers:**
```javascript
async _selectPassenger(passengerIndex, passengerName) {
  const passengerNumber = passengerIndex + 1;
  
  // 1. SCROLL (same as in checkIn)
  await page.evaluate(() => window.scrollBy({ top: 280 }));
  
  // 2. CLICK accordion (same selectors)
  const passengerHeaderSelectors = [
    `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,
    `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,
    // Reuse exact same selectors from checkIn!
  ];
  await page.click(sel);
  
  // 3. EXTRACT & VERIFY
  // 4. (No need to match again, we already know which passenger we want)
}
```

---

## SOLUTION ARCHITECTURE

### 3 New Components Needed:

#### 1. `_resetPageForNextPassenger()` (NEW)
```
Purpose: Clean browser state after P(N) download
Input: None
Actions:
  - Clear timers/intervals
  - Disconnect observers
  - Close extra pages
  - Wait
Output: None (just cleanup)
```

#### 2. `_selectPassenger(passengerIndex)` (NEW)
```
Purpose: Select specific passenger from all-passengers view
Input: passengerIndex (0-based), passengerName (for verification)
Prerequisite: Page must already show all passengers (from findBooking)
Actions:
  - Scroll to passenger section
  - Click accordion to expand
  - Verify passenger name matches expected
Output: None (just selection)
```

#### 3. `Multi-PassengerHandler` CLASS (NEW, SEPARATE FILE)
```
Purpose: Orchestrate the loop through all passengers
Input: passengersArray, pnr, lastName, outputDir
Actions:
  - For each passenger (loop):
    - If first: use existing downloadBoardingPass() logic
    - If 2+:
      - _resetPageForNextPassenger()
      - findBooking() [reuse existing, proven logic]
      - _selectPassenger(index)
      - downloadBoardingPass()
Output: Array of results { passenger, s3Url, status }
```

---

## COMPARISON: What Exists vs What's Needed

| Component | Exists | Reuse | New |
|-----------|--------|-------|-----|
| findBooking() | ✓ (proven) | ✓ (YES!) | |
| checkIn() | ✓ | | (not needed) |
| _handleCheckInFlow() | ✓ | (logic ref) | |
| downloadBoardingPass() | ✓ | (for P1) | (enhance for loop) |
| Page reset | | | ✓ NEW |
| Passenger selection | ✓ (in checkIn) | ✓ (SAME LOGIC) | |
| Multi-pass loop | | | ✓ NEW |

---

## The Genius Insight

**In `checkIn._handleCheckInFlow()`, passengers are selected using ACCORDIONS:**
- Scroll to passenger section
- Click accordion header `form > div:nth-of-type(N) div.skyplus-accordion__header`
- Extract passenger name
- Fill details
- Continue

**When we call `findBooking()` again in the download phase, the page shows the SAME accordion structure!**

So we can literally **reuse the same selectors and logic** to select passengers in the download phase.

---

## Test Scenario to Verify

```
1. Search PNR → Shows all passengers (with accordions)
2. Each accordion has structure: `form > div:nth-of-type(N) div.skyplus-accordion__header`
3. Clicking it expands and shows passenger details
4. We can verify passenger name from expanded section
5. For download phase, we:
   - findBooking() → shows all passengers (accordions)
   - _selectPassenger(2) → clicks accordion 2
   - findCheckInButton() or findViewBoardingPass() → proceed as normal
```

This should work because:
✅ findBooking() is proven (already used everywhere)
✅ Accordion structure is consistent (used in checkIn)
✅ No new untested code, just orchestration
✅ Each retry step uses existing proven methods
