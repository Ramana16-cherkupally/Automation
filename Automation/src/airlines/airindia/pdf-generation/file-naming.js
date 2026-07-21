// ─── PDF FILENAME GENERATION ───────────────────────────────────────────────
// Builds a deterministic boarding-pass filename: PNR_LASTNAME_PASSENGER.pdf
// Self-contained (does NOT import from IndiGo).

const fs = require('fs');
const path = require('path');

function generatePdfFileName(outputDir) {
  const pnr = this._lastPnr || 'unknown';
  const lastName = this._lastLastName || 'unknown';

  const passengerName =
    this._knownPassengerName ||
    this._currentPassengerName ||
    this._singlePassengerName ||
    null;

  // BEGIN CHANGED — removed emoji, added "next" narration, bumped to info
  // level so this is visible in normal log output (was debug, easy to miss).
  let fileName;
  if (passengerName) {
    const clean = passengerName.trim().toUpperCase().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
    fileName = `${pnr}_${lastName}_${clean}.pdf`;
    this.logger.info({ originalName: passengerName, cleanedName: clean, fileName }, 'pdf-naming: built filename with passenger name — next: check for existing file, then generate PDF');
  } else {
    fileName = `${pnr}_${lastName}_.pdf`;
    this.logger.info({ fileName }, 'pdf-naming: built filename WITHOUT passenger name (none resolved) — next: check for existing file, then generate PDF');
  }

  const filePath = path.join(outputDir, fileName);
  if (fs.existsSync(filePath)) {
    this.logger.info({ filePath }, 'pdf-naming: a file with this name already exists — it will be overridden');
  }
  return { fileName, filePath };
  // END CHANGED
}

module.exports = generatePdfFileName;
