import type { DigestPreview } from "../../../shared/digests";
import { Modal } from "../../components/ui";
import "./digests.css";

/** Sähköpostin esikatselu eristetyssä kehyksessä (ei skriptejä). */
export function PreviewModal({ preview, onClose }: { preview: DigestPreview; onClose: () => void }) {
  return (
    <div className="dg-modal-wide">
      <Modal title="Esikatselu" onClose={onClose}>
        <div className="dg-preview-head">
          <span>Aihe: <strong>{preview.subject}</strong></span>
          <span>Vastaanottaja: {preview.to.length ? preview.to.join(", ") : "ei vielä lisätty"}</span>
        </div>
        <iframe className="dg-preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={preview.html.replace("<head>", '<head><base target="_blank">')} title="Esikatselu" />
      </Modal>
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="dg-switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("fi-FI", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

export const STATUS_LABELS = { lahetetty: "Lähetetty", virhe: "Virhe", ohitettu: "Ohitettu", kesken: "Kesken" } as const;
