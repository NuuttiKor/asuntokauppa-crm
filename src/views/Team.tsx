import { api } from "../api";
import { useStore } from "../store";
import { Avatar } from "../components/ui";
import { ROLES, ROLE_LABELS, type User } from "../../shared/constants";

export function TeamView() {
  const { users, me, upsertUser, toast } = useStore();
  const save = async (u: User, patch: Partial<User>) => {
    try { upsertUser(await api.patch<User>(`/users/${u.id}`, patch)); toast("Tallennettu"); }
    catch (e) { toast((e as Error).message); }
  };
  return (
    <>
      <header className="page-head"><h1>Tiimi</h1></header>
      <div className="page-pad">
        <p className="muted small">Uudet käyttäjät lisätään automaattisesti, kun he kirjautuvat ensimmäisen kerran. Pääsyä hallitaan Cloudflare Accessissa.</p>
        <div className="team">
          {users.map((u) => {
            const editable = me?.is_admin || me?.id === u.id;
            return (
              <div key={u.id} className={`team-row ${u.active ? "" : "inactive"}`}>
                <Avatar user={u} size={32} />
                <div className="team-main">
                  <input defaultValue={u.name} disabled={!editable} aria-label="Nimi"
                    onBlur={(e) => e.target.value.trim() && e.target.value !== u.name && save(u, { name: e.target.value.trim() })} />
                  <div className="muted small">{u.email}{u.is_admin ? " · ylläpitäjä" : ""}</div>
                </div>
                <select value={u.role} disabled={!me?.is_admin} onChange={(e) => save(u, { role: e.target.value as User["role"] })} aria-label="Rooli">
                  {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                </select>
                {me?.is_admin && me.id !== u.id && (
                  <button className="btn btn-small" onClick={() => save(u, { active: u.active ? 0 : 1 })}>
                    {u.active ? "Poista käytöstä" : "Ota käyttöön"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
