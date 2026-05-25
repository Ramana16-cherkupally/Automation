# Logging Enhancement Summary

## What Was Added

I've enhanced the entire multi-passenger boarding pass automation flow with comprehensive logging at every step. This makes it easy to understand what's happening and debug issues.

---

## Files Created

### 1. **POPUP_MESSAGES_AND_LOGS.md** 
   - **Purpose**: Maps all popup messages to their corresponding log entries
   - **Contains**:
     - All 11 popup events explained
     - Expected log messages for each popup
     - What to look for in logs for success/failure
     - Troubleshooting guide
     - Log pattern reference

   **Where to find**: `Automation/docs/POPUP_MESSAGES_AND_LOGS.md`

### 2. **ENHANCED_LOGGING_GUIDE.md**
   - **Purpose**: Detailed guide on reading and debugging logs
   - **Contains**:
     - Step 14 detailed flow (6 substeps)
     - Step 14.5 detailed flow (7 substeps)
     - Orchestrator loop flow (5 substeps)
     - Error cases and how to debug them
     - Log filtering commands
     - Common issues & solutions
     - Log color/format guide

   **Where to find**: `Automation/docs/ENHANCED_LOGGING_GUIDE.md`

---

## Code Changes Made

### **File: `Automation/src/orchestrator.js`** (Lines 272-367)

Enhanced logging added:
- ✅ Loop start header with passenger counts
- ✅ Each passenger's mobile and email in logs
- ✅ Download flow details before calling downloadBoardingPass
- ✅ Progress indicator for each passenger
- ✅ S3 upload status (key, URL, bucket, region)
- ✅ Success/failure tracking with detailed info
- ✅ Next passenger indicator
- ✅ Final summary with stats
- ✅ Color-coded results (✅ success, ❌ failure)

**Example output:**
```
[INFO] 🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP STARTING
[INFO] Note: Passenger 1 already downloaded in checkIn() Step 14.5
[INFO] Total passengers: 2
[INFO] Processing remaining passengers: 1 (passengers 2+)

[INFO] 📋 [Passenger 2/2] Processing: Mr. RAJESH DONKESHWAR
[INFO] Mobile: 9849304255 | Email: domops@uniglobesrisaitravel.com

[INFO] ✅ [Passenger 2] Boarding pass downloaded & stored in S3

[INFO] 📊 FINAL SUMMARY
[INFO]    Total passengers: 2
[INFO]    Successfully downloaded: 2
[INFO]    Failed: 0
[INFO]    ✅ ALL PASSENGERS DOWNLOADED SUCCESSFULLY
```

---

### **File: `Automation/src/airlines/indigo/index.js`** (Multiple locations)

#### **STEP 14 Enhancements (Lines 3825-3900)**

Enhanced toast detection logging:
- ✅ Step start message
- ✅ Toast detection with element count
- ✅ All visible toast elements listed (text, className, visible status)
- ✅ Toast count confirmation
- ✅ Warning if no toast detected

Enhanced "Go to web check-in" button search:
- ✅ Search start with selector count
- ✅ Button found confirmation with selector info
- ✅ Button element details (tagName, innerText, className, ariaLabel)
- ✅ Click execution progress
- ✅ Navigation completion with URL verification
- ✅ Parameter preservation check
- ✅ Navigation validation

**Example output:**
```
[INFO] ⏳ [Step 14] Starting toast detection on print.html

[INFO] 📋 [Step 14] TOAST DETECTION — After successful check-in on print.html
{
  "toastElements": [
    {
      "tag": "DIV",
      "text": "Your check-in request has been processed successfully",
      "visible": true
    }
  ],
  "hasToast": true
}

[INFO] ✅ [Step 14] Success toast detected! (1 toast element(s) found)

[INFO] 🔍 [Step 14] Looking for "Go to web check-in" button using 6 selectors

[INFO] 🔘 [Step 14] "Go to web check-in" button found (selector 2/6) — clicking

[INFO] 📄 [Step 14] Navigation completed
{
  "url_after": "https://www.goindigo.in/checkin/view.html?addonOptionIn=1",
  "hasAddonParameter": true
}

[INFO] ✅ [Step 14] All required elements loaded and visible — ready for passenger 1 download
```

#### **STEP 14.5 Enhancements (Lines 3964-4200)**

Enhanced step start logging:
- ✅ Step 14.5 banner
- ✅ Total passengers and remaining count
- ✅ Passenger 1 name and details

Enhanced pre-download validation:
- ✅ Validation attempt counter (1/3, 2/3, 3/3)
- ✅ Element check results (found status)
- ✅ Ready/retry/timeout messages
- ✅ Wait times between retries

Enhanced download process logging:
- ✅ Download initiation message
- ✅ Step-by-step process outline
- ✅ S3 upload status (key, URL, bucket, region)
- ✅ Result tracking with full object details

Enhanced base page navigation:
- ✅ Navigation start with target URL
- ✅ Parameter removal confirmation
- ✅ Navigation progress tracking
- ✅ Success confirmation with clean URL
- ✅ Base page element validation (PNR, Email, Submit button)
- ✅ Form elements ready confirmation

Enhanced error handling:
- ✅ Passenger 1 download failure with error type and stack
- ✅ Navigation failure with error details
- ✅ Continuation message (non-fatal errors)
- ✅ Step completion banner

**Example output:**
```
[INFO] ┌─ [Step 14.5] STARTING PASSENGER 1 DOWNLOAD ─────────────────────────

[INFO] ⏳ [Step 14.5] Preparing to download passenger 1 (Mr. VIJAY KUMAR YERRAM) — validating page load

[INFO] ⏳ [Step 14.5] Checking if page is ready for download (attempt 1/3)

[DEBUG] [Step 14.5] Element check result
{
  "elementsStatus": [
    { "selector": "div.wc-passenger-selection", "found": true },
    { "selector": "[class*=\"boarding-pass\"]", "found": true },
    { "selector": "button::-p-text(Download)", "found": true }
  ]
}

[INFO] ✅ [Step 14.5] Page ready — proceeding with passenger 1 download

[INFO] 📥 [Step 14.5] Calling downloadBoardingPass for passenger 1

[INFO] ✅ [Step 14.5] First passenger boarding pass downloaded & stored in S3
{
  "s3Key": "boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf",
  "s3Url": "https://s3.region.amazonaws.com/...",
  "bucket": "boarding-passes-bucket"
}

[INFO] 🔄 [Step 14.5] Preparing to navigate to base web-check-in page for orchestrator

[INFO] 🧹 [Step 14.5] Parameter removal: addonOptionIn parameter will be stripped

[INFO] ✅ [Step 14.5] Successfully navigated to /web-check-in.html (clean base URL)

[INFO] ⏳ [Step 14.5] Validating base page load (attempt 1/3)

[INFO] ✅ [Step 14.5] Base page fully loaded — ready for orchestrator (passengers 2+)

[INFO] └─ [Step 14.5] STEP COMPLETE ─────────────────────────────────────
```

---

## How to Use the Enhanced Logs

### 1. **Read the Main Orchestrator Log**
```bash
# Navigate to the latest log directory
cd Automation/logs/[latest-timestamp-folder]/

# View the main log
cat run.log | less

# Or search for specific sections
grep "\[Step 14\]" run.log
grep "\[Step 14.5\]" run.log
grep "Passenger 2" run.log
grep "✅\|❌" run.log
```

### 2. **Track Multi-Passenger Flow**
```bash
# See all passengers being processed
grep "Processing:\|FINAL SUMMARY" run.log

# See success/failure for each passenger
grep "✅\|❌" run.log | grep "Passenger"

# Check S3 uploads
grep "s3Key\|s3Url" run.log
```

### 3. **Debug Step 14 (Toast Detection)**
```bash
# Check if toast was detected
grep "TOAST DETECTION" run.log

# Check if button was found
grep "Go to web check-in" run.log

# Check if navigation succeeded
grep "Navigation completed" run.log

# Check parameter preservation
grep "parameterPreserved" run.log
```

### 4. **Debug Step 14.5 (Passenger 1 Download)**
```bash
# Check if page validation passed
grep "Page ready\|validation timed out" run.log

# Check download completion
grep "First passenger boarding pass downloaded" run.log

# Check base page navigation
grep "Successfully navigated to /web-check-in.html" run.log

# Check form elements
grep "Base page fully loaded" run.log
```

### 5. **Quick Status Check**
```bash
# See final summary
grep "FINAL SUMMARY" run.log -A 10

# All success indicators
grep "✅" run.log

# All warnings/errors
grep "❌\|⚠️" run.log
```

---

## Log Structure

### **Files Generated**
```
Automation/logs/YYYY-MM-DD_HH-MM-SS_indigo_[PNR]/
├── run.log                 (Orchestrator logs - most readable)
├── indigo.log              (Airline-specific logs)
└── failure.png             (Screenshot on error)
```

### **Log Levels Used**
- `[INFO]` - Standard progress messages
- `[DEBUG]` - Detailed technical information
- `[WARN]` - Warnings (non-fatal)
- `[ERROR]` - Errors (logged but may continue)

### **Emoji Indicators**
| Emoji | Meaning | Color |
|-------|---------|-------|
| ✅ | Success | Green |
| ❌ | Error/Failure | Red |
| ⚠️ | Warning | Yellow |
| 🔘 | Button click | Blue |
| 📋 | Data/Info | Blue |
| 📄 | Navigation | Blue |
| 📥 | Download | Blue |
| 🔍 | Search | Blue |
| 🔄 | Loop/Retry | Cyan |
| 📊 | Summary | Cyan |
| ⏳ | Wait/Validate | Gray |
| 🧹 | Cleanup | Gray |

---

## Reference Guides

### **Document 1: POPUP_MESSAGES_AND_LOGS.md**
Use this when you want to understand what popup messages appear and what logs they generate.

**Examples:**
- "What logs should I see for success toast?" → See POPUP 1
- "How do I know if button click succeeded?" → See POPUP 2
- "What does a successful orchestrator loop look like?" → See POPUP 8-10

### **Document 2: ENHANCED_LOGGING_GUIDE.md**
Use this when you're debugging and need to understand what each log entry means.

**Examples:**
- "My logs show validation timeout, is that bad?" → See Element Validation (Retry Logic)
- "How do I check if S3 upload succeeded?" → See S3 Upload Status section
- "What should parameter preservation check look like?" → See Navigation Completed section
- "How do I find all retry attempts?" → See Retry Logic or Debugging Tips

---

## Example: Reading a Complete Run

### **Expected Log Flow for M9EUPZ (2 Passengers)**

```
1. OpenSite
   ✅ Site opened successfully

2. FindBooking
   ✅ Booking found for M9EUPZ

3. CheckIn → Steps 0-13
   ✅ Form filled and submitted
   ✅ "Agree and Continue" clicked

4. CheckIn → Step 14 (Toast Detection)
   ✅ Success toast detected
   ✅ "Go to web check-in" button found
   ✅ Navigation to /checkin/view.html?addonOptionIn=1 completed
   ✅ Required elements loaded

5. CheckIn → Step 14.5 (Passenger 1 Download)
   ✅ Page ready for download
   ✅ downloadBoardingPass called
   ✅ Passenger 1 (Mr. VIJAY KUMAR YERRAM) downloaded
   ✅ S3 upload completed → s3Key: boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf
   ✅ Navigated to /web-check-in.html
   ✅ Base page fully loaded

6. Orchestrator Loop → Passenger 2
   ✅ Total passengers: 2
   ✅ Processing remaining passengers: 1
   ✅ Passenger 2 (Mr. RAJESH DONKESHWAR) download started
   ✅ S3 upload completed → s3Key: boarding-passes/M9EUPZ/RAJESH_DONKESHWAR_bp.pdf

7. Final Summary
   ✅ ALL PASSENGERS DOWNLOADED SUCCESSFULLY
   📊 Summary: 2 successful, 0 failed
```

---

## Quick Checklist for Testing

When you run a test, look for these in the logs:

### **Step 14 Success Checklist**
- [ ] `"hasToast": true` — Toast detected
- [ ] `Toast detected! (X toast element(s) found)` — Toast visible
- [ ] `"Go to web check-in" button found` — Button located
- [ ] `"url_after": "...?addonOptionIn=1"` — Parameter preserved
- [ ] `✅ All required elements loaded and visible` — Ready for Step 14.5

### **Step 14.5 Success Checklist**
- [ ] `Passenger 1 (name) — validating page load` — Step started
- [ ] `✅ Page ready — proceeding with passenger 1 download` — Pre-download validation passed
- [ ] `First passenger boarding pass downloaded & stored in S3` — Download completed
- [ ] `s3Key: boarding-passes/[PNR]/[NAME]_bp.pdf` — S3 upload confirmed
- [ ] `Successfully navigated to /web-check-in.html (clean base URL)` — Base page navigation succeeded
- [ ] `✅ Base page fully loaded — ready for orchestrator` — Form elements ready

### **Orchestrator Loop Success Checklist**
- [ ] `🔄 SEQUENTIAL PER-PASSENGER DOWNLOAD LOOP STARTING` — Loop started
- [ ] `📋 [Passenger 2/X] Processing: [name]` — Passenger processing
- [ ] `✅ [Passenger X] Boarding pass downloaded & stored in S3` — Download completed
- [ ] `s3Key: boarding-passes/[PNR]/[NAME]_bp.pdf` — S3 upload confirmed
- [ ] `📊 FINAL SUMMARY` — Summary appears
- [ ] `✅ ALL PASSENGERS DOWNLOADED SUCCESSFULLY` — Final success

---

## Next Step

You can now run a test with the enhanced logging:

```bash
cd Automation

npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName="domops@uniglobesrisaitravel.com" \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile="9849304255" \
  --email="domops@uniglobesrisaitravel.com" \
  --passenger2="Mr. RAJESH DONKESHWAR" \
  --mobile2="9849304255" \
  --email2="domops@uniglobesrisaitravel.com"
```

Then check the logs in:
```
Automation/logs/[latest-timestamp]/run.log
```

All the enhanced logging will be visible!
