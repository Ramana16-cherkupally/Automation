# Multi-Passenger Download Loop — Final Architecture with Per-Passenger Retries

## Core Concept

**Each passenger gets 3 attempts**. After 3 attempts (success or failure), update Zoho + DB, then move to next passenger.

```
P1: Try 1-3 attempts → Downloaded ✓ → Update Zoho/DB → Done
P2: Try 1-3 attempts → Downloaded ✓ → Update Zoho/DB → Done
P3: Try 1-3 attempts → Failed ✗ → Update Zoho/DB with failure → Continue
P4: Try 1-3 attempts → Downloaded ✓ → Update Zoho/DB → Done
```

---

## Architecture

```javascript
async multiPassengerDownloadLoop(passengersArray, outputDir) {
  const results = {
    totalProcessed: 0,
    successful: [],
    failed: [],
    partialSuccess: false
  };
  
  // ═════════════════════════════════════════════════════════
  // P1: Special case (already on print.html)
  // ═════════════════════════════════════════════════════════
  try {
    await downloadBoardingPass({ outputDir });
    results.successful.push({ index: 0, passenger: passengersArray[0], status: 'downloaded' });
  } catch (e) {
    results.failed.push({ index: 0, passenger: passengersArray[0], status: 'error', reason: e.message });
  }
  
  // ═════════════════════════════════════════════════════════
  // P2+: Loop through remaining passengers
  // ═════════════════════════════════════════════════════════
  for (let i = 1; i < passengersArray.length; i++) {
    const passengerIndex = i;
    const passengerData = passengersArray[i];
    const passengerName = passengerData.name || `Passenger ${passengerIndex + 1}`;
    
    let passengerSuccess = false;
    let lastError = null;
    
    // ┌─────────────────────────────────────────────────────────────
    // │ RETRY LOOP: 3 attempts for THIS passenger
    // │ After 3 attempts → Update Zoho/DB → Move to next passenger
    // └─────────────────────────────────────────────────────────────
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        this.logger.info({
          passengerIndex,
          name: passengerName,
          attempt,
          maxAttempts: 3
        }, `[P${passengerIndex + 1}] Attempt ${attempt}/3`);
        
        // ──────────────────────────────────────────────────────
        // STEP 1: Reset browser state
        // ──────────────────────────────────────────────────────
        await this._resetPageForNextPassenger();
        
        // ──────────────────────────────────────────────────────
        // STEP 2: Navigate back to form (shows all passengers)
        // ──────────────────────────────────────────────────────
        // findBooking() has its own 3-attempt retry inside
        await this.findBooking({
          pnr: this._lastPnr,
          lastName: this._lastLastName
        });
        
        // ──────────────────────────────────────────────────────
        // STEP 3: TRY PRIMARY ACTION
        // ──────────────────────────────────────────────────────
        const clicked = await this._clickViewBoardingPass(this.page);
        
        // ──────────────────────────────────────────────────────
        // STEP 4: HANDLE if action succeeded
        // ──────────────────────────────────────────────────────
        if (clicked === 'boarding_pass') {
          this.logger.info(`[P${passengerIndex + 1}] View Boarding Pass clicked`);
          await this.downloadBoardingPass({ outputDir });
          
          this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded successfully`);
          passengerSuccess = true;
          break;  // Exit retry loop for this passenger
        }
        
        if (clicked === 'check_in_found') {
          this.logger.info(`[P${passengerIndex + 1}] Check-in button found`);
          
          // Select passenger and fill form
          const selected = await this._selectPassengerForDownload(
            passengerIndex,
            passengerName
          );
          
          if (selected) {
            await this.downloadBoardingPass({ outputDir });
            
            this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded successfully`);
            passengerSuccess = true;
            break;  // Exit retry loop for this passenger
          } else {
            throw new Error('Could not select passenger');
          }
        }
        
        // ──────────────────────────────────────────────────────
        // STEP 5: ACTION FAILED - Detect state (fallback)
        // ──────────────────────────────────────────────────────
        this.logger.warn(`[P${passengerIndex + 1}] Button not found, detecting state`);
        const state = await this._detectSegmentState(
          this.page,
          `download-p${passengerIndex + 1}-attempt${attempt}`
        );
        
        // ──────────────────────────────────────────────────────
        // STEP 6: ROUTE based on state
        // ──────────────────────────────────────────────────────
        
        // CASE 1: Web check-in closed
        if (state.isClosed) {
          this.logger.warn(`[P${passengerIndex + 1}] Check-in window closed`);
          throw new Error('Web check-in window closed for all remaining passengers');
        }
        
        // CASE 2a: Already done with View Boarding Pass
        if (state.isAlreadyDone && state.hasViewBoardingPass) {
          this.logger.info(`[P${passengerIndex + 1}] Already done, trying View Boarding Pass`);
          const clicked2 = await this._clickViewBoardingPass(this.page);
          if (clicked2 === 'boarding_pass') {
            await this.downloadBoardingPass({ outputDir });
            
            this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded successfully`);
            passengerSuccess = true;
            break;
          }
        }
        
        // CASE 2b: Already done without View Boarding Pass
        if (state.isAlreadyDone && !state.hasViewBoardingPass) {
          this.logger.warn(`[P${passengerIndex + 1}] Already done but no View Boarding Pass`);
          throw new Error('Already checked-in but View Boarding Pass not available');
        }
        
        // CASE 3: View Boarding Pass found (state fallback)
        if (state.hasViewBoardingPass && !state.isAlreadyDone) {
          this.logger.info(`[P${passengerIndex + 1}] View Boarding Pass found (fallback)`);
          const clicked2 = await this._clickViewBoardingPass(this.page);
          if (clicked2 === 'boarding_pass') {
            await this.downloadBoardingPass({ outputDir });
            
            this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded successfully`);
            passengerSuccess = true;
            break;
          }
        }
        
        // CASE 4: Check-in button found (state fallback)
        if (state.hasCheckInButton) {
          this.logger.info(`[P${passengerIndex + 1}] Check-in button found (fallback)`);
          
          const selected = await this._selectPassengerForDownload(
            passengerIndex,
            passengerName
          );
          
          if (selected) {
            await this.downloadBoardingPass({ outputDir });
            
            this.logger.info(`[P${passengerIndex + 1}] ✓ Downloaded successfully`);
            passengerSuccess = true;
            break;
          }
        }
        
        // CASE 5: No button found
        throw new Error('No View Boarding Pass or Check-in button found');
        
      } catch (e) {
        lastError = e;
        
        this.logger.error({
          passengerIndex,
          attempt,
          err: e.message
        }, `[P${passengerIndex + 1}] Attempt ${attempt}/3 failed`);
        
        // Check if error is critical (should stop loop)
        if (e.message.includes('Web check-in window closed')) {
          this.logger.error('Critical error: Web check-in closed, stopping loop');
          // Don't retry, add to failed, return results
          results.failed.push({
            index: passengerIndex,
            passenger: passengerData,
            status: 'closed',
            reason: e.message
          });
          results.partialSuccess = results.successful.length > 0;
          
          // Update Zoho/DB for remaining passengers as closed
          for (let j = passengerIndex; j < passengersArray.length; j++) {
            results.failed.push({
              index: j,
              passenger: passengersArray[j],
              status: 'closed',
              reason: 'Check-in window closed'
            });
          }
          
          return results;  // STOP completely
        }
        
        if (e.message.includes('Already checked-in')) {
          // This is a terminal state for this passenger, don't retry
          this.logger.warn(`[P${passengerIndex + 1}] Terminal state: already checked-in without pass`);
          passengerSuccess = false;
          lastError = e;
          break;  // Exit retry loop for this passenger
        }
        
        // For other errors, will retry
        if (attempt < 3) {
          this.logger.warn(`[P${passengerIndex + 1}] Retrying (attempt ${attempt + 1}/3)`);
          await randomDelay(2000, 3000);  // Wait before retry
        }
      }
    }
    
    // ┌─────────────────────────────────────────────────────────────
    // │ After 3 attempts (success or failure):
    // │ Update Zoho + DB for this passenger
    // │ Then continue to next passenger
    // └─────────────────────────────────────────────────────────────
    
    if (passengerSuccess) {
      this.logger.info({
        passengerIndex,
        name: passengerName
      }, `[P${passengerIndex + 1}] ✓ FINAL: Downloaded successfully`);
      
      results.totalProcessed++;
      results.successful.push({
        index: passengerIndex,
        passenger: passengerData,
        status: 'downloaded'
      });
      
      // UPDATE ZOHO: Mark this passenger as successful
      await this._tagZohoDeskForPassenger(passengerData, 'downloaded');
      
      // UPDATE DB: Mark this passenger as downloaded
      await this._updateDatabaseForPassenger(passengerData, 'downloaded', null);
      
    } else {
      this.logger.error({
        passengerIndex,
        name: passengerName,
        lastError: lastError?.message
      }, `[P${passengerIndex + 1}] ✗ FINAL: Failed after 3 attempts`);
      
      results.failed.push({
        index: passengerIndex,
        passenger: passengerData,
        status: 'error',
        reason: lastError?.message || 'Unknown error'
      });
      
      // UPDATE ZOHO: Mark this passenger as failed
      await this._tagZohoDeskForPassenger(passengerData, 'failed', lastError?.message);
      
      // UPDATE DB: Mark this passenger as failed
      await this._updateDatabaseForPassenger(passengerData, 'failed', lastError?.message);
    }
    
    // Continue to next passenger (even if this one failed)
  }
  
  results.partialSuccess = results.successful.length > 0 && results.failed.length > 0;
  
  this.logger.info({
    totalProcessed: results.totalProcessed,
    successful: results.successful.length,
    failed: results.failed.length,
    partialSuccess: results.partialSuccess
  }, '🏁 Multi-passenger download loop completed');
  
  return results;
}
```

---

## Flow Diagram

```
FOR each passenger P1, P2, P3, P4:
  
  IF P1 (first):
    └─ downloadBoardingPass() [already on print page]
       ├─ Success: Add to successful, update Zoho/DB
       └─ Failure: Add to failed, update Zoho/DB
  
  ELSE (P2+):
    FOR attempt = 1 to 3:
      ├─ _resetPageForNextPassenger()
      ├─ findBooking() [has its own 3 retries]
      ├─ Try _clickViewBoardingPass()
      ├─ IF success (boarding_pass or check_in_found):
      │  └─ downloadBoardingPass()
      │     └─ Break retry loop (success)
      │
      ├─ ELSE (button not found):
      │  ├─ _detectSegmentState()
      │  ├─ Route (CASE 1-5)
      │  ├─ IF CASE 1 (closed): STOP completely
      │  ├─ ELSE: Try that case
      │     └─ IF success: Break retry loop
      │        ELSE: Continue retry
      │
      └─ ON ERROR: Continue to next attempt
    
    AFTER 3 attempts:
      ├─ IF passengerSuccess:
      │  ├─ Add to successful
      │  ├─ Update Zoho: downloaded
      │  └─ Update DB: downloaded
      │
      └─ ELSE (failed):
         ├─ Add to failed
         ├─ Update Zoho: failed + reason
         └─ Update DB: failed + reason
    
    CONTINUE to next passenger

RETURN results { successful, failed, partialSuccess }
```

---

## Key Points

1. **Each passenger gets 3 attempts** independently
2. **After 3 attempts, update Zoho + DB immediately** for that passenger
3. **Continue to next passenger** even if current one failed
4. **Only stop completely** if CASE 1 (check-in closed) detected
5. **findBooking() has its own 3-attempt retry** inside
6. **State detection only when button not found** (last resort)

---

## Helper Functions Needed

### _tagZohoDeskForPassenger(passengerData, status, reason)

```javascript
async _tagZohoDeskForPassenger(passengerData, status, reason = null) {
  // Call Zoho API to tag/update ticket for this passenger
  // status: 'downloaded', 'failed', 'closed', 'skipped'
  // reason: error message if failed
  
  this.logger.info({
    passenger: passengerData.name,
    status,
    reason
  }, '_tagZohoDeskForPassenger: updating ticket');
  
  // Implementation: Send to Zoho via API
  // This will be called after each passenger completes (success or failure)
}
```

### _updateDatabaseForPassenger(passengerData, status, reason)

```javascript
async _updateDatabaseForPassenger(passengerData, status, reason = null) {
  // Update database record for this passenger
  // status: 'downloaded', 'failed', 'closed'
  // reason: error message if failed
  
  this.logger.info({
    passenger: passengerData.name,
    status,
    reason
  }, '_updateDatabaseForPassenger: updating record');
  
  // Implementation: Update DB record
  // This will be called after each passenger completes (success or failure)
}
```

---

## Integration in orchestrator.js

```javascript
// After checkIn() completes
if (actualPassengersArray && actualPassengersArray.length > 1) {
  // Multi-passenger: each gets 3 attempts, updates Zoho/DB per passenger
  const downloadResults = await instance.multiPassengerDownloadLoop(
    actualPassengersArray,
    outputDir
  );
  
  // Results already include Zoho/DB updates per passenger
  // Just log summary
  this.logger.info({
    successful: downloadResults.successful.length,
    failed: downloadResults.failed.length,
    partialSuccess: downloadResults.partialSuccess
  }, 'Multi-passenger download completed');
  
} else {
  // Single passenger
  await instance.downloadBoardingPass({ outputDir });
}
```

