import { expect, test } from 'bun:test';
import { Steps } from './src/lib/steps';

type Router = ReturnType<Steps['over']>;

/** A browser's history that goes only once `answer` is called. */
function browser(lostMs?: number) {
  const entries = ['/', '/more'];
  let index = 1;
  let heard: Parameters<Router['listen']>[0] = () => {};
  const asked: number[] = [];
  const steps = new Steps(lostMs);
  const history = steps.over({
    push: (to: string) => void entries.splice(++index, Infinity, to),
    replace: (to: string) => void (entries[index] = to),
    go: (delta: number) => void asked.push(delta),
    listen: (listener: typeof heard) => ((heard = listener), () => {}),
  } as unknown as Router);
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
  const { steps, history, shown, answer } = browser();
  history.push('/more');
  history.go(-1);
  history.push('/tasks');
  expect(shown()).toEqual(['/', '/more', '/more']);
  answer();
  expect(steps.going).toBe(false);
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
  expect(steps.going).toBe(true);
  answer();
  expect(shown()).toEqual(['/', '/epics']);
});

test('the page being left for another place no longer corrects its address', () => {
  const { steps, history, shown, answer } = browser();
  history.go(-1);
  history.replace('/s/a');
  steps.after(() => history.push('/tasks'), true);
  history.replace('/s/b');
  answer();
  expect(shown()).toEqual(['/s/a', '/tasks']);
});

test('taps still work if the browser never answers', async () => {
  const { steps, history, shown } = browser(1);
  history.go(-1);
  await new Promise<void>((resolve) => {
    steps.after(resolve);
    history.push('/tasks');
  });
  expect(shown()).toEqual(['/', '/more', '/tasks']);
});
