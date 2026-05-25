// ============================================================
// selectPassengerForDownload() - Expand Passenger Accordion
// ============================================================
// Purpose: Expand passenger accordion to access their details
// Called: When check-in button found (PREFERENCE 2 fallback)
//
// What it does:
//   1. Scroll down to reveal passenger section
//   2. Find and click accordion expand button
//   3. Wait for section to expand
//   4. Return success/failure

const { randomDelay } = require('../../../core/human-behavior');

async function selectPassengerForDownload(
  page,
  passengerIndex,
  passengerName,
  logger
) {
  const passengerNumber = passengerIndex + 1;

  try {
    logger.info(
      { passengerIndex, name: passengerName },
      `selectPassengerForDownload: Expanding passenger accordion`
    );

    // STEP 1: Scroll down to reveal passenger section
    await page.evaluate(() => {
      window.scrollBy({ top: 280, behavior: 'smooth' });
    });
    await randomDelay(500, 800);

    // STEP 2: Try multiple accordion selectors (same from _handleCheckInFlow)
    const accordionSelectors = [
      // Primary: nth-of-type selector for specific passenger number
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-container`,

      // Secondary: Right side header
      `form > div:nth-of-type(${passengerNumber}) div.skyplus-accordion__header-right`,

      // Fallback: Any accordion header in this passenger section
      `form > div:nth-of-type(${passengerNumber}) [class*="accordion__header"]`,

      // Generic: Any button that might expand
      `form > div:nth-of-type(${passengerNumber}) button`,
    ];

    let expanded = false;

    for (const selector of accordionSelectors) {
      try {
        const elem = await page.$(selector).catch(() => null);

        if (elem) {
          logger.info(
            { passengerIndex, selector },
            `selectPassengerForDownload: Found accordion, clicking`
          );

          await page.click(selector);
          await randomDelay(800, 1200);

          expanded = true;
          logger.info(
            { passengerIndex },
            `selectPassengerForDownload: ✓ Accordion expanded`
          );
          break;
        }
      } catch (e) {
        // Try next selector
        continue;
      }
    }

    if (!expanded) {
      logger.warn(
        { passengerIndex, name: passengerName },
        `selectPassengerForDownload: ❌ Accordion not found on any selector`
      );
      return false;
    }

    return true;

  } catch (e) {
    logger.error(
      { err: e.message, passengerIndex, name: passengerName },
      `selectPassengerForDownload: ❌ Error during expansion`
    );
    return false;
  }
}

module.exports = { selectPassengerForDownload };
