# IndiGo Boarding Pass Automation - Popup Messages & Log Reference

## Overview
This document maps all popup messages that appear during the automation flow to their corresponding log entries. Use this to understand what's happening at each step and debug issues.

---

## STEP 14: Success Toast Detection & "Go to Web Check-in" Click

### 📍 **Location & Trigger**
- **File**: `Automation/src/airlines/indigo/index.js`
- **Function**: `_handleCheckInFlow()`
- **Trigger**: After "Agree and Continue" button clicked successfully (Step 13)
- **Current Page**: `https://www.goindigo.in/book/print.html`

---

### 🎯 **POPUP 1: Success Toast on print.html**

#### **Expected Message**
```
"Your check-in request has been processed successfully" 
or similar success confirmation
```

#### **Log Entries**
```javascript
[INFO] _handleCheckInFlow: [Step 14] Waiting for success toast on print.html

[INFO] 📋 [Step 14] TOAST DETECTION — After successful check-in on print.html
{
  "step": 14,
  "pageState": {
    "url": "https://www.goindigo.in/book/print.html",
    "title": "Print",
    "toastElements": [
      {
        "tag": "DIV",
        "text": "Your check-in request has been processed successfully",
        "className": "toast-success",
        "visible": true
      }
    ],
    "hasToast": true
  }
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
```

#### **Expected Behavior**
✅ Toast appears with success message  
✅ All required elements become visible  
✅ Page is ready for "Go to web check-in" button click

#### **What to Look For in Logs**
- `"hasToast": true` — Toast element detected
- `"visible": true` in toastElements — Toast is actually visible
- All elements in elementsStatus have `"found": true` and `"visible": true`

#### **Troubleshooting**
❌ **If "hasToast": false**  
→ Toast not detected. Check if page loaded correctly or try again.

❌ **If "visible": false**  
→ Toast element found but not visible. Wait longer or check page state.

---

### 🔘 **POPUP 2: "Go to Web Check-in" Button**

#### **Expected Location**
```
Button text: "Go to web check-in" or "Go to web check in"
HTML: <button> or <a> tag, often in footer area
```

#### **Log Entries Before Click**
```javascript
[INFO] 🔘 [Step 14] "Go to web check-in" button found — clicking ONCE to return to base page
{
  "step": 14,
  "action": "click-go-to-web-checkin",
  "selector": "::-p-text(Go to web check-in)",
  "url_before": "https://www.goindigo.in/book/print.html"
}
```

#### **Log Entries After Click & Navigation**
```javascript
[INFO] 📄 [Step 14] Navigation completed — waiting for page to fully load
{
  "step": 14,
  "action": "navigation-complete",
  "url_after": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

⏳ [Step 14] Validating page load (attempt 1/3)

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

#### **Expected Behavior**
✅ Button is clicked successfully  
✅ Navigation to `/checkin/view.html?addonOptionIn=1` occurs  
✅ Page validates elements (may retry 1-3 times)  
✅ All required elements become visible

#### **Retry Logic**
If elements not ready after 1st attempt:
```javascript
[WARN] [Step 14] Some elements not ready — waiting and retrying (1/3)
// Wait 1.5-2.5 seconds
[INFO] ⏳ [Step 14] Validating page load (attempt 2/3)
// Checks elements again...
```

After 3 attempts:
```javascript
[ERROR] [Step 14] Required elements still not loaded after retries — proceeding anyway (non-fatal)
// Still proceeds but logs warning
```

#### **What to Look For in Logs**
- ✅ `selector` field shows which selector matched (confirms button found)
- ✅ `url_before` = `print.html`
- ✅ `url_after` = `/checkin/view.html?addonOptionIn=1` (WITH parameter)
- ✅ Multiple validation attempts if elements slow to load
- ✅ Final message contains "✅" (success) or "[ERROR]" (timeout, but continued)

#### **Troubleshooting**
❌ **If "Go to web check-in" button not found**  
→ Log shows `[WARN] [Step 14] "Go to web check-in" button not found`  
→ May already be at base page, continue to Step 14.5

❌ **If URL doesn't change**  
→ Navigation failed, check page state logs  
→ Selectors may not match

❌ **If elements timeout (attempt 3/3)**  
→ Log shows `[ERROR] [Step 14] Required elements still not loaded after retries`  
→ Non-fatal, proceeds anyway, but page may not be ready

---

## STEP 14.5: Download Passenger 1's Boarding Pass

### 📍 **Location & Trigger**
- **File**: `Automation/src/airlines/indigo/index.js`
- **Function**: `_handleCheckInFlow()` (continuation)
- **Trigger**: After Step 14 completes
- **Current Page**: `https://www.goindigo.in/checkin/view.html?addonOptionIn=1`

---

### ⏳ **POPUP 3: Pre-Download Page Load Validation**

#### **Log Entry**
```javascript
[INFO] ⏳ [Step 14.5] Preparing to download passenger 1 — validating page load
{
  "step": "14.5",
  "action": "download-first-passenger-start",
  "passengerName": "Mr. VIJAY KUMAR YERRAM",
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}

⏳ [Step 14.5] Checking if page is ready for download (attempt 1/3)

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

#### **Expected Behavior**
✅ Validates that passenger list elements exist  
✅ Checks for download button  
✅ May retry 1-3 times if elements loading

#### **Retry Logic**
```javascript
[WARN] [Step 14.5] Page still loading — waiting and retrying (1/3)
// Wait 1.5-2.5 seconds
⏳ [Step 14.5] Checking if page is ready for download (attempt 2/3)
```

If timeout:
```javascript
[WARN] [Step 14.5] Page validation timed out — proceeding anyway (non-fatal)
```

#### **What to Look For in Logs**
- ✅ `"passengerName"` field shows passenger 1's name
- ✅ `"url"` contains `?addonOptionIn=1` parameter
- ✅ All elements in elementsStatus have `"found": true`
- ✅ Message contains "✅ Page ready" or "[WARN] timed out"

---

### 📥 **POPUP 4: Calling downloadBoardingPass for Passenger 1**

#### **Log Entry**
```javascript
[INFO] 📥 [Step 14.5] Calling downloadBoardingPass for passenger 1
{
  "step": "14.5",
  "action": "calling-download",
  "passengerName": "Mr. VIJAY KUMAR YERRAM"
}
```

#### **Expected Behavior**
This is when the download action begins:
1. Expand passenger list (if needed)
2. Click on passenger 1's name
3. Download PDF to local directory
4. Upload to S3 bucket
5. Return boarding pass file info

#### **What Happens Inside downloadBoardingPass**
```javascript
// These logs appear WITHIN the downloadBoardingPass function
[DEBUG] downloadBoardingPass: expanding passenger selection list
[DEBUG] downloadBoardingPass: clicking passenger [Mr. VIJAY KUMAR YERRAM]
[DEBUG] downloadBoardingPass: downloading PDF file
[INFO] downloadBoardingPass: PDF saved locally
[INFO] ✅ downloadBoardingPass: S3 upload completed
{
  "s3Key": "boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf",
  "s3Url": "https://s3.region.amazonaws.com/bucket/...",
  "bucket": "boarding-passes-bucket"
}
```

---

### ✅ **POPUP 5: Passenger 1 Download Success**

#### **Log Entry**
```javascript
[INFO] ✅ [Step 14.5] First passenger boarding pass downloaded & stored in S3
{
  "step": "14.5",
  "action": "first-passenger-complete",
  "passengerName": "Mr. VIJAY KUMAR YERRAM",
  "url": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1"
}
```

#### **Expected Behavior**
✅ Passenger 1's boarding pass successfully downloaded  
✅ S3 upload completed  
✅ File is stored in S3 bucket

---

### 🔄 **POPUP 6: Navigate to Base Web Check-in Page**

#### **Log Entry Before Navigation**
```javascript
[INFO] 📄 [Step 14.5] Navigating to base web-check-in page for orchestrator
{
  "step": "14.5",
  "action": "navigate-to-base-page",
  "target_url": "https://www.goindigo.in/web-check-in.html"
}
```

#### **Log Entry During Validation**
```javascript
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

#### **Retry Logic**
```javascript
[WARN] [Step 14.5] Base page still loading — waiting and retrying (1/3)
[WARN] [Step 14.5] Base page validation timed out — orchestrator may proceed with caution (non-fatal)
```

#### **Expected Behavior**
✅ Navigate from `/checkin/view.html?addonOptionIn=1` to `/web-check-in.html`  
✅ Parameter is removed (clean base URL)  
✅ Form elements (PNR input, Email input, Submit button) are visible  
✅ Ready for Orchestrator to process passengers 2+

#### **What to Look For in Logs**
- ✅ `target_url` = `https://www.goindigo.in/web-check-in.html` (clean URL)
- ✅ All form elements have `"found": true` and `"visible": true`
- ✅ Final message contains "ready for orchestrator"

---

### ❌ **POPUP 7: Errors During Step 14.5 (Non-fatal)**

#### **Log Entry**
```javascript
[ERROR] ❌ [Step 14.5] First passenger download failed (non-fatal for orchestrator)
{
  "step": "14.5",
  "action": "first-passenger-failed",
  "err": "Error message here"
}

// OR

[ERROR] ❌ [Step 14.5] Navigation to base page failed — orchestrator may not have clean state
{
  "step": "14.5",
  "action": "navigation-failed",
  "err": "Error message here"
}
```

#### **What This Means**
⚠️ Step 14.5 failed, but flow continues anyway (non-fatal)  
⚠️ Orchestrator will still try to process passengers 2+  
⚠️ May proceed without clean state, could cause issues

---

## ORCHESTRATOR LOOP: Passengers 2+

### 📍 **Location & Trigger**
- **File**: `Automation/src/orchestrator.js`
- **Function**: `runBooking()`
- **Trigger**: After checkIn() completes (which includes Step 14.5)
- **Current Page**: `https://www.goindigo.in/web-check-in.html`

---

### 🔄 **POPUP 8: Multi-Passenger Loop Start**

#### **Log Entry**
```javascript
[INFO] ======================================================================
[INFO] 🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP STARTING
[INFO] Note: Passenger 1 already downloaded in checkIn() Step 14.5
[INFO] Total passengers: 2
[INFO] Processing remaining passengers: 1 (passengers 2+)
[INFO] ======================================================================
```

#### **Expected Behavior**
✅ Loop header shows total passengers and count of remaining passengers  
✅ Reminds that passenger 1 was already downloaded

---

### 👤 **POPUP 9: Processing Each Passenger (2, 3, 4...)**

#### **Log Entry for Passenger 2**
```javascript
[INFO] ──────────────────────────────────────────────────────────────────
[INFO] 📋 [Passenger 2/2] Processing: Mr. RAJESH DONKESHWAR
[INFO] ──────────────────────────────────────────────────────────────────

[INFO] ======================================================================
[INFO] [4/7] ▶ START: downloadBoardingPass [Passenger 2/2]
[INFO] ======================================================================

[INFO] [Passenger 2] Starting download flow
{
  "passengerNum": 2,
  "passengerName": "Mr. RAJESH DONKESHWAR",
  "action": "Expand passenger list → Click passenger → Download PDF → Upload S3 → Return to base"
}

// Inside downloadBoardingPass for this passenger
[DEBUG] downloadBoardingPass: expanding passenger selection list
[DEBUG] downloadBoardingPass: clicking passenger [Mr. RAJESH DONKESHWAR]
[DEBUG] downloadBoardingPass: downloading PDF file
[INFO] downloadBoardingPass: PDF saved locally
[INFO] ✅ downloadBoardingPass: S3 upload completed

[INFO] ✅ [Passenger 2] Boarding pass downloaded & stored in S3
{
  "passengerNum": 2,
  "name": "Mr. RAJESH DONKESHWAR",
  "localPath": "/path/to/boarding-passes/RAJESH_DONKESHWAR_bp.pdf",
  "s3Key": "boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf",
  "s3Url": "https://s3.region.amazonaws.com/..."
}

[INFO] [4/7] ✓ DONE: downloadBoardingPass [Passenger 2/2]
{
  "passengerNum": 2,
  "passengerName": "Mr. RAJESH DONKESHWAR",
  "status": "SUCCESS",
  "s3Key": "boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf",
  "s3Backed": true
}
```

#### **Expected Behavior**
✅ Each passenger gets clear log header  
✅ Passenger name shown in logs  
✅ Download progress logged (expand, click, download, S3 upload)  
✅ Success message shows S3 key and URL

---

### 📊 **POPUP 10: Multi-Passenger Summary**

#### **Log Entry**
```javascript
[INFO] ======================================================================
[INFO] 📊 MULTI-PASSENGER DOWNLOAD SUMMARY
[INFO] ======================================================================
[INFO]   ✅ Passenger 1 (Mr. VIJAY KUMAR YERRAM): ✓ S3: boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf
[INFO]   ✅ Passenger 2 (Mr. RAJESH DONKESHWAR): ✓ S3: boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf
[INFO] ======================================================================
[INFO] Summary: 2 successful, 0 failed
[INFO] ======================================================================
```

#### **Expected Behavior**
✅ Lists all passengers with their S3 status  
✅ Shows success/failure count  
✅ Clear summary

---

### ❌ **POPUP 11: Passenger Download Error (Non-fatal)**

#### **Log Entry**
```javascript
[ERROR] ❌ [Passenger 3] FAILED - [Error message here]
{
  "passengerNum": 3,
  "name": "Mr. THIRD PASSENGER",
  "err": "Element not found or other error",
  "stack": [
    "at downloadBoardingPass (index.js:2500:15)",
    "at runBooking (orchestrator.js:303:20)"
  ]
}
```

#### **What This Means**
⚠️ This passenger's download failed  
✅ Loop continues to next passenger  
✅ Failure is tracked but doesn't stop the entire process

---

## Quick Reference: Log Patterns to Watch

### ✅ **SUCCESS Indicators**
```
[INFO] ✅ [Step 14] All required elements loaded and visible
[INFO] ✅ [Step 14.5] Page ready — proceeding with passenger 1 download
[INFO] ✅ [Step 14.5] First passenger boarding pass downloaded & stored in S3
[INFO] ✅ [Step 14.5] Base page fully loaded — ready for orchestrator
[INFO]   ✅ Passenger 2 (name): ✓ S3: boarding-passes/...
```

### ⚠️ **WARNING Indicators**
```
[WARN] [Step 14] Some elements not ready — waiting and retrying
[WARN] [Step 14.5] Page validation timed out — proceeding anyway (non-fatal)
[WARN] [Step 14] "Go to web check-in" button not found
```

### ❌ **ERROR Indicators**
```
[ERROR] ❌ [Step 14.5] First passenger download failed (non-fatal for orchestrator)
[ERROR] ❌ [Step 14.5] Navigation to base page failed
[ERROR] ❌ [Passenger X] FAILED - [error message]
```

### 🔄 **RETRY Indicators**
```
⏳ [Step 14] Validating page load (attempt 1/3)
[WARN] [Step 14] Some elements not ready — waiting and retrying (1/3)
⏳ [Step 14.5] Checking if page is ready for download (attempt 2/3)
```

---

## How to Debug Using These Logs

### Scenario 1: "Page never loads after Step 14"
1. Look for `[Step 14] Navigation completed` with `url_after` = `/checkin/view.html?addonOptionIn=1`
2. Check if validation attempts show elements: `"found": false` or `"visible": false`
3. If 3 attempts fail: `[ERROR] [Step 14] Required elements still not loaded after retries`
4. **Fix**: Increase wait time or check page structure

### Scenario 2: "Passenger 1 not downloaded"
1. Look for `⏳ [Step 14.5] Checking if page is ready for download`
2. If `[WARN] Page validation timed out`, page may not be ready
3. Check if `[INFO] 📥 [Step 14.5] Calling downloadBoardingPass` appears
4. If not, page wasn't ready. If yes, check within downloadBoardingPass logs
5. **Fix**: Ensure Step 14 element validation succeeds

### Scenario 3: "Orchestrator loop doesn't start"
1. Check if `[INFO] ✅ [Step 14.5] Base page fully loaded — ready for orchestrator` appears
2. If missing, base page validation failed
3. Look for `🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP STARTING`
4. If missing, orchestrator not reaching loop
5. **Fix**: Ensure Step 14.5 base page navigation succeeds

### Scenario 4: "Passenger 2+ not downloading"
1. Look for `📋 [Passenger 2/X] Processing: [name]`
2. Check if `[Passenger 2] Starting download flow` appears
3. Look for `[Passenger 2] Boarding pass downloaded & stored in S3`
4. If download flow starts but doesn't complete: check error logs after it
5. **Fix**: Check passenger element selectors or page state

---

## Log File Location

```
Automation/logs/
├── YYYY-MM-DD_HH-MM-SS_indigo_[PNR]/
│   ├── run.log          (Main orchestrator log)
│   ├── failure.png      (Screenshot on error)
│   └── indigo.log       (Airline-specific logs)
```

All popup messages and their detailed logs can be found in these files!
