// Custom error classes for IndiGo automation

class AlreadyCheckedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AlreadyCheckedInError';
  }
}

module.exports = AlreadyCheckedInError;
