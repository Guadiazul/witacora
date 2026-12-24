/**
 * Witácora — conexión con la planilla de Google y búsqueda de descripciones.
 *
 * Planilla "Witácora", pestaña "Cosas", una fila por cosa:
 *  A ID · B Categoría · C Título · D Autor / creador · E Género · F Estado · G Descripción · H Nota
 *  I Recomendado por · J Link · K Para quién · L Precio · M Puntaje · N Reseña · O Fecha hecho · P Creado · Q Tapa (link)
 *
 * El login es el mismo de Wastos (mismo sitio y mismo cliente de Google): si entraste en una, sirve para la otra.
 */
(function () {
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const BASE = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const HOJA = 'Cosas';
  const COLS = ['id', 'cat', 'title', 'by', 'genre', 'status', 'desc', 'note', 'rec', 'link', 'forWho', 'price', 'rating', 'review', 'doneAt', 'created', 'img'];

  /* ================= LOGIN ================= */
  let token = null, tokenExp = 0, tokenClient = null, esperando = null;
  function leerToken() {
    try {
      const t = JSON.parse(localStorage.getItem('mf_token') || 'null');
      if (t && t.exp > Date.now() + 60000) { token = t.token; tokenExp = t.exp; return true; }
    } catch (e) {}
    return false;
  }
  function guardarToken(t, segs) {
    token = t; tokenExp = Date.now() + (Number(segs) || 3600) * 1000;
    try { localStorage.setItem('mf_token', JSON.stringify({ token: token, exp: tokenExp })); } catch (e) {}
  }
  // Vuelta del login sin ventana: el token llega en la dirección (#access_token=…).
  // Requiere https://guadiazul.github.io/witacora/ en "URI de redireccionamiento autorizados" del cliente OAuth.
  let errorRedir = '';
  (function () {
    const h = location.hash.slice(1);
    if (!h) return;
    const p = new URLSearchParams(h);
    if (p.get('state') !== 'witacora') return;
    if (p.get('access_token')) guardarToken(p.get('access_token'), p.get('expires_in'));
    else if (p.get('error')) errorRedir = p.get('error') === 'access_denied' ? 'No diste permiso a Google' : 'No se pudo iniciar sesión';
    history.replaceState(null, '', location.pathname + location.search);
  })();
  leerToken();
  function redireccion() {
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: CONFIG.CLIENT_ID, redirect_uri: location.origin + location.pathname, response_type: 'token',
      scope: SCOPE, include_granted_scopes: 'true', state: 'witacora', prompt: 'select_account',
    });
  }

  function initAuth() {
    if (tokenClient || !window.google || !google.accounts) return !!tokenClient;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.CLIENT_ID,
      scope: SCOPE,
      callback: function (r) {
        const p = esperando; esperando = null;
        if (r.error) { if (p) p.rej(new Error(r.error)); return; }
        guardarToken(r.access_token, r.expires_in);
        if (p) p.res(token);
      },
      error_callback: function (err) {
        const p = esperando; esperando = null;
        const t = err && err.type;
        if (t === 'popup_failed_to_open') { redireccion(); return; }   // sin ventana: entra por redirección
        if (p) p.rej(new Error(t === 'popup_closed' ? 'Cerraste la ventana de Google' : 'No se pudo iniciar sesión'));
      },
    });
    return true;
  }
  // Se llama desde un toque (abre la ventana de Google; si no se puede, entra sin ventana)
  function login(forzar) {
    if (!initAuth()) { redireccion(); return new Promise(function () {}); }
    return new Promise(function (res, rej) {
      esperando = { res: res, rej: rej };
      tokenClient.requestAccessToken({ prompt: forzar ? 'consent' : '' });
    });
  }
  function logueado() { if (!token || tokenExp <= Date.now() + 30000) leerToken(); return !!token && tokenExp > Date.now() + 30000; }
  function logout() {
    try { if (token && google.accounts) google.accounts.oauth2.revoke(token, function () {}); } catch (e) {}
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
      req('GET', BASE + sid() + '/values/' + enc(HOJA + '!A2:Q') + '?valueRenderOption=UNFORMATTED_VALUE'),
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
    await req('POST', BASE + sid() + '/values/' + enc(HOJA + '!A:Q') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { values: [aFila(it)] });
  }
  async function guardar(it) {
    const f = await filaDe(it.id);
    if (f < 0) return agregar(it);
    await req('PUT', BASE + sid() + '/values/' + enc(HOJA + '!A' + f + ':Q' + f) + '?valueInputOption=RAW', { values: [aFila(it)] });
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
  function limpiarImg(u) {
    return String(u || '').replace(/^http:/, 'https:').replace(/&edge=curl/g, '');
  }
  // Imagen de Wikipedia solo si es vertical o cuadrada (póster, tapa de disco). Las anchas suelen ser logos.
  function imgDe(s) {
    const o = s.originalimage, t = s.thumbnail;
    const im = o && o.width < 1600 ? o : (t || o);
    if (!im || !im.source) return '';
    if (im.width && im.height && im.height < im.width * 0.85) return '';
    return im.source;
  }
  async function deLibros(titulo, autor) {
    const q = 'intitle:' + titulo + (autor ? ' inauthor:' + autor.split(/ y |,/)[0] : '');
    for (const extra of ['&langRestrict=es', '']) {
      try {
        const j = await getJSON('https://www.googleapis.com/books/v1/volumes?q=' + enc(q) + '&maxResults=8&printType=books' + extra);
        const vs = (j.items || []).map(x => x.volumeInfo || {});
        const v = vs.find(v => v.description && v.description.length > 60);
        const im = vs.find(v => v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail));
        const img = im ? limpiarImg(im.imageLinks.thumbnail || im.imageLinks.smallThumbnail) : '';
        if (v || img) return { desc: v ? recortar(v.description) : '', by: ((v || im).authors || []).join(' y '), img: img, fuente: 'Google Libros' };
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
      const img = imgDe(s);
      return { desc: recortar(s.extract), img: /^https:/.test(img) ? img : '', fuente: 'Wikipedia' };
    } catch (e) { return null; }
  }
  const PISTA = { pelis: 'película', series: 'serie de televisión', musica: 'álbum', libros: 'libro' };
  // Devuelve {desc, img, fuente, by?} o null. Para libros, la tapa sale solo de Google Libros
  // (en Wikipedia la foto de un libro suele ser la del autor).
  async function descripcion(it) {
    if (!it.title) return null;
    if (it.cat === 'libros') {
      const g = await deLibros(it.title, it.by);
      if (g && g.desc) return g;
      const w = await deWikipedia(it.title, (it.by || '') + ' libro');
      if (w) return Object.assign(w, { img: g ? g.img : '' });
      return g;
    }
    return deWikipedia(it.title, [it.by, PISTA[it.cat]].filter(Boolean).join(' '));
  }
  /* ================= BÚSQUEDA DESDE UNA CAPTURA ================= */
  function catDeWiki(t) {
    t = String(t || '').toLowerCase();
    if (/serie de televisi|serie web|miniserie|telenovela|serie (de )?(animada|dramática|de comedia)|\bserie\b/.test(t)) return 'series';
    if (/pel[ií]cula|film|largometraje|documental/.test(t)) return 'pelis';
    if (/[áa]lbum|disco|canci[óo]n|sencillo|banda|grupo musical|cantante|rapero|m[úu]sico|cantautor|dj\b/.test(t)) return 'musica';
    if (/novela|libro|ensayo|cuento|poemario|historieta|c[óo]mic|manga/.test(t)) return 'libros';
    return '';
  }
  // Devuelve una lista de opciones [{cat, title, by, desc, img, cats, fuente}]
  async function candidatos(texto) {
    texto = String(texto || '').trim();
    if (!texto) return [];
    const libros = getJSON('https://www.googleapis.com/books/v1/volumes?q=' + enc(texto) + '&maxResults=6&printType=books')
      .then(j => (j.items || []).map(x => x.volumeInfo || {}).filter(v => v.title).map(v => ({
        cat: 'libros', title: v.title, by: (v.authors || []).join(' y '), desc: recortar(v.description || ''),
        img: v.imageLinks ? limpiarImg(v.imageLinks.thumbnail || v.imageLinks.smallThumbnail) : '',
        cats: (v.categories || []).join(' '), fuente: 'Google Libros', anio: String(v.publishedDate || '').slice(0, 4),
      }))).catch(() => []);
    const wiki = getJSON('https://es.wikipedia.org/w/rest.php/v1/search/page?limit=4&q=' + enc(texto))
      .then(j => Promise.all((j.pages || []).slice(0, 4).map(p =>
        getJSON('https://es.wikipedia.org/api/rest_v1/page/summary/' + enc(p.key)).then(s => {
          if (s.type === 'disambiguation' || !s.extract) return null;
          const img = imgDe(s);
          const cat = catDeWiki((s.description || '') + ' ' + s.extract.slice(0, 200));
          return { cat: cat, title: s.title.replace(/ \((película|serie|álbum|novela|libro|banda)[^)]*\)$/i, ''), by: '', desc: recortar(s.extract),
            img: cat === 'libros' ? '' : (/^https:/.test(img) ? img : ''), cats: s.description || '', fuente: 'Wikipedia' };
        }).catch(() => null)))).then(a => a.filter(Boolean)).catch(() => []);
    const [a, b] = await Promise.all([libros, wiki]);
    // intercalar: lo más probable de cada fuente primero
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) { if (b[i] && b[i].cat && b[i].cat !== 'libros') out.push(b[i]); if (a[i]) out.push(a[i]); if (b[i] && (!b[i].cat || b[i].cat === 'libros')) out.push(b[i]); }
    return out.slice(0, 8);
  }

  async function tapa(it) {
    const r = await descripcion(it);
    return r && r.img ? r : null;
  }

  /* ================= RECONOCER UNA IMAGEN CON GEMINI (opcional, con la clave de ella) ================= */
  function aB64(blob) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
  }
  async function reconocer(blob, key, prompt) {
    const b64 = await aB64(blob);
    for (const m of ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash']) {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + m + ':generateContent?key=' + enc(key), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: blob.type || 'image/jpeg', data: b64 } }, { text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } }),
      });
      if (r.status === 404) continue;
      if (!r.ok) {
        let det = ''; try { const j = await r.json(); det = (j.error && j.error.message) || ''; } catch (e) {}
        const e = new Error(r.status === 429 ? 'Gemini llegó al límite gratis por ahora; probá en un rato'
          : (r.status === 400 || r.status === 403) && /key|API_KEY|permission/i.test(det) ? 'La clave de Gemini no funciona' : 'Gemini respondió ' + r.status);
        e.detail = det; throw e;
      }
      const j = await r.json();
      const t = (((j.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || '').join('');
      const mm = t.match(/\{[\s\S]*\}/);
      return mm ? JSON.parse(mm[0]) : null;
    }
    throw new Error('No encontré un modelo de Gemini disponible');
  }

  window.Store = { login, redireccion, errorRedir: () => errorRedir, logout, logueado, cargar, agregar, guardar, borrar, descripcion, tapa, candidatos, reconocer };
})();
