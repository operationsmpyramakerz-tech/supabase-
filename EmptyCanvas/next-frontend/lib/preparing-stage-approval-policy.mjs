// The pilot is separate from the existing close-stage workflow.
export const STAGE_APPROVAL_ACTION="preparing.stage_close";
export const STAGE_APPROVAL_PAGE="preparing-stage-approvals";
export const STAGE_APPROVAL_PATH="/next/projects-preparing/approval";
export const STAGE_APPROVAL_API="/next/api/approvals/preparing-stage";
export const STAGE_LABELS=Object.freeze({intake:"Production Receiving",testing:"Project Testing",warehouse:"Project Warehouse Return",production:"Operations Receiving",boxes:"Box Distribution",cartons:"Project Kit Cartons"});
export const validStageApprovalProject=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export const validApprovalStage=v=>typeof v==="string"&&Object.hasOwn(STAGE_LABELS,v);
const id=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const revision=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export const stageApprovalError=(message,status=400)=>Object.assign(new Error(message),{status,stageApprovalPublic:true});
export function stageApprovalAccess(account,stage,write=false){
 const features=account?.featureAccess,rows=account?.pageAccess?.pages;
 if(!validApprovalStage(stage)||features?.mode!=="enforced"||!Array.isArray(rows))return false;
 const g=features.grants||{},all=key=>g[key]?.allowed===true&&g[key]?.scope==="all";
 const stageKey=g["preparing.stages.__granular"]?.allowed===true?"preparing.stage."+stage:stage==="warehouse"?"preparing.warehouse_receive":"preparing.stage_update";
 const page=(key,path,levels)=>rows.some(p=>p?.isEnabled===true&&String(p.pageId??"").trim()&&p.pageKey===key&&p.routePath===path&&levels.includes(p.accessLevel));
 return all("preparing.view")&&all(stageKey)&&page("projects-preparing","/next/projects-preparing",["view","edit","admin"])&&
  page(STAGE_APPROVAL_PAGE,STAGE_APPROVAL_PATH,write?["edit","admin"]:["view","edit","admin"]);
}
export function stageApprovalSource(row){
 if(row?.actionKey!==STAGE_APPROVAL_ACTION||typeof row.subjectKey!=="string")return null;
 const [prefix,projectId,stage,...rest]=row.subjectKey.split(":");
 if(prefix!=="stage-closure"||rest.length||!validStageApprovalProject(projectId)||!validApprovalStage(stage))return null;
 return {projectId,stage,title:"Stage closing",module:"Projects Preparing",recordLabel:STAGE_LABELS[stage]+" · "+projectId.slice(0,8),href:STAGE_APPROVAL_PATH+"?"+new URLSearchParams({projectId,stage})};
}
export function parseStageApprovalRead(params){
 const keys=["projectId","stage","download","revision","index"];
 if([...params.keys()].some(k=>!keys.includes(k))||keys.some(k=>params.getAll(k).length>1))throw stageApprovalError("Invalid stage approval request.");
 const projectId=params.get("projectId"),stage=params.get("stage"),download=params.get("download"),rev=params.get("revision"),index=params.get("index");
 if(!validStageApprovalProject(projectId)||!validApprovalStage(stage)||
  (download===null?(rev!==null||index!==null):!["preview","certificate","evidence"].includes(download)||!revision(rev)||
   (download==="evidence"?!/^(0|[1-9][0-9]{0,2})$/.test(index??"")||Number(index)>=250:index!==null)))throw stageApprovalError("Invalid stage approval request.");
 return {projectId,stage,download,revision:rev,index:index===null?null:Number(index)};
}
export function parseStageApprovalWrite(body){
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["projectId","stage","operation","id","revision","signature","decision","reason","confirmed"].includes(k))||
  !validStageApprovalProject(body.projectId)||!validApprovalStage(body.stage)||!["submit","decide"].includes(body.operation)||!revision(body.revision)||body.confirmed!==true||
  (body.id!==null&&!id(body.id)))throw stageApprovalError("Reload the saved version and confirm the action.");
 if(body.operation==="submit"){
  if(body.signature!=null||body.decision!=null||body.reason!=null)throw stageApprovalError("Invalid submission.");
 }else{
  if(!id(body.id)||!["approve","return","reject"].includes(body.decision))throw stageApprovalError("Invalid decision.");
  if(body.decision==="approve"){
   if(!id(body.signature)||body.reason!=null)throw stageApprovalError("A current registered signature is required.");
  }else if(body.signature!=null||typeof body.reason!=="string"||!body.reason.trim()||body.reason.length>2000)throw stageApprovalError("A reason is required (up to 2,000 characters).");
 }
 return {projectId:body.projectId,stage:body.stage,operation:body.operation,id:body.id,revision:body.revision,signature:body.signature??null,decision:body.decision??null,reason:body.reason?.trim()??null,confirmed:true};
}
// Only internally loaded records are accepted. Paths stay on the server;
// the review document shows labels and sizes instead of private object IDs.
const mimes={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","application/pdf":"pdf"};
const token="[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
export function stageApprovalDocument(raw,projectId,stage){
 const nonempty=(v,max)=>typeof v==="string"&&v.trim()&&v.length<=max;
 if(!validStageApprovalProject(projectId)||!validApprovalStage(stage)||raw?.reportKind!=="saved-project-stage-closure-v1"||
  raw.projectId!==projectId||raw.stage!==stage||!nonempty(raw.projectName,160)||!nonempty(raw.closedByName,160)||
  !nonempty(raw.closedById,128)||typeof raw.closedAt!=="string"||!Number.isFinite(Date.parse(raw.closedAt))||
  !Array.isArray(raw.documents)||!raw.documents.length||raw.documents.length>250)return null;
 const seen=new Set();
 for(const d of raw.documents){
  if(!d||!nonempty(d.name,180)||!Object.hasOwn(mimes,d.mime)||!Number.isSafeInteger(d.size)||d.size<1||d.size>3500000||
   typeof d.path!=="string"||!new RegExp("^"+projectId+"/"+stage+"/"+token+"/"+token+"\\."+mimes[d.mime]+"$").test(d.path)||seen.has(d.path))return null;
  seen.add(d.path);
 }
 return {projectId,projectName:raw.projectName,stage,stageLabel:STAGE_LABELS[stage],closedBy:raw.closedByName,closedAt:raw.closedAt,
  documents:raw.documents.map((d,index)=>({index,name:d.name,size:d.size,mime:d.mime}))};
}
