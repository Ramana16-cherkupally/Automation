# ✅ Success Email Details

When automation completes successfully, here's exactly what gets sent:

---

## Email Overview

| Property | Value |
|----------|-------|
| **Sent To** | `SES_TRIAGE_RECIPIENTS` from .env |
| **Sent From** | `SES_FROM_ADDRESS` from .env |
| **Format** | HTML (colored, formatted) |
| **When** | After boarding pass successfully downloaded |
| **Frequency** | One per passenger (multi-passenger gets multiple emails) |

---

## Email Subject

```
✅ Boarding Pass Downloaded: R56EFY (John Doe)
```

**Formula**: `✅ Boarding Pass Downloaded: {PNR} ({PASSENGER_NAME})`

---

## Email Body

### Email Header
```
✅ Boarding Pass Successfully Downloaded
```

### Details Section (Gray box)

```
Passenger: John Doe
PNR: R56EFY
Customer Email: john@example.com
Airline: INDIGO
Downloaded: 2026-05-28T10:15:30.000Z
Run ID: 2026-05-28_10-15-30_indigo_R56EFY
```

### Download Link Section

```
[View Boarding Pass on S3]  ← Clickable button
↓ Points to S3 URL
```

### Footer

```
This is an automated notification from Boarding Pass Automation System
```

---

## Data Passed to Email

**Parameters sent from orchestrator.js:**

```javascript
await emailService.sendSuccessNotification({
  pnr: 'R56EFY',                                    // ← Booking reference
  passengerName: 'John Doe',                        // ← Full name
  customerEmail: 'john@example.com',                // ← Customer contact
  s3Url: 'https://s3.amazonaws.com/boarding-passes/R56EFY.pdf',  // ← PDF link
  airline: 'indigo',                                // ← Airline code
  runId: '2026-05-28_10-15-30_indigo_R56EFY',      // ← Log reference
  downloadedAt: '2026-05-28T10:15:30.000Z'         // ← Timestamp
});
```

---

## 7 Data Points Included

### 1. Passenger Name
```
Data: John Doe
Use: Who the boarding pass is for
```

### 2. PNR (Booking Reference)
```
Data: R56EFY
Use: Identify the booking
Location: Email subject + body
```

### 3. Customer Email
```
Data: john@example.com
Use: Who to contact about this booking
```

### 4. Airline
```
Data: INDIGO
Use: Which airline's boarding pass
```

### 5. Download Timestamp
```
Data: 2026-05-28T10:15:30.000Z
Use: When it was generated
Format: ISO 8601 (international standard)
```

### 6. Run ID
```
Data: 2026-05-28_10-15-30_indigo_R56EFY
Use: Correlate with logs for debugging
Format: {DATE}_{TIME}_{AIRLINE}_{PNR}
Location: In details section for support team
```

### 7. S3 Download URL
```
Data: https://s3.amazonaws.com/boarding-passes/R56EFY.pdf
Use: Direct link to download boarding pass
Format: Clickable button in email
```

---

## Sample Email (Raw HTML)

```html
✅ Boarding Pass Successfully Downloaded

┌─────────────────────────────────────────────┐
│ Passenger: John Doe                         │
│ PNR: R56EFY                                 │
│ Customer Email: john@example.com            │
│ Airline: INDIGO                             │
│ Downloaded: 2026-05-28T10:15:30.000Z        │
│ Run ID: 2026-05-28_10-15-30_indigo_R56EFY  │
└─────────────────────────────────────────────┘

Download Link

    [View Boarding Pass on S3]
    → https://s3.amazonaws.com/boarding-passes/R56EFY.pdf

────────────────────────────────────────────

This is an automated notification from Boarding Pass Automation System
```

---

## Multi-Passenger Example

If 2 passengers checked in, **2 separate emails** sent:

### Email 1: Passenger 1
```
Subject: ✅ Boarding Pass Downloaded: R56EFY (John Doe)

Passenger: John Doe
PNR: R56EFY
Customer Email: john@example.com
Airline: INDIGO
Downloaded: 2026-05-28T10:15:30.000Z
Run ID: 2026-05-28_10-15-30_indigo_R56EFY

[View Boarding Pass on S3]
```

### Email 2: Passenger 2
```
Subject: ✅ Boarding Pass Downloaded: R56EFY (Jane Smith)

Passenger: Jane Smith
PNR: R56EFY
Customer Email: jane@example.com
Airline: INDIGO
Downloaded: 2026-05-28T10:15:32.000Z
Run ID: 2026-05-28_10-15-30_indigo_R56EFY

[View Boarding Pass on S3]
```

**Note**: Same PNR, same RunID, but different passenger names and timestamps

---

## Email Metadata

### SES Tags (For Analytics)
```
service: boarding-pass-automation
event: pass-downloaded
pnr: R56EFY
```

### Message ID
```
d-abc123xyz456def789ghi
↓ Used for tracking delivery/bounce
```

---

## Where Data Comes From

```
orchestrator.js (line 605)
    ↓
  await emailService.sendSuccessNotification({
      pnr,              ← From runBooking() parameters
      passengerName,    ← From passengersArray
      customerEmail,    ← From email parameter
      s3Url,            ← From downloadBoardingPass() result
      airline,          ← From runBooking() parameters
      runId,            ← Generated at start of runBooking()
      downloadedAt      ← Current timestamp
  })
    ↓
  EmailService processes it
    ↓
  Sends to SES_TRIAGE_RECIPIENTS
```

---

## Example Real Email

### Subject Line
```
✅ Boarding Pass Downloaded: R56EFY (John Doe)
```

### From
```
Boarding Pass Automation <sharath.chandra@phoebusai.com>
```

### To
```
ssitaiagent@gmail.com
```

### Body
```
✅ Boarding Pass Successfully Downloaded

Passenger: John Doe
PNR: R56EFY
Customer Email: john@example.com
Airline: INDIGO
Downloaded: 2026-05-28 10:15:30
Run ID: 2026-05-28_10-15-30_indigo_R56EFY

Download Link

    [View Boarding Pass on S3]

────────────────────────────────────────

This is an automated notification from Boarding Pass Automation System
```

---

## What You Can Use This For

✅ **Triage Team**: Check passenger name + PNR at a glance
✅ **Direct Download**: Click S3 link to get PDF immediately
✅ **Debugging**: Use RunID to find logs if there's a problem
✅ **Customer Contact**: Has email address if follow-up needed
✅ **Audit Trail**: Timestamp shows when generated
✅ **Correlation**: Same RunID links to all passengers from one automation run

---

## Customization

To add more data to the email, modify:

**File**: `src/services/email-service.js` line 40

```javascript
async sendSuccessNotification(data) {
  const {
    pnr,
    passengerName,
    customerEmail,
    s3Url,
    airline,
    runId,
    downloadedAt,
    // ← Add new fields here
    // flightNumber,
    // departureTime,
    // seatNumber,
  } = data;
  
  // Add to email HTML:
  // <p><span class="label">Flight:</span> ${flightNumber}</p>
}
```

Then pass the new data from orchestrator.js:

```javascript
await emailService.sendSuccessNotification({
  pnr,
  passengerName,
  customerEmail,
  s3Url,
  airline,
  runId,
  downloadedAt,
  // flightNumber: 'AI123',
  // departureTime: '2026-05-30 10:00:00',
});
```

---

## Summary

✅ **7 essential data points** in each success email
✅ **HTML formatted** with colors and styling
✅ **Clickable S3 download link**
✅ **One email per passenger** (multi-passenger gets multiple)
✅ **All data from .env + automation results**
✅ **Easy to customize** by editing email-service.js

