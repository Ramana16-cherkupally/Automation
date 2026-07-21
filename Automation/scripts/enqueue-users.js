#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ENQUEUE USERS — Push users.json bookings into SQS priority queues
//
// This is a one-shot PRODUCER script. It reads users.json, transforms each
// booking into the SQS message format expected by sqs-consumer.js, and
// sends it to the correct queue based on the booking's priority field.
//
// It ALSO seeds the relevant Postgres tables so the automation's downstream
// DB writes (boarding_passes) have a valid FK chain:
//   bookings → passengers → airline_tickets → boarding_passes (pending)
//   tickets  (the Zoho ticket, keyed by zoho_ticket_id)
//
// ID model (see users.json):
//   • zohoTicketId  — booking-level numeric Zoho Desk id (e.g. 255848000000884093),
//                     used ONLY for Zoho Desk tagging. Stored in tickets.zoho_ticket_id.
//   • ticket_id     — a generated UUID per passenger = airline_tickets.id, used as the
//                     boarding_passes FK. NOT the same as the Zoho id.
//
// The automation consumer (sqs-consumer-service.js) is a separate process
// that polls these queues. It NEVER reads users.json.
//
// Usage:
//   npm run enqueue-users
//   npm run enqueue-users -- --input=path/to/custom-users.json
//   npm run enqueue-users -- --no-seed      # skip DB seeding, only enqueue
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const { SQS, SendMessageCommand } = require('@aws-sdk/client-sqs');

// ┌─ CLI ARGS ────────────────────────────────────────────────────────────
function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    args[k] = v !== undefined ? v : true;
  }
  return args;
}

// ┌─ DETERMINISTIC UUID (v5-style) ───────────────────────────────────────
// Produces a stable UUID from a key string so re-running enqueue upserts the
// SAME rows (idempotent) instead of creating duplicates. Distinct from the
// numeric Zoho id by construction.
function deterministicUuid(key) {
  const h = crypto.createHash('sha1').update(String(key)).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // RFC-4122 variant
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const isUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

// ┌─ INITIALIZE SQS CLIENT ──────────────────────────────────────────────
function createSQSClient() {
  const config = {
    region: process.env.AWS_REGION || 'ap-south-2',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  };

  // If using LocalStack/ministack, set the endpoint
  if (process.env.SQS_ENDPOINT_URL) {
    config.endpoint = process.env.SQS_ENDPOINT_URL;
  }

  return new SQS(config);
}

// ┌─ INITIALIZE POSTGRES POOL ────────────────────────────────────────────
function createDbPool() {
  if (process.env.DATABASE_URL) {
    return new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    database: process.env.DB_NAME || 'uniglobe',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
  });
}

// ┌─ SEED DB FOR ONE BOOKING ─────────────────────────────────────────────
// Idempotent: re-running enqueue upserts the same rows. Returns the per-passenger
// airline-ticket UUIDs (aligned with booking.passengers order) so the SQS message
// can carry the exact ticket_id the boarding_passes row was seeded with.
async function seedBookingTables(pool, user, booking) {
  const pnr = booking.pnr;
  const zohoTicketId = booking.zohoTicketId || booking.zoho_ticket_id || null;
  const passengers = booking.passengers || [];

  // booking id: use the provided UUID, else derive a stable one from the PNR
  const bookingId = isUuid(user.bookingId) ? user.bookingId : deterministicUuid(`booking:${pnr}`);

  const client = await pool.connect();
  const ticketIds = [];
  try {
    await client.query('BEGIN');

    // bookings (pnr is unique) — keep existing id if the PNR already exists
    const bookingRow = await client.query(
      `INSERT INTO bookings (id, pnr, status, created_at)
       VALUES ($1, $2, 'confirmed', NOW())
       ON CONFLICT (pnr) DO UPDATE SET status = EXCLUDED.status
       RETURNING id`,
      [bookingId, pnr]
    );
    const effectiveBookingId = bookingRow.rows[0].id;

    // tickets (Zoho) — one per booking, keyed by the unique zoho_ticket_id
    if (zohoTicketId) {
      await client.query(
        `INSERT INTO tickets (zoho_ticket_id, customer_email, customer_name, is_handed_over, created_at, updated_at)
         VALUES ($1, $2, $3, false, NOW(), NOW())
         ON CONFLICT (zoho_ticket_id) DO UPDATE
           SET customer_email = EXCLUDED.customer_email,
               customer_name  = EXCLUDED.customer_name,
               updated_at     = NOW()`,
        [String(zohoTicketId), booking.requestor?.email || null, booking.requestor?.name || user.name || null]
      );
    }

    // passengers + airline_tickets + boarding_passes (one chain per passenger)
    for (let i = 0; i < passengers.length; i++) {
      const p = passengers[i];
      const firstName = p.firstName || p.first_name || '';
      const lastName = p.lastName || p.last_name || '';
      const email = p.email || '';
      const phone = p.phone || '';

      const passengerId = deterministicUuid(`passenger:${effectiveBookingId}:${email}:${firstName}:${lastName}`);
      // Airline ticket UUID — random per the design, but derived deterministically so
      // re-runs are idempotent. This is what becomes boarding_passes.ticket_id.
      const airlineTicketId = deterministicUuid(`airline_ticket:${passengerId}:${pnr}`);

      await client.query(
        `INSERT INTO passengers (id, booking_id, first_name, last_name, email, phone)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE
           SET booking_id = EXCLUDED.booking_id,
               first_name = EXCLUDED.first_name,
               last_name  = EXCLUDED.last_name,
               email      = EXCLUDED.email,
               phone      = EXCLUDED.phone`,
        [passengerId, effectiveBookingId, firstName, lastName, email, phone]
      );

      await client.query(
        `INSERT INTO airline_tickets (id, passenger_id, airline_pnr, ticket_status, seat_number)
         VALUES ($1, $2, $3, 'issued', $4)
         ON CONFLICT (id) DO UPDATE
           SET passenger_id  = EXCLUDED.passenger_id,
               airline_pnr   = EXCLUDED.airline_pnr,
               ticket_status = EXCLUDED.ticket_status`,
        [airlineTicketId, passengerId, pnr, booking.seatPreference || null]
      );

      // Pre-seed a pending boarding_passes row (the automation later UPDATEs it to success
      // WHERE ticket_id = airlineTicketId). Insert-if-absent avoids duplicates on re-run.
      await client.query(
        `INSERT INTO boarding_passes (id, ticket_id, status, created_at)
         SELECT $1, $2, 'pending', NOW()
         WHERE NOT EXISTS (SELECT 1 FROM boarding_passes WHERE ticket_id = $2)`,
        [deterministicUuid(`boarding_pass:${airlineTicketId}`), airlineTicketId]
      );

      ticketIds.push(airlineTicketId);
    }

    await client.query('COMMIT');
    return { bookingId: effectiveBookingId, ticketIds };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { });
    throw err;
  } finally {
    client.release();
  }
}

// ┌─ TRANSFORM BOOKING → SQS MESSAGE BODY ───────────────────────────────
// Matches the format expected by sqs-consumer.js transformToAutomationFormat()
// Required fields: booking_id, pnr, flight, passengers, requestor, priority
// `ticketIds` (optional) are the per-passenger airline_tickets UUIDs from seeding.
function buildMessageBody(user, booking, ticketIds = []) {
  const passengers = booking.passengers || [];
  return {
    booking_id: user.booking_id || user.bookingId || `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    pnr: booking.pnr,
    priority: (booking.priority || 'LOW').toUpperCase(),
    // Booking-level Zoho Desk ticket id — used for Zoho tagging (NOT the airline ticket id).
    zoho_ticket_id: booking.zohoTicketId || booking.zoho_ticket_id || null,

    flight: {
      airline: (booking.flight?.airline || booking.airline || '').toUpperCase(),
      flight_number: booking.flight?.flight_number || booking.flight?.flightNumber || '',
      departure_airport: booking.flight?.departure_airport || booking.flight?.departureAirport || '',
      arrival_airport: booking.flight?.arrival_airport || booking.flight?.arrivalAirport || '',
      departure_time: booking.flight?.departure_time || booking.flight?.departureTime || '',
      is_onward_journey: booking.isOnwardJourney ?? booking.is_onward_journey ?? booking.flight?.isOnwardJourney ?? booking.flight?.is_onward_journey ?? true,
    },

    requestor: {
      name: booking.requestor?.name || user.name || '',
      email: booking.requestor?.email || '',
      phone: booking.requestor?.phone || '',
    },

    passengers: passengers.map((p, idx) => ({
      // ticket_id = airline_tickets.id (UUID) from seeding; fall back to a generated UUID
      // so the message is still valid when DB seeding is skipped.
      ticket_id: ticketIds[idx] || deterministicUuid(`airline_ticket:${booking.pnr}:${p.email || ''}:${p.firstName || p.first_name || ''}:${idx}`),
      first_name: p.firstName || p.first_name || '',
      last_name: p.lastName || p.last_name || '',
      full_name: p.fullName || p.full_name || `${p.firstName || p.first_name || ''} ${p.lastName || p.last_name || ''}`.trim(),
      email: p.email || '',
      phone: p.phone || '',
      date_of_birth: p.dateOfBirth || p.date_of_birth || '',
    })),
  };
}

// ┌─ MAIN ────────────────────────────────────────────────────────────────
(async () => {
  const args = parseArgs();
  const seedDb = !args['no-seed'];

  // ── Validate env vars ─────────────────────────────────────────────
  const highQueueUrl = process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL;
  const lowQueueUrl = process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL;

  if (!highQueueUrl || !lowQueueUrl) {
    console.error('❌ Missing required environment variables:');
    if (!highQueueUrl) console.error('   SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL');
    if (!lowQueueUrl) console.error('   SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL');
    process.exit(1);
  }

  if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
    console.error('❌ AWS credentials missing in .env file');
    process.exit(1);
  }

  // ── Load users.json ───────────────────────────────────────────────
  const inputPath = path.resolve(process.cwd(), args.input || 'src/config/users.json');

  if (!fs.existsSync(inputPath)) {
    console.error(`❌ Input file not found: ${inputPath}`);
    console.error('   Copy src/config/users.example.json → src/config/users.json and fill it in.');
    process.exit(1);
  }

  const { users } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

  if (!users || users.length === 0) {
    console.error('❌ No users found in input file.');
    process.exit(1);
  }

  // ── Flatten all bookings ──────────────────────────────────────────
  const queue = [];
  for (const user of users) {
    for (const booking of (user.bookings || [])) {
      queue.push({ user, booking });
    }
  }

  if (queue.length === 0) {
    console.error('❌ No bookings found in input file.');
    process.exit(1);
  }

  // ── Enqueue ───────────────────────────────────────────────────────
  const sqs = createSQSClient();
  const pool = seedDb ? createDbPool() : null;

  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  📨 ENQUEUE USERS → SQS Priority Queues`);
  console.log(`  Total bookings : ${queue.length}`);
  console.log(`  Input file     : ${inputPath}`);
  console.log(`  DB seeding     : ${seedDb ? 'ON' : 'OFF (--no-seed)'}`);
  console.log(`  High Queue     : ${highQueueUrl}`);
  console.log(`  Low Queue      : ${lowQueueUrl}`);
  console.log(`  Timestamp      : ${new Date().toISOString()}`);
  console.log(`${'═'.repeat(60)}\n`);

  const results = { HIGH: 0, LOW: 0, FAILED: 0, SEEDED: 0, SEED_FAILED: 0 };

  for (let i = 0; i < queue.length; i++) {
    const { user, booking } = queue[i];

    // ── Seed DB first so the message carries the seeded airline-ticket UUIDs ──
    let ticketIds = [];
    if (seedDb) {
      try {
        const seeded = await seedBookingTables(pool, user, booking);
        ticketIds = seeded.ticketIds;
        results.SEEDED++;
        console.log(`  [${i + 1}/${queue.length}] 🌱 Seeded DB — PNR:${booking.pnr} (booking ${seeded.bookingId}, ${ticketIds.length} ticket(s))`);
      } catch (seedErr) {
        results.SEED_FAILED++;
        console.error(`  [${i + 1}/${queue.length}] ⚠️  DB seed failed — PNR:${booking.pnr} — ${seedErr.message} (continuing to enqueue)`);
      }
    }

    const messageBody = buildMessageBody(user, booking, ticketIds);
    const priority = messageBody.priority;
    const queueUrl = priority === 'HIGH' ? highQueueUrl : lowQueueUrl;

    try {
      const command = new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(messageBody),
      });

      const response = await sqs.send(command);

      console.log(`  [${i + 1}/${queue.length}] ✅ ${priority} — PNR:${booking.pnr} (${user.name || user.id}) → MessageId: ${response.MessageId}`);
      if (priority === 'HIGH') {
        results.HIGH++;
      } else {
        results.LOW++;
      }

    } catch (err) {
      console.error(`  [${i + 1}/${queue.length}] ❌ FAILED — PNR:${booking.pnr} (${user.name || user.id}) — ${err.message}`);
      results.FAILED++;
    }
  }

  if (pool) await pool.end().catch(() => { });

  // ── Summary ───────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  ✅ Enqueue complete`);
  console.log(`  HIGH priority : ${results.HIGH}`);
  console.log(`  LOW  priority : ${results.LOW}`);
  console.log(`  FAILED        : ${results.FAILED}`);
  if (seedDb) {
    console.log(`  DB seeded     : ${results.SEEDED}`);
    console.log(`  DB seed fail  : ${results.SEED_FAILED}`);
  }
  console.log(`${'═'.repeat(60)}\n`);
  process.exit(results.FAILED > 0 ? 1 : 0);
})();
