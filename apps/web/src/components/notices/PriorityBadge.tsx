import type { NoticePriority } from "@campusgate/shared";
import { PRIORITY_LABEL } from "@/features/notices/labels";

const STYLE: Record<NoticePriority, string> = {
  NORMAL: "bg-gray-100 text-gray-700",
  IMPORTANT: "bg-amber-100 text-amber-800",
  EMERGENCY: "bg-red-100 text-red-800",
};

/** Renders nothing for NORMAL: only IMPORTANT and EMERGENCY need a badge on the board. */
export function PriorityBadge({ priority, always = false }: { priority: NoticePriority; always?: boolean }) {
  if (priority === "NORMAL" && !always) return null;
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${STYLE[priority]}`}>
      {PRIORITY_LABEL[priority]}
    </span>
  );
}
