# Critical Points - Multi-Passenger Boarding Pass Automation

## 🔴 MOST IMPORTANT POINTS (DO NOT FORGET)

### Point 1: After PREFERENCE 2 → Immediately Go Back
```
❌ WRONG:
  After PREFERENCE 2 (_handleCheckInFlow) completes
  → Page on print.html (P4)
  → Download P4 immediately
  → Then try to find P1, P2, P3
  → PROBLEM: Can't see other passengers from this page!

✅ RIGHT:
  After PREFERENCE 2 (_handleCheckInFlow) completes
  → Page on print.html (P4)
  → DON'T download anything yet
  → IMMEDIATELY reset + navigate back to form
  → Now you can see ALL passengers (P1, P2, P3, P4)
  → Then PREFERENCE 1 downloads ALL equally
```

**Why?** 
- Print.html only shows ONE passenger's pass
- Form page shows ALL passengers
- We MUST go back to form to download all passengers

---

### Point 2: PREFERENCE 2 Generates, Doesn't Download
```
PREFERENCE 2 (_handleCheckInFlow):
  ├─ P1: Fill form → print.html (P1 pass GENERATED, not downloaded)
  ├─ P2: Fill form → print.html (P2 pass GENERATED, not downloaded)
  ├─ P3: Fill form → print.html (P3 pass GENERATED, not downloaded)
  └─ P4: Fill form → print.html (P4 pass GENERATED, not downloaded)

After PREFERENCE 2 completes:
  ├─ All 4 boarding passes are GENERATED ✓
  ├─ None are DOWNLOADED yet ❌
  └─ Page is on print.html showing P4

PREFERENCE 1 is responsible for DOWNLOADING all of them.
```

---

### Point 3: State Detection = Last Resort Only
```
❌ WRONG: Check state BEFORE trying to click button
  if (state.isClosed) {...}
  if (state.isAlreadyDone) {...}
  const clicked = await _clickViewBoardingPass()

✅ RIGHT: Try action FIRST, check state ONLY if action fails
  const clicked = await _clickViewBoardingPass()
  if (clicked === 'boarding_pass' || clicked === 'check_in_found') {
    // Success, download
  } else {
    // ONLY NOW check state
    const state = await _detectSegmentState()
    // Route based on state (CASE 1-5)
  }

Why? Akamai sometimes makes pages look "closed" when they're actually open.
```

---

### Point 4: Per-Passenger Independent Retries
```
✅ CORRECT RETRY LOGIC:

For each passenger (P1, P2, P3, P4):
  For attempt 1-3:
    ├─ Try action (click button)
    ├─ If success: Break retry loop, move to next passenger
    ├─ If fail: Continue to next attempt
    └─ If attempt 3 fails: Move to next passenger anyway

AFTER 3 attempts per passenger:
  ├─ Success: Tag Zoho ✓ + Update DB ✓
  └─ Failure: Tag Zoho ✗ + Update DB ✗

Continue to next passenger (don't stop at failures)
```

---

### Point 5: Success Toast Message
```
After PREFERENCE 2 ("Agree and Continue" clicked):
  ├─ Page navigates to print.html
  ├─ Wait 4-6 seconds for boarding pass to load
  └─ Log: ✅ "[Step 13] 'Agree and Continue' clicked successfully — BOARDING PASS READY FOR DOWNLOAD"

This is the success signal that boarding pass is generated.
(Not a visual popup, but system confirmation in logs)
```

---

### Point 6: Preference Priority Order
```
When downloading each passenger, try in this order:

1️⃣  PREFERENCE 1: Direct download
    └─ _clickViewBoardingPass() → 'boarding_pass' or 'check_in_found'
    └─ If found: Download immediately

2️⃣  PREFERENCE 2: Check-in form (if button found)
    └─ _handleCheckInFlow() for check-in
    └─ After: All passes generated

3️⃣  PREFERENCE 3: Individual click attempt
    └─ Try clicking View Boarding Pass again

4️⃣  PREFERENCE 4: State detection (NO RETRY)
    └─ Detect why button not found
    └─ Route by case (CASE 1-5)
    └─ Only for error classification
```

---

### Point 7: Zoho + DB Updates
```
TIMING: Update Zoho + DB AFTER attempt completes (not during)

For each passenger:
  For attempt 1-3:
    └─ Try to download

  AFTER 3 attempts (success or failure):
    ├─ await associateTag(ticketId, 'downloaded' or 'failed')
    ├─ await updateBoardingPassSuccess() or updateBoardingPassPending()
    └─ Log result

  Then continue to next passenger

✅ This ensures every passenger is tagged, even if automation fails.
```

---

### Point 8: Navigation State Cleanup
```
Between passengers, ALWAYS:

1. await _resetPageForNextPassenger()
   ├─ Clear timers/intervals
   ├─ Close extra pages
   └─ Wait 500-1000ms

2. await findBooking({ pnr, lastName })
   ├─ Navigate back to form
   ├─ Shows all passengers again
   └─ Ready for next passenger

This prevents "page stuck loading" issues.
```

---

## Summary Table

| Point | Rule | Why |
|-------|------|-----|
| 1 | After PREFERENCE 2, go back immediately | Can't see other passengers from print.html |
| 2 | PREFERENCE 2 generates, doesn't download | Each pass needs individual download |
| 3 | State detection = last resort only | Try action first, detect state on failure |
| 4 | 3 independent retries per passenger | Don't stop if one fails |
| 5 | Success = navigation to print.html | Not a visual popup |
| 6 | Try PREFERENCE 1→2→3→4 in order | Fastest path first |
| 7 | Update Zoho/DB after attempts complete | Ensure every passenger is tagged |
| 8 | Reset page between passengers | Prevent stuck/loading issues |

---

## DO NOT FORGET ⚠️

```
❌ Don't:
  1. Download from print.html immediately after PREFERENCE 2
  2. Check state before trying button click
  3. Retry at PREFERENCE 4 level
  4. Skip Zoho/DB updates
  5. Keep page state between passengers

✅ Do:
  1. Go back to form after PREFERENCE 2
  2. Try action first, state second
  3. Per-passenger independent retries (3 each)
  4. Tag Zoho + Update DB for every passenger
  5. Clean page state between passengers
```
