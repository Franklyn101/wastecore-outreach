'use client';
import { useId } from 'react';

// NudgeLab mark — echoes the WasteCore circular monogram: a ring enclosing a
// big "leaf" sweep (with a vein) that the angular "NL" sits on top of; two-tone.
// Default colors suit a dark background.
export default function Logo({ size = 28, dark = true }) {
  const id = useId();
  const yid = `ny${id}`, rid = `nr${id}`;
  const ring = dark ? ['#eef0f2', '#9a9ea6'] : ['#3a3d43', '#2b2d31'];
  const letter = dark ? '#f7f8f9' : '#2b2d31';
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
      <defs>
        <linearGradient id={yid} x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#e3ab1f" /><stop offset="1" stopColor="#ffd861" /></linearGradient>
        <linearGradient id={rid} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={ring[0]} /><stop offset="1" stopColor={ring[1]} /></linearGradient>
      </defs>
      <circle cx="50" cy="50" r="40" fill="none" stroke={`url(#${rid})`} strokeWidth="7" />
      {/* big leaf sweep with vein */}
      <path d="M17 74 C34 56 60 49 84 39 C78 60 70 68 54 74 C40 79 26 78 17 74 Z" fill={`url(#${yid})`} />
      <path d="M23 71 C40 57 60 50 80 42" fill="none" stroke="#2b2d31" strokeWidth="2.4" opacity=".32" strokeLinecap="round" />
      {/* N + L sitting on the leaf */}
      <path d="M22 66 L22 28 L31 28 L42 50 L42 28 L48 28 L48 66 L39 66 L28 44 L28 66 Z" fill={letter} />
      <path d="M54 28 L63 28 L63 58 L76 58 L76 66 L54 66 Z" fill={letter} />
    </svg>
  );
}
