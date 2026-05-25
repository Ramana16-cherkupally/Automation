# Boarding Pass Automation — Multi-Passenger Architecture Fix

## Problem
Multi-passenger form filling was happening multiple times (once per passenger) instead of once with shared mobile/email.

## Root Cause
Orchestrator was passing individual passenger arrays to each `checkIn()` call, so `_handleCheckInFlow` always saw `passengersArray.length === 1` and downloaded immediately.

## Solution: Know Passenger Count BEFORE Download Decision

### 1. Orchestrator — Pass FULL Array (Multi-Passenger)
```javascript
// BEFORE: Called checkIn for EACH passenger with passengersArray: [currentPassenger]
// AFTER: Call checkIn ONCE with FULL passengersArray
await instance.checkIn({
  seatPreference,
  isGoingJourney: actualIsGoingJourney,
  isReturnJourney: actualIsReturnJourney,
  passenger: null,
  passengersArray: passengersArray,  // ← FULL ARRAY (all passengers)
  mobile: passengersArray[0].mobile,  // ← First passenger's shared contact
  email: passengersArray[0].email
});
```

### 2. _handleCheckInFlow — Conditional Decision After "Agree and Continue"
```javascript
const totalPassengers = passengersArray?.length || 1;

if (totalPassengers === 1) {
  // SINGLE: Download immediately on print.html
  await this.downloadBoardingPass({ outputDir });
  return downloadResult;
} else {
  // MULTI: Navigate back, let orchestrator loop handle downloads
  await page.goto('https://www.goindigo.in/checkin/view.html', {...});
  return { multiPassengerMode: true, totalPassengers };
}
```

### 3. Orchestrator — Loop Downloads ONLY (Multi-Passenger)
```javascript
// Form fill + "Agree and Continue" complete (once for all passengers)
// Now loop to download each passenger individually

for (let passengerIndex = 0; passengerIndex < passengersArray.length; passengerIndex++) {
  // downloadBoardingPass when called on view.html:
  // 1. Detects view.html (line 5606 of indigo/index.js)
  // 2. Looks for "View Boarding Pass" button
  // 3. Navigates to print.html
  // 4. Downloads PDF
  const result = await instance.downloadBoardingPass({ outputDir });
  
  // Navigate back for next passenger (except on last)
  if (passengerIndex < passengersArray.length - 1) {
    await instance.page.goto('https://www.goindigo.in/checkin/view.html', {...});
  }
}
```

## Flow Summary

### Single-Passenger (1 passenger)
```
checkIn() → _handleCheckInFlow()
  ├─ Fill form (mobile, email)
  ├─ Click "Agree and Continue"
  ├─ Success popup
  ├─ Detect: passengersArray.length === 1
  ├─ Call downloadBoardingPass() [DOWNLOAD HERE]
  └─ Return download result
orchestrator → returns
```

### Multi-Passenger (2+ passengers)
```
checkIn() → _handleCheckInFlow()
  ├─ Fill form ONCE (mobile, email)
  ├─ Click "Agree and Continue" ONCE
  ├─ Success popup
  ├─ Detect: passengersArray.length > 1
  ├─ Navigate to view.html
  └─ Return { multiPassengerMode: true }
orchestrator loop (foreach passenger):
  ├─ Call downloadBoardingPass()
  │  ├─ Page is on view.html
  │  ├─ Click "View Boarding Pass" button
  │  ├─ Navigate to print.html
  │  └─ Download PDF [DOWNLOAD HERE]
  └─ Navigate back to view.html for next passenger
```

## Key Files Modified
- **Automation/src/orchestrator.js** — Single vs multi-passenger logic, pass full array
- **Automation/src/airlines/indigo/index.js** — _handleCheckInFlow conditional download (already implemented)

## Testing
```bash
npm run checkin-from-users
# Uses users.json with 3 passengers (Kiran, Govinda, Sandeep)
# Verifies: Form fills once, downloads 3 boarding passes sequentially
```
