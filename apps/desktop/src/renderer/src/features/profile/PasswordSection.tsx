import { changePasswordSchema, PASSWORD_MIN_LENGTH } from '@bureau/shared';
import { type FormEvent, useState } from 'react';
import { Icon } from '../../components/Icon';
import { TextField } from '../../components/TextField';
import { apiErrors, type FieldErrors, zodFieldErrors } from '../auth/form-errors';

const EMPTY = { currentPassword: '', newPassword: '', confirm: '' };

/** Changement du mot de passe : l'actuel est exigé, les autres appareils sont déconnectés. */
export function PasswordSection() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  function close() {
    setOpen(false);
    setForm(EMPTY);
    setErrors({});
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = changePasswordSchema.safeParse(form);
    const next: FieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error);
    if (form.confirm !== form.newPassword) next['confirm'] = 'Les deux mots de passe ne correspondent pas';
    setErrors(next);
    if (!parsed.success || next['confirm']) return;

    setPending(true);
    const r = await window.bureau.auth.changePassword(form.currentPassword, form.newPassword);
    setPending(false);
    if (!r.ok) {
      const api = apiErrors(r.error);
      if (/mot de passe actuel/i.test(r.error.message)) setErrors({ currentPassword: r.error.message });
      else if (Object.keys(api.fields).length) setErrors(api.fields);
      else setError(api.message);
      return;
    }
    close();
    setDone(true);
  }

  return (
    <section className="security password" aria-labelledby="password-title">
      <div className="security__head">
        <span className="security__shield" aria-hidden="true">
          <Icon name="edit" size={20} />
        </span>
        <div className="password__intro">
          <h2 id="password-title" className="avatar-editor__title">
            Mot de passe
          </h2>
          <p className="muted">
            {done
              ? 'Mot de passe modifié. Vos autres appareils ont été déconnectés.'
              : 'Changez-le si vous pensez qu’une autre personne le connaît.'}
          </p>
        </div>
        {!open && (
          <button
            type="button"
            className="button button--small"
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            Modifier
          </button>
        )}
      </div>

      {done && (
        <p className="notice" role="status">
          Mot de passe modifié.
        </p>
      )}

      {open && (
        <form className="password__form" onSubmit={submit} noValidate aria-label="Changer le mot de passe">
          <TextField
            label="Mot de passe actuel"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={form.currentPassword}
            onChange={set('currentPassword')}
            error={errors['currentPassword']}
          />
          <TextField
            label="Nouveau mot de passe"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={form.newPassword}
            onChange={set('newPassword')}
            error={errors['newPassword']}
            hint={`${PASSWORD_MIN_LENGTH} caractères minimum. Une phrase de passe est idéale.`}
          />
          <TextField
            label="Confirmer le nouveau mot de passe"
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
          <p className="muted password__warn">
            Vos autres appareils seront déconnectés ; cet appareil reste connecté.
          </p>
          <div className="password__actions">
            <button type="button" className="button" onClick={close} disabled={pending}>
              Annuler
            </button>
            <button type="submit" className="button button--primary" disabled={pending}>
              {pending ? 'Modification…' : 'Changer le mot de passe'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
