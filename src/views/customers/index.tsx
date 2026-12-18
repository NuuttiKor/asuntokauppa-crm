// Asiakkaat: kaikki ihmiset yhdessä osiossa. Henkilöt, myyntiputki (liidit), puhelut, ostaneet ja hakuvahdit
// ovat saman osion näkymiä; henkilön sivulla näkyy kaikki häneen liittyvä.
import { SectionShell } from "../../components/SectionShell";
import { useCallsCount } from "../../leadsStore";
import { ContactsView } from "../leads/ContactsView";
import { LeadsView } from "../leads/LeadsView";
import { CallsView } from "../leads/CallsView";
import { BuyersTab } from "../sales/Buyers";
import { AlertsTab } from "../alerts";
import { ApplicantsView } from "../rentals";
import { PortalTab } from "../portal";

export function CustomersView({ path, onNewLead }: { path: string; onNewLead: () => void }) {
  const callsCount = useCallsCount();
  const tabs = [
    { to: "/asiakkaat", label: "Henkilöt" },
    { to: "/asiakkaat/putki", label: "Myyntiputki" },
    { to: "/asiakkaat/puhelut", label: "Puhelut", count: callsCount || null },
    { to: "/asiakkaat/ostaneet", label: "Ostaneet" },
    { to: "/asiakkaat/hakuvahdit", label: "Hakuvahdit" },
    { to: "/asiakkaat/vuokralaiset", label: "Vuokralaiset" },
    { to: "/asiakkaat/oma-salkku", label: "Oma salkku" },
  ];
  const sub = path.split("/")[2] ?? "";
  return (
    <SectionShell title="Asiakkaat" tabs={tabs} path={path}>
      {sub === "" && <ContactsView />}
      {sub === "putki" && <LeadsView onNew={onNewLead} />}
      {sub === "puhelut" && <CallsView />}
      {sub === "ostaneet" && <div className="sl-page"><BuyersTab /></div>}
      {sub === "hakuvahdit" && <div className="sl-page"><AlertsTab /></div>}
      {sub === "vuokralaiset" && <ApplicantsView />}
      {sub === "oma-salkku" && <div className="sl-page"><PortalTab /></div>}
    </SectionShell>
  );
}
