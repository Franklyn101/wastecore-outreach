import { Suspense } from 'react';
import AuthForm from '../../components/AuthForm';

export const metadata = { title: 'Create account · Nudge' };

export default function Page() {
  return (
    <Suspense>
      <AuthForm mode="signup" />
    </Suspense>
  );
}
