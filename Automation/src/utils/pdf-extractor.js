// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PDF EXTRACTOR UTILITY
// Extracts gate number and boarding time from boarding pass PDF
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const fs = require('fs');
const pdf = require('pdf-parse');
const logger = require('./logger');

// ┌─ EXTRACT GATE FROM PDF TEXT ──────────────────────────────────────
function extractGate(text) {
  try {
    // Common patterns for gate numbers
    const patterns = [
      /Gate\s*:?\s*([A-Z0-9]+)/i,
      /Gate\s*([A-Z0-9]+)/i,
      /\bGate\s+([A-Z0-9]{1,3})\b/i,
      /Gate\s+No\.?\s*([A-Z0-9]+)/i,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) {
        const gate = match[1].trim();
        if (gate && gate.length <= 5) {
          return gate;
        }
      }
    }

    return null;
  } catch (err) {
    logger.warn({ err: err.message }, 'Failed to extract gate from PDF');
    return null;
  }
}

// ┌─ EXTRACT BOARDING TIME FROM PDF TEXT ─────────────────────────────
function extractBoardingTime(text) {
  try {
    // Common patterns for boarding time (HH:MM or HHMM format)
    const patterns = [
      /Boarding\s+Time\s*:?\s*(\d{1,2}):?(\d{2})\s*(?:Hrs|hours|AM|PM|am|pm)?/i,
      /Boarding\s+Time\s*:?\s*(\d{4})\s*(?:Hrs|hours)/i,
      /Boarding\s*:?\s*(\d{1,2}):?(\d{2})/i,
      /Board\s+(?:at|by)?\s*:?\s*(\d{1,2}):?(\d{2})/i,
    ];

    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        let time = '';

        // Handle HHMM format (single 4-digit number)
        if (match[1] && !match[2] && match[1].length === 4) {
          time = match[1].substring(0, 2) + ':' + match[1].substring(2);
        }
        // Handle HH MM format (two captured groups)
        else if (match[1] && match[2]) {
          time = match[1] + ':' + match[2];
        }

        if (time && time.match(/\d{1,2}:\d{2}/)) {
          return time;
        }
      }
    }

    return null;
  } catch (err) {
    logger.warn({ err: err.message }, 'Failed to extract boarding time from PDF');
    return null;
  }
}

// ┌─ MAIN: EXTRACT GATE AND BOARDING TIME FROM PDF ────────────────────
async function extractBoardingPassDetails(pdfFilePath) {
  try {
    if (!pdfFilePath || !fs.existsSync(pdfFilePath)) {
      logger.warn({ filePath: pdfFilePath }, 'PDF file not found for extraction');
      return { gate: null, boardingTime: null };
    }

    // Read PDF file
    const fileBuffer = fs.readFileSync(pdfFilePath);

    // Parse PDF to extract text
    const pdfData = await pdf(fileBuffer);
    const text = pdfData.text || '';

    if (!text) {
      logger.warn({ filePath: pdfFilePath }, 'No text extracted from PDF');
      return { gate: null, boardingTime: null };
    }

    // Extract gate and boarding time
    const gate = extractGate(text);
    const boardingTime = extractBoardingTime(text);

    logger.info({
      filePath: pdfFilePath,
      gate,
      boardingTime,
    }, '✅ Extracted boarding pass details from PDF');

    return { gate, boardingTime };

  } catch (err) {
    logger.error({
      filePath: pdfFilePath,
      err: err.message,
    }, '❌ Failed to extract boarding pass details from PDF');
    return { gate: null, boardingTime: null };
  }
}

module.exports = {
  extractBoardingPassDetails,
  extractGate,
  extractBoardingTime,
};
