import { describe, expect, it } from 'vitest';
import { withoutConditionalHeaders } from '../worker/src/headers';

describe('withoutConditionalHeaders', () => {
  it('drops cache validators and keeps the rest', () => {
    const input = new Headers({
      'If-None-Match': '"abc"',
      'If-Modified-Since': 'Wed, 21 Oct 2015 07:28:00 GMT',
      Accept: 'text/html',
    });
    const out = withoutConditionalHeaders(input);
    expect(out.has('if-none-match')).toBe(false);
    expect(out.has('if-modified-since')).toBe(false);
    expect(out.get('accept')).toBe('text/html');
    expect(input.has('if-none-match')).toBe(true); // original untouched
  });
});
