import { Fragment, useEffect, useRef } from "react";
import appIconUrl from "../../../src-tauri/icons/icon.svg?no-inline";
import type { RepoId } from "../../lib/github/domain";
import type { RepoGroup } from "../../lib/github/organize";
import { repoDotBg } from "./Avatar";
import { GithubIcon, InboxIcon } from "./icons";
import { PriorityBars } from "./PriorityBars";
import {
  PRIORITY,
  PRIORITY_LEVELS,
  type ProjectPriorities,
  priorityOf,
} from "./projectPriority";
import "./sidebar.css";

interface SidebarProps {
  groups: RepoGroup[];
  totalCount: number;
  selectedRepoId: RepoId | "all";
  onSelect: (repoId: RepoId | "all") => void;
  login: string;
  clis?: { claude: boolean; codex: boolean };
  priorities: ProjectPriorities;
  onCyclePriority: (repoId: RepoId) => void;
  onOpenHelp: () => void;
}

/** owner/name -> name (de owner blijft alleen zichtbaar in de tooltip). */
function repoNameOnly(repoId: RepoId): string {
  const slash = repoId.indexOf("/");
  return slash === -1 ? repoId : repoId.slice(slash + 1);
}

export function Sidebar({
  groups,
  totalCount,
  selectedRepoId,
  onSelect,
  login,
  clis,
  priorities,
  onCyclePriority,
  onOpenHelp,
}: SidebarProps) {
  /** Binnen een sectie blijft de volgorde van groupByRepo. */
  const sections = PRIORITY_LEVELS.map((level) => ({
    level,
    groups: groups.filter(
      (group) => priorityOf(priorities, group.repoId) === level,
    ),
  })).filter((section) => section.groups.length > 0);

  // De rij verhuist bij een niveauwissel naar een andere sectie en wordt dan
  // opnieuw gemount: zonder dit valt de toetsenbordfocus terug op body. Draait
  // na elke render, maar doet alleen iets direct na een klik op de knop.
  const navRef = useRef<HTMLElement>(null);
  const refocusRepoId = useRef<RepoId | null>(null);
  useEffect(() => {
    const repoId = refocusRepoId.current;
    if (repoId === null) return;
    refocusRepoId.current = null;
    navRef.current
      ?.querySelector<HTMLButtonElement>(
        `.sidebar-priority[data-repo-id="${CSS.escape(repoId)}"]`,
      )
      ?.focus();
  });

  const renderGroup = (group: RepoGroup) => {
    const level = priorityOf(priorities, group.repoId);
    const label = `Prioriteit van ${repoNameOnly(group.repoId)}: ${PRIORITY[level].label.toLowerCase()}. Klik om te wijzigen.`;
    return (
      <div className="sidebar-row" key={group.repoId}>
        <button
          type="button"
          className={
            selectedRepoId === group.repoId
              ? "sidebar-item selected"
              : "sidebar-item"
          }
          title={group.repoId}
          onClick={() => onSelect(group.repoId)}
        >
          <span
            className="sidebar-dot sidebar-dot-repo"
            style={{ background: repoDotBg(group.repoId) }}
          />
          <span className="sidebar-name">{repoNameOnly(group.repoId)}</span>
          <span className="sidebar-count mono">{group.prs.length}</span>
        </button>
        <button
          type="button"
          className={`sidebar-priority priority-${level}`}
          aria-label={label}
          title={label}
          data-repo-id={group.repoId}
          onClick={() => {
            refocusRepoId.current = group.repoId;
            onCyclePriority(group.repoId);
          }}
        >
          <PriorityBars level={level} />
        </button>
      </div>
    );
  };

  return (
    <nav className="sidebar" ref={navRef}>
      {/* Loopt door tot de vensterrand: deze strook houdt de macOS-stoplichten
          vrij en lijnt de eerste rij uit met de onderkant van de toolbar. */}
      <div className="sidebar-top" data-tauri-drag-region />
      <div className="sidebar-head" data-tauri-drag-region>
        {/* no-inline: het #tile-fragment hoort achter een bestands-URL, niet
            achter een ingelijnde data-URI. */}
        <img
          className="sidebar-logo"
          src={`${appIconUrl}#tile`}
          width={24}
          height={24}
          alt=""
          draggable={false}
        />
        Accord
      </div>
      <div className="sidebar-rows">
        <button
          type="button"
          className={
            selectedRepoId === "all" ? "sidebar-item selected" : "sidebar-item"
          }
          onClick={() => onSelect("all")}
        >
          <span className="sidebar-item-icon">
            <InboxIcon size={14} />
          </span>
          <span className="sidebar-name sidebar-name-all">Alles</span>
          <span className="sidebar-count mono">{totalCount}</span>
        </button>
        {sections.map((section) => (
          <Fragment key={section.level}>
            <div className="sidebar-heading mono">
              {PRIORITY[section.level].label}
            </div>
            {section.groups.map(renderGroup)}
          </Fragment>
        ))}
      </div>
      <div className="sidebar-footer">
        <div className="sidebar-login">
          <GithubIcon />
          <span title={login}>{login}</span>
          <button
            type="button"
            className="sidebar-help mono"
            title="Sneltoetsen (?)"
            aria-label="Sneltoetsen"
            onClick={onOpenHelp}
          >
            ?
          </button>
        </div>
        <div className="sidebar-clis mono">
          <span
            className={
              clis?.claude === false ? "sidebar-cli off" : "sidebar-cli"
            }
          >
            <span className="sidebar-cli-dot" />
            {clis?.claude === false ? "claude niet gevonden" : "claude"}
          </span>
          <span
            className={
              clis?.codex === false ? "sidebar-cli off" : "sidebar-cli"
            }
          >
            <span className="sidebar-cli-dot" />
            {clis?.codex === false ? "codex niet gevonden" : "codex"}
          </span>
        </div>
      </div>
    </nav>
  );
}
