// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// EMAIL SERVICE — SES Integration
// Send success notifications and failure alerts
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const AWS = require('aws-sdk');
const logger = require('../utils/logger');

class EmailService {
  constructor() {
    // ┌─ READ ALL EMAIL CONFIG FROM .env ONLY ──────────────────────────
    // │ Never hardcode email addresses
    // │ All config must come from environment variables
    // └────────────────────────────────────────────────────────────────
    this.ses = new AWS.SES({
      region: process.env.AWS_REGION || 'ap-south-1'
    });

    this.fromAddress = process.env.SES_FROM_ADDRESS;
    this.triageRecipients = (process.env.SES_TRIAGE_RECIPIENTS || '').split(',').filter(e => e.trim());
    this.alertRecipients = (process.env.SES_SYSTEM_ALERT_RECIPIENTS || '').split(',').filter(e => e.trim());
    this.logger = logger.child({ component: 'email-service' });

    // ┌─ VALIDATION ──────────────────────────────────────────────────
    if (!this.fromAddress) {
      this.logger.warn('⚠️ SES_FROM_ADDRESS not in .env — emails disabled');
    }
    if (this.triageRecipients.length === 0) {
      this.logger.warn('⚠️ SES_TRIAGE_RECIPIENTS not in .env — success emails disabled');
    }
    if (this.alertRecipients.length === 0) {
      this.logger.warn('⚠️ SES_SYSTEM_ALERT_RECIPIENTS not in .env — failure alerts disabled');
    }
  }

  /**
   * Send success notification to triage team
   * Called when boarding pass successfully downloaded
   */
  async sendSuccessNotification(data) {
    const {
      pnr,
      passengerName,
      customerEmail,
      s3Url,
      airline,
      runId,
      downloadedAt
    } = data;

    if (!this.fromAddress || this.triageRecipients.length === 0) {
      this.logger.warn('⚠️ SES not configured — skipping success email');
      return { ok: true, skipped: true };
    }

    const htmlBody = `
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; }
            .success { color: #28a745; }
            .details { background-color: #f5f5f5; padding: 15px; border-radius: 5px; }
            .details p { margin: 8px 0; }
            .label { font-weight: bold; }
          </style>
        </head>
        <body>
          <h2 class="success">✅ Boarding Pass Successfully Downloaded</h2>

          <div class="details">
            <p><span class="label">Passenger:</span> ${passengerName}</p>
            <p><span class="label">PNR:</span> ${pnr}</p>
            <p><span class="label">Customer Email:</span> ${customerEmail}</p>
            <p><span class="label">Airline:</span> ${airline.toUpperCase()}</p>
            <p><span class="label">Downloaded:</span> ${downloadedAt}</p>
            <p><span class="label">Run ID:</span> ${runId}</p>
          </div>

          <h3>Download Link</h3>
          <p>
            <a href="${s3Url}" style="background-color: #007bff; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; display: inline-block;">
              View Boarding Pass on S3
            </a>
          </p>

          <hr>
        </body>
      </html>
    `;

    try {
      const result = await this.ses.sendEmail({
        Source: this.fromAddress,
        Destination: {
          ToAddresses: this.triageRecipients.map(email => email.trim())
        },
        Message: {
          Subject: {
            Data: `✅ Boarding Pass Downloaded: ${pnr} (${passengerName})`,
            Charset: 'UTF-8'
          },
          Body: {
            Html: {
              Data: htmlBody,
              Charset: 'UTF-8'
            }
          }
        },
        Tags: [
          { Name: 'service', Value: 'boarding-pass-automation' },
          { Name: 'event', Value: 'pass-downloaded' },
          { Name: 'pnr', Value: pnr }
        ]
      }).promise();

      this.logger.info({
        messageId: result.MessageId,
        recipients: this.triageRecipients,
        pnr,
        passenger: passengerName
      }, '✅ Success notification email sent');

      return { ok: true, messageId: result.MessageId };

    } catch (err) {
      this.logger.error({
        error: err.message,
        recipients: this.triageRecipients,
        pnr
      }, '❌ Failed to send success notification email');

      // Non-fatal — don't fail automation
      return { ok: false, error: err.message };
    }
  }

  /**
   * Send failure alert to support team
   * Called when boarding pass automation fails
   */
  async sendFailureAlert(data) {
    const {
      pnr,
      passengerName,
      customerEmail,
      airline,
      errorMessage,
      errorType,
      errorTag,
      runId,
      failedAt,
      url
    } = data;

    if (!this.fromAddress || this.alertRecipients.length === 0) {
      this.logger.warn('⚠️ SES not configured — skipping alert email');
      return { ok: true, skipped: true };
    }

    const htmlBody = `
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; }
            .alert { color: #dc3545; }
            .details { background-color: #fff3cd; padding: 15px; border-radius: 5px; border-left: 4px solid #dc3545; }
            .details p { margin: 8px 0; }
            .label { font-weight: bold; }
            .error-box { background-color: #f8d7da; padding: 12px; border-radius: 5px; margin: 10px 0; border-left: 4px solid #dc3545; }
          </style>
        </head>
        <body>
          <h2 class="alert">❌ ALERT: Boarding Pass Automation Failed</h2>

          <div class="details">
            <p><span class="label">Passenger:</span> ${passengerName}</p>
            <p><span class="label">PNR:</span> ${pnr}</p>
            <p><span class="label">Customer Email:</span> ${customerEmail}</p>
            <p><span class="label">Airline:</span> ${airline.toUpperCase()}</p>
            <p><span class="label">Failed At:</span> ${failedAt}</p>
            <p><span class="label">Run ID:</span> ${runId}</p>
            <p><span class="label">Last URL:</span> ${url}</p>
          </div>

          <h3>Error Details</h3>
          <div class="error-box">
            <p><span class="label">Type:</span> ${errorType}</p>
            <p><span class="label">Tag:</span> ${errorTag}</p>
            <p><span class="label">Message:</span> ${errorMessage}</p>
          </div>

          <h3>Recommended Actions</h3>
          <ul>
            <li>Check logs: \`logs/${runId}/run.log\`</li>
            <li>Review error tag for Zoho tagging</li>
            <li>Determine if retry is needed</li>
            <li>Contact customer if manual intervention required</li>
          </ul>

          <hr>
        </body>
      </html>
    `;

    try {
      const result = await this.ses.sendEmail({
        Source: this.fromAddress,
        Destination: {
          ToAddresses: this.alertRecipients.map(email => email.trim())
        },
        Message: {
          Subject: {
            Data: `❌ ALERT: Boarding Pass Automation Failed - ${pnr} (${errorTag})`,
            Charset: 'UTF-8'
          },
          Body: {
            Html: {
              Data: htmlBody,
              Charset: 'UTF-8'
            }
          }
        },
        Tags: [
          { Name: 'service', Value: 'boarding-pass-automation' },
          { Name: 'event', Value: 'pass-failed' },
          { Name: 'error-tag', Value: errorTag },
          { Name: 'pnr', Value: pnr }
        ]
      }).promise();

      this.logger.info({
        messageId: result.MessageId,
        recipients: this.alertRecipients,
        pnr,
        errorTag
      }, '⚠️ Failure alert email sent');

      return { ok: true, messageId: result.MessageId };

    } catch (err) {
      this.logger.error({
        error: err.message,
        recipients: this.alertRecipients,
        pnr
      }, '❌ Failed to send failure alert email');

      // Non-fatal — don't fail automation
      return { ok: false, error: err.message };
    }
  }

  /**
   * Send customer email with boarding pass link
   * Optional: Send directly to customer
   */
  async sendCustomerEmail(data) {
    const {
      customerEmail,
      passengerName,
      pnr,
      s3Url,
      airline
    } = data;

    if (!this.fromAddress) {
      this.logger.warn('⚠️ SES_FROM_ADDRESS not configured — skipping customer email');
      return { ok: true, skipped: true };
    }

    // Validate email
    if (!customerEmail || !customerEmail.includes('@')) {
      this.logger.warn({
        email: customerEmail,
        pnr
      }, '⚠️ Invalid customer email — skipping');
      return { ok: false, error: 'Invalid email address' };
    }

    const htmlBody = `
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; color: #333; }
            .header { background-color: #007bff; color: white; padding: 20px; border-radius: 5px; }
            .content { padding: 20px; }
            .button { background-color: #28a745; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; display: inline-block; margin: 10px 0; }
          </style>
        </head>
        <body>
          <div class="header">
            <h2>✈️ Your Boarding Pass is Ready!</h2>
          </div>

          <div class="content">
            <p>Hello ${passengerName},</p>

            <p>Your boarding pass for flight <strong>${pnr}</strong> has been successfully generated and is ready to download.</p>

            <p>
              <a href="${s3Url}" class="button">
                📥 Download Boarding Pass
              </a>
            </p>

            <h3>Booking Details</h3>
            <ul>
              <li><strong>Booking Reference:</strong> ${pnr}</li>
              <li><strong>Airline:</strong> ${airline.toUpperCase()}</li>
              <li><strong>Status:</strong> Ready to check in</li>
            </ul>

            <h3>What's Next?</h3>
            <ol>
              <li>Download your boarding pass using the link above</li>
              <li>Save it on your phone or print it</li>
              <li>Proceed to check-in counter or self-service kiosk</li>
              <li>Have your ID and boarding pass ready</li>
            </ol>

            <p>Safe travels!</p>

            <hr>
          </div>
        </body>
      </html>
    `;

    try {
      const result = await this.ses.sendEmail({
        Source: this.fromAddress,
        Destination: {
          ToAddresses: [customerEmail]
        },
        Message: {
          Subject: {
            Data: `✈️ Your Boarding Pass is Ready (${pnr})`,
            Charset: 'UTF-8'
          },
          Body: {
            Html: {
              Data: htmlBody,
              Charset: 'UTF-8'
            }
          }
        },
        Tags: [
          { Name: 'service', Value: 'boarding-pass-automation' },
          { Name: 'event', Value: 'customer-notification' },
          { Name: 'pnr', Value: pnr }
        ]
      }).promise();

      this.logger.info({
        messageId: result.MessageId,
        recipient: customerEmail,
        pnr
      }, '✉️ Customer boarding pass email sent');

      return { ok: true, messageId: result.MessageId };

    } catch (err) {
      this.logger.error({
        error: err.message,
        recipient: customerEmail,
        pnr
      }, '❌ Failed to send customer email');

      // Non-fatal — don't fail automation
      return { ok: false, error: err.message };
    }
  }
}

module.exports = EmailService;
