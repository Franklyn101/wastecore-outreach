// Nudge mark — enclosed "N" monogram with a yellow forward sweep (concept A).
// Default colors suit a dark background (nav, auth); pass props to recolor.
export default function Logo({ size = 28, ring = '#d9dadc', letter = '#f7f8f9', accent = '#ffc93c' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
      <circle cx="50" cy="50" r="40" fill="none" stroke={ring} strokeWidth="7" />
      <g stroke={letter} strokeWidth="8.5" strokeLinecap="round" fill="none">
        <line x1="37" y1="36" x2="37" y2="64" />
        <line x1="63" y1="36" x2="63" y2="64" />
        <line x1="37" y1="36" x2="63" y2="64" />
      </g>
      <path d="M26 70 Q50 80 74 66" fill="none" stroke={accent} strokeWidth="7" strokeLinecap="round" />
      <path d="M74 66 l-9 1 l5 7 z" fill={accent} />
    </svg>
  );
}
