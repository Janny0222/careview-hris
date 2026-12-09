import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation } from 'react-router';
import { z } from 'zod';
import { AuthLayout, FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { toApiError } from '@/services/http';
import { activateAccount } from './api';

const activateFormSchema = z
  .object({
    // Same bounds as the API's passwordSchema, with friendlier messages.
    password: z
      .string()
      .min(12, 'Use at least 12 characters.')
      .max(128, 'Use at most 128 characters.'),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ['confirm'],
    message: 'The passwords do not match.',
  });
type ActivateForm = z.infer<typeof activateFormSchema>;

export function ActivatePage() {
  // The token is in the URL fragment (/activate#token=...), so it never reaches server access
  // logs or a Referer header.
  const { hash } = useLocation();
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? '';
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<ActivateForm>({
    resolver: zodResolver(activateFormSchema),
    defaultValues: { password: '', confirm: '' },
  });

  async function onSubmit(values: ActivateForm) {
    setFormError(null);
    try {
      await activateAccount(token, values.password);
      setDone(true);
    } catch (error) {
      const { status, code, message } = toApiError(error);
      if (code === 'INVALID_TOKEN') {
        setFormError('This activation link is invalid or has expired. Ask HR for a new one.');
      } else if (status === 429) {
        setFormError('Too many attempts. Please wait a minute.');
      } else {
        setFormError(message);
      }
    }
  }

  if (!token) {
    return (
      <AuthLayout title="Activate your account">
        <FormAlert>This activation link is incomplete. Open the full link HR sent you.</FormAlert>
      </AuthLayout>
    );
  }

  if (done) {
    return (
      <AuthLayout title="Your account is ready">
        <div className="grid gap-4">
          <p className="flex items-center gap-2 text-success-text">
            <CheckCircle2 aria-hidden="true" className="size-4" /> Password set.
          </p>
          <Button asChild size="lg">
            <Link to="/login">Sign in</Link>
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Activate your account" description="Choose a password to finish setting up.">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
          {formError ? <FormAlert>{formError}</FormAlert> : null}
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>New password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormDescription>At least 12 characters. A passphrase works well.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="confirm"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Confirm password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="new-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'Activating…' : 'Activate account'}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}
