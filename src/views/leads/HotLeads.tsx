// Etusivun "Kuumimmat liidit": avoimet liidit, joiden kävijäaktiivisuus on kuuma tai lämmin,
// sekä lämpimät henkilöt, joilla ei vielä ole avointa liidiä (esim. uutiskirjeen linkistä tunnistetut).
import { Link } from "../../router";
import { fmtRelative } from "../../components/ui";
import { useApiData, type ContactItem, type LeadItem } from "../../leadsStore";
import { LeadMiniRow } from "./common";
import { HeatBadge } from "./ContactsView";

export function HotLeads() {
  const { data } = useApiData<LeadItem[]>("/leads/hot?limit=6");
  const { data: people } = useApiData<ContactItem[]>("/contacts?sort=lampimmat&only=lampimat&limit=60");
  const warmPeople = (people ?? [])
    .filter((c) => c.heat && (c.heat.warmth === "kuuma" || c.heat.warmth === "lampea") && !(c.open_leads ?? 0))
    .slice(0, 5);
  return (
    <>
      <section>
        <div className="section-head">
          <h3 className="section-title">Kuumimmat liidit</h3>
          <Link to="/asiakkaat/putki" className="prop-link">Kaikki liidit →</Link>
        </div>
        {data && data.length > 0 ? (
          <div className="mini-list">{data.map((l) => <LeadMiniRow key={l.id} lead={l} />)}</div>
        ) : (
          <div className="mini-list"><div className="mini-row muted small">{data ? "Ei lämpimiä liidejä juuri nyt." : "Ladataan…"}</div></div>
        )}
      </section>
      {warmPeople.length > 0 && (
        <section>
          <div className="section-head">
            <h3 className="section-title">Lämpimät henkilöt ilman liidiä</h3>
            <Link to="/asiakkaat" className="prop-link">Kaikki henkilöt →</Link>
          </div>
          <div className="mini-list">
            {warmPeople.map((c) => (
              <Link key={c.id} to={`/henkilot/${c.id}`} className="lead-mini">
                <span className="lead-mini-main">
                  <span className="lead-mini-title">{c.name || c.email || c.phone || `#${c.id}`}</span>
                  <span className="muted small">
                    {c.heat?.reason ?? ""}{c.heat?.last_active ? ` · ${fmtRelative(c.heat.last_active)}` : ""}
                  </span>
                </span>
                <HeatBadge heat={c.heat} />
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
