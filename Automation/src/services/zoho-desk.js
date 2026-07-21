require('dotenv').config();
const axios = require('axios');
const logger = require('../utils/logger');

let _accessToken = null;
let _expiresAt = 0;
let _tokenPromise = null;

function env(name, fallback = '') {
  return process.env[name] || fallback;
}

async function _refreshAccessToken() {
  const url = `${env('ZOHO_ACCOUNTS_BASE_URL', 'https://accounts.zoho.in')}/oauth/v2/token`;
  const params = {
    refresh_token: env('ZOHO_DESK_REFRESH_TOKEN'),
    client_id: env('ZOHO_DESK_CLIENT_ID'),
    client_secret: env('ZOHO_DESK_CLIENT_SECRET'),
    grant_type: 'refresh_token',
  };

  // Zoho's token endpoint returns HTTP 200 even on failure, with an { error } body
  // (e.g. invalid_code, invalid_client). validateStatus:true so we can inspect it
  // instead of blindly reading access_token (which would be undefined → 401 later).
  const resp = await axios.post(url, null, { params, timeout: 10000, validateStatus: () => true });

  const token = resp.data && resp.data.access_token;
  if (!token) {
    // Surface the REAL reason instead of masking it as a downstream 401.
    const errCode = resp.data && (resp.data.error || resp.data.error_description);
    const body = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
    logger.error({ status: resp.status, error: errCode, body, accountsHost: env('ZOHO_ACCOUNTS_BASE_URL', 'https://accounts.zoho.in') },
      'Zoho token refresh did not return an access_token — check refresh token, client id/secret, data center (.in vs .com), and Desk scopes');
    _accessToken = null;
    _expiresAt = 0;
    throw new Error(`Zoho token refresh failed: ${errCode || `status=${resp.status}`} body=${body}`);
  }

  _accessToken = token;
  const ttlSec = resp.data.expires_in || 3600;
  _expiresAt = Date.now() + (ttlSec - 60) * 1000;
  logger.info({ expiresInSec: ttlSec }, 'Refreshed Zoho Desk access token');
  return _accessToken;
}

async function _getAccessToken({ forceRefresh = false } = {}) {
  if (_tokenPromise) return _tokenPromise;
  if (!forceRefresh && _accessToken && Date.now() < _expiresAt) {
    return _accessToken;
  }
  _tokenPromise = _refreshAccessToken().finally(() => { _tokenPromise = null; });
  return _tokenPromise;
}

async function associateTag(ticketId, tagNames) {
  const orgId = env('ZOHO_DESK_ORG_ID');
  if (!orgId) throw new Error('ZOHO_DESK_ORG_ID is not configured');
  if (!ticketId) throw new Error('ticketId is required');

  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  const url = `${env('ZOHO_DESK_BASE_URL', 'https://desk.zoho.in')}/api/v1/tickets/${ticketId}/associateTag`;
  const payload = { tags };

  for (const attempt of [1, 2]) {
    const token = await _getAccessToken({ forceRefresh: attempt === 2 });
    const headers = {
      Authorization: `Zoho-oauthtoken ${token}`,
      orgId,
      'Content-Type': 'application/json',
    };

    const resp = await axios.post(url, payload, {
      headers,
      timeout: 10000,
      validateStatus: () => true,
    });

    if (resp.status === 401 && attempt === 1) {
      logger.warn('Zoho Desk returned 401; refreshing token and retrying');
      continue;
    }

    if (resp.status >= 400) {
      const body = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
      throw new Error(
        `Zoho Desk associateTag failed: status=${resp.status} body=${body} sent_payload=${JSON.stringify(payload)}`
      );
    }

    logger.info({ tags, ticketId }, 'Associated tags to Zoho Desk ticket');
    return;
  }
}

async function notifyCheckInSuccess(ticketId, { airline, pnr, s3Key, localPath, passengerName } = {}) {
  if (!ticketId) return;
  try {
    const tags = [`checkin_success_${airline}`];
    await associateTag(ticketId, tags);
    logger.info({ ticketId, tags, pnr }, 'Zoho Desk ticket tagged for check-in success');
  } catch (err) {
    logger.warn({ ticketId, err: err.message }, 'Failed to tag check-in success (non-fatal)');
  }
}

// ┌─ PARSE A ZOHO RECIPIENT FIELD (to/cc) INTO BARE EMAILS ───────────────────
// Zoho emits these as an RFC-5322 comma-separated string ("Alice" <a@x.com>, b@y.com)
// or a list of {name,email} dicts. Returns [] for falsy/unknown shapes.
// (Mirrors _parse_address_field in the Python Orchestrator service.)
function _parseAddressField(value) {
  if (!value) return [];
  const fromString = (s) =>
    String(s)
      .split(',')
      .map(part => {
        const m = part.match(/<([^>]+)>/);
        return (m ? m[1] : part).trim();
      })
      .filter(addr => addr && addr.includes('@'));

  if (typeof value === 'string') return fromString(value);
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item === 'string') out.push(...fromString(item));
      else if (item && typeof item === 'object') {
        const addr = item.email || item.emailAddress;
        if (typeof addr === 'string' && addr.trim()) out.push(addr.trim());
      }
    }
    return out;
  }
  return [];
}

// ┌─ GET LATEST INCOMING THREAD FOR A TICKET ─────────────────────────────────
// Returns { id, to, cc } for the customer's most recent inbound email thread, or
// null on any error (best-effort: an un-threaded reply beats no reply). The `id`
// feeds `inReplyToThreadId` on sendReply so the acknowledgement threads onto the
// requestor's original email.
// (Port of get_latest_incoming_thread in Orchestrator service/app/services/zoho/threads.py.)
async function getLatestIncomingThread(ticketId) {
  const orgId = env('ZOHO_DESK_ORG_ID');
  if (!orgId || !ticketId) {
    logger.warn({ ticketId }, 'getLatestIncomingThread: missing orgId/ticketId');
    return null;
  }

  const url = `${env('ZOHO_DESK_BASE_URL', 'https://desk.zoho.in')}/api/v1/tickets/${ticketId}/latestThread`;

  for (const attempt of [1, 2]) {
    try {
      const token = await _getAccessToken({ forceRefresh: attempt === 2 });
      const resp = await axios.get(url, {
        params: { needIncomingThread: 'true' },
        headers: { Authorization: `Zoho-oauthtoken ${token}`, orgId },
        timeout: 10000,
        validateStatus: () => true,
      });

      if (resp.status === 401 && attempt === 1) {
        logger.warn({ ticketId }, 'Zoho latestThread returned 401; refreshing token and retrying');
        continue;
      }
      if (resp.status === 404) {
        logger.info({ ticketId }, 'No latest incoming thread found for ticket (404)');
        return null;
      }
      if (resp.status >= 400) {
        logger.warn({ ticketId, status: resp.status }, 'Zoho latestThread API failed (non-fatal)');
        return null;
      }

      const data = resp.data || {};
      const threadId = data.id;
      if (!threadId) {
        logger.info({ ticketId }, 'latestThread response missing id');
        return null;
      }

      const to = _parseAddressField(data.to);
      const cc = _parseAddressField(data.cc);
      logger.info({ ticketId, threadId: String(threadId), to, cc }, 'Resolved latest incoming thread');
      return { id: String(threadId), to, cc };
    } catch (err) {
      logger.warn({ ticketId, err: err.message }, 'HTTP error fetching latest thread (non-fatal)');
      return null;
    }
  }
  return null;
}

// ┌─ SEND A CUSTOMER-FACING EMAIL REPLY ON A ZOHO DESK TICKET ─────────────────
// Wraps the Zoho Desk `sendReply` API. `fromEmail` defaults to
// ZOHO_REPLY_FROM_EMAIL_ADDRESS and MUST be a verified agent email in the
// ticket's department. Pass `inReplyToThreadId` (from getLatestIncomingThread)
// to thread the reply onto the customer's original email.
// (Port of send_reply in Orchestrator service/app/services/zoho/replies.py.)
async function sendReply(ticketId, {
  toEmail,
  content,
  contentType = 'html',
  ccEmails = null,
  bccEmails = null,
  fromEmail = null,
  channel = 'EMAIL',
  inReplyToThreadId = null,
} = {}) {
  const orgId = env('ZOHO_DESK_ORG_ID');
  if (!orgId) throw new Error('ZOHO_DESK_ORG_ID is not configured');
  if (!ticketId) throw new Error('sendReply requires a ticketId');
  const sender = fromEmail || env('ZOHO_REPLY_FROM_EMAIL_ADDRESS');
  if (!sender) throw new Error('ZOHO_REPLY_FROM_EMAIL_ADDRESS is not configured');
  if (!toEmail) throw new Error('sendReply requires a non-empty toEmail');

  const url = `${env('ZOHO_DESK_BASE_URL', 'https://desk.zoho.in')}/api/v1/tickets/${ticketId}/sendReply`;
  const payload = {
    channel,
    fromEmailAddress: sender,
    to: toEmail,
    contentType,
    content,
    isForward: false,
  };
  if (inReplyToThreadId) payload.inReplyToThreadId = inReplyToThreadId;
  if (ccEmails && ccEmails.length) payload.cc = ccEmails.filter(Boolean).join(',');
  if (bccEmails && bccEmails.length) payload.bcc = bccEmails.filter(Boolean).join(',');

  for (const attempt of [1, 2]) {
    const token = await _getAccessToken({ forceRefresh: attempt === 2 });
    const resp = await axios.post(url, payload, {
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        orgId,
        'Content-Type': 'application/json',
      },
      timeout: 15000,
      validateStatus: () => true,
    });

    if (resp.status === 401 && attempt === 1) {
      logger.warn({ ticketId }, 'Zoho sendReply returned 401; refreshing token and retrying');
      continue;
    }
    if (resp.status >= 400) {
      const body = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
      throw new Error(`Zoho Desk sendReply failed: status=${resp.status} body=${body}`);
    }

    logger.info({ ticketId, to: toEmail, threaded: !!inReplyToThreadId }, 'Sent customer reply on Zoho ticket');
    return;
  }
}

module.exports = { associateTag, notifyCheckInSuccess, getLatestIncomingThread, sendReply };
