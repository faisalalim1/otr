import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '../lib/api.js';
import { useAuth, type SessionUser } from '../lib/auth.js';
import { Button, ErrorNote, Field, usePageTitle } from '../components/ui.js';

const Schema = z.object({
  email: z.string().trim().email('Enter the email you use to sign in.'),
  password: z.string().min(1, 'Enter your password.'),
});
type Form = z.infer<typeof Schema>;

// Seeded accounts for the internal demo (see apps/api/src/db/seed-data.ts).
const DEMO_PASSWORD = 'Password@123';
const DEMO_GROUPS = [
  {
    title: 'Customers',
    accounts: [
      ['Customer', 'asha@example.com'],
      ['Second customer', 'ravi@example.com'],
    ],
  },
  {
    title: 'Staff',
    accounts: [
      ['Support', 'support@otr.local'],
      ['Warehouse', 'warehouse@otr.local'],
      ['Logistics', 'logistics@otr.local'],
      ['Finance', 'finance@otr.local'],
      ['Admin', 'admin@otr.local'],
    ],
  },
] as const;

export function LoginPage() {
  usePageTitle('Sign in');
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, setValue, setFocus, watch, formState } = useForm<Form>({ resolver: zodResolver(Schema), mode: 'onTouched' });
  const chosen = watch('email');

  const fill = (email: string) => {
    setError(null);
    setValue('email', email, { shouldValidate: true });
    setValue('password', DEMO_PASSWORD, { shouldValidate: true });
    setFocus('password');
  };

  const onSubmit = async (values: Form) => {
    setError(null);
    try {
      const res = await api<{ token: string; user: SessionUser }>('/auth/login', { method: 'POST', body: values });
      signIn({ token: res.token, user: res.user });
      await navigate({ to: res.user.role === 'CUSTOMER' ? '/orders' : '/admin' });
    } catch (e) {
      setError(e instanceof ApiError ? e : new Error('Sign-in failed.'));
    }
  };

  return (
    <main className="login">
      <div className="login-card">
        <section className="login-panel">
          <p className="login-brand">
            <span className="login-mark" aria-hidden="true" />
            Orders &amp; Returns
          </p>
          <h1>Sign in</h1>
          <p className="muted">Track orders, return items and follow refunds.</p>
          <form onSubmit={handleSubmit(onSubmit)} noValidate>
            <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
              <input id="email" type="email" autoComplete="username" placeholder="you@example.com" {...register('email')} />
            </Field>
            <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
              <input id="password" type="password" autoComplete="current-password" {...register('password')} />
            </Field>
            <ErrorNote error={error} />
            <Button type="submit" busy={formState.isSubmitting}>Sign in</Button>
          </form>
          <p className="small muted login-alt">New here? <Link to="/signup">Create an account</Link></p>
          <p className="small muted login-alt login-alt-2">Just checking a delivery? <Link to="/track">Track an order without signing in</Link></p>
        </section>
        <aside className="login-demo" aria-labelledby="demo-title">
          <h2 id="demo-title">Demo accounts</h2>
          <p className="small muted">
            Pick one to fill the form. Every account uses <span className="code">{DEMO_PASSWORD}</span>
          </p>
          {DEMO_GROUPS.map((group) => (
            <div key={group.title} className="demo-group">
              <h3>{group.title}</h3>
              <ul>
                {group.accounts.map(([role, email]) => (
                  <li key={email}>
                    <button type="button" className="demo-row" aria-pressed={chosen === email} onClick={() => fill(email)}>
                      <span className="demo-role">{role}</span>
                      <span className="demo-email code">{email}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </aside>
      </div>
    </main>
  );
}
