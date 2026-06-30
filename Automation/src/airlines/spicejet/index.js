const BaseAirline = require('../base-airline');

class SpiceJetAirline extends BaseAirline {
  get name() {
    return 'spicejet';
  }

  async openSite() {
    this.page = await this.browser.newPage();
    await this.page.goto('https://www.spicejet.com/', {
      waitUntil: 'networkidle2',
    });
  }

  async findBooking({ pnr, lastName }) {
    throw new Error('TODO: implement SpiceJet findBooking');
  }

  async checkIn({ seatPreference } = {}) {
    throw new Error('TODO: implement SpiceJet checkIn');
  }

  async downloadBoardingPass({ outputDir }) {
    throw new Error('TODO: implement SpiceJet downloadBoardingPass');
  }
}

module.exports = SpiceJetAirline;
