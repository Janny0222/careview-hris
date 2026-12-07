import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { AuthLayout, FormAlert } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { landingPath } from '@/lib/nav';
import { toApiError, type ApiError } from '@/services/http';
import { login, meQueryKey, safeNextPath } from './api';

const loginFormSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email.'),
  password: z.string().min(1, 'Enter your password.'),
});
type LoginForm = z.infer<typeof loginFormSchema>;

export function loginErrorMessage(error: ApiError): string {
  if (error.status === 423) return 'Account locked. Try again in 15 minutes.';
  if (error.status === 401) return 'Incorrect email or password.';
  if (error.status === 429) return 'Too many attempts. Please wait a minute.';
  if (error.status === null) return 'Cannot reach the server. Check your connection.';
  return 'Something went wrong. Please try again.';
}

export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const next = safeNextPath(searchParams.get('next'));
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<LoginForm>({
    resolver: zodResolver(loginFormSchema),
    defaultValues: { email: '', password: '' },
  });

  async function onSubmit(values: LoginForm) {
    setFormError(null);
    try {
      const result = await login(values.email, values.password);
      if (result.kind === 'signed_in') {
        queryClient.setQueryData(meQueryKey, result.user);
        navigate(next ?? landingPath(result.user), { replace: true });
      } else if (result.kind === 'mfa_required') {
        navigate('/login/mfa', { state: { next } });
      } else {
        navigate('/login/mfa-enroll', { state: { next } });
      }
    } catch (error) {
      form.resetField('password');
      setFormError(loginErrorMessage(toApiError(error)));
    }
  }

  return (
    <AuthLayout title="Sign in" description="Use your Careview work account.">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
          {formError ? <FormAlert>{formError}</FormAlert> : null}
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="username" autoFocus {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <Input type="password" autoComplete="current-password" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Form>
    </AuthLayout>
  );
}
