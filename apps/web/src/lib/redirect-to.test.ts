import { describe, it, expect } from 'vitest';
import { sanitizeRedirectTo } from './redirect-to.js';

describe('sanitizeRedirectTo', () => {
  it('returns the path unchanged for absolute same-origin paths', () => {
    expect(sanitizeRedirectTo('/demo/lincolnville')).toBe('/demo/lincolnville');
  });

  it('returns "/" for null or empty', () => {
    expect(sanitizeRedirectTo(null)).toBe('/');
    expect(sanitizeRedirectTo(undefined)).toBe('/');
    expect(sanitizeRedirectTo('')).toBe('/');
  });

  it('rejects protocol-relative URLs', () => {
    expect(sanitizeRedirectTo('//evil.example.com/x')).toBe('/');
  });

  it('rejects absolute URLs', () => {
    expect(sanitizeRedirectTo('https://evil.example.com/x')).toBe('/');
    expect(sanitizeRedirectTo('http://evil.example.com/x')).toBe('/');
  });

  it('rejects values not starting with "/"', () => {
    expect(sanitizeRedirectTo('foo/bar')).toBe('/');
    expect(sanitizeRedirectTo('javascript:alert(1)')).toBe('/');
  });

  it('preserves query strings on same-origin paths', () => {
    expect(sanitizeRedirectTo('/foo?bar=baz')).toBe('/foo?bar=baz');
  });

  it('preserves an encoded nested redirect (the /account/password?next= shape)', () => {
    expect(sanitizeRedirectTo('/account/password?next=%2Fdemo')).toBe(
      '/account/password?next=%2Fdemo',
    );
    expect(sanitizeRedirectTo('/demo/town/board/id#segment-1')).toBe(
      '/demo/town/board/id#segment-1',
    );
  });

  // Audit 2026-12-11 F1: each of these resolves to https://evil.com/ in a
  // WHATWG URL parser (browsers, Node, Next's Link) despite starting with "/".
  it.each([
    ['backslash', '/\\evil.com'],
    ['backslash after slash', '/\\/evil.com'],
    ['tab', '/\t/evil.com'],
    ['newline', '/\n/evil.com'],
    ['carriage return', '/\r/evil.com'],
    ['NUL', '/\u0000/evil.com'],
  ])('rejects the %s variant', (_label, payload) => {
    expect(sanitizeRedirectTo(payload)).toBe('/');
  });

  // Audit 2026-12-14 F1: dot segments normalize away, leaving a pathname
  // that starts with "//", which browsers read as protocol-relative.
  it.each([
    ['parent segment', '/..//evil.com'],
    ['current segment', '/.//evil.com'],
    ['segment then parent', '/a/..//evil.com'],
    ['encoded parent segment', '/%2e%2e//evil.com'],
    ['encoded current segment', '/%2e//evil.com'],
  ])('rejects the %s variant', (_label, payload) => {
    expect(sanitizeRedirectTo(payload)).toBe('/');
  });

  it('rejects the decoded form of a dot-segment payload', () => {
    expect(sanitizeRedirectTo(new URLSearchParams('r=%2F..%2F%2Fevil.com').get('r'))).toBe('/');
  });

  it('still normalizes harmless dot segments to a same-origin path', () => {
    expect(sanitizeRedirectTo('/a/../demo')).toBe('/demo');
  });

  it('rejects the decoded form of %5C and %09 payloads', () => {
    // URLSearchParams.get() decodes before the value reaches us.
    expect(sanitizeRedirectTo(new URLSearchParams('r=%2F%5Cevil.com').get('r'))).toBe('/');
    expect(sanitizeRedirectTo(new URLSearchParams('r=%2F%09%2Fevil.com').get('r'))).toBe('/');
  });
});
