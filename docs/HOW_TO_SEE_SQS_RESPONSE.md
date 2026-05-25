# How to See SQS Response & Processing

Complete guide to monitor SQS messages and automation responses.

---

## 🔍 Method 1: Live Queue Monitoring (Real-time)

**See messages BEFORE and AFTER processing:**

```bash
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation

# Start SQS response monitor (shows messages in queue)
node monitor-sqs-response.js
```

**Output example:**
```
✅ [POLL #1] MESSAGES RECEIVED: 1
   Time: 18:05:23
   Queue remaining: 0

   ═══ MESSAGE 1 ═══
   MessageId: d8172688-cecb-4300-a766-f4196ed05cd4
   ReceiveCount: 1

   📦 BOOKING DATA:
      PNR: M9EUPZ
      Airline: INDIGO
      Booking ID: BOOKING-M9EUPZ-001
      Passengers: 1
        [1] Mr. VIJAY KUMAR - domops@uniglobesrisaitravel.com

   🔄 EXPECTED RESPONSE FLOW:
      1️⃣  SQS received & parsed
      2️⃣  Automation starts (openSite → findBooking → checkIn)
      3️⃣  Boarding pass downloaded
      4️⃣  S3 upload: s3://uniglobe-audit/boarding-passes/indigo/M9EUPZ/VIJAY_KUMAR.pdf
      5️⃣  Zoho Desk tagged (status: boarding-pass-downloaded)
      6️⃣  Message deleted from queue ✓
```

---

## 🚀 Method 2: Full Automation with SQS Consumer (Processes Messages)

**Start the complete automation pipeline:**

### Terminal 1 - Run cleanup first:
```bash
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation
npm run cleanup
```

Output:
```
════════════════════════════════════════════
  🧹 PRE-AUTOMATION CLEANUP - MANDATORY
════════════════════════════════════════════

[1/4] 🔴 Killing all Chrome processes...
   ✅ Chrome processes: 0 (limit: 50)

[2/4] 🧹 Cleaning lighthouse temp directories...
   ✅ Lighthouse temp cleaned

[3/4] 📊 Checking system resources...
   Free RAM: 4096 MB (need: >= 2000 MB)

[4/4] ✅ Verifying automation directories...
   ✅ All directories ready

════════════════════════════════════════════
  ✅ PRE-AUTOMATION CLEANUP COMPLETE
════════════════════════════════════════════
```

### Terminal 2 - Start SQS Consumer:
```bash
npm start
```

Output:
```
[18:06:10] INFO: 🚀 SQS Consumer Service Initializing
    region: "ap-south-2"
    highPriorityQueue: "✓ Configured"
    lowPriorityQueue: "✓ Configured"

[18:06:10] INFO: 📨 Starting HIGH PRIORITY queue consumer
[18:06:10] INFO: 🚀 Starting low priority SQS consumer
[18:06:10] INFO: ✅ SQS Consumer Service STARTED - listening for messages...
```

### Terminal 3 - Monitor real-time logs:
```bash
# In a new terminal, watch automation logs as they process
cd C:\BoardingPassAutomation\uniglobe-srisaitravels\Automation

# Watch all logs
Get-Content logs/*/run.log -Wait -Tail 50 | ForEach-Object { Write-Host $_ }

# OR Windows-friendly:
powershell -Command "Get-Content logs/$(ls logs -Name | sort -Descending | select -First 1)/run.log -Wait -Tail 50"
```

---

## 📨 Method 3: Check Queue Status

**See messages in queue RIGHT NOW:**

```bash
node receive-sqs-messages.js
```

Output:
```
════════════════════════════════════════════════════════════
  RECEIVING SQS MESSAGES
════════════════════════════════════════════════════════════

1️⃣  Checking Queue Status

   📊 Messages in queue: 2

2️⃣  Receiving Messages from Queue

   📨 Received: 2 message(s)

   ═══ MESSAGE 1 ═══
   MessageId: 42d9cfc1-e2c3-416f-b616-36549e4ac497
   ReceiveCount: 2

   📦 BOOKING DATA:
      PNR: M9EUPZ
      Airline: indigo
      Booking ID: TEST-001
      Passengers: 1
        [1] Mr. Test Passenger - test@example.com
```

---

## 📊 Method 4: View Final Response & Results

**After messages are processed, check:**

### 1. Automation Logs
```bash
# View latest automation result
Get-ChildItem logs -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1 | Get-Content
```

**Look for:**
- ✅ `Automation completed successfully`
- S3 upload confirmation: `✓ s3-uploader: boarding pass uploaded successfully`
- Zoho tagging: `✓ Zoho Desk: Tagged boarding-pass-downloaded`
- Queue cleanup: `✓ Message deleted from queue`

### 2. S3 Upload Verification
```bash
# Check if boarding pass was uploaded
aws s3 ls s3://uniglobe-audit/boarding-passes/ --recursive --region ap-south-2
```

Output:
```
2026-05-20 18:06:32    156789 boarding-passes/indigo/M9EUPZ/VIJAY_KUMAR.pdf
```

### 3. Boarding Passes Folder
```bash
# Check local copies
Get-ChildItem -Path "Automation\data\boarding-passes\" -Filter "*.pdf"
```

### 4. Zoho Desk Integration
- Check Zoho Desk ticket: Should have tag `boarding-pass-downloaded` or `web-check-in-closed` depending on result

---

## 🔄 Complete SQS Response Flow Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                    SQS MESSAGE RECEIVED                      │
│  { pnr: "M9EUPZ", airline: "indigo", passengers: [...] }   │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│              STEP 1: PARSE & VALIDATE                        │
│  - Extract PNR, airline, passenger details                  │
│  - Validate required fields (first_name, last_name, email)  │
│  - Result: ✅ Message parsed successfully                   │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│              STEP 2: RUN AUTOMATION                          │
│  1. Open IndiGo website                                     │
│  2. Find booking (PNR lookup)                               │
│  3. Check-in passenger(s)                                   │
│  4. Download boarding pass                                  │
│  - Timeout: 5 minutes max per message                       │
│  - Retries: 3 attempts per stage                            │
└──────────────────────┬──────────────────────────────────────┘
                       │
                ┌──────┴──────┐
                │             │
               ✅ SUCCESS    ❌ FAILED
                │             │
                ▼             ▼
        ┌──────────────┐ ┌──────────────┐
        │ UPLOAD TO S3 │ │ KEEP IN QUEUE│
        │              │ │ FOR RETRY    │
        │ Result:      │ │              │
        │ s3://...pdf  │ │ Retry: 1/5   │
        └────┬─────────┘ └──────────────┘
             │
             ▼
        ┌──────────────────┐
        │ TAG ZOHO DESK    │
        │                  │
        │ boarding-pass-   │
        │ downloaded       │
        └────┬─────────────┘
             │
             ▼
        ┌──────────────────┐
        │ DELETE FROM QUEUE│
        │ ✓ SUCCESS        │
        │                  │
        │ Message removed  │
        │ from SQS         │
        └──────────────────┘
```

---

## 🎯 Quick Command Reference

| What to Do | Command |
|-----------|---------|
| Monitor queue | `node monitor-sqs-response.js` |
| Check messages in queue | `node receive-sqs-messages.js` |
| View latest logs | `Get-ChildItem logs -Recurse -File \| Sort-Object LastWriteTime -Descending \| Select-Object -First 1` |
| See automation response | `Get-Content logs/*/run.json` |
| Check S3 upload | `aws s3 ls s3://uniglobe-audit/boarding-passes/` |
| Start automation | `npm run cleanup && npm start` |

---

## ✅ Expected Response When Message Processed Successfully

**Automation Log:**
```
[2026-05-20 18:06:35] INFO: ✓ CHECK-IN COMPLETED SUCCESSFULLY
    pnr: "M9EUPZ"
    passenger: "Mr. VIJAY KUMAR"
    boardingPassPath: "data/boarding-passes/2026-05-20_18-06-35_indigo_M9EUPZ_VIJAY_KUMAR.pdf"

[2026-05-20 18:06:40] INFO: ✓ s3-uploader: boarding pass uploaded successfully
    s3Url: "s3://uniglobe-audit/boarding-passes/indigo/M9EUPZ/VIJAY_KUMAR.pdf"
    bucket: "uniglobe-audit"
    region: "ap-south-2"

[2026-05-20 18:06:42] INFO: ✓ Zoho Desk: Tagged boarding-pass-downloaded
    ticketId: "TK-M9EUPZ-001"
    tag: "boarding-pass-downloaded"

[2026-05-20 18:06:43] INFO: ✓ Message deleted from queue (all passengers processed)
    messageId: "d8172688-cecb-4300-a766-f4196ed05cd4"
```

**Result JSON:**
```json
{
  "ok": true,
  "totalSuccess": 1,
  "totalFailed": 0,
  "passengersDownloaded": 1,
  "checkInResults": [
    {
      "passengerName": "VIJAY KUMAR",
      "status": "success",
      "ticketId": "TK-M9EUPZ-001",
      "boardingPassPath": "data/boarding-passes/2026-05-20_18-06-35_indigo_M9EUPZ_VIJAY_KUMAR.pdf",
      "s3Url": "s3://uniglobe-audit/boarding-passes/indigo/M9EUPZ/VIJAY_KUMAR.pdf"
    }
  ]
}
```

---

## 🆘 Troubleshooting

| Issue | Solution |
|-------|----------|
| No messages showing in monitor | Check queue has messages: `node receive-sqs-messages.js` |
| Message in queue but not processing | Check SQS consumer running: `npm start` in Terminal 2 |
| S3 upload failed | Verify AWS credentials in .env file |
| Browser errors in logs | Run cleanup: `npm run cleanup` before starting |
| Message stuck in queue (retry count > 5) | Message moved to Dead Letter Queue - check sqs-dlq |

---

## Summary

**See SQS Response in 3 Steps:**

1. **Monitor queue** → `node monitor-sqs-response.js`
2. **Start automation** → `npm start` (after cleanup)
3. **Watch logs** → `Get-Content logs/*/run.log -Wait`

All responses are logged and stored in:
- **Automation logs:** `Automation/logs/[date]/run.log`
- **Automation results:** `Automation/logs/[date]/run.json`
- **Boarding passes:** `Automation/data/boarding-passes/`
- **S3 bucket:** `s3://uniglobe-audit/boarding-passes/{airline}/{pnr}/{passenger}.pdf`
