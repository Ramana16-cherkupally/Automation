require('dotenv').config();
const { runBooking } = require('../src/orchestrator');

// chrome-launcher on Windows sometimes fails to delete its temp dir with EPERM after browser close; suppress it
const suppressEpermLighthouse = (err) => {
  const errMsg = String(err?.path ?? err?.message ?? '');
  const errCode = err?.code ?? '';
  // Suppress EPERM errors on lighthouse temp dirs (non-fatal on Windows)
  if (errCode === 'EPERM' && errMsg.includes('lighthouse')) return;
  // Also suppress if it's a cleanup-related EPERM error
  if (errCode === 'EPERM' && (errMsg.includes('Temp') || errMsg.includes('rmSync'))) return;
  console.error(err);
  process.exit(1);
};
process.on('uncaughtException', suppressEpermLighthouse);
process.on('unhandledRejection', suppressEpermLighthouse);

function parseArgs() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, '').split('=');
      return [k, v ?? true];
    })
  );
  const required = ['airline', 'pnr', 'lastName'];
  for (const k of required) {
    if (!args[k]) {
      console.error(`Missing --${k}`);
      console.error('Usage: node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe [--seatPreference=window] [--stopAfter=findBooking] [--isGoingJourney=true] [--isReturnJourney=false] [--ticketId=255848000000515001]');
      process.exit(1);
    }
  }
  // Parse boolean flags
  if (args.isGoingJourney !== undefined) args.isGoingJourney = args.isGoingJourney !== 'false';
  if (args.isReturnJourney !== undefined) args.isReturnJourney = args.isReturnJourney !== 'false';
  return args;
}

(async () => {
  const args = parseArgs();
  console.log(`[CHECKIN] Starting check-in for PNR: ${args.pnr} on ${args.airline}`);
  const result = await runBooking(args);
  console.log(`[CHECKIN] Check-in result: ${result.ok ? 'SUCCESS' : 'FAILED'}`);
  process.exit(result.ok ? 0 : 1);
})();
