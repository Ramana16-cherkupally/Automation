// Error popup detection and extraction

async function _detectErrorPopup(page) {
  try {
    const errorInfo = await page.evaluate(() => {
      const isVisible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

      // 1. Look for modal/dialog/popup error messages
      const popups = Array.from(document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [role="alert"], ' +
        '.modal, .popup, .toast, .alert, .error, .message, ' +
        '[class*="modal"], [class*="popup"], [class*="dialog"], [class*="alert"], ' +
        '[class*="toast"], [class*="error"], [class*="message"], [class*="overlay"], ' +
        '.notifi-button-contianer, [class*="notifi"], [class*="notification"]'
      )).filter(el => isVisible(el));

      // 2. Also look for error text/messages in common locations
      const errorTexts = Array.from(document.querySelectorAll(
        '.error-message, .error-text, .validation-error, .alert-danger, ' +
        '[class*="error-message"], [class*="error-text"], [class*="validation"], ' +
        '[class*="invalid"], span[style*="color:red"], span[style*="color: red"]'
      )).filter(el => isVisible(el) && (el.innerText || '').trim().length > 0);

      const allElements = [...popups, ...errorTexts];
      if (allElements.length === 0) return null;

      // Extract error message from all elements
      const errorMessages = allElements
        .map(el => {
          const innerText = (el.innerText || '').trim();
          const textContent = (el.textContent || '').trim();
          const message = innerText || textContent;
          return {
            text: message.slice(0, 500),  // capture more content
            classes: el.className,
            role: el.getAttribute('role'),
            tag: el.tagName,
            type: popups.includes(el) ? 'popup' : 'inline-error',
          };
        })
        .filter(m => m.text.length > 10);  // filter out very short messages

      return errorMessages.length > 0 ? errorMessages[0] : null;
    });

    if (errorInfo) {
      this.logger.error({ errorInfo }, 'findBooking: ERROR MESSAGE DETECTED — capturing details');
      return errorInfo;  // return the error info, not just true/false
    }
    return null;
  } catch (e) {
    return null;
  }
}

module.exports = _detectErrorPopup;
