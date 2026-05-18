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
  logger.error({ err: err.message }, '🔴 Database pool error');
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
    }, '✅ Retrieved passengers from database');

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

// ┌─ CLOSE POOL ──────────────────────────────────────────────────────
async function closePool() {
  try {
    await pool.end();
    logger.info('✅ Database pool closed');
  } catch (err) {
    logger.error({ err: err.message }, '❌ Error closing database pool');
  }
}

module.exports = {
  getPassengersForPnr,
  closePool,
  pool,
};
