# PREFERENCE 2 → PREFERENCE 1 Bridge Logic

## 🔴 MOST CRITICAL SECTION - DO NOT FORGET

This explains the EXACT flow when PREFERENCE 2 (check-in form) is used and then transitions to PREFERENCE 1 (downloading).

---

## The Problem You Must Understand

```
PREFERENCE 2 generates boarding passes for ALL passengers.
But it does NOT download them.

After PREFERENCE 2 completes:
  ✅ All boarding passes are GENERATED
  ❌ None are DOWNLOADED yet
  📍 Page is on print.html (showing LAST passenger's pass)
  
The PROBLEM:
  └─ Print.html only shows ONE passenger's pass
  └─ We can ONLY see and download the LAST passenger from that page
  └─ We CANNOT see P1, P2, P3 from print.html
  └─ We MUST go back to the FORM to see all passengers again
```

---

## Wrong Way ❌

```javascript
// PREFERENCE 2 completes
_handleCheckInFlow()  // Processes P1, P2, P3, P4
  → All passes generated
  → Page on print.html (P4)

// PREFERENCE 1 (WRONG approach)
// Try to download from current page
await downloadBoardingPass()  // Downloads P4 ✓
// Now we're stuck - can't get back to see P1, P2, P3!

// Try to download remaining passengers
// ❌ ERROR: Can't navigate back properly
// ❌ P1, P2, P3 remain undownloaded
```

---

## Correct Way ✅

```javascript
// PREFERENCE 2 completes
_handleCheckInFlow()  // Processes P1, P2, P3, P4
  → All passes generated
  → Page on print.html (P4)
  → Success log: "BOARDING PASS READY FOR DOWNLOAD"

// PREFERENCE 1 (CORRECT approach)

// STEP 1: Don't download from current page
// IGNORE the fact that we're on print.html
// DON'T call downloadBoardingPass() yet

// STEP 2: IMMEDIATELY go back to form
await _resetPageForNextPassenger()
await findBooking({ pnr, lastName })
// Now we're back on form page showing ALL passengers

// STEP 3: Loop through ALL passengers EQUALLY
for (let i = 0; i < passengersArray.length; i++) {
  const passengerData = passengersArray[i]
  
  // For each passenger:
  // 1. Try to click View Boarding Pass
  const clicked = await _clickViewBoardingPass()
  
  // 2. If found, download
  if (clicked === 'boarding_pass') {
    await downloadBoardingPass()
    passengerSuccess = true
  }
  
  // 3. After each passenger (except last), reset for next
  if (i < passengersArray.length - 1) {
    await _resetPageForNextPassenger()
    await findBooking({ pnr, lastName })
  }
}

// Result: P1 ✓, P2 ✓, P3 ✓, P4 ✓ all downloaded
```

---

## Example: 4 Passengers (P1, P2, P3, P4)

### **Before PREFERENCE 2:**
```
Form page shows:
  P1 [ ]
  P2 [ ]
  P3 [ ]
  P4 [ ]
  └─ Status: None checked in, no passes generated
```

### **During PREFERENCE 2 (_handleCheckInFlow):**
```
Process P1:
  ├─ Fill mobile/email
  ├─ Click Continue
  └─ Page: print.html (P1 pass generated, but not downloaded)

Process P2:
  ├─ Click Check-in again (reset to form)
  ├─ Expand P2 accordion
  ├─ Fill mobile/email
  ├─ Click Continue
  └─ Page: print.html (P2 pass generated, but not downloaded)

Process P3:
  ├─ Click Check-in again (reset to form)
  ├─ Expand P3 accordion
  ├─ Fill mobile/email
  ├─ Click Continue
  └─ Page: print.html (P3 pass generated, but not downloaded)

Process P4:
  ├─ Click Check-in again (reset to form)
  ├─ Expand P4 accordion
  ├─ Fill mobile/email
  ├─ Click Continue
  └─ Page: print.html (P4 pass generated, but not downloaded)

After PREFERENCE 2 ends:
  ├─ Page: print.html showing P4's pass
  ├─ All 4 boarding passes: GENERATED ✓
  ├─ All 4 boarding passes: NOT downloaded ❌
  └─ We're stuck on P4's page, can't see P1, P2, P3
```

### **PREFERENCE 1 Transition (CRITICAL):**
```
DON'T download from current print.html page!
IMMEDIATELY reset + navigate back:

await _resetPageForNextPassenger()
await findBooking({ pnr, lastName })

Now we're back on form page showing:
  P1 [ ✓ Generated ]
  P2 [ ✓ Generated ]
  P3 [ ✓ Generated ]
  P4 [ ✓ Generated ]
```

### **PREFERENCE 1 Execution:**
```
Loop i=0 (P1):
  └─ Click "View Boarding Pass" for P1
  └─ downloadBoardingPass() → P1 ✓
  └─ Reset + navigate back

Loop i=1 (P2):
  └─ Click "View Boarding Pass" for P2
  └─ downloadBoardingPass() → P2 ✓
  └─ Reset + navigate back

Loop i=2 (P3):
  └─ Click "View Boarding Pass" for P3
  └─ downloadBoardingPass() → P3 ✓
  └─ Reset + navigate back

Loop i=3 (P4):
  └─ Click "View Boarding Pass" for P4
  └─ downloadBoardingPass() → P4 ✓
  └─ (Don't reset after last passenger)

Final result:
  P1 ✓ Downloaded
  P2 ✓ Downloaded
  P3 ✓ Downloaded
  P4 ✓ Downloaded
```

---

## Pseudo-Code: Complete PREFERENCE 2 → 1 Flow

```javascript
// ============================================
// PREFERENCE 2: Check-in Form Flow
// ============================================
const checkInResult = await _handleCheckInFlow(
  page, mobile, email, 0, passengersArray
)
// Returns: All passengers checked in, all passes generated
// Page state: on print.html (last passenger)

// ============================================
// TRANSITION: Bridge to PREFERENCE 1
// ============================================
// DON'T download yet!
// IMMEDIATELY reset + navigate back

await _resetPageForNextPassenger()
await findBooking({ pnr, lastName })
// Now: Form page with all passengers visible

// ============================================
// PREFERENCE 1: Download All Passengers
// ============================================
for (let i = 0; i < passengersArray.length; i++) {
  const passengerData = passengersArray[i]
  
  try {
    // For each passenger, try to click View Boarding Pass
    const clicked = await _clickViewBoardingPass(page)
    
    if (clicked === 'boarding_pass') {
      // SUCCESS: Download this passenger
      await downloadBoardingPass({ outputDir })
      
      results.successful.push({
        index: i,
        passenger: passengerData,
        status: 'downloaded'
      })
      
      // Update Zoho + DB
      await associateTag(ticketId, 'boarding-pass-downloaded')
      await updateBoardingPassSuccess(ticketId, s3Result)
    }
    
    // For next passenger, reset
    if (i < passengersArray.length - 1) {
      await _resetPageForNextPassenger()
      await findBooking({ pnr, lastName })
    }
    
  } catch (e) {
    results.failed.push({
      index: i,
      passenger: passengerData,
      status: 'error',
      reason: e.message
    })
    
    // Update Zoho + DB with failure
    await associateTag(ticketId, 'boarding-pass-failed')
    await updateBoardingPassPending(ticketId, e.message)
  }
}

return results
```

---

## Key Points to Remember

| Point | Details |
|-------|---------|
| **After PREFERENCE 2** | Page on print.html, all passes generated, none downloaded |
| **First action in PREFERENCE 1** | DON'T download! Reset + navigate back immediately |
| **Why go back?** | Print.html shows only 1 passenger, form shows all |
| **Then loop** | All passengers processed equally through PREFERENCE 1 |
| **Result** | All passengers downloaded in correct order |

---

## Flow Diagram

```
START
  │
  ├─ PREFERENCE 2 (_handleCheckInFlow)
  │  ├─ P1: Form → print.html (P1 generated)
  │  ├─ P2: Form → print.html (P2 generated)
  │  ├─ P3: Form → print.html (P3 generated)
  │  └─ P4: Form → print.html (P4 generated)
  │
  ├─ [BRIDGE - CRITICAL]
  │  ├─ DON'T download from print.html
  │  ├─ Reset page state
  │  ├─ Navigate back to form
  │  └─ Now see all passengers again
  │
  └─ PREFERENCE 1 (Download Loop)
     ├─ P1: Click "View Boarding Pass" → Download ✓
     ├─ P2: Click "View Boarding Pass" → Download ✓
     ├─ P3: Click "View Boarding Pass" → Download ✓
     └─ P4: Click "View Boarding Pass" → Download ✓
  
  END (All passengers downloaded)
```

---

## Remember This ⚠️

```
❌ WRONG:
  _handleCheckInFlow() completes → Page on print.html → Download immediately

✅ RIGHT:
  _handleCheckInFlow() completes → Page on print.html → IGNORE THIS PAGE
  → Reset + Navigate back → Now loop through all passengers
```

This is the MOST IMPORTANT logic difference!
