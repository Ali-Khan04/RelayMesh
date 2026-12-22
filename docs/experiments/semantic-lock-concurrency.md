# Inventory Semantic-Lock / Concurrent Reservation Experiment

**Project:** RelayMesh
**Date:** 2026-12-22

## Objective

Verify that concurrent Sagas cannot reserve more inventory than is
available, even when they attempt to reserve the same final unit.

## Protection mechanism

The Inventory service performs an atomic conditional update:

UPDATE stock
SET available = available - $2
WHERE sku = $1 AND available >= $2
RETURNING sku;

PostgreSQL serializes concurrent updates to the same stock row.
The availability condition is evaluated as part of the update.

The stock update and reservation record insertion happen within
one database transaction.

Reservation records use an idempotency key as their primary key.
Compensation locks the reservation row and restores stock only
when the reservation is still RESERVED.

This is a reservation-based semantic-lock countermeasure:
inventory is allocated atomically and remains unavailable to
competing Sagas until released or retained as a completed sale.

## Experiment

A temporary SKU was created with exactly one available unit.

Two independent checkout requests were submitted concurrently.
Each requested one unit.

Test command:

RUN_INTEGRATION=1 npx vitest run tests/integration/inventory-concurrency.test.ts

## Result

PASS: 1 integration test.

Verified assertions:
- One order reached CONFIRMED.
- One order reached CANCELLED.
- Available stock was zero.
- Exactly one reservation remained RESERVED.

Temporary test inventory records were removed after verification.

## Conclusion

The concurrent reservation test demonstrated that the atomic
conditional stock update prevents overselling in the tested
two-Saga contention scenario.

This experiment does not establish million-order correctness
or production throughput.
