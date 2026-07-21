// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// REQUESTOR NOTIFIER
// Acknowledges the REQUESTOR (the person who asked for the boarding pass) once
// per booking, after a successful check-in. Chooses the channel by environment:
//
//   • production → reply on the requestor's ORIGINAL Zoho Desk ticket thread
//                  (Zoho sendReply + inReplyToThreadId) so the acknowledgement
//                  lands in the same email thread they wrote in on.
//   • non-prod   → plain SES email to SES_NONPROD_RECIPIENTS (the real Zoho
//                  ticket is never touched during testing).
//
// Default-safe: only ENVIRONMENT==='production' contacts the real requestor.
// Everything here is best-effort / non-fatal — a notification failure must
// never fail the booking.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const logger = require('../utils/logger');
const EmailService = require('./email-service');
const { getLatestIncomingThread, sendReply } = require('./zoho-desk');

const log = logger.child({ component: 'requestor-notifier' });

// Build the HTML acknowledgement body shared by both channels.
function buildAckHtml({ requestorName, pnr, airline, results = [] }) {
  const rows = results.map(r => {
    const ok = r.status === 'success' || r.status === 'check_in_success';
    return `<tr>
      <td style="padding:4px 12px;">${r.passengerName || '—'}</td>
      <td style="padding:4px 12px;color:${ok ? '#28a745' : '#dc3545'};">
        ${ok ? '✅ Boarding pass downloaded' : `⚠️ ${r.status || 'failed'}`}
      </td>
    </tr>`;
  }).join('');

  return `
    <html>
      <head><style>body { font-family: Arial, sans-serif; color: #333; }</style></head>
      <body>
        <h2 style="color:#28a745;">✅ Your passengers have been checked in</h2>
        <p>Hello ${requestorName || 'there'},</p>
        <p>The boarding pass${results.length === 1 ? '' : 'es'} for your request
           (PNR <strong>${pnr}</strong>, ${String(airline || '').toUpperCase()}) have been processed:</p>
        <table style="border-collapse:collapse;">${rows}</table>
        <p>Each passenger has been emailed their boarding pass separately.</p>
        <hr>
      </body>
    </html>
  `;
}

/**
 * Acknowledge the requestor that their passengers are checked in.
 * Fires ONCE per booking. Non-fatal.
 *
 * @param {object} p
 * @param {string|number} [p.zohoTicketId]  Zoho Desk ticket id (prod in-thread reply)
 * @param {string} [p.requestorName]
 * @param {string} [p.requestorEmail]
 * @param {string} p.pnr
 * @param {string} p.airline
 * @param {Array<{passengerName:string,status:string}>} [p.results]
 */
async function notifyRequestorCheckInComplete({
  zohoTicketId,
  requestorName,
  requestorEmail,
  pnr,
  airline,
  results = [],
} = {}) {
  const environment = process.env.ENVIRONMENT || 'development';
  const isProd = environment === 'production';

  try {
    // ── PRODUCTION: reply on the requestor's original Zoho ticket thread ──
    if (isProd && zohoTicketId) {
      const content = buildAckHtml({ requestorName, pnr, airline, results });
      // Best-effort thread resolution — if it fails we still send (un-threaded).
      const thread = await getLatestIncomingThread(zohoTicketId);
      const toEmail = requestorEmail || thread?.to?.[0];

      if (!toEmail) {
        log.warn({ zohoTicketId, pnr }, '⚠️ No requestor email/thread recipient — skipping requestor ack');
        return { ok: true, skipped: true };
      }

      await sendReply(zohoTicketId, {
        toEmail,
        content,
        contentType: 'html',
        inReplyToThreadId: thread?.id || null,
        ccEmails: thread?.cc || null,
      });
      log.info({ zohoTicketId, pnr, toEmail, threaded: !!thread?.id },
        '✉️ Requestor acknowledged on Zoho ticket thread (prod)');
      return { ok: true };
    }

    // ── NON-PROD (or prod without a ticket): redirect to the test list via SES ──
    if (isProd && !zohoTicketId) {
      log.warn({ pnr }, 'Production but no zohoTicketId — falling back to SES requestor ack');
    }
    const emailService = new EmailService();
    return await emailService.sendRequestorAck({ requestorName, requestorEmail, pnr, airline, results });
  } catch (err) {
    log.warn({ zohoTicketId, pnr, err: err.message }, '⚠️ Failed to acknowledge requestor (non-fatal)');
    return { ok: false, error: err.message };
  }
}

module.exports = { notifyRequestorCheckInComplete };
