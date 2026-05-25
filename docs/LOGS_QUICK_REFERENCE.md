# Logs Quick Reference

## 📂 Log Locations

```
Global S3 Logs:
  └─ logs/s3-uploads/
     ├─ s3-uploads.log (all uploads - human-readable)
     └─ s3-uploads.json (all uploads - raw JSON)

Per-Run Logs (each booking):
  └─ logs/YYYY-MM-DD_HH-MM-SS_airline_PNR/
     ├─ run.log (airline automation - human-readable)
     ├─ run.json (airline data - raw JSON)
     ├─ s3-upload.log (S3 operations - human-readable) ← NEW!
     └─ s3-upload.json (S3 data - raw JSON) ← NEW!
```

---

## 🔍 Quick Commands

### View Latest Global S3 Log

```powershell
# Last 30 lines
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Tail 30

# Follow log in real-time
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Wait
```

### Find Latest Booking Run

```powershell
# Show all runs (newest first)
ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object Name, LastWriteTime

# Get path of latest run
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName
  
echo $latestRun
```

### View Latest Booking's S3 Upload Log

```powershell
# Get latest run ID
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName

# View S3 log for that run
Get-Content "$latestRun\s3-upload.log"
```

### View Latest Booking's Airline Log

```powershell
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName

Get-Content "$latestRun\run.log"
```

### Search for Specific PNR in S3 Logs

```powershell
# Find all S3 uploads for PNR R51ZFY
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "R51ZFY"

# Count how many times this PNR was uploaded
(Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "R51ZFY").Count
```

### Find S3 Errors

```powershell
# Search global S3 log for failures
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "✗|error|failed|ERROR" -i

# Show lines around error (-Context shows 3 lines before/after)
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "ERROR" -Context 3
```

### View Raw S3 JSON Data

```powershell
# Show last S3 upload as JSON
$lastLine = (Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | 
  Select-Object -Last 1)
  
$lastLine | ConvertFrom-Json | Format-Table

# Pretty-print all S3 uploads
Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | 
  ForEach-Object { $_ | ConvertFrom-Json } | 
  Format-Table msg, pnr, airline, bucket -AutoSize
```

### Compare Airline Log vs S3 Log

```powershell
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName

Write-Host "=== AIRLINE LOG ===" -ForegroundColor Cyan
Get-Content "$latestRun\run.log" -Tail 10

Write-Host "`n=== S3 LOG ===" -ForegroundColor Green
Get-Content "$latestRun\s3-upload.log" -Tail 10
```

---

## 📊 Analytics

### Count Total S3 Uploads

```powershell
# Count successful uploads
(Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "✓.*uploaded successfully").Count

# Count failed uploads
(Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "✗|error|failed" -i).Count
```

### List All Airlines Uploaded

```powershell
# Extract unique airlines from global S3 log
Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | 
  ForEach-Object { ($_ | ConvertFrom-Json).airline } | 
  Sort-Object -Unique
```

### List All PNRs Uploaded

```powershell
# Extract all unique PNRs (from JSON for accuracy)
Get-Content "Automation\logs\s3-uploads\s3-uploads.json" | 
  ForEach-Object { ($_ | ConvertFrom-Json).pnr } | 
  Sort-Object -Unique
```

### Calculate Upload Times

```powershell
# Show upload duration for each booking
$runDir = "Automation\logs"
$runs = ls $runDir -Directory | Sort-Object -Property LastWriteTime -Descending

foreach ($run in $runs | Select-Object -First 5) {
  $s3Log = Get-Content "$($run.FullName)\s3-upload.log" -ErrorAction SilentlyContinue
  if ($s3Log) {
    $startTime = $s3Log[0] -match '\[([^\]]+)\]' | ForEach-Object { $matches[1] }
    $endTime = $s3Log[-1] -match '\[([^\]]+)\]' | ForEach-Object { $matches[1] }
    Write-Host "$($run.Name): $startTime → $endTime"
  }
}
```

---

## 📈 Monitoring During Bookings

### Real-Time Monitoring (Both Logs)

```powershell
# In Terminal 1: Monitor airline automation
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Wait

# In Terminal 2: Monitor S3 uploads (in separate window)
# Get latest run, then:
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName
Get-Content "$latestRun\s3-upload.log" -Wait
```

### Watch for New Uploads

```powershell
# Check every 5 seconds for new S3 uploads
while ($true) {
  $count = (Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
    Select-String "✓.*uploaded successfully").Count
  Clear-Host
  Write-Host "Total S3 Uploads: $count" -ForegroundColor Green
  Write-Host "Last checked: $(Get-Date)" -ForegroundColor Gray
  Start-Sleep -Seconds 5
}
```

---

## 🚨 Troubleshooting

### No S3 Log File Exists

```powershell
# Check if s3-uploads directory exists
ls "Automation\logs\s3-uploads\" -ErrorAction SilentlyContinue

# If missing, check latest booking for s3-upload.log
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName
  
ls "$latestRun\" | Select-Object Name

# Expected: run.log, run.json, s3-upload.log, s3-upload.json
```

### Check if S3 is Enabled

```powershell
# Look for "AWS credentials not configured" message
Get-Content "Automation\logs\s3-uploads\s3-uploads.log" | 
  Select-String "credentials|disabled|not configured" -i
```

### Verify AWS Setup

```powershell
# Check .env file for AWS config
Get-Content "Automation\.env" | Select-String "AWS_"

# Check if credentials are loaded
node -e "
require('dotenv').config({ path: 'Automation/.env' });
console.log('AWS_REGION:', process.env.AWS_REGION);
console.log('AWS_ACCESS_KEY_ID:', process.env.AWS_ACCESS_KEY_ID?.slice(0, 10) + '...');
console.log('AWS_S3_BUCKET:', process.env.AWS_S3_BUCKET);
"
```

---

## 📝 Example Workflow

### Run a Booking and Monitor Both Logs

```powershell
# Step 1: Start real-time monitoring in background
Start-Job -ScriptBlock {
  Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Wait | 
    ForEach-Object { Write-Host "[S3]  $_" -ForegroundColor Green }
}

# Step 2: Run booking
npm run checkin -- `
  --airline=indigo `
  --pnr=R51ZFY `
  --lastName=Rathod `
  --mobile=9876543210 `
  --email=test@example.com

# Step 3: View latest run's S3 log
$latestRun = (ls "Automation\logs\" | Sort-Object -Property LastWriteTime -Descending | 
  Select-Object -First 1).FullName
  
echo "=== S3 UPLOAD LOG for $latestRun ==="
Get-Content "$latestRun\s3-upload.log"

# Step 4: Verify file in S3
# AWS Console → S3 → boarding-passes bucket → boarding-passes/indigo/R51ZFY/
```

---

## 🎯 Common Scenarios

### Scenario 1: "S3 Upload Failed"

1. Check per-run S3 log: `$latestRun\s3-upload.log`
2. Look for error message (last few lines)
3. Common causes:
   - Invalid AWS credentials
   - S3 bucket doesn't exist
   - Bucket name mismatch in `.env`
   - AWS IAM permissions insufficient

### Scenario 2: "S3 Upload Success But File Not Visible"

1. Check AWS S3 console
2. Path should be: `s3://boarding-passes/indigo/PNR/YYYY-MM-DD/filename.pdf`
3. Verify bucket name in `.env` matches console

### Scenario 3: "Separate S3 Log Not Created"

1. S3 logger is only created if AWS credentials are present
2. Check `.env` for `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`
3. If credentials are there but log not created:
   - Delete `logs/s3-uploads` directory
   - Run booking again (directory will be recreated)

---

## 📌 Log File Sizes

```powershell
# Check log file sizes
ls "Automation\logs\s3-uploads\*.log" | 
  Select-Object Name, @{Name="Size(MB)"; Expression={[math]::Round($_.Length/1MB, 2)}}

# Archive old logs (older than 30 days)
$archiveDir = "Automation\logs\s3-uploads\archive"
mkdir $archiveDir -Force

Get-ChildItem "Automation\logs\s3-uploads\*.log" | 
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | 
  Move-Item -Destination $archiveDir
```

---

## Summary

| Task | Command |
|------|---------|
| View latest S3 log | `Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Tail 30` |
| Find PNR in S3 | `Get-Content "Automation\logs\s3-uploads\s3-uploads.log" \| Select-String "PNR"` |
| Count S3 uploads | `(Get-Content "Automation\logs\s3-uploads\s3-uploads.log" \| Select-String "✓.*uploaded").Count` |
| View latest booking's S3 log | See "View Latest Booking's S3 Upload Log" above |
| Real-time monitor | `Get-Content "Automation\logs\s3-uploads\s3-uploads.log" -Wait` |

**All logs are now separated and easy to query!** 🎉
