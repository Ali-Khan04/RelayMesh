import type { CommandType } from '../../shared/src/index.js';

export const MAIN_STEPS: CommandType[] = [
  'RESERVE_STOCK',
  'CHARGE_PAYMENT',
  'CREATE_SHIPMENT',
  'CONFIRM_ORDER'
];

export function nextMainStep(step: number): CommandType | null {
  return step + 1 < MAIN_STEPS.length ? MAIN_STEPS[step + 1] : null;
}

// Compensate uncertain/completed operations in reverse order.
// Every failed Saga must also cancel its Order record.
export function compensationPlanFor(sentStep: number): CommandType[] {
  const plan: CommandType[] = [];

  if (sentStep >= 3) plan.push('CANCEL_ORDER');
  if (sentStep >= 2) plan.push('CANCEL_SHIPMENT');
  if (sentStep >= 1) plan.push('REFUND_PAYMENT');
  if (sentStep >= 0) plan.push('RELEASE_STOCK');

  if (sentStep < 3) plan.push('CANCEL_ORDER');

  return plan;
}

export type CoreState =
  | 'RUNNING'
  | 'COMPENSATING'
  | 'COMPLETED'
  | 'CANCELLED';

export type CoreEvent =
  | { type: 'STEP_SUCCEEDED' }
  | { type: 'STEP_FAILED' }
  | { type: 'COMPENSATION_SUCCEEDED' };

export function decide(
  state: CoreState,
  event: CoreEvent,
  step: number
) {
  if (state === 'RUNNING' && event.type === 'STEP_SUCCEEDED') {
    return step === MAIN_STEPS.length - 1
      ? { newState: 'COMPLETED' as CoreState, nextCommand: null }
      : {
          newState: 'RUNNING' as CoreState,
          nextCommand: nextMainStep(step)
        };
  }

  if (state === 'RUNNING' && event.type === 'STEP_FAILED') {
    return {
      newState: 'COMPENSATING' as CoreState,
      compensation: compensationPlanFor(step)
    };
  }

  if (state === 'COMPENSATING' && event.type === 'COMPENSATION_SUCCEEDED') {
    return { newState: 'CANCELLED' as CoreState };
  }

  return { newState: state };
}
