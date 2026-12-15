/**
 * Marque de l'application : deux écrans reliés par un fil de signal.
 * `live` fait circuler une impulsion sur le fil (écran de connexion, attente de confirmation).
 */
export function SignalMark({ size = 28, live = false }: { size?: number; live?: boolean }) {
  return (
    <svg
      className={live ? 'signal-mark signal-mark--live' : 'signal-mark'}
      viewBox="0 0 48 32"
      width={size * 1.5}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2" y="7" width="14" height="10" rx="2" className="signal-mark__screen" />
      <path d="M6 21h6" className="signal-mark__screen" />
      <rect x="32" y="7" width="14" height="10" rx="2" className="signal-mark__screen" />
      <path d="M36 21h6" className="signal-mark__screen" />
      <path d="M16 12h16" className="signal-mark__wire" />
      <circle cx="24" cy="12" r="2.25" className="signal-mark__pulse" />
    </svg>
  );
}
