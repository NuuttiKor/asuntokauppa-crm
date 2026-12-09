import type { IssueStatus } from "../../shared/constants";

export function StatusIcon({ status, size = 14 }: { status: IssueStatus; size?: number }) {
  const c = {
    backlog: "var(--muted)",
    todo: "var(--text-2)",
    in_progress: "#f2c94c",
    in_review: "#3aa76d",
    done: "#0b6b48",
    canceled: "var(--muted)",
  }[status];
  const r = 6;
  const common = { width: size, height: size, viewBox: "0 0 14 14", "aria-hidden": true } as const;
  if (status === "backlog")
    return (
      <svg {...common}><circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" strokeDasharray="2 2" /></svg>
    );
  if (status === "todo")
    return <svg {...common}><circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" /></svg>;
  if (status === "in_progress" || status === "in_review") {
    const frac = status === "in_progress" ? 0.5 : 0.75;
    const a = frac * 2 * Math.PI;
    const x = 7 + 3.5 * Math.sin(a);
    const y = 7 - 3.5 * Math.cos(a);
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" />
        <path d={`M7 7 V3.5 A3.5 3.5 0 ${frac > 0.5 ? 1 : 0} 1 ${x} ${y} Z`} fill={c} />
      </svg>
    );
  }
  if (status === "done")
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="7" fill={c} />
        <path d="M4.2 7.2 6.1 9l3.7-4" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  return (
    <svg {...common}>
      <circle cx="7" cy="7" r="7" fill={c} />
      <path d="M4.8 4.8l4.4 4.4M9.2 4.8 4.8 9.2" stroke="var(--bg)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function PriorityIcon({ priority, size = 14 }: { priority: number; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 14 14", "aria-hidden": true } as const;
  if (priority === 0)
    return (
      <svg {...common}>
        {[2, 6, 10].map((x) => <rect key={x} x={x - 0.5} y="6.25" width="2" height="1.5" rx=".5" fill="var(--muted)" />)}
      </svg>
    );
  if (priority === 1)
    return (
      <svg {...common}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="#eb5757" />
        <rect x="6.25" y="3.5" width="1.5" height="4.5" rx=".75" fill="#fff" />
        <circle cx="7" cy="10" r=".9" fill="#fff" />
      </svg>
    );
  const filled = 5 - priority; // 2 => 3 palkkia, 3 => 2, 4 => 1
  return (
    <svg {...common}>
      {[0, 1, 2].map((i) => (
        <rect key={i} x={1.5 + i * 4} y={9 - i * 3} width="3" height={3.5 + i * 3} rx="1"
          fill={i < filled ? "var(--text-2)" : "var(--border-strong)"} />
      ))}
    </svg>
  );
}

const paths = {
  issues: "M3 4.5h10M3 8h10M3 11.5h6",
  home: "M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5h-3.5v-4h-3v4H3a.5.5 0 0 1-.5-.5z",
  building: "M3 14V3.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1V14M10 6.5h2.5a.5.5 0 0 1 .5.5v7M2 14h12M5.5 5h2M5.5 7.5h2M5.5 10h2",
  activity: "M2 8h3l2-4.5L9 12l2-4h3",
  team: "M5.5 7.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5zM1.5 13c0-2.2 1.8-4 4-4s4 1.8 4 4M10.5 3.2a2.2 2.2 0 0 1 0 4.2M12 9.3c1.5.6 2.5 2 2.5 3.7",
  plus: "M8 3v10M3 8h10",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.5-3.5",
  back: "M10 3 5 8l5 5",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  folder: "M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z",
  link: "M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1",
  close: "M4 4l8 8M12 4l-8 8",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5",
  doc: "M4 2h5.5L12 4.5V14H4zM9.5 2v2.5H12M6 7.5h4M6 10h4",
  print: "M4.5 6V2.5h7V6M4.5 11.5H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1h-1.5M4.5 9.5h7v4h-7z",
  calendar: "M3 4h10v9H3zM3 7h10M6 2.5v3M10 2.5v3",
  megaphone: "M2.5 6.5v3h2l5 3v-9l-5 3zM4.5 9.5l1 4h1.5l-.5-3.5M12 6a2.5 2.5 0 0 1 0 4",
  chart: "M2.5 13.5h11M4 11V8M7 11V4.5M10 11V6.5M13 11V3",
  bulb: "M6 12.5h4M6.5 14.5h3M5.8 10.5C4.6 9.6 4 8.4 4 7a4 4 0 1 1 8 0c0 1.4-.6 2.6-1.8 3.5-.3.3-.5.6-.5 1v.5H6.3V11.5c0-.4-.2-.7-.5-1z",
  key: "M7.3 8H14M12 8v2.5M10 8v2M4.8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01M3 8a.5.5 0 1 0 1 0 .5.5 0 0 0-1 0zM7.5 8a.5.5 0 1 0 1 0 .5.5 0 0 0-1 0zM12 8a.5.5 0 1 0 1 0 .5.5 0 0 0-1 0z",
  user: "M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5c0-2.5 2.2-4.5 5-4.5s5 2 5 4.5",
} as const;

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}
