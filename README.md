# RelayMesh

Fault-tolerant Saga orchestration for an e-commerce checkout across unreliable services. Built for CE-439 (Cloud & Distributed Computing).

**Team:** Ali Ahmed Khan, AbdulMannan, Usman Ahmed

A checkout spans payment, inventory and shipping, each with its own data. RelayMesh coordinates them with a durable orchestrator, so that retries, duplicate messages and crashes do not repeat business effects. Delivery may be at-least-once; the goal is *effectively-once* outcomes.

## Results at a glance

| Test | Measured result |
|---|---|
| Orchestrator crash | 1 restart; order `CONFIRMED`, Saga `COMPLETED`, 1 charge, 1 reservation |
| 50 duplicate replies | 1 inbox record, 1 payment success event, 1 gateway charge |
| Forced shipping failure | Order `CANCELLED`, payment `REFUNDED`, stock `RELEASED` |
| 2 orders, 1 unit of stock | 1 confirmed, 1 cancelled, 0 stock remaining |
| AWS checkout burst | 2,001 / 2,001 requests accepted, 0% HTTP failures |

## Architecture

```mermaid
flowchart LR
  UI[Next.js dashboard] --> API[Order Service]
  API --> MQ[(RabbitMQ)]
  MQ <--> O[Saga Orchestrator]
  MQ <--> P[Payment]
  MQ <--> I[Inventory]
  MQ <--> S[Shipping]
  P --> G[Mock Payment Gateway]
```

- **Databases (PostgreSQL):** `order_db`, `orchestrator_db`, `payment_db`, `inventory_db`, `shipping_db`, `gateway_db`
- **Reliability:** transactional outbox, publisher confirms, inbox deduplication, idempotency keys, durable Saga log, leases with fencing
- **Compensation:** cancel shipment, release stock, refund payment, cancel order
- **Observability:** Prometheus, Grafana, Jaeger / OpenTelemetry, Pino logs
- **Stack:** TypeScript / Node.js, Next.js, PostgreSQL, RabbitMQ, Docker Compose, AWS EC2, k6, `tc netem`

## AWS deployment

| Host | Type | Zone | Runs |
|---|---|---|---|
| EC2-A | t3.medium | us-east-1a | Order, Orchestrator, Payment |
| EC2-B | t3.medium | us-east-1a | Inventory, Shipping, Mock Gateway |
| EC2-C | t3.large | us-east-1b | PostgreSQL, RabbitMQ, Prometheus, Grafana, Jaeger |

The Next.js frontend ran on a local laptop and reached AWS through SSH tunnels.

![Three running EC2 instances](docs/images/ec2-instances.png)

## Frontend

![Operations dashboard](docs/images/dashboard.png)
![Fault Injection Lab](docs/images/fault-injection-lab.png)

## Demonstrations

### Normal checkout
Order reached `CONFIRMED`, with the Saga `COMPLETED`.

**Frontend (Checkout Simulator)**

<img src="docs/images/checkout-confirmed.png" alt="Confirmed checkout" width="400">

**Verified on EC2 (database query)**

![Order row in order_db](docs/images/checkout-db.png)

### Orchestrator crash recovery
**Frontend (Fault Injection Lab)**

![Crash recovery result](docs/images/crash-recovery-result.png)

**Verified on EC2 (database query)**

![Crash recovery database check](docs/images/crash-recovery-db.png)

### 50 duplicate deliveries
**Frontend (Fault Injection Lab)**

![Duplicate replay result](docs/images/duplicate-replay-result.png)

**Verified on EC2 (database query)**

![Duplicate replay database audit](docs/images/duplicate-replay-db.png)

### Shipping failure and compensation
The gateway ledger recorded one USD 12.50 charge and one USD 12.50 refund.

**Verified on EC2 (database query)**

![Compensation database check](docs/images/compensation-db.png)

## Performance

### AWS burst test (k6)
Target arrival rate of 2,000 checkouts/s for 1 second.

| Metric | Result |
|---|---|
| Accepted requests | 2,001 / 2,001 |
| HTTP failures | 0% |
| Measured throughput | 252.28 requests/s |
| Response time, average / median | 3.98 s / 3.91 s |
| Response time, p90 / p95 | 5.22 s / 5.76 s |

![k6 output](docs/images/k6-burst.png)

### Local benchmark (not on AWS)
1,000 requests, concurrency 10, all confirmed in both modes.

| Mode | Throughput | p99 latency |
|---|---|---|
| Orchestration | 12.30/s | 985 ms |
| Choreography | 15.35/s | 770 ms |

### Network delay (`tc netem`, 100 ms)
Sample average database-query round trip: 4.37 ms before, 144.34 ms with delay, 3.09 ms after removal.

## Limitations

- The target of 2,000 sustained checkouts/s with p99 below 400 ms was **not** established.
- The burst test checks that requests were accepted, not that every order finished its Saga.
- The 1-million-order invariant run and the full six-fault × five-run campaign are not demonstrated.
- The payment gateway is a mock; no real payments are processed.

## Reference

H. Garcia-Molina and K. Salem, “Sagas,” SIGMOD ’87.
