import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  expenseDestinationColumns, expenseDestinationGroupKey, readExpenseDestinationEntries, expenseDestinationsForEdit,
} from "../lib/expense-destinations.mjs";

const sql=readFileSync(new URL("../sql/2026-12-09-expense-destinations-multiple-v1.sql", import.meta.url),"utf8");
const {PGlite}=await import(process.env.PGLITE_TEST_MODULE||"@electric-sql/pglite");

test("additive migration keeps old records; new multi-destination expenses survive read/edit and grouping",async()=>{
  const db=new PGlite();
  try {
    await db.exec(`CREATE TABLE public.expenses(id int PRIMARY KEY, destination_user_id text, destination_user_name text, cash_out numeric);
      INSERT INTO public.expenses VALUES (1,'old','Existing school',95), (2,null,'Manual, with comma',200);`);
    await db.exec(sql); await db.exec(sql);
    const entries=[{id:"a",name:"ACIC"},{id:null,name:"Library, Lab 2"},{id:"b",name:"Same name"}];
    const data=expenseDestinationColumns(entries);
    const insert=(id, values)=>db.query("INSERT INTO public.expenses(id,destination_user_id,destination_user_name,destination_entries,cash_out) VALUES ($1,$2,$3,$4,100)",[id,...values]);
    await insert(3,[data.destination_user_id,data.destination_user_name,data.destination_entries]);
    const rows=(await db.query("SELECT * FROM public.expenses ORDER BY id")).rows;
    const restored=rows.map(row=>({
      destinationUserId:row.destination_user_id,
      destinationUserName:row.destination_user_name,
      destinationEntries:readExpenseDestinationEntries(row.destination_entries,row.destination_user_id,row.destination_user_name),
    }));
    assert.equal(rows[1].cash_out,"200");
    assert.equal(rows[1].destination_entries,null);
    assert.equal(expenseDestinationsForEdit(restored[1],true).manualName,"Manual, with comma");
    assert.deepEqual(restored[2].destinationEntries,entries);
    assert.equal(expenseDestinationsForEdit(restored[2],true).manualName,"Library, Lab 2");
    assert.deepEqual(expenseDestinationGroupKey(restored[2]),expenseDestinationGroupKey({destinationEntries:entries.toReversed()}));
    assert.notDeepEqual(expenseDestinationGroupKey(restored[2]),expenseDestinationGroupKey({destinationEntries:[...entries.slice(0,2),{id:"other-id",name:"Same name"}]}));
    assert.deepEqual(readExpenseDestinationEntries(entries,null,"Overwritten by a legacy writer"),[]);
    await assert.rejects(insert(4,[null,"Invalid",{}]), /check constraint/);
    await assert.rejects(insert(5,[null,"Empty",[]]), /check constraint/);
  } finally {await db.close();}
});
