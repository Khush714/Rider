import type { SVGProps } from "react";

const PATHS = {
  home: "M3.5 10.6 12 3.3l8.5 7.3V20a1 1 0 0 1-1 1h-4.4v-6.2H8.9V21H4.5a1 1 0 0 1-1-1z",
  deliveries: "M21 8.3 12 3.2 3 8.3v7.4L12 20.8l9-5.1zM3 8.3l9 5.1 9-5.1M12 13.4v7.4",
  wallet:
    "M3.2 9.2A2.6 2.6 0 0 1 5.8 6.6H18a2 2 0 0 1 2 2v1.6M3.2 9.2V17a2.4 2.4 0 0 0 2.4 2.4h12.8A2.4 2.4 0 0 0 20.8 17v-2M20 11.4h-4a2.1 2.1 0 0 0 0 4.2h4",
  user: "M12 12.2a4.1 4.1 0 1 0 0-8.2 4.1 4.1 0 0 0 0 8.2ZM4.6 20.6a7.4 7.4 0 0 1 14.8 0",
  bell: "M18 15.4V11a6 6 0 1 0-12 0v4.4L4.4 18h15.2zM9.9 20.8a2.2 2.2 0 0 0 4.2 0",
  phone:
    "M6.6 3.6h3l1.4 3.9-2 1.4a11.2 11.2 0 0 0 4.9 4.9l1.4-2 3.9 1.4v3a2 2 0 0 1-2.2 2A16.4 16.4 0 0 1 4.6 5.8a2 2 0 0 1 2-2.2Z",
  navigation: "M21 3.2 10.4 13.8M21 3.2l-6.5 17.8-4-7.4-7.4-4z",
  check: "m4.8 12.6 4.8 4.8 9.6-10.8",
  chevronRight: "m9.5 5.5 6.5 6.5-6.5 6.5",
  chevronLeft: "m14.5 5.5-6.5 6.5 6.5 6.5",
  chevronDown: "m5.5 9.5 6.5 6.5 6.5-6.5",
  pin: "M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11ZM12 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z",
  store: "M4.2 9.6 5.7 4.2h12.6l1.5 5.4M4.2 9.6h15.6M4.2 9.6V20h15.6V9.6M9.6 20v-5.4h4.8V20",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.6V12l3 1.9",
  star: "m12 3.6 2.6 5.5 6 .9-4.4 4.2 1 6-5.2-2.8-5.2 2.8 1-6L4.4 10l6-.9z",
  shield: "M12 3.2 19 6v5.4c0 4.4-2.9 7.7-7 9.4-4.1-1.7-7-5-7-9.4V6zM9.2 12.2l2.1 2.1 4.1-4.5",
  settings:
    "M12 15.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8ZM12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3M5.4 5.4l2.1 2.1M16.5 16.5l2.1 2.1M18.6 5.4l-2.1 2.1M7.5 16.5l-2.1 2.1",
  logout: "M9.6 4.4H6.6A1.6 1.6 0 0 0 5 6v12a1.6 1.6 0 0 0 1.6 1.6h3M15 8l4 4-4 4M19 12H9.6",
  alert:
    "M12 8.6v5M12 17h.01M10.4 4 2.7 17.5A1.8 1.8 0 0 0 4.3 20h15.4a1.8 1.8 0 0 0 1.6-2.5L13.6 4a1.9 1.9 0 0 0-3.2 0Z",
  x: "M6.2 6.2 17.8 17.8M17.8 6.2 6.2 17.8",
  refresh: "M20 12a8 8 0 1 1-2.5-5.8M20 4.2V8h-3.8",
  search: "M10.6 17a6.4 6.4 0 1 0 0-12.8 6.4 6.4 0 0 0 0 12.8ZM15.4 15.4 20.4 20.4",
  bike: "M5.6 18.6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18.4 18.6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8.1 16.1h4.8l3.1-7.2h-3M13.2 8.9 11 4.8H8.4M14.6 6.4h3",
  arrowRight: "M4.6 12h14.8M13 5.6l6.4 6.4L13 18.4",
  message: "M20 5.6H4v10.2h5.6l2.4 3 2.4-3H20z",
  headset:
    "M4.6 14v-2a7.4 7.4 0 0 1 14.8 0v2M4.6 13H7v5H4.6zM19.4 13H17v5h2.4zM19.4 18v.4a2.6 2.6 0 0 1-2.6 2.6H13",
  trend: "M4 16.6 9.6 11l3.4 3.4L20 7.6M15.4 7.6H20v4.6",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.6M12 7.9h.01",
  crosshair:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 2.4v3.6M12 18v3.6M2.4 12H6M18 12h3.6M12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  spark: "M12 3.4 13.7 8.3 18.6 10l-4.9 1.7L12 16.6l-1.7-4.9L5.4 10l4.9-1.7z",
  receipt: "M6.4 3.6h11.2v16.8l-2.8-1.9-2.8 1.9-2.8-1.9-2.8 1.9zM9.4 8.4h5.2M9.4 12.2h5.2",
  flag: "M6 21V4.6M6 5.2h10.8l-1.6 3.6 1.6 3.6H6",
  cash: "M3.6 7.6h16.8v8.8H3.6zM12 14.9a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8Z",
  filter: "M4.4 6.6h15.2M7.4 12h9.2M10.4 17.4h3.2",
  lock: "M7.4 10.6V8.2a4.6 4.6 0 0 1 9.2 0v2.4M5.8 10.6h12.4v9H5.8z",
  wifiOff:
    "M3.4 3.4 20.6 20.6M8.6 15.6a5 5 0 0 1 6.8 0M5.6 12a9.8 9.8 0 0 1 3.8-2.3M18.4 12a9.8 9.8 0 0 0-4.4-2.6M12 19.2h.01",
  plus: "M12 5.6v12.8M5.6 12h12.8",
  package: "M20.4 8.4 12 3.6 3.6 8.4v7.2L12 20.4l8.4-4.8zM3.6 8.4 12 13.2l8.4-4.8M12 13.2v7.2",
  bolt: "M13.2 3 5.6 13.4h5.2L10 21l8-11h-5.4z",
  eye: "M2.8 12S6.6 5.8 12 5.8 21.2 12 21.2 12 17.4 18.2 12 18.2 2.8 12 2.8 12ZM12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z",
} as const;

export type IconName = keyof typeof PATHS;

type IconProps = Omit<SVGProps<SVGSVGElement>, "name"> & {
  name: IconName;
  strokeWidth?: number;
};

export function Icon({ name, strokeWidth = 1.7, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Savour brand mark — a sprouting leaf inside a rounded tile. */
export function SavourMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} role="img" aria-label="Savour">
      <rect width="32" height="32" rx="10" fill="#0e4a3a" />
      <path
        d="M9 21.5c0-6.2 4.6-10.6 12.4-11.4-.4 7.6-4.4 12-11.2 12.4"
        fill="none"
        stroke="#f5f2ec"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 22.5c2.6-4.2 6.2-7 11-9"
        fill="none"
        stroke="#d9922b"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
