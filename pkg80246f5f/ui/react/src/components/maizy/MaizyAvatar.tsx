/*
 * Maizy's avatar: a maize wolverine on a Michigan-blue badge.
 */

import { cn } from '@/lib/utils';

interface MaizyAvatarProps {
  className?: string;
}

export default function MaizyAvatar({ className }: MaizyAvatarProps) {
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label="Maizy" className={cn('size-8 shrink-0', className)}>
      <circle cx="32" cy="32" r="32" fill="var(--wv-brand-blue)" />
      {/* ears */}
      <circle cx="16.5" cy="19" r="7" fill="var(--wv-brand-maize)" stroke="none" />
      <circle cx="47.5" cy="19" r="7" fill="var(--wv-brand-maize)" stroke="none" />
      <circle cx="16.5" cy="19" r="3.4" fill="var(--wv-brand-blue)" opacity="0.35" stroke="none" />
      <circle cx="47.5" cy="19" r="3.4" fill="var(--wv-brand-blue)" opacity="0.35" stroke="none" />
      {/* head */}
      <ellipse cx="32" cy="36" rx="20" ry="18" fill="var(--wv-brand-maize)" stroke="none" />
      {/* the pale band across a wolverine's brow */}
      <path d="M13.5 31 Q32 19 50.5 31 Q32 25.5 13.5 31Z" fill="var(--wv-brand-cream)" stroke="none" />
      {/* muzzle */}
      <ellipse cx="32" cy="44" rx="10.5" ry="7.5" fill="var(--wv-brand-cream)" stroke="none" />
      {/* eyes */}
      <circle cx="24" cy="35.5" r="2.7" fill="var(--wv-brand-blue)" stroke="none" />
      <circle cx="40" cy="35.5" r="2.7" fill="var(--wv-brand-blue)" stroke="none" />
      <circle cx="24.9" cy="34.6" r="0.9" fill="var(--wv-brand-cream)" stroke="none" />
      <circle cx="40.9" cy="34.6" r="0.9" fill="var(--wv-brand-cream)" stroke="none" />
      {/* nose and smile */}
      <ellipse cx="32" cy="41.2" rx="3.4" ry="2.4" fill="var(--wv-brand-blue)" stroke="none" />
      <path
        d="M28.2 45.6 Q32 49.2 35.8 45.6"
        fill="none"
        stroke="var(--wv-brand-blue)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
