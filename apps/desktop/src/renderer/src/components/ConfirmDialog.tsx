import { type ReactNode, useEffect, useId, useRef } from 'react';
import { Icon, type IconName } from './Icon';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  icon?: IconName;
  /** Pendant l'action : boutons désactivés, libellé de progression. */
  pending?: boolean;
  pendingLabel?: string;
  onConfirm(): void;
  onCancel(): void;
}

/**
 * Fenêtre de confirmation modale (élément <dialog> natif) : le focus reste dans la fenêtre,
 * Échap ou un clic sur le fond annule, et le focus revient au bouton d'origine à la fermeture.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Annuler',
  icon = 'logout',
  pending = false,
  pendingLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onCancel();
      }}
      onClick={(e) => {
        // Clic sur le fond (hors du contenu) : même effet qu'Annuler.
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
    >
      <div className="confirm__body">
        <span className="confirm__icon" aria-hidden="true">
          <Icon name={icon} size={22} />
        </span>
        <h2 id={titleId} className="confirm__title">
          {title}
        </h2>
        <div className="confirm__text">{children}</div>
        <div className="confirm__actions">
          <button type="button" className="button" onClick={onCancel} disabled={pending} autoFocus>
            {cancelLabel}
          </button>
          <button type="button" className="button button--primary" onClick={onConfirm} disabled={pending}>
            {pending ? (pendingLabel ?? confirmLabel) : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
