# ✅ SES Integration Complete

## Implementation Summary

SES (AWS Simple Email Service) has been **fully integrated** into the Automation Service to send success notifications and failure alerts.

---

## What Was Added

### 1. EmailService Class
**File**: `src/services/email-service.js`

3 main functions:
- `sendSuccessNotification()` — Email to triage team (when pass downloaded)
- `sendFailureAlert()` — Email to support team (when automation fails)
- `sendCustomerEmail()` — Email to customer (optional, for boarding pass link)

### 2. Integration in Orchestrator
**File**: `src/orchestrator.js`

Added email sending at:
- ✅ Line 19: Import EmailService
- ✅ Line 112: Initialize EmailService instance
- ✅ Line 605-611: Send success email (single passenger)
- ✅ Line 699-711: Send success email (multi-passenger)
- ✅ Line 825-838: Send failure alert (error handler)

---

## Email Flow

### Success Case ✅

```
Boarding pass downloaded
        ↓
PDF uploaded to S3
        ↓
        → SEND SUCCESS EMAIL
          FROM: sharath.chandra@phoebusai.com
          TO: ssitaiagent@gmail.com (SES_TRIAGE_RECIPIENTS)
          SUBJECT: ✅ Boarding Pass Downloaded: R56EFY (John Doe)
          BODY:
            - Passenger name
            - PNR
            - Customer email
            - S3 download link
            - Downloaded timestamp
        ↓
Update Zoho ticket
        ↓
COMPLETE ✅
```

### Failure Case ❌

```
Automation fails
        ↓
Log error
        ↓
Tag Zoho ticket
        ↓
        → SEND FAILURE ALERT
          FROM: sharath.chandra@phoebusai.com
          TO: support-dev.uniglobe@phoebusai.com (SES_SYSTEM_ALERT_RECIPIENTS)
          SUBJECT: ❌ ALERT: Automation Failed - R56EFY (web_checkin_closed)
          BODY:
            - PNR
            - Passenger name
            - Error type
            - Error message
            - Error tag (for Zoho)
            - Run ID (for logs)
        ↓
COMPLETE with error
```

---

## Configuration

### Already in .env ✅

```bash
# These are already configured in your Automation/.env:
SES_FROM_ADDRESS=sharath.chandra@phoebusai.com
SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com
SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com

# These AWS credentials are also needed (from orchestrator.js):
AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=xxx
AWS_SECRET_ACCESS_KEY=xxx
```

### Email Recipients

| Email | Receives | When |
|-------|----------|------|
| `sharath.chandra@phoebusai.com` | Sender (from address) | Always |
| `ssitaiagent@gmail.com` | Success notifications | ✅ Pass downloaded |
| `support-dev.uniglobe@phoebusai.com` | Failure alerts | ❌ Automation fails |

---

## How It Works

### On Success

```javascript
// orchestrator.js line 605
await emailService.sendSuccessNotification({
  pnr: 'R56EFY',
  passengerName: 'John Doe',
  customerEmail: 'john@example.com',
  s3Url: 'https://s3.amazonaws.com/boarding-passes/R56EFY.pdf',
  airline: 'indigo',
  runId: '2026-05-28_10-15-30_indigo_R56EFY',
  downloadedAt: '2026-05-28T10:15:30.000Z'
});
```

**Result**: Email sent to `ssitaiagent@gmail.com` with download link

### On Failure

```javascript
// orchestrator.js line 825
await emailService.sendFailureAlert({
  pnr: 'R56EFY',
  passengerName: 'John Doe',
  customerEmail: 'john@example.com',
  airline: 'indigo',
  errorMessage: 'web_checkin_closed: Button is disabled — journey is closed or expired',
  errorType: 'AlreadyCheckedInError',
  errorTag: 'web-checkin-closed',
  runId: '2026-05-28_10-15-30_indigo_R56EFY',
  failedAt: '2026-05-28T10:15:30.000Z',
  url: 'https://www.goindigo.in/checkin/view.html'
});
```

**Result**: Email sent to `support-dev.uniglobe@phoebusai.com` with error details

---

## Key Features

### 1. Non-Fatal Email Errors
If email sending fails, automation **continues** (doesn't fail):

```javascript
try {
  await emailService.sendSuccessNotification(...);
} catch (emailErr) {
  runLog.warn('⚠️ Failed to send email (non-fatal)');
  // Continues to next step
}
```

### 2. Per-Passenger Emails (Multi-Passenger)
Each passenger gets their own success email:

```javascript
for (let i = 0; i < allResults.length; i++) {
  const currentPassenger = passengersArray[i];
  
  // Send success email for this specific passenger
  await emailService.sendSuccessNotification({
    pnr,
    passengerName: currentPassenger.name,      // ← Different per passenger
    customerEmail: currentPassenger.email,      // ← Different per passenger
    ...
  });
}
```

### 3. Automatic Error Classification
Uses existing `tagsForError()` function:

```javascript
const errorInfo = tagsForError(err, { stage, airline });
// Returns: { tags: 'web-checkin-closed', reason: 'journey_expired_or_closed' }
```

### 4. Rich Email Templates
- HTML formatted with proper styling
- Color-coded (green for success, red for failure)
- Clickable S3 download links
- Recommended actions for failures

---

## Testing

### Test Success Email

```bash
# Run automation with valid booking
npm run checkin-from-users

# Check:
# 1. Console logs: "✅ Success notification email sent"
# 2. Email in ssitaiagent@gmail.com inbox
# 3. Email contains S3 download link
```

### Test Failure Email

```bash
# Run automation with expired journey
npm run checkin-from-users  # (using R56EFY or other expired booking)

# Check:
# 1. Console logs: "📧 Failure alert email sent"
# 2. Email in support-dev.uniglobe@phoebusai.com inbox
# 3. Email contains error details and run ID
```

### Test with SES Simulator (Sandbox)

If SES is still in Sandbox mode, use test emails:

```bash
# Test email addresses that SES simulator provides
success@simulator.amazonses.com       # Always succeeds
bounce@simulator.amazonses.com        # Simulates bounce
complaint@simulator.amazonses.com     # Simulates complaint
suppressionlist@simulator.amazonses.com  # Simulates failure
```

---

## Logs

### Success Log Output

```
✅ Success notification email sent
{
  messageId: 'd-abc123xyz',
  recipients: ['ssitaiagent@gmail.com'],
  pnr: 'R56EFY',
  passenger: 'John Doe'
}
```

### Failure Log Output

```
📧 Failure alert email sent
{
  messageId: 'd-def456uvw',
  recipients: ['support-dev.uniglobe@phoebusai.com'],
  pnr: 'R56EFY',
  errorTag: 'web-checkin-closed'
}
```

---

## Email Quotas & Pricing

### Sandbox Mode (Current)
- Max 1 email/second
- Max 200 emails/day
- Only to verified addresses

### To Increase:
1. Verify email domain in AWS SES
2. Request production access
3. Use `SES_FROM_ADDRESS` with verified domain

### Pricing
- **Free tier**: First 62,000 emails/month
- **Beyond**: $0.10 per 1,000 emails
- **Bounces**: >5% = service suspension

---

## Error Handling

### What if email sending fails?

```
✓ Automation still completes
✓ Boarding pass still downloaded
✓ Zoho ticket still tagged
✓ Database still updated
✓ Email failure is logged as WARNING only
```

### What if email recipient is invalid?

```
✓ SES returns error immediately
✓ Error caught and logged
✓ No retry (email address is invalid)
✓ Automation continues anyway
```

### What if SES_FROM_ADDRESS not verified?

```
✗ Email fails with 'MessageRejected'
✓ Error logged as warning
✓ Check AWS SES console
✓ Verify email address or domain
```

---

## Files Modified

| File | Changes |
|------|---------|
| `src/orchestrator.js` | ✅ Added EmailService integration |
| `.env` | ✅ Already has SES_FROM_ADDRESS, SES_TRIAGE_RECIPIENTS, SES_SYSTEM_ALERT_RECIPIENTS |
| `src/services/email-service.js` | ✅ New file created |

---

## Next Steps (Optional)

### To send emails to customers:

```javascript
// In orchestrator.js, after success
await emailService.sendCustomerEmail({
  customerEmail: email,
  passengerName: passenger,
  pnr: pnr,
  s3Url: s3Result.s3Url,
  airline: airline
});
```

### To send emails to different recipients:

Update `.env`:
```bash
SES_TRIAGE_RECIPIENTS=email1@example.com,email2@example.com  # Multiple recipients
SES_SYSTEM_ALERT_RECIPIENTS=support-team@example.com
```

---

## Summary

✅ **SES fully integrated**
- EmailService class created
- Success emails to triage team
- Failure alerts to support team
- Non-fatal error handling
- Per-passenger support
- Rich HTML email templates
- AWS SES credentials already configured

**Status**: Ready to use! 🚀

