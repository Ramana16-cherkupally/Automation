require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { runBooking } = require('../src/orchestrator');

const usersPath = path.join(process.cwd(), 'src', 'config', 'users.json');

(async () => {
  if (!fs.existsSync(usersPath)) {
    console.error('src/config/users.json not found. Copy users.example.json and fill it in.');
    process.exit(1);
  }
  const { users } = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
  const results = [];
  for (const user of users) {
    for (const booking of user.bookings) {
      const r = await runBooking(booking);
      results.push({ user: user.id, ...booking, ok: r.ok });
    }
  }
  console.table(results);
})();
