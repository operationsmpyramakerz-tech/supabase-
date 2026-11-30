import {redirect} from "next/navigation";
import AppShell from "../../../components/AppShell";
import EventConfirmationApprovalClient from "../../../components/approvals/EventConfirmationApprovalClient";
import {getDirectAccountGate} from "../../../lib/products-auth";
import {validEventApprovalId,EVENT_APPROVAL_PATH} from "../../../lib/event-confirmation-approval-policy.mjs";
import {verifyEventApprovalAccess,getEventApprovalList} from "../../../lib/event-confirmation-approval-service";
export const dynamic="force-dynamic";
export const revalidate=0;
function Unavailable({message}){return <main className="standalone-state"><section className="state-card"><h1>Event approval unavailable</h1><p>{message}</p><a className="secondary-button" href="/next/home">Back to Home</a></section></main>;}
export default async function EventConfirmationApprovalPage({searchParams}){
 const gate=await getDirectAccountGate(["Event Requests"]),params=await searchParams;
 if(gate.status===401)redirect("/login?next=/next/events-calendar/approval");
 if(!gate.ok||!gate.account||!await verifyEventApprovalAccess(gate.account))return <Unavailable message="Event Confirmation Approvals is not enabled for your account."/>;
 if(params?.eventId!==undefined&&!validEventApprovalId(params.eventId))return <Unavailable message="Invalid event reference."/>;
 let items=[],error="";
 if(!params?.eventId){try{items=(await getEventApprovalList(gate.account)).items;}catch{error="Unable to load saved events. Check Phase 12 SQL installation.";}}
 return <AppShell account={gate.account} title="Event Confirmation Approval" activePath="/next/events-calendar">
  {params?.eventId?<EventConfirmationApprovalClient eventId={params.eventId}/>:<div style={{maxWidth:780,margin:"12px auto 120px",padding:"0 12px"}}>
   <section style={{border:"1px solid #e7e7e9",background:"#fff",borderRadius:19,padding:16,display:"grid",gap:12,color:"#171b24"}}>
    <h2>Saved event plans</h2><p>Submit one of your saved events. Electronic approval is separate from the existing confirmation status.</p>
    {error?<p role="alert">{error}</p>:items.length?<><p>Latest {items.length} saved event(s) (up to 100).</p>{items.map(item=><a key={item.eventId} href={EVENT_APPROVAL_PATH+"?eventId="+encodeURIComponent(item.eventId)} style={{display:"grid",gap:6,padding:12,background:"#f7f8fa",borderRadius:12,color:"#171b24",textDecoration:"none",overflowWrap:"anywhere"}}><strong dir="auto">{item.name}</strong><span>{item.code||"Event"} · {new Date(item.start).toLocaleString("en-GB",{timeZone:"Africa/Cairo"})}</span><small>EGP {item.total} · {({submitted:"Pending Confirmation",in_progress:"Confirmed",completed:"Completed · Read only"})[item.status]} →</small></a>)}</>:<p>No eligible saved events yet.</p>}
    <p>Assigned events from other users are available through Approvals Center.</p><a href="/next/approvals">Open Approvals Center</a><a href="/next/events-calendar">Back to Events</a>
   </section></div>}
 </AppShell>;
}
