require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { runBooking } = require('../src/orchestrator');

// ── CLI args ─────────────────────────────────────────────────────────────────
// --delay=N   ms to wait between runs (default 30000 = 30s)
//             keeps Akamai from rate-limiting consecutive runs from the same IP
// --input=F   path to users JSON (default: src/config/users.json)
function parseArgs() {
  const args = {};
  for (const a of process.argv.slice(2)) {
    const [k, v] = a.replace(/^--/, '').split('=');
    args[k] = v !== undefined ? v : true;
  }
  return args;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function fmt(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const suppressEpermLighthouse = (err) => {
  if (err?.code === 'EPERM' && String(err?.path ?? err?.message).includes('lighthouse')) return;
  console.error(err);
  process.exit(1);
};
process.on('uncaughtException', suppressEpermLighthouse);
process.on('unhandledRejection', suppressEpermLighthouse);

(async () => {
  const args = parseArgs();
  const delayMs = parseInt(args.delay ?? '30000', 10);
  const inputPath = path.resolve(process.cwd(), args.input ?? 'src/config/users.json');

  if (!fs.existsSync(inputPath)) {
    console.error(`[ERROR] Input file not found: ${inputPath}`);
    console.error('  Copy src/config/users.example.json → src/config/users.json and fill it in.');
    process.exit(1);
  }

  const { users } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

  // Flatten all bookings across all users into a single sequential queue
  const queue = [];
  for (const user of users) {
    for (const booking of user.bookings) {
      const mobile = booking.passengers?.[0]?.phone || booking.requestor?.phone;
      const email = booking.passengers?.[0]?.email || booking.requestor?.email;
      const passenger = booking.passengers?.[0]?.fullName || booking.passengers?.[0]?.full_name;

      queue.push({
        userId: user.id,
        userName: user.name || user.id,
        mobile,
        email,
        passenger,
        ...booking
      });
    }
  }

  const total = queue.length;
  if (total === 0) {
    console.error('[ERROR] No bookings found in input file.');
    process.exit(1);
  }

  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  Batch check-in starting`);
  console.log(`  Total bookings : ${total}`);
  console.log(`  Delay between  : ${fmt(delayMs)}`);
  console.log(`  Input file     : ${inputPath}`);
  console.log(`  Timestamp      : ${new Date().toISOString()}`);
  console.log(`${'═'.repeat(50)}\n`);

  const results = [];
  const batchStart = Date.now();

  for (let i = 0; i < queue.length; i++) {
    const { userId, userName, ...booking } = queue[i];
    const runNum = i + 1;

    console.log(`\n${'─'.repeat(50)}`);
    console.log(`  [${runNum}/${total}] ${booking.airline.toUpperCase()} PNR:${booking.pnr}  (${userName})`);
    console.log(`${'─'.repeat(50)}`);

    const runStart = Date.now();
    let result;
    try {
      result = await runBooking(booking);
    } catch (e) {
      result = { ok: false, error: e };
    }
    const elapsed = Date.now() - runStart;

    const status = result.ok && !result.skipped ? 'SUCCESS'
      : result.skipped ? 'SKIPPED'
        : 'FAILED';

    const detail = result.skipped ? (result.reason || 'already done / closed')
      : result.ok ? path.basename(result.passFile || '')
        : (result.error?.message || 'unknown error');

    results.push({
      '#': runNum, User: userName, Airline: booking.airline,
      PNR: booking.pnr, Status: status, Time: fmt(elapsed),
      Detail: detail.slice(0, 55),
    });

    console.log(`  → ${status} in ${fmt(elapsed)}${detail ? ': ' + detail : ''}`);

    // Wait before the next run — skip delay after the last booking
    if (i < queue.length - 1) {
      console.log(`  Waiting ${fmt(delayMs)} before next run…`);
      await sleep(delayMs);
    }
  }

  // ── Final summary ──────────────────────────────────────────────────────────
  const totalTime = Date.now() - batchStart;
  const successCnt = results.filter(r => r.Status === 'SUCCESS').length;
  const skippedCnt = results.filter(r => r.Status === 'SKIPPED').length;
  const failedCnt = results.filter(r => r.Status === 'FAILED').length;

  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  Batch complete in ${fmt(totalTime)}`);
  console.log(`  SUCCESS : ${successCnt}/${total}`);
  console.log(`  SKIPPED : ${skippedCnt}/${total}  (check-in closed / already done)`);
  console.log(`  FAILED  : ${failedCnt}/${total}`);
  console.log(`${'═'.repeat(50)}\n`);

  if (failedCnt > 0) {
    console.log('Failed bookings:');
    results.filter(r => r.Status === 'FAILED')
      .forEach(r => console.log(`  PNR:${r.PNR} (${r.User}) — ${r.Detail}`));
    console.log('');
  }

  console.table(results);

  // Save summary to CSV and JSON files
  const summaryDir = path.resolve(__dirname, '..', 'data', 'batch-summaries');
  try {
    fs.mkdirSync(summaryDir, { recursive: true });

    const batchStartISO = new Date(batchStart).toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const csvPath = path.join(summaryDir, `batch-summary-${batchStartISO}.csv`);
    const jsonPath = path.join(summaryDir, `batch-summary-${batchStartISO}.json`);

    // Save as CSV
    const csvHeaders = Object.keys(results[0]);
    const csvLines = [csvHeaders.join(',')];
    results.forEach(row => {
      csvLines.push(csvHeaders.map(h => {
        const val = String(row[h] || '').replace(/"/g, '""');
        return val.includes(',') || val.includes('"') ? `"${val}"` : val;
      }).join(','));
    });
    fs.writeFileSync(csvPath, csvLines.join('\n'), 'utf8');
    console.log(`\n✓ CSV summary saved: ${csvPath}`);

    // Save as JSON
    const jsonData = {
      batchStart: new Date(batchStart).toISOString(),
      batchEnd: new Date().toISOString(),
      totalTime: fmt(totalTime),
      summary: { SUCCESS: successCnt, SKIPPED: skippedCnt, FAILED: failedCnt, total },
      results
    };
    fs.writeFileSync(jsonPath, JSON.stringify(jsonData, null, 2), 'utf8');
    console.log(`✓ JSON summary saved: ${jsonPath}\n`);
  } catch (e) {
    console.warn(`Warning: Failed to save summary files: ${e.message}`);
  }

  process.exit(failedCnt > 0 ? 1 : 0);
})();
