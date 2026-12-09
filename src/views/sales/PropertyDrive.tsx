// Kohteen kuvat ja asiakirjat Drive-kansiosta sekä puuttuvien asiakirjojen tarkistuslista.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { fmtDate, fmtRelative } from "../../components/ui";
import { useApiData } from "../../leadsStore";
import type { DocStatus, DriveFile, PropertyDriveData } from "../../../shared/sales";

const fileUrl = (pid: number, f: DriveFile, mode: "thumb" | "content") => `/api/sales/drive/file/${pid}/${encodeURIComponent(f.file_id)}/${mode}`;
const fmtSize = (n: number | null) => (n == null ? "" : n > 1e6 ? `${(n / 1e6).toLocaleString("fi-FI", { maximumFractionDigits: 1 })} Mt` : `${Math.max(1, Math.round(n / 1e3))} kt`);
const ext = (f: DriveFile) => (f.mime_type?.includes("pdf") ? "PDF" : f.mime_type?.includes("document") ? "DOC" : f.mime_type?.includes("sheet") ? "XLS" : (f.name.split(".").pop() ?? "").slice(0, 4).toUpperCase() || "TIED");

const STATE_LABEL: Record<DocStatus["state"], string> = { ok: "Löytyy", vanha: "Vanha", puuttuu: "Puuttuu", ei_tarvita: "Ei tarvita", kuitattu: "Kuitattu" };

export function PropertyDrive({ propertyId, driveUrl }: { propertyId: number; driveUrl: string | null }) {
  const { me, userName, toast } = useStore();
  const { data, setData } = useApiData<PropertyDriveData>(`/sales/drive/property/${propertyId}`);
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  const [allImages, setAllImages] = useState(false);
  const [allDocs, setAllDocs] = useState(false);
  if (!data) return null;

  const refresh = async () => {
    setBusy(true);
    try { setData(await api.get<PropertyDriveData>(`/sales/drive/property/${propertyId}?refresh=1`)); toast("Drive-kansio päivitetty"); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const mark = async (key: string, status: "ok" | "ei_tarvita" | null) => {
    try { setData(await api.patch<PropertyDriveData>(`/sales/drive/property/${propertyId}/docs/${key}`, { status })); }
    catch (e) { toast((e as Error).message); }
  };

  const images = allImages ? data.images : data.images.slice(0, 8);
  const docs = allDocs ? data.documents : data.documents.slice(0, 8);
  const problem = data.checklist.filter((d) => d.state === "puuttuu" || d.state === "vanha");

  return (
    <section className="sl-box">
      <div className="section-head">
        <h3 className="section-title">Kuvat ja asiakirjat</h3>
        <div className="sl-actions">
          {driveUrl && <a className="btn btn-small" href={driveUrl} target="_blank" rel="noreferrer"><Icon name="folder" size={12} />Avaa Drivessä</a>}
          {data.configured && (data.folder_id || data.root_set) && <button className="btn btn-small" onClick={refresh} disabled={busy}>{busy ? "Haetaan…" : "Päivitä"}</button>}
        </div>
      </div>

      {!data.folder_id && !data.error && <p className="muted small">{data.root_set
        ? "Kohteen kansiota ei vielä löytynyt Driven pääkansiosta. Tarkista, että kansion nimessä on kohteen osoite, tai lisää linkki käsin (kohta Drive-kansio)."
        : <>Lisää kohteelle Drive-kansion linkki (kohta Drive-kansio), tai aseta kohteiden pääkansio{me?.is_admin || me?.role === "johto" ? <> sivulla <Link to="/asetukset/drive" className="sl-link">Asetukset › Google Drive</Link></> : ""}, niin CRM löytää kansiot osoitteella.</>}</p>}
      {data.folder_id && !data.configured && (
        <p className="sl-note">Drive-yhteyttä ei ole vielä otettu käyttöön, joten tiedostoja ei voi näyttää täällä.{me?.is_admin ? <> Ohjeet: <Link to="/asetukset/drive" className="sl-link">Asetukset › Google Drive</Link>.</> : " Pyydä ylläpitäjää ottamaan se käyttöön."} Asiakirjat voi silti kuitata alla käsin.</p>
      )}
      {data.error && <p className="sl-note sl-note-warn">{data.error}{data.service_email && <> Jaa kansio osoitteelle <code>{data.service_email}</code> (Lukija).</>}</p>}

      {images.length > 0 && (
        <>
          <div className="sl-gallery">
            {images.map((f, i) => (
              <button key={f.file_id} className="sl-gimg" onClick={() => setViewer(i)} title={f.name}>
                {f.has_thumbnail ? <img src={fileUrl(propertyId, f, "thumb")} alt={f.name} loading="lazy" /> : <span className="sl-thumb-ph">{f.name}</span>}
              </button>
            ))}
          </div>
          {data.images.length > 8 && <button className="btn btn-small" onClick={() => setAllImages(!allImages)}>{allImages ? "Näytä vähemmän" : `Kaikki ${data.images.length} kuvaa`}</button>}
        </>
      )}

      <div className={`sl-docs-grid ${docs.length ? "" : "sl-docs-one"}`}>
        <div>
          <div className="sl-subhead">Asiakirjat {problem.length ? <span className="sl-miss-count">{problem.length} puuttuu tai vanhentunut</span> : <span className="sl-ok-pill">Kaikki kunnossa</span>}</div>
          <ul className="sl-checklist">
            {data.checklist.map((d) => (
              <li key={d.key} className={`sl-doc sl-doc-${d.state}`}>
                <span className="sl-doc-icon" aria-hidden>{d.state === "ok" || d.state === "kuitattu" ? "✓" : d.state === "ei_tarvita" ? "–" : "!"}</span>
                <div className="sl-doc-body">
                  <div>
                    {d.file?.web_url ? <a href={d.file.web_url} target="_blank" rel="noreferrer" className="sl-link">{d.label}</a> : d.label}
                    <span className={`sl-doc-state sl-doc-state-${d.state}`}>{STATE_LABEL[d.state]}</span>
                  </div>
                  {d.file && <div className="muted small">{d.file.name} · {fmtDate(d.file.modified_at)}</div>}
                  {d.hint && d.state !== "ok" && <div className="muted small">{d.hint}</div>}
                  {(d.state === "kuitattu" || d.state === "ei_tarvita") && d.updated_by && <div className="muted small">Merkinnyt {userName(d.updated_by)}</div>}
                </div>
                <div className="sl-doc-actions">
                  {(d.state === "puuttuu" || d.state === "vanha") && <>
                    <button className="btn btn-small" onClick={() => mark(d.key, "ok")} title="Asiakirja on olemassa muualla">Kunnossa</button>
                    <button className="btn btn-small" onClick={() => mark(d.key, "ei_tarvita")}>Ei tarvita</button>
                  </>}
                  {(d.state === "kuitattu" || d.state === "ei_tarvita") && <button className="link-btn small" onClick={() => mark(d.key, null)}>Peru</button>}
                </div>
              </li>
            ))}
          </ul>
          <p className="muted small">{data.kind === "osake" ? "Asunto-osakkeen" : "Kiinteistön"} asiakirjat haetaan ensisijaisesti kohdekansion alikansiosta "asiakirjat". Tiedosto tunnistetaan nimestä (esim. "Isännöitsijäntodistus 2026.pdf") tai asiakirjat-kansion alikansiosta (esim. asiakirjat › PTS).</p>
        </div>
        {docs.length > 0 && (
          <div>
            <div className="sl-subhead">Kansion tiedostot ({data.documents.length})</div>
            <ul className="sl-files">
              {docs.map((f) => (
                <li key={f.file_id}>
                  <span className="sl-ext">{ext(f)}</span>
                  <a href={f.web_url ?? "#"} target="_blank" rel="noreferrer" className="sl-link sl-file-name">{f.name}</a>
                  <span className="muted small">{[f.folder, fmtSize(f.size), fmtDate(f.modified_at)].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
            {data.documents.length > 8 && <button className="btn btn-small" onClick={() => setAllDocs(!allDocs)}>{allDocs ? "Näytä vähemmän" : `Kaikki ${data.documents.length}`}</button>}
          </div>
        )}
      </div>
      {data.synced_at && data.configured && <div className="muted small">Haettu Drivesta {fmtRelative(data.synced_at)}</div>}

      {viewer != null && data.images[viewer] && (
        <div className="sl-viewer" onClick={() => setViewer(null)} role="dialog" aria-label="Kuva">
          <img src={fileUrl(propertyId, data.images[viewer], "content")} alt={data.images[viewer].name} onClick={(e) => e.stopPropagation()} />
          <div className="sl-viewer-bar" onClick={(e) => e.stopPropagation()}>
            <button className="btn btn-small" disabled={viewer === 0} onClick={() => setViewer(viewer - 1)}>‹ Edellinen</button>
            <span>{viewer + 1} / {data.images.length} · {data.images[viewer].name}</span>
            <button className="btn btn-small" disabled={viewer >= data.images.length - 1} onClick={() => setViewer(viewer + 1)}>Seuraava ›</button>
            <button className="btn btn-small" onClick={() => setViewer(null)}>Sulje</button>
          </div>
        </div>
      )}
    </section>
  );
}
