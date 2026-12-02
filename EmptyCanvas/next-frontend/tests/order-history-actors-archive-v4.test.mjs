import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {historyEvents,successfulHistoryAction} from '../lib/order-history-policy.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');

test('display a known current archive state without inventing its historical date or actor',()=>{
  const events = historyEvents({events:[
    {id:'archive-current',action:'archived',at:null,actor:null},
    {id:'fake',action:'archived',at:null,actor:'Abdullah'},
    {id:'created',action:'created',at:'2026-12-02T03:45:00Z',actor:'Abdullah'},
  ]});
  assert.deepEqual(events.map(e=>e.id),['created','archive-current']);
  assert.equal(events[1].actor,null);
  assert.equal(successfulHistoryAction('create',{success:true}),'created');
});
test('all archive entry points use trusted actor and preserve existing guards',()=>{
  for(const file of ['operations-orders-data.js','current-orders-data.js','orders-review-data.js','maintenance-orders-data.js']){
    const js=read('lib/'+file);
    assert.match(js,/await archiveWithHistory\(\{ account, rows(?:: loaded\.rows)?, action: cleanAction/);
  }
  const helper=read('lib/order-archive-history.js');
  assert.match(helper,/account\?\.teamMemberId/);
  assert.match(helper,/p_actor_name: actor\.slice/);
  assert.match(helper,/buildAtomicOrderActionRequest/);
  const server=read('lib/order-history-server.js');
  assert.match(server,/if \(result\?\.historyRecorded === true\) return/);
  const sql=read('sql/2026-12-02-order-history-actors-archive-v4.sql');
  assert.match(sql,/LOCK TABLE public\.orders IN SHARE ROW EXCLUSIVE MODE/);
  assert.match(sql,/UPDATE public\.orders o SET status=x->>'next'[\s\S]*INSERT INTO erp_order_history_private\.operations_events/);
  assert.match(sql,/identity @> p_identity AND p_identity @> identity/);
  assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.erp_order_history_archive_v2[\s\S]*TO service_role/);
});
