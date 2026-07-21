#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// RESET CHECK-IN — wipe prior run artifacts for a clean batch test
//
// For every PNR in users.json it:
//   • PURGES the SQS checkin queues (high + low, and their -dlq) so no stale
//     or mid-retry messages remain
//   • DELETES every S3 object under boarding-passes/*/<PNR>/ (clears orphaned
//     PDFs from earlier runs: unknown.pdf, old name casings, etc.)
//   • RESETS the boarding_passes rows for those PNRs back to 'pending'
//     (clears file_url/gate/boarding_time) — so the next run's success is provable.
//     With --purge-db it instead DELETES the whole seeded chain for those PNRs.
//
// SAFETY: refuses to run against real AWS. It only proceeds when a LocalStack/
// ministack endpoint is configured (S3_ENDPOINT_URL or SQS_ENDPOINT_URL), unless
// you pass --force. This prevents accidentally purging production queues/S3.
//
// Usage:
//   npm run reset-checkin
//   npm run reset-checkin -- --purge-db     # fully delete seeded rows (not just reset)
//   npm run reset-checkin -- --input=path/to/users.json
//   npm run reset-checkin -- --force        # allow non-ministack endpoint (dangerous)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { S3Client, ListObjectsV2Command, DeleteObjectsCommand } = require('@aws-sdk/client-s3');
const { SQS, PurgeQueueCommand } = require('@aws-sdk/client-sqs');

function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    args[k] = v !== undefined ? v : true;
  }
  return args;
}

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

(async () => {
  const args = parseArgs();

  // ── SAFETY: don't nuke real AWS ───────────────────────────────────────
  const endpoint = process.env.S3_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL;
  if (!endpoint && !args.force) {
    console.error('❌ Refusing to run: no LocalStack/ministack endpoint configured');
    console.error('   (S3_ENDPOINT_URL / SQS_ENDPOINT_URL). This script is destructive.');
    console.error('   Pass --force only if you are SURE you want to target real AWS.');
    process.exit(1);
  }

  // ── Load PNRs from users.json ─────────────────────────────────────────
  const inputPath = path.resolve(process.cwd(), args.input || 'src/config/users.json');
  if (!fs.existsSync(inputPath)) {
    console.error(`❌ Input file not found: ${inputPath}`);
    process.exit(1);
  }
  const { users } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const pnrs = [];
  for (const u of (users || [])) for (const b of (u.bookings || [])) if (b.pnr) pnrs.push(b.pnr);
  if (pnrs.length === 0) { console.error('❌ No PNRs found in input file.'); process.exit(1); }
  const pnrSet = new Set(pnrs);

  console.log(`\n${'═'.repeat(64)}`);
  console.log(`  🧹 RESET CHECK-IN  (endpoint: ${endpoint || 'REAL AWS (--force)'})`);
  console.log(`  PNRs: ${pnrs.join(', ')}`);
  console.log(`  Mode: ${args['purge-db'] ? 'PURGE DB (delete seeded rows)' : 'reset boarding_passes → pending'}`);
  console.log(`${'═'.repeat(64)}\n`);

  // ── 1. Purge SQS checkin queues (+ DLQs) ──────────────────────────────
  const sqs = createSQSClient();
  const baseQueues = [
    process.env.SQS_CHECKIN_HIGH_PRIORITY_QUEUE_URL,
    process.env.SQS_CHECKIN_LOW_PRIORITY_QUEUE_URL,
  ].filter(Boolean);
  const queueUrls = baseQueues.flatMap(u => [u, u.replace(/(-high-priority|-low-priority)$/, '$1-dlq')]);

  for (const url of queueUrls) {
    try {
      await sqs.send(new PurgeQueueCommand({ QueueUrl: url }));
      console.log(`  🗑️  SQS purged : ${url.split('/').pop()}`);
    } catch (err) {
      // Non-existent DLQ or 60s purge cooldown — non-fatal.
      console.log(`  ⚠️  SQS skip   : ${url.split('/').pop()} (${err.name || err.message})`);
    }
  }

  // ── 2. Delete S3 objects for these PNRs ───────────────────────────────
  const bucket = process.env.AWS_S3_BUCKET || 'boarding-passes';
  const s3 = createS3Client();
  let s3Deleted = 0;
  try {
    let ContinuationToken;
    const toDelete = [];
    do {
      const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'boarding-passes/', ContinuationToken }));
      for (const obj of (res.Contents || [])) {
        const pnr = obj.Key.split('/')[2];           // boarding-passes/<airline>/<PNR>/<file>
        if (pnrSet.has(pnr)) toDelete.push({ Key: obj.Key });
      }
      ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (ContinuationToken);

    for (let i = 0; i < toDelete.length; i += 1000) {
      const batch = toDelete.slice(i, i + 1000);
      await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch, Quiet: true } }));
      s3Deleted += batch.length;
    }
    console.log(`  🗑️  S3 deleted : ${s3Deleted} object(s) under boarding-passes/*/{${pnrs.join(',')}}/`);
  } catch (err) {
    console.log(`  ⚠️  S3 cleanup failed: ${err.message}`);
  }

  // ── 3. DB reset (or purge) ────────────────────────────────────────────
  const pool = createDbPool();
  try {
    if (args['purge-db']) {
      // Delete the full seeded chain in FK-safe order.
      const r1 = await pool.query(
        `DELETE FROM boarding_passes WHERE ticket_id IN
           (SELECT id FROM airline_tickets WHERE airline_pnr = ANY($1))`, [pnrs]);
      const r2 = await pool.query(`DELETE FROM airline_tickets WHERE airline_pnr = ANY($1)`, [pnrs]);
      const r3 = await pool.query(
        `DELETE FROM passengers WHERE booking_id IN (SELECT id FROM bookings WHERE pnr = ANY($1))`, [pnrs]);
      const r4 = await pool.query(`DELETE FROM bookings WHERE pnr = ANY($1)`, [pnrs]);
      console.log(`  🗑️  DB purged  : boarding_passes ${r1.rowCount}, airline_tickets ${r2.rowCount}, passengers ${r3.rowCount}, bookings ${r4.rowCount}`);
    } else {
      const r = await pool.query(
        `UPDATE boarding_passes bp
            SET status='pending', file_url=NULL, gate=NULL, boarding_time=NULL
           FROM airline_tickets at
          WHERE at.id = bp.ticket_id AND at.airline_pnr = ANY($1) AND bp.status <> 'pending'`, [pnrs]);
      console.log(`  ↩️  DB reset   : ${r.rowCount} boarding_passes row(s) → pending`);
    }
  } catch (err) {
    console.log(`  ⚠️  DB reset failed: ${err.message}`);
  } finally {
    await pool.end().catch(() => {});
  }

  console.log(`\n  ✅ Reset complete — clean slate for a fresh batch run.`);
  console.log(`     Next: npm run enqueue-users   (then watch the consumer, then: npm run verify)`);
  console.log(`${'═'.repeat(64)}\n`);
})();
