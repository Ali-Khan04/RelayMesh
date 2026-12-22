# RelayMesh Multi-Host Deployment

## Architecture

- EC2-A: Order, Orchestrator, Payment
- EC2-B: Inventory, Shipping, Mock Gateway
- EC2-C: PostgreSQL, RabbitMQ, Prometheus, Grafana, Jaeger

EC2-A and EC2-B should be placed in AZ-a.
EC2-C should be placed in AZ-b.

## Prerequisites

- Docker Engine and Docker Compose plugin on all hosts.
- A Linux/amd64 RelayMesh image available to all hosts.
- Private IP connectivity between all three hosts.
- Security groups restricting service access to required peers.

## Host configuration

Copy the relevant .env.example to .env on each host.
Replace all example IP addresses, image references and credentials.

Use a long alphanumeric RabbitMQ password so it can safely appear
in the AMQP URL without URL-encoding ambiguity.

Do not commit any .env files.

## Deployment

On EC2-C:

    docker compose -f compose.yml pull
    docker compose -f compose.yml up -d

On EC2-B:

    docker compose -f compose.yml pull
    docker compose -f compose.yml up -d

On EC2-A:

    docker compose -f compose.yml pull
    docker compose -f compose.yml up -d

## Network policy

Only EC2-A and EC2-B security groups should be allowed to access
PostgreSQL TCP/5432 and RabbitMQ TCP/5672 on EC2-C.

RabbitMQ management TCP/15672, Prometheus TCP/9090,
Grafana TCP/3000 and Jaeger TCP/16686 should be restricted
to the administrator's trusted access path.

EC2-B TCP/3100 should only accept requests from EC2-A.

Order API TCP/3001 should only be opened to the test client
or an approved load generator.

Metrics ports TCP/9101-9106 should only be accessible from EC2-C.

Never expose PostgreSQL or RabbitMQ to the public internet.

## Important limitations

This deployment topology places the database and broker on one host.
It is not a highly available database or RabbitMQ cluster.

A failure of EC2-C interrupts all dependent services.

Multi-AZ placement satisfies the deployment topology requirement,
but does not itself provide database failover or zero downtime.

Validate backups, restore procedures, security groups, fault injection,
cost and service recovery before claiming production readiness.
