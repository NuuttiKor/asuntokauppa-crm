import { Link } from "../../router";
import { StatusPage } from "./Status";
import { ImportPage } from "./Import";
import "./integrations.css";

// Asetukset-osio: integraatioiden tila (/asetukset) ja CSV-tuonti (/asetukset/tuonti).
export function IntegrationsView({ path }: { path: string }) {
  const tab = path.startsWith("/asetukset/tuonti") ? "tuonti" : "tila";
  return (
    <>
      <header className="page-head">
        <h1>Asetukset</h1>
        <div className="tabs">
          <Link to="/asetukset" className={`tab integ-tab ${tab === "tila" ? "tab-active" : ""}`}>Integraatiot</Link>
          <Link to="/asetukset/tuonti" className={`tab integ-tab ${tab === "tuonti" ? "tab-active" : ""}`}>Tuonti</Link>
        </div>
      </header>
      {tab === "tila" ? <StatusPage /> : <ImportPage />}
    </>
  );
}
