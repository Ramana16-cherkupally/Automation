// Capture available buttons on page

async function _captureAvailableButtons(page) {
  try {
    return await page.evaluate(() => {
      const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const buttons = Array.from(document.querySelectorAll('button, a, [role="button"]'))
        .filter(el => isVisible(el))
        .map(el => ({
          text: (el.innerText || '').trim().substring(0, 100),
          tag: el.tagName.toLowerCase(),
          classes: el.className,
        }))
        .slice(0, 20);
      return buttons;
    });
  } catch (_) {
    return [];
  }
}

module.exports = _captureAvailableButtons;
