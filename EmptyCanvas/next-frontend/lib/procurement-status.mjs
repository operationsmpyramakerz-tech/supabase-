export const PROCUREMENT_TABS = Object.freeze([
  { key:"not_started", label:"Not Started", icon:"pause-circle" },
  { key:"purchased", label:"Purchased", icon:"truck" },
  { key:"delivered", label:"Delivered", icon:"check-circle" },
]);
const styles = {
  not_started: ["#FEF3C7","#92400E","#FDE68A"],
  purchased: ["#DBEAFE","#1D4ED8","#BFDBFE"],
  delivered: ["#D1FAE5","#065F46","#A7F3D0"],
};
export function procurementCardState(state) {
  const [bg,fg,border] = styles[state] || styles.not_started;
  return {label:PROCUREMENT_TABS.find(tab=>tab.key===state)?.label || "Not Started",
    style:{"--tag-bg":bg,"--tag-fg":fg,"--tag-border":border}};
}
