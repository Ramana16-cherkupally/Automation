// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS PROCESSOR
// Continuously polls SQS, processes messages, and runs automation
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SQSConsumer = require('./sqs-consumer');
const logger = require('../utils/logger');
const { associateTag } = require('./zoho-desk');

class SQSProcessor {
  constructor(automationRunner) {
    this.consumer = new SQSConsumer();
    this.automationRunner = automationRunner;
    this.logger = logger;
    this.isRunning = false;
  }

  // ┌─ START PROCESSING HIGH PRIORITY QUEUE ─────────────────────────
  async startHighPriorityConsumer() {
    const queueUrl = process.env.SQS_HIGH_PRIORITY_QUEUE_URL;
    if (!queueUrl) {
      this.logger.error('SQS_HIGH_PRIORITY_QUEUE_URL not configured');
      return;
    }

    this.logger.info({ queue: 'high-priority' }, '🚀 Starting high priority SQS consumer');
    this._pollQueue(queueUrl, 'high-priority');
  }

  // ┌─ START PROCESSING LOW PRIORITY QUEUE ──────────────────────────
  async startLowPriorityConsumer() {
    const queueUrl = process.env.SQS_LOW_PRIORITY_QUEUE_URL;
    if (!queueUrl) {
      this.logger.error('SQS_LOW_PRIORITY_QUEUE_URL not configured');
      return;
    }

    this.logger.info({ queue: 'low-priority' }, '🚀 Starting low priority SQS consumer');
    this._pollQueue(queueUrl, 'low-priority');
  }

  // ┌─ INTERNAL: POLLING LOOP ──────────────────────────────────────
  async _pollQueue(queueUrl, priority) {
    while (true) {
      try {
        // 1. Receive messages from SQS
        const messages = await this.consumer.receiveMessages(queueUrl, 1);

        if (messages.length === 0) {
          // No messages, continue polling
          continue;
        }

        // 2. Process each message
        for (const message of messages) {
          await this._processMessage(message, queueUrl, priority);
        }

      } catch (err) {
        this.logger.error({
          err: err.message,
          queue: priority,
        }, '❌ SQS polling error — retrying in 5s');

        // Wait before retrying
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  // ┌─ PROCESS SINGLE MESSAGE ──────────────────────────────────────
  async _processMessage(message, queueUrl, priority) {
    const messageId = message.MessageId;

    // ┌─ FIX #4: CHECK RETRY LIMIT ──────────────────────────────────
    // WHY: Messages that fail keep retrying forever (could retry 1000+ times)
    //      - Queue fills with stuck messages
    //      - Real messages can't be processed
    //      - No way to identify which messages are permanently broken
    // WHAT: After 5 retries, move message to DLQ (Dead Letter Queue)
    // RESULT: Clean queue, stuck messages isolated for manual review
    // ─────────────────────────────────────────────────────────────────
    const MAX_RETRIES = 5;
    const approximateReceiveCount = parseInt(message.Attributes?.ApproximateReceiveCount || 0);

    if (approximateReceiveCount > MAX_RETRIES) {
      this.logger.error({
        messageId,
        attempts: approximateReceiveCount,
        maxRetries: MAX_RETRIES,
        action: 'MOVING_TO_DLQ',
      }, `❌ Message exceeded max retries (${approximateReceiveCount}/${MAX_RETRIES}) - moving to Dead Letter Queue`);

      // Send to DLQ for manual review instead of deleting
      // WHY: Preserves message so support team can investigate and manually retry
      try {
        await this.consumer.sendToDLQ(queueUrl, message, messageId);
        this.logger.info({
          messageId,
          dlqUrl: queueUrl.replace(/(-high-priority|-low-priority)$/, '$1-dlq'),
        }, '✓ Message successfully moved to DLQ - support team can review and retry manually');
      } catch (dlqErr) {
        this.logger.error({
          messageId,
          err: dlqErr.message,
          action: 'MANUAL_INTERVENTION_NEEDED',
        }, '❌ Failed to send message to DLQ - message will stay in queue, requires manual intervention');
      }

      return;
    }

    try {
      this.logger.info({
        messageId,
        priority,
        receiptHandle: message.ReceiptHandle?.substring(0, 50) + '...',
        sentTimestamp: message.Attributes?.SentTimestamp,
      }, '📨 Processing SQS message');

      // ┌─ STEP 1: Parse message body ──────────────────────────────
      this.logger.info({
        messageId,
        bodyLength: message.Body?.length,
      }, 'sqs-processor: [STEP 1] Parsing message body');

      const sqsMessage = this.consumer.parseMessageBody(message);

      this.logger.info({
        messageId,
        parsedFields: Object.keys(sqsMessage),
        booking_id: sqsMessage.booking_id,
        pnr: sqsMessage.pnr,
      }, 'sqs-processor: [STEP 1] ✓ Message parsed successfully');

      // ┌─ STEP 2: Validate required fields ────────────────────────
      this.logger.info({
        messageId,
        requiredFields: ['booking_id', 'pnr', 'flight', 'passengers'],
      }, 'sqs-processor: [STEP 2] Validating required fields');

      this.consumer.validateMessage(sqsMessage);

      this.logger.info({
        messageId,
        booking_id: sqsMessage.booking_id,
        passengersCount: sqsMessage.passengers?.length,
      }, 'sqs-processor: [STEP 2] ✓ Validation passed');

      // ┌─ STEP 3: Transform to automation format ──────────────────
      this.logger.info({
        messageId,
      }, 'sqs-processor: [STEP 3] Transforming to automation format');

      const bookingData = this.consumer.transformToAutomationFormat(sqsMessage);

      this.logger.info({
        messageId,
        transformedFields: Object.keys(bookingData),
        booking_id: bookingData.booking_id,
        airline: bookingData.airline,
        pnr: bookingData.pnr,
        firstName: bookingData.passenger,
      }, 'sqs-processor: [STEP 3] ✓ Transformation complete');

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
      } = bookingData;

      // ┌─ STEP 4: Use all passengers from SQS message ──────────────────────
      // WHY: All passenger details must be sent in SQS message, not fetched
      //      from database. This keeps automation service independent and fast.
      // WHAT: Use passengers array from message directly (no DB query)
      // RESULT: Cleaner, faster, message-driven architecture
      // ─────────────────────────────────────────────────────────────────────
      this.logger.info({
        messageId,
        booking_id,
        pnr,
        passengersCount: passengers.length,
      }, 'sqs-processor: [STEP 4] ✓ Using all passengers from SQS message');

      const allPassengersForPnr = passengers;

      // ┌─ STEP 5: Run automation with all passengers ──────────────
      this.logger.info({
        messageId,
        booking_id,
        airline,
        pnr,
        passenger_count: allPassengersForPnr.length,
        priority,
      }, `sqs-processor: [STEP 5] Running automation for ${allPassengersForPnr.length} passenger(s)`);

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
        const automationPromise = this.automationRunner({
          airline,
          pnr,
          lastName: passengers[0].last_name,
          passenger: passengers[0].full_name,
          mobile: passengers[0].phone,
          email: passengers[0].email,
          ticketId: passengers[0].ticket_id,
          passengersArray: allPassengersForPnr,  // ⭐ Pass ALL passengers to automation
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

        if (result.ok && typeof result.totalSuccess !== 'number') {
          throw new Error('Invalid automation result: missing or invalid "totalSuccess" field');
        }

        // ┌─ Handle automation result ────────────────────────────
        if (result.ok) {
          this.logger.info({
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
                  this.logger.info({
                    ticketId: passengerResult.ticketId,
                    passengerName: passengerResult.passengerName,
                    status: passengerResult.status,
                    tag: zohoTag,
                  }, `✅ Zoho Desk: Tagged ${zohoTag} (status: ${passengerResult.status})`);
                } catch (tagErr) {
                  this.logger.warn({
                    ticketId: passengerResult.ticketId,
                    error: tagErr.message,
                  }, '⚠️ Failed to tag Zoho (non-fatal)');
                }
              }
            }
          }
          // └────────────────────────────────────────────────────────────

        } else {
          this.logger.warn({
            messageId,
            pnr,
            error: result.error?.message || 'Unknown error',
          }, `⚠️ Automation encountered errors`);

          totalFailed = result.totalFailed || passengers?.length || 1;
          checkInResults.push(...(result.checkInResults || []));

          // ┌─ TAG ZOHO TICKETS FOR FAILED PASSENGERS ──────────────────
          // Mark all passengers as failed
          if (passengers && passengers.length > 0) {
            for (const passenger of passengers) {
              if (passenger.ticket_id) {
                try {
                  const errorReason = result.error?.message || 'Automation failed';
                  // Map error to Zoho tag
                  let zohroTag = 'check-in-failed';
                  if (errorReason.includes('already checked in') || errorReason.includes('web check-in closed')) {
                    zohroTag = 'already-checked-in';
                  } else if (errorReason.includes('invalid')) {
                    zohroTag = 'invalid-credentials';
                  }

                  await associateTag(passenger.ticket_id, zohroTag);
                  this.logger.info({
                    ticketId: passenger.ticket_id,
                    tag: zohroTag,
                  }, `⚠️ Zoho Desk: Tagged ${zohroTag}`);
                } catch (tagErr) {
                  this.logger.warn({
                    ticketId: passenger.ticket_id,
                    error: tagErr.message,
                  }, '⚠️ Failed to tag Zoho (non-fatal)');
                }
              }
            }
          }
          // └────────────────────────────────────────────────────────────
        }

      } catch (err) {
        this.logger.error({
          messageId,
          pnr,
          err: err.message,
        }, `❌ Automation error - will retry`);

        totalFailed++;

        // Mark all passengers as pending in database
        const db = require('./db');
        if (passengers && passengers.length > 0) {
          for (const passenger of passengers) {
            if (passenger.ticket_id) {
              try {
                await db.updateBoardingPassPending(passenger.ticket_id, 'automation_error');
                this.logger.info({
                  ticketId: passenger.ticket_id,
                  status: 'pending'
                }, '📌 Database: marked PENDING (automation error)');
              } catch (dbErr) {
                this.logger.error({
                  ticketId: passenger.ticket_id,
                  error: dbErr.message
                }, '❌ Database update failed');
              }
            }
          }
        }
      }

      // ┌─ STEP 6: Summary and cleanup ────────────────────────────
      this.logger.info({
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
        this.logger.info({
          messageId,
          booking_id,
          pnr,
          successful_passengers: totalSuccess,
          failed_passengers: totalFailed,
        }, `✅ [STEP 6] Processing completed (${totalSuccess}/${allPassengersForPnr.length} successful)`);

        // Delete message from queue only if ALL passengers processed
        if (totalSuccess === allPassengersForPnr.length) {
          await this.consumer.deleteMessage(queueUrl, message.ReceiptHandle, messageId);

          this.logger.info({
            messageId,
            booking_id,
            pnr,
            passengers: totalSuccess,
          }, '✅ Message deleted from queue (all passengers processed)');

        } else if (totalSuccess > 0) {
          // Partial success - keep message for retry with different approach
          this.logger.warn({
            messageId,
            booking_id,
            pnr,
            successful: totalSuccess,
            failed: totalFailed,
          }, '⚠️ Partial success - keeping message in queue for retry');

        } else {
          // All failed - keep for retry
          this.logger.error({
            messageId,
            booking_id,
            pnr,
          }, '❌ All passengers failed - keeping message in queue for retry');
        }

      } else {
        this.logger.error({
          messageId,
          booking_id,
          pnr,
        }, '❌ Automation failed to process any passengers');
      }

    } catch (err) {
      // ┌─ ERROR HANDLING ──────────────────────────────────────────
      this.logger.error({
        messageId,
        priority,
        errorType: err.constructor.name,
        errorMessage: err.message,
        errorStack: err.stack?.split('\n').slice(0, 3).join(' | '),
        stage: 'message_processing',
      }, '❌ [ERROR] Failed to process message');

      this.logger.warn({
        messageId,
        priority,
        action: 'retry',
        visibilityTimeout: '30 seconds (default)',
      }, '⏳ Message will be retried — staying in queue');

      // Message stays in queue (visibility timeout will make it available again)
      // For dead letter queue: move message to DLQ after max retries
    }
  }
}

module.exports = SQSProcessor;
