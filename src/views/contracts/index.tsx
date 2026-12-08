import { match } from "../../router";
import { EmptyState } from "../../components/ui";
import { ContractsList, PropertyContracts } from "./ContractsList";
import { ContractEditor } from "./ContractEditor";
import { TemplateEditor, TemplatesList } from "./Templates";
import { contractHref, describeContractActivity } from "./common";

export { PropertyContracts, contractHref, describeContractActivity };

/** Kauppakirjojen sivut polussa /kauppakirjat. */
export function ContractsRoutes({ path }: { path: string }) {
  let m: Record<string, string> | null;
  if (path === "/kauppakirjat") return <ContractsList />;
  if (path === "/kauppakirjat/pohjat") return <TemplatesList />;
  if ((m = match("/kauppakirjat/pohjat/:id", path))) return <TemplateEditor key={m.id} id={Number(m.id)} />;
  if ((m = match("/kauppakirjat/:id", path))) return <ContractEditor key={m.id} id={Number(m.id)} />;
  return <EmptyState title="Sivua ei löytynyt" />;
}
