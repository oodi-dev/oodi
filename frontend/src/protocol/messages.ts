export type { ClientMessage, ServerMessage, NotificationLevel } from '../generated/protocol';

/** Inline errors are displayed by the caller instead of a notification. */
export type ControlRequest = (
  msg: import('../generated/protocol').ClientMessage,
  options?: { inlineError?: boolean },
) => Promise<string | null>;

/** Tasks and workspaces share the same ordered list updates. */
export function applyList<T extends { id: number }>(
  previous: T[],
  items: T[],
  { replace, order }: { replace: boolean; order: number[] | null },
): T[] {
  if (replace) return items;
  const changed = new Map(items.map((item) => [item.id, item]));
  if (!order) return changed.size ? previous.map((item) => changed.get(item.id) ?? item) : previous;
  // The server lists all surviving IDs, including any additions in this update.
  const byId = new Map(previous.map((item) => [item.id, item]));
  return order.map((id) => changed.get(id) ?? byId.get(id)!);
}
