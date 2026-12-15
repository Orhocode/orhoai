import type { SVGProps } from "react";

const base = (d: string) => (p: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...p}
  >
    <path d={d} />
  </svg>
);

export const IconPlus = base("M12 5v14M5 12h14");
export const IconAgents = base("M16 11a4 4 0 1 0-8 0M4 20a8 8 0 0 1 16 0");
export const IconGauge = base("M4 18a8 8 0 1 1 16 0M12 18l4-6");
export const IconSend = base("M5 12h13M12 5l7 7-7 7");
export const IconCheck = base("M5 13l4 4L19 7");
export const IconStop = base("M7 7h10v10H7z");
export const IconFolder = base("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z");
export const IconCopy = base("M9 9h10v10H9zM5 15V5h10");
export const IconBranch = base(
  "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
);
export const IconSpark = base("M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z");
export const IconTrash = base("M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3");

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32">
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9b8cff" />
          <stop offset="1" stopColor="#4fd1c5" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="13" fill="none" stroke="url(#lg)" strokeWidth="3" />
      <circle cx="16" cy="16" r="4.5" fill="url(#lg)" />
      <circle cx="16" cy="3.5" r="2.4" fill="#9b8cff" />
      <circle cx="27" cy="22" r="2.4" fill="#4fd1c5" />
      <circle cx="5" cy="22" r="2.4" fill="#7aa7ff" />
    </svg>
  );
}
