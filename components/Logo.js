'use client';
import { useId } from 'react';

// NudgeLab mark — a sibling to the WasteCore circular monogram:
// angular solid "N", a gradient "leaf" sweep that doubles as the N's base,
// and a gradient ring. Default colors suit a dark background.
export default function Logo({ size = 28, dark = true }) {
  const id = useId();
  const yid = `ny${id}`, rid = `nr${id}`;
  const ring = dark ? ['#edeff1', '#9a9ea6'] : ['#3a3d43', '#2b2d31'];
  const letter = dark ? '#f7f8f9' : '#2b2d31';
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
      <defs>
        <linearGradient id={yid} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffd861" /><stop offset="1" stopColor="#e3ab1f" /></linearGradient>
        <linearGradient id={rid} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={ring[0]} /><stop offset="1" stopColor={ring[1]} /></linearGradient>
      </defs>
      <circle cx="50" cy="50" r="40" fill="none" stroke={`url(#${rid})`} strokeWidth="6.5" />
      <path d="M22 72 C42 62 62 62 81 50 C65 68 42 76 22 72 Z" fill={`url(#${yid})`} />
      <path d="M27 70 C44 64 62 62 76 52" fill="none" stroke="#2b2d31" strokeWidth="2" opacity=".30" strokeLinecap="round" />
      {/* N */}
      <path d="M27 64 L27 34 L35 34 L44 51 L44 34 L49 34 L49 64 L41 64 L32 47 L32 64 Z" fill={letter} />
      {/* L */}
      <path d="M54 34 L62 34 L62 57 L72 57 L72 64 L54 64 Z" fill={letter} />
    </svg>
  );
}
