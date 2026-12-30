// Shared state model + copy for the app's several auto-reconnecting
// WebSockets (control, pane PTY, sysstat, files), so "connecting" reads the
// same way everywhere instead of each socket inventing its own wording.
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting';

export const CONNECTION_STATE_LABEL: Record<Exclude<ConnectionState, 'connected'>, string> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
};

/** The control socket's current outage. */
export interface ControlOutage {
  /** Lost while the page was hidden or shortly after it woke. */
  resumed: boolean;
  /** Failed attempts, counted once visible for a resume outage. */
  failures: number;
  /** The grace period elapsed or an attempt failed. */
  blocking: boolean;
  /** Give the current attempt time to receive its first snapshot. */
  attempting?: boolean;
}

/** What a control request resolves with when its socket closes before the reply: it may still have run. */
export const UNANSWERED = { resumed: 'Reconnecting…', lost: 'Connection lost' } as const;
export const isUnanswered = (error: string) => error === UNANSWERED.resumed || error === UNANSWERED.lost;

/** "Connection lost" rather than "Reconnecting…": lost while visible, or attempts keep failing. */
export const outageLost = (outage: ControlOutage) => !outage.resumed || outage.failures > 1;

/** Match the connection dialog, even during a brief reconnect before it appears. */
export const commandNotSent = (outage: ControlOutage | null) =>
  `${outage && !outageLost(outage) ? 'Reconnecting…' : 'Connection lost.'} The command was not sent.`;
