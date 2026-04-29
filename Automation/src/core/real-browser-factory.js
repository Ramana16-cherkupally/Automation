const { connect } = require('puppeteer-real-browser');

async function launchRealBrowser({ proxy } = {}) {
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
  return connect(opts);
}

module.exports = { launchRealBrowser };