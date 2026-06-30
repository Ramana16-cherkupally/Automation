# 🤖 Complete Automatic Workflow

## How Everything Runs Automatically (No Manual Steps)

---

## The Full Automated Pipeline

```
┌──────────────────────────────────────────────────────────────────┐
│ STEP 1: DATABASE (PostgreSQL)                                    │
│                                                                  │
│ You insert booking (ONE TIME):                                  │
│ INSERT INTO boarding_passes (pnr, airline, status)              │
│ VALUES ('R56EFY', 'indigo', 'eligible');                        │
│                                                                  │
│ Status: eligible = Ready for automation                         │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [SCHEDULER WAITS FOR TIME]
                                   │
                    ⏰ [EVERY 5 MINUTES AUTOMATICALLY]
                                   │
┌──────────────────────────────────┴───────────────────────────────┐
│ STEP 2: SCHEDULER SERVICE (Python - main.py)                    │
│                                                                  │
│ Runs automatically every 5 minutes:                             │
│                                                                  │
│ while True:                                                     │
│     # Query database                                            │
│     SELECT * FROM boarding_passes WHERE status='eligible'       │
│     # Found 1 booking: R56EFY                                  │
│                                                                  │
│     # Create SQS message                                        │
│     message = {                                                 │
│       "pnr": "R56EFY",                                         │
│       "airline": "indigo",                                     │
│       "passengers": [                                           │
│         { "ticket_id": "2547893", ... }                       │
│       ]                                                         │
│     }                                                           │
│                                                                  │
│     # Send to SQS                                              │
│     send_to_low_queue(message)                                 │
│                                                                  │
│     # Wait 5 minutes                                            │
│     time.sleep(300)                                             │
│                                                                  │
│ Output: "Queued booking R56EFY | 1 passenger(s)"              │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [MESSAGE IN QUEUE - AUTOMATICALLY]
                                   │
┌──────────────────────────────────┴───────────────────────────────┐
│ STEP 3: AWS SQS QUEUE (Cloud Storage)                           │
│                                                                  │
│ Message sitting in queue:                                       │
│ {                                                               │
│   "pnr": "R56EFY",                                             │
│   "airline": "indigo",                                         │
│   "passengers": [                                               │
│     { "ticket_id": "2547893", ... }                           │
│   ]                                                             │
│ }                                                               │
│                                                                  │
│ Status: Waiting to be consumed                                 │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [CONSUMER POLLING - AUTOMATICALLY]
                                   │
                    ⏰ [EVERY 1-2 SECONDS AUTOMATICALLY]
                                   │
┌──────────────────────────────────┴───────────────────────────────┐
│ STEP 4: SQS CONSUMER (Node.js - npm start)                      │
│                                                                  │
│ Running continuously:                                           │
│                                                                  │
│ while (true) {                                                  │
│     // Poll SQS every 1-2 seconds                             │
│     messages = sqs.receiveMessage({                            │
│       QueueUrl: SQS_LOW_PRIORITY_QUEUE_URL,                   │
│       MaxNumberOfMessages: 1,                                  │
│       WaitTimeSeconds: 20                                      │
│     });                                                         │
│                                                                  │
│     if (messages.length > 0) {                                 │
│         // Found message!                                      │
│         message = messages[0];                                 │
│         console.log('✓ Received message: R56EFY');            │
│                                                                  │
│         // Extract ticketId                                    │
│         ticketId = message.passengers[0].ticket_id;           │
│         // ticketId = "2547893"                                │
│                                                                  │
│         // Call automation                                     │
│         await runBooking({                                     │
│           ticketId,    // ← For Zoho tagging                  │
│           pnr,                                                  │
│           airline,                                              │
│           passengers,                                           │
│           ...                                                   │
│         });                                                      │
│     }                                                            │
│ }                                                                │
│                                                                  │
│ Output: "▶️ Starting automation for SQS message"               │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [BROWSER OPENS - AUTOMATICALLY]
                                   │
┌──────────────────────────────────┴───────────────────────────────┐
│ STEP 5: BROWSER AUTOMATION (orchestrator.js - runBooking)       │
│                                                                  │
│ Runs automatically:                                             │
│                                                                  │
│ async function runBooking({ticketId, pnr, ...}) {             │
│     // 1. Open browser                                         │
│     browser = await launchBrowser();                           │
│     page = await browser.newPage();                            │
│                                                                  │
│     // 2. Find booking                                         │
│     await findBooking({pnr: 'R56EFY', lastName: '...'});      │
│     console.log('✓ Booking found');                            │
│                                                                  │
│     // 3. Check in                                             │
│     await checkIn({passengers, mobile, email});               │
│     console.log('✓ Check-in successful');                      │
│                                                                  │
│     // 4. Download PDF                                         │
│     pdf = await downloadBoardingPass();                        │
│     console.log('✓ PDF downloaded');                           │
│                                                                  │
│     // 5. Upload to S3                                         │
│     s3Url = await uploadToS3(pdf);                            │
│     console.log('✓ S3 uploaded: ' + s3Url);                   │
│                                                                  │
│     // 6. Tag Zoho (AUTOMATIC - using ticketId)              │
│     if (ticketId) {                                            │
│         await associateTag(ticketId, 'boarding-pass-downloaded');│
│         console.log('✓ Zoho tagged: 2547893');                │
│     }                                                            │
│                                                                  │
│     // 7. Send email (AUTOMATIC)                              │
│     await emailService.sendSuccessNotification({               │
│         ticketId, pnr, s3Url, ...                             │
│     });                                                         │
│     console.log('✓ Email sent to ssitaiagent@gmail.com');     │
│                                                                  │
│     // 8. Update database (AUTOMATIC)                         │
│     await updateBoardingPassSuccess(ticketId, s3Url, ...);    │
│     console.log('✓ Database updated');                         │
│                                                                  │
│     // 9. Close browser                                        │
│     await browser.close();                                      │
│ }                                                                │
│                                                                  │
│ Output:                                                         │
│   ✓ Check-in successful                                        │
│   ✓ PDF downloaded                                             │
│   ✓ S3 uploaded                                                │
│   ✓ Zoho tagged                                                │
│   ✓ Email sent                                                 │
│   ✓ Database updated                                           │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [RESPONSES GENERATED - AUTOMATICALLY]
                                   │
┌──────────────────────────────────┴───────────────────────────────┐
│ STEP 6: AUTOMATIC RESPONSES (No manual action needed)           │
│                                                                  │
│ ✅ ZOHO DESK TICKET (AUTOMATIC):                                │
│    Ticket: 2547893                                              │
│    Tagged with: boarding-pass-downloaded                        │
│    Status: Complete                                             │
│                                                                  │
│ ✅ EMAIL (AUTOMATIC):                                           │
│    To: ssitaiagent@gmail.com                                    │
│    Subject: ✅ Boarding Pass Downloaded: R56EFY               │
│    Body: Passenger, PNR, S3 link, timestamp                   │
│    Status: Sent                                                 │
│                                                                  │
│ ✅ DATABASE (AUTOMATIC):                                        │
│    Table: boarding_passes                                       │
│    PNR: R56EFY                                                 │
│    Status: SUCCESS (was 'eligible')                            │
│    S3 URL: https://s3.../boarding-passes/R56EFY.pdf           │
│    Updated: YES                                                 │
│                                                                  │
│ ✅ S3 STORAGE (AUTOMATIC):                                      │
│    Bucket: uniglobe-audit                                       │
│    Key: boarding-passes/IndiGo/R56EFY/...pdf                  │
│    Status: Uploaded                                             │
│                                                                  │
└──────────────────────────────────┬───────────────────────────────┘
                                   │
                    [WAIT FOR NEXT CYCLE]
                                   │
                    ⏰ [5 MINUTES UNTIL NEXT SCHEDULER RUN]
                                   │
                                   ↓
        SCHEDULER SERVICE WAKES UP AGAIN (AUTOMATIC)
        ↓
        Queries database for NEW eligible bookings
        ↓
        Repeats process...
```

---

## Timeline View

```
TIME    SCHEDULER           CONSUMER            AUTOMATION          RESPONSES
────────────────────────────────────────────────────────────────────────────
0:00    ✓ Starts
        ✓ Queries DB
        ✓ Sends to SQS
                            ✓ Receives message
                            ✓ Calls runBooking()
                                                ✓ Opens browser
                                                ✓ Check-in
                                                ✓ Download PDF
                                                ✓ Upload S3
                                                ✓ Zoho tag      ← Tagged ✓
                                                ✓ Email          ← Email sent ✓
                                                ✓ DB update      ← DB updated ✓

0:01                                            ✓ Complete
                                                ✓ Close browser

5:00    ✓ Wakes up (automatically)
        ✓ Queries DB again
        ✓ Checks for NEW eligible (none found)
        ✓ Sleeps 5 more minutes

5:05    (waiting...)

...repeats every 5 minutes...
```

---

## What You Need to Do (ONE TIME)

### 1. Insert Test Booking
```sql
INSERT INTO boarding_passes 
(booking_id, pnr, airline, status, passengers)
VALUES 
(1, 'R56EFY', 'indigo', 'eligible', JSON data...);
```

---

### 2. Start Services (3 Terminals)

**Terminal 1: Scheduler Service**
```bash
cd "Boarding Pass Scheduler Service"
python main.py
```
⏰ Runs every 5 minutes automatically

**Terminal 2: SQS Consumer**
```bash
cd Automation
npm start
```
⏰ Polls every 1-2 seconds automatically

**Terminal 3: Monitor (Optional)**
```bash
tail -f Automation/logs/*/run.log
```
📊 Watch logs in real-time

---

## After That - EVERYTHING IS AUTOMATIC!

```
✓ Scheduler queries DB every 5 min     [AUTOMATIC]
✓ Scheduler sends SQS message          [AUTOMATIC]
✓ Consumer polls SQS every 1-2 sec     [AUTOMATIC]
✓ Consumer calls runBooking()          [AUTOMATIC]
✓ Browser opens & checks in            [AUTOMATIC]
✓ PDF downloads                        [AUTOMATIC]
✓ Zoho tagged                          [AUTOMATIC]
✓ Email sent                           [AUTOMATIC]
✓ Database updated                     [AUTOMATIC]

YOU DON'T TOUCH ANYTHING - JUST WATCH! 🤖
```

---

## Environment Variables (Automatic Configuration)

Your `.env` file contains all automatic settings:

```bash
# Database (for Scheduler to query)
DATABASE_URL=postgresql://...

# AWS (for SQS, S3, SES)
AWS_REGION=ap-south-2
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
SQS_LOW_PRIORITY_QUEUE_URL=...

# Zoho (for automatic tagging)
ZOHO_DESK_CLIENT_ID=...
ZOHO_DESK_REFRESH_TOKEN=...
ZOHO_DESK_ORG_ID=...

# Email (for automatic notifications)
SES_FROM_ADDRESS=...
SES_TRIAGE_RECIPIENTS=...
SES_SYSTEM_ALERT_RECIPIENTS=...
```

✅ **All configured = Automatic operation**

---

## How to Verify Automation is Working

### Check 1: Database Updated
```sql
SELECT pnr, status, s3_url FROM boarding_passes;
-- Should show: status='SUCCESS' and s3_url populated
```

### Check 2: Zoho Desk
```
Log into Zoho Desk
→ Find ticket 2547893
→ Check tags: should show 'boarding-pass-downloaded'
```

### Check 3: Email Received
```
Check: ssitaiagent@gmail.com inbox
→ Should have email:
   Subject: ✅ Boarding Pass Downloaded: R56EFY
   Body: Contains S3 link
```

### Check 4: S3 PDF Stored
```
AWS Console → S3
→ Bucket: uniglobe-audit
→ Key: boarding-passes/IndiGo/R56EFY/...pdf
→ File exists ✓
```

### Check 5: Logs
```bash
tail -f Automation/logs/*/run.log
-- Should show:
   ✓ Check-in successful
   ✓ Zoho Desk ticket tagged
   ✓ Success notification email sent
   ✓ Database updated
```

---

## Complete Flow Summary

| Stage | Trigger | Who | What | Response |
|-------|---------|-----|------|----------|
| 1 | Manual (one-time) | You | Insert booking (status='eligible') | DB updated |
| 2 | Every 5 min | Scheduler | Query DB, create SQS message | Message in queue |
| 3 | Every 1-2 sec | Consumer | Poll SQS, receive message | runBooking() called |
| 4 | Message received | Automation | Browser automation | PDF + S3 URL |
| 5 | PDF downloaded | System | Zoho tag + Email + DB update | All automatic |
| 6 | Every 5 min | Scheduler | Repeat | Loop continues |

✅ **Step 1 = Manual (one-time)**  
✅ **Steps 2-6 = AUTOMATIC (repeats every 5 minutes)**

---

## Summary

**You do**:
1. Insert booking once: `status='eligible'`
2. Start Scheduler Service once
3. Start Consumer Service once

**Everything else happens AUTOMATICALLY**:
- ✅ Queries database automatically
- ✅ Sends SQS messages automatically
- ✅ Polls queue automatically
- ✅ Runs automation automatically
- ✅ Tags Zoho automatically
- ✅ Sends emails automatically
- ✅ Updates database automatically
- ✅ Repeats every 5 minutes automatically

**ZERO MANUAL INTERVENTION NEEDED!** 🤖

