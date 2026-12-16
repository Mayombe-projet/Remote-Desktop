import { useState } from 'react';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';
import { ForgotPasswordScreen } from '../features/auth/ForgotPasswordScreen';
import { type AuthView, LoginScreen } from '../features/auth/LoginScreen';
import { RegisterScreen } from '../features/auth/RegisterScreen';
import { SignalMark } from '../components/SignalMark';
import { Wordmark } from '../components/Wordmark';
import { SettingsProvider } from '../features/settings/SettingsContext';
import { Shell } from './Shell';

export function App() {
  return (
    <SettingsProvider>
      <AuthProvider>
        <Root />
      </AuthProvider>
    </SettingsProvider>
  );
}

function Root() {
  const { state, retryRestore, skipRestore } = useAuth();
  const [view, setView] = useState<AuthView>('login');

  if (state.status === 'restoring') {
    return (
      <main className="splash" aria-busy="true">
        <SignalMark size={40} live />
        <p className="auth__brand splash__brand">
          <Wordmark className="wordmark--large" />
        </p>
        {state.offline ? (
          <>
            <p className="muted" role="status">
              Serveur injoignable. Nouvelle tentative dans {state.offline.retryIn} s…
            </p>
            <div className="splash__actions">
              <button type="button" className="button button--primary" onClick={retryRestore}>
                Réessayer maintenant
              </button>
              <button type="button" className="button button--ghost" onClick={skipRestore}>
                Se connecter avec un autre compte
              </button>
            </div>
          </>
        ) : (
          <p className="muted">Ouverture de la session…</p>
        )}
      </main>
    );
  }
  if (state.status === 'authenticated') return <Shell user={state.user} />;
  if (view === 'register') return <RegisterScreen onNavigate={setView} />;
  if (view === 'forgot') return <ForgotPasswordScreen onNavigate={setView} />;
  return <LoginScreen onNavigate={setView} {...(state.notice ? { notice: state.notice } : {})} />;
}
