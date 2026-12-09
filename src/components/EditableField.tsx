import { useEffect, useState } from "react";
import { Icon } from "./icons";
import type { Property } from "../../shared/constants";

export type Field = { key: keyof Property; label: string; type?: "number" | "url" | "long"; mode?: "numeric" | "decimal"; placeholder?: string; hint?: string };

export function EditableField({ field, value, onSave }: { field: Field; value: unknown; onSave: (v: unknown) => void }) {
  const [v, setV] = useState(value == null ? "" : String(value));
  useEffect(() => setV(value == null ? "" : String(value)), [value]);
  const commit = () => {
    const cur = value == null ? "" : String(value);
    if (v === cur) return;
    if (field.type === "number") {
      const n = v.trim() === "" ? null : Number(v.replace(/\s/g, "").replace(",", "."));
      if (n !== null && !Number.isFinite(n)) return setV(cur);
      onSave(n);
    } else onSave(v.trim() === "" ? null : v.trim());
  };
  return (
    <div className="prop">
      <span className="prop-label">{field.label}</span>
      <div className="prop-value prop-input">
        {field.type === "long" ? (
          <textarea value={v} rows={Math.max(6, v.split("\n").length + 1)} placeholder={field.placeholder ?? "–"}
            onChange={(e) => setV(e.target.value)} onBlur={commit} />
        ) : (
          <input value={v} inputMode={field.mode} type={field.type === "url" ? "url" : "text"}
            placeholder={field.placeholder ?? "–"} onChange={(e) => setV(e.target.value)} onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        )}
        {field.type === "url" && typeof value === "string" && value && (
          <a href={value} target="_blank" rel="noreferrer" className="icon-btn" aria-label="Avaa linkki">
            <Icon name={field.key === "drive_url" ? "folder" : "link"} size={14} />
          </a>
        )}
      </div>
      {field.hint && <span className="prop-hint muted small">{field.hint}</span>}
    </div>
  );
}

