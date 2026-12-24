import type { MouseEvent } from 'react';
import type { AgentStatus } from '../state/types';
import { levelShape } from '../lib/notifications';
import { MessageSquare, User } from 'lucide-react';
import { useStore } from '../state/store';
import { getAnimations } from '../state/configDefaults';
import { AGENTS } from './AgentIcon';
import { AGENT_SHAPE, agentGroup } from '../lib/agentGroups';
import { TitleBar } from '../ui/Bar';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { StateDot } from '../ui/StateDot';
import { Text } from '../ui/Text';
import { Token } from '../ui/Token';
import { Tooltip } from '../ui/Tooltip';
import { ForgeBadge } from './ForgeBadge';
import type { PaneAlert, ForgeStatus } from '../generated/protocol';

export function PaneNumber({ index, isActive }: Pick<Props, 'index' | 'isActive'>) {
  return (
    <Token role="img" color={isActive ? 'blue' : 'gray'} aria-label={`Pane ${index}`}>
      {String(index)}
    </Token>
  );
}

/** Collapse a home-directory prefix to `~` so cwds read like the shell prompt. */
function shortCwd(cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const collapsed = cwd.replace(/^(?:\/(?:Users|home)|[A-Za-z]:\/Users)\/[^/]+/, '~');
  return collapsed || cwd;
}

interface Props {
  index: number;
  title: string | null | undefined;
  cwd: string | null | undefined;
  agentStatus?: AgentStatus;
  forge?: ForgeStatus;
  cols: number | null;
  rows: number | null;
  isActive: boolean;
  /** Pending notification for this pane, or null if none. */
  notification: PaneAlert | null;
  /** LaTeX formulas detected on screen; the chip is hidden at 0. */
  latexCount?: number;
  latexOpen?: boolean;
  onToggleLatex?: () => void;
  /** The pane's chat is hidden in this tab: shows it again. */
  onShowChat?: () => void;
  /** The team member who owns the pane, by name (team mode). */
  owner?: string;
}

/**
 * Per-pane title bar: title, working directory, LaTeX toggle, notification dot,
 * live cols×rows, agent status, and the pane number. The active pane gets an
 * accent edge and tint.
 */
export function PaneTitleBar({
  index,
  title,
  cwd,
  agentStatus,
  forge,
  cols,
  rows,
  isActive,
  notification,
  latexCount = 0,
  latexOpen = false,
  onToggleLatex,
  onShowChat,
  owner,
}: Props) {
  const label = (title && title.trim()) || 'shell';
  const dir = shortCwd(cwd);
  const isCrowded = !!onShowChat || latexCount > 0 || latexOpen;
  return (
    <TitleBar data-pane-title-bar active={isActive}>
      <div className="flex min-w-8 flex-auto items-center gap-1">
        <Text
          variant={isActive ? 'label' : 'body'}
          color={isActive ? 'primary' : 'secondary'}
          className="min-w-8 truncate"
          data-pane-title
        >
          {label}
        </Text>
        {dir && (
          <Text color="secondary" className="min-w-2 truncate">
            {dir}
          </Text>
        )}
      </div>
      {onShowChat && <ShowChatButton onClick={onShowChat} />}
      {(latexCount > 0 || latexOpen) && (
        <LatexButton count={latexCount} pressed={latexOpen} onClick={() => onToggleLatex?.()} />
      )}
      {notification && (
        <StateDot
          shape={levelShape(notification.level, notification.neutral && agentStatus?.state !== 'blocked', true)}
          label={`${notification.level} notification`}
        />
      )}
      {cols && rows ? (
        <Text color="secondary" tabular className={cn('shrink-0', isCrowded && '@max-sm:hidden')}>
          {cols}×{rows}
        </Text>
      ) : null}
      {owner && (
        <span className="flex min-w-0 shrink-999 @max-sm:hidden">
          <OwnerToken name={owner} />
        </span>
      )}
      {forge && (
        <span className="flex min-w-12 shrink-999 @max-3xs:hidden">
          <ForgeBadge status={forge} />
        </span>
      )}
      <AgentStatusBadge status={agentStatus} className="min-w-8 shrink-999 @max-3xs:hidden" />
      <PaneNumber index={index} isActive={isActive} />
    </TitleBar>
  );
}

/** The terminal keeps the focus. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function LatexButton({
  count,
  pressed,
  isCompact,
  onClick,
}: {
  count: number;
  pressed: boolean;
  isCompact?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size={isCompact ? 'xs' : 'sm'}
      tooltip="Toggle LaTeX overlay"
      aria-pressed={pressed}
      onClick={onClick}
      onMouseDown={keepFocus}
      className="pointer-events-auto"
    >
      {`∑ ${count}`}
    </Button>
  );
}

/** In a title bar, only an icon where there is little room. In a pane's corner, opaque over the output. */
function ShowChatButton({ onClick, isCompact }: { onClick: () => void; isCompact?: boolean }) {
  return isCompact ? (
    <Button
      variant="floating"
      size="xs"
      onClick={onClick}
      onMouseDown={keepFocus}
      className="pointer-events-auto min-w-0 shrink!"
    >
      Show chat
    </Button>
  ) : (
    <Button
      size="sm"
      aria-label="Show chat"
      tooltip="Show chat"
      onClick={onClick}
      onMouseDown={keepFocus}
      className="@max-xs:w-control-sm @max-xs:px-0"
    >
      <MessageSquare aria-hidden className="@xs:hidden" />
      <span className="@max-xs:hidden">Show chat</span>
    </Button>
  );
}

/** Insets of a terminal under `PaneCorner`, which must fit in it to cover no output. */
export const PANE_CORNER_INSET = 'top-6 bottom-2';

/** The pane's badges without a title bar, above its output; only its controls take the pointer. */
export function PaneCorner({
  index,
  status,
  forge,
  isActive,
  latexCount,
  onToggleLatex,
  onShowChat,
  owner,
}: {
  index: number;
  status?: AgentStatus;
  forge?: ForgeStatus;
  isActive: boolean;
  latexCount: number;
  onToggleLatex: () => void;
  onShowChat?: () => void;
  owner?: string;
}) {
  // Labels truncate before the controls do; the narrowest panes drop the owner and pull request.
  return (
    <div className="pointer-events-none @container absolute inset-x-3 top-1 z-3 flex h-5 items-center justify-end gap-1 *:flex-none">
      {onShowChat && <ShowChatButton onClick={onShowChat} isCompact />}
      {latexCount > 0 && <LatexButton count={latexCount} pressed={false} isCompact onClick={onToggleLatex} />}
      {owner && (
        <span className="pointer-events-auto flex min-w-0 shrink-999! @max-3xs:hidden">
          <OwnerToken name={owner} />
        </span>
      )}
      {forge && (
        <span className="flex min-w-0 shrink-999! @max-3xs:hidden">
          <ForgeBadge status={forge} />
        </span>
      )}
      <span className="pointer-events-auto flex min-w-0 shrink-999! overflow-hidden empty:hidden">
        <AgentStatusBadge status={status} className="min-w-0" />
      </span>
      <PaneNumber index={index} isActive={isActive} />
    </div>
  );
}

/**
 * Who owns a pane in team mode: their panes act as them. Long names are
 * cut short; the tooltip has them whole.
 */
function OwnerToken({ name }: { name: string }) {
  return (
    <Tooltip content={`Owned by ${name}`}>
      <Token icon={<User role="img" aria-label="Owner" />} className="max-w-40" data-pane-owner={name}>
        {name}
      </Token>
    </Tooltip>
  );
}

/** May truncate in narrow spaces; the tooltip has the full background work. */
export function AgentStatusBadge({ status, className }: { status?: AgentStatus; className?: string }) {
  const animate = useStore((state) => getAnimations(state.config));
  if (!status || status.state === 'unknown') return null;
  const agent = status.agent ? AGENTS.get(status.agent) : undefined;
  const state = agent || !status.agent ? status.state : `${status.agent} ${status.state}`;
  const label = !status.background
    ? state
    : status.state === 'waiting'
      ? `${state} on ${status.background}`
      : `${state} · ${status.background}`;
  return (
    <Tooltip content={[status.message, status.background].filter(Boolean).join(' · ')}>
      <Token
        // Amber only for what needs the user; the label says the rest.
        color={status.state === 'blocked' ? 'yellow' : 'gray'}
        icon={agent && <agent.icon role="img" aria-label={agent.name} />}
        meta={<StateDot shape={AGENT_SHAPE[agentGroup(status.state)]} pulse={animate && status.state === 'blocked'} />}
        className={cn(animate && status.state === 'working' && 'btm-agent-shimmer', className)}
      >
        {label}
      </Token>
    </Tooltip>
  );
}
