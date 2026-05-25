# Multi-Passenger Boarding Pass Automation - Implementation Complete ✅

## Overview
Complete multi-passenger boarding pass download system with separate helper files, Zoho tagging, and database updates.

---

## Folder Structure

```
Automation/src/airlines/indigo/
├── index.js (MAIN CLASS - Updated)
│   ├── Imports helpers + services
│   ├── multiPassengerDownloadLoop() method
│   ├── _resetPageForNextPassenger() wrapper
│   ├── _selectPassengerForDownload() wrapper
│   ├── _tagZohoDeskForPassenger() ✓ IMPLEMENTED
│   └── _updateDatabaseForPassenger() ✓ IMPLEMENTED
│
└── helpers/
    ├── index.js (exports all)
    ├── multiPassengerDownloadLoop.js (280+ lines)
    │   ├── CRITICAL BRIDGE: After PREFERENCE 2 → Reset + Navigate back
    │   ├── P1 special case handling
    │   ├── P2+ loop with PREFERENCE 1-4 routing
    │   ├── 5 Cases (CASE 1-5 state detection)
    │   ├── Per-passenger Zoho tagging
    │   └── Per-passenger DB updates
    ├── resetPageForNextPassenger.js (50 lines)
    │   ├── Clear timers/intervals
    │   ├── Close extra pages
    │   └── Wait for cleanup
    └── selectPassengerForDownload.js (90 lines)
        ├── Scroll to passenger section
        ├── Find accordion header
        └── Click to expand
```

---

## Orchestrator Integration

**File**: `Automation/src/orchestrator.js`

```javascript
// UPDATED: Lines 254-290
if (passengersArray && passengersArray.length > 1) {
  // Multi-passenger flow
  const downloadResults = await instance.multiPassengerDownloadLoop({
    passengersArray,
    outputDir,
  });
} else {
  // Single passenger flow
  const result = await instance.downloadBoardingPass({ outputDir });
}
```

---

## Complete Flow Architecture

### **Stage 1: Check-in**
```
orchestrator.js
  └─ instance.checkIn({
       passengersArray,
       mobile, email,
       isGoingJourney, isReturnJourney
     })
```

After checkIn():
- ✅ All passengers checked in (via _handleCheckInFlow)
- ✅ All boarding passes GENERATED
- ✅ Page on print.html (last passenger)
- ❌ No passes DOWNLOADED yet

### **Stage 2: Download (Multi-Passenger)**
```
orchestrator.js
  └─ instance.multiPassengerDownloadLoop({
       passengersArray,
       outputDir
     })
       ↓
     index.js/multiPassengerDownloadLoop()
       ↓
     helpers/multiPassengerDownloadLoop.js
       ├─ [CRITICAL BRIDGE]
       │  ├─ DON'T download from current print.html
       │  ├─ Reset page state
       │  └─ Navigate back to form
       │
       ├─ P1: downloadBoardingPass() → Zoho + DB
       │
       └─ P2+: For each passenger
          ├─ Reset + Navigate back
          ├─ findBooking()
          ├─ Try PREFERENCE 1 (_clickViewBoardingPass)
          ├─ Try PREFERENCE 2 (check-in form if needed)
          ├─ Try PREFERENCE 3 (retry)
          ├─ Try PREFERENCE 4 (state detection - 5 CASES)
          ├─ downloadBoardingPass()
          └─ _tagZohoDeskForPassenger() + _updateDatabaseForPassenger()
```

---

## Zoho Tagging Implementation

**Function**: `_tagZohoDeskForPassenger(passengerData, status, reason)`

```javascript
status = 'downloaded':
  └─ Tags: 'boarding-pass-downloaded-{passenger-name}'

status = 'failed':
  └─ Tags: Generated via tagsForError() from error reason

status = 'closed':
  └─ Tags: 'boarding-pass-failed-checkin-closed'

status = 'skipped':
  └─ Tags: 'boarding-pass-skipped-already-checked-in'
```

**Calls**: `await associateTag(ticketId, tags)`

---

## Database Update Implementation

**Function**: `_updateDatabaseForPassenger(passengerData, status, reason)`

```javascript
status = 'downloaded':
  └─ Calls: updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime)
     └─ Sets: status = 'downloaded', s3_url = '...', gate = '...', boarding_time = '...'

status = 'failed'/'closed'/'skipped':
  └─ Calls: updateBoardingPassPending(ticketId, reason)
     └─ Sets: status = 'pending', reason = '...'
```

---

## Critical Architecture Points

### 🔴 Point 1: After PREFERENCE 2, Immediately Reset
```
PREFERENCE 2 (_handleCheckInFlow) completes:
  ├─ Page: print.html (showing last passenger)
  ├─ All passes: GENERATED ✓
  ├─ All passes: NOT downloaded ❌
  └─ Print.html: Shows ONLY 1 passenger

PREFERENCE 1 MUST:
  ├─ DON'T download from current page
  ├─ IMMEDIATELY reset + navigate back
  ├─ Now see ALL passengers again
  └─ Download all equally
```

### 🔴 Point 2: State Detection = Last Resort Only
```
❌ WRONG: Check state BEFORE trying to click button
✅ RIGHT: Try action FIRST, state ONLY if action fails
```

### 🔴 Point 3: Per-Passenger Independent Retries
```
For each passenger: 3 independent attempts
After 3 attempts: Update Zoho + DB (success or failure)
Continue to next passenger (don't stop)
```

### 🔴 Point 4: 5 Cases State Detection
```
CASE 1: Web check-in CLOSED → STOP loop completely
CASE 2a: Already done + has View BP → Try download
CASE 2b: Already done + no View BP → SKIP
CASE 3: View BP found (state fallback) → Try download
CASE 4: Check-in button found (state fallback) → Select + Download
CASE 5: No button found → ERROR
```

---

## Files Modified

### ✅ Automation/src/airlines/indigo/index.js
- Added imports (helpers + services)
- Added multiPassengerDownloadLoop() method
- Added _resetPageForNextPassenger() wrapper
- Added _selectPassengerForDownload() wrapper
- **Implemented** _tagZohoDeskForPassenger() with real logic
- **Implemented** _updateDatabaseForPassenger() with real logic

### ✅ Automation/src/orchestrator.js
- Updated downloadBoardingPass stage (lines 254-290)
- Added conditional: multi-passenger vs single-passenger
- Calls multiPassengerDownloadLoop() for multiple passengers

### ✅ Automation/src/airlines/indigo/helpers/
- Created index.js (exports)
- Created multiPassengerDownloadLoop.js (280+ lines)
- Created resetPageForNextPassenger.js (50 lines)
- Created selectPassengerForDownload.js (90 lines)

---

## Test Cases to Verify

### Test 1: Single Passenger
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=test@test.com \
  --passenger="Mr. Test" \
  --mobile=9999999999 \
  --email=test@test.com
```
✅ Should: Call downloadBoardingPass() directly (not multiPassengerDownloadLoop)

### Test 2: Two Passengers
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=test@test.com \
  --passenger="Mr. P1" \
  --mobile=9999999999 \
  --email=test@test.com \
  --passenger2="Mr. P2" \
  --mobile2=9888888888 \
  --email2=test@test.com
```
✅ Should:
1. checkIn() processes both passengers
2. multiPassengerDownloadLoop() starts
3. Reset + Navigate back after checkIn completes
4. Download P1 → Zoho tag + DB update
5. Download P2 → Zoho tag + DB update
6. Return results { successful: 2, failed: 0 }

### Test 3: Multiple Passengers with Failure
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=test@test.com \
  --passenger="Mr. P1" \
  --mobile=9999999999 \
  --email=test@test.com \
  --passenger2="Mr. P2" \
  --mobile2=9888888888 \
  --email2=test@test.com \
  --passenger3="Mr. P3" \
  --mobile3=9777777777 \
  --email3=test@test.com
```
✅ Should:
1. P1 downloads ✓ → Zoho tagged, DB updated
2. P2 downloads ✓ → Zoho tagged, DB updated
3. P3 fails ✗ → Zoho tagged with error, DB updated to pending
4. Return results { successful: 2, failed: 1, partialSuccess: true }

---

## Integration Checklist

✅ Helper functions created in separate files
✅ Imports added to index.js
✅ Orchestrator updated for multi-passenger detection
✅ multiPassengerDownloadLoop() method added to class
✅ _resetPageForNextPassenger() wrapper added
✅ _selectPassengerForDownload() wrapper added
✅ _tagZohoDeskForPassenger() implemented with real logic
✅ _updateDatabaseForPassenger() implemented with real logic
✅ CRITICAL BRIDGE: After PREFERENCE 2 → Reset + Navigate back
✅ 5 Cases (CASE 1-5) implemented in multiPassengerDownloadLoop
✅ Per-passenger Zoho tagging implemented
✅ Per-passenger DB updates implemented

---

## Ready for Testing! 🚀

All code is integrated and ready to test with actual passengers. Run the test cases above to verify multi-passenger automation works end-to-end.

**Key reminder**: After PREFERENCE 2 (_handleCheckInFlow) completes, the system IMMEDIATELY resets and navigates back to see all passengers, then downloads them equally through PREFERENCE 1.
