import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import crypto from 'node:crypto';
import {defaultNotificationPreferences} from '../lib/notification-preference-defaults.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const prefsCode=read('lib/notification-preferences.js').replace(/^import .*;$/gm,'').replace(/^export \{.*\} from .*;$/gm,'').replace(/^export /gm,'');
function service(select=async()=>[],supabaseRequest=async()=>{}){
 return new Function('select','supabaseRequest','defaultNotificationPreferences',prefsCode+';return {normalizeNotificationPreferences,allowsChannel,getNotificationPreferences,saveNotificationPreferences,NOTIFICATION_CATEGORIES};')(select,supabaseRequest,defaultNotificationPreferences);
}
const categories=['orders','sla','tasks','maintenance','events','expenses','stock','system','other'];
test('all nine category email defaults on, unchanged In-App/Push/digest/SLA/quiet settings',()=>{
 const {channels,sla_alerts,digest,quiet_hours}=defaultNotificationPreferences();
 assert.deepEqual(Object.keys(channels),categories);
 for(const [category,p] of Object.entries(channels)){
  assert.equal(p.email,true);
  assert.equal(p.in_app,category!=='sla');
  assert.equal(p.push,['orders','tasks','maintenance','events','system'].includes(category));
 }
 assert.deepEqual(sla_alerts,{warning:true,overdue:true,follow_up:false,share_escalation:false,receive_escalation:false});
 assert.equal(digest,'daily');assert.equal(quiet_hours.enabled,false);
 const server=service();
 assert.deepEqual(server.normalizeNotificationPreferences({}),defaultNotificationPreferences());
});
test('stored opt-outs persist, with defaults only filling absent fields',()=>{
 const s=service(); const result=s.normalizeNotificationPreferences({channels:{orders:{email:false,push:false},sla:{email:false,in_app:true}},digest:'off',sla_alerts:{warning:false,share_escalation:true}});
 assert.equal(result.channels.orders.email,false);assert.equal(result.channels.orders.push,false);
 assert.equal(result.channels.sla.email,false);assert.equal(result.channels.sla.in_app,true);
 assert.equal(result.channels.events.email,true);assert.equal(result.digest,'off');assert.equal(result.sla_alerts.warning,false);
 assert.equal(result.sla_alerts.share_escalation,true);
 assert.equal(s.allowsChannel(result,'order','email'),false);
 assert.equal(s.allowsChannel(result,'event','email'),true);
});
test('no saved preference row defaults on through the read and delivery service',async()=>{
 const s=service();const result=await s.getNotificationPreferences('new-user');
 for(const k of categories)assert.equal(result.settings.channels[k].email,true);
 assert.equal(s.allowsChannel(result.settings,'sla_alert','email'),true);
 assert.equal(s.allowsChannel(result.settings,'sla','push'),false);
});
test('save allows disabling email after rollout, UI uses the exact shared defaults',async()=>{
 let saved=null;const s=service(async()=>[],async(url,options)=>{saved=options.body.settings;});
 const settings=defaultNotificationPreferences();settings.channels.orders.email=false;
 const result=await s.saveNotificationPreferences('member',settings);
 assert.equal(result.settings.channels.orders.email,false);assert.equal(saved.channels.orders.email,false);
 assert.match(read('components/notifications/NotificationPreferencesPanel.jsx'),/STARTING_SETTINGS = defaultNotificationPreferences\(\)/);
 assert.match(read('components/notifications/NotificationPreferencesPanel.jsx'),/setSettings\(JSON.parse\(JSON.stringify\(STARTING_SETTINGS\)\)\)/);
});
test('SLA scan includes users without saved rows, excludes opt-outs, inactive users, and users without order access',async()=>{
 const s=service();const queued=[],lookups=[];
 const users=[{id:'fresh',active:true,allowedPages:['Current Orders']},{id:'saved-off',active:true,allowedPages:['Current Orders']},{id:'inactive',active:false,allowedPages:['Current Orders']},{id:'no-page',active:true,allowedPages:['Products']}];
 const rows=[{user_id:'saved-off',settings:{channels:{sla:{email:false,push:false,in_app:false}}}}];
 const select=async(table,params)=>{
  if(table==='erp_home_sla_policies')return [{enabled:true,workspace:'current'}];
  if(table==='erp_home_sla_calendar')return [];
  if(table==='notification_preferences')return rows;
  if(table==='erp_sla_escalation_routes')return [];
  if(table==='orders'&&params.team_member_id){lookups.push(params.team_member_id);return [{id:'1',order_number:10,order_type:'Request Products',team_member_id:'fresh',status:'In progress',sv_approval:'Approved'}];}
  if(table==='orders'&&params.order_number)return [{id:'1',order_number:10,order_type:'Request Products',team_member_id:'fresh',status:'In progress',sv_approval:'Approved'}];
  if(table==='erp_order_lifecycle_events')return [];
  throw Error('Unexpected query: '+table);
 };
 const notify=async(path,args)=>{if(path.startsWith('/erp_sla_alert_outbox'))queued.push(args.body);};
 const code=read('lib/home-sla-alert-worker.js').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
 const getNotificationPreferences=async id=>({settings:s.normalizeNotificationPreferences(rows.find(r=>r.user_id===id)?.settings)});
 const scan=new Function('crypto','select','supabaseRequest','notificationUsers','canSeeAnyPage','getNotificationPreferences','normalizeNotificationPreferences','planSlaAlerts','allowsChannel','isQuietHour','canEscalateSla','escalationKey','hasSupervisorAccess',code+';return enqueueAlerts;')(
  crypto,select,notify,async()=>users,(u,p)=>p.some(page=>u.allowedPages.includes(page)),getNotificationPreferences,s.normalizeNotificationPreferences,
  ()=>[{key:'warning-10',workspace:'current',orderNumber:10,kind:'warning',title:'Warning',body:'Test',url:'/next/orders'}],s.allowsChannel,()=>false,()=>false,()=>'',()=>false);
 const result=await scan(Date.now());assert.equal(result.inspected,1);assert.deepEqual(lookups,['eq.fresh']);assert.deepEqual(queued.map(x=>x.recipient_id),['fresh']);
});
