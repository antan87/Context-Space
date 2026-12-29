/**
 * Builds the outer srcDoc wrapper around a locked agent-authored HTML page.
 * The server's locked link CSP keeps the page from loading or sending anything outside its own folder;
 * this outer frame's `frame-src` also prevents scripts inside from navigating the frame elsewhere.
 */
export function lockedFrame(url: string): string {
  const folder = url.slice(0, url.indexOf('/', url.indexOf('/view/') + '/view/'.length) + 1);
  const safe = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src ${safe(folder)}">`
    + '<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>'
    + `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" tabindex="-1" src="${safe(url)}"></iframe>`;
}
