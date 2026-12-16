import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '../lib/api.js';
import { useAuth, type SessionUser } from '../lib/auth.js';
import { lettersOnly, mobile, PERSON_NAME } from '../lib/inputs.js';
import { Button, ErrorNote, Field, usePageTitle } from '../components/ui.js';

const Schema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(80, 'That name is too long.').regex(PERSON_NAME, 'Use letters only in your name.'),
  email: z.string().trim().min(1, 'Enter your email address.').max(200, 'That email address is too long.').email('Enter a valid email address, like you@example.com.'),
  phone: z.string().trim().regex(/^([6-9]\d{9})?$/, 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9, or leave this empty.'),
  password: z.string().min(8, 'Use at least 8 characters.').max(200).refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use at least one letter and one number.'),
});
type Form = z.infer<typeof Schema>;

/** Customer sign-up. Lands in the shop, signed in. */
export function SignupPage() {
  usePageTitle('Create an account');
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, setError: setFieldError, formState } = useForm<Form>({ resolver: zodResolver(Schema), mode: 'onTouched' });
  // Filters run before the form sees the value, so letters never reach a number field.
  const nameField = register('name');
  const phoneField = register('phone');

  const onSubmit = async (v: Form) => {
    setError(null);
    try {
      const res = await api<{ token: string; user: SessionUser }>('/auth/register', { method: 'POST', body: { name: v.name, email: v.email, password: v.password, ...(v.phone ? { phone: v.phone } : {}) } });
      signIn({ token: res.token, user: res.user });
      await navigate({ to: '/shop' });
    } catch (e) {
      const fields = e instanceof ApiError ? e.fields : {};
      const known = (['name', 'email', 'phone', 'password'] as const).filter((f) => fields[f]);
      for (const f of known) setFieldError(f, { message: fields[f] });
      if (!known.length) setError(e instanceof ApiError ? e : new Error("We couldn't create your account. Try again."));
    }
  };

  return (
    <main className="track">
      <div className="track-card signup-card">
        <p className="login-brand">
          <span className="login-mark" aria-hidden="true" />
          Orders &amp; Returns
        </p>
        <h1>Create an account</h1>
        <p className="muted">Shop, track your orders and return items in one place.</p>
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="signup-form">
          <Field label="Full name" htmlFor="su-name" error={formState.errors.name?.message}>
            <input id="su-name" autoComplete="name" {...nameField} onChange={(e) => { e.target.value = lettersOnly(e.target.value, 80); return nameField.onChange(e); }} />
          </Field>
          <Field label="Email" htmlFor="su-email" error={formState.errors.email?.message}>
            <input id="su-email" type="email" autoComplete="email" placeholder="you@example.com" maxLength={200} {...register('email')} />
          </Field>
          <Field label="Mobile number (optional)" htmlFor="su-phone" error={formState.errors.phone?.message}>
            <input id="su-phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="10 digits" {...phoneField} onChange={(e) => { e.target.value = mobile(e.target.value); return phoneField.onChange(e); }} />
          </Field>
          <Field label="Password" htmlFor="su-password" error={formState.errors.password?.message} hint="At least 8 characters, with a letter and a number.">
            <input id="su-password" type="password" autoComplete="new-password" maxLength={200} {...register('password')} />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" busy={formState.isSubmitting}>Create account</Button>
        </form>
        <p className="small muted track-foot">Already have an account? <Link to="/login">Sign in</Link></p>
      </div>
    </main>
  );
}
