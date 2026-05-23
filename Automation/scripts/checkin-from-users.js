require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { runBooking } = require('../src/orchestrator');

// Suppress EPERM errors on lighthouse temp cleanup (Windows)
const suppressEpermLighthouse = (err) => {
  const errMsg = String(err?.path ?? err?.message ?? '');
  const errCode = err?.code ?? '';
  if (errCode === 'EPERM' && errMsg.includes('lighthouse')) return;
  if (errCode === 'EPERM' && (errMsg.includes('Temp') || errMsg.includes('rmSync'))) return;
  console.error(err);
  process.exit(1);
};
process.on('uncaughtException', suppressEpermLighthouse);
process.on('unhandledRejection', suppressEpermLighthouse);

// ┌─ MOBILE NUMBER NORMALIZATION ──────────────────────────────────────────
// │ Purpose: Normalize mobile numbers to 10 digits
// │ Logic:
// │   1. Remove +91 prefix (country code)
// │   2. Remove all spaces/dashes
// │   3. Extract last 10 digits
// │   4. Return 10-digit mobile
// │
// │ Examples:
// │   "+919949990436" → "9949990436"
// │   "+91 9949990436" → "9949990436"
// │   "919949990436" → "9949990436"
// │   "09949990436" → "9949990436"
// │   "9949990436" → "9949990436" (already 10 digits)
// └────────────────────────────────────────────────────────────────────────
function normalizeMobile(mobile) {
  if (!mobile) return mobile;

  // Convert to string and trim whitespace
  let normalized = String(mobile).trim();

  // Remove +91 prefix (country code)
  if (normalized.startsWith('+91')) {
    normalized = normalized.substring(3);
  }

  // Remove all spaces, dashes, parentheses
  normalized = normalized.replace(/[\s\-()]/g, '');

  // Remove leading 0 if present (sometimes Indian numbers have this)
  if (normalized.startsWith('0')) {
    normalized = normalized.substring(1);
  }

  // Extract last 10 digits (in case of accidental prefix)
  normalized = normalized.slice(-10);

  return normalized;
}

function parseArgs() {
  const rawArgv = process.argv.slice(2);
  const args = {};
  for (let i = 0; i < rawArgv.length; i++) {
    let arg = rawArgv[i];
    arg = arg.replace(/\^/g, '');
    if (!arg.startsWith('--')) continue;

    const cleanArg = arg.replace(/^--/, '');
    const eqIndex = cleanArg.indexOf('=');

    if (eqIndex === -1) {
      args[cleanArg] = true;
    } else {
      const k = cleanArg.substring(0, eqIndex);
      let v = cleanArg.substring(eqIndex + 1);
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      args[k] = v;
    }
  }

  // ┌─ LOAD USERS.JSON AND EXTRACT PASSENGERS ──────────────────────────
  const usersJsonPath = path.join(__dirname, '../src/config/users.json');
  if (!fs.existsSync(usersJsonPath)) {
    console.error(`❌ users.json not found at: ${usersJsonPath}`);
    process.exit(1);
  }

  let usersData;
  try {
    const content = fs.readFileSync(usersJsonPath, 'utf-8');
    usersData = JSON.parse(content);
  } catch (err) {
    console.error(`❌ Failed to parse users.json: ${err.message}`);
    process.exit(1);
  }

  // Get first user's first booking
  if (!usersData.users || usersData.users.length === 0) {
    console.error('❌ No users found in users.json');
    process.exit(1);
  }

  const user = usersData.users[0];
  if (!user.bookings || user.bookings.length === 0) {
    console.error('❌ No bookings found for user');
    process.exit(1);
  }

  const booking = user.bookings[0];
  const passengers = booking.passengers || [];

  if (passengers.length === 0) {
    console.error('❌ No passengers found in booking');
    process.exit(1);
  }

  console.log(`\n${'='.repeat(70)}`);
  console.log(`📋 MULTI-PASSENGER CHECK-IN FROM USERS.JSON`);
  console.log(`${'='.repeat(70)}`);
  console.log(`📌 User: ${user.name}`);
  console.log(`📌 PNR: ${booking.pnr}`);
  console.log(`📌 Airline: ${booking.airline}`);
  console.log(`📌 Total Passengers: ${passengers.length}`);
  console.log(`${'='.repeat(70)}\n`);

  passengers.forEach((p, idx) => {
    console.log(`[${idx + 1}] ${p.full_name} (${p.email}, ${p.phone})`);
  });
  console.log();

  // ┌─ BUILD ORCHESTRATOR ARGUMENTS ─────────────────────────────────────
  console.log('[DEBUG] Booking data:', { pnr: booking.pnr, is_onward_journey: booking.is_onward_journey });
  const orchArgs = {
    airline: booking.airline.toLowerCase(),
    pnr: booking.pnr,
    lastName: booking.lastName,
    is_onward_journey: booking.is_onward_journey !== undefined ? booking.is_onward_journey : true,
    // Override with any CLI args passed
    ...args
  };
  console.log('[DEBUG] Final orchArgs:', { pnr: orchArgs.pnr, is_onward_journey: orchArgs.is_onward_journey });

  // ┌─ ADD PASSENGERS TO ARGUMENTS ──────────────────────────────────────
  // Format: passenger, passenger2, passenger3, etc.
  // And their mobile/email: mobile, mobile2, mobile3, etc.
  passengers.forEach((p, idx) => {
    const num = idx === 0 ? '' : idx + 1;
    const key = `passenger${num}`;
    const mobileKey = `mobile${num}`;
    const emailKey = `email${num}`;

    // Format passenger name: "Mr. Kiran Kumar Kalva" → "MR KIRAN KUMAR KALVA"
    const formattedName = p.full_name
      .toUpperCase()
      .replace(/^MR\.\s*/, 'MR ')
      .replace(/^MRS\.\s*/, 'MRS ')
      .replace(/^MS\.\s*/, 'MS ')
      .replace(/^DR\.\s*/, 'DR ')
      .trim();

    // Normalize mobile: remove +91, keep last 10 digits
    const normalizedMobile = normalizeMobile(p.phone);

    orchArgs[key] = formattedName;
    orchArgs[mobileKey] = normalizedMobile;
    orchArgs[emailKey] = p.email;

    console.log(`✓ Passenger ${idx + 1}: ${formattedName} | Mobile: ${normalizedMobile}`);
  });

  console.log(`\n${'='.repeat(70)}\n`);
  // ┌─ PARSE BOOLEAN FLAG (only convert string 'false' to boolean false) ───────
  // │ If already a boolean, keep it as-is
  // │ If a string, convert 'false' → false, everything else → true
  // │ Default: true (going journey)
  if (orchArgs.is_onward_journey !== undefined && typeof orchArgs.is_onward_journey === 'string') {
    orchArgs.is_onward_journey = orchArgs.is_onward_journey !== 'false';
  }

  console.log('[DEBUG] Final orchArgs (AFTER parsing):', { pnr: orchArgs.pnr, is_onward_journey: orchArgs.is_onward_journey, journey: orchArgs.is_onward_journey ? 'going' : 'return' });
  return orchArgs;
}

(async () => {
  const args = parseArgs();
  console.log(`[CHECKIN] Starting MULTI-PASSENGER check-in for PNR: ${args.pnr} on ${args.airline}`);
  const result = await runBooking(args);
  console.log(`[CHECKIN] Check-in result: ${result.ok ? 'SUCCESS' : 'FAILED'}`);
  process.exit(result.ok ? 0 : 1);
})();
