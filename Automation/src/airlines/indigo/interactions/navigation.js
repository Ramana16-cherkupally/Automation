// Element scrolling and mouse movement

async function _moveToElement(page, sel) {
  try {
    const box = await page.$eval(sel, el => {
      const r = el.getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
    });
    const x = Math.round(box.cx + (Math.random() - 0.5) * Math.min(box.w * 0.25, 8));
    const y = Math.round(box.cy + (Math.random() - 0.5) * Math.min(box.h * 0.25, 5));
    await page.mouse.move(x, y, { steps: 20 + Math.floor(Math.random() * 15) });
    return { x, y };
  } catch (_) { return null; }
}

module.exports = _moveToElement;
