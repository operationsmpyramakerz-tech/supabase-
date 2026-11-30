// Keep the pilot separate from the normal financial ledger and settlement action.
export const SETTLEMENT_APPROVAL_ACTION="expenses.settlement";
export const SETTLEMENT_APPROVAL_PAGE="expense-settlement-approvals";
export const SETTLEMENT_APPROVAL_PATH="/next/expenses/approval";
export const SETTLEMENT_APPROVAL_API="/next/api/approvals/expense-settlement";
export const validSettlementExpenseId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const OWN=["expenses.view","expenses.settle","expenses.export","expenses.screenshot"];
const REVIEW=["expenses.users.view","expenses.users.export"];
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const revision=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const settlementApprovalError=(message,status=400)=>Object.assign(new Error(message),{status,settlementApprovalPublic:true});
export function settlementApprovalAccess(account,role,write=false){
 const features=account?.featureAccess,rows=account?.pageAccess?.pages;
 if(!["own","review"].includes(role)||features?.mode!=="enforced"||!Array.isArray(rows))return false;
 const page=(path,levels,key)=>rows.some(p=>p?.isEnabled===true&&String(p.pageId??"").trim()&&p.routePath===path&&(!key||p.pageKey===key)&&levels.includes(p.accessLevel));
 return (role==="own"?OWN:REVIEW).every(key=>features.grants?.[key]?.allowed===true&&features.grants[key].scope==="all")&&
  page(role==="own"?"/next/expenses":"/next/expenses/users",["view","edit","admin"])&&
  page(SETTLEMENT_APPROVAL_PATH,write?["edit","admin"]:["view","edit","admin"],SETTLEMENT_APPROVAL_PAGE);
}
export function settlementApprovalSource(row){
 const match=row?.actionKey===SETTLEMENT_APPROVAL_ACTION&&typeof row.subjectKey==="string"&&/^expense-settlement:([A-Za-z0-9_-]{1,128})$/.exec(row.subjectKey);
 return match?{expenseId:match[1],title:"Account settlement",module:"Expenses",recordLabel:"Settlement · "+match[1].slice(0,12),href:SETTLEMENT_APPROVAL_PATH+"?expenseId="+encodeURIComponent(match[1])}:null;
}
export function parseSettlementApprovalRead(params){
 const keys=["expenseId","download","revision","index"];
 if([...params.keys()].some(k=>!keys.includes(k))||keys.some(k=>params.getAll(k).length>1))throw settlementApprovalError("Invalid settlement approval request.");
 const expenseId=params.get("expenseId"),download=params.get("download"),rev=params.get("revision"),index=params.get("index");
 if(!validSettlementExpenseId(expenseId)||
  (download===null?(rev!==null||index!==null):!["preview","certificate","evidence"].includes(download)||!revision(rev)||
   (download==="evidence"?!/^(0|[1-9][0-9]{0,2})$/.test(index??"")||Number(index)>=6:index!==null)))throw settlementApprovalError("Invalid settlement approval request.");
 return {expenseId,download,revision:rev,index:index===null?null:Number(index)};
}
export function parseSettlementApprovalWrite(body){
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["expenseId","operation","id","revision","signature","decision","reason","confirmed"].includes(k))||
  !validSettlementExpenseId(body.expenseId)||!["submit","decide"].includes(body.operation)||!revision(body.revision)||body.confirmed!==true||
  (body.id!==null&&!id(body.id)))throw settlementApprovalError("Reload the saved version and confirm the action.");
 if(body.operation==="submit"){
  if(body.signature!=null||body.decision!=null||body.reason!=null)throw settlementApprovalError("Invalid submission.");
 }else{
  if(!id(body.id)||!["approve","return","reject"].includes(body.decision))throw settlementApprovalError("Invalid decision.");
  if(body.decision==="approve"){
   if(!id(body.signature)||body.reason!=null)throw settlementApprovalError("A current registered signature is required.");
  }else if(body.signature!=null||typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>2000)throw settlementApprovalError("A reason is required (up to 2,000 characters).");
 }
 return {expenseId:body.expenseId,operation:body.operation,id:body.id,revision:body.revision,signature:body.signature??null,decision:body.decision??null,reason:body.reason?.trim()??null,confirmed:true};
}
// Only modern receipt references in the existing configured storage bucket
// qualify. Do not add a generic URL proxy or widen access to legacy attachments.
export function settlementEvidenceUrl(value,expenseId,config){
 try{
  if(typeof value!=="string"||!validSettlementExpenseId(expenseId))return null;
  const base=new URL(config.url),url=new URL(value);
  const prefix=base.pathname.replace(/\/$/,"")+"/storage/v1/object/public/"+encodeURIComponent(config.storageBucket)+"/";
  if(base.protocol!=="https:"||url.origin!==base.origin||url.username||url.password||url.search||url.hash||!url.pathname.startsWith(prefix))return null;
  const path=decodeURIComponent(url.pathname.slice(prefix.length));
  if(!/^[A-Za-z0-9._-]{1,250}\.(jpg|jpeg|png|webp)$/i.test(path)||(!path.startsWith("settlement-")&&!path.startsWith("expense-edit-"+expenseId+"-")))return null;
  return url.href;
 }catch{return null;}
}
const money=v=>typeof v==="string"&&/^[0-9]{1,16}(\.[0-9]{1,24})?$/.test(v);
const nonempty=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max;
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}/.test(v)&&Number.isFinite(Date.parse(v));
const key=v=>String(v??"").toLowerCase().replace(/[^a-z0-9]/g,"");
export function settlementApprovalDocument(raw,expenseId,config){
 if(!validSettlementExpenseId(expenseId)||raw?.reportKind!=="saved-expense-settlement-v1"||raw.expenseId!==expenseId||
   !nonempty(raw.memberName,160)||!nonempty(raw.settledBy,160)||!nonempty(raw.recipient,160)||!nonempty(raw.sourceOwner,128)||
   !date(raw.date)||!date(raw.createdAt)||!nonempty(raw.fundsType,80)||key(raw.reason)!=="settledmyaccount"||!money(raw.cashIn)||!money(raw.cashOut)||
   (Number(raw.cashIn)>0&&Number(raw.cashOut)>0))return null;
 const type=key(raw.fundsType),online=["onlinetransfer","onlinepayment"].includes(type),cash=["cashpayment","cashreceipt","cashreciept"].includes(type);
 if((!online&&!cash)||(cash&&!nonempty(raw.receipt,250))||(raw.receipt!=null&&typeof raw.receipt!=="string")||String(raw.receipt??"").length>250)return null;
 let files=raw.screenshots;
 if(typeof files==="string"){if(!files.trim())files=null;else try{files=JSON.parse(files);}catch{return null;}}
 if(files===null||files===undefined)files=[];
 if(!Array.isArray(files)||files.length>6||(online&&!files.length))return null;
 const refs=[],seen=new Set();
 for(let index=0;index<files.length;index++){
  const file=files[index],url=settlementEvidenceUrl(file?.url,expenseId,config);
  if(!url||!nonempty(file?.name,180)||seen.has(url))return null;
  seen.add(url);refs.push({index,name:file.name,url});
 }
 const document={expenseId,memberName:raw.memberName,date:raw.date.slice(0,10),createdAt:raw.createdAt,fundsType:raw.fundsType,
  settledBy:raw.settledBy,recipient:raw.recipient,cashIn:raw.cashIn,cashOut:raw.cashOut,receipt:raw.receipt||"",
  documents:refs.map(({index,name})=>({index,name}))};
 return {document,refs};
}
export function settlementListItem(item){
 if(!validSettlementExpenseId(item?.expenseId)||!date(item.date)||!date(item.createdAt)||!money(item.cashIn)||!money(item.cashOut))return null;
 return {expenseId:item.expenseId,date:item.date.slice(0,10),createdAt:item.createdAt,fundsType:String(item.fundsType??"").slice(0,80),
  cashIn:item.cashIn,cashOut:item.cashOut,receipt:String(item.receipt??"").slice(0,250)};
}
