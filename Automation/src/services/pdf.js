const fs = require('fs/promises');
const path = require('path');

async function saveBoardingPass({ buffer, outputDir, airline, pnr, passenger }) {
  await fs.mkdir(outputDir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const safe = (s) => String(s).replace(/[^a-zA-Z0-9-_]/g, '_');
  const file = path.join(outputDir, `${date}_${safe(airline)}_${safe(pnr)}_${safe(passenger)}.pdf`);
  await fs.writeFile(file, buffer);
  return file;
}

module.exports = { saveBoardingPass };
