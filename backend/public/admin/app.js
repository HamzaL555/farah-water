/* eslint-disable */
/**
 * Farah Su Şirkəti — web idarə paneli.
 *
 * No build step and no dependencies: this is plain ES2020 the browser runs
 * directly, deployed as static files. It talks to the same REST API the phone
 * app uses, so every number on screen comes from the same server-side,
 * authoritative calculations - nothing is recomputed in the browser.
 */
(function () {
  'use strict';

  // ------------------------------------------------------------ config --
  // Same-origin by default: the panel is always served by the API host, so a
  // preview deployment must call its own API, never production. An explicit
  // FARAH_API_URL stays available for local experiments.
  var API =
    (window.FARAH_API_URL || (location.origin + '/api/v1')).replace(/\/$/, '');

  /** True when the signed-in account is the owner. Several screens gate on it. */
  var isAdmin = function () {
    return Boolean(state.user && state.user.role === 'ADMIN');
  };

  var LS_TOKEN = 'farah.accessToken';
  var LS_REFRESH = 'farah.refreshToken';
  var LS_USER = 'farah.user';

  var state = {
    token: null,
    refresh: null,
    user: null,
    route: 'dashboard',
  };

  // --------------------------------------------------------- utilities --
  // Both helpers fall back to `document`, so elements injected into #view are
  // reachable with the same selector used for the static markup.
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Money is rendered from the server's decimal string; never parsed to float. */
  function money(v) {
    if (v === null || v === undefined || v === '') return '0,00';
    var s = String(v);
    if (s.indexOf('.') === -1) s += '.00';
    var parts = s.split('.');
    var whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    var frac = (parts[1] + '00').slice(0, 2);
    return whole + ',' + frac;
  }

  function withMoney(v) {
    return money(v) + ' AZN';
  }

  /**
   * Baku local time (UTC+4), which has no daylight saving.
   *
   * The offset is applied to the instant and the UTC parts are then read. The
   * server does the same thing for its own exports, and both have to agree: a
   * delivery recorded at 14:00 in Baku reads as 14:00 here whatever the viewer's
   * machine clock says, and 10:00 if the offset is forgotten.
   */
  var BAKU_OFFSET_MS = 4 * 3600 * 1000;

  function baku(v) {
    var d = new Date(v);
    if (isNaN(d.getTime())) return null;
    return new Date(d.getTime() + BAKU_OFFSET_MS);
  }

  /** Dates render as DD.MM.YYYY in Baku local time (UTC+4). */
  function date(v) {
    if (!v) return '—';
    var d = baku(v);
    if (!d) return '—';
    return String(d.getUTCDate()).padStart(2, '0') + '.' +
           String(d.getUTCMonth() + 1).padStart(2, '0') + '.' +
           d.getUTCFullYear();
  }

  function dateTime(v) {
    if (!v) return '—';
    var d = baku(v);
    if (!d) return '—';
    return date(v) + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' +
           String(d.getUTCMinutes()).padStart(2, '0');
  }

  /**
   * DD.MM.YYYY HH:MM:SS in Baku time.
   *
   * Warehouse history and admin notifications promise the exact second an
   * operation happened, so this variant is used wherever an audit trail is on
   * screen. It is still rendered from the server timestamp, never the device.
   */
  function dateTimeFull(v) {
    if (!v) return '—';
    var d = baku(v);
    if (!d) return '—';
    return date(v) + ' ' +
      String(d.getUTCHours()).padStart(2, '0') + ':' +
      String(d.getUTCMinutes()).padStart(2, '0') + ':' +
      String(d.getUTCSeconds()).padStart(2, '0');
  }

  var DAY_NAMES = ['Bazar', 'Bazar ertəsi', 'Çərşənbə axşamı', 'Çərşənbə', 'Cümə axşamı', 'Cümə', 'Şənbə'];

  /**
   * YYYY-MM-DD for the Baku day `days` away from today (0 = today, -1 = yesterday).
   *
   * Every Baku day is exactly 24 hours long because the offset has no daylight
   * saving, so stepping 86400000 ms moves exactly one calendar day.
   */
  function dayOffsetIso(days) {
    return new Date(Date.now() + BAKU_OFFSET_MS + days * 86400000).toISOString().slice(0, 10);
  }

  /** "Bu gün" / "Dünən" / the weekday, whichever reads best for that day. */
  function dayRelativeName(iso) {
    if (iso === dayOffsetIso(0)) return 'Bu gün';
    if (iso === dayOffsetIso(-1)) return 'Dünən';
    return DAY_NAMES[new Date(iso + 'T00:00:00Z').getUTCDay()] || iso;
  }

  /**
   * Accepts DD.MM.YYYY and returns YYYY-MM-DD, or '' if it is not a real date.
   *
   * The native date input was showing 10/14/2026 because the browser was set
   * to en-US: it renders month first, which is the opposite of how every other
   * date in this system reads, and "14 October" typed as "10/14" is a month
   * that does not exist. The format is ours to fix; the browser's is not.
   */
  function parseAzerbaijaniDate(text) {
    var raw = String(text || '').trim();
    if (!raw) return '';
    var m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(raw);
    var day, mon, year;
    if (m) {
      day = +m[1]; mon = +m[2]; year = +m[3];
    } else {
      var m2 = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/.exec(raw);
      if (!m2) return '';
      year = +m2[1]; mon = +m2[2]; day = +m2[3];
    }
    if (mon < 1 || mon > 12 || day < 1 || year < 2000 || year > 2100) return '';
    if (day > new Date(Date.UTC(year, mon, 0)).getUTCDate()) return '';
    return year + '-' + String(mon).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }

  function moneyInput(v) {
    if (v === null || v === undefined || v === '') return '0';
    return String(v);
  }

  function toast(msg, kind) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast ' + (kind === 'err' ? 'err' : 'ok');
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.hidden = true; }, 4200);
  }

  function idem(prefix) {
    return prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12);
  }

  var STATUS = {
    PAID: { label: 'Ödənilib', cls: 'badge-paid' },
    PARTIAL: { label: 'Qismən', cls: 'badge-partial' },
    UNPAID: { label: 'Borc', cls: 'badge-unpaid' },
    CANCELLED: { label: 'Ləğv edilib', cls: 'badge-muted' },
  };

  var METHOD = { CASH: 'Nağd', CARD: 'Kart', TRANSFER: 'Köçürmə', DEPOSIT: 'Depozit', OTHER: 'Digər' };
  var WATER = { FILTERED: 'Filtr', SPRING: 'Bulaq' };
  var WATER_FULL = { FILTERED: 'Filtr suyu', SPRING: 'Bulaq suyu' };

  var TX_LABEL = {
    INBOUND: 'Anbara qəbul',
    ISSUE_TO_WORKER: 'İşçiyə verildi',
    OUT_DELIVERY: 'Çatdırılmada istifadə',
    RETURN_TO_STOCK: 'Anbara qaytarıldı',
    DAMAGE: 'Zədələnmiş',
    LOSS: 'İtmiş',
    CORRECTION: 'Düzəliş',
  };

  var TX_ACTIONS = ['INBOUND', 'ISSUE_TO_WORKER', 'OUT_DELIVERY', 'RETURN_TO_STOCK', 'DAMAGE', 'LOSS'];

  var WORKER_TYPE = {
    WAREHOUSE_KEEPER: { label: 'Anbardar', cls: 'badge-info' },
    REGULAR: { label: 'Adi işçi', cls: 'badge-muted' },
  };

  var DEPOSIT_TYPE = {
    DEPOSIT_IN: { label: 'Depozit qəbul edildi', cls: 'badge-paid', sign: '+' },
    DEPOSIT_OUT: { label: 'Depozit qaytarıldı', cls: 'badge-unpaid', sign: '−' },
    DEPOSIT_USE: { label: 'Sifarişə istifadə edildi', cls: 'badge-info', sign: '−' },
    ADJUSTMENT: { label: 'Düzəliş', cls: 'badge-warn', sign: '' },
  };

  var EXPENSE_CATEGORY = {
    FUEL: 'Yanacaq',
    SALARY: 'Əmək haqqı',
    MAINTENANCE: 'Təmir',
    RENT: 'İcarə',
    UTILITIES: 'Kommunal',
    SUPPLIES: 'Ləvazimat',
    TRANSPORT: 'Nəqliyyat',
    OTHER: 'Digər',
  };

  var PRICE_STATUS = {
    PENDING: { label: 'Gözləyir', cls: 'badge-warn' },
    APPROVED: { label: 'Təsdiqləndi', cls: 'badge-paid' },
    REJECTED: { label: 'Rədd edildi', cls: 'badge-unpaid' },
  };

  var NOTIF_KIND = {
    STOCK: { label: 'Anbar', cls: 'badge-info' },
    DEPOSIT: { label: 'Depozit', cls: 'badge-paid' },
    PRICE: { label: 'Qiymət', cls: 'badge-warn' },
    EXPENSE: { label: 'Xərc', cls: 'badge-unpaid' },
    BALANCE: { label: 'Balans', cls: 'badge-partial' },
    DELIVERY: { label: 'Çatdırılma', cls: 'badge-filtered' },
    ORDER: { label: 'Sifariş', cls: 'badge-warn' },
  };

  /**
   * The order lifecycle, shown next to every row.
   *
   * DELIVERED is not the same as "stock confirmed": an order becomes a delivery
   * the moment the worker taps "Çatdırdım", but the bottles may not have been
   * issued yet, so the confirmation is shown as its own badge column.
   */
  var ORDER_STATUS = {
    PENDING: { label: 'Gözləyir', cls: 'badge-warn' },
    DELIVERED: { label: 'Çatdırıldı', cls: 'badge-paid' },
    CANCELLED: { label: 'Ləğv edildi', cls: 'badge-muted' },
  };

  // ----------------------------------------------------------- network --
  function saveSession(data) {
    state.token = data.tokens.accessToken;
    state.refresh = data.tokens.refreshToken;
    state.user = data.user;
    localStorage.setItem(LS_TOKEN, state.token);
    localStorage.setItem(LS_REFRESH, state.refresh);
    localStorage.setItem(LS_USER, JSON.stringify(state.user));
  }

  function clearSession() {
    state.token = state.refresh = state.user = null;
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_REFRESH);
    localStorage.removeItem(LS_USER);
  }

  function loadSession() {
    var t = localStorage.getItem(LS_TOKEN);
    var r = localStorage.getItem(LS_REFRESH);
    var u = localStorage.getItem(LS_USER);
    if (!t || !r) return false;
    state.token = t;
    state.refresh = r;
    try { state.user = u ? JSON.parse(u) : null; } catch (e) { state.user = null; }
    return true;
  }

  /** One refresh attempt, then a hard sign-out. Never loops. */
  var refreshing = false;
  async function raw(method, path, body, token) {
    var res = await fetch(API + path, {
      method: method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    var text = await res.text();
    var json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    return { status: res.status, json: json, text: text, ok: res.ok };
  }

  async function api(method, path, body, isRetry) {
    var r = await raw(method, path, body, state.token);

    if (r.status === 401 && !isRetry && state.refresh) {
      if (!refreshing) {
        refreshing = true;
        try {
          var rr = await raw('POST', '/auth/refresh', { refreshToken: state.refresh });
          if (rr.ok && rr.json && rr.json.data) {
            saveSession(rr.json.data);
            refreshing = false;
            return api(method, path, body, true);
          }
        } catch (e) { /* fall through to sign-out */ }
        refreshing = false;
      }
      clearSession();
      showLogin();
      throw new Error('Sessiya bitdi. Yenidən daxil olun.');
    }

    if (!r.ok) {
      var msg = 'Xəta baş verdi.';
      if (r.json && r.json.error) {
        if (r.json.error.details && typeof r.json.error.details === 'object') {
          var dvals = Object.keys(r.json.error.details).map(function (k) { return r.json.error.details[k]; }).filter(Boolean);
          if (dvals.length) msg = dvals[0];
          else msg = r.json.error.message || msg;
        } else {
          msg = r.json.error.message || msg;
        }
      } else if (r.text) {
        msg = r.text.slice(0, 200);
      }
      var err = new Error(msg);
      err.status = r.status;
      throw err;
    }

    // Recorded so the auto-refresh can tell "same data" from "new data"
    // without diffing the DOM.
    if (capture.length < 12) {
      try {
        capture.push(JSON.stringify(r.json && r.json.data !== undefined ? r.json.data : r.json));
      } catch (e) {
        capture.push('');
      }
    }

    return r.json ? r.json.data : null;
  }

  // -------------------------------------------------------------- auth --
  function showLogin() {
    $('#shell').hidden = true;
    $('#login').hidden = false;
    setDrawer(false);
    $('#login-password').value = '';
  }

  function showShell() {
    $('#login').hidden = true;
    $('#shell').hidden = false;
    setDrawer(false);
    var who = $('#who');
    var roleLabel = state.user.role === 'ADMIN'
      ? 'administrator'
      : (state.user.workerType === 'WAREHOUSE_KEEPER' ? 'anbardar' : 'adi işçi');
    who.innerHTML = '<strong>' + esc(state.user.fullName || '') + '</strong><br>' +
                    esc(state.user.username || '') + ' · ' + esc(roleLabel);
    // Must run on every successful auth, not just at boot: before login
    // state.user is null, so a build there would hide every admin-only page.
    buildNav();
  }

  $('#toggle-eye').addEventListener('click', function () {
    var p = $('#login-password');
    p.type = p.type === 'password' ? 'text' : 'password';
    this.textContent = p.type === 'password' ? '👁' : '🙈';
  });

  $('#login-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var err = $('#login-error');
    var btn = $('#login-submit');
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Gözlənilir…';
    try {
      var data = await raw('POST', '/auth/login', {
        identifier: $('#login-identifier').value.trim(),
        password: $('#login-password').value,
      });
      if (!data.ok) throw new Error((data.json.error && data.json.error.message) || 'Giriş alınmadı.');
      saveSession(data.json.data);
      showShell();
      navigate(state.route || 'dashboard');
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Daxil ol';
    }
  });

  $('#logout').addEventListener('click', async function () {
    try { await api('POST', '/auth/logout'); } catch (e) { /* local sign-out regardless */ }
    clearSession();
    showLogin();
  });

  /**
   * Opens/closes the mobile drawer and keeps the scrim in step, so the drawer
   * can always be dismissed by tapping outside it.
   */
  function setDrawer(open) {
    $('.sidebar').classList.toggle('open', open);
    var scrim = $('#scrim');
    var isMobile = window.matchMedia('(max-width: 860px)').matches;
    scrim.hidden = !(open && isMobile);
  }

  $('#menu-toggle').addEventListener('click', function () {
    setDrawer(!$('.sidebar').classList.contains('open'));
  });

  $('#scrim').addEventListener('click', function () { setDrawer(false); });

  // -------------------------------------------------------------- nav ----
  /**
   * Every page the web panel can show.
   *
   * `admin: true` marks admin-only pages. Workers get their own set rather than
   * a filtered subset, so a worker sees the tools that actually apply to them:
   * record a delivery, record stock, see their own numbers, download their own
   * reports.
   */
  var PAGES = [
    { id: 'dashboard', icon: '📊', label: 'Dashboard', roles: ['ADMIN'] },
    { id: 'workers',   icon: '👷', label: 'İşçilər',   roles: ['ADMIN'] },
    {
      id: 'stock', icon: '🏭', label: 'Anbar', roles: ['ADMIN', 'WORKER'],
      // Keeper or admin only: a regular worker can never open the anbar.
      show: canManageWarehouse,
    },
    { id: 'notifications', icon: '🔔', label: 'Bildirişlər', roles: ['ADMIN'] },
    { id: 'mystock',   icon: '🧴', label: 'Bidonlarım', roles: ['WORKER'] },
    { id: 'customers', icon: '👥', label: 'Müştərilər', roles: ['ADMIN', 'WORKER'] },
    { id: 'companies', icon: '🏢', label: 'Şirkətlər', roles: ['ADMIN'] },
    { id: 'deposits',  icon: '💧', label: 'Depozitlər', roles: ['ADMIN', 'WORKER'] },
    { id: 'deliveries',icon: '🚚', label: 'Çatdırılmalar', roles: ['ADMIN', 'WORKER'] },
    { id: 'orders',    icon: '📋', label: 'Sifarişlər', roles: ['ADMIN', 'WORKER'] },
    { id: 'debts',     icon: '⚠️', label: 'Borclar',   roles: ['ADMIN', 'WORKER'] },
    { id: 'prices',    icon: '💵', label: 'Qiymətlər', roles: ['ADMIN', 'WORKER'] },
    { id: 'expenses',  icon: '🧾', label: 'Xərclər',   roles: ['ADMIN'] },
    { id: 'revenue',   icon: '💰', label: 'Gəlirlər',  roles: ['ADMIN'] },
    { id: 'reports',   icon: '📈', label: 'Hesabat',   roles: ['ADMIN', 'WORKER'] },
    { id: 'audit',     icon: '🛡️', label: 'Audit',     roles: ['ADMIN'] },
    { id: 'profile',   icon: '👤', label: 'Profil',    roles: ['ADMIN', 'WORKER'] },
  ];

  function role() {
    return state.user && state.user.role === 'ADMIN' ? 'ADMIN' : 'WORKER';
  }

  /** Unread badge on the notifications item; silent when offline. */
  function refreshNotifBadge() {
    if (!isAdmin()) return;
    api('GET', '/notifications/unread-count')
      .then(function (d) {
        var el = $('#notif-badge');
        if (!el) return;
        var n = d && d.count ? Number(d.count) : 0;
        el.textContent = n > 99 ? '99+' : String(n);
        el.hidden = n === 0;
      })
      .catch(function () { /* a badge is never worth a failed request banner */ });
  }

  function buildNav() {
    $('#nav').innerHTML = PAGES.filter(function (p) { return canOpen(p.id); }).map(function (p) {
      var label = p.icon + ' ' + esc(p.label);
      if (p.id === 'notifications') {
        label += ' <span class="nav-badge" id="notif-badge" hidden></span>';
      }
      return '<a href="#" data-page="' + p.id + '">' + label + '</a>';
    }).join('');
    $$('#nav a').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        setDrawer(false);
        navigate(a.dataset.page);
      });
    });
    refreshNotifBadge();
  }

  /** Guards direct navigation to a page the current role must not open. */
  function canOpen(page) {
    var def = PAGES.filter(function (p) { return p.id === page; })[0];
    if (!def) return false;
    if (def.show) return def.show();
    return def.roles.indexOf(role()) >= 0;
  }

  function navigate(page) {
    if (!canOpen(page)) {
      page = isAdmin() ? 'dashboard' : (canManageWarehouse() ? 'stock' : 'mystock');
    }
    state.route = page;
    if (location.hash.slice(1) !== page) location.hash = page;
    $$('#nav a').forEach(function (a) {
      a.classList.toggle('active', a.dataset.page === page);
    });
    var def = PAGES.filter(function (p) { return p.id === page; })[0] || PAGES[0];
    $('#page-title').textContent = def.label;
    // Same DD.MM.YYYY HH:MM format as everywhere else, not a locale string.
    $('#topbar-meta').textContent = 'Farah Su Şirkəti · ' + dateTime(new Date().toISOString());
    var view = $('#view');
    view.innerHTML = '<div class="loader">Yüklənir…</div>';
    // A manual navigation must paint even if the data is unchanged, so the
    // stored signature is cleared here.
    lastSignature[page] = null;
    capture = [];
    render(page, view)
      .then(function () {
        lastSignature[page] = signatureOf(page);
        refreshNotifBadge();
      })
      .catch(function (e) {
        view.innerHTML = '<div class="alert alert-error">' + esc(e.message) + '</div>';
      });
    scheduleRefresh();
  }

  window.addEventListener('hashchange', function () {
    var p = location.hash.slice(1);
    if (p && p !== state.route) navigate(p);
  });

  // ------------------------------------------------------------ modal ----
  function openModal(title, bodyHtml, footButtons) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = bodyHtml;
    $('#modal-error').hidden = true;
    $('#modal-error').textContent = '';
    var foot = $('#modal-foot');
    foot.innerHTML = '';
    (footButtons || [{ label: 'Bağla', kind: 'outline' }]).forEach(function (b) {
      var btn = document.createElement('button');
      btn.className = 'btn btn-' + (b.kind || 'outline');
      btn.textContent = b.label;
      btn.addEventListener('click', function () {
        if (b.onClick) {
          btn.disabled = true;
          $('#modal-error').hidden = true;
          // The handler is called INSIDE the chain, not as its argument.
          // `Promise.resolve(b.onClick(btn))` evaluates the call first, so a
          // synchronous `throw` from a validation check would escape before
          // .catch was ever attached - the error would vanish and the button
          // would stay disabled for good, looking like a frozen app.
          Promise.resolve()
            .then(function () { return b.onClick(btn); })
            .catch(function (e) {
              var box = $('#modal-error');
              box.textContent = e && e.message ? e.message : 'Xəta baş verdi.';
              box.hidden = false;
            })
            .then(function () {
              btn.disabled = false;
            });
        } else {
          closeModal();
        }
      });
      foot.appendChild(btn);
    });
    $('#modal').hidden = false;
  }

  function closeModal() { $('#modal').hidden = true; }
  $('#modal-close').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', function (ev) {
    if (ev.target === this) closeModal();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !$('#modal').hidden) closeModal();
  });

  // ---------------------------------------------------------- helpers ----
  function card(label, value, cls, sub) {
    return '<div class="card ' + (cls || '') + '">' +
      '<div class="card-label">' + esc(label) + '</div>' +
      '<div class="card-value">' + esc(value) + '</div>' +
      (sub ? '<div class="card-sub">' + esc(sub) + '</div>' : '') +
      '</div>';
  }

  /**
   * A large, colour-coded water type card. Bulaq and Filtr never share one
   * number: the whole point of the module is that they are separate stocks.
   */
  function waterCard(label, value, kind, unit) {
    return '<div class="water-card ' + (kind || '') + '">' +
      '<div class="water-card-label">' + esc(label) + '</div>' +
      '<div class="water-card-value">' + esc(String(value == null ? 0 : value)) + '</div>' +
      '<div class="water-card-unit">' + esc(unit || 'bidon') + '</div>' +
      '</div>';
  }

  /**
   * Dependency-free horizontal bar chart.
   *
   * The panel has to stay readable on a phone and must never pull a charting
   * library over a metered mobile connection, so every bar is a div whose width
   * is a percentage of the largest absolute value in the group. Negative
   * values are drawn in the danger colour instead of going off-screen.
   */
  function barChart(rows) {
    var max = 0;
    rows.forEach(function (r) {
      var v = Math.abs(Number(r.value) || 0);
      if (v > max) max = v;
    });
    if (max === 0) return '<div class="empty">Məlumat yoxdur.</div>';
    return '<div class="chart">' + rows.map(function (r) {
      var v = Number(r.value) || 0;
      var pct = Math.round((Math.abs(v) / max) * 100);
      var cls = v < 0 ? 'is-negative' : (r.cls || '');
      return '<div class="chart-row">' +
        '<span class="chart-label">' + esc(r.label) + '</span>' +
        '<span class="chart-track"><span class="chart-fill ' + cls + '" style="width:' + pct + '%"></span></span>' +
        '<span class="chart-val">' + esc(r.text !== undefined ? r.text : money(v)) + '</span>' +
        '</div>';
    }).join('') + '</div>';
  }

  function statusBadge(s) {
    var st = STATUS[s] || { label: s || '—', cls: 'badge-muted' };
    return '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>';
  }

  /**
   * The second, separate state of a delivery.
   *
   * A recorded delivery is not yet a completed one: the bottles stay in the
   * worker's hands until somebody presses "Təsdiqlə". Showing that state as a
   * badge everywhere keeps a pending row from being mistaken for a delivered
   * one in a list.
   */
  function confirmBadge(d) {
    if (d.status === 'CANCELLED') {
      return '<span class="badge badge-muted">ləğv edilib</span>';
    }
    return d.isConfirmed
      ? '<span class="badge badge-paid">Təsdiqləndi</span>'
      : '<span class="badge badge-warn">Gözləyir</span>';
  }

  /** Bulaq and Filtr are visually distinct everywhere, never one grey label. */
  function waterBadge(w) {
    var label = WATER_FULL[w] || w || '—';
    return '<span class="badge ' + (w === 'SPRING' ? 'badge-spring' : 'badge-filtered') + '">' +
      esc(label) + '</span>';
  }

  function signedBadge(n) {
    var v = Number(n) || 0;
    return '<span class="badge ' + (v >= 0 ? 'badge-paid' : 'badge-unpaid') + '">' +
      (v > 0 ? '+' : '') + v + '</span>';
  }

  function workerTypeBadge(t) {
    var w = WORKER_TYPE[t] || { label: 'Təyin edilməyib', cls: 'badge-muted' };
    return '<span class="badge ' + w.cls + '">' + esc(w.label) + '</span>';
  }

  /** True for an anbardar (warehouse keeper). */
  function isKeeper() {
    return Boolean(state.user && state.user.role === 'WORKER' &&
      state.user.workerType === 'WAREHOUSE_KEEPER');
  }

  /** Admin can see the anbar; only the keeper (and admin) can open its page. */
  function canManageWarehouse() {
    return isAdmin() || isKeeper();
  }

  /** Reads the currently selected value of a .seg control. */
  function segValue(selector) {
    var on = $(selector + ' .seg-btn.is-on');
    return on ? on.dataset.v : '';
  }

  /** Wires a .seg control so exactly one button is ever selected. */
  function bindSeg(selector) {
    var el = $(selector);
    if (!el) return;
    el.addEventListener('click', function (ev) {
      var btn = ev.target.closest('.seg-btn');
      if (!btn) return;
      $$(selector + ' .seg-btn').forEach(function (x) {
        x.classList.toggle('is-on', x === btn);
      });
    });
  }

  function waterSeg(id, selected) {
    return '<div class="seg" id="' + id + '">' +
      '<button type="button" class="seg-btn' + (selected === 'SPRING' ? '' : ' is-on') + '" data-v="FILTERED">💧 Filtr suyu</button>' +
      '<button type="button" class="seg-btn' + (selected === 'SPRING' ? ' is-on' : '') + '" data-v="SPRING">🏔️ Bulaq suyu</button>' +
      '</div>';
  }

  function table(headers, rows, emptyText) {
    if (!rows.length) return '<div class="empty">' + esc(emptyText || 'Məlumat yoxdur') + '</div>';
    var thead = '<thead><tr>' + headers.map(function (h) {
      return '<th' + (h.num ? ' class="num"' : '') + '>' + esc(h.label) + '</th>';
    }).join('') + '</tr></thead>';
    var tbody = '<tbody>' + rows.map(function (r) {
      return '<tr>' + r.map(function (c, i) {
        var h = headers[i] || {};
        return '<td' + (h.num ? ' class="num mono"' : (h.cls ? ' class="' + h.cls + '"' : '')) + '>' + c + '</td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody>';
    return '<div class="table-wrap"><table>' + thead + tbody + '</table></div>';
  }

  function panel(title, actions, bodyHtml, flush) {
    return '<div class="panel"><div class="panel-head"><h3>' + esc(title) + '</h3>' +
      '<div class="spacer"></div>' + (actions || '') + '</div>' +
      '<div class="panel-body' + (flush ? ' flush' : '') + '">' + bodyHtml + '</div></div>';
  }

  function moneyField(id, label, value, hint) {
    return '<label class="field"><span class="field-label">' + esc(label) + '</span>' +
      '<input id="' + id + '" type="text" inputmode="decimal" value="' + esc(moneyInput(value)) + '" />' +
      (hint ? '<span class="field-label" style="margin-top:4px">' + esc(hint) + '</span>' : '') +
      '</label>';
  }

  function textField(id, label, value, opts) {
    opts = opts || {};
    var v = esc(value === null || value === undefined ? '' : value);
    // A long street address needs a real textarea; rows="" on an <input> is
    // silently ignored by every browser.
    var control = opts.multiline
      ? '<textarea id="' + id + '" rows="3">' + v + '</textarea>'
      : '<input id="' + id + '" type="' + (opts.type || 'text') + '" value="' + v + '" />';
    return '<label class="field"><span class="field-label">' + esc(label) + '</span>' +
      control +
      '</label>';
  }

  /**
   * The delivery date, as one tap for today and DD.MM.YYYY for anything else.
   *
   * A delivery is recorded the day it happens, so today is the answer nearly
   * every time and it should not be typed. Three buttons cover the case that
   * actually turns up - a round that finished late, a phone that was out of
   * credit - and the text field underneath takes any other day in the same
   * format every other date in this system uses.
   */
  function dateField() {
    var recent = [0, -1, -2];
    var chips = recent.map(function (n) {
      var iso = dayOffsetIso(n);
      return '<button type="button" class="btn btn-outline btn-sm" data-day="' + iso + '">' +
        esc(dayRelativeName(iso)) + '</button>';
    }).join('');
    return '<div class="field">' +
      '<span class="field-label">Çatdırılma tarixi</span>' +
      '<div class="chip-row" id="n-day-chips">' + chips + '</div>' +
      '<div style="display:flex;gap:6px;align-items:center">' +
        '<input id="n-date" type="text" inputmode="numeric" placeholder="GG.AA.İLİ" ' +
        'maxlength="10" value="' + date(dayOffsetIso(0)) + '" style="flex:1" />' +
        '<button type="button" class="btn btn-outline" id="n-cal-btn" title="Təqvimdən seç" style="padding:7px 11px;font-size:15px;line-height:1">📅</button>' +
        '<input id="n-date-picker" type="date" max="' + dayOffsetIso(0) + '" value="' + dayOffsetIso(0) + '" style="position:absolute;width:0;height:0;opacity:0;pointer-events:none" />' +
      '</div>' +
      '<span class="field-label" id="n-date-note" style="margin-top:4px">' +
      'Bu gün: ' + esc(date(dayOffsetIso(0))) + '</span>' +
      '</div>';
  }

  // ==================================================== live refresh =====
  /**
   * The panel and the phone app share one database, so a delivery recorded on
   * the phone is already visible here. What this was NOT doing is refreshing an
   * open screen. This polls the active page and repaints only when the data
   * behind it actually changed.
   *
   * Guard rails, because a background refresh must never fight the user:
   *   - paused while the tab is hidden
   *   - skipped while a dialog is open or a field has focus
   *   - scroll position preserved across the repaint
   *   - a short "yeni məlumat" note rather than a silent jump
   */
  var AUTO_REFRESH_MS = 15000;

  /** Responses captured during a render, used to detect a change. */
  var capture = [];
  var lastSignature = {};

  function signatureOf(page) {
    return page + ':' + capture.map(function (c) { return c.length + ':' + c.slice(0, 24); }).join('|');
  }

  /** True when the user is mid-interaction and a refresh must wait. */
  function busy() {
    if (!$('#modal').hidden) return true;
    var el = document.activeElement;
    if (!el) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  /**
   * Re-renders the page only when its data changed.
   * The probe render writes into a detached fragment, so nothing flickers unless
   * the answer is "different".
   */
  async function quietlyRefresh(page) {
    var view = $('#view');
    if (!view) return;

    capture = [];
    try {
      await render(page, document.createDocumentFragment());
    } catch (e) {
      return; // a transient network error must not blank the page
    }

    var sig = signatureOf(page);
    if (sig === lastSignature[page]) return;
    lastSignature[page] = sig;

    var y = window.scrollY;
    capture = [];
    try {
      await render(page, view);
    } catch (e) {
      return;
    }
    window.scrollTo(0, y);
    flashLive('yeni məlumat');
    refreshNotifBadge();
  }

  var refreshTimer = null;
  function scheduleRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(function () {
      if (document.hidden || busy()) return;
      var page = state.route;
      if (!page || !canOpen(page)) return;
      quietlyRefresh(page);
    }, AUTO_REFRESH_MS);
  }

  var liveTimer = null;
  function flashLive(text) {
    var el = $('#live-tag');
    if (!el) return;
    el.textContent = '• ' + text;
    el.hidden = false;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(function () { el.hidden = true; }, 4000);
  }

  document.addEventListener('visibilitychange', function () {
    // Returning to the tab: whatever happened elsewhere while it was hidden is
    // now worth fetching immediately rather than on the next tick.
    if (!document.hidden && !busy() && state.route) {
      lastSignature[state.route] = null;
      quietlyRefresh(state.route);
    }
  });

  // ============================================================ pages ====

  async function render(page, view) {
    if (page === 'dashboard') return pageDashboard(view);
    if (page === 'workers') return pageWorkers(view);
    if (page === 'stock') return pageStock(view);
    if (page === 'notifications') return pageNotifications(view);
    if (page === 'mystock') return pageMyStock(view);
    if (page === 'customers') return pageCustomers(view);
    if (page === 'companies') return pageCompanies(view);
    if (page === 'deposits') return pageDeposits(view);
    if (page === 'deliveries') return pageDeliveries(view);
    if (page === 'orders') return pageOrders(view);
    if (page === 'debts') return pageDebts(view);
    if (page === 'prices') return pagePrices(view);
    if (page === 'expenses') return pageExpenses(view);
    if (page === 'revenue') return pageRevenue(view);
    if (page === 'reports') return pageReports(view);
    if (page === 'audit') return pageAudit(view);
    if (page === 'profile') return pageProfile(view);
    view.innerHTML = '<div class="alert alert-error">Səhifə tapılmadı.</div>';
  }

  // --------------------------------------------------------- my stock ---
  /**
   * The worker's own bottles, per water type.
   *
   * A regular worker sees ONLY this: no warehouse total, no actions. The
   * anbardar hands them stock through the Anbar page; a delivery spends it
   * automatically. That is why this page never calls `/inventory/summary`.
   */
  async function pageMyStock(view) {
    var s = await api('GET', '/inventory/my-stock');
    // Scope to this worker explicitly: a keeper sees the whole ledger on the
    // Anbar page, but this page is about their OWN hands only.
    var t = await api(
      'GET',
      '/inventory/transactions?pageSize=30&workerId=' + encodeURIComponent(state.user.id),
    );

    var html = '<div class="wh-grid">' +
      waterCard('Bulaq suyu', s.springQty, 'spring') +
      waterCard('Filtr suyu', s.filteredQty, 'filtered') +
      waterCard('Ümumi balans', s.totalQty, 'total') +
      '</div>';

    html += '<div class="alert alert-info">' +
      (isKeeper()
        ? 'Anbar əməliyyatlarını "Anbar" səhifəsindən aparırsınız. Burada yalnız şəxsi balansınız görünür.'
        : 'Bidonları sizə anbardar təhvil verir. Çatdırılmada istifadə etdiyiniz bidonlar avtomatik balansınızdan çıxılır.') +
      '</div>';

    html += panel('Şəxsi bidon balansı', '', table(
      [{ label: 'Su növü' }, { label: 'Qalan bidon', num: true }],
      [
        [waterBadge('SPRING'), String(s.springQty || 0)],
        [waterBadge('FILTERED'), String(s.filteredQty || 0)],
        ['<strong>Cəmi</strong>', '<strong>' + (s.totalQty || 0) + '</strong>'],
      ], 'Balans yoxdur.'), true);

    html += panel('Mənim inventar tarixçəm', '', table(
      [
        { label: 'Tarix / saat' }, { label: 'Su növü' }, { label: 'Əməliyyat' },
        { label: 'Say', num: true }, { label: 'Balans' }, { label: 'Qeyd' },
      ],
      (t.items || []).map(function (x) {
        return [
          dateTimeFull(x.occurredAt),
          waterBadge(x.waterType),
          esc(TX_LABEL[x.type] || x.type),
          signedBadge(x.signedCount),
          balanceTransition(x),
          esc(x.note || '—'),
        ];
      }), 'Hələ əməliyyat yoxdur.'), true);

    view.innerHTML = html;
  }

  /** "200 → 180" for one ledger leg, or a dash for pre-migration rows. */
  function balanceTransition(x) {
    if (x.beforeBalance === null || x.beforeBalance === undefined ||
        x.afterBalance === null || x.afterBalance === undefined) return '—';
    return '<span class="mono">' + x.beforeBalance + ' → ' + x.afterBalance + '</span>';
  }

  // ----------------------------------------------------------- profile ---
  async function pageProfile(view) {
    var me = await api('GET', '/auth/me');
    state.user = me;

    view.innerHTML =
      '<div class="cards">' +
        card('Ad', me.fullName) +
        card('İstifadəçi adı', me.username) +
        card('Rol', me.role === 'ADMIN' ? 'Administrator' : 'İşçi') +
        card('Son giriş', dateTime(me.lastLoginAt)) +
      '</div>' +
      (me.mustChangePassword
        ? '<div class="alert alert-error">Hesabınız üçün şifrə dəyişmək məcburdur.</div>'
        : '') +
      panel('Şifrəni dəyiş', '<button class="btn btn-primary btn-sm" id="pw-btn">Şifrə dəyiş</button>',
        '<div class="small muted">Şifrənizi dəyişdikdə bütun cihazlardan çıxış olacaq.</div>');

    $('#pw-btn').addEventListener('click', function () {
      openModal('Şifrəni dəyiş',
        textField('v-old', 'Cari şifrə', '', { type: 'password' }) +
        textField('v-new', 'Yeni şifrə (ən azı 8 simvol)', '', { type: 'password' }) +
        textField('v-new2', 'Yeni şifrə (təkrar)', '', { type: 'password' }),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Dəyiş', kind: 'primary', onClick: async function () {
            var a = $('#v-new').value, b = $('#v-new2').value;
            if (a !== b) throw new Error('Yeni şifrələr uyğun gəlmir.');
            await api('POST', '/auth/change-password', {
              currentPassword: $('#v-old').value,
              newPassword: a,
            });
            closeModal();
            clearSession();
            showLogin();
            toast('Şifrə dəyişdi. Yenidən daxil olun.', 'ok');
          } },
        ]);
    });
  }

  // --------------------------------------------------------- dashboard --
  async function pageDashboard(view) {
    var d = await api('GET', '/dashboard/admin');
    // Separate Bulaq/Filtr numbers, not just one combined total.
    var invSum = await api('GET', '/inventory/summary');
    var inv = d.inventory || {};
    var fin = d.finance || {};
    var del = d.deliveries || {};
    var wh = invSum.warehouse || { filtered: 0, spring: 0, total: 0 };
    // Per-water-type deposit totals. Deposits are money the company holds, not
    // revenue, so they get their own visual block rather than a revenue card.
    var depSum = await api('GET', '/deposits?pageSize=1');
    var depTotal = (depSum.totals && depSum.totals.byType) || {};
    var depF = depTotal.FILTERED || { amount: 0, bottleCount: 0 };
    var depS = depTotal.SPRING || { amount: 0, bottleCount: 0 };

    var html = '<div class="wh-grid">' +
      waterCard('Anbarda Bulaq', wh.spring, 'spring') +
      waterCard('Anbarda Filtr', wh.filtered, 'filtered') +
      waterCard('Anbarda cəmi', wh.total, 'total') +
      '</div>';

    html += '<div class="cards">' +
      card('Anbarda bidon', inv.warehouseQuantity || 0) +
      card('İşçilərdə', inv.inWorkersHands || 0) +
      card('Bu gün daxil olan', inv.todayInbound || 0, 'good') +
      card('Bu gün çıxış', inv.todayIssuedToWorkers || 0, 'bad') +
      card('Bu gün yığlan pul', withMoney(fin.todayCollected || 0), 'good') +
      card('Bu ay yığlan pul', withMoney(fin.monthCollected || 0), 'good') +
      card('Ümumi borc', withMoney(fin.totalOutstandingDebt || 0), 'bad', (fin.debtorCustomers || 0) + ' müştəri') +
      card('Bugünkü çatdırılma', del.todayCount || 0, '', (del.todayBottles || 0) + ' bidon') +
      '</div>';

    html += '<div class="cards">' +
      card('Zədələnmiş', inv.damagedInRange || 0, 'bad') +
      card('İtmiş', inv.lostInRange || 0, 'bad') +
      card('Hesablanmış (faktura)', withMoney(fin.billedInRange || 0)) +
      card('Ödəniş sayı', fin.paymentsInRange || 0) +
      card('Çatdırılmamış dəyər', withMoney(fin.undeliveredValueInRange || 0)) +
      card('Ümumi çatdırılan bidon', del.allTimeBottles || 0) +
      '</div>';

    // Money split by water type. Revenue, expense and profit each keep Bulaq
    // and Filtr apart; the overall total repeats them explicitly rather than
    // inventing a third "mixed" figure. Deposits are held money, shown apart.
    var rev = fin.revenueByWater || { filtered: 0, spring: 0, total: 0 };
    var exp = fin.expensesByWater || { filtered: 0, spring: 0, shared: 0, total: 0 };
    var profit = fin.profit || { filtered: 0, spring: 0, total: 0 };

    html += panel('Su növü üzrə pul (seçilmiş dövr)', '',
      table([
        { label: 'Göstərici' }, { label: 'Filtr suyu', num: true },
        { label: 'Bulaq suyu', num: true }, { label: 'Cəmi', num: true },
      ], [
        ['Gəlir (faktiki ödənişlər)', money(rev.filtered), money(rev.spring), '<strong>' + money(rev.total) + '</strong>'],
        ['Xərc', money(exp.filtered), money(exp.spring), '<strong>' + money(exp.total) + '</strong>'],
        ['Mənfəət', money(profit.filtered), money(profit.spring), '<strong>' + money(profit.total) + '</strong>'],
      ], 'Məlumat yoxdur'), true);

    html += '<div class="chart-grid">' +
      panel('Gəlir / xərc / mənfəət', '',
        barChart([
          { label: 'Filtr gəlir', value: rev.filtered, text: money(rev.filtered) + ' AZN', cls: 'is-blue' },
          { label: 'Bulaq gəlir', value: rev.spring, text: money(rev.spring) + ' AZN', cls: 'is-green' },
          { label: 'Filtr xərc', value: exp.filtered, text: money(exp.filtered) + ' AZN', cls: 'is-amber' },
          { label: 'Bulaq xərc', value: exp.spring, text: money(exp.spring) + ' AZN', cls: 'is-amber' },
          { label: 'Filtr mənfəət', value: profit.filtered, text: money(profit.filtered) + ' AZN', cls: 'is-blue' },
          { label: 'Bulaq mənfəət', value: profit.spring, text: money(profit.spring) + ' AZN', cls: 'is-green' },
        ])) +
      panel('Depozitlər (müştərilərdə saxlanılan)', '',
        barChart([
          { label: 'Filtr pulu', value: depF.amount, text: money(depF.amount) + ' AZN', cls: 'is-blue' },
          { label: 'Bulaq pulu', value: depS.amount, text: money(depS.amount) + ' AZN', cls: 'is-green' },
          { label: 'Filtr bidon', value: depF.bottleCount, text: depF.bottleCount + ' bidon', cls: 'is-blue' },
          { label: 'Bulaq bidon', value: depS.bottleCount, text: depS.bottleCount + ' bidon', cls: 'is-green' },
        ]) +
        '<div class="small muted" style="margin-top:10px">Depozit satış gəliri deyil — ' +
          'ayrıca saxlanılır və yalnız qaytarılanda azalır.</div>') +
      '</div>';

    html += '<div class="cards">' +
      card('Ümumi gəlir', withMoney(rev.total || 0), 'good', 'yalnız real ödənişlər') +
      card('Ümumi xərc', withMoney(exp.total || 0), 'bad', exp.shared ? money(exp.shared) + ' AZN ümumi' : '') +
      card('Mənfəət', withMoney(profit.total || 0), profit.total >= 0 ? 'good' : 'bad') +
      card('Depozitdə saxlanan', withMoney(fin.depositsHeld || 0), '', (fin.depositBottlesHeld || 0) + ' bidon') +
      card('Gözləyən qiymət sorğusu', fin.pendingPriceRequests || 0, fin.pendingPriceRequests ? 'bad' : '') +
      '</div>' +
      '<div class="cards">' +
      card('Filtr depoziti', withMoney(depF.amount || 0), 'blue', (depF.bottleCount || 0) + ' bidon') +
      card('Bulaq depoziti', withMoney(depS.amount || 0), 'green', (depS.bottleCount || 0) + ' bidon') +
      '</div>';

    view.innerHTML = html +
      '<div class="alert alert-info">Göstəricilər yalnız faktiki ödənişlərdən hesablanır. Hesablanmış (faktura) məbləğ gəlir sayılmır. ' +
      'Müştəri depozitləri satış gəliri deyil — ayrıca saxlanılır.</div>';
  }

  // ----------------------------------------------------------- workers --
  async function pageWorkers(view) {
    var data = await api('GET', '/users?pageSize=100');

    var rows = data.items.map(function (u) {
      return [
        esc(u.fullName) + (u.isActive ? '' : ' <span class="badge badge-muted">deaktiv</span>'),
        esc(u.username),
        esc(u.phone || '—'),
        workerTypeBadge(u.workerType),
        u.lastLoginAt ? dateTime(u.lastLoginAt) : '<span class="muted">heç girməyib</span>',
        '<div class="row-actions">' +
          '<button class="btn btn-secondary btn-sm" data-act="type" data-id="' + u.id +
            '" data-name="' + esc(u.fullName) + '" data-type="' + esc(u.workerType || '') + '">Növ</button>' +
          (u.isActive
            ? '<button class="btn btn-outline btn-sm" data-act="deact" data-id="' + u.id + '">Deaktiv et</button>'
            : '<button class="btn btn-secondary btn-sm" data-act="act" data-id="' + u.id + '">Aktivləşdir</button>') +
          '<button class="btn btn-outline btn-sm" data-act="reset" data-id="' + u.id + '">Şifrə sıfırla</button>' +
        '</div>',
      ];
    });

    view.innerHTML =
      panel('İşçilər',
        '<button class="btn btn-primary btn-sm" id="add-worker">+ Yeni işçi</button>',
        '<div class="alert alert-info" style="margin:0 0 10px">' +
          '<strong>Anbardar</strong> anbara mal qəbul edir, işçilərə bidon verir və anbardan səbəbli çıxarış edir. ' +
          '<strong>Adi işçi</strong> yalnız öz balansını görür, anbara toxuna bilmir. Növü yalnız administrator təyin edir.' +
        '</div>' +
        table([
          { label: 'Ad' }, { label: 'İstifadəçi adı' }, { label: 'Telefon' },
          { label: 'Növ' }, { label: 'Son giriş' }, { label: 'Əməliyyat', cls: 'actions' },
        ], rows, 'Hələ işçi yoxdur. "Yeni işçi" düyməsi ilə başlayın.'), true);

    $('#add-worker').addEventListener('click', openWorkerForm);

    $$('#view button[data-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.dataset.id;
        if (b.dataset.act === 'deact') setActive(id, false, b);
        else if (b.dataset.act === 'act') setActive(id, true, b);
        else if (b.dataset.act === 'reset') resetPassword(id, b);
        else if (b.dataset.act === 'type') openWorkerTypeForm(id, b.dataset.name, b.dataset.type);
      });
    });
  }

  async function openWorkerTypeForm(id, fullName, current) {
    openModal('İşçi növü — ' + (fullName || ''),
      '<label class="field"><span class="field-label">Növ</span>' +
        '<select id="wt-type">' +
          '<option value="REGULAR"' + (current === 'REGULAR' ? ' selected' : '') + '>Adi işçi</option>' +
          '<option value="WAREHOUSE_KEEPER"' + (current === 'WAREHOUSE_KEEPER' ? ' selected' : '') + '>Anbardar</option>' +
        '</select>' +
      '</label>' +
      '<div class="alert alert-info" style="margin:0">Yalnız anbardar anbar əməliyyatlarını apara bilər. ' +
        'Adi işçi yalnız öz bidon balansını görür.</div>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: async function () {
          await api('PATCH', '/users/' + id, { workerType: $('#wt-type').value });
          closeModal();
          toast('İşçi növü yeniləndi.', 'ok');
          navigate('workers');
        } },
      ]);
  }

  async function setActive(id, active, btn) {
    btn.disabled = true;
    try {
      await api('PATCH', '/users/' + id, { isActive: active });
      toast(active ? 'İşçi aktivləşdirildi.' : 'İşçi deaktiv edildi.', 'ok');
      navigate('workers');
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false;
    }
  }

  async function resetPassword(id, btn) {
    openModal('İşçinin şifrəsini dəyiş',
      '<div class="alert alert-info">Yeni şifrəni burada təyin edə bilərsiniz. Boş buraxsanız sistem ' +
        'müvəqqəti şifrə yaradacaq və işçi ilk girişdə onu dəyişməyə məcbur olacaq. ' +
        'Şifrə ən azı 8 simvol, hərf və rəqəm içərməlidir.</div>' +
      textField('rp-pass', 'Yeni şifrə (istəyə bağlı)', '', { type: 'password' }),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Şifrəni yenilə', kind: 'primary', onClick: async function () {
          var pass = $('#rp-pass').value.trim();
          if (pass && (pass.length < 8 || !/[A-Za-z]/.test(pass) || !/[0-9]/.test(pass))) {
            throw new Error('Şifrə ən azı 8 simvol olmalıdır və hərf və rəqəm içərməlidir.');
          }
          var d = await api('POST', '/users/' + id + '/reset-password', pass ? { newPassword: pass } : {});
          if (d.temporaryPassword) {
            openModal('Müvəqqəti şifrə',
              '<div class="alert alert-ok">Bu şifrəni işçiyə verin. O, ilk girişdə dəyişmək məcbur olacaq.</div>' +
              '<div style="font-size:20px;font-weight:700;text-align:center;padding:12px 0;font-family:monospace">' +
              esc(d.temporaryPassword) + '</div>',
              [{ label: 'Bağla', kind: 'primary' }]);
            toast('Şifrə sıfırlandı.', 'ok');
          } else {
            closeModal();
            toast('Şifrə uğurla yeniləndi.', 'ok');
          }
        } },
      ]);
  }

  function openWorkerForm() {
    openModal('Yeni işçi',
      textField('w-name', 'Ad, Soyad', '') +
      textField('w-user', 'İstifadəçi adı', '') +
      textField('w-phone', 'Telefon', '', { type: 'tel' }) +
      textField('w-email', 'E-mail (istəyə bağlı)', '', { type: 'email' }) +
      '<label class="field"><span class="field-label">İşçi növü</span>' +
        '<select id="w-worker-type">' +
          '<option value="REGULAR">Adi işçi — yalnız öz balansı</option>' +
          '<option value="WAREHOUSE_KEEPER">Anbardar — anbar əməliyyatları</option>' +
        '</select>' +
        '<span class="field-label" style="margin-top:5px">Növü yalnız administrator təyin edir.</span>' +
      '</label>' +
      // A password field, not just a note about one: the API accepts an
      // explicit password and the admin should be able to set one.
      '<label class="field"><span class="field-label">Şifrə</span>' +
        '<span class="field-wrap">' +
          '<input id="w-pass" type="password" autocomplete="new-password" />' +
          '<button type="button" class="eye" id="w-eye" aria-label="Şifrəni göstər">👁</button>' +
        '</span>' +
        '<span class="field-label" style="margin-top:5px">Boş qoysan, sistem özü güclü şifrə yaradacaq.</span>' +
      '</label>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        {
          label: 'Yarat',
          kind: 'primary',
          onClick: async function () {
            var pass = $('#w-pass').value.trim();
            // Mirror the server rule so the failure is not discovered on submit.
            if (pass && (pass.length < 8 || !/[A-Za-z]/.test(pass) || !/[0-9]/.test(pass))) {
              throw new Error('Şifrə ən azı 8 simvol olmalıdır və hərf və rəqəm içərməlidir.');
            }
            var body = {
              fullName: $('#w-name').value.trim(),
              username: $('#w-user').value.trim(),
              phone: $('#w-phone').value.trim() || undefined,
              email: $('#w-email').value.trim() || undefined,
              password: pass || undefined,
              workerType: $('#w-worker-type').value,
            };
            var d = await api('POST', '/users', body);
            closeModal();
            var hasTemp = Boolean(d.temporaryPassword);
            openModal('İşçi yaradıldı',
              '<div class="alert alert-ok">' +
                (hasTemp
                  ? 'Bu şifrəni işçiyə verin. O, ilk girişdə dəyişmək məcbur olacaq.'
                  : 'İşçi yaradıldı. Şifrə sizin təyin etdiyiniz şifrədir.') +
              '</div>' +
              (hasTemp
                ? '<div style="font-size:20px;font-weight:700;text-align:center;padding:12px 0;font-family:monospace">' +
                  esc(d.temporaryPassword) + '</div>'
                : ''),
              [{ label: 'Bağla', kind: 'primary' }]);
            navigate('workers');
          },
        },
      ]);

    $('#w-eye').addEventListener('click', function () {
      var p = $('#w-pass');
      p.type = p.type === 'password' ? 'text' : 'password';
      this.textContent = p.type === 'password' ? '\uD83D\uDC41' : '\uD83D\uDD24';
    });
  }

  // ------------------------------------------------------------- stock --
  /**
   * Anbar: two separate water stocks, the handover form, per-worker holdings
   * and a filtered, append-only history. Visible to the anbardar and the admin.
   *
   * Actions are hidden rather than shown-then-rejected: the anbardar conducts
   * warehouse movements, the admin supervises and may hand stock to a worker.
   */
  var STOCK_FILTER = {
    preset: 'last30days',
    from: '',
    to: '',
    waterType: '',
    type: '',
    workerId: '',
    createdById: '',
  };

  function workerTypeLabel(t) {
    var w = WORKER_TYPE[t];
    return w ? w.label : 'Adi işçi';
  }

  function stockQuery(f) {
    var parts = ['pageSize=100'];
    if (f.from || f.to) {
      if (f.from) parts.push('from=' + encodeURIComponent(f.from));
      if (f.to) parts.push('to=' + encodeURIComponent(f.to));
    } else {
      parts.push('preset=' + encodeURIComponent(f.preset || 'last30days'));
    }
    if (f.waterType) parts.push('waterType=' + encodeURIComponent(f.waterType));
    if (f.type) parts.push('type=' + encodeURIComponent(f.type));
    if (f.workerId) parts.push('workerId=' + encodeURIComponent(f.workerId));
    if (f.createdById) parts.push('createdById=' + encodeURIComponent(f.createdById));
    return parts.join('&');
  }

  /** "200 → 180" for the warehouse leg of a movement. */
  function warehouseTransition(x) {
    if (!x || String(x.balanceKey || '').indexOf('WAREHOUSE') !== 0) return '—';
    if (x.beforeBalance === null || x.beforeBalance === undefined ||
        x.afterBalance === null || x.afterBalance === undefined) return '—';
    return '<span class="mono">' + x.beforeBalance + ' → ' + x.afterBalance + '</span>';
  }

  /** Which way the stock moved, from the warehouse's point of view. */
  function txMovement(x) {
    switch (x.type) {
      case 'INBOUND': return { label: 'Anbara qəbul', sign: 1 };
      case 'ISSUE_TO_WORKER': return { label: 'İşçiyə verildi', sign: -1 };
      case 'RETURN_TO_STOCK': return { label: 'Anbara qaytarıldı', sign: 1 };
      case 'OUT_DELIVERY': return { label: 'Çatdırılmada istifadə', sign: -1 };
      case 'DAMAGE': return { label: 'Zədələnmiş', sign: -1 };
      case 'LOSS': return { label: 'İtmiş', sign: -1 };
      case 'CORRECTION': return { label: 'Düzəliş', sign: x.signedCount >= 0 ? 1 : -1 };
      default: return { label: TX_LABEL[x.type] || x.type, sign: x.signedCount >= 0 ? 1 : -1 };
    }
  }

  /**
   * A handover writes TWO ledger rows (warehouse -N, worker +N) sharing one
   * reference. The anbar screen must not show the same event twice, so the
   * legs are folded into one row that keeps the warehouse leg's balances.
   */
  function collapseTransactions(items) {
    var map = {};
    var order = [];
    (items || []).forEach(function (x) {
      var base = String(x.reference || x.id).replace(/:cp$/, '');
      var cur = map[base];
      if (!cur) {
        cur = Object.assign({}, x, { reference: base });
        map[base] = cur;
        order.push(base);
      }
      if (!cur.workerName && x.workerName) cur.workerName = x.workerName;
      if (!cur.note && x.note) cur.note = x.note;
      if (String(x.balanceKey || '').indexOf('WAREHOUSE') === 0) {
        cur.balanceKey = x.balanceKey;
        cur.beforeBalance = x.beforeBalance;
        cur.afterBalance = x.afterBalance;
      }
    });
    return order.map(function (k) { return map[k]; });
  }

  async function pageStock(view) {
    var s = await api('GET', '/inventory/summary');
    var t = await api('GET', '/inventory/transactions?' + stockQuery(STOCK_FILTER));

    var w = s.warehouse || { filtered: 0, spring: 0, total: 0 };
    var inbound = s.inbound || { filtered: 0, spring: 0, total: 0 };
    var outbound = s.outbound || { filtered: 0, spring: 0, total: 0 };
    var issued = s.issuedToWorkers || { filtered: 0, spring: 0, total: 0 };
    var returned = s.returned || { filtered: 0, spring: 0, total: 0 };
    var workers = s.workers || [];

    var inWorkersSpring = workers.reduce(function (a, x) { return a + (x.springQty || 0); }, 0);
    var inWorkersFiltered = workers.reduce(function (a, x) { return a + (x.filteredQty || 0); }, 0);

    var html = '<div class="wh-grid">' +
      waterCard('Bulaq suyu', w.spring, 'spring') +
      waterCard('Filtr suyu', w.filtered, 'filtered') +
      waterCard('Anbarda cəmi', w.total, 'total') +
      '</div>';

    html += '<div class="cards stats-row">' +
      card('Bu gün daxil', s.todayInbound || 0, 'good') +
      card('Bu gün çıxış', s.todayOutbound || 0, 'bad') +
      card('İşçilərdə cəmi', s.inWorkersHands || 0) +
      card('Sistemdə cəmi', s.totalSystemQuantity || 0) +
      card('Zədələnmiş', s.damagedTotal || 0, 'bad') +
      card('İtmiş', s.lostTotal || 0, 'bad') +
      '</div>';

    var actions = '';
    if (isKeeper()) {
      actions += '<button class="btn btn-primary" id="wh-in">+ Anbara qəbul</button>';
    }
    actions += '<button class="btn btn-secondary" id="wh-dist">→ İşçiyə bidon ver</button>';
    if (isKeeper()) {
      actions += '<button class="btn btn-secondary" id="wh-ret">← İşçidən qaytarma</button>';
      actions += '<button class="btn btn-danger" id="wh-out">− Anbardan çıxar</button>';
    }
    html += '<div class="toolbar">' + actions + '</div>';

    html += '<div class="alert alert-info">' +
      (isKeeper()
        ? 'Bulaq və Filtr ayrı-ayrı saxlanılır. Anbar əməliyyatlarının hər biri səbəb, say və dəqiq vaxt ilə tarixçəyə yazılır; heç bir qeyd silinmir.'
        : 'Siz nəzarətçisiniz: anbar əməliyyatlarını anbardar aparır. İşçiyə bidon vermək üçün aşağıdaki düyməni istifadə edə bilərsiniz.') +
      '</div>';

    html += panel('Su növləri üzrə hərəkət', '', table(
      [
        { label: 'Su növü' }, { label: 'Anbarda', num: true }, { label: 'Daxil olub', num: true },
        { label: 'Çıxıb', num: true }, { label: 'İşçilərə verilib', num: true },
        { label: 'Qaytarılıb', num: true }, { label: 'İşçilərdə', num: true },
      ],
      [
        [waterBadge('SPRING'), String(w.spring), String(inbound.spring), String(outbound.spring),
          String(issued.spring), String(returned.spring), String(inWorkersSpring)],
        [waterBadge('FILTERED'), String(w.filtered), String(inbound.filtered), String(outbound.filtered),
          String(issued.filtered), String(returned.filtered), String(inWorkersFiltered)],
        ['<strong>Cəmi</strong>', '<strong>' + w.total + '</strong>', '<strong>' + inbound.total + '</strong>',
          '<strong>' + outbound.total + '</strong>', '<strong>' + issued.total + '</strong>',
          '<strong>' + returned.total + '</strong>', '<strong>' + (inWorkersSpring + inWorkersFiltered) + '</strong>'],
      ], 'Hələ hərəkət yoxdur.'), true);

    var workerRows = workers.map(function (x) {
      return [
        esc(x.workerName) + (x.isActive ? '' : ' <span class="badge badge-muted">deaktiv</span>'),
        workerTypeBadge(x.workerType),
        String(x.springQty || 0),
        String(x.filteredQty || 0),
        '<strong>' + (x.totalQty || 0) + '</strong>',
      ];
    });
    html += panel('İşçilərin əlində', '', table(
      [
        { label: 'Ad' }, { label: 'Növ' },
        { label: 'Bulaq', num: true }, { label: 'Filtr', num: true }, { label: 'Ümumi', num: true },
      ], workerRows, 'Hələ heç bir işçi yoxdur.'), true);

    // ---- history + filters ------------------------------------------------
    var workerOptions = '<option value="">Bütün işçilər</option>' + workers.map(function (x) {
      return '<option value="' + x.workerId + '"' + (STOCK_FILTER.workerId === x.workerId ? ' selected' : '') + '>' +
        esc(x.workerName) + '</option>';
    }).join('');

    // The anbardar list is derived from the history itself: a keeper cannot
    // call /users, and this is the only place the actor names are needed.
    var actorMap = {};
    (t.items || []).forEach(function (x) {
      if (x.createdById && x.createdByName) actorMap[x.createdById] = x.createdByName;
    });
    var actorOptions = '<option value="">Bütün anbardarlar</option>' + Object.keys(actorMap).map(function (id) {
      return '<option value="' + id + '"' + (STOCK_FILTER.createdById === id ? ' selected' : '') + '>' +
        esc(actorMap[id]) + '</option>';
    }).join('');

    var filters =
      '<div class="toolbar filter-bar">' +
        '<select id="sf-preset">' +
          '<option value="today"' + (STOCK_FILTER.preset === 'today' ? ' selected' : '') + '>Bu gün</option>' +
          '<option value="yesterday"' + (STOCK_FILTER.preset === 'yesterday' ? ' selected' : '') + '>Dünən</option>' +
          '<option value="last7days"' + (STOCK_FILTER.preset === 'last7days' ? ' selected' : '') + '>Son 7 gün</option>' +
          '<option value="last30days"' + (STOCK_FILTER.preset === 'last30days' ? ' selected' : '') + '>Son 30 gün</option>' +
          '<option value="thisMonth"' + (STOCK_FILTER.preset === 'thisMonth' ? ' selected' : '') + '>Bu ay</option>' +
          '<option value="lastMonth"' + (STOCK_FILTER.preset === 'lastMonth' ? ' selected' : '') + '>Keçən ay</option>' +
          '<option value="thisYear"' + (STOCK_FILTER.preset === 'thisYear' ? ' selected' : '') + '>Bu il</option>' +
          '<option value="all"' + (STOCK_FILTER.preset === 'all' ? ' selected' : '') + '>Bütün tarixçə</option>' +
        '</select>' +
        '<input id="sf-from" type="text" inputmode="numeric" maxlength="10" placeholder="Başlanğıc GG.AA.YYYY" value="' + esc(STOCK_FILTER.from ? date(STOCK_FILTER.from) : '') + '">' +
        '<input id="sf-to" type="text" inputmode="numeric" maxlength="10" placeholder="Son GG.AA.YYYY" value="' + esc(STOCK_FILTER.to ? date(STOCK_FILTER.to) : '') + '">' +
        '<select id="sf-water">' +
          '<option value="">Bütün su növləri</option>' +
          '<option value="SPRING"' + (STOCK_FILTER.waterType === 'SPRING' ? ' selected' : '') + '>Bulaq suyu</option>' +
          '<option value="FILTERED"' + (STOCK_FILTER.waterType === 'FILTERED' ? ' selected' : '') + '>Filtr suyu</option>' +
        '</select>' +
        '<select id="sf-type">' +
          '<option value="">Bütün əməliyyatlar</option>' +
          TX_ACTIONS.map(function (a) {
            return '<option value="' + a + '"' + (STOCK_FILTER.type === a ? ' selected' : '') + '>' +
              esc(TX_LABEL[a]) + '</option>';
          }).join('') +
        '</select>' +
        '<select id="sf-worker">' + workerOptions + '</select>' +
        '<select id="sf-actor">' + actorOptions + '</select>' +
        '<button class="btn btn-primary" id="sf-go">Filtr et</button>' +
        '<button class="btn btn-outline" id="sf-reset">Sıfırla</button>' +
      '</div>';

    var txRows = collapseTransactions(t.items).map(function (x) {
      var mv = txMovement(x);
      var qty = mv.sign * (x.bottleCount || 0);
      return [
        dateTimeFull(x.occurredAt),
        waterBadge(x.waterType),
        esc(mv.label),
        signedBadge(qty),
        warehouseTransition(x),
        esc(x.workerName || '—'),
        esc(x.createdByName || '—') +
          (x.createdByRole === 'WORKER' ? ' <span class="badge badge-muted">anbardar</span>' : ''),
        esc(x.note || '—'),
      ];
    });

    html += panel('Anbar tarixçəsi',
      '<span class="muted small">' + ((t.items || []).length ? collapseTransactions(t.items).length : 0) +
        ' əməliyyat · dəqiq saniyəyə qədər</span>',
      filters + table(
        [
          { label: 'Tarix / saat' }, { label: 'Su növü' }, { label: 'Əməliyyat' },
          { label: 'Say', num: true }, { label: 'Anbar balansı' }, { label: 'Kimə' },
          { label: 'Kim etdi' }, { label: 'Səbəb / qeyd' },
        ], txRows, 'Seçilmiş filtrlər üzrə əməliyyat yoxdur.'));

    view.innerHTML = html;

    // ---- dialogs ----------------------------------------------------------
    function openInbound() {
      // One key for this dialog: a retry after a network error reuses it, so the
      // server recognises the replay instead of adding stock twice.
      var opKey = idem('in');
      openModal('Anbara qəbul',
        '<div class="field"><span class="field-label">Su növü</span>' + waterSeg('wh-water', 'FILTERED') + '</div>' +
        '<label class="field"><span class="field-label">Bidon sayı</span>' +
          '<input id="wh-count" type="text" inputmode="numeric" placeholder="0">' +
        '</label>' +
        textField('wh-note', 'Qeyd (istəyə bağlı)', ''),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Qəbul et', kind: 'primary', onClick: function () {
            var count = parseInt($('#wh-count').value, 10) || 0;
            if (count <= 0) throw new Error('Bidon sayı müsbət tam ədəd olmalıdır.');
            var water = segValue('#wh-water');
            if (!water) throw new Error('Su növünü seçin.');
            return api('POST', '/inventory/stock-in', {
              waterType: water,
              bottleCount: count,
              note: $('#wh-note').value.trim() || undefined,
              idempotencyKey: opKey,
            }).then(function () {
              closeModal();
              toast('Anbara qəbul edildi.', 'ok');
              navigate('stock');
            });
          } },
        ]);
      bindSeg('#wh-water');
    }

    function openDistribute() {
      var opKey = idem('dist');
      var options = workers.filter(function (x) { return x.isActive; }).map(function (x) {
        return '<option value="' + x.workerId + '">' + esc(x.workerName) +
          ' — ' + esc(workerTypeLabel(x.workerType)) + '</option>';
      }).join('');
      if (!options) {
        toast('Aktiv işçi yoxdur. Əvvəlcə işçi yaradın.', 'err');
        return;
      }
      openModal('İşçiyə bidon ver',
        '<label class="field"><span class="field-label">İşçi</span>' +
          '<select id="wh-worker">' + options + '</select>' +
        '</label>' +
        '<div class="field"><span class="field-label">Su növü</span>' + waterSeg('wh-water', 'FILTERED') + '</div>' +
        '<label class="field"><span class="field-label">Bidon sayı</span>' +
          '<input id="wh-count" type="text" inputmode="numeric" placeholder="0">' +
          '<span class="field-label" style="margin-top:4px">Anbarda: Bulaq ' + w.spring + ' · Filtr ' + w.filtered + '</span>' +
        '</label>' +
        textField('wh-note', 'Qeyd (istəyə bağlı)', ''),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Ver', kind: 'primary', onClick: function () {
            var count = parseInt($('#wh-count').value, 10) || 0;
            if (count <= 0) throw new Error('Bidon sayı müsbət tam ədəd olmalıdır.');
            var water = segValue('#wh-water');
            if (!water) throw new Error('Su növünü seçin.');
            return api('POST', '/inventory/distribute', {
              workerId: $('#wh-worker').value,
              waterType: water,
              bottleCount: count,
              note: $('#wh-note').value.trim() || undefined,
              idempotencyKey: opKey,
            }).then(function (r) {
              closeModal();
              toast('İşçiyə verildi · anbarda qalan: ' + r.afterBalance + ' bidon', 'ok');
              navigate('stock');
            });
          } },
        ]);
      bindSeg('#wh-water');
    }

    function openReturn() {
      var opKey = idem('ret');
      var options = workers.filter(function (x) { return x.isActive; }).map(function (x) {
        return '<option value="' + x.workerId + '">' + esc(x.workerName) +
          ' — ' + esc(workerTypeLabel(x.workerType)) + '</option>';
      }).join('');
      if (!options) {
        toast('Aktiv işçi yoxdur.', 'err');
        return;
      }
      openModal('İşçidən qaytarma',
        '<label class="field"><span class="field-label">İşçi</span>' +
          '<select id="wh-worker">' + options + '</select>' +
        '</label>' +
        '<div class="field"><span class="field-label">Su növü</span>' + waterSeg('wh-water', 'FILTERED') + '</div>' +
        '<label class="field"><span class="field-label">Bidon sayı</span>' +
          '<input id="wh-count" type="text" inputmode="numeric" placeholder="0">' +
        '</label>' +
        textField('wh-note', 'Qeyd (istəyə bağlı)', ''),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Qaytar', kind: 'primary', onClick: function () {
            var count = parseInt($('#wh-count').value, 10) || 0;
            if (count <= 0) throw new Error('Bidon sayı müsbət tam ədəd olmalıdır.');
            var water = segValue('#wh-water');
            if (!water) throw new Error('Su növünü seçin.');
            return api('POST', '/inventory/return', {
              workerId: $('#wh-worker').value,
              waterType: water,
              bottleCount: count,
              note: $('#wh-note').value.trim() || undefined,
              idempotencyKey: opKey,
            }).then(function (r) {
              closeModal();
              toast('Qaytarma qeydə alındı · anbarda qalan: ' + r.newBalance + ' bidon', 'ok');
              navigate('stock');
            });
          } },
        ]);
      bindSeg('#wh-water');
    }

    function openWriteOff() {
      var opKey = idem('wo');
      openModal('Anbardan çıxarış',
        '<div class="field"><span class="field-label">Su növü</span>' + waterSeg('wh-water', 'FILTERED') + '</div>' +
        '<label class="field"><span class="field-label">Səbəb növü</span>' +
          '<select id="wh-wo-type">' +
            '<option value="DAMAGE">Zədələnmiş</option>' +
            '<option value="LOSS">İtmiş</option>' +
          '</select>' +
        '</label>' +
        '<label class="field"><span class="field-label">Bidon sayı</span>' +
          '<input id="wh-count" type="text" inputmode="numeric" placeholder="0">' +
        '</label>' +
        textField('wh-note', 'Səbəb (məcburi)', ''),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Çıxar', kind: 'danger', onClick: function () {
            var count = parseInt($('#wh-count').value, 10) || 0;
            if (count <= 0) throw new Error('Bidon sayı müsbət tam ədəd olmalıdır.');
            var note = $('#wh-note').value.trim();
            if (note.length < 3) throw new Error('Səbəb yazılmalıdır (ən azı 3 simvol).');
            var water = segValue('#wh-water');
            if (!water) throw new Error('Su növünü seçin.');
            return api('POST', '/inventory/warehouse-write-off', {
              type: $('#wh-wo-type').value,
              waterType: water,
              bottleCount: count,
              note: note,
              idempotencyKey: opKey,
            }).then(function () {
              closeModal();
              toast('Anbardan çıxarış qeydə alındı.', 'ok');
              navigate('stock');
            });
          } },
        ]);
      bindSeg('#wh-water');
    }

    if ($('#wh-in')) $('#wh-in').addEventListener('click', openInbound);
    if ($('#wh-dist')) $('#wh-dist').addEventListener('click', openDistribute);
    if ($('#wh-ret')) $('#wh-ret').addEventListener('click', openReturn);
    if ($('#wh-out')) $('#wh-out').addEventListener('click', openWriteOff);

    $('#sf-go').addEventListener('click', function () {
      try {
        var fromText = $('#sf-from').value.trim();
        var toText = $('#sf-to').value.trim();
        var fromIso = parseAzerbaijaniDate(fromText);
        var toIso = parseAzerbaijaniDate(toText);
        if (fromText && !fromIso) throw new Error('Başlanğıc tarix GG.AA.YYYY formatında olmalıdır.');
        if (toText && !toIso) throw new Error('Son tarix GG.AA.YYYY formatında olmalıdır.');
        if (fromIso && toIso && fromIso > toIso) {
          throw new Error('Başlanğıc tarix son tarixdən böyük ola bilməz.');
        }
        STOCK_FILTER = {
          preset: $('#sf-preset').value,
          from: fromIso,
          to: toIso,
          waterType: $('#sf-water').value,
          type: $('#sf-type').value,
          workerId: $('#sf-worker').value,
          createdById: $('#sf-actor').value,
        };
        navigate('stock');
      } catch (e) {
        toast(e.message, 'err');
      }
    });

    $('#sf-reset').addEventListener('click', function () {
      STOCK_FILTER = {
        preset: 'last30days', from: '', to: '', waterType: '',
        type: '', workerId: '', createdById: '',
      };
      navigate('stock');
    });
  }


  // --------------------------------------------------------- customers --
  async function pageCustomers(view) {
    var q = ($('#cust-q') && $('#cust-q').value.trim()) || '';
    var data = await api('GET', '/customers?pageSize=100' + (q ? '&search=' + encodeURIComponent(q) : ''));

    var headers = [
      { label: 'Ad' }, { label: 'Telefon' }, { label: 'Ünvan' },
      { label: 'Çatdırılma', num: true }, { label: 'Bidon', num: true },
      { label: 'Borc', num: true },
      { label: 'Depozit', num: true }, { label: 'Depozit bidon', num: true },
    ];
    headers.push({ label: 'Son çatdırılma' }, { label: '', cls: 'actions' });

    var rows = data.items.map(function (c) {
      var r = [
        esc(c.name),
        esc(c.phone || '—'),
        mapsLink(c.address, c.latitude, c.longitude),
        String(c.deliveryCount || 0),
        String(c.totalBottles || 0),
        money(c.totalDebt),
        money(c.depositBalance || 0),
        String(c.depositBottleBalance || 0),
      ];
      r.push(
        c.lastDeliveryAt ? date(c.lastDeliveryAt) : '—',
        '<button class="btn btn-outline btn-sm" data-cust="' + c.id + '">Aç</button>',
      );
      return r;
    });

    view.innerHTML =
      '<div class="toolbar">' +
        '<input id="cust-q" class="grow" placeholder="Ad və ya telefon ilə axtarın" value="' + esc(q) + '" />' +
        '<button class="btn btn-secondary" id="cust-search">Axtar</button>' +
        '<div class="spacer" style="flex:1"></div>' +
        '<button class="btn btn-primary" id="add-cust">+ Yeni müştəri</button>' +
      '</div>' +
      panel('Müştərilər (cəmi ' + data.total + ')', '',
        table(headers, rows, 'Müştəri yoxdur.'), true);

    $('#cust-search').addEventListener('click', function () { navigate('customers'); });
    $('#cust-q').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') navigate('customers');
    });
    $$('#view button[data-cust]').forEach(function (b) {
      b.addEventListener('click', function () { openCustomerDetail(b.dataset.cust); });
    });
    $('#add-cust').addEventListener('click', function () {
      openModal('Yeni müştəri',
        textField('c-name', 'Ad, Soyad', '') +
        textField('c-phone', 'Telefon (istəyə bağlı)', '', { type: 'tel' }) +
        textField('c-addr', 'Ünvan', '', { multiline: true }) +
        textField('c-lat', 'En dairəsi (latitude, istəyə bağlı)', '') +
        textField('c-lng', 'Uzunluq (longitude, istəyə bağlı)', '') +
        '<div class="alert alert-info small">Koordinat yazmasanız da ünvan Google Maps axtarışında açılacaq. ' +
          'Dəqiq qapı üçün Google Maps-də ünvana sağ klik → “What’s here?” ilə koordinatı götürün.</div>' +
        textField('c-note', 'Qeyd (istəyə bağlı)', ''),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Yarat', kind: 'primary', onClick: function () {
            var lat = $('#c-lat').value.trim();
            var lng = $('#c-lng').value.trim();
            return api('POST', '/customers', {
              name: $('#c-name').value.trim(),
              phone: $('#c-phone').value.trim() || undefined,
              address: $('#c-addr').value.trim(),
              latitude: lat === '' ? undefined : Number(lat),
              longitude: lng === '' ? undefined : Number(lng),
              note: $('#c-note').value.trim() || undefined,
            }).then(function () {
              closeModal();
              toast('Müştəri əlavə olundu.', 'ok');
              navigate('customers');
            });
          } },
        ]);
    });
  }

  // ------------------------------------------------- maps (Maps URLs) -----
  // Google's documented, key-less Maps URLs scheme. No Geocoding API call is
  // made, so opening a route costs nothing.
  function mapsQuery(address, lat, lng) {
    if (lat !== null && lat !== undefined && lat !== '' && lng !== null && lng !== undefined && lng !== '') {
      return lat + ',' + lng;
    }
    return address || '';
  }

  /** Tapping an address opens it in Google Maps, as the customer asked. */
  function mapsLink(address, lat, lng) {
    var q = mapsQuery(address, lat, lng);
    if (!q) return '—';
    return '<a href="https://www.google.com/maps/search/?api=1&query=' +
      encodeURIComponent(q) + '" target="_blank" rel="noopener">' + esc(address || q) + '</a>';
  }

  /** Turn-by-turn navigation to the customer, starting from the phone's GPS. */
  function mapsRouteUrl(address, lat, lng) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' +
      encodeURIComponent(mapsQuery(address, lat, lng));
  }

  function mapButton(address, lat, lng, label) {
    if (!mapsQuery(address, lat, lng)) return '';
    return '<a class="btn btn-outline btn-sm map-btn" target="_blank" rel="noopener"' +
      ' title="Google Maps ilə marşrut" href="' + mapsRouteUrl(address, lat, lng) + '">' +
      (label || '📍 Marşrut') + '</a>';
  }

  /**
   * Coordinates safe to use for a delivery.
   *
   * A delivery keeps its own address snapshot, while the customer record keeps
   * the CURRENT address. If the customer moved after the delivery was recorded,
   * its old coordinates would send the driver to the wrong door, so the pin is
   * used only while both addresses still match. Otherwise the address snapshot
   * is searched instead.
   */
  function deliveryCoords(d) {
    if (!d.customerAddress || d.address !== d.customerAddress) return [null, null];
    return [d.customerLatitude, d.customerLongitude];
  }

  /**
   * Where the maps button for a delivery should go.
   *
   * A home drop follows the customer address snapshot. A company drop is
   * addressed by its branch, so it uses the branch pin when one is saved and
   * otherwise searches "Company Branch" instead of a person's street.
   */
  function deliveryMapTarget(d) {
    if (d.destinationType === 'COMPANY') {
      var label = [d.companyName, d.officeName].filter(Boolean).join(' ');
      return [d.officeAddress || (label ? label + ', Bakı' : ''), d.officeLatitude, d.officeLongitude];
    }
    var dc = deliveryCoords(d);
    return [d.address, dc[0], dc[1]];
  }

  function depositBadge(type) {
    var t = DEPOSIT_TYPE[type] || { label: type || '—', cls: 'badge-muted' };
    return '<span class="badge ' + t.cls + '">' + esc(t.label) + '</span>';
  }

  /**
   * One customer: their deliveries, their deposit money and their bottles.
   *
   * The deposit balance is never stored on the customer row; it is the sum of
   * an append-only ledger, so every lari and every bottle can be traced back to
   * the movement that produced it. The ledger survives customer deletion.
   */
  async function openCustomerDetail(id) {
    var c = await api('GET', '/customers/' + id);

    var byType = c.depositByType || {};
    var depF = byType.FILTERED || { balance: 0, bottleBalance: 0 };
    var depS = byType.SPRING || { balance: 0, bottleBalance: 0 };

    var depositRows = (c.deposits || []).map(function (d) {
      var sign = d.amount > 0 ? '+' : d.amount < 0 ? '−' : '';
      return [
        dateTimeFull(d.occurredAt),
        waterBadge(d.waterType),
        depositBadge(d.type),
        sign + money(Math.abs(d.amount)) + ' AZN',
        (d.bottleCount > 0 ? '+' : '') + d.bottleCount,
        money(d.balanceAfter) + ' AZN',
        String(d.bottleBalanceAfter),
        esc(d.note || '—'),
        esc(d.createdByName || '—'),
      ];
    });

    var deliveryRows = (c.deliveries || []).slice(0, 10).map(function (d) {
      return [
        dateTime(d.deliveredAt),
        waterBadge(d.waterType),
        String(d.bottleCount || 0),
        money(d.totalAmount),
        money(d.paidAmount),
        money(d.debtAmount),
        statusBadge(d.status),
      ];
    });

    // Deposit balances and history are visible to both roles; only the admin
    // gets the buttons that post a deposit movement.
    var admin = isAdmin();
    var depositKv =
      '<dt>Depozit (cəmi)</dt><dd><strong>' + money(c.depositBalance || 0) + ' AZN</strong> · ' +
        (c.depositBottleBalance || 0) + ' bidon</dd>' +
      '<dt>Filtr depoziti</dt><dd>' + money(depF.balance) + ' AZN · ' + depF.bottleBalance + ' bidon</dd>' +
      '<dt>Bulaq depoziti</dt><dd>' + money(depS.balance) + ' AZN · ' + depS.bottleBalance + ' bidon</dd>';
    var depositBlock =
      (admin
        ? '<div class="toolbar" style="margin:0 0 12px">' +
            '<button class="btn btn-primary btn-sm" id="dep-in">+ Depozit qəbul et</button>' +
            '<button class="btn btn-secondary btn-sm" id="dep-out">− Depozit qaytar</button>' +
            '<button class="btn btn-outline btn-sm" id="dep-adj">Düzəliş</button>' +
          '</div>'
        : '') +
      '<h4 class="mt">Depozit tarixçəsi</h4>' +
      table([
        { label: 'Tarix / saat' }, { label: 'Su' }, { label: 'Əməliyyat' }, { label: 'Məbləğ', num: true },
        { label: 'Bidon', num: true }, { label: 'Balans', num: true },
        { label: 'Bidon balansı', num: true }, { label: 'Səbəb' }, { label: 'Kim' },
      ], depositRows, 'Depozit hərəkəti yoxdur.');

    openModal('Müştəri · ' + (c.name || ''),
      '<dl class="kv">' +
        '<dt>Telefon</dt><dd>' + (c.phone
          ? '<a href="tel:' + esc(c.phone) + '">' + esc(c.phone) + '</a>'
          : '—') + '</dd>' +
        '<dt>Ünvan</dt><dd>' + mapsLink(c.address, c.latitude, c.longitude) + '</dd>' +
        '<dt>Borc</dt><dd>' + money(c.totalDebt) + ' AZN</dd>' +
        depositKv +
        '<dt>Çatdırılma</dt><dd>' + (c.deliveryCount || 0) + '</dd>' +
        (c.note ? '<dt>Qeyd</dt><dd>' + esc(c.note) + '</dd>' : '') +
      '</dl>' +
      '<div class="toolbar" style="margin:12px 0 0">' +
        mapButton(c.address, c.latitude, c.longitude, '📍 Marşrut') +
        '<button class="btn btn-outline btn-sm" id="cust-edit">✏️ Redaktə</button>' +
      '</div>' +
      depositBlock +
      '<h4 class="mt">Son çatdırılmalar</h4>' +
      table([
        { label: 'Tarix' }, { label: 'Su' }, { label: 'Bidon', num: true },
        { label: 'Ümumi', num: true }, { label: 'Ödənilən', num: true },
        { label: 'Borc', num: true }, { label: 'Status' },
      ], deliveryRows, 'Çatdırılma yoxdur.'),
      [{ label: 'Bağla', kind: 'outline' }]);

    $('#cust-edit').addEventListener('click', function () { closeModal(); customerEditForm(c); });
    if (admin) {
      $('#dep-in').addEventListener('click', function () { depositForm(c, 'DEPOSIT_IN'); });
      $('#dep-out').addEventListener('click', function () { depositForm(c, 'DEPOSIT_OUT'); });
      $('#dep-adj').addEventListener('click', function () { depositForm(c, 'ADJUSTMENT'); });
    }
  }

  /** Edit the address/phone/pin. Past deliveries keep their own snapshot. */
  function customerEditForm(c) {
    var admin = isAdmin();
    // Identity fields are administrator-only on the server. A worker still gets
    // a usable form, just limited to the contact details they are allowed to fix.
    var identity = admin
      ? textField('ce-name', 'Ad, Soyad', c.name || '') +
        textField('ce-addr', 'Ünvan', c.address || '', { multiline: true }) +
        textField('ce-lat', 'En dairəsi (latitude, istəyə bağlı)', c.latitude == null ? '' : String(c.latitude)) +
        textField('ce-lng', 'Uzunluq (longitude, istəyə bağlı)', c.longitude == null ? '' : String(c.longitude)) +
        '<div class="alert alert-info small">Koordinatları Google Maps-də ünvana sağ klik → ' +
          '“What’s here?” ilə götürüb buraya yazsanız, marşrut dəqiq qapıya aparacaq.</div>'
      : '<div class="alert alert-info small">Ad, ünvan və koordinatları yalnız administrator dəyişə bilər. ' +
          'Siz telefon nömrəsini və qeydi yeniləyə bilərsiniz.</div>';

    openModal('Müştəri redaktəsi — ' + (c.name || ''),
      identity +
      textField('ce-phone', 'Telefon', c.phone || '', { type: 'tel' }) +
      textField('ce-note', 'Qeyd', c.note || ''),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var body = {
            phone: $('#ce-phone').value.trim() || null,
            note: $('#ce-note').value.trim() || null,
          };
          if (admin) {
            var lat = $('#ce-lat').value.trim();
            var lng = $('#ce-lng').value.trim();
            body.name = $('#ce-name').value.trim();
            body.address = $('#ce-addr').value.trim();
            body.latitude = lat === '' ? null : Number(lat);
            body.longitude = lng === '' ? null : Number(lng);
            if (body.address.length < 3) throw new Error('Ünvan yazılmalıdır.');
          }
          return api('PATCH', '/customers/' + c.id, body).then(function () {
            closeModal();
            toast('Müştəri yeniləndi.', 'ok');
            openCustomerDetail(c.id);
          });
        } },
      ]);
  }

  /**
   * Records one deposit movement. A refund can never exceed what is held, and
   * the server rejects it even if this form lets the number through.
   */
  function depositForm(c, type) {
    var label = DEPOSIT_TYPE[type].label;
    var isAdjustment = type === 'ADJUSTMENT';
    var byType = c.depositByType || {};
    var prices = { FILTERED: 0, SPRING: 0 };

    return api('GET', '/deposits/settings').then(function (p) {
      prices = p || prices;
    }).catch(function () {}).then(function () {
      function segWater() {
        var on = $('#dp-water-seg .is-on');
        return on ? on.dataset.v : 'FILTERED';
      }
      function priceFor(w) { return Number(prices[w] || 0); }
      function labelFor(w) { return w === 'SPRING' ? 'Bulaq' : 'Filtr'; }
      function typeBalance(w) {
        var b = byType[w] || { balance: 0, bottleBalance: 0 };
        return b;
      }
      function syncHint() {
        var w = segWater();
        var n = Math.abs(parseInt($('#dp-bottles').value, 10) || 0);
        var unit = priceFor(w);
        var bal = typeBalance(w);
        $('#dp-hint').innerHTML =
          labelFor(w) + ': müştəridə <strong>' + bal.bottleBalance + ' bidon</strong>, ' +
          '<strong>' + money(bal.balance) + ' AZN</strong> · qiymət <strong>' + money(unit) +
          ' AZN</strong>/bidon' + (n ? ' · cəmi <strong>' + money(unit * n) + ' AZN</strong>' : '');
        $('#dp-price-warn').hidden = !(!isAdjustment && unit <= 0);
        $('#dp-out-warn').hidden = !(type === 'DEPOSIT_OUT' && n > bal.bottleBalance);
      }

      openModal(label + ' — ' + (c.name || ''),
        '<div class="alert alert-info">Ümumi depozit: <strong>' + money(c.depositBalance || 0) + ' AZN</strong> · ' +
          '<strong>' + (c.depositBottleBalance || 0) + ' bidon</strong></div>' +
        '<div class="field"><span class="field-label">Su növü</span>' +
          '<div class="seg" id="dp-water-seg">' +
            '<button type="button" class="seg-btn is-on" data-v="FILTERED">Filtr suyu</button>' +
            '<button type="button" class="seg-btn" data-v="SPRING">Bulaq suyu</button>' +
          '</div></div>' +
        '<div class="alert alert-info small" id="dp-hint"></div>' +
        '<div class="alert alert-warn small" id="dp-price-warn" hidden>Bu su növü üçün depozit qiyməti təyin edilməyib (0 AZN). ' +
          'Məbləği əl ilə yazın və ya ⚙️ Depozit qiyməti bölməsindən təyin edin.</div>' +
        '<div class="alert alert-warn small" id="dp-out-warn" hidden>Bu su növündə müştərinin əlindəkindən çox bidon qaytarıla bilməz.</div>' +
        // Left empty on purpose: the placeholder tells the user the server
        // will price the bottles, while typing 0 still means a free handover.
        '<label class="field"><span class="field-label">' +
          (isAdjustment
            ? 'Məbləğ (AZN, mənfi də ola bilər)'
            : 'Məbləğ (AZN, boş buraxsanız avtomatik hesablanır)') + '</span>' +
          '<input id="dp-amount" type="text" inputmode="decimal" value="" placeholder="avtomatik" /></label>' +
        '<label class="field"><span class="field-label">' +
          (isAdjustment ? 'Bidon sayı (mənfi də ola bilər)' : 'Bidon sayı') + '</span>' +
          '<input id="dp-bottles" type="number" step="1" value="0" /></label>' +
        textField('dp-note', 'Səbəb (məcburi, ən azı 3 simvol)', '', { multiline: true }),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Yadda saxla', kind: 'primary', onClick: function () {
            var amount = $('#dp-amount').value.trim();
            var bottles = $('#dp-bottles').value.trim() || '0';
            var waterType = segWater();
            var bal = typeBalance(waterType);
            var note = $('#dp-note').value.trim();
            if (note.length < 3) {
              throw new Error('Depozit əməliyyatının səbəbi ən azı 3 simvol olmalıdır.');
            }
            if (isAdjustment && (amount === '' || Number.isNaN(Number(amount)))) {
              throw new Error('Düzəlişdə məbləğ düzgün yazılmalıdır.');
            }
            if (amount !== '' && Number.isNaN(Number(amount))) {
              throw new Error('Məbləğ düzgün yazılmalıdır.');
            }
            if (!isAdjustment && amount === '' && priceFor(waterType) <= 0 && Number(bottles) === 0) {
              throw new Error('Məbləğ və ya bidon sayı yazılmalıdır. Depozit qiyməti 0-dırsa, məbləği əl ilə yazın.');
            }
            if (!isAdjustment && Number(bottles) < 0) throw new Error('Bidon sayı mənfi ola bilməz.');
            if (type === 'DEPOSIT_OUT') {
              if (Number(bottles) > bal.bottleBalance) {
                throw new Error(labelFor(waterType) + ' depozitində müştəridə ' + bal.bottleBalance +
                  ' bidon var; ' + Number(bottles) + ' ədəd qaytarmaq olmaz.');
              }
              if (amount !== '' && Number(amount) > bal.balance) {
                throw new Error(labelFor(waterType) + ' depozit balansı ' + money(bal.balance) + ' AZN-dir; ' +
                  'daha çox qaytarmaq olmaz.');
              }
            }
            return api('POST', '/deposits', {
              idempotencyKey: idem('dep'),
              customerId: c.id,
              type: type,
              waterType: waterType,
              amount: amount === '' ? undefined : amount,
              bottleCount: Number(bottles),
              note: note,
            }).then(function () {
              closeModal();
              toast('Depozit əməliyyatı yazıldı.', 'ok');
              openCustomerDetail(c.id);
            });
          } },
        ]);

      $('#dp-water-seg').addEventListener('click', function (e) {
        var b = e.target.closest('.seg-btn');
        if (!b) return;
        $$('#dp-water-seg .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
        syncHint();
      });
      $('#dp-bottles').addEventListener('input', syncHint);
      syncHint();
    });
  }

  // -------------------------------------------------------- deposits -----
  /**
   * The whole deposit ledger, filterable by customer, type and date. This is
   * money the company holds but has not earned: it is shown alone, never mixed
   * into revenue.
   */
  async function pageDeposits(view) {
    var f = DEPOSIT_FILTER;
    var admin = isAdmin();
    function buildQuery(extra) {
      var url = '/deposits?pageSize=' + (extra || 100);
      if (f.customerId) url += '&customerId=' + encodeURIComponent(f.customerId);
      if (f.type) url += '&type=' + f.type;
      if (f.waterType) url += '&waterType=' + f.waterType;
      if (f.from) url += '&from=' + encodeURIComponent(f.from);
      if (f.to) url += '&to=' + encodeURIComponent(f.to);
      return url;
    }

    var data = await api('GET', buildQuery(100));
    var sums = await api('GET', buildQuery(1));
    var customers = await api('GET', '/customers?pageSize=100');

    var totals = (sums.totals && sums.totals.byType) || {};
    var fT = totals.FILTERED || { amount: 0, bottleCount: 0 };
    var sT = totals.SPRING || { amount: 0, bottleCount: 0 };

    // Customers still holding company bottles are the deposit debtors.
    var debtors = (customers.items || []).filter(function (c) {
      return Number(c.depositBottleBalance || 0) > 0;
    });

    var rows = (data.items || []).map(function (d) {
      var sign = d.amount > 0 ? '+' : d.amount < 0 ? '−' : '';
      return [
        dateTimeFull(d.occurredAt),
        '<button class="btn btn-outline btn-sm" data-dep-cust="' + d.customerId +
          '" data-dep-name="' + esc(d.customerName || '') + '">' + esc(d.customerName || '—') + '</button>',
        waterBadge(d.waterType),
        depositBadge(d.type),
        sign + money(Math.abs(d.amount)) + ' AZN',
        (d.bottleCount > 0 ? '+' : '') + d.bottleCount,
        money(d.balanceAfter) + ' AZN',
        String(d.bottleBalanceAfter),
        esc(d.note || '—'),
        esc(d.createdByName || '—'),
      ];
    });

    var debtorRows = debtors.map(function (c) {
      var by = c.depositByType || {};
      var bf = (by.FILTERED || {}).bottleBalance || 0;
      var bs = (by.SPRING || {}).bottleBalance || 0;
      return [
        '<button class="btn btn-outline btn-sm" data-cust-open="' + c.id + '">' + esc(c.name) + '</button>',
        esc(c.phone || '—'),
        String(bf),
        String(bs),
        String(c.depositBottleBalance || 0),
        money(c.depositBalance || 0) + ' AZN',
        mapsLink(c.address, c.latitude, c.longitude),
      ];
    });

    view.innerHTML =
      '<div class="cards">' +
        card('Depozitdə saxlanan', withMoney((sums.totals && sums.totals.amount) || 0), 'accent') +
        card('Filtr bidonları', fT.bottleCount, 'blue') +
        card('Bulaq bidonları', sT.bottleCount, 'green') +
        card('Depozit borclu müştəri', debtors.length, 'warn') +
      '</div>' +
      '<div class="toolbar">' +
        '<select id="dep-water"><option value="">Bütün su növləri</option>' +
          '<option value="FILTERED"' + (f.waterType === 'FILTERED' ? ' selected' : '') + '>Filtr suyu</option>' +
          '<option value="SPRING"' + (f.waterType === 'SPRING' ? ' selected' : '') + '>Bulaq suyu</option>' +
        '</select>' +
        '<select id="dep-type"><option value="">Bütün növlər</option>' +
          Object.keys(DEPOSIT_TYPE).map(function (k) {
            return '<option value="' + k + '"' + (f.type === k ? ' selected' : '') + '>' +
              esc(DEPOSIT_TYPE[k].label) + '</option>';
          }).join('') +
        '</select>' +
        '<input type="date" id="dep-from" value="' + esc(f.from || '') + '" />' +
        '<input type="date" id="dep-to" value="' + esc(f.to || '') + '" />' +
        '<button class="btn btn-secondary" id="dep-filter">Filtr et</button>' +
        '<button class="btn btn-outline" id="dep-clear">Təmizlə</button>' +
        '<div style="flex:1"></div>' +
        (admin
          ? '<button class="btn btn-primary" id="dep-new">+ Depozit əlavə et</button>' +
            '<button class="btn btn-outline" id="dep-settings">⚙️ Depozit qiyməti</button>'
          : '') +
      '</div>' +
      '<div class="alert alert-info">Depozit pulu şirkətin saxladığı, hələ qazanmadığı məbləğdir: ' +
        'gəlir hesabına düşmür. ' +
        (admin
          ? 'Yalnız administrator depozit qəbul edə və qaytara bilər.'
          : 'Siz depozit məbləğlərini və tarixçəni yalnız görə bilərsiniz; dəyişiklik yalnız administrator tərəfindən edilir.') +
      '</div>' +
      panel('Depozit borclu müştərilər (' + debtors.length + ')', '',
        table([
          { label: 'Müştəri' }, { label: 'Telefon' }, { label: 'Filtr bidon', num: true },
          { label: 'Bulaq bidon', num: true }, { label: 'Cəmi bidon', num: true },
          { label: 'Depozit pulu', num: true }, { label: 'Ünvan' },
        ], debtorRows, 'Depozit borclu müştəri yoxdur.'), true) +
      panel('Depozit tarixçəsi (' + (data.total || 0) + ')', '',
        table([
          { label: 'Tarix / saat' }, { label: 'Müştəri' }, { label: 'Su' }, { label: 'Əməliyyat' },
          { label: 'Məbləğ', num: true }, { label: 'Bidon', num: true },
          { label: 'Balans', num: true }, { label: 'Bidon balansı', num: true },
          { label: 'Səbəb' }, { label: 'Kim' },
        ], rows, 'Depozit hərəkəti yoxdur.'), true);

    $('#dep-filter').addEventListener('click', function () {
      DEPOSIT_FILTER = {
        customerId: f.customerId || '',
        type: $('#dep-type').value,
        waterType: $('#dep-water').value,
        from: $('#dep-from').value,
        to: $('#dep-to').value,
      };
      navigate('deposits');
    });
    $('#dep-clear').addEventListener('click', function () {
      DEPOSIT_FILTER = { customerId: '', type: '', waterType: '', from: '', to: '' };
      navigate('deposits');
    });
    if (admin && $('#dep-new')) {
      $('#dep-new').addEventListener('click', openDepositPicker);
      $('#dep-settings').addEventListener('click', openDepositSettings);
    }
    $$('#view button[data-dep-cust]').forEach(function (b) {
      b.addEventListener('click', function () { openCustomerDetail(b.dataset.depCust); });
    });
    $$('#view button[data-cust-open]').forEach(function (b) {
      b.addEventListener('click', function () { openCustomerDetail(b.dataset.custOpen); });
    });
  }

  /**
   * The deposits page's own "add deposit" entry point: pick the customer first,
   * then reuse the same deposit form as the customer card. Previously the only
   * way in was Müştərilər -> customer -> "+ Depozit qəbul et", which made it
   * look like deposits could not be added at all.
   */
  function openDepositPicker() {
    api('GET', '/customers?pageSize=100').then(function (d) {
      var list = (d.items || []).slice();
      list.sort(function (a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'az');
      });
      var opts = list.map(function (c) {
        return '<option value="' + c.id + '">' + esc(c.name) +
          (c.phone ? ' · ' + esc(c.phone) : '') +
          (Number(c.depositBalance || 0) > 0 || Number(c.depositBottleBalance || 0) > 0
            ? ' · depozit: ' + money(c.depositBalance || 0) + ' AZN / ' + (c.depositBottleBalance || 0) + ' bidon'
            : '') +
          '</option>';
      }).join('');
      openModal('Depozit əlavə et',
        '<div class="alert alert-info">Müştərini seçin — məbləğ, bidon sayı, su növü və səbəb növbəti pəncərədə yazılır. ' +
          'Mövcud balansa əlavə etmək üçün “Depozit qəbul et” seçilir.</div>' +
        (opts
          ? '<label class="field"><span class="field-label">Müştəri</span>' +
            '<select id="dp-pick-cust">' + opts + '</select></label>'
          : '<div class="alert alert-warn">Hələ müştəri yoxdur. Əvvəlcə Müştərilər bölməsindən müştəri yaradın.</div>') +
        (d.total > list.length
          ? '<div class="small muted">İlk ' + list.length + ' müştəri göstərilir. Başqa müştəri üçün Müştərilər bölməsindən açın.</div>'
          : ''),
        [
          { label: 'İmtina', kind: 'outline' },
          { label: 'Davam et', kind: 'primary', onClick: function () {
            var id = $('#dp-pick-cust') ? $('#dp-pick-cust').value : '';
            if (!id) throw new Error('Müştəri seçilməlidir.');
            return api('GET', '/customers/' + id).then(function (c) {
              closeModal();
              depositForm(c, 'DEPOSIT_IN');
            });
          } },
        ]);
    }).catch(function (e) { toast(e.message, 'err'); });
  }

  /** Admin sets the deposit charged per bottle, separately for Bulaq and Filtr. */
  function openDepositSettings() {
    api('GET', '/deposits/settings').then(function (p) {
      openModal('Depozit qiyməti (bir bidon üçün)',
        '<div class="alert alert-info">Bu qiymət yeni depozit qəbul ediləndə məbləği avtomatik hesablayır. ' +
          'Mövcud əməliyyatlar dəyişmir — tarixçə həmişə qorunur.</div>' +
        moneyField('ds-filtered', 'Filtr suyu bidonu (AZN)', String(p.FILTERED ?? 0)) +
        moneyField('ds-spring', 'Bulaq suyu bidonu (AZN)', String(p.SPRING ?? 0)),
        [
          { label: 'Ləğv et', kind: 'outline' },
          { label: 'Yadda saxla', kind: 'primary', onClick: function () {
            return api('PUT', '/deposits/settings', {
              FILTERED: $('#ds-filtered').value.trim() || '0',
              SPRING: $('#ds-spring').value.trim() || '0',
            }).then(function () {
              closeModal();
              toast('Depozit qiyməti yeniləndi.', 'ok');
              navigate('deposits');
            });
          } },
        ]);
    });
  }

  var DEPOSIT_FILTER = { customerId: '', type: '', waterType: '', from: '', to: '' };

  // -------------------------------------------------------- deliveries --
  var DELIVERY_HISTORY_SEARCH = '';

  async function pageDeliveries(view) {
    var url = '/deliveries?pageSize=50';
    var s = $('#del-s') ? $('#del-s').value : '';
    var st = $('#del-status') ? $('#del-status').value : '';
    var cf = $('#del-confirm') ? $('#del-confirm').value : '';
    var debtChecked = $('#del-debt') && $('#del-debt').checked;
    var hs = DELIVERY_HISTORY_SEARCH;
    if (s) url += '&search=' + encodeURIComponent(s);
    if (st) url += '&status=' + st;
    if (cf) url += '&confirmation=' + cf;
    if (debtChecked) url += '&onlyDebts=true';

    var calls = [api('GET', url)];
    if (isAdmin()) {
      var hurl = '/deliveries/price-history?pageSize=50';
      if (hs) hurl += '&search=' + encodeURIComponent(hs);
      calls.push(api('GET', hurl));
    }
    var results = await Promise.all(calls);
    var data = results[0];
    var hist = results[1] || { items: [], total: 0 };

    var rows = data.items.map(function (d) {
      var mt = deliveryMapTarget(d);
      var whereCell = d.destinationType === 'COMPANY'
        ? esc(d.officeName || d.companyName || 'Şirkət') +
          (d.officeAddress ? '<div class="small muted">' + esc(d.officeAddress) + '</div>' : '')
        : 'Ev';
      var customerCell = esc(d.customerName || '—') +
        (d.destinationType === 'HOME' && d.address
          ? '<div class="small muted">' + esc(d.address) + '</div>'
          : '');
      return [
        date(d.deliveredAt),
        esc(WATER[d.waterType] || d.waterType || '—'),
        whereCell,
        customerCell,
        esc(d.workerName || '—'),
        String(d.bottleCount || 0),
        money(d.totalAmount),
        money(d.paidAmount),
        money(d.debtAmount),
        confirmBadge(d),
        statusBadge(d.status),
        '<button class="btn btn-outline btn-sm" data-id="' + d.id + '">Aç</button> ' +
          mapButton(mt[0], mt[1], mt[2], '📍'),
      ];
    });

    var html = '<div class="toolbar">' +
        '<input id="del-s" class="grow" placeholder="Müştəri, ünvan və ya ofis" value="' + esc(s) + '" />' +
        '<select id="del-confirm">' +
          '<option value="">Bütün çatdırılmalar</option>' +
          '<option value="PENDING"' + (cf === 'PENDING' ? ' selected' : '') + '>Təsdiq gözləyən</option>' +
          '<option value="CONFIRMED"' + (cf === 'CONFIRMED' ? ' selected' : '') + '>Təsdiqlənmiş</option>' +
        '</select>' +
        '<select id="del-status"><option value="">Bütün statuslar</option>' +
          '<option value="UNPAID"' + (st === 'UNPAID' ? ' selected' : '') + '>Borc</option>' +
          '<option value="PARTIAL"' + (st === 'PARTIAL' ? ' selected' : '') + '>Qismən ödənilib</option>' +
          '<option value="PAID"' + (st === 'PAID' ? ' selected' : '') + '>Ödənilib</option>' +
        '</select>' +
        '<label class="small nowrap" style="display:flex;align-items:center;gap:5px">' +
          '<input type="checkbox" id="del-debt" style="width:auto"' + (debtChecked ? ' checked' : '') + ' /> yalnız borclar</label>' +
        '<button class="btn btn-secondary" id="del-go">Filtr et</button>' +
        '<div style="flex:1"></div>' +
        '<button class="btn btn-primary" id="add-del">+ Yeni çatdırılma</button>' +
      '</div>' +
      panel('Çatdırılmalar (cəmi ' + data.total + ')', '',
        table([
          { label: 'Tarix' }, { label: 'Su' }, { label: 'Hara' }, { label: 'Müştəri' }, { label: 'İşçi' },
          { label: 'Bidon', num: true }, { label: 'Ümumi', num: true },
          { label: 'Ödənilən', num: true }, { label: 'Borc', num: true },
          { label: 'Təsdiq' }, { label: 'Status' }, { label: '', cls: 'actions' },
        ], rows, 'Çatdırılma yoxdur.'), true);

    if (isAdmin()) {
      var hrows = (hist.items || []).map(function (h) {
        var dl = h.delivery || {};
        var about = esc(dl.customerName || '—') +
          (dl.address ? '<div class="small muted">' + esc(dl.address) + '</div>' : '') +
          '<div class="small muted">İşçi: ' + esc(dl.workerName || '—') + '</div>';
        var who = esc(h.changedByName || '—') +
          (h.changedByRole
            ? ' <span class="badge ' + (h.changedByRole === 'ADMIN' ? 'badge-info' : 'badge-muted') + '">' +
              (h.changedByRole === 'ADMIN' ? 'Administrator' : 'İşçi') + '</span>'
            : '');
        return [
          dateTimeFull(h.changedAt),
          about,
          money(h.oldPrice),
          money(h.newPrice),
          esc(h.reason),
          who,
          '<button class="btn btn-outline btn-sm" data-hdel="' + esc(h.deliveryId) + '">Aç</button>',
        ];
      });
      html += panel('Qiymət dəyişiklikləri (' + hist.total + ')', '',
        '<div class="toolbar">' +
          '<input id="dph-s" class="grow" placeholder="Müştəri, ünvan, işçi və ya səbəb" value="' + esc(hs) + '" />' +
          '<button class="btn btn-secondary" id="dph-go">Axtar</button>' +
          '<div class="small muted">Hər qiymət dəyişikliyi köhnə və yeni qiymət, səbəb, dəyişən şəxs və tarix/saat ilə saxlanılır.</div>' +
        '</div>' +
        table([
          { label: 'Tarix / saat' }, { label: 'Çatdırılma' },
          { label: 'Köhnə', num: true }, { label: 'Yeni', num: true },
          { label: 'Səbəb' }, { label: 'Dəyişən' }, { label: '', cls: 'actions' },
        ], hrows, 'Hələ qiymət dəyişikliyi yoxdur.'), true);
    }

    view.innerHTML = html;

    $('#del-go').addEventListener('click', function () { navigate('deliveries'); });
    $('#del-s').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') navigate('deliveries');
    });
    $('#del-confirm').addEventListener('change', function () { navigate('deliveries'); });
    $$('#view button[data-id]').forEach(function (b) {
      b.addEventListener('click', function () { openDelivery(b.dataset.id); });
    });
    $('#add-del').addEventListener('click', function () { openDelivery(null); });
    if ($('#dph-go')) {
      var applyHistorySearch = function () {
        DELIVERY_HISTORY_SEARCH = $('#dph-s').value.trim();
        navigate('deliveries');
      };
      $('#dph-go').addEventListener('click', applyHistorySearch);
      $('#dph-s').addEventListener('keydown', function (e) {
        if (e.key === 'Enter') applyHistorySearch();
      });
      $$('#view button[data-hdel]').forEach(function (b) {
        b.addEventListener('click', function () { openDelivery(b.dataset.hdel); });
      });
    }
  }

  /**
   * A separate confirmation action: this is the only step that moves bottles
   * out of the worker's balance. Recording a drop and confirming it are two
   * deliberate clicks, so a mistyped row can be cancelled before it ever
   * touches stock.
   */
  function confirmDelivery(id, btn) {
    return api('POST', '/deliveries/' + id + '/confirm', {})
      .then(function () {
        toast('Çatdırılma təsdiqləndi, bidonlar işçinin balansından çıxdı.', 'ok');
        closeModal();
        openDelivery(id);
      });
  }

  /** Admin-only cancellation, with the reason the ledger requires. */
  function cancelDeliveryForm(d) {
    openModal('Çatdırılmanı ləğv et',
      '<div class="alert alert-info">' +
        (d.isConfirmed
          ? 'Bu çatdırılma təsdiqlənib. Ləğv edilərsə bidonlar işçinin balansına qaytarılacaq.'
          : 'Bu çatdırılma hələ təsdiqlənməyib. Ləğv heç bir stok hərəkəti yaratmayacaq.') +
      '</div>' +
      textField('c-reason', 'Ləğv səbəbi', '', {}),
      [
        { label: 'İmtina', kind: 'outline' },
        { label: 'Ləğv et', kind: 'danger', onClick: function () {
          var reason = $('#c-reason').value.trim();
          if (reason.length < 3) throw new Error('Ləğv səbəbi yazılmalıdır (ən azı 3 hərf).');
          return api('POST', '/deliveries/' + d.id + '/cancel', { reason: reason })
            .then(function () {
              closeModal();
              toast('Çatdırılma ləğv edildi.', 'ok');
              navigate('deliveries');
            });
        } },
      ]);
  }

  async function openDelivery(id) {
    if (!id) return newDeliveryForm();
    var d = await api('GET', '/deliveries/' + id);
    var pays = await api('GET', '/payments/delivery/' + id);

    // The endpoint returns the payment ledger array directly (api() already
    // unwrapped `data`), not a paginated `{ items }` page. Reading `.items`
    // made every confirmed delivery look as though it had no payments.
    var paymentRows = Array.isArray(pays) ? pays : (pays.items || []);
    var rows = paymentRows.map(function (p) {
      return [dateTime(p.paidAt), money(p.amount), esc(METHOD[p.method] || p.method),
        p.voidedAt ? '<span class="badge badge-muted">ləğv</span>' : '',
        p.voidedAt ? '' : '<button class="btn btn-outline btn-sm" data-void="' + p.id + '" data-amount="' + esc(String(p.amount)) + '">Ləğv et</button>'];
    });

    var destination = d.destinationType === 'COMPANY'
      ? esc((d.companyName || 'Şirkət') + (d.officeName ? ' — ' + d.officeName : ''))
      : 'Ev';
    // A delivery with no price yet is the normal state for a home drop: the
    // driver does not set prices, so the row stays at 0 until the admin fills
    // it in. Saying so plainly beats showing a confident "0.00 AZN".
    var priceMissing = Number(d.unitPrice) === 0;

    // Only the owning worker or an admin may confirm; only an admin cancels.
    var mine = state.user && state.user.id === d.workerId;
    var canConfirm = d.status !== 'CANCELLED' && !d.isConfirmed && (isAdmin() || mine);

    var confirmLine = d.status === 'CANCELLED'
      ? '<span class="badge badge-muted">ləğv edilib</span>'
      : d.isConfirmed
        ? '<span class="badge badge-paid">Təsdiqləndi</span>' +
          (d.confirmedAt ? ' · ' + dateTime(d.confirmedAt) : '') +
          (d.confirmedByName ? ' · ' + esc(d.confirmedByName) : '')
        : '<span class="badge badge-warn">Gözləyir</span> · stok hələ çıxmayıb';

    var mt = deliveryMapTarget(d);
    var addressLabel = d.destinationType === 'COMPANY'
      ? (d.officeAddress || [d.companyName, d.officeName].filter(Boolean).join(' '))
      : d.address;

    openModal('Çatdırılma · ' + date(d.deliveredAt),
      '<dl class="kv">' +
        '<dt>Müştəri</dt><dd>' + esc(d.customerName || '—') + '</dd>' +
        '<dt>İşçi</dt><dd>' + esc(d.workerName || '—') + '</dd>' +
        '<dt>Su</dt><dd>' + esc(WATER_FULL[d.waterType] || d.waterType) + '</dd>' +
        '<dt>Hara</dt><dd>' + destination + '</dd>' +
        '<dt>Ünvan</dt><dd>' + mapsLink(addressLabel, mt[1], mt[2]) + '</dd>' +
        '<dt>Bidon sayı</dt><dd>' + d.bottleCount + '</dd>' +
        '<dt>Bir bidon</dt><dd>' + (priceMissing ? '<span class="badge badge-warn">qiymət yazılmayıb</span>' : money(d.unitPrice) + ' AZN') + '</dd>' +
        '<dt>Ümumi</dt><dd>' + money(d.totalAmount) + ' AZN</dd>' +
        '<dt>Ödənilən</dt><dd>' + money(d.paidAmount) + ' AZN</dd>' +
        '<dt>Qalıq borc</dt><dd>' + money(d.debtAmount) + ' AZN</dd>' +
        '<dt>Təsdiq</dt><dd>' + confirmLine + '</dd>' +
        (d.confirmationNote ? '<dt>Təsdiq qeydi</dt><dd>' + esc(d.confirmationNote) + '</dd>' : '') +
        '<dt>Status</dt><dd>' + statusBadge(d.status) + '</dd>' +
        (d.note ? '<dt>Qeyd</dt><dd>' + esc(d.note) + '</dd>' : '') +
      '</dl>' +
      (canConfirm
        ? '<div class="alert alert-info">Çatdırılma hələ təsdiqlənməyib. Bidonlar yalnız <strong>Təsdiqlə</strong> düyməsindən sonra işçinin balansından çıxır.</div>'
        : '') +
      '<div class="toolbar" style="margin:0 0 12px">' +
        mapButton(mt[0], mt[1], mt[2], '📍 Google Maps marşrutu') +
        (d.customerPhone
          ? '<a class="btn btn-outline btn-sm" href="tel:' + esc(d.customerPhone) + '">📞 ' + esc(d.customerPhone) + '</a>'
          : '') +
      '</div>' +
      (isAdmin() && d.status !== 'CANCELLED' && !d.isConfirmed
        ? '<div class="alert alert-info">Qiymət və ödəniş təsdiqdən sonra yazılır.</div>'
        : '') +
      (isAdmin() && d.status !== 'CANCELLED' && d.isConfirmed
        ? '<div class="alert alert-info">Qiyməti və alınan pulu siz yazırsınız. Borc avtomatik hesablanır.</div>'
        : '') +
      '<div class="mt">' + table([
        { label: 'Tarix' }, { label: 'Məbləğ', num: true }, { label: 'Üsul' }, { label: '' }, { label: '', cls: 'actions' },
      ], rows, 'Ödəniş yoxdur.') + '</div>' +
      '<div class="mt"><h4 style="margin:0 0 8px">Qiymət tarixçəsi</h4>' +
        table([
          { label: 'Tarix / saat' }, { label: 'Köhnə', num: true }, { label: 'Yeni', num: true },
          { label: 'Səbəb' }, { label: 'Dəyişən' },
        ], (d.priceHistory || []).map(function (h) {
          return [
            dateTimeFull(h.changedAt),
            money(h.oldPrice),
            money(h.newPrice),
            esc(h.reason),
            esc(h.changedByName || '—') +
              (h.changedByRole
                ? ' <span class="badge ' + (h.changedByRole === 'ADMIN' ? 'badge-info' : 'badge-muted') + '">' +
                  (h.changedByRole === 'ADMIN' ? 'Administrator' : 'İşçi') + '</span>'
                : ''),
          ];
        }), 'Qiymət dəyişikliyi yoxdur.') +
      '</div>',
      [
        { label: 'Bağla', kind: 'outline' },
        ...(canConfirm
          ? [{ label: 'Təsdiqlə', kind: 'primary', onClick: function () { return confirmDelivery(d.id); } }]
          : []),
        ...(isAdmin() && d.status !== 'CANCELLED'
          ? [
              { label: 'Faktura', kind: 'outline', onClick: function () { closeModal(); invoice(d); } },
            ]
          : []),
        ...(isAdmin() && d.status !== 'CANCELLED'
          ? [{ label: 'Ləğv et', kind: 'outline', onClick: function () { closeModal(); cancelDeliveryForm(d); } }]
          : []),
        ...(isAdmin() && d.status !== 'CANCELLED' && d.isConfirmed
          ? [{ label: 'Qiymət / ödəniş', kind: 'primary', onClick: function () { closeModal(); deliveryPriceForm(d); } }]
          : []),
        ...(isAdmin() && d.status !== 'CANCELLED' && !d.isConfirmed
          ? [{ label: 'Qiyməti dəyiş', kind: 'primary', onClick: function () { closeModal(); deliveryPriceChangeForm(d); } }]
          : []),
        ...(!isAdmin() && mine && d.status !== 'CANCELLED'
          ? [{ label: 'Qiyməti dəyiş', kind: 'primary', onClick: function () { closeModal(); deliveryPriceChangeForm(d); } }]
          : []),
      ]);

    $$('#modal-body button[data-void]').forEach(function (b) {
      b.addEventListener('click', function () {
        voidPaymentForm(b.dataset.void, b.dataset.amount, id);
      });
    });
  }

  /**
   * Voids one payment after asking for the reason the server requires. A
   * DEPOSIT payment is restored to the customer's deposit by the server in
   * the same transaction, so the dialog says so explicitly.
   */
  function voidPaymentForm(paymentId, amount, deliveryId) {
    openModal('Ödənişi ləğv et',
      '<div class="alert alert-error">' + money(amount) + ' AZN məbləğində ödəniş ləğv ediləcək. ' +
        'Qeyd silinmir, tarixçədə "ləğv edilib" kimi qalır; borc yenidən hesablanır. ' +
        'Ödəniş depozitdən olubsa, məbləğ müştərinin depozitinə qaytarılır.</div>' +
      textField('pay-void-reason', 'Ləğv səbəbi', ''),
      [
        { label: 'İmtina', kind: 'outline', onClick: function () { closeModal(); openDelivery(deliveryId); } },
        { label: 'Ləğv et', kind: 'danger', onClick: function () {
          var reason = $('#pay-void-reason').value.trim();
          if (reason.length < 3) throw new Error('Ləğv səbəbi yazılmalıdır.');
          return api('POST', '/payments/' + paymentId + '/void', { reason: reason }).then(function () {
            toast('Ödəniş ləğv edildi.', 'ok');
            closeModal();
            openDelivery(deliveryId);
          });
        } },
      ]);
  }

  /**
   * Price-only edit for the owning worker (and for an admin before
   * confirmation). The reason is mandatory, and every change is kept in the
   * append-only price history with old/new price, reason, actor and time.
   */
  function deliveryPriceChangeForm(d) {
    var idempotencyKey = idem('delivery-price');
    openModal('Qiyməti dəyiş',
      '<div class="alert alert-info">Hazırkı qiymət: <strong>' + money(d.unitPrice) + ' AZN</strong>' +
        ' · Bidon: <strong>' + Number(d.bottleCount || 0) + '</strong>' +
        ' · Ümumi: <strong>' + money(d.totalAmount) + ' AZN</strong>' +
        ' · Ödənilən: <strong>' + money(d.paidAmount) + ' AZN</strong></div>' +
      moneyField('dp-price', 'Yeni bir bidon qiyməti (AZN)', String(d.unitPrice ?? '0')) +
      textField('dp-reason', 'Dəyişikliyin səbəbi (məcburi, ən azı 3 simvol)', '', { multiline: true }) +
      '<div class="small muted">Köhnə və yeni qiymət, səbəb, dəyişən şəxs və tarix/saat tarixçədə saxlanılır. ' +
        'Yeni ümumi məbləğ artıq ödənilmiş məbləğdən az ola bilməz.</div>',
      [
        { label: 'İmtina', kind: 'outline', onClick: function () { closeModal(); openDelivery(d.id); } },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var price = $('#dp-price').value.trim().replace(',', '.');
          var reason = $('#dp-reason').value.trim();
          if (!/^\d+(\.\d{1,2})?$/.test(price)) throw new Error('Qiymət düzgün yazılmalıdır (məs. 2.50).');
          if (parseFloat(price) === parseFloat(d.unitPrice)) throw new Error('Yeni qiymət mövcud qiymətlə eynidir.');
          var total = Math.round(parseFloat(price) * Number(d.bottleCount || 0) * 100) / 100;
          if (total < parseFloat(d.paidAmount || 0)) {
            throw new Error('Yeni ümumi məbləğ artıq ödənilmiş məbləğdən (' + money(d.paidAmount) + ' AZN) az ola bilməz.');
          }
          if (reason.length < 3) throw new Error('Qiymət dəyişikliyinin səbəbi ən azı 3 simvol olmalıdır.');
          return api('PATCH', '/deliveries/' + d.id + '/price', {
            unitPrice: price,
            reason: reason,
            idempotencyKey: idempotencyKey,
          }).then(function () {
            closeModal();
            toast('Qiymət dəyişdirildi və tarixçəyə yazıldı.', 'ok');
            navigate(state.route || 'deliveries');
            openDelivery(d.id);
          });
        } },
      ]);
  }

  /**
   * Admin-only: set the bottle price and state how much was collected.
   *
   * Both go in one save so the total, the debt and the status are recomputed
   * together; setting a price and then a payment separately would leave a
   * window where the row claims a debt that no longer exists.
   */
  function deliveryPriceForm(d) {
    openModal('Qiymət və ödəniş',
      '<div class="alert alert-info">Qiymət: <strong>' + money(d.unitPrice) + ' AZN</strong>' +
        ' · Ümumi: <strong>' + money(d.totalAmount) + ' AZN</strong>' +
        ' · Ödənilən: <strong>' + money(d.paidAmount) + ' AZN</strong></div>' +
      moneyField('e-price', 'Bir bidonun qiyməti', String(d.unitPrice ?? '0')) +
      moneyField('e-paid', 'Ödənilən məbləğ', String(d.paidAmount ?? '0'), '0 yazsanız tam ödənməmiş qalır') +
      textField('e-reason', 'Səbəb (qiymət dəyişirsə məcburi)', '', { multiline: true }) +
      '<div class="small muted">Qiymət dəyişdikdə köhnə və yeni qiymət, səbəb, dəyişən şəxs və tarix/saat qiymət tarixçəsinə yazılır.</div>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var reason = $('#e-reason').value.trim();
          var price = $('#e-price').value.trim().replace(',', '.');
          var paid = $('#e-paid').value.trim().replace(',', '.') || '0';
          if (!/^\d+(\.\d{1,2})?$/.test(price)) throw new Error('Qiymət düzgün yazılmalıdır (məs. 2.50).');
          if (!/^\d+(\.\d{1,2})?$/.test(paid)) throw new Error('Ödənilən məbləğ düzgün yazılmalıdır (məs. 12.00).');
          if (parseFloat(paid) < 0) throw new Error('Ödənilən məbləğ negativ ola bilməz.');
          var total = parseFloat(price) * d.bottleCount;
          if (parseFloat(paid) > total) {
            throw new Error('Ödənilən məbləğ ümumi məbləğdən (' + money(total) + ') çox ola bilməz.');
          }
          if (parseFloat(price) !== parseFloat(d.unitPrice) && reason.length < 3) {
            throw new Error('Qiymət dəyişikliyinin səbəbi ən azı 3 simvol olmalıdır.');
          }
          return api('PATCH', '/deliveries/' + d.id, {
            unitPrice: price,
            paidAmount: paid,
            reason: reason,
          }).then(function () {
            closeModal();
            toast('Qiymət və ödəniş yazıldı.', 'ok');
            navigate('deliveries');
          });
        } },
      ]);
  }

  /** Printable invoice for one delivery - "faktura kimi çıxır". */
  function invoice(d) {
    var lines = [
      ['Faktura №', String(Date.now()).slice(-8)],
      ['Tarix', dateTime(d.deliveredAt)],
      ['Müştəri', d.customerName || '—'],
      ['Telefon', d.customerPhone || '—'],
      ['Su', WATER_FULL[d.waterType] || d.waterType || '—'],
      ['Hara', d.destinationType === 'COMPANY'
        ? ((d.companyName || 'Şirkət') + (d.officeName ? ' — ' + d.officeName : ''))
        : 'Ev'],
      ['Ünvan', d.address || '—'],
      ['İşçi', d.workerName || '—'],
      ['Bidon sayı', String(d.bottleCount)],
      ['Bir bidon', money(d.unitPrice) + ' AZN'],
      ['ÜMUMİ', money(d.totalAmount) + ' AZN'],
      ['Ödənilən', money(d.paidAmount) + ' AZN'],
      ['Qalıq borc', money(d.debtAmount) + ' AZN'],
      ['Status', d.status === 'PAID' ? 'Ödənilib' : d.status === 'PARTIAL' ? 'Qismən ödənilib' :
        d.status === 'CANCELLED' ? 'Ləğv edilib' : 'Ödənilməyib'],
    ];

    openModal('Faktura',
      '<div class="invoice" id="inv-box">' +
        '<div class="invoice-head">' +
          '<img src="/admin/assets/logo.svg" alt="" width="34" height="34" />' +
          '<div><strong>Farah Su Şirkəti</strong><br /><span class="small muted">Faktura</span></div>' +
        '</div>' +
        '<dl class="kv">' + lines.map(function (l) {
          return '<dt>' + esc(l[0]) + '</dt><dd>' + esc(l[1]) + '</dd>';
        }).join('') + '</dl>' +
      '</div>',
      [
        { label: 'Bağla', kind: 'outline' },
        { label: 'Çap et', kind: 'primary', onClick: function () { window.print(); } },
      ]);
  }


  /**
 * The new-delivery form.
 *
 * A worker records what physically happened - how many bottles, and where -
 * and nothing else. The price and the money collected are the admin's to
 * write, because both were previously typed here by the person carrying the
 * cash, which made the revenue figure unverifiable from the outside.
 *
 * The destination picker cascades: pick "Şirkət" and the company and office
 * selects appear; pick "Ev" and a free-text address appears instead. Only one
 * of the two is ever in the form, so the two can never disagree.
 */
function newDeliveryForm() {
    var companies = [];
    var dest = 'HOME';

    function companyOptions() {
      return companies.map(function (c) {
        return '<option value="' + c.id + '">' + esc(c.name) + '</option>';
      }).join('');
    }

    function officeOptions(companyId) {
      var c = companies.filter(function (x) { return x.id === companyId; })[0];
      if (!c || !c.offices.length) return '<option value="">Bu şirkətdə ofis yoxdur</option>';
      return c.offices.map(function (o) {
        return '<option value="' + o.id + '">' + esc(o.name) + '</option>';
      }).join('');
    }

    /** Which water segment is currently on. */
    function currentWater() {
      var on = $('#n-water-seg .is-on');
      return on ? on.dataset.v : 'FILTERED';
    }

    openModal('Yeni çatdırılma',
      // Su: which water. Everything downstream - the price, the reports - keys
      // off this, so it is asked first and never changes afterwards.
      '<div class="field"><span class="field-label">Su</span>' +
        '<div class="seg" id="n-water-seg">' +
          '<button type="button" class="seg-btn is-on" data-v="FILTERED">Filtr suyu</button>' +
          '<button type="button" class="seg-btn" data-v="SPRING">Bulaq suyu</button>' +
        '</div></div>' +

      // Hara: where it went.
      '<div class="field"><span class="field-label">Hara</span>' +
        '<div class="seg" id="n-dest-seg">' +
          '<button type="button" class="seg-btn is-on" data-v="HOME">Ev</button>' +
          '<button type="button" class="seg-btn" data-v="COMPANY">Şirkət</button>' +
        '</div></div>' +

      '<div id="n-company-wrap" hidden>' +
        '<label class="field"><span class="field-label">Şirkət</span>' +
          '<select id="n-company">' + companyOptions() + '</select></label>' +
        '<label class="field"><span class="field-label">Ofis</span>' +
          '<select id="n-office">' + officeOptions(companies[0] && companies[0].id) + '</select></label>' +
        '<div id="n-office-map" class="small" style="margin:-6px 0 10px"></div>' +
      '</div>' +

      '<label class="field" id="n-addr-wrap"><span class="field-label">Ünvan</span>' +
        '<input id="n-addr" placeholder="Məsələn: Bakı, Xəzər prospekti 12" /></label>' +
      '<div id="n-map" class="small" style="margin:-6px 0 10px"></div>' +

      '<label class="field" id="n-cphone-wrap"><span class="field-label">Telefon</span>' +
        '<input id="n-cphone" placeholder="Müştəri telefonu" /></label>' +

      // The customer is looked up the same way for both destinations.
      '<div id="n-customer-wrap">' +
        '<label class="field"><span class="field-label">Müştəri (ad və ya telefon)</span>' +
        '<input id="n-search" placeholder="Axtar…" /></label>' +
        '<div id="n-results" class="small"></div>' +
        '<div id="n-picked" class="alert alert-ok" hidden></div>' +
        '<label class="field" id="n-manual-wrap"><span class="field-label">Və ya yeni müştəri adı</span>' +
        '<input id="n-name" /></label>' +
      '</div>' +

      // An admin may record a drop on a worker's behalf. Choosing the worker
      // here is what makes the row appear in that worker's own list, where they
      // can open the address and confirm the handover.
      (isAdmin()
        ? '<label class="field"><span class="field-label">İşçi (bu çatdırılmanı görəcək)</span>' +
          '<select id="n-worker"><option value="">— Özüm qeyd edirəm (admin) —</option></select>' +
          '<span class="field-label" style="margin-top:4px">Seçilən işçi çatdırılmanı öz panelində görəcək və təsdiqləyə biləcək.</span>' +
          '</label>'
        : '') +

      moneyField('n-count', 'Bidon sayı', '') +
      dateField(),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var count = parseInt($('#n-count').value, 10) || 0;
          if (!count || count < 1) throw new Error('Bidon sayı ən azı 1 olmalıdır.');

          if (dest === 'COMPANY') {
            if (!$('#n-company').value || !$('#n-office').value) {
              throw new Error('Şirkət və ofis seçilməlidir.');
            }
          } else {
            if ($('#n-addr').value.trim().length < 3) {
              throw new Error('Evə çatdırılmada ünvan yazılmalıdır.');
            }
            var pickedCheck = $('#n-picked').dataset.id;
            var custNameCheck = $('#n-name').value.trim() || $('#n-search').value.trim();
            if (!pickedCheck && custNameCheck.length < 2) {
              throw new Error('Müştərinin adını yazın və ya axtarışdan seçin.');
            }
          }

          var picked = dest === 'COMPANY' ? '' : ($('#n-picked').dataset.id || '');
          var custName = dest === 'COMPANY'
            ? undefined
            : (picked ? undefined : ($('#n-name').value.trim() || $('#n-search').value.trim() || undefined));

          // The field reads DD.MM.YYYY. An empty or impossible one is refused
          // here rather than sent on, because a delivery filed under a month that
          // does not exist is worse than no delivery.
          var day = parseAzerbaijaniDate($('#n-date').value);
          if (!day) throw new Error('Tarix GG.AA.İLİ formatında yazılmalıdır (məsələn ' + date(dayOffsetIso(0)) + ').');
          if (day > dayOffsetIso(0)) throw new Error('Çatdırılma tarixi gələcəkdə ola bilməz.');

          // "Today" must be recorded at the moment of saving, not at noon UTC.
          // Before 16:00 Baku, noon UTC is still ahead of the server clock, so
          // the backend rightly rejects it as a future delivery. Leaving the
          // field empty lets the server stamp the exact second. Backdated days
          // keep noon UTC so the Baku calendar day never shifts.
          var deliveredAt = day === dayOffsetIso(0) ? undefined : day + 'T12:00:00.000Z';

          return api('POST', '/deliveries', {
            customerId: picked || undefined,
            customerName: custName,
            contactPhone: dest === 'HOME' ? ($('#n-cphone').value.trim() || undefined) : undefined,
            waterType: currentWater(),
            destinationType: dest,
            companyId: dest === 'COMPANY' ? ($('#n-company').value || undefined) : undefined,
            officeId: dest === 'COMPANY' ? ($('#n-office').value || undefined) : undefined,
            address: dest === 'HOME' ? $('#n-addr').value.trim() : undefined,
            bottleCount: count,
            // Only an admin can assign the row to someone else; a worker's
            // delivery is always their own, and the server enforces that.
            workerId: isAdmin() && $('#n-worker') && $('#n-worker').value
              ? $('#n-worker').value
              : undefined,
            deliveredAt: deliveredAt,
            idempotencyKey: idem('d'),
          }).then(function (created) {
            closeModal();
            toast('Çatdırılma qeydə alındı. Bidonlar hələ stokdan çıxmayıb.', 'ok');
            // Land on the row itself so the confirmation is one deliberate
            // tap away, instead of buried in the list after a save.
            if (created && created.id) openDelivery(created.id);
            else navigate('deliveries');
          });
        } },
      ]);

    // Segment buttons carry their value in a hidden input so the submit path
    // reads one place rather than tracking which button is "on" in a variable.
    $('#n-water-seg').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (!b) return;
      $$('#n-water-seg .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
    });
    $('#n-dest-seg').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (!b) return;
      $$('#n-dest-seg .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      dest = b.dataset.v;
      $('#n-company-wrap').hidden = dest !== 'COMPANY';
      $('#n-addr-wrap').hidden = dest !== 'HOME';
      // A company delivery names a company, not a person. Showing a customer
      // picker there would invite a name that contradicts the office.
      $('#n-customer-wrap').hidden = dest === 'COMPANY';
    });

    function officeMapLine() {
      var el = $('#n-office-map');
      if (!el) return;
      var cid = $('#n-company').value;
      var oid = $('#n-office') ? $('#n-office').value : '';
      var c = companies.filter(function (x) { return x.id === cid; })[0];
      var o = c && c.offices.filter(function (x) { return x.id === oid; })[0];
      if (!c || !o) { el.innerHTML = ''; return; }
      var label = c.name + (o.name === 'Baş ofis' ? '' : ' — ' + o.name);
      el.innerHTML = '<a target="_blank" rel="noopener" href="' + officeMapsUrl(c.name, o) + '">' +
        '📍 ' + esc(label) + ' — Google Maps-də aç</a>';
    }

    $('#n-company').addEventListener('change', function () {
      $('#n-office').innerHTML = officeOptions(this.value);
      officeMapLine();
    });
    $('#n-office').addEventListener('change', officeMapLine);
    officeMapLine();

    // One tap for today, or for either of the two days before it. The chosen
    // button is filled, so the date on screen is never a guess.
    function setDay(iso) {
      $('#n-date').value = date(iso);
      if ($('#n-date-picker')) $('#n-date-picker').value = iso;
      $$('#n-day-chips .btn').forEach(function (x) {
        x.classList.toggle('is-on', x.dataset.day === iso);
      });
      $('#n-date-note').textContent = iso === dayOffsetIso(0)
        ? 'Bu gün'
        : dayRelativeName(iso) + ' · ' + date(iso);
    }
    $('#n-day-chips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-day]');
      if (!b) return;
      setDay(b.dataset.day);
    });
    $('#n-cal-btn').addEventListener('click', function () {
      var picker = $('#n-date-picker');
      if (!picker) return;
      if (typeof picker.showPicker === 'function') {
        picker.showPicker();
      } else {
        picker.focus();
      }
    });
    $('#n-date-picker').addEventListener('change', function () {
      if (this.value) setDay(this.value);
    });
    $('#n-date').addEventListener('input', function () {
      var iso = parseAzerbaijaniDate(this.value);
      if (iso && $('#n-date-picker')) $('#n-date-picker').value = iso;
      $$('#n-day-chips .btn').forEach(function (x) {
        x.classList.toggle('is-on', iso !== '' && x.dataset.day === iso);
      });
      $('#n-date-note').textContent = iso
        ? (iso === dayOffsetIso(0) ? 'Bu gün · ' + date(iso) : dayRelativeName(iso) + ' · ' + date(iso))
        : 'GG.AA.İLİ formatında yaz';
    });
    setDay(dayOffsetIso(0));

    var timer = null;
    function refreshNewMap(addr, lat, lng) {
      var el = $('#n-map');
      if (!el) return;
      var a = addr !== undefined ? addr : $('#n-addr').value.trim();
      var la = lat !== undefined ? lat : ($('#n-picked').dataset.lat || null);
      var ln = lng !== undefined ? lng : ($('#n-picked').dataset.lng || null);
      el.innerHTML = mapsQuery(a, la, ln)
        ? '<a target="_blank" rel="noopener" href="' + mapsRouteUrl(a, la, ln) + '">📍 Bu ünvanı xəritədə aç</a>'
        : '';
    }
    $('#n-addr').addEventListener('input', function () { refreshNewMap(); });

    $('#n-search').addEventListener('input', function (e) {
      var v = e.target.value.trim();
      clearTimeout(timer);
      if (v.length < 2) { $('#n-results').innerHTML = ''; return; }
      timer = setTimeout(function () {
        api('GET', '/customers?search=' + encodeURIComponent(v) + '&pageSize=6')
          .then(function (d) {
            $('#n-results').innerHTML = d.items.length
              ? d.items.map(function (c) {
                  return '<div><a href="#" data-cid="' + c.id + '" data-cname="' + esc(c.name) +
                    '" data-caddr="' + esc(c.address || '') + '" data-cphone="' + esc(c.phone || '') +
                    '" data-clat="' + (c.latitude == null ? '' : c.latitude) +
                    '" data-clng="' + (c.longitude == null ? '' : c.longitude) +
                    '" style="display:block;padding:5px 0">' + esc(c.name) +
                    (c.phone ? ' · ' + esc(c.phone) : '') + '</a></div>';
                }).join('')
              : '<span class="muted">Tapılmadı — aşağıda yeni müştəri yazın.</span>';
            $$('#n-results a').forEach(function (a) {
              a.addEventListener('click', function (ev) {
                ev.preventDefault();
                $('#n-picked').hidden = false;
                $('#n-picked').dataset.id = a.dataset.cid;
                $('#n-picked').innerHTML = 'Seçilib: <strong>' + esc(a.dataset.cname) + '</strong>';
                $('#n-manual-wrap').hidden = true;
                $('#n-results').innerHTML = '';
                $('#n-search').value = '';
                // Avtomatik doldur: seçilmiş müştərinin ünvan və telefonu forma gedir.
                if (a.dataset.caddr) $('#n-addr').value = a.dataset.caddr;
                if (a.dataset.cphone) {
                  var ph = $('#n-cphone');
                  if (ph) ph.value = a.dataset.cphone;
                }
                $('#n-picked').dataset.lat = a.dataset.clat || '';
                $('#n-picked').dataset.lng = a.dataset.clng || '';
                refreshNewMap(a.dataset.caddr, a.dataset.clat || null, a.dataset.clng || null);
              });
            });
          })
          .catch(function () {});
      }, 250);
    });

    // The picker needs the company list before the form can offer any choice,
    // and failing to load it must say so rather than leave empty selects.
    api('GET', '/companies')
      .then(function (rows) {
        companies = rows;
        if (!companies.length) {
          $('#n-company').innerHTML = '<option value="">Şirkət yoxdur</option>';
          $('#n-office').innerHTML = '';
          return;
        }
        $('#n-company').innerHTML = companyOptions();
        $('#n-office').innerHTML = officeOptions(companies[0].id);
        officeMapLine();
      })
      .catch(function (e) {
        $('#n-company').innerHTML = '<option value="">Yüklənə bilmədi</option>';
        toast(e.message, 'err');
      });

    // Admin-only: who will see and confirm this delivery. Loaded after the form
    // is open so a slow worker list never blocks the destination picker.
    if (isAdmin()) {
      api('GET', '/users?pageSize=100&isActive=true')
        .then(function (d) {
          var sel = $('#n-worker');
          if (!sel) return;
          var list = d.items || [];
          sel.innerHTML = '<option value="">— Özüm qeyd edirəm (admin) —</option>' +
            (list.length
              ? list.map(function (u) {
                  return '<option value="' + u.id + '">' + esc(u.fullName) + ' · ' + esc(u.username) + '</option>';
                }).join('')
              : '<option value="" disabled>Aktiv işçi yoxdur</option>');
        })
        .catch(function () {
          var sel = $('#n-worker');
          if (sel) sel.innerHTML = '<option value="">İşçi siyahısı yüklənmədi</option>';
        });
    }
  }

  // ------------------------------------------------------------ orders --
  function orderStatusBadge(s) {
    var st = ORDER_STATUS[s] || { label: s || '—', cls: 'badge-muted' };
    return '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>';
  }

  /**
   * Where the map button for an order points.
   *
   * The order keeps its own address/pin snapshot. A company order uses its
   * branch, exactly like a company delivery, so a pin saved on the office is
   * what the driver navigates to.
   */
  function orderMapTarget(o) {
    if (o.destinationType === 'COMPANY') {
      var label = [o.companyName, o.officeName].filter(Boolean).join(' ');
      return [o.officeAddress || (label ? label + ', Bakı' : ''), o.officeLatitude, o.officeLongitude];
    }
    return [o.address, o.latitude, o.longitude];
  }

  function orderLocationCell(o) {
    if (o.destinationType === 'COMPANY') {
      return '<strong>' + esc(o.officeName || 'Şirkət ofisi') + '</strong>' +
        (o.companyName ? '<div class="small muted">' + esc(o.companyName) + '</div>' : '') +
        (o.officeAddress ? '<div class="small muted">' + esc(o.officeAddress) + '</div>' : '');
    }
    return 'Ev' + (o.address ? '<div class="small muted">' + esc(o.address) + '</div>' : '');
  }

  /**
   * The shared request list.
   *
   * An admin writes where water is wanted; every worker sees the pending rows
   * (so whoever is closest can take one) and, after delivering, only their own
   * history. The server enforces that split, this page just paints it.
   */
  async function pageOrders(view) {
    var s = $('#ord-s') ? $('#ord-s').value.trim() : '';
    var st = $('#ord-status') ? $('#ord-status').value : '';
    var url = '/orders?pageSize=100';
    if (s) url += '&search=' + encodeURIComponent(s);
    if (st) url += '&status=' + st;

    var data = await api('GET', url);

    var rows = data.items.map(function (o) {
      var mt = orderMapTarget(o);
      var confirmCell = o.status === 'DELIVERED'
        ? (o.deliveryConfirmedAt
            ? '<span class="badge badge-paid">Təsdiqləndi</span>'
            : '<span class="badge badge-warn">Stok gözləyir</span>')
        : '—';
      var actions =
        '<button class="btn btn-outline btn-sm" data-order-open="' + o.id + '">Aç</button> ' +
        mapButton(mt[0], mt[1], mt[2], '📍');
      if (o.status === 'PENDING') {
        actions += ' <button class="btn btn-primary btn-sm" data-order-fulfil="' + o.id + '">Çatdırdım</button>';
        if (isAdmin()) {
          actions += ' <button class="btn btn-outline btn-sm" data-order-cancel="' + o.id + '">Ləğv et</button>';
        }
      }
      return [
        date(o.requestedAt) +
          '<div class="small muted">' + esc(dateTime(o.requestedAt).slice(11)) + '</div>',
        orderLocationCell(o),
        esc(o.customerName || '—') +
          (o.contactPhone ? '<div class="small muted">' + esc(o.contactPhone) + '</div>' : ''),
        esc(WATER[o.waterType] || o.waterType || '—'),
        String(o.bottleCount || 0) +
          (o.useDeposit
            ? '<div class="small muted">depozit' +
              (Number(o.depositApplied || 0) > 0 ? ': ' + money(o.depositApplied) + ' AZN' : ' planı') +
              '</div>'
            : ''),
        orderStatusBadge(o.status),
        confirmCell,
        esc(o.deliveredByName || '—') +
          (o.deliveredAt ? '<div class="small muted">' + dateTime(o.deliveredAt) + '</div>' : ''),
        actions,
      ];
    });

    view.innerHTML =
      '<div class="toolbar">' +
        '<input id="ord-s" class="grow" placeholder="Müştəri, ünvan, telefon, şirkət, ofis" value="' + esc(s) + '" />' +
        '<select id="ord-status">' +
          '<option value="">Bütün sifarişlər</option>' +
          '<option value="PENDING"' + (st === 'PENDING' ? ' selected' : '') + '>Gözləyən</option>' +
          '<option value="DELIVERED"' + (st === 'DELIVERED' ? ' selected' : '') + '>' +
            (isAdmin() ? 'Çatdırılan' : 'Mənim çatdırdıqlarım') + '</option>' +
          (isAdmin() ? '<option value="CANCELLED"' + (st === 'CANCELLED' ? ' selected' : '') + '>Ləğv edilən</option>' : '') +
        '</select>' +
        '<button class="btn btn-secondary" id="ord-go">Filtr et</button>' +
        '<div style="flex:1"></div>' +
        (isAdmin() ? '<button class="btn btn-primary" id="ord-add">+ Yeni sifariş</button>' : '') +
      '</div>' +
      (isAdmin()
        ? '<div class="alert alert-info small">Admin sifarişi ünvanı ilə birlikdə yazır. İşçi öz panelində ' +
          'gözləyən sifarişləri görür və “Çatdırdım” düyməsi ilə çatdırılmaya çevirir.</div>'
        : '<div class="alert alert-info small">Gözləyən bütün sifarişlər burada görünür. Çatdırdıqda ' +
          '“Çatdırdım” düyməsini basın — sifariş avtomatik çatdırılmaya düşəcək və admin görəcək.</div>') +
      panel('Sifarişlər (cəmi ' + data.total + ')', '',
        table([
          { label: 'Tarix' }, { label: 'Hara' }, { label: 'Müştəri' }, { label: 'Su' },
          { label: 'Bidon', num: true }, { label: 'Status' }, { label: 'Stok təsdiqi' },
          { label: 'Çatdıran' }, { label: '', cls: 'actions' },
        ], rows, st === 'PENDING' ? 'Gözləyən sifariş yoxdur.' : 'Sifariş yoxdur.'), true);

    $('#ord-go').addEventListener('click', function () { navigate('orders'); });
    $('#ord-s').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') navigate('orders');
    });
    $('#ord-status').addEventListener('change', function () { navigate('orders'); });
    if ($('#ord-add')) $('#ord-add').addEventListener('click', openOrderForm);

    var byId = {};
    data.items.forEach(function (o) { byId[o.id] = o; });

    $$('#view [data-order-open]').forEach(function (b) {
      b.addEventListener('click', function () { openOrder(byId[b.dataset.orderOpen]); });
    });
    $$('#view [data-order-fulfil]').forEach(function (b) {
      b.addEventListener('click', function () { orderFulfilForm(byId[b.dataset.orderFulfil]); });
    });
    $$('#view [data-order-cancel]').forEach(function (b) {
      b.addEventListener('click', function () { orderCancelForm(byId[b.dataset.orderCancel]); });
    });
  }

  /** Order details: location, what was asked, who took it and where it went. */
  function openOrder(o) {
    if (!o) return;
    var mt = orderMapTarget(o);
    var addressLabel = o.destinationType === 'COMPANY'
      ? (o.officeAddress || [o.companyName, o.officeName].filter(Boolean).join(' '))
      : o.address;
    var statusLine = orderStatusBadge(o.status);
    if (o.status === 'DELIVERED') {
      statusLine += ' · ' + (o.deliveryConfirmedAt
        ? '<span class="badge badge-paid">stok təsdiqləndi</span>'
        : '<span class="badge badge-warn">stok təsdiqi gözləyir</span>');
    }
    var canFulfil = o.status === 'PENDING';

    openModal('Sifariş · ' + dateTime(o.requestedAt),
      '<dl class="kv">' +
        '<dt>Müştəri</dt><dd>' + esc(o.customerName || '—') + '</dd>' +
        (o.contactPhone ? '<dt>Telefon</dt><dd>' + esc(o.contactPhone) + '</dd>' : '') +
        '<dt>Hara</dt><dd>' + (o.destinationType === 'COMPANY'
          ? esc([o.companyName, o.officeName].filter(Boolean).join(' — '))
          : 'Ev') + '</dd>' +
        '<dt>Ünvan</dt><dd>' + mapsLink(addressLabel, mt[1], mt[2]) + '</dd>' +
        '<dt>Su</dt><dd>' + esc(WATER_FULL[o.waterType] || o.waterType) + '</dd>' +
        '<dt>Bidon sayı</dt><dd>' + o.bottleCount + '</dd>' +
        (o.useDeposit || Number(o.depositApplied || 0) > 0
          ? '<dt>Depozit</dt><dd>' +
            (Number(o.depositApplied || 0) > 0
              ? '<span class="badge badge-paid">Depozitdən ' + money(o.depositApplied) + ' AZN ödənildi</span>'
              : o.status === 'PENDING'
                ? 'Çatdırılanda müştərinin depozitindən istifadə olunacaq'
                : o.status === 'DELIVERED' && !o.deliveryConfirmedAt
                  ? 'Stok təsdiqindən sonra depozitdən istifadə olunacaq'
                  : o.status === 'DELIVERED'
                    ? 'Depozitdən istifadə mümkün olmadı (depozit yoxdur və ya borc ödənilib)'
                    : 'İstifadə olunmadı') +
            '</dd>'
          : '') +
        '<dt>Status</dt><dd>' + statusLine + '</dd>' +
        '<dt>Sifarışı yazan</dt><dd>' + esc(o.createdByName || '—') + '</dd>' +
        (o.deliveredByName
          ? '<dt>Çatdıran</dt><dd>' + esc(o.deliveredByName) +
            (o.deliveredAt ? ' · ' + dateTime(o.deliveredAt) : '') + '</dd>'
          : '') +
        (o.deliveryId
          ? '<dt>Çatdırılma</dt><dd><button class="btn btn-outline btn-sm" data-order-delivery="' +
            o.deliveryId + '">Çatdırılmanı aç</button></dd>'
          : '') +
        (o.cancelReason ? '<dt>Ləğv səbəbi</dt><dd>' + esc(o.cancelReason) + '</dd>' : '') +
        (o.note ? '<dt>Qeyd</dt><dd>' + esc(o.note) + '</dd>' : '') +
      '</dl>' +
      (canFulfil
        ? '<div class="alert alert-info">Bu sifariş hələ çatdırılmayıb. “Çatdırdım” düyməsi normal ' +
          'çatdırılma yaradır; bidonlar stokdan da çıxarılır.</div>'
        : '') +
      '<div class="toolbar" style="margin:0 0 12px">' +
        mapButton(mt[0], mt[1], mt[2], '📍 Google Maps marşrutu') +
        (o.contactPhone
          ? '<a class="btn btn-outline btn-sm" href="tel:' + esc(o.contactPhone) + '">📞 ' + esc(o.contactPhone) + '</a>'
          : '') +
      '</div>',
      [
        { label: 'Bağla', kind: 'outline' },
        ...(canFulfil
          ? [{ label: 'Çatdırdım', kind: 'primary', onClick: function () { closeModal(); orderFulfilForm(o); } }]
          : []),
        ...(isAdmin() && canFulfil
          ? [{ label: 'Ləğv et', kind: 'outline', onClick: function () { closeModal(); orderCancelForm(o); } }]
          : []),
      ]);

    var dlink = $('#modal-body [data-order-delivery]');
    if (dlink) {
      dlink.addEventListener('click', function () {
        closeModal();
        openDelivery(dlink.dataset.orderDelivery);
      });
    }
  }

  /**
   * "I have delivered it."
   *
   * The count is editable because the driver may have handed over a different
   * number than requested. One tap creates the delivery, and the server tries
   * to confirm its stock in the same request; if the worker has no bottles
   * issued yet the delivery is still saved, and the row says so instead of
   * pretending nothing happened.
   */
  function orderFulfilForm(o) {
    if (!o) return;
    var mt = orderMapTarget(o);
    var addressLabel = o.destinationType === 'COMPANY'
      ? (o.officeAddress || [o.companyName, o.officeName].filter(Boolean).join(' '))
      : o.address;
    openModal('Sifarişi çatdır',
      '<dl class="kv">' +
        '<dt>Müştəri</dt><dd>' + esc(o.customerName || '—') + '</dd>' +
        '<dt>Ünvan</dt><dd>' + mapsLink(addressLabel, mt[1], mt[2]) + '</dd>' +
        '<dt>Su</dt><dd>' + esc(WATER_FULL[o.waterType] || o.waterType) + '</dd>' +
        '<dt>Sifariş</dt><dd>' + o.bottleCount + ' bidon</dd>' +
      '</dl>' +
      '<div class="alert alert-info">Təsdiqədək bidonlar sizin balansınızdan çıxmır. ' +
        '“Çatdırdım” basdıqda sifariş çatdırılmaya çevrilir və admin bunu dərhal görür.</div>' +
      moneyField('of-count', 'Çatdırılan bidon sayı', String(o.bottleCount)) +
      textField('of-note', 'Qeyd (istəyə bağlı)', o.note || '', { multiline: true }),
      [
        { label: 'İmtina', kind: 'outline' },
        { label: 'Çatdırdım', kind: 'primary', onClick: function () {
          var count = parseInt($('#of-count').value, 10) || 0;
          if (count < 1) throw new Error('Bidon sayı ən azı 1 olmalıdır.');
          return api('POST', '/orders/' + o.id + '/fulfill', {
            bottleCount: count,
            note: $('#of-note').value.trim() || undefined,
          }).then(function (r) {
            closeModal();
            var dep = Number(r && r.depositApplied ? r.depositApplied : 0);
            var depMsg = dep > 0 ? ' Depozitdən ' + money(dep) + ' AZN ödənildi.' : '';
            if (r && r.confirmed) {
              toast('Sifariş çatdırıldı, çatdırılma yaradıldı və bidonlar stokdan çıxdı.' + depMsg, 'ok');
            } else {
              toast('Sifariş çatdırıldı və adminə göründü. Stok təsdiqi gözləyir' +
                (r && r.confirmError ? ': ' + r.confirmError : '.') +
                (dep > 0 ? depMsg : ' Depozit stok təsdiqindən sonra avtomatik istifadə olunacaq.'), 'ok');
            }
            navigate('orders');
          });
        } },
      ]);
  }

  /** Admin only: withdraw a request that nobody has delivered yet. */
  function orderCancelForm(o) {
    if (!o) return;
    openModal('Sifarişi ləğv et',
      '<div class="alert alert-info">' + esc(o.customerName || 'Sifariş') + ' üçün ' +
        o.bottleCount + ' bidon ' + esc(WATER_FULL[o.waterType] || o.waterType) +
        ' sifarişi ləğv ediləcək. Bu, artıq yaradılmış çatdırılmaya toxunmur.</div>' +
      textField('oc-reason', 'Ləğv səbəbi', ''),
      [
        { label: 'İmtina', kind: 'outline' },
        { label: 'Ləğv et', kind: 'danger', onClick: function () {
          var reason = $('#oc-reason').value.trim();
          if (reason.length < 3) throw new Error('Ləğv səbəbi yazılmalıdır (ən azı 3 hərf).');
          return api('POST', '/orders/' + o.id + '/cancel', { reason: reason })
            .then(function () {
              closeModal();
              toast('Sifariş ləğv edildi.', 'ok');
              navigate('orders');
            });
        } },
      ]);
  }

  /**
   * Admin-only order form: who/where, which water and how many bottles.
   *
   * Home orders accept a customer lookup (which fills the address and pin) or a
   * free-typed name. Company orders pick a company and office, and the office's
   * saved address/pin is what the worker will navigate to.
   */
  function openOrderForm() {
    var companies = [];
    var dest = 'HOME';
    var pickedCustomer = null;

    function companyOptions() {
      return companies.map(function (c) {
        return '<option value="' + c.id + '">' + esc(c.name) + '</option>';
      }).join('');
    }

    function officeOptions(companyId) {
      var c = companies.filter(function (x) { return x.id === companyId; })[0];
      if (!c || !c.offices.length) return '<option value="">Bu şirkətdə ofis yoxdur</option>';
      return c.offices.map(function (o) {
        return '<option value="' + o.id + '">' + esc(o.name) + '</option>';
      }).join('');
    }

    function currentWater() {
      var on = $('#of-water-seg .is-on');
      return on ? on.dataset.v : 'FILTERED';
    }

    // The customer's deposit is per water type. Show both buckets and offer the
    // "use deposit" checkbox only when the selected water actually has money.
    function renderDepositBox() {
      var box = $('#of-deposit');
      if (!box) return;
      if (!pickedCustomer) { box.innerHTML = ''; return; }
      var by = pickedCustomer.depositByType || {};
      var f = by.FILTERED || { balance: 0, bottleBalance: 0 };
      var s = by.SPRING || { balance: 0, bottleBalance: 0 };
      var w = currentWater();
      var bal = by[w] || { balance: 0, bottleBalance: 0 };
      var html = '<div class="alert alert-info small">Müştərinin depoziti — Filtr: <strong>' +
        money(f.balance) + ' AZN / ' + f.bottleBalance + ' bidon</strong> · Bulaq: <strong>' +
        money(s.balance) + ' AZN / ' + s.bottleBalance + ' bidon</strong></div>';
      if (Number(bal.balance) > 0) {
        html += '<label style="display:flex;gap:8px;align-items:flex-start;margin:0 0 6px">' +
          '<input type="checkbox" id="of-use-deposit" style="margin-top:3px" />' +
          '<span>Sifarişi <strong>' + esc(WATER_FULL[w]) + '</strong> depozitindən ödə (' +
            money(bal.balance) + ' AZN mövcuddur)</span></label>' +
          '<div class="small muted" style="margin:0 0 10px">Çatdırılma təsdiqlənəndə depozitdən avtomatik çıxılacaq. ' +
            'Depozit məbləğdən azdırsa, qalıq borc kimi qalır; depozit mənfi ola bilməz.</div>';
      } else {
        html += '<div class="small muted" style="margin:0 0 10px">' + esc(WATER_FULL[w]) +
          ' depoziti yoxdur (' + money(bal.balance) + ' AZN). Başqa su növü seçə bilərsiniz.</div>';
      }
      box.innerHTML = html;
    }

    function refreshOrderDeposit(cid) {
      var box = $('#of-deposit');
      pickedCustomer = null;
      if (box) box.innerHTML = '';
      if (!cid) return;
      api('GET', '/customers/' + cid).then(function (c) {
        pickedCustomer = c;
        renderDepositBox();
      }).catch(function () { pickedCustomer = null; });
    }

    openModal('Yeni sifariş',
      '<div class="field"><span class="field-label">Su</span>' +
        '<div class="seg" id="of-water-seg">' +
          '<button type="button" class="seg-btn is-on" data-v="FILTERED">Filtr suyu</button>' +
          '<button type="button" class="seg-btn" data-v="SPRING">Bulaq suyu</button>' +
        '</div></div>' +

      '<div class="field"><span class="field-label">Hara</span>' +
        '<div class="seg" id="of-dest-seg">' +
          '<button type="button" class="seg-btn is-on" data-v="HOME">Ev</button>' +
          '<button type="button" class="seg-btn" data-v="COMPANY">Şirkət</button>' +
        '</div></div>' +

      '<div id="of-company-wrap" hidden>' +
        '<label class="field"><span class="field-label">Şirkət</span>' +
          '<select id="of-company">' + companyOptions() + '</select></label>' +
        '<label class="field"><span class="field-label">Ofis</span>' +
          '<select id="of-office">' + officeOptions(companies[0] && companies[0].id) + '</select></label>' +
        '<div id="of-office-map" class="small" style="margin:-6px 0 10px"></div>' +
      '</div>' +

      '<div id="of-home-wrap">' +
        '<label class="field"><span class="field-label">Müştəri axtarışı (ad və ya telefon)</span>' +
          '<input id="of-search" placeholder="Axtar…" /></label>' +
        '<div id="of-results" class="small"></div>' +
        '<div id="of-picked" class="alert alert-ok" hidden></div>' +
        textField('of-name', 'Müştərinin adı', '') +
        textField('of-addr', 'Ünvan', '', { multiline: true }) +
        textField('of-phone', 'Telefon (istəyə bağlı)', '') +
        '<div class="toolbar" style="margin:0 0 10px">' +
          '<div class="grow">' + textField('of-lat', 'En dairəsi (istəyə bağlı)', '') + '</div>' +
          '<div class="grow">' + textField('of-lng', 'Uzunluq (istəyə bağlı)', '') + '</div>' +
        '</div>' +
        '<div id="of-map" class="small" style="margin:-6px 0 10px"></div>' +
        '<div id="of-deposit"></div>' +
      '</div>' +

      moneyField('of-qty', 'Bidon sayı', '') +
      textField('of-order-note', 'Qeyd (istəyə bağlı)', '', { multiline: true }),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Sifarişi yarat', kind: 'primary', onClick: function () {
          var count = parseInt($('#of-qty').value, 10) || 0;
          if (count < 1) throw new Error('Bidon sayı ən azı 1 olmalıdır.');

          var body = {
            destinationType: dest,
            waterType: currentWater(),
            bottleCount: count,
            note: $('#of-order-note').value.trim() || undefined,
          };

          if (dest === 'COMPANY') {
            body.companyId = $('#of-company').value || undefined;
            body.officeId = $('#of-office').value || undefined;
            if (!body.companyId || !body.officeId) {
              throw new Error('Şirkət və ofis seçilməlidir.');
            }
          } else {
            var picked = $('#of-picked').dataset.id || '';
            var name = $('#of-name').value.trim();
            var addr = $('#of-addr').value.trim();
            if (addr.length < 3) throw new Error('Ünvan yazılmalıdır (ən azı 3 simvol).');
            if (!picked && name.length < 2) {
              throw new Error('Müştərinin adını yazın və ya axtarışdan seçin.');
            }
            body.customerId = picked || undefined;
            body.customerName = name || undefined;
            body.address = addr;
            body.contactPhone = $('#of-phone').value.trim() || undefined;
            if (picked && $('#of-use-deposit') && $('#of-use-deposit').checked) {
              body.useDeposit = true;
            }

            var lat = $('#of-lat').value.trim();
            var lng = $('#of-lng').value.trim();
            if ((lat === '') !== (lng === '')) {
              throw new Error('Xəritə nöqtəsi üçün həm en, həm də uzunluq yazılmalıdır.');
            }
            if (lat !== '') {
              if (isNaN(Number(lat)) || isNaN(Number(lng))) {
                throw new Error('Xəritə nöqtəsi rəqəmlərlə yazılmalıdır.');
              }
              body.latitude = Number(lat);
              body.longitude = Number(lng);
            }
          }

          return api('POST', '/orders', body).then(function () {
            closeModal();
            toast('Sifariş yaradıldı. İşçilər artıq onu görür.', 'ok');
            navigate('orders');
          });
        } },
      ]);

    $('#of-water-seg').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (!b) return;
      $$('#of-water-seg .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      renderDepositBox();
    });
    $('#of-dest-seg').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (!b) return;
      $$('#of-dest-seg .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      dest = b.dataset.v;
      $('#of-company-wrap').hidden = dest !== 'COMPANY';
      $('#of-home-wrap').hidden = dest !== 'HOME';
    });

    function officeMapLine() {
      var el = $('#of-office-map');
      if (!el) return;
      var cid = $('#of-company').value;
      var oid = $('#of-office') ? $('#of-office').value : '';
      var c = companies.filter(function (x) { return x.id === cid; })[0];
      var o = c && c.offices.filter(function (x) { return x.id === oid; })[0];
      if (!c || !o) { el.innerHTML = ''; return; }
      var label = c.name + (o.name === 'Baş ofis' ? '' : ' — ' + o.name);
      el.innerHTML = '<a target="_blank" rel="noopener" href="' + officeMapsUrl(c.name, o) + '">' +
        '📍 ' + esc(label) + ' — Google Maps-də aç</a>';
    }

    function refreshOrderMap() {
      var el = $('#of-map');
      if (!el) return;
      var a = $('#of-addr').value.trim();
      var la = $('#of-lat').value.trim();
      var ln = $('#of-lng').value.trim();
      el.innerHTML = mapsQuery(a, la, ln)
        ? '<a target="_blank" rel="noopener" href="' + mapsRouteUrl(a, la, ln) + '">📍 Bu ünvanı xəritədə aç</a>'
        : '';
    }

    $('#of-company').addEventListener('change', function () {
      $('#of-office').innerHTML = officeOptions(this.value);
      officeMapLine();
    });
    $('#of-office').addEventListener('change', officeMapLine);
    officeMapLine();
    $('#of-addr').addEventListener('input', refreshOrderMap);
    $('#of-lat').addEventListener('input', refreshOrderMap);
    $('#of-lng').addEventListener('input', refreshOrderMap);

    api('GET', '/companies')
      .then(function (rows) {
        companies = rows;
        if (!companies.length) {
          $('#of-company').innerHTML = '<option value="">Şirkət yoxdur</option>';
          $('#of-office').innerHTML = '';
          return;
        }
        $('#of-company').innerHTML = companyOptions();
        $('#of-office').innerHTML = officeOptions(companies[0].id);
        officeMapLine();
      })
      .catch(function (e) {
        $('#of-company').innerHTML = '<option value="">Yüklənə bilmədi</option>';
        toast(e.message, 'err');
      });

    var timer = null;
    $('#of-search').addEventListener('input', function (e) {
      var v = e.target.value.trim();
      clearTimeout(timer);
      if (v.length < 2) { $('#of-results').innerHTML = ''; return; }
      timer = setTimeout(function () {
        api('GET', '/customers?search=' + encodeURIComponent(v) + '&pageSize=6')
          .then(function (d) {
            $('#of-results').innerHTML = d.items.length
              ? d.items.map(function (c) {
                  return '<div><a href="#" data-cid="' + c.id + '" data-cname="' + esc(c.name) +
                    '" data-caddr="' + esc(c.address || '') + '" data-cphone="' + esc(c.phone || '') +
                    '" data-clat="' + (c.latitude == null ? '' : c.latitude) +
                    '" data-clng="' + (c.longitude == null ? '' : c.longitude) +
                    '" style="display:block;padding:5px 0">' + esc(c.name) +
                    (c.phone ? ' · ' + esc(c.phone) : '') + '</a></div>';
                }).join('')
              : '<span class="muted">Tapılmadı — adı əl ilə yazın.</span>';
            $$('#of-results a').forEach(function (a) {
              a.addEventListener('click', function (ev) {
                ev.preventDefault();
                $('#of-picked').hidden = false;
                $('#of-picked').dataset.id = a.dataset.cid;
                $('#of-picked').innerHTML = 'Seçilib: <strong>' + esc(a.dataset.cname) + '</strong>';
                $('#of-results').innerHTML = '';
                $('#of-search').value = '';
                $('#of-name').value = a.dataset.cname;
                if (a.dataset.caddr) $('#of-addr').value = a.dataset.caddr;
                if (a.dataset.cphone) $('#of-phone').value = a.dataset.cphone;
                $('#of-lat').value = a.dataset.clat || '';
                $('#of-lng').value = a.dataset.clng || '';
                refreshOrderMap();
                refreshOrderDeposit(a.dataset.cid);
              });
            });
          })
          .catch(function () {});
      }, 250);
    });
  }

  // ------------------------------------------------------------- debts --
  async function pageDebts(view) {
    var data = await api('GET', '/debts?pageSize=100');

    var rows = data.items.map(function (d) {
      return [
        date(d.deliveredAt),
        esc(d.customerName || '—'),
        esc(d.workerName || '—'),
        String(d.bottleCount || 0),
        money(d.totalAmount),
        money(d.paidAmount),
        money(d.debtAmount),
        '<button class="btn btn-outline btn-sm" data-id="' + d.id + '">Borc güzəşti</button>',
      ];
    });

    view.innerHTML =
      '<div class="cards">' +
        card('Ümumi borc', withMoney(data.totalDebt || 0), 'bad') +
        card('Borclu müştəri', data.items.length) +
      '</div>' +
      panel('Borclar', '',
        table([
          { label: 'Tarix' }, { label: 'Müştəri' }, { label: 'İşçi' },
          { label: 'Bidon', num: true }, { label: 'Ümumi', num: true },
          { label: 'Ödənilən', num: true }, { label: 'Borc', num: true },
          { label: '', cls: 'actions' },
        ], rows, 'Borc yoxdur.'), true);

    $$('#view button[data-id]').forEach(function (b) {
      b.addEventListener('click', function () {
        var row = data.items.filter(function (x) { return x.id === b.dataset.id; })[0];
        openModal('Borc güzəşti',
          '<div class="alert alert-info">' + esc(row.customerName) + ' · qalıq borc ' +
            '<strong>' + money(row.debtAmount) + ' AZN</strong></div>' +
          moneyField('a-amount', 'Güzəş məbləği', String(row.debtAmount), 'Düzəliş gəlir sayılmır — yalnız ödəniş gəlirdir') +
          textField('a-note', 'Səbəb (istəyə bağlı)', ''),
          [
            { label: 'Ləğv et', kind: 'outline' },
            { label: 'Təsdiqlə', kind: 'primary', onClick: function () {
              return api('POST', '/debts/adjustments', {
                deliveryId: row.id,
                type: 'FORGIVE',
                amount: $('#a-amount').value.trim(),
                reason: $('#a-note').value.trim(),
              }).then(function () {
                closeModal();
                toast('Borc güzəşdi qeydə alındı.', 'ok');
                navigate('debts');
              });
            } },
          ]);
      });
    });
  }

  // ----------------------------------------------------------- revenue --
  async function pageRevenue(view) {
    var d = await api('GET', '/dashboard/revenue');

    var byMethod = (d.byMethod || []).map(function (m) {
      return [esc(METHOD[m.method] || m.method), String(m.count), money(m.amount)];
    });
    var byWorker = (d.byWorker || []).map(function (w) {
      return [esc(w.workerName), esc(w.username), String(w.count), money(w.amount)];
    });

    view.innerHTML =
      '<div class="alert alert-info">Gəlir yalnız qeydə alınmış, ləğv edilməmiş ödənişlərdən hesablanır.</div>' +
      panel('Üsul üzrə', '', table(
        [{ label: 'Üsul' }, { label: 'Say', num: true }, { label: 'Məbləğ', num: true }],
        byMethod, 'Bu dövrdə ödəniş yoxdur.'), true) +
      panel('İşçi üzrə', '', table(
        [{ label: 'İşçi' }, { label: 'İstifadəçi adı' }, { label: 'Say', num: true }, { label: 'Məbləğ', num: true }],
        byWorker, 'Bu dövrdə ödəniş yoxdur.'), true);
  }

  // ----------------------------------------------------------- prices ----
  /**
   * Sale prices, one per water type.
   *
   * An admin edits a price directly: no approval step, but every change lands
   * in `price_history`. A worker can only *ask* for a change; until an admin
   * approves, the price the customers pay does not move.
   */
  async function pagePrices(view) {
    var prices = await api('GET', '/prices');
    var pending = isAdmin()
      ? await api('GET', '/prices/requests?status=PENDING&pageSize=50')
      : { items: [], total: 0 };
    var requests = await api('GET', '/prices/requests?pageSize=50');
    var history = isAdmin() ? await api('GET', '/prices/history?pageSize=50') : { items: [], total: 0 };

    var byType = {};
    prices.forEach(function (p) { byType[p.waterType] = p; });
    var filterPrice = byType.FILTERED || { price: 0 };
    var springPrice = byType.SPRING || { price: 0 };

    var html = '<div class="wh-grid">' +
      '<div class="water-card filtered"><div class="water-card-label">Filtr suyu qiyməti</div>' +
        '<div class="water-card-value">' + money(filterPrice.price) + '</div>' +
        '<div class="water-card-unit">AZN / bidon' +
          (filterPrice.updatedByName ? ' · ' + esc(filterPrice.updatedByName) : '') + '</div></div>' +
      '<div class="water-card spring"><div class="water-card-label">Bulaq suyu qiyməti</div>' +
        '<div class="water-card-value">' + money(springPrice.price) + '</div>' +
        '<div class="water-card-unit">AZN / bidon' +
          (springPrice.updatedByName ? ' · ' + esc(springPrice.updatedByName) : '') + '</div></div>' +
      '</div>';

    if (isAdmin()) {
      html += '<div class="toolbar">' +
        '<button class="btn btn-primary" id="pr-filtered">Filtr qiymətini dəyiş</button>' +
        '<button class="btn btn-primary" id="pr-spring">Bulaq qiymətini dəyiş</button>' +
      '</div>';
      html += '<div class="alert alert-info">Qiymət dəyişikliyi dərhal qüvvəyə minir və tarixçəyə yazılır. ' +
        'İşçi yalnız sorğu göndərə bilər; təsdiqi siz verirsiniz.</div>';
    } else {
      html += '<div class="alert alert-info">Qiyməti dəyişmək üçün sorğu göndərin. ' +
        'Administrator təsdiqləyənə qədər mövcud qiymət qüvvədə qalır.</div>';
      html += '<div class="toolbar">' +
        '<button class="btn btn-primary" id="pr-request">+ Qiymət dəyişikliyi sorğusu</button>' +
      '</div>';
    }

    if (isAdmin() && pending.items.length) {
      var pendingRows = pending.items.map(function (r) {
        return [
          dateTime(r.requestedAt),
          esc(r.requestedByName || '—'),
          waterBadge(r.waterType),
          money(r.oldPrice) + ' → ' + money(r.newPrice),
          esc(r.reason),
          '<div class="row-actions">' +
            '<button class="btn btn-primary btn-sm" data-pr="approve" data-id="' + r.id + '">Təsdiq et</button>' +
            '<button class="btn btn-danger btn-sm" data-pr="reject" data-id="' + r.id + '">Rədd et</button>' +
          '</div>',
        ];
      });
      html += panel('Gözləyən qiymət sorğuları (' + pending.total + ')', '', table([
        { label: 'Tarix' }, { label: 'İşçi' }, { label: 'Su növü' },
        { label: 'Təklif', num: true }, { label: 'Səbəb' }, { label: '', cls: 'actions' },
      ], pendingRows, 'Gözləyən sorğu yoxdur.'), true);
    }

    var requestRows = (requests.items || []).map(function (r) {
      var st = PRICE_STATUS[r.status] || { label: r.status, cls: 'badge-muted' };
      return [
        dateTime(r.requestedAt),
        esc(r.requestedByName || '—'),
        waterBadge(r.waterType),
        money(r.oldPrice) + ' → ' + money(r.newPrice),
        '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>',
        esc(r.reason),
        r.reviewedAt ? dateTime(r.reviewedAt) + ' · ' + esc(r.reviewedByName || '—') : '—',
        esc(r.reviewNote || '—'),
      ];
    });
    html += panel(isAdmin() ? 'Bütün qiymət sorğuları' : 'Mənim sorğularım', '', table([
      { label: 'Tarix' }, { label: 'İşçi' }, { label: 'Su növü' },
      { label: 'Təklif', num: true }, { label: 'Status' }, { label: 'Səbəb' },
      { label: 'Cavab' }, { label: 'Qeyd' },
    ], requestRows, 'Sorğu yoxdur.'), true);

    if (isAdmin()) {
      var historyRows = (history.items || []).map(function (h) {
        return [
          dateTimeFull(h.occurredAt),
          waterBadge(h.waterType),
          money(h.oldPrice) + ' → ' + money(h.newPrice),
          h.source === 'PRICE_REQUEST'
            ? '<span class="badge badge-info">işçi sorğusu</span>'
            : '<span class="badge badge-muted">admin</span>',
          esc(h.changedByName || '—'),
          esc(h.note || '—'),
        ];
      });
      html += panel('Qiymət tarixçəsi', '', table([
        { label: 'Tarix / saat' }, { label: 'Su növü' }, { label: 'Dəyişiklik', num: true },
        { label: 'Mənbə' }, { label: 'Kim' }, { label: 'Qeyd' },
      ], historyRows, 'Qiymət dəyişikliyi yoxdur.'), true);
    }

    view.innerHTML = html;

    if (isAdmin()) {
      $('#pr-filtered').addEventListener('click', function () {
        priceForm('FILTERED', filterPrice.price);
      });
      $('#pr-spring').addEventListener('click', function () {
        priceForm('SPRING', springPrice.price);
      });
      $$('#view button[data-pr]').forEach(function (b) {
        b.addEventListener('click', function () { reviewPriceRequest(b.dataset.id, b.dataset.pr, b); });
      });
    } else {
      $('#pr-request').addEventListener('click', openPriceRequestForm);
    }
  }

  function priceForm(waterType, current) {
    openModal('Qiymət — ' + (WATER_FULL[waterType] || waterType),
      '<div class="alert alert-info">Mövcud qiymət: <strong>' + money(current) + ' AZN</strong></div>' +
      moneyField('pr-new', 'Yeni qiymət (AZN / bidon)', String(current ?? '0')) +
      textField('pr-note', 'Qeyd (istəyə bağlı)', ''),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var price = $('#pr-new').value.trim();
          if (price === '' || Number.isNaN(Number(price)) || Number(price) < 0) {
            throw new Error('Qiymət düzgün yazılmalıdır.');
          }
          return api('PUT', '/prices/' + waterType, {
            price: price,
            note: $('#pr-note').value.trim() || undefined,
          }).then(function (r) {
            closeModal();
            toast(r.changed ? 'Qiymət dəyişdirildi.' : 'Qiymət eynidir, dəyişiklik yazılmadı.', 'ok');
            navigate('prices');
          });
        } },
      ]);
  }

  function openPriceRequestForm() {
    openModal('Qiymət dəyişikliyi sorğusu',
      '<label class="field"><span class="field-label">Su növü</span>' +
        '<select id="prq-water">' +
          '<option value="FILTERED">Filtr suyu</option>' +
          '<option value="SPRING">Bulaq suyu</option>' +
        '</select></label>' +
      moneyField('prq-price', 'Təklif olunan qiymət (AZN / bidon)', '') +
      textField('prq-reason', 'Səbəb', ''),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Göndər', kind: 'primary', onClick: function () {
          var price = $('#prq-price').value.trim();
          var reason = $('#prq-reason').value.trim();
          if (price === '' || Number.isNaN(Number(price))) throw new Error('Qiymət düzgün yazılmalıdır.');
          if (reason.length < 3) throw new Error('Səbəb yazılmalıdır.');
          return api('POST', '/prices/requests', {
            waterType: $('#prq-water').value,
            newPrice: price,
            reason: reason,
          }).then(function () {
            closeModal();
            toast('Sorğu göndərildi. Administrator cavab verəcək.', 'ok');
            navigate('prices');
          });
        } },
      ]);
  }

  function reviewPriceRequest(id, action, btn) {
    btn.disabled = true;
    var approve = action === 'approve';
    openModal(approve ? 'Qiymət sorğusunu təsdiqlə' : 'Qiymət sorğusunu rədd et',
      '<div class="alert alert-info">' +
        (approve
          ? 'Təsdiqlədikdə yeni qiymət dərhal qüvvəyə minir və tarixçəyə yazılır.'
          : 'Rədd etdikdə qiymət dəyişmir; qərar tarixçədə qalır.') +
      '</div>' +
      textField('prv-note', 'Qeyd (istəyə bağlı)', ''),
      [
        { label: 'Ləğv et', kind: 'outline', onClick: function () { btn.disabled = false; } },
        { label: approve ? 'Təsdiq et' : 'Rədd et', kind: approve ? 'primary' : 'danger', onClick: function () {
          return api('PATCH', '/prices/requests/' + id, {
            action: approve ? 'APPROVE' : 'REJECT',
            note: $('#prv-note').value.trim() || undefined,
          }).then(function () {
            closeModal();
            toast(approve ? 'Qiymət təsdiqləndi.' : 'Sorğu rədd edildi.', 'ok');
            navigate('prices');
          });
        } },
      ]);
  }

  // ---------------------------------------------------------- expenses ---
  var EXPENSE_FILTER = { category: '', waterType: '', from: '', to: '', includeVoided: false };

  /**
   * Company expenses. Admin-only, because an expense reduces profit. A wrong
   * entry is voided, never deleted, so the ledger keeps its history.
   */
  // ------------------------------------------------------ companies ----
  /**
   * Companies and their branches. Each branch row opens that exact branch in
   * Google Maps: the saved pin when an admin has set one, otherwise a search
   * for "Company Branch, Bakı" (no paid Geocoding API involved).
   */
  function officeMapsUrl(companyName, office) {
    var q;
    if (office.latitude != null && office.longitude != null) {
      q = office.latitude + ',' + office.longitude;
    } else {
      var name = office.name === 'Baş ofis' ? '' : office.name;
      q = (office.address || [companyName, name].filter(Boolean).join(' ') + ', Bakı');
    }
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
  }

  function officeForm(company, office) {
    if (office) return officeEditModal(company, office);
    openModal('Yeni filial — ' + (company.name || ''),
      textField('of-name', 'Filial adı', '') +
      textField('of-addr', 'Ünvan (istəyə bağlı)', '', { multiline: true }) +
      textField('of-lat', 'En dairəsi (latitude, istəyə bağlı)', '') +
      textField('of-lng', 'Uzunluq (longitude, istəyə bağlı)', '') +
      '<div class="alert alert-info small">Koordinatları Google Maps-də binaya sağ klik → ' +
        '“What’s here?” ilə götürüb yazsanız, filial dəqiq qapıya açılacaq. Boş buraxsanız ' +
        'filial adı ilə xəritədə axtarılacaq.</div>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () { return saveOffice(company, null); } },
      ]);
  }

  function officeEditModal(company, office) {
    openModal('Filial redaktəsi — ' + (office.name || ''),
      textField('of-name', 'Filial adı', office.name || '') +
      textField('of-addr', 'Ünvan (istəyə bağlı)', office.address || '', { multiline: true }) +
      textField('of-lat', 'En dairəsi (latitude, istəyə bağlı)', office.latitude == null ? '' : String(office.latitude)) +
      textField('of-lng', 'Uzunluq (longitude, istəyə bağlı)', office.longitude == null ? '' : String(office.longitude)) +
      '<div class="alert alert-info small">📍 düyməsi bu ünvanı/koordinatı Google Maps-də açır.</div>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () { return saveOffice(company, office); } },
      ]);
  }

  function saveOffice(company, office) {
    var name = $('#of-name').value.trim();
    if (name.length < 2) throw new Error('Filial adı ən azı 2 simvol olmalıdır.');
    var lat = $('#of-lat').value.trim();
    var lng = $('#of-lng').value.trim();
    var body = {
      name: name,
      address: $('#of-addr').value.trim() || null,
      latitude: lat === '' ? null : Number(lat),
      longitude: lng === '' ? null : Number(lng),
    };
    var req = office
      ? api('PATCH', '/companies/' + company.id + '/offices/' + office.id, body)
      : api('POST', '/companies/' + company.id + '/offices', body);
    return req.then(function () {
      closeModal();
      toast('Filial saxlanıldı.', 'ok');
      navigate('companies');
    });
  }

  function newCompanyForm() {
    openModal('Yeni şirkət',
      textField('co-name', 'Şirkət adı', '') +
      '<div class="alert alert-info small">Qiymətləri sonra “Qiymətlər” bölməsindən təyin edə bilərsiniz.</div>',
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var name = $('#co-name').value.trim();
          if (name.length < 2) throw new Error('Şirkət adı ən azı 2 simvol olmalıdır.');
          return api('POST', '/companies', { name: name }).then(function () {
            closeModal();
            toast('Şirkət əlavə edildi.', 'ok');
            navigate('companies');
          });
        } },
      ]);
  }

  async function pageCompanies(view) {
    var rows = await api('GET', '/companies?all=1');

    view.innerHTML =
      '<div class="toolbar">' +
        '<span class="grow small muted">Şirkət filialları. 📍 düyməsi həmin filialı Google Maps-də açır.</span>' +
        '<button class="btn btn-primary btn-sm" id="co-add">+ Şirkət</button>' +
      '</div>' +
      (rows.length
        ? rows.map(function (c) {
            var offices = c.offices || [];
            return panel(c.name,
              '<button class="btn btn-outline btn-sm" data-office-add="' + c.id + '">+ Filial</button>',
              table(
                [{ label: 'Filial' }, { label: 'Ünvan' }, { label: 'Xəritə' }, { label: '', cls: 'actions' }],
                offices.map(function (o) {
                  return [
                    esc(o.name) + (o.isActive ? '' : ' <span class="badge badge-muted">deaktiv</span>'),
                    esc(o.address || '—'),
                    '<a class="btn btn-outline btn-sm map-btn" target="_blank" rel="noopener" href="' +
                      officeMapsUrl(c.name, o) + '">📍 Aç</a>',
                    '<button class="btn btn-outline btn-sm" data-office-edit="' + o.id + '" data-company="' + c.id + '">Redaktə</button>',
                  ];
                }),
                'Filial yoxdur.',
              ));
          }).join('')
        : '<div class="empty">Şirkət yoxdur. “+ Şirkət” ilə əlavə edin.</div>');

    $('#co-add').addEventListener('click', newCompanyForm);
    $$('#view [data-office-add]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = rows.filter(function (x) { return x.id === b.dataset.officeAdd; })[0];
        if (c) officeForm(c, null);
      });
    });
    $$('#view [data-office-edit]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = rows.filter(function (x) { return x.id === b.dataset.company; })[0];
        var o = c && c.offices.filter(function (x) { return x.id === b.dataset.officeEdit; })[0];
        if (c && o) officeForm(c, o);
      });
    });
  }

  async function pageExpenses(view) {
    var f = EXPENSE_FILTER;
    var url = '/expenses?pageSize=100';
    if (f.category) url += '&category=' + f.category;
    if (f.waterType) url += '&waterType=' + f.waterType;
    if (f.from) url += '&from=' + encodeURIComponent(f.from);
    if (f.to) url += '&to=' + encodeURIComponent(f.to);
    if (f.includeVoided) url += '&includeVoided=true';

    var data = await api('GET', url);
    var finance = (await api('GET', '/dashboard/admin')).finance || {};
    var exp = finance.expensesByWater || { filtered: 0, spring: 0, shared: 0, total: 0 };

    var rows = (data.items || []).map(function (e) {
      var voided = Boolean(e.voidedAt);
      return [
        dateTime(e.spentAt),
        esc(EXPENSE_CATEGORY[e.category] || e.category),
        e.waterType ? waterBadge(e.waterType) : '<span class="badge badge-muted">ümumi</span>',
        money(e.amount) + ' AZN',
        esc(e.note || '—'),
        esc(e.createdByName || '—'),
        voided
          ? '<span class="badge badge-muted">ləğv edilib</span> ' + esc(e.voidReason || '')
          : '<button class="btn btn-outline btn-sm" data-void="' + e.id + '" data-amount="' + e.amount + '">Ləğv et</button>',
      ];
    });

    view.innerHTML =
      '<div class="cards">' +
        card('Filtr xərci', withMoney(exp.filtered || 0), 'bad') +
        card('Bulaq xərci', withMoney(exp.spring || 0), 'bad') +
        card('Ümumi xərc', withMoney(exp.total || 0), 'bad', (exp.shared || 0) + ' AZN bölünməmiş') +
        card('Bu siyahıda', withMoney(data.totalAmount || 0), '') +
      '</div>' +
      '<div class="toolbar">' +
        '<select id="ex-cat"><option value="">Bütün kateqoriyalar</option>' +
          Object.keys(EXPENSE_CATEGORY).map(function (k) {
            return '<option value="' + k + '"' + (f.category === k ? ' selected' : '') + '>' +
              esc(EXPENSE_CATEGORY[k]) + '</option>';
          }).join('') +
        '</select>' +
        '<select id="ex-water"><option value="">Bütün su növləri</option>' +
          '<option value="FILTERED"' + (f.waterType === 'FILTERED' ? ' selected' : '') + '>Filtr suyu</option>' +
          '<option value="SPRING"' + (f.waterType === 'SPRING' ? ' selected' : '') + '>Bulaq suyu</option>' +
        '</select>' +
        '<input type="date" id="ex-from" value="' + esc(f.from || '') + '" />' +
        '<input type="date" id="ex-to" value="' + esc(f.to || '') + '" />' +
        '<label class="small nowrap" style="display:flex;align-items:center;gap:5px">' +
          '<input type="checkbox" id="ex-voided" style="width:auto"' + (f.includeVoided ? ' checked' : '') + ' /> ləğv edilənlər də</label>' +
        '<button class="btn btn-secondary" id="ex-filter">Filtr et</button>' +
        '<div style="flex:1"></div>' +
        '<button class="btn btn-primary" id="ex-add">+ Xərc əlavə et</button>' +
      '</div>' +
      '<div class="alert alert-info">Xərc mənfəətdən çıxılır. Su növü seçilməzsə, xərc ümumi mənfəətdən çıxılır, ' +
        'ayrı-ayrı Filtr/Bulaq mənfəətindən deyil.</div>' +
      panel('Xərclər (' + (data.total || 0) + ')', '',
        table([
          { label: 'Tarix' }, { label: 'Kateqoriya' }, { label: 'Su növü' },
          { label: 'Məbləğ', num: true }, { label: 'Qeyd' }, { label: 'Kim' }, { label: '', cls: 'actions' },
        ], rows, 'Xərc yoxdur.'), true);

    $('#ex-filter').addEventListener('click', function () {
      EXPENSE_FILTER = {
        category: $('#ex-cat').value,
        waterType: $('#ex-water').value,
        from: $('#ex-from').value,
        to: $('#ex-to').value,
        includeVoided: $('#ex-voided').checked,
      };
      navigate('expenses');
    });
    $('#ex-add').addEventListener('click', openExpenseForm);
    $$('#view button[data-void]').forEach(function (b) {
      b.addEventListener('click', function () { voidExpense(b.dataset.void, b.dataset.amount); });
    });
  }

  function openExpenseForm() {
    openModal('Yeni xərc',
      '<label class="field"><span class="field-label">Kateqoriya</span>' +
        '<select id="ex-new-cat">' +
          Object.keys(EXPENSE_CATEGORY).map(function (k) {
            return '<option value="' + k + '">' + esc(EXPENSE_CATEGORY[k]) + '</option>';
          }).join('') +
        '</select></label>' +
      '<label class="field"><span class="field-label">Su növü (istəyə bağlı)</span>' +
        '<select id="ex-new-water">' +
          '<option value="">Ümumi (bölünməmiş)</option>' +
          '<option value="FILTERED">Filtr suyu</option>' +
          '<option value="SPRING">Bulaq suyu</option>' +
        '</select></label>' +
      moneyField('ex-new-amount', 'Məbləğ (AZN)', '') +
      textField('ex-new-note', 'Qeyd', ''),
      [
        { label: 'Ləğv et', kind: 'outline' },
        { label: 'Yadda saxla', kind: 'primary', onClick: function () {
          var amount = $('#ex-new-amount').value.trim();
          if (amount === '' || Number.isNaN(Number(amount)) || Number(amount) <= 0) {
            throw new Error('Xərc məbləği sıfırdan böyük olmalıdır.');
          }
          return api('POST', '/expenses', {
            idempotencyKey: idem('exp'),
            category: $('#ex-new-cat').value,
            waterType: $('#ex-new-water').value || undefined,
            amount: amount,
            note: $('#ex-new-note').value.trim() || undefined,
          }).then(function () {
            closeModal();
            toast('Xərc qeydə alındı.', 'ok');
            navigate('expenses');
          });
        } },
      ]);
  }

  function voidExpense(id, amount) {
    openModal('Xərci ləğv et',
      '<div class="alert alert-error">' + money(amount) + ' AZN məbləğində xərc ləğv ediləcək. ' +
        'Qeyd silinmir, tarixçədə "ləğv edilib" kimi qalır.</div>' +
      textField('ex-void-reason', 'Ləğv səbəbi', ''),
      [
        { label: 'İmtina', kind: 'outline' },
        { label: 'Ləğv et', kind: 'danger', onClick: function () {
          var reason = $('#ex-void-reason').value.trim();
          if (reason.length < 3) throw new Error('Ləğv səbəbi yazılmalıdır.');
          return api('POST', '/expenses/' + id + '/void', { reason: reason }).then(function () {
            closeModal();
            toast('Xərc ləğv edildi.', 'ok');
            navigate('expenses');
          });
        } },
      ]);
  }

  // ----------------------------------------------------------- reports --
  var REPORTS = [
    { type: 'daily', label: 'Günlük' },
    { type: 'period', label: 'Müəyyən aralıq' },
    { type: 'worker', label: 'İşçi üzrə' },
    { type: 'customer', label: 'Müştəri üzrə' },
    { type: 'inventory', label: 'Anbar' },
    { type: 'payments', label: 'Ödənişlər' },
    { type: 'deliveries', label: 'Çatdırılmalar' },
  ];

  /**
   * Downloads a report file.
   *
   * fetch() is used rather than a plain link because the endpoint requires an
   * Authorization header; a bare <a download> would receive 401. The response
   * is turned into an object URL and released afterwards so repeated exports
   * do not leak memory.
   */
  async function downloadReport(path, fallbackName, expectedExt) {
    var btn = document.activeElement;
    if (btn && btn.tagName === 'BUTTON') { btn.disabled = true; btn.textContent = 'Yüklənir…'; }
    try {
      var res = await fetch(API + path, { headers: { authorization: 'Bearer ' + state.token } });
      if (!res.ok) {
        var t = await res.text();
        var msg = 'Yükləmə alınmadı.';
        try { msg = JSON.parse(t).error.message || msg; } catch (e) { /* keep default */ }
        throw new Error(msg);
      }
      var blob = await res.blob();
      var name = fallbackName;
      var cd = res.headers.get('content-disposition') || '';
      var m = /filename="([^"]+)"/.exec(cd);
      if (m) name = m[1];

      // The server's slugified name is used as-is, but the extension must match
      // what the button promised: a .xls download that lands as ".xls.txt" is
      // worse than no download.
      if (expectedExt) {
        name = name.replace(/\.[a-z0-9]+$/i, '') + expectedExt;
      }

      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      toast(name + ' yükləndi.', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      if (btn && btn.tagName === 'BUTTON') {
        btn.disabled = false;
        btn.textContent = btn.dataset.label || btn.textContent;
      }
    }
  }

  async function pageReports(view) {
    var monthOpts = ['', 'last'];
    // Offer the last 18 months so the common case needs no date arithmetic.
    var now = new Date();
    for (var i = 0; i < 18; i++) {
      var d = new Date(now.getUTCFullYear(), now.getUTCMonth() - i, 1);
      monthOpts.push(d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'));
    }

    // Six years back plus the current one: a yearly report is asked for when
    // reconciling accounts, which is rarely the current year alone.
    var thisYear = new Date().getUTCFullYear();
    var yearOpts = [{ v: '', t: 'Bu il' }];
    for (var yi = 0; yi < 6; yi++) {
      var yy = thisYear - yi;
      yearOpts.push({ v: String(yy), t: yi === 0 ? String(yy) + ' (bu il)' : String(yy) });
    }

    view.innerHTML =
      // Monthly and yearly get their own blocks for the same reason: these are
      // the two reports an owner actually asks for, and neither should be
      // reachable only by typing a date range.
      '<div class="panel"><div class="panel-head"><h3>📅 Aylıq hesabat</h3>' +
        '<div class="spacer"></div>' +
        '<select id="m-month"><option value="">Bu ay</option><option value="last">Keçən ay</option>' +
        monthOpts.slice(2).map(function (mm) {
          var parts = mm.split('-');
          var names = ['Yanvar','Fevral','Mart','Aprel','May','İyun','İyul','Avqust','Sentyabr','Oktyabr','Noyabr','Dekabr'];
          return '<option value="' + mm + '">' + names[+parts[1] - 1] + ' ' + parts[0] + '</option>';
        }).join('') +
        '</select></div>' +
        '<div class="panel-body">' +
          '<div class="toolbar" style="margin-bottom:0">' +
            '<button class="btn btn-primary" data-mf="xls" data-ml="Excel 97 (.xls)">📗 Excel (.xls)</button>' +
            '<button class="btn btn-secondary" data-mf="xlsx" data-ml="Excel (.xlsx)">📊 Excel (.xlsx)</button>' +
            '<button class="btn btn-outline" data-mf="csv" data-ml="CSV">📄 CSV</button>' +
            '<button class="btn btn-outline" data-mf="pdf" data-ml="PDF">📕 PDF</button>' +
            '<div style="flex:1"></div>' +
            '<button class="btn btn-outline" id="m-view">Ekranda gör</button>' +
          '</div>' +
          '<div class="small muted" style="margin-top:8px">Aylıq hesabat yalnız seçilmiş ayın məlumatını əhatə edir.</div>' +
        '</div></div>' +

      '<div class="panel"><div class="panel-head"><h3>📆 İllik hesabat</h3>' +
        '<div class="spacer"></div>' +
        '<select id="y-year">' + yearOpts.map(function (y) {
          return '<option value="' + y.v + '"' + (y.sel ? ' selected' : '') + '>' + esc(y.t) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="panel-body">' +
          '<div class="toolbar" style="margin-bottom:0">' +
            '<button class="btn btn-primary" data-yf="xls" data-ml="Excel 97 (.xls)">📗 Excel (.xls)</button>' +
            '<button class="btn btn-secondary" data-yf="xlsx" data-ml="Excel (.xlsx)">📊 Excel (.xlsx)</button>' +
            '<button class="btn btn-outline" data-yf="csv" data-ml="CSV">📄 CSV</button>' +
            '<button class="btn btn-outline" data-yf="pdf" data-ml="PDF">📕 PDF</button>' +
            '<div style="flex:1"></div>' +
            '<button class="btn btn-outline" id="y-view">Ekranda gör</button>' +
          '</div>' +
          '<div class="small muted" style="margin-top:8px">İllik hesabat yalnız seçilmiş ilin məlumatını əhatə edir.</div>' +
        '</div></div>' +

      '<div class="toolbar"><select id="r-type">' +
        REPORTS.map(function (r) { return '<option value="' + r.type + '">' + esc(r.label) + '</option>'; }).join('') +
      '</select>' +
      '<input type="date" id="r-from" />' +
      '<input type="date" id="r-to" />' +
      '<button class="btn btn-primary" id="r-go">Hesabatı göstər</button>' +
      '<div style="flex:1"></div>' +
      '<button class="btn btn-primary" id="r-xls" data-label="Excel 97 (.xls)">📗 .xls</button>' +
      '<button class="btn btn-primary" id="r-xlsx" data-label="Excel (.xlsx)">📊 .xlsx</button>' +
      '<button class="btn btn-secondary" id="r-csv" data-label="CSV">📄 CSV</button>' +
      '<button class="btn btn-outline" id="r-pdf" data-label="PDF">📕 PDF</button>' +
      '</div>' +
      '<div id="r-out"><div class="loader">Hesabat seçin…</div></div>';

    var params = function () {
      var t = $('#r-type').value;
      var p = ['type=' + t];
      if ($('#r-from').value) p.push('from=' + $('#r-from').value);
      if ($('#r-to').value) p.push('to=' + $('#r-to').value);
      return p.join('&');
    };

    var monthlyPath = function (format) {
      var m = $('#m-month').value;
      return '/reports/monthly?format=' + format + (m ? '&month=' + encodeURIComponent(m) : '');
    };

    var yearlyPath = function (format) {
      var y = $('#y-year').value;
      return '/reports/yearly?format=' + format + (y ? '&year=' + encodeURIComponent(y) : '');
    };

    var showReport = function (rep) {
      var html = '<div class="panel"><div class="panel-head"><h3>' + esc(rep.title) + '</h3>' +
        '<div class="spacer"></div><span class="small muted">' + esc(rep.subtitle || '') +
        ' · ' + dateTime(rep.generatedAt) + '</span></div><div class="panel-body flush">';
      (rep.sections || []).forEach(function (s) {
        var hasTotals = Boolean(s.totals);
        html += '<div class="panel-head" style="background:var(--primary-light)"><h3 style="font-size:13px">' +
          esc(s.heading) + '</h3></div>' +
          table(s.columns.map(function (c, i) { return { label: c, num: i > 0 }; }),
            s.rows.map(function (r) {
              return r.map(function (c, i) { return i === 0 ? esc(c) : '<span class="mono">' + esc(c) + '</span>'; });
            }).concat(hasTotals ? [s.totals.map(function (c, i) {
              return '<strong>' + (i === 0 ? esc(c) : '<span class="mono">' + esc(c) + '</span>') + '</strong>';
            })] : []), 'Boş');
      });
      return html + '</div></div>';
    };

    $('#r-go').addEventListener('click', function () {
      var out = $('#r-out');
      out.innerHTML = '<div class="loader">Yüklənir…</div>';
      api('GET', '/reports?' + params())
        .then(function (rep) { out.innerHTML = showReport(rep); })
        .catch(function (e) { out.innerHTML = '<div class="alert alert-error">' + esc(e.message) + '</div>'; });
    });

    $('#m-view').addEventListener('click', function () {
      var out = $('#r-out');
      out.innerHTML = '<div class="loader">Yüklənir…</div>';
      var q = $('#m-month').value ? '?month=' + encodeURIComponent($('#m-month').value) : '';
      api('GET', '/reports/monthly' + q)
        .then(function (rep) { out.innerHTML = showReport(rep); })
        .catch(function (e) { out.innerHTML = '<div class="alert alert-error">' + esc(e.message) + '</div>'; });
    });

    $('#r-xls').addEventListener('click', function () { downloadReport('/reports?' + params() + '&format=xls', 'hesabat.xls', '.xls'); });
    $('#r-xlsx').addEventListener('click', function () { downloadReport('/reports?' + params() + '&format=xlsx', 'hesabat.xlsx', '.xlsx'); });
    $('#r-csv').addEventListener('click', function () { downloadReport('/reports?' + params() + '&format=csv', 'hesabat.csv', '.csv'); });
    $('#r-pdf').addEventListener('click', function () { downloadReport('/reports?' + params() + '&format=pdf', 'hesabat.pdf', '.pdf'); });

    $$('#view button[data-mf]').forEach(function (b) {
      b.dataset.label = b.textContent;
      b.addEventListener('click', function () {
        var ext = b.dataset.mf === 'xls' ? '.xls' : '.' + b.dataset.mf;
        downloadReport(monthlyPath(b.dataset.mf), 'ayliq-hesabat' + ext, ext);
      });
    });

    $('#y-view').addEventListener('click', function () {
      var out = $('#r-out');
      out.innerHTML = '<div class="loader">Yüklənir…</div>';
      var y = $('#y-year').value;
      api('GET', '/reports/yearly' + (y ? '?year=' + encodeURIComponent(y) : ''))
        .then(function (rep) { out.innerHTML = showReport(rep); })
        .catch(function (e) { out.innerHTML = '<div class="alert alert-error">' + esc(e.message) + '</div>'; });
    });

    $$('#view button[data-yf]').forEach(function (b) {
      b.addEventListener('click', function () {
        var ext = b.dataset.yf === 'xls' ? '.xls' : '.' + b.dataset.yf;
        downloadReport(yearlyPath(b.dataset.yf), 'illik-hesabat' + ext, ext);
      });
    });
  }

  // ------------------------------------------------------ notifications --
  /**
   * Admin-only warehouse notifications.
   *
   * Every row is written server-side at the moment of the operation and carries
   * the actor, water type, count, the balance before and after, the exact time
   * and any reason. It can be marked read, never deleted.
   */
  async function pageNotifications(view) {
    var d = await api('GET', '/notifications?pageSize=100');
    var items = d.items || [];

    var rows = items.map(function (n) {
      var kind = NOTIF_KIND[n.kind] || { label: n.kind || 'Anbar', cls: 'badge-info' };
      var isStock = (n.kind || 'STOCK') === 'STOCK' && n.waterType;
      var mv = txMovement({ type: n.action, signedCount: 1 });
      var qty = isStock ? (mv.sign * (n.bottleCount || 0)) : (n.bottleCount || 0);
      return [
        n.read ? '<span class="badge badge-muted">oxunub</span>' : '<span class="badge badge-info">yeni</span>',
        dateTimeFull(n.createdAt),
        esc(n.actorName || '—'),
        '<span class="badge ' + kind.cls + '">' + esc(kind.label) + '</span>',
        esc(n.title || TX_LABEL[n.action] || mv.label || n.action),
        n.waterType ? waterBadge(n.waterType) : '<span class="muted">—</span>',
        isStock ? signedBadge(qty) : (n.bottleCount ? n.bottleCount + ' bidon' : '—'),
        isStock && n.beforeBalance !== null && n.afterBalance !== null
          ? '<span class="mono">' + n.beforeBalance + ' → ' + n.afterBalance + '</span>'
          : '<span class="muted">—</span>',
        esc(n.message || n.note || '—'),
        n.read ? '—' : '<button class="btn btn-secondary btn-sm" data-read="' + n.id + '">Oxundu</button>',
      ];
    });

    view.innerHTML =
      '<div class="alert alert-info">Hər əməliyyat avtomatik bildiriş yaradır: anbar, depozit, qiymət və xərc. ' +
        'Bildirişlər yalnız administratora görünür və silinə bilməz.</div>' +
      panel('Bildirişlər (' + (d.total || 0) + ')',
        '<button class="btn btn-outline btn-sm" id="nt-readall">Hamısını oxundu et</button>',
        table([
          { label: '' }, { label: 'Tarix / saat' }, { label: 'Kim' }, { label: 'Növ' },
          { label: 'Əməliyyat' }, { label: 'Su növü' }, { label: 'Say', num: true }, { label: 'Balans' },
          { label: 'Təsvir' }, { label: '', cls: 'actions' },
        ], rows, 'Hələ bildiriş yoxdur.'), true);

    $('#nt-readall').addEventListener('click', async function () {
      await api('PATCH', '/notifications/read-all', {});
      toast('Bütün bildirişlər oxundu.', 'ok');
      refreshNotifBadge();
      navigate('notifications');
    });

    $$('#view button[data-read]').forEach(function (b) {
      b.addEventListener('click', async function () {
        await api('PATCH', '/notifications/' + b.dataset.read + '/read', {});
        refreshNotifBadge();
        navigate('notifications');
      });
    });
  }

  // ------------------------------------------------------------- audit --
  async function pageAudit(view) {
    var data = await api('GET', '/audit/logs?pageSize=100');
    var rows = data.items.map(function (a) {
      return [dateTime(a.createdAt), esc(a.actorName || '—'),
        esc(a.actorRole || ''), esc(a.action), esc(a.entityType || '—'), esc(a.ip || '—')];
    });
    view.innerHTML = panel('Audit jurnalı (son 100)', '', table(
      [{ label: 'Tarix' }, { label: 'Kim' }, { label: 'Rol' }, { label: 'Əməliyyat' },
       { label: 'Obyekt' }, { label: 'IP' }],
      rows, 'Jurnal boşdur.'), true);
  }

  // -------------------------------------------------------------- boot ---
  async function boot() {
    if (!loadSession()) { showLogin(); return; }
    try {
      var me = await api('GET', '/auth/me');
      state.user = me;
      localStorage.setItem(LS_USER, JSON.stringify(me));
      showShell();
      navigate((location.hash || '#dashboard').slice(1));
    } catch (e) {
      clearSession();
      showLogin();
    }
  }

  boot();
})();
