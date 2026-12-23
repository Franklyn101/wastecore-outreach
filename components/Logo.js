'use client';
import { useId } from 'react';

// Nudge mark — a sibling to the WasteCore circular monogram:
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
      <path d="M22 71 C42 61 62 61 80 49 C64 67 42 75 22 71 Z" fill={`url(#${yid})`} />
      <path d="M27 69 C44 63 61 61 75 51" fill="none" stroke="#2b2d31" strokeWidth="2" opacity=".32" strokeLinecap="round" />
      <path d="M33 66 L33 34 L44 34 L57 52 L57 34 L67 34 L67 66 L56 66 L43 48 L43 66 Z" fill={letter} />
    </svg>
  );
}
