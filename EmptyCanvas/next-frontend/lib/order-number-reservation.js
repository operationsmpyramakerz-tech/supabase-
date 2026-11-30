import "server-only";
import {rpc} from "./supabase-rest";
export async function reserveOrderNumber(){
 const result=await rpc("erp_reserve_order_number_v1",{});
 if(result?.ok!==true||typeof result.number!=="string"||!/^[1-9][0-9]{0,9}$/.test(result.number)){
  throw Object.assign(new Error("Order number reservation is unavailable. Please check the Phase 5 SQL installation."),{status:503});
 }
 return Number(result.number);
}
