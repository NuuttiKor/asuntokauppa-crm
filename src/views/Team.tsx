import { useEffect, useState } from "react";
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
        <p className="muted small">Uusi työntekijä näkyy tässä, kun hän kirjautuu ensimmäisen kerran. Tunnus on suljettu, kunnes ylläpitäjä painaa <b>Ota käyttöön</b>. Kirjautumista hallitaan Cloudflare Accessissa.</p>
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
        {me?.is_admin ? <AccessLog /> : null}
      </div>
    </>
  );
}

type AccessRow = { id: number; at: string; what: string; path: string; query: string | null; status: number; user_name: string; user_email: string };

// Käyttöloki: kuka avasi henkilöiden, liidien, kauppakirjojen tai Drive-tiedostojen tietoja tai vei CSV:n.
function AccessLog() {
  const [rows, setRows] = useState<AccessRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.get<AccessRow[]>("/access-log").then(setRows, (e) => setErr((e as Error).message));
  }, []);
  const fmt = (iso: string) => new Date(iso).toLocaleString("fi-FI", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <section style={{ marginTop: 28 }}>
      <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>Käyttöloki</h2>
      <p className="muted small">Kuka avasi henkilö-, liidi-, kauppa- tai kauppakirjatietoja tai vei ne CSV-tiedostona. Uusimmat 300, vain ylläpitäjä näkee tämän.</p>
      {err && <p className="muted small">{err}</p>}
      {rows && rows.length === 0 && <p className="muted small">Ei vielä merkintöjä.</p>}
      {rows && rows.length > 0 && (
        <div className="team">
          {rows.map((r) => (
            <div key={r.id} className="team-row" style={{ fontSize: 13 }}>
              <span className="muted" style={{ minWidth: 90 }}>{fmt(r.at)}</span>
              <span style={{ minWidth: 120 }}>{r.user_name}</span>
              <span style={{ flex: 1, overflowWrap: "anywhere" }}>{r.what} <span className="muted">{r.path}{r.query ?? ""}</span>{r.status >= 400 ? <span className="muted"> (estetty {r.status})</span> : null}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
