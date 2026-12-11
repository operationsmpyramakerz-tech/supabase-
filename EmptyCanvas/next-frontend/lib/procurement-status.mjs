export const PROCUREMENT_TABS = Object.freeze([
  { key:"not_started", label:"Not Started", icon:"pause-circle" },
  { key:"purchased", label:"Purchased", icon:"truck" },
  { key:"delivered", label:"Delivered", icon:"check-circle" },
  { key:"archive", label:"Archive", icon:"archive" },
]);
const styles = {
  not_started: ["#FEF3C7","#92400E","#FDE68A"],
  purchased: ["#DBEAFE","#1D4ED8","#BFDBFE"],
  delivered: ["#D1FAE5","#065F46","#A7F3D0"],
  archive: ["#EDE9FE","#5B21B6","#DDD6FE"],
};
export function procurementCardState(state) {
  const [bg,fg,border] = styles[state] || styles.not_started;
  return {label:PROCUREMENT_TABS.find(tab=>tab.key===state)?.label || "Not Started",
    style:{"--tag-bg":bg,"--tag-fg":fg,"--tag-border":border}};
}

export const PROCUREMENT_SORT_OPTIONS = Object.freeze([
  {value:"original",title:"Original order",note:"Show components in their original order."},
  {value:"name-asc",title:"Name A–Z",note:"Sort by component name."},
  {value:"name-desc",title:"Name Z–A",note:"Sort by component name in reverse."},
  {value:"qty-desc",title:"Quantity: highest first",note:"Sort by the quantity shown in this tab."},
]);
const byName = new Intl.Collator("en", { numeric:true, sensitivity:"base" });
export function sortProcurementItems(items, sortMode) {
  if (sortMode === "name-asc" || sortMode === "name-desc") {
    return items.slice().sort((a,b)=>byName.compare(a.name,b.name)*(sortMode==="name-asc" ? 1 : -1));
  }
  if (sortMode === "qty-desc") return items.slice().sort((a,b)=>Number(b.qty)-Number(a.qty)||byName.compare(a.name,b.name));
  return items;
}
export const PROCUREMENT_EXPORT_COLUMNS = Object.freeze([
  ["idCode","ID Code"],["component","Component"],["qty","Quantity"],["link","Component link"],
]);
export const PROCUREMENT_DEFAULT_COLUMNS = Object.freeze(["idCode","component","qty"]);
export function procurementExportColumns(columns) {
  const allowed = new Set(PROCUREMENT_EXPORT_COLUMNS.map(([key])=>key));
  const selected = Array.isArray(columns) ? columns.filter(key=>allowed.has(key)) : [];
  return selected.length ? [...new Set(["component",...selected])] : [...PROCUREMENT_DEFAULT_COLUMNS];
}
