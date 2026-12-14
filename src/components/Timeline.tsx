import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Avatar, fmtRelative } from "./ui";
import type { Activity, Comment } from "../../shared/constants";
import {
  ISSUE_STATUS_LABELS, PRIORITY_LABELS, PROPERTY_STATUS_LABELS,
  type IssueStatus, type PropertyStatus,
} from "../../shared/constants";
import { CONTACT_KIND_LABELS, LEAD_SOURCE_LABELS, LEAD_STAGE_LABELS, type ContactKind, type LeadSource, type LeadStage } from "../../shared/leads";

const FIELD_LABELS: Record<string, string> = {
  title: "otsikon", description: "kuvauksen", status: "tilan", priority: "prioriteetin",
  assignee_id: "vastuuhenkilön", property_id: "kohteen", labels: "tunnisteet", due_date: "eräpäivän",
  address: "osoitteen", postal_code: "postinumeron", city: "kaupungin", property_type: "tyypin",
  rooms: "huoneistoselitelmän", size_m2: "pinta-alan", price: "hinnan", owner_id: "vastuuhenkilön",
  drive_url: "Drive-kansion", site_url: "kohdesivun", site_ref: "sivustotunnisteen",
  name: "nimen", role: "roolin", is_admin: "ylläpito-oikeuden", active: "tilin tilan",
  stage: "vaiheen", source: "lähteen", next_action: "seuraavan toimenpiteen", next_action_date: "toimenpiteen päivän",
  lost_reason: "menetyksen syyn", contact_id: "henkilön", email: "sähköpostin", phone: "puhelinnumeron",
  kind: "tyypin", marketing_ok: "markkinointiluvan",
  district: "kaupunginosan", room_count: "huoneiden määrän", sale_price: "myyntihinnan", company_loan: "yhtiölainan",
  maintenance_fee: "hoitovastikkeen", financing_fee: "rahoitusvastikkeen", rent: "vuokran", floor: "kerroksen",
  housing_company: "taloyhtiön", plot: "tontin", image_url: "kansikuvan",
};

// Ei myynnissä -siirron rivillä on valmis lause (kuvaus); tilan muutos Arkistoon on tekninen, joten se jätetään pois.
export function visibleChanges(changes: Record<string, [unknown, unknown]>) {
  const holding = "holding" in changes;
  return Object.entries(changes).filter(([f, [, to]]) => f !== "holding" && !(holding && f === "status" && to === "arkisto"));
}

export function useDescribeChange() {
  const { userName, properties } = useStore();
  return (entityType: string, field: string, to: unknown): string => {
    const label = FIELD_LABELS[field] ?? field;
    if (field === "description") return "päivitti kuvauksen";
    if (field === "message") return "päivitti viestin";
    if (field === "notes") return "päivitti muistiinpanot";
    if (field === "lahde") return `lähde: ${String(to)}`;
    if (field === "kuvaus") return String(to); // valmis lause, esim. sähköpostin tarkistus
    if (field === "crm_fields") return "palautti kentät seuraamaan sivuston lähdettä";
    if (field === "web_published") return to ? "julkaisi kohteen verkkosivuille" : "piilotti kohteen verkkosivuilta";
    if (field === "marketing_ok") return to ? "antoi markkinointiluvan" : "poisti markkinointiluvan";
    let value: string;
    if (to === null || to === undefined || to === "") return `tyhjensi ${label}`;
    if (field === "status") value = entityType === "property"
      ? PROPERTY_STATUS_LABELS[to as PropertyStatus] : ISSUE_STATUS_LABELS[to as IssueStatus];
    else if (field === "priority") value = PRIORITY_LABELS[Number(to)];
    else if (field === "stage") value = LEAD_STAGE_LABELS[to as LeadStage] ?? String(to);
    else if (field === "source") value = LEAD_SOURCE_LABELS[to as LeadSource] ?? String(to);
    else if (field === "kind") value = CONTACT_KIND_LABELS[to as ContactKind] ?? String(to);
    else if (field === "assignee_id" || field === "owner_id") value = userName(Number(to));
    else if (field === "property_id") value = properties.find((p) => p.id === Number(to))?.title ?? `#${to}`;
    else if (field === "labels") value = (to as string[]).join(", ") || "–";
    else value = String(to);
    return `muutti ${label}: ${value}`;
  };
}

type Item = { kind: "comment"; at: string; c: Comment } | { kind: "activity"; at: string; a: Activity };

export function Timeline({ entityType, entityId, refreshKey }: { entityType: "issue" | "property" | "lead" | "contact"; entityId: number; refreshKey: unknown }) {
  const { users, userName, toast } = useStore();
  const describe = useDescribeChange();
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const load = async () => {
    const q = `entity_type=${entityType}&entity_id=${entityId}`;
    const [comments, activity] = await Promise.all([
      api.get<Comment[]>(`/comments?${q}`),
      api.get<Activity[]>(`/activity?${q}&limit=200`),
    ]);
    const merged: Item[] = [
      ...comments.map((c) => ({ kind: "comment" as const, at: c.created_at, c })),
      ...activity.filter((a) => a.action !== "commented").map((a) => ({ kind: "activity" as const, at: a.created_at, a })),
    ].sort((x, y) => x.at.localeCompare(y.at));
    setItems(merged);
  };

  useEffect(() => { load().catch(() => {}); }, [entityType, entityId, refreshKey]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await api.post("/comments", { entity_type: entityType, entity_id: entityId, body: text });
      setText("");
      await load();
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="timeline">
      <h3 className="section-title">Toiminta</h3>
      <ul>
        {items.map((it) =>
          it.kind === "comment" ? (
            <li key={`c${it.c.id}`} className="tl-comment">
              <div className="tl-comment-head">
                <Avatar user={users.find((u) => u.id === it.c.user_id)} size={18} />
                <strong>{userName(it.c.user_id)}</strong>
                <span className="muted">{fmtRelative(it.c.created_at)}</span>
              </div>
              <div className="tl-comment-body">{it.c.body}</div>
            </li>
          ) : (
            <li key={`a${it.a.id}`} className="tl-event">
              <Avatar user={users.find((u) => u.id === it.a.user_id)} size={16} />
              <span>
                <strong>{userName(it.a.user_id)}</strong>{" "}
                {it.a.action === "created" && ({ issue: "loi tehtävän", property: "loi kohteen", lead: "loi liidin", contact: "lisäsi henkilön" }[entityType])}
                {it.a.action === "call_logged" && "kirjasi puhelun"}
                {it.a.action === "imported" && (entityType === "contact"
                  ? (it.a.changes?.source?.[1] === "activecampaign" ? "toi henkilön ActiveCampaignista" : "toi henkilön")
                  : entityType === "issue" ? "toi tehtävän" : "toi kohteen")}
                {it.a.action === "marketing" && String(it.a.changes?.kuvaus?.[1] ?? "päivitti markkinointia")}
                {it.a.action === "merged" && String(it.a.changes?.kuvaus?.[1] ?? "yhdisti tuplakohteen")}
                {it.a.action === "updated" && it.a.changes &&
                  visibleChanges(it.a.changes).map(([f, [, to]]) => describe(entityType, f, to)).join(", ")}
              </span>
              <span className="muted">· {fmtRelative(it.a.created_at)}</span>
            </li>
          ),
        )}
      </ul>
      <form className="comment-box" onSubmit={submit}>
        <textarea
          value={text}
          placeholder="Kirjoita kommentti…"
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
        <button className="btn btn-primary" disabled={!text.trim() || sending}>Kommentoi</button>
      </form>
    </section>
  );
}
