export const ROLES = ["johto", "markkinointi", "myynti"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  johto: "Johto",
  markkinointi: "Markkinointi",
  myynti: "Myynti",
};

export const PROPERTY_STATUSES = ["tuleva", "markkinoinnissa", "varattu", "myyty", "arkisto"] as const;
export type PropertyStatus = (typeof PROPERTY_STATUSES)[number];
export const PROPERTY_STATUS_LABELS: Record<PropertyStatus, string> = {
  tuleva: "Tuleva",
  markkinoinnissa: "Markkinoinnissa",
  varattu: "Varattu",
  myyty: "Myyty",
  arkisto: "Arkisto",
};

export const ISSUE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "canceled"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const ISSUE_STATUS_LABELS: Record<IssueStatus, string> = {
  backlog: "Jono",
  todo: "Tehtävänä",
  in_progress: "Työn alla",
  in_review: "Tarkistettavana",
  done: "Valmis",
  canceled: "Peruttu",
};

export const PRIORITY_LABELS = ["Ei prioriteettia", "Kiireellinen", "Korkea", "Normaali", "Matala"] as const;

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  is_admin: number;
  active: number;
}

export interface Property {
  id: number;
  title: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  property_type: string | null;
  rooms: string | null;
  size_m2: number | null;
  price: number | null;
  status: PropertyStatus;
  owner_id: number | null;
  drive_url: string | null;
  site_url: string | null;
  site_ref: string | null;
  description: string | null;
  source: string | null;
  source_ref: string | null;
  district: string | null;
  room_count: string | null;
  sale_price: number | null;
  company_loan: number | null;
  maintenance_fee: number | null;
  financing_fee: number | null;
  rent: number | null;
  floor: string | null;
  housing_company: string | null;
  plot: string | null;
  image_url: string | null;
  sales_text: string | null;
  plot_rent: number | null;
  publish_at: string | null;
  web_published: number;
  crm_fields: string;
  site_synced_at: string | null;
  holding_use?: string | null; // ei myynnissä oleva oma kohde: käyttötapa (vuokrakohde, autopaikka…), ks. shared/holdings.ts
  holding_since?: string | null;
  site_missing_at?: string | null; // kohde puuttuu sivuston kohdelistasta (poistettu Linearista tai taulukosta)
  created_at: string;
  updated_at: string;
  views_total?: number;
  views_7d?: number;
  open_issues?: number;
}

export interface Issue {
  id: number;
  title: string;
  description: string | null;
  status: IssueStatus;
  priority: number;
  assignee_id: number | null;
  property_id: number | null;
  labels: string[];
  due_date: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface Comment {
  id: number;
  entity_type: "issue" | "property";
  entity_id: number;
  body: string;
  user_id: number;
  created_at: string;
}

export interface Activity {
  id: number;
  user_id: number | null;
  entity_type: string;
  entity_id: number;
  action: string;
  changes: Record<string, [unknown, unknown]> | null;
  created_at: string;
  entity_title?: string | null;
}
