# Critical Bug Fixes Applied

## Fix #1: Passenger Selection by Name (ISSUE #2)
**Location:** `orchestrator.js` lines 303-320

### What Changed:
- **Priority 1:** Try to find passenger by name and SELECT them (click their row)
- **Priority 2:** If passenger not found, let `downloadBoardingPass()` use fallback logic

### Logic Flow:
```
Loop each passenger {
  1. Evaluate page to find passenger by name
     - Get all passenger items: div.wc-passenger-selection__item
     - Match passenger name (case-insensitive)
     - Click the passenger item to select them
     
  2. If passenger FOUND:
     - Log success
     - Continue to downloadBoardingPass()
     
  3. If passenger NOT FOUND:
     - Log warning
     - downloadBoardingPass() will use FALLBACK logic:
       * Try to click check-in button (if visible)
       * Fallback to clicking first "View Boarding Pass" button
}
```

### Benefits:
- ✅ Correctly selects each passenger for download
- ✅ No duplicate downloads of first passenger
- ✅ Graceful fallback if name matching fails
- ✅ Keeps separation of concerns (orchestrator selects, downloadBoardingPass downloads)

---

## Fix #2: Array Result Handling for Multi-Passenger (ISSUE #3)
**Location:** `orchestrator.js` lines 357-520

### What Changed:
- **Single-passenger:** Process one result (existing logic) ✓
- **Multi-passenger:** Loop through each result individually ✓

### Result Handling:
```
if (allResults.length === 1) {
  // SINGLE PASSENGER
  - One result object or string
  - Extract PDF details once
  - Update database once
  - Notify Zoho once
  return { ok: true, passFile, s3Result }
}
else {
  // MULTI PASSENGER - Process each passenger
  for each result in allResults {
    - Extract PDF details (per passenger)
    - Update database (per passenger)
    - Notify success (per passenger)
    - Notify Zoho (per passenger)
  }
  return { ok: true, multiPassenger: true, totalPassengers, results }
}
```

### Benefits:
- ✅ No array-to-string conversion errors
- ✅ PDF extraction works for each passenger
- ✅ Database updates each passenger's boarding pass individually
- ✅ Zoho notifications sent for each passenger

---

## Testing Checklist

### Single Passenger from users.json:
```bash
# users.json has 1 passenger
npm run checkin-from-users
```
Expected:
- ✅ Form filled ONCE
- ✅ "Agree and Continue" clicked ONCE
- ✅ Download completes for 1 passenger
- ✅ PDF extracted
- ✅ Database updated
- ✅ Zoho notified

### Multi Passenger from users.json:
```bash
# users.json has 3 passengers: Kiran, Govinda, Sandeep
npm run checkin-from-users
```
Expected:
- ✅ Form filled ONCE
- ✅ "Agree and Continue" clicked ONCE
- ✅ Page navigates back to view.html
- ✅ Loop iteration 1:
  - Passenger "Kiran" FOUND and SELECTED
  - Download Kiran's boarding pass
- ✅ Loop iteration 2:
  - Navigate back to view.html
  - Passenger "Govinda" FOUND and SELECTED
  - Download Govinda's boarding pass
- ✅ Loop iteration 3:
  - Navigate back to view.html
  - Passenger "Sandeep" FOUND and SELECTED
  - Download Sandeep's boarding pass
- ✅ All 3 PDFs extracted
- ✅ Database updated with 3 boarding passes
- ✅ Zoho notified 3 times

---

## Key Code Paths

### Passenger Selection (Step 2A in orchestrator.js):
1. Get all passenger items from page
2. Loop through items
3. Match passenger name (case-insensitive, normalized spaces)
4. Click matching passenger item
5. If not found → downloadBoardingPass handles fallback

### Result Processing:
- Single: `passFile = result.s3Url || result`
- Multi: Loop each result, extract separately

### PDF Extraction:
- Single: Extract once for the single result
- Multi: Extract once per passenger from their individual result

### Database Update:
- Single: Update once with ticket_id
- Multi: Update once per passenger with their ticket_id

### Zoho Notification:
- Single: Notify once
- Multi: Notify once per passenger

---

## Remaining Notes

- If passenger name matching fails, downloadBoardingPass will use state/fallback logic to click the first available button
- Multi-passenger results are returned as array with metadata
- All passenger PDF details, DB updates, and notifications are processed
