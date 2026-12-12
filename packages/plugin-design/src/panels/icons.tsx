import type { ReactNode, SVGProps } from "react";

/**
 * Line icons in the host's style (packages/ui-react/src/shared/icon.tsx: a 16×16 view box,
 * `currentColor`, 1.4 wide round strokes). The host's `Icon` is not shared with plugins.
 */
export type DesignIconName = "eye" | "eyeOff" | "lock" | "unlock"
  | "select" | "hand" | "frame" | "rectangle" | "ellipse" | "line" | "pen" | "text" | "image" | "addBoard"
  | "actualSize" | "fitAll" | "fitSelection" | "rulers" | "present" | "tokens" | "styles" | "fonts" | "export"
  | "distributeX" | "distributeY";

const PATHS: Record<DesignIconName, ReactNode> = {
  distributeX: <path d="M2 2v12M14 2v12M6 5h4v6H6zM2 8h4M10 8h4" />,
  distributeY: <path d="M2 2h12M2 14h12M5 6h6v4H5zM8 2v4M8 10v4" />,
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
  </>,
  select: <path d="M3.5 2.5l8.75 5.25-3.9.95 2.2 4.05-1.6.85-2.2-4.05L4 12.25z" />,
  hand: <path d="M5.75 8V3.75a1 1 0 0 1 2 0V7.5m0-.75V2.75a1 1 0 0 1 2 0V7.5m0-3.25a1 1 0 0 1 2 0V8.5m0-2a1 1 0 0 1 2 0v3.25a4.5 4.5 0 0 1-4.5 4.5h-.5a4.5 4.5 0 0 1-3.6-1.8L2.5 9.75a1 1 0 0 1 1.5-1.3l1.75 1.8" />,
  frame: <path d="M5 1.75v12.5M11 1.75v12.5M1.75 5h12.5M1.75 11h12.5" />,
  rectangle: <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="0.5" />,
  ellipse: <circle cx="8" cy="8" r="5.75" />,
  line: <path d="M2.75 13.25l10.5-10.5" />,
  pen: <>
    <path d="M8 1.75l4.25 6-4.25 6.5-4.25-6.5z" />
    <path d="M8 1.75v6.5" />
    <circle cx="8" cy="9.25" r="1" />
  </>,
  text: <path d="M3 3.25h10M8 3.25v9.5M6.25 12.75h3.5" />,
  image: <>
    <rect x="2" y="2.75" width="12" height="10.5" rx="1" />
    <circle cx="5.75" cy="6.25" r="1.25" />
    <path d="M2.25 11.75l3.5-3.25 2.5 2 2.25-2.5 3.25 3.25" />
  </>,
  addBoard: <>
    <rect x="1.75" y="3.75" width="8.5" height="10.5" rx="0.5" />
    <path d="M12.75 1.75v4.5M10.5 4h4.5" />
  </>,
  actualSize: <>
    <path d="M3.25 5.75l1.5-1v6.5M10.75 5.75l1.5-1v6.5" />
    <path d="M8 6.5v.01M8 10v.01" />
  </>,
  fitAll: <path d="M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5" />,
  fitSelection: <>
    <path d="M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5" />
    <rect x="5.5" y="5.5" width="5" height="5" />
  </>,
  rulers: <path d="M2 14V2h4v8h8v4zM2 5h2M2 8h2M9 14v-2M12 14v-2" />,
  present: <path d="M5 3.25v9.5l7.5-4.75z" />,
  tokens: <path d="M8 1.75l6.25 6.25L8 14.25 1.75 8z" />,
  styles: <>
    <circle cx="5" cy="5" r="2.5" />
    <circle cx="11" cy="5" r="2.5" />
    <circle cx="8" cy="11" r="2.5" />
  </>,
  fonts: <path d="M1.75 12.75l3.5-9.5 3.5 9.5M3 9.5h4.5M13.75 8.75v4M13.75 10.75a2 2 0 1 1-2-2 2 2 0 0 1 2 2z" />,
  export: <>
    <path d="M8 10.25V2M5 4.75l3-3 3 3" />
    <path d="M3.25 8.25v5.5h9.5v-5.5" />
  </>
};

export function DesignIcon({ name, size = 16, ...rest }: { name: DesignIconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-icon={name} {...rest}>
    {PATHS[name]}
  </svg>;
}
