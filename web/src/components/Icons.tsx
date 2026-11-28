import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = (size = 14): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});

export const IPlay = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M4.5 3v10l8-5z" fill="currentColor" stroke="none" />
  </svg>
);
export const IStep = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M3.5 3.5v9l6-4.5z" fill="currentColor" stroke="none" />
    <path d="M12 3.5v9" />
  </svg>
);
export const IBack = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M12.5 3.5v9l-6-4.5z" fill="currentColor" stroke="none" />
    <path d="M4 3.5v9" />
  </svg>
);
export const IPause = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M5 3.5v9M11 3.5v9" strokeWidth={2} />
  </svg>
);
export const IFit = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </svg>
);
export const IPlus = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);
export const IMinus = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M3 8h10" />
  </svg>
);
export const ISearch = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="m10.2 10.2 3.3 3.3" />
  </svg>
);
export const IX = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </svg>
);
export const ITrash = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
  </svg>
);
export const ITarget = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <circle cx="8" cy="8" r="5" />
    <circle cx="8" cy="8" r="1.5" fill="currentColor" />
  </svg>
);
export const IChevron = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="m4.5 6 3.5 3.5L11.5 6" />
  </svg>
);
export const IPanel = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <rect x="2.5" y="3" width="11" height="10" rx="1" />
    <path d="M10 3v10" />
  </svg>
);
export const IMenu = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </svg>
);
export const IRefresh = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.5" />
  </svg>
);
export const IChip = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <rect x="4" y="4" width="8" height="8" rx="1" />
    <path d="M6 2v2M10 2v2M6 12v2M10 12v2M2 6h2M2 10h2M12 6h2M12 10h2" />
  </svg>
);
export const IShield = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M8 2 3 4v4c0 3 2.2 5.2 5 6 2.8-.8 5-3 5-6V4z" />
    <path d="m5.8 8 1.6 1.6L10.4 6.6" />
  </svg>
);

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden>
      <rect x="8" y="2.5" width="8" height="5" rx="1" fill="var(--accent)" />
      <path d="M10 7.5 5.5 14M14 7.5l4.5 6.5" stroke="var(--fg-4)" strokeWidth="1.3" />
      <rect x="1.5" y="14" width="8" height="5" rx="1" fill="var(--fg)" />
      <rect x="14.5" y="14" width="8" height="5" rx="1" fill="var(--fg)" />
      <path d="M9.5 16.5h5" stroke="var(--leaf)" strokeWidth="1.3" />
    </svg>
  );
}
