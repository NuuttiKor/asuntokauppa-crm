// Kohteen kiinnostus: kohteen liidit ja sitä katsoneet kävijät (30 pv). Näytetään kohteen sivulla.
import { useState } from "react";
import { Icon } from "../../components/icons";
import { useApiData, type PropertyInterestData } from "../../leadsStore";
import { LeadMiniRow, NewLeadModal } from "./common";

export function PropertyInterest({ propertyId }: { propertyId: number }) {
  const { data } = useApiData<PropertyInterestData>(`/properties/${propertyId}/interest`);
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  if (!data) return null;
  const open = data.leads.filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty");
  const closed = data.leads.length - open.length;
  const shown = showClosed ? data.leads : open;
  const stats: [number, string, string?][] = [
    [data.visitors_30d, "kävijää katsonut"],
    [data.warm_visitors_30d, "lämmintä kävijää", data.warm_visitors_30d ? "pi-warm" : undefined],
    [data.known_visitors_30d, "tunnistettua"],
    [data.phone_clicks_30d, "puhelinklikkausta"],
  ];
  return (
    <section className="pi">
      <div className="section-head">
        <h3 className="section-title">Kiinnostus ja liidit</h3>
        <button className="btn btn-small" onClick={() => setAdding(true)}><Icon name="plus" size={12} />Liidi</button>
      </div>
      <div className="pi-stats">
        {stats.map(([n, label, cls]) => (
          <div key={label} className={`pi-stat ${cls ?? ""}`}><span className="pi-num">{n}</span><span className="muted small">{label}</span></div>
        ))}
      </div>
      <div className="muted small pi-note">Viimeiset 30 päivää. Lämmin = kävijä on palannut, katsonut useasti tai ottanut yhteyttä.</div>
      {shown.length > 0 ? (
        <div className="mini-list">{shown.map((l) => <LeadMiniRow key={l.id} lead={l} showProperty={false} />)}</div>
      ) : (
        <div className="muted small">{data.leads.length ? "Ei avoimia liidejä." : "Ei vielä liidejä tähän kohteeseen."}</div>
      )}
      {closed > 0 && (
        <button className="btn btn-small pi-toggle" onClick={() => setShowClosed(!showClosed)}>
          {showClosed ? "Piilota suljetut" : `Näytä myös suljetut (${closed})`}
        </button>
      )}
      {adding && <NewLeadModal onClose={() => setAdding(false)} defaults={{ property_id: propertyId }} />}
    </section>
  );
}
