import { PASSWORD_MIN_LENGTH, registerSchema } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { TextField } from '../../components/TextField';
import { useAuth } from './AuthContext';
import { AuthLayout } from './AuthLayout';
import { apiErrors, type FieldErrors, zodFieldErrors } from './form-errors';
import type { AuthView } from './LoginScreen';

const empty = { email: '', username: '', fullName: '', password: '', confirm: '' };

export function RegisterScreen({ onNavigate }: { onNavigate(view: AuthView): void }) {
  const { setNotice } = useAuth();
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const set = (key: keyof typeof empty) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const { confirm, ...input } = form;
    const parsed = registerSchema.safeParse(input);
    const fieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error);
    if (confirm !== form.password) fieldErrors['confirm'] = 'Les mots de passe ne correspondent pas';
    setErrors(fieldErrors);
    if (!parsed.success || Object.keys(fieldErrors).length > 0) return;

    setPending(true);
    const r = await window.bureau.auth.register(input).catch(() => null);
    setPending(false);
    if (!r) return setError('Erreur inattendue.');
    if (!r.ok) {
      const { fields, message } = apiErrors(r.error);
      setErrors(fields);
      return setError(message);
    }
    setNotice(
      `Compte créé. Un e-mail de confirmation a été envoyé à ${r.data.user.email}. Vous pouvez vous connecter.`,
    );
    onNavigate('login');
  }

  return (
    <AuthLayout title="Créer un compte">
      <form className="form" onSubmit={submit} noValidate>
        <TextField
          label="Nom complet"
          name="fullName"
          autoComplete="name"
          value={form.fullName}
          onChange={set('fullName')}
          error={errors['fullName']}
          autoFocus
        />
        <TextField
          label="Adresse e-mail"
          name="email"
          type="email"
          autoComplete="email"
          value={form.email}
          onChange={set('email')}
          error={errors['email']}
        />
        <TextField
          label="Nom d'utilisateur"
          name="username"
          autoComplete="username"
          value={form.username}
          onChange={set('username')}
          error={errors['username']}
          hint="3 à 32 caractères : lettres, chiffres, point, tiret ou souligné."
        />
        <TextField
          label="Mot de passe"
          name="password"
          type="password"
          autoComplete="new-password"
          value={form.password}
          onChange={set('password')}
          error={errors['password']}
          hint={`${PASSWORD_MIN_LENGTH} caractères minimum. Une phrase de passe est idéale.`}
        />
        <TextField
          label="Confirmer le mot de passe"
          name="confirm"
          type="password"
          autoComplete="new-password"
          value={form.confirm}
          onChange={set('confirm')}
          error={errors['confirm']}
        />
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? 'Création…' : 'Créer mon compte'}
        </button>
      </form>
      <div className="auth__links">
        <button type="button" className="link" onClick={() => onNavigate('login')}>
          J'ai déjà un compte
        </button>
      </div>
    </AuthLayout>
  );
}
