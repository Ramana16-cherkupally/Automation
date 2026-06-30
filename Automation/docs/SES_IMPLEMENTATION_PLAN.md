# AWS SES Implementation Plan

## Overview

SES (Simple Email Service) is **NOT yet integrated** into the system. You need to:

1. ✅ Get AWS SES credentials
2. ✅ Configure email domain/sender
3. ✅ Add SES integration to services
4. ✅ Send emails at specific points

---

## What You Need (Minimum)

### 1. AWS SES Credentials
```bash
# AWS Account (already have)
# Region: ap-south-1

# User Policy (attach to IAM user)
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ses:SendEmail",
        "ses:SendRawEmail",
        "ses:ListVerifiedEmailAddresses"
      ],
      "Resource": "*"
    }
  ]
}
```

### 2. Verified Sender Email
```bash
# In AWS SES console
# Verify email address: support@yourdomain.com

# OR verify domain: yourdomain.com
# (More flexible - any email under domain works)
```

### 3. No Help Needed from Other Services
- **Credentials only** — Just AWS SES API keys
- **No modifications** to Ingestion/Orchestrator services
- **Only Automation + Ticket Resolver services need SES**

---

## Where to Add SES?

### Option A: Ticket Resolver Service (✅ RECOMMENDED)
**When**: After boarding pass download succeeds

```
Automation downloads pass
        ↓
Push to SQS results
        ↓
TICKET RESOLVER reads result
        ├─ ✅ Success case:
        │   ├─ Update Zoho ticket
        │   ├─ SEND EMAIL (SES) → Customer
        │   │   "Your boarding pass is ready!"
        │   └─ Archive ticket
        │
        └─ ❌ Failure case:
            ├─ Update Zoho ticket  
            ├─ SEND EMAIL (SES) → Support team
            │   "Failed to generate boarding pass"
            └─ Keep ticket open
```

**Pros**:
- Clean separation of concerns
- After all automation steps complete
- Error handling already in place
- Can retry if email fails

### Option B: Automation Service (Alternative)
**When**: Immediately after PDF uploaded to S3

```
PDF uploaded to S3
        ↓
SEND EMAIL (SES) → Customer
"Your boarding pass is ready!"
        ↓
Push to SQS results
```

**Pros**:
- Email sent immediately
- Less queue delay

**Cons**:
- Complex error handling
- If email fails, automation fails

---

## Implementation Steps

### Step 1: Enable SES in AWS

```bash
# Verify sender email
aws ses verify-email-identity --email-address support@company.com --region ap-south-1

# Check verification
aws ses list-verified-email-addresses --region ap-south-1

# Request production access (remove sandbox limitations)
aws ses request-production-access --region ap-south-1
```

### Step 2: Add Environment Variables

**File**: `Automation/.env`
```bash
AWS_SES_REGION=ap-south-1
SES_SENDER_EMAIL=support@company.com
SES_SENDER_NAME=Boarding Pass Automation
```

**File**: `Ticket resolver service/.env`
```bash
AWS_SES_REGION=ap-south-1
SES_SENDER_EMAIL=support@company.com
SES_SENDER_NAME=Travel Support
```

### Step 3: Create SES Service Module

**File**: `Automation/src/services/email-sender.js`

```javascript
const AWS = require('aws-sdk');
const logger = require('../utils/logger');

class EmailSender {
  constructor() {
    this.ses = new AWS.SES({
      region: process.env.AWS_SES_REGION || 'ap-south-1'
    });
    this.senderEmail = process.env.SES_SENDER_EMAIL;
    this.senderName = process.env.SES_SENDER_NAME || 'Support';
  }

  async sendBoardingPassEmail(recipientEmail, passengerName, pnr, s3Url) {
    /**
     * Send boarding pass to customer
     * 
     * @param recipientEmail - Customer email
     * @param passengerName - Passenger name
     * @param pnr - Booking reference
     * @param s3Url - S3 download link
     */

    const params = {
      Source: `${this.senderName} <${this.senderEmail}>`,
      Destination: {
        ToAddresses: [recipientEmail]
      },
      Message: {
        Subject: {
          Data: `✈️ Your Boarding Pass is Ready (${pnr})`,
          Charset: 'UTF-8'
        },
        Body: {
          Html: {
            Data: `
              <h2>Hello ${passengerName},</h2>
              
              <p>Your boarding pass has been successfully generated!</p>
              
              <p><strong>Booking Reference:</strong> ${pnr}</p>
              
              <p>
                <a href="${s3Url}" style="background-color: #007bff; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">
                  Download Boarding Pass
                </a>
              </p>
              
              <p>You can also access it from your booking history.</p>
              
              <p>Safe travels!</p>
              
              <hr>
              <p style="font-size: 12px; color: #999;">
                This is an automated email. Please don't reply directly.
              </p>
            `,
            Charset: 'UTF-8'
          }
        }
      },
      Tags: [
        { Name: 'service', Value: 'boarding-pass-automation' },
        { Name: 'event', Value: 'boarding-pass-sent' }
      ]
    };

    try {
      const result = await this.ses.sendEmail(params).promise();
      
      logger.info({
        messageId: result.MessageId,
        recipient: recipientEmail,
        pnr
      }, '✅ Boarding pass email sent via SES');
      
      return {
        success: true,
        messageId: result.MessageId
      };
    } catch (err) {
      logger.error({
        error: err.message,
        recipient: recipientEmail,
        pnr
      }, '❌ Failed to send boarding pass email via SES');
      
      throw err;
    }
  }

  async sendFailureNotification(recipientEmail, reason, pnr) {
    /**
     * Notify support team of automation failure
     */

    const params = {
      Source: `${this.senderName} <${this.senderEmail}>`,
      Destination: {
        ToAddresses: [recipientEmail]
      },
      Message: {
        Subject: {
          Data: `⚠️ Boarding Pass Generation Failed (${pnr})`,
          Charset: 'UTF-8'
        },
        Body: {
          Html: {
            Data: `
              <h2>Boarding Pass Generation Failed</h2>
              
              <p><strong>Booking Reference:</strong> ${pnr}</p>
              
              <p><strong>Reason:</strong> ${reason}</p>
              
              <p>Please try:</p>
              <ul>
                <li>Visit airline website directly</li>
                <li>Call airline customer service</li>
                <li>Check your booking email for manual download link</li>
              </ul>
              
              <p>We apologize for the inconvenience.</p>
            `,
            Charset: 'UTF-8'
          }
        }
      },
      Tags: [
        { Name: 'service', Value: 'boarding-pass-automation' },
        { Name: 'event', Value: 'boarding-pass-failed' }
      ]
    };

    try {
      const result = await this.ses.sendEmail(params).promise();
      
      logger.info({
        messageId: result.MessageId,
        recipient: recipientEmail
      }, '📧 Failure notification sent via SES');
      
      return {
        success: true,
        messageId: result.MessageId
      };
    } catch (err) {
      logger.error({
        error: err.message,
        recipient: recipientEmail
      }, '❌ Failed to send failure notification');
      
      throw err;
    }
  }

  async sendBulkEmails(emailList) {
    /**
     * Send emails to multiple recipients
     * @param emailList - Array of { email, pnr, passengerName, s3Url }
     */

    const results = [];

    for (const emailData of emailList) {
      try {
        const result = await this.sendBoardingPassEmail(
          emailData.email,
          emailData.passengerName,
          emailData.pnr,
          emailData.s3Url
        );
        results.push({ ...emailData, status: 'sent', messageId: result.messageId });
      } catch (err) {
        results.push({ ...emailData, status: 'failed', error: err.message });
      }
    }

    return results;
  }
}

module.exports = EmailSender;
```

### Step 4: Integrate into Ticket Resolver Service

**File**: `Ticket resolver service/app/services/email_sender.py`

```python
import boto3
import logging
from typing import Dict, List

logger = logging.getLogger(__name__)

class EmailSender:
    """Send emails via AWS SES"""
    
    def __init__(self, region='ap-south-1'):
        self.ses_client = boto3.client('ses', region_name=region)
        self.sender_email = os.getenv('SES_SENDER_EMAIL', 'support@company.com')
        self.sender_name = os.getenv('SES_SENDER_NAME', 'Travel Support')
    
    def send_boarding_pass_email(
        self,
        recipient_email: str,
        passenger_name: str,
        pnr: str,
        s3_url: str
    ) -> Dict:
        """Send boarding pass to customer"""
        
        html_body = f"""
        <h2>Hello {passenger_name},</h2>
        
        <p>Your boarding pass has been successfully generated!</p>
        
        <p><strong>Booking Reference:</strong> {pnr}</p>
        
        <p>
          <a href="{s3_url}" style="background-color: #007bff; color: white; 
             padding: 10px 20px; text-decoration: none; border-radius: 5px;">
            Download Boarding Pass
          </a>
        </p>
        
        <p>Safe travels!</p>
        """
        
        try:
            response = self.ses_client.send_email(
                Source=f'{self.sender_name} <{self.sender_email}>',
                Destination={'ToAddresses': [recipient_email]},
                Message={
                    'Subject': {
                        'Data': f'✈️ Your Boarding Pass is Ready ({pnr})',
                        'Charset': 'UTF-8'
                    },
                    'Body': {
                        'Html': {
                            'Data': html_body,
                            'Charset': 'UTF-8'
                        }
                    }
                },
                Tags=[
                    {'Name': 'service', 'Value': 'boarding-pass-automation'},
                    {'Name': 'event', 'Value': 'boarding-pass-sent'}
                ]
            )
            
            logger.info({
                'messageId': response['MessageId'],
                'recipient': recipient_email,
                'pnr': pnr
            }, '✅ Boarding pass email sent via SES')
            
            return {'success': True, 'messageId': response['MessageId']}
            
        except Exception as err:
            logger.error({
                'error': str(err),
                'recipient': recipient_email,
                'pnr': pnr
            }, '❌ Failed to send boarding pass email')
            
            raise

    def send_failure_email(
        self,
        recipient_email: str,
        reason: str,
        pnr: str
    ) -> Dict:
        """Notify customer of boarding pass generation failure"""
        
        html_body = f"""
        <h2>Boarding Pass Generation Failed</h2>
        
        <p><strong>Booking Reference:</strong> {pnr}</p>
        <p><strong>Reason:</strong> {reason}</p>
        
        <p>Please try:</p>
        <ul>
          <li>Visit airline website directly</li>
          <li>Call airline customer service</li>
        </ul>
        
        <p>We apologize for the inconvenience.</p>
        """
        
        try:
            response = self.ses_client.send_email(
                Source=f'{self.sender_name} <{self.sender_email}>',
                Destination={'ToAddresses': [recipient_email]},
                Message={
                    'Subject': {
                        'Data': f'⚠️ Boarding Pass Generation Failed ({pnr})',
                        'Charset': 'UTF-8'
                    },
                    'Body': {
                        'Html': {
                            'Data': html_body,
                            'Charset': 'UTF-8'
                        }
                    }
                },
                Tags=[
                    {'Name': 'service', 'Value': 'boarding-pass-automation'},
                    {'Name': 'event', 'Value': 'boarding-pass-failed'}
                ]
            )
            
            logger.info(f'📧 Failure notification sent to {recipient_email}')
            return {'success': True, 'messageId': response['MessageId']}
            
        except Exception as err:
            logger.error(f'❌ Failed to send failure email: {err}')
            raise
```

### Step 5: Integrate into Ticket Resolver Processing

**File**: `Ticket resolver service/app/services/sqs_consumer.py`

```python
from email_sender import EmailSender

email_sender = EmailSender()

async def process_automation_result(result_message):
    """
    Process automation results
    - Update Zoho ticket
    - Send email to customer
    - Archive ticket
    """
    
    try:
        # Extract data from result
        ticket_id = result_message['ticket_id']
        pnr = result_message['pnr']
        customer_email = result_message['customer_email']
        passenger_name = result_message['passenger_name']
        s3_url = result_message['s3_url']
        status = result_message['status']
        
        if status == 'success':
            # ✅ Success case
            
            # 1. Update Zoho ticket
            zoho_api.update_ticket(
                ticket_id=ticket_id,
                custom_field_boarding_pass_url=s3_url,
                custom_field_boarding_pass_status='Downloaded'
            )
            logger.info(f'✅ Zoho ticket {ticket_id} updated with boarding pass URL')
            
            # 2. SEND EMAIL via SES
            try:
                email_sender.send_boarding_pass_email(
                    recipient_email=customer_email,
                    passenger_name=passenger_name,
                    pnr=pnr,
                    s3_url=s3_url
                )
                logger.info(f'📧 Boarding pass email sent to {customer_email}')
            except Exception as email_err:
                logger.warn(f'⚠️ Email failed but ticket updated: {email_err}')
                # Don't re-raise — ticket is already updated
            
            # 3. Archive ticket
            zoho_api.archive_ticket(ticket_id)
            logger.info(f'📦 Ticket {ticket_id} archived as resolved')
            
        else:
            # ❌ Failure case
            
            reason = result_message.get('error', 'Unknown error')
            
            # 1. Update Zoho ticket
            zoho_api.update_ticket(
                ticket_id=ticket_id,
                custom_field_boarding_pass_status=f'Failed: {reason}',
                status='open'  # Keep open for retry
            )
            
            # 2. SEND EMAIL via SES
            try:
                email_sender.send_failure_email(
                    recipient_email=customer_email,
                    reason=reason,
                    pnr=pnr
                )
                logger.info(f'📧 Failure notification sent to {customer_email}')
            except Exception as email_err:
                logger.error(f'❌ Failed to send failure email: {email_err}')
                # Non-fatal — still process result
    
    except Exception as err:
        logger.error(f'❌ Error processing automation result: {err}')
        raise
```

---

## Integration Points

### Point 1: Automation Service (Optional)
**When**: After S3 upload completes

```javascript
// src/airlines/indigo/steps/step-4-download.js

await s3Uploader.uploadBoardingPass(...)
  .then(() => {
    // OPTIONAL: Send immediate notification
    emailSender.sendBoardingPassEmail(
      customerEmail,
      passengerName,
      pnr,
      s3Url
    ).catch(err => logger.warn('Email failed but pass uploaded'));
  });
```

### Point 2: Ticket Resolver Service (✅ RECOMMENDED)
**When**: Processing automation results

```python
# Already shown above in sqs_consumer.py
```

---

## SES Quotas & Pricing

### Sending Limits
```
Sandbox mode (default):
  - Max 1 email/second
  - Max 200 emails/day
  - Only to verified addresses

Production mode (request access):
  - 14 emails/second (flexible)
  - Unlimited daily (flexible)
  - Any recipient email
```

### Pricing
- **First 62,000 emails/month**: FREE
- **After 62,000**: $0.10 per 1,000 emails
- **Bounces/Complaints**: May suspend service if >5% bounce rate

### Request Production Access
```bash
aws ses request-production-access \
  --region ap-south-1 \
  --message "Boarding pass automation system for travel agency"
```

---

## Error Handling

### Scenario 1: Email Fails, But Boarding Pass Ready
```
✅ Update Zoho
✅ Upload to S3
❌ Send email fails
  → Log warning
  → Don't stop process
  → Ticket resolver retries email next cycle
  → Customer can download from Zoho
```

### Scenario 2: Invalid Email Address
```
SES returns error: InvalidParameterValue
  → Catch error
  → Log to Zoho: "Invalid email: xxx"
  → Send admin notification instead
  → Manual review needed
```

### Scenario 3: Bounce/Complaint
```
SES tracks bounces
  → If hard bounce: Remove from mailing list
  → If complaint: Stop sending
  → Update Zoho: "Customer email invalid"
```

---

## Testing SES Locally

### Use SES Simulator
```bash
# Test address that always succeeds
success@simulator.amazonses.com

# Test address that always bounces
bounce@simulator.amazonses.com

# Test address that always complains
complaint@simulator.amazonses.com

# Test address that always fails
suppressionlist@simulator.amazonses.com
```

### Test Email Sending
```javascript
// Automation/src/services/email-sender.js

const emailSender = new EmailSender();

await emailSender.sendBoardingPassEmail(
  'success@simulator.amazonses.com',  // Use simulator email
  'Test Passenger',
  'R56EFY',
  'https://s3.amazonaws.com/boarding-passes/test.pdf'
);

// Result: Email "sent" (SES simulator accepts it)
```

---

## Summary

| Item | Details |
|------|---------|
| **Credentials needed** | AWS SES API keys only |
| **Sender email** | Must be verified in AWS SES |
| **Integration point** | Ticket Resolver Service (recommended) |
| **Help from other services** | None needed |
| **Setup time** | ~1 hour |
| **Testing** | Use SES simulator emails |
| **Cost** | Free for first 62k emails/month |

---

## Implementation Checklist

- [ ] 1. Enable SES in AWS console
- [ ] 2. Verify sender email (or domain)
- [ ] 3. Request production access
- [ ] 4. Add .env variables (SES_SENDER_EMAIL, AWS_SES_REGION)
- [ ] 5. Create EmailSender class
- [ ] 6. Add to Ticket Resolver Service
- [ ] 7. Test with simulator emails
- [ ] 8. Deploy to Fargate
- [ ] 9. Monitor SES delivery in CloudWatch
- [ ] 10. Set up bounce/complaint handlers

