import { describe,it,expect } from 'vitest';
const enabled=process.env.RUN_INTEGRATION==='1';
describe.skipIf(!enabled)('local Compose checkout integration',()=>{
 it('accepts a checkout and exposes a pollable order',async()=>{
  const response=await fetch('http://127.0.0.1:3001/checkout',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sku:'SKU-001',qty:1,amount:12.5,customerToken:'integration-test'})});
  expect([200,202]).toContain(response.status);
  const body=await response.json() as any;
  expect(body.orderId).toBeTruthy();
  const poll=await fetch(`http://127.0.0.1:3001/orders/${body.orderId}`);
  expect(poll.status).toBe(200);
 });
});
