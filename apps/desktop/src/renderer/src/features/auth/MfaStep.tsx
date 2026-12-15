import type { MfaMethod, RendererMfaChallenge } from '@bureau/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { TextField } from '../../components/TextField';
import { useAuth } from './AuthContext';
import { AuthLayout } from './AuthLayout';

/** Délai avant de pouvoir redemander un code par e-mail (aligné sur le serveur). */
const RESEND_SECONDS = 30;

interface MfaStepProps {
  challenge: RendererMfaChallenge;
  /** Retour à l'écran de connexion, avec un message éventuel (vérification expirée…). */
  onCancel(message?: string): void;
}

/** Seconde étape de connexion : code de l'application, code reçu par e-mail ou code de secours. */
export function MfaStep({ challenge, onCancel }: MfaStepProps) {
  const { verifyMfa } = useAuth();
  const [method, setMethod] = useState<MfaMethod>(challenge.methods[0] ?? 'email');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(
    challenge.emailSent ? `Un code vient d'être envoyé à ${challenge.emailHint}.` : null,
  );
  const [pending, setPending] = useState(false);
  const [emailSent, setEmailSent] = useState(challenge.emailSent);
  const [cooldown, setCooldown] = useState(challenge.emailSent ? RESEND_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function submit(value = code, e?: FormEvent) {
    e?.preventDefault();
    if (pending) return;
    if (!value.trim()) {
      setError('Saisissez le code.');
      return;
    }
    setPending(true);
    setError(null);
    const err = await verifyMfa(method, value).catch(() => ({
      code: 'UNKNOWN',
      message: 'Erreur inattendue.',
    }));
    setPending(false);
    if (!err) return;
    if (err.code === 'MFA_EXPIRED' || err.message.startsWith('Vérification expirée')) {
      onCancel(err.message);
      return;
    }
    setError(err.message);
    setCode('');
  }

  async function sendEmail() {
    setError(null);
    const r = await window.bureau.auth.sendMfaEmail();
    if (!r.ok) {
      if (r.error.code === 'MFA_EXPIRED' || r.error.message.startsWith('Vérification expirée')) {
        onCancel(r.error.message);
      } else setError(r.error.message);
      return;
    }
    setEmailSent(true);
    setCooldown(RESEND_SECONDS);
    setInfo(`Un code vient d'être envoyé à ${challenge.emailHint}.`);
  }

  function switchTo(next: MfaMethod) {
    setMethod(next);
    setCode('');
    setError(null);
    if (next === 'email' && !emailSent) void sendEmail();
  }

  const isOtp = method !== 'recovery';
  const intro =
    method === 'totp'
      ? "Ouvrez votre application d'authentification et saisissez le code à 6 chiffres affiché pour Bureau à Distance."
      : method === 'email'
        ? `Saisissez le code à 6 chiffres envoyé à ${challenge.emailHint}.`
        : "Saisissez l'un des codes de secours obtenus lors de l'activation. Chaque code ne sert qu'une fois.";

  return (
    <AuthLayout title="Vérification en deux étapes" subtitle={intro}>
      {info && method === 'email' && (
        <p className="notice" role="status">
          {info}
        </p>
      )}
      <form className="form" onSubmit={(e) => void submit(code, e)} noValidate>
        <TextField
          key={method}
          label={method === 'recovery' ? 'Code de secours' : 'Code de vérification'}
          name="code"
          className={isOtp ? 'otp-input' : undefined}
          autoComplete="one-time-code"
          inputMode={isOtp ? 'numeric' : 'text'}
          maxLength={isOtp ? 7 : 11}
          placeholder={isOtp ? '000000' : 'xxxxx-xxxxx'}
          value={code}
          autoFocus
          onChange={(e) => {
            const v = isOtp ? e.target.value.replace(/[^\d]/g, '') : e.target.value;
            setCode(v);
            // Six chiffres saisis ou collés : validation immédiate.
            if (isOtp && v.length === 6) void submit(v);
          }}
        />
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <button className="button button--primary" type="submit" disabled={pending}>
          <Icon name="shield" size={16} />
          {pending ? 'Vérification…' : 'Vérifier'}
        </button>
      </form>

      <div className="mfa-alt">
        {method === 'email' && (
          <button type="button" className="link" disabled={cooldown > 0} onClick={() => void sendEmail()}>
            {cooldown > 0 ? `Renvoyer le code (${cooldown} s)` : 'Renvoyer le code'}
          </button>
        )}
        {method !== 'totp' && challenge.methods.includes('totp') && (
          <button type="button" className="link" onClick={() => switchTo('totp')}>
            Utiliser l'application d'authentification
          </button>
        )}
        {method !== 'email' && challenge.methods.includes('email') && (
          <button type="button" className="link" onClick={() => switchTo('email')}>
            Recevoir un code par e-mail
          </button>
        )}
        {method !== 'recovery' && (
          <button type="button" className="link" onClick={() => switchTo('recovery')}>
            Utiliser un code de secours
          </button>
        )}
      </div>

      <div className="auth__links">
        <button type="button" className="link" onClick={() => onCancel()}>
          Retour à la connexion
        </button>
      </div>
    </AuthLayout>
  );
}
