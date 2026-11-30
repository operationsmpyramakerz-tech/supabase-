import "server-only";
import { rpc } from "./supabase-rest";
import { verifyAccountPassword } from "./account-direct";
import { createSignatureAccountService } from "./signature-account-policy.mjs";

const service = createSignatureAccountService({ rpc, verifyAccountPassword });
export const loadOwnSignature = service.loadOwnSignature;
export const saveOwnSignature = service.saveOwnSignature;
