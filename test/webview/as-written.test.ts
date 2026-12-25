import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AsWritten } from '../../src/webview/components/AsWritten';

const shown = (text: string, name?: string) =>
  renderToStaticMarkup(createElement(AsWritten, { text, ...(name === undefined ? {} : { name }) }));

describe('a name in a heading of capitals', () => {
  it('is set apart from the words around it', () => {
    expect(shown('Only in Fix/Login', 'Fix/Login')).toBe('Only in <bdi>Fix/Login</bdi>');
    expect(shown('Move Fix/Login to', 'Fix/Login')).toBe('Move <bdi>Fix/Login</bdi> to');
  });

  it('is not looked for inside a word', () => {
    expect(shown('d changed in', 'd')).toBe('<bdi>d</bdi> changed in');
    expect(shown('Only in in', 'in')).toBe('Only in <bdi>in</bdi>');
  });

  it('leaves a heading without one alone', () => {
    expect(shown('Order')).toBe('Order');
    expect(shown('Order', 'main')).toBe('Order');
  });
});
