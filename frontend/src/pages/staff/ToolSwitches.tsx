import { useEffect, useState } from 'react';
import { Eye, Pencil } from 'lucide-react';
import { rolesService, type RoleCard, type RoleTool } from '../../services/roles.service';
import { apiMessage } from '../orders/importText';
import { flipTool } from './roleModel';

interface ToolSwitchesProps {
  role: RoleCard;
  /** The Owner may flip the switches of any role but the Owner's own. */
  editable: boolean;
  /** A switch was saved: the cards read the roles again. */
  onChanged: () => void;
}

/** The "Needs confirm" side of the write switches (M12-T11b). `lockedKeys` and `free` come from the role view, never from a list here. */
interface ConfirmControls {
  /** Switches that run with no confirm. */
  free: ReadonlySet<string>;
  /** Switches that stay on "Needs confirm" (a money or destructive tool). */
  lockedKeys: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (key: string) => void;
}

const LOCKED_WHY = 'Always needs confirm: it moves money or stock.';
/** Edit orders is locked only for its money fields (D10): a total or discount change waits, any other edit runs at once. */
const LOCKED_NOTE: Readonly<Record<string, string>> = { edit_orders: 'A total or discount change always needs confirm.' };
const lockNote = (key: string) => LOCKED_NOTE[key] ?? LOCKED_WHY;

function Group({ label, icon: Icon, tools, on, locked, onFlip, confirm }: { label: string; icon: typeof Eye; tools: readonly RoleTool[]; on: ReadonlySet<string>; locked: boolean; onFlip: (key: string) => void; confirm?: ConfirmControls }) {
  return (
    <div className={`tgroup${confirm ? ' withnc' : ''}`}>
      {confirm ? (
        <div className="thead">
          <p><Icon aria-hidden="true" />{label}</p>
          <span>On</span>
          <span>Needs confirm</span>
        </div>
      ) : (
        <p><Icon aria-hidden="true" />{label}</p>
      )}
      <div className="tlist">
        {tools.map((t) => {
          const pinned = confirm?.lockedKeys.has(t.key) ?? false;
          return (
            <div className="trow" key={t.key}>
              <span className="tname">
                {t.label}
                {confirm && pinned && <small className="lockwhy">{lockNote(t.key)}</small>}
              </span>
              <label className="sw">
                <input type="checkbox" role="switch" aria-label={t.label} checked={on.has(t.key)} disabled={locked} onChange={() => onFlip(t.key)} />
                <span className="tg" />
              </label>
              {confirm && (
                <label className="sw nc" title={pinned ? lockNote(t.key) : 'Turn off to let this tool run at once'}>
                  <input
                    type="checkbox"
                    aria-label={`Needs confirm: ${t.label}`}
                    checked={pinned || !confirm.free.has(t.key)}
                    disabled={pinned || confirm.disabled || !on.has(t.key)}
                    onChange={() => confirm.onToggle(t.key)}
                  />
                  <span className="tg" />
                </label>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The 16 tool switches of a role, 7 read and 9 write (M6-T21, F-1153), as docs/mockups/v2/staff.html draws them. A flip saves at once
 * through `PUT /api/roles/:id/tools`; the API refuses a write tool whose read tool is off ("Needs View orders") and the switch stays
 * where it was, with the words of the API under the list. The Owner's switches are locked.
 * M12-T11b: each write switch has a "Needs confirm" toggle (on = an AI agent's change waits for a person). It saves through
 * `PUT /api/roles/:id/confirm-free`. A switch with a money or destructive tool is locked on, with its reason. An Admin agent role (Owner, Admin)
 * and a system role have no toggles. The locked keys and the saved list come from the role view.
 */
export function ToolSwitches({ role, editable, onChanged }: ToolSwitchesProps) {
  const owner = role.presetRole === 'super_admin';
  const [on, setOn] = useState<string[]>(role.tools);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = role.tools.join(',');
  useEffect(() => { setOn(saved ? saved.split(',') : []); setError(null); }, [role.id, saved]);
  const [free, setFree] = useState<string[]>(role.confirmFreeTools);
  const savedFree = role.confirmFreeTools.join(',');
  useEffect(() => { setFree(savedFree ? savedFree.split(',') : []); }, [role.id, savedFree]);

  const flip = async (key: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await rolesService.setTools(role.id, flipTool(on, key, role.toolCatalog));
      setOn(next.tools);
      setFree(next.confirmFreeTools); // a switch turned off leaves the Needs confirm list too
      onChanged();
    } catch (err) {
      setError(await apiMessage(err, 'The tools could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const toggleConfirm = async (key: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = free.includes(key) ? free.filter((k) => k !== key) : [...free, key];
      setFree(await rolesService.setConfirmFree(role.id, next));
      onChanged();
    } catch (err) {
      setError(await apiMessage(err, 'Needs confirm could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const locked = owner || !editable || busy;
  const set = new Set(owner ? role.toolCatalog.map((t) => t.key) : on);
  const showConfirm = !role.adminAgent && !role.isSystem && !owner;
  const confirm: ConfirmControls | undefined = showConfirm
    ? { free: new Set(free), lockedKeys: new Set(role.confirmLocked), disabled: !editable || busy, onToggle: (k) => void toggleConfirm(k) }
    : undefined;
  return (
    <>
      <h4><span>Allowed tools</span><span>{set.size} of {role.toolTotal} on</span></h4>
      <Group label="Read" icon={Eye} tools={role.toolCatalog.filter((t) => t.kind === 'read')} on={set} locked={locked} onFlip={(k) => void flip(k)} />
      <Group label="Write" icon={Pencil} tools={role.toolCatalog.filter((t) => t.kind === 'write')} on={set} locked={locked} onFlip={(k) => void flip(k)} confirm={confirm} />
      {error && <p className="err" role="alert">{error}</p>}
    </>
  );
}
