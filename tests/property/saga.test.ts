import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  compensationPlanFor,
  decide,
  MAIN_STEPS
} from '../../packages/core/src/decide.js';

describe('Saga core decision rules', () => {
  it('executes payment before inventory', () => {
    expect(MAIN_STEPS).toEqual([
      'CHARGE_PAYMENT',
      'RESERVE_STOCK',
      'CREATE_SHIPMENT',
      'CONFIRM_ORDER'
    ]);
  });

  it('advances main steps only after success', () => {
    for (let step = 0; step < MAIN_STEPS.length - 1; step++) {
      expect(
        decide('RUNNING', { type: 'STEP_SUCCEEDED' }, step)
      ).toMatchObject({
        newState: 'RUNNING',
        nextCommand: MAIN_STEPS[step + 1]
      });
    }

    expect(
      decide('RUNNING', { type: 'STEP_SUCCEEDED' }, 3)
    ).toMatchObject({
      newState: 'COMPLETED',
      nextCommand: null
    });
  });

  it('compensates operations in reverse order', () => {
    expect(compensationPlanFor(0)).toEqual([
      'REFUND_PAYMENT',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(1)).toEqual([
      'RELEASE_STOCK',
      'REFUND_PAYMENT',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(2)).toEqual([
      'CANCEL_SHIPMENT',
      'RELEASE_STOCK',
      'REFUND_PAYMENT',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(3)).toEqual([
      'CANCEL_ORDER',
      'CANCEL_SHIPMENT',
      'RELEASE_STOCK',
      'REFUND_PAYMENT'
    ]);
  });

  it('maintains compensation invariants over 10,000 generated cases', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3 }), step => {
        const plan = compensationPlanFor(step);

        expect(new Set(plan).size).toBe(plan.length);
        expect(plan.filter(c => c === 'CANCEL_ORDER')).toHaveLength(1);
        expect(plan).toContain('REFUND_PAYMENT');

        if (step >= 1) {
          expect(plan).toContain('RELEASE_STOCK');
        }

        if (step >= 2) {
          expect(plan).toContain('CANCEL_SHIPMENT');
        }

        expect(plan.length).toBe(step < 3 ? step + 2 : 4);
      }),
      { numRuns: 10000 }
    );
  });
});
