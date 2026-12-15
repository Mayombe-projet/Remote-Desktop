import type { RendererMfaChallenge } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { TextField } from '../../components/TextField';
import { useAuth } from './AuthContext';
import { AuthLayout } from './AuthLayout';
import { MfaStep } from './MfaStep';

export type AuthView = 'login' | 'register' | 'forgot';

export function LoginScreen({ onNavigate, notice }: { onNavigate(view: AuthView): void; notice?: string }) {
  const { login } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [challenge, setChallenge] = useState<RendererMfaChallenge | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Renseignez votre identifiant et votre mot de passe.');
      return;
    }
    setPending(true);
    setError(null);
    const outcome = await login(identifier.trim(), password).catch(
      () => ({ ok: false, error: { code: 'UNKNOWN', message: 'Erreur inattendue.' } }) as const,
    );
    setPending(false);
    if (outcome.ok === false) setError(outcome.error.message);
    else if (outcome.ok === 'mfa') {
      setPassword('');
      setChallenge(outcome.challenge);
    }
  }

  if (challenge) {
    return (
      <MfaStep
        challenge={challenge}
        onCancel={(message) => {
          setChallenge(null);
          setError(message ?? null);
        }}
      />
    );
  }

  return (
    <AuthLayout title="Connexion" subtitle="Accédez à vos conversations, appels et appareils.">
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <form className="form" onSubmit={submit} noValidate>
        <TextField
          label="E-mail ou nom d'utilisateur"
          name="identifier"
          autoComplete="username"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          autoFocus
        />
        <TextField
          label="Mot de passe"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
      <div className="auth__links">
        <button type="button" className="link" onClick={() => onNavigate('forgot')}>
          Mot de passe oublié ?
        </button>
        <button type="button" className="link" onClick={() => onNavigate('register')}>
          Créer un compte
        </button>
      </div>
    </AuthLayout>
  );
}
