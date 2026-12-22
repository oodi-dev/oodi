export type { ClientMessage, ServerMessage, NotificationLevel } from '../generated/protocol';

/** Inline errors are displayed by the caller instead of a notification. */
export type ControlRequest = (
  msg: import('../generated/protocol').ClientMessage,
  options?: { inlineError?: boolean },
) => Promise<string | null>;
