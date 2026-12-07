import { ROLE_CODES, type RoleCode } from '@careview/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { Copy, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useForm, type Control, type FieldPath } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { FormAlert } from '@/components/app/common';
import { RoleCheckboxes } from '@/components/app/fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toApiError } from '@/services/http';
import { useAssignRoles, useCreateUser, useSetUserStatus, type UserDto } from './api';

const rolesField = z.array(z.enum(ROLE_CODES)).min(1, 'Pick at least one role.');
/** Mirrors the API's reasonSchema (trimmed, 1 to 500 characters) with friendlier messages. */
const reasonField = z
  .string()
  .trim()
  .min(1, 'Give a reason. It is kept in the audit log.')
  .max(500, 'Keep the reason under 500 characters.');

function ReasonField<T extends { reason: string }>({ control }: { control: Control<T> }) {
  return (
    <FormField
      control={control}
      name={'reason' as FieldPath<T>}
      render={({ field }) => (
        <FormItem>
          <FormLabel>Reason (required, kept in the audit log)</FormLabel>
          <FormControl>
            <Textarea rows={3} maxLength={500} {...field} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Create user

const createSchema = z.object({
  email: z.string().trim().toLowerCase().max(320).pipe(z.email('Enter a valid email address.')),
  roles: rolesField,
});
type CreateValues = z.infer<typeof createSchema>;

function activationLink(token: string): string {
  return `${window.location.origin}/activate?token=${encodeURIComponent(token)}`;
}

export function CreateUserDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const create = useCreateUser();
  const [created, setCreated] = useState<{ email: string; link: string | null } | null>(null);
  const form = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { email: '', roles: ['EMPLOYEE'] },
  });

  function close(next: boolean) {
    if (!next) {
      form.reset();
      create.reset();
      setCreated(null);
    }
    onOpenChange(next);
  }

  async function onSubmit(values: CreateValues) {
    try {
      const result = await create.mutateAsync({
        email: values.email.trim().toLowerCase(),
        roles: values.roles,
      });
      setCreated({
        email: result.user.email,
        link: result.activationToken ? activationLink(result.activationToken) : null,
      });
    } catch {
      // Shown from create.error below.
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>User created</DialogTitle>
              <DialogDescription>
                {created.email} can sign in after setting a password.
              </DialogDescription>
            </DialogHeader>
            {created.link ? (
              <div className="grid gap-2">
                <p className="flex items-start gap-2 rounded-sm bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none" />
                  Non-production only. In production the activation link is emailed and never
                  shown. This link is shown once.
                </p>
                <label htmlFor="activation-link" className="text-sm font-medium">
                  Activation link
                </label>
                <div className="flex gap-2">
                  <Input id="activation-link" readOnly value={created.link} className="mono text-xs" />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(created.link ?? '')
                        .then(() => toast.success('Activation link copied'))
                        .catch(() => toast.error('Could not copy. Select the link and copy it.'));
                    }}
                  >
                    <Copy aria-hidden="true" /> Copy
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-text-muted">The activation link will be sent by email.</p>
            )}
            <DialogFooter>
              <Button type="button" onClick={() => close(false)}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
              <DialogHeader>
                <DialogTitle>Create user</DialogTitle>
                <DialogDescription>
                  The user gets an activation link to set their own password.
                </DialogDescription>
              </DialogHeader>
              {create.error ? <FormAlert>{toApiError(create.error).message}</FormAlert> : null}
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl>
                      <Input type="email" autoComplete="off" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="roles"
                render={({ field, fieldState }) => (
                  <FormItem>
                    <RoleCheckboxes
                      value={field.value as RoleCode[]}
                      onChange={field.onChange}
                      invalid={!!fieldState.error}
                    />
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={form.formState.isSubmitting}>
                  Create user
                </Button>
              </DialogFooter>
            </form>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Change roles

const rolesSchema = z.object({ roles: rolesField, reason: reasonField });
type RolesValues = z.infer<typeof rolesSchema>;

export function ChangeRolesDialog({
  user,
  onOpenChange,
}: {
  user: UserDto | null;
  onOpenChange: (open: boolean) => void;
}) {
  const assign = useAssignRoles();
  const form = useForm<RolesValues>({
    resolver: zodResolver(rolesSchema),
    values: { roles: user?.roles ?? [], reason: '' },
  });

  function close() {
    assign.reset();
    form.reset();
    onOpenChange(false);
  }

  async function onSubmit(values: RolesValues) {
    if (!user) return;
    try {
      await assign.mutateAsync({ id: user.id, roles: values.roles, reason: values.reason.trim() });
      toast.success(`Roles updated for ${user.email}`);
      close();
    } catch {
      // Shown from assign.error below.
    }
  }

  return (
    <Dialog open={!!user} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent className="sm:max-w-md">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Change roles</DialogTitle>
              <DialogDescription>{user?.email}</DialogDescription>
            </DialogHeader>
            {assign.error ? <FormAlert>{toApiError(assign.error).message}</FormAlert> : null}
            <FormField
              control={form.control}
              name="roles"
              render={({ field, fieldState }) => (
                <FormItem>
                  <RoleCheckboxes
                    value={field.value as RoleCode[]}
                    onChange={field.onChange}
                    invalid={!!fieldState.error}
                  />
                  <FormMessage />
                </FormItem>
              )}
            />
            <ReasonField control={form.control} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                Save roles
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Disable / enable

const statusSchema = z.object({ reason: reasonField });
type StatusValues = z.infer<typeof statusSchema>;

export function UserStatusDialog({
  user,
  onOpenChange,
}: {
  user: UserDto | null;
  onOpenChange: (open: boolean) => void;
}) {
  const setStatus = useSetUserStatus();
  const form = useForm<StatusValues>({
    resolver: zodResolver(statusSchema),
    defaultValues: { reason: '' },
  });
  const action = user?.status === 'DISABLED' ? 'enable' : 'disable';
  const verb = action === 'enable' ? 'Enable' : 'Disable';

  function close() {
    setStatus.reset();
    form.reset();
    onOpenChange(false);
  }

  async function onSubmit(values: StatusValues) {
    if (!user) return;
    try {
      await setStatus.mutateAsync({ id: user.id, action, reason: values.reason.trim() });
      toast.success(`${user.email} ${action === 'enable' ? 'enabled' : 'disabled'}`);
      close();
    } catch {
      // Shown from setStatus.error below.
    }
  }

  return (
    <Dialog open={!!user} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent className="sm:max-w-md">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{verb} user</DialogTitle>
              <DialogDescription>
                {action === 'disable'
                  ? `${user?.email ?? ''} will be signed out everywhere and cannot sign in until enabled again.`
                  : `${user?.email ?? ''} will be able to sign in again.`}
              </DialogDescription>
            </DialogHeader>
            {setStatus.error ? <FormAlert>{toApiError(setStatus.error).message}</FormAlert> : null}
            <ReasonField control={form.control} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={action === 'disable' ? 'destructive' : 'default'}
                disabled={form.formState.isSubmitting}
              >
                {verb} user
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
