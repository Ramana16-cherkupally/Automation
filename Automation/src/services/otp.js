async function fetchOtp({ channel, since } = {}) {
  throw new Error('TODO: wire up OTP source (IMAP email, SMS webhook, etc.)');
}

module.exports = { fetchOtp };
