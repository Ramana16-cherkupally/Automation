# Multi-Passenger Check-in Usage Guide

## Overview

The automation now supports multi-passenger bookings. Each passenger can have their own mobile number and email address. The form automatically detects how many passengers exist and fills all of them sequentially.

## Command Format

### Single Passenger
```powershell
npm run checkin -- --airline=indigo --pnr=MYH1HG --lastName=pavan.t@vishwasamudra.in --mobile=9244389942 --email=test@example.com
```

### Multiple Passengers
```powershell
npm run checkin -- \
  --airline=indigo \
  --pnr=MYH1HG \
  --lastName=pavan.t@vishwasamudra.in \
  --passenger=Sridhar \
  --mobile=9244389942 \
  --email=sridhar@example.com \
  --passenger2=Manoj \
  --mobile2=9008765432 \
  --email2=manoj@example.com \
  --passenger3=Gopinath \
  --mobile3=9177720440 \
  --email3=gopinath@example.com
```

## How It Works

1. **Check-in Stage**: User clicks "Check - in" button (or it's found and clicked by automation)
2. **Seat Selection Page**: Form appears with mobile/email inputs
3. **Passenger Detection**: Automation detects number of passenger sections in form
4. **Passenger 1 Processing**:
   - Mobile and email are pre-filled from `--mobile` and `--email` parameters
   - Verify values are correct
   - Click agreement checkboxes if needed
5. **Passengers 2+ Processing** (Step 10.5):
   - For each additional passenger with `--passenger2`, `--mobile2`, `--email2`:
     - Click accordion header to expand their section
     - Fill mobile number
     - Fill email
     - Verify values
     - Move to next passenger
6. **Submit**: After all passengers filled, click "Next" to proceed
7. **Seat Selection**: Continue with seat selection (if needed)
8. **Board ing Pass**: Download final boarding pass

## Example: 3-Passenger Booking

### Test Data
- **Passenger 1**: MR Gajawada Sridhar
  - Mobile: 9244389942
  - Email: venkata.cherkupally@phoebusai.com
  
- **Passenger 2**: MR Manoj kumar D
  - Mobile: 9008765432
  - Email: raman@gmail.com
  
- **Passenger 3**: MR Kosuri Gopinath
  - Mobile: 9177720440
  - Email: venkata.cherkupally@phoebusai.com (or different)

### Command
```powershell
npm run checkin -- `
  --airline=indigo `
  --pnr=R51ZFY `
  --lastName=Rathod `
  --passenger="MR Gajawada Sridhar" `
  --mobile=9244389942 `
  --email=venkata.cherkupally@phoebusai.com `
  --passenger2="MR Manoj kumar D" `
  --mobile2=9008765432 `
  --email2=raman@gmail.com `
  --passenger3="MR Kosuri Gopinath" `
  --mobile3=9177720440 `
  --email3=venkata.cherkupally@phoebusai.com
```

## Logging

The automation logs each step:
- ✓ Passenger 1 mobile/email filled
- ✓ Passenger 1 form complete
- ✓ [Step 10.5] Processing passenger 2 (MR Manoj kumar D)
- ✓ Passenger 2 accordion found and expanded
- ✓ Passenger 2 mobile filled and verified
- ✓ Passenger 2 email filled and verified
- ✓ [Step 10.5] All additional passengers processed

## Error Handling

If any passenger's form field is not found:
- Error logged: `[Step 10.5] Passenger N (Name) mobile/email input NOT found`
- Flow retried up to 3 times
- If still fails after 3 retries, check-in marked as failed with specific passenger

## Verification Steps

After running, verify in logs:
1. All passengers detected and logged
2. Each passenger's accordion expanded
3. Each passenger's mobile and email verified with actual values
4. Final message: "All additional passengers processed"
5. Check-in continued to next stage (seat selection, boarding pass download, etc.)

## Notes

- Each passenger **must have both mobile and email** - if either is missing, that passenger is skipped
- The first passenger's data comes from `--lastName` (and `--mobile`, `--email` if provided separately)
- Additional passengers are optional - can add as many as needed via `--passenger2`, `--passenger3`, etc.
- Passenger names are logged for verification
- All mobile numbers and emails are verified after entry
