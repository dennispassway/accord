import "./priority.css";
import { PRIORITY, type ProjectPriority } from "./projectPriority";

const HEIGHTS = [5, 8, 11] as const;

/** Drie balkjes (3px breed, 5/8/11px hoog); het aantal gevulde komt uit het
 * record. Decoratief: de drager zet het aria-label. */
export function PriorityBars({ level }: { level: ProjectPriority }) {
  const { filled } = PRIORITY[level];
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

/** Het niveau in de projectcel van een rij. */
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

/** Niveauchip in de projectkop van ⌘5, op een tint van 11% van zijn kleur. */
export function PriorityChip({ level }: { level: ProjectPriority }) {
  return (
    <span className={`priority-chip priority-${level}`}>
      <PriorityBars level={level} />
      {PRIORITY[level].label}
    </span>
  );
}
