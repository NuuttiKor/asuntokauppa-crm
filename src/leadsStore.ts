// Liidien, henkilöiden ja puhelujen tila käyttöliittymässä. Kevyt moduulitason säilö, ettei
// yhteistä StoreProvideria tarvitse muuttaa: näkymät hakevat tietonsa itse ja kuuntelevat
// muutosilmoituksia (bumpLeads), kun jokin liidi tai henkilö muuttuu.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import type { Contact, ContactHeat, Lead, LeadScore, VisitorEvent } from "../shared/leads";

export type LeadItem = Lead & { property_title?: string | null; score: LeadScore };
export type ContactItem = Contact & { lead_count?: number; open_leads?: number; heat?: ContactHeat | null };
export type ContactDetailData = ContactItem & {
  leads: LeadItem[];
  visitors: { id: string; first_seen: string; last_seen: string; sessions: number; pageviews: number; first_utm: Record<string, string> | null }[];
  score: LeadScore;
};
export type TimelineEvent = VisitorEvent & { property_title?: string | null };
export type CallItem = {
  id: number;
  visitor_id: string | null;
  property_id: number | null;
  phone_clicked: string | null;
  url: string | null;
  status: "uusi" | "kasitelty" | "ohitettu";
  lead_id: number | null;
  handled_by: number | null;
  notes: string | null;
  created_at: string;
  handled_at: string | null;
  property_title: string | null;
  lead_title: string | null;
  contact: { id: number; name: string | null; phone: string | null; email: string | null } | null;
  visitor: { sessions: number; pageviews: number; first_seen: string; last_seen: string } | null;
  recent_views: { property_id: number; title: string; views: number; last_at: string }[];
  score: LeadScore | null;
};
export type PropertyInterestData = {
  property_id: number;
  leads: LeadItem[];
  visitors_30d: number;
  known_visitors_30d: number;
  warm_visitors_30d: number;
  hot_visitors_30d: number;
  views_30d: number;
  phone_clicks_30d: number;
};

// --- Muutosilmoitukset ------------------------------------------------------

let version = 0;
let callsCount = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** Kerro muille näkymille, että liidit/henkilöt/puhelut muuttuivat. */
export function bumpLeads() {
  version++;
  emit();
  refreshCallsCount();
}
export const useLeadsVersion = () => useSyncExternalStore(subscribe, () => version);

export async function refreshCallsCount() {
  try {
    const r = await api.get<{ uusi: number }>("/calls/count");
    if (r.uusi !== callsCount) { callsCount = r.uusi; emit(); }
  } catch { /* hiljaa: merkki päivittyy seuraavalla kerralla */ }
}

/** Uusien puhelinklikkausten määrä navigaation merkkiin. Päivittyy minuutin välein ja ikkunan aktivoituessa. */
export function useCallsCount() {
  useEffect(() => {
    refreshCallsCount();
    const t = window.setInterval(refreshCallsCount, 60_000);
    window.addEventListener("focus", refreshCallsCount);
    return () => { window.clearInterval(t); window.removeEventListener("focus", refreshCallsCount); };
  }, []);
  return useSyncExternalStore(subscribe, () => callsCount);
}

/** Hakee JSONin polusta ja hakee uudelleen, kun liidit muuttuvat. path null = ei haeta. */
export function useApiData<T>(path: string | null) {
  const v = useLeadsVersion();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api.get<T>(path));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => { load(); }, [load, v]);
  return { data, setData, error, loading, reload: load };
}

export function useMediaQuery(q: string) {
  const get = () => window.matchMedia(q).matches;
  const [m, setM] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}
