// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// S3 DOWNLOAD SCRIPT
// Download boarding pass PDFs from S3 using AWS credentials
// Usage: node download-from-s3.js <PNR> [airline] [date]
// Example: node download-from-s3.js W61NUI indigo 2026-05-15
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

require('dotenv').config();
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const fs = require('fs/promises');
const path = require('path');

// ┌─ GET COMMAND LINE ARGUMENTS ───────────────────────────────────────
const args = process.argv.slice(2);
const pnr = args[0] || 'W61NUI';
const airline = args[1] || 'indigo';
const passenger = args[2] || '';

console.log('\n' + '='.repeat(70));
console.log('🔐 S3 DOWNLOAD WITH AWS CREDENTIALS');
console.log('='.repeat(70));
console.log(`\n📋 Parameters:`);
console.log(`   PNR: ${pnr}`);
console.log(`   Airline: ${airline}`);
console.log(`   Passenger: ${passenger || '(all passengers)'}\n`);

// ┌─ INITIALIZE S3 CLIENT WITH AWS CREDENTIALS ────────────────────────
const s3Client = new S3Client({
  region: process.env.AWS_REGION || 'ap-south-2',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

console.log('🔑 AWS Credentials:');
console.log(`   Region: ${process.env.AWS_REGION || 'ap-south-2'}`);
console.log(`   Access Key: ${process.env.AWS_ACCESS_KEY_ID?.slice(0, 10)}...`);
console.log(`   Secret Key: ${process.env.AWS_SECRET_ACCESS_KEY ? '✓ Loaded' : '✗ Missing'}\n`);

// ┌─ BUILD S3 KEY PREFIX ──────────────────────────────────────────────
// Format: boarding-passes/AIRLINE/PNR/  (list all passengers under PNR)
// Or:     boarding-passes/AIRLINE/PNR/PASSENGER_NAME.pdf  (specific passenger)
const safeAirline = airline.replace(/[^a-zA-Z0-9-_]/g, '_');
const safePnr = pnr.replace(/[^a-zA-Z0-9-_]/g, '_');
const safePassenger = passenger ? passenger.replace(/[^a-zA-Z0-9-_]/g, '_') : '';
const s3Key = safePassenger
  ? `boarding-passes/${safeAirline}/${safePnr}/${safePassenger}.pdf`
  : `boarding-passes/${safeAirline}/${safePnr}/`;

console.log('📂 S3 Path:');
console.log(`   Bucket: ${process.env.AWS_S3_BUCKET || 'uniglobe-audit'}`);
console.log(`   Key: ${s3Key}\n`);

// ┌─ DOWNLOAD FROM S3 ─────────────────────────────────────────────────
async function downloadFromS3() {
  try {
    // Step 1: List objects in the S3 path to find the PDF
    console.log('🔍 Searching for PDF in S3...\n');

    const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
    const listCommand = new ListObjectsV2Command({
      Bucket: process.env.AWS_S3_BUCKET || 'uniglobe-audit',
      Prefix: s3Key,
    });

    const listResponse = await s3Client.send(listCommand);

    if (!listResponse.Contents || listResponse.Contents.length === 0) {
      console.log('❌ No files found in S3!');
      console.log(`   Searched in: s3://${process.env.AWS_S3_BUCKET || 'uniglobe-audit'}/${s3Key}\n`);
      process.exit(1);
    }

    // Find PDF files
    const pdfFiles = listResponse.Contents.filter(obj => obj.Key.endsWith('.pdf'));

    if (pdfFiles.length === 0) {
      console.log('❌ No PDF files found!');
      console.log(`   Available files: ${listResponse.Contents.map(c => c.Key).join(', ')}\n`);
      process.exit(1);
    }

    console.log(`✅ Found ${pdfFiles.length} PDF file(s):\n`);
    pdfFiles.forEach((file, index) => {
      console.log(`   ${index + 1}. ${path.basename(file.Key)} (${(file.Size / 1024).toFixed(2)} KB)`);
    });
    console.log();

    // Step 2: Download each PDF
    const downloadDir = path.join(__dirname, 'downloads');
    await fs.mkdir(downloadDir, { recursive: true });

    for (const pdfFile of pdfFiles) {
      console.log(`\n📥 Downloading: ${path.basename(pdfFile.Key)}`);

      // ┌─ GET OBJECT FROM S3 ──────────────────────────────────────
      const getCommand = new GetObjectCommand({
        Bucket: process.env.AWS_S3_BUCKET || 'uniglobe-audit',
        Key: pdfFile.Key,
      });

      const response = await s3Client.send(getCommand);

      // ┌─ CONVERT STREAM TO BUFFER ────────────────────────────────
      const chunks = [];
      for await (const chunk of response.Body) {
        chunks.push(chunk);
      }
      const pdfBuffer = Buffer.concat(chunks);

      // ┌─ SAVE TO LOCAL FILE ──────────────────────────────────────
      const fileName = path.basename(pdfFile.Key);
      const localPath = path.join(downloadDir, fileName);

      await fs.writeFile(localPath, pdfBuffer);

      console.log(`   ✅ Saved to: ${localPath}`);
      console.log(`   📊 Size: ${(pdfBuffer.length / 1024).toFixed(2)} KB`);
      console.log(`   🕐 Last Modified: ${pdfFile.LastModified}`);
    }

    console.log('\n' + '='.repeat(70));
    console.log('✅ DOWNLOAD COMPLETE!');
    console.log('='.repeat(70));
    console.log(`\n📁 Downloads saved to: ${downloadDir}\n`);

  } catch (error) {
    console.error('\n❌ ERROR:', error.message);
    console.error('\nTroubleshooting:');
    console.error('1. Check .env file for AWS credentials');
    console.error('2. Verify AWS_S3_BUCKET is correct');
    console.error('3. Verify PNR, airline, and date parameters');
    console.error('4. Check IAM permissions (need s3:GetObject)\n');
    process.exit(1);
  }
}

// Run download
downloadFromS3();
