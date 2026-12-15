import type { MfaEnableResult, MfaStatus, TotpSetup } from '@bureau/shared';
import QRCode from 'qrcode';
import { type FormEvent, useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { TextField } from '../../components/TextField';

type PasswordAction = 'totp-setup' | 'totp-disable' | 'email-setup' | 'email-disable' | 'recovery';

type Flow =
  | null
  | { kind: 'password'; action: PasswordAction }
  | { kind: 'totp-confirm'; setup: TotpSetup; qr: string }
  | { kind: 'email-confirm' }
  | { kind: 'codes'; codes: string[] };

const PASSWORD_PROMPT: Record<PasswordAction, { title: string; submit: string }> = {
  'totp-setup': { title: "Activer l'application d'authentification", submit: 'Continuer' },
  'totp-disable': { title: "Désactiver l'application d'authentification", submit: 'Désactiver' },
  'email-setup': { title: 'Activer le code par e-mail', submit: 'Envoyer un code' },
  'email-disable': { title: 'Désactiver le code par e-mail', submit: 'Désactiver' },
  recovery: { title: 'Générer de nouveaux codes de secours', submit: 'Générer' },
};

interface SecuritySectionProps {
  emailVerified: boolean;
}

/**
 * Double authentification : application TOTP (Google Authenticator…), code par e-mail, codes de
 * secours. Toute modification redemande le mot de passe.
 */
export function SecuritySection({ emailVerified }: SecuritySectionProps) {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [flow, setFlow] = useState<Flow>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    void window.bureau.mfa.status().then((r) => {
      if (r.ok) setStatus(r.data);
      else setError(r.error.message);
    });
  }, []);

  function start(next: Flow) {
    setFlow(next);
    setPassword('');
    setCode('');
    setError(null);
    setDone(null);
  }

  async function run<T>(
    call: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>,
  ) {
    setPending(true);
    setError(null);
    const r = await call().catch(() => ({ ok: false as const, error: { message: 'Erreur inattendue.' } }));
    setPending(false);
    if (!r.ok) {
      setError(r.error.message);
      return null;
    }
    return { value: r.data };
  }

  async function submitPassword(action: PasswordAction, e: FormEvent) {
    e.preventDefault();
    if (!password) return setError('Saisissez votre mot de passe.');
    if (action === 'totp-setup') {
      const r = await run(() => window.bureau.mfa.totpSetup(password));
      if (!r) return;
      const qr = await QRCode.toDataURL(r.value.otpauthUrl, {
        margin: 1,
        width: 200,
        errorCorrectionLevel: 'M',
      });
      start({ kind: 'totp-confirm', setup: r.value, qr });
    } else if (action === 'email-setup') {
      const r = await run(() => window.bureau.mfa.emailSetup(password));
      if (r) start({ kind: 'email-confirm' });
    } else if (action === 'totp-disable' || action === 'email-disable') {
      const r = await run(() =>
        action === 'totp-disable'
          ? window.bureau.mfa.totpDisable(password)
          : window.bureau.mfa.emailDisable(password),
      );
      if (!r) return;
      setStatus(r.value);
      start(null);
      setDone(
        action === 'totp-disable'
          ? "Application d'authentification désactivée."
          : 'Code par e-mail désactivé.',
      );
    } else {
      const r = await run(() => window.bureau.mfa.recoveryCodes(password));
      if (!r) return;
      setStatus((s) => (s ? { ...s, recoveryCodesLeft: r.value.length } : s));
      start({ kind: 'codes', codes: r.value });
    }
  }

  async function submitCode(kind: 'totp' | 'email', value: string, e?: FormEvent) {
    e?.preventDefault();
    if (pending) return;
    const r = await run<MfaEnableResult>(() =>
      kind === 'totp' ? window.bureau.mfa.totpEnable(value) : window.bureau.mfa.emailEnable(value),
    );
    if (!r) {
      setCode('');
      return;
    }
    setStatus(r.value.status);
    if (r.value.recoveryCodes) start({ kind: 'codes', codes: r.value.recoveryCodes });
    else {
      start(null);
      setDone(kind === 'totp' ? "Application d'authentification activée." : 'Code par e-mail activé.');
    }
  }

  const codeField = (kind: 'totp' | 'email') => (
    <form className="mfa-confirm__form" onSubmit={(e) => void submitCode(kind, code, e)} noValidate>
      <TextField
        label="Code à 6 chiffres"
        className="otp-input"
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        placeholder="000000"
        value={code}
        autoFocus
        onChange={(e) => {
          const v = e.target.value.replace(/[^\d]/g, '');
          setCode(v);
          if (v.length === 6) void submitCode(kind, v);
        }}
      />
      <div className="avatar-editor__actions">
        <button type="button" className="button" onClick={() => start(null)} disabled={pending}>
          Annuler
        </button>
        <button type="submit" className="button button--primary" disabled={pending}>
          <Icon name="check" size={16} />
          {pending ? 'Vérification…' : 'Activer'}
        </button>
      </div>
    </form>
  );

  const enabled = status ? status.totp || status.email : false;

  return (
    <section className="security" aria-labelledby="security-title">
      <div className="security__head">
        <span className={`security__shield${enabled ? ' security__shield--on' : ''}`} aria-hidden="true">
          <Icon name="shield" size={22} />
        </span>
        <div>
          <h2 id="security-title" className="avatar-editor__title">
            Vérification en deux étapes
          </h2>
          <p className="muted">
            {enabled
              ? 'Activée : un code vous est demandé après le mot de passe à chaque nouvelle connexion.'
              : "Désactivée : votre mot de passe suffit pour se connecter. Ajoutez un second facteur pour qu'il ne suffise plus."}
          </p>
        </div>
      </div>

      {!status ? (
        <p className="muted" aria-busy="true">
          {error ?? 'Chargement…'}
        </p>
      ) : (
        <ul className="security__methods">
          <li className="security__method">
            <span className="session__icon" aria-hidden="true">
              <Icon name="devices" size={20} />
            </span>
            <div className="session__body">
              <div className="card__head">
                <strong>Application d'authentification</strong>
                {status.totp && <span className="badge badge--ok">Activée</span>}
              </div>
              <p className="muted">
                Google Authenticator, Microsoft Authenticator, 2FAS… Fonctionne hors connexion.
              </p>
            </div>
            {flow === null &&
              (status.totp ? (
                <button
                  type="button"
                  className="button button--small button--ghost button--danger-text"
                  onClick={() => start({ kind: 'password', action: 'totp-disable' })}
                >
                  Désactiver
                </button>
              ) : (
                <button
                  type="button"
                  className="button button--small"
                  onClick={() => start({ kind: 'password', action: 'totp-setup' })}
                >
                  Activer
                </button>
              ))}
          </li>

          <li className="security__method">
            <span className="session__icon" aria-hidden="true">
              <Icon name="mail" size={20} />
            </span>
            <div className="session__body">
              <div className="card__head">
                <strong>Code par e-mail</strong>
                {status.email && <span className="badge badge--ok">Activé</span>}
              </div>
              <p className="muted">
                {emailVerified || status.email
                  ? 'Un code à 6 chiffres est envoyé à votre adresse à chaque connexion.'
                  : "Confirmez d'abord votre adresse e-mail pour pouvoir y recevoir des codes."}
              </p>
            </div>
            {flow === null &&
              (status.email ? (
                <button
                  type="button"
                  className="button button--small button--ghost button--danger-text"
                  onClick={() => start({ kind: 'password', action: 'email-disable' })}
                >
                  Désactiver
                </button>
              ) : (
                <button
                  type="button"
                  className="button button--small"
                  disabled={!emailVerified}
                  onClick={() => start({ kind: 'password', action: 'email-setup' })}
                >
                  Activer
                </button>
              ))}
          </li>

          {enabled && (
            <li className="security__method">
              <span className="session__icon" aria-hidden="true">
                <Icon name="refresh" size={20} />
              </span>
              <div className="session__body">
                <strong>Codes de secours</strong>
                <p className="muted">
                  {status.recoveryCodesLeft > 0
                    ? `${status.recoveryCodesLeft} code${status.recoveryCodesLeft > 1 ? 's' : ''} restant${status.recoveryCodesLeft > 1 ? 's' : ''}, à utiliser si vous perdez votre téléphone ou l'accès à votre boîte mail.`
                    : 'Aucun code restant : générez-en de nouveaux.'}
                </p>
              </div>
              {flow === null && (
                <button
                  type="button"
                  className="button button--small"
                  onClick={() => start({ kind: 'password', action: 'recovery' })}
                >
                  Régénérer
                </button>
              )}
            </li>
          )}
        </ul>
      )}

      {flow?.kind === 'password' && (
        <form className="mfa-flow" onSubmit={(e) => void submitPassword(flow.action, e)} noValidate>
          <h3 className="mfa-flow__title">{PASSWORD_PROMPT[flow.action].title}</h3>
          <p className="muted">Confirmez avec votre mot de passe.</p>
          <TextField
            label="Mot de passe actuel"
            type="password"
            autoComplete="current-password"
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
          />
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          <div className="avatar-editor__actions">
            <button type="button" className="button" onClick={() => start(null)} disabled={pending}>
              Annuler
            </button>
            <button
              type="submit"
              className={`button ${flow.action.endsWith('disable') ? 'button--danger' : 'button--primary'}`}
              disabled={pending}
            >
              {pending ? 'Patientez…' : PASSWORD_PROMPT[flow.action].submit}
            </button>
          </div>
        </form>
      )}

      {flow?.kind === 'totp-confirm' && (
        <div className="mfa-flow">
          <h3 className="mfa-flow__title">Scannez ce QR code avec votre application</h3>
          <div className="mfa-totp">
            <img
              className="mfa-totp__qr"
              src={flow.qr}
              alt="QR code de configuration de l'application d'authentification"
            />
            <div className="mfa-totp__steps">
              <p>
                Dans Google Authenticator : <strong>+</strong> puis <strong>Scanner un code QR</strong>.
                Impossible de scanner ? Saisissez cette clé :
              </p>
              <div className="mfa-totp__secret">
                <code>{flow.setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                <button
                  type="button"
                  className="button button--small button--ghost"
                  onClick={() => void navigator.clipboard.writeText(flow.setup.secret)}
                >
                  Copier
                </button>
              </div>
              <p className="muted">Saisissez ensuite le code affiché par l'application pour terminer.</p>
              {codeField('totp')}
              {error && (
                <p className="form__error" role="alert">
                  {error}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {flow?.kind === 'email-confirm' && (
        <div className="mfa-flow">
          <h3 className="mfa-flow__title">Saisissez le code reçu par e-mail</h3>
          <p className="muted">
            Un code à 6 chiffres vient d'être envoyé à votre adresse. Il est valable 10 minutes.
          </p>
          {codeField('email')}
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      {flow?.kind === 'codes' && (
        <div className="mfa-flow mfa-codes">
          <h3 className="mfa-flow__title">Vos codes de secours</h3>
          <p>
            Chacun permet de vous connecter une fois si vous n'avez plus accès à votre téléphone ou à votre
            boîte mail. Conservez-les hors de cet ordinateur : <strong>ils ne seront plus affichés</strong>.
          </p>
          <ul className="mfa-codes__list">
            {flow.codes.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <div className="avatar-editor__actions">
            <button
              type="button"
              className="button"
              onClick={() => void navigator.clipboard.writeText(flow.codes.join('\n'))}
            >
              Copier les codes
            </button>
            <button
              type="button"
              className="button button--primary"
              onClick={() => {
                start(null);
                setDone('Vérification en deux étapes à jour.');
              }}
            >
              <Icon name="check" size={16} />
              J'ai mis ces codes à l'abri
            </button>
          </div>
        </div>
      )}

      {flow === null && error && status && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}
    </section>
  );
}
