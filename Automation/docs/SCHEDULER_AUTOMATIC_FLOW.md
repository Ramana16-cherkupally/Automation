# 🔄 Boarding Pass Scheduler - Complete Automatic Flow

## The Scheduler Service (Python)

**Location**: `Boarding Pass Scheduler Service/main.py`

```python
INTERVAL = 300  # 5 minutes

while True:
    run_scheduler()
    time.sleep(INTERVAL)
```

**What it does**: Every 5 minutes, automatically:
1. Query PostgreSQL database
2. Find bookings with `status='eligible'`
3. Group by PNR
4. Send to SQS queue

---

## Complete Automated Flow

```
┌─────────────────────────────────────────────────────────────┐
│ DATABASE (PostgreSQL)                                       │
│ boarding_passes table                                       │
│ ┌─────────────────────────────────────────────────────────┐│
│ │ pnr     | airline | status    | created_at              ││
│ │─────────────────────────────────────────────────────────││
│ │ R56EFY  | indigo  | eligible  | 2026-05-29 01:00:00    ││
│ │ N789XY  | spice   | eligible  | 2026-05-29 02:00:00    ││
│ │ M456AB  | indigo  | completed | 2026-05-29 03:00:00    ││
│ └─────────────────────────────────────────────────────────┘│
│                          ↓                                   │
│ Query: SELECT * FROM booking_passes WHERE status='eligible' │
│        Result: 2 bookings (R56EFY, N789XY)                  │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
                   [EVERY 5 MINUTES]
                          ↓
┌─────────────────────────────────────────────────────────────┐
│ SCHEDULER SERVICE (Python - main.py)                        │
│                                                               │
│ 1. Query database ✓                                         │
│ 2. Get 2 bookings ✓                                         │
│ 3. Create messages ✓                                        │
│ 4. Send to SQS ✓                                            │
│                                                               │
│ Output:                                                     │
│   Scheduler started                                         │
│   Eligible ticket rows fetched: 2                           │
│   Bookings to queue: 2                                      │
│   Queued booking R56EFY | PNR R56EFY | 1 passenger(s) ✓   │
│   Queued booking N789XY | PNR N789XY | 2 passenger(s) ✓   │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
                   [SENDS TO SQS]
                          ↓
┌─────────────────────────────────────────────────────────────┐
│ AWS SQS QUEUE (Low Priority)                                │
│ uniglobe-dev-inbox-queue                                    │
│                                                               │
│ Message 1:                                                  │
│ {                                                           │
│   "pnr": "R56EFY",                                         │
│   "airline": "indigo",                                     │
│   "passengers": [                                          │
│     { "ticket_id": "2547893", ... }                       │
│   ]                                                        │
│ }                                                           │
│                                                               │
│ Message 2:                                                  │
│ {                                                           │
│   "pnr": "N789XY",                                         │
│   "airline": "spicejet",                                   │
│   "passengers": [                                          │
│     { "ticket_id": "2547894", ... },                      │
│     { "ticket_id": "2547895", ... }                       │
│   ]                                                        │
│ }                                                           │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
              [SQS CONSUMER POLLS]
              [EVERY 1-2 SECONDS]
                          ↓
┌─────────────────────────────────────────────────────────────┐
│ SQS CONSUMER (Node.js - sqs-consumer-service.js)            │
│ Running continuously (npm start)                            │
│                                                               │
│ ✓ Polling SQS queue...                                      │
│ ✓ Received message 1: R56EFY                               │
│ ✓ Extracting ticketId: 2547893                             │
│ ✓ Calling runBooking()                                      │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
                  [BROWSER OPENS]
                          ↓
┌─────────────────────────────────────────────────────────────┐
│ BROWSER AUTOMATION (orchestrator.js)                        │
│                                                               │
│ ✓ Opening airline website                                   │
│ ✓ Finding booking: R56EFY                                  │
│ ✓ Checking in passenger: MR OMPRAKASH                      │
│ ✓ Downloading PDF                                          │
│ ✓ Uploading to S3                                          │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
        [SUCCESS: TAG ZOHO + SEND EMAIL + UPDATE DB]
                          ↓
┌─────────────────────────────────────────────────────────────┐
│ RESPONSE (Automatic)                                        │
│                                                               │
│ ✅ Zoho Desk ticket tagged: boarding-pass-downloaded      │
│    Ticket ID: 2547893                                      │
│                                                               │
│ ✅ Email sent: ssitaiagent@gmail.com                        │
│    Subject: ✅ Boarding Pass Downloaded: R56EFY            │
│    Message ID: 0120019e7145298e-e10ddae9-8235...          │
│                                                               │
│ ✅ Database updated: boarding_passes                        │
│    Status: SUCCESS                                          │
│    S3 Key: boarding-passes/IndiGo/R56EFY/...              │
│                                                               │
└─────────────────────────────────────────────────────────────┘
                          ↓
                 [NEXT PASSENGER]
                 (Message 2 processed)
                          ↓
                   [SCHEDULER WAITS]
              [5 MINUTES UNTIL NEXT RUN]
```

---

## How to Run (3 Services)

### Terminal 1: Start Scheduler Service

```bash
cd "Boarding Pass Scheduler Service"
python main.py
```

**Output** (Every 5 minutes):
```
Scheduler started
Eligible ticket rows fetched: 2
Bookings to queue: 2
Queued booking 12345 | PNR R56EFY | 1 passenger(s)
Queued booking 12346 | PNR N789XY | 2 passenger(s)
Sleeping for 300 seconds...
```

**What happens**:
- Queries: `SELECT * FROM boarding_passes WHERE status='eligible'`
- Groups by PNR
- Sends to SQS_LOW_PRIORITY_QUEUE_URL
- Waits 5 minutes
- Repeats

---

### Terminal 2: Start SQS Consumer (Automation)

```bash
cd Automation
npm start
```

**Output** (Continuous):
```
🚀 SQS Consumer Service Initializing
  region: ap-south-2
  lowPriorityQueue: ✓ Configured
  highPriorityQueue: ✓ Configured

🔄 SQS Processor initialized — Starting queue consumers
📨 Starting LOW PRIORITY queue consumer
📨 Starting HIGH PRIORITY queue consumer

✅ SQS Consumer Service STARTED - listening for messages...

[Waits for messages...]

▶️ Starting automation for SQS message
  airline: indigo
  pnr: R56EFY
  passengerCount: 1
  primaryPassenger: MR OMPRAKASH

[Browser opens...]
✅ Check-in successful
✅ Database updated
✅ Zoho Desk ticket tagged
✅ Success notification email sent

✅ Automation completed successfully
```

---

### Terminal 3: Verify Database

```bash
# Before Scheduler runs (status = eligible)
SELECT pnr, airline, status FROM boarding_passes;
# R56EFY | indigo  | eligible
# N789XY | spicejet| eligible

# After Automation runs (status = completed/failed)
SELECT pnr, airline, status FROM boarding_passes;
# R56EFY | indigo  | SUCCESS
# N789XY | spicejet| SUCCESS
```

---

## Complete Timeline

```
Time    Scheduler               SQS Queue              Consumer              Database
────    ──────────────────────  ──────────────────────  ──────────────────────  ─────────
0:00    Starts
        Queries DB
        ✓ 2 eligible
        ↓
        Sends to SQS

0:01                            ✓ 2 messages in queue               
                                                        Receives msg 1
                                                        Calls runBooking()
                                                        [Browser opens]
                                                        [Check-in...]
                                                        [PDF download]
                                                        [S3 upload]
                                                        ↓
                                                                                ✓ status='SUCCESS'
                                                                                ✓ s3_url set
                                                                                ✓ zoho_tag='boarding-pass-downloaded'

0:02                                                    Receives msg 2
                                                        Calls runBooking()
                                                        [Browser opens]
                                                        [Check-in...]
                                                        ✓ Completes
                                                        ↓
                                                                                ✓ status='SUCCESS'

0:03    [Sleeping...]                                  [Polling queue]

5:00    Wakes up
        Queries DB
        ✓ 0 eligible (both done)
        ✗ No messages to send

5:05    Queries DB again...     [Empty queue]         [Waiting for messages]
        (Repeats every 5 min)
```

---

## Automatic Response Retrieval

You don't manually retrieve responses! They happen automatically:

### 1. Zoho Ticket Response
```
Automatic: When automation succeeds
→ associateTag(ticketId, 'boarding-pass-downloaded')
→ Tag appears in Zoho Desk immediately ✅
```

### 2. Email Response
```
Automatic: When automation succeeds
→ emailService.sendSuccessNotification({ ... })
→ Email arrives at ssitaiagent@gmail.com ✅
```

### 3. Database Response
```
Automatic: When automation succeeds
→ updateBoardingPassSuccess(ticketId, s3Result, ...)
→ Database updated immediately ✅
```

### 4. S3 Response
```
Automatic: When PDF downloaded
→ uploadBoardingPassToS3()
→ S3 URL returned and stored in database ✅
```

---

## Key Points

✅ **Scheduler runs automatically** every 5 minutes  
✅ **Consumer polls SQS** every 1-2 seconds  
✅ **Responses are automatic** (Zoho + Email + Database)  
✅ **No manual intervention needed**  
✅ **All you do is**:
   1. Insert bookings with `status='eligible'` in database
   2. Start Scheduler Service
   3. Start SQS Consumer
   4. Wait for automation to complete
   5. Check responses in Zoho/Email/Database

---

## Database Setup (One-time)

Insert test bookings:

```sql
INSERT INTO boarding_passes (booking_id, pnr, airline, status)
VALUES 
  (1, 'R56EFY', 'indigo', 'eligible'),
  (2, 'N789XY', 'spicejet', 'eligible');
```

---

## Scheduling Service Code

**File**: `Boarding Pass Scheduler Service/app/scheduler/service.py`

```python
def run_scheduler():
    db = get_db()
    
    # Step 1: Fetch eligible tickets
    rows = fetch_eligible_tickets(db)
    print(f"Eligible ticket rows fetched: {len(rows)}")
    
    # Step 2: Group by booking_id
    bookings = {}
    for row in rows:
        booking_id = str(row.booking_id)
        if booking_id not in bookings:
            bookings[booking_id] = {
                "pnr": row.pnr,
                "airline": row.airline,
                "passengers": []
            }
        
        # Add passenger with ticket_id
        bookings[booking_id]["passengers"].append({
            "ticket_id": str(row.ticket_id),  # ← For Zoho
            "first_name": row.first_name,
            "last_name": row.last_name,
            "email": row.passenger_email,
            "phone": row.passenger_phone,
        })
    
    # Step 3: Send each booking to SQS
    for booking_id, payload in bookings.items():
        send_to_low_queue(payload)  # ← SQS message sent
        print(f"Queued {booking_id} | {len(payload['passengers'])} passengers")
```

---

## Summary

| Component | Role | Runs |
|-----------|------|------|
| **Scheduler** | Queries DB → Sends SQS | Every 5 min |
| **SQS Queue** | Stores messages | Continuously |
| **Consumer** | Polls SQS → Calls runBooking() | Continuous |
| **Automation** | Browser control → Downloads PDFs | Per message |
| **Zoho** | Auto-tagged | Per success |
| **Email** | Auto-sent | Per success |
| **Database** | Auto-updated | Per success |

**Everything is AUTOMATIC once you:**
1. Start Scheduler
2. Start Consumer
3. Insert eligible bookings in database

✅ **No manual steps needed!**

