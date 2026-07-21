// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AUTOMATION RUNNER (shared adapter)
// Maps an SQS booking message (passengers array) → runBooking() params and
// normalizes the result for the SQS processor contract.
//
// Extracted from sqs-consumer-service.js so BOTH the sequential consumer and
// the worker-thread pool (workers/booking-worker.js) call the exact same
// adapter. Behaviour is identical to the inline version it replaced.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const logger = require('../utils/logger');
const { runBooking } = require('../orchestrator');

const log = logger.child({ component: 'automation-runner' });

// This function is called by SQSProcessor / the worker for each message.
async function automationRunner(params) {
  const {
    airline,
    pnr,
    lastName,
    passenger,
    mobile,
    email,
    ticketId,
    zohoTicketId,
    passengersArray,
    traceLogger,
  } = params;

  log.debug({
    airline,
    pnr,
    passengerCount: passengersArray?.length || 1,
    primaryPassenger: passenger,
  }, '▶️  Starting automation for SQS message');

  try {
    // ┌─ BUILD CORRECT PARAMETERS FROM PASSENGERS ARRAY ─────────────────────
    // │ FIX: Convert SQS passengers array to command-line parameter format
    // │ WHY: runBooking expects passenger, mobile, email, passenger2, mobile2, email2, etc.
    // │      NOT "passengers" object which gets lost in ...allArgs
    // │ RESULT: Each passenger gets their OWN email instead of all using passenger 1's email
    // └─────────────────────────────────────────────────────────────────────
    const bookingParams = {
      airline,
      pnr,
      lastName,
      // Use passenger 1's data for main parameters
      passenger: passengersArray[0]?.full_name || passenger,
      mobile: passengersArray[0]?.phone || mobile,
      email: passengersArray[0]?.email || email,
      ticketId: passengersArray[0]?.ticket_id || ticketId,
      zohoTicketId,
      seatPreference: null,
      stopAfter: null,
      is_onward_journey: true,  // true=going journey, false=return journey (defaults to going)
      passengersArray: passengersArray,  // Keep for backward compatibility
      traceLogger,                        // Pass structured trace logger to orchestrator
    };

    // Add passenger2, mobile2, email2, passenger3, mobile3, email3, etc.
    for (let i = 1; i < passengersArray.length; i++) {
      const pax = passengersArray[i];
      const passengerNum = i + 1;  // i=1 → passengerNum=2, i=2 → passengerNum=3, etc.

      bookingParams[`passenger${passengerNum}`] = pax.full_name;
      bookingParams[`mobile${passengerNum}`] = pax.phone;
      bookingParams[`email${passengerNum}`] = pax.email;
    }

    // Log all passenger emails for debugging/verification
    log.debug({
      airline,
      pnr,
      passengerCount: passengersArray.length,
      passengersWithEmails: passengersArray.map((p, idx) => ({
        passenger: idx + 1,
        name: p.full_name,
        email: p.email,
        mobile: p.phone,
      })),
    }, '📧 All passenger emails mapped correctly to individual parameters');

    // Call the main orchestrator booking function with correctly formatted parameters
    const result = await runBooking(bookingParams);

    // ┌─ NORMALIZE RESULT FOR SQS PROCESSOR ────────────────────────────────
    // runBooking returns shapes the processor doesn't know:
    //   single:  { ok, passFile, s3Result }
    //   multi:   { ok, multiPassenger, totalPassengers, results: [...] }
    //   skipped: { ok, skipped, reason }   (web check-in closed etc — terminal)
    // The processor contract requires numeric totalSuccess/totalFailed on ok
    // results (skipped passes through untouched and is handled separately).
    if (result && result.ok && !result.skipped && typeof result.totalSuccess !== 'number') {
      if (Array.isArray(result.results)) {
        result.totalSuccess = result.results.filter(r => r && r.ok !== false).length;
        result.totalFailed = result.results.length - result.totalSuccess;
      } else {
        result.totalSuccess = 1;
        result.totalFailed = 0;
      }
    }

    log.debug({
      airline,
      pnr,
      result: result.ok ? 'success' : 'failed',
      skipped: !!result.skipped,
      successCount: result.totalSuccess || 0,
      failureCount: result.totalFailed || 0,
    }, result.ok ? '✅ Automation completed successfully' : '⚠️ Automation completed with errors');

    return result;

  } catch (err) {
    log.error({
      airline,
      pnr,
      error: err.message,
      stack: err.stack?.split('\n').slice(0, 3).join(' | '),
    }, '❌ Automation error');

    return {
      ok: false,
      error: err,
      totalSuccess: 0,
      totalFailed: passengersArray?.length || 1,
    };
  }
}

module.exports = { automationRunner };
