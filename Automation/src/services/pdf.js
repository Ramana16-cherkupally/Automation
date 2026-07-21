const fs = require('fs/promises');
const path = require('path');

async function saveBoardingPass({ buffer, outputDir, airline, pnr, passenger }) {
  await fs.mkdir(outputDir, { recursive: true });
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const pad = n => String(n).padStart(2, '0');
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const safe = (s) => String(s).replace(/[^a-zA-Z0-9-_]/g, '_');
  const file = path.join(outputDir, `${date}_${time}_${safe(airline)}_${safe(pnr)}_${safe(passenger)}.pdf`);
  await fs.writeFile(file, buffer);
  return file;
}

module.exports = { saveBoardingPass };
