import { useCallback, useEffect, useState } from 'react';

const KEY = 'bureau.pinned-conversations';
const EVENT = 'bureau:pins';

function read(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Conversations épinglées en tête de liste (mémorisées sur cet ordinateur). */
export function usePins(): { pins: string[]; toggle(id: string): void } {
  const [pins, setPins] = useState(read);
  useEffect(() => {
    const sync = () => setPins(read());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  const toggle = useCallback((id: string) => {
    const current = read();
    const next = current.includes(id) ? current.filter((x) => x !== id) : [id, ...current].slice(0, 50);
    localStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { pins, toggle };
}

const DRAFT = (id: string) => `bureau.draft.${id}`;

/** Brouillon d'une conversation (si l'option « Garder les brouillons » est active). */
export const drafts = {
  get: (id: string) => localStorage.getItem(DRAFT(id)) ?? '',
  set: (id: string, text: string) =>
    text.trim() ? localStorage.setItem(DRAFT(id), text) : localStorage.removeItem(DRAFT(id)),
  has: (id: string) => (localStorage.getItem(DRAFT(id)) ?? '').trim().length > 0,
};
