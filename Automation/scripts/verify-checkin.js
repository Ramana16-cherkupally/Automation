#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// VERIFY CHECK-IN — one-shot verification of a batch/enqueue run
//
// Reads the SAME users.json that enqueue-users.js consumes, then for every
// PNR reports:
//   • SQS checkin queue depths (should be drained to 0/0 after a run)
//   • boarding_passes DB rows per status (expect success == passenger count)
//   • S3 objects under boarding-passes/<airline>/<PNR>/ (one PDF per passenger)
// and prints a PASS/FAIL verdict per PNR + overall.
//
// Read-only: it never writes to the DB, SQS, or S3. Runs on the HOST (same
// endpoints as enqueue-users.js: localhost:4566 / localhost:5432 from .env).
//
// Usage:
//   npm run verify
//   npm run verify -- --input=path/to/custom-users.json
//   npm run verify -- --files          # also list each S3 object key
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { SQS, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');

// ┌─ CLI ARGS ────────────────────────────────────────────────────────────
function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    args[k] = v !== undefined ? v : true;
  }
  return args;
}

// ┌─ CLIENTS (mirror enqueue-users.js so .env "just works") ───────────────
function createDbPool() {
  if (process.env.DATABASE_URL) return new Pool({ connectionString: process.env.DATABASE_URL });
  return new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    database: process.env.DB_NAME || 'uniglobe',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
  });
}

function createS3Client() {
  const endpoint = process.env.S3_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL || null;
  return new S3Client({
    region: process.env.AWS_S3_REGION || process.env.AWS_REGION || 'ap-south-2',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  });
}

function createSQSClient() {
  return new SQS({
    region: process.env.AWS_REGION || 'ap-south-2',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
    ...(process.env.SQS_ENDPOINT_URL ? { endpoint: process.env.SQS_ENDPOINT_URL } : {}),
  });
}

// ┌─ S3: list every object under boarding-passes/, bucket by PNR ──────────
// Key shape: boarding-passes/<airline>/<PNR>/<passenger>.pdf  → segment[2] = PNR.
async function listS3ByPnr(s3, bucket) {
  const byPnr = new Map();  // pnr -> [keys]
  let ContinuationToken;
  do {
    const res = await s3.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: 'boarding-passes/',
      ContinuationToken,
    }));
    for (const obj of (res.Contents || [])) {
      const seg = obj.Key.split('/');
      const pnr = seg[2];
      if (!pnr) continue;
      if (!byPnr.has(pnr)) byPnr.set(pnr, []);
      byPnr.get(pnr).push(obj.Key);
    }
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return byPnr;
}

// ┌─ SQS queue depth ─────────────────────────────────────────────────────
async function queueDepth(sqs, url) {
  if (!url) return null;
  try {
    const res = await sqs.send(new GetQueueAttributesCommand({
      QueueUrl: url,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    }));
    return {
      visible: res.Attributes?.ApproximateNumberOfMessages ?? '?',
      inFlight: res.Attributes?.ApproximateNumberOfMessagesNotVisible ?? '?',
    };
  } catch (err) {
    return { error: err.message };
  }
}

const pad = (s, n) => String(s).padEnd(n);

// ┌─ MAIN ────────────────────────────────────────────────────────────────
(async () => {
  const args = parseArgs();

  // 1. Load the same users.json enqueue-users.js uses, flatten to bookings.
  const inputPath = path.resolve(process.cwd(), args.input || 'src/config/users.json');
  if (!fs.existsSync(inputPath)) {
    console.error(`❌ Input file not found: ${inputPath}`);
    process.exit(1);
  }
  const { users } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const bookings = [];
  for (const u of (users || [])) {
    for (const b of (u.bookings || [])) {
      bookings.push({
        pnr: b.pnr,
        priority: (b.priority || 'LOW').toUpperCase(),
        pax: (b.passengers || []).length || 1,
      });
    }
  }
  if (bookings.length === 0) {
    console.error('❌ No bookings found in input file.');
    process.exit(1);
  }
  const pnrs = bookings.map(b => b.pnr);

  const bucket = process.env.AWS_S3_BUCKET || 'boarding-passes';
  const s3Endpoint = process.env.S3_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL || 'aws-default';

  console.log(`\n${'═'.repeat(72)}`);
  console.log(`  🔎 CHECK-IN VERIFICATION`);
  console.log(`  Input  : ${inputPath}`);
  console.log(`  Bucket : ${bucket} @ ${s3Endpoint}`);
  console.log(`${'═'.repeat(72)}`);

  // 2. SQS queue depths.
  const sqs = createSQSClient();
  const high = await queueDepth(sqs, process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL);
  const low = await queueDepth(sqs, process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL);
  const fmtQ = q => q?.error ? `error: ${q.error}` : q ? `${q.visible} visible / ${q.inFlight} in-flight` : 'not configured';
  console.log(`\n  Queues (expect 0 / 0 after a completed run):`);
  console.log(`    checkin-high : ${fmtQ(high)}`);
  console.log(`    checkin-low  : ${fmtQ(low)}`);

  // 3. DB statuses for all PNRs (single query).
  const pool = createDbPool();
  const dbByPnr = new Map();  // pnr -> { success, pending, other }
  try {
    const { rows } = await pool.query(
      `SELECT at.airline_pnr AS pnr, bp.status, COUNT(*)::int AS cnt
         FROM boarding_passes bp
         JOIN airline_tickets at ON at.id = bp.ticket_id
        WHERE at.airline_pnr = ANY($1)
        GROUP BY at.airline_pnr, bp.status`,
      [pnrs]
    );
    for (const r of rows) {
      if (!dbByPnr.has(r.pnr)) dbByPnr.set(r.pnr, { success: 0, pending: 0, other: 0 });
      const e = dbByPnr.get(r.pnr);
      if (r.status === 'success') e.success += r.cnt;
      else if (r.status === 'pending') e.pending += r.cnt;
      else e.other += r.cnt;
    }
  } catch (err) {
    console.error(`\n  ⚠️ DB query failed: ${err.message}`);
  } finally {
    await pool.end().catch(() => {});
  }

  // 4. S3 objects per PNR.
  let s3ByPnr = new Map();
  try {
    s3ByPnr = await listS3ByPnr(createS3Client(), bucket);
  } catch (err) {
    console.error(`\n  ⚠️ S3 listing failed: ${err.message}`);
  }

  // 5. Per-PNR table + verdicts.
  console.log(`\n  ${pad('PNR', 8)}${pad('Pri', 5)}${pad('Pax', 5)}${pad('DB:ok', 7)}${pad('pend', 6)}${pad('other', 7)}${pad('S3', 5)}Verdict`);
  console.log(`  ${'─'.repeat(66)}`);

  const totals = { pax: 0, success: 0, pending: 0, other: 0, s3: 0, pass: 0 };
  const failNotes = [];

  for (const b of bookings) {
    const db = dbByPnr.get(b.pnr) || { success: 0, pending: 0, other: 0 };
    const s3keys = s3ByPnr.get(b.pnr) || [];
    const s3count = s3keys.length;

    const ok = db.success === b.pax && db.pending === 0 && db.other === 0 && s3count >= b.pax;
    const verdict = ok ? '✅ PASS' : '❌ FAIL';
    if (ok) totals.pass++;
    else {
      const reasons = [];
      if (db.success !== b.pax) reasons.push(`DB success ${db.success}/${b.pax}`);
      if (db.pending > 0) reasons.push(`${db.pending} pending`);
      if (db.other > 0) reasons.push(`${db.other} other-status`);
      if (s3count < b.pax) reasons.push(`S3 ${s3count}/${b.pax} objects`);
      failNotes.push(`    ${b.pnr}: ${reasons.join(', ')}`);
    }

    totals.pax += b.pax;
    totals.success += db.success;
    totals.pending += db.pending;
    totals.other += db.other;
    totals.s3 += s3count;

    console.log(`  ${pad(b.pnr, 8)}${pad(b.priority, 5)}${pad(b.pax, 5)}${pad(db.success, 7)}${pad(db.pending, 6)}${pad(db.other, 7)}${pad(s3count, 5)}${verdict}`);

    if (args.files && s3keys.length) {
      for (const k of s3keys.sort()) console.log(`        └─ ${k}`);
    }
  }

  console.log(`  ${'─'.repeat(66)}`);
  console.log(`  Totals: ${bookings.length} PNRs, ${totals.pax} pax | success ${totals.success} | pending ${totals.pending} | other ${totals.other} | S3 ${totals.s3}`);
  console.log(`  Verdict: ${totals.pass}/${bookings.length} PNRs PASS`);

  if (failNotes.length) {
    console.log(`\n  Failing PNRs:`);
    failNotes.forEach(n => console.log(n));
    console.log(`\n  Hints: 'pending' = download/DB step didn't complete (or check-in window closed →`);
    console.log(`         terminal skip); S3 < pax = passenger PDF missing/overwritten.`);
  }
  console.log(`${'═'.repeat(72)}\n`);

  process.exit(totals.pass === bookings.length ? 0 : 1);
})();
