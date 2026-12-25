import { expect, jest, test } from 'bun:test';
import { Steps } from './src/lib/steps';

type Router = ReturnType<Steps['over']>;

/** A browser's history that goes only once `answer` is called. `/x#1` is a level over `/x`, `/x#closed` one that is gone. */
function browser(entries = ['/', '/more']) {
  let index = entries.length - 1;
  let heard: Parameters<Router['listen']>[0] = () => {};
  const asked: number[] = [];
  const steps = new Steps();
  // An entry keeps its place when its address changes.
  const places = [...entries];
  const history = steps.over(
    {
      push: (to: string) => {
        entries.splice(++index, Infinity, to);
        places.splice(index, Infinity, to);
      },
      replace: (to: string) => void (entries[index] = to),
      go: (delta: number) => void asked.push(delta),
      listen: (listener: typeof heard) => ((heard = listener), () => {}),
    } as unknown as Router,
    {
      place: () => places[index].split('#')[0],
      canGoBack: () => index > 0,
      passes: () => places[index].endsWith('#closed'),
    },
  );
  history.listen(() => {});
  return {
    steps,
    history,
    shown: () => entries.slice(0, index + 1),
    answer: () => {
      index += asked.shift()!;
      heard({ action: 'POP', location: {}, delta: -1 } as Parameters<typeof heard>[0]);
    },
  };
}

test('a place opened while the browser goes back comes after it', () => {
  const { history, shown, answer } = browser();
  history.push('/more');
  history.go(-1);
  history.push('/tasks');
  expect(shown()).toEqual(['/', '/more', '/more']);
  answer();
  expect(shown()).toEqual(['/', '/more', '/tasks']);
  history.push('/tasks/1');
  expect(shown()).toEqual(['/', '/more', '/tasks', '/tasks/1']);
});

test('one step back at a time, each before what came after it', () => {
  const { steps, history, shown, answer } = browser();
  history.push('/more');
  history.go(-1);
  history.go(-1);
  steps.after(() => history.push('/epics'));
  answer();
  expect(shown()).toEqual(['/', '/more']);
  answer();
  expect(shown()).toEqual(['/', '/epics']);
});

test('two steps back go two places back, past what is closed', () => {
  const { history, shown, answer } = browser(['/', '/more', '/tasks', '/tasks#closed', '/epics']);
  history.go(-1);
  history.go(-1);
  answer();
  answer();
  expect(shown()).toEqual(['/', '/more', '/tasks']);
  answer();
  expect(shown()).toEqual(['/', '/more']);
});

test('an address is corrected only where it was asked for', () => {
  // Leaving the window.
  const left = browser(['/', '/more', '/s/a/w/sh']);
  left.history.go(-1);
  left.history.replace('/s/a/w/logs');
  left.answer();
  expect(left.shown()).toEqual(['/', '/more']);

  // Closing a level over it. The last address counts.
  const closed = browser(['/', '/s/a/w/sh', '/s/a/w/sh#1']);
  closed.history.go(-1);
  closed.history.replace('/s/a/w/logs');
  closed.history.replace('/s/a/w/top');
  closed.answer();
  expect(closed.shown()).toEqual(['/', '/s/a/w/top']);

  // The level closed, and then the window left.
  const both = browser(['/', '/more', '/s/a/w/sh', '/s/a/w/sh#1']);
  both.history.go(-1);
  both.history.go(-1);
  both.history.replace('/s/a/w/logs');
  both.answer();
  both.answer();
  expect(both.shown()).toEqual(['/', '/more']);

  // Another place was opened from it.
  const opened = browser(['/', '/s/a/w/sh', '/s/a/w/sh#1']);
  opened.history.go(-1);
  opened.history.push('/tasks');
  opened.history.replace('/s/a/w/logs');
  opened.answer();
  expect(opened.shown()).toEqual(['/', '/s/a/w/sh', '/tasks']);
});

test('a browser that takes long still goes back first', () => {
  jest.useFakeTimers();
  try {
    const { history, shown, answer } = browser(['/', '/more', '/more#1']);
    history.go(-1);
    history.push('/tasks');
    jest.advanceTimersByTime(60_000);
    expect(shown()).toEqual(['/', '/more', '/more#1']);
    answer();
    expect(shown()).toEqual(['/', '/more', '/tasks']);
  } finally {
    jest.useRealTimers();
  }
});

test('taps still work where the browser has nothing to go back to, and never answers', () => {
  const { history, shown } = browser(['/more']);
  history.go(-1);
  history.push('/tasks');
  expect(shown()).toEqual(['/more', '/tasks']);
});
