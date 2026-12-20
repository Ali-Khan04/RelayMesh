import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';
const errors=new Rate('checkout_errors');
export const options={scenarios:{steady:{executor:'constant-arrival-rate',rate:Number(__ENV.RATE||100),timeUnit:'1s',duration:__ENV.DURATION||'60s',preAllocatedVUs:100,maxVUs:1500}},thresholds:{http_req_duration:['p(50)<200','p(99)<400'],checkout_errors:['rate<0.01']}};
export default function(){const payload=JSON.stringify({sku:Math.random()<0.7?'SKU-001':`SKU-${String(2+Math.floor(Math.random()*99)).padStart(3,'0')}`,qty:1,amount:10,customerToken:'k6-demo'});const r=http.post('http://127.0.0.1:3001/checkout',payload,{headers:{'Content-Type':'application/json'}});const ok=check(r,{ 'checkout accepted':x=>x.status===200||x.status===202 });errors.add(!ok);}
