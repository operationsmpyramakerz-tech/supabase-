import {redirect} from "next/navigation";
import AppShell from "../../../components/AppShell";
import ExpenseSettlementApprovalClient from "../../../components/approvals/ExpenseSettlementApprovalClient";
import {getDirectAccountGate} from "../../../lib/products-auth";
import {validSettlementExpenseId,SETTLEMENT_APPROVAL_PATH} from "../../../lib/expense-settlement-approval-policy.mjs";
import {verifySettlementApprovalAccess,getSettlementApprovalList} from "../../../lib/expense-settlement-approval-service";
export const dynamic="force-dynamic";
export const revalidate=0;
function Unavailable({message}){return <main className="standalone-state"><section className="state-card"><h1>Settlement approval unavailable</h1><p>{message}</p><a className="secondary-button" href="/next/home">Back to Home</a></section></main>;}
export default async function ExpenseSettlementApprovalPage({searchParams}){
 const gate=await getDirectAccountGate(["Expenses","Expenses Users"]),params=await searchParams;
 if(gate.status===401)redirect("/login?next=/next/expenses");
 if(!gate.ok||!gate.account)return <Unavailable message="Access denied."/>;
 const [own,review]=await Promise.all(["own","review"].map(role=>verifySettlementApprovalAccess(gate.account,role)));
 if(!own&&!review)return <Unavailable message="Expense Settlement Approvals is not enabled for your account."/>;
 if(params?.expenseId!==undefined&&!validSettlementExpenseId(params.expenseId))return <Unavailable message="Invalid settlement reference."/>;
 let items=[],error="";
 if(own&&!params?.expenseId){try{items=(await getSettlementApprovalList(gate.account)).items;}catch{error="Unable to load saved settlements. Check Phase 11 SQL installation.";}}
 return <AppShell account={gate.account} title="Expense Settlement Approval" activePath={own?"/next/expenses":"/next/expenses/users"}>
  {params?.expenseId?<ExpenseSettlementApprovalClient expenseId={params.expenseId} ownAccess={own}/>:<div style={{maxWidth:780,margin:"12px auto 120px",padding:"0 12px"}}>
   <section style={{border:"1px solid #e7e7e9",background:"#fff",borderRadius:19,padding:16,display:"grid",gap:12,color:"#171b24"}}>
    <h2>Saved account settlements</h2><p>Review and submit an existing settlement. This does not create or change any financial transaction.</p>
    {error?<p role="alert">{error}</p>:own?<>{items.length?<><p>Latest {items.length} saved settlement(s) (up to 100).</p>{items.map(item=><a key={item.expenseId} href={SETTLEMENT_APPROVAL_PATH+"?expenseId="+encodeURIComponent(item.expenseId)} style={{display:"grid",gap:6,padding:12,background:"#f7f8fa",borderRadius:12,color:"#171b24",textDecoration:"none",overflowWrap:"anywhere"}}><strong>{item.date} · {item.fundsType}</strong><span>{Number(item.cashIn)>0?"Cash In: "+item.cashIn:Number(item.cashOut)>0?"Cash Out: "+item.cashOut:"Zero balance"} EGP</span><small>{item.receipt?"Receipt #"+item.receipt:"Transfer receipt"} · Open approval →</small></a>)}</>:<p>No eligible saved settlements yet.</p>}</>:<p>Open assigned settlement requests from Approvals Center.</p>}
    {review&&<a href="/next/approvals">Open Approvals Center</a>}{own&&<a href="/next/expenses">Back to Expenses</a>}
   </section></div>}
 </AppShell>;
}
