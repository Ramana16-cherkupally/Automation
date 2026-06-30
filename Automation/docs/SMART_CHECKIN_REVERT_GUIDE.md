# 🔄 Smart Check-In Logic - Revert Guide

If you need to revert the smart check-in logic changes, follow this guide.

---

## Files Modified

### 1. `src/airlines/indigo/index.js`

#### Change 1: Import statement (Line ~7-13)
**Location:** Top of file, after other imports

**To Remove:**
```javascript
// ═════════════════════════════════════════════════════════════════════════════
// ⭐ SMART CHECK-IN LOGIC IMPORT (NEW FEATURE)
// Purpose: Intelligently detect button state and adapt flow based on passengers
// If reverting: Remove import and all sections marked [SMART_CHECKIN_*]
// ═════════════════════════════════════════════════════════════════════════════
const { smartCheckInFlow } = require('./smart-checkin-logic');
```

**After Removing:** The import section will look like:
```javascript
const BaseAirline = require('../base-airline');
const { randomDelay } = require('../../core/human-behavior');

const INDIGO_PNR_ERROR_RE = /error in fetching pnr/i;
```

---

#### Change 2: Smart Check-In Logic Block (Line ~4040-4125)
**Location:** In `checkIn()` method, after "STEP 1: Detect segment check-in state"

**To Remove:** Everything from:
```javascript
// ═════════════════════════════════════════════════════════════════════════════
// ⭐ [SMART_CHECKIN_LOGIC_START] NEW FEATURE: Smart button detection & routing
```

To:
```javascript
// ═════════════════════════════════════════════════════════════════════════════
// ⭐ [SMART_CHECKIN_LOGIC_END] End of new smart check-in logic
// ═════════════════════════════════════════════════════════════════════════════
```

**After Removing:** Will look like:
```javascript
    // ── STEP 1: Detect segment check-in state ────────────────────────────────
    let state = await this._detectSegmentState(page, 'checkIn-active-segment');

    // ── STEP 1.5: Handle passenger selection if specified ─────────────────────
    if (passenger) {
```

---

### 2. `src/airlines/indigo/smart-checkin-logic.js`

**To Remove Completely:**
- Delete the entire file: `src/airlines/indigo/smart-checkin-logic.js`
- This file is ONLY used by the smart check-in logic
- No other code depends on it

---

### 3. Documentation Files (Optional)

If you want to clean up documentation:
- Delete `SMART_CHECKIN_FLOW.md`
- Delete `SMART_CHECKIN_REVERT_GUIDE.md` (this file)

---

## How to Revert Step-by-Step

### Option 1: Using Find & Replace (VS Code)

1. **Open** `src/airlines/indigo/index.js`
2. **Find:** `const { smartCheckInFlow } = require('./smart-checkin-logic');`
3. **Replace with:** (nothing - delete the line)
4. **Find:** `// ═════════════════════════════════════════════════════════════════════════════`
   (Find the one that says "SMART_CHECKIN_LOGIC_START")
5. **Select:** From that line to the matching "SMART_CHECKIN_LOGIC_END" block
6. **Delete:** The entire selected block
7. **Save** the file

### Option 2: Manual Edit

1. Open `src/airlines/indigo/index.js`
2. Find and delete the import (marked with ⭐)
3. Find and delete the entire smart check-in logic block (marked with [SMART_CHECKIN_LOGIC_START] to [SMART_CHECKIN_LOGIC_END])
4. Delete `src/airlines/indigo/smart-checkin-logic.js`
5. Save all changes

---

## Verification Checklist

After reverting, verify:

- [ ] Import statement removed from top of index.js
- [ ] Smart check-in logic block removed from checkIn() method
- [ ] smart-checkin-logic.js file deleted
- [ ] No "smartCheckInFlow" references in index.js
- [ ] No "[SMART_CHECKIN" markers remaining in index.js
- [ ] Code runs without errors (test with: `npm run checkin ...`)

---

## If You Need to Keep Parts

### Keep Only FLOW A (Check-in button)
- Keep the import
- Keep smart check-in logic
- Remove FLOW B1 and B2 implementations (they have TODO)
- This is the safest default

### Keep Only FLOW B1 (Multiple passengers)
- Implement FLOW B1 completely
- Remove other flows
- Test thoroughly first

### Keep Only FLOW B2 (Single passenger)
- Implement FLOW B2 completely
- Remove other flows
- Test with single-passenger bookings

---

## Rollback Commands

If using git:

```bash
# Revert single file to last commit
git checkout src/airlines/indigo/index.js

# Revert all changes
git reset --hard HEAD

# Remove untracked smart-checkin-logic.js file
git clean -fd src/airlines/indigo/
```

---

## Support

If you need help reverting or understanding what to remove:
- Check the markers: `[SMART_CHECKIN_*]` indicate new code
- Comments start with `⭐` to highlight new features
- All new code is wrapped in try-catch for safety
- Existing logic is preserved as fallback

---

## Notes

- ✅ No existing code was deleted (only additions)
- ✅ Fallback to existing flow if smart logic fails
- ✅ All new code clearly marked for easy removal
- ✅ Original behavior preserved if smart logic is removed

