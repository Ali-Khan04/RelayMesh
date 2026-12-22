# Orchestrator Crash Recovery and Duplicate Reply Experiment

**Date:** 2026-12-22
**Project:** RelayMesh

## Objective

Verify Saga recovery when the orchestrator crashes after successful
payment processing, and verify duplicate reply handling through
transactional inbox deduplication.

## Experiment 1: Orchestrator crash recovery

A checkout was submitted:

- Order ID: 7b7cd3c8-abea-490f-b2ff-c20764dde6fd
- Saga ID: e167f83a-05f3-4e91-bcbb-298370e4b990
- Amount: 12.50
- SKU: SKU-001

The orchestrator was started with:

ORCHESTRATOR_CRASH_AFTER_PAYMENT_SUCCESS=1 npm run dev

Payment succeeded. The orchestrator committed the Saga transition
and Inventory command to its database, then intentionally exited
with status code 86 before acknowledging the original RabbitMQ reply.

The orchestrator was restarted without the fault-injection variable.

### Result

The workflow recovered and completed.

- Order status: CONFIRMED
- Saga status: COMPLETED
- Final Saga step: 3

## Experiment 2: 50 duplicate Payment replies

The original successful Payment reply was retrieved from saga_log
and published 50 times to saga.replies.

All 50 messages used the original message ID:

dec522a7-c1d6-45da-8a27-8d34b15cb47d

The replay script used publisher confirmations.

### Database verification

- Saga status: COMPLETED
- Saga step: 3
- Payment success events: 1
- Original inbox entries: 1
- Gateway charge ledger entries: 1
- Gateway charge amount: 12.50

### RabbitMQ verification

After replay, queue inspection reported zero ready,
unacknowledged, and total messages for all seven queues,
including saga.replies.

## Conclusion

The local experiments demonstrated recovery from an orchestrator
crash after the Payment-to-Inventory transition was committed.

They also demonstrated that 50 duplicate deliveries carrying the
same reply message ID did not produce additional Payment success
events or gateway charge ledger entries.

The result relies on durable outbox scheduling, transactional
inbox deduplication, and payment idempotency.

These experiments establish the tested recovery and duplicate
handling behavior. They do not establish the project's throughput,
latency, multi-node deployment, or large-scale fault-campaign SLOs.
