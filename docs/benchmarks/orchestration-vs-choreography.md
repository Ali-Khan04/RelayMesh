# Orchestration vs Choreography Benchmark

**Project:** RelayMesh
**Date:** 2026-12-22
**Environment:** Local development environment

## 1. Objective

Compare centralized Saga orchestration against event-driven Saga
choreography using the same business services and infrastructure.

## 2. Test configuration

| Parameter | Value |
|---|---:|
| Requests per architecture | 1,000 |
| Total measured requests | 2,000 |
| Concurrency | 10 |
| Batch size | 100 |
| Warm-up requests per architecture | 20 |
| Payment amount | Rs. 12.50 |
| Checkout quantity | 1 |
| Messaging | RabbitMQ |
| Database | PostgreSQL |

Both modes used the same Order, Payment, Inventory and Shipping
services, mock payment gateway and database infrastructure.

The benchmark alternated architecture execution order in batches.

Latency measures elapsed time from checkout submission until
the order reached a terminal state.

Throughput is confirmed orders divided by accumulated measured
batch execution time for that architecture.

## 3. Results

| Metric | Orchestration | Choreography |
|---|---:|---:|
| Requests | 1,000 | 1,000 |
| Confirmed | 1,000 | 1,000 |
| Cancelled | 0 | 0 |
| Errors | 0 | 0 |
| Wall time (ms) | 81,303.37 | 65,137.45 |
| Confirmed throughput (orders/s) | 12.30 | 15.35 |
| p50 latency (ms) | 767.67 | 649.86 |
| p99 latency (ms) | 985.09 | 770.16 |
| p99.9 latency (ms) | 994.07 | 783.65 |

## 4. Relative comparison

Compared with orchestration, choreography achieved:

- 24.8% higher measured throughput.
- 15.3% lower p50 latency.
- 21.8% lower p99 latency.
- 21.2% lower p99.9 latency.

Both implementations completed all measured checkouts without
errors or cancellations.

## 5. Architectural interpretation

Orchestration uses a central coordinator to track Saga state,
issue commands and process replies. This provides centralized
workflow visibility and recovery management, but adds coordination
and messaging steps.

Choreography uses domain events to trigger subsequent operations.
It avoids central coordination for the tested checkout path and
showed better latency and throughput in this local measurement.

Choreography distributes workflow responsibility among services,
which increases the importance of event contracts, idempotency,
event tracing and compensation design.

## 6. Limitations

These are results from one local benchmark run with concurrency
10 and 1,000 measured requests per architecture.

They are not multi-run statistical estimates and do not include
95% confidence intervals.

The test environment does not establish the assignment's target
of 2,000 checkouts per second or p99 latency below 400 ms.

The measurements must not be interpreted as proof that choreography
will outperform orchestration at every scale or deployment topology.

Further testing is required under injected network latency,
larger concurrency levels and repeated independent trials.
