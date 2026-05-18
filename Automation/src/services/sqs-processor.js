// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS PROCESSOR
// Continuously polls SQS, processes messages, and runs automation
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SQSConsumer = require('./sqs-consumer');
const logger = require('../utils/logger');
const { getPassengersForPnr } = require('./db');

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

      // ┌─ STEP 4: Query database for all passengers with this PNR
      this.logger.info({
        messageId,
        booking_id,
        pnr,
      }, 'sqs-processor: [STEP 4] Querying database for all passengers with this PNR');

      let allPassengersForPnr;
      try {
        allPassengersForPnr = await getPassengersForPnr(pnr, booking_id);

        this.logger.info({
          messageId,
          pnr,
          booking_id,
          passengersFromMessage: passengers.length,
          passengersFromDB: allPassengersForPnr.length,
        }, `sqs-processor: [STEP 4] ✓ Retrieved ${allPassengersForPnr.length} passenger(s) from database`);

      } catch (dbErr) {
        this.logger.warn({
          messageId,
          pnr,
          booking_id,
          err: dbErr.message,
        }, 'sqs-processor: [STEP 4] ⚠️ Database query failed, will process message passenger only');

        allPassengersForPnr = passengers;
      }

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
        // Run automation with all passengers (automation runner will decide FLOW A/B based on button found)
        const result = await this.automationRunner({
          airline,
          pnr,
          lastName: passengers[0].last_name,
          passenger: passengers[0].full_name,
          mobile: passengers[0].phone,
          email: passengers[0].email,
          ticketId: passengers[0].ticket_id,
          passengersArray: allPassengersForPnr,  // ⭐ Pass ALL passengers to automation
        });

        // ┌─ Handle automation result ────────────────────────────
        if (result.ok) {
          this.logger.info({
            messageId,
            pnr,
            booking_id,
            s3Results: result.checkInResults,
          }, `✅ Automation completed successfully`);

          totalSuccess = result.totalSuccess || 1;
          totalFailed = result.totalFailed || 0;
          checkInResults.push(...(result.checkInResults || []));

        } else {
          this.logger.warn({
            messageId,
            pnr,
            error: result.error,
          }, `⚠️ Automation encountered errors`);

          totalFailed = result.totalFailed || 1;
          checkInResults.push(...(result.checkInResults || []));
        }

      } catch (err) {
        this.logger.error({
          messageId,
          pnr,
          err: err.message,
        }, `❌ Automation error - will retry`);

        totalFailed++;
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
