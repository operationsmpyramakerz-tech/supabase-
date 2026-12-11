import { redirect } from "next/navigation";

// Keep old bookmarks working without retaining the standalone settings page.
export default function RetiredApprovalSettingsPage() {
  redirect("/users-center");
}
