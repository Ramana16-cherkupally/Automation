// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SQS CONSUMER SERVICE
// Retrieves booking messages from SQS queues and processes them
// Handles: message polling, parsing, deletion, error handling
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { SQS, ReceiveMessageCommand, DeleteMessageCommand } = require('@aws-sdk/client-sqs');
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
      });

      this.logger.info({
        queueUrl: queueUrl.split('/').pop(),
        maxMessages,
      }, 'sqs-consumer: receiving messages');

      const response = await this.sqs.send(command);
      const messages = response.Messages || [];

      // ┌─ LOG RESPONSE DETAILS ────────────────────────────────────
      this.logger.info({
        queue: queueUrl.split('/').pop(),
        messagesReceived: messages.length,
        responseMetadata: {
          httpStatusCode: response.$metadata?.httpStatusCode,
          requestId: response.$metadata?.requestId,
        },
      }, 'sqs-consumer: SQS response received');

      if (messages.length > 0) {
        this.logger.info({
          count: messages.length,
          queue: queueUrl.split('/').pop(),
        }, `✓ sqs-consumer: received ${messages.length} message(s)`);

        // ┌─ LOG EACH MESSAGE DETAILS ────────────────────────────
        messages.forEach((msg, idx) => {
          this.logger.info({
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

      this.logger.info({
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

    return true;
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // TRANSFORM SQS MESSAGE TO AUTOMATION FORMAT
  // Converts Zoho format to what automation expects
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  transformToAutomationFormat(sqsMessage) {
    const { booking_id, pnr, flight, passengers, requestor, priority } = sqsMessage;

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
