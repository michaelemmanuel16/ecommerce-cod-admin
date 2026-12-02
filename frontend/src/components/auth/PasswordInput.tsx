import { useId, useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import clsx from 'clsx';

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string;
}

/** The v2 .fl password field with a show/hide toggle at the right edge. Login, Reset password and Accept invite use it. */
export function PasswordInput({ label, error, id, className, ...rest }: PasswordInputProps) {
  const auto = useId();
  const fieldId = id ?? auto;
  const noteId = `${fieldId}-note`;
  const [shown, setShown] = useState(false);
  return (
    <div className={clsx('fl', className)}>
      <label htmlFor={fieldId}>{label}</label>
      <div className="pwfield">
        <input
          id={fieldId}
          type={shown ? 'text' : 'password'}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? noteId : undefined}
          {...rest}
        />
        <button
          type="button"
          className="pwtoggle"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => setShown((v) => !v)}
        >
          {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
      {error && <p id={noteId} className="err">{error}</p>}
    </div>
  );
}
