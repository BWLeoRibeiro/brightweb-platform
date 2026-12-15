import { AccessDenied } from "../../components/access-denied";
import { resolveOperator } from "../../lib/operations/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

// core-auth sends users without a dashboard role (or without a profile) here.
export default async function AccountPage() {
  const operator = await resolveOperator();
  if (operator.status === 200) redirect("/overview");
  if (operator.status === 401) redirect("/login");
  return (
    <AccessDenied
      title="Sem acesso a Operações"
      message={operator.status === 409 ? "A sua conta não tem perfil BrightWeb." : operator.status === 503 ? "Não foi possível validar o acesso. Tente novamente." : "Operações é exclusivo de administradores BrightWeb."}
      email={operator.email}
    />
  );
}
