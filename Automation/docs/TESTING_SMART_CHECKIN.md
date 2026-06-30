# 🧪 Smart Check-In Logic — Testing Guide

## Overview

The smart check-in logic has been fully implemented with three main flows:

| Flow | Scenario | Status |
|------|----------|--------|
| **FLOW A** | Check-in button found | ✅ Uses existing logic |
| **FLOW B1** | View Boarding Pass + Multiple passengers (>1) | ✅ Implemented |
| **FLOW B2** | View Boarding Pass + Single passenger (=1) | ✅ Implemented |

---

## Implementation Details

### FLOW A: Check-in Button
- **When**: "Check-in" button is detected on the booking page
- **Action**: Uses existing `_handleCheckInFlow()` logic
- **Handles**: All passengers automatically through existing logic
- **Location**: `src/airlines/indigo/index.js:4077-4085`

### FLOW B1: Multiple Passengers with View Boarding Pass
- **When**: "View Boarding Pass" button found + >1 passenger
- **Action**: Loop through each passenger individually
- **Steps per passenger**:
  1. Click passenger dropdown
  2. Click passenger name to select
  3. Click "View Boarding Pass" button
  4. Download that passenger's boarding pass
  5. Continue to next passenger
- **Location**: `src/airlines/indigo/index.js:4087-4227`

### FLOW B2: Single Passenger with View Boarding Pass
- **When**: "View Boarding Pass" button found + 1 passenger
- **Action**: Flexible two-approach method
- **Approach 1** (Preferred):
  1. Click passenger dropdown
  2. Click passenger name
  3. Click "View Boarding Pass"
  4. Download boarding pass
- **Approach 2** (Fallback if Approach 1 fails):
  1. Directly click "View Boarding Pass" button
  2. Download boarding pass
- **Location**: `src/airlines/indigo/index.js:4229-4381`

### Error Handling
- **Already Checked In**: Detects and tags `already_checked_in_indigo`
- **Check-in Window Closed**: Detects and tags `checkin_window_closed_indigo`
- **Unknown Error**: Tags `automation_error_indigo`
- **Location**: `src/airlines/indigo/index.js:4380-4394`

---

## Testing Strategy

### Test Case 1: Single Passenger with Check-In Button (FLOW A)
**Setup**: Booking with 1 passenger, Check-in button visible
```bash
npm run checkin -- --airline=indigo --pnr=XXXXX --lastName=TestName --passenger="MR Test Name"
```

**Expected**:
- ✅ Detects "Check-in" button
- ✅ Uses existing _handleCheckInFlow logic
- ✅ Completes check-in normally
- ✅ Boarding pass downloaded

**Log signature**: `[SMART_CHECKIN_FLOW_A]`

---

### Test Case 2: Multiple Passengers with Check-In Button (FLOW A)
**Setup**: Booking with 3+ passengers, Check-in button visible

**Expected**:
- ✅ Detects "Check-in" button
- ✅ Loops through all passengers automatically
- ✅ All boarding passes downloaded

**Log signature**: `[SMART_CHECKIN_FLOW_A]`

---

### Test Case 3: Single Passenger with View Boarding Pass (FLOW B2)
**Setup**: Booking with 1 passenger, View Boarding Pass button visible, Check-in button NOT visible

**Expected**:
- ✅ Detects "View Boarding Pass" button
- ✅ Detects 1 passenger
- ✅ Tries Approach 1 (click dropdown + passenger name)
  - If succeeds: ✅ Boarding pass downloaded
  - If fails: Falls back to Approach 2
- ✅ Approach 2 directly clicks button and downloads

**Log signatures**:
- If Approach 1 succeeds: `[SMART_CHECKIN_B2_A1] ✅ Approach 1 successful`
- If Approach 2 used: `[SMART_CHECKIN_B2_A2] ✅ Approach 2 successful`

---

### Test Case 4: Multiple Passengers with View Boarding Pass (FLOW B1)
**Setup**: Booking with 3+ passengers, View Boarding Pass button visible, Check-in button NOT visible

**Expected**:
- ✅ Detects "View Boarding Pass" button
- ✅ Detects multiple passengers
- ✅ **For each passenger**:
  - ✅ Clicks dropdown
  - ✅ Selects passenger name
  - ✅ Clicks "View Boarding Pass"
  - ✅ Downloads individual boarding pass
  - ✅ Continues to next passenger
- ✅ All passengers processed successfully

**Log signature**: `[SMART_CHECKIN_B1_PASSENGER] Processing 1/3, 2/3, 3/3`

**Success log**:
```
[SMART_CHECKIN_FLOW_B1] Completed: 3/3 passengers successful
[SMART_CHECKIN_FLOW_B1] ✅ All passengers processed
```

---

### Test Case 5: Already Checked In
**Setup**: Booking already web check-in done, neither button visible

**Expected**:
- ✅ Detects neither button
- ✅ Detects "already checked in" state
- ✅ Tags with `already_checked_in_indigo`
- ✅ Exits gracefully with error

**Log signature**: `[SMART_CHECKIN_ERROR] Unable to proceed - neither button found`

---

### Test Case 6: Check-in Window Closed
**Setup**: Booking's check-in window not yet opened, neither button visible

**Expected**:
- ✅ Detects neither button
- ✅ Detects "check-in window closed" state
- ✅ Tags with `checkin_window_closed_indigo`
- ✅ Exits gracefully with error

**Log signature**: `[SMART_CHECKIN_ERROR] Unable to proceed - neither button found`

---

## Running Tests

### Individual Test
```bash
# Test FLOW A
npm run checkin -- --airline=indigo --pnr=W61NUI --lastName=Manigandan --passenger="MR Jagadeesan Manigandan"

# Test FLOW B1 (multiple passengers - requires booking with multiple passengers)
npm run checkin -- --airline=indigo --pnr=XXXXX --lastName=XXXXX

# Test FLOW B2 (single passenger with View Boarding Pass - requires specific booking)
npm run checkin -- --airline=indigo --pnr=YYYYY --lastName=YYYYY
```

### View Logs
```bash
# Check automation logs
tail -f logs/RUN_ID/automation.log

# Check smart check-in detection logs
grep "\[SMART_CHECKIN\]" logs/RUN_ID/automation.log

# Check S3 logs
ls -la logs/s3-uploads/
```

---

## Validation Checklist

### All Flows
- [ ] Correct flow detected (FLOW A/B1/B2)
- [ ] Appropriate selectors found
- [ ] Correct number of passengers processed
- [ ] All boarding passes downloaded to S3
- [ ] Proper logging at each step
- [ ] No errors or warnings (except expected fallbacks)

### FLOW B1 Only
- [ ] Dropdown clicked for each passenger
- [ ] Correct passenger name selected each time
- [ ] "View Boarding Pass" button clicked for each
- [ ] Individual boarding pass for each passenger downloaded

### FLOW B2 Only
- [ ] Approach 1 attempted first
- [ ] Falls back to Approach 2 if needed
- [ ] Final boarding pass successfully downloaded

### Error Cases
- [ ] Already checked in detected correctly
- [ ] Check-in window closed detected correctly
- [ ] Proper Zoho tag assigned
- [ ] Error exits gracefully without throwing uncaught exception

---

## S3 Verification

After successful check-in, verify boarding passes in S3:

```bash
# List all boarding passes for a PNR
aws s3 ls s3://uniglobe-audit/boarding-passes/IndiGo/[PNR]/

# Example
aws s3 ls s3://uniglobe-audit/boarding-passes/IndiGo/W61NUI/
```

Expected output:
```
2026-05-15 10:30:45      45678 pass.pdf      # FLOW A, single passenger
2026-05-15 10:32:10      45678 Mr_John_Doe.pdf       # FLOW B, passenger 1
2026-05-15 10:32:45      45678 Ms_Jane_Smith.pdf     # FLOW B, passenger 2
2026-05-15 10:33:20      45678 Mr_Bob_Wilson.pdf     # FLOW B, passenger 3
```

---

## Troubleshooting

### Issue: FLOW A detected but boarding pass not downloaded
**Cause**: Existing _handleCheckInFlow logic issue (not related to smart check-in)
**Fix**: Check logs for step-by-step flow and look for where download failed

### Issue: FLOW B1/B2 detected but only first passenger processed
**Cause**: Dropdown not reopening for next passenger, or selector issue
**Fix**: Check if dropdown animation delay (500-800ms) is enough, or if selector needs updating

### Issue: FLOW B2 Approach 1 failing, Approach 2 also failing
**Cause**: Button selector doesn't match actual button HTML
**Fix**: Check page source for actual button class/text and update selectors

### Issue: Random passenger downloads fail in FLOW B1
**Cause**: Page state issue between passengers, or timing issue
**Fix**: Increase delays (randomDelay parameters) and check if page resets properly

---

## Rollback Instructions

If smart check-in logic causes issues, revert with:

```bash
git checkout src/airlines/indigo/index.js
rm src/airlines/indigo/smart-checkin-logic.js
```

Full revert guide: see `SMART_CHECKIN_REVERT_GUIDE.md`

---

## Next Steps

1. **Test with real bookings** (all scenarios)
2. **Monitor logs** for any issues
3. **Iterate** on selector accuracy if needed
4. **Add Zoho tagging** for success scenarios (optional)
5. **Document** any IndiGo-specific quirks found

---

## Contact & Support

For issues or questions:
- Check logs in `logs/RUN_ID/`
- Review log markers: `[SMART_CHECKIN]`, `[SMART_CHECKIN_B1]`, `[SMART_CHECKIN_B2]`
- Refer to `SMART_CHECKIN_FLOW.md` for flow details
- Refer to `SMART_CHECKIN_REVERT_GUIDE.md` for revert instructions
