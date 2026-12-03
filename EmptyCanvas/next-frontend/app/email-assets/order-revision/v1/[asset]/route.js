import { orderRevisionEmailAsset, orderRevisionEmailAssetNames } from "../../../../../lib/order-revision-email-assets.js";

// Public, versioned icons only. Compiled to static PNG responses by Next.js;
// there is no backend access or customer information in this route.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return orderRevisionEmailAssetNames.map(asset => ({ asset }));
}

export async function GET(_request, { params }) {
  const { asset } = await params;
  const png = orderRevisionEmailAsset(asset);
  if (!png) return new Response(null, { status: 404 });
  return new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
