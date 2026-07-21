#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PULL PASSES — download boarding-pass PDFs from S3 (ministack) to the host
//
// S3 is the authoritative store: one PDF per passenger, named by passenger,
// linked from boarding_passes.file_url. This helper copies them to the host
// filesystem so you can open and eyeball them.
//
// By default it pulls only the PNRs in users.json; --all pulls the whole bucket.
// Files are written to data/s3-boarding-passes/<PNR>/<passenger>.pdf
//
// Usage:
//   npm run pull-passes
//   npm run pull-passes -- --all          # every PNR in the bucket
//   npm run pull-passes -- --out=somedir  # custom output dir
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { S3Client, ListObjectsV2Command, GetObjectCommand } = require('@aws-sdk/client-s3');

function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    args[k] = v !== undefined ? v : true;
  }
  return args;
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

(async () => {
  const args = parseArgs();
  const bucket = process.env.AWS_S3_BUCKET || 'boarding-passes';
  const outDir = path.resolve(process.cwd(), args.out || 'data/s3-boarding-passes');

  // PNR filter from users.json (unless --all)
  let pnrFilter = null;
  if (!args.all) {
    const inputPath = path.resolve(process.cwd(), args.input || 'src/config/users.json');
    if (fs.existsSync(inputPath)) {
      const { users } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
      pnrFilter = new Set();
      for (const u of (users || [])) for (const b of (u.bookings || [])) if (b.pnr) pnrFilter.add(b.pnr);
    }
  }

  const s3 = createS3Client();
  console.log(`\n📥 Pulling boarding passes from s3://${bucket}/ → ${outDir}`);
  console.log(`   Scope: ${pnrFilter ? [...pnrFilter].join(', ') : 'ALL PNRs'}\n`);

  // List
  const keys = [];
  let ContinuationToken;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'boarding-passes/', ContinuationToken }));
    for (const obj of (res.Contents || [])) {
      const pnr = obj.Key.split('/')[2];          // boarding-passes/<airline>/<PNR>/<file>
      if (!pnr) continue;
      if (pnrFilter && !pnrFilter.has(pnr)) continue;
      keys.push(obj.Key);
    }
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken);

  if (keys.length === 0) {
    console.log('   (nothing to pull — bucket has no matching objects yet; run a check-in first)\n');
    process.exit(0);
  }

  // Download each
  let n = 0;
  for (const key of keys.sort()) {
    const seg = key.split('/');                   // [boarding-passes, airline, PNR, file.pdf]
    const pnr = seg[2];
    const file = seg.slice(3).join('_');          // file name (handles any extra nesting)
    const dest = path.join(outDir, pnr, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await res.Body.transformToByteArray();
    fs.writeFileSync(dest, Buffer.from(bytes));
    console.log(`   ✓ ${pnr}/${file}  (${bytes.length} bytes)`);
    n++;
  }

  console.log(`\n✅ Pulled ${n} PDF(s) to ${outDir}`);
  console.log(`   Open the folder to view them (Windows: start "" "${outDir}").\n`);
})();
