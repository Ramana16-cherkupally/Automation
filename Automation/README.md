# Automation Service

Node.js automation project that performs airline web check-ins on behalf of users. Built with Puppeteer / Playwright and a stack of anti-bot-detection plugins (stealth, real-browser, fingerprint spoofing, captcha solving).

Supported airlines: **IndiGo**, **Air India**, **SpiceJet**, **Vistara**.

---

## Prerequisites

- **Node.js** 18+ and npm
- Chrome / Chromium available on the system (Puppeteer downloads its own, but `puppeteer-real-browser` prefers a system Chrome install — used by the IndiGo flow)
- Optional: a residential proxy and a 2Captcha API key if targets start serving Akamai/captcha challenges

## Installation

```bash
cd Automation
npm install
cp .env.example .env
```

Then edit `.env`:

```
PROXY_URL=              # optional — e.g. http://user:pass@host:port
CAPTCHA_API_KEY=        # optional — 2Captcha key (only needed if captchas appear)
HEADLESS=false          # true to run headless; IndiGo works best headful
USER_DATA_DIR=./user-data
LOG_LEVEL=info
```

---

## Running the automation

### Single check-in (one booking)

```bash
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe
```

Optional flags:

| Flag | Purpose |
|---|---|
| `--seatPreference=window` | Seat preference passed to the check-in flow (`window`, `aisle`, etc.) |
| `--stopAfter=findBooking` | Stop after the booking is found and keep the browser open for inspection (useful while developing selectors) |

### Batch check-in (all configured users)

```bash
# First time: copy the example and fill in real bookings
cp src/config/users.example.json src/config/users.json
# edit src/config/users.json

npm run checkin-all
```

`users.json` is gitignored. Structure:

```json
{
  "users": [
    {
      "id": "user1",
      "name": "Jane Doe",
      "bookings": [
        { "airline": "indigo", "pnr": "ABC123", "lastName": "Doe", "seatPreference": "window" }
      ]
    }
  ]
}
```

### Smoke test a single airline's landing page

Opens the check-in page for the given airline in a visible browser and pauses so you can inspect selectors. Useful when adapting to site changes.

```bash
npm run test-airline -- indigo
npm run test-airline -- airindia
npm run test-airline -- spicejet
npm run test-airline -- vistara
```

---

## IndiGo-specific notes

IndiGo is protected by Akamai Bot Manager, which detects standard Puppeteer fingerprints. The IndiGo module opts into a stronger launcher:

- `src/airlines/indigo/index.js` exposes `static get useRealBrowser() { return true; }`
- The orchestrator sees that flag and uses [`puppeteer-real-browser`](https://www.npmjs.com/package/puppeteer-real-browser) (via [src/core/real-browser-factory.js](src/core/real-browser-factory.js)) instead of the default stealth launcher
- A `humanWarmup()` step performs randomised mouse moves and scrolls before filling the PNR/last-name form to look like a real user

### Recommended settings for IndiGo

- Run **headful** — `HEADLESS=false` (Akamai heavily penalises headless Chrome)
- Use a clean `USER_DATA_DIR` per machine so cookies/fingerprints persist across runs
- If you see the IndiGo site stall on a challenge page, set a `PROXY_URL` to a residential proxy and retry
- Check-in opens **48 hours** before departure (see [src/config/airlines.json](src/config/airlines.json)) — running earlier will just land on a "check-in not yet open" message

### Example (IndiGo)

```bash
# With the airline window already open (≤ 48h before flight)
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --seatPreference=window

# Debug mode — stop after locating the booking so you can poke around
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --stopAfter=findBooking
```

---

## Project layout

```
Automation/
├── scripts/
│   ├── checkin.js          # CLI entry: single booking
│   ├── checkin-all.js      # CLI entry: loop over users.json
│   └── test-airline.js     # CLI entry: open an airline page for inspection
├── src/
│   ├── orchestrator.js     # runBooking() — shared flow (open → find → checkIn → download)
│   ├── airlines/
│   │   ├── base-airline.js # shared helpers (findAndType, close, etc.)
│   │   ├── indigo/         # IndiGo module (uses real-browser launcher)
│   │   ├── airindia/
│   │   ├── spicejet/
│   │   └── vistara/
│   ├── config/
│   │   ├── airlines.json       # URLs, module paths, check-in window
│   │   └── users.example.json  # template for users.json
│   ├── core/
│   │   ├── browser-factory.js       # default stealth Puppeteer launcher
│   │   ├── real-browser-factory.js  # puppeteer-real-browser launcher (IndiGo)
│   │   ├── human-behavior.js        # randomDelay, human-like input helpers
│   │   └── session-store.js         # persist cookies/local storage per user
│   ├── services/
│   │   ├── captcha.js   # 2Captcha integration
│   │   ├── notifier.js  # success / failure notifications
│   │   ├── otp.js       # OTP fetching (where required)
│   │   └── pdf.js       # boarding-pass PDF save
│   └── utils/
│       ├── logger.js    # pino logger
│       └── retry.js     # generic retry wrapper
├── data/
│   ├── boarding-passes/ # PDFs land here
│   ├── sessions/        # persisted auth state
│   └── screenshots/     # debug captures
├── logs/
├── .env.example
└── package.json
```

### Per-booking lifecycle (from [src/orchestrator.js](src/orchestrator.js))

1. **Load airline module** from `src/config/airlines.json`
2. **Launch browser** — real-browser for IndiGo, stealth Puppeteer otherwise
3. **`openSite()`** — navigate to the check-in URL, run human warmup
4. **`findBooking({ pnr, lastName })`** — fill the retrieve-booking form
5. **`checkIn({ seatPreference })`** — select seat, accept T&Cs, confirm
6. **`downloadBoardingPass({ outputDir })`** — save the PDF into `data/boarding-passes/`
7. **Notify** success or failure via `services/notifier.js`

Failures trigger `notifyFailure`. If `--stopAfter=findBooking` is set, the browser is kept open on failure so you can inspect the page state.

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| IndiGo page loads then hangs on a blank/challenge screen | Akamai block — run headful, use a residential proxy, wipe `USER_DATA_DIR` |
| "Unknown airline: X" | Key missing from [src/config/airlines.json](src/config/airlines.json) |
| `users.json not found` on `checkin-all` | Copy `src/config/users.example.json` → `src/config/users.json` and fill in bookings |
| "Check-in not yet open" | Check-in is only live 48h before departure — see `checkInOpensHoursBefore` in airlines config |
| Selector not found / click fails | Airline changed their DOM — run `npm run test-airline -- <airline>` and update the selector list in the airline module |
| Captcha appears | Set `CAPTCHA_API_KEY` (2Captcha) in `.env` |

### Logs and artifacts

- Log output: `logs/` (pino JSON) — pretty-print with `npx pino-pretty < logs/<file>`
- Boarding passes: `data/boarding-passes/`
- Debug screenshots: `data/screenshots/`
- Persisted session state: `data/sessions/` and `user-data/` (Chrome profile)

---

## Adding a new airline

1. Add an entry to [src/config/airlines.json](src/config/airlines.json) with `name`, `module`, `checkInUrl`, `checkInOpensHoursBefore`
2. Create `src/airlines/<key>/index.js` extending `BaseAirline` and implementing:
   - `openSite()`
   - `findBooking({ pnr, lastName })`
   - `checkIn({ seatPreference })`
   - `downloadBoardingPass({ outputDir })`
3. If the site has strong bot detection (Akamai / PerimeterX), add `static get useRealBrowser() { return true; }` to opt into the real-browser launcher
4. Smoke test with `npm run test-airline -- <key>`
