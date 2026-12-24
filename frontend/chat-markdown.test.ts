import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { chatMarkdown, streamingMarkdown } from './src/lib/chat/markdown';

const render = (source: string) =>
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm, [chatMarkdown, { math: true, source }]] }, source),
  );

test('Markdown leaves TeX intact, including underscores and quoted displays', () => {
  const result = render('Euler: $e^{i\\pi} + 1 = 0$\n\n> $$\n> a_1 + a_2\n> $$\n\n$$x^2$$');
  expect(result).toContain('data-tex="e^{i\\pi} + 1 = 0" data-display="inline"');
  expect(result).toContain('data-tex="a_1 + a_2" data-display="block"');
  expect(result).toContain('data-tex="x^2" data-display="block"');
});

test('prices, escaped dollars and code stay outside math', () => {
  const result = render('From $5 to $12. \\$x$\n\n`$code$`\n\n```math\n$a$\n```');
  expect(result).not.toContain('data-tex=');
  expect(result).toContain('<code>$code$</code>');
});

test('an open display keeps its source until the closing fence arrives', () => {
  const start = '$$\n\\int x dx';
  expect(render(start)).not.toContain('data-tex=');
  expect(render(start)).toContain(start);
  expect(render(start + '\n$$')).toContain('data-tex="\\int x dx"');
  const code = render(start + '\n\n```sh\necho $$\n$$\n```');
  expect(code).not.toContain('data-tex=');
  expect(code).toContain('<code class="language-sh">echo $$');
});

test('a fenced formula can contain blank lines and signs that look like bullets', () => {
  for (const [text, tex] of [
    ['Compute:\n$$\na = 1\n+ 2\n$$\nNext.', 'a = 1\n+ 2'],
    ['$$\nx\n\n- y\n$$', 'x\n\n- y'],
    ['> $$\n> - x\n> $$', '- x'],
    ['1. $$\n   + b\n   $$', '+ b'],
  ]) {
    const html = render(text);
    expect(html).toContain(`data-tex="${tex}" data-display="block"`);
    expect(html).not.toContain('<ul>');
  }
});

test('a display ending on the last line of TeX leaves later Markdown intact', () => {
  const after = '\n\nAfter **bold**\n\n- one';
  const aligned = '$$\\begin{aligned}\na &= b\n\\end{aligned}$$';
  const open = '$$\nx = 1';
  for (const start of [aligned, open]) {
    const html = render(start + after);
    expect(html).toContain('<p>After <strong>bold</strong></p>');
    expect(html).toContain('<li>one</li>');
  }
  expect(render(aligned + after)).toContain('data-display="block"');
  expect(render(open + after)).toContain(open);
});

test('literal dollar signs leave their contents and the next formula to Markdown', () => {
  expect(render('It costs $5 **per month** and $10')).toContain('$5 <strong>per month</strong> and $10');
  expect(render('Set $HOME/foo and **use** $PATH')).toContain('$HOME/foo and <strong>use</strong> $PATH');
  expect(render('It costs $5 and $x$ is the share')).toContain('data-tex="x"');
});

test('footnotes stay local plain text without links or IDs', () => {
  const input = 'Text[^1]\n\n[^1]: note';
  for (const math of [false, true]) {
    const html = renderToStaticMarkup(
      createElement(Markdown, { remarkPlugins: [remarkGfm, [chatMarkdown, { math, source: input }]] }, input),
    );
    expect(html).toBe('<p>Text[^1]</p>\n<p>[^1]: note</p>');
  }
});

test('streamed list and emphasis markers never change the preceding paragraph', () => {
  const input = 'I changed two files:\n- one **thing** here';
  for (let i = 1; i <= input.length; i++) {
    const html = render(streamingMarkdown(input.slice(0, i)));
    expect(html).not.toMatch(/<h[12]>|\*\*/);
  }
  expect(render(streamingMarkdown(input))).toContain('<strong>thing</strong>');
  for (const marker of ['-', '=', '1.', '*', '+']) expect(streamingMarkdown('Text\n' + marker)).toBe('Text\n');
});

test('partial links and tables wait for a destination and a separator', () => {
  const link = 'See [label](https://example.com)';
  for (let i = 1; i < link.length; i++) expect(render(streamingMarkdown(link.slice(0, i)))).not.toMatch(/\[|https:/);
  for (const table of [
    '| Component | Time |\n| --- | --- |\n| oodi | 3 ms |',
    'Component | Time\n--- | ---\noodi | 3 ms',
  ]) {
    for (let i = 1; i <= table.length; i++) expect(render(streamingMarkdown(table.slice(0, i)))).not.toContain('|');
    expect(render(streamingMarkdown(table))).toContain('<td>oodi</td>');
  }
  expect(render(streamingMarkdown(link))).toContain('href="https://example.com"');
});

test('a possible table separator never erases the text before the first pipe', () => {
  const start = 'Summary\n\nThe two choices are **before** and after ';
  for (const tail of ['|', '| Timing', '| Timing\n', '| Timing\n--', '| Timing\n-- |']) {
    expect(streamingMarkdown(start + tail)).toBe(start);
  }
  const prose = start + '| Timing\nNext paragraph';
  expect(streamingMarkdown(prose)).toBe(prose);
});

test('code keeps literal Markdown while streaming', () => {
  for (const text of ['a || b', 'Run `a | b`', 'Inline `[label]`']) expect(streamingMarkdown(text)).toBe(text);
  for (const line of ['-', 'a **b', '[unfinished', '| only |', '1.']) {
    const input = '```md\n' + line;
    expect(streamingMarkdown(input)).toBe(input);
  }
});

test('streaming leaves punctuation within completed spans alone', () => {
  for (const text of [
    'Open [docs](https://example.org/_docs)',
    'The result is $a_{i}*b_{i}$.',
    'Find _foo_bar_ here.',
    'The grid is 2*3.',
  ])
    expect(streamingMarkdown(text)).toBe(text);
  expect(streamingMarkdown('Press `')).toBe('Press ');
  expect(streamingMarkdown('Press `Enter')).toBe('Press `Enter`');
});
