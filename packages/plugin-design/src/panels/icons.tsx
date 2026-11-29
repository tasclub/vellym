import type { ReactNode, SVGProps } from "react";

/**
 * Line icons in the host's style (packages/ui-react/src/shared/icon.tsx: a 16×16 view box,
 * `currentColor`, 1.4 wide round strokes). The host's `Icon` is not shared with plugins.
 */
export type DesignIconName = "eye" | "eyeOff" | "lock" | "unlock";

const PATHS: Record<DesignIconName, ReactNode> = {
  eye: <>
    <path d="M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" />
    <circle cx="8" cy="8" r="1.9" />
  </>,
  eyeOff: <>
    <path d="M6.3 4c.55-.16 1.11-.25 1.7-.25 4 0 6.25 4.25 6.25 4.25a11.5 11.5 0 0 1-1.6 2.15M4.2 5.1A11.1 11.1 0 0 0 1.75 8S4 12.25 8 12.25c1.1 0 2.08-.32 2.92-.8" />
    <path d="M2.25 2.25l11.5 11.5" />
  </>,
  lock: <>
    <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1" />
    <path d="M5.25 7.25V5.5a2.75 2.75 0 0 1 5.5 0v1.75" />
  </>,
  unlock: <>
    <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1" />
    <path d="M5.25 7.25V5.5a2.75 2.75 0 0 1 5.3-1.05" />
  </>
};

export function DesignIcon({ name, size = 16, ...rest }: { name: DesignIconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-icon={name} {...rest}>
    {PATHS[name]}
  </svg>;
}
