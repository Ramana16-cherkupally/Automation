// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PROCESS ONE SQS MESSAGE (shared)
// The full lifecycle for a single booking message: parse → validate →
// transform → run automation (5-min timeout) → handle skip/success/failure →
// DB-pending writes → Zoho tagging → delete message / DLQ → trace flush.
//
// Extracted from SQSProcessor._processMessage so the SAME logic runs in:
//   • the sequential consumer (main thread, via sqs-processor.js delegate)
//   • each worker thread (workers/booking-worker.js)
//
// Dependencies are injected ({ consumer, automationRunner, logger }) so the
// function is thread-agnostic and has no `this`.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { associateTag } = require('../services/zoho-desk');
const { notifyRequestorCheckInComplete } = require('../services/requestor-notifier');
const EmailService = require('../services/email-service');
const TraceLogger = require('../utils/trace-logger');
const { flushTraceToS3 } = require('../utils/trace-flusher');

// ┌─ SEND THE FAILURE EMAIL — BUT ONLY AS A LAST RESORT ──────────────────────
// We deliberately do NOT email on every failed attempt. The email fires only when
// this is the last action we'll take on the message:
//   • terminal === true   → a terminal state (won't be retried), e.g. web check-in
//                           closed / already checked in → notify once now.
//   • isFinalAttempt      → the final SQS retry (ApproximateReceiveCount >= MAX_RETRIES)
//                           still failed → notify once, then the queue's redrive moves
//                           it to the DLQ.
// Routing: business outcome → triage team (SES_TRIAGE_RECIPIENTS); code/technical
// failure → system-alert on-call (SES_SYSTEM_ALERT_RECIPIENTS). Non-fatal.
async function emitFailureEmail(emailService, logger, { failureClass, alert, terminal, isFinalAttempt }) {
  if (!terminal && !isFinalAttempt) return false;   // suppress on non-final retryable attempts
  if (!alert) return false;
  try {
    if (failureClass === 'business') {
      await emailService.sendTriageFailure(alert);
    } else {
      await emailService.sendFailureAlert(alert);
    }
    logger.info({ pnr: alert.pnr, failureClass, terminal }, '📧 Failure email sent (final attempt / terminal state)');
    return true;
  } catch (e) {
    logger.warn({ pnr: alert?.pnr, err: e.message }, '⚠️ Failed to send failure email (non-fatal)');
    return false;
  }
}

async function processMessage({ consumer, automationRunner, logger }, message, queueUrl, priority) {
  const messageId = message.MessageId;

  // ┌─ TRACE LOGGER: one per SQS message ────────────────────────────
  const traceLogger = new TraceLogger('automation-service');
  traceLogger.info('SQS_RECEIVE', 'Message received from queue', {
    messageId,
    priority,
    sentTimestamp: message.Attributes?.SentTimestamp,
    approximateReceiveCount: message.Attributes?.ApproximateReceiveCount,
  });

  // ┌─ FIX #4: CHECK RETRY LIMIT ──────────────────────────────────
  // WHY: Messages that fail keep retrying forever (could retry 1000+ times)
  //      - Queue fills with stuck messages
  //      - Real messages can't be processed
  //      - No way to identify which messages are permanently broken
  // WHAT: After MAX_RETRIES attempts, move message to DLQ (Dead Letter Queue)
  // RESULT: Clean queue, stuck messages isolated for manual review
  // ─────────────────────────────────────────────────────────────────
  const MAX_RETRIES = 3;
  const approximateReceiveCount = parseInt(message.Attributes?.ApproximateReceiveCount || 0);

  if (approximateReceiveCount > MAX_RETRIES) {
    logger.error({
      messageId,
      attempts: approximateReceiveCount,
      maxRetries: MAX_RETRIES,
      action: 'MOVING_TO_DLQ',
    }, `❌ Message exceeded max retries (${approximateReceiveCount}/${MAX_RETRIES}) - moving to Dead Letter Queue`);

    // Send to DLQ for manual review instead of deleting
    // WHY: Preserves message so support team can investigate and manually retry
    try {
      await consumer.sendToDLQ(queueUrl, message, messageId);
      logger.debug({
        messageId,
        dlqUrl: queueUrl.replace(/(-high-priority|-low-priority)$/, '$1-dlq'),
      }, '✓ Message successfully moved to DLQ - support team can review and retry manually');
    } catch (dlqErr) {
      logger.error({
        messageId,
        err: dlqErr.message,
        action: 'MANUAL_INTERVENTION_NEEDED',
      }, '❌ Failed to send message to DLQ - message will stay in queue, requires manual intervention');
    }

    return;
  }

  // Is this the last time the queue will hand us this message? On the final retry a
  // still-failing message gets its alert email (then SQS redrive moves it to the DLQ).
  // Earlier attempts stay silent so we don't email on every redelivery.
  const isFinalAttempt = approximateReceiveCount >= MAX_RETRIES;
  const emailService = new EmailService();

  try {
    logger.debug({
      messageId,
      priority,
      sentTimestamp: message.Attributes?.SentTimestamp,
    }, '📨 Processing SQS message');

    // ┌─ STEP 1: Parse message body ──────────────────────────────
    traceLogger.info('PARSE', 'Parsing SQS message body');
    const rawSqsMessage = consumer.parseMessageBody(message);

    // BEGIN ADDED — Orchestrator camelCase → Automation snake_case bridge
    // See matching comment block in src/services/sqs-consumer.js
    // (normalizeFromOrchestrator) for full explanation. Automation-only
    // change; no Orchestrator files touched. Revert by removing this
    // line and using rawSqsMessage directly below instead.
    const sqsMessage = consumer.normalizeFromOrchestrator(rawSqsMessage);
    // END ADDED — Orchestrator camelCase → Automation snake_case bridge

    // ┌─ STEP 2: Validate required fields ────────────────────────
    consumer.validateMessage(sqsMessage);

    logger.debug({
      messageId,
      booking_id: sqsMessage.booking_id,
      passengersCount: sqsMessage.passengers?.length,
    }, 'sqs-processor: [STEP 1-2] Parsed & validated');

    // ┌─ STEP 3: Transform to automation format ──────────────────
    const bookingData = consumer.transformToAutomationFormat(sqsMessage);

    // 4. Extract details for logging
    const {
      booking_id,
      airline,
      pnr,
      lastName,
      passenger,
      mobile,
      email,
      passengers,
      zoho_ticket_id,   // booking-level Zoho Desk id (tagging + requestor reply thread)
      requestor_name,   // who asked for the boarding pass (for the requestor ack)
      requestor_email,
    } = bookingData;

    // ── Attach identifiers to trace logger for S3 key & summary ──
    traceLogger.ticketId = zoho_ticket_id || null;
    traceLogger.pnr = pnr;
    traceLogger.info('PARSE_COMPLETE', 'Message parsed and transformed', {
      booking_id, airline, pnr, passenger_count: passengers?.length,
    });

    // ┌─ STEP 4: Use all passengers from SQS message ──────────────────────
    // WHY: All passenger details must be sent in SQS message, not fetched
    //      from database. This keeps automation service independent and fast.
    // WHAT: Use passengers array from message directly (no DB query)
    // RESULT: Cleaner, faster, message-driven architecture
    // ─────────────────────────────────────────────────────────────────────

    const allPassengersForPnr = passengers;

    // ┌─ STEP 5: Run automation with all passengers ──────────────
    logger.debug({
      messageId,
      booking_id,
      airline,
      pnr,
      passenger_count: allPassengersForPnr.length,
      priority,
    }, `▶️  [STEP 5] Starting automation`);

    // Process all passengers in single automation run
    const checkInResults = [];
    let totalSuccess = 0;
    let totalFailed = 0;

    try {
      // ┌─ FIX #1: AUTOMATION TIMEOUT ──────────────────────────────────
      // WHY: If automation hangs (infinite loop, network stuck), message
      //      processing hangs forever, queue backs up, system stops responding
      // WHAT: Kill automation if it takes > 5 minutes (300 seconds)
      // RESULT: Prevent queue backup, detect hung automations quickly
      // ─────────────────────────────────────────────────────────────────
      const AUTOMATION_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
      traceLogger.info('AUTOMATION_START', 'Starting automation runner', {
        airline, pnr, passenger_count: allPassengersForPnr.length,
      });
      const automationPromise = automationRunner({
        airline,
        pnr,
        lastName: passengers[0].email || passengers[0].last_name,
        passenger: passengers[0].full_name,
        mobile: passengers[0].phone,
        email: passengers[0].email,
        ticketId: passengers[0].ticket_id,   // airline_tickets UUID → boarding_passes FK (DB)
        zohoTicketId: zoho_ticket_id,         // booking-level Zoho Desk id (tagging)
        passengersArray: allPassengersForPnr,  // ⭐ Pass ALL passengers to automation
        traceLogger,                           // ⭐ Pass trace logger for structured logging
      });

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Automation timeout: exceeded 5 minutes')), AUTOMATION_TIMEOUT_MS)
      );

      // Race: whichever finishes first (automation OR timeout)
      const result = await Promise.race([automationPromise, timeoutPromise]);

      // ┌─ FIX #2: VALIDATE AUTOMATION RESULT ──────────────────────────
      // WHY: If automation returns null/undefined or broken structure,
      //      code crashes with TypeError, message processing halts
      // WHAT: Check result is object and has required fields
      // RESULT: Handle errors gracefully without system crash
      // ─────────────────────────────────────────────────────────────────
      if (!result || typeof result !== 'object') {
        throw new Error('Invalid automation result: result is null or not an object');
      }

      if (typeof result.ok !== 'boolean') {
        throw new Error('Invalid automation result: missing or invalid "ok" field');
      }

      // ┌─ TERMINAL SKIP (web check-in closed / already checked in) ────
      // The orchestrator returns { ok:true, skipped:true, reason } for
      // expected early exits. The check-in window won't reopen, so retrying
      // is pointless — record the reason, delete the message, and stop.
      // Zoho tagging for this case is already done inside the orchestrator.
      if (result.ok && result.skipped) {
        traceLogger.info('SKIPPED', 'Automation skipped (terminal state)', {
          reason: result.reason,
        });
        logger.warn({
          messageId,
          booking_id,
          pnr,
          reason: result.reason,
        }, '⏭️ Automation skipped (terminal state, e.g. web check-in closed) — no retry');

        const db = require('../services/db');
        let pendingCount = 0;
        for (const p of passengers || []) {
          if (p.ticket_id) {
            await db.updateBoardingPassPending(p.ticket_id, result.reason || 'skipped')
              .then(() => { pendingCount++; })
              .catch(dbErr => logger.warn({
                ticketId: p.ticket_id,
                error: dbErr.message,
              }, '⚠️ Database update failed (non-fatal)'));
          }
        }
        traceLogger.info('DB_PENDING', 'Boarding pass marked PENDING (awaiting next check-in window)', {
          pendingCount, reason: result.reason,
        });

        // Terminal business outcome (won't be retried) → notify triage once, now.
        await emitFailureEmail(emailService, logger, {
          failureClass: result.failureClass || 'business',
          alert: result.alert,
          terminal: true,
          isFinalAttempt,
        });

        await consumer.deleteMessage(queueUrl, message.ReceiptHandle, messageId);
        logger.debug({ messageId, pnr }, '✅ Message deleted from queue (terminal skip)');
        traceLogger.finalize('SKIPPED', result.reason);
        return;
      }

      if (result.ok && typeof result.totalSuccess !== 'number') {
        throw new Error('Invalid automation result: missing or invalid "totalSuccess" field');
      }

      // ┌─ Handle automation result ────────────────────────────
      if (result.ok) {
        traceLogger.info('AUTOMATION_SUCCESS', 'Automation completed successfully', {
          passengersProcessed: result.passengersDownloaded || 0,
          totalSuccess: result.totalSuccess,
          totalFailed: result.totalFailed,
        });
        logger.debug({
          messageId,
          pnr,
          booking_id,
          passengersProcessed: result.passengersDownloaded || 0,
        }, `✅ Automation completed successfully`);

        totalSuccess = result.totalSuccess || result.passengersDownloaded || 1;
        totalFailed = result.totalFailed || 0;
        checkInResults.push(...(result.checkInResults || []));

        // ┌─ TAG ZOHO TICKETS BASED ON PASSENGER STATUS ──────────────────
        // For multi-passenger: tag each passenger based on their status
        if (result.checkInResults && result.checkInResults.length > 0) {
          for (const passengerResult of result.checkInResults) {
            if (passengerResult.ticketId) {
              try {
                // Map passenger status to Zoho tag
                let zohoTag = 'check-in-failed';  // Default tag

                if (passengerResult.status === 'success' || passengerResult.status === 'check_in_success') {
                  zohoTag = 'boarding-pass-downloaded';
                } else if (passengerResult.status === 'web_check_in_closed') {
                  zohoTag = 'web-check-in-closed';
                } else if (passengerResult.status === 'check_in_success_awaiting_boarding_pass') {
                  zohoTag = 'check-in-completed-awaiting-boarding-pass';
                } else if (passengerResult.status === 's3_upload_failed') {
                  zohoTag = 'boarding-pass-download-s3-failed';
                } else if (passengerResult.status === 'automation_error') {
                  zohoTag = 'check-in-automation-error';
                } else if (passengerResult.status === 'unexpected_page_state') {
                  zohoTag = 'unexpected-page-state';
                }

                await associateTag(passengerResult.ticketId, zohoTag);
                logger.debug({
                  ticketId: passengerResult.ticketId,
                  passengerName: passengerResult.passengerName,
                  status: passengerResult.status,
                  tag: zohoTag,
                }, `✅ Zoho Desk: Tagged ${zohoTag} (status: ${passengerResult.status})`);
              } catch (tagErr) {
                logger.warn({
                  ticketId: passengerResult.ticketId,
                  error: tagErr.message,
                }, '⚠️ Failed to tag Zoho (non-fatal)');
              }
            }
          }
        }
        // └────────────────────────────────────────────────────────────

        // ┌─ ACKNOWLEDGE THE REQUESTOR (once per booking) ────────────────
        // In prod, replies on the requestor's original Zoho ticket thread; in
        // non-prod, redirects a plain SES ack to SES_NONPROD_RECIPIENTS. Fires
        // when at least one passenger got their boarding pass. Non-fatal.
        if (totalSuccess > 0) {
          try {
            await notifyRequestorCheckInComplete({
              zohoTicketId: zoho_ticket_id,
              requestorName: requestor_name,
              requestorEmail: requestor_email,
              pnr,
              airline,
              results: checkInResults,
            });
          } catch (ackErr) {
            logger.warn({ pnr, err: ackErr.message }, '⚠️ Requestor acknowledgement failed (non-fatal)');
          }
        }
        // └────────────────────────────────────────────────────────────

      } else {
        traceLogger.warn('AUTOMATION_FAILED', 'Automation encountered errors', {
          error: result.error?.message || 'Unknown error',
        });
        logger.warn({
          messageId,
          pnr,
          error: result.error?.message || 'Unknown error',
        }, `⚠️ Automation encountered errors`);

        totalFailed = result.totalFailed || passengers?.length || 1;
        checkInResults.push(...(result.checkInResults || []));

        // ┌─ TAG ZOHO TICKET FOR FAILED BOOKING ──────────────────────
        // One Zoho ticket per booking — tag it once (not per passenger).
        if (zoho_ticket_id) {
          try {
            const errorReason = result.error?.message || 'Automation failed';
            // Map error to Zoho tag
            let zohroTag = 'check-in-failed';
            if (errorReason.includes('already checked in') || errorReason.includes('web check-in closed')) {
              zohroTag = 'already-checked-in';
            } else if (errorReason.includes('invalid')) {
              zohroTag = 'invalid-credentials';
            }

            await associateTag(zoho_ticket_id, zohroTag);
            logger.debug({
              zohoTicketId: zoho_ticket_id,
              tag: zohroTag,
            }, `⚠️ Zoho Desk: Tagged ${zohroTag}`);
          } catch (tagErr) {
            logger.warn({
              zohoTicketId: zoho_ticket_id,
              error: tagErr.message,
            }, '⚠️ Failed to tag Zoho (non-fatal)');
          }
        }
        // └────────────────────────────────────────────────────────────

        // ┌─ FAILURE EMAIL (only on the final attempt) ───────────────────
        // business outcome → triage team; code/technical → system-alert on-call.
        // Suppressed on earlier retries by emitFailureEmail's gate.
        await emitFailureEmail(emailService, logger, {
          failureClass: result.failureClass || 'code',
          alert: result.alert || {
            pnr,
            passengerName: passenger,
            customerEmail: email,
            airline,
            errorMessage: result.error?.message || result.reason || 'Automation failed',
            errorType: result.error?.constructor?.name || 'GENERAL_ERROR',
            errorTag: 'check-in-failed',
            failedAt: new Date().toISOString(),
          },
          terminal: false,
          isFinalAttempt,
        });
        // └────────────────────────────────────────────────────────────
      }

    } catch (err) {
      traceLogger.error('AUTOMATION_ERROR', 'Automation error — will retry', {
        error: `${err.name}: ${err.message}`,
      }, err);
      logger.error({
        messageId,
        pnr,
        err: err.message,
      }, `❌ Automation error - will retry`);

      totalFailed++;

      // Mark all passengers as pending in database
      const db = require('../services/db');
      if (passengers && passengers.length > 0) {
        for (const passenger of passengers) {
          if (passenger.ticket_id) {
            try {
              await db.updateBoardingPassPending(passenger.ticket_id, 'automation_error');
              logger.debug({
                ticketId: passenger.ticket_id,
                status: 'pending'
              }, '📌 Database: marked PENDING (automation error)');
            } catch (dbErr) {
              logger.error({
                ticketId: passenger.ticket_id,
                error: dbErr.message
              }, '❌ Database update failed');
            }
          }
        }
      }

      // Thrown/timed-out automation = a CODE failure → system-alert, but only on
      // the final attempt (suppressed on earlier retries by emitFailureEmail's gate).
      await emitFailureEmail(emailService, logger, {
        failureClass: 'code',
        alert: {
          pnr,
          passengerName: passenger,
          customerEmail: email,
          airline,
          errorMessage: err.message,
          errorType: err.constructor?.name || 'Error',
          errorTag: 'check-in-failed',
          failedAt: new Date().toISOString(),
        },
        terminal: false,
        isFinalAttempt,
      });
    }

    // ┌─ STEP 6: Summary and cleanup ────────────────────────────
    logger.debug({
      messageId,
      booking_id,
      pnr,
      total_passengers: allPassengersForPnr.length,
      successful: totalSuccess,
      failed: totalFailed,
      checkInResults,
    }, `sqs-processor: [STEP 6] Automation complete (${totalSuccess}/${allPassengersForPnr.length} successful)`);

    // Check if automation succeeded (at least one passenger processed)
    if (totalSuccess > 0) {
      logger.debug({
        messageId,
        booking_id,
        pnr,
        successful_passengers: totalSuccess,
        failed_passengers: totalFailed,
      }, `✅ [STEP 6] Processing completed (${totalSuccess}/${allPassengersForPnr.length} successful)`);

      // Delete message from queue only if ALL passengers processed
      if (totalSuccess === allPassengersForPnr.length) {
        await consumer.deleteMessage(queueUrl, message.ReceiptHandle, messageId);

        logger.debug({
          messageId,
          booking_id,
          pnr,
          passengers: totalSuccess,
        }, '✅ Message deleted from queue (all passengers processed)');
        traceLogger.finalize('SUCCESS');

      } else if (totalSuccess > 0) {
        // Partial success - keep message for retry with different approach
        logger.warn({
          messageId,
          booking_id,
          pnr,
          successful: totalSuccess,
          failed: totalFailed,
        }, '⚠️ Partial success - keeping message in queue for retry');
        traceLogger.finalize('PARTIAL_SUCCESS');

      } else {
        // All failed - keep for retry
        logger.error({
          messageId,
          booking_id,
          pnr,
        }, '❌ All passengers failed - keeping message in queue for retry');
        traceLogger.finalize('FAILURE', 'All passengers failed');
      }

    } else {
      logger.error({
        messageId,
        booking_id,
        pnr,
      }, '❌ Automation failed to process any passengers');
      traceLogger.finalize('FAILURE', 'No passengers processed');
    }

  } catch (err) {
    // ┌─ ERROR HANDLING ──────────────────────────────────────────
    traceLogger.error('UNHANDLED', 'Unhandled exception during message processing', {
      error: `${err.constructor.name}: ${err.message}`,
    }, err);
    traceLogger.finalize('PROCESSING_FAILURE', err.message);
    logger.error({
      messageId,
      priority,
      errorType: err.constructor.name,
      errorMessage: err.message,
      errorStack: err.stack?.split('\n').slice(0, 3).join(' | '),
      stage: 'message_processing',
    }, '❌ [ERROR] Failed to process message');

    logger.warn({
      messageId,
      priority,
      action: 'retry',
      visibilityTimeout: '30 seconds (default)',
    }, '⏳ Message will be retried — staying in queue');

    // Message stays in queue (visibility timeout will make it available again)
    // For dead letter queue: move message to DLQ after max retries
  } finally {
    // ── TRACE LOGGER: finalize + flush to S3 ──────────────────────
    if (!traceLogger.outcome) {
      traceLogger.finalize('UNKNOWN');
    }
    try {
      await flushTraceToS3(traceLogger);
    } catch (_flushErr) {
      logger.error({ err: _flushErr.message }, 'Failed to flush trace logs to S3');
    }
  }
}

module.exports = { processMessage, emitFailureEmail };
