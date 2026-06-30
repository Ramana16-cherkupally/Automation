# 🏗️ Complete Uniglobe Services Architecture

## 4 Services Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                    UNIGLOBE SYSTEM                              │
│                                                                 │
│  ┌──────────────────┐        ┌──────────────────┐              │
│  │ INGESTION        │        │ ORCHESTRATOR     │              │
│  │ SERVICE          │        │ SERVICE          │              │
│  │ (FastAPI)        │        │ (Python SQS)     │              │
│  │ Port: 8000       │        │ Worker           │              │
│  │ HTTP Endpoint    │        │ Long-polls SQS   │              │
│  └────────┬─────────┘        └────────┬─────────┘              │
│           │                           │                        │
│           │ Zoho Webhooks             │ SQS Messages           │
│           │ (Ticket events)           │ (Intent classification)│
│           │                           │                        │
│           └───────────┬───────────────┘                        │
│                       │                                        │
│                       ↓                                        │
│          ┌────────────────────────┐                            │
│          │ PostgreSQL Database    │                            │
│          │ - tickets              │                            │
│          │ - conversations        │                            │
│          │ - airline_config       │                            │
│          │ - boarding_passes      │                            │
│          └────────────────────────┘                            │
│                       │                                        │
│                       ↓                                        │
│          ┌────────────────────────┐                            │
│          │ DynamoDB (Cache)       │                            │
│          │ - conversation_history │                            │
│          │ - LLM context (45 TTL) │                            │
│          └────────────────────────┘                            │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│                 BOARDING PASS AUTOMATION                        │
│                                                                 │
│  ┌──────────────────┐     ┌──────────────────┐                │
│  │ SCHEDULER        │     │ AUTOMATION       │                │
│  │ SERVICE          │     │ SERVICE (Node.js)│                │
│  │ (Python)         │     │ Browser Control  │                │
│  │ Every 5 min      │     │ Puppeteer        │                │
│  └────────┬─────────┘     └────────┬─────────┘                │
│           │                        │                          │
│           │ Query DB               │ Poll SQS                │
│           │ (eligible bookings)    │ (messages from)         │
│           │                        │ Scheduler               │
│           └────────┬───────────────┘                          │
│                    │                                          │
│                    ↓                                          │
│         ┌──────────────────────┐                              │
│         │ AWS SQS Queue        │                              │
│         │ - Low priority       │                              │
│         │ - High priority      │                              │
│         │ (Boarding pass reqs) │                              │
│         └──────────────────────┘                              │
│                    │                                          │
│                    ↓                                          │
│         ┌──────────────────────┐                              │
│         │ AWS S3 Bucket        │                              │
│         │ - Boarding PDFs      │                              │
│         └──────────────────────┘                              │
│                    │                                          │
│                    ↓                                          │
│         ┌──────────────────────┐                              │
│         │ AWS SES              │                              │
│         │ - Success emails     │                              │
│         │ - Failure alerts     │                              │
│         └──────────────────────┘                              │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Service 1: Ingestion Service

**Language**: Python (FastAPI)  
**Runtime**: Uvicorn HTTP server (Port 8000)  
**Purpose**: Receive and authenticate Zoho Desk webhook events  
**Deployment**: ECS Fargate

### What It Does

```
Zoho Desk Event
    ↓
POST /webhook/zoho-desk
    ↓
Verify JWT signature (RS256)
    ↓
Authenticate via X-ZDesk-JWT header
    ↓
Route event to handler
    ↓
Extract and process
```

### Key Files

| File | Purpose |
|------|---------|
| `main.py` | FastAPI app, CORS middleware |
| `routers/webhooks.py` | `POST /webhook/zoho-desk` endpoint |
| `deps.py` | JWT dependency - extracts & verifies token |
| `services/jwt_verifier.py` | RS256 verification, JWKS caching |
| `services/webhook_handler.py` | Event routing & field extraction |
| `ZDeskKeys.json` | Local JWKS cache (auto-updated) |

### Events Handled

1. **Ticket_Add** - New ticket created
   - Extract: ticket ID, subject, contact, first thread content
   
2. **Ticket_Thread_Add** - Customer reply on ticket
   - Extract: thread, direction, author

### Business Logic

Both handlers have `# TODO` markers for:
- Database writes
- Notifications
- AI pipeline triggers

### Configuration (.env)

```bash
ZOHO_DESK_API_KEY=xxx
ZOHO_DESK_ORG_ID=60068647019
WEBHOOK_SECRET=xxx
```

### Endpoints

- `GET /` - Health/version
- `GET /health` - Health check
- `POST /webhook/zoho-desk` - Zoho webhook receiver
- `GET /webhook/health` - Webhook sub-health

---

## Service 2: Orchestrator Service

**Language**: Python (aioboto3, SQLAlchemy, Bedrock)  
**Runtime**: Long-running SQS worker  
**Purpose**: Process boarding pass requests via SQS queue  
**Deployment**: ECS Fargate

### What It Does

```
SQS Message arrives
    ↓
Long-poll SQS queue
    ↓
Receive message
    ↓
Intent Classification (LLM)
    ↓
Entity Extraction (LLM)
    ↓
Flight Search or Reply Generation
    ↓
Store in DynamoDB conversation cache
    ↓
Send to Automation Service (or process directly)
```

### Key Files

| File | Purpose |
|------|---------|
| `app/poller.py` | Main SQS consumer loop |
| `app/services/sqs_consumer/` | Per-message pipeline |
| `app/db/models/` | SQLAlchemy models |
| `alembic/` | Database migrations |
| `Dockerfile` | Multi-stage Fargate image |

### Key Components

#### 1. SQS Consumer
```python
while True:
    messages = sqs.receive_message()
    for msg in messages:
        process_message(msg)  # Intent → Entity → Action
```

#### 2. Conversation Cache (DynamoDB)
- Table: `uniglobe_conversations`
- PK: `ticket_id`
- SK: `turn_ts`
- TTL: 45 days
- Stores LLM context for follow-ups

#### 3. Pipeline Stages
1. **Intent Classification** - What is the user asking?
2. **Entity Extraction** - Extract PNR, passenger names, etc.
3. **Flight Search** - Search flights if needed
4. **Reply Generation** - Generate response to customer

#### 4. Database (PostgreSQL)
```sql
CREATE TABLE airline_tickets (
    id, booking_id, pnr, airline, status
);

CREATE TABLE boarding_passes (
    id, ticket_id, pnr, airline, status, s3_url
);

CREATE TABLE zoho_ticket (
    id, ticket_id, category, status
);
```

#### 5. Migration Management
```bash
alembic upgrade head
# Atomic - advisory lock prevents concurrent runs
```

### Configuration (.env)

```bash
DATABASE_URL=postgresql://...
ZOHO_DESK_CLIENT_ID=xxx
ZOHO_DESK_REFRESH_TOKEN=xxx
ZOHO_DESK_ORG_ID=60068647019

# DynamoDB
DYNAMODB_TABLE=uniglobe_conversations

# SQS
SQS_INBOX_QUEUE=https://sqs.ap-south-2.amazonaws.com/.../inbox
SQS_BOARDING_PASS_QUEUE=https://...

# Bedrock (LLM)
AWS_REGION=ap-south-2
```

### Deployment Command

```bash
docker-compose up --build
# Or locally:
python -m app.poller
```

---

## Service 3: Ticket Resolver Service

**Language**: Python (SQS worker)  
**Runtime**: Long-running worker  
**Purpose**: Process ticket resolution events  
**Deployment**: ECS Fargate

### What It Does

```
SQS Ticket Event
    ↓
Fetch ticket details
    ↓
Validate employee/branch
    ↓
Update ticket status
    ↓
Notify Zoho
```

### Key Files

| File | Purpose |
|------|---------|
| `app/poller.py` | Main SQS consumer |
| `app/services/sqs_consumer.py` | Per-message processing |
| `app/services/employee_validator.py` | Validate employee |

### Database Models (Read/Write copies)

- `airline_ticket`
- `boarding_pass`
- `employee`
- `branch`

**Note**: Orchestrator owns migrations; Ticket Resolver uses copies only

### Configuration

```bash
DATABASE_URL=postgresql://...
SQS_TICKET_QUEUE=https://sqs.ap-south-2.amazonaws.com/.../tickets
```

---

## Service 4: Boarding Pass Automation

This is split into 3 parts:

### 4A. Boarding Pass Scheduler Service

**Language**: Python  
**Runtime**: Continuous loop (every 5 minutes)  
**Purpose**: Query DB for eligible bookings → Send SQS messages  
**Deployment**: ECS Fargate (or EC2)

**What it does**:
```python
while True:
    # 1. Query DB for eligible bookings
    rows = db.query("""
        SELECT * FROM boarding_passes 
        WHERE status = 'eligible'
    """)
    
    # 2. Group by PNR
    for row in rows:
        bookings[row.pnr].passengers.append(row.passenger)
    
    # 3. Send SQS message per booking
    for booking in bookings:
        sqs.send_message(booking)
    
    time.sleep(300)  # 5 minutes
```

**Output Message**:
```json
{
  "pnr": "R56EFY",
  "airline": "indigo",
  "passengers": [
    { "ticket_id": "2547893", "full_name": "...", "email": "..." }
  ]
}
```

### 4B. SQS Consumer (Node.js)

**Language**: Node.js  
**Runtime**: Long-running process  
**Purpose**: Poll SQS → Extract ticketId → Call runBooking()  
**File**: `Automation/src/sqs-consumer-service.js`

**What it does**:
```javascript
const processor = new SQSProcessor(automationRunner);

async function automationRunner(params) {
  // params = message from SQS
  const ticketId = params.passengersArray[0].ticket_id;
  
  const result = await runBooking({
    airline: params.airline,
    pnr: params.pnr,
    ticketId,           // ← Extracted for Zoho
    passengersArray: params.passengers,
    ...
  });
}

processor.startLowPriorityConsumer();  // Long-poll SQS
```

### 4C. Automation Service (Browser Control)

**Language**: Node.js (Puppeteer)  
**Runtime**: Called per booking  
**Purpose**: Open browser → Perform check-in → Download PDF  
**File**: `Automation/src/orchestrator.js`

**What it does**:
```javascript
async function runBooking({ ticketId, pnr, airline, passengers, ... }) {
  // 1. Launch browser
  const browser = await launchBrowser();
  
  // 2. Find booking & extract info
  await findBooking({ pnr, lastName });
  
  // 3. Check in
  await checkIn({ passengers, mobile, email });
  
  // 4. Download boarding pass
  await downloadBoardingPass();
  
  // 5. Upload to S3
  const s3Url = await uploadToS3();
  
  // 6. Update Zoho ticket
  if (ticketId) {
    await associateTag(ticketId, 'boarding-pass-downloaded');
  }
  
  // 7. Send email
  await emailService.sendSuccessNotification({
    ticketId, pnr, s3Url, ...
  });
  
  // 8. Close browser
  await browser.close();
}
```

---

## Complete Message Flow

```
┌─────────────────────────────────────────────────────────────┐
│ 1. INGESTION SERVICE receives Zoho webhook                 │
└──────────────────┬──────────────────────────────────────────┘
                   │
                   ↓
        ┌────────────────────────┐
        │ Verify JWT signature   │
        │ Extract ticket info    │
        │ Route to handler       │
        └────────────┬───────────┘
                     │
                     ↓
        ┌────────────────────────┐
        │ TODO: Handle event     │
        │ (Write to DB, etc)     │
        └────────────────────────┘
                     │
                     ↓
    ┌─────────────────────────────────────┐
    │ 2. ORCHESTRATOR SERVICE             │
    │    Processes LLM pipeline           │
    │    (Intent → Entity → Flight search)│
    └──────────────┬──────────────────────┘
                   │
                   ↓
        ┌────────────────────────────┐
        │ Determine: Need boarding   │
        │ pass download?             │
        └────────────┬───────────────┘
                     │ YES
                     ↓
        ┌────────────────────────────┐
        │ Extract: pnr, passenger    │
        │ Write to boarding_passes   │
        │ Set status='eligible'      │
        └────────────────────────────┘
                     │
                     ↓
    ┌──────────────────────────────────────┐
    │ 3. SCHEDULER SERVICE                 │
    │    Runs every 5 minutes              │
    │    Query: status='eligible'          │
    │    Send: SQS messages                │
    └──────────────┬───────────────────────┘
                   │
                   ↓
        ┌────────────────────────┐
        │ SQS Queue (low pri)    │
        │ {pnr, airline, ticket} │
        └────────────┬───────────┘
                     │
                     ↓
    ┌──────────────────────────────────────┐
    │ 4. AUTOMATION SERVICE                │
    │    SQS Consumer polls                │
    │    Extract ticketId                  │
    │    Call runBooking()                 │
    └──────────────┬───────────────────────┘
                   │
            ┌──────┴──────┐
            ↓             ↓
       ✅ SUCCESS    ❌ FAILURE
            │             │
            ├─→ Tag Zoho
            ├─→ Update DB
            ├─→ Send Email
            ├─→ Upload S3
            └─→ Close browser
```

---

## Environment Variables Summary

### Ingestion Service
```bash
ZOHO_DESK_API_KEY
ZOHO_DESK_ORG_ID
WEBHOOK_SECRET
```

### Orchestrator Service
```bash
DATABASE_URL
ZOHO_DESK_CLIENT_ID
ZOHO_DESK_REFRESH_TOKEN
ZOHO_DESK_ORG_ID
SQS_INBOX_QUEUE
DYNAMODB_TABLE
AWS_REGION
```

### Boarding Pass Scheduler
```bash
DATABASE_URL
AWS_REGION
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
SQS_LOW_PRIORITY_QUEUE_URL
```

### Automation Service
```bash
AWS_REGION
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
SQS_LOW_PRIORITY_QUEUE_URL
SQS_HIGH_PRIORITY_QUEUE_URL
ZOHO_DESK_CLIENT_ID
ZOHO_DESK_REFRESH_TOKEN
ZOHO_DESK_ORG_ID
SES_FROM_ADDRESS
SES_TRIAGE_RECIPIENTS
SES_SYSTEM_ALERT_RECIPIENTS
```

---

## Current Status

| Service | Running? | Purpose |
|---------|----------|---------|
| Ingestion | ✗ | Needs Zoho webhook trigger |
| Orchestrator | ✗ | Needs tickets in SQS queue |
| Scheduler | ✗ | Needs to query eligible bookings |
| Automation | ✅ | Works with `npm run checkin-from-users` |

---

## To Enable Full Flow

1. **Start Ingestion Service**
   ```bash
   cd "Ingestion service"
   docker-compose up --build
   ```

2. **Start Orchestrator Service**
   ```bash
   cd "Orchestrator service"
   docker-compose up --build
   ```

3. **Start Scheduler Service**
   ```bash
   cd "Boarding Pass Scheduler Service"
   python main.py
   ```

4. **Start Automation Consumer**
   ```bash
   cd "Automation"
   npm run sqs-consumer
   ```

5. **Create test booking in DB with status='eligible'**

6. **Scheduler sends SQS message** (5 min)

7. **Automation processes from queue**

---

## Summary

✅ **Ingestion**: Receives Zoho webhooks (FastAPI)  
✅ **Orchestrator**: Processes NLU pipeline (Python SQS worker)  
✅ **Scheduler**: Queries DB → Sends SQS (Python loop)  
✅ **Automation**: Polls SQS → Runs browser automation (Node.js)  
✅ **Database**: PostgreSQL for persistence  
✅ **Cache**: DynamoDB for conversation history  
✅ **Email**: SES for notifications  

All services are **built** but need to be **orchestrated** together!

