import RevisionEditEntry from "../../../components/orders/RevisionEditEntry";
import { parseOrderRevisionLink } from "../../../lib/order-revision-link.mjs";

export const dynamic = "force-dynamic";

export default async function OrderRevisionEntryPage({ searchParams }) {
  const link = parseOrderRevisionLink(await Promise.resolve(searchParams || {}));
  return <RevisionEditEntry key={link ? `${link.order}:${link.type}:${link.revision}` : "invalid"} link={link} />;
}
