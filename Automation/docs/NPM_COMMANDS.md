# NPM Commands Reference

All commands in `npm run` format for easy execution.

---

## 🚀 SINGLE BOOKING CHECK-IN

### Basic Check-in (Going Journey)
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --seatPreference=W
```

### Going Journey Only (Outbound)
```bash
npm run checkin:going -- --airline=indigo --pnr=ABC123 --lastName=Doe
```

### Return Journey Only
```bash
npm run checkin:return -- --airline=indigo --pnr=ABC123 --lastName=Doe
```

### Both Journeys (Round Trip)
```bash
npm run checkin:both -- --airline=indigo --pnr=ABC123 --lastName=Doe
```

### With Seat Preference
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --seatPreference=W
```

### Stop After Finding Booking
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --stopAfter=findBooking
```

### Stop After Check-in (No Download)
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --stopAfter=checkIn
```

---

## 📦 BATCH CHECK-IN (Multiple Bookings)

### Default Batch (30 seconds delay - SAFE)
```bash
npm run batch
```

### Fast Batch (5 seconds - TESTING ONLY)
```bash
npm run batch:fast
```

### Balanced Batch (10 seconds)
```bash
npm run batch:balanced
```

### Safe Production Batch (60 seconds)
```bash
npm run batch:safe
```

### Custom Delay
```bash
npm run checkin-all -- --delay=15000
```

### Custom Input File
```bash
npm run checkin-all -- --input=path/to/users.json
```

### Custom Delay + Custom File
```bash
npm run checkin-all -- --delay=20000 --input=custom-users.json
```

---

## 🔍 TESTING & VALIDATION

### Check JavaScript Syntax
```bash
npm run syntax:check
```

### Test Single Airline
```bash
npm run test-airline
```

### Setup Project Directories
```bash
npm run setup
```

---

## 📋 LOGS & MONITORING

### View Live Logs (Follow)
```bash
npm run logs
```

### View All Batch Summaries
```bash
npm run summaries
```

### View Specific Log
```bash
cat logs/2026-04-29_13-55-49_indigo_I5B1JV/run.log
```

### View CSV Summary
```bash
cat data/batch-summaries/batch-summary-*.csv
```

### View JSON Summary
```bash
cat data/batch-summaries/batch-summary-*.json
```

---

## 📝 REAL EXAMPLES

### Example 1: Single Booking
```bash
npm run checkin -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai --seatPreference=W
```

### Example 2: Outbound Only
```bash
npm run checkin:going -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai
```

### Example 3: Return Only
```bash
npm run checkin:return -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai
```

### Example 4: Round Trip (Both)
```bash
npm run checkin:both -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai
```

### Example 5: Batch Run (Safe)
```bash
npm run batch
```

### Example 6: Batch Fast (Testing)
```bash
npm run batch:fast
```

### Example 7: After Batch - View Results
```bash
npm run summaries
```

---

## 🎯 QUICK COMMAND MATRIX

| Task | Command | Example |
|------|---------|---------|
| **Single (Default)** | `npm run checkin --` | `npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe` |
| **Going Only** | `npm run checkin:going --` | `npm run checkin:going -- --airline=indigo --pnr=ABC123 --lastName=Doe` |
| **Return Only** | `npm run checkin:return --` | `npm run checkin:return -- --airline=indigo --pnr=ABC123 --lastName=Doe` |
| **Both Journeys** | `npm run checkin:both --` | `npm run checkin:both -- --airline=indigo --pnr=ABC123 --lastName=Doe` |
| **Batch (Safe)** | `npm run batch` | `npm run batch` |
| **Batch (Fast)** | `npm run batch:fast` | `npm run batch:fast` |
| **Batch (Balanced)** | `npm run batch:balanced` | `npm run batch:balanced` |
| **Check Syntax** | `npm run syntax:check` | `npm run syntax:check` |
| **View Logs** | `npm run logs` | `npm run logs` |
| **View Summaries** | `npm run summaries` | `npm run summaries` |

---

## ⚡ MOST COMMON WORKFLOWS

### Workflow 1: Test Single Booking
```bash
npm run checkin -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai --seatPreference=W
```

### Workflow 2: Run Batch (Safe)
```bash
npm run batch
npm run summaries
```

### Workflow 3: Fast Batch Testing
```bash
npm run batch:fast
npm run summaries
```

### Workflow 4: Return Journey Only
```bash
npm run checkin:return -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai
```

### Workflow 5: Round Trip Both Journeys
```bash
npm run checkin:both -- --airline=indigo --pnr=I5B1JV --lastName=vivek.keni@n-labs.ai
```

---

## 📌 IMPORTANT NOTES

1. **Two dashes required**: `npm run checkin --` (note the `--` before your arguments)
2. **Batch uses users.json**: Make sure `src/config/users.json` exists before running batch
3. **Delays in milliseconds**: `--delay=30000` means 30 seconds
4. **Default journey**: If not specified, uses Going=true, Return=false

---

## 🔧 PARAMETERS

### Common Parameters
| Parameter | Values | Example |
|-----------|--------|---------|
| `--airline` | indigo, airindia | `--airline=indigo` |
| `--pnr` | Booking code | `--pnr=ABC123` |
| `--lastName` | Name or email | `--lastName=Doe` |
| `--seatPreference` | W, A, M | `--seatPreference=W` |
| `--isGoingJourney` | true, false | `--isGoingJourney=true` |
| `--isReturnJourney` | true, false | `--isReturnJourney=false` |
| `--stopAfter` | findBooking, checkIn | `--stopAfter=checkIn` |
| `--delay` | Milliseconds | `--delay=30000` |
| `--input` | File path | `--input=users.json` |

---

**Last Updated:** April 29, 2026
