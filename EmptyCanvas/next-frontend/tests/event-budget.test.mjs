import assert from "node:assert/strict";
import test from "node:test";
import { normalizeBudgetLines, budgetTotals, budgetAmount } from "../lib/event-budget.mjs";

const item = { category:"transport",name:"  نقل المعدات  ",planned:"1000.05",actual:"" };

test("budget quantizes EGP into exact whole piastres, blank actual is not zero",() => {
  const lines=normalizeBudgetLines([item,{...item,planned:"0.01",actual:"0"},{...item,planned:"0",actual:"20.10"}]);
  assert.equal(lines[0].name,"نقل المعدات");
  assert.equal(lines[0].actual,null);
  assert.equal(lines[1].actual,0);
  assert.deepEqual(budgetTotals(lines),{planned:100006,actual:2010,recorded:2});
  assert.equal(budgetAmount(100006),"1,000.06");
});

test("reject malformed money, unknown categories and blank item names",() => {
  for (const planned of ["","1e3","-1","1.001","100000000","9,500","NaN",5])
    assert.throws(() => normalizeBudgetLines([{...item,planned}]));
  for (const change of [{name:"  "},{category:"__proto__"},{name:"a\nb"},{actual:"-5"}])
    assert.throws(() => normalizeBudgetLines([{...item,...change}]));
  assert.throws(() => normalizeBudgetLines(Array(81).fill(item)));
});
