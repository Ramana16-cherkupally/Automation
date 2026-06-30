require('dotenv').config();
const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3');

async function listS3Bucket() {
  const s3Client = new S3Client({
    region: process.env.AWS_REGION || 'ap-south-2',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  });

  const bucket = process.env.AWS_S3_BUCKET || 'uniglobe-audit';
  const prefix = 'boarding-passes/';

  console.log(`\n${'='.repeat(80)}`);
  console.log(`📦 S3 BUCKET: ${bucket}`);
  console.log(`📁 PREFIX: ${prefix}`);
  console.log(`${'='.repeat(80)}\n`);

  try {
    const command = new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
    });

    const response = await s3Client.send(command);

    if (!response.Contents || response.Contents.length === 0) {
      console.log('❌ No files found in S3 bucket');
      return;
    }

    console.log(`✅ Found ${response.Contents.length} files:\n`);

    // Group by airline
    const filesByAirline = {};

    response.Contents.forEach((obj) => {
      const key = obj.Key;
      const size = obj.Size;
      const lastModified = obj.LastModified;

      // Parse the key: boarding-passes/AIRLINE/PNR/FILENAME.pdf
      const parts = key.split('/');
      if (parts.length >= 4) {
        const airline = parts[1];
        const pnr = parts[2];
        const filename = parts[3];

        if (!filesByAirline[airline]) {
          filesByAirline[airline] = [];
        }

        filesByAirline[airline].push({
          pnr,
          filename,
          size: formatBytes(size),
          key,
          lastModified: lastModified.toISOString(),
        });
      }
    });

    // Display organized structure
    Object.keys(filesByAirline)
      .sort()
      .forEach((airline) => {
        console.log(`\n📍 AIRLINE: ${airline}`);
        console.log(`${'─'.repeat(80)}`);

        filesByAirline[airline].forEach((file) => {
          console.log(`  PNR: ${file.pnr}`);
          console.log(`    📄 File: ${file.filename}`);
          console.log(`    💾 Size: ${file.size}`);
          console.log(`    📅 Modified: ${file.lastModified}`);
          console.log(`    🔗 S3 Key: s3://${bucket}/${file.key}`);
          console.log(`\n`);
        });
      });

    console.log(`${'='.repeat(80)}`);
    console.log(`✅ Total Files: ${response.Contents.length}`);
    console.log(`${'='.repeat(80)}\n`);
  } catch (err) {
    console.error('❌ Error listing S3 bucket:', err.message);
    process.exit(1);
  }
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}

listS3Bucket().catch(console.error);
