import { notificationEmailAsset, notificationEmailAssetNames } from "../../../../../lib/notification-email-assets.js";

// Public, immutable, versioned static brand assets; no data lookups or tracking.
export const dynamic = "force-static";
export const dynamicParams = false;
export function generateStaticParams() {
  return notificationEmailAssetNames.map(asset => ({ asset }));
}
export async function GET(_request, { params }) {
  const { asset } = await params;
  const png = notificationEmailAsset(asset);
  if (!png) return new Response(null, { status: 404 });
  return new Response(png, { headers: {
    "Content-Type": "image/png",
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  } });
}
