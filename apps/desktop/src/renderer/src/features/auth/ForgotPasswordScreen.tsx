import { emailSchema, PASSWORD_MIN_LENGTH, passwordSchema } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { TextField } from '../../components/TextField';
import { useAuth } from './AuthContext';
import { AuthLayout } from './AuthLayout';
import type { AuthView } from './LoginScreen';

/** Deux étapes : demande du code par e-mail, puis saisie du code et du nouveau mot de passe. */
export function ForgotPasswordScreen({ onNavigate }: { onNavigate(view: AuthView): void }) {
  const { setNotice } = useAuth();
  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) return setError('Adresse e-mail invalide');
    setPending(true);
    setError(null);
    const r = await window.bureau.auth.forgotPassword(parsed.data).catch(() => null);
    setPending(false);
    if (!r) return setError('Erreur inattendue.');
    if (!r.ok) return setError(r.error.message);
    setInfo(r.data.message);
    setStep('reset');
  }

  async function reset(e: FormEvent) {
    e.preventDefault();
    if (token.trim().length < 20) return setError('Code invalide');
    const pw = passwordSchema.safeParse(password);
    if (!pw.success) return setError(pw.error.issues[0]?.message ?? 'Mot de passe invalide');
    setPending(true);
    setError(null);
    const r = await window.bureau.auth.resetPassword(token.trim(), password).catch(() => null);
    setPending(false);
    if (!r) return setError('Erreur inattendue.');
    if (!r.ok) return setError(r.error.message);
    setNotice('Mot de passe modifié. Toutes vos sessions ont été fermées : reconnectez-vous.');
    onNavigate('login');
  }

  return (
    <AuthLayout
      title="Mot de passe oublié"
      subtitle={
        step === 'request'
          ? 'Recevez un code de réinitialisation par e-mail.'
          : 'Saisissez le code reçu et votre nouveau mot de passe.'
      }
    >
      {info && (
        <p className="notice" role="status">
          {info}
        </p>
      )}
      {step === 'request' ? (
        <form className="form" onSubmit={requestCode} noValidate>
          <TextField
            label="Adresse e-mail"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          <button className="button button--primary" type="submit" disabled={pending}>
            {pending ? 'Envoi…' : 'Envoyer le code'}
          </button>
        </form>
      ) : (
        <form className="form" onSubmit={reset} noValidate>
          <TextField
            label="Code reçu par e-mail"
            name="token"
            autoComplete="one-time-code"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoFocus
          />
          <TextField
            label="Nouveau mot de passe"
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            hint={`${PASSWORD_MIN_LENGTH} caractères minimum.`}
          />
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          <button className="button button--primary" type="submit" disabled={pending}>
            {pending ? 'Enregistrement…' : 'Changer le mot de passe'}
          </button>
        </form>
      )}
      <div className="auth__links">
        <button type="button" className="link" onClick={() => onNavigate('login')}>
          Retour à la connexion
        </button>
      </div>
    </AuthLayout>
  );
}
