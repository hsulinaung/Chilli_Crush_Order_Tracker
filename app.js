(() => {
  'use strict';

  const STORAGE_KEY = 'chili_crush_tracker_v1';
  const BACKUP_KEY = 'chili_crush_tracker_v1_backup';
  const USER_KEY = 'chili_crush_current_user';
  const SCHEMA_VERSION = 3;

  const TAB_META = {
    ticket: { title: 'Ticket Buyers', sub: 'Pre-paid · Tap after bowl is prepared' },
    walkin: { title: 'Walk-in Sales', sub: 'Counts income · Tap after bowl is prepared' },
    dashboard: { title: 'Stock & Income', sub: 'Live inventory, tickets left & walk-in income' },
    history: { title: 'History & Backup', sub: 'All records, CSV export & JSON backup' },
  };

  const DEFAULT_SETTINGS = {
    initSpicy: 50,
    initCheese: 50,
    initCola: 60,
    ticketsSet1: 48,
    ticketsSet2: 75,
    ticketsSpicy: 61,
    ticketsCheese: 62,
    priceSet1: 5000,
    priceSet2: 6000,
    upgradeColaPrice: 1000,
    lowThreshold: 10,
    soundEnabled: true,
  };

  function createEmptyState() {
    return {
      version: SCHEMA_VERSION,
      nextOrderNumber: 1,
      settings: { ...DEFAULT_SETTINGS },
      users: [],
      orders: [],
      restocks: [],
      lastSavedAt: null,
    };
  }

  function normalizeUsername(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 32);
  }

  function normalizeUsers(list) {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const name = normalizeUsername(typeof raw === 'string' ? raw : raw?.username);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out.sort((a, b) => a.localeCompare(b));
  }

  function safeInt(val, fallback = 0, min = 0) {
    const n = Number.parseInt(val, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, n);
  }

  function sanitizeState(raw) {
    if (!raw || typeof raw !== 'object') return createEmptyState();

    const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    const settings = {
      initSpicy: safeInt(s.initSpicy, DEFAULT_SETTINGS.initSpicy),
      initCheese: safeInt(s.initCheese, DEFAULT_SETTINGS.initCheese),
      initCola: safeInt(s.initCola, DEFAULT_SETTINGS.initCola),
      ticketsSet1: safeInt(s.ticketsSet1, DEFAULT_SETTINGS.ticketsSet1),
      ticketsSet2: safeInt(s.ticketsSet2, DEFAULT_SETTINGS.ticketsSet2),
      ticketsSpicy: safeInt(s.ticketsSpicy, DEFAULT_SETTINGS.ticketsSpicy),
      ticketsCheese: safeInt(s.ticketsCheese, DEFAULT_SETTINGS.ticketsCheese),
      priceSet1: safeInt(s.priceSet1, DEFAULT_SETTINGS.priceSet1),
      priceSet2: safeInt(s.priceSet2, DEFAULT_SETTINGS.priceSet2),
      upgradeColaPrice: safeInt(s.upgradeColaPrice, DEFAULT_SETTINGS.upgradeColaPrice),
      lowThreshold: safeInt(s.lowThreshold, DEFAULT_SETTINGS.lowThreshold, 1),
      soundEnabled: typeof s.soundEnabled === 'boolean' ? s.soundEnabled : true,
    };

    const orders = Array.isArray(raw.orders)
      ? raw.orders
          .filter((o) => o && typeof o === 'object' && Number.isFinite(Number(o.orderNumber)))
          .map((o) => ({
            id: String(o.id || `ord_${o.orderNumber}_${Date.now()}`),
            orderNumber: safeInt(o.orderNumber, 1, 1),
            source: o.source === 'walkin' ? 'walkin' : 'ticket',
            set: o.set === 'set2' ? 'set2' : 'set1',
            flavor: o.flavor === 'cheese' ? 'cheese' : 'spicy',
            upgradeCola: Boolean(o.upgradeCola && o.source === 'ticket' && o.set === 'set1'),
            qty: safeInt(o.qty, 1, 1),
            note: String(o.note || '').trim().slice(0, 80),
            paymentMethod: ['cash', 'kpay', 'wave', 'free', 'prepaid'].includes(o.paymentMethod)
              ? o.paymentMethod
              : o.source === 'ticket'
              ? 'prepaid'
              : 'cash',
            unitPrice: safeInt(o.unitPrice, 0),
            amountDue: safeInt(o.amountDue, 0),
            // Stageless model: any legacy preparing/ready/served maps cleanly to 'done'
            status: o.status === 'void' ? 'void' : 'done',
            voidReason: String(o.voidReason || '').trim().slice(0, 80),
            createdBy: normalizeUsername(o.createdBy || 'Unknown') || 'Unknown',
            voidedBy: normalizeUsername(o.voidedBy || ''),
            createdAt: o.createdAt || new Date().toISOString(),
            updatedAt: o.updatedAt || o.createdAt || new Date().toISOString(),
          }))
      : [];

    const restocks = Array.isArray(raw.restocks)
      ? raw.restocks
          .filter((r) => r && typeof r === 'object')
          .map((r) => ({
            id: String(r.id || `rst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
            spicy: safeInt(r.spicy, 0),
            cheese: safeInt(r.cheese, 0),
            cola: safeInt(r.cola, 0),
            note: String(r.note || '').trim().slice(0, 80),
            createdBy: normalizeUsername(r.createdBy || 'Unknown') || 'Unknown',
            createdAt: r.createdAt || new Date().toISOString(),
          }))
      : [];

    const users = normalizeUsers(raw.users);

    // Crucial safeguard: nextOrderNumber can NEVER go backward below max existing order number + 1
    const maxExisting = orders.reduce((max, o) => Math.max(max, o.orderNumber), 0);
    const loadedNext = safeInt(raw.nextOrderNumber, 1, 1);
    const nextOrderNumber = Math.max(loadedNext, maxExisting + 1);

    return {
      version: SCHEMA_VERSION,
      nextOrderNumber,
      settings,
      users,
      orders,
      restocks,
      lastSavedAt: raw.lastSavedAt || null,
    };
  }

  function loadState() {
    try {
      const primary = localStorage.getItem(STORAGE_KEY);
      if (primary) return sanitizeState(JSON.parse(primary));
    } catch (err) {
      console.warn('Primary storage unreadable, trying backup...', err);
    }

    try {
      const backup = localStorage.getItem(BACKUP_KEY);
      if (backup) {
        showToast('Recovered your data from automatic backup.', 'warn');
        return sanitizeState(JSON.parse(backup));
      }
    } catch (err) {
      console.warn('Backup storage unreadable.', err);
    }

    return createEmptyState();
  }

  let state = loadState();
  let storageHealthy = true;
  let currentUser = normalizeUsername(localStorage.getItem(USER_KEY) || '');

  // Optional Supabase client (configured in supabase-config.js)
  const sbConfig = window.SUPABASE_CONFIG || {};
  const sbUrl = String(sbConfig.url || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const sbKey = String(sbConfig.anonKey || '').trim();
  const supabaseConfigured = Boolean(
    sbUrl &&
    sbKey &&
    window.supabase &&
    typeof window.supabase.createClient === 'function'
  );
  const supabaseClient = supabaseConfigured
    ? window.supabase.createClient(sbUrl, sbKey)
    : null;
  // Status: 'local' | 'syncing' | 'synced' | 'error'
  let syncStatus = supabaseConfigured ? 'syncing' : 'local';
  let realtimeTimer = null;

  function activeActor() {
    return currentUser || 'Unknown';
  }

  function mapOrderFromDb(row) {
    return {
      id: String(row.id),
      orderNumber: safeInt(row.order_number, 1, 1),
      source: row.source === 'walkin' ? 'walkin' : 'ticket',
      set: row.set_type === 'set2' ? 'set2' : 'set1',
      flavor: row.flavor === 'cheese' ? 'cheese' : 'spicy',
      upgradeCola: Boolean(row.upgrade_cola && row.source === 'ticket' && row.set_type === 'set1'),
      qty: safeInt(row.qty, 1, 1),
      note: String(row.note || '').trim().slice(0, 80),
      paymentMethod: row.payment_method || (row.source === 'ticket' ? 'prepaid' : 'cash'),
      unitPrice: safeInt(row.unit_price, 0),
      amountDue: safeInt(row.amount_due, 0),
      status: row.status === 'void' ? 'void' : 'done',
      voidReason: String(row.void_reason || '').trim().slice(0, 80),
      createdBy: normalizeUsername(row.created_by || 'Unknown') || 'Unknown',
      voidedBy: normalizeUsername(row.voided_by || ''),
      createdAt: row.created_at || new Date().toISOString(),
      updatedAt: row.updated_at || row.created_at || new Date().toISOString(),
    };
  }

  function mapRestockFromDb(row) {
    return {
      id: String(row.id),
      spicy: safeInt(row.spicy, 0),
      cheese: safeInt(row.cheese, 0),
      cola: safeInt(row.cola, 0),
      note: String(row.note || '').trim().slice(0, 80),
      createdBy: normalizeUsername(row.created_by || 'Unknown') || 'Unknown',
      createdAt: row.created_at || new Date().toISOString(),
    };
  }

  function mapSettingsFromDb(row) {
    if (!row) return { ...state.settings };
    return {
      initSpicy: safeInt(row.init_spicy, DEFAULT_SETTINGS.initSpicy),
      initCheese: safeInt(row.init_cheese, DEFAULT_SETTINGS.initCheese),
      initCola: safeInt(row.init_cola, DEFAULT_SETTINGS.initCola),
      ticketsSet1: safeInt(row.tickets_set1, DEFAULT_SETTINGS.ticketsSet1),
      ticketsSet2: safeInt(row.tickets_set2, DEFAULT_SETTINGS.ticketsSet2),
      ticketsSpicy: safeInt(row.tickets_spicy, DEFAULT_SETTINGS.ticketsSpicy),
      ticketsCheese: safeInt(row.tickets_cheese, DEFAULT_SETTINGS.ticketsCheese),
      priceSet1: safeInt(row.price_set1, DEFAULT_SETTINGS.priceSet1),
      priceSet2: safeInt(row.price_set2, DEFAULT_SETTINGS.priceSet2),
      upgradeColaPrice: safeInt(row.upgrade_cola_price, DEFAULT_SETTINGS.upgradeColaPrice),
      lowThreshold: safeInt(row.low_threshold, DEFAULT_SETTINGS.lowThreshold, 1),
      soundEnabled: typeof row.sound_enabled === 'boolean' ? row.sound_enabled : true,
    };
  }

  function setSyncStatus(status) {
    syncStatus = status;
    updateSaveIndicator();
  }

  async function syncFromSupabase({ silent = false } = {}) {
    if (!supabaseClient) {
      setSyncStatus('local');
      return false;
    }
    setSyncStatus('syncing');
    try {
      const [usersRes, settingsRes, ordersRes, restocksRes] = await Promise.all([
        supabaseClient.from('staff_users').select('username').order('username', { ascending: true }),
        supabaseClient.from('app_settings').select('*').eq('id', 1).maybeSingle(),
        supabaseClient.from('orders').select('*').order('order_number', { ascending: true }),
        supabaseClient.from('restocks').select('*').order('created_at', { ascending: true }),
      ]);

      const firstErr = usersRes.error || settingsRes.error || ordersRes.error || restocksRes.error;
      if (firstErr) throw firstErr;

      const remoteUsers = normalizeUsers(usersRes.data || []);
      const remoteOrders = (ordersRes.data || []).map(mapOrderFromDb);
      const remoteRestocks = (restocksRes.data || []).map(mapRestockFromDb);
      const remoteSettings = settingsRes.data ? mapSettingsFromDb(settingsRes.data) : state.settings;
      const maxExisting = remoteOrders.reduce((max, o) => Math.max(max, o.orderNumber), 0);

      state = sanitizeState({
        version: SCHEMA_VERSION,
        nextOrderNumber: maxExisting + 1,
        settings: remoteSettings,
        users: remoteUsers,
        orders: remoteOrders,
        restocks: remoteRestocks,
        lastSavedAt: new Date().toISOString(),
      });
      saveState();
      setSyncStatus('synced');
      render();
      if (!document.getElementById('userModal').classList.contains('hidden')) {
        renderUserPicker();
      }
      if (!silent) showToast('Synced with Supabase!', 'ok');
      return true;
    } catch (err) {
      console.error('Supabase sync failed:', err);
      setSyncStatus('error');
      if (!silent) showToast('Could not reach Supabase — using local cache.', 'warn');
      return false;
    }
  }

  function scheduleRealtimeRefresh() {
    clearTimeout(realtimeTimer);
    realtimeTimer = setTimeout(() => {
      syncFromSupabase({ silent: true });
    }, 250);
  }

  function startRealtime() {
    if (!supabaseClient) return;
    try {
      supabaseClient
        .channel('chili-crush-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, scheduleRealtimeRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'restocks' }, scheduleRealtimeRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, scheduleRealtimeRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_users' }, scheduleRealtimeRefresh)
        .subscribe();
    } catch (err) {
      console.warn('Realtime subscription unavailable:', err);
    }
  }

  function saveState() {
    state.lastSavedAt = new Date().toISOString();
    try {
      const serialized = JSON.stringify(state);
      localStorage.setItem(STORAGE_KEY, serialized);
      localStorage.setItem(BACKUP_KEY, serialized);
      storageHealthy = true;
    } catch (err) {
      console.error('Failed to save state:', err);
      storageHealthy = false;
      showToast('Storage save failed! Please export a JSON backup now.', 'error');
    }
    updateSaveIndicator();
  }

  function updateSaveIndicator() {
    const el = document.getElementById('saveIndicator');
    const txt = document.getElementById('saveIndicatorText');
    if (!el || !txt) return;
    el.classList.toggle('error', !storageHealthy || syncStatus === 'error');
    el.classList.toggle('syncing', storageHealthy && syncStatus === 'syncing');
    el.classList.toggle('local', storageHealthy && syncStatus === 'local');

    if (!storageHealthy) {
      txt.textContent = 'Save Error!';
    } else if (syncStatus === 'synced') {
      txt.textContent = 'Synced';
    } else if (syncStatus === 'syncing') {
      txt.textContent = 'Syncing…';
    } else if (syncStatus === 'error') {
      txt.textContent = 'Offline';
    } else {
      txt.textContent = 'Local only';
    }
  }

  function renderUserLabels() {
    const label = currentUser || 'Pick User';
    const sideLabel = document.getElementById('sideUserLabel');
    const topLabel = document.getElementById('topbarUserLabel');
    if (sideLabel) sideLabel.textContent = currentUser ? `User: ${currentUser}` : 'Select User';
    if (topLabel) topLabel.textContent = label;
  }

  function renderUserPicker() {
    const listEl = document.getElementById('userPickerList');
    const hintEl = document.getElementById('userModalHint');
    const closeBtn = document.getElementById('closeUserModalBtn');
    if (!listEl) return;

    if (closeBtn) closeBtn.classList.toggle('hidden', !currentUser);

    const users = normalizeUsers(state.users);
    if (users.length === 0) {
      listEl.innerHTML = '<div class="user-choice-empty">No names yet. Add your name below to start!</div>';
    } else {
      listEl.innerHTML = users
        .map((name) => {
          const active = currentUser && currentUser.toLowerCase() === name.toLowerCase();
          return `
            <button type="button" class="user-choice-btn ${active ? 'is-active' : ''}" data-pick-user="${escapeHtml(name)}">
              <span>👤 ${escapeHtml(name)}</span>
              ${active ? '<span>✓</span>' : ''}
            </button>`;
        })
        .join('');
    }

    if (hintEl) {
      hintEl.textContent = supabaseConfigured
        ? 'Names are shared across all counter devices via Supabase.'
        : 'Running in local browser mode. Add Supabase keys in supabase-config.js to share across devices.';
    }
  }

  function openUserModal() {
    renderUserPicker();
    closeSidebar();
    openModal('userModal');
    setTimeout(() => {
      const inp = document.getElementById('newUsernameInput');
      if (inp && state.users.length === 0) inp.focus();
    }, 60);
  }

  function selectUser(username) {
    const clean = normalizeUsername(username);
    if (!clean) return;
    currentUser = clean;
    localStorage.setItem(USER_KEY, clean);
    if (!state.users.some((u) => u.toLowerCase() === clean.toLowerCase())) {
      state.users = normalizeUsers([...state.users, clean]);
      saveState();
    }
    renderUserLabels();
    closeModal('userModal');
    showToast(`Signed in as ${clean}`, 'ok');
  }

  async function addAndSelectUser(rawName) {
    const clean = normalizeUsername(rawName);
    if (!clean) {
      showToast('Please enter a name first.', 'warn');
      return;
    }

    if (supabaseClient) {
      setSyncStatus('syncing');
      try {
        const { error } = await supabaseClient
          .from('staff_users')
          .upsert({ username: clean }, { onConflict: 'username' });
        if (error) throw error;
        setSyncStatus('synced');
      } catch (err) {
        console.error('Failed to add user to Supabase:', err);
        setSyncStatus('error');
        showToast('Saved name locally (Supabase offline).', 'warn');
      }
    }

    selectUser(clean);
    const inp = document.getElementById('newUsernameInput');
    if (inp) inp.value = '';
  }

  const ui = {
    activeTab: 'ticket',
    quickPayment: 'cash',
    overrideWalkinLock: false,
    ticketDetailOpen: false,
    walkinDetailOpen: false,
    historyFilter: 'all',
    historySearch: '',
    tapBusy: false,
  };

  // Single-source-of-truth calculations
  function computeStats(targetState = state) {
    const s = targetState.settings;
    const restockSpicy = targetState.restocks.reduce((sum, r) => sum + r.spicy, 0);
    const restockCheese = targetState.restocks.reduce((sum, r) => sum + r.cheese, 0);
    const restockCola = targetState.restocks.reduce((sum, r) => sum + r.cola, 0);

    const totalSpicy = s.initSpicy + restockSpicy;
    const totalCheese = s.initCheese + restockCheese;
    const totalNoodles = totalSpicy + totalCheese;
    const totalCola = s.initCola + restockCola;

    let usedSpicy = 0;
    let usedCheese = 0;
    let usedCola = 0;
    let ticketNoodlesSold = 0;
    let walkinNoodlesSold = 0;
    let redeemedSet1 = 0;
    let redeemedSet2 = 0;
    let redeemedSpicy = 0;
    let redeemedCheese = 0;
    let walkinSet1Qty = 0;
    let walkinSet2Qty = 0;
    let walkinSet1Income = 0;
    let walkinSet2Income = 0;
    let upgradeCount = 0;
    let upgradeIncome = 0;
    const byPayment = { cash: 0, kpay: 0, wave: 0, free: 0 };

    const combos = {
      'ticket-set1-spicy': 0,
      'ticket-set1-cheese': 0,
      'ticket-set2-spicy': 0,
      'ticket-set2-cheese': 0,
      'walkin-set1-spicy': 0,
      'walkin-set1-cheese': 0,
      'walkin-set2-spicy': 0,
      'walkin-set2-cheese': 0,
    };

    let activeTicketOrders = 0;
    let activeWalkinOrders = 0;

    for (const o of targetState.orders) {
      if (o.status === 'void') continue;

      const key = `${o.source}-${o.set}-${o.flavor}`;
      if (key in combos) combos[key] += o.qty;

      const usesCola = o.set === 'set2' || o.upgradeCola;
      if (o.flavor === 'spicy') usedSpicy += o.qty;
      else usedCheese += o.qty;
      if (usesCola) usedCola += o.qty;

      if (o.source === 'ticket') {
        activeTicketOrders += 1;
        ticketNoodlesSold += o.qty;
        if (o.set === 'set1') redeemedSet1 += o.qty;
        else redeemedSet2 += o.qty;
        if (o.flavor === 'spicy') redeemedSpicy += o.qty;
        else redeemedCheese += o.qty;
        if (o.upgradeCola) {
          upgradeCount += o.qty;
          upgradeIncome += o.amountDue;
          if (o.paymentMethod in byPayment) byPayment[o.paymentMethod] += o.amountDue;
        }
      } else {
        activeWalkinOrders += 1;
        walkinNoodlesSold += o.qty;
        if (o.set === 'set1') {
          walkinSet1Qty += o.qty;
          walkinSet1Income += o.amountDue;
        } else {
          walkinSet2Qty += o.qty;
          walkinSet2Income += o.amountDue;
        }
        if (o.paymentMethod in byPayment) byPayment[o.paymentMethod] += o.amountDue;
      }
    }

    const physicalSpicy = totalSpicy - usedSpicy;
    const physicalCheese = totalCheese - usedCheese;
    const physicalNoodles = totalNoodles - (usedSpicy + usedCheese);
    const physicalCola = totalCola - usedCola;

    const unredeemedSet1 = Math.max(0, s.ticketsSet1 - redeemedSet1);
    const unredeemedSet2 = Math.max(0, s.ticketsSet2 - redeemedSet2);
    const unredeemedTotal = unredeemedSet1 + unredeemedSet2;

    const unredeemedSpicy = Math.max(0, s.ticketsSpicy - redeemedSpicy);
    const unredeemedCheese = Math.max(0, s.ticketsCheese - redeemedCheese);

    const reservedNoodles = unredeemedTotal;
    const reservedCola = unredeemedSet2;
    const reservedSpicy = unredeemedSpicy;
    const reservedCheese = unredeemedCheese;

    // Crucial: when tickets left == stock left, this hits 0 -> STOP WALK-INS!
    const walkinNoodlesAvailable = physicalNoodles - reservedNoodles;
    const walkinColaAvailable = physicalCola - reservedCola;
    const walkinSpicyAvailable = physicalSpicy - reservedSpicy;
    const walkinCheeseAvailable = physicalCheese - reservedCheese;

    const walkinIncome = walkinSet1Income + walkinSet2Income;
    const totalAtStallIncome = walkinIncome + upgradeIncome;

    return {
      totalSpicy,
      totalCheese,
      totalNoodles,
      totalCola,
      restockSpicy,
      restockCheese,
      restockCola,
      usedSpicy,
      usedCheese,
      usedCola,
      physicalSpicy,
      physicalCheese,
      physicalNoodles,
      physicalCola,
      ticketNoodlesSold,
      walkinNoodlesSold,
      redeemedSet1,
      redeemedSet2,
      redeemedSpicy,
      redeemedCheese,
      unredeemedSet1,
      unredeemedSet2,
      unredeemedSpicy,
      unredeemedCheese,
      unredeemedTotal,
      reservedNoodles,
      reservedCola,
      reservedSpicy,
      reservedCheese,
      walkinNoodlesAvailable,
      walkinColaAvailable,
      walkinSpicyAvailable,
      walkinCheeseAvailable,
      walkinSet1Qty,
      walkinSet2Qty,
      walkinSet1Income,
      walkinSet2Income,
      walkinIncome,
      upgradeCount,
      upgradeIncome,
      totalAtStallIncome,
      byPayment,
      combos,
      activeTicketOrders,
      activeWalkinOrders,
    };
  }

  // Helpers
  function fmtOrderNo(n) { return `#${String(n).padStart(3, '0')}`; }
  function fmtKs(n) { return `${Number(n || 0).toLocaleString('en-US')} Ks`; }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function paymentLabel(m) {
    return { prepaid: 'Pre-paid', cash: 'Cash', kpay: 'KPay', wave: 'WavePay', free: 'Free' }[m] || m;
  }

  function getLastActiveOrder() {
    let best = null;
    for (const o of state.orders) {
      if (o.status === 'void') continue;
      if (!best || o.orderNumber > best.orderNumber) best = o;
    }
    return best;
  }

  function playStopAlertSound() {
    if (!state.settings.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [520, 390, 520].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const start = ctx.currentTime + i * 0.2;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.24);
      });
      setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch {
      // ignore blocked audio
    }
  }

  function showToast(message, type = 'ok') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2500);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  function openSidebar() {
    document.getElementById('sidebar').classList.add('is-open');
    document.getElementById('sidebarBackdrop').classList.remove('hidden');
  }

  function closeSidebar() {
    document.getElementById('sidebar').classList.remove('is-open');
    document.getElementById('sidebarBackdrop').classList.add('hidden');
  }

  let confirmCallback = null;
  let confirmRequiredText = '';

  function openConfirmModal({ title, message, okLabel = 'Confirm', okClass = 'btn-primary', inputLabel = '', inputPlaceholder = '', requiredText = '', onConfirm }) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    const okBtn = document.getElementById('confirmOkBtn');
    okBtn.textContent = okLabel;
    okBtn.className = `btn ${okClass}`;

    const inputWrap = document.getElementById('confirmInputWrap');
    const inputEl = document.getElementById('confirmInput');
    const labelEl = document.getElementById('confirmInputLabel');
    confirmRequiredText = requiredText;

    if (inputLabel || requiredText) {
      inputWrap.classList.remove('hidden');
      labelEl.textContent = inputLabel;
      inputEl.value = '';
      inputEl.placeholder = inputPlaceholder;
      okBtn.disabled = Boolean(requiredText);
      setTimeout(() => inputEl.focus(), 50);
    } else {
      inputWrap.classList.add('hidden');
      inputEl.value = '';
      okBtn.disabled = false;
    }

    confirmCallback = onConfirm;
    openModal('confirmModal');
  }

  // STOP WALK-INS transition detector
  function checkStopWalkinAlert(prevStats, newStats) {
    const hitNoodleLimit = prevStats.walkinNoodlesAvailable > 0 && newStats.walkinNoodlesAvailable <= 0;
    const hitColaLimit =
      prevStats.walkinColaAvailable > 0 &&
      newStats.walkinColaAvailable <= 0 &&
      newStats.walkinNoodlesAvailable > 0;

    const hitSpicyLimit =
      prevStats.walkinSpicyAvailable > 0 &&
      newStats.walkinSpicyAvailable <= 0 &&
      newStats.walkinNoodlesAvailable > 0;
    const hitCheeseLimit =
      prevStats.walkinCheeseAvailable > 0 &&
      newStats.walkinCheeseAvailable <= 0 &&
      newStats.walkinNoodlesAvailable > 0;

    if (hitNoodleLimit) {
      ui.overrideWalkinLock = false;
      document.getElementById('stopModalTitle').textContent = '🛑 STOP SELLING TO WALK-INS!';
      document.getElementById('stopModalMessage').textContent =
        newStats.walkinNoodlesAvailable === 0
          ? 'Your remaining noodles stock now equals the tickets left to come. Save every remaining bowl for ticket buyers!'
          : `Remaining tickets (${newStats.reservedNoodles}) exceed remaining stock (${newStats.physicalNoodles}). Restock or check your count!`;
      document.getElementById('stopModalStats').innerHTML = `
        <div>🍜 Noodles Left: ${newStats.physicalNoodles}</div>
        <div>🎟️ Tickets Left: ${newStats.reservedNoodles} (Set 1: ${newStats.unredeemedSet1} · Set 2: ${newStats.unredeemedSet2})</div>
        <div>🌶️ Spicy safe: ${newStats.walkinSpicyAvailable} · 🧀 Cheese safe: ${newStats.walkinCheeseAvailable}</div>`;
      playStopAlertSound();
      openModal('stopWalkinModal');
    } else if (hitSpicyLimit || hitCheeseLimit) {
      ui.overrideWalkinLock = false;
      const flavName = hitSpicyLimit ? 'SPICY' : 'CHEESE';
      const physLeft = hitSpicyLimit ? newStats.physicalSpicy : newStats.physicalCheese;
      const resLeft = hitSpicyLimit ? newStats.reservedSpicy : newStats.reservedCheese;
      const otherText = hitSpicyLimit
        ? `🧀 Cheese walk-in still safe: ${newStats.walkinCheeseAvailable}`
        : `🌶️ Spicy walk-in still safe: ${newStats.walkinSpicyAvailable}`;
      document.getElementById('stopModalTitle').textContent = `🛑 STOP WALK-IN ${flavName}!`;
      document.getElementById('stopModalMessage').textContent =
        `Remaining ${flavName.toLowerCase()} bowls now match ${flavName.toLowerCase()} tickets left to come. Save them for ticket buyers!`;
      document.getElementById('stopModalStats').innerHTML = `
        <div>${hitSpicyLimit ? '🌶️ Spicy' : '🧀 Cheese'} Left: ${physLeft}</div>
        <div>🎟️ ${hitSpicyLimit ? 'Spicy' : 'Cheese'} Tickets Left: ${resLeft}</div>
        <div>${otherText}</div>`;
      playStopAlertSound();
      openModal('stopWalkinModal');
    } else if (hitColaLimit) {
      ui.overrideWalkinLock = false;
      document.getElementById('stopModalTitle').textContent = '🥤 STOP WALK-IN SET 2 (COLA)!';
      document.getElementById('stopModalMessage').textContent =
        'Remaining Cold Cola now matches Set 2 tickets left to come. Set 1 noodles are still safe to sell to walk-ins!';
      document.getElementById('stopModalStats').innerHTML = `
        <div>🥤 Cola Left: ${newStats.physicalCola}</div>
        <div>🎟️ Set 2 Tickets Left: ${newStats.reservedCola}</div>
        <div>🍜 Walk-in Set 1 Still Safe: ${newStats.walkinNoodlesAvailable}</div>`;
      playStopAlertSound();
      openModal('stopWalkinModal');
    }

    if (
      newStats.walkinNoodlesAvailable > 0 &&
      newStats.walkinColaAvailable > 0 &&
      newStats.walkinSpicyAvailable > 0 &&
      newStats.walkinCheeseAvailable > 0
    ) {
      ui.overrideWalkinLock = false;
    }
  }

  function validateOrderStock(stats, source, set, flavor, upgradeCola, qty) {
    const warnings = [];
    const physFlavor = flavor === 'spicy' ? stats.physicalSpicy : stats.physicalCheese;
    const flavorLabel = flavor === 'spicy' ? 'Spicy' : 'Cheese Spicy';

    if (qty > physFlavor) {
      warnings.push(`Only ${Math.max(0, physFlavor)} ${flavorLabel} noodles physically left!`);
    }
    if (source === 'ticket') {
      const availTicket = set === 'set1' ? stats.unredeemedSet1 : stats.unredeemedSet2;
      if (qty > availTicket) {
        warnings.push(`Only ${availTicket} ${set === 'set1' ? 'Set 1' : 'Set 2'} tickets left to come.`);
      }
      if (set === 'set2' && qty > stats.physicalCola) {
        warnings.push(`Only ${Math.max(0, stats.physicalCola)} Cola physically left!`);
      }
      if (upgradeCola && qty > stats.walkinColaAvailable) {
        warnings.push(`Only ${Math.max(0, stats.walkinColaAvailable)} extra Cola left (rest reserved for Set 2 tickets)!`);
      }
    } else {
      const flavWalkinAvail = flavor === 'spicy' ? stats.walkinSpicyAvailable : stats.walkinCheeseAvailable;
      if (qty > stats.walkinNoodlesAvailable) {
        warnings.push(`STOP! Only ${Math.max(0, stats.walkinNoodlesAvailable)} noodles safe for walk-ins (rest reserved for tickets)!`);
      } else if (qty > flavWalkinAvail) {
        warnings.push(`STOP! Only ${Math.max(0, flavWalkinAvail)} ${flavorLabel} bowls safe for walk-ins (rest reserved for ${flavorLabel} tickets)!`);
      }
      if (set === 'set2' && qty > stats.walkinColaAvailable) {
        warnings.push(`STOP! Only ${Math.max(0, stats.walkinColaAvailable)} Cola safe for walk-ins (rest reserved for Set 2 tickets)!`);
      }
    }
    return warnings;
  }

  async function commitOrder({ source, set, flavor, upgradeCola = false, qty = 1, paymentMethod = 'cash', note = '' }) {
    if (!currentUser) {
      openUserModal();
      showToast('Pick your name before recording an order.', 'warn');
      return;
    }

    const prevStats = computeStats();
    const isUpgrade = Boolean(source === 'ticket' && set === 'set1' && upgradeCola);
    let unitPrice = 0;
    let amountDue = 0;
    let finalPay = 'prepaid';

    if (source === 'walkin') {
      finalPay = paymentMethod;
      unitPrice = paymentMethod === 'free' ? 0 : set === 'set2' ? state.settings.priceSet2 : state.settings.priceSet1;
      amountDue = unitPrice * qty;
    } else if (isUpgrade) {
      finalPay = paymentMethod;
      unitPrice = paymentMethod === 'free' ? 0 : state.settings.upgradeColaPrice;
      amountDue = unitPrice * qty;
    }

    const now = new Date().toISOString();
    const actor = activeActor();
    const newId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const cleanNote = String(note || '').trim().slice(0, 80);

    let savedOrder = null;

    if (supabaseClient) {
      setSyncStatus('syncing');
      try {
        const { data, error } = await supabaseClient
          .from('orders')
          .insert({
            id: newId,
            source,
            set_type: set,
            flavor,
            upgrade_cola: isUpgrade,
            qty,
            note: cleanNote,
            payment_method: finalPay,
            unit_price: unitPrice,
            amount_due: amountDue,
            status: 'done',
            void_reason: '',
            created_by: actor,
            voided_by: '',
            created_at: now,
            updated_at: now,
          })
          .select()
          .single();
        if (error) throw error;
        savedOrder = mapOrderFromDb(data);
        setSyncStatus('synced');
      } catch (err) {
        console.error('Supabase insert order failed:', err);
        setSyncStatus('error');
        showToast('Offline — saved order locally!', 'warn');
      }
    }

    if (!savedOrder) {
      const orderNumber = state.nextOrderNumber;
      savedOrder = {
        id: newId,
        orderNumber,
        source,
        set,
        flavor,
        upgradeCola: isUpgrade,
        qty,
        note: cleanNote,
        paymentMethod: finalPay,
        unitPrice,
        amountDue,
        status: 'done',
        voidReason: '',
        createdBy: actor,
        voidedBy: '',
        createdAt: now,
        updatedAt: now,
      };
    }

    if (!state.orders.some((o) => o.id === savedOrder.id)) {
      state.orders.push(savedOrder);
    }
    state.nextOrderNumber = Math.max(state.nextOrderNumber, savedOrder.orderNumber + 1);
    saveState();

    const newStats = computeStats();
    const setShort = set === 'set1' ? (isUpgrade ? 'Set 1+Cola' : 'Set 1') : 'Set 2';
    const flavShort = flavor === 'spicy' ? 'Spicy' : 'Cheese';
    if (source === 'ticket') {
      const left = set === 'set1' ? newStats.unredeemedSet1 : newStats.unredeemedSet2;
      showToast(`🎟️ ${fmtOrderNo(savedOrder.orderNumber)} · ${setShort} ${flavShort} (${set === 'set1' ? 'Set 1' : 'Set 2'} left: ${left})`, 'ok');
    } else {
      showToast(`🚶 ${fmtOrderNo(savedOrder.orderNumber)} · ${setShort} ${flavShort} (+${fmtKs(amountDue)})`, 'ok');
    }

    render();
    checkStopWalkinAlert(prevStats, newStats);
  }

  function handleQuickTap(source, set, flavor) {
    if (ui.tapBusy) return;
    ui.tapBusy = true;
    setTimeout(() => { ui.tapBusy = false; }, 160);

    const stats = computeStats();
    const walkinAllLocked = source === 'walkin' && stats.walkinNoodlesAvailable <= 0 && !ui.overrideWalkinLock;
    const walkinFlavLocked =
      source === 'walkin' &&
      (flavor === 'spicy' ? stats.walkinSpicyAvailable <= 0 : stats.walkinCheeseAvailable <= 0) &&
      !ui.overrideWalkinLock;
    const walkinSet2Locked = source === 'walkin' && set === 'set2' && stats.walkinColaAvailable <= 0 && !ui.overrideWalkinLock;
    if (walkinAllLocked || walkinFlavLocked || walkinSet2Locked) {
      playStopAlertSound();
      showToast('Walk-in locked! Save remaining stock for ticket buyers.', 'error');
      return;
    }

    const warnings = validateOrderStock(stats, source, set, flavor, false, 1);
    if (warnings.length > 0) {
      openConfirmModal({
        title: '⚠️ Check Stock Before Adding',
        message: `${warnings.join(' ')} Add this order anyway?`,
        okLabel: 'Add Anyway',
        okClass: 'btn-warn',
        onConfirm: () => commitOrder({
          source,
          set,
          flavor,
          qty: 1,
          paymentMethod: source === 'walkin' ? ui.quickPayment : 'prepaid',
        }),
      });
      return;
    }

    commitOrder({
      source,
      set,
      flavor,
      qty: 1,
      paymentMethod: source === 'walkin' ? ui.quickPayment : 'prepaid',
    });
  }

  async function applyVoidOrder(order, reasonText) {
    const cleanReason = String(reasonText || '').trim().slice(0, 80);
    const now = new Date().toISOString();
    const actor = activeActor();

    order.status = 'void';
    order.voidReason = cleanReason;
    order.voidedBy = actor;
    order.updatedAt = now;
    saveState();

    if (supabaseClient) {
      setSyncStatus('syncing');
      try {
        const { error } = await supabaseClient
          .from('orders')
          .update({
            status: 'void',
            void_reason: cleanReason,
            voided_by: actor,
            updated_at: now,
          })
          .eq('id', order.id);
        if (error) throw error;
        setSyncStatus('synced');
      } catch (err) {
        console.error('Supabase void failed:', err);
        setSyncStatus('error');
        showToast('Voided locally (Supabase offline).', 'warn');
      }
    }

    const newStats = computeStats();
    if (newStats.walkinNoodlesAvailable > 0 && newStats.walkinColaAvailable > 0) {
      ui.overrideWalkinLock = false;
    }
    showToast(`Voided ${fmtOrderNo(order.orderNumber)} — stock returned.`, 'warn');
    render();
  }

  function voidOrderById(id) {
    const order = state.orders.find((o) => o.id === id);
    if (!order || order.status === 'void') return;
    openConfirmModal({
      title: `Undo / Void ${fmtOrderNo(order.orderNumber)}?`,
      message: 'This returns its stock (and ticket if applicable). Order number stays used so numbers never reset.',
      okLabel: 'Void Order',
      okClass: 'btn-danger',
      inputLabel: 'Reason (optional)',
      inputPlaceholder: 'e.g. Wrong tap',
      onConfirm: (reason) => {
        applyVoidOrder(order, reason);
      },
    });
  }

  // Rendering
  function render() {
    const stats = computeStats();
    renderChrome(stats);
    renderAlertBar(stats);
    renderTicketTab(stats);
    renderWalkinTab(stats);
    renderDashboard(stats);
    renderHistory();
    updateSaveIndicator();
  }

  function renderChrome(stats) {
    const meta = TAB_META[ui.activeTab] || TAB_META.ticket;
    document.getElementById('topbarTitle').textContent = meta.title;
    document.getElementById('topbarSub').textContent = meta.sub;
    document.getElementById('topbarNextOrder').textContent = fmtOrderNo(state.nextOrderNumber);

    document.getElementById('sideTicketLeft').textContent = stats.unredeemedTotal;
    const sw = document.getElementById('sideWalkinLeft');
    sw.textContent = stats.walkinNoodlesAvailable <= 0 ? 'STOP' : stats.walkinNoodlesAvailable;
    sw.classList.toggle('is-stop', stats.walkinNoodlesAvailable <= 0);

    document.getElementById('sidePhysicalNoodles').textContent = stats.physicalNoodles;
    document.getElementById('sidePhysicalCola').textContent = stats.physicalCola;
    document.getElementById('sideWalkinIncome').textContent = fmtKs(stats.totalAtStallIncome);

    document.getElementById('soundIcon').textContent = state.settings.soundEnabled ? '🔔' : '🔕';
    document.getElementById('soundLabel').textContent = state.settings.soundEnabled ? 'Alert On' : 'Muted';
    renderUserLabels();

    const last = getLastActiveOrder();
    const undoBtn = document.getElementById('undoLastBtn');
    const undoTxt = document.getElementById('undoLastText');
    if (last) {
      undoBtn.disabled = false;
      undoTxt.textContent = `Undo ${fmtOrderNo(last.orderNumber)}`;
    } else {
      undoBtn.disabled = true;
      undoTxt.textContent = 'Undo';
    }
  }

  function renderAlertBar(stats) {
    const bar = document.getElementById('alertBar');
    const msgs = [];
    let isDanger = false;
    const low = state.settings.lowThreshold;

    if (stats.physicalNoodles <= 0) {
      msgs.push('🛑 ALL NOODLES SOLD OUT!');
      isDanger = true;
    } else if (stats.walkinNoodlesAvailable === 0) {
      msgs.push(`🛑 STOP WALK-INS! Tickets left (${stats.reservedNoodles}) = noodles left (${stats.physicalNoodles}).`);
      isDanger = true;
    } else if (stats.walkinNoodlesAvailable < 0) {
      msgs.push(`🚨 SHORTAGE! ${stats.reservedNoodles} tickets left vs ${stats.physicalNoodles} noodles left.`);
      isDanger = true;
    } else if (stats.walkinNoodlesAvailable <= low) {
      msgs.push(`⚠️ Only ${stats.walkinNoodlesAvailable} walk-in noodles left!`);
    }

    if (stats.walkinNoodlesAvailable > 0 && stats.walkinColaAvailable <= 0 && stats.totalCola > 0) {
      msgs.push(`🥤 STOP WALK-IN SET 2! Cola reserved for Set 2 tickets (${stats.reservedCola}).`);
      isDanger = true;
    } else if (stats.walkinColaAvailable > 0 && stats.walkinColaAvailable <= low) {
      msgs.push(`🥤 Only ${stats.walkinColaAvailable} walk-in Cola left!`);
    }

    if (stats.physicalSpicy <= 0) { msgs.push('🌶️ Spicy OUT!'); isDanger = true; }
    else if (stats.walkinNoodlesAvailable > 0 && stats.walkinSpicyAvailable <= 0) {
      msgs.push(`🌶️ STOP WALK-IN SPICY (reserved: ${stats.reservedSpicy})`);
      isDanger = true;
    }
    if (stats.physicalCheese <= 0) { msgs.push('🧀 Cheese OUT!'); isDanger = true; }
    else if (stats.walkinNoodlesAvailable > 0 && stats.walkinCheeseAvailable <= 0) {
      msgs.push(`🧀 STOP WALK-IN CHEESE (reserved: ${stats.reservedCheese})`);
      isDanger = true;
    }

    if (msgs.length === 0) {
      bar.classList.add('hidden');
      bar.textContent = '';
    } else {
      bar.classList.remove('hidden');
      bar.classList.toggle('danger', isDanger);
      bar.textContent = msgs.join('  •  ');
    }
  }

  function renderRecentList(containerId, countId, source) {
    const all = state.orders
      .filter((o) => o.source === source)
      .sort((a, b) => b.orderNumber - a.orderNumber);
    const activeCount = all.filter((o) => o.status !== 'void').length;
    document.getElementById(countId).textContent = `${activeCount} recorded`;

    const slice = all.slice(0, 25);
    const el = document.getElementById(containerId);
    if (slice.length === 0) {
      el.innerHTML = `<div class="empty-line">No ${source === 'ticket' ? 'ticket' : 'walk-in'} orders yet. Tap a button above after preparing!</div>`;
      return;
    }

    el.innerHTML = slice
      .map((o) => {
        const setStr = o.set === 'set1' ? (o.upgradeCola ? 'Set 1 + Cola' : 'Set 1') : 'Set 2';
        const flavStr = o.flavor === 'spicy' ? '🌶️ Spicy' : '🧀 Cheese';
        const byStr = o.createdBy ? `by ${escapeHtml(o.createdBy)}` : '';
        const meta = [
          fmtTime(o.createdAt),
          byStr,
          o.note ? escapeHtml(o.note) : '',
          o.source === 'walkin' || o.upgradeCola ? paymentLabel(o.paymentMethod) : 'Pre-paid',
        ]
          .filter(Boolean)
          .join(' · ');
        const amtHtml =
          o.status === 'void'
            ? '<span class="badge badge-void">VOID</span>'
            : o.source === 'walkin' || o.upgradeCola
            ? `<span class="recent-amt">${fmtKs(o.amountDue)}</span>`
            : '';
        const actionHtml =
          o.status === 'void'
            ? ''
            : `<button class="btn btn-ghost btn-xs" data-void-id="${o.id}" type="button">Undo</button>`;
        return `
          <div class="recent-row ${o.status === 'void' ? 'is-void' : ''}">
            <div class="recent-main">
              <span class="recent-num">${fmtOrderNo(o.orderNumber)}</span>
              <div class="recent-text">
                <div class="recent-item">${o.qty} × ${setStr} · ${flavStr}</div>
                <div class="recent-meta">${meta}</div>
              </div>
            </div>
            <div class="recent-right">
              ${amtHtml}
              ${actionHtml}
            </div>
          </div>`;
      })
      .join('');
  }

  function renderTicketTab(stats) {
    document.getElementById('tkSet1Left').textContent = stats.unredeemedSet1;
    document.getElementById('tkSet1DoneSub').textContent = `${stats.redeemedSet1} / ${state.settings.ticketsSet1} done`;
    document.getElementById('tkSet2Left').textContent = stats.unredeemedSet2;
    document.getElementById('tkSet2DoneSub').textContent = `${stats.redeemedSet2} / ${state.settings.ticketsSet2} done`;
    document.getElementById('tkTotalLeft').textContent = stats.unredeemedTotal;
    document.getElementById('tkTotalDoneSub').textContent = `🌶️ ${stats.unredeemedSpicy} · 🧀 ${stats.unredeemedCheese} left`;
    document.getElementById('tkPhysicalNoodles').textContent = stats.physicalNoodles;
    document.getElementById('tkFlavorSub').textContent = `🌶️ ${stats.physicalSpicy} · 🧀 ${stats.physicalCheese} · 🥤 ${stats.physicalCola}`;

    ['set1', 'set2'].forEach((set) => {
      ['spicy', 'cheese'].forEach((flavor) => {
        const phys = flavor === 'spicy' ? stats.physicalSpicy : stats.physicalCheese;
        document.getElementById(`meta-ticket-${set}-${flavor}`).textContent = `${stats.combos[`ticket-${set}-${flavor}`]} done`;
        document.getElementById(`stk-ticket-${set}-${flavor}`).textContent = phys <= 0 ? 'OUT!' : `Stock: ${phys}`;
      });
    });

    document.getElementById('ticketDetailForm').classList.toggle('hidden', !ui.ticketDetailOpen);
    document.getElementById('toggleTicketDetailBtn').setAttribute('aria-expanded', String(ui.ticketDetailOpen));

    const showUpg = document.getElementById('tkSetSelect').value === 'set1';
    document.getElementById('tkUpgradeWrap').classList.toggle('hidden', !showUpg);
    if (!showUpg) document.getElementById('tkUpgradeColaCheck').checked = false;
    document.getElementById('tkUpgradePayWrap').classList.toggle('hidden', !document.getElementById('tkUpgradeColaCheck').checked);

    renderRecentList('ticketRecentList', 'ticketRecentCount', 'ticket');
  }

  function renderWalkinTab(stats) {
    const low = state.settings.lowThreshold;

    const nCard = document.getElementById('wkNoodlesCard');
    document.getElementById('wkCanSellNoodles').textContent = stats.walkinNoodlesAvailable;
    nCard.classList.toggle('is-out', stats.walkinNoodlesAvailable <= 0);
    nCard.classList.toggle('is-low', stats.walkinNoodlesAvailable > 0 && stats.walkinNoodlesAvailable <= low);
    document.getElementById('wkCanSellNoodlesSub').textContent =
      stats.walkinNoodlesAvailable <= 0
        ? 'STOP WALK-INS!'
        : `🌶️ ${Math.max(0, stats.walkinSpicyAvailable)} · 🧀 ${Math.max(0, stats.walkinCheeseAvailable)} safe`;

    const cCard = document.getElementById('wkColaCard');
    document.getElementById('wkCanSellCola').textContent = stats.walkinColaAvailable;
    cCard.classList.toggle('is-out', stats.walkinColaAvailable <= 0);
    cCard.classList.toggle('is-low', stats.walkinColaAvailable > 0 && stats.walkinColaAvailable <= low);
    document.getElementById('wkCanSellColaSub').textContent =
      stats.walkinColaAvailable <= 0 ? 'Set 2 reserved!' : 'For Set 2 walk-ins';

    document.getElementById('wkSoldTotal').textContent = stats.walkinNoodlesSold;
    document.getElementById('wkSoldSplitSub').textContent = `Set 1: ${stats.walkinSet1Qty} · Set 2: ${stats.walkinSet2Qty}`;
    document.getElementById('wkIncomeTotal').textContent = fmtKs(stats.totalAtStallIncome);

    document.querySelectorAll('#quickPayToggle .pay-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.qpay === ui.quickPayment);
    });

    document.getElementById('price-walkin-set1-a').textContent = fmtKs(state.settings.priceSet1);
    document.getElementById('price-walkin-set1-b').textContent = fmtKs(state.settings.priceSet1);
    document.getElementById('price-walkin-set2-a').textContent = fmtKs(state.settings.priceSet2);
    document.getElementById('price-walkin-set2-b').textContent = fmtKs(state.settings.priceSet2);

    const allLocked = stats.walkinNoodlesAvailable <= 0;
    const colaLocked = stats.walkinColaAvailable <= 0;
    const spicyLocked = stats.walkinSpicyAvailable <= 0;
    const cheeseLocked = stats.walkinCheeseAvailable <= 0;
    const showBanner = allLocked || colaLocked || spicyLocked || cheeseLocked;

    document.getElementById('walkinCard').classList.toggle('is-locked', allLocked && !ui.overrideWalkinLock);
    document.getElementById('walkinLockBanner').classList.toggle('hidden', !showBanner);

    if (showBanner) {
      const reasons = [];
      if (allLocked) {
        document.getElementById('walkinLockTitle').textContent = '🛑 STOP WALK-INS — TICKETS ONLY!';
        reasons.push(`Noodles left (${stats.physicalNoodles}) ≤ tickets left (${stats.reservedNoodles}).`);
      } else {
        document.getElementById('walkinLockTitle').textContent = '⚠️ SOME WALK-INS LOCKED — TICKETS RESERVED';
        if (spicyLocked) reasons.push(`Spicy left (${stats.physicalSpicy}) ≤ Spicy tickets left (${stats.reservedSpicy}).`);
        if (cheeseLocked) reasons.push(`Cheese left (${stats.physicalCheese}) ≤ Cheese tickets left (${stats.reservedCheese}).`);
        if (colaLocked) reasons.push(`Cola left (${stats.physicalCola}) ≤ Set 2 tickets left (${stats.reservedCola}).`);
      }
      document.getElementById('walkinLockMsg').textContent = reasons.join(' ');
      document.getElementById('toggleOverrideBtn').textContent = ui.overrideWalkinLock ? 'Lock Again' : 'Unlock Override';
    }

    ['set1', 'set2'].forEach((set) => {
      ['spicy', 'cheese'].forEach((flavor) => {
        const flavWalkin = flavor === 'spicy' ? stats.walkinSpicyAvailable : stats.walkinCheeseAvailable;
        const maxSell =
          set === 'set2'
            ? Math.min(flavWalkin, stats.walkinNoodlesAvailable, stats.walkinColaAvailable)
            : Math.min(flavWalkin, stats.walkinNoodlesAvailable);
        document.getElementById(`meta-walkin-${set}-${flavor}`).textContent = `${stats.combos[`walkin-${set}-${flavor}`]} sold`;
        document.getElementById(`stk-walkin-${set}-${flavor}`).textContent = maxSell <= 0 ? 'STOP / 0' : `Can sell: ${maxSell}`;
      });
    });

    document.querySelectorAll('.tap-btn').forEach((btn) => {
      const src = btn.dataset.quickSource;
      const set = btn.dataset.quickSet;
      const flavor = btn.dataset.quickFlavor;
      const phys = flavor === 'spicy' ? stats.physicalSpicy : stats.physicalCheese;
      btn.classList.toggle('is-out-stock', phys <= 0);
      if (src === 'walkin') {
        const flavBlocked = flavor === 'spicy' ? spicyLocked : cheeseLocked;
        const blocked = !ui.overrideWalkinLock && (allLocked || flavBlocked || (set === 'set2' && colaLocked));
        btn.disabled = blocked;
        btn.classList.toggle('is-blocked', blocked);
      } else {
        btn.disabled = false;
        btn.classList.remove('is-blocked');
      }
    });

    document.getElementById('walkinDetailForm').classList.toggle('hidden', !ui.walkinDetailOpen);
    document.getElementById('toggleWalkinDetailBtn').setAttribute('aria-expanded', String(ui.walkinDetailOpen));

    renderRecentList('walkinRecentList', 'walkinRecentCount', 'walkin');
  }

  function renderDashboard(stats) {
    const low = state.settings.lowThreshold;

    const nBox = document.getElementById('availNoodlesBox');
    const nBadge = document.getElementById('availNoodlesBadge');
    const nBar = document.getElementById('availNoodlesBar');
    document.getElementById('availNoodlesVal').textContent = stats.walkinNoodlesAvailable;
    document.getElementById('availNoodlesFormula').textContent = `${stats.physicalNoodles} physical left − ${stats.reservedNoodles} tickets left`;
    const nPool = Math.max(1, stats.totalNoodles - (state.settings.ticketsSet1 + state.settings.ticketsSet2));
    nBar.style.width = `${Math.max(0, Math.min(100, (stats.walkinNoodlesAvailable / nPool) * 100))}%`;
    nBox.classList.toggle('is-out', stats.walkinNoodlesAvailable <= 0);
    nBox.classList.toggle('is-low', stats.walkinNoodlesAvailable > 0 && stats.walkinNoodlesAvailable <= low);
    nBadge.className = 'status-badge' + (stats.walkinNoodlesAvailable <= 0 ? ' out' : stats.walkinNoodlesAvailable <= low ? ' low' : '');
    nBadge.textContent = stats.walkinNoodlesAvailable <= 0 ? 'STOP Walk-ins' : stats.walkinNoodlesAvailable <= low ? 'Running Low' : 'Safe to Sell';
    nBar.className = 'progress-fill' + (stats.walkinNoodlesAvailable <= 0 ? ' out' : stats.walkinNoodlesAvailable <= low ? ' low' : '');

    const cBox = document.getElementById('availColaBox');
    const cBadge = document.getElementById('availColaBadge');
    const cBar = document.getElementById('availColaBar');
    document.getElementById('availColaVal').textContent = stats.walkinColaAvailable;
    document.getElementById('availColaFormula').textContent = `${stats.physicalCola} physical left − ${stats.reservedCola} Set 2 tickets left`;
    const cPool = Math.max(1, stats.totalCola - state.settings.ticketsSet2);
    cBar.style.width = `${Math.max(0, Math.min(100, (stats.walkinColaAvailable / cPool) * 100))}%`;
    cBox.classList.toggle('is-out', stats.walkinColaAvailable <= 0);
    cBox.classList.toggle('is-low', stats.walkinColaAvailable > 0 && stats.walkinColaAvailable <= low);
    cBadge.className = 'status-badge' + (stats.walkinColaAvailable <= 0 ? ' out' : stats.walkinColaAvailable <= low ? ' low' : '');
    cBadge.textContent = stats.walkinColaAvailable <= 0 ? 'Reserved' : stats.walkinColaAvailable <= low ? 'Running Low' : 'Safe to Sell';
    cBar.className = 'progress-fill' + (stats.walkinColaAvailable <= 0 ? ' out' : stats.walkinColaAvailable <= low ? ' low' : '');

    // Per-flavor walk-in availability cards
    const sBox = document.getElementById('availSpicyBox');
    const sBadge = document.getElementById('availSpicyBadge');
    const sBar = document.getElementById('availSpicyBar');
    document.getElementById('availSpicyVal').textContent = stats.walkinSpicyAvailable;
    document.getElementById('availSpicyFormula').textContent = `${stats.physicalSpicy} physical left − ${stats.reservedSpicy} Spicy tickets left`;
    const sPool = Math.max(1, stats.totalSpicy - state.settings.ticketsSpicy);
    sBar.style.width = `${Math.max(0, Math.min(100, (stats.walkinSpicyAvailable / sPool) * 100))}%`;
    sBox.classList.toggle('is-out', stats.walkinSpicyAvailable <= 0);
    sBox.classList.toggle('is-low', stats.walkinSpicyAvailable > 0 && stats.walkinSpicyAvailable <= low);
    sBadge.className = 'status-badge' + (stats.walkinSpicyAvailable <= 0 ? ' out' : stats.walkinSpicyAvailable <= low ? ' low' : '');
    sBadge.textContent = stats.walkinSpicyAvailable <= 0 ? 'STOP Spicy' : stats.walkinSpicyAvailable <= low ? 'Running Low' : 'Safe to Sell';
    sBar.className = 'progress-fill' + (stats.walkinSpicyAvailable <= 0 ? ' out' : stats.walkinSpicyAvailable <= low ? ' low' : '');

    const chBox = document.getElementById('availCheeseBox');
    const chBadge = document.getElementById('availCheeseBadge');
    const chBar = document.getElementById('availCheeseBar');
    document.getElementById('availCheeseVal').textContent = stats.walkinCheeseAvailable;
    document.getElementById('availCheeseFormula').textContent = `${stats.physicalCheese} physical left − ${stats.reservedCheese} Cheese tickets left`;
    const chPool = Math.max(1, stats.totalCheese - state.settings.ticketsCheese);
    chBar.style.width = `${Math.max(0, Math.min(100, (stats.walkinCheeseAvailable / chPool) * 100))}%`;
    chBox.classList.toggle('is-out', stats.walkinCheeseAvailable <= 0);
    chBox.classList.toggle('is-low', stats.walkinCheeseAvailable > 0 && stats.walkinCheeseAvailable <= low);
    chBadge.className = 'status-badge' + (stats.walkinCheeseAvailable <= 0 ? ' out' : stats.walkinCheeseAvailable <= low ? ' low' : '');
    chBadge.textContent = stats.walkinCheeseAvailable <= 0 ? 'STOP Cheese' : stats.walkinCheeseAvailable <= low ? 'Running Low' : 'Safe to Sell';
    chBar.className = 'progress-fill' + (stats.walkinCheeseAvailable <= 0 ? ' out' : stats.walkinCheeseAvailable <= low ? ' low' : '');

    document.getElementById('statSpicyLeft').textContent = stats.physicalSpicy;
    document.getElementById('statSpicyMeta').textContent = `Total: ${stats.totalSpicy} (+${stats.restockSpicy}) · Used: ${stats.usedSpicy}`;
    document.getElementById('barSpicy').style.width = `${Math.max(0, Math.min(100, (stats.physicalSpicy / Math.max(1, stats.totalSpicy)) * 100))}%`;

    document.getElementById('statCheeseLeft').textContent = stats.physicalCheese;
    document.getElementById('statCheeseMeta').textContent = `Total: ${stats.totalCheese} (+${stats.restockCheese}) · Used: ${stats.usedCheese}`;
    document.getElementById('barCheese').style.width = `${Math.max(0, Math.min(100, (stats.physicalCheese / Math.max(1, stats.totalCheese)) * 100))}%`;

    document.getElementById('statColaLeft').textContent = stats.physicalCola;
    document.getElementById('statColaMeta').textContent = `Total: ${stats.totalCola} (+${stats.restockCola}) · Used: ${stats.usedCola}`;
    document.getElementById('barCola').style.width = `${Math.max(0, Math.min(100, (stats.physicalCola / Math.max(1, stats.totalCola)) * 100))}%`;

    const t1 = state.settings.ticketsSet1;
    const t2 = state.settings.ticketsSet2;
    document.getElementById('tsSet1Count').textContent = `${stats.redeemedSet1} / ${t1} done`;
    document.getElementById('tsSet1Bar').style.width = `${Math.max(0, Math.min(100, (stats.redeemedSet1 / Math.max(1, t1)) * 100))}%`;
    document.getElementById('tsSet1Left').textContent = `${stats.unredeemedSet1} left to come`;

    document.getElementById('tsSet2Count').textContent = `${stats.redeemedSet2} / ${t2} done`;
    document.getElementById('tsSet2Bar').style.width = `${Math.max(0, Math.min(100, (stats.redeemedSet2 / Math.max(1, t2)) * 100))}%`;
    document.getElementById('tsSet2Left').textContent = `${stats.unredeemedSet2} left to come`;

    const tSp = state.settings.ticketsSpicy;
    const tCh = state.settings.ticketsCheese;
    document.getElementById('tsSpicyCount').textContent = `${stats.redeemedSpicy} / ${tSp} done`;
    document.getElementById('tsSpicyBar').style.width = `${Math.max(0, Math.min(100, (stats.redeemedSpicy / Math.max(1, tSp)) * 100))}%`;
    document.getElementById('tsSpicyLeft').textContent = `${stats.unredeemedSpicy} left to come`;

    document.getElementById('tsCheeseCount').textContent = `${stats.redeemedCheese} / ${tCh} done`;
    document.getElementById('tsCheeseBar').style.width = `${Math.max(0, Math.min(100, (stats.redeemedCheese / Math.max(1, tCh)) * 100))}%`;
    document.getElementById('tsCheeseLeft').textContent = `${stats.unredeemedCheese} left to come`;

    document.getElementById('tsTotalSoldBreakdown').textContent = `${stats.ticketNoodlesSold} Ticket · ${stats.walkinNoodlesSold} Walk-in`;
    document.getElementById('tsFlavorSplit').textContent = `Spicy: ${stats.usedSpicy} · Cheese: ${stats.usedCheese} · Cola used: ${stats.usedCola}`;

    document.getElementById('revGrand').textContent = fmtKs(stats.totalAtStallIncome);
    document.getElementById('revWalkinSub').textContent =
      stats.upgradeCount > 0
        ? `${stats.walkinNoodlesSold} walk-in + ${stats.upgradeCount} Cola upgrades`
        : `${stats.walkinNoodlesSold} walk-in bowls sold`;
    document.getElementById('revWalkinSplit').textContent = `${fmtKs(stats.walkinSet1Income)} / ${fmtKs(stats.walkinSet2Income)}`;
    document.getElementById('revWalkinQtySplit').textContent = `Set 1: ${stats.walkinSet1Qty} · Set 2: ${stats.walkinSet2Qty}`;
    document.getElementById('revUpgrades').textContent = fmtKs(stats.upgradeIncome);
    document.getElementById('revUpgradesSub').textContent = `${stats.upgradeCount} extra Colas (+${fmtKs(state.settings.upgradeColaPrice)})`;

    document.getElementById('paymentBreakdown').innerHTML = `
      <span class="pay-chip">Cash: ${fmtKs(stats.byPayment.cash)}</span>
      <span class="pay-chip">KPay: ${fmtKs(stats.byPayment.kpay)}</span>
      <span class="pay-chip">WavePay: ${fmtKs(stats.byPayment.wave)}</span>
    `;
    document.getElementById('incomeFootnote').textContent =
      `Pre-sold tickets (Set 1: ${t1}, Set 2: ${t2} — ${stats.ticketNoodlesSold} redeemed) are already paid and excluded from income.`;
  }

  function renderHistory() {
    const dbModeEl = document.getElementById('safetyDbMode');
    if (dbModeEl) {
      dbModeEl.textContent =
        syncStatus === 'synced'
          ? 'Supabase Connected (Live)'
          : syncStatus === 'syncing'
          ? 'Supabase Syncing…'
          : syncStatus === 'error'
          ? 'Supabase Offline (Local Cache)'
          : 'Local browser only';
    }
    document.getElementById('safetyNextOrder').textContent = fmtOrderNo(state.nextOrderNumber);
    document.getElementById('safetyLastSaved').textContent = fmtDateTime(state.lastSavedAt);
    document.getElementById('safetyRecordCount').textContent = state.orders.length;

    const q = ui.historySearch.trim().toLowerCase();
    const rows = state.orders
      .slice()
      .sort((a, b) => b.orderNumber - a.orderNumber)
      .filter((o) => {
        if (ui.historyFilter === 'ticket' && o.source !== 'ticket') return false;
        if (ui.historyFilter === 'walkin' && o.source !== 'walkin') return false;
        if (ui.historyFilter === 'void' && o.status !== 'void') return false;
        if (q) {
          const hay = `${fmtOrderNo(o.orderNumber)} ${o.orderNumber} ${o.note} ${o.voidReason} ${o.createdBy} ${o.voidedBy}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    const tbody = document.getElementById('historyTableBody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;color:#8a757f;padding:22px;">No orders found.</td></tr>';
    } else {
      tbody.innerHTML = rows
        .map((o) => {
          const setStr = o.set === 'set1' ? (o.upgradeCola ? 'Set 1 + Cola' : 'Set 1') : 'Set 2';
          const flavStr = o.flavor === 'spicy' ? 'Spicy' : 'Cheese';
          const incomeStr = o.source === 'ticket' && !o.upgradeCola ? '—' : fmtKs(o.amountDue);
          const byCell = o.status === 'void' && o.voidedBy
            ? `${escapeHtml(o.createdBy || 'Unknown')} <small style="color:#9ca3af;">(void: ${escapeHtml(o.voidedBy)})</small>`
            : escapeHtml(o.createdBy || 'Unknown');
          const actionHtml =
            o.status === 'void'
              ? '<span style="font-size:0.74rem;color:#9ca3af;">Voided</span>'
              : `<button class="btn btn-ghost btn-xs" data-void-id="${o.id}" type="button">Void</button>`;
          return `
            <tr class="${o.status === 'void' ? 'is-void' : ''}">
              <td><strong>${fmtOrderNo(o.orderNumber)}</strong></td>
              <td>${fmtTime(o.createdAt)}</td>
              <td>${o.source === 'ticket' ? 'Ticket' : 'Walk-in'}</td>
              <td>${setStr} · ${flavStr}</td>
              <td>${o.qty}</td>
              <td>${escapeHtml(o.note || '—')}</td>
              <td>${paymentLabel(o.paymentMethod)}</td>
              <td>${incomeStr}</td>
              <td>${byCell}</td>
              <td><span class="badge badge-${o.status}">${o.status.toUpperCase()}</span></td>
              <td class="no-print">${actionHtml}</td>
            </tr>`;
        })
        .join('');
    }

    const rLog = document.getElementById('restockLogList');
    if (state.restocks.length === 0) {
      rLog.innerHTML = '<div style="color:#8a757f;font-size:0.82rem;padding:8px 0;">No restocks added yet.</div>';
    } else {
      rLog.innerHTML = state.restocks
        .slice()
        .reverse()
        .map((r) => {
          const parts = [];
          if (r.spicy) parts.push(`Spicy +${r.spicy}`);
          if (r.cheese) parts.push(`Cheese +${r.cheese}`);
          if (r.cola) parts.push(`Cola +${r.cola}`);
          const who = r.createdBy ? ` · by ${escapeHtml(r.createdBy)}` : '';
          return `
            <div class="restock-item">
              <div><strong>${parts.join(' · ')}</strong>${r.note ? ` — ${escapeHtml(r.note)}` : ''}<span style="color:#8a757f;font-size:0.74rem;">${who}</span></div>
              <span style="color:#8a757f;font-size:0.74rem;">${fmtDateTime(r.createdAt)}</span>
            </div>`;
        })
        .join('');
    }
  }

  // Setup & Restock
  function openSetupModal() {
    const s = state.settings;
    document.getElementById('initSpicy').value = s.initSpicy;
    document.getElementById('initCheese').value = s.initCheese;
    document.getElementById('initCola').value = s.initCola;
    document.getElementById('ticketsSet1').value = s.ticketsSet1;
    document.getElementById('ticketsSet2').value = s.ticketsSet2;
    document.getElementById('ticketsSpicy').value = s.ticketsSpicy;
    document.getElementById('ticketsCheese').value = s.ticketsCheese;
    document.getElementById('priceSet1').value = s.priceSet1;
    document.getElementById('priceSet2').value = s.priceSet2;
    document.getElementById('lowThreshold').value = s.lowThreshold;
    updateSetupPreview();
    closeSidebar();
    openModal('setupModal');
  }

  function updateSetupPreview() {
    const initSpicy = safeInt(document.getElementById('initSpicy').value, 0);
    const initCheese = safeInt(document.getElementById('initCheese').value, 0);
    const initCola = safeInt(document.getElementById('initCola').value, 0);
    const t1 = safeInt(document.getElementById('ticketsSet1').value, 0);
    const t2 = safeInt(document.getElementById('ticketsSet2').value, 0);
    const tSp = safeInt(document.getElementById('ticketsSpicy').value, 0);
    const tCh = safeInt(document.getElementById('ticketsCheese').value, 0);
    const rSp = state.restocks.reduce((sum, r) => sum + r.spicy, 0);
    const rCh = state.restocks.reduce((sum, r) => sum + r.cheese, 0);
    const rC = state.restocks.reduce((sum, r) => sum + r.cola, 0);
    const wn = initSpicy + initCheese + rSp + rCh - (t1 + t2);
    const wsp = initSpicy + rSp - tSp;
    const wch = initCheese + rCh - tCh;
    const wc = initCola + rC - t2;

    const preview = document.getElementById('setupPreview');
    preview.classList.toggle('is-bad', wn <= 0 || wc <= 0 || wsp <= 0 || wch <= 0);
    preview.textContent =
      wn <= 0
        ? `⚠️ After reserving ${t1 + t2} tickets, walk-in pool is ${wn} noodles (🌶️ ${wsp} · 🧀 ${wch} — Tickets only!).`
        : `Safe for walk-ins: ${wn} Noodles (🌶️ ${wsp} Spicy · 🧀 ${wch} Cheese), ${wc} Cola.`;
  }

  async function pushSettingsToSupabase() {
    if (!supabaseClient) return;
    setSyncStatus('syncing');
    try {
      const s = state.settings;
      const { error } = await supabaseClient.from('app_settings').upsert({
        id: 1,
        init_spicy: s.initSpicy,
        init_cheese: s.initCheese,
        init_cola: s.initCola,
        tickets_set1: s.ticketsSet1,
        tickets_set2: s.ticketsSet2,
        tickets_spicy: s.ticketsSpicy,
        tickets_cheese: s.ticketsCheese,
        price_set1: s.priceSet1,
        price_set2: s.priceSet2,
        upgrade_cola_price: s.upgradeColaPrice,
        low_threshold: s.lowThreshold,
        sound_enabled: s.soundEnabled,
        updated_by: activeActor(),
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      setSyncStatus('synced');
    } catch (err) {
      console.error('Supabase settings save failed:', err);
      setSyncStatus('error');
      showToast('Settings saved locally (Supabase offline).', 'warn');
    }
  }

  async function handleSaveSetup(e) {
    e.preventDefault();
    const prevStats = computeStats();
    state.settings.initSpicy = safeInt(document.getElementById('initSpicy').value, 0);
    state.settings.initCheese = safeInt(document.getElementById('initCheese').value, 0);
    state.settings.initCola = safeInt(document.getElementById('initCola').value, 0);
    state.settings.ticketsSet1 = safeInt(document.getElementById('ticketsSet1').value, 0);
    state.settings.ticketsSet2 = safeInt(document.getElementById('ticketsSet2').value, 0);
    state.settings.ticketsSpicy = safeInt(document.getElementById('ticketsSpicy').value, 0);
    state.settings.ticketsCheese = safeInt(document.getElementById('ticketsCheese').value, 0);
    state.settings.priceSet1 = safeInt(document.getElementById('priceSet1').value, 0);
    state.settings.priceSet2 = safeInt(document.getElementById('priceSet2').value, 0);
    state.settings.lowThreshold = safeInt(document.getElementById('lowThreshold').value, 10, 1);

    saveState();
    await pushSettingsToSupabase();
    closeModal('setupModal');
    const newStats = computeStats();
    showToast('Settings saved!', 'ok');
    render();
    checkStopWalkinAlert(prevStats, newStats);
  }

  async function handleSaveRestock(e) {
    e.preventDefault();
    if (!currentUser) {
      openUserModal();
      showToast('Pick your name before adding restock.', 'warn');
      return;
    }
    const spicy = safeInt(document.getElementById('addSpicy').value, 0);
    const cheese = safeInt(document.getElementById('addCheese').value, 0);
    const cola = safeInt(document.getElementById('addCola').value, 0);
    const note = document.getElementById('restockNote').value.trim();

    if (spicy === 0 && cheese === 0 && cola === 0) {
      showToast('Enter at least 1 item to restock.', 'warn');
      return;
    }

    const entry = {
      id: `rst_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      spicy,
      cheese,
      cola,
      note,
      createdBy: activeActor(),
      createdAt: new Date().toISOString(),
    };
    state.restocks.push(entry);
    saveState();

    if (supabaseClient) {
      setSyncStatus('syncing');
      try {
        const { error } = await supabaseClient.from('restocks').insert({
          id: entry.id,
          spicy: entry.spicy,
          cheese: entry.cheese,
          cola: entry.cola,
          note: entry.note,
          created_by: entry.createdBy,
          created_at: entry.createdAt,
        });
        if (error) throw error;
        setSyncStatus('synced');
      } catch (err) {
        console.error('Supabase restock failed:', err);
        setSyncStatus('error');
        showToast('Restock saved locally (Supabase offline).', 'warn');
      }
    }

    document.getElementById('addSpicy').value = '0';
    document.getElementById('addCheese').value = '0';
    document.getElementById('addCola').value = '0';
    document.getElementById('restockNote').value = '';
    closeModal('restockModal');
    const newStats = computeStats();
    if (newStats.walkinNoodlesAvailable > 0 && newStats.walkinColaAvailable > 0) {
      ui.overrideWalkinLock = false;
    }
    showToast(`Restocked (+${spicy} Spicy, +${cheese} Cheese, +${cola} Cola).`, 'ok');
    render();
  }

  // Export & Backup
  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvCell(val) {
    const s = String(val ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportCsv() {
    const header = ['Order #', 'Date/Time', 'Type', 'Set', 'Flavor', 'Cola Upgrade', 'Qty', 'Note', 'Payment', 'Walk-in Income (Ks)', 'Recorded By', 'Voided By', 'Status', 'Void Reason'];
    const lines = [header.map(csvCell).join(',')];
    for (const o of state.orders) {
      lines.push(
        [
          fmtOrderNo(o.orderNumber),
          fmtDateTime(o.createdAt),
          o.source,
          o.set,
          o.flavor,
          o.upgradeCola ? 'Yes' : 'No',
          o.qty,
          o.note,
          paymentLabel(o.paymentMethod),
          o.status === 'void' ? 0 : o.amountDue,
          o.createdBy || 'Unknown',
          o.voidedBy || '',
          o.status,
          o.voidReason,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    downloadBlob('\uFEFF' + lines.join('\r\n'), `chili-crush-orders-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
    showToast('CSV exported!', 'ok');
  }

  function exportJson() {
    downloadBlob(JSON.stringify(state, null, 2), `chili-crush-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    showToast('JSON backup saved!', 'ok');
  }

  function importJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
          throw new Error('Invalid');
        }
        const sanitized = sanitizeState(parsed);
        openConfirmModal({
          title: 'Restore Backup?',
          message: `Replace current data with ${sanitized.orders.length} orders (Next Order ${fmtOrderNo(sanitized.nextOrderNumber)})?`,
          okLabel: 'Restore Data',
          onConfirm: () => {
            state = sanitized;
            saveState();
            render();
            showToast('Backup restored!', 'ok');
          },
        });
      } catch {
        showToast('Invalid JSON backup file.', 'error');
      }
    };
    reader.readAsText(file);
  }

  function switchTab(tab) {
    ui.activeTab = tab;
    document.querySelectorAll('.nav-item').forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tab}`);
    });
    closeSidebar();
    renderChrome(computeStats());
  }

  function bindEvents() {
    // Sidebar drawer
    document.getElementById('openSidebarBtn').addEventListener('click', openSidebar);
    document.getElementById('closeSidebarBtn').addEventListener('click', closeSidebar);
    document.getElementById('sidebarBackdrop').addEventListener('click', closeSidebar);

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Sidebar & header shortcuts
    document.getElementById('sideUserBtn').addEventListener('click', openUserModal);
    document.getElementById('topbarUserBtn').addEventListener('click', openUserModal);
    document.getElementById('openPosterBtn').addEventListener('click', () => { closeSidebar(); openModal('posterModal'); });
    document.getElementById('openTicketPreviewBtn').addEventListener('click', () => openModal('ticketModal'));
    document.getElementById('openSetupBtn').addEventListener('click', openSetupModal);
    document.getElementById('dashSetupBtn').addEventListener('click', openSetupModal);
    document.getElementById('sideRestockBtn').addEventListener('click', () => { closeSidebar(); openModal('restockModal'); });
    document.getElementById('dashRestockBtn').addEventListener('click', () => openModal('restockModal'));
    document.getElementById('historyRestockBtn').addEventListener('click', () => openModal('restockModal'));
    document.getElementById('syncNowBtn').addEventListener('click', () => syncFromSupabase({ silent: false }));

    // User picker modal events
    document.getElementById('userPickerList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-user]');
      if (btn) selectUser(btn.dataset.pickUser);
    });
    document.getElementById('addUserForm').addEventListener('submit', (e) => {
      e.preventDefault();
      addAndSelectUser(document.getElementById('newUsernameInput').value);
    });

    document.getElementById('soundToggleBtn').addEventListener('click', () => {
      state.settings.soundEnabled = !state.settings.soundEnabled;
      saveState();
      pushSettingsToSupabase();
      renderChrome(computeStats());
      if (state.settings.soundEnabled) playStopAlertSound();
    });

    // Close modals
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => { if (e.target === bd) bd.classList.add('hidden'); });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSidebar();
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden'));
      }
    });

    // Confirm modal
    document.getElementById('confirmInput').addEventListener('input', (e) => {
      if (confirmRequiredText) {
        document.getElementById('confirmOkBtn').disabled = e.target.value.trim().toUpperCase() !== confirmRequiredText;
      }
    });
    document.getElementById('confirmOkBtn').addEventListener('click', () => {
      const val = document.getElementById('confirmInput').value;
      if (confirmRequiredText && val.trim().toUpperCase() !== confirmRequiredText) return;
      const cb = confirmCallback;
      confirmCallback = null;
      closeModal('confirmModal');
      if (cb) cb(val);
    });

    // Topbar Undo Last
    document.getElementById('undoLastBtn').addEventListener('click', () => {
      const last = getLastActiveOrder();
      if (!last) return;
      applyVoidOrder(last, 'Quick undo');
    });

    // One-tap buttons
    document.querySelectorAll('.tap-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleQuickTap(btn.dataset.quickSource, btn.dataset.quickSet, btn.dataset.quickFlavor);
      });
    });

    // Walk-in payment toggle (clicking KPay or Wave pops up its QR overlay)
    function showPaymentQrModal(method) {
      if (method === 'kpay') openModal('kpayModal');
      else if (method === 'wave') openModal('waveModal');
    }

    document.querySelectorAll('#quickPayToggle .pay-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.quickPayment = btn.dataset.qpay;
        renderWalkinTab(computeStats());
        showPaymentQrModal(btn.dataset.qpay);
      });
    });

    // Walk-in override toggle
    document.getElementById('toggleOverrideBtn').addEventListener('click', () => {
      ui.overrideWalkinLock = !ui.overrideWalkinLock;
      renderWalkinTab(computeStats());
      showToast(
        ui.overrideWalkinLock ? 'Override unlocked — watch ticket buyers’ stock!' : 'Walk-in lock turned back on.',
        ui.overrideWalkinLock ? 'warn' : 'ok'
      );
    });

    // Ticket custom detail form
    document.getElementById('toggleTicketDetailBtn').addEventListener('click', () => {
      ui.ticketDetailOpen = !ui.ticketDetailOpen;
      renderTicketTab(computeStats());
    });
    document.getElementById('tkSetSelect').addEventListener('change', () => renderTicketTab(computeStats()));
    document.getElementById('tkUpgradeColaCheck').addEventListener('change', () => renderTicketTab(computeStats()));
    document.getElementById('tkPaySelect').addEventListener('change', (e) => {
      showPaymentQrModal(e.target.value);
    });
    document.getElementById('ticketDetailForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const set = document.getElementById('tkSetSelect').value === 'set2' ? 'set2' : 'set1';
      const flavor = document.getElementById('tkFlavorSelect').value === 'cheese' ? 'cheese' : 'spicy';
      const qty = safeInt(document.getElementById('tkQtyInput').value, 1, 1);
      const note = document.getElementById('tkNoteInput').value.trim();
      const upgradeCola = set === 'set1' && document.getElementById('tkUpgradeColaCheck').checked;
      const pay = document.getElementById('tkPaySelect').value || 'cash';
      const stats = computeStats();
      const warnings = validateOrderStock(stats, 'ticket', set, flavor, upgradeCola, qty);
      const go = () => {
        commitOrder({ source: 'ticket', set, flavor, upgradeCola, qty, paymentMethod: upgradeCola ? pay : 'prepaid', note });
        document.getElementById('tkQtyInput').value = '1';
        document.getElementById('tkNoteInput').value = '';
        document.getElementById('tkUpgradeColaCheck').checked = false;
      };
      if (warnings.length > 0) {
        openConfirmModal({ title: '⚠️ Check Stock', message: `${warnings.join(' ')} Add anyway?`, okLabel: 'Add Anyway', okClass: 'btn-warn', onConfirm: go });
      } else {
        go();
      }
    });

    // Walk-in custom detail form
    document.getElementById('toggleWalkinDetailBtn').addEventListener('click', () => {
      ui.walkinDetailOpen = !ui.walkinDetailOpen;
      renderWalkinTab(computeStats());
    });
    document.getElementById('walkinDetailForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const set = document.getElementById('wkSetSelect').value === 'set2' ? 'set2' : 'set1';
      const flavor = document.getElementById('wkFlavorSelect').value === 'cheese' ? 'cheese' : 'spicy';
      const qty = safeInt(document.getElementById('wkQtyInput').value, 1, 1);
      const note = document.getElementById('wkNoteInput').value.trim();
      const stats = computeStats();
      const warnings = validateOrderStock(stats, 'walkin', set, flavor, false, qty);
      const go = () => {
        commitOrder({ source: 'walkin', set, flavor, qty, paymentMethod: ui.quickPayment, note });
        document.getElementById('wkQtyInput').value = '1';
        document.getElementById('wkNoteInput').value = '';
      };
      if (warnings.length > 0) {
        openConfirmModal({ title: '⚠️ Check Stock', message: `${warnings.join(' ')} Add anyway?`, okLabel: 'Add Anyway', okClass: 'btn-warn', onConfirm: go });
      } else {
        go();
      }
    });

    // Delegated Undo/Void clicks in recent lists & history table
    ['ticketRecentList', 'walkinRecentList', 'historyTableBody'].forEach((id) => {
      document.getElementById(id).addEventListener('click', (e) => {
        const btn = e.target.closest('[data-void-id]');
        if (btn) voidOrderById(btn.dataset.voidId);
      });
    });

    // Setup & Restock forms
    ['initSpicy', 'initCheese', 'initCola', 'ticketsSet1', 'ticketsSet2', 'ticketsSpicy', 'ticketsCheese'].forEach((id) => {
      document.getElementById(id).addEventListener('input', updateSetupPreview);
    });
    document.getElementById('setupForm').addEventListener('submit', handleSaveSetup);
    document.getElementById('restockForm').addEventListener('submit', handleSaveRestock);

    // History & exports
    document.getElementById('historySearch').addEventListener('input', (e) => {
      ui.historySearch = e.target.value;
      renderHistory();
    });
    document.getElementById('historyFilter').addEventListener('change', (e) => {
      ui.historyFilter = e.target.value;
      renderHistory();
    });
    document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);
    document.getElementById('exportJsonBtn').addEventListener('click', exportJson);
    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      importJson(e.target.files[0]);
      e.target.value = '';
    });
    document.getElementById('printReportBtn').addEventListener('click', () => window.print());

    // Danger reset
    document.getElementById('resetAllBtn').addEventListener('click', () => {
      openConfirmModal({
        title: 'Reset All Event Data?',
        message: 'Clears all orders, restocks, and resets order numbers to #001. Consider downloading a JSON backup first.',
        okLabel: 'Reset Everything',
        okClass: 'btn-danger',
        inputLabel: 'Type RESET to confirm',
        inputPlaceholder: 'RESET',
        requiredText: 'RESET',
        onConfirm: async () => {
          const keptUsers = [...state.users];
          if (supabaseClient) {
            setSyncStatus('syncing');
            try {
              const { error } = await supabaseClient.rpc('reset_event_data', { p_reset_by: activeActor() });
              if (error) throw error;
              setSyncStatus('synced');
            } catch (err) {
              console.error('Supabase reset failed:', err);
              setSyncStatus('error');
              showToast('Reset locally (Supabase offline).', 'warn');
            }
          }
          state = createEmptyState();
          state.users = keptUsers;
          ui.overrideWalkinLock = false;
          saveState();
          render();
          showToast('Event data reset.', 'ok');
        },
      });
    });

    // Cross-tab sync
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        try {
          state = sanitizeState(JSON.parse(e.newValue));
          render();
        } catch {
          // ignore
        }
      } else if (e.key === USER_KEY) {
        currentUser = normalizeUsername(e.newValue || '');
        renderUserLabels();
      }
    });
  }

  bindEvents();
  render();
  if (!currentUser) {
    openUserModal();
  }
  if (supabaseClient) {
    syncFromSupabase({ silent: true });
    startRealtime();
  }
})();
