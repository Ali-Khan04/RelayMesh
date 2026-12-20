# Service-level objectives

| Measure | Target from assignment | Actual measurement |
|---|---:|---|
| Throughput | 2,000 checkouts/s | Run k6 and record; not yet measured |
| p99 checkout latency | < 400 ms | Run k6 and record; not yet measured |
| Double charge | 0 | Run gateway ledger reconciliation |
| Oversold inventory | 0 | Run stock/reservation reconciliation |
| Availability | 99.9% | 43.2 minutes/month error budget |

Do not claim these targets have been achieved until the tests run against the final deployment and their raw outputs are retained.
