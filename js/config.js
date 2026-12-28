// Where the page finds its robot model and recorded runs, and its live server if it has one.
//   the public page (no meta tag): recorded runs only, no server is ever contacted, and the content security policy in
//   index.html allows requests to its own address only;
//   <meta name="g1nav-local">: served by the live server itself, the same origin;
//   <meta name="g1nav-server" content="URL">: a public live server, recorded runs as the fallback.

const meta = (name) => { const m = document.querySelector(`meta[name="${name}"]`); return m ? m.content : null; };
const local = meta('g1nav-local') !== null, server = local ? '' : meta('g1nav-server');

export const CONFIG = {
  local,
  recordedOnly: server === null,
  server,
  model: local ? '/api/model' : 'assets/robot',
  data: local ? '/data' : 'data',
};
