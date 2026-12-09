// Ideapankki: whiteboard-tyylinen taulu tulevaisuuden ideoille.
// Tietokoneella vapaa taulu (laput, alueet, siirtely, zoomaus); puhelimessa oletuksena lista alueittain.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState } from "../../components/ui";
import {
  GROUP_MIN_H, GROUP_MIN_W, IDEA_CLOSED, NOTE_H, NOTE_W, groupAt,
  type Idea, type IdeaBoard, type IdeaGroup,
} from "../../../shared/ideas";
import { IdeaModal, NewIdeaModal, NewGroupModal, NoteBody, type NewIdeaDefaults } from "./parts";
import "./ideas.css";

type View = "taulu" | "lista";
type Cam = { x: number; y: number; z: number };

const isMobile = () => window.matchMedia("(max-width: 860px)").matches;
const loadView = (): View => (localStorage.getItem("ideat.view") as View | null) ?? (isMobile() ? "lista" : "taulu");
const loadCam = (): Cam | null => {
  try { const c = JSON.parse(localStorage.getItem("ideat.cam") ?? "null"); return c && Number.isFinite(c.z) ? c : null; } catch { return null; }
};

export function IdeasView({ ideaId }: { ideaId: number | null }) {
  const { toast } = useStore();
  const { navigate } = useRouter();
  const [board, setBoard] = useState<IdeaBoard | null>(null);
  const [view, setViewState] = useState<View>(loadView);
  const [q, setQ] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [newIdea, setNewIdea] = useState<NewIdeaDefaults | null>(null);
  const [newGroup, setNewGroup] = useState(false);
  const busy = useRef(false); // vedon aikana ei päivitetä palvelimelta

  // Puhelimen pyöreä plus-nappi (App.tsx) lähettää tämän tapahtuman.
  useEffect(() => {
    const onNew = () => setNewIdea({});
    window.addEventListener("ideat:uusi", onNew);
    return () => window.removeEventListener("ideat:uusi", onNew);
  }, []);

  const setView = (v: View) => { setViewState(v); localStorage.setItem("ideat.view", v); };

  const load = useCallback(async () => {
    if (busy.current) return;
    try { setBoard(await api.get<IdeaBoard>("/ideas")); } catch (e) { toast((e as Error).message); }
  }, [toast]);

  useEffect(() => {
    load();
    // Muiden tekemät muutokset näkyvät puolen minuutin sisällä ja heti, kun ikkunaan palataan.
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 30_000);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(t); window.removeEventListener("focus", load); };
  }, [load]);

  const upsertIdea = useCallback((i: Idea) => setBoard((b) => b && ({ ...b, ideas: b.ideas.some((x) => x.id === i.id) ? b.ideas.map((x) => (x.id === i.id ? i : x)) : [...b.ideas, i] })), []);
  const removeIdea = useCallback((id: number) => setBoard((b) => b && ({ ...b, ideas: b.ideas.filter((x) => x.id !== id) })), []);

  const s = q.trim().toLowerCase();
  const matches = useCallback((i: Idea) => !s || [i.title, i.body].some((v) => v?.toLowerCase().includes(s)), [s]);
  const visible = useMemo(() => (board?.ideas ?? []).filter((i) => showClosed || !IDEA_CLOSED.includes(i.status)), [board, showClosed]);
  const closedCount = (board?.ideas.length ?? 0) - (board?.ideas.filter((i) => !IDEA_CLOSED.includes(i.status)).length ?? 0);

  const openIdea = (id: number) => navigate(`/ideat/${id}`);
  const current = ideaId != null ? board?.ideas.find((i) => i.id === ideaId) : undefined;

  return (
    <div className={`ideas-page ideas-${view}`}>
      <header className="page-head">
        <h1>Ideapankki</h1>
        <div className="ideas-seg" role="tablist" aria-label="Näkymä">
          <button role="tab" aria-selected={view === "taulu"} className={view === "taulu" ? "on" : ""} onClick={() => setView("taulu")}>Taulu</button>
          <button role="tab" aria-selected={view === "lista"} className={view === "lista" ? "on" : ""} onClick={() => setView("lista")}>Lista</button>
        </div>
        <label className="ideas-closed small">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          Näytä toteutetut ja Ei nyt -ideat{closedCount ? ` (${closedCount})` : ""}
        </label>
        <input className="search" placeholder="Hae ideoista…" value={q} onChange={(e) => setQ(e.target.value)} />
        {view === "taulu" && <button className="btn hide-mobile" onClick={() => setNewGroup(true)}><Icon name="plus" size={14} /> Uusi alue</button>}
        <button className="btn btn-primary ideas-new" onClick={() => setNewIdea({})}><Icon name="plus" size={14} /> Uusi idea</button>
      </header>

      {!board ? <div className="splash">Ladataan…</div>
        : view === "taulu" ? (
          <Board board={board} ideas={visible} matches={matches} setBoard={setBoard} busy={busy}
            onOpen={openIdea} onNew={setNewIdea} upsertIdea={upsertIdea} />
        ) : (
          <IdeaList board={board} ideas={visible.filter(matches)} onOpen={openIdea} onNew={setNewIdea} searching={!!s} />
        )}

      {newIdea && board && (
        <NewIdeaModal groups={board.groups} defaults={newIdea} onClose={() => setNewIdea(null)}
          onCreated={(i) => { upsertIdea(i); setNewIdea(null); toast("Idea lisätty"); }} />
      )}
      {newGroup && (
        <NewGroupModal onClose={() => setNewGroup(false)}
          onCreated={(g) => { setBoard((b) => b && ({ ...b, groups: [...b.groups, g] })); setNewGroup(false); toast(`Alue ${g.title} lisätty`); }} />
      )}
      {ideaId != null && board && (current
        ? <IdeaModal key={current.id} idea={current} groups={board.groups} onClose={() => navigate("/ideat")} onChange={upsertIdea}
            onDeleted={(id) => { removeIdea(id); navigate("/ideat"); }} />
        : <MissingIdea onClose={() => navigate("/ideat")} />)}
    </div>
  );
}

function MissingIdea({ onClose }: { onClose: () => void }) {
  useEffect(() => { const t = window.setTimeout(onClose, 2500); return () => window.clearTimeout(t); }, [onClose]);
  return <div className="toast" role="status">Ideaa ei löytynyt, se on ehkä poistettu.</div>;
}

// ---------------------------------------------------------------------------
// Lista (puhelin ja halutessa tietokone)
// ---------------------------------------------------------------------------

function IdeaList({ board, ideas, onOpen, onNew, searching }: {
  board: IdeaBoard; ideas: Idea[]; onOpen: (id: number) => void; onNew: (d: NewIdeaDefaults) => void; searching: boolean;
}) {
  const sections: { group: IdeaGroup | null; items: Idea[] }[] = [
    ...[...board.groups].sort((a, b) => a.y - b.y || a.x - b.x).map((g) => ({ group: g, items: ideas.filter((i) => i.group_id === g.id) })),
    { group: null, items: ideas.filter((i) => i.group_id == null || !board.groups.some((g) => g.id === i.group_id)) },
  ].filter((sec) => sec.group || sec.items.length);
  const sortIdeas = (l: Idea[]) => [...l].sort((a, b) => b.votes - a.votes || b.created_at.localeCompare(a.created_at));

  if (!board.ideas.length)
    return (
      <EmptyState title="Ideapankki on vielä tyhjä">
        Lisää ensimmäinen idea napista <strong>Uusi idea</strong>. Mikä tahansa käy: kampanja, yhteistyö, uusi palvelu tai parannus.
      </EmptyState>
    );
  return (
    <div className="idea-list">
      {sections.map(({ group, items }) => (
        <section key={group?.id ?? "none"} className={`idea-sec gcolor-${group?.color ?? "none"}`}>
          <div className="idea-sec-head">
            <span className="idea-sec-dot" />
            <h2>{group?.title ?? "Ilman aluetta"}</h2>
            <span className="muted small">{items.length}</span>
            <span className="spacer" />
            {!searching && <button className="btn btn-small" onClick={() => onNew({ group_id: group?.id ?? null })}><Icon name="plus" size={12} /> Idea</button>}
          </div>
          {items.length ? (
            <div className="idea-cards">
              {sortIdeas(items).map((i) => (
                <button key={i.id} className={`note note-${i.color} note-card`} onClick={() => onOpen(i.id)}>
                  <NoteBody idea={i} />
                </button>
              ))}
            </div>
          ) : <p className="muted small idea-sec-empty">{searching ? "Ei osumia." : "Ei vielä ideoita tällä alueella."}</p>}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Taulu
// ---------------------------------------------------------------------------

type Drag =
  | { kind: "pan"; sx: number; sy: number; cam: Cam }
  | { kind: "note"; id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: "group"; id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean; notes: { id: number; x: number; y: number }[] }
  | { kind: "resize"; id: number; sx: number; sy: number; ow: number; oh: number };

function Board({ board, ideas, matches, setBoard, busy, onOpen, onNew, upsertIdea }: {
  board: IdeaBoard; ideas: Idea[]; matches: (i: Idea) => boolean;
  setBoard: React.Dispatch<React.SetStateAction<IdeaBoard | null>>; busy: React.MutableRefObject<boolean>;
  onOpen: (id: number) => void; onNew: (d: NewIdeaDefaults) => void; upsertIdea: (i: Idea) => void;
}) {
  const { toast } = useStore();
  const wrap = useRef<HTMLDivElement>(null);
  const [cam, setCamState] = useState<Cam>(() => loadCam() ?? { x: 0, y: 0, z: 1 });
  const camRef = useRef(cam);
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; cam: Cam; mx: number; my: number } | null>(null);
  const [lifted, setLifted] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const fitted = useRef(!!loadCam());

  const setCam = useCallback((c: Cam) => {
    camRef.current = c;
    setCamState(c);
    localStorage.setItem("ideat.cam", JSON.stringify(c));
  }, []);

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const boxes = [...board.groups.map((g) => [g.x, g.y, g.x + g.w, g.y + g.h]), ...ideas.map((i) => [i.x, i.y, i.x + NOTE_W, i.y + NOTE_H])];
    if (!boxes.length) return setCam({ x: 40, y: 40, z: 1 });
    const minX = Math.min(...boxes.map((b) => b[0])), minY = Math.min(...boxes.map((b) => b[1]));
    const maxX = Math.max(...boxes.map((b) => b[2])), maxY = Math.max(...boxes.map((b) => b[3]));
    const pad = 32;
    const z = Math.max(0.25, Math.min(1.2, Math.min((el.clientWidth - pad * 2) / (maxX - minX), (el.clientHeight - pad * 2) / (maxY - minY))));
    setCam({ x: (el.clientWidth - (maxX - minX) * z) / 2 - minX * z, y: Math.max(pad, (el.clientHeight - (maxY - minY) * z) / 2) - minY * z, z });
  }, [board.groups, ideas, setCam]);

  useEffect(() => { if (!fitted.current) { fitted.current = true; fit(); } }, [fit]);

  const toBoard = (clientX: number, clientY: number) => {
    const r = wrap.current!.getBoundingClientRect();
    const c = camRef.current;
    return { x: (clientX - r.left - c.x) / c.z, y: (clientY - r.top - c.y) / c.z };
  };

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = wrap.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const mx = (clientX ?? r.left + r.width / 2) - r.left;
    const my = (clientY ?? r.top + r.height / 2) - r.top;
    const c = camRef.current;
    const z = Math.max(0.2, Math.min(2.5, c.z * factor));
    setCam({ x: mx - ((mx - c.x) / c.z) * z, y: my - ((my - c.y) / c.z) * z, z });
  }, [setCam]);

  // Hiiren rulla / kosketuslevy: vieritys liikuttaa taulua, Ctrl/⌘ + rulla (ja nipistys) zoomaa.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
      else { const c = camRef.current; setCam({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }); }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, setCam]);

  const patchIdea = async (id: number, body: Record<string, unknown>) => {
    try { upsertIdea(await api.patch<Idea>(`/ideas/${id}`, body)); } catch (e) { toast((e as Error).message); }
  };
  const patchGroup = async (id: number, body: Record<string, unknown>) => {
    try { setBoard(await api.patch<IdeaBoard>(`/ideas/groups/${id}`, body)); } catch (e) { toast((e as Error).message); }
  };

  // --- Osoitintapahtumat ---------------------------------------------------
  const startDrag = (e: RPointerEvent, d: Drag) => {
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === "mouse") return;
    drag.current = d;
    busy.current = true;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
  };

  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const c = camRef.current;
    const dx = (e.clientX - d.sx) / (d.kind === "pan" ? 1 : c.z);
    const dy = (e.clientY - d.sy) / (d.kind === "pan" ? 1 : c.z);
    if (d.kind === "pan") return setCam({ ...d.cam, x: d.cam.x + dx, y: d.cam.y + dy });
    if (d.kind === "resize") {
      return setBoard((b) => b && ({ ...b, groups: b.groups.map((g) => (g.id === d.id ? { ...g, w: Math.max(GROUP_MIN_W, d.ow + dx), h: Math.max(GROUP_MIN_H, d.oh + dy) } : g)) }));
    }
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) return;
    d.moved = true;
    if (d.kind === "note") {
      setLifted(d.id);
      setBoard((b) => b && ({ ...b, ideas: b.ideas.map((i) => (i.id === d.id ? { ...i, x: d.ox + dx, y: d.oy + dy } : i)) }));
    } else {
      setBoard((b) => b && ({
        ...b,
        groups: b.groups.map((g) => (g.id === d.id ? { ...g, x: d.ox + dx, y: d.oy + dy } : g)),
        ideas: b.ideas.map((i) => { const n = d.notes.find((x) => x.id === i.id); return n ? { ...i, x: n.x + dx, y: n.y + dy } : i; }),
      }));
    }
  };

  const onUp = (e: PointerEvent) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointercancel", onUp);
    window.removeEventListener("pointerup", onUp);
    const d = drag.current;
    drag.current = null;
    busy.current = false;
    setLifted(null);
    if (!d || d.kind === "pan") return;
    const c = camRef.current;
    const dx = Math.round((e.clientX - d.sx) / c.z);
    const dy = Math.round((e.clientY - d.sy) / c.z);
    if (d.kind === "note") {
      if (!d.moved) return onOpen(d.id);
      const x = d.ox + dx, y = d.oy + dy;
      setBoard((b) => b && ({ ...b, ideas: b.ideas.map((i) => (i.id === d.id ? { ...i, x, y, group_id: groupAt(b.groups, x, y) } : i)) }));
      patchIdea(d.id, { x, y });
    } else if (d.kind === "group") {
      if (d.moved) patchGroup(d.id, { x: d.ox + dx, y: d.oy + dy });
    } else if (d.kind === "resize") {
      patchGroup(d.id, { w: Math.max(GROUP_MIN_W, d.ow + dx), h: Math.max(GROUP_MIN_H, d.oh + dy) });
    }
  };

  // Taustan veto liikuttaa taulua; kaksi sormea zoomaa.
  const onBgDown = (e: RPointerEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t !== e.currentTarget && !t.classList.contains("board-layer") && !t.classList.contains("group-body")) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      drag.current = null;
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), cam: camRef.current, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      return;
    }
    startDrag(e, { kind: "pan", sx: e.clientX, sy: e.clientY, cam: camRef.current });
  };
  const onBgMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const r = wrap.current!.getBoundingClientRect();
      const mx = p.mx - r.left, my = p.my - r.top;
      const z = Math.max(0.2, Math.min(2.5, p.cam.z * (Math.hypot(a.x - b.x, a.y - b.y) / p.d)));
      setCam({ x: mx - ((mx - p.cam.x) / p.cam.z) * z, y: my - ((my - p.cam.y) / p.cam.z) * z, z });
    }
  };
  const onBgUp = (e: RPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  const onBgDouble = (e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t !== e.currentTarget && !t.classList.contains("board-layer") && !t.classList.contains("group-body")) return;
    const p = toBoard(e.clientX, e.clientY);
    const x = Math.round(p.x - NOTE_W / 2), y = Math.round(p.y - NOTE_H / 2);
    onNew({ x, y, group_id: groupAt(board.groups, x, y) });
  };

  const ordered = useMemo(() => [...ideas].sort((a, b) => (a.id === lifted ? 1 : b.id === lifted ? -1 : 0)), [ideas, lifted]);

  return (
    <div className="board-wrap" ref={wrap} onPointerDown={onBgDown} onPointerMove={onBgMove} onPointerUp={onBgUp} onPointerCancel={onBgUp}
      onDoubleClick={onBgDouble}
      style={{ backgroundPosition: `${cam.x}px ${cam.y}px`, backgroundSize: `${24 * cam.z}px ${24 * cam.z}px` }}>
      <div className="board-layer" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
        {board.groups.map((g) => (
          <div key={g.id} className={`group gcolor-${g.color}`} style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
            <div className="group-head"
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("button, input")) return;
                startDrag(e, {
                  kind: "group", id: g.id, sx: e.clientX, sy: e.clientY, ox: g.x, oy: g.y, moved: false,
                  notes: board.ideas.filter((i) => i.group_id === g.id).map((i) => ({ id: i.id, x: i.x, y: i.y })),
                });
              }}
              onDoubleClick={(e) => { e.stopPropagation(); setRenaming(g.id); }}>
              {renaming === g.id ? (
                <input autoFocus defaultValue={g.title} className="group-rename" aria-label="Alueen nimi"
                  onBlur={(e) => { setRenaming(null); const v = e.target.value.trim(); if (v && v !== g.title) patchGroup(g.id, { title: v }); }}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(null); }} />
              ) : <span className="group-title" title="Kaksoisnapsauta nimetäksesi uudelleen">{g.title}</span>}
              <span className="group-count">{board.ideas.filter((i) => i.group_id === g.id && ideas.includes(i)).length}</span>
              <span className="spacer" />
              <GroupMenu group={g} onPatch={(b) => patchGroup(g.id, b)} onRename={() => setRenaming(g.id)}
                onAdd={() => onNew({ group_id: g.id })}
                onDelete={async () => {
                  if (!confirmDelete(g.title)) return;
                  try {
                    await api.del(`/ideas/groups/${g.id}`);
                    setBoard((b) => b && ({ ...b, groups: b.groups.filter((x) => x.id !== g.id), ideas: b.ideas.map((i) => (i.group_id === g.id ? { ...i, group_id: null } : i)) }));
                    toast(`Alue ${g.title} poistettu, ideat jäivät taululle`);
                  } catch (err) { toast((err as Error).message); }
                }} />
            </div>
            <div className="group-body" />
            <div className="group-resize" title="Muuta kokoa" onPointerDown={(e) => startDrag(e, { kind: "resize", id: g.id, sx: e.clientX, sy: e.clientY, ow: g.w, oh: g.h })} />
          </div>
        ))}
        {ordered.map((i) => (
          <div key={i.id} role="button" tabIndex={0} aria-label={i.title}
            className={`note note-${i.color} ${lifted === i.id ? "note-lifted" : ""} ${matches(i) ? "" : "note-dim"} ${IDEA_CLOSED.includes(i.status) ? "note-closed" : ""}`}
            style={{ left: i.x, top: i.y, width: NOTE_W, height: NOTE_H }}
            onPointerDown={(e) => startDrag(e, { kind: "note", id: i.id, sx: e.clientX, sy: e.clientY, ox: i.x, oy: i.y, moved: false })}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(i.id); } }}>
            <NoteBody idea={i} compact />
          </div>
        ))}
      </div>

      {!board.ideas.length && (
        <div className="board-hint">
          <strong>Taulu on vielä tyhjä.</strong> Lisää idea napista <em>Uusi idea</em> tai kaksoisnapsauta taulua siihen kohtaan, johon haluat lapun.
          Lappuja voi vetää alueelta toiselle.
        </div>
      )}

      <div className="board-tools" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <button className="icon-btn" onClick={() => zoomAt(1 / 1.2)} aria-label="Loitonna">−</button>
        <span className="board-zoom">{Math.round(cam.z * 100)} %</span>
        <button className="icon-btn" onClick={() => zoomAt(1.2)} aria-label="Lähennä">+</button>
        <button className="btn btn-small" onClick={fit}>Näytä kaikki</button>
      </div>
      <div className="board-help small muted hide-mobile">Vedä taustaa liikkuaksesi · Ctrl + rulla zoomaa · kaksoisnapsautus lisää lapun</div>
    </div>
  );
}

function confirmDelete(title: string) {
  // Selaimen oma vahvistus on selkein ei-teknisille käyttäjille; ideat eivät katoa, vain alue.
  return window.confirm(`Poistetaanko alue "${title}"? Alueen ideat jäävät taululle ilman aluetta.`);
}

function GroupMenu({ group, onPatch, onRename, onAdd, onDelete }: {
  group: IdeaGroup; onPatch: (b: Record<string, unknown>) => void; onRename: () => void; onAdd: () => void; onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <span className="group-menu" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button className="group-btn" onClick={onAdd} title="Lisää idea tälle alueelle"><Icon name="plus" size={14} /></button>
      <button className="group-btn" onClick={() => setOpen((o) => !o)} aria-label="Alueen valinnat">⋯</button>
      {open && (
        <div className="group-pop" onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => { setOpen(false); onRename(); }}>Nimeä uudelleen</button>
          <div className="group-pop-colors">
            {(["vihrea", "sininen", "oranssi", "violetti", "pinkki", "keltainen"] as const).map((c) => (
              <button key={c} className={`swatch gcolor-${c} ${group.color === c ? "on" : ""}`} aria-label={c} onClick={() => { setOpen(false); onPatch({ color: c }); }} />
            ))}
          </div>
          <button className="danger" onClick={() => { setOpen(false); onDelete(); }}>Poista alue</button>
        </div>
      )}
    </span>
  );
}
