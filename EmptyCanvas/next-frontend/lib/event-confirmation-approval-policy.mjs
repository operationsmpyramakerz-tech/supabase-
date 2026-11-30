// Approval of the saved plan is independent of the operational event workflow.
export const EVENT_APPROVAL_ACTION="events.confirmation";
export const EVENT_APPROVAL_PAGE="event-confirmation-approvals";
export const EVENT_APPROVAL_PATH="/next/events-calendar/approval";
export const EVENT_APPROVAL_API="/next/api/approvals/event-confirmation";
export const validEventApprovalId=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const normalize=v=>String(v??"").toLowerCase().replace(/[^a-z0-9]/g,"");
const aliases=new Set(["eventrequests","eventsrequests","eventsnew","eventsrequestsnew","eventsrequestscreate"]);
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const revision=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const eventApprovalError=(message,status=400)=>Object.assign(new Error(message),{status,eventApprovalPublic:true});
export function eventApprovalAccess(account,op="read"){
 const state=account?.featureAccess,rows=account?.pageAccess?.pages;
 if(!["read","submit","decide"].includes(op)||state?.mode!=="enforced"||!Array.isArray(rows))return false;
 const required=["events.requests.view","events.requests.pdf",...(op==="submit"?["events.requests.edit"]:op==="decide"?["events.requests.workflow"]:[])];
 const levels=op==="read"?["view","edit","admin"]:["edit","admin"];
 const allowed=p=>p?.isEnabled===true&&String(p.pageId??"").trim()&&levels.includes(String(p.accessLevel??"").trim().toLowerCase());
 return required.every(k=>state.grants?.[k]?.allowed===true&&state.grants[k].scope==="all")&&
  rows.some(p=>allowed(p)&&(aliases.has(normalize(p.pageKey))||aliases.has(normalize(p.pageName))))&&
  rows.some(p=>allowed(p)&&p.pageKey===EVENT_APPROVAL_PAGE&&p.routePath===EVENT_APPROVAL_PATH);
}
export function eventApprovalSource(row){
 const match=row?.actionKey===EVENT_APPROVAL_ACTION&&typeof row.subjectKey==="string"&&/^event-confirmation:(.+)$/.exec(row.subjectKey);
 return match&&validEventApprovalId(match[1])?{eventId:match[1],title:"Event confirmation",module:"Events",recordLabel:"Event · "+match[1].slice(0,8),href:EVENT_APPROVAL_PATH+"?eventId="+encodeURIComponent(match[1])}:null;
}
export function parseEventApprovalRead(params){
 const keys=["eventId","download","revision"];
 if([...params.keys()].some(k=>!keys.includes(k))||keys.some(k=>params.getAll(k).length>1))throw eventApprovalError("Invalid event approval request.");
 const eventId=params.get("eventId"),download=params.get("download"),rev=params.get("revision");
 if(!validEventApprovalId(eventId)||(download===null?rev!==null:!["preview","certificate"].includes(download)||!revision(rev)))throw eventApprovalError("Invalid event approval request.");
 return {eventId,download,revision:rev};
}
export function parseEventApprovalWrite(body){
 if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["eventId","operation","id","revision","signature","decision","reason","confirmed"].includes(k))||
  !validEventApprovalId(body.eventId)||!["submit","decide"].includes(body.operation)||!revision(body.revision)||body.confirmed!==true||(body.id!==null&&!id(body.id)))throw eventApprovalError("Reload the saved version and confirm the action.");
 if(body.operation==="submit"){
  if(body.signature!=null||body.decision!=null||body.reason!=null)throw eventApprovalError("Invalid submission.");
 }else{
  if(!id(body.id)||!["approve","return","reject"].includes(body.decision))throw eventApprovalError("Invalid decision.");
  if(body.decision==="approve"){
   if(!id(body.signature)||body.reason!=null)throw eventApprovalError("A current registered signature is required.");
  }else if(body.signature!=null||typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>2000)throw eventApprovalError("A reason is required (up to 2,000 characters).");
 }
 return {eventId:body.eventId,operation:body.operation,id:body.id,revision:body.revision,signature:body.signature??null,decision:body.decision??null,reason:body.reason?.trim()??null,confirmed:true};
}
export const EVENT_APPROVAL_FIELDS=Object.freeze([
 ["event_code","Event code",80],["event_name","Event name",240],["event_type","Event type code",80],["event_type_custom","Event type label",80],
 ["organization_name","Organization",240],["contact_person","Contact person",160],["contact_phone","Contact phone",80],["contact_email","Contact email",200],
 ["event_start_date","Starts",80],["event_end_date","Ends",80],["expected_attendees","Expected attendees",40],["audience","Audience",1000],
 ["venue_name","Venue",240],["venue_type","Venue type",120],["governorate","Governorate",120],["location_url","Location URL (reference)",2000],["venue_setup_time","Venue setup time",80],
 ["requires_power","Power required",8],["requires_internet","Internet required",8],["requires_sound_system","Sound system required",8],["venue_notes","Venue notes",3000],
 ["transport_rate","Transport rate (EGP)",40],["transport_calculation","Transport calculation",80],["working_cost","Working cost (EGP)",40],["transport_cost","Transport cost (EGP)",40],
 ["total_cost","Total cost (EGP)",40],["operations_notes","Operations notes",3000],["requester_name","Requested by",160],["created_at","Created at",80],
]);
export const EVENT_APPROVAL_PROJECT_FIELDS=Object.freeze([
 ["componentId","Component reference",128],["title","Project",180],["description","Description",1500],["quantity","Quantity",40],["workingCost","Working cost (EGP)",40],["notes","Notes",1500],
]);
export const EVENT_APPROVAL_COMPONENT_FIELDS=Object.freeze([
 ["componentId","Component reference",128],["name","Component",180],["quantity","Quantity",40],["notes","Notes",1000],["ownershipType","Ownership",80],
 ["operatingCost","Operating cost (EGP)",40],["rentalCost","Rental cost (EGP)",40],["unitCost","Unit cost (EGP)",40],["totalCost","Total cost (EGP)",40],
 ["linkUrl","Resource URL (reference)",1000],["photoUrl","Photo URL (reference)",2000],
]);
const nonempty=(v,max)=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}/.test(v)&&Number.isFinite(Date.parse(v));
const amount=v=>typeof v==="string"&&/^[0-9]{1,16}(\.[0-9]{1,24})?$/.test(v);
const nullable=v=>v===null||v===undefined||v==="";
const validObject=(value,fields,exact=false)=>value&&typeof value==="object"&&!Array.isArray(value)&&
 Object.keys(value).every(key=>fields.some(f=>f[0]===key))&&(!exact||Object.keys(value).length===fields.length)&&
 fields.every(([k,,max])=>value[k]==null||(typeof value[k]==="string"&&value[k].length<=max));
function validRows(rows,fields,title,limit,amounts){
 return Array.isArray(rows)&&rows.length<=limit&&rows.every(row=>validObject(row,fields)&&nonempty(row[title],180)&&
  amount(row.quantity)&&amounts.every(k=>amount(row[k])));
}
export function eventApprovalDocument(raw,eventId){
 if(!validEventApprovalId(eventId)||raw?.reportKind!=="saved-event-plan-v1"||raw.eventId!==eventId||
  !nonempty(raw.sourceOwner,128)||!validObject(raw.fields,EVENT_APPROVAL_FIELDS,true))return null;
 const f=raw.fields;
 if(!nonempty(f.event_name,240)||!nonempty(f.event_type,80)||!date(f.event_start_date)||!date(f.created_at)||
  (!nullable(f.event_end_date)&&(!date(f.event_end_date)||Date.parse(f.event_end_date)<Date.parse(f.event_start_date)))||
  (!nullable(f.venue_setup_time)&&!date(f.venue_setup_time))||(!nullable(f.expected_attendees)&&!/^[0-9]{1,7}$/.test(f.expected_attendees))||
  !["working_cost","transport_cost","total_cost"].every(k=>amount(f[k]))||(!nullable(f.transport_rate)&&!amount(f.transport_rate))||
  !["requires_power","requires_internet","requires_sound_system"].every(k=>nullable(f[k])||["true","false"].includes(f[k])))return null;
 if(!validRows(raw.projects,EVENT_APPROVAL_PROJECT_FIELDS,"title",50,["workingCost"])||
  !validRows(raw.marketingMaterials,EVENT_APPROVAL_COMPONENT_FIELDS,"name",100,["operatingCost","rentalCost","unitCost","totalCost"])||
  !validRows(raw.venueRequirements,EVENT_APPROVAL_COMPONENT_FIELDS,"name",100,["operatingCost","rentalCost","unitCost","totalCost"]))return null;
 // Unknown legacy structures stop the pilot rather than silently omit plan data.
 // Review copy uses text references only; no URL is ever fetched or made clickable.
 if(JSON.stringify(raw).length>180000)return null;
 return {eventId,fields:f,projects:raw.projects,marketingMaterials:raw.marketingMaterials,venueRequirements:raw.venueRequirements};
}
export function eventApprovalListItem(item){
 if(!validEventApprovalId(item?.eventId)||!nonempty(item.name,240)||!date(item.start)||!amount(item.total)||!["submitted","in_progress","completed"].includes(item.status))return null;
 return {eventId:item.eventId,name:item.name,code:String(item.code??"").slice(0,80),start:item.start,total:item.total,status:item.status};
}
