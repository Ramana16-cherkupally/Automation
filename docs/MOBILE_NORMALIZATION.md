# Mobile Number Normalization

## What Changed
Added mobile number normalization in `checkin-from-users.js` to standardize all mobile numbers to **10 digits**.

## Function: `normalizeMobile(mobile)`
**Location:** `checkin-from-users.js` lines 18-56

### Logic:
```
1. Convert to string and trim whitespace
2. Remove +91 prefix (country code)
3. Remove all spaces, dashes, parentheses: (0) - 
4. Remove leading 0 if present
5. Extract last 10 digits
6. Return 10-digit mobile
```

### Examples:

| Input | Output | Notes |
|-------|--------|-------|
| `+919949990436` | `9949990436` | Removes +91 prefix |
| `+91 9949990436` | `9949990436` | Removes +91 and space |
| `919949990436` | `9949990436` | Removes 91 prefix |
| `09949990436` | `9949990436` | Removes leading 0 |
| `9949990436` | `9949990436` | Already 10 digits, continues |
| `+91-99-4999-0436` | `9949990436` | Removes dashes and +91 |
| `+91 (994) 999-0436` | `9949990436` | Removes all formatting |

## Where Applied
**File:** `checkin-from-users.js` lines 160-167

```javascript
// Extract passengers from users.json
passengers.forEach((p, idx) => {
  // ... format passenger name ...
  
  // Normalize mobile: remove +91, keep last 10 digits
  const normalizedMobile = normalizeMobile(p.phone);
  
  // Use normalized mobile in orchestrator arguments
  orchArgs[mobileKey] = normalizedMobile;  // ← 10-digit mobile
  
  console.log(`✓ Passenger ${idx + 1}: ${formattedName} | Mobile: ${normalizedMobile}`);
});
```

## Console Output Example:
```
✓ Passenger 1: MR KIRAN KUMAR KALVA | Mobile: 9949990436
✓ Passenger 2: MR GOVINDA NAGESWARARAO S | Mobile: 7981354859
✓ Passenger 3: MR SANDEEP G | Mobile: 9666606393
```

## Data Flow:
```
users.json
├─ phone: "+919949990436"
│
└─→ checkin-from-users.js
    │
    ├─ normalizeMobile("+919949990436")
    │  ├─ Remove +91 → "9949990436"
    │  ├─ Remove spaces/dashes → "9949990436"
    │  ├─ Remove leading 0 → "9949990436"
    │  └─ Extract last 10 digits → "9949990436"
    │
    └─→ Pass to orchestrator
        └─ mobile: "9949990436" ✓ (10 digits)
```

## Benefits:
✅ All mobile numbers standardized to 10 digits
✅ Handles various input formats (+91, country code, spaces, dashes)
✅ Consistent mobile format for form submission
✅ Works with Indian phone numbers
✅ Safe handling of edge cases (leading 0, extra formatting)

## Testing:
```bash
npm run checkin-from-users

# Console output will show normalized mobile numbers
# Example:
# ✓ Passenger 1: MR KIRAN KUMAR KALVA | Mobile: 9949990436
# ✓ Passenger 2: MR GOVINDA NAGESWARARAO S | Mobile: 7981354859
# ✓ Passenger 3: MR SANDEEP G | Mobile: 9666606393
```
