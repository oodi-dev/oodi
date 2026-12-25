import { useEffect, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { RunningProgram } from '../../generated/protocol';
import type { ConfirmSpec } from '../../lib/pageKeys';
import { tabTrail } from '../../lib/trail';
import { Button } from '../../ui/Button';
import { Menu, MenuItem } from '../../ui/Menu';
import { ConfirmDialog } from '../ConfirmDialog';

export interface PageAction {
  label: string;
  applies: boolean;
  /** Asks first, and says what happens. */
  confirm?: () => ConfirmSpec;
  run: (option: boolean, programs?: RunningProgram[]) => void;
  /** What the label doesn't say, in the menu. */
  description?: string;
  destructive?: boolean;
  /** It runs already. */
  busy?: boolean;
  /** Why it can't be done now, which the menu says. */
  reason?: string | null;
}

/** A page's actions, by name. Render `dialog`, which goes once its action or what it is about does. */
export function usePageActions<Name extends string>(actions: Record<Name, PageAction>) {
  const [asking, setAsking] = useState<{ name: Name; subject: string } | null>(null);
  const asked = asking && actions[asking.name];
  const now = asked?.applies ? asked.confirm?.() : undefined;
  const spec = now && now.subject === asking?.subject ? now : null;
  useEffect(() => {
    if (asking && !spec) setAsking(null);
  }, [asking, spec]);
  const press = (name: Name) => {
    const { applies, busy, reason, confirm, run } = actions[name];
    if (!applies || busy || reason) return;
    if (confirm) setAsking({ name, subject: confirm().subject });
    else run(false);
  };
  const dialog = (
    <ConfirmDialog
      spec={spec}
      onClose={() => setAsking(null)}
      onConfirm={(option, programs) => {
        setAsking(null);
        asked?.run(option, programs);
      }}
    />
  );
  return { actions, press, dialog };
}

/** What a page can do besides its bar, `except` for what it already shows. */
export function MoreActions<Name extends string>({
  page: { actions, press },
  except = [],
  children,
}: {
  page: Pick<ReturnType<typeof usePageActions<Name>>, 'actions' | 'press'>;
  except?: (Name | null)[];
  children?: ReactNode;
}) {
  const items = (Object.keys(actions) as Name[]).filter((name) => actions[name].applies && !except.includes(name));
  if (!items.length && !children) return null;
  return (
    <Menu
      sheet
      label="More actions"
      trigger={
        <Button
          size="lg"
          variant="ghost"
          icon={<Ellipsis />}
          className="min-h-11 self-center"
          loading={items.some((name) => actions[name].busy)}
        >
          More actions
        </Button>
      }
    >
      {children}
      {items.map((name) => {
        const { label, description, reason, destructive, busy } = actions[name];
        return (
          <MenuItem
            key={name}
            destructive={destructive}
            disabled={busy || !!reason}
            description={reason ?? description}
            onClick={() => press(name)}
          >
            {label}
          </MenuItem>
        );
      })}
    </Menu>
  );
}

/** Leaves a place that is gone, to `up` if this tab came from nowhere. */
export function useLeave(up: string) {
  const navigate = useNavigate();
  return () => (tabTrail().previous() === null ? navigate(up, { replace: true }) : navigate(-1));
}
