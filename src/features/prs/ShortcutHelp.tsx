import { mod } from "../../lib/platform";
import "./shortcuthelp.css";

interface ShortcutEntry {
  keys: string;
  label: string;
}

const SHORTCUT_GROUPS: { title: string; entries: ShortcutEntry[] }[] = [
  {
    title: "Geselecteerde PR",
    entries: [
      { keys: "D", label: "Diff en reacties bekijken" },
      { keys: "A", label: "Goedkeuren als reviewer" },
      { keys: "R", label: "Review door een agent starten" },
      { keys: `M of ${mod("⏎")}`, label: "Mergen" },
      { keys: "L", label: "Naar Later, of terughalen" },
      { keys: mod("Z"), label: "Laatste Later ongedaan maken" },
      { keys: "⏎", label: "Openen op GitHub" },
    ],
  },
  {
    title: "Lijst",
    entries: [
      { keys: "↑ ↓ of K J", label: "Vorige en volgende PR" },
      { keys: "Shift + ↑ ↓", label: "Selectie uitbreiden" },
      { keys: mod("klik"), label: "PR aan de selectie toevoegen" },
      { keys: "Shift + klik", label: "Reeks selecteren" },
      { keys: mod("A"), label: "Alles selecteren" },
      { keys: `${mod("1")} … ${mod("5")}`, label: "Sorteren" },
    ],
  },
  {
    title: "Diffvenster",
    entries: [
      { keys: "K J", label: "Vorige en volgende PR" },
      { keys: mod("⏎"), label: "Opmerking of review bevestigen" },
      { keys: "Esc", label: "Terug naar de lijst" },
    ],
  },
  {
    title: "Algemeen",
    entries: [
      { keys: mod("F"), label: "Zoeken" },
      { keys: mod("R"), label: "Verversen" },
      { keys: mod(","), label: "Instellingen" },
      { keys: "Esc", label: "Sluiten of zoekveld leegmaken" },
      { keys: "?", label: "Dit overzicht" },
    ],
  },
];

interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

/** U8: overlay met de beschikbare sneltoetsen, opent met `?` en sluit met
 * Escape (afgehandeld in Cockpit's bestaande Escape-volgorde) of een klik
 * op de achtergrond. */
export function ShortcutHelp({ open, onClose }: ShortcutHelpProps) {
  if (!open) return null;
  return (
    <>
      <button
        type="button"
        className="shortcut-help-overlay"
        aria-label="Sluit sneltoetsen-hulp"
        onClick={onClose}
      />
      <div
        className="shortcut-help"
        role="dialog"
        aria-modal="true"
        aria-label="Sneltoetsen"
      >
        <div className="shortcut-help-title">Sneltoetsen</div>
        <div className="shortcut-help-groups">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title}>
              <h3 className="shortcut-help-heading mono">{group.title}</h3>
              <ul className="shortcut-help-list">
                {group.entries.map((entry) => (
                  <li key={entry.keys}>
                    <span className="shortcut-help-keys mono">
                      {entry.keys}
                    </span>
                    <span>{entry.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
