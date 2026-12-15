import type { PublicUser } from '@bureau/shared';
import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { SignalMark } from '../../components/SignalMark';
import { useAuth } from './AuthContext';

/** Durée d'affichage de la confirmation avant que le bandeau ne se replie. */
const CONFIRMED_VISIBLE_MS = 5_000;

/**
 * Bandeau d'adresse e-mail : en attente, il indique qu'il écoute la confirmation ; dès que le lien
 * est ouvert (événement temps réel), il passe à l'état confirmé puis se replie.
 */
export function VerificationBanner({ user }: { user: PublicUser }) {
  const { emailJustVerified, acknowledgeEmailVerified } = useAuth();
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!emailJustVerified) return;
    const leave = setTimeout(() => setLeaving(true), CONFIRMED_VISIBLE_MS);
    const done = setTimeout(acknowledgeEmailVerified, CONFIRMED_VISIBLE_MS + 400);
    return () => {
      clearTimeout(leave);
      clearTimeout(done);
    };
  }, [emailJustVerified, acknowledgeEmailVerified]);

  if (user.emailVerified && !emailJustVerified) return null;

  if (user.emailVerified) {
    return (
      <section
        className={`verify verify--done${leaving ? ' verify--leaving' : ''}`}
        role="status"
        data-testid="email-verification"
      >
        <span className="verify__seal" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
            <path d="m6 12.5 4 4L18.5 8" className="verify__tick" />
          </svg>
        </span>
        <div className="verify__text">
          <p className="verify__title">Adresse e-mail confirmée</p>
          <p className="verify__body">
            {user.email} est vérifiée. Vous pouvez autoriser le contrôle à distance de vos appareils.
          </p>
        </div>
        <button type="button" className="icon-button" onClick={acknowledgeEmailVerified} aria-label="Fermer">
          <Icon name="close" size={18} />
        </button>
      </section>
    );
  }

  async function resend() {
    setSending(true);
    setFeedback(null);
    const r = await window.bureau.auth.resendVerification().catch(() => null);
    setSending(false);
    if (!r) setFeedback({ ok: false, text: 'Envoi impossible. Vérifiez votre connexion.' });
    else if (r.ok) setFeedback({ ok: true, text: `Nouveau lien envoyé à ${user.email}.` });
    else setFeedback({ ok: false, text: r.error.message });
  }

  return (
    <section className="verify" aria-labelledby="verify-title" data-testid="email-verification">
      <span className="verify__icon" aria-hidden="true">
        <Icon name="mail" size={22} />
      </span>
      <div className="verify__text">
        <p className="verify__title" id="verify-title">
          Confirmez votre adresse e-mail
        </p>
        <p className="verify__body">
          Ouvrez le lien envoyé à <strong>{user.email}</strong>. Cette page se mettra à jour toute seule.
        </p>
        {feedback && (
          <p className={feedback.ok ? 'verify__feedback' : 'verify__feedback error'} role="status">
            {feedback.text}
          </p>
        )}
      </div>
      <span className="verify__listening">
        <SignalMark size={14} live />
        En attente
      </span>
      <button type="button" className="button button--small" disabled={sending} onClick={() => void resend()}>
        <Icon name="refresh" size={16} />
        {sending ? 'Envoi…' : 'Renvoyer le lien'}
      </button>
    </section>
  );
}
