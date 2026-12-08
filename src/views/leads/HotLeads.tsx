// Etusivun "Kuumimmat liidit": avoimet liidit, joiden kävijäaktiivisuus on kuuma tai lämmin.
import { Link } from "../../router";
import { useApiData, type LeadItem } from "../../leadsStore";
import { LeadMiniRow } from "./common";

export function HotLeads() {
  const { data } = useApiData<LeadItem[]>("/leads/hot?limit=6");
  return (
    <section>
      <div className="section-head">
        <h3 className="section-title">Kuumimmat liidit</h3>
        <Link to="/liidit" className="prop-link">Kaikki liidit →</Link>
      </div>
      {data && data.length > 0 ? (
        <div className="mini-list">{data.map((l) => <LeadMiniRow key={l.id} lead={l} />)}</div>
      ) : (
        <div className="mini-list"><div className="mini-row muted small">{data ? "Ei lämpimiä liidejä juuri nyt." : "Ladataan…"}</div></div>
      )}
    </section>
  );
}
