// Error categorization and tagging for Zoho Desk integration
// Tags are sent to Zoho to categorize failures and help support team

const logger = require('../utils/logger');

const ERROR_CATEGORIES = {
  // Invalid credentials - customer's fault, don't retry, tag immediately
  invalid_credentials: {
    tags: ['invalid_pnr_and_lastname'],
    reason: 'Invalid booking details provided (wrong PNR, email, or last name)',
    actionItems: [
      'Verify PNR number matches the booking confirmation',
      'Verify email address matches the booking email',
      'Confirm last name spelling matches exactly',
      'Check for extra spaces or special characters'
    ]
  },

  // Web check-in window errors - expected, no retry needed
  web_checkin_closed: {
    tags: ['web_checkin_closed'],
    reason: 'Web check-in window is closed for this booking',
    actionItems: [
      'Web check-in available 48 hours to 1 hour before departure',
      'Check S3 bucket for previously downloaded boarding passes',
      'Contact airline if check-in outside window'
    ]
  },

  already_checked_in: {
    tags: ['already_checked_in'],
    reason: 'Passenger already checked in - boarding pass available',
    actionItems: [
      'No action needed - boarding pass already generated',
      'Download from airline website or existing file'
    ]
  },

  // UI/Download errors - retryable, tag after retry fails
  ui_blank_failed_automation: {
    tags: ['ui_blank_failed_automation'],
    reason: 'Page content became blank during automation (after retry attempts)',
    actionItems: [
      'This is a transient automation issue (retried 2 times)',
      'Try manual check-in on airline website',
      'If issue persists, contact support'
    ]
  },

  download_button_not_found_failed_automation: {
    tags: ['download_button_not_found_failed_automation'],
    reason: 'Download/View Boarding Pass button not found (after retry attempts)',
    actionItems: [
      'Button may have moved or page layout changed',
      'Try manual check-in on airline website',
      'Check if booking is eligible for web check-in'
    ]
  },

  boarding_pass_button_not_available: {
    tags: ['boarding_pass_button_not_available'],
    reason: 'View Boarding Pass button not available',
    actionItems: [
      'Check S3 bucket for previously downloaded boarding passes',
      'Web check-in may be closed - verify availability window',
      'Contact airline if unsure'
    ]
  },

  unable_to_proceed_checkin: {
    tags: ['unable_to_proceed_checkin'],
    reason: 'Unable to proceed with check-in - no clickable buttons found',
    actionItems: [
      'Passenger selection button not found',
      'Check-in button not found',
      'View Boarding Pass button not found',
      'Web check-in may be closed or booking not eligible for online check-in',
      'Try manual check-in on airline website'
    ]
  },

  // Network/timeout errors - retryable, tag after retry fails
  network_error: {
    tags: ['network_error'],
    reason: 'Network timeout or connection error',
    actionItems: [
      'Temporary network connectivity issue',
      'Try again after a few minutes',
      'If persists, check internet connection and try manual check-in'
    ]
  },

  // Check-in process errors - retryable, tag after retry fails
  checkin_error: {
    tags: ['checkin_error'],
    reason: 'Check-in process failed',
    actionItems: [
      'Verify booking details are correct',
      'Check if booking eligible for web check-in',
      'Try manual check-in on airline website',
      'Contact airline support if issue continues'
    ]
  },

  // Seat allocation required - check-in available but seat/boarding pass not showing
  seat_not_allocated: {
    tags: ['seat_not_allocated'],
    reason: 'Check-in button found but seat not allocated / boarding pass not visible',
    actionItems: [
      'Check-in process requires seat selection',
      'Seat may not have been allocated to passenger',
      'Try manual check-in on airline website to allocate seat',
      'Contact airline if seat not available'
    ]
  },

  // Zoho - Default seat selection not done (skip seat popup found)
  zoho_default_seat_selection_not_done: {
    tags: ['default_seat_selection_not_done'],
    reason: 'Skip seat popup found - user has not selected a seat - system will allocate',
    actionItems: [
      'User did not select a seat during check-in',
      'IndiGo system will allocate a seat automatically',
      'Boarding pass will be sent via email 3 hours before departure',
      'No manual action required'
    ]
  },

  // Generic automation error
  automation_error: {
    tags: ['automation_error'],
    reason: 'Unexpected error during automation',
    actionItems: [
      'Check automation logs for details',
      'Try manual check-in on airline website',
      'Contact support with error details'
    ]
  }
};

function tagsForError(err, { stage, airline } = {}) {
  const msg = (err?.message || '').toLowerCase();
  const airlineSuffix = airline ? `_${airline.toLowerCase()}` : '';

  // DEBUG: Log what message we're checking
  if (msg.includes('skip seat') || msg.includes('zoho')) {
    logger.debug({ msg: msg.substring(0, 100) }, '[DEBUG] tagsForError received');
  }

  // Priority 1: Invalid credentials (customer's fault - tag immediately, no retry)
  if (/error in fetching pnr|pnr.*not found|invalid.*pnr|pnr.*invalid|credentials.*rejected|credentials.*wrong|credentials.*invalid|form submission rejected|form error|invalid.*details|invalid.*booking|email.*not match|last name.*not match|details entered by you are incorrect|details.*incorrect|verify your booking|incorrect.*details|wrong.*pnr|wrong.*booking/.test(msg)) {
    const category = ERROR_CATEGORIES['invalid_credentials'];
    return {
      ...category,
      tags: category.tags.map(t => t + airlineSuffix)
    };
  }

  // Priority 2: Check-in status (expected conditions, no retry needed)
  if (/web check-in.*closed|check-in.*closed|checkin.*closed/.test(msg)) {
    const category = ERROR_CATEGORIES['web_checkin_closed'];
    return {
      ...category,
      tags: category.tags.map(t => t + airlineSuffix)
    };
  }
  if (/already.*checked.?in|check.?in already done|boarding pass.*already|isreturnjourney.*view boarding pass.*not available|isgoingjourney.*view boarding pass.*not available/.test(msg)) {
    const category = ERROR_CATEGORIES['already_checked_in'];
    return {
      ...category,
      tags: category.tags.map(t => t + airlineSuffix)
    };
  }

  // Priority 2.5: Seat allocation error (check-in button found but boarding pass not visible)
  if (/check.?in button.*found|checkin.*button.*found|seat.*not.*allocated|seat.*not.*available/.test(msg)) {
    const category = ERROR_CATEGORIES['seat_not_allocated'];
    return {
      ...category,
      tags: category.tags.map(t => t + airlineSuffix)
    };
  }

  // Priority 2.6: Unable to proceed with check-in (no buttons found after attempts)
  if (/unable to proceed|no.*button.*found|passenger.*button.*not.*found|check.?in.*button.*not.*found|view boarding pass.*button.*not.*found/.test(msg)) {
    const category = ERROR_CATEGORIES['unable_to_proceed_checkin'];
    return {
      ...category,
      tags: category.tags.map(t => t + airlineSuffix)
    };
  }

  // Priority 2.7: Skip seat popup (default seat selection not done)
  if (/skip.seat|default.seat.selection/.test(msg)) {
    const category = ERROR_CATEGORIES['zoho_default_seat_selection_not_done'];
    return {
      ...category,
      tags: category.tags
    };
  }

  // Priority 3: After retry exhausted - categorize by error type with _failed_automation suffix
  const isAfterRetry = /automation_error|check_in_failed_automation|failed_automation|after.*attempts|max retries/i.test(msg);
  if (isAfterRetry) {
    let category;
    if (/page state is all-false|blank|empty|no content|ui.*blank/.test(msg)) {
      category = ERROR_CATEGORIES['ui_blank_failed_automation'];
    } else if (/download button not found|download boarding pass button not found/.test(msg)) {
      category = ERROR_CATEGORIES['download_button_not_found_failed_automation'];
    } else if (/view boarding pass.*not found|view boarding pass button not found/.test(msg)) {
      category = ERROR_CATEGORIES['boarding_pass_button_not_available'];
    } else if (/timeout|connection|network|econnrefused/.test(msg)) {
      category = ERROR_CATEGORIES['network_error'];
    } else if (stage === 'checkIn' || /\bcheckin\b/.test(msg)) {
      category = ERROR_CATEGORIES['checkin_error'];
    }

    if (category) {
      return {
        ...category,
        tags: category.tags.map(t => t + airlineSuffix)
      };
    }
  }

  // Default error
  const category = ERROR_CATEGORIES['automation_error'];
  return {
    ...category,
    tags: category.tags.map(t => t + airlineSuffix)
  };
}

module.exports = { tagsForError };
