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
  const rawArgv = process.argv.slice(2);

  // Improved parsing: Handle multi-word values + PowerShell escape characters
  const args = {};
  for (let i = 0; i < rawArgv.length; i++) {
    let arg = rawArgv[i];

    // Remove PowerShell escape characters FIRST (^ used for line continuation)
    arg = arg.replace(/\^/g, '');

    // Skip if not a flag
    if (!arg.startsWith('--')) {
      continue;
    }

    // Extract key and value from --key=value or --key
    const cleanArg = arg.replace(/^--/, '');
    const eqIndex = cleanArg.indexOf('=');

    if (eqIndex === -1) {
      // Flag without value (--key)
      args[cleanArg] = true;
    } else {
      // Flag with value (--key=value)
      const k = cleanArg.substring(0, eqIndex);
      let v = cleanArg.substring(eqIndex + 1);

      // Handle quoted values (remove outer quotes if present)
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }

      args[k] = v;
    }
  };
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // REQUIRED PARAMETERS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  const required = ['airline', 'pnr', 'lastName'];
  for (const k of required) {
    if (!args[k]) {
      console.error(`Missing --${k}`);
      console.error('');
      console.error('═══════════════════════════════════════════════════════════════');
      console.error('USAGE:');
      console.error('═══════════════════════════════════════════════════════════════');
      console.error('node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe [OPTIONS]');
      console.error('');
      console.error('REQUIRED:');
      console.error('  --airline=AIRLINE       Airline code (indigo, spicejet, airindia, vistara)');
      console.error('  --pnr=PNR               Booking reference number');
      console.error('  --lastName=NAME         Passenger last name');
      console.error('');
      console.error('OPTIONAL:');
      console.error('  --passenger=NAME        Specific passenger to download for (if multiple exist)');
      console.error('  --seatPreference=PREF   Seat preference (window, aisle, etc)');
      console.error('  --stopAfter=STAGE       Stop at stage: findBooking, checkIn');
      console.error('  --isGoingJourney=true   Include outbound flight (default: true)');
      console.error('  --isReturnJourney=false Include return flight (default: false)');
      console.error('  --mobile=PHONE          Mobile number for check-in (if check-in button found)');
      console.error('  --email=EMAIL           Email for check-in (if check-in button found)');
      console.error('  --ticketId=ID           Ticket ID for Zoho Desk tagging');
      console.error('');
      console.error('JOURNEY PARAMETER LOGIC:');
      console.error('  true  + false  = Check GOING journey only (default)');
      console.error('  false + true   = Check RETURN journey only');
      console.error('  true  + true   = Check GOING journey only (both=true)');
      console.error('  false + false  = Check RETURN journey only (both=false)');
      console.error('');
      console.error('EXAMPLES:');
      console.error('═══════════════════════════════════════════════════════════════');
      console.error('# Scenario 1: Single passenger - use default download logic');
      console.error('node scripts/checkin.js --airline=indigo --pnr=R6B6SV --lastName=PARIKH');
      console.error('');
      console.error('# Scenario 2: Multiple passengers - select specific passenger HARDIK');
      console.error('node scripts/checkin.js --airline=indigo --pnr=R6B6SV --lastName=PARIKH --passenger=HARDIK');
      console.error('');
      console.error('# Scenario 3: Multiple passengers - NO passenger specified, use default logic');
      console.error('node scripts/checkin.js --airline=indigo --pnr=R6B6SV --lastName=PARIKH');
      console.error('');
      console.error('# Scenario 4: Check-in button found (seats not allocated) - provide mobile & email');
      console.error('node scripts/checkin.js --airline=indigo --pnr=R6B6SV --lastName=PARIKH --mobile=9999999999 --email=user@example.com');
      console.error('');
      console.error('═══════════════════════════════════════════════════════════════');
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
