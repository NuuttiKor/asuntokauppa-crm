import { useStore } from "../store";
import { Link } from "../router";
import { IssueList } from "./Issues";
import { ActivityFeed } from "./Activity";
import { RoleSummary } from "../components/RoleSummary";
import { HotLeads } from "./leads/HotLeads";
import { ReportsTeaser } from "./reports";
import { CallListsHome, SalesReminders } from "./sales";
import { SlowSellers } from "./profit";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS } from "../../shared/constants";

export function HomeView() {
  const { me, issues, properties } = useStore();
  const mine = issues.filter((i) => i.assignee_id === me?.id && i.status !== "done" && i.status !== "canceled");
  const hour = new Date().getHours();
  const greet = hour < 10 ? "Hyvää huomenta" : hour < 17 ? "Hyvää päivää" : "Hyvää iltaa";
  const top = [...properties].filter((p) => p.status !== "arkisto").sort((a, b) => (b.views_7d ?? 0) - (a.views_7d ?? 0)).slice(0, 5);
  return (
    <>
      <header className="page-head"><h1>{greet}, {me?.name.split(" ")[0]}</h1></header>
      <div className="home">
        <section className="home-stats">
          {PROPERTY_STATUSES.filter((s) => s !== "arkisto").map((s) => (
            <Link key={s} to="/kohteet" className="stat-card">
              <span className={`dot dot-${s}`} />
              <span className="big">{properties.filter((p) => p.status === s).length}</span>
              <span className="muted small">{PROPERTY_STATUS_LABELS[s]}</span>
            </Link>
          ))}
        </section>
        <CallListsHome />
        <SalesReminders />
        <SlowSellers />
        <ReportsTeaser />
        <RoleSummary />
        <div className="home-cols">
        <div className="home-col">
        <HotLeads />
        <section>
          <h3 className="section-title">Omat tehtävät ({mine.length})</h3>
          <IssueList issues={mine} />
        </section>
        </div>
        <div className="home-col">
        <section>
          <h3 className="section-title">Katsotuimmat kohteet (7 pv)</h3>
          <div className="mini-list">
            {top.map((p) => (
              <Link key={p.id} to={`/kohteet/${p.id}`} className="mini-row">
                <span>{p.title}</span><span className="muted">{p.views_7d ?? 0} katselua</span>
              </Link>
            ))}
            {!top.length && <div className="muted small">Ei kohteita vielä.</div>}
          </div>
        </section>
        <section>
          <h3 className="section-title">Viimeisimmät tapahtumat</h3>
          <ActivityFeed limit={15} />
        </section>
        </div>
        </div>
      </div>
    </>
  );
}
