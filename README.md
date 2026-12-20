# CE-439: Exactly-once Saga orchestration (local demonstrator)

This repository implements a self-owned, message-driven Saga orchestrator with PostgreSQL persistence, RabbitMQ, idempotent service handlers, a transactional outbox, inbox deduplication, cancel-or-refund payment handling, and compensation.

## Start on Windows (Git Bash)

```bash
cp .env.example .env
npm install
npm run infra:up
# Wait until PostgreSQL and RabbitMQ are healthy, then:
npm run dev
```

Open a second Git Bash terminal:

```bash
cd ~/CE439-Saga
curl -i -X POST http://localhost:3001/checkout \
  -H 'Content-Type: application/json' \
  -d '{"sku":"SKU-001","qty":2,"amount":199.98,"customerToken":"demo-token"}'
```

The API returns an order ID. Poll it:

```bash
curl http://localhost:3001/orders/ORDER_ID
```

RabbitMQ management: http://localhost:15672 (saga / saga_dev_password)
Jaeger UI: http://localhost:16686
Prometheus: http://localhost:9090
Grafana: http://localhost:3000 (admin / admin)

Jaeger is provisioned as infrastructure, but application spans and W3C trace propagation still need to be wired into the services. The initial Grafana dashboard shows process and scrape health; custom saga business metrics remain an extension.

## Important scope statement

This is a local, demonstrable baseline, not a claim of production readiness or measured 2,000 checkouts/s. The project brief's full PostgreSQL fencing/lease protocol, OpenTelemetry context propagation, 10,000-run whole-system property simulation, 1-million-order audit, three-EC2 deployment, netem campaigns, and statistically valid five-run fault campaign require additional implementation and actual execution. Do not report unmeasured performance or zero-violation results as proven.

The local Compose setup runs a single PostgreSQL server with separate databases per service to make local setup manageable. Separate PostgreSQL servers/hosts are a deployment extension.
