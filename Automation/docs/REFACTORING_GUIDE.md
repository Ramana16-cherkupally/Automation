# IndiGo Automation Refactoring Guide

**Date**: 2026-05-28  
**Goal**: Separate 8,100-line `index.js` into modular files for better readability and maintainability  
**Approach**: Create NEW modular structure, keep OLD `index.js` as reference backup

---

## Overview

### Current Problem
- Single file: `src/airlines/indigo/index.js` with 8,100 lines
- Difficult to understand entire codebase
- Hard to find specific logic (passenger matching, error detection, etc.)
- Not modular - all code in one place

### Solution
- Break into **27 modular files** organized by responsibility
- Keep **exact same functionality** - no code changes, just reorganization
- Keep **original file as reference** for comparison and rollback
- Test **after each step** to ensure nothing breaks

### Why This Will Work
1. ✅ JavaScript `.bind(this)` preserves instance context
2. ✅ No code deleted - just moved to separate files
3. ✅ Tests catch any issues immediately
4. ✅ Can rollback anytime by reverting to original

---

## File Structure Plan

### Current Structure
```
src/airlines/indigo/
└── index.js (8,100 lines - KEEP AS REFERENCE)
```

### New Structure
```
src/airlines/indigo/
├── index.js.reference              (ORIGINAL FILE - BACKUP)
├── index.js                        (NEW - imports all modules)
├── errors.js                       (Custom error classes)
│
├── constants/
│   ├── error-patterns.js           (INDIGO_PNR_ERROR_RE, etc)
│   ├── selectors.js                (CSS selectors, aria labels)
│   ├── timeouts.js                 (Wait times, delays)
│   └── messages.js                 (Error messages, patterns)
│
├── browser-setup/
│   ├── initialization.js           (openSite)
│   ├── ad-blocking.js              (_setupAdBlocking)
│   ├── viewport.js                 (_realViewport)
│   └── human-warmup.js             (humanWarmup)
│
├── page-utils/
│   ├── snapshots.js                (_capturePageSnapshot)
│   ├── button-detection.js         (_captureAvailableButtons)
│   ├── form-errors.js              (_captureFormErrors)
│   └── boarding-pass-buttons.js    (_clickViewBoardingPass)
│
├── interactions/
│   ├── typing-interactions.js      (_humanType)
│   ├── click-interactions.js       (_humanClick, clickFirst, tryClick)
│   ├── form-interactions.js        (findAndType)
│   ├── navigation.js               (_moveToElement)
│   └── journey-switching.js        (_clickReturnJourney, _switchToOtherSegment)
│
├── strategies/
│   ├── error-detection.js          (_detectErrorPopup)
│   ├── modal-handling.js           (_dismissAddonModals)
│   ├── segment-detection.js        (_detectSegmentState)
│   └── passenger-matching.js       (Passenger matching logic - 4 strategies)
│
├── steps/
│   ├── step-1-find-booking.js      (findBooking function - 400 lines)
│   ├── step-2-check-in-routing.js  (checkIn function - 880 lines)
│   ├── step-3-form-filling.js      (_handleCheckInFlow function - 3,400 lines)
│   └── step-4-download.js          (downloadBoardingPass + helpers)
│
└── pdf-generation/
    ├── pdf-generator.js            (_downloadBoardingPassPDF)
    ├── file-naming.js              (_generatePdfFileName)
    ├── single-passenger.js         (_downloadSinglePassengerBoardingPass)
    └── s3-upload.js                (_uploadBoardingPassToS3)
```

---

## How This Works Technically

### The Binding Pattern

**BEFORE** (Current - all in one class):
```javascript
class IndigoAirline extends BaseAirline {
  async findBooking({ pnr, lastName }) {
    this.logger.info(...);
    await this.page.goto(...);
  }
}

// Usage
const airline = new IndigoAirline(opts);
await airline.findBooking({ pnr: 'N63MRV', lastName: 'Molla' });
```

**AFTER** (New - modular with binding):
```javascript
// step-1-find-booking.js
async function findBooking({ pnr, lastName }) {
  this.logger.info(...);      // ← this = IndigoAirline instance
  await this.page.goto(...);  // ← this.page available
}
module.exports = findBooking;

// index.js
class IndigoAirline extends BaseAirline {
  constructor(opts) {
    super(opts);
    // Bind extracted methods to this instance
    this.findBooking = require('./steps/step-1-find-booking').bind(this);
  }
}

// Usage - EXACT SAME AS BEFORE
const airline = new IndigoAirline(opts);
await airline.findBooking({ pnr: 'N63MRV', lastName: 'Molla' });  // ✅ Works!
```

### Why `.bind(this)` Is Critical

When you extract a method, it loses its context. `.bind(this)` restores it:

```javascript
// ❌ WITHOUT bind - this is undefined
const extracted = someObject.method;
extracted();  // Error: Cannot read property 'page' of undefined

// ✅ WITH bind - this is the original object
const bound = someObject.method.bind(someObject);
bound();  // Works! this = someObject
```

### What Still Works After Refactoring

| What | Why | Example |
|------|-----|---------|
| `this.logger` | Bound to instance | `this.logger.info(...)` ✅ |
| `this.page` | Bound to instance | `await this.page.goto(...)` ✅ |
| `this.browser` | Bound to instance | `await this.browser.close()` ✅ |
| Method calls | All bound to same instance | `await this._dismissAddonModals()` ✅ |
| Imports | Node.js require works across files | `const { REGEX } = require('./constants')` ✅ |
| Error handling | try/catch blocks unchanged | `try { ... } catch(e) { ... }` ✅ |
| Async/await | Fully preserved | `async function() { await ... }` ✅ |

---

## Implementation Strategy

### Phase 1: Preparation
1. Rename current file: `index.js` → `index.js.reference`
2. Create folder structure (constants/, browser-setup/, etc.)

### Phase 2: Extract & Test (13 Steps)

Each step follows this pattern:
```
1. Create new file with extracted code
2. Update new index.js to import and bind
3. Run: npm run checkin-from-users
4. Verify: Logs, S3 uploads, PDFs match baseline
5. Mark step complete
6. Proceed to next step
```

---

## Step-by-Step Implementation

### STEP 1: Extract Constants (ZERO RISK)

**Files to create:**
- `src/airlines/indigo/constants/error-patterns.js`
- `src/airlines/indigo/errors.js`

**From index.js.reference, copy:**

```javascript
// errors.js
class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}
module.exports = AlreadyCheckedInError;
```

```javascript
// constants/error-patterns.js
module.exports = {
  INDIGO_PNR_ERROR_RE: /error in fetching pnr/i
};
```

**Update new index.js:**
```javascript
const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');
const AlreadyCheckedInError = require('./errors');
const { INDIGO_PNR_ERROR_RE } = require('./constants/error-patterns');

class IndigoAirline extends BaseAirline {
  constructor(opts) {
    super(opts);
    // Import and bind methods here (will add in next steps)
  }
  // ... rest of class
}
```

**Test:**
```bash
cd Automation
npm run checkin-from-users
# ✅ Should work exactly like before
```

**Verify:**
- ✅ Command runs without errors
- ✅ Logs appear in console
- ✅ Boarding passes download
- ✅ S3 uploads succeed

---

### STEP 2: Extract Simple Leaf Methods (LOW RISK)

**Files to create:**
- `src/airlines/indigo/browser-setup/viewport.js`
- `src/airlines/indigo/browser-setup/human-warmup.js`
- `src/airlines/indigo/page-utils/snapshots.js`
- `src/airlines/indigo/pdf-generation/file-naming.js`

**From index.js.reference, extract:**

```javascript
// browser-setup/viewport.js
async function _realViewport() {
  // Copy lines 273-280 from index.js.reference
}
module.exports = _realViewport;
```

```javascript
// browser-setup/human-warmup.js
async function humanWarmup() {
  // Copy lines 250-272 from index.js.reference
}
module.exports = humanWarmup;
```

```javascript
// page-utils/snapshots.js
async function _capturePageSnapshot(page) {
  // Copy lines 305-319 from index.js.reference
}
module.exports = _capturePageSnapshot;
```

```javascript
// pdf-generation/file-naming.js
function _generatePdfFileName(outputDir) {
  // Copy lines 5852-5903 from index.js.reference
}
module.exports = _generatePdfFileName;
```

**Update new index.js constructor:**
```javascript
constructor(opts) {
  super(opts);
  this._realViewport = require('./browser-setup/viewport').bind(this);
  this.humanWarmup = require('./browser-setup/human-warmup').bind(this);
  this._capturePageSnapshot = require('./page-utils/snapshots').bind(this);
  this._generatePdfFileName = require('./pdf-generation/file-naming').bind(this);
}
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before
```

---

### STEP 3: Extract Page Utilities (LOW RISK)

**Files to create:**
- `src/airlines/indigo/page-utils/form-errors.js`
- `src/airlines/indigo/page-utils/button-detection.js`
- `src/airlines/indigo/browser-setup/ad-blocking.js`

**From index.js.reference, extract:**

```javascript
// page-utils/form-errors.js
async function _captureFormErrors(page) {
  // Copy lines 320-350 from index.js.reference
}
module.exports = _captureFormErrors;
```

```javascript
// page-utils/button-detection.js
async function _captureAvailableButtons(page) {
  // Copy lines 979-999 from index.js.reference
}
module.exports = _captureAvailableButtons;
```

```javascript
// browser-setup/ad-blocking.js
async function _setupAdBlocking(page) {
  // Copy lines 217-249 from index.js.reference
}
module.exports = _setupAdBlocking;
```

**Update new index.js constructor:**
```javascript
this._captureFormErrors = require('./page-utils/form-errors').bind(this);
this._captureAvailableButtons = require('./page-utils/button-detection').bind(this);
this._setupAdBlocking = require('./browser-setup/ad-blocking').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before
```

---

### STEP 4: Extract Interaction Methods (MEDIUM RISK)

**Files to create:**
- `src/airlines/indigo/interactions/typing-interactions.js`
- `src/airlines/indigo/interactions/click-interactions.js`
- `src/airlines/indigo/interactions/navigation.js`

**From index.js.reference, extract:**

```javascript
// interactions/typing-interactions.js
async function _humanType(value) {
  // Copy lines 298-304 from index.js.reference
}
module.exports = _humanType;
```

```javascript
// interactions/click-interactions.js
async function _humanClick(el) {
  // Copy lines 281-297 from index.js.reference
}

async function clickFirst(selectors, label) {
  // Copy lines 877-895 from index.js.reference
}

async function tryClick(selectors) {
  // Copy lines 896-915 from index.js.reference
}

module.exports = { _humanClick, clickFirst, tryClick };
```

```javascript
// interactions/navigation.js
async function _moveToElement(page, sel) {
  // Copy lines 965-978 from index.js.reference
}
module.exports = _moveToElement;
```

**Update new index.js constructor:**
```javascript
this._humanType = require('./interactions/typing-interactions').bind(this);
const { _humanClick, clickFirst, tryClick } = require('./interactions/click-interactions');
this._humanClick = _humanClick.bind(this);
this.clickFirst = clickFirst.bind(this);
this.tryClick = tryClick.bind(this);
this._moveToElement = require('./interactions/navigation').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before
```

---

### STEP 5: Extract Form Interactions (MEDIUM RISK)

**Files to create:**
- `src/airlines/indigo/interactions/form-interactions.js`

**From index.js.reference, extract:**

```javascript
// interactions/form-interactions.js
async function findAndType(selectors, value, label, attempt = 1) {
  // Copy lines 847-876 from index.js.reference
}
module.exports = findAndType;
```

**Update new index.js constructor:**
```javascript
this.findAndType = require('./interactions/form-interactions').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before - form filling should work
```

---

### STEP 6: Extract Strategy Methods (MEDIUM RISK)

**Files to create:**
- `src/airlines/indigo/strategies/error-detection.js`
- `src/airlines/indigo/strategies/modal-handling.js`

**From index.js.reference, extract:**

```javascript
// strategies/error-detection.js
async function _detectErrorPopup(page) {
  // Copy lines 351-445 from index.js.reference
}
module.exports = _detectErrorPopup;
```

```javascript
// strategies/modal-handling.js
async function _dismissAddonModals(page, attempt = 1) {
  // Copy lines 916-964 from index.js.reference
}
module.exports = _dismissAddonModals;
```

**Update new index.js constructor:**
```javascript
this._detectErrorPopup = require('./strategies/error-detection').bind(this);
this._dismissAddonModals = require('./strategies/modal-handling').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before - error detection should work
```

---

### STEP 7: Extract Journey Switching Methods (MEDIUM RISK)

**Files to create:**
- `src/airlines/indigo/interactions/journey-switching.js`
- `src/airlines/indigo/page-utils/boarding-pass-buttons.js`

**From index.js.reference, extract:**

```javascript
// interactions/journey-switching.js
async function _clickReturnJourney(page) {
  // Copy lines 1133-1233 from index.js.reference
}

async function _switchToOtherSegment(page, attempt = 1) {
  // Copy lines 1234-1321 from index.js.reference
}

module.exports = { _clickReturnJourney, _switchToOtherSegment };
```

```javascript
// page-utils/boarding-pass-buttons.js
async function _clickViewBoardingPass(page, retryCount = 0) {
  // Copy lines 1322-1421 from index.js.reference
}
module.exports = _clickViewBoardingPass;
```

**Update new index.js constructor:**
```javascript
const { _clickReturnJourney, _switchToOtherSegment } = require('./interactions/journey-switching');
this._clickReturnJourney = _clickReturnJourney.bind(this);
this._switchToOtherSegment = _switchToOtherSegment.bind(this);
this._clickViewBoardingPass = require('./page-utils/boarding-pass-buttons').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Should work exactly like before
```

---

### STEP 8: Extract Segment Detection (HIGH RISK)

**Files to create:**
- `src/airlines/indigo/strategies/segment-detection.js`

**From index.js.reference, extract:**

```javascript
// strategies/segment-detection.js
async function _detectSegmentState(page, label, attempt = 1) {
  // Copy lines 1000-1132 from index.js.reference (130+ lines)
  // ENTIRE FUNCTION - NO CHANGES
}
module.exports = _detectSegmentState;
```

**Update new index.js constructor:**
```javascript
this._detectSegmentState = require('./strategies/segment-detection').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ CRITICAL TEST - verify segment detection works
# Check logs for segment state detection messages
```

---

### STEP 9: Extract Main Workflow Methods (HIGH RISK)

**Files to create:**
- `src/airlines/indigo/steps/step-1-find-booking.js`
- `src/airlines/indigo/steps/step-3-form-filling.js`
- `src/airlines/indigo/steps/step-4-download.js`

**From index.js.reference, extract:**

```javascript
// steps/step-1-find-booking.js
async function findBooking({ pnr, lastName }) {
  // Copy lines 446-846 from index.js.reference (~400 lines)
  // ENTIRE FUNCTION - NO CHANGES
}
module.exports = findBooking;
```

```javascript
// steps/step-3-form-filling.js
async function _handleCheckInFlow(page, mobile, email, retryDepth = 0, passengersArray) {
  // Copy lines 1531-4967 from index.js.reference (~3,400 lines)
  // ENTIRE FUNCTION INCLUDING:
  // - All 13 steps
  // - Passenger matching logic (Step 4.5 & 10.5)
  // - Form filling
  // - NO CHANGES
}
module.exports = _handleCheckInFlow;
```

```javascript
// steps/step-4-download.js
async function downloadBoardingPass({ outputDir }) {
  // Copy lines 5985-7872 from index.js.reference (~1,800 lines)
}

async function _downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir) {
  // Copy lines 7873-8035 from index.js.reference
}

async function _downloadBoardingPassPDF(page, passengerName, outputDir) {
  // Copy lines 8036-8098 from index.js.reference
}

module.exports = { downloadBoardingPass, _downloadSinglePassengerBoardingPass, _downloadBoardingPassPDF };
```

**Update new index.js constructor:**
```javascript
this.findBooking = require('./steps/step-1-find-booking').bind(this);
this._handleCheckInFlow = require('./steps/step-3-form-filling').bind(this);
const { downloadBoardingPass, _downloadSinglePassengerBoardingPass, _downloadBoardingPassPDF } = require('./steps/step-4-download');
this.downloadBoardingPass = downloadBoardingPass.bind(this);
this._downloadSinglePassengerBoardingPass = _downloadSinglePassengerBoardingPass.bind(this);
this._downloadBoardingPassPDF = _downloadBoardingPassPDF.bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ CRITICAL TEST - Full E2E test
# Verify:
# - Booking lookup works
# - Form filling works (all 13 steps)
# - Passenger matching works (4 strategies)
# - PDF generation works
# - S3 uploads work
```

---

### STEP 10: Extract Routing Logic (HIGH RISK)

**Files to create:**
- `src/airlines/indigo/steps/step-2-check-in-routing.js`

**From index.js.reference, extract:**

```javascript
// steps/step-2-check-in-routing.js
async function checkIn({ seatPreference, is_onward_journey = true, passenger, passengersArray, mobile, email } = {}) {
  // Copy lines 4968-5851 from index.js.reference (~880 lines)
  // ENTIRE FUNCTION - NO CHANGES
}
module.exports = checkIn;
```

**Update new index.js constructor:**
```javascript
this.checkIn = require('./steps/step-2-check-in-routing').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ CRITICAL TEST - Full workflow
# Verify all routing cases work correctly
```

---

### STEP 11: Extract PDF/S3 Methods (MEDIUM RISK)

**Files to create:**
- `src/airlines/indigo/pdf-generation/s3-upload.js`

**From index.js.reference, extract:**

```javascript
// pdf-generation/s3-upload.js
async function _uploadBoardingPassToS3(filePath) {
  // Copy lines 5904-5984 from index.js.reference
}
module.exports = _uploadBoardingPassToS3;
```

**Update new index.js constructor:**
```javascript
this._uploadBoardingPassToS3 = require('./pdf-generation/s3-upload').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Verify S3 uploads still work
```

---

### STEP 12: Extract Browser Setup (LOW RISK)

**Files to create:**
- `src/airlines/indigo/browser-setup/initialization.js`

**From index.js.reference, extract:**

```javascript
// browser-setup/initialization.js
async function openSite() {
  // Copy lines 167-216 from index.js.reference
}
module.exports = openSite;
```

**Update new index.js constructor:**
```javascript
this.openSite = require('./browser-setup/initialization').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Verify browser launches correctly
```

---

### STEP 13: Extract Helper Method (LOW RISK)

**Files to create:**
- `src/airlines/indigo/strategies/passenger-matching.js`
- `src/airlines/indigo/strategies/error-popup-in-checkin.js`

**From index.js.reference, extract:**

```javascript
// strategies/error-popup-in-checkin.js
async function _dismissErrorPopupInCheckIn(page, attempt = 1) {
  // Copy lines 1422-1530 from index.js.reference
}
module.exports = _dismissErrorPopupInCheckIn;
```

**Update new index.js constructor:**
```javascript
this._dismissErrorPopupInCheckIn = require('./strategies/error-popup-in-checkin').bind(this);
```

**Test:**
```bash
npm run checkin-from-users
# ✅ Full test
```

---

## Final Step: Cleanup & Verification

### After All Steps Complete

1. **Verify new index.js matches original behavior:**
   ```bash
   # Run baseline test multiple times
   npm run checkin-from-users  # Run 3 times
   npm run checkin-from-users
   npm run checkin-from-users
   ```

2. **Compare logs:**
   - Old logs (from original index.js)
   - New logs (from refactored index.js)
   - Should be identical

3. **Backup original for reference:**
   ```bash
   # Move to archive
   mv src/airlines/indigo/index.js.reference src/airlines/indigo/index.js.reference.backup
   ```

4. **Delete reference file (optional):**
   ```bash
   # Only after fully confident
   rm src/airlines/indigo/index.js.reference.backup
   ```

---

## Testing Checklist

After each step, verify:

- [ ] Command runs without errors
- [ ] No require() path errors
- [ ] No "this is undefined" errors
- [ ] All logging appears
- [ ] Boarding passes download
- [ ] S3 uploads succeed
- [ ] PDF files created with correct names
- [ ] No logs show errors or warnings

### Critical Tests (Run after HIGH RISK steps)

- [ ] **Passenger matching** (Step 4.5 & 10.5) - Both passengers matched correctly
- [ ] **Form filling** (All 13 steps) - All inputs filled, no missing fields
- [ ] **PDF generation** - Files have correct names, sizes
- [ ] **S3 upload** - Files appear in bucket with correct paths
- [ ] **Multi-passenger** - 2 passengers processed, 2 PDFs generated

---

## Rollback Plan

If any step fails:

1. **Immediately identify failed step** (from error message or test failure)

2. **Revert that step:**
   ```bash
   git checkout -- src/airlines/indigo/[failed_file].js
   git reset --hard  # If needed
   ```

3. **Keep previous working steps** - don't revert entire refactor

4. **Diagnose issue** - check:
   - File path in require()
   - Missing .bind(this)
   - Copy-paste errors
   - Missing code

5. **Fix and retry** - implement step again

6. **Re-test** - verify fix works

---

## Benefits After Refactoring

✅ **Easy Navigation** - Find passenger matching in one file, error detection in another  
✅ **Single Responsibility** - Each file has one clear purpose  
✅ **Readable Code** - Smaller files easier to understand  
✅ **Easier Testing** - Can test individual modules separately  
✅ **Better Maintenance** - Changes isolated to relevant file  
✅ **Zero Functionality Loss** - Exact same behavior as original  
✅ **Safety** - Original file kept as reference, tests after each step  

---

## Progress Tracking

Use this to track completion:

```
[ ] Step 1:  Extract Constants
[ ] Step 2:  Extract Leaf Methods
[ ] Step 3:  Extract Page Utilities  
[ ] Step 4:  Extract Interaction Methods
[ ] Step 5:  Extract Form Interactions
[ ] Step 6:  Extract Strategy Methods
[ ] Step 7:  Extract Journey Methods
[ ] Step 8:  Extract Segment Detection
[ ] Step 9:  Extract Workflow Methods (CRITICAL)
[ ] Step 10: Extract Routing Logic (CRITICAL)
[ ] Step 11: Extract PDF/S3 Methods
[ ] Step 12: Extract Browser Setup
[ ] Step 13: Extract Helper Methods
[ ] Final:   Cleanup & Verification
```

---

## Contact & Support

If any step fails or you have questions:
1. Check error message for file path or binding issue
2. Compare extracted code with index.js.reference
3. Verify all .bind(this) calls are present
4. Rollback and retry that step

---

**Ready to start? Begin with STEP 1: Extract Constants**
