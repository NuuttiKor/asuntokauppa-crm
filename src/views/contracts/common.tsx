import { useEffect, useState } from "react";
import { api } from "../../api";
import {
  CONTRACT_STATUS_LABELS, labelFor, type ContractStatus, type ContractTemplate,
} from "../../../shared/contracts";
import type { Activity } from "../../../shared/constants";
import "./contracts.css";

export interface ContractListItem {
  id: number;
  title: string;
  kind: string;
  status: ContractStatus;
  property_id: number | null;
  property_title: string | null;
  template_name: string | null;
  template_approved: number;
  myyjat: string[];
  ostajat: string[];
  created_by: number | null;
  updated_by: number | null;
  updated_at: string;
  printed_at: string | null;
}

export type TemplateListItem = Omit<ContractTemplate, "body">;

export function ContractStatusBadge({ status }: { status: ContractStatus }) {
  return <span className={`ck-badge ck-st-${status}`}>{CONTRACT_STATUS_LABELS[status]}</span>;
}

export const contractRef = (id: number) => `KK-${id}`;

export function useTemplates(includeArchived = false) {
  const [templates, setTemplates] = useState<TemplateListItem[] | null>(null);
  const reload = () => api.get<TemplateListItem[]>(`/contracts/templates${includeArchived ? "?archived=1" : ""}`).then(setTemplates).catch(() => setTemplates([]));
  useEffect(() => { reload(); }, [includeArchived]);
  return { templates, reload };
}

export interface ContactLite { id: number; name: string; email?: string | null; phone?: string | null; address?: string | null; kind?: string | null }

/** Yhteystiedot liidiputkesta, jos se on käytössä. Ilman sitä palauttaa tyhjän listan. */
export function useContacts() {
  const [contacts, setContacts] = useState<ContactLite[]>([]);
  useEffect(() => {
    api.get<unknown>("/contacts")
      .then((r) => {
        const list = Array.isArray(r) ? r : Array.isArray((r as { contacts?: unknown })?.contacts) ? (r as { contacts: unknown[] }).contacts : [];
        setContacts((list as ContactLite[]).filter((c) => c && typeof c.id === "number" && c.name));
      })
      .catch(() => setContacts([]));
  }, []);
  return contacts;
}

const STATUS_VERB: Record<string, string> = {
  luonnos: "palautti luonnokseksi",
  tarkistettavana: "lähetti tarkistettavaksi",
  valmis: "merkitsi valmiiksi allekirjoitettavaksi",
  allekirjoitettu: "merkitsi allekirjoitetuksi",
  peruttu: "perui",
};

const fmt = (v: unknown) => (v === null || v === undefined || v === "" ? "tyhjä" : String(v));

/** Kauppakirjojen ja pohjien tapahtumien kuvaus tapahtumalokiin. */
export function describeContractActivity(a: Activity): string {
  const ch = a.changes ?? {};
  if (a.entity_type === "contract_template") {
    if (a.action === "created") return a.user_id ? "loi kauppakirjapohjan" : "lisäsi oletuspohjan";
    if (a.action === "reset") return "palautti oletustekstin pohjaan";
    if ("approved" in ch) return ch.approved[1] ? "merkitsi juristin tarkistamaksi pohjan" : "poisti tarkistusmerkinnän pohjasta";
    if ("archived" in ch) return ch.archived[1] ? "arkistoi pohjan" : "palautti arkistosta pohjan";
    if ("body" in ch) return "muokkasi pohjan tekstiä";
    return "muokkasi pohjaa";
  }
  if (a.action === "created") return "kopio" in ch ? "kopioi kauppakirjan" : "laati kauppakirjan";
  if (a.action === "printed") return "tulosti kauppakirjan";
  if (a.action === "deleted") return "poisti kauppakirjan";
  if (a.action === "updated") {
    const parts: string[] = [];
    for (const [k, [from, to]] of Object.entries(ch)) {
      if (k === "status") parts.push(STATUS_VERB[String(to)] ?? `vaihtoi tilaksi ${CONTRACT_STATUS_LABELS[to as ContractStatus] ?? to}`);
      else if (k === "Teksti") parts.push(to === "muokattu" ? "muokkasi kauppakirjan tekstiä" : `${to}`);
      else parts.push(`${labelFor(k)}: ${fmt(from)} → ${fmt(to)}`);
    }
    if (parts.length > 4) return `${parts.slice(0, 3).join(", ")} ja ${parts.length - 3} muuta muutosta –`;
    return (parts.join(", ") || "muokkasi") + " –";
  }
  return a.action;
}

export const contractHref = (a: Activity) =>
  a.entity_type === "contract_template" ? `/kauppakirjat/pohjat/${a.entity_id}` : `/kauppakirjat/${a.entity_id}`;
