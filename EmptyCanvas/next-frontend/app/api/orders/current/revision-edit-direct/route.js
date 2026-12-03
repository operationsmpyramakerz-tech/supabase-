import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../../lib/products-auth";
import { initializeReturnedOrderRevisionDirect } from "../../../../../lib/shopping-cart-order-service";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const noStore = (payload, status = 200) => NextResponse.json(payload, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function POST(request) {
  const gate = await getDirectAccountGate(["Current Orders"]);
  if (!gate.ok) return noStore({ error: gate.error || "Authentication required." }, gate.status || 503);
  const link = await request.json().catch(() => null);
  try {
    const result = await initializeReturnedOrderRevisionDirect({ account: gate.account, link: link || {} });
    return result ? noStore(result) : noStore({ error: "Order revision is temporarily unavailable." }, 503);
  } catch (error) {
    if (error?.code === "DIRECT_SHOPPING_CART_ORDER_FAILED") {
      return noStore({ error: error.message }, Number(error.status) || 500);
    }
    console.error("[order-revision] direct edit initialization failed");
    return noStore({ error: "The order could not be opened. Please try again." }, 500);
  }
}
