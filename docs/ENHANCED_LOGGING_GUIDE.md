# Enhanced Logging Guide - IndiGo Multi-Passenger Automation

## Overview

This document explains the enhanced logging system for the IndiGo boarding pass automation, covering:
- **Step 14**: Detect success toast and click "Go to web check-in" button
- **Step 14.5**: Download passenger 1's boarding pass from `/checkin/view.html?addonOptionIn=1`
- **Orchestrator Loop**: Sequential download of passengers 2+

---

## Log File Locations

```
Automation/logs/
├── YYYY-MM-DD_HH-MM-SS_indigo_[PNR]/
│   ├── run.log              (Orchestrator log - most readable)
│   ├── indigo.log           (Airline-specific detailed logs)
│   └── failure.png          (Screenshot on error)

Example:
Automation/logs/2026-05-20_13-43-28_indigo_M9EUPZ/
├── run.log
├── indigo.log
└── failure.png
```

---

## How to Read the Logs

### Quick Filter for Multi-Passenger Flow

```bash
# Show only Step 14 logs
grep "\[Step 14\]" run.log

# Show only Step 14.5 logs
grep "\[Step 14.5\]" run.log

# Show only orchestrator loop logs
grep "Passenger 2\|Passenger 3" run.log

# Show all success messages
grep "✅" run.log

# Show all warnings
grep "⚠️" run.log

# Show all errors
grep "❌" run.log
```

---

## STEP 14: Detailed Log Flow

### 1️⃣ **Step 14 Start**
```
[INFO] ⏳ [Step 14] Starting toast detection on print.html
{
  "step": 14,
  "action": "start",
  "url": "https://www.goindigo.in/book/print.html"
}
```
✅ **What this means:** Automation has completed Step 13 (Agree and Continue) successfully and is now waiting for the success toast.

---

### 2️⃣ **Toast Detection**
```
[INFO] 📋 [Step 14] TOAST DETECTION — After successful check-in on print.html
{
  "step": 14,
  "action": "toast-detection-complete",
  "pageState": {
    "url": "https://www.goindigo.in/book/print.html",
    "title": "Print",
    "pageHeight": 1200,
    "toastElements": [
      {
        "tag": "DIV",
        "text": "Your check-in request has been processed successfully",
        "className": "toast-success visible",
        "visible": true,
        "id": "toast-123"
      }
    ],
    "hasToast": true,
    "allVisibleText": "Skip to main content\nYour check-in request has been processed successfully\n..."
  }
}

[INFO] ✅ [Step 14] Success toast detected! (1 toast element(s) found)
{
  "step": 14,
  "toastCount": 1
}
```

#### 📖 **Key Fields to Check:**
- ✅ `"hasToast": true` — Toast detected
- ✅ `"visible": true` — Toast is visible on page
- ✅ `toastElements.length > 0` — At least one toast element found
- ✅ Toast text contains "successfully" or similar confirmation

#### ❌ **If Something's Wrong:**
```
[WARN] ⚠️ [Step 14] No toast detected — may already be dismissed or in different state
```
This could mean:
- Page still loading
- Toast already disappeared
- Wrong page state

---

### 3️⃣ **Search for "Go to Web Check-in" Button**
```
[INFO] 🔍 [Step 14] Looking for "Go to web check-in" button using 6 selectors
{
  "step": 14,
  "action": "searching-button",
  "selectorsToTry": 6
}

Selectors being tried:
  1. ::-p-aria(Go to web check in)
  2. ::-p-text(Go to web check in)
  3. ::-p-text(Go to web check-in)
  4. a::-p-text(Go to)
  5. button::-p-text(Go to)
  6. div.wc-footer button
```

---

### 4️⃣ **Button Found and Clicked**
```
[INFO] 🔘 [Step 14] "Go to web check-in" button found (selector 2/6) — clicking to return to base page
{
  "step": 14,
  "action": "button-found",
  "selector": "::-p-text(Go to web check in)",
  "url_before": "https://www.goindigo.in/book/print.html",
  "selectorIndex": 2
}

[DEBUG] [Step 14] Button element details
{
  "buttonElement": {
    "tagName": "A",
    "innerText": "Go to web check-in",
    "className": "btn btn-primary",
    "ariaLabel": "Go to web check-in"
  }
}

[DEBUG] [Step 14] Click executed — waiting for navigation...
```

✅ **What this means:**
- Button was found using one of the selectors
- Click was executed
- Waiting for browser to navigate to new page

---

### 5️⃣ **Navigation Completed**
```
[INFO] 📄 [Step 14] Navigation completed — validating page load
{
  "step": 14,
  "action": "navigation-complete",
  "url_before": "print.html",
  "url_after": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1",
  "hasAddonParameter": true
}

[INFO] ✓ [Step 14] Navigation validation
{
  "step": 14,
  "checkData": {
    "navigatedSuccessfully": true,
    "parameterPreserved": true,
    "currentUrl": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
  }
}
```

#### ✅ **Critical Checks:**
- ✅ `"url_after"` contains `/checkin/view.html`
- ✅ `"hasAddonParameter": true` — The `?addonOptionIn=1` parameter is preserved
- ✅ `"navigatedSuccessfully": true` — Navigation completed

#### ❌ **If Parameter Missing:**
```
"parameterPreserved": false
"url_after": "https://www.goindigo.in/checkin/view.html"
```
⚠️ Parameter was stripped! This could cause download issues.

---

### 6️⃣ **Element Validation (Retry Logic)**
```
⏳ [Step 14] Validating page load (attempt 1/3)
{
  "step": 14,
  "action": "validate-page-load",
  "attempt": 1,
  "maxAttempts": 3
}

[DEBUG] [Step 14] Element validation result
{
  "step": 14,
  "elementsStatus": [
    { "selector": "div.wc-passenger-selection", "found": true, "visible": true },
    { "selector": ".boarding-pass-action-container", "found": true, "visible": true },
    { "selector": "[class*=\"passenger\"]", "found": true, "visible": true }
  ]
}

[INFO] ✅ [Step 14] All required elements loaded and visible — ready for passenger 1 download
{
  "step": 14,
  "action": "all-elements-ready",
  "elementsFound": [
    { "selector": "div.wc-passenger-selection", "found": true, "visible": true },
    { "selector": ".boarding-pass-action-container", "found": true, "visible": true },
    { "selector": "[class*=\"passenger\"]", "found": true, "visible": true }
  ]
}
```

#### ✅ **Success Case:**
- All selectors have `"found": true`
- All selectors have `"visible": true`
- Message shows "✅ All required elements loaded and visible"

#### 🔄 **Retry Case (If Elements Not Ready):**
```
[WARN] [Step 14] Some elements not ready — waiting and retrying (1/3)
{
  "step": 14,
  "attempt": 1,
  "elementsStatus": [
    { "selector": "div.wc-passenger-selection", "found": false, "visible": false },
    { "selector": ".boarding-pass-action-container", "found": true, "visible": true },
    { "selector": "[class*=\"passenger\"]", "found": true, "visible": true }
  ]
}

// Wait 1.5-2.5 seconds...

⏳ [Step 14] Validating page load (attempt 2/3)
// Check again...
```

#### ⏱️ **Timeout Case:**
```
[ERROR] [Step 14] Required elements still not loaded after retries — proceeding anyway (non-fatal)
{
  "step": 14,
  "elementsStatus": [
    { "selector": "div.wc-passenger-selection", "found": false, "visible": false },
    { "selector": ".boarding-pass-action-container", "found": false, "visible": false },
    { "selector": "[class*=\"passenger\"]", "found": false, "visible": false }
  ]
}
```

⚠️ **Non-fatal warning**: Page validation timed out, but Step 14.5 will proceed anyway.

---

## STEP 14.5: Detailed Log Flow

### 1️⃣ **Step 14.5 Start**
```
[INFO] ┌─ [Step 14.5] STARTING PASSENGER 1 DOWNLOAD ─────────────────────────
{
  "step": "14.5",
  "action": "step-start",
  "totalPassengers": 2,
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

[INFO] ⏳ [Step 14.5] Preparing to download passenger 1 (Mr. VIJAY KUMAR YERRAM) — validating page load
{
  "step": "14.5",
  "action": "download-first-passenger-start",
  "passengerNum": 1,
  "totalPassengers": 2,
  "passengerName": "Mr. VIJAY KUMAR YERRAM",
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

[INFO] [Step 14.5] Passenger details: 1/2
{
  "step": "14.5",
  "passengerData": {
    "passengerNum": 1,
    "name": "Mr. VIJAY KUMAR YERRAM",
    "totalPassengersToProcess": 2,
    "remainingPassengers": 1
  }
}
```

✅ **What this means:**
- Step 14.5 is starting
- Passenger 1's name is shown
- Total passengers = 2, so 1 remaining after this
- Current URL has the `?addonOptionIn=1` parameter

---

### 2️⃣ **Pre-Download Page Validation**
```
⏳ [Step 14.5] Checking if page is ready for download (attempt 1/3)
{
  "step": "14.5",
  "action": "pre-download-validation",
  "attempt": 1
}

[DEBUG] [Step 14.5] Element check result
{
  "step": "14.5",
  "elementsStatus": [
    { "selector": "div.wc-passenger-selection", "found": true },
    { "selector": "[class*=\"boarding-pass\"]", "found": true },
    { "selector": "button::-p-text(Download)", "found": true },
    { "selector": "a::-p-text(Download)", "found": true }
  ]
}

[INFO] ✅ [Step 14.5] Page ready — proceeding with passenger 1 download
{
  "step": "14.5",
  "action": "page-ready"
}
```

#### ✅ **Success:** All elements found
- Passenger selection visible
- Boarding pass elements present
- Download button ready

#### 🔄 **Retry:** Some elements missing
```
[WARN] [Step 14.5] Page still loading — waiting and retrying (1/3)
```

---

### 3️⃣ **Download Initiation**
```
[INFO] 📥 [Step 14.5] Calling downloadBoardingPass for passenger 1
{
  "step": "14.5",
  "action": "calling-download",
  "passengerNum": 1,
  "passengerName": "Mr. VIJAY KUMAR YERRAM",
  "passengerIndex": 0,
  "currentUrl": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

[DEBUG] [Step 14.5] Download process steps
{
  "step": "14.5",
  "action": "download-process",
  "steps": [
    "1. Expand passenger selection list",
    "2. Click specific passenger (Mr. VIJAY KUMAR YERRAM)",
    "3. Download PDF",
    "4. Upload to S3",
    "5. Track result"
  ]
}
```

Inside `downloadBoardingPass()`:
```
[DEBUG] downloadBoardingPass: expanding passenger selection list
[DEBUG] downloadBoardingPass: clicking passenger [Mr. VIJAY KUMAR YERRAM]
[DEBUG] downloadBoardingPass: downloading PDF file
[INFO] downloadBoardingPass: PDF saved locally
  {
    "localPath": "/absolute/path/to/boarding-passes/VIJAY_KUMAR_YERRAM_bp.pdf"
  }

[INFO] ✅ downloadBoardingPass: S3 upload completed
  {
    "s3Key": "boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf",
    "s3Url": "https://s3.region.amazonaws.com/bucket/boarding-passes/...",
    "bucket": "boarding-passes-bucket",
    "region": "us-east-1"
  }
```

---

### 4️⃣ **Download Completion & S3 Upload Status**
```
[INFO] ✅ [Step 14.5] First passenger boarding pass downloaded & stored in S3
{
  "step": "14.5",
  "action": "first-passenger-complete",
  "passengerNum": 1,
  "passengerName": "Mr. VIJAY KUMAR YERRAM",
  "downloadResult": {
    "s3Key": "boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf",
    "s3Url": "https://s3.region.amazonaws.com/...",
    "bucket": "boarding-passes-bucket"
  },
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

[INFO] [Step 14.5] S3 Upload Result
{
  "step": "14.5",
  "s3UploadStatus": {
    "s3Key": "boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf",
    "s3Url": "https://s3.region.amazonaws.com/...",
    "bucket": "boarding-passes-bucket",
    "region": "us-east-1"
  }
}
```

✅ **Critical Info:**
- `s3Key` shows full S3 path
- `s3Url` shows public access URL
- Passenger 1's boarding pass is now in S3

---

### 5️⃣ **Navigate to Base Web-Check-in Page**
```
[INFO] 🔄 [Step 14.5] Preparing to navigate to base web-check-in page for orchestrator
{
  "step": "14.5",
  "action": "navigate-to-base-page-start",
  "currentUrl": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1",
  "targetUrl": "https://www.goindigo.in/web-check-in.html"
}

[INFO] 🧹 [Step 14.5] Parameter removal: addonOptionIn parameter will be stripped
{
  "step": "14.5",
  "action": "parameter-removal",
  "beforeUrl": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1",
  "afterUrl": "https://www.goindigo.in/web-check-in.html"
}

[DEBUG] [Step 14.5] Initiating navigation...
[DEBUG] [Step 14.5] Navigation completed, page loaded
  {
    "url": "https://www.goindigo.in/web-check-in.html"
  }

[INFO] ✅ [Step 14.5] Successfully navigated to /web-check-in.html (clean base URL)
{
  "step": "14.5",
  "action": "navigate-success",
  "url": "https://www.goindigo.in/web-check-in.html"
}
```

✅ **Verification:**
- `"url"` is now `/web-check-in.html` (NO `?addonOptionIn=1` parameter)
- Parameter successfully stripped
- Clean base URL ready for orchestrator

---

### 6️⃣ **Base Page Element Validation**
```
[INFO] ⏳ [Step 14.5] Validating base page load (attempt 1/3)

[DEBUG] [Step 14.5] Base page element check
{
  "basePageStatus": [
    { "selector": "input[placeholder*=\"PNR\"]", "found": true, "visible": true },
    { "selector": "input[placeholder*=\"Email\"]", "found": true, "visible": true },
    { "selector": "button[type=\"submit\"]", "found": true, "visible": true }
  ]
}

[INFO] ✅ [Step 14.5] Base page fully loaded — ready for orchestrator (passengers 2+)
{
  "step": "14.5",
  "action": "base-page-ready",
  "url": "https://www.goindigo.in/web-check-in.html"
}
```

✅ **Form Elements Ready:**
- PNR input field present
- Email input field present
- Submit button present
- All visible and clickable

---

### 7️⃣ **Step 14.5 Complete**
```
[INFO] └─ [Step 14.5] STEP COMPLETE ─────────────────────────────────────
{
  "step": "14.5",
  "action": "step-complete"
}
```

✅ **Ready for orchestrator loop with passengers 2+**

---

### ❌ **Error Cases**

#### **Error: First Passenger Download Failed**
```
[ERROR] ❌ [Step 14.5] First passenger download failed (non-fatal for orchestrator)
{
  "step": "14.5",
  "action": "first-passenger-failed",
  "err": "Passenger element not found or timeout",
  "errorType": "TimeoutError",
  "stack": [
    "at downloadBoardingPass (index.js:2500:15)",
    "at _handleCheckInFlow (index.js:4062:20)",
    "at checkIn (index.js:4400:30)"
  ],
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

[WARN] ⚠️ [Step 14.5] Continuing to orchestrator — will attempt to process remaining passengers
```

⚠️ Passenger 1 download failed, but orchestrator will still try passengers 2+

#### **Error: Navigation to Base Page Failed**
```
[ERROR] ❌ [Step 14.5] Navigation to base page failed — orchestrator may not have clean state
{
  "step": "14.5",
  "action": "navigation-failed",
  "err": "net::ERR_NAME_NOT_RESOLVED or timeout"
}
```

⚠️ Navigation issue, orchestrator may start with wrong page state

---

## ORCHESTRATOR LOOP: Detailed Log Flow

### 1️⃣ **Loop Start**
```
[INFO] ======================================================================
[INFO] 🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP STARTING
[INFO] Note: Passenger 1 already downloaded in checkIn() Step 14.5
[INFO] Total passengers: 2
[INFO] Processing remaining passengers: 1 (passengers 2+)
[INFO] ======================================================================
```

✅ **Loop header shows:**
- Total passenger count
- How many remain to process
- Reminder that passenger 1 already done

---

### 2️⃣ **Processing Passenger 2**
```
[INFO] ──────────────────────────────────────────────────────────────────
[INFO] 📋 [Passenger 2/2] Processing: Mr. RAJESH DONKESHWAR
[INFO] Mobile: 9849304255 | Email: domops@uniglobesrisaitravel.com
[INFO] ──────────────────────────────────────────────────────────────────

[INFO] ======================================================================
[INFO] [4/7] ▶ START: downloadBoardingPass [Passenger 2/2]
[INFO] ======================================================================

[INFO] [Passenger 2] Starting download flow
{
  "passengerNum": 2,
  "passengerName": "Mr. RAJESH DONKESHWAR",
  "mobile": "9849304255",
  "email": "domops@uniglobesrisaitravel.com",
  "action": "Expand passenger list → Click passenger → Download PDF → Upload S3 → Return to base"
}

[INFO] ⏳ [Passenger 2] Expanding passenger selection list...
```

---

### 3️⃣ **Passenger Download In Progress**
```
// Inside downloadBoardingPass for passenger 2
[DEBUG] downloadBoardingPass: expanding passenger selection list
[DEBUG] downloadBoardingPass: clicking passenger [Mr. RAJESH DONKESHWAR]
[DEBUG] downloadBoardingPass: downloading PDF file
[INFO] downloadBoardingPass: PDF saved locally
[INFO] ✅ downloadBoardingPass: S3 upload completed
  {
    "s3Key": "boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf",
    "s3Url": "https://s3.region.amazonaws.com/...",
    "bucket": "boarding-passes-bucket"
  }
```

---

### 4️⃣ **Passenger Download Success**
```
[INFO] ✅ [Passenger 2] Boarding pass downloaded & stored in S3
{
  "passengerNum": 2,
  "name": "Mr. RAJESH DONKESHWAR",
  "localPath": "/absolute/path/to/boarding-passes/RAJESH_DONKESHWAR_bp.pdf",
  "s3Key": "boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf",
  "s3Url": "https://s3.region.amazonaws.com/...",
  "bucket": "boarding-passes-bucket",
  "region": "us-east-1"
}

[INFO] [4/7] ✓ DONE: downloadBoardingPass [Passenger 2/2]
{
  "passengerNum": 2,
  "passengerName": "Mr. RAJESH DONKESHWAR",
  "status": "SUCCESS",
  "s3Key": "boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf",
  "s3Backed": true
}

[INFO] [Passenger 2] Complete ✓ → This was the last passenger
```

---

### 5️⃣ **Multi-Passenger Summary**
```
[INFO] ======================================================================
[INFO] 📊 MULTI-PASSENGER DOWNLOAD SUMMARY
[INFO] ======================================================================
[INFO]   ✅ Passenger 1 (Mr. VIJAY KUMAR YERRAM): ✓ S3: boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf
[INFO]   ✅ Passenger 2 (Mr. RAJESH DONKESHWAR): ✓ S3: boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf
[INFO] ======================================================================

[INFO] 📊 FINAL SUMMARY
[INFO]    Total passengers: 2
[INFO]    Successfully downloaded: 2
[INFO]    Failed: 0
[INFO]    ✅ ALL PASSENGERS DOWNLOADED SUCCESSFULLY
[INFO] ======================================================================
```

---

### ❌ **Error During Passenger Download**
```
[ERROR] ❌ [Passenger 2] FAILED - Passenger element not found or timeout
{
  "passengerNum": 2,
  "name": "Mr. RAJESH DONKESHWAR",
  "mobile": "9849304255",
  "email": "domops@uniglobesrisaitravel.com",
  "err": "Element not found",
  "errorType": "TimeoutError",
  "stack": [
    "at downloadBoardingPass (index.js:2500:15)",
    "at runBooking (orchestrator.js:303:20)"
  ]
}

[INFO] [Passenger 2] Error logged — continuing to next passenger
```

⚠️ Non-fatal: Loop continues to next passenger (if exists)

---

## Summary Statistics in Logs

Look for these patterns to understand final results:

### ✅ **All Success**
```
[INFO]    Total passengers: 2
[INFO]    Successfully downloaded: 2
[INFO]    Failed: 0
[INFO]    ✅ ALL PASSENGERS DOWNLOADED SUCCESSFULLY
```

### ⚠️ **Partial Success**
```
[INFO]    Total passengers: 3
[INFO]    Successfully downloaded: 2
[INFO]    Failed: 1
[INFO] ⚠️ Some passengers failed — see error logs above
```

### ❌ **All Failed**
```
[INFO]    Total passengers: 2
[INFO]    Successfully downloaded: 0
[INFO]    Failed: 2
```

---

## Tips for Debugging

### 1. Find All Toast-Related Messages
```bash
grep -i "toast\|success" run.log
```

### 2. Find All Navigation Messages
```bash
grep "Navigation\|navigate" run.log
```

### 3. Find All Element Validation Failures
```bash
grep "found.*false\|visible.*false" run.log
```

### 4. Find All S3 Upload Results
```bash
grep "s3Key\|s3Url\|S3 Upload" run.log
```

### 5. Find All Retry Attempts
```bash
grep "attempt\|retry\|Retry" run.log
```

### 6. See Complete Step 14.5 Flow
```bash
grep "\[Step 14.5\]" run.log
```

### 7. See Complete Orchestrator Loop
```bash
grep "Passenger [0-9]" run.log | grep -E "Processing:|Success:|FAILED"
```

---

## Common Issues & How to Debug

### Issue: "Toast not detected"
**Logs to check:**
```
grep "hasToast" run.log
```
If `"hasToast": false`, toast element not found. Check:
- Page actually loaded successfully
- Toast has expected classes (`[class*="toast"]`, `[class*="snack"]`)
- Try waiting longer

### Issue: "Page validation timeout"
**Logs to check:**
```
grep "Required elements still not loaded\|validation timed out" run.log
```
If timeout on attempt 3/3:
- Page may still be loading
- Selectors may not match page structure
- Try increasing retry count or wait time

### Issue: "Parameter not preserved"
**Logs to check:**
```
grep "parameterPreserved" run.log
```
If `"parameterPreserved": false`:
- URL parameter was stripped
- Download may fail
- Check if navigation completed correctly

### Issue: "S3 upload failed"
**Logs to check:**
```
grep "s3Key.*N/A\|S3 upload completed" run.log
```
If S3 key shows "N/A":
- Upload failed
- File stored locally only
- Check S3 credentials and permissions

---

## Log Enhancement Summary

Enhanced logging was added to:
1. ✅ **Step 14** - Toast detection, button search, navigation validation
2. ✅ **Step 14.5** - Pre-download validation, download progress, S3 upload status, base page navigation
3. ✅ **Orchestrator Loop** - Passenger processing, download progress, final summary

All logs include:
- ✅ Clear action descriptions with emoji indicators
- ✅ Detailed structured JSON data
- ✅ Validation attempt numbers (e.g., `attempt 1/3`)
- ✅ Element status checks (found/visible)
- ✅ Error types and stack traces
- ✅ S3 upload results (key, URL, bucket)
- ✅ Success/warning/error indicators

---

## Log Color/Format Guide

| Symbol | Meaning | Example |
|--------|---------|---------|
| ✅ | Success | `✅ [Step 14.5] First passenger boarding pass downloaded & stored in S3` |
| ❌ | Error | `❌ [Passenger 2] FAILED` |
| ⚠️ | Warning | `⚠️ [Step 14] No toast detected` |
| 📋 | Info/Data | `📋 [Step 14] TOAST DETECTION` |
| 🔘 | Button action | `🔘 [Step 14] "Go to web check-in" button found` |
| 📄 | Navigation | `📄 [Step 14] Navigation completed` |
| 📥 | Download start | `📥 [Step 14.5] Calling downloadBoardingPass` |
| 🔍 | Search | `🔍 [Step 14] Looking for "Go to web check-in" button` |
| 🔄 | Retry/Loop | `🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP` |
| 📊 | Summary | `📊 MULTI-PASSENGER DOWNLOAD SUMMARY` |
| ⏳ | Wait/Validate | `⏳ [Step 14.5] Checking if page is ready` |
| 🧹 | Cleanup | `🧹 [Step 14.5] Parameter removal` |
