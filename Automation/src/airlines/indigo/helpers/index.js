// ============================================================
// Indigo Airline - Multi-Passenger Download Loop Helpers
// ============================================================
// This file exports all helper functions for multi-passenger
// boarding pass automation

const { multiPassengerDownloadLoop } = require('./multiPassengerDownloadLoop');
const { resetPageForNextPassenger } = require('./resetPageForNextPassenger');
const { selectPassengerForDownload } = require('./selectPassengerForDownload');

module.exports = {
  multiPassengerDownloadLoop,
  resetPageForNextPassenger,
  selectPassengerForDownload,
};
