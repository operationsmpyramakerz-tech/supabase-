import test from "node:test";
import assert from "node:assert/strict";
import {handoffDisplayState,handoffDisplayLabel} from "../lib/order-handoff-view.mjs";

test("Accounts reflects its approval while Warehouse retains fulfillment state",()=>{
  assert.equal(handoffDisplayLabel("pending_accounts","accounts"),"Pending Accounts");
  for(const state of ["preparing","ready","collected"]){
    assert.equal(handoffDisplayState(state,"accounts"),"approved");
    assert.equal(handoffDisplayLabel(state,"accounts"),"Approved");
  }
  assert.equal(handoffDisplayState("collected","warehouse"),"collected");
  assert.equal(handoffDisplayLabel("collected","warehouse"),"Collected");
  assert.equal(handoffDisplayLabel("preparing","warehouse"),"Preparing in Warehouse");
  assert.equal(handoffDisplayLabel("ready","warehouse"),"Ready for Pickup");
});
