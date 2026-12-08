// Markkinoinnin yhteiset käyttöliittymäosat
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Modal } from "./ui";
import {
  CHANNEL_SHORT, CHANNEL_STATUS_LABELS, EVENT_TYPES, EVENT_TYPE_LABELS,
  type Channel, type ChannelStatus, type EventType, type MarketingEvent, type MarketingOverview,
} from "../../shared/marketing";
import "../marketing.css";

export function ChannelStatusPill({ status }: { status: ChannelStatus }) {
  return <span className={`mk-pill mk-st-${status}`}>{CHANNEL_STATUS_LABELS[status]}</span>;
}

/** Pieni kanavamerkki kortteihin: väri kertoo tilan. */
export function ChannelChip({ channel, status }: { channel: Channel; status: ChannelStatus }) {
  return (
    <span className={`mk-chip mk-st-${status}`} title={`${CHANNEL_SHORT[channel]}: ${CHANNEL_STATUS_LABELS[status]}`}>
      {CHANNEL_SHORT[channel]}
    </span>
  );
}

export function Progress({ done, total, label }: { done: number; total: number; label?: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <span className="mk-progress" title={label ?? `${done}/${total}`}>
      <span className="mk-progress-bar"><span style={{ width: `${pct}%` }} /></span>
      <span className="muted small">{done}/{total}</span>
    </span>
  );
}

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const addDaysIso = (iso: string, n: number) => {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10) + "T12:00:00") - Date.parse(a.slice(0, 10) + "T12:00:00")) / 86400000);
export const fmtDay = (iso: string) => {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("fi-FI", { weekday: "short", day: "numeric", month: "numeric" });
};
export const fmtNum = (n: number | null | undefined) => (n == null ? "–" : Math.round(n).toLocaleString("fi-FI"));

/** Markkinoinnin kooste, haetaan kerran ja päivitetään, kun ikkuna saa fokuksen. */
export function useMarketingOverview() {
  const [data, setData] = useState<MarketingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.get<MarketingOverview>("/marketing/overview").then((d) => { setData(d); setError(null); }).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  return { data, error, reload: load };
}

export function EventModal({
  event, defaults, onClose, onSaved,
}: {
  event?: MarketingEvent | null;
  defaults?: Partial<MarketingEvent>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { properties, users, me, toast } = useStore();
  const init = { ...defaults, ...event };
  const [f, setF] = useState({
    date: init.date ?? todayIso(),
    time: init.time ?? "",
    type: (init.type ?? "esittely") as EventType,
    title: init.title ?? "",
    property_id: init.property_id ? String(init.property_id) : "",
    owner_id: init.owner_id ? String(init.owner_id) : String(me?.id ?? ""),
    notes: init.notes ?? "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const autoTitle = () => {
    const p = properties.find((x) => x.id === Number(f.property_id));
    return `${EVENT_TYPE_LABELS[f.type]}${p ? `: ${p.title}` : ""}`;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const body = {
      ...f,
      title: f.title.trim() || autoTitle(),
      property_id: f.property_id ? Number(f.property_id) : null,
      owner_id: f.owner_id ? Number(f.owner_id) : null,
    };
    try {
      if (event) await api.patch(`/marketing/events/${event.id}`, body);
      else await api.post("/marketing/events", body);
      toast(event ? "Tapahtuma päivitetty" : "Lisätty kalenteriin");
      onSaved();
      onClose();
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!event || !confirmDelete()) return;
    try {
      await api.del(`/marketing/events/${event.id}`);
      toast("Tapahtuma poistettu");
      onSaved();
      onClose();
    } catch (err) {
      toast((err as Error).message);
    }
  };

  return (
    <Modal title={event ? "Muokkaa tapahtumaa" : "Uusi kalenteritapahtuma"} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <input className="input-title" autoFocus={!event} placeholder={autoTitle()} value={f.title} onChange={set("title")} />
        <div className="grid-2">
          <label>Tyyppi
            <select value={f.type} onChange={set("type")}>
              {EVENT_TYPES.map((t) => <option key={t} value={t}>{EVENT_TYPE_LABELS[t]}</option>)}
            </select>
          </label>
          <label>Kohde
            <select value={f.property_id} onChange={set("property_id")}>
              <option value="">Ei kohdetta</option>
              {properties.filter((p) => p.status !== "arkisto" || p.id === Number(f.property_id)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label>Päivä<input type="date" required value={f.date} onChange={set("date")} /></label>
          <label>Kellonaika<input type="time" value={f.time} onChange={set("time")} /></label>
          <label>Vastuuhenkilö
            <select value={f.owner_id} onChange={set("owner_id")}>
              <option value="">–</option>
              {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
        </div>
        <textarea className="mk-textarea" rows={3} placeholder="Lisätiedot…" value={f.notes} onChange={set("notes")} />
        <div className="modal-foot">
          {event ? <button type="button" className="btn" onClick={remove}>Poista</button> : <span />}
          <button className="btn btn-primary" disabled={saving}>{event ? "Tallenna" : "Lisää kalenteriin"}</button>
        </div>
      </form>
    </Modal>
  );
}

// Kysytään varmistus selaimen omalla ikkunalla vain poistoissa.
export const confirmDelete = (what = "tämän") => window.confirm(`Poistetaanko ${what}?`);
