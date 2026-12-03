import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { injectOwlGateMoonlightChrome, shouldThemeMoonlightHtml } from '../src/ws/moonlightChrome.js';

const STREAM_HTML = `<!doctype html><html class="stream"><head><title>Stream</title></head><body class="stream"></body></html>`;

describe('injectOwlGateMoonlightChrome', () => {
  it('loads the OwlGate overlay stylesheet on stream pages', () => {
    const html = injectOwlGateMoonlightChrome(STREAM_HTML);
    assert.match(html, /href="\/moonlight-overlay\.css"/);
  });

  it('forces the moonlight-web sidebar onto the right edge before its script runs', () => {
    const html = injectOwlGateMoonlightChrome(STREAM_HTML);
    assert.match(html, /sidebarEdge/);
    assert.match(html, /['"]right['"]/);
  });

  it('is idempotent', () => {
    const once = injectOwlGateMoonlightChrome(STREAM_HTML);
    const twice = injectOwlGateMoonlightChrome(once);
    assert.equal(once, twice);
  });

  it('prefixes the overlay stylesheet with BASE_PATH behind a reverse-proxy prefix', () => {
    const html = injectOwlGateMoonlightChrome(STREAM_HTML, '/sys/ftp');
    assert.match(html, /href="\/sys\/ftp\/moonlight-overlay\.css"/);
  });
});

describe('shouldThemeMoonlightHtml', () => {
  it('themes only the stream document', () => {
    assert.equal(shouldThemeMoonlightHtml('/mlw/stream.html?hostId=1'), true);
    assert.equal(shouldThemeMoonlightHtml('/mlw/index.html'), false);
    assert.equal(shouldThemeMoonlightHtml('/mlw/api/host'), false);
  });
});
