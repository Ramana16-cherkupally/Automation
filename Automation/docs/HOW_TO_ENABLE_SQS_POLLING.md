# 🔄 How to Enable SQS Polling

## Current State
```
npm run checkin-from-users
    ↓
user.json
    ↓
Direct runBooking()
    ❌ NO SQS polling
```

## Target State
```
SQS Queue (messages waiting)
    ↓
SQS Consumer Service (running)
    ↓
Long-polls queue every second
    ↓
Receives message
    ↓
Extracts ticketId
    ↓
Calls runBooking()
    ✅ SQS polling enabled
```

---

## Step-by-Step Setup

### Step 1: Verify Environment Variables

**File**: `Automation/.env`

Make sure these are configured:

```bash
# AWS Credentials (for SQS access)
AWS_REGION=ap-south-2
AWS_ACCESS_KEY_ID=YOUR_AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY=YOUR_AWS_SECRET_ACCESS_KEY

# SQS Queue URLs (messages come from here)
SQS_LOW_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/699519901521/uniglobe-dev-inbox-queue
SQS_HIGH_PRIORITY_QUEUE_URL=https://sqs.ap-south-2.amazonaws.com/699519901521/uniglobe-dev-boarding-pass-queue

# Zoho (for tagging tickets with ticketId from SQS)
ZOHO_DESK_CLIENT_ID=1000.CZB350YBJ4MHFE2MAC6GG6CO5VN0AZ
ZOHO_DESK_CLIENT_SECRET=b6a71a1dc096009b14cc636bf03f683f384ad4b485
ZOHO_DESK_REFRESH_TOKEN=1000.1f3579e4473d3d8ccfa3b5bed89d9233.58ddcb58de5da95bbe9b2315268120dc
ZOHO_DESK_ORG_ID=60068647019

# SES Email (for sending notifications)
SES_FROM_ADDRESS=sharath.chandra@phoebusai.com
SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com
SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com
```

✅ **Check**: All variables present?

---

### Step 2: Start SQS Consumer Service

**Instead of**:
```bash
npm run checkin-from-users
```

**Do this**:
```bash
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation
npm run sqs-consumer
```

**Expected output**:
```
🚀 SQS Consumer Service Initializing
AWS Region: ap-south-2
Low Priority Queue: ✓ Configured
High Priority Queue: ✓ Configured
Database: ✓ Configured

🔄 SQS Processor initialized — Starting queue consumers
📨 Starting LOW PRIORITY queue consumer
📨 Starting HIGH PRIORITY queue consumer

▶️ Waiting for messages...
```

---

### Step 3: Send Messages to SQS Queue

Now messages need to arrive in the queue. There are 3 ways:

#### Option A: Via Scheduler Service (Automatic - 5 min interval)

**Start Scheduler**:
```bash
cd "Boarding Pass Scheduler Service"
python main.py
```

**What happens**:
1. Every 5 minutes, scheduler queries database
2. Finds bookings with status='eligible'
3. Creates SQS message with:
   - pnr
   - airline
   - passengers[] (with ticket_id)
4. Sends to SQS_LOW_PRIORITY_QUEUE_URL

**Requirements**:
- PostgreSQL database running
- At least one booking in `boarding_passes` table with `status='eligible'`

**Create test booking**:
```sql
INSERT INTO boarding_passes (
  booking_id, pnr, airline, status, 
  created_at, updated_at
) VALUES (
  1, 'R56EFY', 'indigo', 'eligible',
  NOW(), NOW()
);
```

#### Option B: Manual Python Script (One-time)

**Create**: `test_sqs_message.py`

```python
import json
import boto3

sqs = boto3.client(
    'sqs',
    region_name='ap-south-2',
    aws_access_key_id='YOUR_KEY_ID',
    aws_secret_access_key='YOUR_SECRET'
)

message = {
    "booking_id": "12345",
    "pnr": "R56EFY",
    "airline": "indigo",
    "lastName": "AELUGANI",
    "requestor": {
        "name": "John Doe",
        "email": "john@example.com",
        "phone": "+91-9999999999"
    },
    "passengers": [
        {
            "ticket_id": "2547893",      # ← Zoho ticket ID
            "full_name": "MR OMPRAKASH",
            "phone": "+91-8888888888",
            "email": "sunil@klnminerals.com"
        }
    ]
}

sqs.send_message(
    QueueUrl='https://sqs.ap-south-2.amazonaws.com/699519901521/uniglobe-dev-inbox-queue',
    MessageBody=json.dumps(message)
)

print("✅ Message sent to SQS")
```

**Run**:
```bash
python test_sqs_message.py
```

#### Option C: AWS Console

1. Go to AWS SQS Console
2. Select queue: `uniglobe-dev-inbox-queue`
3. Click "Send Message"
4. Paste message body (JSON from above)
5. Click "Send Message"

---

### Step 4: Monitor SQS Consumer Logs

While running, you should see:

**Waiting for message**:
```
📨 Polling SQS queue...
(no messages yet)
```

**Message received**:
```
▶️ Starting automation for SQS message
  airline: indigo
  pnr: R56EFY
  passengerCount: 1
  primaryPassenger: MR OMPRAKASH

📧 All passenger emails mapped correctly to individual parameters
  passenger 1: MR OMPRAKASH (sunil@klnminerals.com)
```

**Automation running**:
```
✅ Automation completed successfully
  result: success
  totalSuccess: 1
  totalFailed: 0
```

**Result**: 
- ✅ Zoho ticket tagged
- ✅ Boarding pass downloaded
- ✅ PDF uploaded to S3
- ✅ Email sent to triage team
- ✅ Database updated

---

## Complete Setup Checklist

### Before Starting SQS Consumer

- [ ] `.env` has all variables (AWS credentials, SQS URLs, Zoho config, SES config)
- [ ] AWS credentials are valid and have SQS permissions
- [ ] SQS queue URLs are correct (check in AWS console)
- [ ] Zoho credentials work (test with `curl`)
- [ ] SES email verified in AWS SES console
- [ ] Browser automation works (test with `npm run checkin-from-users` once)

### Starting SQS Consumer

- [ ] Terminal 1: Start SQS Consumer
  ```bash
  npm run sqs-consumer
  ```
  
- [ ] Terminal 2: Send test message (or start Scheduler)
  ```bash
  # Option A: Run scheduler
  cd "Boarding Pass Scheduler Service"
  python main.py
  
  # Option B: Send manual message
  python test_sqs_message.py
  ```

- [ ] Terminal 3: Watch logs
  ```bash
  # Or just watch console output from Terminal 1
  ```

### Expected Results

```
Terminal 1 (SQS Consumer):
▶️ Starting automation for SQS message
  pnr: R56EFY
  airline: indigo
  passengerCount: 1

[Browser opens] 
[Check-in happens]
[PDF downloaded]
[Email sent]

✅ Automation completed successfully
```

---

## Troubleshooting

### Error: "Cannot find module 'aws-sdk'"

**Fix**:
```bash
cd Automation
npm install aws-sdk
```

### Error: "InvalidCredentialException"

**Check**:
```bash
# 1. AWS credentials in .env
echo $AWS_ACCESS_KEY_ID
echo $AWS_SECRET_ACCESS_KEY

# 2. AWS CLI credentials (if using AWS CLI)
aws sts get-caller-identity
```

### Error: "Queue not found"

**Check**:
```bash
# 1. Queue URL is correct
# 2. Region matches (ap-south-2)
# 3. Queue exists in AWS console
```

### Error: "No messages received after 1 hour"

**Reasons**:
1. Scheduler not running
2. No eligible bookings in database
3. Queue is empty
4. Consumer not polling (check logs)

**Fix**:
- Start Scheduler: `cd "Boarding Pass Scheduler Service" && python main.py`
- Or send manual message: `python test_sqs_message.py`

---

## Side-by-Side Comparison

### Before (npm approach)
```bash
npm run checkin-from-users

Logs:
  Reading user.json
  Starting automation
  ✅ Check-in successful
  ❌ No Zoho tagging
  ❌ No ticketId
```

### After (SQS approach)
```bash
npm run sqs-consumer

Logs:
  Polling SQS queue...
  ▶️ Message received: R56EFY
  Extracting ticketId: 2547893
  Starting automation
  ✅ Check-in successful
  ✅ Zoho tagged with: boarding-pass-downloaded
  ✅ Email sent to: ssitaiagent@gmail.com
  ✅ Database updated
```

---

## What Happens Behind Scenes

```javascript
// sqs-consumer-service.js

const processor = new SQSProcessor(automationRunner);

// Start long-polling SQS
processor.startLowPriorityConsumer();
  ↓
// Every 1-2 seconds
sqs.receiveMessage({
  QueueUrl: SQS_LOW_PRIORITY_QUEUE_URL,
  MaxNumberOfMessages: 10,
  WaitTimeSeconds: 20  // Long-poll timeout
})
  ↓
// If message exists
const params = JSON.parse(message.Body);
  {
    pnr: "R56EFY",
    airline: "indigo",
    passengers: [
      { ticket_id: "2547893", ... }
    ]
  }
  ↓
// Extract ticketId from first passenger
const ticketId = params.passengersArray[0].ticket_id;
  ↓
// Call automation with ticketId
await runBooking({
  ticketId,      // ← Now available for Zoho!
  pnr,
  airline,
  passengersArray,
  ...
})
  ↓
// Inside runBooking()
if (ticketId) {
  await associateTag(ticketId, 'boarding-pass-downloaded');
  await emailService.sendSuccessNotification({ ... });
  await updateBoardingPassSuccess(ticketId, ...);
}
```

---

## Summary

✅ **Step 1**: Verify .env has all variables  
✅ **Step 2**: Run `npm run sqs-consumer` instead of checkin-from-users  
✅ **Step 3**: Send messages via Scheduler (auto) or manual script  
✅ **Step 4**: Watch logs for success/failure  

**Result**: 
- ticketId extracted from SQS message
- Zoho tickets get tagged
- Emails sent
- Database updated
- Full automation pipeline active

