# Email Configuration Guide

## Quick Overview

All email addresses are configured in `.env` file. EmailService reads from there ONLY.

```bash
.env file
    ↓
EmailService reads from process.env
    ↓
Sends emails
```

---

## Configuration in .env

### Three Email Settings

```bash
# ==================== AWS SES Configuration ====================

# 1. SENDER EMAIL (who emails come FROM)
SES_FROM_ADDRESS=sharath.chandra@phoebusai.com

# 2. SUCCESS EMAILS (sent when boarding pass downloaded)
SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com

# 3. FAILURE ALERTS (sent when automation fails)
SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com
```

---

## Email Types

### Type 1: Success Notification
**Sent to**: `SES_TRIAGE_RECIPIENTS`
**When**: Boarding pass successfully downloaded
**From**: `SES_FROM_ADDRESS`

```
Email flow:
Boarding pass ready
    ↓
EmailService reads SES_TRIAGE_RECIPIENTS from .env
    ↓
Sends to: ssitaiagent@gmail.com
```

### Type 2: Failure Alert
**Sent to**: `SES_SYSTEM_ALERT_RECIPIENTS`
**When**: Automation fails
**From**: `SES_FROM_ADDRESS`

```
Email flow:
Automation fails
    ↓
EmailService reads SES_SYSTEM_ALERT_RECIPIENTS from .env
    ↓
Sends to: support-dev.uniglobe@phoebusai.com
```

---

## How to Modify

### Change Sender Email

```bash
# In .env
SES_FROM_ADDRESS=new-email@company.com

# ⚠️ IMPORTANT: Email must be verified in AWS SES console first!
```

### Add More Triage Recipients

```bash
# Original:
SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com

# Add more (comma-separated, no spaces):
SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com,ops-team@company.com,manager@company.com

# EmailService will split by comma and send to all
```

### Add More Alert Recipients

```bash
# Original:
SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com

# Add more:
SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com,devops@phoebusai.com,cto@phoebusai.com
```

---

## Code Implementation

### Reading from .env

**File**: `src/services/email-service.js`

```javascript
class EmailService {
  constructor() {
    // Read email addresses from .env only
    this.fromAddress = process.env.SES_FROM_ADDRESS;
    this.triageRecipients = (process.env.SES_TRIAGE_RECIPIENTS || '').split(',').filter(e => e.trim());
    this.alertRecipients = (process.env.SES_SYSTEM_ALERT_RECIPIENTS || '').split(',').filter(e => e.trim());
    
    // Validate configuration
    if (!this.fromAddress) {
      this.logger.warn('⚠️ SES_FROM_ADDRESS not in .env — emails disabled');
    }
  }
}
```

### Using in Orchestrator

**File**: `src/orchestrator.js`

```javascript
// Initialize EmailService (reads from .env automatically)
const emailService = new EmailService();

// Send success email
// EmailService uses SES_TRIAGE_RECIPIENTS from .env
await emailService.sendSuccessNotification({
  pnr,
  passengerName: passenger,
  customerEmail: email,
  s3Url,
  airline,
  runId,
  downloadedAt: new Date().toISOString()
});

// Send failure alert
// EmailService uses SES_SYSTEM_ALERT_RECIPIENTS from .env
await emailService.sendFailureAlert({
  pnr,
  passengerName: passenger,
  customerEmail: email,
  airline,
  errorMessage: err.message,
  errorType: err.constructor.name,
  errorTag: errorInfo.tags,
  runId,
  failedAt: new Date().toISOString(),
  url: instance.page.url()
});
```

---

## Configuration Checklist

- [ ] `.env` has `SES_FROM_ADDRESS` (must be verified in AWS SES)
- [ ] `.env` has `SES_TRIAGE_RECIPIENTS` (where success emails go)
- [ ] `.env` has `SES_SYSTEM_ALERT_RECIPIENTS` (where failure alerts go)
- [ ] Emails in `.env` are verified in AWS SES console
- [ ] No hardcoded emails anywhere in code
- [ ] Multiple recipients use comma separator: `email1@example.com,email2@example.com`

---

## Current Configuration

```bash
# From .env (what's currently configured):

SES_FROM_ADDRESS=sharath.chandra@phoebusai.com
↓ (Sender)

SES_TRIAGE_RECIPIENTS=ssitaiagent@gmail.com
↓ (Success emails go here)

SES_SYSTEM_ALERT_RECIPIENTS=support-dev.uniglobe@phoebusai.com
↓ (Failure alerts go here)
```

---

## Testing Configuration

### Verify emails are being read

```bash
# Check logs during run:
npm run checkin-from-users

# Look for:
✅ "Success notification email sent" → SES_TRIAGE_RECIPIENTS working
📧 "Failure alert email sent" → SES_SYSTEM_ALERT_RECIPIENTS working
⚠️ "SES_FROM_ADDRESS not in .env" → Need to add to .env
```

### Test with multiple recipients

```bash
# Update .env:
SES_TRIAGE_RECIPIENTS=email1@example.com,email2@example.com,email3@example.com

# Run automation:
npm run checkin-from-users

# Check: All 3 emails should receive the success notification
```

---

## Troubleshooting

### Email not sent - "SES_FROM_ADDRESS not configured"

```
✓ Add to .env:
  SES_FROM_ADDRESS=your-email@company.com

✓ Verify email in AWS SES console
```

### Email not sent - "SES_TRIAGE_RECIPIENTS not configured"

```
✓ Add to .env:
  SES_TRIAGE_RECIPIENTS=triage@company.com

✓ Make sure email is verified in AWS SES console
```

### Email sent but not received

```
✓ Check email is verified in AWS SES console
✓ Check .env has correct email address (no typos)
✓ Check spam/junk folder
✓ Check AWS SES console → Email logs for bounces/complaints
```

### Multiple recipients not working

```
❌ WRONG:
SES_TRIAGE_RECIPIENTS=email1@example.com, email2@example.com
                                          ^ space after comma

✓ CORRECT:
SES_TRIAGE_RECIPIENTS=email1@example.com,email2@example.com
                                          ^ no space
```

---

## Summary

✅ **All email config in .env ONLY**
✅ **No hardcoded emails in code**
✅ **EmailService reads from process.env**
✅ **Multiple recipients separated by comma**
✅ **Easy to modify without code changes**

To change emails: Edit `.env` file only! 🎯

