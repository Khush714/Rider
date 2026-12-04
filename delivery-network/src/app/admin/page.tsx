import AdminApp from "@/components/admin/AdminApp";

export const metadata = { title: "Savour Delivery Operations" };

export default function Page() {
  return <AdminApp loginDisabled={process.env.ADMIN_LOGIN_DISABLED === "true"} />;
}
