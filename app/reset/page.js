import { Suspense } from 'react';
import AuthForm from '../../components/AuthForm';

export const metadata = { title: 'Set a new password · NudgeLab' };

export default function Page() {
  return (
    <Suspense>
      <AuthForm mode="reset" />
    </Suspense>
  );
}
