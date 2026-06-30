# 📨 SQS Message Structure - Complete Format

## What Goes INTO SQS (Scheduler sends)

### Original Message Format

```json
{
  "booking_id": "12345",
  "pnr": "R56EFY",
  "airline": "indigo",
  "lastName": "AELUGANI",
  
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
      "ticket_id": "2547893",           ← CRITICAL: Zoho ticket ID
      "first_name": "MR",
      "last_name": "OMPRAKASH AELUGANI",
      "phone": "+91-8888888888",
      "email": "sunil@klnminerals.com",
      "date_of_birth": "1990-01-15"
    },
    {
      "ticket_id": "2547894",
      "first_name": "MS",
      "last_name": "JANE SMITH",
      "phone": "+91-7777777777",
      "email": "jane@example.com",
      "date_of_birth": "1992-03-20"
    }
  ]
}
```

---

## What SQS Queue Holds (Raw Message)

### SQS Raw Message Format (AWS Internal)

```json
{
  "MessageId": "b9441e0a-6e93-48d0-85a9-495526a990b9",
  "ReceiptHandle": "AQEBKSru0SSpuG7yi+mBH95WZRoAOIJwl7TfajWeyAy/VPhczA...",
  "MD5OfBody": "1b952f2534d41f99fd87d6f02f2c8d39",
  "Body": "{\"booking_id\":\"12345\",\"pnr\":\"R56EFY\",...}",
  "Attributes": {
    "ApproximateReceiveCount": "0",
    "SentTimestamp": "1717038984999",
    "SenderId": "699519901521",
    "ApproximateFirstReceiveTimestamp": "1717038985000"
  }
}
```

---

## What Consumer RECEIVES (SQS Consumer logs)

### SQS Consumer Step-by-Step

**Step 1: Receive Message**
```
[INFO] sqs-consumer: SQS response received
{
  queue: "uniglobe-dev-inbox-queue",
  messagesReceived: 1,
  responseMetadata: {
    httpStatusCode: 200,
    requestId: "56bc7213-ecff-58cd-8ee6-10811ed5222e"
  }
}
```

**Step 2: Parse Message Body**
```
[INFO] sqs-consumer: received 1 message(s)
{
  count: 1,
  queue: "uniglobe-dev-inbox-queue"
}

[INFO] sqs-consumer: message[1] details
{
  index: 1,
  messageId: "b9441e0a-6e93-48d0-85a9-495526a990b9",
  receiptHandle: "AQEBKSru0SSpuG7yi+mBH95WZRoAOIJwl7TfajWeyAy/VPhczA...",
  bodyLength: 485
}

[INFO] sqs-processor: [STEP 1] Parsing message body
{
  messageId: "b9441e0a-6e93-48d0-85a9-495526a990b9",
  bodyLength: 485
}
```

**Step 3: Validate Message**
```
[INFO] sqs-consumer: parsed message body
{
  messageId: "b9441e0a-6e93-48d0-85a9-495526a990b9",
  keys: [
    "booking_id",
    "pnr",
    "airline",
    "lastName",
    "requestor",
    "flight",
    "passengers"
  ]
}

[INFO] sqs-processor: [STEP 1] ✓ Message parsed successfully
{
  messageId: "b9441e0a-6e93-48d0-85a9-495526a990b9",
  parsedFields: [
    "booking_id",
    "pnr",
    "airline",
    "lastName",
    "requestor",
    "flight",
    "passengers"
  ],
  booking_id: "12345",
  pnr: "R56EFY"
}
```

**Step 4: Extract Parameters**
```
[INFO] sqs-processor: [STEP 2] Validating required fields
{
  messageId: "b9441e0a-6e93-48d0-85a9-495526a990b9",
  requiredFields: [
    "booking_id",
    "pnr",
    "flight",
    "passengers"
  ]
}

[INFO] sqs-consumer: Building parameters for runBooking()
{
  airline: "indigo",
  pnr: "R56EFY",
  lastName: "AELUGANI",
  passenger: "MR OMPRAKASH AELUGANI",
  mobile: "+91-8888888888",
  email: "sunil@klnminerals.com",
  ticketId: "2547893",          ← EXTRACTED FOR ZOHO
  passengersArray: [
    {
      full_name: "MR OMPRAKASH AELUGANI",
      phone: "+91-8888888888",
      email: "sunil@klnminerals.com",
      ticket_id: "2547893"
    },
    {
      full_name: "MS JANE SMITH",
      phone: "+91-7777777777",
      email: "jane@example.com",
      ticket_id: "2547894"
    }
  ]
}
```

---

## What Goes OUT (Responses)

### Response 1: Zoho Desk (AUTOMATIC)

```javascript
// Called automatically
await associateTag(ticketId, 'boarding-pass-downloaded');

// Result in Zoho Desk:
{
  ticket_id: "2547893",
  tags_added: ["boarding-pass-downloaded"],
  timestamp: "2026-05-29T07:16:35.000Z",
  status: "SUCCESS"
}

// Console Log:
[INFO] sqs-consumer: ✓ Zoho Desk ticket tagged
{
  ticketId: "2547893",
  tags: "boarding-pass-downloaded",
  reason: "check-in successful"
}
```

### Response 2: Email (AUTOMATIC)

```javascript
// Called automatically
await emailService.sendSuccessNotification({
  pnr: 'R56EFY',
  passengerName: 'MR OMPRAKASH AELUGANI',
  customerEmail: 'sunil@klnminerals.com',
  s3Url: 'https://s3.amazonaws.com/boarding-passes/R56EFY.pdf',
  airline: 'indigo',
  runId: '2026-05-29_07-16-35_indigo_R56EFY',
  downloadedAt: '2026-05-29T07:16:35.000Z'
});

// Result email:
{
  from: "sharath.chandra@phoebusai.com",
  to: ["ssitaiagent@gmail.com"],
  subject: "✅ Boarding Pass Downloaded: R56EFY (MR OMPRAKASH AELUGANI)",
  body: {
    "Passenger": "MR OMPRAKASH AELUGANI",
    "PNR": "R56EFY",
    "Customer Email": "sunil@klnminerals.com",
    "Airline": "INDIGO",
    "Downloaded": "2026-05-29T07:16:35.000Z",
    "Run ID": "2026-05-29_07-16-35_indigo_R56EFY",
    "S3 Link": "https://s3.amazonaws.com/boarding-passes/R56EFY.pdf"
  },
  messageId: "0120019e7145298e-e10ddae9-8235-495b-9938-b23992031164",
  status: "SENT"
}

// Console Log:
[INFO] sqs-consumer: ✅ Success notification email sent
{
  messageId: "0120019e7145298e-e10ddae9-8235-495b-9938-b23992031164",
  recipients: ["ssitaiagent@gmail.com"],
  pnr: "R56EFY",
  passenger: "MR OMPRAKASH AELUGANI"
}
```

### Response 3: Database (AUTOMATIC)

```javascript
// Called automatically
await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);

// Result in PostgreSQL:
UPDATE boarding_passes SET
  status = 'SUCCESS',
  s3_url = 'https://s3.amazonaws.com/boarding-passes/R56EFY.pdf',
  s3_key = 'boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf',
  zoho_tag = 'boarding-pass-downloaded',
  updated_at = '2026-05-29T07:16:35.000Z',
  gate = '12A',
  boarding_time = '2026-06-01T09:45:00Z'
WHERE ticket_id = '2547893';

// Console Log:
[INFO] sqs-consumer: ✅ Database updated: boarding_passes status = SUCCESS
{
  ticketId: "2547893",
  s3_url: "https://s3.amazonaws.com/boarding-passes/R56EFY.pdf",
  gate: "12A",
  boardingTime: "2026-06-01T09:45:00Z"
}
```

### Response 4: S3 Storage (AUTOMATIC)

```javascript
// Called automatically
const s3Result = await uploadBoardingPassToS3(pdf);

// Result in AWS S3:
{
  bucket: "uniglobe-audit",
  key: "boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf",
  s3_url: "https://uniglobe-audit.s3.ap-south-2.amazonaws.com/boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf",
  file_size: 919166,
  content_type: "application/pdf",
  upload_status: "SUCCESS",
  etag: "\"a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6\"",
  last_modified: "2026-05-29T07:16:35.000Z"
}

// Console Log:
[INFO] sqs-consumer: ✓ PDF uploaded to S3
{
  s3_url: "https://uniglobe-audit.s3.ap-south-2.amazonaws.com/boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf",
  s3_key: "boarding-passes/IndiGo/R56EFY/MR Omprakash Aelugani.pdf"
}
```

---

## Complete Message Flow Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│ SCHEDULER (Python)                                              │
│ Creates message with:                                           │
│ - pnr: R56EFY                                                  │
│ - airline: indigo                                              │
│ - passengers[0].ticket_id: 2547893                            │
└───────────────────────┬─────────────────────────────────────────┘
                        │
                        ↓
        ┌───────────────────────────────┐
        │ AWS SQS Queue                 │
        │ (inbox-queue)                 │
        │                               │
        │ Message waiting...            │
        └───────────────┬───────────────┘
                        │
                        ↓
┌─────────────────────────────────────────────────────────────────┐
│ CONSUMER (Node.js)                                              │
│ sqs.receiveMessage() returns:                                   │
│ {                                                               │
│   MessageId: "b9441e0a-...",                                  │
│   Body: "{json string}",                                       │
│   ReceiptHandle: "AQEBKSru0..."                               │
│ }                                                               │
│                                                                 │
│ Parses Body JSON:                                              │
│ {                                                               │
│   pnr: "R56EFY",                                              │
│   passengers: [{ticket_id: "2547893", ...}]                  │
│ }                                                               │
│                                                                 │
│ Extracts: ticketId = "2547893"                                │
│                                                                 │
│ Calls: runBooking({ticketId, pnr, ...})                      │
└───────────────────────┬─────────────────────────────────────────┘
                        │
                        ↓
        ┌───────────────────────────────┐
        │ Browser Automation            │
        │ (orchestrator.js)             │
        │                               │
        │ ✓ Opens browser               │
        │ ✓ Checks in                   │
        │ ✓ Downloads PDF               │
        │ ✓ Uploads to S3               │
        └───────────────┬───────────────┘
                        │
        ┌───────┬───────┴───────┬────────────┐
        ↓       ↓               ↓            ↓
    [Zoho]  [Email]        [Database]   [S3]
    Tagged  Sent to         Updated     PDF
    2547893 triage@         status=     stored
            gmail.com       SUCCESS
```

---

## Key Fields in SQS Message

### REQUIRED Fields

```json
{
  "booking_id": "12345",              ← Unique booking ID
  "pnr": "R56EFY",                   ← Booking reference
  "airline": "indigo",                ← Airline code
  "passengers": [                     ← At least 1 required
    {
      "ticket_id": "2547893",         ← CRITICAL: Zoho ticket ID
      "first_name": "MR",             ← First name (separate)
      "last_name": "OMPRAKASH",       ← Last name (separate)
      "email": "...",                 ← Passenger email
      "phone": "..."                  ← Passenger phone
    }
  ]
}
```

### OPTIONAL Fields

```json
{
  "lastName": "AELUGANI",             ← Booking last name
  "requestor": {
    "name": "...",
    "email": "...",
    "phone": "..."
  },
  "flight": {
    "flight_number": "6E-101",
    "departure_airport": "BLR",
    "arrival_airport": "DEL",
    "departure_time": "2026-06-01T10:00:00"
  }
}
```

---

## SQS Response Summary

### What You GET Back from SQS (Consumer receives)

| Field | Type | Example | Purpose |
|-------|------|---------|---------|
| **MessageId** | String | `b9441e0a-6e93-...` | Unique message identifier |
| **Body** | JSON String | `{pnr: "R56EFY", ...}` | The actual message content |
| **ReceiptHandle** | String | `AQEBKSru0SSpuG7...` | Used to delete message after processing |
| **Attributes** | Object | `{ApproximateReceiveCount: 0}` | Metadata about message |
| **MD5OfBody** | String | `1b952f2534d41f99...` | Checksum for message integrity |

### What You SEND Back (After processing)

```javascript
// Delete message from queue (marks as processed)
sqs.deleteMessage({
  QueueUrl: QUEUE_URL,
  ReceiptHandle: msg.ReceiptHandle
});

// Responses are automatic:
// - Zoho: Tag added ✓
// - Email: Sent ✓
// - Database: Updated ✓
// - S3: PDF stored ✓
```

---

## Real Example Flow

```
SCHEDULER SENDS:
{
  "pnr": "R56EFY",
  "airline": "indigo",
  "passengers": [{
    "ticket_id": "2547893",
    "first_name": "MR",
    "last_name": "OMPRAKASH"
  }]
}
  ↓
SQS HOLDS IT (waiting for consumer)
  ↓
CONSUMER RECEIVES:
{
  MessageId: "b9441e0a-...",
  Body: "{pnr: R56EFY, ...}",
  ReceiptHandle: "AQEBKSru0..."
}
  ↓
CONSUMER EXTRACTS:
ticketId = "2547893"
pnr = "R56EFY"
  ↓
AUTOMATION RUNS (Browser opens, checks in, downloads PDF)
  ↓
RESPONSES GENERATED (All automatic):
✓ Zoho Desk: Tag "boarding-pass-downloaded" added to ticket 2547893
✓ Email: Sent to ssitaiagent@gmail.com with S3 link
✓ Database: Status changed to SUCCESS, s3_url populated
✓ S3: PDF file uploaded and accessible
  ↓
CONSUMER DELETES MESSAGE FROM QUEUE:
sqs.deleteMessage({ReceiptHandle})
  ↓
QUEUE IS CLEAN ✓
```

---

## Summary

✅ **SQS Message Structure**:
- Input: JSON with pnr, airline, passengers, ticketId
- Output: Zoho tagged + Email sent + Database updated + S3 PDF

✅ **What Consumer Gets**:
- MessageId, Body (JSON), ReceiptHandle, Attributes

✅ **What Consumer Sends Back**:
- Automatic responses: Zoho + Email + Database + S3
- Delete message from queue

✅ **All Automatic After Consumer Receives** 🤖

