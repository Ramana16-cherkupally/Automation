#!/bin/sh
# Provision the AWS resources every Uniglobe service expects.
# ministack invokes scripts in /docker-entrypoint-initaws.d/ready.d on
# startup. `awslocal` wraps the AWS CLI with --endpoint-url=http://localhost:4566
# and dummy creds, so this file is safe to commit.
#
# When creating a queue fails (e.g. service not yet ready), retry with backoff.
# On subsequent starts queues already exist, so `create-queue` returns non-zero
# and we silently skip.

set -u

retry_create() {
  _cmd="$1"
  _label="$2"
  _i=1
  while [ "$_i" -le 5 ]; do
    if eval "$_cmd" >/dev/null 2>&1; then
      echo "[init]   $_label — created"
      return 0
    fi
    echo "[init]   $_label — attempt $_i failed, retrying in 2s..."
    sleep 2
    _i=$((_i + 1))
  done
  echo "[init]   $_label — FAILED after 5 attempts" >&2
  return 1
}

echo "[init] creating S3 bucket uniglobe-audit"
awslocal s3 mb s3://uniglobe-audit 2>/dev/null || true

echo "[init] creating S3 bucket boarding-passes (ap-south-2)"
awslocal s3 mb s3://boarding-passes --region ap-south-2 2>/dev/null || true

echo "[init] creating SQS queues and DLQs"

retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-inbox-queue-dlq" \
  "uniglobe-dev-inbox-queue-dlq"
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-ticket-event-queue-dlq" \
  "uniglobe-dev-ticket-event-queue-dlq"

retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-inbox-queue --attributes '{\"VisibilityTimeout\":\"60\",\"ReceiveMessageWaitTimeSeconds\":\"20\",\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"arn:aws:sqs:ap-south-2:000000000000:uniglobe-dev-inbox-queue-dlq\\\",\\\"maxReceiveCount\\\":5}\"}'" \
  "uniglobe-dev-inbox-queue (DLQ)"
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-ticket-event-queue --attributes '{\"VisibilityTimeout\":\"60\",\"ReceiveMessageWaitTimeSeconds\":\"20\",\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"arn:aws:sqs:ap-south-2:000000000000:uniglobe-dev-ticket-event-queue-dlq\\\",\\\"maxReceiveCount\\\":5}\"}'" \
  "uniglobe-dev-ticket-event-queue (DLQ)"

echo "[init] SQS done (inbox + ticket-event)"

echo "[init] creating checkin automation SQS queues and DLQs"

# ── DLQs first (must exist before redrive policies reference them) ────
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-checkin-high-priority-dlq" \
  "uniglobe-dev-checkin-high-priority-dlq"
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-checkin-low-priority-dlq" \
  "uniglobe-dev-checkin-low-priority-dlq"

# ── Priority queues with redrive → DLQ after 3 failures ──────────────
# VisibilityTimeout=420  (7 min — exceeds 5-min automation timeout + buffer)
# ReceiveMessageWaitTimeSeconds=20  (long polling)
# maxReceiveCount=3  (3 retries before moving to DLQ → hand to agent)
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-checkin-high-priority --attributes '{\"VisibilityTimeout\":\"420\",\"ReceiveMessageWaitTimeSeconds\":\"20\",\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"arn:aws:sqs:ap-south-2:000000000000:uniglobe-dev-checkin-high-priority-dlq\\\",\\\"maxReceiveCount\\\":3}\"}'" \
  "uniglobe-dev-checkin-high-priority (redrive→DLQ, maxRetries=3)"
retry_create \
  "awslocal sqs create-queue --queue-name uniglobe-dev-checkin-low-priority --attributes '{\"VisibilityTimeout\":\"420\",\"ReceiveMessageWaitTimeSeconds\":\"20\",\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"arn:aws:sqs:ap-south-2:000000000000:uniglobe-dev-checkin-low-priority-dlq\\\",\\\"maxReceiveCount\\\":3}\"}'" \
  "uniglobe-dev-checkin-low-priority (redrive→DLQ, maxRetries=3)"

echo "[init] checkin SQS done"

echo "[init] creating DynamoDB table uniglobe_conversations"
retry_create \
  "awslocal dynamodb create-table --table-name uniglobe_conversations --attribute-definitions AttributeName=ticket_id,AttributeType=S AttributeName=turn_ts,AttributeType=S --key-schema AttributeName=ticket_id,KeyType=HASH AttributeName=turn_ts,KeyType=RANGE --billing-mode PAY_PER_REQUEST" \
  "uniglobe_conversations"

echo "[init] enabling TTL on uniglobe_conversations.ttl"
awslocal dynamodb update-time-to-live \
  --table-name uniglobe_conversations \
  --time-to-live-specification "Enabled=true, AttributeName=ttl" \
  >/dev/null 2>&1 || echo "[init]   TTL — skipped (already set or table missing)"

echo "[init] verifying SES identities in ap-south-2"
# Region MUST match the EmailService send region (AWS_REGION=ap-south-2). LocalStack stores
# SES identities per-region, so verifying in the default region would leave sends from
# ap-south-2 failing with "email address not verified".
awslocal ses verify-email-identity --region ap-south-2 --email-address sharath.chandra@phoebusai.com >/dev/null 2>&1 || echo "[init]   SES sharath.chandra — already verified"
awslocal ses verify-email-identity --region ap-south-2 --email-address support-dev.uniglobe@phoebusai.com >/dev/null 2>&1 || echo "[init]   SES support-dev.uniglobe — already verified"
# Verify the triage recipient (SES_TRIAGE_RECIPIENTS) too — in SES sandbox/LocalStack the
# TO address must also be a verified identity, or success emails fail with "not verified".
awslocal ses verify-email-identity --region ap-south-2 --email-address ssitaiagent@gmail.com >/dev/null 2>&1 || echo "[init]   SES ssitaiagent — already verified"

echo "[init] done"
