# 🎯 Smart Check-In Logic Flow

## Overview

The smart check-in logic intelligently detects which button is available and adapts the flow based on the number of passengers.

---

## Decision Tree

```
Booking Loaded (view.html)
        ↓
   [DETECT BUTTON STATE]
        ↓
    ┌───┴───┐
    │       │
   YES     NO     NEITHER?
    │       │         │
    ↓       ↓         ↓
 FLOW A  FLOW B    ERROR
    ↓       ↓         ↓
    │    [CHECK PASSENGER COUNT]
    │       │
    │    ┌──┴──┐
    │    │     │
    │   >1    =1
    │    │     │
    │    ↓     ↓
    │   B1    B2
    ↓    ↓     ↓
    ▼    ▼     ▼
```

---

## 🔴 FLOW A: "Check-in" Button Found

```
HAS "CHECK-IN" BUTTON?
        ↓
       YES ✓
        ↓
   ┌────────────────────────────┐
   │ USE EXISTING LOGIC!        │
   │ _handleCheckInFlow()       │
   │                            │
   │ Already handles:           │
   │ ✓ Passenger selection      │
   │ ✓ Form filling             │
   │ ✓ Multi-passenger looping  │
   │ ✓ Boarding pass download   │
   └────────────────────────────┘
        ↓
   [For each passenger]:
   1. Select passenger
   2. Fill mobile/email
   3. Skip seat (if needed)
   4. Download boarding pass
        ↓
   ✓ All passengers completed
```

### Code:
```javascript
if (buttonState.hasCheckInButton) {
  // Use existing logic
  return this._handleCheckInFlow(page, mobile, email, 0, passengersArray);
}
```

---

## 🟢 FLOW B: "View Boarding Pass" Button Found

### B1: Multiple Passengers (>1)

```
HAS "VIEW BOARDING PASS" + MULTIPLE PASSENGERS (>1)?
        ↓
       YES ✓
        ↓
   FOR EACH PASSENGER:
   ┌─────────────────────────────────────┐
   │ PASSENGER 1 OF N                    │
   │                                     │
   │ 1. Click passenger dropdown         │
   │    └─ Expand passenger list         │
   │                                     │
   │ 2. Click passenger name             │
   │    └─ "Ravi KONATHALA"              │
   │    └─ Page updates to Ravi's data   │
   │                                     │
   │ 3. Click "View Boarding Pass"       │
   │    └─ Button now visible for Ravi   │
   │                                     │
   │ 4. Download boarding pass           │
   │    └─ Ravi's pass saved             │
   │                                     │
   │ ✓ MOVE TO NEXT PASSENGER            │
   └─────────────────────────────────────┘
        ↓
   FOR NEXT PASSENGER:
   (Repeat steps 1-4)
        ↓
   ✓ All passengers completed
```

### Code Flow:
```javascript
for (const passenger of passengersArray) {
  // 1. Click dropdown
  await page.click('div.wc-passenger-selection i');
  
  // 2. Select passenger
  await page.click(`::-p-text(${passenger.full_name})`);
  
  // 3. Click "View Boarding Pass"
  await page.click('button::-p-text(View Boarding Pass)');
  
  // 4. Download
  await downloadBoardingPass();
}
```

---

### B2: Single Passenger (=1)

```
HAS "VIEW BOARDING PASS" + SINGLE PASSENGER (=1)?
        ↓
       YES ✓
        ↓
   TRY APPROACH 1: Click passenger + button
   ┌──────────────────────────────────────┐
   │ Step 1a: Click passenger dropdown    │
   │ Step 1b: Click passenger name        │
   │ Step 1c: Click "View Boarding Pass"  │
   │ Step 1d: Download                    │
   └──────────────────────────────────────┘
        ↓
   IF STEP 1 FAILS:
   ┌──────────────────────────────────────┐
   │ Step 2a: Directly click "View        │
   │          Boarding Pass"              │
   │ Step 2b: Download                    │
   └──────────────────────────────────────┘
        ↓
   ✓ Boarding pass downloaded
```

### Code Flow:
```javascript
const passenger = passengersArray[0];

try {
  // Approach 1: Click passenger + button
  await page.click('div.wc-passenger-selection i');
  await page.click(`::-p-text(${passenger.full_name})`);
  await page.click('button::-p-text(View Boarding Pass)');
  await downloadBoardingPass();
} catch (err) {
  // Fallback: Just click button directly
  logger.warn('Passenger selection failed, trying direct click');
  await page.click('button::-p-text(View Boarding Pass)');
  await downloadBoardingPass();
}
```

---

## 🔴 ERROR CASES

```
NEITHER BUTTON FOUND?
        ↓
   ┌────────────┬──────────────┬──────────────┐
   │            │              │              │
 ALREADY     CLOSED         UNKNOWN        ERROR
  CHECKED      OR           STATE
   IN         NOT OPEN
   │            │              │
   ↓            ↓              ↓
 CLOSE      CLOSE & WAIT   RETRY &
  &          FOR NEXT       MANUAL CHECK
 TAG        CHECK-IN        
            WINDOW          
   
TAG: already_checked_in_indigo
TAG: checkin_window_closed_indigo
TAG: automation_error_indigo
```

---

## 📊 Summary Table

| Scenario | Button Found | Action | Passengers |
|----------|--------------|--------|------------|
| **FLOW A** | Check-in | Use existing logic | All (multi) |
| **FLOW B1** | View Boarding Pass | Loop: select passenger → download | Multiple (>1) |
| **FLOW B2** | View Boarding Pass | Try passenger selection or direct click | Single (=1) |
| **ERROR 1** | None | Check if already checked in | N/A |
| **ERROR 2** | None | Check if window closed | N/A |
| **ERROR 3** | None | Retry & alert | N/A |

---

## 🎯 Key Differences from Original

| Original | New Smart Logic |
|----------|-----------------|
| Always tries to fill form | **Detects button first** |
| Assumes Check-in available | **Works with either button** |
| Simple passenger handling | **Adapts to passenger count** |
| Single approach | **Multiple fallbacks** |

---

## ✅ Benefits

- ✅ **Flexible**: Works with Check-in or View Boarding Pass
- ✅ **Smart**: Adapts based on passenger count
- ✅ **Robust**: Multiple fallback approaches
- ✅ **Clearer logging**: Each flow clearly documented
- ✅ **Better error handling**: Specific error tags for Zoho
- ✅ **Reuses existing code**: FLOW A uses proven _handleCheckInFlow

---

## 🚀 Implementation Status

- [x] Smart button detection logic created (smart-checkin-logic.js)
- [x] FLOW A (Check-in) documented and integrated
- [x] FLOW B1 (View + Multiple passengers) documented and implemented
- [x] FLOW B2 (View + Single passenger) documented and implemented
- [x] Error handling documented and integrated
- [x] Integrate into indigo/index.js checkIn() method
- [ ] Test with real bookings (multi-passenger, single passenger, mixed scenarios)
- [x] SQS processor already passes passengersArray (sqs-processor.js)
- [ ] Add Zoho tagging for each scenario (optional enhancement)
