import { describe,it,expect } from 'vitest';
import fc from 'fast-check';
import { compensationPlanFor, decide, MAIN_STEPS } from '../../packages/core/src/decide.js';

describe('Saga core decision rules',()=>{
 it('advances main steps only after success and completes after confirmation',()=>{
  for(let step=0;step<MAIN_STEPS.length-1;step++)expect(decide('RUNNING',{type:'STEP_SUCCEEDED'},step)).toMatchObject({newState:'RUNNING',nextCommand:MAIN_STEPS[step+1]});
  expect(decide('RUNNING',{type:'STEP_SUCCEEDED'},3)).toMatchObject({newState:'COMPLETED',nextCommand:null});
 });
 it('compensates every sent step in reverse order, including the uncertain current step',()=>{
  expect(compensationPlanFor(0)).toEqual(['RELEASE_STOCK']);
  expect(compensationPlanFor(1)).toEqual(['REFUND_PAYMENT','RELEASE_STOCK']);
  expect(compensationPlanFor(2)).toEqual(['CANCEL_SHIPMENT','REFUND_PAYMENT','RELEASE_STOCK']);
  expect(compensationPlanFor(3)).toEqual(['CANCEL_ORDER','CANCEL_SHIPMENT','REFUND_PAYMENT','RELEASE_STOCK']);
 });
 it('never produces an invalid compensation sequence for any step',()=>{
  fc.assert(fc.property(fc.integer({min:0,max:3}),step=>{
   const plan=compensationPlanFor(step);
   expect(plan.length).toBe(step+1);
   expect(new Set(plan).size).toBe(plan.length);
   expect(plan.at(-1)).toBe('RELEASE_STOCK');
  }),{numRuns:10000});
 });
});
