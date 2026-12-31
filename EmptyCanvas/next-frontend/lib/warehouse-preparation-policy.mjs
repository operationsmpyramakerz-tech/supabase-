// Keep each tab a quantity slice without changing the source component IDs.
export const PREPARATION_FIELDS = Object.freeze({
  preparing:"toPrepareQty", ready:"readyQty", collected:"collectedQty",
});
export function warehouseTabOrder(order, tab) {
  const field=PREPARATION_FIELDS[tab];
  if(!order?.managedPreparation || !field) return order;
  const items=order.items.filter(item=>Number(item[field])>0).map(item=>({
    ...item, qty:(Number(item.qty)<0?-1:1)*Number(item[field]),
  }));
  return {...order,state:tab,items};
}
// Every line must be explicitly assessed; zero is an intentional decision.
export function availabilityQuantities(items,draft) {
  if (!Array.isArray(items) || !items.length || new Set(items.map(item=>String(item.id))).size!==items.length) return null;
  const values=Object.create(null);
  for(const item of items) {
    const raw=draft[String(item.id)];
    if(raw==null || String(raw).trim()==="") return null;
    const limit=Math.abs(Number(item.qty)), n=Number(raw);
    if(!Number.isFinite(n)||!Number.isFinite(limit)||n<0||n>limit||n>1e9||Math.abs(n*1e6-Math.round(n*1e6))>1e-5) return null;
    values[String(item.id)]=n;
  }
  return values;
}
export function preparationQuantities(items, draft) {
  const values=Object.create(null);
  for(const item of items) {
    const raw=draft[String(item.id)];
    if(raw==null || raw==="") continue;
    const n=Number(raw), limit=Number(item.toPrepareQty);
    if(!Number.isFinite(n)||n<0||n>limit||n>1e9||Math.abs(n*1e6-Math.round(n*1e6))>1e-5) return null;
    if(n>0) values[String(item.id)]=n;
  }
  return values;
}
