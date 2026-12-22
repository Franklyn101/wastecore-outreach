import { Suspense } from 'react';
import AuthForm from '../../components/AuthForm';

export const metadata = { title: 'Set a new password · Nudge' };

export default function Page() {
  return (
    <Suspense>
      <AuthForm mode="reset" />
    </Suspense>
  );
}
