import { useEffect, type ReactNode } from "react";
import type { PropertyStatus, User } from "../../shared/constants";
import { PROPERTY_STATUS_LABELS } from "../../shared/constants";
import { Icon } from "./icons";

const AVATAR_COLORS = ["#06402b", "#0b6b48", "#26b5ce", "#4cb782", "#f2994a", "#eb5757", "#bb87fc", "#f2c94c"];

export function Avatar({ user, size = 20 }: { user?: User | null; size?: number }) {
  if (!user)
    return (
      <span className="avatar avatar-empty" style={{ width: size, height: size }} title="Ei vastuuhenkilöä">
        <Icon name="user" size={size * 0.65} />
      </span>
    );
  const initials = user.name.split(" ").map((s) => s[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span className="avatar" title={user.name}
      style={{ width: size, height: size, fontSize: size * 0.42, background: AVATAR_COLORS[user.id % AVATAR_COLORS.length] }}>
      {initials}
    </span>
  );
}

// holding = ei myynnissä olevan oman kohteen käyttötapa (esim. "Vuokrakohde"), joka näytetään tilan sijaan.
export function PropertyStatusBadge({ status, holding }: { status: PropertyStatus; holding?: string | null }) {
  if (holding) return <span className="badge badge-holding" title="Ei myynnissä">{holding}</span>;
  return <span className={`badge badge-${status}`}>{PROPERTY_STATUS_LABELS[status]}</span>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}>
        <div className="modal-head">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose} aria-label="Sulje"><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const fmtEur = (n: number | null | undefined) =>
  n == null ? "–" : new Intl.NumberFormat("fi-FI", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(n);

export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? iso + "T00:00:00" : iso).toLocaleDateString("fi-FI", { day: "numeric", month: "numeric", year: "numeric" }) : "";

export function fmtRelative(iso: string) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "juuri nyt";
  if (diff < 3600) return `${Math.floor(diff / 60)} min sitten`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} t sitten`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} pv sitten`;
  return fmtDate(iso);
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}
