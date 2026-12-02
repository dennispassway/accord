import "./priority.css";
import {
  PRIORITY,
  PRIORITY_LEVELS,
  type ProjectPriority,
  priorityRank,
} from "./projectPriority";

const HEIGHTS = [5, 8, 11] as const;

/** Decoratief: de drager zet het aria-label. */
export function PriorityBars({ level }: { level: ProjectPriority }) {
  const filled = PRIORITY_LEVELS.length - priorityRank(level);
  return (
    <span className={`priority-bars priority-${level}`} aria-hidden="true">
      {HEIGHTS.map((height, i) => (
        <span
          key={height}
          className={i < filled ? "priority-bar on" : "priority-bar"}
          style={{ height }}
        />
      ))}
    </span>
  );
}

export function PriorityIndicator({ level }: { level: ProjectPriority }) {
  return (
    <span
      className={`priority-indicator priority-${level}`}
      role="img"
      aria-label={`Prioriteit ${PRIORITY[level].label.toLowerCase()}`}
    >
      <PriorityBars level={level} />
    </span>
  );
}

export function PriorityChip({ level }: { level: ProjectPriority }) {
  return (
    <span className={`priority-chip priority-${level}`}>
      <PriorityBars level={level} />
      {PRIORITY[level].label}
    </span>
  );
}
