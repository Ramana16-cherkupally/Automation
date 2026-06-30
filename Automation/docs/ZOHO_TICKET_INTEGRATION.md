# 🎫 Zoho Ticket Integration

## Overview

Zoho tickets are automatically tagged during the boarding pass automation workflow. The ticket ID flows from SQS messages through to the final status update.

---

## How Zoho TicketId Flows

```
SQS Message
    ↓
    {
      "passengers": [
        { "ticket_id": "2547893" }  ← Zoho ticket ID
      ]
    }
    ↓
sqs-consumer-service.js (line 71)
    ↓
    bookingParams.ticketId = passengersArray[0].ticket_id
    ↓
runBooking({ ticketId, ... })
    ↓
orchestrator.js uses ticketId in 4 scenarios
```

---

## Zoho Integration Points in orchestrator.js

### 1️⃣ Success Case - Single Passenger (Line 575-586)

```javascript
if (ticketId) {
  // Notify Zoho with details
  await notifyCheckInSuccess(ticketId, {
    airline,
    pnr,
    s3Key: s3Result?.s3Key,
    localPath,
    passengerName: passenger,
  });

  // Add success tag
  await associateTag(ticketId, 'boarding-pass-downloaded');
  runLog.info({ ticketId }, 'Tagged ticket: boarding-pass-downloaded');
}
```

**Result**: Ticket tagged with `boarding-pass-downloaded`

---

### 2️⃣ Success Case - Multi-Passenger (Line 667-682)

```javascript
// For each passenger in the loop
if (ticketId) {
  try {
    await notifyCheckInSuccess(ticketId, {
      airline,
      pnr,
      s3Key: s3Result?.s3Key,
      localPath,
      passengerName: currentPassenger.name,  // Different per passenger
      passengerNumber  // Track passenger number
    });
    await associateTag(ticketId, 'boarding-pass-downloaded');
    runLog.info({ passengerNumber, ticketId }, `✅ [${passengerNumber}/${allResults.length}] Zoho Desk ticket tagged`);
  } catch (zohoErr) {
    runLog.warn({ passengerNumber, ticketId, err: zohoErr.message }, `⚠️ [${passengerNumber}/${allResults.length}] Zoho notification failed (non-fatal)`);
  }
}
```

**Result**: Each passenger's result tags the SAME ticket

---

### 3️⃣ Failure Cases - Error Tagging (Multiple locations)

#### Early Exit Failure (Line 714-722)
```javascript
if (ticketId) {
  const errorInfo = tagsForError(err, { stage, airline });
  try {
    await associateTag(ticketId, errorInfo.tags);
    runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (early exit)');
  } catch (tagErr) {
    runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, '✗ Zoho Desk tag association failed (non-fatal)');
  }
}
```

#### Invalid Credentials (Line 732-739)
```javascript
if (ticketId) {
  const errorInfo = tagsForError(err, { stage, airline });
  await associateTag(ticketId, errorInfo.tags);
  runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (invalid credentials)');
}
```

#### Skip Seat Popup (Line 749-756)
```javascript
if (ticketId) {
  const errorInfo = tagsForError(err, { stage, airline });
  await associateTag(ticketId, errorInfo.tags);
  runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, '✓ Zoho Desk ticket tagged (skip seat popup)');
}
```

#### General Error Handler (Line 801-811)
```javascript
if (ticketId) {
  const errorInfo = tagsForError(err, { stage, airline });
  try {
    await associateTag(ticketId, errorInfo.tags);
    runLog.info({ ticketId, tags: errorInfo.tags, reason: errorInfo.reason }, 'Zoho Desk ticket tagged (after error in general error handler)');
  } catch (tagErr) {
    runLog.warn({ ticketId, tags: errorInfo.tags, err: tagErr.message }, 'Zoho Desk tag association failed (non-fatal)');
  }
} else {
  runLog.info('no ticketId provided — skipping Zoho Desk tag association');
}
```

**Result**: Error-specific tags applied (e.g., `web-checkin-closed`, `invalid-credentials`, etc.)

---

## Zoho Desk Service (src/services/zoho-desk.js)

### Method 1: associateTag(ticketId, tagNames)
```javascript
async function associateTag(ticketId, tagNames) {
  // Parameters
  const orgId = env('ZOHO_DESK_ORG_ID');
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  
  // API Endpoint
  // POST /api/v1/tickets/{ticketId}/associateTag
  // Headers: Authorization: Zoho-oauthtoken {token}, orgId
  // Body: { tags: ['tag1', 'tag2'] }
  
  // Handles OAuth token refresh on 401
  // Throws error if status >= 400
  
  return; // Logs: "Associated tags to Zoho Desk ticket"
}
```

**Use**: Add tags to identify ticket status/errors

---

### Method 2: notifyCheckInSuccess(ticketId, {...})
```javascript
async function notifyCheckInSuccess(ticketId, {
  airline,      // 'indigo'
  pnr,          // 'R56EFY'
  s3Key,        // 'boarding-passes/IndiGo/R56EFY/...'
  localPath,    // '/logs/...'
  passengerName // 'MR OMPRAKASH AELUGANI'
} = {}) {
  // Automatically calls:
  const tags = [`checkin_success_${airline}`];
  await associateTag(ticketId, tags);
  
  // Logs: "Zoho Desk ticket tagged for check-in success"
}
```

**Use**: On successful check-in, automatically tags with `checkin_success_indigo`, `checkin_success_spicejet`, etc.

---

## Tag Types

### Success Tags
```javascript
// When check-in succeeds
'boarding-pass-downloaded'
'checkin_success_indigo'
'checkin_success_spicejet'
```

### Error Tags
```javascript
// When check-in fails - from tagsForError()
'web-checkin-closed'           // Journey expired/closed
'invalid-credentials'           // Booking not found
'passenger-not-found'          // Passenger mismatch
'already-checked-in'           // Already checked in
'seat-selection-failed'        // Seat popup skip
// ... other error types
```

---

## Database Updates (Also Zoho-related)

While tagging Zoho tickets, these also update database:

### On Success (Line 565-572)
```javascript
if (ticketId && s3Result?.s3Url) {
  await updateBoardingPassSuccess(ticketId, s3Result, gate, boardingTime);
  // Updates: boarding_passes table
  // Sets: status='SUCCESS', s3_key, gate, boarding_time
}
```

### On Failure (Line 792-799)
```javascript
if (ticketId) {
  await updateBoardingPassPending(ticketId, err.message);
  // Updates: boarding_passes table
  // Sets: status='PENDING', error_reason
}
```

---

## Configuration (.env)

```bash
# Zoho Desk OAuth
ZOHO_DESK_CLIENT_ID=1000.CZB350YBJ4MHFE2MAC6GG6CO5VN0AZ
ZOHO_DESK_CLIENT_SECRET=b6a71a1dc096009b14cc636bf03f683f38...
ZOHO_DESK_REFRESH_TOKEN=1000.1f3579e4473d3d8ccfa3b5bed89d9233...
ZOHO_DESK_ORG_ID=60068647019

# API Endpoints
ZOHO_DESK_BASE_URL=https://desk.zoho.in
ZOHO_ACCOUNTS_BASE_URL=https://accounts.zoho.in
```

---

## Flow Diagram

```
┌─────────────────────────────────────────────────┐
│ SQS Message arrives with ticketId               │
└────────────┬────────────────────────────────────┘
             │
             ↓
┌─────────────────────────────────────────────────┐
│ sqs-consumer-service.js                         │
│ Extract: ticketId from passengersArray[0]       │
└────────────┬────────────────────────────────────┘
             │
             ↓
┌─────────────────────────────────────────────────┐
│ runBooking({ ticketId, ... })                   │
│ orchestrator.js                                 │
└────────────┬────────────────────────────────────┘
             │
      ┌──────┴──────┐
      │             │
      ↓             ↓
  ✅ SUCCESS    ❌ FAILURE
      │             │
      ↓             ↓
┌──────────────┐ ┌──────────────┐
│ notifyCheck  │ │ tagsForError │
│ InSuccess()  │ │ associateTag │
│ associateTag │ │ (error-type) │
│ (boarding-   │ │              │
│ pass-...)    │ │              │
└──────┬───────┘ └──────┬───────┘
       │                │
       └────────┬───────┘
                ↓
    ┌───────────────────────────┐
    │ Zoho Desk Ticket Updated  │
    │ with Tags & Status        │
    └───────────────────────────┘
```

---

## Example Log Output

### Success Case
```
✓ Zoho Desk ticket tagged
{
  ticketId: '2547893',
  tags: 'boarding-pass-downloaded',
  reason: 'check-in successful'
}
```

### Failure Case
```
✓ Zoho Desk ticket tagged
{
  ticketId: '2547893',
  tags: 'web-checkin-closed',
  reason: 'journey_expired_or_closed'
}
```

---

## What Happens if ticketId is Missing?

```javascript
if (ticketId) {
  // Zoho tagging happens
} else {
  runLog.info('no ticketId provided — skipping Zoho Desk tag association');
  // Automation continues anyway - non-fatal
  // Database updates still happen if configured
}
```

**Result**: Automation completes but no Zoho updates sent

---

## Summary

✅ **TicketId Source**: SQS message → passengersArray[0].ticket_id  
✅ **Flow**: SQS Consumer → orchestrator.js → zoho-desk.js  
✅ **Success Action**: Tag with `boarding-pass-downloaded` + airline  
✅ **Failure Action**: Tag with error type (e.g., `web-checkin-closed`)  
✅ **Database**: Updates boarding_passes table status  
✅ **Non-Fatal**: If Zoho fails, automation still completes  
✅ **OAuth**: Automatically refreshes tokens on 401  

