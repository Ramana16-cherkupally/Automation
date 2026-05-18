# S3 Logging Architecture Overview

## Complete Logging Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│  runBooking (orchestrator.js)                                       │
│  → Creates logger: createRunLogger(runId)                           │
│  → Logs workflow steps (openSite, findBooking, checkIn, download)   │
└──────────────────────────┬──────────────────────────────────────────┘
                           │
                           ├─ run.log (airline automation)
                           ├─ run.json (airline data)
                           │
         ┌─────────────────┴────────────────────┐
         │                                      │
         v                                      v
┌──────────────────────────┐         ┌─────────────────────────┐
│  downloadBoardingPass()  │         │  Other Stage Logs       │
│  (indigo/index.js)       │         │  openSite, findBooking  │
│                          │         │  checkIn                │
│  1. Download PDF locally │         └─────────────────────────┘
│  2. Create S3Uploader()  │
│  3. Call uploadToS3()    │
└──────────────┬───────────┘
               │
               ├─ AWS Credentials Check
               │  ├─ YES: Initialize S3Uploader with runId
               │  └─ NO: Skip S3 upload
               │
               v
    ┌─────────────────────────┐
    │  S3Uploader Service     │
    │  (s3-uploader.js)       │
    │                         │
    │  new S3Uploader(        │
    │    logger,              │
    │    runId  ← NEW!        │
    │  )                      │
    └──────────┬──────────────┘
               │
               v
    ┌─────────────────────────────────────────┐
    │  S3Logger System                        │
    │  (utils/s3-logger.js)                   │
    │                                         │
    │  Two Logger Instances:                  │
    │  1. globalS3Logger                      │
    │  2. createS3RunLogger(runId)            │
    └──────────┬──────────────────────────────┘
               │
        ┌──────┴──────┐
        │             │
        v             v
    ┌────────────────────────────────┐    ┌──────────────────────┐
    │  Global S3 Upload Log          │    │  Per-Run S3 Log      │
    │  logs/s3-uploads/              │    │  logs/RUN_ID/        │
    │                                │    │                      │
    │  ✓ s3-uploads.log              │    │  ✓ s3-upload.log     │
    │  ✓ s3-uploads.json             │    │  ✓ s3-upload.json    │
    │                                │    │                      │
    │  TRACKS:                       │    │  TRACKS:             │
    │  - All uploads (ever)          │    │  - This booking only │
    │  - Historical data             │    │  - Specific to runId │
    │  - S3 operations summary       │    │  - Detailed S3 steps │
    └────────────────────────────────┘    └──────────────────────┘
               │                                      │
        ┌──────┴──────────────────────────────────────┘
        │
        │  Both logs receive SAME events:
        │  - uploadBoardingPass() called
        │  - File read from disk
        │  - S3 upload progress
        │  - Success/Failure status
        │
        v
    AWS S3 (Cloud Storage)
    s3://boarding-passes/indigo/RUN_ID/date/filename.pdf
```

---

## Data Flow: Single Booking

```
1. runBooking() starts
   └─ createRunLogger(runId)
      └─ Creates:
         ├─ logs/RUN_ID/run.log
         ├─ logs/RUN_ID/run.json
         └─ Passed to airline instance

2. Airline automation proceeds
   ├─ openSite() → logs to run.log
   ├─ findBooking() → logs to run.log
   ├─ checkIn() → logs to run.log
   └─ downloadBoardingPass()
      └─ Saves PDF to: data/boarding-passes/FILE.pdf

3. S3 Upload starts
   ├─ Check AWS credentials
   ├─ new S3Uploader(logger, runId)
   │  └─ createS3RunLogger(runId)
   │     └─ Creates:
   │        ├─ logs/RUN_ID/s3-upload.log       ← NEW!
   │        └─ logs/RUN_ID/s3-upload.json      ← NEW!
   │
   └─ uploader.uploadBoardingPass()
      ├─ Reads PDF from disk
      ├─ Logs to s3-upload.log: "uploading..."
      ├─ Uploads to AWS S3
      ├─ Logs to s3-upload.log: "✓ success"
      ├─ ALSO logs to s3-uploads.log (global)
      └─ Returns S3 URLs

4. Orchestrator receives response
   ├─ Handles both local + S3 paths
   └─ notifySuccess() displays both paths
```

---

## Logger Hierarchy

```
Pino Logger (pino)
│
├─ Global Logger (console output)
│  └─ utils/logger.js → createRunLogger(runId)
│     └─ Per-run airline automation logger
│        ├─ Console
│        ├─ logs/RUN_ID/run.log (human-readable)
│        └─ logs/RUN_ID/run.json (raw data)
│
└─ S3 Logger System (NEW!)
   └─ utils/s3-logger.js
      ├─ globalS3Logger
      │  ├─ Console
      │  ├─ logs/s3-uploads/s3-uploads.log (all uploads)
      │  └─ logs/s3-uploads/s3-uploads.json (all uploads)
      │
      └─ createS3RunLogger(runId)
         ├─ Console
         ├─ logs/RUN_ID/s3-upload.log (this booking)
         └─ logs/RUN_ID/s3-upload.json (this booking)
```

---

## File Structure After One Booking

```
Automation/
├── data/
│   └── boarding-passes/
│       └── R51ZFY_Rathod_MR_Gajawada_Sridhar.pdf
│
├── logs/
│   ├── s3-uploads/
│   │   ├── s3-uploads.log       ← Global: ALL uploads (human-readable)
│   │   └── s3-uploads.json      ← Global: ALL uploads (raw JSON)
│   │
│   └── 2026-05-14_14-35-22_indigo_R51ZFY/
│       ├── run.log              ← Airline: openSite, findBooking, checkIn, download
│       ├── run.json             ← Airline: raw JSON
│       ├── s3-upload.log        ← S3 ONLY: upload steps (human-readable) ✓ NEW
│       └── s3-upload.json       ← S3 ONLY: upload data (raw JSON) ✓ NEW
│
└── src/
    ├── airlines/
    │   └── indigo/
    │       └── index.js         (calls S3Uploader with runId)
    │
    ├── services/
    │   └── s3-uploader.js       ✓ NEW (uses S3 logger)
    │
    └── utils/
        ├── logger.js            (original airline logger)
        └── s3-logger.js         ✓ NEW (dedicated S3 logger)
```

---

## Advantages of Separated S3 Logging

| Feature | Benefit |
|---------|---------|
| **Separate Files** | Easy to filter S3 issues from airline automation issues |
| **Two Levels** | Global view (all uploads) + per-booking view (specific upload) |
| **JSON Output** | Can query/analyze S3 operations programmatically |
| **Console Output** | Real-time S3 upload status visible during execution |
| **No Index.js Clutter** | S3 logging logic stays in s3-logger.js, not indigo/index.js |
| **Historical Tracking** | Global log maintains complete S3 history |
| **Per-Booking Context** | Each booking has isolated S3 upload log |

---

## Example Log Entries

### Global S3 Log (`logs/s3-uploads/s3-uploads.log`)

```
[2026-05-14 14:35:22] [INFO] s3-uploader: initialized
  ┌─ region: ap-south-1
  ├─ bucket: boarding-passes
  └─ enabled: true

[2026-05-14 14:35:45] [INFO] s3-uploader: uploading boarding pass to S3
  ┌─ s3Key: boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod_MR_Gajawada_Sridhar.pdf
  ├─ fileSize: 245632
  ├─ airline: indigo
  ├─ pnr: R51ZFY
  └─ passenger: MR Gajawada Sridhar

[2026-05-14 14:35:47] [INFO] ✓ s3-uploader: boarding pass uploaded successfully
  ┌─ s3Url: s3://boarding-passes/boarding-passes/indigo/R51ZFY/2026-05-14/...
  ├─ httpsUrl: https://boarding-passes.s3.ap-south-1.amazonaws.com/...
  └─ etag: "a1b2c3d4e5f6g7h8i9j0"
```

### Per-Run S3 Log (`logs/RUN_ID/s3-upload.log`)

Same format, but runs exist for each booking run.

### Global S3 JSON (`logs/s3-uploads/s3-uploads.json`)

```json
{"level":30,"time":"2026-05-14T14:35:22.000Z","msg":"s3-uploader: initialized","region":"ap-south-1","bucket":"boarding-passes","enabled":true}
{"level":30,"time":"2026-05-14T14:35:45.000Z","msg":"s3-uploader: uploading boarding pass to S3","s3Key":"boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod.pdf","fileSize":245632,"airline":"indigo","pnr":"R51ZFY","passenger":"MR Gajawada Sridhar"}
{"level":30,"time":"2026-05-14T14:35:47.000Z","msg":"✓ s3-uploader: boarding pass uploaded successfully","s3Url":"s3://boarding-passes/boarding-passes/indigo/R51ZFY/2026-05-14/R51ZFY_Rathod.pdf","httpsUrl":"https://boarding-passes.s3.ap-south-1.amazonaws.com/...","etag":"a1b2c3d4e5f6g7h8i9j0"}
```

---

## Implementation Files

| File | Purpose | Status |
|------|---------|--------|
| `src/utils/s3-logger.js` | S3 logger factory (global + per-run) | ✅ NEW |
| `src/services/s3-uploader.js` | S3 upload service with dedicated logger | ✅ UPDATED |
| `src/airlines/indigo/index.js` | Pass runId to S3Uploader | ✅ UPDATED |
| `src/orchestrator.js` | Handle S3 results | ✅ UPDATED |
| `src/services/notifier.js` | Display S3 URLs | ✅ UPDATED |

---

## Key Changes in Implementation

### Before (No Separate S3 Log)

```javascript
// indigo/index.js
const S3Uploader = require('../services/s3-uploader');
const uploader = new S3Uploader(this.logger);  ← Uses airline logger
await uploader.uploadBoardingPass({ filePath, ... });
```

### After (With Separate S3 Log)

```javascript
// indigo/index.js
const S3Uploader = require('../services/s3-uploader');
const uploader = new S3Uploader(this.logger, this._currentRunId);  ← Pass runId!
await uploader.uploadBoardingPass({ filePath, ... });

// s3-uploader.js
constructor(logger, runId) {
  this.logger = runId ? createS3RunLogger(runId) : globalS3Logger;  ← Separate logger!
}
```

---

## Summary

✅ **S3 operations are now logged separately from airline automation**

- **Global Log:** `logs/s3-uploads/s3-uploads.log` (all uploads ever)
- **Per-Run Log:** `logs/RUN_ID/s3-upload.log` (this booking's upload)
- **No Index.js Clutter:** S3 logging stays in `s3-logger.js`
- **Complete Separation:** Easy to debug S3 issues independently
- **Both Formats:** Human-readable logs + raw JSON for analysis

**This keeps your code clean and logs organized!** 🎉
