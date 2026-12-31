/** The chat's message box on a desktop and a phone, in light and dark: suggestions, its size, sent messages, and dictation. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import {
  checkContrast,
  engines,
  hasFocus,
  launchBrowser,
  poll,
  schemes,
  settled,
  step,
  takesConversion,
  testDevices,
  touchMisses,
} from './browser-test-utils';
import { atChatSize, openFollowingChat } from './chat-browser-utils';

const url = process.env.OODI_TEST_URL ?? 'http://localhost:5173';
const token = process.env.OODI_AUTH_TOKEN;
assert(token, 'OODI_AUTH_TOKEN is required');

interface FakeRecognition {
  state: 'new' | 'listening' | 'stopping' | 'ended';
  heard?: { isFinal: boolean; 0?: { transcript: string } }[];
  onresult: (event: object) => void;
  onerror: (event: object) => void;
  onend: () => void;
}
type FakeWindow = { recognitions: FakeRecognition[]; refuseDictation?: boolean };

/** Speech recognition that hears what the test says. */
const fakeRecognition = () => {
  const all: FakeRecognition[] = [];
  class Recognition {
    state = 'new';
    constructor() {
      all.push(this as unknown as FakeRecognition);
    }
    start() {
      if ((window as unknown as FakeWindow).refuseDictation) throw new Error('no');
      this.state = 'listening';
    }
    stop() {
      this.state = 'stopping';
    }
    abort() {
      this.state = 'ended';
    }
  }
  Object.assign(window, { recognitions: all, SpeechRecognition: Recognition, webkitSpeechRecognition: Recognition });
};

async function checkComposer(page: Page, phone: boolean, name: string, cwd: string) {
  const webkit = page.context().browser()!.browserType().name() === 'webkit';
  await page.addInitScript(fakeRecognition);
  const { chat, pane, input, ready, say, following } = await openFollowingChat(page, url, token!, { cwd });
  const check = (what: string, run: () => Promise<void>) => step(`${name}: ${what}`, run);
  const press = (control: Locator) => (phone ? control.tap() : control.click());
  const text = () => input.inputValue();
  const reads = async (want: string, of = input) => {
    let last = '';
    await poll(async () => (last = await of.inputValue()) === want, {
      message: () => `Message reads ${JSON.stringify(last)}, not ${JSON.stringify(want)}`,
    });
  };
  const lists = page.getByRole('listbox');
  const commands = page.getByRole('listbox', { name: 'Commands', exact: true });
  const files = page.getByRole('listbox', { name: 'Files', exact: true });
  const option = (name: string) => page.getByRole('option', { name, exact: true });
  /** The option that Enter takes, as screen readers hear it. */
  const active = () =>
    input.evaluate((el) => document.getElementById(el.getAttribute('aria-activedescendant') ?? '')?.textContent);
  const expanded = () => input.getAttribute('aria-expanded');
  const stop = phone
    ? chat.locator('[data-chat-header]').getByText('Working', { exact: true })
    : chat.getByRole('button', { name: 'Stop', exact: true });
  const status = chat.locator('[data-composer] [role="status"]');
  const sent = (text: string) => chat.locator('[data-chat-row="user"]').getByText(text, { exact: true });
  const key = (name: string) => page.keyboard.press(name);
  /** Undoes a pick, back to `before`, and redoes it. */
  const undoes = async (before: string, after: string) => {
    await key('ControlOrMeta+z');
    // Playwright's WebKit undoes all the edits since it opened at once, even typed ones.
    if (webkit) await poll(async () => (await text()) !== after, { message: `undoes ${after}` });
    else await reads(before);
    await key('ControlOrMeta+Shift+z');
    await poll(async () => (await text()).endsWith(after), { message: `redoes ${after}` });
    await input.fill(after);
  };

  await check('names, sizes, and colors', async () => {
    assert.equal(await input.evaluate((el) => el.tagName), 'TEXTAREA');
    const box = chat.locator('[data-composer]');
    await input.focus();
    await checkContrast(box, 'empty');
    await input.fill('a draft');
    await checkContrast(box, 'draft');
    if (phone) {
      // iOS zooms the page into smaller text.
      assert(parseFloat(await input.evaluate((el) => getComputedStyle(el).fontSize)) >= 16);
      assert.deepEqual(await touchMisses(box.locator('button, textarea')), []);
      assert.equal(await chat.getByRole('button', { name: 'Start dictation' }).count(), 0);
    }
    await input.fill('');
  });

  await check('commands by keyboard', async () => {
    await input.focus();
    await page.keyboard.type('Please /');
    await commands.waitFor();
    assert.deepEqual(await page.getByRole('option').allTextContents(), ['/review', '/compact']);
    assert.equal(await expanded(), 'true');
    assert.equal(await status.textContent(), '2 suggestions');
    assert.equal(await active(), '/review');
    await key('ArrowDown');
    assert.equal(await active(), '/compact');
    await key('ArrowDown');
    assert.equal(await active(), '/review');
    await key('ArrowUp');
    assert.equal(await option('/compact').getAttribute('aria-selected'), 'true');
    await checkContrast(commands, 'commands');
    // The best match is on top again.
    await page.keyboard.type('RE');
    assert.equal(await active(), '/review');
    assert.equal(await page.getByRole('option').count(), 1);
    await key('Enter');
    await reads('Please /review ');
    assert.equal(await lists.count(), 0);
    assert.equal(await expanded(), 'false');
    assert(await hasFocus(input));
    await undoes('Please /RE', 'Please /review ');
    await input.fill('');
    // Amid a text, and only at the start of a word.
    await page.keyboard.type('a/b now');
    assert.equal(await lists.count(), 0);
    for (let i = 0; i < 4; i++) await key('ArrowLeft');
    await page.keyboard.type(' /com');
    await commands.waitFor();
    await key('Tab');
    await reads('a/b /compact  now');
    assert(await hasFocus(input));
    // The caret leaves the word.
    await page.keyboard.type('/r');
    await commands.waitFor();
    await key('ArrowLeft');
    await key('ArrowLeft');
    await commands.waitFor({ state: 'detached' });
    await input.fill('');
  });

  await check('an open list leaves other keys to the text', async () => {
    const caret = () =>
      input.evaluate((el) => {
        const { selectionStart, selectionEnd } = el as HTMLTextAreaElement;
        return [selectionStart, selectionEnd];
      });
    await input.fill('');
    await input.focus();
    for (const [word, says] of [
      ['/zzzzx', 'No results'],
      ['@roadm-nowhere', 'No results'],
    ]) {
      await input.fill('line 1\n');
      await page.keyboard.type(word);
      await poll(async () => (await status.textContent()) === says, { message: `${says} for ${word}` });
      await key('ArrowUp');
      await poll(async () => (await caret())[0] <= 6, { message: `Up from ${word}` });
    }
    await input.fill('line 1\n');
    await page.keyboard.type('/');
    await commands.waitFor();
    await key('Shift+ArrowUp');
    await poll(async () => (await caret())[0] <= 6 && (await caret())[1] === 8, { message: 'selects a line' });
    await input.fill('');
    // Whatever Alt+Enter does in a text, it neither picks nor sends.
    for (const draft of ['/', 'not sent']) {
      await page.keyboard.type(draft);
      if (draft === '/') await commands.waitFor();
      await key('Alt+Enter');
      await settled(page);
      assert.equal((await text()).trim(), draft);
      await input.fill('');
    }
  });

  await check('commands by pointer', async () => {
    await input.focus();
    await page.keyboard.type('/');
    await commands.waitFor();
    const places = await commands.evaluate((list) => {
      const popup = list.closest('[popover]')!.getBoundingClientRect();
      const box = document.activeElement!.closest('[data-composer]')!.getBoundingClientRect();
      return { popup: popup.toJSON(), box: box.toJSON(), width: innerWidth };
    });
    const { popup, box, width } = places;
    assert(popup.bottom <= box.top && popup.top >= 0, JSON.stringify(places));
    assert(popup.left >= 0 && popup.right <= width, JSON.stringify(places));
    if (phone) assert.deepEqual(await touchMisses(page.getByRole('option')), []);
    await press(option('/compact'));
    await reads('/compact ');
    assert(await hasFocus(input), 'the text keeps the focus');
    await input.fill('');
    await page.keyboard.type('/');
    await commands.waitFor();
    // A press elsewhere takes the focus, and the list with it.
    await input.evaluate((el) => (el as HTMLElement).blur());
    await commands.waitFor({ state: 'detached' });
    await input.fill('');
  });

  await check('files', async () => {
    await input.focus();
    await page.keyboard.type('read @');
    assert.equal(await expanded(), 'false');
    await page.keyboard.type('roadm');
    await files.waitFor();
    assert.equal(await active(), 'notes/roadmap.md');
    await key('Enter');
    await reads('read @notes/roadmap.md ');
    await undoes('read @roadm', 'read @notes/roadmap.md ');
    await page.keyboard.type('@roadm-nowhere');
    await poll(async () => (await status.textContent()) === 'No results', {
      message: 'no files',
    });
    await key('Escape');
    assert.equal(await expanded(), 'false');
    await input.fill('');
  });

  await check('Escape closes the list before it stops the turn', async () => {
    await say('slow job');
    await stop.waitFor();
    await page.keyboard.type('/co');
    await commands.waitFor();
    // An input method's Escape does neither.
    await takesConversion(input, { key: 'Escape' });
    assert.equal(await expanded(), 'true');
    await key('Escape');
    await commands.waitFor({ state: 'detached' });
    // It stays closed for the rest of the word.
    await page.keyboard.type('m');
    await settled(page);
    assert.equal(await lists.count(), 0);
    assert(await stop.isVisible(), 'the turn runs on');
    await key('Backspace');
    await key('Backspace');
    await commands.waitFor();
    await key('Escape');
    await commands.waitFor({ state: 'detached' });
    assert(await stop.isVisible());
    await key('Escape');
    await ready.waitFor({ state: 'attached' });
    assert.equal(await text(), '/c');
    assert(await hasFocus(input));
    await input.fill('');
  });

  await check('Ctrl+Enter sends now with the list open', async () => {
    await say('slow job');
    await stop.waitFor();
    await page.keyboard.type('then /re');
    await commands.waitFor();
    await key('Control+Enter');
    await sent('then /re').waitFor();
    await reads('');
    assert.equal(await lists.count(), 0);
    await ready.waitFor({ state: 'attached' });
    await following('after sending now');
  });

  await check('Ctrl+Enter sends a word as typed when idle', async () => {
    await input.focus();
    await page.keyboard.type('idle /re');
    await commands.waitFor();
    await key('Control+Enter');
    await sent('idle /re').waitFor();
    await reads('');
    await ready.waitFor({ state: 'attached' });
    await following('after sending');
  });

  await check('input methods keep Enter', async () => {
    await input.focus();
    await page.keyboard.type('kana /');
    await commands.waitFor();
    assert.equal(await takesConversion(input), false);
    assert.equal(await text(), 'kana /');
    await key('Escape');
    assert.equal(await takesConversion(input), false);
    assert.equal(await takesConversion(input, { ctrlKey: true }), false);
    assert.equal(await text(), 'kana /');
    const close = async (when: string) => {
      for (const [name, code] of [
        ['c', 'KeyC'],
        ['d', 'KeyD'],
        ['Process', 'KeyC'],
        ['Process', 'KeyD'],
      ]) {
        assert.equal(await takesConversion(input, { key: name, code, ctrlKey: true }), false, `${name} ${code}, ${when}`);
      }
      await settled(page);
      assert.equal(await chat.locator('[data-chat-hint]').count(), 0, when);
    };
    await close('with a draft');
    assert.equal(await text(), 'kana /');
    await input.fill('');
    await close('empty');
    assert(await chat.isVisible());
    await say('slow job');
    await stop.waitFor();
    await close('during a turn');
    assert(await stop.isVisible(), 'the turn runs on');
    await key('Escape');
    await ready.waitFor({ state: 'attached' });
  });

  await check('a list stays off the text when the chat changes size', async () => {
    const width = phone ? 390 : 420;
    const reachable = () =>
      input.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const popup = document.querySelector('[role="listbox"]')!.closest('[popover]')!.getBoundingClientRect();
        const box = el.closest('[data-composer]')!.getBoundingClientRect();
        const beside = popup.bottom <= box.top || popup.top >= box.bottom;
        return beside && el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
    await atChatSize(chat, width, 600, async () => {
      await input.focus();
      await page.keyboard.type('/');
      await commands.waitFor();
      for (const height of [540, 400, 600]) {
        await atChatSize(chat, width, height, () => poll(reachable, { message: `the text at ${height}px` }));
      }
      await key('Escape');
      await input.fill('');
    });
  });

  await check('a long word doesn’t slow down typing', async () => {
    // Chromium takes seconds itself to wrap such a word in Geist.
    const font = (family: string) =>
      chat.locator('[data-chat-input]').evaluate((el, family) => void ((el as HTMLElement).style.fontFamily = family), family);
    await font('sans-serif');
    await input.fill('x'.repeat(100_000));
    const ms = await input.evaluate((el) => {
      const area = el as HTMLTextAreaElement;
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
      const start = performance.now();
      document.execCommand('insertText', false, ' ');
      return performance.now() - start;
    });
    // By a pattern that starts anew at each letter, it takes seconds.
    assert(ms < 1000, `${ms}ms`);
    await page.keyboard.type('/');
    await commands.waitFor();
    await key('Escape');
    await input.fill('');
    await font('');
  });

  await check('grows up to ten lines', async () => {
    const size = () =>
      input.evaluate((el) => {
        const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(el);
        return {
          lines: (el.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight),
          scrolls: el.scrollHeight > el.clientHeight,
          atEnd: el.scrollHeight - el.clientHeight - el.scrollTop < parseFloat(paddingBottom) + 5,
        };
      });
    const fits = async (what: string, lines: number, scrolls = false) => {
      await settled(page);
      const now = await size();
      assert(Math.abs(now.lines - lines) < 0.1 && now.scrolls === scrolls, `${what}: ${JSON.stringify(now)}`);
    };
    await input.fill('');
    await fits('empty', 1);
    await input.fill('one');
    await fits('one line', 1);
    await input.press('Shift+Enter');
    await fits('a new line', 2);
    await input.fill(Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'));
    await fits('ten lines', 10);
    await input.press('End');
    await input.press('Shift+Enter');
    await page.keyboard.type('the last');
    await fits('eleven lines', 10, true);
    assert((await size()).atEnd, 'the caret stays in view');
    // It wraps where the text does.
    for (const draft of ['wrapped words '.repeat(12), 'x'.repeat(170), `${'spaces'.padEnd(150)}end`, 'tab\t'.repeat(30)]) {
      await input.fill(draft);
      await settled(page);
      const { lines, scrolls } = await size();
      assert(!scrolls && Math.abs(lines - Math.round(lines)) < 0.1, `${JSON.stringify(draft)}: ${lines}, ${scrolls}`);
    }
    await input.fill('line\n'.repeat(14));
    await atChatSize(chat, phone ? 390 : 450, 330, async () => {
      await settled(page);
      const { lines, scrolls } = await size();
      assert(scrolls && lines < 10 && Math.abs(lines - Math.round(lines)) < 0.1, `a short chat: ${lines} lines`);
      const [box, all] = await Promise.all([input.boundingBox(), chat.boundingBox()]);
      assert(box!.height <= all!.height * 0.6, `${box!.height}px of ${all!.height}px`);
    });
    await input.fill('');
    await following('with an empty box again');
  });

  await check('Up and Down go through sent messages', async () => {
    // Home doesn't move it in WebKit on a Mac.
    const toStart = () => input.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
    await say('first');
    await sent('first').waitFor();
    await ready.waitFor({ state: 'attached' });
    await say('second');
    await sent('second').waitFor();
    await ready.waitFor({ state: 'attached' });
    await page.keyboard.type('new');
    // At the end of a text, Up is for the caret.
    await key('ArrowUp');
    await reads('new');
    await toStart();
    await key('ArrowUp');
    await reads('second');
    await key('ArrowUp');
    await reads('first');
    await key('ArrowDown');
    await reads('second');
    await key('ArrowDown');
    await reads('new');
    // Sending or changing a recalled message ends the visit, and its draft doesn't come back.
    await toStart();
    await key('ArrowUp');
    await key('ArrowUp');
    await reads('first');
    await key('Enter');
    await reads('');
    await ready.waitFor({ state: 'attached' });
    await page.keyboard.type('first');
    await key('ArrowDown');
    await key('ArrowDown');
    await reads('first');
    await toStart();
    await key('ArrowUp');
    await key('ArrowRight');
    await page.keyboard.type('!');
    await key('ArrowDown');
    await key('ArrowDown');
    await reads('first!');
    await input.fill('');
  });

  await check('a long list goes back to the best match', async () => {
    // Takes the number of the host's next event, so a reload must follow.
    await chat.evaluate(async (_, pane) => {
      const { chatConnection } = await import('/src/lib/chat/connection.ts' as string);
      const { view } = chatConnection(pane).state;
      const commands = Array.from({ length: 40 }, (_, i) => ({ name: `command-${i}`, description: null }));
      // Listed twice, it shows once.
      commands.splice(1, 0, commands[0]);
      const event = { type: 'session_info', info: { ...view.info, commands } };
      chatConnection(pane).receive({ type: 'events', events: [{ seq: view.lastSeq + 1, at: Date.now(), ...event }] });
    }, pane);
    await input.focus();
    await page.keyboard.type('/');
    await option('/command-39').waitFor();
    const popup = page.locator('[popover]').filter({ has: commands });
    const inView = () =>
      popup.evaluate((el) => {
        const row = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
        const { top, bottom } = el.getBoundingClientRect();
        return row.top >= top && row.bottom <= bottom;
      });
    await popup.evaluate((el) => void (el.scrollTop = el.scrollHeight));
    assert(!(await inView()));
    await page.keyboard.type('c');
    await poll(inView, { message: 'the highlight in view' });
    assert.equal(await active(), '/command-0');
    await key('ArrowDown');
    await key('ArrowDown');
    assert.equal(await active(), '/command-2');
    for (let i = 0; i < 3; i++) await key('ArrowUp');
    assert.equal(await active(), '/command-39');
    await poll(inView, { message: 'the last one in view' });
    await key('Escape');
    await input.fill('');
  });

  await check('a draft goes on after a reload', async () => {
    await input.focus();
    await page.keyboard.type('kept');
    await page.reload();
    await reads('kept');
    await poll(() => input.isEditable());
    await input.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await page.keyboard.type(' on');
    await reads('kept on');
    await input.fill('');
  });

  await check('beside a question', async () => {
    await say('a question');
    const red = chat.getByRole('button', { name: 'Red', exact: true });
    await red.waitFor();
    await input.focus();
    const ring = await chat.locator('[data-composer]').evaluate((el) => {
      const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(el);
      const out = parseFloat(outlineWidth) + parseFloat(outlineOffset);
      const row = el.closest('[data-chat-composer-row]')!.getBoundingClientRect();
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const inside = left - out >= row.left && right + out <= row.right && top - out >= row.top && bottom + out <= row.bottom;
      return { outlineStyle, inside };
    });
    assert.deepEqual(ring, { outlineStyle: 'solid', inside: true });
    // The list opens over the question.
    await page.keyboard.type('/');
    await commands.waitFor();
    assert(await option('/review').evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }));
    await key('Escape');
    await input.fill('');
    await press(red);
    await ready.waitFor({ state: 'attached' });
    await following('after the answer');
  });

  if (!phone) {
    await check('Escape closes a tooltip over the list first', async () => {
      await say('slow job');
      await stop.waitFor();
      await page.keyboard.type('/');
      await commands.waitFor();
      const tooltip = page.getByRole('tooltip').filter({ hasText: 'Start dictation' });
      await chat.getByRole('button', { name: 'Start dictation', exact: true }).hover();
      await tooltip.waitFor();
      await key('Escape');
      await tooltip.waitFor({ state: 'detached' });
      assert(await commands.isVisible(), 'the list stays');
      await key('Escape');
      await commands.waitFor({ state: 'detached' });
      assert(await stop.isVisible(), 'the turn runs on');
      await key('Escape');
      await ready.waitFor({ state: 'attached' });
      await input.fill('');
      await page.mouse.move(0, 0);
    });

    /** What the browser tells the newest recognition. */
    const tell = (event: { error?: string; end?: boolean }) =>
      page.evaluate(({ error, end }) => {
        const own = (window as unknown as FakeWindow).recognitions.at(-1)!;
        if (error) own.onerror({ error });
        if (end) own.onend();
      }, event);
    /** One result, from `index` on: by default the newest that isn't final, or another. */
    const hear = (text: string | null, final = true, index?: number) =>
      page.evaluate(
        ({ text, final, index }) => {
          const own = (window as unknown as FakeWindow).recognitions.at(-1)!;
          own.heard ??= [];
          const open = own.heard.findIndex(({ isFinal }) => !isFinal);
          const at = index ?? (open < 0 ? own.heard.length : open);
          own.heard[at] = { isFinal: final, ...(text !== null && { 0: { transcript: text } }) };
          own.onresult({ resultIndex: at, results: own.heard });
        },
        { text, final, index },
      );
    const last = () => page.evaluate(() => (window as unknown as FakeWindow).recognitions.at(-1)?.state);
    const start = chat.getByRole('button', { name: 'Start dictation', exact: true });
    const stopDictation = chat.getByRole('button', { name: 'Stop dictation', exact: true });
    const interim = chat.locator('[data-chat-interim]');

    await check('dictation types at the caret', async () => {
      await input.fill('Fix the test');
      await input.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(3, 3));
      await start.click();
      await stopDictation.waitFor();
      assert.equal(await last(), 'listening');
      assert.equal(await interim.textContent(), 'Listening…');
      await checkContrast(chat.locator('[data-composer]'), 'listening');
      await hear('all of', false);
      await poll(async () => (await interim.textContent()) === 'all of');
      assert.equal(await text(), 'Fix the test');
      await hear('all of');
      await reads('Fix all of the test');
      // As it was heard, without a capital.
      await hear(' it and');
      await reads('Fix all of it and the test');
      await key('ControlOrMeta+z');
      assert.notEqual(await text(), 'Fix all of it and the test');
      assert(await hasFocus(input), 'the caret goes on in the text');
      // The last words come after Stop.
      await input.fill('');
      await stopDictation.click();
      assert.equal(await last(), 'stopping');
      await hear('the end');
      await reads('the end ');
      await tell({ end: true });
      await start.waitFor();
      assert.equal(await interim.count(), 0);
      await input.fill('');
    });

    await check('dictation shows all it isn’t sure of', async () => {
      await start.click();
      await stopDictation.waitFor();
      const shows = async (want: string) => {
        await poll(async () => (await interim.textContent()) === want, { message: want });
      };
      await hear('one', false);
      await hear(' two', false, 1);
      await shows('one two');
      await hear(' twice', false, 1);
      await shows('one twice');
      await hear('one');
      await reads('one ');
      await shows('twice');
      // The same final result again.
      await hear('one', true, 0);
      await hear(' twice', true, 1);
      await reads('one twice ');
      await shows('Listening…');
      await tell({ end: true });
      await start.waitFor();
      await input.fill('');
    });

    await check('buttons keep the focus, or leave it to the text', async () => {
      const send = chat.getByRole('button', { name: 'Send', exact: true });
      await input.fill('slow job');
      await send.focus();
      await key('Enter');
      await stop.waitFor();
      await poll(() => hasFocus(input), { message: 'the text after Send' });
      await start.click();
      await stopDictation.waitFor();
      await stop.focus();
      await hear('spoken');
      await reads('spoken ');
      await send.waitFor();
      assert(await hasFocus(stop), 'Stop as words arrive');
      await tell({ end: true });
      await start.waitFor();
      await key('Enter');
      await ready.waitFor({ state: 'attached' });
      await poll(() => hasFocus(input), { message: 'the text after Stop' });
      await reads('spoken ');
      await input.fill('');
    });

    await check('dictation types each final result once', async () => {
      await start.click();
      await stopDictation.waitFor();
      await hear(null, false);
      await hear('hello', true, 0);
      await reads('hello ');
      await hear('Hello.', true, 0);
      await hear(null, true, 1);
      await hear(' world', true, 2);
      await reads('hello world ');
      await tell({ end: true });
      await start.waitFor();
      await input.fill('');
    });

    await check('dictation stops at once on a second press', async () => {
      await start.click();
      await stopDictation.click();
      await stopDictation.click();
      await start.waitFor();
      assert.equal(await last(), 'ended');
      await hear('too late');
      await settled(page);
      assert.equal(await text(), '');
    });

    await check('dictation says why it failed', async () => {
      const toast = page.getByText('Dictation isn’t allowed to use the microphone', { exact: true });
      await start.click();
      await stopDictation.waitFor();
      await tell({ error: 'not-allowed', end: true });
      await toast.first().waitFor();
      await start.waitFor();
      // Silence isn't an error.
      await start.click();
      await stopDictation.waitFor();
      await tell({ error: 'no-speech', end: true });
      await start.waitFor();
      await page.evaluate(() => ((window as unknown as FakeWindow).refuseDictation = true));
      await start.click();
      await page.getByText('The browser couldn’t start dictation', { exact: true }).first().waitFor();
      await start.waitFor();
      await page.evaluate(() => ((window as unknown as FakeWindow).refuseDictation = false));
    });

    await check('dictation stays with its own chat', async () => {
      const created = await page.request.post(`${url}/api/chats`, { data: { pane_id: pane, agent: 'claude', cwd } });
      assert(created.ok(), await created.text());
      const { pane_id } = (await created.json()) as { pane_id: string };
      const other = page.locator(`[data-chat-pane="${pane_id}"]`);
      const otherInput = other.getByRole('combobox', { name: 'Message', exact: true });
      await other.getByRole('button', { name: 'Start dictation', exact: true }).waitFor();
      await start.click();
      await stopDictation.waitFor();
      assert.equal(await other.getByRole('button', { name: 'Stop dictation', exact: true }).count(), 0);
      // Going to another chat ends it.
      await otherInput.click();
      await start.waitFor();
      assert.equal(await last(), 'ended');
      await hear('spoken');
      await page.keyboard.type('typed');
      await reads('typed', otherInput);
      assert.equal(await text(), '');
      await otherInput.fill('');
    });

    await check('dictation leaves the focus in another field', async () => {
      await say('a question');
      const answer = chat.getByRole('textbox', { name: 'Other answer' });
      await answer.waitFor();
      await start.click();
      await stopDictation.waitFor();
      await answer.click();
      await page.keyboard.type('my ');
      await hear('spoken');
      await reads('spoken ');
      assert(await hasFocus(answer));
      await page.keyboard.type('answer');
      assert.equal(await answer.inputValue(), 'my answer');
      await key('Enter');
      await answer.waitFor({ state: 'detached' });
      await ready.waitFor({ state: 'attached' });
      // Hidden, the chat stops listening.
      await chat.getByRole('button', { name: 'Show the terminal', exact: true }).click();
      await poll(async () => (await last()) === 'ended');
      await page.getByRole('button', { name: 'Show chat', exact: true }).first().click();
      await start.waitFor();
      await input.fill('');
    });
  }

  await check('keeps the focus after the chat ended', async () => {
    await input.focus();
    await say('crash now');
    await poll(async () => (await input.getAttribute('aria-disabled')) === 'true');
    assert(await hasFocus(input));
    await page.keyboard.type('nothing');
    assert.equal(await text(), '');
    await input.evaluate((el) => (el as HTMLElement).blur());
    await input.focus();
    assert(await hasFocus(input));
    await key('Control+d');
    await chat.getByText('Press Ctrl+D again to close', { exact: true }).waitFor();
    await key('Control+d');
    await chat.waitFor({ state: 'detached' });
  });
}

/** Cmd+Enter through the app's own shortcuts, also on other systems. */
async function checkMacKeys(page: Page, name: string) {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  const { chat, input, ready, say } = await openFollowingChat(page, url, token!);
  const sent = (text: string) => chat.locator('[data-chat-row="user"]').getByText(text, { exact: true });
  const stop = chat.getByRole('button', { name: 'Stop', exact: true });
  await step(`${name}: Cmd+Enter on a Mac`, async () => {
    for (const running of [false, true])
      for (const draft of [`plain ${running}`, `list ${running} /re`]) {
        if (running) {
          await say('slow job');
          await stop.waitFor();
        }
        await input.focus();
        await page.keyboard.type(draft);
        if (draft.endsWith('/re')) await page.getByRole('listbox', { name: 'Commands', exact: true }).waitFor();
        await page.keyboard.press('Meta+Enter');
        await sent(draft).waitFor();
        assert.equal(await input.inputValue(), '');
        await ready.waitFor({ state: 'attached' });
      }
  });
}

/** An open list doesn't hold on to the keyboard as another pane becomes active. */
async function checkPaneSwitch(page: Page, engine: string, cwd: string) {
  await step(`${engine}: switching to an editor leaves an open list`, async () => {
    const { pane, input } = await openFollowingChat(page, url, token!, { cwd });
    const split = await page.request.post(`${url}/api/panes/${pane}/split`, { data: { direction: 'right' } });
    assert(split.ok(), await split.text());
    const { pane_id: other } = (await split.json()) as { pane_id: string };
    const opened = await page.request.post(`${url}/api/panes/${other}/open-editor`, {
      data: { path: path.join(cwd, 'notes', 'roadmap.md'), line: 1, editor: 'native' },
    });
    assert(opened.ok(), await opened.text());
    await page.locator(`[data-native-editor][data-pane-id="${other}"]`).waitFor();
    await input.click();
    await page.keyboard.type('/');
    await page.getByRole('listbox', { name: 'Commands', exact: true }).waitFor();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('o');
    await page.locator('.cm-content:focus').waitFor();
    assert.equal(await input.getAttribute('aria-expanded'), 'false');
  });
}

const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oodi-composer-')));
mkdirSync(path.join(cwd, 'notes'));
writeFileSync(path.join(cwd, 'notes', 'roadmap.md'), '# Roadmap\n');
try {
  for (const type of engines) {
    const browser = await launchBrowser(type);
    try {
      if (testDevices.some(({ phone }) => !phone)) {
        const page = await browser.newPage();
        await checkMacKeys(page, type.name());
        await page.close();
        const wide = await browser.newPage({ viewport: { width: 1300, height: 800 } });
        await checkPaneSwitch(wide, type.name(), cwd);
        await wide.close();
      }
      // Each in a chat of its own.
      for (const device of testDevices)
        for (const colorScheme of schemes) {
          const page = await browser.newPage({ ...device.options, colorScheme });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await checkComposer(page, device.phone, `${type.name()} ${device.name} ${colorScheme}`, cwd);
          assert.deepEqual(errors, []);
          await page.close();
        }
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
