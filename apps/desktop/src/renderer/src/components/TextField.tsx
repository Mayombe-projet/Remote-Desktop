import { type InputHTMLAttributes, useId, useState } from 'react';
import { Icon } from './Icon';

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  error?: string | undefined;
  hint?: string;
}

/**
 * Champ de formulaire accessible : libellé associé, erreur annoncée et reliée au champ.
 * Un champ mot de passe reçoit un bouton œil pour afficher ou masquer la saisie.
 */
export function TextField({ label, error, hint, type, ...input }: TextFieldProps) {
  const id = useId();
  const [revealed, setRevealed] = useState(false);
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const isPassword = type === 'password';

  const field = (
    <input
      id={id}
      type={isPassword && revealed ? 'text' : type}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      {...(isPassword && revealed ? { autoCapitalize: 'off', spellCheck: false } : {})}
      {...input}
    />
  );

  return (
    <div className="text-field">
      <label htmlFor={id}>{label}</label>
      {isPassword ? (
        <div className="text-field__secret">
          {field}
          <button
            type="button"
            className="text-field__reveal"
            // Libellé volontairement sans « mot de passe » : il ne doit pas être confondu avec le champ.
            aria-label={revealed ? 'Masquer les caractères' : 'Afficher les caractères'}
            aria-controls={id}
            aria-pressed={revealed}
            title={revealed ? 'Masquer' : 'Afficher'}
            onClick={() => setRevealed((v) => !v)}
            // Garde le focus dans le champ : on peut continuer à taper après avoir cliqué.
            onMouseDown={(e) => e.preventDefault()}
          >
            <Icon name={revealed ? 'eyeOff' : 'eye'} size={18} />
          </button>
        </div>
      ) : (
        field
      )}
      {error ? (
        <p id={`${id}-error`} className="text-field__error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-field__hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
