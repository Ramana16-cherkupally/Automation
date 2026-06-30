# Remaining Script Files - Complete Guide

## Overview of All Scripts

```
Automation/scripts/
├── checkin.js                      # ✅ Already covered
├── checkin-from-users.js           # ✅ Already covered
├── checkin-all.js                  # ← NEW
├── pre-automation-cleanup.js       # ← NEW
└── test-airline.js                 # ← NEW

Automation/src/
└── sqs-consumer-service.js         # ← NEW (for npm run start)
```

---

## 1. `pre-automation-cleanup.js` - System Cleanup (MANDATORY)

### Purpose
Runs **BEFORE every check-in** automation to clean up system resources and prevent crashes.

### Command
```bash
npm run cleanup
# or standalone:
node scripts/pre-automation-cleanup.js
```

### What It Does (4 Steps)

#### Step 1: Kill All Chrome Processes
```bash
# Windows
taskkill /IM chrome.exe /F /T

# Linux/Mac
pkill -9 chrome
pkill -9 chromium
pkill -9 google-chrome
```

**Why?** Chrome processes accumulate and cause:
- Port conflicts (Puppeteer can't find free ports)
- Memory leaks
- Hung processes blocking automation
- File handle exhaustion

**Limits**:
- Max 50 Chrome processes allowed
- If more than 50 → **EXITS WITH ERROR**

#### Step 2: Clean Lighthouse Temp Directories
```bash
rm -rf /tmp/lighthouse*
rm -rf ~/.cache/lighthouse*
```

**Why?** Lighthouse (used for performance testing) leaves behind:
- Temporary files (GBs of data)
- Permission issues (EPERM errors)
- File descriptor leaks

#### Step 3: Check System Resources
```
Free RAM: ${freeRAM} MB (need: >= 2000 MB)
```

**Checks**:
- **Minimum RAM**: 2GB free required
- **Minimum Disk**: 5GB free
- If insufficient → **WARNING** (continues but logs warning)

#### Step 4: Verify Automation Directories
Creates required directories if missing:
```
data/boarding-passes/       (stores downloaded PDFs)
data/batch-summaries/       (stores batch summaries)
logs/                       (stores run logs)
```

### Example Output
```
════════════════════════════════════════════
  🧹 PRE-AUTOMATION CLEANUP - MANDATORY
════════════════════════════════════════════

[1/4] 🔴 Killing all Chrome processes...
   ✅ Chrome processes: 0 (limit: 50)

[2/4] 🧹 Cleaning lighthouse temp directories...
   ✅ Lighthouse temp cleaned

[3/4] 📊 Checking system resources...
   Free RAM: 8192 MB (need: >= 2000 MB)

[4/4] ✅ Verifying automation directories...
   ✅ All directories ready

════════════════════════════════════════════
  ✅ PRE-AUTOMATION CLEANUP COMPLETE
════════════════════════════════════════════
  Ready to run: npm run checkin
```

### When It Runs Automatically
Every npm script runs this first:
```json
{
  "checkin": "npm run cleanup && node scripts/checkin.js",
  "checkin-from-users": "npm run cleanup && node scripts/checkin-from-users.js",
  "checkin-all": "npm run cleanup && node scripts/checkin-all.js",
  "batch": "npm run cleanup && node scripts/checkin-all.js --delay=30000"
}
```

### Manual Cleanup
```bash
# Run cleanup standalone before manual automation
npm run cleanup

# Then run your test
node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=DOE
```

---

## 2. `checkin-all.js` - Batch Processing from CSV

### Purpose
Process **multiple bookings** sequentially from a CSV file with configurable delays.

### Command
```bash
npm run batch                # 30 second delay (default, safe)
npm run batch:fast           # 5 second delay (fast, risky)
npm run batch:safe           # 60 second delay (slowest, safest)
npm run batch:balanced       # 10 second delay (good balance)
```

### Input: `users.csv`

**Location**: `Automation/src/config/users.csv`

**Format**:
```csv
airline,pnr,lastName,passenger,mobile,email,passenger2,mobile2,email2
indigo,ABC123,PARIKH,Mr. John Doe,9999999999,john@example.com,Ms. Jane Doe,9999999998,jane@example.com
indigo,XYZ789,SHARMA,Mr. Ram Kumar,8888888888,ram@example.com,,
spicejet,DEF456,VERMA,Mrs. Priya Verma,7777777777,priya@example.com,,
```

### How It Works

```
Parse CSV file
    ↓
FOR EACH ROW (booking):
  ├─ Extract booking data
  ├─ Extract all passengers
  ├─ Call runBooking()
  ├─ Wait N seconds (delay parameter)
  ├─ Log results
  └─ Continue to next row
    ↓
Generate batch summary
    ↓
Save to data/batch-summaries/
```

### CLI Options

```bash
# Custom delay (milliseconds)
npm run cleanup && node scripts/checkin-all.js --delay=45000

# Custom input file
npm run cleanup && node scripts/checkin-all.js --input=custom-bookings.json
```

### Delay Strategy

Why delays matter:

| Delay | Risk | Speed | Use Case |
|---|---|---|---|
| **5s** (fast) | High - Akamai blocks | 12 bookings/min | Testing only |
| **10s** (balanced) | Medium | 6 bookings/min | Development |
| **30s** (default) | Low | 2 bookings/min | Most common |
| **60s** (safe) | Very Low | 1 booking/min | Large batches (100+) |

**Example**: 100 bookings
- Fast (5s): 500 seconds = **8.3 minutes** (risky)
- Balanced (10s): 1000 seconds = **16.7 minutes** (good)
- Default (30s): 3000 seconds = **50 minutes** (safe)
- Safe (60s): 6000 seconds = **100 minutes** (safest)

### Console Output

```
══════════════════════════════════════════════
  Batch check-in starting
  Total bookings : 3
  Delay between  : 30s
  Input file     : src/config/users.json
  Timestamp      : 2025-01-15T14:30:00.000Z
══════════════════════════════════════════════

──────────────────────────────────────────────
  [1/3] INDIGO PNR:ABC123  (Mr. John Doe)
──────────────────────────────────────────────
  → SUCCESS in 2m 15s: ABC123_JOHN_DOE.pdf
  Waiting 30s before next run…

──────────────────────────────────────────────
  [2/3] SPICEJET PNR:XYZ789  (Mr. Ram Kumar)
──────────────────────────────────────────────
  → SUCCESS in 2m 30s: XYZ789_RAM_KUMAR.pdf
  Waiting 30s before next run…

──────────────────────────────────────────────
  [3/3] AIRINDIA PNR:DEF456  (Mrs. Priya Verma)
──────────────────────────────────────────────
  → FAILED in 1m 45s: PNR not found

══════════════════════════════════════════════
  Batch complete in 7m 45s
  SUCCESS : 2/3
  SKIPPED : 0/3
  FAILED  : 1/3
══════════════════════════════════════════════
```

### Results Stored

```
data/batch-summaries/batch-2025-01-15_14-30-00.json
{
  "timestamp": "2025-01-15T14:30:00.000Z",
  "totalTime": "7m 45s",
  "summary": {
    "total": 3,
    "success": 2,
    "skipped": 0,
    "failed": 1
  },
  "results": [
    { "#": 1, "User": "John Doe", "Airline": "indigo", "PNR": "ABC123", "Status": "SUCCESS", "Time": "2m 15s" },
    { "#": 2, "User": "Ram Kumar", "Airline": "spicejet", "PNR": "XYZ789", "Status": "SUCCESS", "Time": "2m 30s" },
    { "#": 3, "User": "Priya Verma", "Airline": "airindia", "PNR": "DEF456", "Status": "FAILED", "Time": "1m 45s" }
  ]
}
```

### Data Flattening Logic

IndiGo-specific: If you have JSON structure:
```json
{
  "users": [
    {
      "id": "user1",
      "bookings": [
        { "pnr": "ABC123" },
        { "pnr": "XYZ789" }
      ]
    },
    {
      "id": "user2",
      "bookings": [
        { "pnr": "DEF456" }
      ]
    }
  ]
}
```

The script flattens to queue:
```
Queue:
  [0] { pnr: "ABC123" }  ← user1, booking1
  [1] { pnr: "XYZ789" }  ← user1, booking2
  [2] { "pnr": "DEF456" } ← user2, booking1
```

Processes all 3 bookings sequentially.

---

## 3. `test-airline.js` - Single Airline Testing

### Purpose
Open a single airline's check-in page **headful** (visible browser) for manual inspection/debugging.

### Command
```bash
npm run test-airline -- indigo
npm run test-airline -- spicejet
npm run test-airline -- airindia
npm run test-airline -- vistara
```

### How It Works

```javascript
const airline = process.argv[2];  // Get airline from command line
const { Module, config } = loadAirline(airline);
const browser = await launchBrowser({ headless: false });  // VISIBLE browser
const instance = new Module({ browser, logger, config });

await instance.openSite();  // Open check-in page
// Browser stays open, waiting for user to inspect
await new Promise(() => {});  // Never resolves, keeps browser open
```

### Usage Example

```bash
# Open IndiGo check-in page in browser
npm run test-airline -- indigo

# Inspect page elements
# Check selectors, network requests, console errors
# Press Ctrl+C to close
```

### Browser Behavior

- **Headful mode**: You see the actual browser window
- **No automation**: Just opens the page, waits for you to inspect
- **Exit with Ctrl+C**: Closes browser and exits

### Use Cases

1. **Debugging selector changes**
   - IndiGo updated their HTML
   - Need to verify selector still works

2. **Network inspection**
   - Check API calls
   - Verify response data
   - Monitor network delays

3. **Form testing**
   - See what happens when filling form
   - Check error messages
   - Verify page flow

4. **Screenshot comparison**
   - See current page layout
   - Compare with documented screenshots

### Example Workflow

```bash
# 1. Open IndiGo check-in page
npm run test-airline -- indigo

# 2. In browser, do:
#    - Inspect Elements (F12)
#    - Navigate DevTools to Elements tab
#    - Search for selectors: button:contains("View Boarding Pass")
#    - Check if still works

# 3. Test form interaction
#    - Enter dummy PNR
#    - See if form fields match expected selectors
#    - Check error messages format

# 4. Copy findings
#    - Take screenshot
#    - Note any selector changes
#    - Update code if needed

# 5. Exit (Ctrl+C) and update code
npm stop  # Or Ctrl+C
# Edit: src/airlines/indigo/...
# Run tests again
```

---

## 4. `sqs-consumer-service.js` - Production SQS Consumer

### Purpose
**Production-grade** continuous worker that polls AWS SQS queue for check-in automation jobs.

### Command
```bash
npm run start          # Normal mode
npm run start:watch    # Dev mode (auto-restart on code changes)
```

### Architecture

```
AWS SQS Queue
    ↓
Long-poll (every 20 seconds)
    ↓
Receive message:
{
  "airline": "indigo",
  "pnr": "ABC123",
  "lastName": "PARIKH",
  "passengersArray": [
    { "full_name": "John Doe", "phone": "9999999999", "email": "john@example.com" },
    { "full_name": "Jane Doe", "phone": "9999999998", "email": "jane@example.com" }
  ]
}
    ↓
Convert to automation parameters
    ├─ passenger = John Doe
    ├─ mobile = 9999999999
    ├─ email = john@example.com
    ├─ passenger2 = Jane Doe
    ├─ mobile2 = 9999999998
    ├─ email2 = jane@example.com
    └─ passengersArray = [full array]
    ↓
runBooking() processes
    ├─ Download John's boarding pass
    ├─ Download Jane's boarding pass
    └─ Store in database/S3
    ↓
Delete from SQS queue
    ↓
Listen for next message
```

### Queue Priorities

```javascript
const highPriorityQueue = process.env.SQS_HIGH_PRIORITY_QUEUE_URL;
const lowPriorityQueue = process.env.SQS_LOW_PRIORITY_QUEUE_URL;

// Consumer polls BOTH queues:
// 1. Check high priority first
// 2. If empty, check low priority
// 3. If both empty, wait and retry
```

### Environment Variables Required

```bash
# AWS Configuration
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=ap-south-2

# SQS Queue URLs
SQS_HIGH_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/.../high-priority-queue
SQS_LOW_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/.../low-priority-queue

# Database
DATABASE_URL=postgresql://...

# Environment
ENVIRONMENT=production
```

### Passenger Data Mapping

**Key Feature**: Each passenger gets their OWN email instead of all using passenger 1's email.

```javascript
// Input from SQS:
passengersArray: [
  { full_name: "John", phone: "9999999999", email: "john@example.com" },
  { full_name: "Jane", phone: "9999999998", email: "jane@example.com" }
]

// Output to runBooking():
{
  passenger: "John",      // passenger 1
  mobile: "9999999999",
  email: "john@example.com",
  
  passenger2: "Jane",     // passenger 2
  mobile2: "9999999998",
  email2: "jane@example.com"  // ← DIFFERENT email!
}

// This ensures:
// - John receives boarding pass confirmation to john@...
// - Jane receives boarding pass confirmation to jane@...
// - NOT both getting john@...
```

### Startup Validation

```
✓ Environment: production
✓ AWS Region: ap-south-2
✓ High Priority Queue: Configured
✓ Low Priority Queue: Configured
✓ Database: Configured

If ANY config missing → EXIT WITH ERROR
```

### Long-Poll Behavior

```
1. Start service
2. Check high-priority queue (timeout: 20s)
3. If message:
   ├─ Process immediately
   └─ Delete from queue
4. Else:
   └─ Check low-priority queue (timeout: 20s)
5. If message:
   ├─ Process immediately
   └─ Delete from queue
6. Else:
   └─ Wait 1 second, go to step 2
```

### Error Handling

```
If automation fails:
├─ Log error details
├─ Store in database (status = FAILED)
├─ Send notification to support
├─ Delete from queue anyway (don't reprocess)
└─ Move to next message

If network error:
├─ Leave in queue
├─ Retry after visibility timeout (300s)
└─ Try again next cycle
```

### Deployment

```bash
# Development (with auto-restart)
npm run start:watch

# Production (PM2 recommended)
pm2 start "npm run start" --name boarding-pass-automation

# Monitor
pm2 logs boarding-pass-automation
pm2 status

# Restart on failure
pm2 start --name boarding-pass-automation --restart-delay 5000 "npm run start"
```

---

## 5. Other npm Scripts (Utilities)

### Journey-Specific Variants
```bash
npm run checkin:going   # Going journey only (outbound flight)
npm run checkin:return  # Return journey only
npm run checkin:both    # Both journeys (if applicable)
```

### Syntax Checking
```bash
npm run syntax:check
```
Validates JavaScript syntax without running:
```bash
node -c src/airlines/indigo/index.js && node -c scripts/checkin-all.js
```

### Log Viewing
```bash
npm run logs
```
Streams latest run logs:
```bash
tail -f logs/*/run.log
```

### Batch Summaries
```bash
npm run summaries
```
List all batch summaries generated:
```bash
ls -la data/batch-summaries/
```

### Directory Setup
```bash
npm run setup
```
Creates required directories:
```bash
mkdir -p data/boarding-passes data/batch-summaries logs
```

---

## Script Dependency Chain

```
npm run checkin-all
    ↓
npm run cleanup
    ├─ Kill Chrome processes
    ├─ Clean temp files
    ├─ Check resources
    └─ Create directories
    ↓
node scripts/checkin-all.js
    ├─ Parse users.json / users.csv
    ├─ FOR EACH booking:
    │   ├─ runBooking()
    │   ├─ Wait N seconds (delay)
    │   └─ Log results
    └─ Generate batch summary
    ↓
data/batch-summaries/{timestamp}.json
```

---

## Quick Reference: Which Script to Use?

```
I want to...

├─ Test a single booking via CLI
│  └─→ npm run checkin -- --airline=... --pnr=... --lastName=...
│
├─ Test multi-passenger from JSON file
│  └─→ npm run checkin-from-users
│
├─ Process 100+ bookings from CSV
│  └─→ npm run batch (or batch:fast/safe/balanced)
│
├─ Run continuously in production
│  └─→ npm run start
│
├─ Inspect an airline's check-in page
│  └─→ npm run test-airline -- indigo
│
├─ Just clean up Chrome processes
│  └─→ npm run cleanup
│
├─ View latest run logs
│  └─→ npm run logs
│
└─ Check batch summaries
   └─→ npm run summaries
```

---

## Summary Table

| Script | Purpose | Input | Scale | Production |
|---|---|---|---|---|
| `checkin.js` | Manual CLI check-in | Arguments | 1 booking | ❌ |
| `checkin-from-users.js` | JSON-based multi-passenger | users.json | 1 booking (N passengers) | ❌ |
| `checkin-all.js` | Batch CSV processing | users.csv | Many bookings | ✅ Partial |
| `pre-automation-cleanup.js` | System cleanup | N/A | System-wide | ✅ Yes |
| `test-airline.js` | Headful airline inspection | CLI + browser | 1 page | ❌ (debug) |
| `sqs-consumer-service.js` | Production worker | SQS queue | Unlimited | ✅✅ Best |

