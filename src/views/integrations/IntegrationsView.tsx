import { Link } from "../../router";
import { StatusPage } from "./Status";
import { ImportPage } from "./Import";
import { DigestSettingsPage } from "../digests/DigestSettings";
import { AdSignalsSettingsPage } from "../adsignals/AdSignalsSettings";
import "./integrations.css";

// Asetukset-osio: integraatioiden tila (/asetukset) ja CSV-tuonti (/asetukset/tuonti).
export function IntegrationsView({ path }: { path: string }) {
  const tab = path.startsWith("/asetukset/tuonti") ? "tuonti" : path.startsWith("/asetukset/koosteet") ? "koosteet" : path.startsWith("/asetukset/mainosalustat") ? "mainosalustat" : "tila";
  return (
    <>
      <header className="page-head">
        <h1>Asetukset</h1>
        <div className="tabs">
          <Link to="/asetukset" className={`tab integ-tab ${tab === "tila" ? "tab-active" : ""}`}>Integraatiot</Link>
          <Link to="/asetukset/tuonti" className={`tab integ-tab ${tab === "tuonti" ? "tab-active" : ""}`}>Tuonti</Link>
          <Link to="/asetukset/koosteet" className={`tab integ-tab ${tab === "koosteet" ? "tab-active" : ""}`}>Koosteet</Link>
          <Link to="/asetukset/mainosalustat" className={`tab integ-tab ${tab === "mainosalustat" ? "tab-active" : ""}`}>Mainosalustat</Link>
        </div>
      </header>
      {tab === "tila" ? <StatusPage /> : tab === "koosteet" ? <DigestSettingsPage /> : tab === "mainosalustat" ? <AdSignalsSettingsPage /> : <ImportPage />}
    </>
  );
}
