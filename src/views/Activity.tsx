import { useEffect, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Link } from "../router";
import { Avatar, fmtRelative } from "../components/ui";
import { useDescribeChange, visibleChanges } from "../components/Timeline";
import type { Activity } from "../../shared/constants";
import { contractHref, describeContractActivity } from "./contracts";

export function ActivityFeed({ limit = 100 }: { limit?: number }) {
  const { users, userName } = useStore();
  const describe = useDescribeChange();
  const [items, setItems] = useState<Activity[]>([]);
  useEffect(() => { api.get<Activity[]>(`/activity?limit=${limit}`).then(setItems).catch(() => {}); }, [limit]);
  const href = (a: Activity) => a.entity_type.startsWith("contract") ? contractHref(a) :
    ({ issue: `/tehtavat/${a.entity_id}`, property: `/kohteet/${a.entity_id}`, lead: `/liidit/${a.entity_id}`, contact: `/henkilot/${a.entity_id}`,
       email_send: "/markkinointi/sahkoposti", idea: `/ideat/${a.entity_id}`, idea_group: "/ideat", marketing_event: "/markkinointi/kalenteri", ad_signals: "/asetukset/mainosalustat", rental_applicant: "/asiakkaat/vuokralaiset" } as Record<string, string>)[a.entity_type] ?? "/asetukset/tiimi";
  const verb = (a: Activity) => {
    if (a.entity_type.startsWith("contract")) return describeContractActivity(a);
    if (a.action === "created")
      return ({ issue: "loi tehtävän", property: "loi kohteen", lead: a.user_id ? "loi liidin" : "uusi liidi sivustolta:", contact: a.user_id ? "lisäsi henkilön" : "uusi henkilö sivustolta:" } as Record<string, string>)[a.entity_type] ?? "loi";
    if (a.action === "imported") return ({ issue: "toi tehtävän", contact: "toi henkilön" } as Record<string, string>)[a.entity_type] ?? "toi kohteen";
    if (a.action === "marketing") return `${String(a.changes?.kuvaus?.[1] ?? "päivitti markkinointia")} –`;
    if (a.action === "commented") return "kommentoi";
    if (a.action === "deleted") return ({ idea: "poisti idean", property: "poisti kohteen" } as Record<string, string>)[a.entity_type] ?? "poisti tehtävän";
    if (a.action === "merged") return `${String(a.changes?.kuvaus?.[1] ?? "yhdisti tuplakohteen")} –`;
    if (a.action === "updated" && a.changes)
      return visibleChanges(a.changes).map(([f, [, to]]) => describe(a.entity_type, f, to)).join(", ") + " –";
    return a.action;
  };
  return (
    <ul className="feed">
      {items.map((a) => (
        <li key={a.id}>
          <Avatar user={users.find((u) => u.id === a.user_id)} size={22} />
          <div>
            <strong>{userName(a.user_id)}</strong> {verb(a)}{" "}
            {a.action === "deleted" ? (
              <em>{String(a.changes?.title?.[0] ?? "")}</em>
            ) : (
              <Link to={a.entity_type === "holding_uses" ? "/kohteet" : href(a)} className="feed-link">{a.entity_title ?? `#${a.entity_id}`}</Link>
            )}
            <div className="muted small">{fmtRelative(a.created_at)}</div>
          </div>
        </li>
      ))}
      {!items.length && <li className="muted">Ei vielä tapahtumia.</li>}
    </ul>
  );
}

export function ActivityView() {
  return (
    <>
      <header className="page-head"><h1>Toiminta</h1></header>
      <div className="page-pad"><ActivityFeed limit={200} /></div>
    </>
  );
}
