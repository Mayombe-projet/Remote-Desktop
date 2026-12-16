import type { ReactNode } from 'react';
import { SignalMark } from '../../components/SignalMark';
import { Wordmark } from '../../components/Wordmark';

/**
 * Écrans d'accès : à gauche, la promesse du produit (le contrôle à distance n'a lieu qu'avec
 * l'accord du propriétaire) ; à droite, le formulaire.
 */
export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <main className="auth">
      <aside className="auth__story" aria-hidden="true">
        <p className="auth__wordmark">
          <SignalMark size={30} />
          <Wordmark className="wordmark--large" />
        </p>
        <div className="auth__scene">
          <svg viewBox="0 0 360 200" className="auth__art" focusable="false">
            <g className="auth__art-screen">
              <rect x="8" y="40" width="120" height="82" rx="8" />
              <path d="M44 150h48M68 122v28" />
              <path d="M28 64h52M28 80h80M28 96h36" className="auth__art-lines" />
            </g>
            <g className="auth__art-screen">
              <rect x="232" y="40" width="120" height="82" rx="8" />
              <path d="M268 150h48M292 122v28" />
              <path d="m284 70 22 10-10 3.5-3.5 10z" className="auth__art-cursor" />
            </g>
            <path d="M128 81h104" className="auth__art-wire" />
            <circle cx="180" cy="81" r="5" className="auth__art-pulse" />
            <g className="auth__art-lock">
              <rect x="168" y="100" width="24" height="19" rx="4" />
              <path d="M173 100v-5a7 7 0 0 1 14 0v5" />
            </g>
          </svg>
        </div>
        <div className="auth__pitch">
          <p className="auth__claim">Votre écran ne s’ouvre qu’avec votre accord.</p>
          <p className="auth__detail">
            Messages, appels, fichiers et contrôle à distance, sur une seule connexion chiffrée. Chaque prise
            de contrôle se demande, s’accepte et s’arrête d’un geste.
          </p>
        </div>
      </aside>
      <section className="auth__panel" aria-labelledby="auth-title">
        <div className="auth__card">
          <p className="auth__brand">Mosika-Desk</p>
          <h1 id="auth-title">{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
          {children}
        </div>
      </section>
    </main>
  );
}
