import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { AuthLayout, FormAlert } from '@/components/app/common';
import { OtpField } from '@/components/app/OtpField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { landingPath } from '@/lib/nav';
import { toApiError } from '@/services/http';
import { meQueryKey, safeNextPath, verifyMfaLogin, type MfaVerifyInput } from './api';

function verifyErrorMessage(status: number | null, code: string | null): string {
  if (status === 423) return 'Account locked. Try again in 15 minutes.';
  if (code === 'MFA_INVALID') return "That code didn't work. Check your authenticator and try again.";
  if (status === 401) return 'Your sign-in step expired. Sign in again.';
  if (status === 429) return 'Too many attempts. Please wait a minute.';
  if (status === 400) return 'Enter the 6-digit code or a recovery code.';
  return 'Something went wrong. Please try again.';
}

export function MfaVerifyPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const next = safeNextPath((location.state as { next?: string } | null)?.next);
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; expired: boolean } | null>(null);

  const inFlight = useRef(false);

  async function verify(input: MfaVerifyInput) {
    // onComplete and the submit button can both fire for the same code.
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const user = await verifyMfaLogin(input);
      queryClient.setQueryData(meQueryKey, user);
      navigate(next ?? landingPath(user), { replace: true });
    } catch (err) {
      const { status, code: errCode } = toApiError(err);
      setError({
        message: verifyErrorMessage(status, errCode),
        expired: status === 401 && errCode !== 'MFA_INVALID',
      });
      setCode('');
      setSubmitting(false);
      inFlight.current = false;
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'totp') {
      if (code.length === 6) void verify({ code });
      else setError({ message: 'Enter all 6 digits.', expired: false });
    } else if (recoveryCode.trim()) {
      void verify({ recoveryCode: recoveryCode.trim() });
    } else {
      setError({ message: 'Enter a recovery code.', expired: false });
    }
  }

  return (
    <AuthLayout
      title="Two-step verification"
      description={
        mode === 'totp'
          ? 'Enter the 6-digit code from your authenticator app.'
          : 'Enter one of the recovery codes you saved when you set up two-step verification.'
      }
    >
      <form onSubmit={onSubmit} noValidate className="grid gap-4">
        {error ? (
          <FormAlert>
            {error.message}{' '}
            {error.expired ? (
              <Link to="/login" className="font-medium underline underline-offset-4">
                Back to sign in
              </Link>
            ) : null}
          </FormAlert>
        ) : null}
        {mode === 'totp' ? (
          <OtpField
            id="mfa-code"
            label="Verification code"
            value={code}
            onChange={setCode}
            onComplete={(value) => void verify({ code: value })}
            disabled={submitting}
            invalid={!!error}
          />
        ) : (
          <div className="grid gap-2">
            <Label htmlFor="recovery-code">Recovery code</Label>
            <Input
              id="recovery-code"
              autoComplete="off"
              autoFocus
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value)}
              className="mono"
            />
          </div>
        )}
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting ? 'Verifying…' : 'Verify'}
        </Button>
        <Button
          type="button"
          variant="link"
          className="justify-self-start px-0"
          onClick={() => {
            setMode(mode === 'totp' ? 'recovery' : 'totp');
            setError(null);
          }}
        >
          {mode === 'totp' ? 'Use a recovery code instead' : 'Use an authenticator code instead'}
        </Button>
      </form>
    </AuthLayout>
  );
}
