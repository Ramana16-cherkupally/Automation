# FINAL_EMAIL_RESPONSES.md

## Success Email

**Subject**: ✅ Boarding Pass Downloaded: R56EFY (MR OMPRAKASH AELUGANI)

```
✅ Boarding Pass Successfully Downloaded

Passenger: MR OMPRAKASH AELUGANI
PNR: R56EFY
Customer Email: sunil@klnminerals.com
Airline: INDIGO
Downloaded: 2026-05-29T06:35:15.000Z
Run ID: 2026-05-29_06-33-38_indigo_R56EFY

Download Link

[View Boarding Pass on S3]
https://uniglobe-audit.s3.ap-south-2.amazonaws.com/boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf
```

---

## Failure Email

**Subject**: ❌ ALERT: Boarding Pass Automation Failed - R56EFY (web_checkin_closed)

```
❌ ALERT: Boarding Pass Automation Failed

Passenger: MR OMPRAKASH AELUGANI
PNR: R56EFY
Customer Email: sunil@klnminerals.com
Airline: INDIGO
Failed At: 2026-05-29T06:35:22.000Z
Run ID: 2026-05-29_06-33-38_indigo_R56EFY
Last URL: https://www.goindigo.in/checkin/view.html

Error Details

Type: AlreadyCheckedInError
Tag: web-checkin-closed
Message: Web check-in is closed — journey expired or closed for this booking

Recommended Actions

1. Check logs: logs/2026-05-29_06-33-38_indigo_R56EFY/run.log
2. Review error tag for Zoho tagging
3. Determine if retry is needed
4. Contact customer if manual intervention required
```

