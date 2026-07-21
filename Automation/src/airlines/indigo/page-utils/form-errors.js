// Capture form-level error messages (validation errors, invalid credentials, etc)

async function _captureFormErrors(page) {
  try {
    const errorText = await page.evaluate(() => {
      const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

      // Look for common error message selectors
      const errorSelectors = [
        '.error-message', '.error-text', '.validation-error', '.form-error',
        '.alert-danger', '.alert-error', '[role="alert"]',
        '[class*="error-message"]', '[class*="error-text"]', '[class*="validation"]',
        'span[style*="color:red"]', 'p[style*="color:red"]',
      ];

      for (const sel of errorSelectors) {
        const els = Array.from(document.querySelectorAll(sel)).filter(el => isVisible(el));
        for (const el of els) {
          const text = (el.innerText || el.textContent || '').trim();
          if (text.length > 5) return text.slice(0, 300);
        }
      }

      return null;
    });

    return errorText;
  } catch (e) {
    return null;
  }
}

module.exports = _captureFormErrors;
