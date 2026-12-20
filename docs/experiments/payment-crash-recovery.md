# Payment Crash Recovery Experiment

## Objective

Verify that a payment operation does not produce duplicate financial
effects when the Payment service crashes after the gateway successfully
charges the payment but before the service persists the result.

## Failure injection

Fault:
PAYMENT_CRASH_AFTER_GATEWAY_SUCCESS=1

Injection point:
After receiving CHARGED from the payment gateway and before inserting
the payment result into payment_db.

Observed process exit code: 86

## Test identifiers

Order ID:
a81c725e-9f42-4d36-8b71-2c93e5f60418

Saga ID:
47961b1c-4e06-4c0a-9b29-c390e05834e6

Idempotency key:
47961b1c-4e06-4c0a-9b29-c390e05834e6:CHARGE_PAYMENT

Amount: 17.43

## State before recovery

| Component | State |
|---|---|
| Orchestrator | RUNNING, step 1 |
| Payment database | No payment record |
| Gateway charge | CHARGED |
| Gateway ledger | One CHARGE entry |

## Recovery procedure

1. Restarted all services without the crash-injection flag.
2. RabbitMQ redelivered the unacknowledged command.
3. Payment service retried using the original idempotency key.
4. Gateway returned the existing CHARGED result.
5. Payment service persisted the recovered payment.
6. Saga continued and completed the remaining steps.

## State after recovery

| Component | Verified result |
|---|---|
| Orchestrator | COMPLETED, step 3 |
| Order database | CONFIRMED |
| Payment database | CHARGED |
| Gateway ledger | Exactly one CHARGE of 17.43 |
| Duplicate financial charges | None |

## Conclusion

The experiment successfully demonstrated recovery from a Payment
service process crash after the external charge had been committed
but before local payment persistence.

The gateway idempotency mechanism prevented a second financial charge
when the unacknowledged command was redelivered.

The system achieved exactly-once financial effects for this tested
failure scenario, using at-least-once message delivery and
idempotent processing.
