# IndiGo Airline Automation - Complete Documentation

## 📋 Table of Contents
1. [Overview](#overview)
2. [File Structure](#file-structure)
3. [Workflow Flow](#workflow-flow)
4. [Core Files Explained](#core-files-explained)
5. [Supporting Modules](#supporting-modules)
6. [Error Handling & Retry Logic](#error-handling--retry-logic)
7. [Key Strategies](#key-strategies)

---

## Overview

The IndiGo automation module automates the complete flight check-in process:
- **Input**: PNR (booking reference) + Last name
- **Output**: Downloaded boarding pass (PDF) uploaded to S3
- **Supports**: Single and multiple passengers per booking
- **Journey Types**: Going (outbound) and Return flights

**Key Feature**: Uses `puppeteer-real-browser` with Akamai-grade evasion for browser-based automation.

---

## File Structure

```
Automation/src/airlines/indigo/
├── index.js                                   # Main class & orchestrator
├── errors.js                                  # Custom error classes
│
├── browser-setup/
│   ├── ad-blocking.js                        # Ad blocker setup
│   ├── human-warmup.js                       # Human-like behavior warmup
│   └── viewport.js                           # Get real viewport dimensions
│
├── constants/
│   └── error-patterns.js                     # Regex patterns for error detection
│
├── interactions/
│   ├── click-interactions.js                 # Human-like click behavior
│   ├── form-interactions.js                  # Form field filling
│   ├── journey-switching.js                  # Switch between going/return flights
│   ├── navigation.js                         # Page navigation & mouse movement
│   └── typing-interactions.js                # Slow character-by-character typing
│
├── page-utils/
│   ├── boarding-pass-button.js               # Find & click boarding pass button
│   ├── button-detection.js                   # Detect check-in/boarding pass buttons
│   ├── form-errors.js                        # Capture form error messages
│   └── snapshots.js                          # Save page screenshots for debugging
│
├── pdf-generation/
│   └── file-naming.js                        # Generate PDF filenames
│
├── steps/
│   ├── step-1-find-booking.js                # Step 1: Find booking with retry
│   ├── step-2-check-in-routing.js            # Step 2: Route to check-in (going/return)
│   ├── step-3-form-filling.js                # Step 3: Fill mobile/email form
│   └── step-4-download.js                    # Step 4: Download & upload to S3
│
└── strategies/
    ├── error-detection.js                    # Detect error popups on page
    ├── error-popup-dismissal.js              # Dismiss error popups
    ├── modal-handling.js                     # Dismiss upsell/addon modals
    └── segment-detection.js                  # Detect segment state (closed/done/buttons)
```

---

## Workflow Flow

### Main Workflow Sequence

```
orchestrator.js
    ↓
    step-1: openSite()
    │   └─ Navigate to https://www.goindigo.in/web-check-in.html
    │   └─ Set consent cookies
    │   └─ Run human warmup (mouse movement, delays)
    │
    ↓
    step-2: findBooking({ pnr, lastName })
    │   └─ Form submission with 3 retry attempts
    │   └─ Detect & throw invalid credentials immediately
    │   └─ Retry from clean URL on transient errors
    │
    ↓
    step-3: checkIn({ is_onward_journey, passenger, mobile, email })
    │   └─ Scroll & wait for booking details
    │   └─ Click segment tab if return journey
    │   └─ Detect segment state (closed/done/buttons)
    │   ├─ If "View Boarding Pass" button → Click & proceed to download
    │   ├─ If "Check-In" button → Fill mobile/email form
    │   └─ If nothing → Retry from form page
    │
    ↓
    step-4a: _handleCheckInFlow({ mobile, email })
    │   └─ Fill passenger mobile & email
    │   └─ Click through form steps (seat selection, agreements)
    │   └─ Wait for boarding pass page
    │
    ↓
    step-4b: downloadBoardingPass({ outputDir })
    │   └─ Extract passenger name from page
    │   └─ Print as PDF (via browser print dialog)
    │   └─ Upload to S3
    │   └─ Return S3 URL & metadata
```

---

## Core Files Explained

### 1. **index.js** - Main IndiGo Class

**Purpose**: Main orchestrator class that coordinates the entire check-in workflow.

**Key Components**:

```javascript
class IndigoAirline extends BaseAirline {
  static get useRealBrowser() { return true; }  // Use Akamai-grade evasion browser
  
  constructor(opts) {
    // Bind all 20+ extracted methods from separate modules
    // Organized by dependency layer
  }
  
  async openSite() {
    // Set consent cookies to hide OneTrust banner
    // Navigate to web-check-in.html
    // Run human warmup (mouse movement simulation)
  }
}
```

**What it does**:
- Acts as the central hub that binds all extracted methods
- Manages browser instance and page lifecycle
- Stores state for retry mechanisms (`_originalParams`, `_checkinRetryCount`)
- Handles Akamai-grade browser evasion via puppeteer-real-browser

---

### 2. **errors.js** - Custom Error Class

**Purpose**: Define custom error types for specific scenarios.

```javascript
class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}
```

**When thrown**: When check-in is already done or web check-in window is closed.

---

### 3. **step-1-find-booking.js** - Form Submission with Retry

**Purpose**: Submit PNR + Last Name form to retrieve booking details.

**Challenge**: IndiGo sometimes adds URL parameters (`?linkNav=Check-in%7C%7CHeader`) that cause page state issues.

**Logic Flow**:

```
Attempt 1-3:
  ├─ Check current page URL
  ├─ Validate PNR input field exists
  ├─ Fill PNR field
  ├─ Fill Email/LastName field
  ├─ Submit form
  │
  └─ Results:
      ├─ SUCCESS: Booking details page loaded → Return
      ├─ INVALID CREDENTIALS: Error popup detected → Throw immediately (no retry)
      └─ FORM ERROR: Field not found or timeout → Retry from clean URL (attempts 2-3)
```

**Error Classification**:

| Error Type | Pattern | Action | Retry |
|---|---|---|---|
| Invalid Credentials | "PNR not found", "error in fetching" | Throw immediately | ❌ |
| Form Error | "field not found", "timeout" | Retry from clean URL | ✅ 2 more times |
| Session Error | "session expired", "error popup" | Retry from clean URL | ✅ 2 more times |

**URL Parameter Handling**:
```javascript
// Incoming URL: ?linkNav=Check-in%7C%7CHeader
// On retry: Navigate to clean BASE_CHECKIN_URL (strips parameters)
// This ensures consistent form page state
```

---

### 4. **step-2-check-in-routing.js** - Check-In Segment Routing

**Purpose**: Route to correct segment (going/return journey) and detect booking state.

**Input Parameters**:
```javascript
{
  is_onward_journey: true,   // true = going, false = return
  passenger: "John Doe",     // Specific passenger name (optional)
  mobile: "9999999999",      // Mobile for form (if check-in needed)
  email: "user@example.com"  // Email for form (if check-in needed)
}
```

**Logic Flow**:

```
1. Wait for booking content to render
   └─ Check if booking details already visible
   └─ Add human-like scroll & mouse movement
   
2. Click segment tab if return journey
   └─ If is_onward_journey=false → Click return journey tab
   └─ If is_onward_journey=true → Skip (already on going journey)
   
3. Detect segment state
   ├─ isClosed? → Throw AlreadyCheckedInError
   ├─ isAlreadyDone? → 
   │  └─ Has View Boarding Pass button? → Click & download
   │  └─ No button? → Throw AlreadyCheckedInError
   ├─ hasViewBoardingPass? → Click & download
   └─ hasCheckInButton? → Call _handleCheckInFlow()
```

**Case-by-Case Handling**:

| Case | Condition | Action |
|---|---|---|
| **Web Check-in Closed** | isClosed = true | Throw AlreadyCheckedInError |
| **Already Checked In** | Card text = "check-in done" | If View BP button → Click & download, else throw |
| **View Boarding Pass Found** | Button visible | Click button → Proceed to download |
| **Check-In Button Found** | Button visible | Call _handleCheckInFlow({ mobile, email }) |
| **No Button Found** | Neither button visible | Retry mechanism (3 total attempts) |

---

### 5. **step-3-form-filling.js** - Mobile/Email Form Flow

**Purpose**: Execute the complete check-in flow when seat is not pre-allocated.

**Validation**:
```javascript
if (!mobile || !email) {
  throw Error('Both mobile and email required for check-in flow');
}
```

**Flow Steps**:

```
1. Setup parallel error detection
   ├─ Listen for native dialogs (alert, confirm)
   ├─ Listen for DOM popups (toasts, modals)
   └─ Dismiss errors automatically

2. Click "Check - in" button
   └─ Scroll to button, human-click

3. Wait for passenger details form
   └─ Wait for mobile/email input fields

4. Fill mobile number
   └─ Slow typing (character-by-character)
   └─ Human-like delays between characters

5. Fill email
   └─ Slow typing with delays
   └─ Handle alternative form layouts

6. Navigate through form steps
   ├─ Scroll down to reveal more elements
   ├─ Click "Agree and Continue"
   ├─ Handle seat selection flow
   └─ Wait for boarding pass page
```

**Error Handling**:
- Missing mobile/email → Throw validation error
- Form element not found → Log warning, try alternative selectors
- Error popup during form → Captured by parallel detector, dismissed automatically
- Timeout → Throw error with full context

---

### 6. **step-4-download.js** - PDF Download & S3 Upload

**Purpose**: Extract passenger name from boarding pass page, download PDF, upload to S3.

**Flow**:

```javascript
async downloadBoardingPass({ outputDir })
  ├─ Extract passenger name from page
  │  └─ Try multiple selector patterns
  │  └─ Fallback to page text parsing
  │
  ├─ Print page as PDF
  │  └─ Open browser print dialog
  │  └─ Configure PDF settings
  │  └─ Save to disk
  │
  ├─ Upload to S3
  │  └─ Generate file name (date_time_airline_pnr_passenger)
  │  └─ Upload with S3 metadata
  │  └─ Return S3 URL & key
  │
  └─ Return result
     { 
       s3Url: "https://s3.../boarding-pass.pdf",
       s3Key: "boarding-passes/2025-01-15_14-30-45_indigo_ABC123_JOHN_DOE.pdf",
       localPath: "/data/boarding-passes/..."
     }
```

**Passenger Name Extraction**:
```javascript
// Try 4 methods in order:
1. Look for div[class*="passenger-name"] elements
2. Look for [class*="traveller"] elements
3. Parse page text for pattern: "MR John Doe"
4. Return null if nothing found
```

---

## Supporting Modules

### **interactions/click-interactions.js**

**Purpose**: Human-like clicking behavior.

```javascript
async _humanClick(element)
  ├─ Move mouse to element with gradual steps
  ├─ Random delay before click (200-600ms)
  ├─ Click element
  └─ Random delay after click (100-400ms)

async clickFirst(selectors)
  ├─ Try each selector in array
  └─ Click first found element

async tryClick(selector)
  └─ Click if found, silently fail if not
```

### **interactions/typing-interactions.js**

**Purpose**: Slow, character-by-character typing to appear human-like.

```javascript
async _humanType(text)
  ├─ For each character in text:
  │  ├─ Type character
  │  └─ Random delay (30-150ms) between chars
  └─ Return when complete
```

### **interactions/form-interactions.js**

**Purpose**: Find form fields and fill them with slow typing.

```javascript
async findAndType(selectors, value, label)
  ├─ Try each selector in array
  ├─ Click field
  ├─ Type value slowly
  ├─ If all fail, retry up to 3 times
  └─ Throw error if all attempts exhausted
```

### **interactions/journey-switching.js**

**Purpose**: Switch between going (outbound) and return flights.

```javascript
async _clickReturnJourney(page)
  ├─ Find return journey tab/button
  ├─ Click with human behavior
  └─ Wait for segment to load

async _switchToOtherSegment(segment)
  └─ Switch to specified segment (going/return)
```

### **page-utils/button-detection.js**

**Purpose**: Scan page for check-in or view boarding pass buttons.

**Returns**:
- `'boarding_pass'` → View Boarding Pass button found & clicked
- `'check_in_found'` → Check-In button found (NOT clicked)
- `false` → Neither button found

**Selector Priority**:
```javascript
// View Boarding Pass: Higher priority
'button::-p-text(View Boarding Pass)',
'[data-testid*="boarding-pass"]',
'[class*="view-boarding"]'

// Check-In: Lower priority (only if View BP not found)
'button::-p-text(Check In)',
'button::-p-text(Check - in)',
'[class*="check-in"]'
```

### **page-utils/snapshots.js**

**Purpose**: Save page screenshots for debugging.

```javascript
async _capturePageSnapshot(label)
  ├─ Take screenshot
  ├─ Save to logs/screenshots/{runId}_{label}.png
  └─ Log path for review
```

### **strategies/error-detection.js**

**Purpose**: Detect error popups on page.

```javascript
async _detectErrorPopup(page)
  ├─ Look for modal/dialog/popup elements
  ├─ Look for error text elements
  ├─ Extract first error message
  └─ Return error details { text, type, role, tag }
```

**Detection Methods**:
```javascript
// Selectors
'[role="dialog"]',
'[role="alertdialog"]',
'.modal, .popup, .alert',
'[class*="error"]',
'[class*="notification"]'
```

### **strategies/segment-detection.js**

**Purpose**: Detect current segment state (closed/done/buttons available).

**Returns State Object**:
```javascript
{
  isClosed: false,              // Web check-in closed?
  isAlreadyDone: false,         // Check-in already completed?
  hasViewBoardingPass: true,    // View BP button visible?
  hasCheckInButton: false,      // Check-In button visible?
  passengerCount: 1,            // Number of passengers
  detectionMethod: 'text-pattern'
}
```

**Detection Methods** (in priority order):
1. **Text Pattern**: Look for "N Passenger(s)" text
2. **Passenger Cards**: Count distinct flight-card elements
3. **Passenger Names**: Count unique passenger name blocks
4. **Generic Elements**: Count passenger-related elements

### **strategies/modal-handling.js**

**Purpose**: Dismiss addon/upsell modals that appear after clicking View Boarding Pass.

```javascript
async _dismissAddonModals()
  ├─ Look for addon/upgrade modals
  ├─ Find "No thanks", "Skip", "Decline" buttons
  ├─ Click rejection buttons only
  └─ NEVER click "Continue", "Add", "Buy"
```

### **browser-setup/human-warmup.js**

**Purpose**: Simulate human browsing behavior to avoid detection.

```javascript
async humanWarmup()
  ├─ Mouse movement simulation
  │  └─ Move to random positions on page
  ├─ Random delays
  ├─ Scroll behavior
  └─ Keyboard presses
```

---

## Error Handling & Retry Logic

### Error Classification

IndiGo automation handles errors with smart classification:

```
ERROR TYPE              PATTERN                    RETRY?   ACTION
─────────────────────────────────────────────────────────────────────
Invalid Credentials    "PNR not found"           ❌ No    Throw immediately
                      "wrong email"
                      "details incorrect"

Seat Selection        "skip seat"                ❌ No    User must select
                      "default seat"

Session/Transient     "session timeout"          ✅ Yes   Retry from clean URL
                      "page error"               (3 total attempts)
                      "navigation failed"

Already Checked In    "check-in done"            ❌ No    Download BP if available
                      "boarding pass generated"

Passenger Selection   "passenger click failed"   ✅ Yes   Retry check-in flow
                      "retry_required"           (3 total attempts)

Boarding Pass         "not available"            ✅ Yes   Retry (wait for window)
Unavailable           "closed"                   (3 total attempts)
```

### Unified Retry Mechanism

The Indigo class stores original parameters for each step:

```javascript
this._originalParams = {
  findBooking: { pnr, lastName },
  checkIn: { seatPreference, is_onward_journey, passenger, mobile, email },
  downloadBoardingPass: { outputDir }
}
```

**Retry Strategy**:
1. Detect error type
2. If retryable, call method again with same parameters
3. Track retry count (`_retryCount`)
4. Max 3 total attempts per operation
5. After 3 attempts, throw error with proper Zoho tag

---

## Key Strategies

### 1. **URL Parameter Handling**

**Problem**: IndiGo's SPA adds URL parameters that corrupt page state.

```
Request:  https://www.goindigo.in/web-check-in.html
IndiGo responds with: ?linkNav=Check-in%7C%7CHeader
Result: Page shows ads instead of form
```

**Solution**:
```javascript
// On retry, always navigate to clean base URL
const BASE_CHECKIN_URL = 'https://www.goindigo.in/web-check-in.html';
await page.goto(BASE_CHECKIN_URL);
```

### 2. **Consent Cookie Pre-Setting**

**Problem**: OneTrust cookie banner blocks form interaction.

**Solution**:
```javascript
// Set cookies BEFORE navigation
await page.setCookie(
  { name: 'OptanonAlertBoxClosed', value: consentDate, domain: '.goindigo.in' },
  { name: 'OptanonConsent', value: '...', domain: '.goindigo.in' }
);
// OneTrust won't show banner on first load
```

### 3. **Parallel Error Detection**

**Problem**: Errors can appear during form filling, causing silent failures.

**Solution**:
```javascript
// Listen for errors while form is being filled
const dialogHandler = (dialog) => {
  capturedErrors.push(dialog.message());
  dialog.dismiss();
};
page.on('dialog', dialogHandler);

// Also listen for DOM popups
const observer = new MutationObserver(() => {
  // Check for error elements and hide them
});
```

### 4. **Segment Detection via Multiple Methods**

**Problem**: Different page layouts use different selectors for buttons.

**Solution**: Try multiple detection methods in priority order:
1. Text pattern matching: "View Boarding Pass"
2. Class-based selectors: `[class*="boarding-pass"]`
3. Data attributes: `[data-testid*="boarding"]`
4. Generic role-based: `[role="button"]`

### 5. **Passenger Name Extraction**

**Problem**: Passenger name appears in different formats on boarding pass.

**Solutions**:
```
Option 1: Extract from DOM elements
  ├─ div[class*="passenger-name"]
  ├─ [class*="traveller"]
  └─ [class*="pax"]

Option 2: Parse page text for pattern
  └─ "MR John Doe" → Extract as "MR JOHN DOE"
  └─ Handle titles: MR, MS, Mrs, Dr, etc.

Option 3: Fallback to generic parsing
  └─ Clean up artifacts (tier, FFN, status)
  └─ Remove line breaks and extra spaces
```

### 6. **Human-Like Interaction**

All interactions simulate human behavior:

```javascript
// Typing: 30-150ms between characters
// Clicking: 200-600ms before, 100-400ms after
// Scrolling: Wheel events, not window.scrollBy
// Mouse: Real viewport-based random positions
// Delays: Randomized, not fixed
```

---

## Common Scenarios & Handling

### Scenario 1: Single Passenger, Seats Pre-Allocated
```
findBooking(pnr, lastName) ✓
  → checkIn() detects View Boarding Pass button
  → Click button
  → downloadBoardingPass() ✓
  → Return S3 URL
```

### Scenario 2: Single Passenger, Seats Not Allocated
```
findBooking(pnr, lastName) ✓
  → checkIn() detects Check-In button
  → _handleCheckInFlow(mobile, email) ✓
  → Seat selection form → Continue
  → Wait for boarding pass page
  → downloadBoardingPass() ✓
```

### Scenario 3: Multiple Passengers, Each with Contact Details
```
findBooking(pnr, lastName) ✓
  → checkIn() calls _handleCheckInFlow once with all passengers
  → Form filled with passenger 1 data
  → Boarding passes generated for ALL passengers
  → Loop through each passenger:
     └─ Click passenger name
     └─ downloadBoardingPass() for that passenger
     └─ Navigate back to booking page
     └─ Repeat
```

### Scenario 4: Invalid Credentials (PNR Not Found)
```
findBooking(pnr, lastName) 
  → Error popup detected: "PNR not found"
  → Throw immediately (no retries)
  → Orchestrator receives error
  → Tag Zoho: invalid_pnr_and_lastname
```

### Scenario 5: Web Check-In Window Closed
```
checkIn()
  → _detectSegmentState() returns isClosed=true
  → Throw AlreadyCheckedInError
  → Orchestrator catches & returns early
  → Tag Zoho: already_checked_in_indigo
```

---

## Debug & Troubleshooting

### Enable Headful Mode
```bash
# See what browser is doing
HEADLESS=false node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=DOE
```

### Check Screenshots
Look in `Automation/logs/screenshots/{runId}_*.png` for page state at each step.

### Check Run Logs
```bash
ls Automation/logs/{runId}*.log
cat Automation/logs/{runId}.log | grep ERROR
```

### Common Issues

| Issue | Cause | Fix |
|---|---|---|
| "PNR not found" error immediately | Invalid credentials | Check PNR & last name |
| "Web check-in closed" | Too early/late | Check IndiGo check-in window |
| "Button not found after 3 attempts" | Possible Akamai block | Retry with delay |
| "Form submission stuck" | Session expired | Clear cookies & retry |
| "Mobile/email field not found" | Selector changed on IndiGo's site | Update selector in code |

---

## Future Improvements

1. **Selector Robustness**: Add more fallback selectors for form fields
2. **Akamai Detection**: Detect Akamai blocks and retry with exponential backoff
3. **OCR for Button Detection**: Use OCR if selector-based detection fails
4. **Multi-language Support**: Handle IndiGo website in different languages
5. **Batch Processing**: Optimize for 100s of bookings in sequence

---

## Summary

The IndiGo automation is a sophisticated, production-grade automation system that handles:

✅ Form submission with robust retry logic  
✅ Segment-aware check-in routing  
✅ Human-like interaction (typing, clicking, scrolling)  
✅ Error detection & classification  
✅ Multi-passenger support  
✅ Parallel error handling  
✅ S3 integration for boarding pass storage  

It's designed to be resilient against IndiGo's Akamai protection, form layout changes, and transient network errors.

