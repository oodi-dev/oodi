import type { AgentStatus } from '../state/types';
import { dotVariant } from '../lib/notifications';
import { Token } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { Button } from '@astryxdesign/core/Button';
import { clsx } from 'clsx';
import { MessageSquare, User } from 'lucide-react';
import { useStore } from '../state/store';
import { getAnimations } from '../state/configDefaults';
import { AGENTS } from './AgentIcon';
import { AGENT_SHAPE, agentGroup } from '../lib/agentGroups';
import { shapeDot } from '../lib/stateShapes';
import { ForgeBadge } from './ForgeBadge';
import type { PaneAlert, ForgeStatus } from '../generated/protocol';

export function PaneNumber({ index, isActive }: Pick<Props, 'index' | 'isActive'>) {
  return <Token size="sm" color={isActive ? 'blue' : 'gray'} aria-label={`Pane ${index}`} label={String(index)} />;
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
  return (
    <HStack
      data-pane-title-bar
      gap={2}
      vAlign="center"
      className={clsx(
        'btm-mono @container flex-none overflow-hidden border-b px-2 py-1 [&_button:focus-visible]:-outline-offset-2!',
        isActive ? 'border-b-border-strong border-l-2 border-l-accent bg-accent-muted' : 'border-b-border bg-surface',
      )}
    >
      <HStack gap={1} vAlign="center" className="min-w-[4ch] flex-auto">
        <Text
          size="sm"
          weight={isActive ? 'semibold' : 'normal'}
          color={isActive ? 'primary' : 'secondary'}
          maxLines={1}
          hasTruncateTooltip={false}
          data-pane-title
          className="min-w-[4ch]"
        >
          {label}
        </Text>
        {dir && (
          <Text size="sm" color="secondary" maxLines={1} hasTruncateTooltip={false} className="min-w-[1ch]">
            {dir}
          </Text>
        )}
      </HStack>
      {onShowChat && (
        <>
          <ShowChatButton onClick={onShowChat} />
          <Button
            size="sm"
            variant="secondary"
            label="Show chat"
            icon={<MessageSquare />}
            isIconOnly
            tooltip="Show chat"
            onClick={onShowChat}
            className="@[21rem]:hidden!"
            onMouseDown={(e) => e.preventDefault()}
          />
        </>
      )}
      {(latexCount > 0 || latexOpen) && (
        <ToggleButton
          size="sm"
          label={`∑ ${latexCount}`}
          tooltip="Toggle LaTeX overlay"
          isPressed={latexOpen}
          onPressedChange={() => onToggleLatex?.()}
          onMouseDown={(e) => e.preventDefault()}
        />
      )}
      {notification && (
        <StatusDot
          variant={dotVariant(notification.level, notification.neutral && agentStatus?.state !== 'blocked', true)}
          label={`${notification.level} notification`}
        />
      )}
      {cols && rows ? (
        <Text
          size="sm"
          color="secondary"
          hasTabularNumbers
          className={clsx('shrink-0', (onShowChat || latexCount > 0 || latexOpen) && '@max-[24rem]:hidden')}
        >
          {cols}×{rows}
        </Text>
      ) : null}
      {owner && (
        <span className="flex min-w-0 shrink-999 @max-[24rem]:hidden">
          <OwnerToken name={owner} />
        </span>
      )}
      {forge && (
        <span className="flex min-w-12 shrink-999 @max-3xs:hidden">
          <ForgeBadge status={forge} size="sm" />
        </span>
      )}
      <AgentStatusBadge status={agentStatus} className="min-w-8 shrink-999! @max-3xs:hidden" />
      <div className="flex shrink-0">
        <PaneNumber index={index} isActive={isActive} />
      </div>
    </HStack>
  );
}

/** Opaque: the secondary fill is translucent, which wallpapers would show through. */
function ShowChatButton({ onClick, isCompact }: { onClick: () => void; isCompact?: boolean }) {
  return (
    <span
      className={clsx(
        'pointer-events-auto inline-flex rounded-[var(--_button-radius,var(--radius-element))] bg-[var(--color-background-body)]',
        isCompact ? 'min-w-0 shrink!' : '@max-[21rem]:hidden',
      )}
    >
      <Button
        size="sm"
        variant="secondary"
        label="Show chat"
        onClick={onClick}
        className={isCompact ? 'h-5! min-w-0' : undefined}
        onMouseDown={(e) => e.preventDefault()}
      />
    </span>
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
    <HStack
      gap={1}
      vAlign="center"
      justify="end"
      className="pointer-events-none @container absolute inset-x-3 top-0.5 z-3 h-5 *:flex-none"
    >
      {onShowChat && <ShowChatButton onClick={onShowChat} isCompact />}
      {latexCount > 0 && (
        <ToggleButton
          size="sm"
          label={`∑ ${latexCount}`}
          tooltip="Toggle LaTeX overlay"
          isPressed={false}
          onPressedChange={onToggleLatex}
          onMouseDown={(e) => e.preventDefault()}
          className="pointer-events-auto h-5!"
        />
      )}
      {owner && (
        <span className="pointer-events-auto flex min-w-0 shrink-999! @max-3xs:hidden">
          <OwnerToken name={owner} />
        </span>
      )}
      {forge && (
        <span className="flex min-w-0 shrink-999! @max-3xs:hidden">
          <ForgeBadge status={forge} size="sm" />
        </span>
      )}
      <span className="pointer-events-auto flex min-w-0 shrink-999! overflow-hidden empty:hidden">
        <AgentStatusBadge status={status} className="min-w-0" />
      </span>
      <PaneNumber index={index} isActive={isActive} />
    </HStack>
  );
}

/**
 * Who owns a pane in team mode: their panes act as them. Long names are
 * cut short; the tooltip has them whole.
 */
export function OwnerToken({ name, tooltip = `Owned by ${name}` }: { name: string; tooltip?: string }) {
  return (
    <Tooltip content={tooltip}>
      <Token
        size="sm"
        color="gray"
        icon={<Icon icon={User} size="xsm" label="Owner" />}
        label={name}
        className="max-w-40"
        data-pane-owner={name}
      />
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
  const tooltip = [status.message, status.background].filter(Boolean).join(' · ');
  const token = (
    <Token
      size="sm"
      // Amber only for what needs the user; the label says the rest.
      color={status.state === 'blocked' ? 'yellow' : 'gray'}
      icon={agent && <Icon icon={agent.icon} size="xsm" label={agent.name} />}
      label={label}
      endContent={
        // The label names the state.
        <StatusDot
          {...shapeDot(AGENT_SHAPE[agentGroup(status.state)])}
          label={status.state}
          aria-hidden
          isPulsing={animate && status.state === 'blocked'}
        />
      }
      className={clsx(animate && status.state === 'working' && 'btm-agent-shimmer', className)}
    />
  );
  return tooltip ? <Tooltip content={tooltip}>{token}</Tooltip> : token;
}
