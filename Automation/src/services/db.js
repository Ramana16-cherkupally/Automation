// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// DATABASE UTILITY
// PostgreSQL connection pool for querying passenger data
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { Pool } = require('pg');
const logger = require('../utils/logger');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'uniglobe',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  logger.error({ err: err.message }, 'Database pool error');
});

// ┌─ GET ALL PASSENGERS FOR A PNR ────────────────────────────────────
async function getPassengersForPnr(pnr, bookingId) {
  try {
    const query = `
      SELECT
        id, booking_id, pnr, full_name, last_name,
        phone, email, ticket_id, passenger_order
      FROM passengers
      WHERE pnr = $1 AND booking_id = $2
      ORDER BY passenger_order ASC
    `;

    const result = await pool.query(query, [pnr, bookingId]);

    logger.info({
      pnr,
      booking_id: bookingId,
      count: result.rows.length,
    }, 'Retrieved passengers from database');

    return result.rows;

  } catch (err) {
    logger.error({
      pnr,
      booking_id: bookingId,
      err: err.message,
    }, '❌ Database query failed');

    throw err;
  }
}

// ┌─ UPSERT BOARDING PASS STATUS (SUCCESS) ─────────────────────────
// Creates record if not exists, updates if exists
// Includes gate and boarding_time extracted from PDF
async function updateBoardingPassSuccess(ticketId, s3Result, gate = null, boardingTime = null) {
  try {
    const query = `
      INSERT INTO boarding_passes (ticket_id, status, file_url, gate, boarding_time, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
      ON CONFLICT (ticket_id) DO UPDATE SET
        status = $2,
        file_url = $3,
        gate = $4,
        boarding_time = $5,
        updated_at = NOW()
      RETURNING id, ticket_id, status, file_url, gate, boarding_time
    `;

    const result = await pool.query(query, [
      ticketId,
      'success',
      s3Result?.httpsUrl || s3Result?.s3Url || s3Result?.s3Key,  // Use HTTPS URL for browser access
      gate || null,
      boardingTime || null,
    ]);

    logger.info({
      ticket_id: ticketId,
      status: 'success',
      https_url: s3Result?.httpsUrl,
      s3_url: s3Result?.s3Url,
      gate,
      boarding_time: boardingTime,
      updated_row: result.rows[0],
    }, '✅ Boarding pass record created/updated to SUCCESS (with gate & boarding time)');

    return result.rows[0];

  } catch (err) {
    logger.error({
      ticket_id: ticketId,
      err: err.message,
    }, '❌ Failed to upsert boarding pass status (success)');
    throw err;
  }
}

// ┌─ UPSERT BOARDING PASS STATUS (PENDING/FAILED) ──────────────────
// Creates record if not exists, updates if exists
async function updateBoardingPassPending(ticketId, reason) {
  try {
    const query = `
      INSERT INTO boarding_passes (ticket_id, status, created_at, updated_at)
      VALUES ($1, $2, NOW(), NOW())
      ON CONFLICT (ticket_id) DO UPDATE SET
        status = $2,
        updated_at = NOW()
      RETURNING id, ticket_id, status
    `;

    const result = await pool.query(query, [ticketId, 'pending']);

    logger.info({
      ticket_id: ticketId,
      status: 'pending',
      reason,
      updated_row: result.rows[0],
    }, '📌 Boarding pass record created/updated to PENDING');

    return result.rows[0];

  } catch (err) {
    logger.error({
      ticket_id: ticketId,
      reason,
      err: err.message,
    }, '❌ Failed to upsert boarding pass status (pending)');
    throw err;
  }
}

// ┌─ CLOSE POOL ──────────────────────────────────────────────────────
async function closePool() {
  try {
    await pool.end();
    logger.info('Database pool closed');
  } catch (err) {
    logger.error({ err: err.message }, '❌ Error closing database pool');
  }
}

module.exports = {
  getPassengersForPnr,
  updateBoardingPassSuccess,
  updateBoardingPassPending,
  closePool,
  pool,
};
