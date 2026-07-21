const { connect } = require('puppeteer-real-browser');
const logger = require('../utils/logger');

async function launchRealBrowser({ proxy } = {}) {
  const envHeadless = String(process.env.HEADLESS).toLowerCase() === 'true';
  const headless = false; // Forced visible browser mode for debugging

  logger.debug('[BROWSER] Launching real browser with Akamai evasion...');
  // NOTE: puppeteer-real-browser@1.4.4 connect() only accepts:
  //   args, headless, customConfig, proxy, turnstile, connectOption,
  //   disableXvfb, plugins, ignoreAllFlags
  // There is NO `fingerprint` or `tf` option — earlier code passed them but they
  // were silently ignored. chrome-launcher resolves the system Chrome (149) and
  // launches it as-is; the UA/sec-ch-ua are whatever that binary natively reports.
  const opts = {
    headless: headless,
    turnstile: true,
    args: [
      '--start-maximized',
      '--test-type',
      '--disable-blink-features=AutomationControlled'
    ],
    customConfig: {},
    connectOption: { defaultViewport: null },
    // connectOption: { defaultViewport: null, slowMo: 150 },
    plugins: [
      require('puppeteer-extra-plugin-stealth')()
    ],
  };

  if (proxy) opts.proxy = proxy;

  // Log configuration per user request
  logger.debug({
    useRealBrowser: true,
    envHeadless,
    headless: opts.headless,
    args: opts.args,
    slowMo: opts.connectOption.slowMo
  }, 'BROWSER CONFIG');

  const result = await connect(opts);
  logger.debug('[BROWSER] Real browser connection successful');
  return result;
}

module.exports = { launchRealBrowser };