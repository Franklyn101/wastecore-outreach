import { redirect } from 'next/navigation';

// The custom server serves the static landing at "/" for logged-out visitors and
// redirects logged-in users to /dashboard, so this is only a safety fallback.
export default function Home() {
  redirect('/dashboard');
}
