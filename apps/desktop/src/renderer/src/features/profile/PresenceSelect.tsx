import type { PresenceStatus } from '@bureau/shared';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';

/** Les quatre statuts, avec leur effet concret pour les autres. */
interface Status {
  value: PresenceStatus;
  label: string;
  detail: string;
}
const AVAILABLE: Status = {
  value: 'AVAILABLE',
  label: 'Disponible',
  detail: 'Vos contacts vous voient en ligne.',
};
const STATUSES: Status[] = [
  AVAILABLE,
  { value: 'BUSY', label: 'Occupé', detail: 'Visible, mais signalé comme indisponible.' },
  { value: 'AWAY', label: 'Absent', detail: 'Vous êtes loin de votre poste.' },
  { value: 'INVISIBLE', label: 'Invisible', detail: 'Vous apparaissez hors ligne.' },
];

function Dot({ status }: { status: PresenceStatus }) {
  return <span className={`presence-dot presence-dot--${status.toLowerCase()}`} aria-hidden="true" />;
}

interface Props {
  label: string;
  value: PresenceStatus;
  onChange: (value: PresenceStatus) => void;
}

/** Liste déroulante du statut de présence (motif « combobox à liste », utilisable au clavier). */
export function PresenceSelect({ label, value, onChange }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => STATUSES.findIndex((s) => s.value === value));
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const current = STATUSES.find((s) => s.value === value) ?? AVAILABLE;

  // Un clic ailleurs referme la liste.
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  function show() {
    setActive(STATUSES.findIndex((s) => s.value === value));
    setOpen(true);
  }

  function pick(i: number) {
    const s = STATUSES[i];
    if (s) onChange(s.value);
    setOpen(false);
    button.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent) {
    const last = STATUSES.length - 1;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    const moves: Record<string, () => number> = {
      ArrowDown: () => Math.min(active + 1, last),
      ArrowUp: () => Math.max(active - 1, 0),
      Home: () => 0,
      End: () => last,
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      setActive(move());
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div className="presence-select" ref={root}>
      <span className="presence-select__label" id={`${id}-label`}>
        {label}
      </span>
      <button
        ref={button}
        type="button"
        role="combobox"
        className={`presence-select__button${open ? ' is-open' : ''}`}
        aria-labelledby={`${id}-label`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
      >
        <Dot status={current.value} />
        <span className="presence-select__text">
          <span className="presence-select__value">{current.label}</span>
          <span className="presence-select__detail">{current.detail}</span>
        </span>
        <svg
          className="presence-select__chevron"
          viewBox="0 0 16 16"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <ul
          className="presence-select__list"
          role="listbox"
          id={`${id}-list`}
          aria-labelledby={`${id}-label`}
        >
          {STATUSES.map((s, i) => (
            <li
              key={s.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={s.value === value}
              className={`presence-select__option${i === active ? ' is-active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              <Dot status={s.value} />
              <span className="presence-select__text">
                <span className="presence-select__value">{s.label}</span>
                <span className="presence-select__detail">{s.detail}</span>
              </span>
              {s.value === value && (
                <svg
                  className="presence-select__check"
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  aria-hidden="true"
                >
                  <path
                    d="M3.5 8.5l3 3 6-7"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
