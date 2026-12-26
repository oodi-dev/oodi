import { X } from 'lucide-react';
import { useRef } from 'react';
import type { Dependency, OnCancel, TaskView as Task } from '../../generated/protocol';
import { taskRef, dependencyCandidates, dependencyLinks, dependencyStatus, type DependencyLink } from '../../lib/tasks';
import { taskPath } from '../../lib/views';
import { isDesktopApp } from '../../lib/desktopApp';
import { isSubmitChord } from '../../lib/submitChord';
import { IconButton } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { InfoTip } from '../../ui/InfoTip';
import { Link } from '../../ui/Link';
import { List, ListRow } from '../../ui/ListRow';
import { Selector } from '../../ui/Selector';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { SubmitHint } from './newForm';

const ON_CANCEL: { value: OnCancel; label: string }[] = [
  { value: 'cancel', label: 'cancel this too' },
  { value: 'unblock', label: 'start anyway' },
];

const WAIT_TIP =
  'Starting this task leaves it blocked until each pull request is merged or report accepted. If a task ends without delivery or is deleted before delivery, this task is canceled too, or starts anyway, as its row says.';

/** One dependency: its status and linked title, then its cancel rule, editable with `onRule`. */
function DependencyRow({
  link,
  onRule,
  onRemove,
  newTab,
}: {
  link: DependencyLink;
  onRule?: (rule: OnCancel) => void;
  onRemove?: () => void;
  /** Opens the upstream in a new tab, leaving what's open here alone. */
  newTab?: boolean;
}) {
  const id = link.dependency.task;
  const status = dependencyStatus(link);
  const rule = link.dependency.on_cancel;
  const title = (
    <>
      <Text variant="inherit" color="secondary" tabular>
        {taskRef(id)}
      </Text>{' '}
      {link.task?.title ?? 'Deleted task'}
    </>
  );
  return (
    <ListRow
      data-task-dependency={id}
      align="start"
      media={<StateDot shape={status.shape} label={status.label} />}
      title={
        <Text lines={1}>
          {/* The desktop app opens new tabs in the default browser, which may not be signed in. */}
          {link.task && !(newTab && isDesktopApp()) ? (
            <Link to={taskPath(id)} target={newTab ? '_blank' : undefined} data-task-dependency-link>
              {title}
            </Link>
          ) : (
            title
          )}
        </Text>
      }
      description={
        <span className="flex flex-wrap items-center gap-x-1.5">
          <span data-task-dependency-status>{status.label}</span>
          {/* The separator leads the rule, so a wrapped rule doesn't leave it dangling. */}
          {/* On touchscreens as high as the picker takes presses, so it leaves the title its own. */}
          <span className={onRule ? 'flex items-center gap-1 pointer-coarse:min-h-11' : 'flex items-center gap-1'}>
            <span>
              <span aria-hidden>·&nbsp;</span>If canceled:
            </span>
            {onRule ? (
              <Selector
                label={`If ${taskRef(id)} is canceled`}
                hideLabel
                size="sm"
                options={ON_CANCEL}
                value={rule}
                onChange={onRule}
              />
            ) : (
              <span>{ON_CANCEL.find((o) => o.value === rule)?.label}</span>
            )}
          </span>
        </span>
      }
      actions={
        onRemove && <IconButton label={`Don't wait for ${taskRef(id)}`} icon={<X />} size="sm" onClick={onRemove} />
      }
    />
  );
}

/** A task's dependencies as rows, read-only without `onChange`. */
export function DependencyList({
  links,
  onChange,
  newTab,
}: {
  links: DependencyLink[];
  newTab?: boolean;
  onChange?: (value: Dependency[]) => void;
}) {
  if (!links.length) return null;
  const value = links.map((l) => l.dependency);
  return (
    // No wider, so the rows' controls stay near the title in a wide column.
    <Card className="max-w-160 px-2" data-task-dependency-rows>
      <List divided aria-label="Waits for">
        {links.map((link) => {
          const id = link.dependency.task;
          return (
            <DependencyRow
              key={id}
              link={link}
              newTab={newTab}
              onRule={
                onChange && ((rule) => onChange(value.map((d) => (d.task === id ? { ...d, on_cancel: rule } : d))))
              }
              onRemove={onChange && (() => onChange(value.filter((d) => d.task !== id)))}
            />
          );
        })}
      </List>
    </Card>
  );
}

/** The tasks a draft waits for, each with what its cancellation does. */
export function DependencyPicker({
  value,
  onChange,
  tasks,
  self,
  isInForm = false,
}: {
  value: Dependency[];
  onChange: (value: Dependency[]) => void;
  tasks: Task[];
  /** The draft's own number, which it can't wait for. */
  self: number | null;
  /** In the New task form: rows get a "Wait for" heading, as nothing else heads them, and titles open in a new tab, keeping the form. */
  isInForm?: boolean;
}) {
  const links = dependencyLinks({ dependencies: value }, tasks);
  const candidates = dependencyCandidates(tasks, self).filter((t) => !value.some((d) => d.task === t.id));
  const addRef = useRef<HTMLDivElement>(null);
  const addTrigger = () => addRef.current?.querySelector<HTMLElement>('[role="combobox"]');
  // Rows change rules or go. A removed row's button goes with it, maybe once the server agrees: focus moves on now.
  const changeRows = (next: Dependency[]) => {
    if (next.length < value.length && rowsRef.current?.contains(document.activeElement)) addTrigger()?.focus();
    onChange(next);
  };
  const rowsRef = useRef<HTMLDivElement>(null);
  /**
   * Outside a form, Mod+Enter adds the highlighted task, as Enter does. In a
   * form the form's handler runs first and submits it: the form owns the key.
   */
  const addKey = (e: React.KeyboardEvent) => {
    if (isInForm || !isSubmitChord(e) || !(e.target instanceof HTMLElement)) return;
    if (addTrigger()?.getAttribute('aria-expanded') !== 'true') return;
    e.preventDefault();
    e.stopPropagation();
    e.target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };
  return (
    <div className="flex flex-col gap-2" data-task-dependencies>
      {isInForm && links.length > 0 && (
        <div className="flex items-center gap-1">
          <Text variant="label" data-task-dependencies-heading>
            Wait for
          </Text>
          <InfoTip label="About waiting for tasks">{WAIT_TIP}</InfoTip>
        </div>
      )}
      <div ref={rowsRef} className="empty:hidden">
        <DependencyList links={links} onChange={changeRows} newTab={isInForm} />
      </div>
      <div ref={addRef} className="flex flex-wrap items-end gap-3" data-dependency-add onKeyDownCapture={addKey}>
        <Selector
          label="Wait for"
          hideLabel={links.length > 0}
          tip={links.length > 0 ? undefined : WAIT_TIP}
          placeholder="Add a task to wait for"
          // Typing filters, rather than picking the first match. Also without candidates, so it keeps the focus after the last.
          search
          emptyText="No unfinished tasks"
          className="w-80 max-w-full max-md:w-full"
          options={candidates.map((t) => ({ value: String(t.id), label: `${taskRef(t.id)} ${t.title}` }))}
          // Empty again after each pick, even one the server refuses.
          value={null}
          onChange={(id) => onChange([...value, { task: Number(id), on_cancel: 'cancel' }])}
        />
        {!isInForm && candidates.length > 0 && <SubmitHint label="add" />}
      </div>
    </div>
  );
}
