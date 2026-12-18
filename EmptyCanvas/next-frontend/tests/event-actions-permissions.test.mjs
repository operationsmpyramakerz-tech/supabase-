import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { legacyFeaturePreview } from '../lib/users-center-legacy-permission-preview.mjs';
import { eventRequestScopeFor, eventRequestCardAllowed } from '../lib/event-request-scope.mjs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const registry = read('lib/feature-permissions-registry.js').replace(/^export /gm,'');
const { featureAllowed, ACTIVE_PILOT_FEATURE_KEYS } = vm.runInNewContext(registry + '\n({featureAllowed,ACTIVE_PILOT_FEATURE_KEYS})');
const keys = ['edit','archive','delete'].map(key => `events.requests.${key}`);
const view = 'events.requests.view';
const explicit = {legacyAllowed:false};
const grant = (scope='all') => ({allowed:true,scope});
const profile = grants => ({featureAccess:{mode:'enforced',grants}});
test('Users Center registers independent detailed grants; old and view-only profiles do not gain write access', () => {
  for (const key of keys) {
    assert.ok(ACTIVE_PILOT_FEATURE_KEYS.includes(key));
    assert.equal(legacyFeaturePreview({isEnabled:true,accessLevel:"admin"},key),false);
    assert.equal(featureAllowed({},key,explicit),false);
    assert.equal(featureAllowed(profile({[view]:grant()}),key,explicit),false);
    assert.equal(featureAllowed(profile({[key]:grant()}),key,explicit),false);
    for (const other of keys) assert.equal(featureAllowed(profile({[view]:grant(),[other]:grant()}),key,explicit),key === other);
  }
});
test('deleting is limited by both View scope and Delete scope', () => {
  const key = keys[2];
  const account = profile({'events.requests.__scoped':grant(), [view]:grant('own'), [key]:grant('team')});
  assert.equal(featureAllowed(account,key),true);
  const scope = eventRequestScopeFor(account,key);
  assert.equal(scope,'own');
  const policy = {scopes:{delete:scope},self:'self',visibleIds:['other']};
  assert.equal(eventRequestCardAllowed(policy,'delete',{createdByUserId:'self'}),true);
  assert.equal(eventRequestCardAllowed(policy,'delete',{createdByUserId:'other'}),false);
});
test('write route requires authenticated page access, matching permission and scope, but not a token', async () => {
  const src = read('app/api/events/mutations-direct/route.js').replace(/^import [\s\S]*?;\n/gm,'').replace(/^export /gm,'');
  const id = '50000000-0000-4000-8000-000000000001';
  let account = {}, access = true, session = true, scopeApproved = true, called = '';
  const write = action => async eventId => {called=action;assert.equal(eventId,id);return {id,notes:'not for delete response'};};
  const run = vm.runInNewContext(src + '\nPOST', {
    NextResponse:{json:(body,{status=200}={})=>({body,status})},
    getDirectAccountGate:async ([page])=>{assert.equal(page,'Event Requests');return session ? {ok:true,account} : {ok:false,status:401};},
    featureGate:(g,key,options)=>featureAllowed(g.account,key,options) ? g : {ok:false,status:403},
    directPageMutationAccess:()=>access,
    assertEventRequestScope:async (_a,key,eventId)=>{
      assert.ok(keys.includes(key));assert.equal(eventId,id);
      if(!scopeApproved) throw Object.assign(new Error('Outside scope'),{status:403});
    },
    verifyEventsAuthorizationToken:()=>assert.fail('Extra verification is not permitted'),
    hasEventRequestsAdminAccess:()=>assert.fail('Admin is not required'),
    updateEventRequest:write('edit'),archiveEventRequest:write('archive'),deleteEventRequest:write('delete'),
    dispatchQueuedNotifications:()=>{},after:()=>{},eventsDataError:e=>e.message,console:{error(){}},
  });
  const api = { edit:'update-event', archive:'archive-event', delete:'delete-event' };
  const call = (action, headers={}) => run(new Request('https://example.test/next/api/events/mutations-direct',{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({action:api[action],eventId:id}),
  }));
  for(const action of Object.keys(api)) {
    const key = `events.requests.${action}`;
    called='';account={};
    assert.equal((await call(action)).status,403);
    account=profile({[view]:grant()});
    assert.equal((await call(action)).status,403);
    account=profile({[view]:grant(),[key]:grant()});
    session=false;assert.equal((await call(action)).status,401);session=true;
    access=false;assert.equal((await call(action)).status,403);access=true;
    scopeApproved=false;assert.equal((await call(action)).status,403);scopeApproved=true;
    assert.equal((await call(action,{'Sec-Fetch-Site':'cross-site'})).status,400);
    assert.equal(called,'');
    const result = await call(action);
    assert.equal(result.status,200);assert.equal(called,action);
    if(action==='delete') assert.equal(result.body.event.notes,undefined);
  }
});
