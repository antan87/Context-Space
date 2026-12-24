import React from 'react';
import antigravityLogo from '../../assets/antigravity-logo.png';
import { cn } from '../../lib/utils.js';

export interface AntigravityIconProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  className?: string;
  size?: number | string;
}

export function AntigravityIcon({ className, size, alt = 'Google Antigravity', ...props }: AntigravityIconProps) {
  return (
    <img
      src={antigravityLogo}
      alt={alt}
      className={cn('inline-block object-contain select-none shrink-0', className)}
      style={size ? { width: size, height: size } : undefined}
      {...props}
    />
  );
}

/** The Antigravity logo as a decorative mark beside its name, like the other harness icons. */
export function AntigravityMark({ className }: { className?: string }) {
  return <AntigravityIcon className={className} alt="" aria-hidden="true" />;
}
