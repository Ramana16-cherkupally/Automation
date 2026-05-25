# Direct Passenger Download Flow - Implementation Guide

## Overview

A new **Direct Passenger Download Flow** has been implemented that works BEFORE the existing check-in button flow as a fallback. This flow is triggered when passenger parameters are provided.

---

## Flow Logic

```
When --passenger parameter is provided:

TRY: Direct Passenger Download Flow (NEW)
  ├─ After findBooking succeeds
  ├─ For each passenger in passengersArray:
  │   ├─ [Attempt 1-3] Try to click passenger expansion by name
  │   ├─ If SUCCEEDS → Download immediately:
  │   │   ├─ Click passenger expansion
  │   │   ├─ Download boarding pass
  │   │   ├─ Upload to S3
  │   │   ├─ Update DB (status='success' or 'pending')
  │   │   └─ Back to base URL for next passenger
  │   │
  │   └─ If ALL 3 ATTEMPTS FAIL:
  │       └─ Throw error (for caller to catch)
  │
  └─ If all passengers succeed → RETURN (done!)

CATCH: If expansion click fails after 3 attempts
  └─ Fall back to existing check-in button flow (Steps 0-14.5)
      ├─ Form fill + submit
      ├─ Success toast detection
      ├─ "Go to web check-in" click
      ├─ Download passengers 1+
      ├─ Upload to S3
      ├─ Update DB for all passengers
      └─ Ready for orchestrator loop (passengers 2+)
```

---

## Implementation Details

### 1. New Method: `_tryDirectPassengerDownload()`

**Location**: `Automation/src/airlines/indigo/index.js` (before `_handleCheckInFlow`)

**Purpose**: Attempt direct passenger expansion click and download

**Parameters**:
- `page`: Puppeteer page object
- `actualPassengersArray`: Array of passengers with { name, mobile, email, ticketId? }

**Returns**:
```javascript
{ success: true, downloadedPassengers: 2 }
```

**Throws**: Error if expansion click fails after 3 attempts

**Process for Each Passenger**:
1. Attempt to find and click passenger name (up to 3 times)
2. If clicked successfully:
   - Validate expanded page loaded (download button visible)
   - Call `downloadBoardingPass()`
   - Capture S3 result
   - Update DB (status='success' or 'pending')
   - Navigate back to base URL
3. If all 3 click attempts fail:
   - Throw error (caught by checkIn())

**Logging**:
```
┌─ TRYING DIRECT PASSENGER EXPANSION DOWNLOAD ─
🔄 [Direct Download] Passenger 1/2: Mr. VIJAY KUMAR YERRAM
⏳ [Direct Download] Attempting to click passenger expansion (attempt 1/3)
✅ [Direct Download] Passenger expansion clicked successfully on attempt 1
⏳ [Direct Download] Validating expanded page (attempt 1/3)
✅ [Direct Download] Expanded page ready for download
📥 [Direct Download] Calling downloadBoardingPass for passenger 1
✅ [Direct Download] Passenger 1 boarding pass downloaded & stored in S3
📊 [Direct Download] DB updated: status=success
🔄 [Direct Download] Passenger 1 complete — returning to base for next passenger
✓ [Direct Download] Back to base page for passenger 2
...
└─ DIRECT PASSENGER DOWNLOAD COMPLETE
```

---

### 2. Modified Method: `checkIn()`

**Location**: `Automation/src/airlines/indigo/index.js` (after STEP 0.5)

**New Logic Added** (before existing Steps 0-14.5):

```javascript
if (actualPassengersArray && actualPassengersArray.length > 0 && passenger) {
  TRY:
    const directResult = await this._tryDirectPassengerDownload(page, actualPassengersArray);
    // Success! Return without doing existing flow
    return;
  CATCH:
    // Fall back to existing flow
    // Continue to STEP 1...
}
```

**When Direct Flow is TRIED**:
- `actualPassengersArray` is not empty
- `passenger` parameter is provided (--passenger flag)

**When Direct Flow is SKIPPED**:
- No passenger array provided
- No passenger parameter given
- Falls through to existing check-in button flow

---

### 3. DB Updates Added Everywhere

#### **In Direct Download Flow** (`_tryDirectPassengerDownload`):
```javascript
// After successful S3 upload:
if (s3Result && s3Result.s3Key) {
  await updateBoardingPassSuccess(ticketId, s3Result, null, null);
  // status='success', file_url=s3Url, gate=NULL, boarding_time=NULL
} else {
  await updateBoardingPassPending(ticketId, 'local_only_no_s3');
  // status='pending', reason='local_only_no_s3'
}
```

#### **In Fallback Flow - Step 14.5** (`_handleCheckInFlow`):
```javascript
// After downloading passenger 1:
try {
  const ticketId = passenger1.ticketId || `${passenger1.name}_0`;
  if (s3Result && s3Result.s3Key) {
    await updateBoardingPassSuccess(ticketId, s3Result, null, null);
  } else {
    await updateBoardingPassPending(ticketId, 'local_only_no_s3');
  }
} catch (dbErr) {
  // Log but continue (non-fatal)
}
```

#### **In Orchestrator Loop** (passengers 2+):
```javascript
// After each passenger download:
try {
  const ticketId = passenger.ticketId || `${passenger.name}_${pIdx}`;
  if (s3Result && s3Result.s3Key) {
    await updateBoardingPassSuccess(ticketId, s3Result, null, null);
  } else {
    await updateBoardingPassPending(ticketId, 'local_only_no_s3');
  }
} catch (dbErr) {
  // Log but continue (non-fatal)
}

// On error (catch block):
try {
  await updateBoardingPassPending(ticketId, `download_failed: ${error}`);
} catch (dbErr) {
  // Log but continue (non-fatal)
}
```

---

## DB Table Updates

### Table: `boarding_passes`

**Columns Updated**:
- `ticket_id` - Unique identifier (from passenger record or generated)
- `status` - 'success' or 'pending'
- `file_url` - S3 URL or S3 Key
- `gate` - NULL (for now, will add later)
- `boarding_time` - NULL (for now, will add later)
- `created_at` - Auto-set by DB
- `updated_at` - Auto-set by DB

**Functions Used**:
```javascript
// Success case
await updateBoardingPassSuccess(ticketId, s3Result, null, null);

// Failure/Pending case
await updateBoardingPassPending(ticketId, reason);
```

---

## Delays & Retry Logic

### Consistent Across All Flows

**Delays**:
- Between actions: `1.5-2.5s` (randomDelay)
- After page load: `1.5-2.5s`
- After click: `1.5-2.5s`

**Retry Attempts**:
- Passenger expansion click: 3 attempts (only if failed)
- Page load validation: 3 attempts (with delays between)
- Navigation: network timeout handling

**No Fast Mode**: All flows use same delays, no acceleration

---

## Page Load Validation

### Comprehensive Validation at All Transition Points

#### **1. After clicking passenger expansion**:
```javascript
Selectors checked:
  - 'button::-p-text(Download)'
  - 'a::-p-text(Download)'
  - '[class*="boarding-pass"]'
  - '[class*="download"]'

Attempts: 3 (with 1.5-2.5s delays)
Non-fatal timeout: Proceed with caution
```

#### **2. Before downloading in fallback flow**:
```javascript
Selectors checked:
  - 'div.wc-passenger-selection'
  - '[class*="boarding-pass"]'
  - 'button::-p-text(Download)'
  - 'a::-p-text(Download)'

Attempts: 3 (with 1.5-2.5s delays)
Non-fatal timeout: Proceed anyway
```

#### **3. After navigating to base page**:
```javascript
Selectors checked:
  - 'input[placeholder*="PNR"]'
  - 'input[placeholder*="Email"]'
  - 'button[type="submit"]'

Attempts: 3 (with 1.5-2.5s delays)
Non-fatal timeout: Proceed with caution
```

---

## Usage Examples

### Case 1: Direct Passenger Expansion (New Flow)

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

**Expected Flow**:
1. findBooking succeeds
2. **TRY Direct Download**:
   - Click passenger 1 expansion ✅
   - Download & S3 upload ✅
   - DB update ✅
   - Back to base
   - Click passenger 2 expansion ✅
   - Download & S3 upload ✅
   - DB update ✅
3. Done! (Return)

---

### Case 2: Fallback to Check-in Button (If Expansion Fails)

```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName="domops@uniglobesrisaitravel.com" \
  --passenger="Mr. INVALID PASSENGER" \  # Can't click
  --mobile="9849304255" \
  --email="domops@uniglobesrisaitravel.com"
```

**Expected Flow**:
1. findBooking succeeds
2. **TRY Direct Download**:
   - Click passenger expansion (attempt 1) ❌
   - Click passenger expansion (attempt 2) ❌
   - Click passenger expansion (attempt 3) ❌
   - Throw error
3. **CATCH & Fallback**:
   - Use existing check-in button flow (Steps 0-14.5)
   - Form fill + submit
   - Success toast detection
   - Download from form submission results
   - DB update
4. Done!

---

### Case 3: No Passenger Parameter (Skip Direct Flow)

```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName="domops@uniglobesrisaitravel.com"
```

**Expected Flow**:
1. findBooking succeeds
2. Skip direct download (no passenger param)
3. Use existing check-in button flow (Steps 0-14.5)
4. Done!

---

## Logging Examples

### Direct Download Success

```
┌─ TRYING DIRECT PASSENGER EXPANSION DOWNLOAD ─
🔄 [Direct Download] Passenger 1/2: Mr. VIJAY KUMAR YERRAM

⏳ [Direct Download] Attempting to click passenger expansion (attempt 1/3)
✅ [Direct Download] Passenger expansion clicked successfully on attempt 1
✅ [Direct Download] Expanded page ready for download
📥 [Direct Download] Calling downloadBoardingPass for passenger 1
✅ [Direct Download] Passenger 1 boarding pass downloaded & stored in S3
📊 [Direct Download] DB updated: status=success

🔄 [Direct Download] Passenger 1 complete — returning to base for next passenger
✓ [Direct Download] Back to base page for passenger 2

🔄 [Direct Download] Passenger 2/2: Mr. RAJESH DONKESHWAR
✅ [Direct Download] Passenger expansion clicked successfully on attempt 1
✅ [Direct Download] Expanded page ready for download
✅ [Direct Download] Passenger 2 boarding pass downloaded & stored in S3
📊 [Direct Download] DB updated: status=success

└─ DIRECT PASSENGER DOWNLOAD COMPLETE
```

### Direct Download Fails → Fallback

```
🔄 [NEW FLOW] Attempting direct passenger expansion download (before fallback)

⏳ [Direct Download] Attempting to click passenger expansion (attempt 1/3)
⚠️ [Direct Download] Passenger expansion not found — will retry (1/3)

⏳ [Direct Download] Attempting to click passenger expansion (attempt 2/3)
⚠️ [Direct Download] Passenger expansion not found — will retry (2/3)

⏳ [Direct Download] Attempting to click passenger expansion (attempt 3/3)
❌ [Direct Download] Cannot click passenger expansion after 3 attempts

⚠️ [NEW FLOW] Direct passenger download failed — falling back to existing check-in button flow

[Now continuing with existing Steps 0-14.5...]
```

---

## Database Records

### Example Record After Success

```sql
SELECT * FROM boarding_passes WHERE ticket_id = 'M9EUPZ_VIJAY_KUMAR_YERRAM_0';

id          | 123
ticket_id   | M9EUPZ_VIJAY_KUMAR_YERRAM_0
status      | success
file_url    | https://s3.region.amazonaws.com/boarding-passes/M9EUPZ/VIJAY_KUMAR_YERRAM_bp.pdf
gate        | NULL
boarding_time | NULL
created_at  | 2026-05-20 14:30:00
updated_at  | 2026-05-20 14:30:00
```

### Example Record After Failed Download

```sql
SELECT * FROM boarding_passes WHERE ticket_id = 'M9EUPZ_RAJESH_DONKESHWAR_1';

id          | 124
ticket_id   | M9EUPZ_RAJESH_DONKESHWAR_1
status      | pending
file_url    | NULL
gate        | NULL
boarding_time | NULL
created_at  | 2026-05-20 14:32:00
updated_at  | 2026-05-20 14:32:00
```

---

## Error Handling

### Non-Fatal Errors

All DB update failures are logged but **do not** stop the flow:

```javascript
try {
  await updateBoardingPassSuccess(ticketId, s3Result, null, null);
} catch (dbErr) {
  logger.error('DB update failed (non-fatal)');
  // Continue anyway
}
```

### Caught by Caller

Expansion click failures ARE caught by checkIn() and trigger fallback:

```javascript
try {
  await _tryDirectPassengerDownload();
} catch (directErr) {
  logger.warn('Direct download failed — falling back');
  // Continue to existing flow
}
```

---

## Files Modified

1. **Automation/src/airlines/indigo/index.js**
   - Added DB import
   - Added new `_tryDirectPassengerDownload()` method
   - Added TRY-CATCH call in `checkIn()` for direct download
   - Added DB updates in `_handleCheckInFlow()` Step 14.5

2. **Automation/src/orchestrator.js**
   - Added DB updates in orchestrator loop (success case)
   - Added DB updates in orchestrator loop (error case)

---

## Next Steps

1. **Test direct passenger download** with M9EUPZ booking
2. **Test fallback** by providing invalid passenger name
3. **Test no-passenger case** with just PNR + lastName
4. **Verify DB records** created with correct status and S3 URLs
5. **Later**: Add gate and boarding_time extraction from PDF

---

## Summary

- ✅ New `_tryDirectPassengerDownload()` method with 3-attempt retry
- ✅ TRY-CATCH in `checkIn()` for fallback handling
- ✅ DB updates in all paths (direct, fallback, error)
- ✅ Consistent delays (1.5-2.5s) everywhere
- ✅ Comprehensive page load validation (3 attempts)
- ✅ Non-fatal DB errors (continue anyway)
- ✅ Full logging with emojis and status indicators

Ready to test!
