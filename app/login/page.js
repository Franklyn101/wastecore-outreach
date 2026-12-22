import { Suspense } from 'react';
import AuthForm from '../../components/AuthForm';

export const metadata = { title: 'Log in · Nudge' };

export default function Page() {
  return (
    <Suspense>
      <AuthForm mode="login" />
    </Suspense>
  );
}
