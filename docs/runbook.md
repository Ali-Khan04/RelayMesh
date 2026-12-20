# Two-day implementation runbook

1. Get the local services healthy and complete one successful checkout.
2. Force inventory exhaustion and show the order becomes CANCELLED.
3. Configure gateway timeout to 30%, run checkouts, and inspect the persisted gateway ledger.
4. Verify cancel-or-refund writes a tombstone when charge is absent and refunds when a charge exists.
5. Deliver duplicate messages and verify idempotency keys prevent duplicated side effects.
6. Run `npm test`, `npm run reconcile`, and a low-rate k6 test. Save raw output.
7. Only then add tracing, stronger lease/fencing, multi-instance tests and AWS deployment.
