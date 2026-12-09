import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { AuthLayout, FormAlert, InlineLoader } from '@/components/app/common';
import { OtpField } from '@/components/app/OtpField';
import { Button } from '@/components/ui/button';
import { landingPath } from '@/lib/nav';
import { toApiError } from '@/services/http';
import { confirmMfaEnrollment, fetchMe, meQueryKey, safeNextPath, startMfaEnrollment } from './api';

const RECOVERY_FILE = 'careview-recovery-codes.txt';

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Revoking synchronously can cancel the download in some browsers; let it start first.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Splits a base32 secret into groups of four so it is easier to type. */
function groupSecret(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

export function MfaEnrollPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const next = safeNextPath((location.state as { next?: string } | null)?.next);

  // A query, not an effect, so StrictMode's double mount cannot start two enrollments.
  const enrollment = useQuery({
    queryKey: ['mfa-enrollment'],
    queryFn: startMfaEnrollment,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);

  async function confirm(value: string) {
    if (inFlight.current) return;
    if (value.length !== 6) {
      setError('Enter all 6 digits.');
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      setRecoveryCodes(await confirmMfaEnrollment(value));
    } catch (err) {
      const { code: errCode, message } = toApiError(err);
      setError(
        errCode === 'MFA_INVALID'
          ? "That code didn't work. Check the time on your phone and try again."
          : message,
      );
      setCode('');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function finish() {
    setSubmitting(true);
    try {
      const me = await queryClient.fetchQuery({
        queryKey: meQueryKey,
        queryFn: fetchMe,
        staleTime: 0,
      });
      navigate(me ? (next ?? landingPath(me)) : '/login', { replace: true });
    } catch (err) {
      setError(toApiError(err).message);
      setSubmitting(false);
    }
  }

  if (recoveryCodes) {
    const text = [
      'Careview recovery codes',
      'Each code works once. Keep them somewhere safe.',
      '',
      ...recoveryCodes,
      '',
    ].join('\n');
    return (
      <AuthLayout
        title="Save your recovery codes"
        description="If you lose your phone, each of these codes lets you sign in once. This is the only time they are shown."
      >
        <div className="grid gap-4">
          <ul
            aria-label="Recovery codes"
            className="mono grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border bg-surface-2 p-4 text-[13px]"
          >
            {recoveryCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void navigator.clipboard
                  .writeText(recoveryCodes.join('\n'))
                  .then(() => toast.success('Recovery codes copied'))
                  .catch(() => toast.error('Could not copy. Download them instead.'));
              }}
            >
              <Copy aria-hidden="true" /> Copy
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => downloadText(RECOVERY_FILE, text)}
            >
              <Download aria-hidden="true" /> Download .txt
            </Button>
          </div>
          <label className="flex items-start gap-2.5 text-[13px]">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
            />
            I saved these recovery codes somewhere safe.
          </label>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <Button
            type="button"
            size="lg"
            disabled={!saved || submitting}
            onClick={() => void finish()}
          >
            Continue
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (enrollment.isPending) {
    return (
      <AuthLayout title="Set up two-step verification">
        <InlineLoader label="Preparing your setup code" />
      </AuthLayout>
    );
  }

  if (enrollment.isError) {
    const { status, code: errCode, message } = toApiError(enrollment.error);
    return (
      <AuthLayout title="Set up two-step verification">
        <div className="grid gap-4">
          <FormAlert>
            {status === 401
              ? 'Your sign-in expired. Sign in again to set up two-step verification.'
              : errCode === 'CONFLICT'
                ? 'Two-step verification is already set up for this account.'
                : message}
          </FormAlert>
          <Link
            to={status === 401 ? '/login' : '/'}
            className="font-medium text-link underline-offset-4 hover:underline"
          >
            {status === 401 ? 'Back to sign in' : 'Continue'}
          </Link>
        </div>
      </AuthLayout>
    );
  }

  const { otpauthUrl, secretBase32 } = enrollment.data;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void confirm(code);
  }

  return (
    <AuthLayout
      title="Set up two-step verification"
      description="Your role requires a second step at sign-in. Scan the code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and others), then enter the 6-digit code it shows."
    >
      <form onSubmit={onSubmit} noValidate className="grid gap-5">
        <div className="grid justify-items-center gap-3">
          <div className="rounded-md border bg-qr-quiet p-3">
            <QRCodeSVG value={otpauthUrl} size={176} title="QR code for your authenticator app" />
          </div>
          <div className="text-center">
            <p className="text-[13px] text-text-muted">Can't scan? Enter this key instead:</p>
            <p className="mono mt-1 text-[13px] break-all select-all">
              {groupSecret(secretBase32)}
            </p>
            <span className="sr-only">{secretBase32}</span>
          </div>
        </div>
        {error ? <FormAlert>{error}</FormAlert> : null}
        <OtpField
          id="enroll-code"
          label="6-digit code"
          value={code}
          onChange={setCode}
          onComplete={(value) => void confirm(value)}
          disabled={submitting}
          invalid={!!error}
        />
        <Button type="submit" size="lg" disabled={submitting}>
          {submitting ? 'Checking…' : 'Turn on two-step verification'}
        </Button>
      </form>
    </AuthLayout>
  );
}
