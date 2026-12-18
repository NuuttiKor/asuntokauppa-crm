import { useEffect, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Link, useRouter } from "../router";
import { Timeline } from "../components/Timeline";
import { Icon } from "../components/icons";
import { Avatar, EmptyState, fmtDate } from "../components/ui";
import { IssueList } from "./Issues";
import { PropertyMarketing } from "../components/PropertyMarketing";
import { PropertyAlertsBox } from "./alerts";
import { PropertyAdsCard } from "./mdata/PropertyAdsCard";
import { PropertyContracts } from "./contracts";
import { PropertyInterest } from "./leads/PropertyInterest";
import { PropertyCallList, PropertyDrive, PropertySales } from "./sales";
import { PropertySellerReport } from "./digests/PropertySellerReport";
import { PropertyProfitBox } from "./profit/PropertyProfit";
import { HOLDING_OPTION, PropertyHoldingBox, statusPatch, statusValue, useHoldingUses } from "./holdings";
import { HOLDING_LABEL } from "../../shared/holdings";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS, type Issue, type Property } from "../../shared/constants";
import { SYNC_FIELDS, statusToSite } from "../../shared/propertySync";
import { EditableField, type Field } from "../components/EditableField";
import { ListingPageTab } from "./listing";
import { PropertyRentalTab } from "./rentals";
import { PropertyPortalsTab } from "./portals";

const FIELDS: Field[] = [
  { key: "address", label: "Osoite" },
  { key: "postal_code", label: "Postinumero", mode: "numeric" },
  { key: "city", label: "Kaupunki" },
  { key: "district", label: "Kaupunginosa" },
  { key: "property_type", label: "Tyyppi" },
  { key: "room_count", label: "Huoneita", mode: "numeric" },
  { key: "rooms", label: "Huonejako" },
  { key: "size_m2", label: "Pinta-ala m²", type: "number", mode: "decimal" },
  { key: "floor", label: "Kerros" },
  { key: "price", label: "Velaton hinta €", type: "number", mode: "numeric" },
  { key: "sale_price", label: "Myyntihinta €", type: "number", mode: "numeric" },
  { key: "company_loan", label: "Yhtiölaina €", type: "number", mode: "numeric" },
  { key: "maintenance_fee", label: "Hoitovastike €/kk", type: "number", mode: "decimal" },
  { key: "financing_fee", label: "Rahoitusvastike €/kk", type: "number", mode: "decimal" },
  { key: "rent", label: "Vuokra €/kk", type: "number", mode: "decimal" },
  { key: "housing_company", label: "Taloyhtiö" },
  { key: "plot", label: "Tontti" },
  { key: "plot_rent", label: "Tontin vuokravastike €/kk", type: "number", mode: "decimal" },
  { key: "image_url", label: "Kansikuva", type: "url" },
  { key: "drive_url", label: "Drive-kansio", type: "url" },
  { key: "site_url", label: "Kohdesivu", type: "url" },
  { key: "site_ref", label: "Sivustotunniste" },
];

const SOURCE_LABELS: Record<string, string> = { sheets: "Google Sheets", linear: "Linear", crm: "CRM" };

function parseLocked(p: Property): string[] {
  try { return JSON.parse(p.crm_fields || "[]"); } catch { return []; }
}

function WebsiteBox({ p, save }: { p: Property; save: (patch: Partial<Property> & { reset_crm_fields?: boolean }) => void }) {
  const native = !p.site_ref || p.site_ref.startsWith("sheets_crm-");
  const locked = parseLocked(p);
  const lockedLabels = locked.map((c) => c === "status" ? "Tila" : SYNC_FIELDS.find((f) => f.column === c)?.label ?? c);
  const shown = !!p.web_published && !!statusToSite(p.status);
  const missing = native && (!p.address || !p.city);
  return (
    <section className="web-box">
      <div className="section-head">
        <h3 className="section-title">Verkkosivut</h3>
        <span className={`pill ${shown && !missing ? "pill-ok" : "pill-off"}`}>{shown && !missing ? "Näkyy sivuilla" : "Ei näy sivuilla"}</span>
      </div>
      <label className="check">
        <input type="checkbox" checked={!!p.web_published} onChange={(e) => save({ web_published: e.target.checked ? 1 : 0 })} />
        Näytä kohde asuntokauppa.comissa
      </label>
      {!native && p.site_missing_at && (
        <p className="small">
          <b>Poistunut sivustolta {fmtDate(p.site_missing_at)}.</b> Kohdetta ei enää löydy lähteestä ({SOURCE_LABELS[p.source ?? ""] ?? "sivusto"}),
          esimerkiksi koska se on poistettu myynnistä. Myynnissä tai varattuna ollut kohde siirrettiin Arkistoon. Jos kohde julkaistaan uudelleen, se palaa tähän automaattisesti.
        </p>
      )}
      <p className="muted small">
        {native
          ? "Kohde on luotu CRM:ssä. Sivusto hakee sen tiedot täältä."
          : `Kohde tulee sivustolta (${SOURCE_LABELS[p.source ?? ""] ?? "sivusto"}). Täällä muokatut kentät näkyvät sivuilla CRM:n arvoina.`}
        {p.web_published && !statusToSite(p.status) ? " Kohde näkyy, kun tila on Markkinoinnissa, Varattu tai Myyty." : ""}
        {missing && p.web_published ? " Lisää osoite ja kaupunki, jotta kohde voidaan julkaista." : ""}
      </p>
      {!native && lockedLabels.length > 0 && (
        <p className="small">
          CRM:n hallinnassa: {lockedLabels.join(", ")}.{" "}
          <button className="link-btn" onClick={() => confirm("Palautetaanko kentät seuraamaan " + (SOURCE_LABELS[p.source ?? ""] ?? "lähdettä") + "a? Seuraava synkka korvaa CRM:n arvot.") && save({ reset_crm_fields: true })}>
            Palauta lähteen arvot
          </button>
        </p>
      )}
      <p className="muted small">
        {p.site_url && <><a href={p.site_url} target="_blank" rel="noreferrer">Avaa kohdesivu</a> · </>}
        {p.site_synced_at ? `Sivusto synkattu ${fmtDate(p.site_synced_at)}` : native ? "Muutokset päivittyvät sivuille noin minuutissa." : ""}
      </p>
    </section>
  );
}

function ViewsChart({ propertyId, total, week }: { propertyId: number; total: number; week: number }) {
  const [days, setDays] = useState<{ day: string; views: number }[]>([]);
  useEffect(() => { api.get<{ day: string; views: number }[]>(`/properties/${propertyId}/views`).then(setDays).catch(() => {}); }, [propertyId]);
  const series = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10);
    return { day: d, views: days.find((x) => x.day === d)?.views ?? 0 };
  });
  const max = Math.max(1, ...series.map((s) => s.views));
  return (
    <section className="views-box">
      <div className="views-stats">
        <div><div className="big">{total.toLocaleString("fi-FI")}</div><div className="muted">katselua yhteensä</div></div>
        <div><div className="big">{week.toLocaleString("fi-FI")}</div><div className="muted">viim. 7 päivää</div></div>
      </div>
      <div className="bars" aria-label="Katselut 30 päivän ajalta">
        {series.map((s) => (
          <span key={s.day} className="bar" style={{ height: `${Math.max(2, (s.views / max) * 100)}%` }}
            title={`${fmtDate(s.day)}: ${s.views}`} />
        ))}
      </div>
      <div className="muted small">Viimeiset 30 päivää</div>
    </section>
  );
}

const TABS = [
  { key: "", label: "Yleiskuva" },
  { key: "myyntisivu", label: "Myyntisivu" },
  { key: "vuokraus", label: "Vuokraus" },
  { key: "portaalit", label: "Portaalit" },
  { key: "ostajat", label: "Ostajat" },
  { key: "markkinointi", label: "Markkinointi" },
  { key: "talous", label: "Talous" },
  { key: "asiakirjat", label: "Asiakirjat" },
  { key: "historia", label: "Historia" },
] as const;

export function PropertyDetail({ id, tab = "", onNewIssue }: { id: number; tab?: string; onNewIssue: (d: Partial<Issue>) => void }) {
  const { properties, issues, users, upsertProperty, removeProperty, toast, me } = useStore();
  const { navigate } = useRouter();
  const { uses, label: holdingName } = useHoldingUses();
  const p = properties.find((x) => x.id === id);
  const [title, setTitle] = useState(p?.title ?? "");
  const [desc, setDesc] = useState(p?.description ?? "");
  useEffect(() => { setTitle(p?.title ?? ""); setDesc(p?.description ?? ""); }, [p?.id, p?.title, p?.description]);
  if (!p) return <EmptyState title="Kohdetta ei löytynyt" />;

  const save = async (patch: Partial<Property> & { reset_crm_fields?: boolean }) => {
    try {
      upsertProperty(await api.patch<Property>(`/properties/${p.id}`, patch));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const related = issues.filter((i) => i.property_id === p.id);
  // Poisto vain ylläpitäjälle ja vain kohteelle, joka ei tule sivustolta (virheellisesti luodut tai tuodut).
  const canDelete = !!me?.is_admin && !(p.site_ref && !p.site_ref.startsWith("sheets_crm-"));
  const remove = async () => {
    if (!window.confirm(`Poistetaanko kohde "${p.title}" pysyvästi? Tätä ei voi perua.`)) return;
    try {
      await api.del(`/properties/${p.id}`);
      removeProperty(p.id);
      toast("Kohde poistettu");
      navigate("/kohteet");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const cur = TABS.some((t) => t.key === tab) ? tab : "";
  const locked = p.site_ref && !p.site_ref.startsWith("sheets_crm-") ? parseLocked(p) : [];

  return (
    <div className="detail">
      <header className="detail-head">
        <button className="icon-btn" onClick={() => history.length > 1 ? history.back() : navigate("/kohteet")} aria-label="Takaisin">
          <Icon name="back" />
        </button>
        <span className="muted">Kohteet › K-{p.id}</span>
        <span className="spacer" />
        <button className="btn btn-primary" onClick={() => window.dispatchEvent(new Event("kirjaa:avaa"))}><Icon name="plus" size={14} />Kirjaa</button>
        {p.drive_url && <a className="btn" href={p.drive_url} target="_blank" rel="noreferrer"><Icon name="folder" size={14} />Kuvat ja dokumentit</a>}
        {canDelete && <button className="btn" onClick={remove}>Poista kohde</button>}
      </header>
      <div className={`detail-body ${cur ? "pd-subtab" : ""} ${cur === "myyntisivu" || cur === "vuokraus" ? "pd-wide" : ""}`}>
        <div className="detail-titlebox">
          <input className="detail-title" value={title} onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== p.title && save({ title })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
          {cur === "" && <textarea className="detail-desc" placeholder="Kohteen kuvaus ja muistiinpanot…" value={desc}
            rows={Math.max(3, desc.split("\n").length + 1)} onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc !== (p.description ?? "") && save({ description: desc })} />}
          <nav className="tabs tabs-scroll pd-tabs" aria-label="Kohteen tiedot">
            {TABS.map((t) => (
              <Link key={t.key} to={t.key ? `/kohteet/${p.id}/${t.key}` : `/kohteet/${p.id}`} className={`tab ${cur === t.key ? "tab-active" : ""}`}>{t.label}</Link>
            ))}
          </nav>
        </div>
        <main className="detail-main">
          {cur === "" && <>
            {p.image_url && <img className="detail-cover" src={p.image_url} alt="" loading="lazy" />}
            {p.holding_use ? <PropertyHoldingBox p={p} save={save} /> : <WebsiteBox p={p} save={save} />}
            {!p.holding_use && <ViewsChart propertyId={p.id} total={p.views_total ?? 0} week={p.views_7d ?? 0} />}
            <section>
              <div className="section-head">
                <h3 className="section-title">Tehtävät</h3>
                <button className="btn btn-small" onClick={() => onNewIssue({ property_id: p.id })}><Icon name="plus" size={12} />Lisää</button>
              </div>
              <IssueList issues={related} />
            </section>
          </>}
          {cur === "myyntisivu" && <ListingPageTab p={p} save={save} />}
          {cur === "vuokraus" && <PropertyRentalTab p={p} />}
          {cur === "portaalit" && <PropertyPortalsTab p={p} save={save} />}
          {cur === "ostajat" && <>
            <PropertyInterest propertyId={p.id} />
            <PropertySales propertyId={p.id} />
            <PropertyCallList propertyId={p.id} />
            <PropertyAlertsBox propertyId={p.id} />
          </>}
          {cur === "markkinointi" && <>
            <PropertyMarketing propertyId={p.id} />
            <PropertyAdsCard propertyId={p.id} />
            <PropertySellerReport propertyId={p.id} />
            <Link to={`/raportit/kohteet/${p.id}`} className="pd-report-link"><Icon name="chart" size={14} />Kohteen koko raportti: katselut, yhteydenotot ja lähteet →</Link>
          </>}
          {cur === "talous" && <PropertyProfitBox propertyId={p.id} />}
          {cur === "asiakirjat" && <>
            <PropertyDrive propertyId={p.id} driveUrl={p.drive_url} />
            <PropertyContracts propertyId={p.id} />
          </>}
          {cur === "historia" && <Timeline entityType="property" entityId={p.id} refreshKey={p.updated_at} />}
        </main>
        {cur !== "myyntisivu" && cur !== "vuokraus" && <aside className="detail-side">
          <div className="prop">
            <span className="prop-label">Tila</span>
            <label className="prop-value">
              <span className={`dot dot-${p.holding_use ? "holding" : p.status}`} />
              <select value={statusValue(p)} onChange={(e) => { const patch = statusPatch(p, e.target.value, uses); if (patch) save(patch); }}>
                {PROPERTY_STATUSES.filter((s) => s !== "arkisto").map((s) => <option key={s} value={s}>{PROPERTY_STATUS_LABELS[s]}</option>)}
                <option value={HOLDING_OPTION}>{HOLDING_LABEL}</option>
                <option value="arkisto">{PROPERTY_STATUS_LABELS.arkisto}</option>
              </select>
            </label>
          </div>
          {p.holding_use && (
            <div className="prop">
              <span className="prop-label">Käyttötapa</span>
              <label className="prop-value">
                <select value={p.holding_use} onChange={(e) => save({ holding_use: e.target.value })} aria-label="Käyttötapa">
                  {uses.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}
                  {!uses.some((u) => u.key === p.holding_use) && <option value={p.holding_use}>{holdingName(p.holding_use)}</option>}
                </select>
              </label>
            </div>
          )}
          <div className="prop">
            <span className="prop-label">Vastuuhenkilö</span>
            <label className="prop-value">
              <Avatar user={users.find((u) => u.id === p.owner_id)} size={18} />
              <select value={p.owner_id ?? ""} onChange={(e) => save({ owner_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">–</option>
                {users.filter((u) => u.active || u.id === p.owner_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          </div>
          {FIELDS.map((f) => (
            <EditableField key={f.key} field={locked.includes(f.key) ? { ...f, label: `${f.label} •` } : f} value={p[f.key]}
              onSave={(v) => save({ [f.key]: v } as Partial<Property>)} />
          ))}
          <div className="prop prop-meta muted">Luotu {fmtDate(p.created_at)} · päivitetty {fmtDate(p.updated_at)}</div>
        </aside>}
      </div>
    </div>
  );
}
