const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const AnonymizeUA = require('puppeteer-extra-plugin-anonymize-ua');
const UserAgent = require('user-agents');

puppeteer.use(StealthPlugin());
puppeteer.use(AnonymizeUA());

async function launchBrowser({ headless = false, proxy, userDataDir } = {}) {
  const ua = new UserAgent({ deviceCategory: 'desktop' }).toString();
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-features=IsolateOrigins,site-per-process',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--window-size=1920,1080',
    `--user-agent=${ua}`,
  ];
  if (proxy) args.push(`--proxy-server=${proxy}`);

  return puppeteer.launch({
    headless,
    args,
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: null,
    userDataDir,
  });
}

module.exports = { launchBrowser };
