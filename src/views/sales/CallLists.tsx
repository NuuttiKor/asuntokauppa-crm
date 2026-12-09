// Soittolistat: hinnanlaskun tai uuden kohteen jälkeen tärkeysjärjestyksessä ne, joille kannattaa soittaa.
// - Myynti › Soittolista: omat tai koko tiimin avoimet listat
// - Etusivu: soitettavat tänään
// - Kohteen sivu: kohteen lista, "Tee soittolista" ja aiemmat listat
// Tehty puhelinta varten: iso Soita-nappi, tulos yhdellä napautuksella, kirjaus tekijän nimellä.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { Modal, fmtDate, fmtEur } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import { LIcon, fmtPhone } from "../leads/common";
import {
  CALL_LIST_REASON_LABELS, ITEM_STATUS_LABELS, MAX_ATTEMPTS, PRIORITY_LABELS, SIGNAL_LABELS,
  callScript, callSms, priceDropText, priorityOf,
  type CallItem, type CallList, type CallListsData, type Outcome,
} from "../../../shared/callLists";
import { Field, todayIso, useToastError } from "./common";
import "./calllists.css";

const personName = (x: { name: string | null; email: string | null; phone: string | null }) => x.name || x.email || fmtPhone(x.phone) || "Nimetön";
const addDaysIso = (n: number) => { const d = new Date(todayIso() + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

// ---------------------------------------------------------------------------
// Tuloksen kirjaus
// ---------------------------------------------------------------------------

type ModalOutcome = Extract<Outcome, "kiinnostunut" | "ei_kiinnostunut" | "myohemmin" | "ohita">;
const MODAL_TITLES: Record<ModalOutcome, string> = {
  kiinnostunut: "Kiinnostunut", ei_kiinnostunut: "Ei kiinnostunut", myohemmin: "Soita myöhemmin", ohita: "Ohita",
};
const QUICK_NOTES: Partial<Record<ModalOutcome, string[]>> = {
  ei_kiinnostunut: ["Hinta liian korkea", "Sijainti ei sovi", "Ostanut jo asunnon", "Ei ajankohtainen nyt", "Ei halua yhteydenottoja"],
  ohita: ["Ei puhelinnumeroa", "Tuttu, hoidan muuta kautta", "Ei sovi tälle kohteelle"],
  kiinnostunut: ["Tulee yleisesittelyyn", "Haluaa yksityisnäytön", "Harkitsee tarjousta", "Lähetän lisätietoja"],
};

function ResultModal({ item, outcome, onClose, onDone }: { item: CallItem; outcome: ModalOutcome; onClose: () => void; onDone: () => void }) {
  const { toast } = useStore();
  const err = useToastError();
  const [note, setNote] = useState("");
  const [nextAction, setNextAction] = useState("Sovi näyttö");
  const [date, setDate] = useState(addDaysIso(1));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/sales/calllists/items/${item.id}/result`, {
        outcome, note: note || null,
        next_action: outcome === "kiinnostunut" ? nextAction || null : null,
        next_date: outcome === "kiinnostunut" ? date : null,
        retry_date: outcome === "myohemmin" ? date : null,
      });
      toast(outcome === "kiinnostunut" ? "Kirjattu: kiinnostunut. Liidi ja seuraava toimenpide tehty." : outcome === "myohemmin" ? `Soitto siirretty: ${fmtDate(date)}` : "Kirjattu");
      bumpLeads(); onDone(); onClose();
    } catch (e) { err(e); setBusy(false); }
  };
  const dates: [number, string][] = outcome === "kiinnostunut" ? [[0, "Tänään"], [1, "Huomenna"], [3, "3 pv"], [7, "Viikko"]] : [[1, "Huomenna"], [2, "2 pv"], [7, "Viikon päästä"], [14, "2 viikkoa"]];
  return (
    <Modal title={`${MODAL_TITLES[outcome]}: ${personName(item)}`} onClose={onClose}>
      <div className="cl-modal">
        {QUICK_NOTES[outcome] && (
          <div className="sl-seg">
            {QUICK_NOTES[outcome]!.map((q) => <button key={q} type="button" className={`sl-seg-btn ${note === q ? "sl-seg-on" : ""}`} onClick={() => setNote(note === q ? "" : q)}>{q}</button>)}
          </div>
        )}
        <Field label={outcome === "kiinnostunut" ? "Mitä sovittiin" : "Muistiinpano (vapaaehtoinen)"}>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={outcome === "kiinnostunut" ? "Esim. tulee lauantain yleisesittelyyn" : ""} />
        </Field>
        {outcome === "kiinnostunut" && (
          <Field label="Seuraava toimenpide"><input value={nextAction} onChange={(e) => setNextAction(e.target.value)} /></Field>
        )}
        {(outcome === "kiinnostunut" || outcome === "myohemmin") && (
          <>
            <Field label={outcome === "kiinnostunut" ? "Milloin" : "Soita uudelleen"}>
              <input type="date" value={date} min={todayIso()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <div className="sl-seg">
              {dates.map(([n, l]) => <button key={n} type="button" className={`sl-seg-btn ${date === addDaysIso(n) ? "sl-seg-on" : ""}`} onClick={() => setDate(addDaysIso(n))}>{l}</button>)}
            </div>
          </>
        )}
        <div className="sl-actions"><button className="btn btn-primary cl-big" disabled={busy} onClick={save}>Tallenna</button></div>
        <div className="muted small">
          {outcome === "kiinnostunut" ? "Henkilöstä tulee liidi kohteeseen (tai olemassa oleva liidi päivittyy), ja CRM muistuttaa seuraavasta toimenpiteestä. " : ""}
          Kirjaus tallentuu nimelläsi henkilön, kohteen ja liidin historiaan.
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Henkilö listalla
// ---------------------------------------------------------------------------

function CallItemRow({ item, list, rank, onChange }: { item: CallItem; list: CallList; rank?: number; onChange: () => void }) {
  const { me, userName, toast } = useStore();
  const err = useToastError();
  const [modal, setModal] = useState<ModalOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const prio = priorityOf(item.score);
  const open = item.status === "soitettava" || item.status === "soita_myohemmin";
  const firstName = item.name ? item.name.trim().split(/\s+/)[0] : null;
  const sms = callSms({ firstName, senderName: me?.name ?? "", reason: list.reason, title: list.property_title, price: list.new_price ?? list.price, url: list.site_url });

  const quick = async (outcome: Outcome) => {
    setBusy(true);
    try {
      const r = await api.post<{ status: string; retry_date: string | null }>(`/sales/calllists/items/${item.id}/result`, { outcome });
      toast(outcome === "ei_vastannut"
        ? (r.status === "ei_tavoitettu" ? `Ei vastausta ${MAX_ATTEMPTS}. kerran: merkitty tavoittamattomaksi` : "Kirjattu: ei vastausta. Uusi yritys huomenna.")
        : "Kirjattu: viesti lähetetty");
      bumpLeads(); onChange();
    } catch (e) { err(e); } finally { setBusy(false); }
  };
  // Viestisovellus avataan heti napin painalluksesta (muuten selain estää), kirjaus perään.
  const sendSms = () => { if (item.phone) window.location.href = `sms:${item.phone}?&body=${encodeURIComponent(sms)}`; void quick("viesti"); };
  const reopen = async () => {
    try { await api.post(`/sales/calllists/items/${item.id}/reopen`, {}); onChange(); } catch (e) { err(e); }
  };

  return (
    <li className={`cl-item ${open ? "" : "cl-item-done"}`}>
      <div className="cl-item-head">
        {rank != null && <span className="cl-rank">{rank}</span>}
        <div className="cl-item-who">
          <Link to={`/henkilot/${item.contact_id}`} className="sl-link cl-name">{personName(item)}</Link>
          <span className="muted small">{item.phone ? fmtPhone(item.phone) : item.email ?? ""}</span>
        </div>
        {open ? <span className={`cl-prio cl-prio-${prio}`} title={`Tärkeys ${item.score}/100`}>{PRIORITY_LABELS[prio]}</span>
          : <span className={`cl-status cl-status-${item.status}`}>{ITEM_STATUS_LABELS[item.status]}</span>}
      </div>
      <div className="cl-chips">
        {item.signals.map((s) => <span key={s.kind} className={`cl-chip cl-chip-${s.kind}`}>{SIGNAL_LABELS[s.kind]}</span>)}
        {!item.marketing_ok && <span className="sl-no-pill" title="Ei markkinointilupaa: soita tai viestitä henkilökohtaisesti, älä lisää sähköpostilistalle">Ei lupaa</span>}
      </div>
      <ul className="cl-reasons">
        {item.signals.slice(0, 3).map((s) => <li key={s.kind}>{s.text}</li>)}
      </ul>
      {item.prev && <div className="small cl-prev">Edellinen soitto: {item.prev}</div>}
      {item.status === "soita_myohemmin" && (
        <div className="small cl-later">
          {item.attempts ? `Ei vastannut ${item.attempts}×. ` : ""}Soita {item.retry_date && item.retry_date > todayIso() ? fmtDate(item.retry_date) : "nyt uudelleen"}
          {item.note ? ` · ${item.note}` : ""}
        </div>
      )}
      {!open && (
        <div className="small muted">
          {item.handled_by ? userName(item.handled_by) : ""}{item.handled_at ? ` ${fmtDate(item.handled_at)}` : ""}{item.note ? ` · ${item.note}` : ""}
          {item.lead_id && <> · <Link to={`/liidit/${item.lead_id}`} className="sl-link">Liidi →</Link></>}
          {" · "}<button className="link-btn" onClick={reopen}>Peru</button>
        </div>
      )}
      {open && (
        <>
          <div className="cl-call-row">
            {item.phone
              ? <a className="btn btn-primary cl-call" href={`tel:${item.phone}`}><LIcon name="phone" size={16} />Soita</a>
              : item.email ? <a className="btn btn-primary cl-call" href={`mailto:${item.email}`}><LIcon name="mail" size={16} />Sähköposti</a> : null}
            {item.phone && <button className="btn cl-sms" disabled={busy} onClick={sendSms} title="Avaa tekstiviesti valmiilla pohjalla ja kirjaa lähetetyksi"><LIcon name="chat" size={15} />Viesti</button>}
          </div>
          <div className="cl-outcomes" role="group" aria-label="Soiton tulos">
            <button className="cl-out cl-out-yes" disabled={busy} onClick={() => setModal("kiinnostunut")}>Kiinnostunut</button>
            <button className="cl-out" disabled={busy} onClick={() => setModal("ei_kiinnostunut")}>Ei kiinnosta</button>
            <button className="cl-out" disabled={busy} onClick={() => quick("ei_vastannut")}>Ei vastannut</button>
            <button className="cl-out" disabled={busy} onClick={() => setModal("myohemmin")}>Myöhemmin</button>
            <button className="cl-out cl-out-skip" disabled={busy} onClick={() => setModal("ohita")}>Ohita</button>
          </div>
        </>
      )}
      {modal && <ResultModal item={item} outcome={modal} onClose={() => setModal(null)} onDone={onChange} />}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------------

export function CallListCard({ list, onChange, limit, hideProperty }: { list: CallList; onChange: () => void; limit?: number; hideProperty?: boolean }) {
  const { userName, toast } = useStore();
  const err = useToastError();
  const [all, setAll] = useState(!limit);
  const [showLater, setShowLater] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [script, setScript] = useState(false);
  const due = list.items.filter((i) => i.due);
  const later = list.items.filter((i) => i.status === "soita_myohemmin" && !i.due);
  const done = list.items.filter((i) => i.status !== "soitettava" && i.status !== "soita_myohemmin");
  const shown = all || !limit ? due : due.slice(0, limit);
  const drop = list.reason === "hinnanlasku" ? priceDropText(list.old_price, list.new_price) : null;
  const handled = list.counts.total - list.counts.due - list.counts.later;
  const pct = list.counts.total ? Math.round((handled / list.counts.total) * 100) : 0;
  const isOpen = list.status === "auki";

  const refresh = async () => {
    try { const r = await api.post<{ added: number }>(`/sales/calllists/${list.id}/refresh`, {}); toast(r.added ? `${r.added} uutta henkilöä listalle` : "Ei uusia henkilöitä"); onChange(); }
    catch (e) { err(e); }
  };
  const close = async () => {
    if (list.counts.due && !window.confirm(`Listalla on vielä ${list.counts.due} soittamatta. Merkitäänkö valmiiksi?`)) return;
    try { await api.post(`/sales/calllists/${list.id}/close`, {}); toast("Soittolista merkitty valmiiksi"); onChange(); } catch (e) { err(e); }
  };

  return (
    <section className={`cl-card cl-reason-${list.reason}`}>
      <div className="cl-card-head">
        {!hideProperty && (list.image_url ? <img src={list.image_url} alt="" className="sg-thumb" loading="lazy" /> : <span className="sg-thumb sg-thumb-empty"><Icon name="building" size={16} /></span>)}
        <div className="cl-card-title">
          <span className={`cl-reason cl-reason-badge-${list.reason}`}>{CALL_LIST_REASON_LABELS[list.reason]}{drop ? ` ${drop}` : ""}</span>
          {!hideProperty && <Link to={`/kohteet/${list.property_id}`} className="sl-link"><strong>{list.property_title}</strong></Link>}
          <span className="muted small">
            {list.created_by ? `${userName(list.created_by)} teki` : "CRM teki"} {fmtDate(list.created_at)}
            {list.reason !== "hinnanlasku" && list.price ? ` · ${fmtEur(list.price)}` : ""}
            {list.owner_id ? ` · ${userName(list.owner_id)}` : " · Ei vastuuhenkilöä"}
            {list.note ? ` · ${list.note}` : ""}
          </span>
        </div>
        {isOpen && <span className="cl-due-count" title="Soitettavana nyt">{list.counts.due}</span>}
      </div>
      <div className="cl-progress" aria-label={`${handled}/${list.counts.total} käsitelty`}><span style={{ width: `${pct}%` }} /></div>
      <div className="muted small cl-progress-text">
        {handled}/{list.counts.total} käsitelty{list.counts.interested ? ` · ${list.counts.interested} kiinnostunut` : ""}{list.counts.later ? ` · ${list.counts.later} myöhemmin` : ""}
        {!isOpen ? ` · ${list.status === "valmis" ? "valmis" : "korvattu uudella listalla"}${list.closed_at ? ` ${fmtDate(list.closed_at)}` : ""}` : ""}
      </div>

      {isOpen && (
        <>
          <button className="link-btn small cl-script-toggle" onClick={() => setScript(!script)} aria-expanded={script}>{script ? "Piilota puhelun runko" : "Mitä sanon puhelimessa?"}</button>
          {script && <ol className="cl-script small">{callScript(list).map((s) => <li key={s}>{s}</li>)}</ol>}
          {shown.length > 0 && <ol className="cl-items">{shown.map((i, n) => <CallItemRow key={i.id} item={i} list={list} rank={n + 1} onChange={onChange} />)}</ol>}
          {!due.length && <div className="muted small">{list.counts.total ? "Kaikille on soitettu tältä erää." : "Listalla ei ole ketään. Paina Päivitä, kun kohteella on uusia kiinnostuneita."}</div>}
          {limit && due.length > limit && <button className="btn btn-small cl-fold" onClick={() => setAll(!all)}>{all ? "Näytä vähemmän" : `Näytä kaikki ${due.length} soitettavaa`}</button>}
        </>
      )}
      {later.length > 0 && (
        <>
          <button className="btn btn-small cl-fold" onClick={() => setShowLater(!showLater)}>{showLater ? "Piilota myöhemmin soitettavat" : `Myöhemmin soitettavat (${later.length})`}</button>
          {showLater && <ul className="cl-items">{later.map((i) => <CallItemRow key={i.id} item={i} list={list} onChange={onChange} />)}</ul>}
        </>
      )}
      {done.length > 0 && (
        <>
          <button className="btn btn-small cl-fold" onClick={() => setShowDone(!showDone)}>{showDone ? "Piilota käsitellyt" : `Käsitellyt (${done.length})`}</button>
          {showDone && <ul className="cl-items">{done.map((i) => <CallItemRow key={i.id} item={i} list={list} onChange={onChange} />)}</ul>}
        </>
      )}
      {isOpen && (
        <div className="sl-actions cl-card-foot">
          <button className="btn btn-small" onClick={refresh} title="Hae listalle uudet kiinnostuneet">Päivitä</button>
          <button className="btn btn-small" onClick={close}>Merkitse valmiiksi</button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Myynti › Soittolista
// ---------------------------------------------------------------------------

export function CallListsTab() {
  const [scope, setScope] = useState<"me" | "all">("me");
  const { data, reload } = useApiData<CallListsData>(`/sales/calllists?scope=${scope}`);
  return (
    <div className="cl-page">
      <div className="sl-toolbar">
        <div className="tabs">
          <button className={`tab ${scope === "me" ? "tab-active" : ""}`} onClick={() => setScope("me")}>Omat</button>
          <button className={`tab ${scope === "all" ? "tab-active" : ""}`} onClick={() => setScope("all")}>Koko tiimi</button>
        </div>
        {data && <span className="muted small">{data.counts.due} soitettavaa {data.counts.lists} listalla</span>}
      </div>
      <p className="muted small cl-intro">
        Kun hinta laskee tai uusi kohde lisätään, CRM listaa tähän kiinnostuneet tärkeimmät ensin ja kertoo, miksi kullekin kannattaa soittaa.
        Listan voi tehdä myös itse kohteen sivulta.
      </p>
      {!data ? <div className="sl-pad muted">Ladataan…</div> : (
        <div className="cl-lists">
          {data.lists.map((l) => <CallListCard key={l.id} list={l} onChange={reload} />)}
          {!data.lists.length && (
            <div className="cl-empty">
              <strong>Ei avoimia soittolistoja</strong>
              <span className="muted small">Uusi lista tulee tähän automaattisesti, kun {scope === "me" ? "omaan kohteeseesi" : "kohteeseen"} tulee hinnanlasku tai uusi kohde lisätään tulevaksi.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Etusivu: soitettavat tänään omista kohteista. */
export function CallListsHome({ scope = "me" }: { scope?: "me" | "all" }) {
  const { data, reload } = useApiData<CallListsData>(`/sales/calllists?scope=${scope}`);
  if (!data || !data.counts.due) return null;
  const lists = data.lists.filter((l) => l.counts.due > 0);
  return (
    <section className="cl-home">
      <div className="section-head">
        <h3 className="section-title">Soittolista ({data.counts.due})</h3>
        <Link to="/tanaan/soittolistat" className="prop-link">Kaikki soittolistat →</Link>
      </div>
      {lists.slice(0, 2).map((l) => <CallListCard key={l.id} list={l} onChange={reload} limit={3} />)}
      {lists.length > 2 && <Link to="/tanaan/soittolistat" className="sl-link small">+ {lists.length - 2} muuta listaa</Link>}
    </section>
  );
}

/** Kohteen sivu: avoin lista, "Tee soittolista" ja aiemmat listat. */
export function PropertyCallList({ propertyId }: { propertyId: number }) {
  const { toast } = useStore();
  const err = useToastError();
  const { data, reload } = useApiData<{ lists: CallList[] }>(`/sales/calllists/property/${propertyId}`);
  const [busy, setBusy] = useState(false);
  const [old, setOld] = useState(false);
  if (!data) return null;
  const open = data.lists.find((l) => l.status === "auki");
  const past = data.lists.filter((l) => l.status !== "auki");
  const create = async () => {
    if (open && !window.confirm("Kohteella on jo avoin soittolista. Tehdäänkö uusi? Vanha suljetaan ja sen tulokset näkyvät uudella listalla.")) return;
    setBusy(true);
    try {
      const r = await api.post<{ added: number }>("/sales/calllists", { property_id: propertyId });
      toast(r.added ? `Soittolista tehty: ${r.added} henkilöä` : "Soitettavia ei löytynyt juuri nyt");
      reload();
    } catch (e) { err(e); } finally { setBusy(false); }
  };
  return (
    <section className="sl-box" id="soittolista">
      <div className="section-head">
        <h3 className="section-title">Soittolista{open ? ` · ${open.counts.due} soitettavaa` : ""}</h3>
        <button className="btn btn-small" disabled={busy} onClick={create}><LIcon name="phone" size={12} />{open ? "Tee uusi" : "Tee soittolista"}</button>
      </div>
      {open ? <CallListCard list={open} onChange={reload} limit={5} hideProperty /> : (
        <div className="muted small">CRM tekee listan automaattisesti, kun hinta laskee tai kohde lisätään tulevaksi. Voit tehdä sen myös itse, esim. ennen yleisesittelyä.</div>
      )}
      {past.length > 0 && (
        <>
          <button className="btn btn-small cl-fold" onClick={() => setOld(!old)}>{old ? "Piilota aiemmat listat" : `Aiemmat listat (${past.length})`}</button>
          {old && past.map((l) => <CallListCard key={l.id} list={l} onChange={reload} hideProperty />)}
        </>
      )}
    </section>
  );
}
