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

  const resp = await axios.post(url, null, { params, timeout: 10000 });
  _accessToken = resp.data.access_token;
  const ttlSec = resp.data.expires_in || 3600;
  _expiresAt = Date.now() + (ttlSec - 60) * 1000;
  logger.info('Refreshed Zoho Desk access token');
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

module.exports = { associateTag, notifyCheckInSuccess };
