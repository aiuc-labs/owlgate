const MARKER = 'data-owlgate-moonlight-chrome';

function headSnippet(basePath: string): string {
  return `<link rel="stylesheet" href="${basePath}/moonlight-overlay.css" ${MARKER}>
<script ${MARKER}>
(function () {
  try {
    var key = 'mlSettings';
    var settings = JSON.parse(localStorage.getItem(key) || '{}');
    settings.sidebarEdge = 'right';
    settings.dataTransport = 'websocket';
    localStorage.setItem(key, JSON.stringify(settings));
  } catch (e) {}
  var originalClose = window.close;
  // iframe window.close() is a no-op; tell OwlGate to tear down the session.
  window.close = function () {
    try { parent.postMessage({ source: 'owlgate-mlw', type: 'exit' }, '*'); } catch (e) {}
    if (typeof originalClose === 'function') originalClose.call(window);
  };
})();
</script>
`;
}

/**
 * Rewrite proxied moonlight-web HTML so the stream HUD uses OwlGate chrome.
 * `basePath` is the reverse-proxy prefix OwlGate is served under ('' at root, see
 * config.ts#basePathPrefix) — the injected stylesheet is served by OwlGate's own static
 * mount, not moonlight-web's, so it must be prefixed the same way the SPA's own
 * root-absolute asset references are (see services/indexHtml.ts).
 */
export function injectOwlGateMoonlightChrome(html: string, basePath = ''): string {
  if (html.includes(MARKER)) return html;
  const snippet = headSnippet(basePath);
  if (html.includes('</head>')) {
    return html.replace('</head>', `${snippet}</head>`);
  }
  return snippet + html;
}

export function shouldThemeMoonlightHtml(urlPath: string): boolean {
  const path = urlPath.split('?')[0];
  return path === '/mlw/stream.html' || path.endsWith('/stream.html');
}
