// Myyntiputki: vaiheiden läpimeno, aika vaiheissa, menetyksen syyt ja yhteydenottojen ajankohdat.
import { Link } from "../../router";
import { LEAD_STAGE_LABELS } from "../../../shared/leads";
import type { ReportsOverview } from "../../../shared/reports";
import { BarList, Empty, Heatmap, Loading, Section, num, pctFmt, useReport } from "./common";

export function PipelineTab() {
  const { data: d, error } = useReport<ReportsOverview>("/reports/overview");
  if (!d) return <Loading error={error} />;
  const first = d.funnel[0]?.reached ?? 0;
  return (
    <>
      <Section title="Läpimeno: jakson liidit ja kuinka pitkälle ne ovat edenneet">
        {first ? (
          <div className="rp-card rp-funnel">
            {d.funnel.map((f, i) => (
              <div key={f.stage} className={`rp-funnel-row stage-${f.stage}`}>
                <div className="rp-funnel-label">
                  <span className="stage-dot" />
                  <strong>{LEAD_STAGE_LABELS[f.stage]}</strong>
                </div>
                <div className="rp-funnel-bar"><span style={{ width: `${Math.max(f.reached ? 2 : 0, (f.reached / first) * 100)}%` }} /></div>
                <div className="rp-funnel-num"><strong>{num(f.reached)}</strong> <span className="muted small">{i ? pctFmt(f.pct_total) : ""}</span></div>
                <div className="rp-funnel-meta muted small">
                  {i > 0 && f.pct_prev != null && <span>edellisestä {pctFmt(f.pct_prev)}</span>}
                  {f.avg_days != null && <span>vaiheessa keskim. {num(f.avg_days, 1)} pv</span>}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty>Tältä ajanjaksolta ei ole liidejä. Valitse pidempi ajanjakso tai lisää liidi.</Empty>}
      </Section>

      <div className="rp-two">
        <Section title="Avoimet liidit nyt" action={<Link to="/asiakkaat/putki" className="rp-more">Liidit →</Link>}>
          <div className="rp-card">
            <BarList rows={d.funnel.filter((f) => f.stage !== "kauppa").map((f) => ({ key: f.stage, label: LEAD_STAGE_LABELS[f.stage], value: f.now_in }))}
              empty="Ei avoimia liidejä." />
            {(d.kpis.stale_leads.value ?? 0) > 0 && <p className="muted small">{d.kpis.stale_leads.value} avointa liidiä ei ole päivitetty viikkoon.</p>}
          </div>
        </Section>
        <Section title="Miksi liidejä menetettiin">
          <div className="rp-card">
            <BarList rows={d.lost_reasons.map((r) => ({ key: r.reason, label: r.reason, value: r.count }))}
              empty="Ei menetettyjä liidejä tällä ajanjaksolla." />
          </div>
        </Section>
      </div>

      <Section title="Milloin yhteydenotot tulevat">
        <div className="rp-card"><Heatmap grid={d.heatmap} /></div>
      </Section>
    </>
  );
}
