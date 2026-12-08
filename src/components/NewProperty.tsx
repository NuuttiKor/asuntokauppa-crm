import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { useRouter } from "../router";
import { Modal } from "./ui";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS, type Property, type PropertyStatus } from "../../shared/constants";

export function NewPropertyModal({ onClose }: { onClose: () => void }) {
  const { users, me, upsertProperty, toast } = useStore();
  const { navigate } = useRouter();
  const [f, setF] = useState({
    title: "", address: "", postal_code: "", city: "", property_type: "", rooms: "",
    size_m2: "", price: "", status: "tuleva" as PropertyStatus, owner_id: me?.id ?? "", drive_url: "", web_published: false,
  });
  const [saving, setSaving] = useState(false);
  const set = (k: Exclude<keyof typeof f, "web_published">) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const p = await api.post<Property>("/properties", {
        ...f,
        size_m2: f.size_m2 ? Number(f.size_m2.replace(",", ".")) : null,
        price: f.price ? Number(f.price.replace(/\s/g, "")) : null,
        owner_id: f.owner_id === "" ? null : Number(f.owner_id),
        web_published: f.web_published ? 1 : 0,
      });
      upsertProperty(p);
      toast("Kohde luotu");
      onClose();
      navigate(`/kohteet/${p.id}`);
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Uusi kohde" onClose={onClose}>
      <form onSubmit={submit} className="form">
        <input className="input-title" autoFocus placeholder="Kohteen nimi, esim. Kaksio Kalliossa" value={f.title} onChange={set("title")} />
        <div className="grid-2">
          <label>Osoite<input value={f.address} onChange={set("address")} /></label>
          <label>Postinumero<input inputMode="numeric" value={f.postal_code} onChange={set("postal_code")} /></label>
          <label>Kaupunki<input value={f.city} onChange={set("city")} /></label>
          <label>Tyyppi<input placeholder="kerrostalo" value={f.property_type} onChange={set("property_type")} /></label>
          <label>Huoneisto<input placeholder="2h+k+s" value={f.rooms} onChange={set("rooms")} /></label>
          <label>Pinta-ala (m²)<input inputMode="decimal" value={f.size_m2} onChange={set("size_m2")} /></label>
          <label>Velaton hinta (€)<input inputMode="numeric" value={f.price} onChange={set("price")} /></label>
          <label>Tila
            <select value={f.status} onChange={set("status")}>
              {PROPERTY_STATUSES.map((s) => <option key={s} value={s}>{PROPERTY_STATUS_LABELS[s]}</option>)}
            </select>
          </label>
          <label>Vastuuhenkilö
            <select value={f.owner_id} onChange={set("owner_id")}>
              <option value="">–</option>
              {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
          <label>Drive-kansio<input type="url" placeholder="https://drive.google.com/…" value={f.drive_url} onChange={set("drive_url")} /></label>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={f.web_published} onChange={(e) => setF({ ...f, web_published: e.target.checked })} />
          Julkaise asuntokauppa.comissa (näkyy, kun tila on Markkinoinnissa, Varattu tai Myyty)
        </label>
        <div className="modal-foot">
          <span />
          <button className="btn btn-primary" disabled={!f.title.trim() || saving}>Luo kohde</button>
        </div>
      </form>
    </Modal>
  );
}
