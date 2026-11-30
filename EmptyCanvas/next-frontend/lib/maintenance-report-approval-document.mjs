// Render from the EXACT persisted source returned by the trusted SQL adapter.
// Catalog lookups are deliberately excluded: prices, names and codes can
// change independently of the maintenance record. The pilot certifies facts
// in the technical logs, not live product prices or a financial obligation.
const clean=value=>typeof value==="string"?value.trim():"";
export function maintenanceReportPayload(document,serialize) {
 if(document?.reportKind!=="saved-maintenance-technical-report-v1"||
   !/^[1-9][0-9]{0,9}$/.test(document.orderNumber)||!Array.isArray(document.rows)||
   !document.rows.length||document.rows.length>100)return null;
 const seen=new Set(), logs=[];
 let createdAt=null,teamMember="";
 for(const row of document.rows) {
  if(!row||typeof row.id!=="string"||!row.id||seen.has(row.id)||
    row.order_number!==document.orderNumber||row.team_member_id!==document.sourceOwner||
    String(row.order_type).toLowerCase().replace(/[^a-z]/g,"")!=="requestmaintenance"||
    !Number.isFinite(Date.parse(row.notion_created_time)))return null;
  seen.add(row.id);
  const date=new Date(row.notion_created_time);
  if(!createdAt||date<createdAt)createdAt=date;
  const item=serialize(row);
  if(!teamMember)teamMember=clean(item.createdByName)||clean(document.sourceOwner);
  if(!Array.isArray(item.maintenanceLogs)||!item.maintenanceLogs.length||
    item.maintenanceLogs.length>30)return null;
  for(const [index,log] of item.maintenanceLogs.entries()) {
   if(!log||(!clean(log.actualIssueDescription)&&!clean(log.repairAction)&&!clean(log.resolutionMethod)&&
    !log.sparePartsNeededEntries?.length&&!log.sparePartsReplacedEntries?.length&&!log.maintenanceChecklist?.length))return null;
   if(log.loggedAt&&!Number.isFinite(Date.parse(log.loggedAt)))return null;
   const parts=entries=>{
    // Consolidate quantities for the same saved identifier/name. Preserve
    // different identifiers even if their display names coincide, because
    // the existing PDF renderer de-duplicates by idCode + name.
    const totals=new Map();
    for(const part of Array.isArray(entries)?entries:[]){
     const idCode=clean(part.id),name=clean(part.name)||idCode||"Spare part";
     const key=JSON.stringify([idCode,name.toLowerCase()]);
     const qty=Number(part.qty)||1;
     const count=totals.get(key);
     if(count)count.qty+=qty;else totals.set(key,{idCode,name,qty});
    }
    return [...totals.values()];
   };
   logs.push({component:item.productName,issueDescription:item.issueDescription||item.reason,
    serialNumber:log.serialNumber,actualIssueDescription:log.actualIssueDescription,repairAction:log.repairAction,
    resolutionMethod:log.resolutionMethod,sparePartsNeeded:parts(log.sparePartsNeededEntries),
    spareParts:parts(log.sparePartsReplacedEntries),maintenanceChecklist:log.maintenanceChecklist,
    loggedAt:log.loggedAt,technicianName:log.technicianName,
    logIndex:index,logLabel:index===0?"Log One":index===1?"Log Two":"Log "+(index+1)});
  }
 }
 if(!logs.length||logs.length>300)return null;
 return {orderId:"ORD-"+document.orderNumber,createdAt,teamMember,componentLogs:logs,
  sparePartColumns:["component","qty"],template:false};
}
