// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS CONSUMER SERVICE
// Retrieves booking messages from SQS queues and processes them
// Handles: message polling, parsing, deletion, error handling
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { SQS, ReceiveMessageCommand, DeleteMessageCommand, ChangeMessageVisibilityCommand } = require('@aws-sdk/client-sqs');
const logger = require('../utils/logger');

class SQSConsumer {
  constructor() {
    // ┌─ INITIALIZE SQS CLIENT ────────────────────────────────────────
    if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
      logger.warn('AWS credentials not configured — SQS consumer will not work');
      this.enabled = false;
      return;
    }

    this.sqs = new SQS({
      region: process.env.AWS_REGION || 'ap-south-2',
      // With LocalStack/ministack the QueueUrl host differs from the resolved
      // regional endpoint — set it explicitly so the SDK stops warning
      // "QueueUrl differs from SQSClient resolved endpoint" on every call.
      ...(process.env.SQS_ENDPOINT_URL ? { endpoint: process.env.SQS_ENDPOINT_URL } : {}),
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    });

    this.enabled = true;
    this.logger = logger;

    logger.info({
      region: process.env.AWS_REGION,
      highPriorityQueue: process.env.SQS_HIGH_PRIORITY_QUEUE_URL,
      lowPriorityQueue: process.env.SQS_LOW_PRIORITY_QUEUE_URL,
    }, 'sqs-consumer: initialized');
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // RECEIVE MESSAGES FROM SQS QUEUE
  // Uses long polling (20s) to reduce API calls and costs
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async receiveMessages(queueUrl, maxMessages = 1) {
    if (!this.enabled) {
      this.logger.warn('SQS consumer is disabled (no AWS credentials)');
      return [];
    }

    try {
      const command = new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: maxMessages,
        WaitTimeSeconds: 20, // Long polling
        MessageAttributeNames: ['All'],
        AttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'], // Needed for retry tracking
      });

      this.logger.debug({
        queueUrl: queueUrl.split('/').pop(),
        maxMessages,
      }, 'sqs-consumer: receiving messages');

      const response = await this.sqs.send(command);
      const messages = response.Messages || [];

      // ┌─ LOG RESPONSE DETAILS ────────────────────────────────────
      if (messages.length > 0) {
        this.logger.info({
          count: messages.length,
          queue: queueUrl.split('/').pop(),
        }, `✓ sqs-consumer: received ${messages.length} message(s)`);

        // ┌─ LOG EACH MESSAGE DETAILS ────────────────────────────
        messages.forEach((msg, idx) => {
          this.logger.debug({
            index: idx + 1,
            messageId: msg.MessageId,
            receiptHandle: msg.ReceiptHandle?.substring(0, 50) + '...',
            bodyLength: msg.Body?.length || 0,
            attributes: msg.Attributes,
            approximateReceiveCount: msg.Attributes?.ApproximateReceiveCount,
            sentTimestamp: msg.Attributes?.SentTimestamp,
          }, `sqs-consumer: message[${idx + 1}] details`);
        });
      } else {
        this.logger.debug({
          queue: queueUrl.split('/').pop(),
        }, 'sqs-consumer: no messages available in queue');
      }

      return messages;
    } catch (err) {
      this.logger.error({
        err: err.message,
        queue: queueUrl.split('/').pop(),
      }, '✗ sqs-consumer: failed to receive messages');
      throw err;
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // PARSE MESSAGE BODY
  // Converts JSON string to object
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  parseMessageBody(message) {
    try {
      const body = typeof message.Body === 'string'
        ? JSON.parse(message.Body)
        : message.Body;

      this.logger.debug({
        messageId: message.MessageId,
        keys: Object.keys(body),
      }, 'sqs-consumer: parsed message body');

      return body;
    } catch (err) {
      this.logger.error({
        err: err.message,
        messageId: message.MessageId,
        body: message.Body?.substring(0, 200),
      }, '✗ sqs-consumer: failed to parse message body');
      throw err;
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // BEGIN ADDED — Orchestrator camelCase → Automation snake_case bridge
  // Added because: the Orchestrator (Python) service sends SQS messages
  // in camelCase (bookingId, ticketId, firstName, lastName), but
  // validateMessage()/transformToAutomationFormat() below were written
  // for snake_case (booking_id, ticket_id, first_name, last_name).
  // Without this, every real message from the Orchestrator fails
  // validateMessage() immediately with "Missing required fields".
  // Scope: Automation service only — no Orchestrator files were touched.
  // Safe no-op if the message already arrives in snake_case (e.g. from
  // the local scripts/enqueue-users.js test path), so existing manual/
  // CLI testing is unaffected.
  // To revert: delete this method and its one call site in
  // src/workers/process-message.js (marked with matching comments).
  // ══════════════════════════════════════════════════════════════════
  normalizeFromOrchestrator(data) {
    if (!data || typeof data !== 'object') return data;

    const normalized = { ...data };

    // Top-level: bookingId -> booking_id (only if snake_case not already present)
    if (normalized.booking_id === undefined && normalized.bookingId !== undefined) {
      normalized.booking_id = normalized.bookingId;
    }
    // Orchestrator's zoho ticket id field, if present (camelCase variant)
    if (normalized.zoho_ticket_id === undefined && normalized.zohoTicketId !== undefined) {
      normalized.zoho_ticket_id = normalized.zohoTicketId;
    }
    // Orchestrator also sends a TOP-LEVEL isOnwardJourney (in addition to the
    // one nested inside flight, handled below). transformToAutomationFormat()
    // currently only reads flight.is_onward_journey, so this top-level copy is
    // not consumed by anything today — normalized here anyway for safety, in
    // case a future code path starts reading the top-level field directly.
    if (normalized.is_onward_journey === undefined && normalized.isOnwardJourney !== undefined) {
      normalized.is_onward_journey = normalized.isOnwardJourney;
    }
    // Orchestrator's flight.isOnwardJourney -> flight.is_onward_journey
    if (normalized.flight && typeof normalized.flight === 'object') {
      const flight = { ...normalized.flight };
      if (flight.is_onward_journey === undefined && flight.isOnwardJourney !== undefined) {
        flight.is_onward_journey = flight.isOnwardJourney;
      }
      if (flight.departure_airport === undefined && flight.departureAirport !== undefined) {
        flight.departure_airport = flight.departureAirport;
      }
      if (flight.arrival_airport === undefined && flight.arrivalAirport !== undefined) {
        flight.arrival_airport = flight.arrivalAirport;
      }
      if (flight.flight_number === undefined && flight.flightNumber !== undefined) {
        flight.flight_number = flight.flightNumber;
      }
      if (flight.departure_time === undefined && flight.departureTime !== undefined) {
        flight.departure_time = flight.departureTime;
      }
      normalized.flight = flight;
    }

    // Per-passenger: ticketId/firstName/lastName -> ticket_id/first_name/last_name
    if (Array.isArray(normalized.passengers)) {
      normalized.passengers = normalized.passengers.map(p => {
        const passenger = { ...p };
        if (passenger.ticket_id === undefined && passenger.ticketId !== undefined) {
          passenger.ticket_id = passenger.ticketId;
        }
        if (passenger.first_name === undefined && passenger.firstName !== undefined) {
          passenger.first_name = passenger.firstName;
        }
        if (passenger.last_name === undefined && passenger.lastName !== undefined) {
          passenger.last_name = passenger.lastName;
        }
        if (passenger.date_of_birth === undefined && passenger.dateOfBirth !== undefined) {
          passenger.date_of_birth = passenger.dateOfBirth;
        }
        return passenger;
      });
    }

    this.logger.debug({
      wasNormalized: normalized.booking_id !== data.booking_id || normalized !== data,
    }, 'sqs-consumer: normalizeFromOrchestrator applied');

    return normalized;
  }
  // END ADDED — Orchestrator camelCase → Automation snake_case bridge

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // DELETE MESSAGE FROM QUEUE
  // Must be called after successful processing
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async deleteMessage(queueUrl, receiptHandle, messageId) {
    if (!this.enabled) return;

    try {
      const command = new DeleteMessageCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: receiptHandle,
      });

      await this.sqs.send(command);

      this.logger.info({
        messageId,
        queue: queueUrl.split('/').pop(),
      }, '✓ sqs-consumer: message deleted from queue');
    } catch (err) {
      this.logger.error({
        err: err.message,
        messageId,
      }, '✗ sqs-consumer: failed to delete message');
      throw err;
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // EXTEND MESSAGE VISIBILITY TIMEOUT (heartbeat)
  // Keeps a message hidden from other consumers while it is still being
  // processed. Long boarding-pass runs (up to ~5 min) outlast the queue's
  // default visibility timeout, so the batch consumer calls this periodically
  // to prevent mid-processing re-delivery / double-processing.
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async changeMessageVisibility(queueUrl, receiptHandle, visibilityTimeoutSeconds) {
    if (!this.enabled) return;

    const command = new ChangeMessageVisibilityCommand({
      QueueUrl: queueUrl,
      ReceiptHandle: receiptHandle,
      VisibilityTimeout: visibilityTimeoutSeconds,
    });

    await this.sqs.send(command);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // SEND MESSAGE TO DEAD LETTER QUEUE
  // Called when message fails after max retries
  // WHY: Preserve message for manual review instead of losing it
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async sendToDLQ(queueUrl, message, messageId) {
    if (!this.enabled) return;

    try {
      // DLQ queue URL is the main queue URL + "-dlq" suffix
      // Example: https://sqs.ap-south-2.amazonaws.com/.../uniglobe-dev-high-priority
      //       → https://sqs.ap-south-2.amazonaws.com/.../uniglobe-dev-high-priority-dlq
      const dlqUrl = queueUrl.replace(/(-high-priority|-low-priority)$/, '$1-dlq');

      const { SendMessageCommand } = require('@aws-sdk/client-sqs');
      const command = new SendMessageCommand({
        QueueUrl: dlqUrl,
        MessageBody: message.Body,
        MessageAttributes: message.MessageAttributes,
        MessageDeduplicationId: messageId,
        MessageGroupId: 'dead-letter-queue',
      });

      await this.sqs.send(command);

      this.logger.info({
        messageId,
        sourceQueue: queueUrl.split('/').pop(),
        dlqQueue: dlqUrl.split('/').pop(),
      }, '✓ sqs-consumer: message sent to Dead Letter Queue (DLQ) for manual review');

      // After sending to DLQ, delete from main queue so it doesn't retry
      await this.deleteMessage(queueUrl, message.ReceiptHandle, messageId);

    } catch (err) {
      this.logger.error({
        err: err.message,
        messageId,
        dlqUrl: queueUrl.replace(/(-high-priority|-low-priority)$/, '$1-dlq'),
      }, '✗ sqs-consumer: failed to send message to DLQ (will stay in queue for manual handling)');
      throw err;
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // VALIDATE MESSAGE HAS REQUIRED FIELDS
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  validateMessage(data) {
    const required = ['booking_id', 'pnr', 'flight', 'passengers'];
    const missing = required.filter(field => !data[field]);

    if (missing.length > 0) {
      throw new Error(`Missing required fields: ${missing.join(', ')}`);
    }

    if (!Array.isArray(data.passengers) || data.passengers.length === 0) {
      throw new Error('Passengers array is empty or invalid');
    }

    // ┌─ FIX #3: VALIDATE PASSENGER FIELDS ──────────────────────────────
    // WHY: Bad passenger data (missing email, phone, etc.) causes automation to fail
    // WHAT: Each passenger MUST have: first_name, last_name, email, phone, ticket_id
    // RESULT: Early error detection before automation wastes time
    // ─────────────────────────────────────────────────────────────────────
    const validatePassenger = (p, index) => {
      const required = ['first_name', 'last_name', 'email', 'phone', 'ticket_id'];
      const missing = required.filter(f => p[f] === undefined || p[f] === null || (p[f] === '' && f !== 'ticket_id'));
      if (missing.length > 0) {
        throw new Error(`Passenger[${index}] missing fields: ${missing.join(', ')}`);
      }
    };

    data.passengers.forEach((p, idx) => validatePassenger(p, idx));

    return true;
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // TRANSFORM SQS MESSAGE TO AUTOMATION FORMAT
  // Converts Zoho format to what automation expects
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  transformToAutomationFormat(sqsMessage) {
    const { booking_id, pnr, flight, passengers, requestor, priority, zoho_ticket_id } = sqsMessage;

    // Get airline code (convert INDIGO to indigo)
    const airline = flight.airline.toLowerCase();

    // Get first passenger for check-in (typically the main passenger)
    const mainPassenger = passengers[0];
    const lastName = mainPassenger.last_name;
    const fullName = `${mainPassenger.first_name} ${mainPassenger.last_name}`;

    return {
      // Booking identifiers
      booking_id,
      pnr,
      priority,
      // Booking-level Zoho Desk ticket id — used only for Zoho tagging (not the DB FK).
      zoho_ticket_id,

      // Flight details
      airline,
      departure_airport: flight.departure_airport,
      arrival_airport: flight.arrival_airport,
      flight_number: flight.flight_number,
      departure_time: flight.departure_time,
      is_onward_journey: flight.is_onward_journey,

      // Requestor (who made the booking)
      requestor_name: requestor.name,
      requestor_email: requestor.email,
      requestor_phone: requestor.phone,

      // Main passenger for automation
      lastName,
      passenger: fullName,
      passenger_email: mainPassenger.email,
      passenger_phone: mainPassenger.phone,

      // All passengers (for multi-passenger scenarios)
      passengers: passengers.map(p => ({
        ticket_id: p.ticket_id,
        first_name: p.first_name,
        last_name: p.last_name,
        full_name: `${p.first_name} ${p.last_name}`,
        email: p.email,
        phone: p.phone,
        date_of_birth: p.date_of_birth,
      })),

      // Mobile & Email (use first passenger's details)
      mobile: mainPassenger.phone,
      email: mainPassenger.email,
    };
  }
}

module.exports = SQSConsumer;
