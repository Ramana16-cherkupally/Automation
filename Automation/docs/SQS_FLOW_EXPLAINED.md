# 📬 SQS Flow - Boarding Pass Automation

## The Reality Check

You're right to question! The **npm run checkin-from-users** approach **BYPASSES SQS entirely**. 

For production, messages should flow through SQS via the **Boarding Pass Scheduler Service**.

---

## Two Ways to Run Automation

### ❌ Current Way (Local Testing)
```
user.json
    ↓
npm run checkin-from-users
    ↓
Parse JSON
    ↓
Call runBooking() directly
    ↓
Run automation
```

**Problem**: No SQS, no ticket tracking, no database updates

---

### ✅ Production Way (SQS Flow)
```
Database: boarding_passes table (status = 'eligible')
    ↓
Boarding Pass Scheduler Service (runs every 5 minutes)
    ↓
SELECT * FROM boarding_passes WHERE status = 'eligible'
    ↓
Group by PNR → Create SQS messages
    ↓
Send to SQS_LOW_PRIORITY_QUEUE_URL
    ↓
SQS Consumer (sqs-consumer-service.js)
    ↓
Poll queue → Receive messages
    ↓
Parse message → Extract ticketId, passengers
    ↓
Call runBooking({ ticketId, passengers[], ... })
    ↓
Update Zoho tickets
    ↓
Send emails
    ↓
Done
```

---

## Service Architecture

```
┌─────────────────────────────────────┐
│ Boarding Pass Scheduler Service     │
│ (Python - runs every 5 minutes)     │
└────────────────────┬────────────────┘
                     │
                     ├─ Read from: PostgreSQL
                     │  Query: boarding_passes (status='eligible')
                     │
                     └─ Write to: SQS_LOW_PRIORITY_QUEUE_URL
                        Message format: {
                          "booking_id": "...",
                          "pnr": "R56EFY",
                          "requestor": { name, email, phone },
                          "flight": { airline, flight_number, ... },
                          "passengers": [
                            { ticket_id, first_name, last_name, email, phone }
                          ]
                        }
                     │
                     ↓
        ┌──────────────────────────────┐
        │ AWS SQS Queue                │
        │ (LOW PRIORITY)               │
        │ URL: .../uniglobe-dev-inbox  │
        └──────────────────────────────┘
                     │
                     ↓
        ┌──────────────────────────────┐
        │ SQS Consumer Service         │
        │ (Node.js - sqs-consumer...)  │
        │ Long polls SQS               │
        └──────────────────────────────┘
                     │
                     ├─ Parse message
                     │  Extract: ticketId from passengers[0].ticket_id
                     │
                     └─ Call runBooking({
                          ticketId,
                          pnr,
                          airline,
                          passengers,
                          ...
                        })
                                │
                                ↓
                    ┌──────────────────────────┐
                    │ orchestrator.js          │
                    │ runBooking() function    │
                    └──────────────────────────┘
                                │
                        ┌───────┼───────┐
                        ↓       ↓       ↓
                    ✅ Success ❌ Fail 📌 Pending
                        │       │       │
                        ├─→ Update DB    
                        ├─→ Tag Zoho
                        └─→ Send Email
```

---

## Service Files

### 1. Boarding Pass Scheduler Service

**Location**: `Boarding Pass Scheduler Service/app/scheduler/service.py`

**What it does**:
```python
def run_scheduler():
    # 1. Query database for eligible bookings
    rows = fetch_eligible_tickets(db)
    
    # 2. Group by PNR
    bookings = {}
    for row in rows:
        booking_id = row.booking_id
        if booking_id not in bookings:
            bookings[booking_id] = {
                "pnr": row.pnr,
                "airline": row.airline,
                "passengers": []
            }
        # 3. Add passenger with ticket_id
        bookings[booking_id]["passengers"].append({
            "ticket_id": str(row.ticket_id),  # ← Zoho ticket ID
            "first_name": row.first_name,
            "last_name": row.last_name,
            "email": row.passenger_email,
        })
    
    # 4. Send each booking to SQS
    for booking_id, payload in bookings.items():
        send_to_low_queue(payload)  # ← SQS message
```

**Runs**: Every 5 minutes (INTERVAL = 300 seconds)

**Files**:
- `main.py` - Entry point (while loop, runs forever)
- `service.py` - Scheduler logic
- `app/queue/sqs.py` - SQS send function
- `app/db/repository.py` - Database query

---

### 2. SQS Consumer Service (Node.js)

**Location**: `Automation/src/sqs-consumer-service.js`

**What it does**:
```javascript
async function automationRunner(params) {
  // params = message from SQS
  const {
    airline,           // from scheduler
    pnr,              // from scheduler
    lastNa,           // from scheduler
    passengersArray,  // from scheduler with ticket_id
  } = params;
  
  // Extract ticketId from first passenger
  const ticketId = passengersArray[0].ticket_id;  // ← Zoho ticket ID
  
  // Call automation
  const result = await runBooking({
    airline,
    pnr,
    ticketId,         // ← Passed to runBooking
    passengersArray,
    ...
  });
}
```

**How it starts**:
```javascript
// In sqs-consumer-service.js
const processor = new SQSProcessor(automationRunner);
processor.startLowPriorityConsumer();  // ← Long polls SQS
```

---

## SQS Message Format

### What Scheduler Sends
```json
{
  "booking_id": "12345",
  "pnr": "R56EFY",
  "requestor": {
    "name": "John Doe",
    "email": "john@example.com",
    "phone": "+91-9999999999"
  },
  "flight": {
    "airline": "indigo",
    "flight_number": "6E-101",
    "departure_airport": "BLR",
    "arrival_airport": "DEL",
    "departure_time": "2026-06-01T10:00:00",
    "segment_index": 0
  },
  "passengers": [
    {
      "ticket_id": "2547893",      ← Zoho ticket ID
      "first_name": "MR",
      "last_name": "OMPRAKASH",
      "email": "sunil@example.com",
      "phone": "+91-8888888888",
      "date_of_birth": "1990-01-15"
    },
    {
      "ticket_id": "2547894",      ← Another passenger
      "first_name": "MS",
      "last_name": "JANE",
      "email": "jane@example.com",
      "phone": "+91-7777777777",
      "date_of_birth": "1992-03-20"
    }
  ]
}
```

### What Consumer Extracts
```javascript
// From SQS message above:
ticketId = "2547893"                    // passengers[0].ticket_id
airline = "indigo"
pnr = "R56EFY"
passengersArray = [
  { full_name: "MR OMPRAKASH", email: "sunil@example.com", ticket_id: "2547893", ... },
  { full_name: "MS JANE", email: "jane@example.com", ticket_id: "2547894", ... }
]
```

---

## Current vs Production

| Aspect | Current (npm) | Production (SQS) |
|--------|--------------|------------------|
| **Input** | user.json | PostgreSQL DB |
| **Trigger** | Manual command | Automatic (5 min) |
| **TicketId** | Not available | From DB |
| **Zoho Tags** | Not sent | Sent ✅ |
| **DB Updates** | Not sent | Sent ✅ |
| **Multi-passenger** | Works | Works ✅ |
| **Queue Management** | N/A | SQS ✅ |

---

## To Enable SQS Flow

### Step 1: Start Boarding Pass Scheduler Service
```bash
cd "Boarding Pass Scheduler Service"
python main.py
# Output: Scheduler started, runs every 5 minutes
```

### Step 2: Insert test booking into database
```sql
INSERT INTO boarding_passes (pnr, airline, status, ...)
VALUES ('R56EFY', 'indigo', 'eligible', ...);
```

### Step 3: Start SQS Consumer
```bash
cd "Automation"
npm run sqs-consumer
# Output: 🔄 SQS Processor initialized — Starting queue consumers
```

### Step 4: Wait for scheduler (5 minutes)
- Scheduler queries DB
- Finds 'eligible' bookings
- Sends to SQS

### Step 5: Consumer processes message
- Receives from SQS
- Calls runBooking()
- Updates Zoho + DB + Sends emails

---

## Environment Variables Needed

```bash
# Database (for Scheduler to query)
DATABASE_URL=postgresql://user:pass@host:5432/db

# SQS Queues
SQS_LOW_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/.../inbox-queue
SQS_HIGH_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/.../boarding-pass-queue

# AWS Credentials (for both services)
AWS_ACCESS_KEY_ID=xxx
AWS_SECRET_ACCESS_KEY=xxx
AWS_REGION=ap-south-2

# Zoho (for tagging tickets)
ZOHO_DESK_CLIENT_ID=xxx
ZOHO_DESK_CLIENT_SECRET=xxx
ZOHO_DESK_REFRESH_TOKEN=xxx
ZOHO_DESK_ORG_ID=xxx

# Email (for SES)
SES_FROM_ADDRESS=xxx@phoebusai.com
SES_TRIAGE_RECIPIENTS=xxx@gmail.com
SES_SYSTEM_ALERT_RECIPIENTS=xxx@phoebusai.com
```

---

## Why Current Approach Bypasses SQS

The `npm run checkin-from-users` command:
1. Reads user.json locally
2. Directly calls `runBooking()`
3. **Skips** database query
4. **Skips** SQS queue
5. **No** ticketId available

So there's nowhere for Zoho tagging to hook into!

---

## Summary

✅ **Scheduler Service**: Fetches eligible bookings → Sends SQS messages  
✅ **SQS Queue**: Holds messages → Consumer processes  
✅ **Consumer Service**: Polls SQS → Calls runBooking() with ticketId  
✅ **TicketId Flow**: DB → Scheduler → SQS → Consumer → Zoho Tags  

**Current Issue**: Using `npm run checkin-from-users` = **No SQS, No DB, No Zoho**

