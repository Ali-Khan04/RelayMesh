# Failure model

## In scope for the intended system

- Process crash and restart with committed PostgreSQL state retained.
- RabbitMQ at-least-once delivery, duplicate and delayed messages.
- Outbox relay crash after publish but before recording publication.
- Payment gateway timeout where a charge may nevertheless have been recorded.
- Temporary network omission, delay, packet loss and partition.
- Host clock skew of ±500 ms; lease and deadline decisions must use PostgreSQL `now()`.

## Outside the model

- Byzantine or malicious service behaviour.
- Permanent loss/corruption of a service database without a recoverable backup.
- Simultaneous loss of the availability zone holding the only durable database copy.
- Compromised credentials or malicious infrastructure administrators.

## Local demonstrator caveat

The local starter uses separate logical PostgreSQL databases in one PostgreSQL container. It demonstrates service data separation but not independent-host failure domains. The production lease/fencing and multi-host fault campaign still need to be implemented and exercised.
