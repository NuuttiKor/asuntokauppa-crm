// Taloyhtiösivut CRM:ssä: lista, muokkain ja esikatselu. Sivun piirtää sivuston taloyhtiölisäosa
// täsmälleen kuten ennenkin (ks. worker/sitePublish.ts ja shared/housing.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../api";
import { Link, useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState } from "../../components/ui";
import { SitePreview, fmtDateTime, toLocalInput, type PreviewLink } from "../listing";
import { FieldView, ListingsPicker, type Images } from "./fields";
import { HOUSING_STATUS_LABELS, SECTIONS, TABS, type AktData, type HousingPage } from "../../../shared/housing";
import "../listing/listing.css";
import "./housing.css";

export function HousingList() {
  const { navigate } = useRouter();
  const [pages, setPages] = useState<HousingPage[] | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(() => { api.get<HousingPage[]>("/housing").then(setPages).catch((e) => setErr((e as Error).message)); }, []);
  useEffect(load, [load]);

  async function create() {
    const title = prompt("Taloyhtiösivun nimi (näkyy otsikkona ja osoitteessa), esim. Vesangantie 2")?.trim();
    if (!title) return;
    try {
      const p = await api.post<HousingPage>("/housing", { title });
      navigate(`/kohteet/taloyhtiot/${p.id}`);
    } catch (e) { setErr((e as Error).message); }
  }
  async function importFromSite() {
    setErr(""); setMsg("Haetaan sivustolta…");
    try {
      const r = await api.post<{ created: number; total: number; kaytossa: boolean }>("/housing/import", {});
      setMsg(`Sivustolla ${r.total} taloyhtiösivua, CRM:ään tuotiin ${r.created} uutta.${r.kaytossa ? "" : " Huom: taloyhtiösivut ovat sivustolla pois päältä (Taloyhtiösivut → Asetukset), joten kävijät eivät vielä näe niitä."}`);
      load();
    } catch (e) { setMsg(""); setErr((e as Error).message); }
  }

  return (
    <div className="sl-page hp-page">
      <div className="hp-bar">
        <p className="muted small">Taloyhtiösivut (asuntokauppa.com/taloyhtiot/…) tehdään täällä. Sivusto piirtää ne samalla ulkoasulla kuin ennenkin.</p>
        <span className="spacer" />
        <button className="btn btn-small" onClick={importFromSite}>Hae sivustolta</button>
        <button className="btn btn-primary btn-small" onClick={create}><Icon name="plus" size={12} />Uusi taloyhtiösivu</button>
      </div>
      {msg && <p className="small">{msg}</p>}
      {err && <p className="small lp-warn">{err}</p>}
      {pages && pages.length === 0 ? (
        <EmptyState title="Ei vielä taloyhtiösivuja">Hae sivustolla jo olevat sivut (esim. Vesangantie 2) Hae sivustolta -napilla tai tee uusi.</EmptyState>
      ) : (
        <ul className="hp-list">
          {(pages ?? []).map((p) => <HousingRowView key={p.id} p={p} />)}
        </ul>
      )}
    </div>
  );
}

function HousingRowView({ p }: { p: HousingPage }) {
  const hero = (p.data.hero?.kuvat as number[] | undefined)?.[0];
  const img = hero ? p.images[String(hero)] : undefined;
  return (
    <li>
      <Link to={`/kohteet/taloyhtiot/${p.id}`} className="hp-item">
        {img ? <img src={img.thumb || img.url} alt="" loading="lazy" /> : <span className="hp-item-ph"><Icon name="building" size={18} /></span>}
        <span className="hp-item-main">
          <b>{p.title}</b>
          <span className="muted small">{[p.data.perus?.virallinen_nimi, p.data.perus?.kaupunki].filter(Boolean).join(" · ") || "Perustiedot puuttuvat"} · {(p.data.asunnot?.kohteet as string[] | undefined)?.length ?? 0} asuntoa</span>
        </span>
        <StatusBadge p={p} />
      </Link>
    </li>
  );
}

export function StatusBadge({ p }: { p: Pick<HousingPage, "status" | "publish_at" | "dirty" | "wp_post_id"> }) {
  return (
    <span className="hp-status">
      <span className={`pub-badge pub-${p.status}`}>{HOUSING_STATUS_LABELS[p.status]}</span>
      {p.status === "ajastettu" && p.publish_at && <span className="muted small"> {fmtDateTime(p.publish_at)}</span>}
      {p.status !== "luonnos" && !!p.dirty && <span className="small hp-dirty"> Muutoksia, joita ei ole viety sivulle</span>}
    </span>
  );
}

// --- Muokkain -----------------------------------------------------------------

export function HousingEditor({ id }: { id: number }) {
  const { navigate } = useRouter();
  const [p, setP] = useState<HousingPage | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState("perus");
  const [saving, setSaving] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => { api.get<HousingPage>(`/housing/${id}`).then(setP).catch((e) => setErr((e as Error).message)); }, [id]);

  // Tallennus jonossa, jotta nopeat muutokset eivät ohita toisiaan.
  const patch = useCallback((body: Partial<Pick<HousingPage, "title" | "slug" | "images">> & { data?: AktData }) => {
    setSaving(true);
    const run = queue.current.then(() => api.patch<HousingPage>(`/housing/${id}`, body)).then((next) => { setP(next); setErr(""); })
      .catch((e) => setErr((e as Error).message)).finally(() => setSaving(false));
    queue.current = run;
    return run;
  }, [id]);

  const setGroup = (g: string, vals: Record<string, unknown>) => {
    if (!p) return;
    const data = { ...p.data, [g]: { ...p.data[g], ...vals } };
    setP({ ...p, data });
    patch({ data });
  };
  const addImages = (m: Images) => {
    if (!p) return;
    const images = { ...p.images, ...m };
    setP({ ...p, images });
    patch({ images });
  };

  const fetchLink = useCallback(() => api.post<PreviewLink>(`/housing/${id}/preview`, {}), [id]);

  if (err && !p) return <div className="splash">{err}</div>;
  if (!p) return <div className="splash">Ladataan…</div>;
  const cur = TABS.find((t) => t.id === tab);

  return (
    <div className="hp-editor">
      <header className="page-head hp-head">
        <Link to="/kohteet/taloyhtiot" className="btn btn-small"><Icon name="back" size={12} />Taloyhtiöt</Link>
        <TitleInput value={p.title} onSave={(title) => patch({ title })} />
        <StatusBadge p={p} />
        <span className="spacer" />
        <span className="muted small">{saving ? "Tallennetaan…" : "Tallennettu"}</span>
      </header>
      {err && <p className="small lp-warn hp-pad">{err}</p>}
      <div className="lp hp-pad">
        <div className="lp-form">
          <PublishPanel p={p} onChange={setP} onDeleted={() => navigate("/kohteet/taloyhtiot")} />
          <nav className="hp-tabs" aria-label="Sivun osat">
            {[...TABS.map((t) => ({ id: t.id, label: t.label })), { id: "osiot", label: "Osioiden järjestys" }].map((t) => (
              <button key={t.id} type="button" className={`hp-tab ${tab === t.id ? "hp-tab-on" : ""}`} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </nav>
          <section className="lp-group">
            {tab === "osiot" ? (
              <SectionsOrder data={p.data} onChange={(osiot) => { const data = { ...p.data, osiot }; setP({ ...p, data }); patch({ data }); }} />
            ) : cur ? (
              <>
                <h3 className="section-title">{cur.label}</h3>
                {cur.intro && <p className="muted small">{cur.intro}</p>}
                {cur.id === "perus" && <SlugInput p={p} onSave={(slug) => patch({ slug })} />}
                {cur.fields.map((f) =>
                  cur.id === "asunnot" && f.k === "kohteet" ? (
                    <ListingsPicker key={f.k} group={p.data.asunnot} perus={p.data.perus} images={p.images} addImages={addImages} onChange={(v) => setGroup("asunnot", v)} />
                  ) : (
                    <FieldView key={f.k} f={f} value={p.data[cur.id]?.[f.k]} images={p.images} addImages={addImages} onChange={(v) => setGroup(cur.id, { [f.k]: v })} />
                  ),
                )}
              </>
            ) : null}
          </section>
        </div>
        <SitePreview fetchLink={fetchLink} reloadKey={p.updated_at} title="Taloyhtiösivun esikatselu"
          note={<>Sivusto piirtää esikatselun itse taloyhtiölisäosalla, joten se näyttää täsmälleen samalta kuin julkaistu sivu.
            Esikatselu näyttää CRM:ssä tallennetut tiedot, vaikka niitä ei olisi vielä viety sivulle. Linkki toimii 2 tuntia, ei näy hakukoneille eikä sen lomakkeista lähde viestejä.</>} />
      </div>
    </div>
  );
}

function TitleInput({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input className="hp-title" value={v} aria-label="Sivun nimi" onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v.trim() && v !== value) onSave(v.trim()); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
  );
}

function SlugInput({ p, onSave }: { p: HousingPage; onSave: (v: string) => void }) {
  const [v, setV] = useState(p.slug ?? "");
  useEffect(() => setV(p.slug ?? ""), [p.slug]);
  return (
    <div className="hp-field">
      <label className="hp-label">Osoite</label>
      <div className="hp-slug"><span className="muted small">asuntokauppa.com/taloyhtiot/</span>
        <input className="hp-input" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { if (v !== (p.slug ?? "")) onSave(v); }} />/</div>
      {p.status === "julkaistu" && <p className="muted small hp-hint">Julkaistun sivun osoitteen vaihto rikkoo vanhat linkit.</p>}
    </div>
  );
}

function SectionsOrder({ data, onChange }: { data: AktData; onChange: (o: { id: string; nakyy: number }[]) => void }) {
  const order = (data.osiot as { id: string; nakyy: number }[]) ?? [];
  const label = (id: string) => SECTIONS.find((s) => s.id === id)?.label ?? id;
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const n = order.slice();
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <>
      <h3 className="section-title">Osioiden järjestys</h3>
      <p className="muted small">Hero on aina ensimmäisenä. Rastita näkyvät osiot. Tyhjä osio jää sivulta pois automaattisesti.</p>
      <ul className="hp-sections">
        <li className="muted"><Icon name="key" size={12} /> Hero</li>
        {order.map((o, i) => (
          <li key={o.id}>
            <label className="check"><input type="checkbox" checked={!!o.nakyy} onChange={(e) => onChange(order.map((x) => (x.id === o.id ? { ...x, nakyy: e.target.checked ? 1 : 0 } : x)))} /> {label(o.id)}</label>
            <span className="spacer" />
            <button type="button" className="icon-btn" title="Ylös" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button type="button" className="icon-btn" title="Alas" disabled={i === order.length - 1} onClick={() => move(i, 1)}>↓</button>
          </li>
        ))}
      </ul>
    </>
  );
}

function PublishPanel({ p, onChange, onDeleted }: { p: HousingPage; onChange: (p: HousingPage) => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState(() => toLocalInput(p.publish_at));

  async function act(mode: "now" | "schedule" | "draft" | "update", extra: Record<string, unknown> = {}) {
    setBusy(true); setErr("");
    try {
      onChange(await api.post<HousingPage>(`/housing/${p.id}/publish`, { mode, ...extra }));
      setScheduling(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /WordPressissä/.test(e.message)) {
        if (confirm(`${e.message}\n\nKorvataanko sivuston versio CRM:n versiolla? Peruuta, jos haluat ensin hakea sivuston version CRM:ään.`)) {
          setBusy(false);
          return act(mode, { ...extra, force: true });
        }
      }
      setErr((e as Error).message);
    }
    setBusy(false);
  }

  async function replaceFromSite() {
    if (!confirm("Korvataanko CRM:n tiedot sivuston nykyisellä versiolla? CRM:ssä tehdyt viemättömät muutokset häviävät.")) return;
    setBusy(true); setErr("");
    try {
      await api.post("/housing/import", { replace_id: p.id });
      onChange(await api.get<HousingPage>(`/housing/${p.id}`));
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const live = p.status === "julkaistu";
  return (
    <section className="lp-group lp-publish">
      <h3 className="section-title">Julkaisu</h3>
      <p className="small">
        {p.status === "luonnos" && "Luonnos: sivu ei näy kävijöille. Esikatselu toimii silti."}
        {p.status === "ajastettu" && p.publish_at && <>Sivu tulee näkyviin {fmtDateTime(p.publish_at)}.</>}
        {live && <>Sivu on julkaistu{p.wp_url && <>: <a href={p.wp_url} target="_blank" rel="noreferrer">{p.wp_url.replace(/^https?:\/\//, "")}</a></>}.</>}
        {p.status !== "luonnos" && !!p.dirty && " CRM:ssä on muutoksia, joita ei ole vielä viety sivulle."}
      </p>
      <div className="pub-actions">
        {!live && <button className="btn btn-primary btn-small" disabled={busy} onClick={() => confirm("Julkaistaanko sivu nyt asuntokauppa.comissa?") && act("now")}>Julkaise nyt</button>}
        {!live && !scheduling && <button className="btn btn-small" disabled={busy} onClick={() => setScheduling(true)}>{p.status === "ajastettu" ? "Muuta ajastusta" : "Ajasta…"}</button>}
        {p.status !== "luonnos" && !!p.dirty && <button className="btn btn-primary btn-small" disabled={busy} onClick={() => act("update")}>Vie muutokset sivulle</button>}
        {p.status !== "luonnos" && (
          <button className="btn btn-small" disabled={busy} onClick={() => confirm(live ? "Piilotetaanko sivu kävijöiltä? Se palaa luonnokseksi." : "Perutaanko ajastus? Sivu palaa luonnokseksi.") && act("draft")}>
            {live ? "Palauta luonnokseksi" : "Peru ajastus"}
          </button>
        )}
      </div>
      {scheduling && (
        <div className="pub-schedule">
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Julkaisuhetki" />
          <button className="btn btn-primary btn-small" disabled={busy} onClick={() => {
            const d = new Date(when);
            if (Number.isNaN(d.getTime()) || d.getTime() < Date.now() + 60_000) { alert("Valitse tuleva päivä ja kellonaika."); return; }
            act("schedule", { publish_at: d.toISOString() });
          }}>Ajasta</button>
          <button className="btn btn-small" onClick={() => setScheduling(false)}>Peruuta</button>
        </div>
      )}
      {err && <p className="small lp-warn">{err}</p>}
      <div className="pub-actions hp-more">
        {p.wp_post_id && <button className="btn btn-small" disabled={busy} onClick={replaceFromSite}>Hae sivuston versio</button>}
        {p.status === "luonnos" && (
          <button className="btn btn-small" disabled={busy} onClick={async () => {
            if (!confirm(`Poistetaanko taloyhtiösivu ${p.title}?`)) return;
            try { await api.del(`/housing/${p.id}`); onDeleted(); } catch (e) { setErr((e as Error).message); }
          }}><Icon name="trash" size={12} />Poista</button>
        )}
      </div>
    </section>
  );
}
