const Captcha = require('2captcha-ts');

function getSolver() {
  const key = process.env.CAPTCHA_API_KEY;
  if (!key) throw new Error('CAPTCHA_API_KEY not set in .env');
  return new Captcha.Solver(key);
}

async function solveRecaptchaV2({ siteKey, pageUrl }) {
  const solver = getSolver();
  const res = await solver.recaptcha({ googlekey: siteKey, pageurl: pageUrl });
  return res.data;
}

async function solveTurnstile({ siteKey, pageUrl }) {
  const solver = getSolver();
  const res = await solver.turnstile({ sitekey: siteKey, pageurl: pageUrl });
  return res.data;
}

module.exports = { solveRecaptchaV2, solveTurnstile };
