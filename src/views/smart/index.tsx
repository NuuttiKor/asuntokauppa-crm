// Fiksut ehdotukset myyjälle (worker/smart.ts, shared/smart.ts):
// - Päivän parhaat soitot: Tänään-sivun kärjessä ja koko lista välilehdellä Tänään › Parhaat soitot
// - Heräsi taas ja salkku: asiakkaan sivulla
// - Sijoittajat: Asiakkaat › Sijoittajat, ostovalmiit ensin
// - Terveystarkastus: kohteen Yleiskuva-välilehdellä
// Tehty puhelinta varten: iso Soita-nappi, tulos yhdellä napautuksella, kirjaus tekijän nimellä.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Modal, fmtDate, fmtEur, fmtRelative } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import { LIcon, fmtPhone } from "../leads/common";
import { Field, todayIso, useToastError } from "../sales/common";
import { OfferModal } from "../sales/Suggestions";
import {
  BEST_CALL_KINDS, BEST_CALL_KIND_LABELS, HEALTH_VERDICT_LABELS, RHYTHM_LABELS, fmtEurShort,
  type BestCall, type BestCallContact, type BestCallKind, type HealthReport, type Portfolio, type Rhythm,
} from "../../../shared/smart";
import "./smart.css";

const personName = (x: { name: string | null; email: string | null; phone: string | null }) => x.name || x.email || fmtPhone(x.phone) || "Nimetön";
const addDaysIso = (n: number) => { const d = new Date(todayIso() + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

interface BestCallsData { scope: string; items: BestCall[]; total: number; counts?: Record<BestCallKind, number> }

// ---------------------------------------------------------------------------
// Soiton tulos
// ---------------------------------------------------------------------------

type Outcome = "kiinnostunut" | "ei_kiinnostunut" | "ei_vastannut" | "viesti" | "myohemmin" | "ohita";
type ModalOutcome = Extract<Outcome, "kiinnostunut" | "ei_kiinnostunut" | "myohemmin" | "ohita">;
const MODAL_TITLES: Record<ModalOutcome, string> = { kiinnostunut: "Kiinnostunut", ei_kiinnostunut: "Ei kiinnostunut", myohemmin: "Soita myöhemmin", ohita: "Ei nyt" };
const QUICK_NOTES: Partial<Record<ModalOutcome, string[]>> = {
  kiinnostunut: ["Haluaa näytön", "Lähetän lisätietoja", "Harkitsee tarjousta", "Etsii toista kohdetta"],
  ei_kiinnostunut: ["Ei osta nyt", "Ostanut jo muualta", "Hinta ei sovi", "Sijainti ei sovi", "Ei halua yhteydenottoja"],
  ohita: ["Ei puhelinnumeroa", "Hoidan muuta kautta", "Ei sovi"],
};

/** Kirjaa tuloksen oikeaan paikkaan: soittolistan rivi soittolistan kautta, muut fiksujen ehdotusten kautta. */
async function postOutcome(item: BestCall, outcome: Outcome, extra: { note?: string | null; next_action?: string | null; next_date?: string | null; retry_date?: string | null } = {}) {
  if (item.call_item_id) {
    return api.post(`/sales/calllists/items/${item.call_item_id}/result`, { outcome, ...extra });
  }
  return api.post("/smart/log", { outcome, contact_id: item.contact.id, property_id: item.property_id, kind: item.kind, ...extra });
}

function OutcomeModal({ item, outcome, onClose, onDone }: { item: BestCall; outcome: ModalOutcome; onClose: () => void; onDone: () => void }) {
  const { toast } = useStore();
  const err = useToastError();
  const [note, setNote] = useState("");
  const [nextAction, setNextAction] = useState("Sovi näyttö");
  const [date, setDate] = useState(addDaysIso(outcome === "myohemmin" ? 7 : 1));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await postOutcome(item, outcome, {
        note: note || null,
        next_action: outcome === "kiinnostunut" ? nextAction || null : null,
        next_date: outcome === "kiinnostunut" ? date : null,
        retry_date: outcome === "myohemmin" ? date : null,
      });
      toast(outcome === "kiinnostunut" ? (item.property_id ? "Kirjattu: kiinnostunut. Liidi ja seuraava toimenpide tehty." : "Kirjattu: kiinnostunut")
        : outcome === "myohemmin" ? `Siirretty: ${fmtDate(date)}` : "Kirjattu");
      bumpLeads(); onDone(); onClose();
    } catch (e) { err(e); setBusy(false); }
  };
  const dates: [number, string][] = outcome === "kiinnostunut" ? [[0, "Tänään"], [1, "Huomenna"], [3, "3 pv"], [7, "Viikko"]] : [[1, "Huomenna"], [7, "Viikko"], [30, "Kuukausi"], [90, "3 kk"]];
  return (
    <Modal title={`${MODAL_TITLES[outcome]}: ${personName(item.contact)}`} onClose={onClose}>
      <div className="sm-modal">
        {QUICK_NOTES[outcome] && (
          <div className="sl-seg">
            {QUICK_NOTES[outcome]!.map((q) => <button key={q} type="button" className={`sl-seg-btn ${note === q ? "sl-seg-on" : ""}`} onClick={() => setNote(note === q ? "" : q)}>{q}</button>)}
          </div>
        )}
        <Field label={outcome === "kiinnostunut" ? "Mitä sovittiin" : "Muistiinpano (vapaaehtoinen)"}>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {outcome === "kiinnostunut" && item.property_id && (
          <Field label="Seuraava toimenpide"><input value={nextAction} onChange={(e) => setNextAction(e.target.value)} /></Field>
        )}
        {((outcome === "kiinnostunut" && item.property_id) || outcome === "myohemmin") && (
          <>
            <Field label={outcome === "kiinnostunut" ? "Milloin" : "Näytä taas"}>
              <input type="date" value={date} min={todayIso()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <div className="sl-seg">
              {dates.map(([n, l]) => <button key={n} type="button" className={`sl-seg-btn ${date === addDaysIso(n) ? "sl-seg-on" : ""}`} onClick={() => setDate(addDaysIso(n))}>{l}</button>)}
            </div>
          </>
        )}
        <div className="sl-actions"><button className="btn btn-primary sm-big" disabled={busy} onClick={save}>Tallenna</button></div>
        <div className="muted small">
          {outcome === "kiinnostunut" && item.property_id ? `Henkilöstä tulee liidi kohteeseen ${item.property_title ?? ""} (tai olemassa oleva liidi päivittyy). ` : ""}
          Kirjaus tallentuu nimelläsi henkilön historiaan{item.property_id ? " ja kohteen historiaan" : ""}.
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rivi
// ---------------------------------------------------------------------------

function BestCallRow({ item, rank, onChange }: { item: BestCall; rank?: number; onChange: () => void }) {
  const { toast } = useStore();
  const err = useToastError();
  const [modal, setModal] = useState<ModalOutcome | null>(null);
  const [offer, setOffer] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = item.contact;
  const quick = async (outcome: Outcome) => {
    setBusy(true);
    try {
      await postOutcome(item, outcome);
      toast(outcome === "ei_vastannut" ? "Kirjattu: ei vastausta. Näytetään taas huomenna." : "Kirjattu: viesti lähetetty");
      bumpLeads(); onChange();
    } catch (e) { err(e); } finally { setBusy(false); }
  };
  const canOffer = !!item.property_id && !item.call_item_id && (item.kind === "aiempi_ostaja" || item.kind === "hakutoive" || item.kind === "ostovalmis" || !!item.suggestion_id);
  return (
    <li className={`sm-item sm-kind-${item.kind}`}>
      <div className="sm-item-head">
        {rank != null && <span className="sm-rank">{rank}</span>}
        <div className="sm-who">
          <Link to={`/henkilot/${c.id}`} className="sl-link sm-name">{personName(c)}</Link>
          <span className="muted small">{c.phone ? fmtPhone(c.phone) : c.email ?? ""}</span>
        </div>
        <span className={`sm-badge sm-badge-${item.kind}`}>{BEST_CALL_KIND_LABELS[item.kind]}</span>
      </div>
      <p className="sm-why">{item.why}</p>
      {item.offer && (
        <p className="sm-offer">
          <LIcon name="chat" size={13} />
          {item.property_id && item.property_title && item.offer.includes(item.property_title)
            ? <>{item.offer.split(item.property_title)[0]}<Link to={`/kohteet/${item.property_id}`} className="sl-link">{item.property_title}</Link>{item.offer.split(item.property_title).slice(1).join(item.property_title)}</>
            : item.offer}
        </p>
      )}
      {item.more.length > 0 && <ul className="sm-more">{item.more.map((m) => <li key={m}>{m}</li>)}</ul>}
      {item.kinds.length > 1 && (
        <div className="sm-chips">{item.kinds.filter((k) => k !== item.kind).map((k) => <span key={k} className={`sm-chip sm-badge-${k}`}>{BEST_CALL_KIND_LABELS[k]}</span>)}</div>
      )}
      <div className="sm-call-row">
        {c.phone
          ? <a className="btn btn-primary sm-call" href={`tel:${c.phone}`}><LIcon name="phone" size={16} />Soita</a>
          : c.email ? <a className="btn btn-primary sm-call" href={`mailto:${c.email}`}><LIcon name="mail" size={16} />Sähköposti</a> : null}
        {canOffer && <button className="btn sm-offer-btn" onClick={() => setOffer(true)}>Tarjoa</button>}
      </div>
      <div className="sm-outcomes" role="group" aria-label="Soiton tulos">
        <button className="sm-out sm-out-yes" disabled={busy} onClick={() => setModal("kiinnostunut")}>Kiinnostunut</button>
        <button className="sm-out" disabled={busy} onClick={() => setModal("ei_kiinnostunut")}>Ei kiinnosta</button>
        <button className="sm-out" disabled={busy} onClick={() => quick("ei_vastannut")}>Ei vastannut</button>
        <button className="sm-out" disabled={busy} onClick={() => setModal("myohemmin")}>Myöhemmin</button>
        <button className="sm-out sm-out-skip" disabled={busy} onClick={() => setModal("ohita")}>Ei nyt</button>
      </div>
      {modal && <OutcomeModal item={item} outcome={modal} onClose={() => setModal(null)} onDone={onChange} />}
      {offer && item.property_id && (
        <OfferModal
          target={{ property_id: item.property_id, contact_id: c.id, kind: item.kind === "hakutoive" ? "hakutoive" : "aiempi_ostaja", name: c.name, email: c.email, phone: c.phone, marketing_ok: c.marketing_ok }}
          onClose={() => setOffer(false)} onDone={() => { bumpLeads(); onChange(); }} />
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Tänään-sivu ja koko lista
// ---------------------------------------------------------------------------

/** Tänään-sivun kärki: 5–8 parasta soittoa. */
export function BestCallsHome({ scope = "me" }: { scope?: "me" | "all" }) {
  const { data, reload } = useApiData<BestCallsData>(`/smart/best-calls?scope=${scope}&limit=6`);
  if (!data) return null;
  if (!data.items.length) return null;
  return (
    <section className="sm-home">
      <div className="section-head">
        <h3 className="section-title">Päivän parhaat soitot</h3>
        <Link to="/tanaan/soitot" className="prop-link">{data.total > data.items.length ? `Kaikki ${data.total} →` : "Kaikki →"}</Link>
      </div>
      <p className="muted small sm-lead">CRM poimi nämä kaikista vihjeistä: palanneet asiakkaat, ostovalmiit sijoittajat, aiemmat ostajat, soittolistat ja avoimet tarjoukset.</p>
      <ol className="sm-items sm-grid">{data.items.map((x, i) => <BestCallRow key={x.contact.id} item={x} rank={i + 1} onChange={reload} />)}</ol>
    </section>
  );
}

export function BestCallsTab() {
  const [scope, setScope] = useState<"me" | "all">(() => { try { return localStorage.getItem("tanaan.scope") === "all" ? "all" : "me"; } catch { return "me"; } });
  const [kind, setKind] = useState<BestCallKind | "">("");
  const { data, reload, loading } = useApiData<BestCallsData>(`/smart/best-calls?scope=${scope}&limit=100`);
  const items = (data?.items ?? []).filter((x) => !kind || x.kinds.includes(kind));
  const counts = new Map(BEST_CALL_KINDS.map((k) => [k, (data?.items ?? []).filter((x) => x.kinds.includes(k)).length]));
  return (
    <div className="sm-page">
      <div className="sm-toolbar">
        <div className="tabs" role="group" aria-label="Kenen ehdotukset">
          <button className={`tab ${scope === "me" ? "tab-active" : ""}`} onClick={() => setScope("me")}>Omat</button>
          <button className={`tab ${scope === "all" ? "tab-active" : ""}`} onClick={() => setScope("all")}>Koko tiimi</button>
        </div>
        <div className="sl-seg sm-filter">
          <button className={`sl-seg-btn ${kind === "" ? "sl-seg-on" : ""}`} onClick={() => setKind("")}>Kaikki {data ? `(${data.items.length})` : ""}</button>
          {BEST_CALL_KINDS.filter((k) => counts.get(k)).map((k) => (
            <button key={k} className={`sl-seg-btn ${kind === k ? "sl-seg-on" : ""}`} onClick={() => setKind(k)}>{BEST_CALL_KIND_LABELS[k]} ({counts.get(k)})</button>
          ))}
        </div>
      </div>
      <p className="muted small sm-intro">
        Yksi lista kaikista vihjeistä tärkeimmät ensin. Kun kirjaat soiton, henkilö poistuu listalta: "Ei vastannut" tuo hänet takaisin huomenna,
        "Myöhemmin" valitsemanasi päivänä ja "Ei nyt" kuukauden päästä. Sovitut yhteydenotot ja uudet yhteydenotot ovat omissa listoissaan Työlistalla.
      </p>
      {loading && !data ? <div className="muted sm-empty">Ladataan…</div>
        : items.length ? <ol className="sm-items sm-grid">{items.map((x, i) => <BestCallRow key={x.contact.id} item={x} rank={i + 1} onChange={reload} />)}</ol>
        : <div className="sm-empty"><strong>Ei soittoehdotuksia juuri nyt</strong><span className="muted small">Ehdotuksia syntyy, kun tuttu asiakas palaa sivustolle, sijoittajan ostorytmi täyttyy, myyntiin tulee aiemmin ostetun kaltainen kohde tai hinta laskee.</span></div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Asiakkaan salkku ja "heräsi taas"
// ---------------------------------------------------------------------------

interface ContactSmart {
  portfolio: Portfolio | null;
  awakening: { text: string; returned_at: string; viewed: { id: number; title: string; status: string }[] } | null;
  matches: { suggestion_id: number; property_id: number; title: string; price: number | null; kind: string; score: number }[];
}

function RhythmBadge({ r }: { r: Rhythm }) {
  return <span className={`sm-rhythm sm-rhythm-${r.level}`}>{RHYTHM_LABELS[r.level]}</span>;
}

export function ContactSmartBox({ contactId }: { contactId: number }) {
  const { data } = useApiData<ContactSmart>(`/smart/contact/${contactId}`);
  if (!data || (!data.portfolio && !data.awakening)) return null;
  const pf = data.portfolio;
  return (
    <>
      {data.awakening && (
        <section className="sm-awake">
          <span className="sm-badge sm-badge-heranyt">Heräsi taas</span>
          <p className="sm-why">{data.awakening.text}.</p>
          {data.awakening.viewed.length > 0 && (
            <p className="small muted">Katsoi: {data.awakening.viewed.map((p, i) => <span key={p.id}>{i > 0 && ", "}<Link to={`/kohteet/${p.id}`} className="sl-link">{p.title}</Link></span>)}</p>
          )}
        </section>
      )}
      {pf && (
        <section className="sm-portfolio">
          <div className="section-head">
            <h3 className="section-title">Salkku: ostanut meiltä</h3>
            <RhythmBadge r={pf.rhythm} />
          </div>
          <div className="sm-pf-stats">
            <div><span className="big">{pf.count}</span><span className="muted small">{pf.count === 1 ? "asunto" : "asuntoa"}</span></div>
            <div><span className="big">{pf.total_eur ? fmtEurShort(pf.total_eur) : "–"}</span><span className="muted small">yhteensä</span></div>
            <div><span className="big">{pf.rhythm.interval_days ? `${Math.round(pf.rhythm.interval_days / 30.44)} kk` : "–"}</span><span className="muted small">ostoväli</span></div>
            <div><span className="big">{pf.last_date ? fmtDate(pf.last_date) : "–"}</span><span className="muted small">viimeksi</span></div>
          </div>
          <p className="sm-rhythm-text">{pf.rhythm.text}</p>
          {pf.areas.length > 0 && <p className="small muted">Alueet: {pf.areas.join(" · ")}</p>}
          <ul className="sm-pf-list">
            {pf.purchases.map((p) => (
              <li key={p.deal_id}>
                <span className="sm-pf-date">{p.date ? fmtDate(p.date) : "päivä puuttuu"}</span>
                {p.property_id ? <Link to={`/kohteet/${p.property_id}`} className="sl-link">{p.summary}</Link> : <span>{p.summary}</span>}
                {p.price ? <span className="muted"> · {fmtEur(p.price)}</span> : null}
                {p.tags.length > 0 && <span className="muted small"> · {p.tags.join(", ")}</span>}
                {p.status === "sovittu" && <span className="muted small"> · sovittu</span>}
              </li>
            ))}
          </ul>
          {data.matches.length > 0 && (
            <div className="sm-matches">
              <strong className="small">Sopivat kohteet nyt</strong>
              {data.matches.map((m) => (
                <Link key={m.suggestion_id} to={`/kohteet/${m.property_id}/ostajat`} className="sm-match">
                  <span>{m.title}</span>
                  <span className="muted small">{m.price ? fmtEur(m.price) : ""} · {m.kind === "aiempi_ostaja" ? `${m.score} % kuin aiempi osto` : `hakutoive ${m.score} %`}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Sijoittajat
// ---------------------------------------------------------------------------

interface InvestorItem {
  contact: BestCallContact; count: number; total_eur: number | null; areas: string[]; last_date: string | null; investor: boolean;
  rhythm: Rhythm; last_touch: string | null;
  match: ContactSmart["matches"][number] | null;
}

export function InvestorsTab() {
  const { data, loading } = useApiData<{ items: InvestorItem[]; counts: { total: number; ready: number; repeat: number; investors: number } }>("/smart/investors");
  const [filter, setFilter] = useState<"" | "nyt" | "toistuvat">("");
  const items = (data?.items ?? []).filter((i) => !filter || (filter === "nyt" ? i.rhythm.level === "nyt" : i.count >= 2));
  return (
    <div className="sm-page">
      {data && (
        <section className="today-kpis sm-kpis">
          <div className="stat-card"><span className="big">{data.counts.total}</span><span className="muted small">ostanutta asiakasta</span></div>
          <div className="stat-card"><span className="big">{data.counts.repeat}</span><span className="muted small">ostanut 2 kertaa tai useammin</span></div>
          <div className="stat-card"><span className="big">{data.counts.ready}</span><span className="muted small">todennäköisesti ostovalmis</span></div>
        </section>
      )}
      <div className="sl-seg sm-filter sm-pad">
        <button className={`sl-seg-btn ${filter === "" ? "sl-seg-on" : ""}`} onClick={() => setFilter("")}>Kaikki</button>
        <button className={`sl-seg-btn ${filter === "nyt" ? "sl-seg-on" : ""}`} onClick={() => setFilter("nyt")}>Ostovalmiit</button>
        <button className={`sl-seg-btn ${filter === "toistuvat" ? "sl-seg-on" : ""}`} onClick={() => setFilter("toistuvat")}>Toistuvat ostajat</button>
      </div>
      <p className="muted small sm-intro">Ostorytmi lasketaan kauppojen päivistä: kun edellisestä ostosta on kulunut suunnilleen sijoittajan tavallinen ostoväli (kerran ostaneilla noin vuosi), hän nousee ostovalmiiksi ja Päivän parhaisiin soittoihin.</p>
      {loading && !data ? <div className="muted sm-empty">Ladataan…</div> : !items.length ? (
        <div className="sm-empty"><strong>Ei ostajia tässä näkymässä</strong><span className="muted small">Kaupat ja niiden ostajat kirjataan kohteen Ostajat-välilehdellä tai tuodaan kohdassa Asiakkaat › Ostaneet.</span></div>
      ) : (
        <div className="sm-inv-list">
          {items.map((i) => (
            <Link key={i.contact.id} to={`/henkilot/${i.contact.id}`} className="sm-inv">
              <div className="sm-inv-main">
                <span className="sm-name">{personName(i.contact)}</span>
                <span className="muted small">{i.count} {i.count === 1 ? "asunto" : "asuntoa"}{i.total_eur ? ` · ${fmtEurShort(i.total_eur)}` : ""}{i.areas.length ? ` · ${i.areas.join(", ")}` : ""}</span>
                <span className="small sm-inv-rhythm">{i.rhythm.text}</span>
                {i.match && <span className="small sm-inv-match">Sopiva nyt: {i.match.title}</span>}
              </div>
              <div className="sm-inv-side">
                <RhythmBadge r={i.rhythm} />
                <span className="muted small">{i.last_touch ? `Yhteys ${fmtRelative(i.last_touch)}` : "Ei kirjattua yhteyttä"}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kohteen terveystarkastus
// ---------------------------------------------------------------------------

type HealthData = ({ applicable: true; listed_on: string | null; listed_estimate: boolean } & HealthReport) | { applicable: false };
const TAB_PATH: Record<string, string> = { "": "", ostajat: "/ostajat", markkinointi: "/markkinointi", myyntisivu: "/myyntisivu", talous: "/talous" };

export function PropertyHealth({ propertyId }: { propertyId: number }) {
  const { data } = useApiData<HealthData>(`/smart/property/${propertyId}/health`);
  const [open, setOpen] = useState(false);
  if (!data || !data.applicable) return null;
  const shown = open ? data.findings : data.findings.filter((f) => f.level !== "hyva").slice(0, 3);
  const hidden = data.findings.length - shown.length;
  const bm = data.benchmark;
  return (
    <section className={`sm-health sm-verdict-${data.verdict}`}>
      <div className="sm-health-head">
        <div>
          <h3 className="section-title">Terveystarkastus</h3>
          <p className="sm-headline">{data.headline}</p>
        </div>
        <span className={`sm-verdict sm-verdict-badge-${data.verdict}`}>{HEALTH_VERDICT_LABELS[data.verdict]}</span>
      </div>
      <div className="sm-funnel">
        {data.funnel.map((s) => (
          <div key={s.label} className={`sm-step ${s.level ? `sm-step-${s.level}` : ""}`}>
            <span className="sm-step-v">{s.value}</span>
            <span className="sm-step-l">{s.label}</span>
            {s.note && <span className="sm-step-n">{s.note}</span>}
          </div>
        ))}
      </div>
      {shown.length > 0 && (
        <ul className="sm-findings">
          {shown.map((f) => (
            <li key={f.key} className={`sm-f sm-f-${f.level}`}>
              <div className="sm-f-body">
                <strong>{f.title}</strong>
                <span className="small">{f.text}</span>
              </div>
              {f.action && <Link to={`/kohteet/${propertyId}${TAB_PATH[f.action.tab] ?? ""}`} className="btn btn-small sm-f-action">{f.action.label}</Link>}
            </li>
          ))}
        </ul>
      )}
      <div className="sm-health-foot small muted">
        {hidden > 0 && <button className="link-btn" onClick={() => setOpen(true)}>Näytä kaikki ({hidden} lisää)</button>}
        {open && <button className="link-btn" onClick={() => setOpen(false)}>Näytä vähemmän</button>}
        <span>
          Viimeiset 4 viikkoa{data.listed_on ? ` · myynnissä ${fmtDate(data.listed_on)} alkaen${data.listed_estimate ? " (arvio)" : ""}` : ""} · vertailu:{" "}
          {bm.basis === "myydyt" ? `${bm.n} myytyä kohdetta` : bm.basis === "myynnissa" ? `${bm.n} muuta myynnissä olevaa` : "yleiset rajat (vertailukohteita vielä vähän)"}
        </span>
      </div>
    </section>
  );
}
