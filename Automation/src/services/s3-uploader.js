// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// S3 UPLOADER SERVICE
// Handles AWS S3 operations: upload boarding passes with AWS credentials
// Downloads require AWS credentials (use download-from-s3.js or SDK)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const fs = require('fs/promises');
const path = require('path');
const { globalS3Logger, createS3RunLogger } = require('../utils/s3-logger');

class S3Uploader {
  constructor(logger, runId) {
    // Use dedicated S3 logger instead of generic logger
    // If runId provided, create run-specific S3 logger; otherwise use global
    this.logger = runId ? createS3RunLogger(runId) : globalS3Logger;
    this.runId = runId;
    this.genericLogger = logger; // Keep reference to generic logger for non-S3 logging

    // Validate AWS credentials
    if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
      this.logger.warn('AWS credentials not configured — S3 upload will be skipped');
      this.enabled = false;
      return;
    }

    this.enabled = true;
    // S3 region is decoupled from AWS_REGION so the bucket region can differ from the
    // SQS region if needed. AWS_S3_REGION takes precedence; otherwise falls back to
    // AWS_REGION (ap-south-2). NOTE: a PutObject fails with "The <region> location
    // constraint is incompatible for the region specific endpoint this request was sent to"
    // when this region does not match the bucket's actual location.
    this.region = process.env.AWS_S3_REGION || process.env.AWS_REGION || 'ap-south-2';
    this.bucket = process.env.AWS_S3_BUCKET || 'boarding-passes';

    // Local dev uses the ministack S3 (same endpoint as SQS, http://localhost:4566) —
    // boarding passes must NOT be uploaded to real AWS S3 from dev machines.
    // S3_ENDPOINT_URL takes precedence; falls back to SQS_ENDPOINT_URL so a standard
    // ministack .env "just works". Leave both unset in production to use real AWS.
    this.endpoint = process.env.S3_ENDPOINT_URL || process.env.SQS_ENDPOINT_URL || null;

    this.s3Client = new S3Client({
      region: this.region,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
      ...(this.endpoint ? {
        endpoint: this.endpoint,
        // Path-style addressing (http://localhost:4566/<bucket>) is required for
        // ministack/LocalStack — virtual-host style (<bucket>.s3...) does not resolve there.
        forcePathStyle: true,
      } : {}),
    });

    this.logger.info({
      region: this.region,
      bucket: this.bucket,
      endpoint: this.endpoint || 'aws-default',
      enabled: this.enabled,
    }, 's3-uploader: initialized');
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // UPLOAD BOARDING PASS TO S3
  // Steps: Validate → Read file → Upload → Return S3 key
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  async uploadBoardingPass({ filePath, airline, pnr, passenger }) {
    // ┌─ CHECK IF S3 IS ENABLED ─────────────────────────────────────
    if (!this.enabled) {
      this.logger.warn('S3 uploader is disabled (no AWS credentials)');
      return null;
    }

    // ┌─ VALIDATE INPUT ─────────────────────────────────────────────
    if (!filePath) {
      throw new Error('s3-uploader: filePath is required');
    }

    try {
      // ┌─ STEP 1: READ FILE FROM DISK ──────────────────────────────
      const fileBuffer = await fs.readFile(filePath);
      const fileName = path.basename(filePath);

      // ┌─ STEP 2: CREATE S3 KEY ──────────────────────────────────────
      // Format: boarding-passes/AIRLINE/PNR/PASSENGER_NAME.pdf
      // One file per PNR + passenger — always overrides the previous upload
      // Extract ONLY the passenger name (first part before "|")
      const safeAirline = (airline || 'unknown').replace(/[^a-zA-Z0-9-_]/g, '_');
      const safePnr = (pnr || 'unknown').replace(/[^a-zA-Z0-9-_]/g, '_');

      // Clean passenger name: extract first part before "|" and remove extra spaces
      let cleanPassenger = (passenger || 'unknown').trim();
      if (cleanPassenger.includes('|')) {
        cleanPassenger = cleanPassenger.split('|')[0].trim(); // Get first part only
      }
      const safePassenger = cleanPassenger.replace(/[^a-zA-Z0-9-_\s]/g, '_').trim();

      const s3Key = `boarding-passes/${safeAirline}/${safePnr}/${safePassenger}.pdf`;

      this.logger.info({
        bucket: this.bucket,
        s3Key,
        fileSize: fileBuffer.length,
        airline,
        pnr,
        passenger,
      }, 's3-uploader: uploading boarding pass to S3');

      // ┌─ STEP 3: UPLOAD FILE TO S3 ────────────────────────────────
      const command = new PutObjectCommand({
        Bucket: this.bucket,
        Key: s3Key,
        Body: fileBuffer,
        ContentType: 'application/pdf',
        Metadata: {
          airline: airline || 'unknown',
          pnr: pnr || 'unknown',
          passenger: passenger || 'unknown',
          uploadTime: new Date().toISOString(),
        },
      });

      const response = await this.s3Client.send(command);

      // ┌─ STEP 4: CONSTRUCT S3 KEY INFO ───────────────────────────────
      const s3Url = `s3://${this.bucket}/${s3Key}`;
      const consoleUrl = `https://s3.console.aws.amazon.com/s3/object/${this.bucket}?prefix=${encodeURIComponent(s3Key)}`;

      // ┌─ CONSTRUCT S3 URLS ───────────────────────────────────────────
      // When a custom endpoint is set (ministack/LocalStack) build a path-style URL
      // against that endpoint; otherwise use the real AWS virtual-host URL.
      const httpsUrl = this.endpoint
        ? `${this.endpoint.replace(/\/$/, '')}/${this.bucket}/${s3Key}`
        : `https://${this.bucket}.s3.${this.region}.amazonaws.com/${s3Key}`;

      this.logger.info({
        s3Url,
        httpsUrl,
        s3Key,
        consoleUrl,
        etag: response.ETag,
      }, '✓ s3-uploader: boarding pass uploaded successfully');

      return {
        success: true,
        s3Url,
        httpsUrl,
        s3Key,
        bucket: this.bucket,
        region: this.region,
        consoleUrl,
        presignedUrl: null,  // TODO: Generate presigned URL if 7-day access needed
      };
    } catch (err) {
      this.logger.error({
        err: err.message,
        filePath,
        airline,
        pnr,
      }, '✗ s3-uploader: upload failed');
      throw err;
    }
  }

  async deleteLocalFile(filePath) {
    try {
      await fs.unlink(filePath);
      this.logger.info({ filePath }, 's3-uploader: local file deleted after successful S3 upload');
      return true;
    } catch (err) {
      this.logger.warn({ err: err.message, filePath }, 's3-uploader: failed to delete local file (non-fatal)');
      return false;
    }
  }
}

module.exports = S3Uploader;
