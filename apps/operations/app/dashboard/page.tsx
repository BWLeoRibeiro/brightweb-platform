import { redirect } from "next/navigation";

// core-auth sends staff and admins to /dashboard after sign-in.
export default function DashboardRedirect() {
  redirect("/overview");
}
