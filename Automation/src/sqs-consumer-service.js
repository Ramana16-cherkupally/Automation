#!/usr/bin/env node
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS CONSUMER SERVICE - Auto-start on server boot
// Continuously polls SQS queue and processes boarding pass automation requests
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();

const logger = require('./utils/logger');
const SQSProcessor = require('./services/sqs-processor');
const { runBooking } = require('./orchestrator');

// ┌─ INITIALIZE LOGGER ───────────────────────────────────────────────────
const log = logger.child({ component: 'sqs-consumer-service' });

log.info({
  environment: process.env.ENVIRONMENT,
  region: process.env.AWS_REGION,
  lowPriorityQueue: process.env.SQS_LOW_PRIORITY_QUEUE_URL ? '✓ Configured' : '✗ Missing',
  highPriorityQueue: process.env.SQS_HIGH_PRIORITY_QUEUE_URL ? '✓ Configured' : '✗ Missing',
  database: process.env.DATABASE_URL ? '✓ Configured' : '✗ Missing',
}, '🚀 SQS Consumer Service Initializing');

// ┌─ VALIDATION ──────────────────────────────────────────────────────────
if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
  log.error('❌ AWS credentials missing in .env file');
  process.exit(1);
}

if (!process.env.SQS_LOW_PRIORITY_QUEUE_URL && !process.env.SQS_HIGH_PRIORITY_QUEUE_URL) {
  log.error('❌ No SQS queue URLs configured');
  process.exit(1);
}

// ┌─ CREATE AUTOMATION RUNNER FUNCTION ───────────────────────────────────
// This function is called by SQSProcessor for each message
async function automationRunner(params) {
  const {
    airline,
    pnr,
    lastName,
    passenger,
    mobile,
    email,
    ticketId,
    passengersArray,
  } = params;

  log.info({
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
      seatPreference: null,
      stopAfter: null,
      is_onward_journey: true,  // true=going journey, false=return journey (defaults to going)
      passengersArray: passengersArray,  // Keep for backward compatibility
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
    log.info({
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

    log.info({
      airline,
      pnr,
      result: result.ok ? 'success' : 'failed',
      passengersDownloaded: result.passengersDownloaded || 0,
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

// ┌─ START SQS CONSUMER ──────────────────────────────────────────────────
async function startSQSConsumer() {
  try {
    const processor = new SQSProcessor(automationRunner);

    log.info('🔄 SQS Processor initialized — Starting queue consumers');

    // Start both queues if configured
    if (process.env.SQS_HIGH_PRIORITY_QUEUE_URL) {
      log.info('📨 Starting HIGH PRIORITY queue consumer');
      processor.startHighPriorityConsumer();
    }

    if (process.env.SQS_LOW_PRIORITY_QUEUE_URL) {
      log.info('📨 Starting LOW PRIORITY queue consumer');
      processor.startLowPriorityConsumer();
    }

    log.info({
      startTime: new Date().toISOString(),
      processId: process.pid,
    }, '✅ SQS Consumer Service STARTED - listening for messages...');

  } catch (err) {
    log.error({
      error: err.message,
      stack: err.stack,
    }, '❌ Failed to start SQS consumer');

    process.exit(1);
  }
}

// ┌─ GRACEFUL SHUTDOWN ──────────────────────────────────────────────────
process.on('SIGTERM', () => {
  log.info('🛑 SIGTERM received - shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  log.info('🛑 SIGINT received - shutting down gracefully');
  process.exit(0);
});

process.on('uncaughtException', (err) => {
  log.error({
    error: err.message,
    stack: err.stack,
  }, '💥 Uncaught Exception - exiting');
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  log.error({
    reason,
    promise: String(promise),
  }, '⚠️ Unhandled Rejection');
});

// ┌─ START SERVICE ───────────────────────────────────────────────────────
startSQSConsumer();
