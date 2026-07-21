const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');

// AnonymizeUA removed: it locks the UA to Chrome/126 (2024) which Akamai Bot Manager
// detects as a bot in 2026. Without it, Chrome uses its real version so UA and
// sec-ch-ua headers are consistent and up-to-date.
puppeteer.use(StealthPlugin());

async function launchBrowser({ headless = false, proxy, userDataDir } = {}) {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-features=IsolateOrigins,site-per-process',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--window-size=1920,1080',
    // No --user-agent override: the installed Chrome version is used so UA and
    // sec-ch-ua headers stay in sync. Overriding to a fake old version causes
    // fingerprint mismatches that Akamai Bot Manager detects.
    // Block browser-level permission popups (notifications, geolocation, etc.)
    // These popups intercept clicks and break form automation
    '--disable-notifications',
    '--disable-geolocation',
    '--deny-permission-prompts',
  ];
  if (proxy) args.push(`--proxy-server=${proxy}`);

  // Use CHROME_PATH env var, or fall back to default Windows Chrome location
  const executablePath = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

  return puppeteer.launch({
    headless,
    executablePath,
    args,
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: null,
    userDataDir,
  });
}

module.exports = { launchBrowser };
