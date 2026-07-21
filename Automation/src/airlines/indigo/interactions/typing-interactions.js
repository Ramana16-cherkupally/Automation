// existing code-slow typing
// Human typing behavior

const { randomDelay } = require('../../../core/human-behavior');

// Types with variable inter-keystroke delay to match human rhythm.
// keyboard.type(str, { delay: N }) uses a fixed interval per character — detectable by Akamai.
async function _humanType(value, el = null) {
  try {
    for (const ch of value) {
      if (el) {
        await el.type(ch);
      } else {
        await this.page.keyboard.type(ch);
      }
      await randomDelay(100, 260);
    }
  } catch (e) {
    this.logger.warn(`_humanType failed: ${e.message}`);
  }
}

module.exports = _humanType;

// latest code-fast typing
// // Human typing behavior

// async function _humanType(value, el = null) {
//   try {
//     const delay = 50 + Math.floor(Math.random() * 50);
//     if (el) {
//       // Type directly into the element to prevent focus loss
//       await el.type(value, { delay });
//     } else {
//       // Fallback to keyboard typing if no element is provided
//       await this.page.keyboard.type(value, { delay });
//     }
//   } catch (e) {
//     this.logger.warn(`_humanType failed: ${e.message}`);
//   }
// }

// module.exports = _humanType;
