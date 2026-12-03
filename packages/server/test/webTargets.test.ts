import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_WEB_CONFIG,
  buildSlug,
  filterCookies,
  normalizeWebConfig,
  outgoingRequestHeaders,
  outgoingResponseHeaders,
  publicBasePath,
  readWebConfig,
  rewriteLocation,
  rewriteSetCookie,
  splitAssetPath,
  upstreamPath,
  webCookieName,
} from '../src/services/webTargets.js';

const cfg = { ...DEFAULT_WEB_CONFIG };

describe('normalizeWebConfig', () => {
  it('defaults to a plain http target with no upstream prefix', () => {
    const result = normalizeWebConfig({ host: '192.168.1.10', port: 8080 }, 7443);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.config.scheme, 'http');
    assert.equal(result.config.basePath, '/');
    assert.equal(result.config.stripPrefix, false);
    assert.equal(result.config.skipTlsVerify, true);
  });

  it('normalizes the base path to have both slashes', () => {
    const result = normalizeWebConfig({ host: 'nas', port: 3000, basePath: 'chromium' }, 7443);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.config.basePath, '/chromium/');
  });

  it('rejects a pasted URL as host, bad ports, and unsafe base paths', () => {
    assert.equal(normalizeWebConfig({ host: 'http://nas:3000/', port: 3000 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: 'nas', port: 0 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: 'nas', port: 70000 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: 'nas', port: 3000, basePath: '/a/../b/' }, 7443).ok, false);
  });

  it('blocks link-local metadata endpoints but allows RFC-1918 and loopback targets', () => {
    assert.equal(normalizeWebConfig({ host: '169.254.169.254', port: 80 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: 'metadata.google.internal', port: 80 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: '10.0.0.9', port: 80 }, 7443).ok, true);
    assert.equal(normalizeWebConfig({ host: '127.0.0.1', port: 3001 }, 7443).ok, true);
  });

  it('refuses to point an asset at OwlGate itself (proxy loop)', () => {
    assert.equal(normalizeWebConfig({ host: '127.0.0.1', port: 7443 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: 'localhost', port: 7443 }, 7443).ok, false);
    assert.equal(normalizeWebConfig({ host: '10.0.0.2', port: 7443 }, 7443).ok, true);
  });

  it('reads stored config back and falls back to defaults on garbage', () => {
    const stored = JSON.stringify({ host: 'nas', port: 3000, scheme: 'https', basePath: '/app/' });
    const read = readWebConfig(stored, 'nas', 3000, 7443);
    assert.equal(read.scheme, 'https');
    assert.equal(read.basePath, '/app/');
    assert.deepEqual(readWebConfig('{not json', 'nas', 3000, 7443), DEFAULT_WEB_CONFIG);
  });
});

describe('slug and public path', () => {
  it('derives a readable slug that ends in the connection id slice', () => {
    assert.equal(buildSlug('NAS Console', 'c0ffee11-2233-4455'), 'nas-console-c0ffee');
    assert.equal(buildSlug('固件控制台', 'a1b2c3'), 'web-a1b2c3');
  });

  it('nests the asset path under the mount and the OwlGate base path', () => {
    assert.equal(publicBasePath('', 'nas-c0ffee'), '/r/nas-c0ffee');
    assert.equal(publicBasePath('/app/owlgate', 'nas-c0ffee'), '/app/owlgate/r/nas-c0ffee');
  });

  it('gives every asset its own cookie name', () => {
    assert.notEqual(webCookieName('a-1'), webCookieName('a-2'));
    assert.match(webCookieName('a-1'), /^owlgate_web_[0-9a-f]{10}$/);
  });
});

describe('path mapping', () => {
  it('keeps the upstream prefix by default', () => {
    const withBase = { ...cfg, basePath: '/chromium/' };
    assert.equal(upstreamPath(withBase, '/'), '/chromium/');
    assert.equal(upstreamPath(withBase, '/x/y.js'), '/chromium/x/y.js');
  });

  it('strips the prefix when the upstream cannot know it', () => {
    const stripped = { ...cfg, basePath: '/chromium/', stripPrefix: true };
    assert.equal(upstreamPath(stripped, '/'), '/');
    assert.equal(upstreamPath(stripped, '/x/y.js'), '/x/y.js');
  });

  it('splits the asset base from the remainder and the query', () => {
    assert.deepEqual(splitAssetPath('/r/nas-1/a/b?q=1', '/r/nas-1'), { rest: '/a/b', search: '?q=1' });
    assert.deepEqual(splitAssetPath('/r/nas-1', '/r/nas-1'), { rest: '/', search: '' });
    assert.equal(splitAssetPath('/r/nas-1000/x', '/r/nas-1'), null);
  });
});

describe('header rewriting', () => {
  it('repoints Host at the upstream and never leaks OwlGate cookies', () => {
    const out = outgoingRequestHeaders({
      host: 'owl.example',
      cookie: 'owlgate_token=secret; owlgate_web_ab=asset; app_session=keep',
      authorization: 'Bearer user-token',
      connection: 'keep-alive',
      'content-length': '12',
      'x-forwarded-for': '203.0.113.9',
    }, { host: '192.168.1.10', port: 3000, clientIp: '198.51.100.7' });

    assert.equal(out.host, '192.168.1.10:3000');
    assert.equal(out.cookie, 'app_session=keep');
    assert.equal(out['x-forwarded-for'], '203.0.113.9, 198.51.100.7');
    assert.equal(out.connection, undefined);
    assert.equal(out['content-length'], undefined);
    // Upstreams may require our end-user's bearer; it is not OwlGate's own credential.
    assert.equal(out.authorization, 'Bearer user-token');
  });

  it('keeps only the upstream cookies it was given', () => {
    assert.equal(filterCookies('a=1; owlgate_token=t; b=2'), 'a=1; b=2');
    assert.equal(filterCookies(undefined), '');
  });

  it('scopes Set-Cookie to the asset path', () => {
    assert.equal(rewriteSetCookie('sid=1; Path=/; HttpOnly', '/r/nas-1', cfg), 'sid=1; Path=/r/nas-1/; HttpOnly');
    assert.equal(rewriteSetCookie('sid=1', '/r/nas-1', cfg), 'sid=1; Path=/r/nas-1/');
    // Already scoped by an upstream that knows its prefix: untouched.
    assert.equal(rewriteSetCookie('sid=1; Path=/r/nas-1/x', '/r/nas-1', cfg), 'sid=1; Path=/r/nas-1/x');
  });

  it('rewrites Location only when the prefix was stripped', () => {
    const stripped = { ...cfg, stripPrefix: true };
    assert.equal(rewriteLocation('/login', '/r/nas-1', stripped), '/r/nas-1/login');
    assert.equal(rewriteLocation('/', '/r/nas-1', stripped), '/r/nas-1/');
    assert.equal(rewriteLocation('https://idp/x', '/r/nas-1', stripped), 'https://idp/x');
    // Upstream already prefixes itself: leave the header alone.
    assert.equal(rewriteLocation('/login', '/r/nas-1', cfg), '/login');
  });

  it('drops hop-by-hop response headers and rewrites cookies per value', () => {
    const out = outgoingResponseHeaders({
      'content-type': 'text/html',
      'content-length': '10',
      connection: 'close',
      location: '/x',
      'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
    }, '/r/nas-1', { ...cfg, stripPrefix: true });

    assert.equal(out['content-length'], undefined);
    assert.equal(out.connection, undefined);
    assert.equal(out.location, '/r/nas-1/x');
    assert.deepEqual(out['set-cookie'], ['a=1; Path=/r/nas-1/', 'b=2; Path=/r/nas-1/']);
  });
});