import 'dotenv/config';
import { writeFile, mkdir } from 'node:fs/promises';
import { poolFor } from '../packages/shared/src/index.js';
const names=['order_db','orchestrator_db','inventory_db','payment_db','gateway_db','shipping_db'];
const pools=Object.fromEntries(names.map(name=>[name,poolFor(name)])) as Record<string,ReturnType<typeof poolFor>>;
async function main(){
 const [orders,sagas,stock,reservations,payments,ledger,shipments]=await Promise.all([
  pools.order_db.query('SELECT order_id,status FROM orders'),
  pools.orchestrator_db.query('SELECT order_id,state FROM sagas'),
  pools.inventory_db.query('SELECT sku,available FROM stock'),
  pools.inventory_db.query('SELECT order_id,sku,qty,status FROM reservations'),
  pools.payment_db.query('SELECT idempotency_key,order_id,status FROM payments'),
  pools.gateway_db.query('SELECT key,entry_type,amount FROM ledger ORDER BY id'),
  pools.shipping_db.query('SELECT order_id,status FROM shipments')
 ]);
 const errors:string[]=[];
 const availableBelowZero=stock.rows.filter(r=>Number(r.available)<0);
 if(availableBelowZero.length)errors.push('Stock below zero detected');
 const chargeCounts=new Map<string,number>(),refundCounts=new Map<string,number>();
 for(const row of ledger.rows){const map=row.entry_type==='CHARGE'?chargeCounts:refundCounts;map.set(row.key,(map.get(row.key)??0)+1);}
 for(const [key,count] of chargeCounts)if(count-(refundCounts.get(key)??0)>1)errors.push(`More than one net charge for gateway key ${key}`);
 const reservedByOrder=new Map<string,number>();for(const r of reservations.rows)if(r.status==='RESERVED')reservedByOrder.set(r.order_id,(reservedByOrder.get(r.order_id)??0)+1);
 const chargeByOrder=new Map<string,number>();for(const p of payments.rows)if(p.status==='CHARGED')chargeByOrder.set(p.order_id,(chargeByOrder.get(p.order_id)??0)+1);
 const shipByOrder=new Map<string,number>();for(const s of shipments.rows)if(s.status==='CREATED')shipByOrder.set(s.order_id,(shipByOrder.get(s.order_id)??0)+1);
 for(const o of orders.rows){if(o.status==='CONFIRMED'){
  if((reservedByOrder.get(o.order_id)??0)!==1)errors.push(`Confirmed order ${o.order_id} must have exactly one active reservation`);
  if((chargeByOrder.get(o.order_id)??0)!==1)errors.push(`Confirmed order ${o.order_id} must have exactly one successful payment record`);
  if((shipByOrder.get(o.order_id)??0)!==1)errors.push(`Confirmed order ${o.order_id} must have exactly one created shipment`);
 }}
 const totalCharged=ledger.rows.filter(r=>r.entry_type==='CHARGE').reduce((a,r)=>a+Number(r.amount),0);
 const totalRefunded=ledger.rows.filter(r=>r.entry_type==='REFUND').reduce((a,r)=>a+Number(r.amount),0);
 const report={generatedAt:new Date().toISOString(),counts:{orders:orders.rowCount,sagas:sagas.rowCount,stockSkus:stock.rowCount,reservations:reservations.rowCount,paymentRows:payments.rowCount,ledgerEntries:ledger.rowCount,shipments:shipments.rowCount},ordersByStatus:Object.fromEntries(['PENDING','CONFIRMED','CANCELLED'].map(s=>[s,orders.rows.filter(o=>o.status===s).length])),sagasByState:Object.fromEntries(['RUNNING','COMPENSATING','COMPLETED','CANCELLED','NEEDS_MANUAL'].map(s=>[s,sagas.rows.filter(o=>o.state===s).length])),money:{totalCharged,totalRefunded,net:totalCharged-totalRefunded},invariantViolations:errors};
 await mkdir('results',{recursive:true});
 await writeFile(`results/reconcile-${Date.now()}.json`,JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
 if(errors.length)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await Promise.all(Object.values(pools).map(p=>p.end()));});
