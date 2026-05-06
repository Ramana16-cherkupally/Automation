const fs = require('fs/promises');
const path = require('path');

const SESSIONS_DIR = path.join(__dirname, '..', '..', 'data', 'sessions');

async function sessionPath(userId, airline) {
  const dir = path.join(SESSIONS_DIR, userId);
  await fs.mkdir(dir, { recursive: true });
  return path.join(dir, `${airline}.json`);
}

async function saveSession(page, userId, airline) {
  const cookies = await page.cookies();
  const file = await sessionPath(userId, airline);
  await fs.writeFile(file, JSON.stringify({ cookies, savedAt: Date.now() }, null, 2));
}

async function loadSession(page, userId, airline) {
  const file = await sessionPath(userId, airline);
  try {
    const raw = await fs.readFile(file, 'utf8');
    const { cookies } = JSON.parse(raw);
    if (cookies?.length) await page.setCookie(...cookies);
    return true;
  } catch {
    return false;
  }
}

module.exports = { saveSession, loadSession };
