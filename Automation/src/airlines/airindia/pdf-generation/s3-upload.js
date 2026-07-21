// ─── S3 UPLOAD ─────────────────────────────────────────────────────────────
// Uploads the boarding-pass PDF to S3 via the SHARED services/s3-uploader
// (not IndiGo). Returns the orchestrator's expected object contract so the
// downstream DB update / Zoho tag / customer email all work:
//   { localPath, s3Url, s3Key, bucket, presignedUrl, consoleUrl, _raw }
// If AWS creds are absent or upload fails, returns the local path string
// (still a valid result — the orchestrator handles the string form).

async function uploadBoardingPassToS3(filePath) {
  // BEGIN CHANGED — added clear, step-labeled logging (matching IndiGo's
  // style in steps/step-4-download.js _uploadBoardingPassToS3) so reading
  // the logs top-to-bottom explains exactly what happened at each stage,
  // without needing to read this file's code.
  this.logger.info({ filePath }, '[S3 UPLOAD] starting — preparing to back up boarding pass to S3');

  if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
    this.logger.info('[S3 UPLOAD] skipped — no AWS credentials configured (AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY missing) — boarding pass stays local only');
    return filePath;
  }

  try {
    const S3Uploader = require('../../../services/s3-uploader');
    const uploader = new S3Uploader(this.logger, this._currentRunId);

    // Passenger-name fallback chain — matches IndiGo's priority order
    // (steps/step-4-download.js _uploadBoardingPassToS3): try the most
    // authoritative source first, fall back progressively, 'unknown' last.
    let passengerName = 'unknown';
    let passengerNameSource = 'none (defaulted to unknown)';
    if (this._knownPassengerName) {
      passengerName = this._knownPassengerName;
      passengerNameSource = 'knownPassengerName (authoritative, from orchestrator)';
    } else if (this._currentPassengerName) {
      passengerName = this._currentPassengerName;
      passengerNameSource = 'currentPassengerName (extracted from boarding-pass page)';
    } else if (this._singlePassengerName) {
      passengerName = this._singlePassengerName;
      passengerNameSource = 'singlePassengerName (single-passenger booking)';
    } else if (this._selectedPassenger) {
      passengerName = this._selectedPassenger;
      passengerNameSource = 'selectedPassenger (explicitly selected)';
    } else if (this._currentPassengerDetails && this._currentPassengerDetails.fullDetails) {
      passengerName = this._currentPassengerDetails.fullDetails;
      passengerNameSource = 'currentPassengerDetails.fullDetails (cached fallback)';
    }
    this.logger.info({ passengerName, source: passengerNameSource }, '[S3 UPLOAD] resolved passenger name for S3 key');

    const bucket = process.env.AWS_S3_BUCKET || 'boarding-passes';
    const airline = (this.config && this.config.name) || 'airindia';
    const pnr = this._lastPnr || 'unknown';
    this.logger.info({ bucket, airline, pnr, passenger: passengerName, filePath },
      '[S3 UPLOAD] uploading — sending PDF to S3');

    const s3Result = await uploader.uploadBoardingPass({
      filePath,
      airline,
      pnr,
      passenger: passengerName,
    });

    if (s3Result && s3Result.success) {
      this.logger.info({ s3Url: s3Result.httpsUrl, s3Key: s3Result.s3Key, bucket: s3Result.bucket },
        '[S3 UPLOAD] success — boarding pass backed up to S3');
      return {
        localPath: filePath,
        s3Url: s3Result.presignedUrl || s3Result.httpsUrl,
        s3Key: s3Result.s3Key,
        bucket: s3Result.bucket,
        consoleUrl: s3Result.consoleUrl,
        presignedUrl: s3Result.presignedUrl,
        _raw: filePath,
      };
    }
    this.logger.warn('[S3 UPLOAD] failed — uploader returned no success, falling back to local file only');
  } catch (e) {
    this.logger.warn({ err: e.message, filePath }, '[S3 UPLOAD] failed — error during upload (non-fatal), falling back to local file only');
  }
  return filePath;
  // END CHANGED
}

module.exports = uploadBoardingPassToS3;
