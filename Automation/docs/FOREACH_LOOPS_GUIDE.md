# forEach & Loop Patterns — Complete Guide

## Overview

All `forEach` and `for...of`/`for` loops across modular files, organized by folder and function.

---

## 1. MULTI-PASSENGER LOOPS (CRITICAL)

### 1.1 SQS Consumer Service — Passenger Parameter Mapping
**File**: `src/sqs-consumer-service.js` (lines 79-86)

**Purpose**: Convert passengers array to individual parameters for automation

```javascript
// INPUT: passengersArray = [{full_name: "John", phone: "123", email: "john@example.com"}, {...}]
for (let i = 1; i < passengersArray.length; i++) {
  const pax = passengersArray[i];
  const passengerNum = i + 1;  // i=1 → passengerNum=2
  
  bookingParams[`passenger${passengerNum}`] = pax.full_name;     // passenger2, passenger3, etc.
  bookingParams[`mobile${passengerNum}`] = pax.phone;            // mobile2, mobile3, etc.
  bookingParams[`email${passengerNum}`] = pax.email;             // email2, email3, etc.
}
// OUTPUT: bookingParams = { passenger: "John", mobile: "123", email: "john@example.com", 
//                           passenger2: "Jane", mobile2: "456", email2: "jane@example.com", ... }
```

**What it does**:
- Loops through passengers 2, 3, 4, ... (skips passenger 1 — already handled separately)
- Maps each passenger's data to numbered parameters
- Result: Each passenger gets their OWN email (not sharing passenger 1's email)

**Why needed**:
- SQS sends `passengersArray` object
- Automation expects `passenger, mobile, email, passenger2, mobile2, email2, ...`
- This transforms between the two formats

---

### 1.2 SQS Processor — Multi-Passenger Tagging in Zoho Desk
**File**: `src/services/sqs-processor.js` (lines 267-303)

**Purpose**: Tag each passenger's ticket in Zoho Desk with their individual status

```javascript
if (result.checkInResults && result.checkInResults.length > 0) {
  for (const passengerResult of result.checkInResults) {
    if (passengerResult.ticketId) {
      let zohoTag = 'check-in-failed';  // Default
      
      if (passengerResult.status === 'success') {
        zohoTag = 'boarding-pass-downloaded';
      } else if (passengerResult.status === 'web_check_in_closed') {
        zohoTag = 'web-check-in-closed';
      } else if (passengerResult.status === 's3_upload_failed') {
        zohoTag = 'boarding-pass-download-s3-failed';
      }
      
      await associateTag(passengerResult.ticketId, zohoTag);
      // Each passenger tagged independently
    }
  }
}
```

**What it does**:
- Iterates through each passenger's result
- Maps their status to a Zoho tag
- Tags their individual ticket ID
- Result: Zoho shows each passenger's individual status

**Statuses tagged**:
- ✅ `boarding-pass-downloaded` — success
- 🚫 `web-check-in-closed` — journey expired
- ❌ `check-in-failed` — generic failure
- ⚠️ `unexpected-page-state` — page not as expected
- 📌 `check-in-automation-error` — automation error

---

### 1.3 Download Service — Sequential Per-Passenger Loop
**File**: `src/airlines/indigo/steps/step-4-download.js` (lines 240-297)

**Purpose**: Download boarding pass for EACH passenger sequentially

```javascript
// MULTI-PASSENGER LOOP
if (passengersArray.length > 0) {
  for (let passengerIndex = 0; passengerIndex < passengersArray.length; passengerIndex++) {
    const passenger = passengersArray[passengerIndex];
    const passengerName = typeof passenger === 'string' 
      ? passenger 
      : passenger.name || passenger.firstName + ' ' + passenger.lastName;
    
    this.logger.info({
      passengerIndex: passengerIndex + 1,
      totalPassengers: passengersArray.length,
      passengerName
    }, `👤 [downloadBoardingPass] LOOP: Starting download for passenger ${passengerIndex + 1}/${passengersArray.length}`);
    
    try {
      // 1. Download this passenger's boarding pass
      await this._downloadSinglePassengerBoardingPass(page, passengerIndex, passengerName, outputDir);
      
      // 2. Check if more passengers exist
      if (passengerIndex < passengersArray.length - 1) {
        // 3. Return to web-check-in.html
        await page.goto('https://www.goindigo.in/web-check-in.html', {
          waitUntil: 'networkidle2',
          timeout: 60000
        });
        
        // 4. Re-enter PNR and lastName
        await this.findBooking({ pnr, lastName });
        
        // 5. Return to view.html?addonOptionIn=1
        await page.goto('https://www.goindigo.in/checkin/view.html?addonOptionIn=1', {
          waitUntil: 'networkidle2',
          timeout: 30000
        });
      }
    } catch (passengerErr) {
      this.logger.error({
        passengerIndex: passengerIndex + 1,
        passengerName,
        error: passengerErr.message
      }, `❌ [downloadBoardingPass] Failed to download for passenger ${passengerIndex + 1}`);
      throw passengerErr;
    }
  }
  
  this.logger.info({
    totalPassengers: passengersArray.length
  }, `🎉 [downloadBoardingPass] COMPLETE: Downloaded ${passengersArray.length} boarding passes`);
}
```

**Loop Structure**:
```
Passenger 1: Download → (if more) → Go to form → Re-enter PNR → Go to view.html
                           ↓
Passenger 2: Download → (if more) → Go to form → Re-enter PNR → Go to view.html
                           ↓
Passenger 3: Download → (if more) → Go to form → Re-enter PNR → Go to view.html
                           ↓
... (repeats for all passengers)
```

**What it does**:
- Downloads boarding pass for each passenger individually
- After each passenger, resets form if more passengers exist
- Critical: Only navigates back to form BETWEEN passengers (not after last one)
- Returns success count

**Key variables**:
- `passengerIndex` — current position (0, 1, 2, ...)
- `passengersArray.length` — total passengers
- `passengerIndex + 1` — display format (1, 2, 3, ...)

---

## 2. SQS PROCESSOR LOOPS

### 2.1 Failed Passenger Tagging
**File**: `src/services/sqs-processor.js` (lines 318-344)

**Purpose**: When automation fails, tag ALL passengers as failed

```javascript
if (passengers && passengers.length > 0) {
  for (const passenger of passengers) {
    if (passenger.ticket_id) {
      let zohoTag = 'check-in-failed';
      if (errorReason.includes('already checked in')) {
        zohoTag = 'already-checked-in';
      } else if (errorReason.includes('invalid')) {
        zohoTag = 'invalid-credentials';
      }
      
      await associateTag(passenger.ticket_id, zohoTag);
    }
  }
}
```

**What it does**:
- When entire automation fails (not per-passenger)
- Tags all passengers with the same failure reason
- Ensures no passenger is left untagged

---

### 2.2 Database Update Loop
**File**: `src/services/sqs-processor.js` (lines 359-376)

**Purpose**: Mark all passengers as PENDING in database on automation error

```javascript
if (passengers && passengers.length > 0) {
  for (const passenger of passengers) {
    if (passenger.ticket_id) {
      await db.updateBoardingPassPending(passenger.ticket_id, 'automation_error');
      this.logger.info({
        ticketId: passenger.ticket_id,
        status: 'pending'
      }, '📌 Database: marked PENDING (automation error)');
    }
  }
}
```

**What it does**:
- Updates boarding pass status in database
- Marks as PENDING for retry
- Allows system to re-attempt later

---

## 3. PDF GENERATION LOOPS (step-4-download.js)

### 3.1 DOM Mutation Tracking
**Lines**: 500-511

**Purpose**: Track DOM changes during PDF generation

```javascript
mutations.forEach(m => {
  if (m.type === 'childList') {
    m.addedNodes.forEach(n => {
      if (n.nodeType === 1) {
        window.__domLog.push({
          type: 'added',
          tag: n.tagName,
          class: n.className,
          id: n.id
        });
      }
    });
    
    m.removedNodes.forEach(n => {
      if (n.nodeType === 1) {
        window.__domLog.push({
          type: 'removed',
          tag: n.tagName
        });
      }
    });
  }
});
```

**What it does**:
- Logs every DOM element added/removed
- Helps debug PDF rendering issues
- Tracks page state changes

---

### 3.2 Font Loading Status
**Lines**: 1376-1378

**Purpose**: Collect all fonts loaded on page

```javascript
const fonts = [];
document.fonts.forEach(f => {
  fonts.push({
    family: f.family,
    weight: f.weight,
    style: f.style,
    status: f.status
  });
});
```

**What it does**:
- Lists all fonts (Arial, Times, etc.)
- Shows their loading status
- Used for PDF debugging

---

### 3.3 Style Rules Collection
**Lines**: 1430-1432

**Purpose**: Extract @page CSS rules

```javascript
document.querySelectorAll('style').forEach(s => {
  try {
    for (const r of (s.sheet?.cssRules || [])) {
      if (r.type === CSSRule.PAGE_RULE) {
        pageRules.push(r.cssText.slice(0, 200));
      }
    }
  } catch(_) {}
});
```

**What it does**:
- Finds CSS @page rules
- Used for page sizing/margins
- Helps PDF formatting

---

### 3.4 Ad Element Removal
**Lines**: 1647-1649

**Purpose**: Remove ads before PDF generation

```javascript
const adSelectors = [
  '[class*="ad"]',
  '[id*="ad"]',
  '[class*="advertisement"]',
  '[class*="overlay"]',
  '[class*="modal"]',
  '[class*="popup"]'
];

adSelectors.forEach(sel => {
  clone.querySelectorAll(sel).forEach(el => el.remove());
});
```

**What it does**:
- Double forEach pattern
- Outer: Iterate through ad selectors
- Inner: Remove all matching elements
- Result: Clean PDF without ads

---

### 3.5 Form Filling Loops (step-3-form-filling.js)

**Lines**: 64, 278, 311, 334, 403, 441, 456, 492

**Pattern 1**: Error selector scanning
```javascript
for (const selector of errorSelectors) {
  const errorEl = document.querySelector(selector);
  if (errorEl) { /* found */ }
}
```

**Pattern 2**: Meal selection options
```javascript
for (const sel of mealSelectors) {
  const elem = document.querySelector(sel);
  if (elem) { /* click meal */ }
}
```

**What they do**:
- Scan multiple CSS selectors
- Use first matching one
- Fallback approach for robust selection

---

## 4. PASSENGER MATCHING LOOPS (step-3-form-filling.js)

### 4.1 Passenger Element Collection
**Lines**: 2591-2665 (Step 4.5)

**Purpose**: Collect all passenger elements on page

```javascript
// Find all passenger containers
const passengers = Array.from(document.querySelectorAll('[class*="passenger"]'))
  .map((el, idx) => ({
    index: idx,
    name: el.innerText?.split('\n')[0] || '',
    element: el,
    hasIcon: !!el.querySelector('i[class*="accordion"]')
  }));

// Strategy 1: Exact match
const exactMatch = passengers.find(p => 
  p.name.toUpperCase().includes(targetName.toUpperCase())
);

// Strategy 2: Partial match
const partialMatch = passengers.find(p =>
  targetName.split(' ').some(part => p.name.includes(part))
);

// Strategy 3: First passenger
const fallback = passengers[0];
```

**What it does**:
- Collects all visible passenger elements
- Uses 3-tier matching strategy
- Ensures passenger found despite name variations

---

## 5. SELECTOR SCANNING LOOPS

### 5.1 Selector Fallback Pattern
**Used across**: step-1-find-booking.js, step-4-download.js

```javascript
for (const sel of selectors) {
  const elem = await page.$(sel).catch(() => null);
  if (elem) {
    // Found — execute action
    break;  // Stop trying other selectors
  }
}
```

**When used**:
- PNR input field
- Email input field
- Buttons (Check-in, View Boarding Pass, etc.)
- Navigation links

---

## 6. SUMMARY TABLE

| Location | Loop Type | Purpose | Passengers |
|----------|-----------|---------|-----------|
| **sqs-consumer-service.js** | `for` (i=1..n) | Map passenger params | N/A |
| **sqs-processor.js** | `for...of` | Tag Zoho per passenger | ✅ Per-passenger |
| **sqs-processor.js** | `for...of` | Update DB status | All |
| **step-4-download.js** | `for` (i=0..n) | **MULTI-PASSENGER DOWNLOAD** | ✅ Per-passenger |
| **step-4-download.js** | `forEach` | DOM mutation tracking | N/A |
| **step-4-download.js** | `forEach` | Fonts collection | N/A |
| **step-4-download.js** | `querySelector` loop | Ad removal | N/A |
| **step-3-form-filling.js** | `for...of` | Selector scanning | N/A |
| **step-3-form-filling.js** | Array methods | Passenger matching | ✅ Per-passenger |

---

## 7. KEY INSIGHTS

### Multi-Passenger Flow

```
1. SQS receives: passengersArray = [{ full_name: "P1", email: "p1@example.com", ... }, { full_name: "P2", ... }, ...]

2. sqs-consumer-service.js:
   → LOOP through passengers[1..n]
   → Map to passenger2, mobile2, email2, ...
   → Pass to runBooking()

3. step-3-form-filling.js:
   → Check-in form filled for P1
   → Download called for P1
   
4. step-4-download.js:
   → LOOP through passengersArray
   → Download P1 boarding pass
   → Return to form
   → Re-enter PNR/email
   → Download P2 boarding pass
   → ... (repeat for all passengers)

5. sqs-processor.js:
   → LOOP through results
   → Tag each passenger's ticket in Zoho
   → Update DB status
```

### Why Multiple Loops?

- **sqs-consumer-service**: Transform data format
- **step-4-download**: Sequential download (one at a time)
- **sqs-processor**: Persist results (Zoho, DB)

### Critical: No Parallel Downloads

⚠️ Passengers downloaded **sequentially**, NOT in parallel:
- One at a time
- Reset form between downloads
- Each gets separate boarding pass

---

## 8. TESTING LOOPS

To verify loops work correctly:

```bash
# Test multi-passenger with 2 passengers
npm run checkin-from-users

# Check logs for:
# "LOOP: Starting download for passenger 1/2"
# "LOOP: Starting download for passenger 2/2"
# "COMPLETE: Downloaded 2 boarding passes"
```

---

## 9. COMMON ISSUES

### Issue 1: Missing forEach
```javascript
// ❌ WRONG: Only processes first passenger
const passenger = passengersArray[0];
await downloadBoardingPass(passenger);

// ✅ CORRECT: Processes all passengers
for (let i = 0; i < passengersArray.length; i++) {
  await downloadBoardingPass(passengersArray[i]);
}
```

### Issue 2: Async in forEach
```javascript
// ❌ WRONG: forEach doesn't await
passengersArray.forEach(async (p) => {
  await downloadBoardingPass(p);  // Doesn't actually wait
});

// ✅ CORRECT: Use for loop
for (const passenger of passengersArray) {
  await downloadBoardingPass(passenger);  // Actually waits
}
```

### Issue 3: Missing error handling
```javascript
// ❌ WRONG: One failure stops all
for (const p of passengers) {
  await download(p);  // If fails, rest skip
}

// ✅ CORRECT: Log but continue
for (const p of passengers) {
  try {
    await download(p);
  } catch (err) {
    logger.error(err);
    throw err;  // Stop on failure
  }
}
```

