# NPM Check-in Commands - Complete Guide

## Basic Syntax

```bash
npm run checkin -- --airline=AIRLINE --pnr=PNR --lastName=LASTNAME [options]
```

---

## Single Passenger Examples

### Example 1: Single Passenger with Passenger Name
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile=9849304255 \
  --email=domops@uniglobesrisaitravel.com
```

**What happens:**
- Finds booking with PNR=M9EUPZ
- Looks for passenger expansion button with "VIJAY KUMAR YERRAM"
- Clicks passenger expansion
- Downloads that passenger's boarding pass

---

### Example 2: Single Passenger - Check-in Button Flow (No Passenger Name)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=QF6YJX \
  --lastName=sridhar@example.com \
  --mobile=9876543210 \
  --email=sridhar@example.com
```

**What happens:**
- Finds booking
- No passenger parameter provided
- Looks for "Check-in" button
- Fills form with mobile + email
- Completes check-in
- Downloads boarding pass

---

### Example 3: Just PNR and Email (Minimal Command)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=L6VPXS \
  --lastName=admin@samarth-infraengg.com
```

**What happens:**
- Finds booking with PNR
- No mobile/email provided
- Looks for "View Boarding Pass" button
- Downloads available boarding pass
- ⚠️ Will not fill check-in form (mobile+email required)

---

## Multiple Passengers Examples

### Example 4: 2 Passengers - Full Check-in
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile=9849304255 \
  --email=domops@uniglobesrisaitravel.com \
  --passenger2="Mr. Test Passenger Two" \
  --mobile2=9876543210 \
  --email2=domops@uniglobesrisaitravel.com
```

**What happens:**
- passengersArray = [Passenger 1, Passenger 2]
- Finds booking
- Looks for "Check-in" button
- _handleCheckInFlow processes:
  - **Passenger 1**: Fill form with mobile=9849304255
  - **Passenger 2**: Switch to P2, fill mobile=9876543210
  - Click "Agree and Continue"
- Both passengers checked in ✅
- Downloads boarding pass

---

### Example 5: 4 Passengers - Complete Check-in
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=L6VPXS \
  --lastName=admin@samarth-infraengg.com \
  --passenger="Mr. Kiran Kumar Kalva" \
  --mobile=9949990436 \
  --email=admin@samarth-infraengg.com \
  --passenger2="Mr. Govinda Nageswararao S" \
  --mobile2=7981354859 \
  --email2=admin@samarth-infraengg.com \
  --passenger3="Mr. Chaitanya Chowdari M" \
  --mobile3=7799598444 \
  --email3=admin@samarth-infraengg.com \
  --passenger4="Mr. Sandeep G" \
  --mobile4=9666606393 \
  --email4=admin@samarth-infraengg.com
```

**What happens:**
- passengersArray = [P1, P2, P3, P4]
- Finds booking with PNR=L6VPXS
- Clicks Check-in button
- _handleCheckInFlow loops:
  - **P1**: Fill mobile=9949990436, email=admin@...
  - **P2**: Fill mobile=7981354859, email=admin@...
  - **P3**: Fill mobile=7799598444, email=admin@...
  - **P4**: Fill mobile=9666606393, email=admin@...
  - Click "Agree and Continue"
- All 4 passengers checked in ✅
- Downloads boarding pass

---

### Example 6: 10 Passengers (Maximum)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=ABC123 \
  --lastName=test@example.com \
  --passenger="Passenger 1" \
  --mobile=1111111111 \
  --email=test@example.com \
  --passenger2="Passenger 2" \
  --mobile2=2222222222 \
  --email2=test@example.com \
  --passenger3="Passenger 3" \
  --mobile3=3333333333 \
  --email3=test@example.com \
  --passenger4="Passenger 4" \
  --mobile4=4444444444 \
  --email4=test@example.com \
  --passenger5="Passenger 5" \
  --mobile5=5555555555 \
  --email5=test@example.com \
  --passenger6="Passenger 6" \
  --mobile6=6666666666 \
  --email6=test@example.com \
  --passenger7="Passenger 7" \
  --mobile7=7777777777 \
  --email7=test@example.com \
  --passenger8="Passenger 8" \
  --mobile8=8888888888 \
  --email8=test@example.com \
  --passenger9="Passenger 9" \
  --mobile9=9999999999 \
  --email9=test@example.com \
  --passenger10="Passenger 10" \
  --mobile10=1010101010 \
  --email10=test@example.com
```

**Supports:** Up to 10 passengers (--passenger through --passenger10)

---

## Command Options & Flags

### Required Parameters
```bash
--airline=AIRLINE         # indigo (currently only airline supported)
--pnr=PNR                # Booking reference (6 characters, e.g., M9EUPZ)
--lastName=LASTNAME      # Email or last name (used for booking lookup)
```

### Optional Parameters - Passenger 1
```bash
--passenger="NAME"       # Specific passenger name (enables expansion)
--mobile=PHONE          # Mobile number for check-in form
--email=EMAIL           # Email for check-in form
```

### Optional Parameters - Passenger 2-10
```bash
--passenger2="NAME"     # Passenger 2 name
--mobile2=PHONE         # Passenger 2 mobile
--email2=EMAIL          # Passenger 2 email

--passenger3="NAME"     # Passenger 3 name
--mobile3=PHONE         # Passenger 3 mobile
--email3=EMAIL          # Passenger 3 email

... (same pattern for passengers 4-10)
```

### Journey Type Parameters
```bash
--isGoingJourney=true/false      # Check going journey (default: true)
--isReturnJourney=true/false     # Check return journey (default: false)

# Rules:
# both=true  → Check GOING only
# both=false → Check RETURN only
# Default    → Check as per parameters
```

### Seat Preference
```bash
--seatPreference=PREFERENCE      # Window, Middle, Aisle (optional)
```

### Stopping Points
```bash
--stopAfter=STAGE               # Stop after specific stage
# Values: openSite, findBooking, checkIn, downloadBoardingPass
```

---

## Important Rules

### ✅ DO
- ✅ Provide passenger names with titles: "Mr. ", "Mrs. ", "Ms. "
- ✅ Use mobile + email for EACH passenger you want to check in
- ✅ Escape special characters in emails: `admin@samarth-infraengg.com`
- ✅ Use same email for all passengers in one booking (usually)
- ✅ Provide mobile for all passengers if using check-in button flow

### ❌ DON'T
- ❌ Don't mix mobile1 with passenger2 (use mobile2 for passenger2)
- ❌ Don't forget mobile or email for passengers 2+
- ❌ Don't use special characters in passenger names without escaping
- ❌ Don't provide passenger2 without mobile2+email2
- ❌ Don't provide more than 10 passengers (max limit)

---

## Scenario-Based Commands

### Scenario 1: View Boarding Pass Button Available
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM"
```
**Result:** Clicks passenger expansion + View Boarding Pass button

---

### Scenario 2: Check-in Button Available (Single Passenger)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --mobile=9849304255 \
  --email=domops@uniglobesrisaitravel.com
```
**Result:** Fills form with mobile+email, submits check-in

---

### Scenario 3: Check-in Button Available (Multiple Passengers)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=L6VPXS \
  --lastName=admin@samarth-infraengg.com \
  --passenger="Mr. Kiran Kumar Kalva" \
  --mobile=9949990436 \
  --email=admin@samarth-infraengg.com \
  --passenger2="Mr. Govinda Nageswararao S" \
  --mobile2=7981354859 \
  --email2=admin@samarth-infraengg.com
```
**Result:** Loops through both passengers, checks in both

---

### Scenario 4: Return Journey Only
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --isGoingJourney=false \
  --isReturnJourney=true
```
**Result:** Checks return journey tab instead of going journey

---

### Scenario 5: Stop After Check-in (Don't Download)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM" \
  --mobile=9849304255 \
  --email=domops@uniglobesrisaitravel.com \
  --stopAfter=checkIn
```
**Result:** Completes check-in but doesn't download boarding pass

---

## Real-World Examples

### Example A: Group Booking - 4 Passengers Same Email
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=L6VPXS \
  --lastName=admin@samarth-infraengg.com \
  --passenger="Mr. Kiran Kumar Kalva" \
  --mobile=9949990436 \
  --email=admin@samarth-infraengg.com \
  --passenger2="Mr. Govinda Nageswararao S" \
  --mobile2=7981354859 \
  --email2=admin@samarth-infraengg.com \
  --passenger3="Mr. Chaitanya Chowdari M" \
  --mobile3=7799598444 \
  --email3=admin@samarth-infraengg.com \
  --passenger4="Mr. Sandeep G" \
  --mobile4=9666606393 \
  --email4=admin@samarth-infraengg.com
```

---

### Example B: Single Passenger - Different Email
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=ABC123 \
  --lastName=john@example.com \
  --passenger="Mr. John Doe" \
  --mobile=9876543210 \
  --email=john@example.com
```

---

### Example C: Family Booking - 3 People
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=XYZ789 \
  --lastName=family@example.com \
  --passenger="Mr. Ram Kumar" \
  --mobile=9111111111 \
  --email=family@example.com \
  --passenger2="Mrs. Sita Kumar" \
  --mobile2=9222222222 \
  --email2=family@example.com \
  --passenger3="Master Arjun Kumar" \
  --mobile3=9333333333 \
  --email3=family@example.com
```

---

## Command Building Tips

### Tip 1: Use Line Continuation for Readability
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=test@example.com
```

### Tip 2: Copy-Paste Template
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=PNR_HERE \
  --lastName=EMAIL_HERE \
  --passenger="PASSENGER_1_NAME" \
  --mobile=MOBILE_1 \
  --email=EMAIL_1 \
  --passenger2="PASSENGER_2_NAME" \
  --mobile2=MOBILE_2 \
  --email2=EMAIL_2
```

### Tip 3: Quick Test (Only Find Booking)
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=test@example.com \
  --stopAfter=findBooking
```

---

## Expected Output

### Success Output
```
[CHECKIN] Starting check-in for PNR: M9EUPZ on indigo
[LOGGER] Log session initialized for runId: 2026-05-20_17-20-18_indigo_M9EUPZ
[BROWSER] Launching real browser with Akamai evasion...
[BROWSER] Real browser connection successful
...
✓ CHECK-IN COMPLETED SUCCESSFULLY
✓ s3-uploader: boarding pass uploaded successfully
[CHECKIN] Check-in result: SUCCESS
```

### Error Output
```
❌ CHECK-IN FAILED
Stage: checkIn
Error: boarding_pass_button_not_available_failed_automation
[CHECKIN] Check-in result: FAILED
```

---

## Troubleshooting Commands

### If "Passenger not found" error:
```bash
# Try without passenger parameter (uses Check-in button instead)
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --mobile=9849304255 \
  --email=domops@uniglobesrisaitravel.com
```

### If "Check-in button not found" error:
```bash
# Try with passenger parameter (uses passenger expansion)
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --passenger="Mr. VIJAY KUMAR YERRAM"
```

### If you want to test connection only:
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=M9EUPZ \
  --lastName=domops@uniglobesrisaitravel.com \
  --stopAfter=openSite
```

---

## Summary Table

| Goal | Command Format | Required Params |
|------|---|---|
| Single Passenger - Expand | `--passenger="NAME"` | pnr, lastName, passenger |
| Single Passenger - Form | `--mobile=X --email=Y` | pnr, lastName, mobile, email |
| Multiple Passengers | `--passenger2, --mobile2, --email2` | pnr, lastName, all passengers with mobile+email |
| Return Journey | `--isGoingJourney=false --isReturnJourney=true` | All base + journey params |
| Test Mode | `--stopAfter=findBooking` | pnr, lastName |

---

## Notes

- All commands run from: `C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation\`
- PNR is always 6 characters
- Mobile numbers: 10 digits (Indian format)
- Emails: Should match booking email
- Passenger names: Include title (Mr., Mrs., Ms., Dr.)
- Logs saved to: `logs/` directory with timestamp
- Boarding passes saved to: `data/boarding-passes/`
- S3 upload is automatic (if AWS credentials configured)

