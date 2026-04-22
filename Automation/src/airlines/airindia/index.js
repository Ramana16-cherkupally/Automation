const BaseAirline = require('../base-airline');

class AirIndiaAirline extends BaseAirline {
  get name() {
    return 'airindia';
  }

  async openSite() {
    this.page = await this.browser.newPage();
    await this.page.goto('https://www.airindia.com/in/en/manage/check-in.html', {
      waitUntil: 'networkidle2',
    });
  }

  async findBooking({ pnr, lastName }) {
    throw new Error('TODO: implement Air India findBooking');
  }

  async checkIn({ seatPreference } = {}) {
    throw new Error('TODO: implement Air India checkIn');
  }

  async downloadBoardingPass({ outputDir }) {
    throw new Error('TODO: implement Air India downloadBoardingPass');
  }
}

module.exports = AirIndiaAirline;
