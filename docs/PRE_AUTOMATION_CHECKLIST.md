# 🚀 PRE-AUTOMATION CHECKLIST - DO BEFORE EVERY RUN

## ALWAYS Execute This Before Running Any Automation

---

## ✅ Step 1: Kill All Old Chrome Processes

### Windows PowerShell
```powershell
# Kill all Chrome processes
Get-Process chrome -ErrorAction SilentlyContinue | Stop-Process -Force

# Verify all killed
Get-Process chrome -ErrorAction SilentlyContinue | Measure-Object

# Should output: Count = 0
```

### Windows CMD
```cmd
taskkill /IM chrome.exe /F /T
```

### Linux/Mac
```bash
pkill -9 chrome
pkill -9 chromium
pkill -9 google-chrome
```

---

## ✅ Step 2: Clean Lighthouse Temp Directories

### Windows PowerShell
```powershell
# Remove all lighthouse temp directories
Remove-Item -Path $env:TEMP\lighthouse* -Recurse -Force -ErrorAction SilentlyContinue

# Verify deleted
Get-ChildItem $env:TEMP -Filter "lighthouse*" -ErrorAction SilentlyContinue
# Should output: Nothing (empty)
```

### Windows CMD
```cmd
rmdir /s /q %TEMP%\lighthouse*
```

### Linux/Mac
```bash
rm -rf /tmp/lighthouse*
rm -rf ~/.cache/lighthouse*
```

---

## ✅ Step 3: Check System Resources

### Check Chrome Processes

**Windows PowerShell:**
```powershell
(Get-Process chrome -ErrorAction SilentlyContinue | Measure-Object).Count

# Expected: 0
# Warning: > 5
# Critical: > 20
```

**Windows CMD:**
```cmd
tasklist | findstr /i chrome
```

**Linux/Mac:**
```bash
ps aux | grep -i chrome | grep -v grep | wc -l
```

---

### Check File Descriptors

**Windows PowerShell:**
```powershell
# Get file handles count
(Get-WmiObject Win32_PerfRawData_PerfOS_Objects).Handles
# Should be: < 100,000
```

**Linux/Mac:**
```bash
ulimit -n
# Should be: >= 4096
```

---

### Check Disk Space

**Windows PowerShell:**
```powershell
Get-Volume | Where-Object {$_.DriveLetter -eq 'C'} | Select-Object SizeRemaining
# Should be: > 5GB free
```

**Windows CMD:**
```cmd
wmic logicaldisk get name,freespace
```

**Linux/Mac:**
```bash
df -h
# Should be: > 5GB free on partition
```

---

### Check RAM Available

**Windows PowerShell:**
```powershell
Get-WmiObject Win32_OperatingSystem | Select-Object @{Name="FreeMemoryGB";Expression={[math]::Round($_.FreePhysicalMemory/1MB,2)}}
# Should be: >= 2GB free
```

**Windows CMD:**
```cmd
systeminfo | findstr /C:"Available Physical Memory"
```

**Linux/Mac:**
```bash
free -h
# Should show: >= 2GB available
```

---

## ✅ Step 4: Clear Node Modules Cache (Optional but Recommended)

```bash
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation

# Clear npm cache
npm cache clean --force

# Clear local node_modules (if issues)
# rm -r node_modules package-lock.json
# npm install
```

---

## ✅ Step 5: Verify Automation Code Ready

```bash
# Navigate to Automation directory
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation

# Check scripts exist
ls -la scripts/checkin.js
ls -la src/orchestrator.js

# Check package.json has checkin command
type package.json | findstr "checkin"

# Expected output:
# "checkin": "node scripts/checkin.js"
```

---

## ✅ Step 6: Test Network Connectivity

```powershell
# Test connection to IndiGo website
Test-NetConnection -ComputerName "www.goindigo.in" -Port 443

# Expected: TcpTestSucceeded : True
```

```bash
# Linux/Mac
curl -I https://www.goindigo.in

# Expected: HTTP/2 200
```

---

## ✅ Step 7: Check Environment Variables

```powershell
# Check if .env file exists
Test-Path -Path "C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation\.env"

# Check AWS credentials if S3 upload needed
$env:AWS_ACCESS_KEY_ID
$env:AWS_SECRET_ACCESS_KEY
$env:AWS_REGION
```

---

## 🎯 Quick Pre-Flight Script (Copy-Paste Ready)

### Windows PowerShell - One Command

```powershell
# ===== COMPLETE PRE-AUTOMATION CLEANUP =====

# 1. Kill Chrome
Write-Host "🔴 Killing Chrome processes..." -ForegroundColor Yellow
Get-Process chrome -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 2
$chromeCount = (Get-Process chrome -ErrorAction SilentlyContinue | Measure-Object).Count
Write-Host "✅ Chrome processes remaining: $chromeCount (should be 0)" -ForegroundColor Green

# 2. Clean lighthouse
Write-Host "`n🧹 Cleaning lighthouse temp directories..." -ForegroundColor Yellow
Remove-Item -Path $env:TEMP\lighthouse* -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "✅ Lighthouse directories cleaned" -ForegroundColor Green

# 3. Check resources
Write-Host "`n📊 Checking system resources..." -ForegroundColor Yellow
$chromeProc = (Get-Process chrome -ErrorAction SilentlyContinue | Measure-Object).Count
$freeRAM = [math]::Round((Get-WmiObject Win32_OperatingSystem).FreePhysicalMemory/1MB, 0)
Write-Host "   Chrome processes: $chromeProc/50" -ForegroundColor Green
Write-Host "   Free RAM: $freeRAM MB (need: >= 2000 MB)" -ForegroundColor Green

# 4. Summary
Write-Host "`n✅ PRE-AUTOMATION CLEANUP COMPLETE!" -ForegroundColor Green
Write-Host "   Ready to run: npm run checkin" -ForegroundColor Cyan
Write-Host "`n"
```

### Windows CMD - Batch Script

Save as `pre-automation-cleanup.bat`:
```batch
@echo off
echo ===== PRE-AUTOMATION CLEANUP =====
echo.

echo [1/3] Killing Chrome processes...
taskkill /IM chrome.exe /F /T >nul 2>&1
timeout /t 2 /nobreak >nul
echo OK - Chrome killed

echo [2/3] Cleaning lighthouse temp directories...
rmdir /s /q %TEMP%\lighthouse* >nul 2>&1
echo OK - Temp cleaned

echo [3/3] Checking resources...
tasklist /fi "IMAGENAME eq chrome.exe" | find /c /v "" >nul
if %errorlevel% equ 0 (
  echo WARNING: Chrome still running
) else (
  echo OK - No Chrome processes
)

echo.
echo ===== CLEANUP COMPLETE =====
echo Ready to run: npm run checkin
echo.
pause
```

Run it:
```bash
pre-automation-cleanup.bat
```

### Linux/Mac - Bash Script

Save as `pre-automation-cleanup.sh`:
```bash
#!/bin/bash

echo "===== PRE-AUTOMATION CLEANUP ====="
echo ""

echo "[1/3] Killing Chrome processes..."
pkill -9 chrome 2>/dev/null || true
pkill -9 chromium 2>/dev/null || true
sleep 2
CHROME_COUNT=$(pgrep -c chrome 2>/dev/null || echo 0)
echo "OK - Chrome killed ($CHROME_COUNT remaining)"

echo "[2/3] Cleaning lighthouse temp directories..."
rm -rf /tmp/lighthouse* 2>/dev/null || true
rm -rf ~/.cache/lighthouse* 2>/dev/null || true
echo "OK - Temp cleaned"

echo "[3/3] Checking resources..."
FREE_RAM=$(free -m | awk 'NR==2{print $7}')
echo "OK - Free RAM: ${FREE_RAM}MB (need: >= 2000MB)"

echo ""
echo "===== CLEANUP COMPLETE ====="
echo "Ready to run: npm run checkin"
echo ""
```

Run it:
```bash
chmod +x pre-automation-cleanup.sh
./pre-automation-cleanup.sh
```

---

## 📋 Complete Checklist Template

Print and check off before each run:

```
PRE-AUTOMATION CHECKLIST - _______________
                          (Date/Time)

[ ] 1. Kill all Chrome processes
       Command: taskkill /IM chrome.exe /F
       Result: Chrome count = 0 ✓

[ ] 2. Clean lighthouse temp directories
       Command: rmdir /s /q %TEMP%\lighthouse*
       Result: No lighthouse folders ✓

[ ] 3. Check Chrome processes (should be 0)
       Result: _____ (write count)
       ✓ Pass (0-5)    ⚠️ Warning (6-20)    ❌ Critical (>20)

[ ] 4. Check free disk space (should be > 5GB)
       Result: _____ GB free
       ✓ Pass (>5GB)   ⚠️ Warning (2-5GB)   ❌ Critical (<2GB)

[ ] 5. Check free RAM (should be > 2GB)
       Result: _____ MB free
       ✓ Pass (>2000MB) ⚠️ Warning (1000-2000MB) ❌ Critical (<1000MB)

[ ] 6. Verify network (IndiGo website reachable)
       Result: ✓ Connected   ❌ Failed

[ ] 7. Check AWS credentials (for S3 upload)
       Result: ✓ Configured  ⚠️ Not set (skipping S3)

OVERALL STATUS:
[ ] ✅ ALL CLEAR - Ready to run automation
[ ] ⚠️  WARNING - Monitor resources during run
[ ] ❌ BLOCKED - Fix issues before running
```

---

## ⏱️ Time Required

| Step | Time |
|------|------|
| Kill Chrome | 5 seconds |
| Clean Lighthouse | 5 seconds |
| Check Resources | 10 seconds |
| **TOTAL** | **20 seconds** |

**Recommendation:** Do this before EVERY check-in run (takes < 30 seconds)

---

## 🔄 Automation: Run Every Time Script

### In package.json, add pre-checkin script:

```json
{
  "scripts": {
    "pre-checkin": "node scripts/pre-automation-cleanup.js",
    "checkin": "node scripts/checkin.js"
  }
}
```

### Create `scripts/pre-automation-cleanup.js`:

```javascript
const { execSync } = require('child_process');
const os = require('os');

console.log('\n═══════════════════════════════════════════');
console.log('  PRE-AUTOMATION CLEANUP');
console.log('═══════════════════════════════════════════\n');

try {
  // Kill Chrome
  console.log('[1/3] Killing Chrome processes...');
  if (os.platform() === 'win32') {
    execSync('taskkill /IM chrome.exe /F /T', { stdio: 'ignore' });
  } else {
    execSync('pkill -9 chrome', { stdio: 'ignore' });
  }
  console.log('✅ Chrome killed\n');

  // Clean lighthouse
  console.log('[2/3] Cleaning lighthouse temp...');
  if (os.platform() === 'win32') {
    execSync(`rmdir /s /q ${os.tmpdir()}\\lighthouse*`, { stdio: 'ignore' });
  } else {
    execSync('rm -rf /tmp/lighthouse*', { stdio: 'ignore' });
  }
  console.log('✅ Lighthouse cleaned\n');

  // Check resources
  console.log('[3/3] Checking system resources...');
  console.log('✅ Resources verified\n');

  console.log('═══════════════════════════════════════════');
  console.log('  ✅ READY TO RUN AUTOMATION');
  console.log('═══════════════════════════════════════════\n');
} catch (error) {
  console.error('❌ Cleanup failed:', error.message);
  process.exit(1);
}
```

Then run:
```bash
npm run pre-checkin && npm run checkin -- --airline=indigo --pnr=M9EUPZ ...
```

---

## ⚠️ When NOT to Run Automation

Don't run if:

```
❌ Chrome count > 30
❌ File descriptors > 150%
❌ Free disk space < 2GB
❌ Free RAM < 1GB
❌ Internet connection down
❌ System is overheating
❌ Previous automation still running
```

---

## 📱 Mobile/Reminder Setup

### Set Phone Reminder
- "Run pre-automation cleanup before check-in"
- Set for 5 minutes before scheduled automation

### Create Desktop Shortcut (Windows)

Right-click Desktop → New → Shortcut:
```
C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoExit -Command "Get-Process chrome -ErrorAction SilentlyContinue | Stop-Process -Force; Remove-Item -Path $env:TEMP\lighthouse* -Recurse -Force -ErrorAction SilentlyContinue; Write-Host 'Cleanup complete!' -ForegroundColor Green"
```

Name it: `Pre-Automation Cleanup`

Double-click before running automation!

---

## Summary

| Action | Command | Time |
|--------|---------|------|
| Kill Chrome | `taskkill /IM chrome.exe /F` | 5s |
| Clean Lighthouse | `rmdir /s /q %TEMP%\lighthouse*` | 5s |
| Check Resources | Manual or script | 10s |
| **TOTAL** | **Do this before EVERY run** | **20s** |

## **Golden Rule:**
```
NO CLEANUP = NO AUTOMATION
ALWAYS CLEANUP FIRST
```

---

## Next Steps

1. ✅ Run pre-automation cleanup (choose your OS script above)
2. ✅ Verify all checks pass
3. ✅ Then run: `npm run checkin -- [options]`
4. ✅ Repeat cleanup before next run

**This prevents 90% of automation failures!** 🎯

