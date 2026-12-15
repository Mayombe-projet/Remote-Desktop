import { useState } from 'react';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';
import { ForgotPasswordScreen } from '../features/auth/ForgotPasswordScreen';
import { type AuthView, LoginScreen } from '../features/auth/LoginScreen';
import { RegisterScreen } from '../features/auth/RegisterScreen';
import { SignalMark } from '../components/SignalMark';
import { Shell } from './Shell';

export function App() {
  return (
    <AuthProvider>
      <Root />
    </AuthProvider>
  );
}

function Root() {
  const { state } = useAuth();
  const [view, setView] = useState<AuthView>('login');

  if (state.status === 'restoring') {
    return (
      <main className="splash" aria-busy="true">
        <SignalMark size={40} live />
        <p className="auth__brand">Bureau à Distance</p>
        <p className="muted">Ouverture de la session…</p>
      </main>
    );
  }
  if (state.status === 'authenticated') return <Shell user={state.user} />;
  if (view === 'register') return <RegisterScreen onNavigate={setView} />;
  if (view === 'forgot') return <ForgotPasswordScreen onNavigate={setView} />;
  return <LoginScreen onNavigate={setView} {...(state.notice ? { notice: state.notice } : {})} />;
}
