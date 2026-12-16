export const BUDGET_CATEGORIES = {
  team: "Event Team", stations: "Stations", materials: "Materials",
  transport: "Transport", marketing: "Marketing", other: "Other",
};
export const MAX_BUDGET_LINES = 80;

function amount(value, optional) {
  if (optional && value === "") return null;
  if (typeof value !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) {
    throw new Error("Enter an EGP amount with no more than two decimal places.");
  }
  const [pounds, fraction = ""] = value.split(".");
  return Number(pounds) * 100 + Number(fraction.padEnd(2, "0"));
}

export function normalizeBudgetLines(lines) {
  if (!Array.isArray(lines) || lines.length > MAX_BUDGET_LINES) throw new Error("Use up to 80 budget items.");
  return lines.map(line => {
    const category = line?.category;
    const name = typeof line?.name === "string" ? line.name.trim() : "";
    if (!Object.hasOwn(BUDGET_CATEGORIES, category) || !name || [...name].length > 120 || /\p{Cc}/u.test(name)) {
      throw new Error("Choose a category and enter an item name (up to 120 characters).");
    }
    return { category, name, planned: amount(line.planned, false), actual: amount(line.actual ?? "", true) };
  });
}

export function budgetTotals(lines) {
  return lines.reduce((totals, line) => ({
    planned: totals.planned + line.planned,
    actual: totals.actual + (line.actual ?? 0),
    recorded: totals.recorded + Number(line.actual !== null),
  }), { planned:0, actual:0, recorded:0 });
}

const egp = new Intl.NumberFormat("en-GB", {minimumFractionDigits:2,maximumFractionDigits:2});
export const budgetAmount = piastres => egp.format(piastres / 100);
