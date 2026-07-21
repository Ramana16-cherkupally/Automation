// PDF filename generation - PNR + lastName + passenger name

function _generatePdfFileName(outputDir) {
  const fs = require('fs');
  const path = require('path');

  // Get stored PNR and lastName from parameters
  const pnr = this._lastPnr || 'unknown';
  const lastName = this._lastLastName || 'unknown';

  // Determine passenger name to use
  let passengerName = null;

  // CASE 1: Passenger explicitly passed in command
  if (this._selectedPassenger) {
    passengerName = this._selectedPassenger;
    this.logger.debug({ pnr, lastName, passengerName }, '📋 PDF NAMING [Case 1]: Passenger name from command parameter');
  }
  // CASE 2: Single passenger scenario (will try to extract from page in downloadBoardingPass context)
  else if (this._singlePassengerName) {
    passengerName = this._singlePassengerName;
    this.logger.debug({ pnr, lastName, passengerName }, '📋 PDF NAMING [Case 2]: Single passenger name from booking');
  }

  // Build filename
  let fileName;
  if (passengerName) {
    // CASE 1 & 2: Include passenger name
    // Clean passenger name: replace spaces with underscores, keep alphanumeric + underscore
    const cleanPassengerName = passengerName.trim().toUpperCase().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
    fileName = `${pnr}_${lastName}_${cleanPassengerName}.pdf`;
    this.logger.debug({ originalName: passengerName, cleanedName: cleanPassengerName, fileName }, '📋 PDF NAMING: Generated filename with passenger');
  } else {
    // CASE 3: Multiple passengers (just PNR + lastName)
    fileName = `${pnr}_${lastName}_.pdf`;
    this.logger.debug({ fileName }, '📋 PDF NAMING [Case 3]: Generated filename without passenger (multiple passengers)');
  }

  const filePath = path.join(outputDir, fileName);

  // Check if file already exists and log intent to override
  if (fs.existsSync(filePath)) {
    this.logger.debug({ filePath }, '📋 PDF NAMING: File exists — will override with new download');
  }

  return { fileName, filePath };
}

module.exports = _generatePdfFileName;
