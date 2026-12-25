import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import type { Look } from '../../lib/phoneOverview';
import { useStore } from '../../state/store';

const STORAGE = 'oodi-phone-look';
const FIRST = 'oodi-phone-first';
const AWAY = 60_000;
const READING = 5_000;
const ROW_DWELL = 1_000;

export interface Visit extends Look {
  seen: Set<number>;
}

function readLook(): Visit {
  const now = Date.now() / 1000;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? 'null');
    if (saved && Number.isFinite(saved.at) && saved.at <= now && Array.isArray(saved.finished))
      return { at: saved.at, finished: new Set(saved.finished), seen: new Set() };
    const first = Number(localStorage.getItem(FIRST));
    if (first > 0 && first <= now) return { at: first, seen: new Set() };
  } catch {
    // Storage can be unavailable.
  }
  return { at: now - 86400, seen: new Set() };
}

/** The visit spans all phone places, including time away while a task is open. */
export function usePhoneVisit(phone: boolean) {
  const [visit, setVisit] = useState(() => (phone ? readLook() : null));
  useEffect(() => {
    if (!phone) return;
    setVisit((current) => current ?? readLook());
    let hidden = document.hidden ? Date.now() : undefined;
    const visibility = () => {
      if (document.hidden) hidden = Date.now();
      else {
        if (hidden != null && Date.now() - hidden >= AWAY) setVisit(readLook());
        hidden = undefined;
      }
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [phone]);
  return visit;
}

export function useOverviewTime() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const tick = () => setNow(Date.now() / 1000);
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

/** A long title can be taller than the whole scroll area, especially in landscape. */
function watchNews(root: HTMLElement, look: Visit, read: () => void) {
  const viewport = root.closest('[data-keep-scroll]')!;
  const unseen = new Set(
    [...root.querySelectorAll<HTMLElement>('[data-news]')].filter((row) => !look.seen.has(Number(row.dataset.news))),
  );
  if (!unseen.size) {
    read();
    return;
  }

  let observer: IntersectionObserver | undefined;
  const dwelling = new Map<HTMLElement, number>();
  // Measure only on resize. All normal rows share the half-row threshold.
  const resize = new ResizeObserver(() => {
    observer?.disconnect();
    const available = viewport.clientHeight;
    if (!available) {
      for (const timeout of dwelling.values()) window.clearTimeout(timeout);
      dwelling.clear();
      return;
    }
    const thresholds = new Map([...unseen].map((row) => [row, Math.min(0.5, available / (2 * row.offsetHeight))]));
    observer = new IntersectionObserver(
      (entries, source) => {
        if (source !== observer || document.hidden) return;
        for (const entry of entries) {
          const row = entry.target as HTMLElement;
          if (!unseen.has(row)) continue;
          if (!entry.isIntersecting || entry.intersectionRatio < thresholds.get(row)!) {
            window.clearTimeout(dwelling.get(row));
            dwelling.delete(row);
          } else if (!dwelling.has(row)) {
            const timeout = window.setTimeout(() => {
              dwelling.delete(row);
              look.seen.add(Number(row.dataset.news));
              unseen.delete(row);
              observer?.unobserve(row);
              resize.unobserve(row);
              if (!unseen.size) {
                resize.disconnect();
                read();
              }
            }, ROW_DWELL);
            dwelling.set(row, timeout);
          }
        }
      },
      { threshold: [...new Set(thresholds.values())] },
    );
    for (const row of unseen) observer.observe(row);
  });
  resize.observe(viewport);
  for (const row of unseen) resize.observe(row);
  return () => {
    resize.disconnect();
    observer?.disconnect();
    observer = undefined;
    for (const timeout of dwelling.values()) window.clearTimeout(timeout);
  };
}

/** Save only the deliveries shown, once the reader has reached them all. Never change this visit. */
export function useRecordLook(root: RefObject<HTMLDivElement | null>, finished: number[], ready: boolean, look: Visit) {
  const connected = useStore((s) => s.controlConnectionState === 'connected');
  const covered = !!useLocation().state?.level;
  // Session and task pushes replace arrays even when the deliveries haven't changed.
  const ids = finished.join(',');
  const save = useEffectEvent(() => {
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ at: Date.now() / 1000, finished }));
      localStorage.removeItem(FIRST);
    } catch {
      // The current visit still works.
    }
  });
  useEffect(() => {
    if (!ready || covered || !connected || !root.current) return;
    let timer: number;
    let unwatch: (() => void) | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      unwatch?.();
    };
    const begin = () => {
      stop();
      if (document.hidden || !root.current) return;
      // Pin the first day's cutoff until a full look replaces it, even across reloads.
      if (!look.finished) {
        try {
          if (!localStorage.getItem(STORAGE)) localStorage.setItem(FIRST, String(look.at));
        } catch {
          // Storage can be unavailable.
        }
      }
      let elapsed = false;
      let read = false;
      unwatch = watchNews(root.current, look, () => {
        read = true;
        if (elapsed && !document.hidden) save();
      });
      timer = window.setTimeout(() => {
        elapsed = true;
        if (read && !document.hidden) save();
      }, READING);
    };
    begin();
    document.addEventListener('visibilitychange', begin);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', begin);
    };
  }, [root, ids, ready, covered, connected, look]);
}

/** Keep the pressed row in place through the click and any momentum scroll. */
export function useStill<T>(live: T): T {
  const [held, setHeld] = useState<T | null>(null);
  const freeze = useEffectEvent(() => setHeld((previous) => previous ?? live));
  useEffect(() => {
    let timer: number;
    let touching = false;
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    const hold = () => {
      window.clearTimeout(timer);
      freeze();
    };
    const release = () => {
      if (touching) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHeld(null), 160);
    };
    // Panning cancels the pointer before the finger lifts.
    const touch = (event: TouchEvent) => {
      touching = event.touches.length > 0;
      if (touching) hold();
      else release();
    };
    window.addEventListener('pointerdown', hold, options);
    window.addEventListener('pointerup', release, options);
    window.addEventListener('pointercancel', release, options);
    window.addEventListener('touchstart', touch, options);
    window.addEventListener('touchend', touch, options);
    window.addEventListener('touchcancel', touch, options);
    window.addEventListener(
      'blur',
      () => {
        touching = false;
        release();
      },
      options,
    );
    window.addEventListener('scroll', release, options);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);
  return held ?? live;
}
