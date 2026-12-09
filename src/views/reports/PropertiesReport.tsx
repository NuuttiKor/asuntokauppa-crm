// Kohteet: missä kunkin kohteen kanssa mennään. Tila ja kesto, katselut, liidit, näytöt, tarjoukset ja huomiot.
import { useMemo, useState } from "react";
import { Link } from "../../router";
import { useStore } from "../../store";
import { Avatar, PropertyStatusBadge } from "../../components/ui";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS, type PropertyStatus } from "../../../shared/constants";
import { REPORT_CHANNEL_LABELS, type Period, type PropertyReportRow } from "../../../shared/reports";
import { Empty, Loading, Spark, eur, num, useReport } from "./common";
import { useMediaQuery } from "../../leadsStore";

const SORTS = [
  { key: "attention", label: "Huomioita ensin" },
  { key: "views", label: "Katselut 7 pv" },
  { key: "leads", label: "Yhteydenotot jaksolla" },
  { key: "days", label: "Pisimpään samassa tilassa" },
  { key: "hot", label: "Lähimpänä kauppaa" },
] as const;
type SortKey = (typeof SORTS)[number]["key"];

function trend(r: PropertyReportRow) {
  if (!r.views_prev_7d) return r.views_7d ? "uusi" : null;
  const d = Math.round(((r.views_7d - r.views_prev_7d) / r.views_prev_7d) * 100);
  return `${d > 0 ? "▲ +" : d < 0 ? "▼ " : "± "}${d} %`;
}

export function PropertiesTab() {
  const { data, error } = useReport<{ period: Period; rows: PropertyReportRow[] }>("/reports/properties");
  const { users } = useStore();
  const [status, setStatus] = useState<PropertyStatus | "aktiiviset" | "kaikki">("aktiiviset");
  const [sort, setSort] = useState<SortKey>("attention");
  const mobile = useMediaQuery("(max-width: 860px)");
  const rows = useMemo(() => {
    const list = (data?.rows ?? []).filter((r) => status === "kaikki" ? true : status === "aktiiviset" ? r.status !== "arkisto" : r.status === status);
    const score = (r: PropertyReportRow) => r.flags.filter((f) => f.level === "warn").length * 10 + r.flags.filter((f) => f.level === "good").length;
    const by: Record<SortKey, (a: PropertyReportRow, b: PropertyReportRow) => number> = {
      attention: (a, b) => score(b) - score(a) || PROPERTY_STATUSES.indexOf(a.status) - PROPERTY_STATUSES.indexOf(b.status) || b.views_7d - a.views_7d,
      views: (a, b) => b.views_7d - a.views_7d,
      leads: (a, b) => b.leads_period + b.calls_period - (a.leads_period + a.calls_period),
      days: (a, b) => b.days_in_status - a.days_in_status,
      hot: (a, b) => b.hot_leads - a.hot_leads || b.offers - a.offers || b.showings - a.showings,
    };
    return list.sort(by[sort]);
  }, [data, status, sort]);
  if (!data) return <Loading error={error} />;
  const count = (s: PropertyStatus) => data.rows.filter((r) => r.status === s).length;

  return (
    <>
      <div className="rp-status-strip">
        {PROPERTY_STATUSES.filter((s) => s !== "arkisto").map((s) => {
          const rs = data.rows.filter((r) => r.status === s);
          const avg = rs.length ? Math.round(rs.reduce((a, r) => a + r.days_in_status, 0) / rs.length) : null;
          return (
            <button key={s} className={`rp-status-card ${status === s ? "rp-status-on" : ""}`} onClick={() => setStatus(status === s ? "aktiiviset" : s)}>
              <span className={`dot dot-${s}`} />
              <span className="big">{count(s)}</span>
              <span className="muted small">{PROPERTY_STATUS_LABELS[s]}{avg != null ? ` · keskim. ${avg} pv` : ""}</span>
            </button>
          );
        })}
      </div>
      <div className="rp-filters">
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Tila">
          <option value="aktiiviset">Kaikki paitsi arkisto</option>
          {PROPERTY_STATUSES.map((s) => <option key={s} value={s}>{PROPERTY_STATUS_LABELS[s]}</option>)}
          <option value="kaikki">Kaikki</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Järjestys">
          {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <span className="muted small">{rows.length} kohdetta</span>
      </div>

      {!rows.length ? (
        <Empty>{data.rows.length ? "Ei kohteita tällä valinnalla." : "Kohteita ei ole vielä lisätty tai tuotu. Kun kohteita on, tässä näkyy kunkin tilanne yhdellä silmäyksellä."}</Empty>
      ) : mobile ? (
        <div className="rp-prop-cards">
          {rows.map((r) => (
            <Link key={r.id} to={`/raportit/kohteet/${r.id}`} className="rp-prop-card">
              <div className="rp-prop-card-top">
                <strong>{r.title}</strong>
                <PropertyStatusBadge status={r.status} />
              </div>
              <div className="muted small">{r.city ?? ""} · {PROPERTY_STATUS_LABELS[r.status].toLowerCase()} {r.days_in_status} pv{r.price ? ` · ${eur(r.price)}` : ""}</div>
              <div className="rp-prop-nums">
                <span><strong>{num(r.views_7d)}</strong> katselua 7 pv <span className="muted">{trend(r) ?? ""}</span></span>
                <span><strong>{num(r.leads_period + r.calls_period)}</strong> yhteydenottoa</span>
                {r.interest_period > 0 && <span><strong>{num(r.interest_period)}</strong> kiinnostuksen merkkiä</span>}
                <span><strong>{num(r.showings)}</strong> näyttöä</span>
                <span><strong>{num(r.offers)}</strong> tarjousta</span>
              </div>
              <Flags r={r} />
            </Link>
          ))}
        </div>
      ) : (
        <div className="rp-table-wrap">
          <table className="rp-table rp-prop-table">
            <thead>
              <tr>
                <th>Kohde</th>
                <th>Tila</th>
                <th className="num" title="Päivää nykyisessä tilassa">Tilassa</th>
                <th className="num" title="Ensimmäisestä markkinointipäivästä">Myyntiaika</th>
                <th>Katselut 8 vk</th>
                <th className="num">7 pv</th>
                <th className="num" title="Ostajien yhteydenotot ja puhelinklikkaukset valitulla jaksolla">Yht. jaksolla</th>
                <th className="num" title="Kiinnostuksen merkit valitulla jaksolla: asiakirjan lataus, hakuvahti, suosikki ym.">Kiinnostus</th>
                <th className="num" title="Ostajien yhteydenotot kaikkiaan">Yht. kaikkiaan</th>
                <th className="num">Näytöt</th>
                <th className="num">Tarjoukset</th>
                <th>Paras kanava</th>
                <th className="num">Kulut</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/raportit/kohteet/${r.id}`} className="rp-prop-link">
                      <Avatar user={users.find((u) => u.id === r.owner_id)} size={20} />
                      <span><strong>{r.title}</strong><span className="muted small"> {r.city ?? ""}{r.price ? ` · ${eur(r.price)}` : ""}</span></span>
                    </Link>
                    <Flags r={r} />
                  </td>
                  <td><PropertyStatusBadge status={r.status} /></td>
                  <td className="num">{r.days_in_status} pv</td>
                  <td className="num">{r.days_on_market != null ? `${r.days_on_market} pv` : "–"}</td>
                  <td><Spark values={r.spark} title={`Katselut viikoittain: ${r.spark.join(", ")}`} /></td>
                  <td className="num">{num(r.views_7d)} <span className="muted small">{trend(r) ?? ""}</span></td>
                  <td className="num">{num(r.leads_period + r.calls_period)}</td>
                  <td className="num">{num(r.interest_period)}</td>
                  <td className="num">{num(r.leads_total)}</td>
                  <td className="num">{num(r.showings)}</td>
                  <td className="num">{num(r.offers)}</td>
                  <td>{r.top_channel ? REPORT_CHANNEL_LABELS[r.top_channel] : "–"}</td>
                  <td className="num">{eur(r.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function Flags({ r, compact }: { r: PropertyReportRow; compact?: boolean }) {
  if (!r.flags.length) return compact ? <span className="muted">–</span> : null;
  return (
    <span className="rp-flags">
      {r.flags.map((f, i) => (
        <span key={i} className={`rp-flag rp-flag-${f.level}`} title={f.text}>
          {f.level === "warn" ? "!" : f.level === "good" ? "✓" : "i"} {f.text}
        </span>
      ))}
    </span>
  );
}
