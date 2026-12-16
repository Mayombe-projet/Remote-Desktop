import { type MyProfile, type PresenceStatus, updateProfileSchema } from '@bureau/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { TextField } from '../../components/TextField';
import { useAuth } from '../auth/AuthContext';
import { apiErrors, type FieldErrors, zodFieldErrors } from '../auth/form-errors';
import { AvatarEditor } from './AvatarEditor';
import { PasswordSection } from './PasswordSection';
import { PresenceSelect } from './PresenceSelect';
import { SecuritySection } from './SecuritySection';

export function ProfileScreen() {
  const { setUser, state: authState } = useAuth();
  const emailVerified = authState.status === 'authenticated' && authState.user.emailVerified;
  const [profile, setProfile] = useState<MyProfile | null>(null);
  const [form, setForm] = useState({
    fullName: '',
    statusMessage: '',
    presenceStatus: 'AVAILABLE' as PresenceStatus,
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    void window.bureau.users.getMe().then((r) => {
      if (!r.ok) return setMessage({ kind: 'error', text: r.error.message });
      setProfile(r.data);
      setForm({
        fullName: r.data.fullName,
        statusMessage: r.data.statusMessage ?? '',
        presenceStatus: r.data.presenceStatus,
      });
    });
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const parsed = updateProfileSchema.safeParse(form);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setPending(true);
    const r = await window.bureau.users.updateMe(form).catch(() => null);
    setPending(false);
    if (!r) return setMessage({ kind: 'error', text: 'Erreur inattendue.' });
    if (!r.ok) {
      const { fields, message: text } = apiErrors(r.error);
      setErrors(fields);
      return setMessage({ kind: 'error', text });
    }
    setProfile(r.data);
    setUser(r.data);
    setMessage({ kind: 'ok', text: 'Profil enregistré.' });
  }

  async function resend() {
    const r = await window.bureau.auth.resendVerification();
    setMessage(
      r.ok
        ? { kind: 'ok', text: `E-mail de vérification envoyé à ${profile?.email ?? 'votre adresse'}.` }
        : { kind: 'error', text: r.error.message },
    );
  }

  if (!profile) {
    return (
      <p className="muted" aria-busy="true">
        {message?.text ?? 'Chargement du profil…'}
      </p>
    );
  }

  return (
    <div className="profile">
      <div className="profile__identity">
        <AvatarEditor
          profile={profile}
          onChange={(next) => {
            setProfile(next);
            setUser(next);
          }}
        />
        <dl className="about">
          <dt>Nom d'utilisateur</dt>
          <dd>@{profile.username}</dd>
          <dt>Adresse e-mail</dt>
          <dd>
            {profile.email}{' '}
            {profile.emailVerified || emailVerified ? (
              <span className="badge badge--ok">vérifiée</span>
            ) : (
              <>
                <span className="badge">non vérifiée</span>{' '}
                <button type="button" className="link" onClick={() => void resend()}>
                  Renvoyer le lien
                </button>
              </>
            )}
          </dd>
          <dt>Membre depuis</dt>
          <dd>{new Date(profile.createdAt).toLocaleDateString('fr-FR')}</dd>
        </dl>
        <PasswordSection />
      </div>

      <div className="profile__column">
        <form className="form profile__edit" onSubmit={save} noValidate aria-label="Modifier le profil">
          <TextField
            label="Nom complet"
            name="fullName"
            value={form.fullName}
            onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
            error={errors['fullName']}
          />
          <TextField
            label="Message de statut"
            name="statusMessage"
            value={form.statusMessage}
            maxLength={140}
            placeholder="Ex. : En déplacement jusqu'à vendredi"
            onChange={(e) => setForm((f) => ({ ...f, statusMessage: e.target.value }))}
            error={errors['statusMessage']}
            hint="Visible par les personnes avec qui vous échangez."
          />
          <PresenceSelect
            label="Statut de présence"
            value={form.presenceStatus}
            onChange={(presenceStatus) => setForm((f) => ({ ...f, presenceStatus }))}
          />
          {message && (
            <p
              className={message.kind === 'ok' ? 'notice' : 'form__error'}
              role={message.kind === 'ok' ? 'status' : 'alert'}
            >
              {message.text}
            </p>
          )}
          <button className="button button--primary" type="submit" disabled={pending}>
            {pending ? 'Enregistrement…' : 'Enregistrer'}
          </button>
        </form>
        <SecuritySection emailVerified={profile.emailVerified} />
      </div>
    </div>
  );
}
