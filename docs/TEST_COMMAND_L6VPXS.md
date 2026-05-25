# Test Command - 4 Passengers (L6VPXS)

## Test Data Added to users.json

✅ **Booking**: L6VPXS  
✅ **Email**: admin@samarth-infraengg.com  
✅ **Passengers**: 4

```
1. Mr. Kiran Kumar Kalva     | Mobile: 9949990436
2. Mr. Govinda Nageswararao S | Mobile: 7981354859
3. Mr. Chaitanya Chowdari M   | Mobile: 7799598444
4. Mr. Sandeep G              | Mobile: 9666606393
```

---

## Run Test Command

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

## What to Expect

### **Stage 1: checkIn (PREFERENCE 2)**
```
✓ [1/4] openSite - Browser launched
✓ [2/4] findBooking - Form submitted with PNR L6VPXS
✓ [3/4] checkIn - All 4 passengers checked in via _handleCheckInFlow
        ├─ P1: Fill mobile/email → print.html (P1 pass generated)
        ├─ P2: Fill mobile/email → print.html (P2 pass generated)
        ├─ P3: Fill mobile/email → print.html (P3 pass generated)
        └─ P4: Fill mobile/email → print.html (P4 pass generated)
```

### **Stage 2: multiPassengerDownloadLoop (PREFERENCE 1)**
```
✓ [4/4] downloadBoardingPass - Multi-passenger loop starts
        
        [BRIDGE LOGIC]
        ├─ DON'T download from current print.html
        ├─ Reset page state
        └─ Navigate back to form

        [DOWNLOAD PHASE]
        ├─ P1: Click View Boarding Pass → Download ✓
        │      └─ Zoho tagged: 'boarding-pass-downloaded'
        │      └─ DB updated: status='downloaded'
        │
        ├─ P2: Reset → Navigate back → Click View BP → Download ✓
        │      └─ Zoho tagged: 'boarding-pass-downloaded'
        │      └─ DB updated: status='downloaded'
        │
        ├─ P3: Reset → Navigate back → Click View BP → Download ✓
        │      └─ Zoho tagged: 'boarding-pass-downloaded'
        │      └─ DB updated: status='downloaded'
        │
        └─ P4: Reset → Navigate back → Click View BP → Download ✓
               └─ Zoho tagged: 'boarding-pass-downloaded'
               └─ DB updated: status='downloaded'
```

### **Final Result**
```
✓ CHECK-IN COMPLETED SUCCESSFULLY
  ├─ Successful: 4/4 passengers
  ├─ Failed: 0
  ├─ Partial Success: false
  ├─ Downloads: 4 PDFs to Automation/data/boarding-passes/
  └─ S3 uploads: 4 files to uniglobe-audit bucket
```

---

## Expected Log Output

```
[INFO] ═══════════════════════════════════════════════════════════
[INFO] # CHECK-IN WORKFLOW STARTED
[INFO] # RunID: 2026-05-21_XX-XX-XX_indigo_L6VPXS
[INFO] # Airline: indigo | PNR: L6VPXS | Name: admin@samarth-infraengg.com
[INFO] ═══════════════════════════════════════════════════════════

[INFO] [1/4] ✓ DONE: openSite

[INFO] [2/4] ✓ DONE: findBooking
[INFO] findBooking: form submitted. Page should now show booking details.

[INFO] [3/4] ▶ START: checkIn [Passenger 1/4]
[INFO] _handleCheckInFlow: starting check-in button flow (attempt 1/3)
[INFO] [Step 13] "Agree and Continue" clicked successfully — BOARDING PASS READY FOR DOWNLOAD
[INFO] [3/4] ✓ DONE: checkIn [Passenger 4/4]

[INFO] [4/4] ▶ START: downloadBoardingPass (multi-passenger mode)
[INFO] ═══════════════════════════════════════════════════════════
[INFO] multiPassengerDownloadLoop: Starting multi-passenger download
[INFO] ═══════════════════════════════════════════════════════════

[INFO] [P1] ✓ Downloaded successfully
[INFO] [P1] Zoho tagged: boarding-pass-downloaded
[INFO] [P1] DB updated: status=downloaded

[INFO] [P2+] BRIDGE: Resetting after PREFERENCE 2, navigating back to form
[INFO] [P2+] ✓ Back on form, ready to download remaining passengers

[INFO] [P2] ✓ Downloaded successfully
[INFO] [P2] Zoho tagged: boarding-pass-downloaded
[INFO] [P2] DB updated: status=downloaded

[INFO] [P3] ✓ Downloaded successfully
[INFO] [P3] Zoho tagged: boarding-pass-downloaded
[INFO] [P3] DB updated: status=downloaded

[INFO] [P4] ✓ Downloaded successfully
[INFO] [P4] Zoho tagged: boarding-pass-downloaded
[INFO] [P4] DB updated: status=downloaded

[INFO] ═══════════════════════════════════════════════════════════
[INFO] 🏁 Multi-passenger download loop completed
[INFO] totalProcessed: 4
[INFO] successful: 4
[INFO] failed: 0
[INFO] partialSuccess: false
[INFO] ═══════════════════════════════════════════════════════════

[INFO] ✓ CHECK-IN COMPLETED SUCCESSFULLY
[INFO] boarding pass download completed
```

---

## File Outputs

### Boarding Passes (PDF)
```
Automation/data/boarding-passes/
├── L6VPXS_admin@samarth-infraengg.com_MrKiranKumarKalva.pdf
├── L6VPXS_admin@samarth-infraengg.com_MrGovindaNageswararaoS.pdf
├── L6VPXS_admin@samarth-infraengg.com_MrChaitanyaChowdariM.pdf
└── L6VPXS_admin@samarth-infraengg.com_MrSandeepG.pdf
```

### S3 Upload
```
s3://uniglobe-audit/boarding-passes/IndiGo/L6VPXS/
├── Mr. Kiran Kumar Kalva.pdf
├── Mr. Govinda Nageswararao S.pdf
├── Mr. Chaitanya Chowdari M.pdf
└── Mr. Sandeep G.pdf
```

### Logs
```
Automation/logs/2026-05-21_XX-XX-XX_indigo_L6VPXS/
├── run.log (complete execution log)
└── s3-upload.log (S3 upload results)
```

---

## Verification Checklist

After running the test, verify:

✅ All 4 PDFs downloaded to boarding-passes folder
✅ All 4 files uploaded to S3 (check logs for URLs)
✅ Zoho Desk tickets tagged with 'boarding-pass-downloaded' for each passenger
✅ Database records updated to 'downloaded' status
✅ Log shows BRIDGE logic: "Reset after PREFERENCE 2, navigating back"
✅ Log shows all 4 passengers downloaded equally
✅ No errors or exceptions in final log

---

## Ready to Test! 🚀

Run the command above and verify all 4 passengers are processed successfully!
