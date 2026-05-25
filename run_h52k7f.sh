#!/bin/bash
# Create temp users.json with only H52K7F user
cd Automation
node -e "
const fs = require('fs');
const users = JSON.parse(fs.readFileSync('src/config/users.json'));
const h52k7f = users.users.find(u => u.bookings.some(b => b.pnr === 'H52K7F'));
if (h52k7f) {
  console.log('Testing: ' + h52k7f.name);
  console.log('PNR: H52K7F');
  console.log('Passengers: ' + h52k7f.bookings[0].passengers.map(p => p.full_name).join(', '));
}
"

npm run checkin-from-users 2>&1 | tail -200
