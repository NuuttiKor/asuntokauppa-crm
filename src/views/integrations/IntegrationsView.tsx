import { Link } from "../../router";
import { StatusPage } from "./Status";
import { ImportPage } from "./Import";
import { DigestSettingsPage } from "../digests/DigestSettings";
import { AdSignalsSettingsPage } from "../adsignals/AdSignalsSettings";
import { PortalSettingsPage } from "../portals/PortalSettings";
import { EmailQualityPage } from "../leads/EmailQuality";
import { TeamView } from "../Team";
import { DocumentsTab } from "../sales";
import "./integrations.css";

// Asetukset-osio: integraatioiden tila (/asetukset) ja CSV-tuonti (/asetukset/tuonti).
const TABS = [
  { key: "tila", to: "/asetukset", label: "Integraatiot" },
  { key: "tuonti", to: "/asetukset/tuonti", label: "Tuonti" },
  { key: "drive", to: "/asetukset/drive", label: "Google Drive" },
  { key: "koosteet", to: "/asetukset/koosteet", label: "Koosteet" },
  { key: "mainosalustat", to: "/asetukset/mainosalustat", label: "Mainosalustat" },
  { key: "portaalit", to: "/asetukset/portaalit", label: "Portaalit" },
  { key: "roskaposti", to: "/asetukset/roskaposti", label: "Roskapostisuoja" },
  { key: "tiimi", to: "/asetukset/tiimi", label: "Tiimi" },
] as const;

// Asetukset-osio: integraatiot, tuonti, Drive, koosteet, mainosalustat, portaalit, roskapostisuoja ja tiimi.
export function IntegrationsView({ path }: { path: string }) {
  const tab = TABS.find((t) => t.key !== "tila" && path.startsWith(t.to))?.key ?? "tila";
  return (
    <>
      <header className="page-head">
        <h1>Asetukset</h1>
        <div className="tabs tabs-scroll">
          {TABS.map((t) => <Link key={t.key} to={t.to} className={`tab integ-tab ${tab === t.key ? "tab-active" : ""}`}>{t.label}</Link>)}
        </div>
      </header>
      {tab === "tila" ? <StatusPage /> : tab === "roskaposti" ? <EmailQualityPage /> : tab === "koosteet" ? <DigestSettingsPage />
        : tab === "mainosalustat" ? <AdSignalsSettingsPage /> : tab === "portaalit" ? <PortalSettingsPage /> : tab === "tiimi" ? <div className="embed-nohead"><TeamView /></div>
        : tab === "drive" ? <div className="sl-page"><DocumentsTab /></div> : <ImportPage />}
    </>
  );
}
