# 🏢 Team Discussion: SQS & Automation Architecture Questions

**Date:** May 17, 2026  
**Topic:** SQS Flow, Multiple Passengers, and Worker Architecture  
**For Discussion With:** Development Team

---

## 📋 QUESTION 1: SQS & Multiple Passengers with Same PNR

### **Context:**
Currently, the system processes SQS messages to check in passengers on different airlines. We need clarity on:
- How SQS scheduler works
- How to handle multiple passengers with the same PNR across different messages
- Response handling and data retrieval

---

### **1.1: What is SQS?**

**Definition:**  
SQS = Simple Queue Service (AWS service)

**How it works:**
```
Zoho Desk
    ↓ (sends booking data)
SQS Queue (mailbox)
    ├─ Message 1: Booking #1 (3 passengers)
    ├─ Message 2: Booking #2 (2 passengers)  
    ├─ Message 3: Booking #1 different segment (same PNR)
    └─ Message 4: Booking #3 (1 passenger)
    ↓
Scheduler (polls every 5 mins)
    ↓
Automation processes each message
```

**Key Point:** Each message = ONE booking with MULTIPLE passengers (not one message per passenger)

---

### **1.2: How Does the Scheduler Work (Every 5 Minutes)?**

**Timeline of Execution:**

```
Time 0:00 - Scheduler wakes up
           "Any new messages in SQS?"
           ↓ Found 4 messages
           ↓ Start processing

Time 0:05 - Still processing messages 1-4
           Scheduler wakes up again
           ↓ New message arrived in queue
           ↓ Add to processing queue

Time 0:10 - Messages 1-4 completed
           Processing newly arrived message

Time 0:15 - Scheduler checks again
           Continue if more messages

Time 0:30 - All done
           Wait for next 5-min interval
```

**Important:** Scheduler = "Check every 5 minutes" (NOT "process every 5 minutes")

**Processing happens continuously:**
- Doesn't wait for 5-min intervals to finish
- Processes as fast as possible
- Takes 5-30 mins per message (depending on passengers)

---

### **1.3: What Response Comes Back from SQS?**

**Message Flow:**

```
INPUT (Message arrives in SQS):
{
  "booking_id": "b0000-0000-0000-0001",
  "pnr": "W61NUI",
  "airline": "indigo",
  "passengers": [
    { "full_name": "John Doe", "email": "john@example.com", "phone": "9999111111" },
    { "full_name": "Jane Doe", "email": "jane@example.com", "phone": "8888222222" },
    { "full_name": "Bob Smith", "email": "bob@example.com", "phone": "7777333333" }
  ]
}
           ↓
    Automation runs for ALL 3 passengers
           ↓
RESPONSE (Goes to ZOHO, NOT back to SQS):
{
  "ok": true,
  "pnr": "W61NUI",
  "passengers_processed": 3,
  "successful": 3,
  "failed": 0,
  "s3_keys": [
    "boarding-passes/IndiGo/W61NUI/2026-05-17/pass_john.pdf",
    "boarding-passes/IndiGo/W61NUI/2026-05-17/pass_jane.pdf",
    "boarding-passes/IndiGo/W61NUI/2026-05-17/pass_bob.pdf"
  ]
}
           ↓
    Zoho Desk receives notification
    Database gets status update (IF IMPLEMENTED)
    SQS message deleted (if success) OR kept (if failed/partial)
```

**Critical:** SQS is ONE-WAY communication. No response back to SQS!

---

### **1.4: Does Every Passenger Detail Come in Every Run?**

**Answer:** NO

**Explanation:**
```
Each SQS message contains passengers for THAT booking only

Example:

Message 1 (arrives 0:00):
├─ PNR: W61NUI
├─ Passengers: John, Jane, Bob
└─ Processed in ~15 mins

Message 2 (arrives 0:10):
├─ PNR: ABC123 (different)
├─ Passengers: Carol, David
└─ Processed in ~10 mins

Message 3 (arrives 0:20):
├─ PNR: W61NUI (same as Message 1!)
├─ Passengers: Alice (new passenger, different segment)
└─ Processed in ~5 mins
```

**Key:** Same PNR can appear in MULTIPLE messages if they're different bookings or different journey segments

---

### **1.5: Can We Retrieve ALL Data at Once (Every Run)?**

**What you're asking:**  
When SQS runs, can we batch retrieve all messages with same PNR at once?

#### **Current Behavior:**

```
Message 1 (W61NUI): Process John, Jane, Bob
                   ↓ SUCCESS → Delete message
                   
Message 2 (W61NUI): Process Alice
                   ↓ SUCCESS → Delete message

Each message processed INDEPENDENTLY in sequence
```

#### **Proposed Behavior:**

```
Detect: "Multiple messages have W61NUI"
        ↓
Merge all passengers:
- John Doe (msg 1)
- Jane Doe (msg 1)
- Bob Smith (msg 1)
- Alice Brown (msg 2)
        ↓
Check-in all 4 at once?
```

#### **Is This Possible?**

**❌ NOT RECOMMENDED**

**Reasons:**

1. **SQS Limitation:**
   - SQS doesn't support querying: "Give me all messages with PNR=W61NUI"
   - Each message processed in isolation
   - No built-in message grouping

2. **Timing Issue:**
   ```
   Message 1 arrives: 0:00
   Message 2 arrives: 0:45
   
   If you wait to batch:
   - Message 1 stuck in queue 45 mins
   - Or process separately (current way)
   ```

3. **IndiGo Form Limitation:**
   ```
   Form structure: ONE passenger per submission
   Cannot fill 4 passengers in single form
   Must process sequentially: John → Jane → Bob → Alice
   ```

4. **Database Race Condition:**
   ```
   If you try to merge messages:
   - Message 1 processor: "Is W61NUI checked in?" → NO
   - Message 2 processor: "Is W61NUI checked in?" → NO
   - Both proceed → DUPLICATE CHECK-INS!
   ```

---

### **1.6: ✅ BETTER APPROACH: Use Database for Tracking**

**Instead of batching SQS messages, use DATABASE to prevent duplicates:**

```
Processing Flow:

Message 1 (W61NUI, 3 passengers):
├─ John: Run automation → SUCCESS → Save to DB
├─ Jane: Run automation → SUCCESS → Save to DB
└─ Bob: Run automation → SUCCESS → Save to DB

Message 2 (W61NUI, 1 passenger):
├─ Alice: Check DB → "W61NUI already processed?"
│         ├─ If YES: SKIP (already checked in)
│         └─ If NO: Run automation → Save to DB

Database maintains:
┌────────────────────────────────────────────┐
│ PNR    │ Passenger   │ Status  │ Date      │
├────────────────────────────────────────────┤
│ W61NUI │ John Doe    │ SUCCESS │ 2026-05-17│
│ W61NUI │ Jane Doe    │ SUCCESS │ 2026-05-17│
│ W61NUI │ Bob Smith   │ SUCCESS │ 2026-05-17│
│ W61NUI │ Alice Brown │ PENDING │ 2026-05-17│
└────────────────────────────────────────────┘
```

**Benefits:**
- ✅ Prevents duplicate check-ins
- ✅ Tracks each passenger independently
- ✅ Can query: "Which passengers for W61NUI still need check-in?"
- ✅ Supports retries intelligently
- ✅ Clear audit trail

---

### **📊 Summary: Question 1**

| Item | Answer |
|------|--------|
| **What is SQS?** | Queue service that holds booking messages |
| **How does scheduler work?** | Polls every 5 mins, processes continuously |
| **What response comes back?** | To Zoho only, not back to SQS |
| **Every passenger detail every run?** | NO - Only passengers in that message |
| **Can we batch same PNR?** | NOT recommended - Use database instead |
| **Best approach?** | Database tracking + individual message processing |

---

---

## 📋 QUESTION 2: Multiple Workers vs Single Loop Architecture

### **Context:**
We need to decide: Should we process SQS messages using:
- **Option A:** Single sequential loop (one at a time)
- **Option B:** Multiple parallel workers (4+ simultaneous)

---

### **2.1: Option A - Single Loop (Current Approach)**

**Architecture:**
```
┌────────────────────────────────────┐
│  Single Automation Instance        │
│  (One Browser Tab)                 │
├────────────────────────────────────┤
│                                    │
│ Message 1: W61NUI (3 pax)         │
│ ├─ John: Check-in → 5 mins        │
│ ├─ Jane: Check-in → 5 mins        │
│ └─ Bob: Check-in → 5 mins         │
│ Subtotal: 15 mins                 │
│                                    │
│ Message 2: ABC123 (2 pax)         │
│ ├─ Carol: Check-in → 5 mins       │
│ └─ David: Check-in → 5 mins       │
│ Subtotal: 10 mins                 │
│                                    │
│ Message 3: XYZ456 (1 pax)         │
│ └─ Eve: Check-in → 5 mins         │
│ Subtotal: 5 mins                  │
│                                    │
│ TOTAL TIME: 30 minutes             │
└────────────────────────────────────┘
```

**Processing Rate:** 1 booking at a time, sequential

**Characteristics:**
- Process time: 30 mins
- Resource usage: 1 browser (~500MB RAM)
- CPU: Low
- Complexity: Simple

---

### **2.2: Option B - Multiple Workers (Parallel)**

**Architecture:**
```
┌──────────────┬──────────────┬──────────────┬──────────────┐
│  Worker 1    │  Worker 2    │  Worker 3    │  Worker 4    │
│  (Browser 1) │  (Browser 2) │  (Browser 3) │  (Browser 4) │
├──────────────┼──────────────┼──────────────┼──────────────┤
│              │              │              │              │
│ Message 1    │ Message 2    │ Message 3    │ Message 4    │
│ W61NUI       │ ABC123       │ XYZ456       │ PQR789       │
│ (3 pax)      │ (2 pax)      │ (1 pax)      │ (1 pax)      │
│              │              │              │              │
│ John: 5m     │ Carol: 5m    │ Eve: 5m      │ Frank: 5m    │
│ Jane: 5m     │ David: 5m    │              │              │
│ Bob: 5m      │              │              │              │
│              │              │              │              │
│ 15 mins      │ 10 mins      │ 5 mins       │ 5 mins       │
│ (DONE 0:15)  │ (DONE 0:10)  │ (DONE 0:05)  │ (DONE 0:05)  │
└──────────────┴──────────────┴──────────────┴──────────────┘
        ║               ║              ║              ║
        └───────────────┴──────────────┴──────────────┘
                         ║
                  All complete at 0:15
                  (fastest worker = 15 mins)
```

**Processing Rate:** 4 bookings in parallel, concurrent

**Characteristics:**
- Process time: 15 minutes (2x faster)
- Resource usage: 4 browsers (~2GB RAM)
- CPU: High
- Complexity: Complex

---

### **2.3: Detailed Comparison**

| Factor | Single Loop | Multiple Workers |
|--------|-------------|------------------|
| **Speed** | 30 mins for 4 msgs | 15 mins (2x faster) |
| **Total Resources** | 1 browser, ~500MB RAM | 4 browsers, ~2GB RAM |
| **CPU Usage** | Low (~20%) | High (~80%) |
| **Cost** | Low | 4x higher |
| **Code Complexity** | Simple (1 loop) | Complex (threading/async) |
| **Error Handling** | Easy (1 failure stops) | Hard (multiple failures) |
| **Browser Crashes** | All processing stops | Others continue |
| **Memory Efficiency** | Excellent | Poor |
| **Debugging** | Easy (single thread) | Very difficult |
| **Maintenance** | Easy | Complex |

---

### **2.4: ⚠️ Critical Problems with Multiple Workers**

#### **Problem 1: Database Race Condition**

```
Scenario:
- Worker 1 & Worker 2 both get messages with PNR=W61NUI
- Both check database: "Is W61NUI already processed?"
- Both get answer: NO (no lock, no synchronization)
- Both proceed to check-in
- RESULT: DUPLICATE CHECK-INS! ❌

Timeline:
0:00 - Worker 1: SELECT FROM DB WHERE pnr='W61NUI' → NOT FOUND
0:00 - Worker 2: SELECT FROM DB WHERE pnr='W61NUI' → NOT FOUND (same query, no lock!)
0:02 - Worker 1: Check-in W61NUI (John Doe)
0:02 - Worker 2: Check-in W61NUI (Alice Brown) ← DUPLICATE PNR CHECK-IN!
0:05 - Worker 1: INSERT result to DB
0:05 - Worker 2: INSERT result to DB (overwrites or conflicts!)
```

**Impact:**
- Passenger checked in twice
- Zoho ticket has conflicting info
- Audit trail unclear
- Airlines flag as duplicate

#### **Problem 2: Zoho API Race Condition**

```
Both workers try to update same Zoho ticket simultaneously:

Worker 1: POST /api/tickets/{id}/comments → "John Doe checked in"
Worker 2: POST /api/tickets/{id}/comments → "Alice Brown checked in"

Result:
- Both requests sent at nearly same time
- Zoho might overwrite one
- Tag association might fail
- Comments might be in wrong order
```

#### **Problem 3: SQS Message Conflicts**

```
Worker 1 & 2 receive same message:

SQS Queue:
├─ Message: booking_id="b001", pnr="W61NUI"
└─ Visibility timeout: 30 seconds

Both workers receive same message
Both try to delete it
Worker 1: DELETE message → SUCCESS
Worker 2: DELETE message → ALREADY DELETED ERROR ❌
```

#### **Problem 4: S3 Upload Conflicts**

```
Both workers upload for same PNR simultaneously:

s3://boarding-passes/IndiGo/W61NUI/2026-05-17/
├─ pass_john.pdf (Worker 1)
├─ pass_john.pdf (Worker 2) ← OVERWRITES!
├─ pass_alice.pdf (Worker 2)

Resulting S3 structure unclear
Which file is correct?
```

---

### **2.5: ✅ RECOMMENDATION: Which is Better?**

#### **For Current Scale (50-100 messages/day):**

### **USE SINGLE LOOP - It's PERFECT**

**Why:**

✅ **Simplicity** - Easy to understand, maintain, debug  
✅ **Safety** - Zero race conditions, no synchronization issues  
✅ **Reliability** - One failure doesn't cascade to other workers  
✅ **Cost** - Low server/resource requirements  
✅ **Speed** - 30 mins acceptable for background job  
✅ **Audit Trail** - Clear, no conflicts, easy to trace  
✅ **Debugging** - Simple logs, single thread, obvious flow  
✅ **Monitoring** - Easy to track progress  

**But OPTIMIZE the single loop:**
```
1. Process HIGH PRIORITY messages first
2. Skip already-processed messages (database check)
3. Batch similar PNRs together (database grouping)
4. Run during off-peak hours (night/early morning)
5. Add database status tracking
```

---

#### **Only Consider Multiple Workers IF:**

```
✅ You have 1000+ messages PER DAY
✅ You MUST process within 1 hour
✅ You implement database LOCKING/TRANSACTIONS
✅ You add message DEDUPLICATION system
✅ You add race condition MONITORING
✅ You have infrastructure for 4+ parallel browsers
✅ You have DevOps support for complex deployment
```

**Current scenario:** ❌ Multiple workers = OVERKILL & RISKY

---

### **2.6: Optimal Architecture (Recommended)**

```
┌──────────────────────────────────────────┐
│  SQS Queue (50-100 messages/day)         │
└───────────┬────────────────────────────┘
            │
            ↓
┌──────────────────────────────────────────┐
│  Smart Single-Loop Processor             │
├──────────────────────────────────────────┤
│ Step 1: Check message priority           │
│         (HIGH priority first)            │
│                                          │
│ Step 2: Query database                   │
│         "Already processed?"             │
│         If YES → Skip (DEDUPLICATE)      │
│         If NO → Continue                 │
│                                          │
│ Step 3: Run automation                   │
│         (Check-in all passengers)        │
│                                          │
│ Step 4: Save status to database          │
│         (Track what we did)              │
│                                          │
│ Step 5: Tag Zoho                         │
│         (Notify result)                  │
│                                          │
│ Step 6: Delete SQS message               │
│         (If success)                     │
│                                          │
│ Step 7: Continue loop                    │
│         (Process next message)           │
└───────────┬────────────────────────────┘
            │
            ↓ (30 mins for all messages)
┌──────────────────────────────────────────┐
│  All Messages Processed & Tracked        │
│  ✅ No race conditions                    │
│  ✅ Clear database history                │
│  ✅ Low resource usage                    │
│  ✅ Easy debugging                        │
│  ✅ Audit trail complete                  │
└──────────────────────────────────────────┘
```

---

### **📊 Summary: Question 2**

| Item | Answer |
|------|--------|
| **Single Loop Speed?** | 30 mins for 4 bookings |
| **Multiple Workers Speed?** | 15 mins for 4 bookings (2x) |
| **Which is Safer?** | Single Loop (no race conditions) |
| **Which is Cheaper?** | Single Loop (1/4 cost) |
| **Which is Simpler?** | Single Loop (easy to understand) |
| **Current Scale (50-100/day)?** | Single Loop ✅ |
| **Large Scale (1000+/day)?** | Multiple Workers (with precautions) |
| **Recommended Approach?** | Single Loop + Database Optimization |

---

---

## 🎯 TEAM DISCUSSION POINTS

### **For Question 1: SQS & Multiple Passengers**

1. **Decision:** Should we implement database status tracking to prevent duplicate check-ins?
   - **YES** ← Recommended
   - **NO** ← Risky

2. **Implementation:** If YES, what table structure should we use?
   - Passenger table (track each person)
   - Booking status table (track overall)
   - Both

3. **Timeline:** When should we add database status tracking?
   - Now (critical)
   - After stabilization (later)
   - Never (not needed)

---

### **For Question 2: Single Loop vs Multiple Workers**

1. **Decision:** Do we use Single Loop or Multiple Workers?
   - **Single Loop** ← Recommended (safe, simple, cost-effective)
   - **Multiple Workers** ← Only if we have 1000+/day and proper infrastructure

2. **If Single Loop:** What optimizations should we add?
   - Priority queue (HIGH first)
   - Database deduplication
   - Off-peak scheduling
   - All of above

3. **Infrastructure:** Do we have resources for multiple workers?
   - YES (4+ parallel browsers, DevOps support)
   - NO (stick with single loop)
   - MAYBE (needs planning)

---

## 📝 NOTES FOR TEAM

- **Database is already configured** in `.env` (PostgreSQL uniglobe)
- **Current system only uses:** Zoho tags + S3 backup + logs
- **Missing:** Persistent status tracking in database
- **Risk:** Duplicate check-ins if same PNR processed twice

---

**Document Prepared:** May 17, 2026  
**For Team Discussion:** Share and discuss findings

