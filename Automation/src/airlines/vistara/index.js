const BaseAirline = require('../base-airline');

class VistaraAirline extends BaseAirline {
  get name() {
    return 'vistara';
  }

  async openSite() {
    this.page = await this.browser.newPage();
    await this.page.goto('https://www.airvistara.com/in/en/manage-booking/check-in', {
      waitUntil: 'networkidle2',
    });
  }

  async findBooking({ pnr, lastName }) {
    throw new Error('TODO: implement Vistara findBooking');
  }

  async checkIn({ seatPreference } = {}) {
    throw new Error('TODO: implement Vistara checkIn');
  }

  async downloadBoardingPass({ outputDir }) {
    throw new Error('TODO: implement Vistara downloadBoardingPass');
  }
}

module.exports = VistaraAirline;
