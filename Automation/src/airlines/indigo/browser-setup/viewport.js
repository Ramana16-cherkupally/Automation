// Real viewport detection

async function _realViewport() {
  return this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
    .catch(() => ({ w: 1280, h: 800 }));
}

module.exports = _realViewport;
