// The Nudge paper-plane mark, reused in the nav and auth pages.
export default function Logo({ size = 28 }) {
  return (
    <span className="mark" style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M22 2 11 13" />
        <path d="M22 2 15 22l-4-9-9-4Z" />
      </svg>
    </span>
  );
}
