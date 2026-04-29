const UMBRELLA = 'boarding-pass-download-failed';

function tagsForError(err, { stage } = {}) {
  const msg = (err?.message || '').toLowerCase();

  if (/error in fetching pnr|pnr.*not found/.test(msg)) {
    return [UMBRELLA, 'pnr-not-found'];
  }
  if (/credentials rejected|form submission rejected|form error/.test(msg)) {
    return [UMBRELLA, 'booking-details-mismatch'];
  }
  if (/error popup detected/.test(msg)) {
    return [UMBRELLA, 'airline-website-error'];
  }
  if (/download button not found|download boarding pass button not found/.test(msg)) {
    return [UMBRELLA, 'download-button-missing'];
  }
  if (stage === 'downloadBoardingPass' || /downloadboardingpass/i.test(msg)) {
    return [UMBRELLA];
  }
  if (stage === 'checkIn' || /\bcheckin\b/.test(msg)) {
    return [UMBRELLA, 'check-in-failed'];
  }
  if (stage === 'findBooking' || /findbooking|could not locate/.test(msg)) {
    return [UMBRELLA, 'booking-lookup-failed'];
  }

  return [UMBRELLA, 'automation-error'];
}

module.exports = { tagsForError };
