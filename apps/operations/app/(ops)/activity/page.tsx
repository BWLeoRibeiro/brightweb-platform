import { ActivityList } from "../../../components/activity-list";
import { PageHeader } from "../../../components/ops-ui";
import { getSnapshot } from "../../../lib/operations/server";

export const metadata = { title: "Atividade" };

export default async function ActivityPage() {
  const snapshot = await getSnapshot();
  return (
    <>
      <PageHeader title="Atividade" description="Eventos observados no GitHub e ações de operadores. As ações de operador ficam em memória do servidor e perdem-se ao reiniciar." />
      <ActivityList events={snapshot.activity.slice(0, 200)} now={new Date(snapshot.generatedAt)} />
    </>
  );
}
