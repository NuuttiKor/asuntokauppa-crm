import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { fmtRelative } from "../../components/ui";

// ActiveCampaign → CRM: kaikkien yhteystietojen tuonti yhdellä napilla (Asetukset → Integraatiot, AC-kortti).
interface ListsResponse {
  configured: boolean;
  lists: { id: string; name: string; active_subscribers: number }[];
  total: number | null;
  imported: number;
  last_import: { started_at: string; finished_at: string; by: string; mode: string; list_id: string | null } | null;
  error?: string;
}
interface PageResult {
  created: number; updated: number; unchanged: number; skipped: number;
  processed: number; total: number; next_cursor: string | null; done: boolean; started_at: string;
}
type Totals = { created: number; updated: number; unchanged: number; skipped: number; processed: number };
const ZERO: Totals = { created: 0, updated: 0, unchanged: 0, skipped: 0, processed: 0 };
const n = (x: number) => x.toLocaleString("fi-FI");

export function AcImportBox() {
  const { me, toast } = useStore();
  const [info, setInfo] = useState<ListsResponse | null>(null);
  const [listId, setListId] = useState("");
  const [running, setRunning] = useState<null | "all" | "changed">(null);
  const [goal, setGoal] = useState(0);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const stop = useRef(false);

  const load = () => api.get<ListsResponse>("/integrations/activecampaign/lists").then(setInfo, (e) => setErr((e as Error).message));
  useEffect(() => { load(); return () => { stop.current = true; }; }, []);

  if (!info) return null;
  if (!info.configured) {
    return (
      <div className="integ-acimport">
        <b>Tuo ActiveCampaignin yhteystiedot CRM:ään</b>
        <p className="muted small">
          Nappi ilmestyy tähän, kun <code>AC_API_URL</code> ja <code>AC_API_KEY</code> on lisätty (ohje alla).
          Sillä välin voit viedä listan ActiveCampaignista: <b>Contacts → Export</b> ja tuoda CSV-tiedoston kohdasta
          <b> Asetukset → Tuonti → Henkilöt</b>.
        </p>
      </div>
    );
  }

  const run = async (mode: "all" | "changed") => {
    setErr(null); setRunning(mode); stop.current = false;
    setGoal(0);
    let acc = { ...ZERO };
    setTotals(acc);
    let cursor: string | null = null;
    let startedAt: string | undefined;
    try {
      for (let i = 0; i < 2000 && !stop.current; i++) {
        const r: PageResult = await api.post<PageResult>("/integrations/activecampaign/import", {
          mode, list_id: listId || null, cursor, started_at: startedAt,
        });
        if (i === 0) { startedAt = r.started_at; setGoal(r.total); } // ensimmäisen sivun total = koko joukko
        acc = { created: acc.created + r.created, updated: acc.updated + r.updated, unchanged: acc.unchanged + r.unchanged,
          skipped: acc.skipped + r.skipped, processed: acc.processed + r.processed };
        setTotals(acc);
        if (r.done || !r.next_cursor) break;
        cursor = r.next_cursor;
      }
      if (!stop.current) toast(`Tuonti valmis: ${n(acc.created)} uutta, ${n(acc.updated)} päivitettyä`);
      load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRunning(null);
    }
  };

  const pct = goal ? Math.min(100, Math.round(((totals?.processed ?? 0) / goal) * 100)) : 0;
  const isAdmin = !!me?.is_admin;

  return (
    <div className="integ-acimport">
      <b>Tuo ActiveCampaignin yhteystiedot CRM:ään</b>
      <p className="muted small">
        Tuo henkilöt nimineen, sähköposteineen, puhelinnumeroineen, listoineen ja tunnisteineen. Jo CRM:ssä olevat
        yhdistetään sähköpostin tai puhelinnumeron perusteella, joten tuplia ei synny, eikä olemassa olevia tietoja
        ylikirjoiteta. Markkinointilupa seuraa ActiveCampaignin tilausta. Tuonnin voi ajaa uudelleen milloin vain.
      </p>
      {info.error && <div className="integ-errorbox"><b>Yhteys ActiveCampaigniin ei toiminut</b><span>{info.error}</span></div>}
      <div className="integ-acimport-row">
        <select value={listId} onChange={(e) => setListId(e.target.value)} disabled={!!running || !isAdmin} aria-label="Mitä tuodaan">
          <option value="">Kaikki yhteystiedot{info.total != null ? ` (${n(info.total)})` : ""}</option>
          {info.lists.map((l) => <option key={l.id} value={l.id}>Lista: {l.name} ({n(l.active_subscribers)} tilaajaa)</option>)}
        </select>
        <button className="btn btn-primary" disabled={!!running || !isAdmin} onClick={() => run("all")}>
          {running === "all" ? "Tuodaan…" : info.last_import ? "Tuo kaikki uudelleen" : "Tuo nyt"}
        </button>
        {info.last_import && (
          <button className="btn" disabled={!!running || !isAdmin} onClick={() => run("changed")}>
            {running === "changed" ? "Päivitetään…" : "Päivitä muuttuneet"}
          </button>
        )}
        {running && <button className="btn btn-small" onClick={() => { stop.current = true; }}>Keskeytä</button>}
      </div>
      {!isAdmin && <p className="muted small">Tuonnin voi tehdä ylläpitäjä.</p>}
      {totals && (
        <div className="integ-acimport-progress" aria-live="polite">
          {running && goal > 0 && <div className="integ-bar"><span style={{ width: `${pct}%` }} /></div>}
          <span className="small">
            Käyty läpi {n(totals.processed)}{goal ? ` / ${n(goal)}` : ""} · uusia {n(totals.created)} · päivitettyjä {n(totals.updated)}
            {" "}· ennallaan {n(totals.unchanged)}{totals.skipped ? ` · ohitettu ${n(totals.skipped)} (ei sähköpostia eikä puhelinta)` : ""}
          </span>
        </div>
      )}
      {err && <div className="integ-errorbox"><b>Tuonti keskeytyi</b><span>{err}. Paina nappia uudelleen: jo tuodut ohitetaan.</span></div>}
      <span className="muted small">
        CRM:ssä ActiveCampaignista tuotuja: {n(info.imported)}
        {info.last_import && <> · viimeisin tuonti {fmtRelative(info.last_import.finished_at)} ({info.last_import.by})</>}
      </span>
    </div>
  );
}
