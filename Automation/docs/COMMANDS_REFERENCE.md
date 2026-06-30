# Command Reference Guide

Complete list of all commands for IndiGo Boarding Pass Automation

---

## 1. SINGLE BOOKING CHECK-IN (checkin.js)

### Basic Single Check-in
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe
```

### With Seat Preference
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --seatPreference=W
```

### Going Journey Only
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=true --isReturnJourney=false
```

### Return Journey Only
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=false --isReturnJourney=true
```

### Both Journeys (Round Trip)
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=true --isReturnJourney=true
```

### Stop After Finding Booking (No Check-in)
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --stopAfter=findBooking
```

### Stop After Check-in (No Download)
```bash
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe --stopAfter=checkIn
```

### All Parameters
```bash
node scripts/checkin.js \
  --airline=indigo \
  --pnr=ABC123 \
  --lastName=Doe \
  --seatPreference=W \
  --isGoingJourney=true \
  --isReturnJourney=false \
  --stopAfter=downloadBoardingPass
```

---

## 2. BATCH CHECK-IN (checkin-all.js)

### Setup: Create users.json
```bash
cp src/config/users.example.json src/config/users.json
```

### Default Batch (30 second delay)
```bash
node scripts/checkin-all.js
```

### Fast Batch (5 second delay) - TEST ONLY
```bash
node scripts/checkin-all.js --delay=5000
```

### Balanced Batch (10 second delay)
```bash
node scripts/checkin-all.js --delay=10000
```

### Custom Input File
```bash
node scripts/checkin-all.js --input=path/to/custom-users.json
```

### Custom Delay + Custom File
```bash
node scripts/checkin-all.js --delay=15000 --input=src/config/users.json
```

### Safe Production Batch (60 second delay)
```bash
node scripts/checkin-all.js --delay=60000
```

---

## 3. GIT OPERATIONS

### Check Git Status
```bash
git status
```

### View Recent Commits
```bash
git log --oneline -5
```

### View All Changes
```bash
git diff
```

### View Changes in Specific File
```bash
git diff src/airlines/indigo/index.js
```

### Add All Changes
```bash
git add -A
```

### Add Specific File
```bash
git add src/airlines/indigo/index.js
```

### Create Commit
```bash
git commit -m "your commit message here"
```

### View Commit Details
```bash
git show HEAD
```

### Push to Remote
```bash
git push origin automation
```

### Create New Branch
```bash
git checkout -b feature/your-feature-name
```

### Switch Branch
```bash
git checkout automation
```

---

## 4. FILE & PROJECT SETUP

### Navigate to Project
```bash
cd c:\BoardingPassAutomation\uniglobe-srisaitravels\Automation
```

### Install Dependencies
```bash
npm install
```

### Check Node/NPM Version
```bash
node --version
npm --version
```

### Create Output Directories
```bash
mkdir -p data/boarding-passes data/batch-summaries logs
```

### View Directory Structure
```bash
tree -L 2
```

---

## 5. TESTING & VERIFICATION

### Check JavaScript Syntax
```bash
node -c src/airlines/indigo/index.js
```

### Check checkin-all.js Syntax
```bash
node -c scripts/checkin-all.js
```

### Run All Tests (if available)
```bash
npm test
```

### Lint Code
```bash
npm run lint
```

---

## 6. LOGS & DEBUGGING

### View Single Run Log
```bash
cat logs/2026-04-29_13-55-49_indigo_I5B1JV/run.log
```

### View Last 50 Lines of Log
```bash
tail -50 logs/2026-04-29_13-55-49_indigo_I5B1JV/run.log
```

### View All Log Files
```bash
ls -la logs/
```

### View Batch Summaries
```bash
ls -la data/batch-summaries/
```

### Read CSV Summary
```bash
cat data/batch-summaries/batch-summary-2026-04-29T135549.csv
```

### Read JSON Summary
```bash
cat data/batch-summaries/batch-summary-2026-04-29T135549.json
```

---

## 7. ENVIRONMENT SETUP

### Set Environment Variables (.env)
```bash
# Create .env file
echo "ENVIRONMENT=development" > .env
echo "HEADLESS=false" >> .env
```

### Load Environment Variables
```bash
source .env    # Unix/Mac
set /p < .env  # Windows
```

---

## 8. EXAMPLE WORKFLOWS

### Workflow 1: Single Test Run
```bash
cd c:\BoardingPassAutomation\uniglobe-srisaitravels\Automation
node scripts/checkin.js --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai --seatPreference=W
```

### Workflow 2: Batch Run (4 Bookings)
```bash
cd c:\BoardingPassAutomation\uniglobe-srisaitravels\Automation

# Ensure users.json exists
cp src/config/users.example.json src/config/users.json

# Edit users.json with your bookings
# nano src/config/users.json

# Run batch
node scripts/checkin-all.js --delay=30000

# Check results
ls -la data/batch-summaries/
cat data/batch-summaries/batch-summary-*.csv
```

### Workflow 3: Development & Testing
```bash
# Start fresh
git status
git checkout -- .

# Make changes to code
# nano src/airlines/indigo/index.js

# Test syntax
node -c src/airlines/indigo/index.js

# Test single booking
node scripts/checkin.js --airline=indigo --pnr=TEST123 --lastName=Test

# Commit changes
git add src/airlines/indigo/index.js
git commit -m "fix: your changes here"
git push origin automation
```

### Workflow 4: Debugging Failed Booking
```bash
# Run batch to see failures
node scripts/checkin-all.js --delay=10000

# Find which booking failed
cat data/batch-summaries/batch-summary-*.csv

# View logs for that specific booking
cat logs/2026-04-29_HH-MM-SS_indigo_PNRCODE/run.log

# View failure screenshot
# Open logs/2026-04-29_HH-MM-SS_indigo_PNRCODE/failure.png
```

---

## 9. QUICK REFERENCE TABLE

| Task | Command |
|------|---------|
| Single check-in | `node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe` |
| Batch check-in | `node scripts/checkin-all.js` |
| Git status | `git status` |
| Git commit | `git commit -m "message"` |
| Check syntax | `node -c src/airlines/indigo/index.js` |
| View logs | `cat logs/*/run.log` |
| View summaries | `ls -la data/batch-summaries/` |
| Push to remote | `git push origin automation` |

---

## 10. COMMON PARAMETERS

### For checkin.js
- `--airline` : Airline name (e.g., indigo)
- `--pnr` : Booking reference (e.g., ABC123)
- `--lastName` : Last name or email on booking
- `--seatPreference` : W=Window, A=Aisle, M=Middle
- `--isGoingJourney` : true/false for outbound
- `--isReturnJourney` : true/false for return
- `--stopAfter` : findBooking, checkIn, or downloadBoardingPass

### For checkin-all.js
- `--delay` : Milliseconds between bookings (default 30000)
- `--input` : Path to users.json (default src/config/users.json)

---

## 11. OUTPUT LOCATIONS

| Output | Location |
|--------|----------|
| Boarding Pass PDFs | `data/boarding-passes/*.pdf` |
| Batch Summaries (CSV) | `data/batch-summaries/*.csv` |
| Batch Summaries (JSON) | `data/batch-summaries/*.json` |
| Run Logs | `logs/YYYY-MM-DD_HH-MM-SS_airline_PNR/run.log` |
| Failure Screenshots | `logs/YYYY-MM-DD_HH-MM-SS_airline_PNR/failure.png` |

---

**Last Updated:** April 29, 2026
