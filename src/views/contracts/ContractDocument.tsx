import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { renderTemplate, type ContractData, type ContractKind } from "../../../shared/contracts";

/** A4-sivun näköinen kauppakirja. Sama sisältö näytetään esikatselussa ja tulosteessa. */
export function ContractDocument({ body, data, kind, draft, footer }: {
  body: string; data: ContractData; kind: ContractKind; draft?: boolean; footer?: string;
}) {
  const html = useMemo(() => renderTemplate(body, data, kind).html, [body, data, kind]);
  return (
    <div className="ck-doc" data-footer={footer}>
      {draft && <div className="ck-watermark" aria-hidden>LUONNOS</div>}
      <div className="ck-doc-inner" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

/** Esikatselu, joka skaalaa A4-sivun näkymän levyiseksi. */
export function ScaledPreview(props: Parameters<typeof ContractDocument>[0]) {
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, (el.clientWidth - 24) / 794)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="ck-preview" ref={wrap}>
      <div className="ck-preview-page" style={{ zoom: scale }}>
        <ContractDocument {...props} />
      </div>
    </div>
  );
}

/**
 * Tulostus: kauppakirja piirretään erilliseen tulostusalueeseen ja selaimen tulostusikkuna avataan.
 * Tulostusikkunasta valitaan "Tallenna PDF:nä" tai tulostin.
 */
export function usePrint() {
  const [job, setJob] = useState<Parameters<typeof ContractDocument>[0] | null>(null);
  useEffect(() => {
    if (!job) return;
    const prevTitle = document.title;
    document.title = job.footer ?? "Kauppakirja";
    document.body.classList.add("ck-printing");
    const done = () => {
      document.body.classList.remove("ck-printing");
      document.title = prevTitle;
      setJob(null);
    };
    window.addEventListener("afterprint", done, { once: true });
    // Annetaan selaimelle hetki piirtää tulostusalue ja ladata fontit.
    const t = window.setTimeout(() => {
      document.fonts?.ready.then(() => window.print()).catch(() => window.print());
      // Joissain mobiiliselaimissa afterprint ei laukea.
      window.setTimeout(() => document.body.classList.contains("ck-printing") && done(), 60000);
    }, 50);
    return () => { window.clearTimeout(t); window.removeEventListener("afterprint", done); };
  }, [job]);
  const portal = job ? createPortal(<div className="ck-print-root"><ContractDocument {...job} /></div>, document.body) : null;
  return { print: setJob, portal };
}
