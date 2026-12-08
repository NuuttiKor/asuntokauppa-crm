// Tiimi: liidit, näytöt, kaupat ja vasteaika vastuuhenkilöittäin.
import { useStore } from "../../store";
import { Avatar } from "../../components/ui";
import { ROLE_LABELS } from "../../../shared/constants";
import type { ReportsOverview } from "../../../shared/reports";
import { Empty, Loading, Section, Table, hoursFmt, num, useReport } from "./common";

export function TeamTab() {
  const { users } = useStore();
  const { data: d, error } = useReport<ReportsOverview>("/reports/overview");
  if (!d) return <Loading error={error} />;
  return (
    <>
      <Section title="Vastuuhenkilöt">
        {d.owners.length ? (
          <Table>
            <thead>
              <tr>
                <th>Henkilö</th>
                <th className="num" title="Jaksolla tulleet liidit, joissa henkilö on vastuuhenkilönä">Uudet liidit</th>
                <th className="num">Avoimet</th>
                <th className="num" title="Avoin liidi, jota ei ole päivitetty 7 päivään">Ei päivitetty 7 pv</th>
                <th className="num" title="Seuraavan toimenpiteen päivä on mennyt">Myöhässä</th>
                <th className="num">Näytöt</th>
                <th className="num">Kaupat</th>
                <th className="num" title="Käsitellyt puhelinklikkaukset">Puhelut</th>
                <th className="num" title="Mediaani sivustolta tulleesta liidistä ensimmäiseen kirjaukseen">Vasteaika</th>
                <th className="num" title="Kaikki henkilön kirjaukset tapahtumalokissa jaksolla">Kirjaukset</th>
              </tr>
            </thead>
            <tbody>
              {d.owners.map((o) => {
                const u = users.find((x) => x.id === o.user_id);
                return (
                  <tr key={o.user_id ?? "none"}>
                    <td>
                      <span className="rp-person">
                        <Avatar user={u} size={22} />
                        <span><strong>{u?.name ?? "Ei vastuuhenkilöä"}</strong>{u && <span className="muted small"> {ROLE_LABELS[u.role]}</span>}</span>
                      </span>
                    </td>
                    <td className="num">{num(o.leads)}</td>
                    <td className="num">{num(o.open)}</td>
                    <td className={`num ${o.stale ? "rp-warn" : ""}`}>{num(o.stale)}</td>
                    <td className={`num ${o.overdue ? "rp-warn" : ""}`}>{num(o.overdue)}</td>
                    <td className="num">{num(o.showings)}</td>
                    <td className="num">{num(o.deals)}</td>
                    <td className="num">{num(o.calls_handled)}</td>
                    <td className="num">{hoursFmt(o.median_response_hours)}</td>
                    <td className="num">{num(o.actions)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : <Empty>Ei vielä tiimin dataa.</Empty>}
      </Section>
      <p className="muted small rp-foot">
        Vasteaika lasketaan sivustolta automaattisesti tulleista liideistä: aika liidin saapumisesta ensimmäiseen kirjaukseen
        (vaiheen muutos, kommentti tai muu päivitys). Kirjaukset ovat kaikki tekijän nimellä tallennetut muutokset.
      </p>
    </>
  );
}
