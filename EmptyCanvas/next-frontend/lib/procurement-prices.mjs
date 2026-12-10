const egp = new Intl.NumberFormat("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const procurementMoney = value => "EGP " + egp.format(value);
export function procurementUnitPrice(prices, id) {
  const value = prices?.[id];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
export function procurementGrandTotal(items, prices) {
  if (!items.length || !prices) return null;
  let cents = 0;
  for (const item of items) {
    const unit = procurementUnitPrice(prices, item.id);
    const qty = Number(item.qty);
    if (unit === null || !Number.isFinite(qty) || qty <= 0) return null;
    cents += Math.round((unit * qty + Number.EPSILON) * 100);
  }
  return cents / 100;
}
