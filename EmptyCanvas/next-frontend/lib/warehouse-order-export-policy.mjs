// Warehouse exports only contain fulfillment information. Keep financial
// fields out of both the column picker and the server PDF/XLSX renderer.
export const WAREHOUSE_EXPORT_COLUMN_OPTIONS = Object.freeze([
  ["idCode", "ID Code"], ["component", "Component"], ["qty", "Quantity"],
  ["reason", "Reason"], ["link", "Component link"],
]);
export const WAREHOUSE_EXPORT_DEFAULT_COLUMNS = Object.freeze(["idCode", "component", "qty"]);
export function warehouseExportColumns(columns) {
  const allowed = new Set(WAREHOUSE_EXPORT_COLUMN_OPTIONS.map(([key]) => key));
  const selected = Array.isArray(columns) ? columns.filter(key => allowed.has(key)) : [];
  // Never pass an empty array: the general renderer restores cost columns
  // when it receives no valid selection.
  return selected.length ? [...new Set(["component", ...selected])] : [...WAREHOUSE_EXPORT_DEFAULT_COLUMNS];
}
