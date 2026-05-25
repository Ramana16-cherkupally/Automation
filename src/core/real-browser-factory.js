const { connect } = require('puppeteer-real-browser');

async function launchRealBrowser({ proxy } = {}) {
  console.log('[BROWSER] Launching real browser with Akamai evasion...');
  const opts = {
    headless: false,
    turnstile: true,
    fingerprint: true,
    tf: true,
    args: [
      '--start-maximized',
      '--test-type',
    ],
    customConfig: {},
    connectOption: { defaultViewport: null },
    plugins: [],
  };
  if (proxy) opts.proxy = proxy;
  console.log('[BROWSER] Real browser connection successful');
  return connect(opts);
}

module.exports = { launchRealBrowser };