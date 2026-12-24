import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { chatMath } from './src/lib/chat/remarkMath';

const render = (source: string) =>
  renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, remarkMath, chatMath] }, source));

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
});
