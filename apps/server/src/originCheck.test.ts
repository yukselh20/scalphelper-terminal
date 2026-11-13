import { describe, expect, it } from 'vitest';
import { makeOriginCheck, type RequestFacts } from './originCheck';

const check = makeOriginCheck(['http://127.0.0.1:5173', 'http://localhost:5173', 'https://scalp.example'], ['127.0.0.1', 'localhost']);
const facts = (patch: Partial<RequestFacts> = {}): RequestFacts => ({ host: '127.0.0.1:8787', origin: undefined, secFetchSite: undefined, method: 'GET', ...patch });

describe('REST origin check', () => {
  it('lets a non-browser client through (no Origin, no fetch metadata)', () => {
    expect(check.rest(facts())).toBe(true);
    expect(check.rest(facts({ host: 'localhost:8787' }))).toBe(true);
  });

  it('accepts an allowed Origin and refuses any other', () => {
    expect(check.rest(facts({ origin: 'http://127.0.0.1:5173' }))).toBe(true);
    expect(check.rest(facts({ origin: 'https://evil.example' }))).toBe(false);
    expect(check.rest(facts({ origin: 'http://127.0.0.1:9999' }))).toBe(false);
    expect(check.rest(facts({ origin: 'http://localhost:5173.evil.example' }))).toBe(false);
    expect(check.rest(facts({ origin: 'null' }))).toBe(false);
  });

  it.each([
    ['same-origin', true],
    ['none', true],
    ['same-site', false],
    ['cross-site', false],
  ])('without Origin, Sec-Fetch-Site %s -> %s', (secFetchSite, expected) => {
    expect(check.rest(facts({ secFetchSite }))).toBe(expected);
  });

  it('refuses a foreign Host even with an allowed Origin (DNS rebinding)', () => {
    expect(check.rest(facts({ host: 'evil.example:8787' }))).toBe(false);
    expect(check.rest(facts({ host: 'evil.example:8787', origin: 'http://127.0.0.1:5173' }))).toBe(false);
    expect(check.rest(facts({ host: '127.0.0.1.evil.example' }))).toBe(false);
    expect(check.rest(facts({ host: undefined }))).toBe(false);
  });

  it('accepts the Host the dev proxy forwards and the host of any allowed origin', () => {
    expect(check.rest(facts({ host: '127.0.0.1:5173', secFetchSite: 'same-origin' }))).toBe(true);
    expect(check.rest(facts({ host: 'scalp.example', origin: 'https://scalp.example' }))).toBe(true);
    expect(check.rest(facts({ host: 'LOCALHOST:8787' }))).toBe(true);
  });

  it('requires an allowed Origin for anything that is not GET or HEAD', () => {
    expect(check.rest(facts({ method: 'PUT' }))).toBe(false);
    expect(check.rest(facts({ method: 'POST', secFetchSite: 'same-origin' }))).toBe(false);
    expect(check.rest(facts({ method: 'PUT', origin: 'http://localhost:5173' }))).toBe(true);
    expect(check.rest(facts({ method: 'HEAD' }))).toBe(true);
  });
});

describe('WebSocket origin check', () => {
  it('requires an allowed Origin', () => {
    expect(check.ws(facts({ origin: 'http://127.0.0.1:5173' }))).toBe(true);
    expect(check.ws(facts())).toBe(false);
    expect(check.ws(facts({ secFetchSite: 'same-origin' }))).toBe(false);
    expect(check.ws(facts({ origin: 'https://evil.example' }))).toBe(false);
  });

  it('refuses a foreign Host', () => {
    expect(check.ws(facts({ host: 'evil.example:8787', origin: 'http://127.0.0.1:5173' }))).toBe(false);
  });
});
