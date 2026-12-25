import {
  PureComponent,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ChatScroll, type ChatScrollState } from '../lib/chat/scroll';
import { isTouchPrimary } from '../lib/touch';
import { getAnimations } from '../state/configDefaults';
import { useStore } from '../state/store';
import { JumpToLatest } from '../ui/JumpToLatest';

/** Null until the chat is mounted. */
export type ChatScrollRef = RefObject<ChatScroll | null>;

interface CommitGuardProps {
  scroll: ChatScrollRef;
  /** Whether the pane has layout. */
  paneVisible?: boolean;
  /** The rest is what sets the heights, compared by reference. None may change per token. */
  [input: string]: unknown;
}

/**
 * Tells the scroller which moves come with a commit that expires rows, changes the height above the transcript, or
 * hides the pane. Nothing after it can tell.
 */
export class CommitGuard extends PureComponent<CommitGuardProps> {
  getSnapshotBeforeUpdate() {
    const scroll = this.props.scroll.current;
    if (this.props.paneVisible === false) scroll?.hide();
    else scroll?.beforeCommit();
    return null;
  }

  componentDidUpdate() {
    const scroll = this.props.scroll.current;
    if (this.props.paneVisible === false) return;
    scroll?.restore();
    scroll?.afterCommit();
  }

  render() {
    return null;
  }
}

/**
 * Remembers the lowest height of the box it's in, even one that no event
 * reports because the box grew back before the next frame. The browser clamps
 * the inner scroller's position as it lays the page out, as it does the
 * transcript's (index.css).
 */
function LowestHeight() {
  return (
    <div data-chat-lowest-height aria-hidden>
      <div>
        <div />
      </div>
    </div>
  );
}

const TEXT = 'textarea, input:not([type=checkbox], [type=radio], [type=file]), [contenteditable=true]';

/**
 * Done on an on-screen keyboard leaves the focus nowhere. The dock takes it until it moves on, so Tab starts with
 * the first control.
 */
function keepFocus({ currentTarget: dock, target, relatedTarget }: FocusEvent<HTMLElement>) {
  // Still active, only the window lost the focus.
  if (relatedTarget || document.activeElement !== document.body) return;
  if (!isTouchPrimary() || !target.matches(TEXT)) return;
  const release = () => {
    dock.removeAttribute('tabindex');
    dock.removeAttribute('role');
  };
  dock.tabIndex = -1;
  dock.role = 'group';
  dock.focus({ preventScroll: true });
  // It can be inert by now.
  if (document.activeElement === dock) dock.addEventListener('blur', release, { once: true });
  else release();
}

/**
 * The transcript, with the composer docked at its bottom. The page stays in normal flow, so the browser's own scroll
 * anchoring keeps a reader's place, and `ChatScroll` does the rest. It and index.css go by the content being the first
 * child and the dock the last.
 */
export function ChatScroller({
  scroll,
  phoneWindow,
  hasRequests,
  dock,
  children,
}: {
  scroll: ChatScrollRef;
  phoneWindow: boolean;
  /** A request panel is in the dock, so the button floats above it. */
  hasRequests: boolean;
  dock: ReactNode;
  /** Holds one `MessageList`. */
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<ChatScrollState>({ scrolledUp: false, unread: false });
  useLayoutEffect(() => {
    const el = viewport.current!;
    const own = new ChatScroll(
      {
        viewport: el,
        list: el.querySelector<HTMLElement>('[role="log"]')!,
        pane: el.closest<HTMLElement>('[data-chat-pane]')!,
        lowest: [...el.querySelectorAll<HTMLElement>('[data-chat-lowest-height] > div')],
      },
      { onState: setState, animations: () => getAnimations(useStore.getState().config) },
    );
    scroll.current = own;
    return () => {
      own.destroy();
      scroll.current = null;
    };
  }, [scroll]);
  return (
    <div
      ref={viewport}
      data-chat-scroller
      data-chat-has-requests={hasRequests ? '' : undefined}
      className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto [container-type:size]"
    >
      <div className="relative flex w-full shrink-0 grow flex-col pb-6">
        {children}
        <LowestHeight />
      </div>
      <div className="pointer-events-none sticky bottom-0 isolate z-0 w-full shrink-0">
        {/* Holds the button's place while it is hidden. */}
        <div className="flex justify-center pb-3">
          <JumpToLatest
            className={phoneWindow ? '[&>button]:min-w-11' : undefined}
            visible={state.scrolledUp || state.unread}
            unread={state.unread}
            onClick={() => scroll.current?.toBottom()}
          />
        </div>
        <LowestHeight />
        <div onBlur={keepFocus} className="pointer-events-auto relative z-1 px-2 pb-2">
          {dock}
        </div>
      </div>
    </div>
  );
}
