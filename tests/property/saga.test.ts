import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  compensationPlanFor,
  decide,
  MAIN_STEPS
} from '../../packages/core/src/decide.js';

describe('Saga core decision rules', () => {
  it('advances main steps only after success and completes after confirmation', () => {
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

  it('cancels the order in every compensation plan', () => {
    expect(compensationPlanFor(0)).toEqual([
      'RELEASE_STOCK',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(1)).toEqual([
      'REFUND_PAYMENT',
      'RELEASE_STOCK',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(2)).toEqual([
      'CANCEL_SHIPMENT',
      'REFUND_PAYMENT',
      'RELEASE_STOCK',
      'CANCEL_ORDER'
    ]);

    expect(compensationPlanFor(3)).toEqual([
      'CANCEL_ORDER',
      'CANCEL_SHIPMENT',
      'REFUND_PAYMENT',
      'RELEASE_STOCK'
    ]);
  });

  it('always includes one order cancellation and stock release', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3 }), step => {
        const plan = compensationPlanFor(step);

        expect(new Set(plan).size).toBe(plan.length);
        expect(plan.filter(c => c === 'CANCEL_ORDER')).toHaveLength(1);
        expect(plan).toContain('RELEASE_STOCK');

        expect(plan.length).toBe(step < 3 ? step + 2 : 4);

        expect(plan.at(-1)).toBe(
          step < 3 ? 'CANCEL_ORDER' : 'RELEASE_STOCK'
        );
      }),
      { numRuns: 10000 }
    );
  });
});
