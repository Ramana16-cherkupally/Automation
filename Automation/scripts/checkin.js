require('dotenv').config();
const { runBooking } = require('../src/orchestrator');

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
      console.error('Usage: node scripts/checkin.js --airline=indigo --pnr=ABC123 --lastName=Doe [--seatPreference=window] [--stopAfter=findBooking]');
      process.exit(1);
    }
  }
  return args;
}

(async () => {
  const args = parseArgs();
  const result = await runBooking(args);
  process.exit(result.ok ? 0 : 1);
})();
