import { redirect } from "next/navigation";
import { warehouseLegacyDestination } from "../../lib/warehouse-order-pages.mjs";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }) {
  redirect(warehouseLegacyDestination(await searchParams));
}
