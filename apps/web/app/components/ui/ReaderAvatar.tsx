// A reader's built-in avatar: one drawn mark on one palette colour. No image is uploaded or fetched,
// so this renders the same from the local store, the account document and the admin list.
import type { ReactNode } from "react";
import { parseAvatar, type AvatarColor, type AvatarMark } from "@aihot/contracts/account";

const MARKS: Record<AvatarMark, ReactNode> = {
  ring: <circle cx="12" cy="12" r="6.5" />,
  grid: <path d="M6 6h4v4H6zM14 6h4v4h-4zM6 14h4v4H6zM14 14h4v4h-4z" />,
  peak: <path d="M4 18l5-9 3 5 2.5-3.5L20 18z" />,
  wave: <path d="M4 14c2.5-4 5-4 7.5 0s5 4 7.5 0M4 9c2.5-4 5-4 7.5 0s5 4 7.5 0" />,
  star: <path d="M12 4l2.2 4.9 5.3.5-4 3.6 1.2 5.2L12 15.7 7.3 18.2l1.2-5.2-4-3.6 5.3-.5z" />,
  compass: <><circle cx="12" cy="12" r="7.5" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></>,
  leaf: <><path d="M19 5c-7 0-12 3.5-12 9 0 2 .8 3.6 2 4.8C11 21 19 17 19 5z" /><path d="M8 17c2-5 5-8 9-10" /></>,
  orbit: <><circle cx="12" cy="12" r="3" /><ellipse cx="12" cy="12" rx="8.5" ry="4" transform="rotate(-25 12 12)" /></>,
};

/** Mid tones: each reads on the light paper and on the dark theme without a second palette. */
const COLORS: Record<AvatarColor, { ink: string; wash: string }> = {
  teal: { ink: "#2a8a95", wash: "rgba(42,138,149,0.16)" },
  ink: { ink: "#78828f", wash: "rgba(120,130,143,0.16)" },
  amber: { ink: "#c08420", wash: "rgba(192,132,32,0.18)" },
  moss: { ink: "#6b9457", wash: "rgba(107,148,87,0.18)" },
  clay: { ink: "#bf6a50", wash: "rgba(191,106,80,0.18)" },
  slate: { ink: "#6b7a9c", wash: "rgba(107,122,156,0.18)" },
};

export function ReaderAvatar({
  value,
  name,
  className = "",
}: {
  value: string | null | undefined;
  /** Accessible name: the reader's display name. */
  name: string;
  className?: string;
}) {
  const { mark, color } = parseAvatar(value);
  const tone = COLORS[color];
  return (
    <span
      role={name ? "img" : undefined}
      aria-label={name || undefined}
      aria-hidden={name ? undefined : true}
      className={`grid shrink-0 place-items-center overflow-hidden rounded-full ${className}`}
      style={{ color: tone.ink, backgroundColor: tone.wash }}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-[52%]"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {MARKS[mark]}
      </svg>
    </span>
  );
}
