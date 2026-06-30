# S3 Upload Logging Guide

## Overview

S3 upload operations are now logged to **separate, dedicated log files** to keep S3 operations cleanly separated from airline automation logs.

---

## Log File Structure

### Global S3 Upload Log (All Uploads)

Located at: `logs/s3-uploads/`

| File | Purpose | Format |
|------|---------|--------|
| `s3-uploads.log` | Human-readable S3 upload log | Plain text with timestamps |
| `s3-uploads.json` | Raw S3 upload data (full details) | JSON lines format |

**Example path:** `c:\BoardingPassAutomation\uniglobe-srisaitravels\Automation\logs\s3-uploads\s3-uploads.log`

---

### Per-Run S3 Upload Log (Individual Bookings)

Located at: `logs/RUN_ID/` (same as airline logs)

| File | Purpose | Format |
|------|---------|--------|
| `s3-upload.log` | S3 upload log for this specific booking | Plain text with timestamps |
| `s3-upload.json` | Raw S3 upload data for this booking | JSON lines format |
| `run.log` | Airline automation log (separate) | Plain text |
| `run.json` | Airline automation data (separate) | JSON lines |

**Example path:** 
```
logs/2026-05-14_14-30-45_indigo_R51ZFY/
  ├── run.log          ← Airline automation (openSite, findBooking, checkIn, downloadBoardingPass)
  ├── run.json
  ├── s3-upload.log    ← S3 OPERATIONS ONLY (this file!)
  ├── s3-upload.json
  └── failure.png      (if error)
```

---

## Log Content Examples

### Global S3 Upload Log Entry

```
[2026-05-14 14:35:22] [INFO] s3-uploader: initialized
  region: ap-south-1
  bucket: boarding-passes
  enabled: true

[2026-05-14 14:35:45] [INFO] s3-uploader: uploading boarding pass to S3
  bucket: boarding-passes
  s3Key: boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod_MR_Gajawada_Sridhar.pdf
  fileSize: 245632
  airline: indigo
  pnr: R51ZFY
  passenger: MR Gajawada Sridhar

[2026-05-14 14:35:47] [INFO] ✓ s3-uploader: boarding pass uploaded successfully
  s3Url: s3://boarding-passes/boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod_MR_Gajawada_Sridhar.pdf
  httpsUrl: https://boarding-passes.s3.ap-south-1.amazonaws.com/boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod_MR_Gajawada_Sridhar.pdf
  etag: "a1b2c3d4e5f6g7h8i9j0"
```

### Per-Run S3 Upload Log Entry

Same format, but specific to that booking's run.

---

## How to View Logs

### View Global S3 Upload Log (All Uploads)

```powershell
# PowerShell
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Tail 50

# Or tail in real-time
tail -f "Automation\logs\s3-uploads\s3-uploads.log"
```

### View Per-Run S3 Upload Log

```powershell
# Find the latest run
ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | Select-Object -First 1

# View its S3 upload log
Get-Content "Automation\logs\<RUN_ID>\s3-upload.log"
```

### View Raw JSON Data

```powershell
# Global S3 data
Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | ConvertFrom-Json

# Per-run S3 data
Get-Content "Automation\logs\<RUN_ID>\s3-upload.json" | ConvertFrom-Json
```

---

## Separating Concerns

### Before (Mixed Logs)

```
run.log
  [14:30:45] openSite: navigating to goindigo.in
  [14:31:02] findBooking: found booking R51ZFY
  [14:32:15] checkIn: checking in passenger
  [14:33:22] downloadBoardingPass: file saved
  [14:33:45] s3-uploader: uploading to S3    ← Mixed in with airline logs
  [14:33:47] s3-uploader: upload successful  ← Hard to find S3 issues
```

### After (Separated Logs)

```
run.log                           s3-upload.log
  [14:30:45] openSite: ...          [14:33:22] initialized
  [14:31:02] findBooking: ...       [14:33:45] uploading...
  [14:32:15] checkIn: ...           [14:33:47] ✓ success
  [14:33:22] downloadBoardingPass:  
  ✓ saved                           ← Clean separation!
```

---

## Monitoring S3 Operations

### Quick Status Check

```powershell
# Count successful uploads
(Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "✓.*uploaded successfully").Count

# Check for errors
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "✗|error|ERROR|failed" -i
```

### Find Upload for Specific Booking

```powershell
# Search by PNR
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "R51ZFY"

# Search by date
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "2026-05-14"
```

### Export S3 Upload Report

```powershell
# Extract all successful S3 uploads
$uploads = Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | 
  ConvertFrom-Json | 
  Where-Object { $_.msg -like "*uploaded successfully*" }

$uploads | ConvertTo-Csv | Out-File "s3-uploads-report.csv"
```

---

## Log Directory Structure

```
Automation/
├── logs/
│   ├── s3-uploads/                    ← GLOBAL S3 LOGS
│   │   ├── s3-uploads.log             (all uploads - human readable)
│   │   └── s3-uploads.json            (all uploads - raw JSON)
│   │
│   └── 2026-05-14_14-30-45_indigo_R51ZFY/  ← PER-RUN LOGS
│       ├── run.log                    (airline automation)
│       ├── run.json                   (airline data)
│       ├── s3-upload.log              ← S3 OPERATIONS (this booking)
│       ├── s3-upload.json             ← S3 DATA (this booking)
│       └── failure.png                (if error occurs)
│
└── data/
    └── boarding-passes/               ← DOWNLOADED PDFs
        ├── R51ZFY_Rathod_PassengerName.pdf
        └── ...
```

---

## Troubleshooting

### Issue: S3 upload logs not appearing

**Check 1:** Verify AWS credentials in `.env`
```powershell
$env:AWS_ACCESS_KEY_ID
$env:AWS_SECRET_ACCESS_KEY
```

**Check 2:** Verify S3 logger directory exists
```powershell
ls "Automation\logs\s3-uploads\"
```

**Check 3:** Check global S3 log for errors
```powershell
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Tail 20
```

### Issue: "S3Uploader disabled" message

**Cause:** AWS credentials not configured  
**Solution:** Update `.env` with valid AWS credentials
```bash
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=xxx...
```

### Issue: Upload succeeded but file not in S3

**Check:** Look at per-run S3 upload log
```powershell
Get-Content "Automation\logs\<RUN_ID>\s3-upload.log"
```

**Verify:** S3 bucket name matches in `.env`
```bash
AWS_S3_BUCKET=boarding-passes
```

---

## Log Rotation (Optional)

To prevent logs from growing indefinitely, you can add log rotation:

```powershell
# PowerShell script to archive old S3 logs
$logDir = "Automation\logs\s3-uploads"
$archiveDir = "$logDir\archive"
mkdir $archiveDir -Force

# Archive logs older than 30 days
Get-ChildItem $logDir -File | 
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | 
  Move-Item -Destination $archiveDir
```

---

## Summary

| Aspect | Details |
|--------|---------|
| **S3 Upload Log** | `logs/s3-uploads/s3-uploads.log` |
| **Per-Run S3 Log** | `logs/RUN_ID/s3-upload.log` |
| **Format** | Pino logger (human-readable + JSON) |
| **Separation** | S3 logs separate from airline automation logs |
| **Monitoring** | Query JSON for programmatic access |
| **Fallback** | If S3 fails, local file is still available |

**All S3 operations are now cleanly logged and separated from airline automation!** 🎉
