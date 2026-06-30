// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CHECK SQS QUEUE UTILITY
// Checks if there are messages in SQS queues (without deleting)
// Usage: node src/utils/check-sqs-queue.js
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const { SQS, GetQueueAttributesCommand, ReceiveMessageCommand } = require('@aws-sdk/client-sqs');

const sqs = new SQS({
  region: process.env.AWS_REGION || 'ap-south-2',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

async function checkQueue(queueName, queueUrl) {
  console.log(`\n${'─'.repeat(70)}`);
  console.log(`📬 Checking: ${queueName}`);
  console.log(`   URL: ${queueUrl}`);
  console.log('─'.repeat(70));

  try {
    // 1. Get queue attributes (message count)
    const attributesCommand = new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    });

    const attributesResponse = await sqs.send(attributesCommand);
    const attributes = attributesResponse.Attributes || {};
    const approximateCount = parseInt(attributes.ApproximateNumberOfMessages || 0);
    const inFlightCount = parseInt(attributes.ApproximateNumberOfMessagesNotVisible || 0);

    console.log(`\n📊 Queue Statistics:`);
    console.log(`   ✓ Available messages: ${approximateCount}`);
    console.log(`   ⏳ In-flight messages: ${inFlightCount}`);
    console.log(`   📈 Total messages: ${approximateCount + inFlightCount}`);

    // 2. If there are messages, peek at them
    if (approximateCount > 0) {
      console.log(`\n📖 Peeking at messages (first 5):`);

      const receiveCommand = new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: Math.min(5, approximateCount),
        WaitTimeSeconds: 0,
        MessageAttributeNames: ['All'],
      });

      const receiveResponse = await sqs.send(receiveCommand);
      const messages = receiveResponse.Messages || [];

      messages.forEach((msg, index) => {
        console.log(`\n   [Message ${index + 1}/${messages.length}]`);
        console.log(`   MessageId: ${msg.MessageId}`);

        try {
          const body = JSON.parse(msg.Body);
          console.log(`   PNR: ${body.pnr || 'N/A'}`);
          console.log(`   Airline: ${body.flight?.airline || 'N/A'}`);
          console.log(`   Passengers: ${body.passengers?.length || 0}`);
          if (body.passengers?.length > 0) {
            console.log(`   First Passenger: ${body.passengers[0].first_name} ${body.passengers[0].last_name}`);
          }
          console.log(`   Priority: ${body.priority || 'N/A'}`);
          console.log(`   Received: ${msg.Attributes?.ApproximateReceiveCount || 0} time(s)`);
        } catch (err) {
          console.log(`   Body: ${msg.Body?.substring(0, 100)}...`);
        }
      });

      console.log(`\n   Note: Messages are NOT deleted (peeking only)`);
    } else {
      console.log(`\n   ❌ No messages available`);
    }

  } catch (err) {
    console.error(`\n   ❌ Error checking queue: ${err.message}`);
  }
}

async function main() {
  console.log('\n' + '='.repeat(70));
  console.log('🔍 SQS QUEUE CHECKER');
  console.log('='.repeat(70));

  const highPriorityUrl = process.env.SQS_HIGH_PRIORITY_QUEUE_URL;
  const lowPriorityUrl = process.env.SQS_LOW_PRIORITY_QUEUE_URL;

  if (!highPriorityUrl || !lowPriorityUrl) {
    console.error('\n❌ SQS_HIGH_PRIORITY_QUEUE_URL or SQS_LOW_PRIORITY_QUEUE_URL not configured');
    process.exit(1);
  }

  // Check both queues
  await checkQueue('HIGH PRIORITY', highPriorityUrl);
  await checkQueue('LOW PRIORITY', lowPriorityUrl);

  console.log(`\n${'='.repeat(70)}\n`);
  process.exit(0);
}

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
