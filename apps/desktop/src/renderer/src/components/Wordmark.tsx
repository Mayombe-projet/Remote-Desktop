/**
 * Nom de l'application mis en forme : « Mosika » plein, un losange ocre (motif Kuba) à la place du
 * trait d'union, « Desk » plus léger et espacé. Lu « Mosika-Desk » par les lecteurs d'écran.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={`wordmark ${className ?? ''}`} aria-label="Mosika-Desk" role="img">
      <span className="wordmark__main" aria-hidden="true">
        Mosika
      </span>
      <span className="wordmark__sep" aria-hidden="true" />
      <span className="wordmark__sub" aria-hidden="true">
        Desk
      </span>
    </span>
  );
}
