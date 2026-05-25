# Complete Automation Logic Flow - Step by Step

## Overview
The automation system processes airline check-ins with support for single or multiple passengers. It consists of three main stages:
1. **openSite** - Launch browser and navigate to airline website
2. **findBooking** - Enter PNR and email to find the booking
3. **checkIn** - Complete check-in process
4. **downloadBoardingPass** - Download and upload to S3

---

## STAGE 0: Orchestrator - Data Collection & Setup

### Step 1: Collect Passenger Data
```
Command Example:
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile=9849304255 \
  --email="domops@uniglobesrisaitravel.com" \
  --passenger2="Mr. Test Passenger Two" \
  --mobile2=9876543210 \
  --email2="domops@uniglobesrisaitravel.com"
```

### Step 2: Build Passengers Array
The orchestrator creates a `passengersArray` with all passengers:
```javascript
passengersArray = [
  { name: "Mr. VIJAY KUMAR YERRAM", mobile: "9849304255", email: "domops@uniglobesrisaitravel.com" },
  { name: "Mr. Test Passenger Two", mobile: "9876543210", email: "domops@uniglobesrisaitravel.com" }
]
```

**How it works:**
- Passenger 1 uses `--passenger`, `--mobile`, `--email`
- Passengers 2-10 use `--passenger2`, `--mobile2`, `--email2` (up to `--passenger10`)
- Only added if BOTH mobile AND email are provided
- This array is passed to all functions for context

### Step 3: Journey Type Normalization
```javascript
// Rule 1: If isGoingJourney=true AND isReturnJourney=true
  → Process GOING journey ONLY

// Rule 2: If isGoingJourney=false AND isReturnJourney=false  
  → Process RETURN journey ONLY

// Default: Process based on parameters as-is
```

---

## STAGE 1: openSite
**Purpose:** Launch browser and navigate to airline website

### What happens:
1. Check system resources (Chrome count, file descriptors)
2. Kill stale Chrome processes
3. Clean temporary lighthouse directories
4. Launch real browser with Akamai evasion
5. Navigate to IndiGo website (https://www.goindigo.in/)
6. Add ad-blockers to prevent ads blocking automation

**Result:** Browser is open and on IndiGo homepage

---

## STAGE 2: findBooking
**Purpose:** Find the booking using PNR and email

### What happens:
1. Page loads the check-in form at https://www.goindigo.in/web-check-in.html
2. Fill PNR field: `lastName` parameter (email used as "last name")
3. Click "Check-in" button to submit
4. Page navigates to `/checkin/view.html?addonOptionIn=1` showing booking details
5. Remove `addonOptionIn` parameter to prevent redirect to add-ons page

**Result:** Page shows booking with all passengers and segments

---

## STAGE 3: checkIn - THE MAIN LOGIC
**Purpose:** Process check-in for all passengers

### Parameters received:
- `passenger` - Specific passenger name to check-in (if provided)
- `passengersArray` - All passengers with mobile/email
- `mobile` - Passenger 1's mobile number
- `email` - Passenger 1's email
- `isGoingJourney` - Check going journey?
- `isReturnJourney` - Check return journey?

### SCENARIO 1: Single Passenger with View Boarding Pass Button
**Command:** 
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz --passenger="Mr. A" --mobile=1234 --email=test@test.com
```

**Flow:**
1. Page shows `/checkin/view.html` with passenger details
2. Look for "View Boarding Pass" button
3. **FOUND** → Click it
4. Navigate to `/checkin/print.html` (boarding pass page)
5. Return from checkIn() with page on print.html
6. Orchestrator calls downloadBoardingPass

**Result:** ✅ Download and S3 upload successful

---

### SCENARIO 2: Single Passenger with Check-in Button (Form Flow)
**Command:**
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz --mobile=1234 --email=test@test.com
```
(No `--passenger` parameter, but mobile+email provided)

**Flow:**
1. Page shows `/checkin/view.html`
2. Look for "View Boarding Pass" button → **NOT FOUND**
3. Look for "Check-in" button → **FOUND**
4. Click "Check-in" button
5. Page shows form to fill: mobile, email, seat preferences, meals
6. **_handleCheckInFlow** function processes:
   - Fill mobile and email
   - Navigate through form steps
   - Select meals if required
   - Click "Agree and Continue" to confirm
7. Page navigates to `/checkin/print.html` (success page with toast)
8. Return from checkIn()
9. Orchestrator calls downloadBoardingPass

**Result:** ✅ Check-in complete, boarding pass ready to download

---

### SCENARIO 3: Multiple Passengers with Check-in Button (Form Flow)
**Command:**
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz \
  --passenger="Mr. A" --mobile=1234 --email=test@test.com \
  --passenger2="Mr. B" --mobile2=5678 --email2=test@test.com
```

**Flow:**
1. Orchestrator creates passengersArray with 2 passengers
2. Page shows `/checkin/view.html`
3. Look for "View Boarding Pass" button → **NOT FOUND**
4. Look for "Check-in" button → **FOUND**
5. Call **_handleCheckInFlow** with passengersArray containing BOTH passengers
6. **_handleCheckInFlow loops through each passenger:**
   
   **For Passenger 1 (Mr. A):**
   - Fill form with mobile=1234, email=test@test.com
   - Select meals if required
   - Click Next/Continue

   **For Passenger 2 (Mr. B):**
   - Switch to passenger 2 in the form (swiper/tab navigation)
   - Fill form with mobile=5678, email=test@test.com
   - Select meals if required
   - Click Next/Continue

7. Final step: Click "Agree and Continue" to confirm all passengers
8. Page navigates to `/checkin/print.html` (success page with toast)
9. Return from checkIn()
10. Orchestrator calls downloadBoardingPass

**Result:** ✅ All passengers checked in, boarding pass ready to download

---

### SCENARIO 4: Passenger with Specific Name (Passenger Expansion)
**Command:**
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz --passenger="Mr. VIJAY KUMAR YERRAM" --mobile=1234 --email=test@test.com
```

**Flow:**
1. Page shows `/checkin/view.html` with multiple passengers listed
2. Attempt to click passenger expansion button using flexible selectors:
   - Full name match: `Mr. VIJAY KUMAR YERRAM`
   - Partial name: `VIJAY`, `KUMAR`, `YERRAM`
   - Class-based: `.wc-passenger-selection button`
3. **Expansion found** → Click it
4. Passenger details expand, showing their individual boarding pass button
5. Click "View Boarding Pass" button for this passenger
6. Navigate to `/checkin/print.html` (this passenger's boarding pass)
7. Return from checkIn()
8. Orchestrator calls downloadBoardingPass

**Result:** ✅ Specific passenger's boarding pass downloaded

---

### SCENARIO 5: Passenger Name Not Found (Fallback to Check-in)
**Command:**
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz --passenger="Invalid Name" --mobile=1234 --email=test@test.com
```

**Flow:**
1. Page shows `/checkin/view.html`
2. Attempt to click passenger expansion with "Invalid Name"
3. **Expansion NOT found** (3 attempt failures)
4. Fall back to Check-in button (requires mobile+email)
5. Click "Check-in" button
6. Process form flow (same as Scenario 2)
7. Complete check-in for all passengers on the page
8. Navigate to `/checkin/print.html`
9. Return from checkIn()
10. Orchestrator calls downloadBoardingPass

**Result:** ✅ Fall back worked, all passengers checked in

---

### SCENARIO 6: View Boarding Pass Not Found (Retry)
**Command:**
```bash
--airline=indigo --pnr=M9EUPZ --lastName=xyz --passenger="Mr. A"
```

**Flow:**
1. Page shows `/checkin/view.html`
2. Look for "View Boarding Pass" button → **NOT FOUND**
3. Look for "Check-in" button → **NOT FOUND**
4. **RETRY MECHANISM TRIGGERED:**
   - Go back to form: `page.goto('/web-check-in.html')`
   - Strip URL parameters (IndiGo adds linkNav)
   - Re-enter PNR and email via findBooking()
   - Retry checkIn() (max 3 attempts)
5. If still not found after 3 attempts → **THROW ERROR**
   - Error type: `boarding_pass_button_not_available_failed_automation`
   - Tagged for Zoho desk

**Result:** ❌ Automation failed, booking needs manual review

---

### SCENARIO 7: Web Check-in Closed
**Command:** Any command where web check-in is not open

**Flow:**
1. Page shows state indicating check-in is closed
2. Page shows "Already checked in" message OR "Check-in closed for this flight"
3. checkIn() detects this state via _detectSegmentState()
4. **THROW ERROR:**
   - Error type: `AlreadyCheckedInError`
   - Reason: `already_checked_in` or `web_checkin_closed`

**Result:** ❌ Check-in not available

---

## STAGE 4: downloadBoardingPass - PDF Generation & S3 Upload
**Purpose:** Download boarding pass from print page and upload to S3

### Prerequisites:
- checkIn() has successfully navigated to `/checkin/print.html`
- Boarding pass HTML is visible in an iframe
- Page is on the success/print page

### What happens:

#### Step 1: Page Validation
```javascript
// Verify print.html page with:
- Page title contains "Print" or "Boarding"
- Boarding pass HTML elements visible
- Iframe with ID "printWindow" exists
```

#### Step 2: Dismiss Pop-ups
```javascript
// Close any add-on modals or cab redirect banners
- Look for "Cancel" button on cab-redirect banner
- Close meal modals if present
```

#### Step 3: Extract Boarding Pass HTML
```javascript
// Get iframe content:
- iframe.contentDocument.body.innerHTML
- Approx 75-100KB of HTML content
- Contains all passenger info, seat numbers, barcode, etc.
```

#### Step 4: Generate PDF Filename
```javascript
// Format: PNR_LASTNAME_PASSENGERNAME.pdf
// Example: M9EUPZ_domops@uniglobesrisaitravel.com_MrVIJAYKUMARYERRAM.pdf

// If passenger name provided:
  - Clean name: Remove titles (Mr., Mrs., Dr., etc.)
  - Result: "MrVIJAYKUMARYERRAM"
  
// If no passenger name:
  - Use: "M9EUPZ_domops@uniglobesrisaitravel.com_.pdf"
```

#### Step 5: Create HTML Page for PDF Printing
```javascript
// Create new page with:
1. Set viewport to match iframe size (1336x1436)
2. Copy iframe HTML content
3. Fix CSS for print (remove margins, set fonts)
4. Load fonts from goindigo.in with CORS
5. Wait for fonts to load and render
```

#### Step 6: Print to PDF
```javascript
// Use browser's print functionality:
- page.pdf() method
- Save to: C:\...\Automation\data\boarding-passes\
- File: PNR_LASTNAME_PASSENGERNAME.pdf
- Size: ~900KB-1MB
```

#### Step 7: S3 Upload (if credentials available)
```javascript
// AWS SDK S3 upload:
- Bucket: uniglobe-audit
- Region: ap-south-2
- S3 Key: boarding-passes/IndiGo/PNR/PASSENGERNAME.pdf
- Example: boarding-passes/IndiGo/M9EUPZ/Mr_ VIJAY KUMAR YERRAM.pdf
```

#### Step 8: Return Result
```javascript
// Return object with:
{
  s3Url: "s3://uniglobe-audit/boarding-passes/IndiGo/M9EUPZ/Mr_ VIJAY KUMAR YERRAM.pdf",
  s3Key: "boarding-passes/IndiGo/M9EUPZ/Mr_ VIJAY KUMAR YERRAM.pdf",
  bucket: "uniglobe-audit",
  region: "ap-south-2",
  localPath: "C:\...\Automation\data\boarding-passes\M9EUPZ_domops@uniglobesrisaitravel.com_MrVIJAYKUMARYERRAM.pdf"
}
```

---

## Error Handling & Retry Logic

### Retry Mechanism Levels:

#### Level 1: findBooking Retry (3 attempts)
```
If PNR/email not found:
  → Retry entering PNR and email again
  → Max 3 total attempts
  → Error: "booking_not_found_failed_automation"
```

#### Level 2: checkIn Retry (3 attempts)
```
If View Boarding Pass button not found:
  → Navigate back to form page
  → Re-enter PNR and email via findBooking()
  → Retry checkIn()
  → Max 3 total attempts
  → Error: "boarding_pass_button_not_available_failed_automation"
```

#### Level 3: _handleCheckInFlow Retry (3 attempts)
```
If form submission fails:
  → Navigate back to form page
  → Re-enter PNR and email
  → Retry form flow
  → Max 3 total attempts
  → Error: "check_in_failed_automation"
```

---

## Parameter Preservation System

### How parameters survive retries:
```javascript
this._originalParams = {
  findBooking: { pnr, lastName },
  checkIn: { seatPreference, isGoingJourney, isReturnJourney, passengersArray },
  downloadBoardingPass: { outputDir }
}
```

### On retry:
```javascript
// All original parameters are preserved and used
// Example: If checkIn fails, retry with EXACT same:
  - passenger names
  - mobile numbers
  - email addresses
  - seat preferences
  - journey type
```

---

## Summary Table: All Scenarios

| Scenario | Trigger | Flow | Result |
|----------|---------|------|--------|
| Single Passenger - VBP | Has button | Click VBP → print.html | ✅ Download |
| Single Passenger - Check-in | Has button, no VBP | Fill form → print.html | ✅ Download |
| Multiple Passengers | Has Check-in | Loop form x N → print.html | ✅ Download |
| Passenger Name | Parameter provided | Click expansion → VBP | ✅ Download |
| Name Not Found | Invalid name | Fallback to form | ✅ Download |
| No Buttons | Neither found | Retry 3x | ❌ Error |
| Check-in Closed | State detected | No action | ❌ Error |
| Form Failed | Submission error | Retry 3x | ❌ Error |

---

## Key Concepts

### 1. passengersArray
- Contains ALL passenger data passed to function
- Used in _handleCheckInFlow to know how many passengers to process
- Allows proper name matching and form handling for each passenger

### 2. View Boarding Pass Button
- Available when ONLY ONE passenger or when passenger is already expanded
- Clicking it goes directly to boarding pass page

### 3. Check-in Button
- Requires form submission with mobile + email for ALL passengers
- Loops through each passenger internally
- More comprehensive check-in process

### 4. Passenger Expansion
- For multi-passenger bookings, each passenger initially listed
- Clicking expansion shows that passenger's individual boarding pass button
- Allows downloading single passenger's boarding pass

### 5. Frame Detachment
- Occurs when browser/CDP session disconnects
- Caused by: Page navigation during iframe operations
- Solution: Handle gracefully with retries or navigation resets

---

## Data Flow Diagram

```
Command Line Input
    ↓
Orchestrator - Data Collection
    ↓
passengersArray = [P1, P2, P3...]
    ↓
STAGE 1: openSite (Browser launch)
    ↓
STAGE 2: findBooking (PNR lookup)
    ↓
STAGE 3: checkIn (Process all passengers)
    ├─ Decision Point 1: View Boarding Pass button?
    │  ├─ YES → Click & navigate to print.html
    │  └─ NO → Check for Check-in button
    │
    ├─ Decision Point 2: Check-in button?
    │  ├─ YES → _handleCheckInFlow (loop x passengers)
    │  └─ NO → Retry or Error
    │
    └─ Success → Page on /checkin/print.html
         ↓
STAGE 4: downloadBoardingPass
    ├─ Extract HTML from iframe
    ├─ Generate PDF filename
    ├─ Create print page
    ├─ Render to PDF
    ├─ Save locally
    └─ Upload to S3
         ↓
Result: PDF file + S3 URL
```

---

## Example Execution Timeline

**Command:**
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile=9849304255 \
  --email="domops@uniglobesrisaitravel.com"
```

**Timeline:**

```
T=00:00 - Orchestrator collects passenger data
         passengersArray = [{ name: "Mr. VIJAY KUMAR YERRAM", mobile: "9849304255", email: "domops@..." }]

T=00:05 - openSite: Browser launches, navigates to goindigo.in

T=00:20 - findBooking: Form loads, enters PNR + email, submits
         Page: https://www.goindigo.in/web-check-in.html → /checkin/view.html?addonOptionIn=1

T=00:25 - checkIn: Page shows booking details with passenger list
         Attempts passenger expansion with "VIJAY" selector
         Finds and clicks expansion button

T=00:30 - After expansion, "View Boarding Pass" button appears and is clicked
         Page navigates to /checkin/print.html

T=00:35 - checkIn returns, page is on boarding pass page

T=00:40 - downloadBoardingPass: Extracts HTML from iframe
         Generates filename: M9EUPZ_domops@...com_MrVIJAYKUMARYERRAM.pdf

T=00:45 - Creates print page with extracted HTML, renders to PDF
         Saves to local disk

T=00:50 - Uploads to S3 bucket
         URL: s3://uniglobe-audit/boarding-passes/IndiGo/M9EUPZ/Mr_ VIJAY KUMAR YERRAM.pdf

T=00:55 - Returns success with S3 URL

T=01:00 - [CHECKIN] Check-in result: SUCCESS ✅
```

---

This is the complete logic flow for the automation system. Each scenario is handled with appropriate error handling, retries, and logging.
