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

---

## Advanced Features & Implementation Details

### Extra Dependencies (Beyond Basic Puppeteer)

| Module | Purpose | Why Used |
|--------|---------|----------|
| `puppeteer-real-browser` | Akamai Bot Manager evasion | IndiGo uses Akamai; standard Puppeteer fingerprints are blocked. Real browser uses Chrome's unmodified binary + fingerprint spoofing |
| `@cliqz/adblocker-puppeteer` | Ad/tracking blocker | Reduces page load time; blocks ad network requests that slow down automation |
| `chrome-launcher` | Chrome process lifecycle management | Launched by puppeteer-real-browser; we intercept cleanup errors (EPERM on Windows) and manage stale processes |
| `pino` | Structured JSON logging | All logs written as JSON to `logs/{runId}/run.json` for machine parsing + `run.log` for human reading |
| `dotenv` | Environment variable loading | Loads `.env` for PROXY_URL, CAPTCHA_API_KEY, HEADLESS, LOG_LEVEL settings |

### Multi-Page Journey (IndiGo Flow)

The automation navigates through **3 distinct pages** in sequence:

```
1. web-check-in.html
   ├─ Purpose: PNR / Last Name retrieval form
   ├─ Actions: Fill PNR, fill email/last name, submit
   ├─ Error handling: Detects invalid credentials, session expired popups
   └─ Next: POST → checkin/view.html (SPA)

2. checkin/view.html?addonOptionIn=1
   ├─ Purpose: Display booking details + upsell add-ons (cab, meal, seat upgrades)
   ├─ Actions: Dismiss modals, skip add-ons, navigate to print page
   ├─ State detection: Identifies segments (going/return flight), check-in status
   └─ Next: Navigation to checkin/print.html or segment switch

3. checkin/print.html
   ├─ Purpose: Render boarding pass + trigger print dialog
   ├─ Actions: Extract iframe HTML, render in new page, convert to PDF via CDP
   ├─ PDF margins: 5mm on all sides (0.197 inches) to match manual IndiGo PDFs
   └─ Output: PDF file saved to data/boarding-passes/
```

### Error Detection & Screenshot Capture

**Why:** Early detection of failures + visual debugging without manual inspection.

| Error Type | Detection Method | Screenshot | Retry |
|------------|-----------------|------------|-------|
| Invalid credentials | Toast popup: "Details entered by you are incorrect" |  Per attempt | Yes (3 max) |
| Session expired | Toast popup: "You've been away! session expired" |  Per attempt | Yes (3 max) |
| Web check-in closed | DOM state: no "Check In" or "View Boarding Pass" buttons |  Final state | No (expected) |
| Check-in already done | DOM state: buttons disabled, past cutoff time |  Final state | No (expected) |
| Download button not found | Scanned 5+ selectors, none matched |  Before retry | Yes (up to 3) |
| Form submission timeout | Page stayed on form after 10s wait |  Before retry | Yes (3 max) |

**Screenshot file naming:**
- `error-findBooking-popup-attempt1-HH-MM-SS.png` — error popup on 1st try
- `error-findBooking-popup-attempt2-HH-MM-SS.png` — error popup on 2nd try
- `error-checkIn-vbp-not-found-attemptN.png` — boarding pass button not found
- `error-download-button-not-found.png` — download button missing
- `failure.png` — final failure state (all errors + expected states)

### Journey-Based Execution

**Why:** Multi-leg flights (e.g., HYD → BOM → HYD) require separate check-ins per segment.

```bash
# Check-in the outbound (going) flight only
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=true --isReturnJourney=false

# Check-in the return flight only
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=false --isReturnJourney=true

# Check-in both (runs sequentially)
npm run checkin -- --airline=indigo --pnr=ABC123 --lastName=Doe --isGoingJourney=true --isReturnJourney=true
```

**Behavior:**
- `isGoingJourney=true` → checks the first segment; if View Boarding Pass unavailable, attempts return segment as fallback
- `isReturnJourney=true` → checks the return segment only; fails immediately if View Boarding Pass unavailable (strict mode)
- Both true → tries going first, then switches to return segment if needed

### Cookie Pre-Setting

**Why:** IndiGo's OneTrust consent banner blocks interaction until dismissed. We pre-set cookies to skip it.

**Cookies set before navigation:**
```javascript
OptanonAlertBoxClosed: <ISO timestamp>
OptanonConsent: isGpcEnabled=0&datestamp=...&version=6.31.0&groups=C0001:1,C0002:1,C0003:1,C0004:1
showCookieBanner: false
```

This tells IndiGo the user has accepted all tracking categories, skipping the modal consent flow entirely.

### Human-Like Behavior Simulation

**Why:** Prevent detection by behavioral analysis (mouse movement patterns, typing speed, scroll timing).

| Behavior | Range | Purpose |
|----------|-------|---------|
| Typing delay | 50–150ms per character | Human typing speed is ~40–120 wpm |
| Mouse warmup | Random 8–15 move steps before form interaction | Detect sudden page interaction as bot signature |
| Scroll timing | 1.0–2.5s per scroll event | Natural scroll acceleration, not instant |
| Form submission delay | 400–900ms after clicking submit | Human reaction time before form processes |
| Navigation wait | 10s rapid-scan, then slow-poll up to 15s | Early error detection without full 60s timeout |

### Retry Mechanisms

**Why:** Network flakiness, timeouts, and temporary bot detection blocks are common; retry with backoff allows recovery.

| Scenario | Retry Count | Delay | Logic |
|----------|------------|-------|-------|
| Error popup (invalid credentials) | Up to 3 attempts | 1s (immediate) | Fast retry for user errors |
| Form submission timeout | Up to 3 attempts | 3s + 2s×attempt | Increasing backoff for transient issues |
| View Boarding Pass not found | Up to 2 form re-entries | 5s + 2s×attempt | Last resort: re-enter booking details |
| Download button not found | Up to 3 download attempts | Akamai behavioral recovery (scroll+mouse) | Give Akamai score time to recover |

**Why fast retry on error popup?** User likely made a typo; re-entering takes 1–2s, so immediate retry saves time.  
**Why slow retry on timeouts?** Likely Akamai throttling; wait + human activity required to reset bot score.

### State Detection

**Why:** Determine whether a booking is eligible for check-in (open window, not already checked in).

| State | Detection | Action |
|-------|-----------|--------|
| **Web Check-in Open** | "Check In" or "View Boarding Pass" button visible | Proceed with check-in |
| **Web Check-in Closed** | No interactive buttons; timestamp past cutoff (< 60min before departure) | Close browser; log reason; no retry |
| **Check-in Already Done** | "View Boarding Pass" button visible but greyed/disabled | Download boarding pass directly |
| **Check-in Not Yet Open** | Informational message "Check-in opens 48 hours before departure" | Close browser; wait until window opens |

### PDF Generation (3 fallback paths)

**Why:** IndiGo's iframe print mechanism sometimes fails under Akamai detection; we have fallbacks.

```
PATH 1: Extract iframe HTML → render in new page → CDP printToPDF
├─ Used when: Iframe successfully injected into page
├─ Margin: 5mm all sides
└─ Most reliable (preserves fonts, layout, styling)

PATH 2: Fetch iframe src URL → new page navigation → CDPprintToPDF
├─ Used when: Iframe injection blocked by Akamai but URL accessible
├─ Margin: 5mm all sides
└─ Fallback when iframe HTML extraction fails

PATH 3: Extract boarding pass markup from main page → print
├─ Used when: Both iframe paths fail (Akamai heavy blocking)
├─ Margin: 5mm all sides
└─ Last resort if network blocking iframe entirely
```

**Margin choice:** 5mm (0.197") matches manual IndiGo PDF layout; 0mm was tested but produced misalignment.

### Cleanup & Resource Management

**Why:** Running 100s of check-ins in sequence can exhaust system resources.

| Task | When | Purpose |
|------|------|---------|
| Kill stale Chrome processes | Before each browser launch | Prevent zombie processes from accumulating |
| Clean lighthouse temp dirs | Before each browser launch | Windows `rm()` sometimes fails with EPERM; we proactively clean |
| Suppress EPERM on cleanup | At process exit | Chrome temp dir deletion fails on Windows; suppress without failing the automation |
| Close page + browser | In finally block | Always close, even on error, to release memory + file handles |
| 400ms delay before browser close | Before CDP browser.close() | Let Chrome release temp file handles before chrome-launcher tries to delete them |

---

## Current Implementation Status

###  Implemented
- Single & batch check-ins (going + return journey support)
- Error popup detection + screenshot capture (3 per flow)
- Fast retry on validation errors (1s retry)
- Slow retry on timeouts (exponential backoff)
- PDF margin alignment (5mm, tested against manual IndiGo)
- Cookie pre-setting (OneTrust consent bypass)
- Human behavior simulation (typing, mouse, scroll, delay)
- Multi-page journey navigation (form → details → print)
- State detection (open/closed/already-done/not-yet-open)
- 3 PDF fallback paths (iframe → URL → markup)
- Resource cleanup (Chrome processes, lighthouse dirs, file handles)

### 📋 Not Yet Implemented (Future)
- Seat selection logic (currently accepts default)
- Special meal / baggage preferences
- SpiceJet, Vistara, Air India airline modules (scaffolded, need implementation)
- Real 2Captcha integration (code present, untested)
- OTP-based check-ins (infrastructure present)
