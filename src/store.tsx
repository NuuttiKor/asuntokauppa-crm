import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import type { Issue, Property, User } from "../shared/constants";

interface Store {
  me: User | null;
  users: User[];
  properties: Property[];
  issues: Issue[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  upsertIssue: (i: Issue) => void;
  removeIssue: (id: number) => void;
  upsertProperty: (p: Property) => void;
  removeProperty: (id: number) => void;
  upsertUser: (u: User) => void;
  userName: (id: number | null | undefined) => string;
  toast: (msg: string) => void;
  toastMsg: string | null;
}

const Ctx = createContext<Store>(null as unknown as Store);

function upsert<T extends { id: number }>(list: T[], item: T) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [item, ...list];
  const copy = list.slice();
  copy[i] = item;
  return copy;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [properties, setProperties] = useState<Property[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [m, u, p, i] = await Promise.all([
        api.get<User>("/me"),
        api.get<User[]>("/users"),
        api.get<Property[]>("/properties"),
        api.get<Issue[]>("/issues"),
      ]);
      setMe(m);
      setUsers(u);
      setProperties(p);
      setIssues(i);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((cur) => (cur === msg ? null : cur)), 3000);
  }, []);

  const value: Store = {
    me, users, properties, issues, loading, error, reload, toast, toastMsg,
    upsertIssue: (i) => setIssues((l) => upsert(l, i)),
    removeIssue: (id) => setIssues((l) => l.filter((x) => x.id !== id)),
    upsertProperty: (p) => setProperties((l) => upsert(l, p)),
    removeProperty: (id) => setProperties((l) => l.filter((x) => x.id !== id)),
    upsertUser: (u) => {
      setUsers((l) => upsert(l, u));
      setMe((m) => (m && m.id === u.id ? u : m));
    },
    userName: (id) => users.find((u) => u.id === id)?.name ?? "Järjestelmä",
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useStore = () => useContext(Ctx);
