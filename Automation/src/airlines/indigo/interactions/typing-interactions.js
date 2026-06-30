// Human typing behavior

async function _humanType(value) {
  try {
    const delay = 50 + Math.random() * 100;
    for (const char of value) {
      this.page.keyboard.press(char, { delay });
      await new Promise(r => setTimeout(r, delay));
    }
  } catch (e) {
    this.logger.warn(`_humanType failed: ${e.message}`);
  }
}

module.exports = _humanType;
