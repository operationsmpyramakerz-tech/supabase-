import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { defaultNotificationPreferences } from '../lib/notification-preference-defaults.mjs';
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||'@electric-sql/pglite');
const sql=readFileSync(new URL('../sql/2026-12-31-notification-email-defaults-v1.sql',import.meta.url),'utf8');
test('one-time rollout enables email only, preserves other settings, and rerun does not override future opt-outs',async()=>{
 const db=new PGlite();
 try{
 await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE notification_preferences(user_id text PRIMARY KEY,settings jsonb,updated_at timestamptz DEFAULT now());");
 const old={channels:{orders:{email:false,push:false,in_app:false,custom:'keep'},sla:{email:false,push:false,in_app:false},future:{email:false,other:true}},digest:'off',quiet_hours:{enabled:true,start:'22:00',end:'07:00',timezone:'Africa/Cairo'},sla_alerts:{warning:false,overdue:false,share_escalation:false,receive_escalation:false,follow_up:true},extra:'unchanged'};
 await db.query('INSERT INTO notification_preferences(user_id,settings) VALUES ($1,$2),($3,$4),($5,$6)',['old',JSON.stringify(old),'partial',JSON.stringify({digest:'weekly'}),'empty',null]);
 await db.exec(sql);
 const get=async id=>(await db.query('SELECT settings FROM notification_preferences WHERE user_id=$1',[id])).rows[0].settings;
 const saved=await get('old');
 for(const [category,values] of Object.entries(defaultNotificationPreferences().channels)) {
  assert.equal(saved.channels[category].email,true);assert.equal((await get('partial')).channels[category].email,true);assert.equal((await get('empty')).channels[category].email,true);
 }
 assert.deepEqual(saved.channels.orders,{email:true,push:false,in_app:false,custom:'keep'});
 assert.deepEqual(saved.channels.sla,{email:true,push:false,in_app:false});
 assert.deepEqual(saved.channels.future,old.channels.future);
 for(const k of ['digest','quiet_hours','sla_alerts','extra'])assert.deepEqual(saved[k],old[k]);
 await db.exec("INSERT INTO notification_preferences(user_id) VALUES ('new')");
 assert.deepEqual(await get('new'),defaultNotificationPreferences());
 await db.exec("UPDATE notification_preferences SET settings=jsonb_set(settings,'{channels,orders,email}','false') WHERE user_id='old'");
 await db.exec(sql);
 assert.equal((await get('old')).channels.orders.email,false);
 assert.equal((await db.query('SELECT count(*)::int n FROM erp_notification_preferences_private.applied_migrations')).rows[0].n,1);
 await db.exec("SET ROLE anon");await assert.rejects(db.exec("SELECT * FROM erp_notification_preferences_private.applied_migrations"),/permission denied/);await db.exec("RESET ROLE");
 } finally {await db.close();}
});
