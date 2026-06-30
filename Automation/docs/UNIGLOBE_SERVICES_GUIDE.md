# Uniglobe — Complete Services Architecture

## System Overview

Uniglobe is a **4-service backend system** for automating airline boarding pass downloads from Zoho Desk support tickets.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          UNIGLOBE SYSTEM FLOW                            │
└─────────────────────────────────────────────────────────────────────────┘

1️⃣ INGESTION SERVICE (FastAPI HTTP Server)
   ├─ Receives Zoho Desk webhooks on port 8000
   ├─ Validates JWT signature from Zoho
   ├─ Extracts ticket data
   └─ Pushes to SQS queues
        │
        ↓
2️⃣ ORCHESTRATOR SERVICE (SQS Worker - Python)
   ├─ Reads from SQS inbox queue
   ├─ Classifies ticket intent (boarding pass request)
   ├─ Extracts flight details
   ├─ Pushes to Automation Service OR Replies queue
   └─ Stores conversation history in DynamoDB
        │
        ↓
3️⃣ AUTOMATION SERVICE (Node.js)
   ├─ Reads from SQS automation queue
   ├─ Launches browser & logs into airline
   ├─ Downloads boarding pass PDF
   ├─ Uploads to S3
   ├─ Pushes results to Results queue
   └─ Tags Zoho Desk ticket
        │
        ↓
4️⃣ TICKET RESOLVER SERVICE (SQS Worker - Python)
   ├─ Reads automation results
   ├─ Updates ticket status in Zoho
   ├─ Sends reply email to customer
   └─ Archives ticket
```

---

## 1️⃣ INGESTION SERVICE

**Purpose**: Entry point for all Zoho Desk events

### Tech Stack
- **Framework**: FastAPI (Python)
- **Runtime**: Uvicorn HTTP server
- **Port**: 8000
- **Authentication**: JWT (RS256)
- **Deployment**: ECS Fargate (always running)

### Key Files

| File | Purpose |
|------|---------|
| `main.py` | FastAPI app, CORS setup, route registration |
| `app/routers/webhooks.py` | `POST /webhook/zoho-desk` endpoint |
| `app/services/jwt_verifier.py` | Verify Zoho's JWT signature |
| `app/services/webhook_handler.py` | Extract event data, route to handlers |
| `app/deps.py` | Dependency: JWT verification |
| `app/config/settings.py` | Environment variables |
| `ZDeskKeys.json` | Cached Zoho public keys |

### API Endpoints

```
GET  /                   → Health check + version info
GET  /health             → Simple health check
POST /webhook/zoho-desk  → Receive Zoho webhooks (JWT required)
GET  /webhook/health     → Webhook endpoint health
```

### Event Flow

```
Zoho Desk sends webhook
      ↓
    Header: X-ZDesk-JWT (signed token)
      ↓
FastAPI receives request
      ↓
deps.py verifies JWT
      ├─ Decode JWT header to get kid
      ├─ Lookup public key in ZDeskKeys.json
      ├─ Re-fetch from Zoho if cache miss
      └─ Verify signature with RS256
      ↓
JWT valid ✅
      ↓
webhook_handler.py processes event
      ├─ Ticket_Add → New ticket created
      │   ├─ Extract: ticket_id, subject, contact, first message
      │   └─ Route to handler
      │
      └─ Ticket_Thread_Add → Customer reply
          ├─ Extract: thread, direction, author
          └─ Route to handler
      ↓
Push to SQS queue
      ↓
Orchestrator picks up message
```

### JWT Verification Process

```javascript
// Incoming request
{
  headers: {
    "X-ZDesk-JWT": "eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9.{payload}.{sig}"
  }
}

// Step 1: Decode (without verifying)
const header = jwt.decode(token, options: { complete: true });
const kid = header.kid;  // "123"

// Step 2: Get public key
const publicKey = ZDeskKeys[kid];  // From cached file or Zoho API
if (!publicKey) {
  // Cache miss - fetch from Zoho
  const keys = await fetch('https://desk.zoho.in/.well-known/jwks.json');
  ZDeskKeys[kid] = keys[kid];
}

// Step 3: Verify signature
const verified = jwt.verify(token, publicKey, { algorithms: ['RS256'] });
// ✅ JWT is valid
```

### Environment Variables

```bash
ENVIRONMENT=development
APP_NAME=Uniglobe Ingestion Service
APP_VERSION=1.0.0
ZOHO_DESK_API_KEY=your_api_key
ZOHO_DESK_ORG_ID=your_org_id
WEBHOOK_SECRET=your_secret
SQS_INBOX_QUEUE_URL=https://sqs.region.amazonaws.com/.../inbox
AWS_REGION=ap-south-1
```

### Running Locally

```bash
# Option 1: Docker (recommended)
cd "Ingestion service"
docker-compose up --build

# Option 2: Direct
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

---

## 2️⃣ ORCHESTRATOR SERVICE

**Purpose**: Process and classify boarding pass requests

### Tech Stack
- **Framework**: Python (SQS worker)
- **Runtime**: Long-running process
- **Database**: PostgreSQL (SQLAlchemy)
- **Cache**: DynamoDB
- **Deployment**: ECS Fargate

### Key Files

| File | Purpose |
|------|---------|
| `app/poller.py` | SQS long-polling loop |
| `app/services/sqs_consumer/` | Message processing pipeline |
| `app/services/conversation_store/` | DynamoDB conversation history |
| `app/db/` | SQLAlchemy models & sessions |
| `alembic/` | Database migrations |
| `main.py` | Entry point |

### Processing Pipeline

```
SQS Message Received
      ↓
1. Parse Message Body
   ├─ Extract ticket_id, contact, subject
   └─ Validate required fields
      ↓
2. Intent Classification
   ├─ LLM analyzes: "boarding pass request"?
   ├─ Extracts intent (booking, seat, boarding pass, etc.)
   └─ Confidence score
      ↓
3. Entity Extraction
   ├─ Flight details: Airline, PNR, date
   ├─ Passenger names
   ├─ Contact: email, phone
   └─ Seat preference
      ↓
4. Conversation History (DynamoDB)
   ├─ Store customer message (user turn)
   ├─ Store classified + extracted data (agent turn)
   ├─ TTL: 45 days
   └─ Used for follow-ups
      ↓
5. Decision
   ├─ Boarding pass request? → Push to Automation SQS
   │  (Contains: airline, pnr, passenger_names, email, phone)
   │
   └─ Reply needed? → Push to Replies SQS
      (Contains: ticket_id, message, recipient)
```

### DynamoDB Conversation Cache

```javascript
// Table: uniglobe_conversations
{
  ticket_id: "TICKET-123",           // Primary Key
  turn_ts: "2026-05-28T10:15:30Z",  // Sort Key (timestamp)
  ttl: 1748726400,                   // Expire in 45 days
  
  // User turn (customer message)
  role: "user",
  content: "My boarding pass is not showing, please help!",
  
  // Agent turn (classification + extraction)
  role: "agent",
  content: {
    intent: "boarding_pass_request",
    extracted: {
      airline: "indigo",
      pnr: "R56EFY",
      passengers: ["John Doe", "Jane Doe"],
      email: "john@example.com",
      phone: "9876543210"
    }
  }
}
```

### Key Features

**Multi-turn Conversation Memory**
- Stores entire ticket conversation history
- Each turn has timestamp (for context ordering)
- 45-day TTL (auto-delete old tickets)
- Used to understand context of follow-ups

**Automatic Retry**
- If automation fails → stored in Replies queue
- Orchestrator includes context from conversation
- Support team can see why it failed

**Flight Search Integration**
- If user asks "when does my flight leave?"
- Searches flight DB using extracted PNR
- Replies with flight details

### Running Locally

```bash
# Option 1: Docker
cd "Orchestrator service"
docker-compose up --build

# Option 2: Direct
pip install -r requirements.txt
python -m app.poller
```

### Database Setup

```bash
# Create DynamoDB table
aws dynamodb create-table \
  --table-name uniglobe_conversations \
  --attribute-definitions \
    AttributeName=ticket_id,AttributeType=S \
    AttributeName=turn_ts,AttributeType=S \
  --key-schema \
    AttributeName=ticket_id,KeyType=HASH \
    AttributeName=turn_ts,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST \
  --region ap-south-2

# Enable TTL
aws dynamodb update-time-to-live \
  --table-name uniglobe_conversations \
  --time-to-live-specification "Enabled=true, AttributeName=ttl" \
  --region ap-south-2
```

---

## 3️⃣ AUTOMATION SERVICE (Node.js)

**Purpose**: Download boarding passes from airline websites

### Tech Stack
- **Language**: Node.js
- **Browser**: Puppeteer (real browser evasion)
- **Storage**: AWS S3
- **Queue**: SQS
- **Deployment**: ECS Fargate

### Folder Structure

```
Automation/
├── src/
│   ├── config/              # users.json, airlines.json
│   ├── orchestrator.js      # Entry point
│   ├── sqs-consumer-service.js    # SQS listener
│   ├── services/
│   │   ├── sqs-processor.js       # Message handler
│   │   ├── s3-uploader.js         # S3 upload
│   │   ├── zoho-desk.js          # Zoho tagging
│   │   └── error-tags.js          # Error classification
│   ├── airlines/
│   │   └── indigo/         # IndiGo implementation
│   │       ├── index.js    # Main class
│   │       ├── steps/      # Extracted workflow steps
│   │       ├── interactions/
│   │       ├── strategies/
│   │       ├── page-utils/
│   │       ├── pdf-generation/
│   │       └── browser-setup/
│   └── utils/              # Logging, cleanup, etc.
├── logs/                   # Run logs
├── scripts/
│   └── checkin-from-users.js    # Manual test runner
└── FOREACH_LOOPS_GUIDE.md   # Multi-passenger loops explained
```

### Processing Flow

```
SQS Message
(airline, pnr, passenger1, mobile1, email1, passenger2, mobile2, email2, ...)
      ↓
SQS Consumer Service
      ├─ Map SQS format → automation format
      └─ Call runBooking()
      ↓
Orchestrator (src/orchestrator.js)
      ├─ Load airline class (IndiGo)
      ├─ Create new IndigoAirline instance
      └─ Call runBooking method
      ↓
Workflow Steps (Sequential)
      1. openSite()         → Launch browser, go to airline
      2. findBooking()      → Enter PNR, find booking
      3. checkIn()          → Select passenger, fill form
      4. downloadBoardingPass() → MULTI-PASSENGER LOOP
         ├─ Download passenger 1
         ├─ Return to form
         ├─ Download passenger 2
         └─ ... (repeat for all)
      ↓
Return Results
      {
        ok: true,
        totalSuccess: 2,
        totalFailed: 0,
        passengersDownloaded: 2,
        checkInResults: [
          { passengerName: "John", status: "success", ticketId: "T1" },
          { passengerName: "Jane", status: "success", ticketId: "T2" }
        ]
      }
      ↓
SQS Processor
      ├─ Per-passenger Zoho tagging
      ├─ Database status update
      └─ Delete message from queue
      ↓
COMPLETE ✅
```

### Multi-Passenger Loop

See [FOREACH_LOOPS_GUIDE.md](FOREACH_LOOPS_GUIDE.md) for detailed explanation.

**Quick summary**:
```javascript
for (let i = 0; i < passengersArray.length; i++) {
  // 1. Download passenger i's boarding pass
  await downloadForPassenger(passengersArray[i]);
  
  // 2. If more passengers exist, reset form
  if (i < passengersArray.length - 1) {
    await navigateToForm();
    await reEnterBookingDetails();
    await navigateToDownloadPage();
  }
}
```

### Environment Variables

```bash
# AWS
AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=xxx
AWS_SECRET_ACCESS_KEY=xxx

# SQS Queues
SQS_HIGH_PRIORITY_QUEUE_URL=https://sqs.region.amazonaws.com/.../high-priority
SQS_LOW_PRIORITY_QUEUE_URL=https://sqs.region.amazonaws.com/.../low-priority

# S3
S3_BUCKET=boarding-passes
S3_REGION=ap-south-1

# Zoho Desk
ZOHO_API_KEY=xxx
ZOHO_ORG_ID=xxx

# Database
DATABASE_URL=postgresql://user:pass@host/dbname
```

### Running Locally

```bash
# Manual test (one booking)
npm run checkin-from-users

# SQS consumer (listen for messages)
npm run sqs-consumer-service

# View logs
cat logs/2026-05-28_13-21-34_indigo_R56EFY/run.log
```

---

## 4️⃣ TICKET RESOLVER SERVICE

**Purpose**: Complete ticket resolution and customer notification

### Tech Stack
- **Framework**: Python (SQS worker)
- **Runtime**: Long-running process
- **Deployment**: ECS Fargate

### Key Responsibilities

```
Automation Results Received
      ↓
1. Update Zoho Ticket
   ├─ Boarding pass attached: Yes/No
   ├─ Passenger status: Success/Failed
   └─ Timestamp: Downloaded on [date]
      ↓
2. Send Customer Email
   ├─ Success case:
   │   "Your boarding pass has been generated.
   │    Download link: [S3 URL]"
   │
   └─ Failure case:
       "Unfortunately, we couldn't generate your 
        boarding pass. Error: [reason]. 
        Please try manually or contact airline."
      ↓
3. Archive Ticket
   ├─ Close ticket in Zoho
   ├─ Mark as resolved
   └─ Store for records
      ↓
COMPLETE ✅ (Customer has boarding pass)
```

### Processing Flow

```python
# Pseudo-code
while True:
    message = sqs_consumer.receive_message()
    
    results = message.body  # From automation service
    ticket_id = results.ticket_id
    
    # 1. Update Zoho ticket status
    zoho_api.update_ticket(
        ticket_id=ticket_id,
        status="resolved",
        attachments=results.boarding_passes,  # S3 URLs
        custom_field_boarding_pass_status=results.status
    )
    
    # 2. Send email to customer
    email.send(
        to=results.customer_email,
        subject=f"Your boarding pass for {results.pnr}",
        body=f"Download here: {results.s3_url}",
        attachments=[results.boarding_pass_pdf]
    )
    
    # 3. Mark ticket as resolved
    zoho_api.archive_ticket(ticket_id)
    
    # 4. Delete message from queue
    sqs_consumer.delete_message(message)
```

### Running Locally

```bash
cd "Ticket resolver service"
docker-compose up --build
```

---

## Complete System Diagram

```
┌──────────────────────────────────────────────────────────────────┐
│                    EXTERNAL SYSTEMS                              │
├──────────────────────────────────────────────────────────────────┤
│  Zoho Desk              AWS                      Airlines         │
│  ├─ Webhooks    ←→  ├─ SQS (inbox)         ←→  ├─ IndiGo        │
│  ├─ Tickets           ├─ SQS (automation)       ├─ Air India     │
│  └─ Replies           ├─ SQS (replies)          └─ Vistara       │
│                       ├─ S3 (boarding passes)                    │
│                       └─ DynamoDB (conversations)                │
└──────────────────────────────────────────────────────────────────┘
                            ↑
                            │
                            │ HTTP
                            ↓
┌──────────────────────────────────────────────────────────────────┐
│  INGESTION SERVICE (FastAPI)                                     │
│  ├─ Receive Zoho webhook                                         │
│  ├─ Verify JWT signature                                         │
│  ├─ Extract event data                                           │
│  └─ Push to SQS inbox                                            │
└──────────────────────────────────────────────────────────────────┘
                            ↓
                         SQS: inbox
                            ↓
┌──────────────────────────────────────────────────────────────────┐
│  ORCHESTRATOR SERVICE (Python)                                   │
│  ├─ Read SQS inbox messages                                      │
│  ├─ Classify intent (boarding pass request?)                     │
│  ├─ Extract flight details (airline, PNR)                        │
│  ├─ Store in DynamoDB conversation cache                         │
│  └─ Push to SQS automation or replies                            │
└──────────────────────────────────────────────────────────────────┘
         ↓ (boarding pass request)              ↓ (reply needed)
    SQS: automation                        SQS: replies
         ↓                                      ↓
┌──────────────────────────────────────────────────────────────────┐
│  AUTOMATION SERVICE (Node.js)        [Optional: Manual Reply]     │
│  ├─ Read SQS automation messages                                  │
│  ├─ Launch browser (Puppeteer)                                    │
│  ├─ Log into airline                                              │
│  ├─ Download boarding pass PDF                                    │
│  ├─ Upload to S3                                                  │
│  ├─ Return results (success/failure)                              │
│  └─ Push to SQS results                                           │
└──────────────────────────────────────────────────────────────────┘
                            ↓
                      SQS: results
                            ↓
┌──────────────────────────────────────────────────────────────────┐
│  TICKET RESOLVER SERVICE (Python)                                │
│  ├─ Read SQS results messages                                    │
│  ├─ Update Zoho ticket with boarding pass                        │
│  ├─ Send customer email with S3 link                             │
│  ├─ Archive ticket as resolved                                   │
│  └─ Delete message from queue                                    │
└──────────────────────────────────────────────────────────────────┘
                            ↓
                    COMPLETE ✅
                 (Customer has boarding pass)
```

---

## Service Dependencies

### Ingestion Service
- Depends on: Zoho Desk API
- Provides: SQS messages
- Needed by: Orchestrator

### Orchestrator Service
- Depends on: SQS, DynamoDB, PostgreSQL
- Provides: Automation + Replies messages
- Needed by: Automation + Ticket Resolver

### Automation Service
- Depends on: SQS, S3, Zoho Desk
- Provides: Boarding pass PDFs, Results
- Needed by: Ticket Resolver

### Ticket Resolver Service
- Depends on: SQS, Zoho Desk, Email service
- Provides: Completed tickets, Customer emails
- Needed by: None (final service)

---

## Deployment Architecture

```
AWS ECS Fargate (Orchestration)
├─ Ingestion Service Task
│  ├─ Memory: 512 MB
│  ├─ CPU: 256 (units)
│  └─ Count: 2 (always running)
│
├─ Orchestrator Service Task
│  ├─ Memory: 2 GB
│  ├─ CPU: 1024 (units)
│  └─ Count: 3 (scale based on SQS depth)
│
├─ Automation Service Task
│  ├─ Memory: 4-8 GB (for browsers)
│  ├─ CPU: 2048 (units)
│  └─ Count: 10-20 (scale based on queue)
│
└─ Ticket Resolver Service Task
   ├─ Memory: 1 GB
   ├─ CPU: 512 (units)
   └─ Count: 2 (always running)

AWS Simple Queue Service (SQS)
├─ inbox (high + low priority)
├─ automation (high + low priority)
├─ replies (general queue)
└─ results (results from automation)

AWS DynamoDB
└─ uniglobe_conversations (conversation cache)

AWS S3
└─ boarding-passes/ (PDF storage)
```

---

## Quick Reference

| Service | Language | Type | Queue In | Queue Out | Purpose |
|---------|----------|------|----------|-----------|---------|
| **Ingestion** | Python (FastAPI) | HTTP Server | - | inbox | Receive webhooks |
| **Orchestrator** | Python | SQS Worker | inbox | automation, replies | Classify + extract |
| **Automation** | Node.js | SQS Worker | automation | results | Download passes |
| **Ticket Resolver** | Python | SQS Worker | results | - | Complete tickets |

---

## Environment Setup

```bash
# Clone repo
git clone <repo>
cd Uniglobe

# Create .env files for each service
Ingestion\ service/.env
Orchestrator\ service/.env
Ticket\ resolver\ service/.env
Automation/.env

# All services need
AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=xxx
AWS_SECRET_ACCESS_KEY=xxx

# Run all services
docker-compose up --build

# Or run individually
cd "Ingestion service" && docker-compose up --build
cd "Orchestrator service" && docker-compose up --build
cd Automation && npm run sqs-consumer-service
cd "Ticket resolver service" && docker-compose up --build
```

