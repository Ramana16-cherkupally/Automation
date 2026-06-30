# NPM Scripts Guide - When to Use Which Script

## Quick Reference Table

| Script | Purpose | Input Source | When to Use |
|---|---|---|---|
| **`npm run checkin`** | Single check-in via CLI args | CLI arguments | Manual one-off check-in |
| **`npm run checkin-from-users`** | Multi-passenger check-in from JSON file | `users.json` | Testing or fixed user data |
| **`npm run checkin-all`** | Batch check-in from CSV file | `users.csv` | Large-scale automation |
| **`npm run start`** | SQS consumer (production) | AWS SQS queue | Production deployment |

---

## 1. `npm run checkin` - CLI-Based Single Check-in

### Purpose
Manual check-in for a **single booking** using command-line arguments.

### How It Works
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=DOE --mobile=9999999999 --email=user@example.com
```

### Data Flow
```
CLI Arguments
    ↓
parseArgs() function
    ↓
Create single booking object
    ↓
runBooking() → Download 1 boarding pass
```

### Example Usage

**Single Passenger (seats pre-allocated)**:
```bash
npm run checkin -- --airline=indigo --pnr=R6B6SV --lastName=PARIKH
```

**Single Passenger (seats NOT allocated)**:
```bash
npm run checkin -- --airline=indigo --pnr=R6B6SV --lastName=PARIKH --mobile=9999999999 --email=user@example.com
```

**Multiple Passengers (each with contact info)**:
```bash
npm run checkin -- \
  --airline=indigo \
  --pnr=R6B6SV \
  --lastName=PARIKH \
  --passenger="Mr. John Doe" --mobile=9999999999 --email=john@example.com \
  --passenger2="Ms. Jane Doe" --mobile2=9999999998 --email2=jane@example.com
```

### Pros & Cons
✅ **Pros**:
- Direct control via CLI
- One-off automation
- No need for external files
- Easy debugging

❌ **Cons**:
- Manual argument entry (error-prone)
- Can't scale to many users
- Quotes/escaping issues in terminal

---

## 2. `npm run checkin-from-users` - JSON-Based Multi-Passenger Check-in

### Purpose
Automated check-in for **multiple passengers** using pre-defined JSON file.

### Data Source: `users.json`

```json
{
  "users": [
    {
      "id": "user-id",
      "name": "Mr. User Name",
      "bookings": [
        {
          "airline": "indigo",
          "pnr": "C4LBMY",
          "lastName": "email@example.com",
          "is_onward_journey": true,
          "passengers": [
            {
              "full_name": "Mr. Nallan Chakravarthula",
              "email": "email@example.com",
              "phone": "9008810554"
            },
            {
              "full_name": "Mr. Sasidhar Reddy",
              "email": "email2@example.com",
              "phone": "9042099992"
            }
          ]
        }
      ]
    }
  ]
}
```

### How It Works

```
users.json (first user's first booking)
    ↓
parseArgs() reads JSON file
    ↓
Extract all passengers
    ↓
Build multi-passenger arguments
  - passenger, passenger2, passenger3, ...
  - mobile, mobile2, mobile3, ...
  - email, email2, email3, ...
    ↓
runBooking() → Download boarding pass for EACH passenger
```

### Data Processing

**1. Mobile Number Normalization**:
```javascript
"+919949990436"  → "9949990436"
"+91 9949990436" → "9949990436"
"919949990436"   → "9949990436"
"09949990436"    → "9949990436"  (remove leading 0)
```

**2. Passenger Name Formatting**:
```javascript
"Mr. Kiran Kumar Kalva" → "MR KIRAN KUMAR KALVA"
"Mrs. Jane Doe"        → "MRS JANE DOE"
```

### Example Usage

```bash
# Check-in going flight (default)
npm run checkin-from-users

# Check-in return flight
npm run checkin-from-users -- --is_onward_journey=false

# Override airline from JSON
npm run checkin-from-users -- --airline=spicejet
```

### Console Output Example
```
======================================================================
📋 MULTI-PASSENGER CHECK-IN FROM USERS.JSON
======================================================================
📌 User: Mr. Nallan Chakravarthula
📌 PNR: C4LBMY
📌 Airline: indigo
📌 Total Passengers: 2
======================================================================

[1] Mr. Nallan Chakravarthula (nagendrayelloji1997@gmail.com, 9008810554)
[2] Mr. Sasidhar Reddy G (nagendrayelloji1997@gmail.com, 9042099992)

✓ Passenger 1: MR NALLAN CHAKRAVARTHULA | Mobile: 9008810554
✓ Passenger 2: MR SASIDHAR REDDY G | Mobile: 9042099992
```

### Pros & Cons
✅ **Pros**:
- Multi-passenger support
- No CLI argument escaping issues
- Easy to maintain passenger data
- Good for testing fixed scenarios

❌ **Cons**:
- Only processes first user's first booking
- Requires JSON file update for each test
- Not suitable for large-scale automation

---

## 3. `npm run checkin-all` - CSV-Based Batch Processing

### Purpose
Batch process **multiple bookings** from a CSV file for large-scale automation.

### Data Source: `users.csv`

```csv
airline,pnr,lastName,passenger,mobile,email,passenger2,mobile2,email2
indigo,ABC123,PARIKH,Mr. John Doe,9999999999,john@example.com,Ms. Jane Doe,9999999998,jane@example.com
indigo,XYZ789,SHARMA,Mr. Ram Kumar,8888888888,ram@example.com,,
spicejet,DEF456,VERMA,Mrs. Priya Verma,7777777777,priya@example.com,,
```

### How It Works
```
users.csv (all rows)
    ↓
Read & parse CSV
    ↓
FOR EACH ROW:
  ├─ Extract booking data
  ├─ Extract all passengers
  ├─ Build arguments
  └─ runBooking()
    ↓
Loop with configurable delay between runs
```

### Delay Options

| Command | Delay | Use Case |
|---|---|---|
| `npm run batch` | 30 seconds | Standard (safe, allows recovery) |
| `npm run batch:fast` | 5 seconds | Fast processing (risky, may trigger blocks) |
| `npm run batch:safe` | 60 seconds | Very safe (slower, minimal blocks) |
| `npm run batch:balanced` | 10 seconds | Good balance (moderate speed/safety) |

### Example Usage

```bash
# Standard batch (30 second delay between bookings)
npm run batch

# Fast batch (5 second delay) - risky
npm run batch:fast

# Safe batch (60 second delay) - slower
npm run batch:safe

# Custom delay
npm run cleanup && node scripts/checkin-all.js --delay=45000
```

### Pros & Cons
✅ **Pros**:
- Process hundreds of bookings
- Configurable delays for safety
- Best for production automation
- Batch summaries saved to `data/batch-summaries/`

❌ **Cons**:
- Slowest (30-60 seconds per booking)
- Requires CSV file formatting
- Need to manage large CSV files

---

## 4. `npm run start` - SQS Consumer (Production)

### Purpose
**Production-grade** continuous consumer that polls AWS SQS queue for check-in jobs.

### How It Works
```
AWS SQS Queue (incoming messages)
    ↓
Long-poll consumer (continuous)
    ↓
Process each message (check-in job)
    ↓
Store results in database
    ↓
Listen for new messages
```

### Data Flow
```
SQS Message:
{
  "pnr": "ABC123",
  "lastName": "PARIKH",
  "airline": "indigo",
  "passengers": [
    {
      "name": "John Doe",
      "mobile": "9999999999",
      "email": "john@example.com"
    }
  ]
}
    ↓
Consumer picks up message
    ↓
runBooking() processes it
    ↓
Store in database
    ↓
Delete from queue
```

### When to Use
```bash
# Watch mode (development) - auto-restart on code changes
npm run start:watch

# Production mode (normal)
npm run start
```

### Pros & Cons
✅ **Pros**:
- Fully automated, no manual intervention
- Real-time processing
- Scales to thousands of bookings
- Database integration
- Best for production

❌ **Cons**:
- Requires AWS SQS setup
- More complex error handling
- Harder to debug

---

## Feature Comparison: Single vs Multi-Passenger

### Single Passenger (CLI)
```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=DOE
```
Downloads **1 boarding pass** (just the passenger who booked)

### Multi-Passenger (JSON or CSV)
```bash
npm run checkin-from-users
```
Downloads **N boarding passes** (one for each passenger listed)

Example with 2 passengers:
```
✓ Passenger 1: MR JOHN DOE
  └─ Downloaded: MR_JOHN_DOE_ABC123.pdf

✓ Passenger 2: MS JANE DOE  
  └─ Downloaded: MS_JANE_DOE_ABC123.pdf
```

---

## Decision Tree: Which Script to Use?

```
Do you need to process...?

├─ ONE booking via command line
│  └─→ npm run checkin
│
├─ MULTIPLE passengers in ONE booking
│  ├─ From JSON file? → npm run checkin-from-users
│  └─ From CSV file?  → npm run checkin-all
│
├─ HUNDREDS of bookings in batch
│  └─→ npm run batch (or batch:fast, batch:safe, batch:balanced)
│
└─ CONTINUOUS production automation
   └─→ npm run start (SQS consumer)
```

---

## Why `npm run checkin-from-users` Specifically?

### When Designed For
1. **Multi-passenger support** - Handle families/groups in one booking
2. **Testing phase** - Fixed test data in JSON
3. **Demonstration** - Show multi-passenger workflow
4. **Development** - Easy to modify `users.json` for testing

### Why NOT for Production
1. **Limited scale** - Only processes first user's first booking
2. **Manual updates** - Can't handle thousands of bookings
3. **No scalability** - Better to use SQS for production

### Why Used Now
- Simple test scenario
- Multiple passengers (2 in the example)
- Easy to see all data at once
- Good for debugging multi-passenger logic

---

## Common Issues & Solutions

### Issue: Mobile number format mismatch
```
Input:  "+91 9999999999"
Expected: "9999999999" (10 digits)

Solution: normalizeMobile() handles all formats:
✓ Removes +91 prefix
✓ Removes spaces/dashes
✓ Removes leading 0
✓ Extracts last 10 digits
```

### Issue: Passenger name format mismatch
```
Input:  "Mr. John Doe" (from JSON)
Expected: "MR JOHN DOE" (for IndiGo form)

Solution: formatName() converts:
✓ Converts to UPPERCASE
✓ Replaces "Mr. " with "MR "
✓ Replaces "Mrs. " with "MRS "
```

### Issue: Only first user/booking processed
```
If you have multiple users in users.json:
const user = usersData.users[0];  // Only first!
const booking = user.bookings[0]; // Only first!

Solution: For batch, use checkin-all.js instead
```

---

## File Outputs

### After `npm run checkin`
```
Automation/
├── data/boarding-passes/
│   └── 2025-01-15_14-30-45_indigo_ABC123_JOHN_DOE.pdf
└── logs/
    └── 2025-01-15_14-30-45_indigo_ABC123/
        └── run.log
```

### After `npm run checkin-all`
```
Automation/
├── data/boarding-passes/
│   ├── 2025-01-15_14-30-45_indigo_ABC123_JOHN_DOE.pdf
│   ├── 2025-01-15_14-35-50_indigo_XYZ789_RAM_SHARMA.pdf
│   └── ...
├── data/batch-summaries/
│   └── batch-2025-01-15_14-30-00.json  (summary of all)
└── logs/
    ├── 2025-01-15_14-30-45_indigo_ABC123/
    ├── 2025-01-15_14-35-50_indigo_XYZ789/
    └── ...
```

---

## Summary

| Script | Scale | Input | Multi-Passenger | Production |
|---|---|---|---|---|
| `checkin` | 1 booking | CLI args | ✅ Yes | ❌ No |
| `checkin-from-users` | 1 booking | JSON | ✅ Yes | ❌ No |
| `checkin-all` | Many bookings | CSV | ✅ Yes | ✅ Yes (with delays) |
| `start` (SQS) | Unlimited | SQS queue | ✅ Yes | ✅✅ Best |

**Current Usage**: `npm run checkin-from-users` is used for **multi-passenger testing** with fixed test data from `users.json`.

