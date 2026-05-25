# Immediate Retry & Zoho Error Tagging - Implementation Guide

## Overview

Enhanced the direct passenger download flow with:
1. **Immediate Retries** - No delays between attempts (removed 1.5-2.5s waits)
2. **Zoho Error Tagging** - Proper error categorization for Zoho Desk
3. **Detailed Click Logging** - Every click and navigation logged
4. **Comprehensive Error Handling** - Errors tagged and logged at every step

---

## Key Changes

### 1. **Passenger Expansion Click - Immediate Retry**

#### Before:
```javascript
// 3 attempts with 1.5-2.5s delay between retries
for (let attempt = 1; attempt <= 3; attempt++) {
  try_click();
  if (success) break;
  else await randomDelay(1500, 2500); // WAIT!
}
```

#### Now:
```javascript
// 3 attempts with NO delays - immediate retry
for (let attempt = 1; attempt <= 3; attempt++) {
  try_click();
  if (success) break;
  // NO DELAY - immediate retry on next iteration
}
```

#### Logging:
```
🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
✓ [Direct Download] Passenger name found with selector 2/6
🖱️ [Direct Download] Clicking passenger expansion button
✅ [Direct Download] Passenger expansion clicked successfully (attempt 1/3)
```

---

### 2. **Page Load Validation - Immediate Retry**

#### Before:
```javascript
// Check for download button, wait 1.5-2.5s if not found
for (let i = 0; i < 3; i++) {
  check_download_button();
  if (not_found && i < 2) await randomDelay(1500, 2500);
}
```

#### Now:
```javascript
// Check for download button, immediately retry if not found
for (let i = 0; i < 3; i++) {
  check_download_button();
  if (not_found && i < 2) {
    // Log and immediately retry
    logger.warn('Button NOT found - retrying immediately');
    // NO DELAY
  }
}
```

#### Logging:
```
📋 [Direct Download] Validating expanded page (attempt 1/3)
⚠️ [Direct Download] Download button NOT found (attempt 1/3) — retrying immediately
📋 [Direct Download] Validating expanded page (attempt 2/3)
✅ [Direct Download] Page ready for download (found 1/4 elements)
```

---

### 3. **Detailed Click Logging**

Every click action is logged with full details:

```
🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
  - passengerNum: 1
  - attempt: 1
  - maxAttempts: 3
  - passengerName: Mr. VIJAY KUMAR YERRAM
  - url: https://www.goindigo.in/checkin/view.html

✓ [Direct Download] Passenger name found with selector 2/6
  - selectorIndex: 2
  - totalSelectors: 6
  - selector: button::-p-text(Mr. VIJAY KUMAR YERRAM)

[Element details before click]
  - tagName: BUTTON
  - className: passenger-selector-btn
  - innerText: Mr. VIJAY KUMAR YERRAM
  - visible: true

🖱️ [Direct Download] Clicking passenger expansion button
  - passengerNum: 1
  - attempt: 1
  - passengerName: Mr. VIJAY KUMAR YERRAM

✅ [Direct Download] Passenger expansion clicked successfully (attempt 1/3)
```

---

### 4. **Zoho Error Tagging**

#### Expansion Click Failure:
```javascript
if (!expansionClicked) {
  const errorMsg = `direct_expansion_failed: Cannot click after 3 attempts`;
  const zohoTags = tagsForError(new Error(errorMsg), {
    stage: 'checkIn',
    airline: 'indigo'
  });
  
  logger.error({
    zohoTags: zohoTags.tags,      // ['unable_to_proceed_checkin_indigo']
    reason: zohoTags.reason        // Descriptive reason
  }, 'Expansion failed — will fallback');
  
  throw new Error(errorMsg);
}
```

#### Download Failure:
```javascript
try {
  await downloadBoardingPass();
} catch (downloadErr) {
  const zohoTags = tagsForError(downloadErr, {
    stage: 'downloadBoardingPass',
    airline: 'indigo'
  });
  
  logger.error({
    err: downloadErr.message,
    zohoTags: zohoTags.tags,  // ['download_button_not_found_failed_automation_indigo']
    reason: zohoTags.reason
  }, 'Download failed');
  
  throw downloadErr;
}
```

#### DB Failure:
```javascript
try {
  await updateBoardingPassSuccess(ticketId, s3Result, null, null);
} catch (dbErr) {
  const zohoTags = tagsForError(dbErr, {
    stage: 'database',
    airline: 'indigo'
  });
  
  logger.error({
    err: dbErr.message,
    zohoTags: zohoTags.tags,
    reason: zohoTags.reason
  }, 'DB update failed — non-fatal');
  // Continue anyway
}
```

---

## Zoho Error Tags

### Available Tags (with airline suffix _indigo)

| Error Type | Tag | When Used |
|-----------|-----|-----------|
| Invalid Credentials | `invalid_credentials_indigo` | PNR/email wrong |
| Web Check-in Closed | `web_checkin_closed_indigo` | Window not open |
| Already Checked In | `already_checked_in_indigo` | Seat already allocated |
| Unable to Proceed | `unable_to_proceed_checkin_indigo` | No clickable elements found |
| Download Button Not Found | `download_button_not_found_failed_automation_indigo` | After retry attempts |
| Boarding Pass Not Available | `boarding_pass_button_not_available_indigo` | View BP button missing |
| Seat Not Allocated | `seat_not_allocated_indigo` | Check-in button found but BP not visible |
| Network Error | `network_error_indigo` | Connection/timeout issues |
| Check-in Error | `checkin_error_indigo` | General check-in failure |
| Automation Error | `automation_error_indigo` | Unexpected error |

---

## Logging Details

### Every Action Logged

#### Passenger Expansion Click
```
🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
✓ [Direct Download] Passenger name found with selector 2/6
🖱️ [Direct Download] Clicking passenger expansion button
✅ [Direct Download] Passenger expansion clicked successfully
```

#### Page Load Validation
```
📋 [Direct Download] Validating expanded page (attempt 1/3)
⚠️ [Direct Download] Download button NOT found — retrying immediately
📋 [Direct Download] Validating expanded page (attempt 2/3)
✅ [Direct Download] Page ready for download
```

#### Download Action
```
📥 [Direct Download] Calling downloadBoardingPass for passenger 1
✅ [Direct Download] Download succeeded
☁️ [Direct Download] S3 upload: boarding-passes/M9EUPZ/VIJAY_bp.pdf
```

#### DB Update
```
📊 [Direct Download] DB updated: status=success
```

#### Navigation
```
🔄 [Direct Download] Navigating to base page for next passenger
✓ [Direct Download] Navigation complete (2543ms)
```

---

## Retry Flow Diagram

```
TRY Direct Expansion Click (NO delays between attempts)
├─ Attempt 1
│  ├─ Search selector 1 → Not found → Try selector 2
│  ├─ Search selector 2 → Found ✓ → Click
│  ├─ Success ✅ → Break (no more retries)
│  └─ Zoho tag: (none - success)
│
├─ Attempt 2 (if attempt 1 failed)
│  ├─ Immediately search all selectors
│  ├─ Not found → No delay
│  └─ Zoho tag: (pending)
│
├─ Attempt 3 (if attempt 2 failed)
│  ├─ Immediately search all selectors
│  ├─ Not found → Exhausted attempts
│  └─ Throw error
│
└─ ALL ATTEMPTS FAILED
   ├─ Log error with Zoho tags
   ├─ Throw 'direct_expansion_failed'
   └─ Fallback to check-in button flow
```

---

## Error Tag Assignment Logic

### Priority Order:

1. **Invalid Credentials** (immediate, no retry)
   - Pattern: `error in fetching pnr|pnr.*not found|credentials.*rejected|wrong.*details`
   - Tag: `invalid_credentials_indigo`

2. **Web Check-in Closed** (expected, no retry)
   - Pattern: `web check-in.*closed|checkin.*closed`
   - Tag: `web_checkin_closed_indigo`

3. **Already Checked In** (expected, no retry)
   - Pattern: `already.*checked.?in|boarding pass.*already`
   - Tag: `already_checked_in_indigo`

4. **Unable to Proceed** (after retries)
   - Pattern: `unable to proceed|no.*button.*found|passenger.*button.*not.*found`
   - Tag: `unable_to_proceed_checkin_indigo`

5. **Download Button Not Found** (after retries)
   - Pattern: `download button not found|download boarding pass button not found`
   - Tag: `download_button_not_found_failed_automation_indigo`

6. **Network/Timeout** (retryable)
   - Pattern: `timeout|connection|network|econnrefused`
   - Tag: `network_error_indigo`

---

## Example Log Output

```
🔄 [NEW FLOW] Attempting direct passenger expansion download (before fallback)

🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
  - passengerNum: 1
  - passengerName: Mr. VIJAY KUMAR YERRAM

✓ [Direct Download] Passenger name found with selector 2/6
  - selector: button::-p-text(Mr. VIJAY KUMAR YERRAM)
  
[Element details before click]
  - tagName: BUTTON
  - className: passenger-selector
  - visible: true

🖱️ [Direct Download] Clicking passenger expansion button
✅ [Direct Download] Passenger expansion clicked successfully (attempt 1/3)

📋 [Direct Download] Validating expanded page (attempt 1/3)
✅ [Direct Download] Page ready for download (found 2/4 elements)

📥 [Direct Download] Calling downloadBoardingPass for passenger 1
✅ [Direct Download] Download succeeded
☁️ [Direct Download] S3 upload: boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf

📊 [Direct Download] DB updated: status=success
  - ticketId: M9EUPZ_VIJAY_KUMAR_YERRAM_0
  - s3Key: boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf

🔄 [Direct Download] Navigating to base page for passenger 2
✓ [Direct Download] Navigation complete (1234ms)

🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
  - passengerNum: 2
  - passengerName: Mr. RAJESH DONKESHWAR

✓ [Direct Download] Passenger name found with selector 1/6
🖱️ [Direct Download] Clicking passenger expansion button
✅ [Direct Download] Passenger expansion clicked successfully (attempt 1/3)

[Similar flow for passenger 2...]

✅ [NEW FLOW] Direct passenger download succeeded for 2 passenger(s)
```

---

## Failure Case with Zoho Tags

```
🔄 [NEW FLOW] Attempting direct passenger expansion download

🔘 [Direct Download] Attempting to click passenger expansion (attempt 1/3)
⚠️ [Direct Download] Passenger expansion NOT found (attempt 1/3) — retrying immediately

🔘 [Direct Download] Attempting to click passenger expansion (attempt 2/3)
⚠️ [Direct Download] Passenger expansion NOT found (attempt 2/3) — retrying immediately

🔘 [Direct Download] Attempting to click passenger expansion (attempt 3/3)
❌ [Direct Download] Passenger expansion NOT found after 3 attempts — will fallback

❌ [Direct Download] EXPANSION FAILED
  - maxAttempts: 3
  - error: direct_expansion_failed

[Zoho tags for fallback]
  - zohoTags: ['unable_to_proceed_checkin_indigo']
  - reason: Unable to proceed with check-in - no clickable buttons found

⚠️ [NEW FLOW] Direct passenger download failed — falling back to check-in button flow
[Will use fallback with Zoho tags: unable_to_proceed_checkin_indigo]

[Now continuing with existing Steps 0-14.5...]
```

---

## Summary of Improvements

✅ **No Delays Between Retries** - Immediate retry on all failures
✅ **Zoho Error Tagging** - Every error gets proper Zoho categorization
✅ **Detailed Click Logging** - Every click logged with full context
✅ **Navigation Logging** - Navigation time tracked and logged
✅ **Element Validation** - Every element check logged with status
✅ **Error Context** - Full error details with stage and type
✅ **Non-fatal Handling** - DB errors don't stop the flow
✅ **Fallback Support** - Clear error tags for fallback flow

---

## Testing Commands

### Test Direct Expansion Success:
```bash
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

Expected: Direct download succeeds, logs show all clicks and validations, DB updated with status=success

### Test Fallback (Invalid Passenger):
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName="domops@uniglobesrisaitravel.com" \
  --passenger="INVALID NAME" \
  --mobile="9849304255" \
  --email="domops@uniglobesrisaitravel.com"
```

Expected: Direct download fails after 3 immediate retries, falls back to check-in button, logs show Zoho tag `unable_to_proceed_checkin_indigo`

---

## Ready to Test!

All improvements implemented:
- ✅ Immediate retries (no delays)
- ✅ Zoho error tagging
- ✅ Detailed click logging
- ✅ Comprehensive error handling

Check logs at: `Automation/logs/[timestamp]/run.log`
