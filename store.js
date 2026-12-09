/**
 * Witácora — conexión con la planilla de Google y búsqueda de descripciones.
 *
 * Planilla "Witácora", pestaña "Cosas", una fila por cosa:
 *  A ID · B Categoría · C Título · D Autor / creador · E Género · F Estado · G Descripción · H Nota
 *  I Recomendado por · J Link · K Para quién · L Precio · M Puntaje · N Reseña · O Fecha hecho · P Creado
 *
 * El login es el mismo de WASTOS (mismo sitio y mismo cliente de Google): si entraste en una, sirve para la otra.
 */
(function () {
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const BASE = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const HOJA = 'Cosas';
  const COLS = ['id', 'cat', 'title', 'by', 'genre', 'status', 'desc', 'note', 'rec', 'link', 'forWho', 'price', 'rating', 'review', 'doneAt', 'created'];

  /* ================= LOGIN ================= */
  // Sin ventanas emergentes: se va a la página de Google y vuelve acá con el permiso en la dirección.
  // (En Google Cloud, el cliente tiene que tener esta página como "URI de redireccionamiento autorizado".)
  let token = null, tokenExp = 0;
  const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
  function guardarToken(t, segs) {
    token = t; tokenExp = Date.now() + (Number(segs) || 3600) * 1000;
    try { localStorage.setItem('mf_token', JSON.stringify({ token: token, exp: tokenExp })); } catch (e) {}
  }
  let errorLogin = '';
  (function volviendoDeGoogle() {
    if (!location.hash || location.hash.length < 2) return;
    const p = new URLSearchParams(location.hash.slice(1));
    if (!p.get('access_token') && !p.get('error')) return;
    let esperado = null; try { esperado = sessionStorage.getItem('wt_state'); sessionStorage.removeItem('wt_state'); } catch (e) {}
    if (p.get('access_token') && (!esperado || p.get('state') === esperado)) guardarToken(p.get('access_token'), p.get('expires_in'));
    else if (p.get('error')) errorLogin = p.get('error') === 'access_denied' ? 'No diste permiso en Google.' : 'Google respondió: ' + p.get('error');
    history.replaceState(null, '', location.pathname + location.search);
  })();
  try {
    const t = JSON.parse(localStorage.getItem('mf_token') || 'null');
    if (!token && t && t.exp > Date.now() + 60000) { token = t.token; tokenExp = t.exp; }
  } catch (e) {}

  function login(forzar) {
    const state = Math.random().toString(36).slice(2);
    try { sessionStorage.setItem('wt_state', state); } catch (e) {}
    const q = new URLSearchParams({
      client_id: CONFIG.CLIENT_ID, redirect_uri: REDIRECT, response_type: 'token',
      scope: SCOPE, include_granted_scopes: 'true', state: state,
    });
    if (forzar) q.set('prompt', 'consent');
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString();
    return new Promise(function () {}); // la página se va a Google
  }
  function logueado() { return !!token && tokenExp > Date.now() + 30000; }
  function logout() {
    token = null; tokenExp = 0; try { localStorage.removeItem('mf_token'); } catch (e) {}
  }

  /* ================= HTTP ================= */
  class AuthError extends Error { constructor() { super('Tenés que volver a entrar con Google'); this.auth = true; } }
  async function req(method, url, body) {
    if (!logueado()) throw new AuthError();
    const r = await fetch(url, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) { token = null; throw new AuthError(); }
    if (!r.ok) {
      let msg = 'Error ' + r.status;
      try { const j = await r.json(); msg = (j.error && j.error.message) || msg; } catch (e) {}
      if (r.status === 403) msg = 'Tu cuenta no tiene permiso sobre la planilla (' + msg + ')';
      throw new Error(msg);
    }
    return r.status === 204 ? {} : r.json();
  }
  const sid = () => CONFIG.SPREADSHEET_ID;
  const enc = encodeURIComponent;

  /* ================= FILAS ================= */
  let sheetId = null;
  function aFila(it) {
    return COLS.map(k => k === 'rating' ? (Number(it.rating) || '') : String(it[k] == null ? '' : it[k]));
  }
  function deFila(r) {
    const it = {};
    COLS.forEach((k, i) => { it[k] = r[i] == null ? '' : r[i]; });
    it.rating = Number(it.rating) || 0;
    for (const k of COLS) if (k !== 'rating') it[k] = String(it[k]).trim();
    return it;
  }
  async function cargar() {
    const [meta, vals] = await Promise.all([
      sheetId == null ? req('GET', BASE + sid() + '?fields=sheets.properties') : null,
      req('GET', BASE + sid() + '/values/' + enc(HOJA + '!A2:P') + '?valueRenderOption=UNFORMATTED_VALUE'),
    ]);
    if (meta) {
      const s = (meta.sheets || []).find(s => s.properties.title === HOJA);
      if (!s) throw new Error('No encuentro la pestaña "' + HOJA + '" en la planilla');
      sheetId = s.properties.sheetId;
    }
    return (vals.values || []).filter(r => r && r[0]).map(deFila);
  }
  // Busca en qué fila está un ID (por si la planilla cambió desde otro lado)
  async function filaDe(id) {
    const j = await req('GET', BASE + sid() + '/values/' + enc(HOJA + '!A:A'));
    const i = (j.values || []).findIndex(r => r && r[0] === id);
    return i < 1 ? -1 : i + 1; // número de fila (1 = encabezado)
  }
  async function agregar(it) {
    await req('POST', BASE + sid() + '/values/' + enc(HOJA + '!A:P') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { values: [aFila(it)] });
  }
  async function guardar(it) {
    const f = await filaDe(it.id);
    if (f < 0) return agregar(it);
    await req('PUT', BASE + sid() + '/values/' + enc(HOJA + '!A' + f + ':P' + f) + '?valueInputOption=RAW', { values: [aFila(it)] });
  }
  async function borrar(id) {
    const f = await filaDe(id);
    if (f < 0) return;
    if (sheetId == null) await cargar();
    await req('POST', BASE + sid() + ':batchUpdate', { requests: [{ deleteDimension: { range: { sheetId: sheetId, dimension: 'ROWS', startIndex: f - 1, endIndex: f } } }] });
  }

  /* ================= DESCRIPCIONES ================= */
  function recortar(t, max) {
    t = String(t || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const frases = t.match(/[^.!?]+[.!?]+(\s|$)/g) || [t];
    let out = '';
    for (const f of frases) { if ((out + f).length > (max || 320) && out) break; out += f; }
    out = out.trim();
    return out.length > (max || 320) + 80 ? out.slice(0, max || 320).replace(/\s\S*$/, '') + '…' : out;
  }
  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function deLibros(titulo, autor) {
    const q = 'intitle:' + titulo + (autor ? ' inauthor:' + autor.split(/ y |,/)[0] : '');
    for (const extra of ['&langRestrict=es', '']) {
      try {
        const j = await getJSON('https://www.googleapis.com/books/v1/volumes?q=' + enc(q) + '&maxResults=8&printType=books' + extra);
        const v = (j.items || []).map(x => x.volumeInfo || {}).find(v => v.description && v.description.length > 60);
        if (v) return { desc: recortar(v.description), by: (v.authors || []).join(' y '), fuente: 'Google Libros' };
      } catch (e) {}
    }
    return null;
  }
  async function deWikipedia(titulo, extra) {
    try {
      const j = await getJSON('https://es.wikipedia.org/w/rest.php/v1/search/page?limit=5&q=' + enc((titulo + ' ' + (extra || '')).trim()));
      const pages = j.pages || [];
      const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const p = pages.find(p => norm(p.title).includes(norm(titulo).slice(0, 12))) || pages[0];
      if (!p) return null;
      const s = await getJSON('https://es.wikipedia.org/api/rest_v1/page/summary/' + enc(p.key));
      if (s.type === 'disambiguation' || !s.extract) return null;
      return { desc: recortar(s.extract), fuente: 'Wikipedia' };
    } catch (e) { return null; }
  }
  const PISTA = { pelis: 'película', series: 'serie de televisión', musica: 'álbum', libros: 'libro' };
  // Devuelve {desc, fuente, by?} o null
  async function descripcion(it) {
    if (!it.title) return null;
    if (it.cat === 'libros') {
      return (await deLibros(it.title, it.by)) || (await deWikipedia(it.title, (it.by || '') + ' libro'));
    }
    return deWikipedia(it.title, [it.by, PISTA[it.cat]].filter(Boolean).join(' '));
  }

  window.Store = { errorLogin: () => errorLogin, login, logout, logueado, cargar, agregar, guardar, borrar, descripcion };
})();
