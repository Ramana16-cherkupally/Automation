# Orchestrator Service — TODO

## Re-enable intent classifier primary-tag validation

**Where:** [app/services/pipeline/intent/validator.py](app/services/pipeline/intent/validator.py) — the `len(r.tags) != 1` and `r.tags[0] not in VALID_PRIMARY_TAGS` checks are currently commented out.

**Why disabled:** The prompt was updated to (a) allow `FLIGHT_OPTIONS` to carry both `*-OPTIONS` and `*-FLIGHT-FARE` tags together when the latest user turn has both a search word and a booking word, and (b) emit `DOM-REISSUE` / `INT-REISSUE` / `DOM-MISC` / `INT-MISC` as primary tags for `TICKET_ISSUANCE` (Scenario B reissues + informational system messages). Neither case is accepted by today's validator/taxonomy, so messages were hard-failing in `process_message` even when the LLM output was correct per the prompt.

**Fix to do:**
1. In [app/services/pipeline/intent/taxonomy.py](app/services/pipeline/intent/taxonomy.py), promote `DOM-REISSUE`, `INT-REISSUE`, `DOM-MISC`, `INT-MISC` so they are also valid primary tags for `TICKET_ISSUANCE` (keep them in `VALID_ANCILLARY_TAGS` as well — they remain valid OUT_OF_SCOPE ancillaries).
2. In [app/services/pipeline/intent/validator.py](app/services/pipeline/intent/validator.py), replace the commented `len(r.tags) != 1` block with intent-specific rules:
   - `FLIGHT_OPTIONS` → 1 or 2 tags, each from `{DOM-OPTIONS, INT-OPTIONS, DOM-FLIGHT-FARE, INT-FLIGHT-FARE}`, and (optional) at most one OPTIONS-flavored and one FARE-flavored.
   - `TICKET_ISSUANCE` → exactly 1 tag from `{DOM-ISSUANCE, INT-ISSUANCE, DOM-REISSUE, INT-REISSUE, DOM-MISC, INT-MISC}`.
   - `BOARDING_PASS` → exactly 1 tag from `{DOM-BOARDING, INT-BOARDING}`.
3. Uncomment the validation block once the rules above are in place.

**Trigger to re-enable:** Once the multi-turn Converse migration has been observed in dev for a few days and tag emission is stable. Tracked in [plans/wiggly-wondering-garden.md](../../../C:/Users/admin/.claude/plans/wiggly-wondering-garden.md) (the original migration plan).

---

## S3 audit-bucket lifecycle policy

**Where:** AWS Console / IaC for the audit bucket referenced by `S3_AUDIT_BUCKET_NAME` (default `uniglobe-audit`). Applies to both orchestrator and ticket-resolver traces — they share the bucket and segregate by `{environment}/logs/...` prefix (see [app/services/logging/trace_logger.py:113-123](app/services/logging/trace_logger.py#L113-L123)).

**Why:** Per-trace JSON audit logs are written on every SQS message processed. At ~5k msgs/day (per `orchestrator_workload_profile` memory) the bucket grows ~150k objects/month with no expiry — runaway cost and noise over time.

**Fix to do:**
1. Define lifecycle rules per environment prefix:
   - `local/` — expire after 7 days (probably shouldn't be hitting prod bucket at all; consider a separate bucket).
   - `dev/` — expire after 30 days.
   - `prod/` — transition to Glacier Instant Retrieval after 90 days, expire after 365 days (adjust to compliance requirements).
2. Apply via S3 bucket configuration (Console: Management → Lifecycle rules; Terraform: `aws_s3_bucket_lifecycle_configuration`).
3. Verify the IAM task role does NOT need lifecycle permissions — these are bucket-level, configured once outside the app.

**Trigger:** Before first prod deploy, or as soon as dev S3 audit-log volume becomes visible.
