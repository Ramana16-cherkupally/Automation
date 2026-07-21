// ─── PROCESSING-ERROR DETECTOR ─────────────────────────────────────────────
// Air India intermittently shows a transient backend error on ANY step of the
// flow: "We are unable to process your request", "Something went wrong",
// "Check-in could not be completed", "Please try again later". When we see it,
// the safe response is to RESTART the whole flow from scratch.
//
// GUARD: if the page ALSO says check-in is completed AND a Download is available,
// the error is a non-blocking sub-widget glitch (the boarding pass is ready) —
// so we treat it as success (download the pass), NOT a retry.
//
// Returns true only when we should retry from scratch.

async function hasBlockingProcessingError(page) {
  try {
    // BEGIN ADDED — console.log tracing INSIDE page.evaluate (matches
    // IndiGo's reference pattern), visible live in Chrome DevTools.
    return await page.evaluate(() => {
      const t = (document.body.innerText || '').toLowerCase();
      const hasError =
        /unable to process your request/.test(t) ||
        /something went wrong/.test(t) ||
        /check-?in could not be completed/.test(t) ||
        /please try again later/.test(t);
      // Success signal that overrides the glitch: check-in done + a Download button.
      const doneWithDownload = /check-?in\s*completed/.test(t) && /\bdownload\b/.test(t);
      const isBlocking = hasError && !doneWithDownload;
      if (hasError && doneWithDownload) console.log('processingError: error text present BUT check-in done + Download available — treating as non-blocking glitch');
      else if (isBlocking) console.log('processingError: BLOCKING error detected — will trigger retry from scratch');
      else console.log('processingError: no blocking error text found');
      return isBlocking;
    });
    // END ADDED
  } catch (_) {
    return false;
  }
}

module.exports = hasBlockingProcessingError;
