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
    // Local dev sends email through ministack/LocalStack SES, NOT real AWS — otherwise the
    // dummy "test" credentials produce "The security token included in the request is invalid".
    // SES_ENDPOINT_URL takes precedence; falls back to SQS_ENDPOINT_URL so a standard ministack
    // .env just works. Leave both unset in production to use real AWS SES.
    const sesEndpoint = process.env.SES_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL || null;
    // SES region MUST match the region the sender identity is verified in. Locally, ministack
    // (ministack/ready.d/init.sh) verifies the identities in ap-south-2, so this must resolve
    // to the same region. SES_REGION overrides; otherwise falls back to AWS_REGION (ap-south-2).
    const sesRegion = process.env.SES_REGION || process.env.AWS_REGION || 'ap-south-1';
    this.ses = new AWS.SES({
      region: sesRegion,
      ...(sesEndpoint ? { endpoint: sesEndpoint } : {}),
    });

    this.fromAddress = process.env.SES_FROM_ADDRESS;
    this.triageRecipients = (process.env.SES_TRIAGE_RECIPIENTS || '').split(',').filter(e => e.trim());
    this.alertRecipients = (process.env.SES_SYSTEM_ALERT_RECIPIENTS || '').split(',').filter(e => e.trim());

    // ┌─ ENVIRONMENT GATING (passenger + requestor mail) ──────────────
    // │ Real people (passengers, requestors) are only contacted in production.
    // │ Anywhere else the customer/requestor mail is redirected to a fixed test
    // │ list so we never email real customers from local/dev/uat. Default-safe:
    // │ ONLY the literal string 'production' is treated as prod — unset/typo →
    // │ non-prod redirect.
    // └────────────────────────────────────────────────────────────────
    this.environment = process.env.ENVIRONMENT || 'development';
    this.isProd = this.environment === 'production';
    this.nonProdRecipients = (process.env.SES_NONPROD_RECIPIENTS || '')
      .split(',').map(e => e.trim()).filter(Boolean);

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
    if (!this.isProd && this.nonProdRecipients.length === 0) {
      this.logger.warn({ environment: this.environment },
        '⚠️ SES_NONPROD_RECIPIENTS empty — passenger & requestor emails disabled in non-prod');
    }
  }

  // ┌─ RESOLVE CUSTOMER-FACING RECIPIENTS BY ENVIRONMENT ──────────────
  // │ prod      → the real customer/passenger address (if valid)
  // │ non-prod  → the SES_NONPROD_RECIPIENTS redirect list
  // │ returns [] when nothing valid is available → caller skips the send.
  // └──────────────────────────────────────────────────────────────────
  _resolveCustomerRecipients(customerEmail) {
    if (this.isProd) {
      return (customerEmail && customerEmail.includes('@')) ? [customerEmail] : [];
    }
    return this.nonProdRecipients;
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
   * Send a BUSINESS-OUTCOME failure notification to the triage team.
   * Used when the automation could not complete for a business reason (already
   * checked in, web check-in closed, invalid credentials, seat-selection popup)
   * — distinct from sendFailureAlert, which pages support for CODE/technical
   * failures. Goes to SES_TRIAGE_RECIPIENTS (the same team that gets successes),
   * NOT the system-alert on-call list. Internal email — no environment gating.
   */
  async sendTriageFailure(data) {
    const {
      pnr,
      passengerName,
      customerEmail,
      airline,
      errorMessage,
      errorTag,
      reason,
      runId,
      failedAt,
    } = data;

    if (!this.fromAddress || this.triageRecipients.length === 0) {
      this.logger.warn('⚠️ SES not configured — skipping triage failure email');
      return { ok: true, skipped: true };
    }

    const tag = String(errorTag || 'check-in-not-completed');
    const htmlBody = `
      <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; }
            .warn { color: #b8860b; }
            .details { background-color: #fff8e1; padding: 15px; border-radius: 5px; border-left: 4px solid #ffc107; }
            .details p { margin: 8px 0; }
            .label { font-weight: bold; }
          </style>
        </head>
        <body>
          <h2 class="warn">⚠️ Check-in not completed (business outcome) — needs manual handling</h2>
          <div class="details">
            <p><span class="label">Passenger:</span> ${passengerName}</p>
            <p><span class="label">PNR:</span> ${pnr}</p>
            <p><span class="label">Customer Email:</span> ${customerEmail || 'N/A'}</p>
            <p><span class="label">Airline:</span> ${String(airline || '').toUpperCase()}</p>
            <p><span class="label">Reason:</span> ${reason || errorMessage || 'Unknown'}</p>
            <p><span class="label">Tag:</span> ${tag}</p>
            <p><span class="label">When:</span> ${failedAt || new Date().toISOString()}</p>
            ${runId ? `<p><span class="label">Run ID:</span> ${runId}</p>` : ''}
          </div>
          <p>This was reached after the final retry (or is a terminal state), so no
             further automated attempts will be made. Please review and handle manually.</p>
          <hr>
        </body>
      </html>
    `;

    try {
      const result = await this.ses.sendEmail({
        Source: this.fromAddress,
        Destination: { ToAddresses: this.triageRecipients.map(e => e.trim()) },
        Message: {
          Subject: {
            Data: `⚠️ Check-in not completed: ${pnr} (${tag})`,
            Charset: 'UTF-8'
          },
          Body: { Html: { Data: htmlBody, Charset: 'UTF-8' } }
        },
        Tags: [
          { Name: 'service', Value: 'boarding-pass-automation' },
          { Name: 'event', Value: 'checkin-not-completed' },
          { Name: 'pnr', Value: pnr }
        ]
      }).promise();

      this.logger.info({
        messageId: result.MessageId,
        recipients: this.triageRecipients,
        pnr,
        tag,
      }, '⚠️ Triage failure (business outcome) email sent');

      return { ok: true, messageId: result.MessageId };
    } catch (err) {
      this.logger.error({
        error: err.message,
        recipients: this.triageRecipients,
        pnr
      }, '❌ Failed to send triage failure email');
      return { ok: false, error: err.message };
    }
  }

  /**
   * Send the boarding pass to the passenger (customer-facing email).
   * Called once per passenger after a successful download.
   *
   * Environment-gated recipients (see _resolveCustomerRecipients):
   *   • production → the real passenger address
   *   • non-prod   → the SES_NONPROD_RECIPIENTS redirect list (and the subject
   *                  is marked + the intended prod recipient is shown in-body)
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

    // Resolve recipients by environment (prod → real passenger, else → test list).
    const recipients = this._resolveCustomerRecipients(customerEmail);
    if (recipients.length === 0) {
      this.logger.warn({
        pnr,
        environment: this.environment,
        intendedRecipient: customerEmail,
      }, this.isProd
        ? '⚠️ Invalid passenger email — skipping customer email'
        : '⚠️ SES_NONPROD_RECIPIENTS empty — skipping customer email (non-prod)');
      return { ok: true, skipped: true };
    }

    // In non-prod, mark the mail and surface the address it WOULD reach in prod.
    const subjectPrefix = this.isProd ? '' : `[${this.environment.toUpperCase()}] `;
    const redirectNotice = this.isProd ? '' : `
            <p style="background:#fff3cd;border-left:4px solid #ffc107;padding:10px;">
              <strong>⚠️ ${this.environment} environment — redirected.</strong><br>
              In production this would be sent to the passenger: <strong>${customerEmail}</strong>
            </p>`;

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

          <div class="content">${redirectNotice}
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
          ToAddresses: recipients
        },
        Message: {
          Subject: {
            Data: `${subjectPrefix}✈️ Your Boarding Pass is Ready (${pnr})`,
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
        recipients,
        intendedRecipient: customerEmail,
        environment: this.environment,
        pnr
      }, '✉️ Customer boarding pass email sent');

      return { ok: true, messageId: result.MessageId };

    } catch (err) {
      this.logger.error({
        error: err.message,
        recipients,
        pnr
      }, '❌ Failed to send customer email');

      // Non-fatal — don't fail automation
      return { ok: false, error: err.message };
    }
  }

  /**
   * Send the requestor a check-in acknowledgement via plain SES.
   * This is the NON-PROD path only — in production the requestor is replied to
   * on their original Zoho ticket thread (see services/requestor-notifier.js).
   * Always sends to the SES_NONPROD_RECIPIENTS redirect list.
   *
   * @param {object} data
   * @param {string} data.requestorName
   * @param {string} data.requestorEmail   intended prod recipient (shown in-body)
   * @param {string} data.pnr
   * @param {string} data.airline
   * @param {Array<{passengerName:string,status:string}>} data.results
   */
  async sendRequestorAck(data) {
    const { requestorName, requestorEmail, pnr, airline, results = [] } = data;

    if (!this.fromAddress) {
      this.logger.warn('⚠️ SES_FROM_ADDRESS not configured — skipping requestor ack');
      return { ok: true, skipped: true };
    }
    if (this.nonProdRecipients.length === 0) {
      this.logger.warn({ pnr, environment: this.environment },
        '⚠️ SES_NONPROD_RECIPIENTS empty — skipping requestor ack (non-prod)');
      return { ok: true, skipped: true };
    }

    const rows = results.map(r => {
      const ok = r.status === 'success' || r.status === 'check_in_success';
      return `<tr>
        <td style="padding:4px 12px;">${r.passengerName || '—'}</td>
        <td style="padding:4px 12px;color:${ok ? '#28a745' : '#dc3545'};">
          ${ok ? '✅ Boarding pass downloaded' : `⚠️ ${r.status || 'failed'}`}
        </td>
      </tr>`;
    }).join('');

    const htmlBody = `
      <html>
        <head><style>body { font-family: Arial, sans-serif; color: #333; }</style></head>
        <body>
          <p style="background:#fff3cd;border-left:4px solid #ffc107;padding:10px;">
            <strong>⚠️ ${this.environment} environment — redirected.</strong><br>
            In production this would be replied on the requestor's Zoho ticket thread
            to: <strong>${requestorEmail || 'N/A'}</strong>
          </p>
          <h2 class="success">✅ Your passengers have been checked in</h2>
          <p>Hello ${requestorName || 'there'},</p>
          <p>The boarding pass${results.length === 1 ? '' : 'es'} for your request
             (PNR <strong>${pnr}</strong>, ${String(airline || '').toUpperCase()}) have been processed:</p>
          <table style="border-collapse:collapse;">${rows}</table>
          <p>Each passenger has been emailed their boarding pass separately.</p>
          <hr>
        </body>
      </html>
    `;

    try {
      const result = await this.ses.sendEmail({
        Source: this.fromAddress,
        Destination: { ToAddresses: this.nonProdRecipients },
        Message: {
          Subject: {
            Data: `[${this.environment.toUpperCase()}] ✅ Passengers checked in — ${pnr}`,
            Charset: 'UTF-8'
          },
          Body: { Html: { Data: htmlBody, Charset: 'UTF-8' } }
        },
        Tags: [
          { Name: 'service', Value: 'boarding-pass-automation' },
          { Name: 'event', Value: 'requestor-ack' },
          { Name: 'pnr', Value: pnr }
        ]
      }).promise();

      this.logger.info({
        messageId: result.MessageId,
        recipients: this.nonProdRecipients,
        intendedRequestor: requestorEmail,
        environment: this.environment,
        pnr
      }, '✉️ Requestor acknowledgement email sent (non-prod redirect)');

      return { ok: true, messageId: result.MessageId };
    } catch (err) {
      this.logger.error({ error: err.message, pnr }, '❌ Failed to send requestor ack');
      return { ok: false, error: err.message };
    }
  }
}

module.exports = EmailService;
