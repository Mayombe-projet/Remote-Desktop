/**
 * Marque Mosika-Desk : un baobab sur une tuile vert forêt. Ses branches finissent en points ocre,
 * comme des appareils reliés à une même racine malgré la distance (« mosika » : « loin » en lingala).
 * `live` fait battre les points (écran de démarrage, connexion temps réel établie).
 */
export function SignalMark({ size = 28, live = false }: { size?: number; live?: boolean }) {
  return (
    <svg
      className={live ? 'signal-mark signal-mark--live' : 'signal-mark'}
      viewBox="0 0 32 32"
      width={size * 1.15}
      height={size * 1.15}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="30" height="30" rx="8" className="signal-mark__tile" />
      <path
        d="M13.5 26V17.5c0-1.5-.6-2.5-2-3.5M18.5 26V17.5c0-1.5.6-2.5 2-3.5M16 14V9.5"
        className="signal-mark__trunk"
      />
      <path d="M11.5 14 8 10.5M20.5 14l3.5-3.5M16 9.5l-3-3M16 9.5l3-3" className="signal-mark__branch" />
      <circle cx="8" cy="10.5" r="1.7" className="signal-mark__node" />
      <circle cx="13" cy="6.5" r="1.7" className="signal-mark__node" />
      <circle cx="19" cy="6.5" r="1.7" className="signal-mark__node" />
      <circle cx="24" cy="10.5" r="1.7" className="signal-mark__node" />
      <path d="M10.5 26h11" className="signal-mark__ground" />
    </svg>
  );
}
