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

// ┌─ NORMALIZE BOARDING TIME TO TIMESTAMP ──────────────────────────
// The PDF extractor returns bare time strings like "17:10".
// The boarding_time DB column is `timestamp without time zone`,
// so we need to convert bare HH:MM into a full ISO timestamp.
function normalizeBoardingTime(boardingTime) {
  if (!boardingTime) return null;
  // Already a full date/timestamp string — return as-is
  if (/\d{4}-\d{2}-\d{2}/.test(boardingTime)) return boardingTime;
  // Bare time string like "17:10" → prepend today's date
  if (/^\d{1,2}:\d{2}$/.test(boardingTime)) {
    const today = new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
    return `${today}T${boardingTime}:00`;
  }
  return null; // unrecognized format — don't crash the DB write
}

// ┌─ UPSERT BOARDING PASS STATUS (SUCCESS) ─────────────────────────
// Creates record if not exists, updates if exists
// Includes gate and boarding_time extracted from PDF
async function updateBoardingPassSuccess(ticketId, s3Result, gate = null, boardingTime = null) {
  const normalizedBoardingTime = normalizeBoardingTime(boardingTime);
  try {
    let result = await pool.query(`
      UPDATE boarding_passes 
      SET status = $2, file_url = $3, gate = $4, boarding_time = $5 
      WHERE ticket_id = $1 
      RETURNING id, ticket_id, status, file_url, gate, boarding_time
    `, [
      ticketId,
      'success',
      s3Result?.httpsUrl || s3Result?.s3Url || s3Result?.s3Key,
      gate || null,
      normalizedBoardingTime,
    ]);

    if (result.rowCount === 0) {
      result = await pool.query(`
        INSERT INTO boarding_passes (id, ticket_id, status, file_url, gate, boarding_time, created_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, NOW())
        RETURNING id, ticket_id, status, file_url, gate, boarding_time
      `, [
        ticketId,
        'success',
        s3Result?.httpsUrl || s3Result?.s3Url || s3Result?.s3Key,
        gate || null,
        normalizedBoardingTime,
      ]);
    }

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
    let result = await pool.query(`
      UPDATE boarding_passes 
      SET status = $2 
      WHERE ticket_id = $1 
      RETURNING id, ticket_id, status
    `, [ticketId, 'pending']);

    if (result.rowCount === 0) {
      result = await pool.query(`
        INSERT INTO boarding_passes (id, ticket_id, status, created_at)
        VALUES (gen_random_uuid(), $1, $2, NOW())
        RETURNING id, ticket_id, status
      `, [ticketId, 'pending']);
    }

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
