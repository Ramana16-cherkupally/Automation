// Page snapshot capture - URL, title, text, errors

async function _capturePageSnapshot(page) {
  return page.evaluate(() => ({
    url: window.location.href,
    title: document.title,
    text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
    visibleErrors: Array.from(document.querySelectorAll(
      '[class*="error" i], [class*="alert" i], [class*="warning" i], [role="alert"]'
    )).filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map(el => (el.innerText || '').trim().slice(0, 150)),
  })).catch(() => ({}));
}

module.exports = _capturePageSnapshot;
