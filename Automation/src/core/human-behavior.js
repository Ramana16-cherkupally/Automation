function randomDelay(min = 300, max = 1200) {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((r) => setTimeout(r, ms));
}

async function humanType(page, selector, text, { min = 180, max = 300 } = {}) {
  await page.focus(selector);
  for (const ch of text) {
    await page.keyboard.type(ch);
    await randomDelay(min, max);
  }
}

async function humanClick(page, selector) {
  const el = await page.waitForSelector(selector, { visible: true });
  const box = await el.boundingBox();
  if (!box) return el.click();
  const x = box.x + box.width / 2 + (Math.random() - 0.5) * box.width * 0.3;
  const y = box.y + box.height / 2 + (Math.random() - 0.5) * box.height * 0.3;
  await page.mouse.move(x, y, { steps: 15 + Math.floor(Math.random() * 10) });
  await randomDelay(80, 220);
  await page.mouse.click(x, y);
}

module.exports = { randomDelay, humanType, humanClick };
