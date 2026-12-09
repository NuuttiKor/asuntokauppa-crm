// Lisää: harvemmin tarvittavat osiot. Puhelimella myös Markkinointi ja Raportit löytyvät täältä.
import { Link } from "../router";
import { Icon } from "../components/icons";
import { useStore } from "../store";

const ITEMS: { to: string; label: string; desc: string; icon: Parameters<typeof Icon>[0]["name"]; mobileOnly?: boolean }[] = [
  { to: "/markkinointi", label: "Markkinointi", desc: "Kohteiden markkinoinnin tilanne, kalenteri, sähköpostilista ja mainonta", icon: "megaphone", mobileOnly: true },
  { to: "/raportit", label: "Raportit", desc: "Yleiskuva, lähteet, myynti, kohteet ja kysyntä", icon: "chart", mobileOnly: true },
  { to: "/tehtavat", label: "Tehtävät", desc: "Kaikki tiimin tehtävät tiloittain", icon: "issues" },
  { to: "/kauppakirjat", label: "Kauppakirjat", desc: "Kaikki kauppakirjat ja pohjat", icon: "doc" },
  { to: "/ideat", label: "Ideapankki", desc: "Ideat taululla, tykkäykset ja kommentit", icon: "bulb" },
  { to: "/toiminta", label: "Tapahtumaloki", desc: "Kaikki muutokset tekijän nimellä", icon: "activity" },
  { to: "/asetukset/tiimi", label: "Tiimi", desc: "Käyttäjät ja roolit", icon: "team" },
  { to: "/asetukset", label: "Asetukset", desc: "Integraatiot, tuonti, Drive, koosteet, mainosalustat, roskapostisuoja", icon: "link" },
];

export function MoreView() {
  const { me } = useStore();
  return (
    <>
      <header className="page-head"><h1>Lisää</h1></header>
      <div className="page-pad more-grid">
        {ITEMS.map((i) => (
          <Link key={i.to} to={i.to} className={`more-item ${i.mobileOnly ? "more-mobile" : ""}`}>
            <span className="more-icon"><Icon name={i.icon} size={18} /></span>
            <span className="more-text"><b>{i.label}</b><span className="muted small">{i.desc}</span></span>
            <span className="muted">›</span>
          </Link>
        ))}
        {me && <div className="muted small more-me">Kirjautuneena: {me.name} ({me.email})</div>}
      </div>
    </>
  );
}
