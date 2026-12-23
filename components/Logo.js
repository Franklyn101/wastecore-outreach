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
      <circle cx="50" cy="50" r="40" fill="none" stroke={`url(#${rid})`} strokeWidth="7" />
      <path d="M18 76 C42 66 64 66 84 53 C66 74 42 82 18 76 Z" fill={`url(#${yid})`} />
      <path d="M24 74 C44 67 64 65 80 55" fill="none" stroke="#2b2d31" strokeWidth="2.2" opacity=".30" strokeLinecap="round" />
      {/* N */}
      <path d="M22 70 L22 30 L32 30 L43 53 L43 30 L49 30 L49 70 L39 70 L28 47 L28 70 Z" fill={letter} />
      {/* L */}
      <path d="M55 30 L64 30 L64 61 L78 61 L78 70 L55 70 Z" fill={letter} />
    </svg>
  );
}
