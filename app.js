const SUPABASE_URL = 'https://mpffxcftbaizfsxhuulj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_M-EW1ixM8W5d4I2kixeh2A_jSa8rSg_';
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const CACHE_KEY = 'stock_pro_data';
const CACHE_TIME_KEY = 'stock_pro_time';
const EXPENSE_CACHE_KEY = 'stock_pro_expenses';
const AUTO_RETURN_MS = 5 * 60 * 1000;

const cacheDB = {
    dbPromise: null,
    open: function() {
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve, reject) => {
                const req = indexedDB.open('StockProCacheDB', 1);
                req.onupgradeneeded = (e) => {
                    const idb = e.target.result;
                    if (!idb.objectStoreNames.contains('store')) {
                        idb.createObjectStore('store');
                    }
                };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = (e) => reject(e.target.error);
            });
        }
        return this.dbPromise;
    },
    get: async function(key) {
        try {
            const idb = await this.open();
            return new Promise((resolve) => {
                const tx = idb.transaction('store', 'readonly');
                const req = tx.objectStore('store').get(key);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            });
        } catch {
            return null;
        }
    },
    set: async function(key, val) {
        try {
            const idb = await this.open();
            return new Promise((resolve) => {
                const tx = idb.transaction('store', 'readwrite');
                tx.objectStore('store').put(val, key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            });
        } catch {
            return false;
        }
    }
};

const app = {
    data: [],
    expenses: [],
    categories: [],
    products: [],
    filteredData: [],
    currentPage: 1,
    rowsPerPage: 15,
    currentTab: 'all',
    sortCol: 'date',
    sortAsc: false,
    charts: { trend: null, cat: null, price: null },
    activeInput: null,
    lastReceiptData: null,
    isInitialLoad: true,
    isSaving: false,
    isFetching: false,
    quickCategory: 'all',
    priceChartMode: 'year',
    priceFilterInitialized: false,
    dailyCloseMode: 'day',
    autoReturnTimer: null,
    includeExpenses: localStorage.getItem('stock_pro_include_expenses') === 'true',

    fmtDec: function(n, digits = 2) {
        return Number(n || 0).toLocaleString('en-US', {
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        });
    },

    fmtNum: function(n) {
        return Number(n || 0).toLocaleString('en-US');
    },

    toggleIncludeExpenses: function(val) {
        this.includeExpenses = Boolean(val);
        localStorage.setItem('stock_pro_include_expenses', this.includeExpenses ? 'true' : 'false');
        this.syncExpenseToggles();
        this.renderDashboard();
        if (!document.getElementById('modal-daily-close').classList.contains('hidden')) {
            this.renderDailyClose();
        }
    },

    syncExpenseToggles: function() {
        const dashToggle = document.getElementById('toggle-dash-exp');
        const dcToggle = document.getElementById('toggle-dc-exp');
        if (dashToggle) dashToggle.checked = this.includeExpenses;
        if (dcToggle) dcToggle.checked = this.includeExpenses;
    },

    getCurrentMondayKey: function() {
        const now = new Date();
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(now.getFullYear(), now.getMonth(), diff);
        return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
    },

    checkAuth: async function() {
        const { data: { session } } = await db.auth.getSession();
        const currentMonday = this.getCurrentMondayKey();
        const savedMonday = localStorage.getItem('stock_pro_login_week');

        if (!session || savedMonday !== currentMonday) {
            if (session) await db.auth.signOut();
            localStorage.removeItem('stock_pro_login_week');
            document.getElementById('login-screen').classList.remove('hidden');
            return false;
        }

        document.getElementById('login-screen').classList.add('hidden');
        return true;
    },

    handleLogin: async function(e) {
        e.preventDefault();
        const userVal = document.getElementById('login-user').value.trim();
        const passVal = document.getElementById('login-pass').value;
        const email = userVal.includes('@') ? userVal : `${userVal}@banna.com`;

        const btn = document.getElementById('btn-login');
        btn.disabled = true;
        btn.innerHTML = '<span>กำลังตรวจสอบ...</span>';

        let authResult;
        try {
            authResult = await db.auth.signInWithPassword({ email, password: passVal });
        } catch (err) {
            Swal.fire('เชื่อมต่อไม่สำเร็จ', err.message || 'ไม่สามารถเชื่อมต่อระบบได้', 'error');
            btn.disabled = false;
            btn.innerHTML = '<span>เข้าสู่ระบบ</span><i class="fa-solid fa-arrow-right text-xs"></i>';
            return;
        }

        if (authResult.error || !authResult.data?.session) {
            Swal.fire('เข้าสู่ระบบไม่สำเร็จ', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 'error');
            btn.disabled = false;
            btn.innerHTML = '<span>เข้าสู่ระบบ</span><i class="fa-solid fa-arrow-right text-xs"></i>';
            return;
        }

        localStorage.setItem('stock_pro_login_week', this.getCurrentMondayKey());
        document.getElementById('login-screen').classList.add('hidden');
        document.getElementById('login-pass').value = '';
        btn.disabled = false;
        btn.innerHTML = '<span>เข้าสู่ระบบ</span><i class="fa-solid fa-arrow-right text-xs"></i>';

        try {
            this.fetchData(true);
            this.subscribeRealtime();
            this.subscribePrinterStatus();
        } catch (err) {
            console.error(err);
        }
    },

    handleLogout: async function() {
        await db.auth.signOut();
        localStorage.removeItem('stock_pro_login_week');
        location.reload();
    },

    init: async function() {
        setTimeout(() => {
            const l = document.getElementById('loader');
            if (l) {
                l.style.opacity = '0';
                setTimeout(() => l.classList.add('hidden'), 500);
            }
        }, 50);

        try {
            localStorage.removeItem(CACHE_KEY);
            localStorage.removeItem(CACHE_TIME_KEY);
        } catch {}

        this.syncExpenseToggles();
        this.setupListeners();
        this.setupAutoReturnListeners();
        this.startWelcomeClock();

        const multiDate = document.getElementById('multi-date');
        if (multiDate) {
            multiDate.valueAsDate = new Date();
        }

        document.addEventListener('click', (e) => {
            const dropdown = document.getElementById('global-dropdown');
            if (this.activeInput && !this.activeInput.contains(e.target) && !dropdown.contains(e.target)) {
                dropdown.style.display = 'none';
                this.activeInput = null;
            }
        });

        document.addEventListener('scroll', (e) => {
            const dropdown = document.getElementById('global-dropdown');
            if (e.target === dropdown || dropdown.contains(e.target)) return;
            if (dropdown.style.display === 'block') {
                dropdown.style.display = 'none';
                this.activeInput = null;
            }
        }, true);

        const scrollArea = document.getElementById('multi-scroll-area');
        if (scrollArea) {
            scrollArea.addEventListener('scroll', () => {
                const dropdown = document.getElementById('global-dropdown');
                if (dropdown.style.display === 'block') {
                    dropdown.style.display = 'none';
                    this.activeInput = null;
                }
            });
        }

        const isLoggedIn = await this.checkAuth();
        if (isLoggedIn) {
            this.fetchData(false);
            this.subscribeRealtime();
            this.subscribePrinterStatus();
        }

        document.addEventListener('visibilitychange', async () => {
            if (document.visibilityState === 'visible') {
                const ok = await this.checkAuth();
                if (ok) this.fetchData(false);
            }
        });
    },

    isWelcomeVisible: function() {
        const welcome = document.getElementById('welcome-screen');
        return Boolean(welcome && !welcome.classList.contains('hidden'));
    },

    isMultiModalActive: function() {
        const modalMulti = document.getElementById('modal-multi');
        return Boolean(modalMulti && !modalMulti.classList.contains('hidden'));
    },

    hasOverlayModalOpen: function() {
        const modalIds = ['modal-edit', 'modal-expense', 'modal-daily-close', 'native-print-modal'];
        const hasDomModal = modalIds.some(id => {
            const el = document.getElementById(id);
            return el && !el.classList.contains('hidden');
        });
        const hasSwal = Boolean(document.querySelector('.swal2-container'));
        return hasDomModal || hasSwal;
    },

    resetAutoReturnTimer: function() {
        if (this.autoReturnTimer) {
            clearTimeout(this.autoReturnTimer);
            this.autoReturnTimer = null;
        }
        if (this.isWelcomeVisible()) return;
        if (this.isMultiModalActive()) return;

        this.autoReturnTimer = setTimeout(() => {
            if (this.isWelcomeVisible()) return;
            if (this.isMultiModalActive()) {
                this.resetAutoReturnTimer();
                return;
            }
            if (this.hasOverlayModalOpen()) {
                this.resetAutoReturnTimer();
                return;
            }
            this.returnToWelcome();
        }, AUTO_RETURN_MS);
    },

    setupAutoReturnListeners: function() {
        const bump = () => {
            if (!this.isWelcomeVisible() && !this.isMultiModalActive()) {
                this.resetAutoReturnTimer();
            }
        };
        ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(evt => {
            document.addEventListener(evt, bump, { passive: true });
        });
    },

    startWelcomeClock: function() {
        const updateClock = () => {
            const now = new Date();
            const dateEl = document.getElementById('welcome-date');
            const timeEl = document.getElementById('welcome-time');
            if (dateEl) {
                dateEl.textContent = now.toLocaleDateString('th-TH', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric'
                });
            }
            if (timeEl) {
                timeEl.textContent = now.toLocaleTimeString('th-TH', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false
                });
            }
        };
        updateClock();
        setInterval(updateClock, 1000);
    },

    openWelcomeSection: function(target) {
        const welcome = document.getElementById('welcome-screen');
        const finishOpen = () => {
            if (welcome) welcome.classList.add('hidden');
            if (target === 'daily-close') {
                this.switchView('dashboard');
                this.openDailyCloseModal();
            } else {
                this.switchView(target || 'dashboard');
            }
            this.resetAutoReturnTimer();
        };

        if (welcome && !welcome.classList.contains('hidden')) {
            welcome.style.opacity = '0';
            setTimeout(finishOpen, 250);
        } else {
            finishOpen();
        }
    },

    returnToWelcome: function() {
        if (this.autoReturnTimer) {
            clearTimeout(this.autoReturnTimer);
            this.autoReturnTimer = null;
        }
        const mobileMenu = document.getElementById('mobile-menu');
        if (mobileMenu) mobileMenu.classList.add('hidden');

        const welcome = document.getElementById('welcome-screen');
        if (welcome) {
            welcome.classList.remove('hidden');
            requestAnimationFrame(() => {
                welcome.style.opacity = '1';
            });
        }
    },

    saveCache: function() {
        cacheDB.set(CACHE_KEY, this.data);
        cacheDB.set(EXPENSE_CACHE_KEY, this.expenses);
        cacheDB.set(CACHE_TIME_KEY, Date.now());
    },

    subscribePrinterStatus: function() {
        const channel = db.channel('printer-presence');
        const checkPresence = () => {
            const state = channel.presenceState();
            const isOnline = Object.keys(state).length > 0;
            this.updatePrinterUI(isOnline);
        };

        channel
            .on('presence', { event: 'sync' }, checkPresence)
            .on('presence', { event: 'join' }, checkPresence)
            .on('presence', { event: 'leave' }, checkPresence)
            .subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                    checkPresence();
                } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
                    this.updatePrinterUI(false);
                }
            });
    },

    updatePrinterUI: function(isOnline) {
        const desktopEl = document.getElementById('printer-status-desktop');
        const mobileEl = document.getElementById('printer-status-mobile');

        if (desktopEl) {
            desktopEl.innerHTML = isOnline
                ? `<span class="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)] animate-pulse shrink-0"></span><span class="text-emerald-400 font-bold">เครื่องพิมพ์ออนไลน์</span>`
                : `<span class="w-2.5 h-2.5 rounded-full bg-rose-500 shrink-0"></span><span class="text-rose-400 font-bold">เครื่องพิมพ์ออฟไลน์</span>`;
        }

        if (mobileEl) {
            mobileEl.className = isOnline
                ? 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-600 border border-rose-200';
            mobileEl.innerHTML = isOnline
                ? `<span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span> ออนไลน์`
                : `<span class="w-2 h-2 rounded-full bg-rose-500"></span> ออฟไลน์`;
        }
    },

    subscribeRealtime: function() {
        db.channel('transactions-sync')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (payload) => {
                if (payload.eventType === 'INSERT') {
                    const price = Number(payload.new.price);
                    const quantity = Number(payload.new.quantity);
                    const newRow = {
                        ...payload.new,
                        id: Number(payload.new.id),
                        date: new Date(payload.new.date).getTime(),
                        price: price,
                        quantity: quantity,
                        total: Math.round(Number(payload.new.total) || (price * quantity)),
                        note: payload.new.note || ''
                    };
                    if (!this.data.some(t => Number(t.id) === newRow.id)) {
                        this.data.unshift(newRow);
                    }
                } else if (payload.eventType === 'UPDATE') {
                    const price = Number(payload.new.price);
                    const quantity = Number(payload.new.quantity);
                    const updatedRow = {
                        ...payload.new,
                        id: Number(payload.new.id),
                        date: new Date(payload.new.date).getTime(),
                        price: price,
                        quantity: quantity,
                        total: Math.round(Number(payload.new.total) || (price * quantity)),
                        note: payload.new.note || ''
                    };
                    const idx = this.data.findIndex(t => Number(t.id) === updatedRow.id);
                    if (idx !== -1) this.data[idx] = updatedRow;
                } else if (payload.eventType === 'DELETE') {
                    const deletedId = Number(payload.old.id);
                    this.data = this.data.filter(t => Number(t.id) !== deletedId);
                }

                this.saveCache();
                this.processData();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses' }, (payload) => {
                if (payload.eventType === 'INSERT') {
                    const newRow = {
                        id: Number(payload.new.id),
                        date: new Date(payload.new.date).getTime(),
                        category: payload.new.category || 'อื่นๆ',
                        description: payload.new.description || '',
                        amount: Number(payload.new.amount || 0)
                    };
                    if (!this.expenses.some(e => Number(e.id) === newRow.id)) {
                        this.expenses.unshift(newRow);
                    }
                } else if (payload.eventType === 'UPDATE') {
                    const updatedRow = {
                        id: Number(payload.new.id),
                        date: new Date(payload.new.date).getTime(),
                        category: payload.new.category || 'อื่นๆ',
                        description: payload.new.description || '',
                        amount: Number(payload.new.amount || 0)
                    };
                    const idx = this.expenses.findIndex(e => Number(e.id) === updatedRow.id);
                    if (idx !== -1) this.expenses[idx] = updatedRow;
                } else if (payload.eventType === 'DELETE') {
                    const deletedId = Number(payload.old.id);
                    this.expenses = this.expenses.filter(e => Number(e.id) !== deletedId);
                }

                this.saveCache();
                this.processData();
            })
            .subscribe();
    },

    enterApp: function(action) {
        if (action === 'add') {
            this.openMultiModal();
        } else {
            this.openWelcomeSection('dashboard');
        }
    },

    toggleMobileMenu: function() {
        document.getElementById('mobile-menu').classList.toggle('hidden');
    },

    toggleFilters: function() {
        const container = document.getElementById('filter-container');
        const icon = document.getElementById('filter-icon-chevron');
        if (container.classList.contains('hidden')) {
            container.classList.remove('hidden');
            icon.classList.add('rotate-180');
        } else {
            container.classList.add('hidden');
            icon.classList.remove('rotate-180');
        }
    },

    fetchData: async function(forceRefresh = false) {
        if (this.isFetching) return;
        this.isFetching = true;

        try {
            if (!forceRefresh) {
                const [cachedData, cachedExpenses] = await Promise.all([
                    cacheDB.get(CACHE_KEY),
                    cacheDB.get(EXPENSE_CACHE_KEY)
                ]);
                if (cachedExpenses && cachedExpenses.length > 0 && this.expenses.length === 0) {
                    this.expenses = cachedExpenses;
                }
                if (cachedData && cachedData.length > 0 && this.data.length === 0) {
                    this.data = cachedData;
                    this.processData();
                }
            } else {
                Swal.fire({ title: 'กำลังอัปเดตข้อมูลล่าสุด...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
            }

            let allRows = [];
            let from = 0;
            const step = 1000;

            while (true) {
                const { data, error } = await db
                    .from('transactions')
                    .select('*')
                    .order('date', { ascending: false })
                    .order('id', { ascending: false })
                    .range(from, from + step - 1);

                if (error) throw error;
                if (!data || data.length === 0) break;

                allRows = allRows.concat(data);
                if (data.length < step) break;
                from += step;
            }

            this.data = allRows.map(r => {
                const price = Number(r.price);
                const quantity = Number(r.quantity);
                return {
                    id: Number(r.id),
                    date: new Date(r.date).getTime(),
                    category: r.category,
                    type: r.type,
                    product: r.product,
                    price: price,
                    quantity: quantity,
                    unit: r.unit,
                    total: Math.round(Number(r.total) || (price * quantity)),
                    note: r.note || ''
                };
            }).filter(t => t.id && !isNaN(t.date));

            const { data: expRows, error: expError } = await db
                .from('expenses')
                .select('*')
                .order('date', { ascending: false })
                .order('id', { ascending: false });

            if (!expError && expRows) {
                this.expenses = expRows.map(r => ({
                    id: Number(r.id),
                    date: new Date(r.date).getTime(),
                    category: r.category || 'อื่นๆ',
                    description: r.description || '',
                    amount: Number(r.amount || 0)
                })).filter(e => e.id && !isNaN(e.date));
            }

            this.saveCache();
            this.processData();
            if (forceRefresh) Swal.close();

        } catch (e) {
            if (forceRefresh) Swal.fire('เกิดข้อผิดพลาดในการโหลดข้อมูล', e.message, 'error');
        } finally {
            this.isFetching = false;
        }
    },

    processData: function() {
        this.data.sort((a, b) => {
            const timeA = a && a.date ? Number(a.date) : 0;
            const timeB = b && b.date ? Number(b.date) : 0;
            if (timeA !== timeB) return timeB - timeA;
            return Number(b.id || 0) - Number(a.id || 0);
        });

        this.expenses.sort((a, b) => {
            const timeA = a && a.date ? Number(a.date) : 0;
            const timeB = b && b.date ? Number(b.date) : 0;
            if (timeA !== timeB) return timeB - timeA;
            return Number(b.id || 0) - Number(a.id || 0);
        });

        const pCounts = {};
        const cCounts = {};

        this.data.forEach(t => {
            if (t && t.product) pCounts[t.product] = (pCounts[t.product] || 0) + 1;
            if (t && t.category) cCounts[t.category] = (cCounts[t.category] || 0) + 1;
        });

        this.categories = [...new Set(this.data.filter(t => t && t.category).map(t => t.category))].filter(String).sort((a, b) => cCounts[b] - cCounts[a]);
        this.products = [...new Set(this.data.filter(t => t && t.product).map(t => t.product))].filter(String).sort((a, b) => pCounts[b] - pCounts[a]);

        this.populateYearFilters();
        this.populateDayFilters();
        this.populatePriceFilters();

        if (this.isInitialLoad) {
            const today = new Date();
            const yEl = document.getElementById('dash-year');
            const mEl = document.getElementById('dash-month');
            const expY = document.getElementById('exp-year');
            const expM = document.getElementById('exp-month');
            if (yEl) yEl.value = today.getFullYear();
            if (mEl) mEl.value = today.getMonth();
            if (expY) expY.value = today.getFullYear();
            if (expM) expM.value = today.getMonth();
            this.isInitialLoad = false;
        }

        this.renderDashboard();
        this.applyFilters();
        this.renderStock();
        this.renderExpenses();
        if (!document.getElementById('view-price-chart').classList.contains('hidden')) {
            this.renderPriceChart();
        }
    },

    openExpenseModal: function(id = null) {
        const titleEl = document.getElementById('modal-expense-title');
        const idEl = document.getElementById('exp-id');
        const dateEl = document.getElementById('exp-date');
        const catEl = document.getElementById('exp-category');
        const descEl = document.getElementById('exp-desc');
        const amountEl = document.getElementById('exp-amount');

        if (id) {
            const item = this.expenses.find(e => Number(e.id) === Number(id));
            if (!item) return;
            titleEl.textContent = 'แก้ไขค่าใช้จ่ายร้าน';
            idEl.value = item.id;
            const d = new Date(item.date);
            dateEl.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            catEl.value = item.category || 'อื่นๆ';
            descEl.value = item.description || '';
            amountEl.value = item.amount || '';
        } else {
            titleEl.textContent = 'บันทึกค่าใช้จ่ายร้าน';
            idEl.value = '';
            const now = new Date();
            dateEl.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            catEl.value = 'ค่าน้ำมัน';
            descEl.value = '';
            amountEl.value = '';
        }

        document.getElementById('modal-expense').classList.remove('hidden');
        this.resetAutoReturnTimer();
        setTimeout(() => amountEl.focus(), 100);
    },

    saveExpense: async function() {
        const id = document.getElementById('exp-id').value;
        const dateVal = document.getElementById('exp-date').value;
        const category = document.getElementById('exp-category').value;
        const description = document.getElementById('exp-desc').value.trim();
        const amount = parseFloat(document.getElementById('exp-amount').value);

        if (!dateVal || isNaN(amount) || amount <= 0) {
            return Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุวันที่และจำนวนเงินให้ถูกต้อง', 'warning');
        }

        const now = new Date();
        const [y, m, d] = dateVal.split('-').map(Number);
        const finalDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
        const payload = {
            date: finalDate.toISOString(),
            category: category,
            description: description || null,
            amount: Math.round(amount)
        };

        Swal.fire({ title: 'กำลังบันทึก...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        try {
            if (id) {
                const { data: updated, error } = await db.from('expenses').update(payload).eq('id', Number(id)).select();
                if (error) throw error;
                if (updated && updated.length > 0) {
                    const r = updated[0];
                    const row = { id: Number(r.id), date: new Date(r.date).getTime(), category: r.category, description: r.description || '', amount: Number(r.amount) };
                    const idx = this.expenses.findIndex(e => Number(e.id) === row.id);
                    if (idx !== -1) this.expenses[idx] = row;
                }
            } else {
                const { data: inserted, error } = await db.from('expenses').insert([payload]).select();
                if (error) throw error;
                if (inserted && inserted.length > 0) {
                    const r = inserted[0];
                    const row = { id: Number(r.id), date: new Date(r.date).getTime(), category: r.category, description: r.description || '', amount: Number(r.amount) };
                    if (!this.expenses.some(e => Number(e.id) === row.id)) {
                        this.expenses.unshift(row);
                    }
                }
            }

            this.saveCache();
            this.processData();
            document.getElementById('modal-expense').classList.add('hidden');
            this.resetAutoReturnTimer();
            Swal.fire({ title: 'บันทึกเรียบร้อย!', icon: 'success', timer: 1000, showConfirmButton: false });
        } catch (err) {
            Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
        }
    },

    deleteExpense: function(id) {
        Swal.fire({
            title: 'ยืนยันลบค่าใช้จ่าย?',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#f43f5e'
        }).then(async (r) => {
            if (r.isConfirmed) {
                try {
                    const { error } = await db.from('expenses').delete().eq('id', Number(id));
                    if (error) throw error;
                    this.expenses = this.expenses.filter(e => Number(e.id) !== Number(id));
                    this.saveCache();
                    this.processData();
                    this.resetAutoReturnTimer();
                    Swal.fire({ title: 'ลบแล้ว', icon: 'success', timer: 1000, showConfirmButton: false });
                } catch (err) {
                    Swal.fire('Error', err.message, 'error');
                }
            }
        });
    },

    renderExpenses: function() {
        const tbody = document.getElementById('table-expenses');
        const totalEl = document.getElementById('exp-total-display');
        if (!tbody) return;

        const search = (document.getElementById('exp-search')?.value || '').toLowerCase();
        const y = document.getElementById('exp-year')?.value || 'all';
        const m = document.getElementById('exp-month')?.value || 'all';

        const filtered = this.expenses.filter(e => {
            if (!e || !e.date) return false;
            const d = new Date(e.date);
            if (isNaN(d.getTime())) return false;
            const matchY = y === 'all' || d.getFullYear() == y;
            const matchM = m === 'all' || d.getMonth() == m;
            const matchS = !search || (e.category || '').toLowerCase().includes(search) || (e.description || '').toLowerCase().includes(search);
            return matchY && matchM && matchS;
        });

        const totalAmt = filtered.reduce((s, e) => s + Math.round(e.amount || 0), 0);
        if (totalEl) totalEl.textContent = `${this.fmtNum(totalAmt)} ฿`;

        if (filtered.length === 0) {
            tbody.innerHTML = `<tr class="block md:table-row"><td colspan="5" class="p-8 text-center text-slate-400 block md:table-cell">ยังไม่มีรายการค่าใช้จ่ายในช่วงนี้</td></tr>`;
            return;
        }

        tbody.innerHTML = filtered.map(e => {
            const d = new Date(e.date);
            const dateStr = d.toLocaleDateString('th-TH');
            const timeStr = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
            return `
            <tr class="block md:table-row bg-white border border-slate-200 md:border-b md:border-slate-100 md:border-x-0 md:border-t-0 rounded-lg md:rounded-none mb-3 md:mb-0 shadow-sm md:shadow-none hover:bg-slate-50 transition">
                <td class="md:hidden p-3 block">
                    <div class="flex items-center justify-between mb-2">
                        <div class="min-w-0 pr-2">
                            <span class="inline-block bg-amber-100 text-amber-700 px-2 py-0.5 rounded text-[10px] font-bold mb-1">${e.category}</span>
                            <div class="font-bold text-sm text-slate-800 truncate">${e.description || '-'}</div>
                            <div class="text-[10px] text-slate-400 mt-0.5"><i class="fa-regular fa-clock"></i> ${dateStr} ${timeStr}</div>
                        </div>
                        <div class="font-extrabold text-base text-amber-600 shrink-0">${this.fmtNum(Math.round(e.amount))} ฿</div>
                    </div>
                    <div class="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2">
                        <button class="text-amber-600 py-1.5 bg-amber-50 rounded-md text-xs font-medium hover:bg-amber-100 transition" onclick="app.openExpenseModal(${e.id})"><i class="fa-solid fa-edit mr-1"></i>แก้ไข</button>
                        <button class="text-rose-500 py-1.5 bg-rose-50 rounded-md text-xs font-medium hover:bg-rose-100 transition" onclick="app.deleteExpense(${e.id})"><i class="fa-solid fa-trash mr-1"></i>ลบ</button>
                    </div>
                </td>
                <td class="hidden md:table-cell p-4 text-slate-500 text-sm">${dateStr} <span class="text-[10px] text-slate-400 block">${timeStr}</span></td>
                <td class="hidden md:table-cell p-4"><span class="bg-amber-100 text-amber-700 px-2.5 py-1 rounded-lg text-xs font-bold">${e.category}</span></td>
                <td class="hidden md:table-cell p-4 text-slate-700 text-sm">${e.description || '-'}</td>
                <td class="hidden md:table-cell p-4 text-right font-bold text-amber-600">${this.fmtNum(Math.round(e.amount))} ฿</td>
                <td class="hidden md:table-cell p-4 text-center whitespace-nowrap">
                    <button class="text-amber-500 hover:text-amber-700 mx-1 p-1.5 bg-amber-50 rounded-full transition" onclick="app.openExpenseModal(${e.id})" title="แก้ไข"><i class="fa-solid fa-edit"></i></button>
                    <button class="text-rose-400 hover:text-rose-600 mx-1 p-1.5 bg-rose-50 rounded-full transition" onclick="app.deleteExpense(${e.id})" title="ลบ"><i class="fa-solid fa-trash"></i></button>
                </td>
            </tr>`;
        }).join('');
    },

    downloadCSV: function(rows, filename) {
        if (!rows || rows.length === 0) {
            return Swal.fire('ไม่มีข้อมูล', 'ไม่พบรายการสำหรับส่งออก', 'info');
        }
        const headers = ['ID', 'วันที่', 'เวลา', 'ประเภท', 'หมวดหมู่', 'สินค้า', 'ราคา', 'จำนวน', 'หน่วย', 'ยอดรวม', 'ลูกค้า/หมายเหตุ'];
        const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

        const csvLines = [headers.map(escapeCsv).join(',')];
        rows.forEach(t => {
            const d = t.date ? new Date(t.date) : null;
            const dateStr = d && !isNaN(d.getTime()) ? d.toLocaleDateString('th-TH') : '';
            const timeStr = d && !isNaN(d.getTime()) ? d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '';
            csvLines.push([
                t.id,
                dateStr,
                timeStr,
                t.type,
                t.category,
                t.product,
                t.price,
                t.quantity,
                t.unit,
                Math.round(t.total || 0),
                t.note || ''
            ].map(escapeCsv).join(','));
        });

        const blob = new Blob(['\uFEFF' + csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    },

    exportFilteredCSV: function() {
        const today = new Date().toISOString().slice(0, 10);
        this.downloadCSV(this.filteredData, `stock_pro_export_${today}.csv`);
    },

    backupAllCSV: function() {
        const today = new Date().toISOString().slice(0, 10);
        this.downloadCSV(this.data, `stock_pro_backup_${today}.csv`);
    },

    openDailyCloseModal: function() {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');

        const dateEl = document.getElementById('dc-date-input');
        const monthEl = document.getElementById('dc-month-input');
        if (dateEl) dateEl.value = `${yyyy}-${mm}-${dd}`;
        if (monthEl) monthEl.value = `${yyyy}-${mm}`;

        this.syncExpenseToggles();
        this.setDailyCloseMode('day');
        document.getElementById('modal-daily-close').classList.remove('hidden');
        this.resetAutoReturnTimer();
    },

    setDailyCloseMode: function(mode) {
        this.dailyCloseMode = mode;
        const btnDay = document.getElementById('dc-mode-day');
        const btnMonth = document.getElementById('dc-mode-month');
        const dateEl = document.getElementById('dc-date-input');
        const monthEl = document.getElementById('dc-month-input');

        if (mode === 'day') {
            btnDay.className = 'px-3 py-1.5 rounded-lg font-bold transition bg-indigo-600 text-white shadow-sm';
            btnMonth.className = 'px-3 py-1.5 rounded-lg font-bold transition text-slate-500 hover:bg-white';
            if (dateEl) dateEl.classList.remove('hidden');
            if (monthEl) monthEl.classList.add('hidden');
        } else {
            btnMonth.className = 'px-3 py-1.5 rounded-lg font-bold transition bg-indigo-600 text-white shadow-sm';
            btnDay.className = 'px-3 py-1.5 rounded-lg font-bold transition text-slate-500 hover:bg-white';
            if (monthEl) monthEl.classList.remove('hidden');
            if (dateEl) dateEl.classList.add('hidden');
        }
        this.renderDailyClose();
    },

    renderDailyClose: function() {
        const mode = this.dailyCloseMode || 'day';
        const dateVal = document.getElementById('dc-date-input')?.value || '';
        const monthVal = document.getElementById('dc-month-input')?.value || '';

        const matchDate = (ts) => {
            if (!ts) return false;
            const d = new Date(ts);
            if (isNaN(d.getTime())) return false;
            const yyyy = d.getFullYear();
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            if (mode === 'day') return `${yyyy}-${mm}-${dd}` === dateVal;
            return `${yyyy}-${mm}` === monthVal;
        };

        const matchedItems = this.data.filter(t => t && matchDate(t.date));
        const matchedExpenses = this.expenses.filter(e => e && matchDate(e.date));

        let periodLabel = '-';
        if (mode === 'day' && dateVal) {
            const [y, m, d] = dateVal.split('-').map(Number);
            periodLabel = `ประจำวันที่ ${new Date(y, m - 1, d).toLocaleDateString('th-TH', { dateStyle: 'long' })}`;
        } else if (mode === 'month' && monthVal) {
            const [y, m] = monthVal.split('-').map(Number);
            periodLabel = `ประจำเดือน ${new Date(y, m - 1, 1).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' })}`;
        }

        const buyItems = matchedItems.filter(t => t.type === 'ซื้อ');
        const sellItems = matchedItems.filter(t => t.type === 'ขาย');
        const totalBuy = buyItems.reduce((s, t) => s + Math.round(t.total || 0), 0);
        const totalSell = sellItems.reduce((s, t) => s + Math.round(t.total || 0), 0);
        const totalExp = matchedExpenses.reduce((s, e) => s + Math.round(e.amount || 0), 0);
        const netCash = this.includeExpenses ? (totalSell - totalBuy - totalExp) : (totalSell - totalBuy);
        const netFormulaText = this.includeExpenses ? 'เงินสดสุทธิ (ขาย - ซื้อ - ค่าใช้จ่าย)' : 'เงินสดสุทธิ (ขาย - ซื้อ)';

        const buyBills = new Set(buyItems.map(t => t.date)).size;
        const sellBills = new Set(sellItems.map(t => t.date)).size;

        const groupByProduct = (items) => {
            const map = {};
            items.forEach(t => {
                const key = `${t.product || '-'}|${t.unit || ''}`;
                if (!map[key]) {
                    map[key] = { product: t.product || '-', unit: t.unit || '', qty: 0, total: 0, count: 0 };
                }
                map[key].qty += Number(t.quantity || 0);
                map[key].total += Math.round(t.total || 0);
                map[key].count += 1;
            });
            return Object.values(map).sort((a, b) => b.total - a.total);
        };

        const renderGroupList = (list, colorClass, emptyText) => {
            if (list.length === 0) {
                return `<div class="text-center text-xs text-slate-400 py-3">${emptyText}</div>`;
            }
            return list.map(item => `
                <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0 text-xs">
                    <div class="min-w-0 pr-2">
                        <div class="font-bold text-slate-700 truncate">${item.product}</div>
                        <div class="text-[11px] text-slate-400">${this.fmtNum(Math.round(item.qty * 100) / 100)} ${item.unit} (${item.count} รายการ)</div>
                    </div>
                    <div class="font-bold ${colorClass} shrink-0">${this.fmtNum(item.total)} ฿</div>
                </div>
            `).join('');
        };

        const renderExpList = (list) => {
            if (list.length === 0) {
                return `<div class="text-center text-xs text-slate-400 py-3">ไม่มีค่าใช้จ่ายร้านในช่วงเวลานี้</div>`;
            }
            return list.map(e => `
                <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0 text-xs">
                    <div class="min-w-0 pr-2">
                        <div class="font-bold text-slate-700 truncate">${e.category}</div>
                        <div class="text-[11px] text-slate-400 truncate">${e.description || '-'}</div>
                    </div>
                    <div class="font-bold text-amber-600 shrink-0">${this.fmtNum(Math.round(e.amount))} ฿</div>
                </div>
            `).join('');
        };

        const buySummary = groupByProduct(buyItems);
        const sellSummary = groupByProduct(sellItems);
        const periodWord = mode === 'day' ? 'วันนี้' : 'เดือนนี้';

        document.getElementById('daily-close-date').textContent = periodLabel;
        document.getElementById('daily-close-body').innerHTML = `
            <div class="grid grid-cols-3 gap-2">
                <div class="bg-rose-50 border border-rose-100 p-3 rounded-2xl">
                    <div class="text-[11px] text-rose-500 font-bold mb-1">ซื้อออก (${periodWord})</div>
                    <div class="text-base sm:text-lg font-extrabold text-rose-600">${this.fmtNum(totalBuy)} ฿</div>
                    <div class="text-[10px] text-rose-400 mt-0.5">${this.fmtNum(buyBills)} บิล</div>
                </div>
                <div class="bg-emerald-50 border border-emerald-100 p-3 rounded-2xl">
                    <div class="text-[11px] text-emerald-600 font-bold mb-1">ขายเข้า (${periodWord})</div>
                    <div class="text-base sm:text-lg font-extrabold text-emerald-600">${this.fmtNum(totalSell)} ฿</div>
                    <div class="text-[10px] text-emerald-500 mt-0.5">${this.fmtNum(sellBills)} บิล</div>
                </div>
                <div class="bg-amber-50 border border-amber-100 p-3 rounded-2xl">
                    <div class="text-[11px] text-amber-600 font-bold mb-1">ค่าใช้จ่ายร้าน</div>
                    <div class="text-base sm:text-lg font-extrabold text-amber-600">${this.fmtNum(totalExp)} ฿</div>
                    <div class="text-[10px] text-amber-500 mt-0.5">${this.fmtNum(matchedExpenses.length)} รายการ</div>
                </div>
            </div>
            <div class="bg-slate-900 text-white p-4 rounded-2xl flex justify-between items-center">
                <div>
                    <div class="text-xs text-slate-400">${netFormulaText}</div>
                    <div class="text-[11px] text-slate-400 mt-0.5">รวม ${this.fmtNum(matchedItems.length)} รายการซื้อขาย • ${this.fmtNum(matchedExpenses.length)} ค่าใช้จ่าย</div>
                </div>
                <div class="text-2xl font-extrabold ${netCash >= 0 ? 'text-emerald-400' : 'text-rose-400'}">
                    ${netCash >= 0 ? '+' : ''}${this.fmtNum(netCash)} ฿
                </div>
            </div>
            <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5">
                <div class="text-xs font-bold text-rose-600 mb-2 flex items-center justify-between">
                    <span><i class="fa-solid fa-cart-shopping mr-1.5"></i>สรุปรายการซื้อ</span>
                    <span class="text-slate-400 font-normal">${buySummary.length} สินค้า</span>
                </div>
                <div>${renderGroupList(buySummary, 'text-rose-600', 'ไม่มีรายการซื้อในช่วงเวลานี้')}</div>
            </div>
            <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5">
                <div class="text-xs font-bold text-emerald-600 mb-2 flex items-center justify-between">
                    <span><i class="fa-solid fa-sack-dollar mr-1.5"></i>สรุปรายการขาย</span>
                    <span class="text-slate-400 font-normal">${sellSummary.length} สินค้า</span>
                </div>
                <div>${renderGroupList(sellSummary, 'text-emerald-600', 'ไม่มีรายการขายในช่วงเวลานี้')}</div>
            </div>
            <div class="bg-slate-50 border border-slate-200/80 rounded-2xl p-3.5">
                <div class="text-xs font-bold text-amber-600 mb-2 flex items-center justify-between">
                    <span><i class="fa-solid fa-receipt mr-1.5"></i>รายการค่าใช้จ่ายร้าน</span>
                    <span class="text-slate-400 font-normal">${matchedExpenses.length} รายการ</span>
                </div>
                <div>${renderExpList(matchedExpenses)}</div>
            </div>
        `;
    },

    openAdjustStockModal: async function(category, product, currentQty, unit) {
        this.resetAutoReturnTimer();
        const { value: actualQtyStr } = await Swal.fire({
            title: `ปรับยอดสต็อก: ${product}`,
            html: `<p class="text-sm text-slate-500 mb-2">ยอดในระบบตอนนี้: <b>${this.fmtNum(currentQty)} ${unit}</b></p><p class="text-xs text-slate-400">กรอกจำนวนของจริงที่เหลือหน้าลาน (ระบบจะลงบิลปรับยอดราคา 0 ฿ ให้อัตโนมัติ)</p>`,
            input: 'number',
            inputAttributes: { step: '0.01' },
            inputValue: currentQty,
            showCancelButton: true,
            confirmButtonText: 'บันทึกปรับยอด',
            cancelButtonText: 'ยกเลิก',
            confirmButtonColor: '#4f46e5'
        });

        if (actualQtyStr === undefined || actualQtyStr === '') {
            this.resetAutoReturnTimer();
            return;
        }
        const actualQty = parseFloat(actualQtyStr);
        if (isNaN(actualQty)) {
            this.resetAutoReturnTimer();
            return;
        }

        const diff = Math.round((actualQty - currentQty) * 100) / 100;
        if (diff === 0) {
            this.resetAutoReturnTimer();
            return Swal.fire('ยอดตรงกันแล้ว', 'ไม่มีส่วนต่างที่ต้องปรับ', 'info');
        }

        const type = diff > 0 ? 'ซื้อ' : 'ขาย';
        const qty = Math.abs(diff);
        const isoDate = new Date().toISOString();

        Swal.fire({ title: 'กำลังปรับยอดสต็อก...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

        try {
            const payload = {
                date: isoDate,
                category: category,
                type: type,
                product: product,
                price: 0,
                quantity: qty,
                unit: unit,
                total: 0,
                note: `ปรับยอดสต็อก (${currentQty} -> ${actualQty})`
            };
            const { data: inserted, error } = await db.from('transactions').insert([payload]).select();
            if (error) throw error;

            if (inserted && inserted.length > 0) {
                const r = inserted[0];
                const newRow = {
                    ...r,
                    id: Number(r.id),
                    date: new Date(r.date).getTime(),
                    price: 0,
                    quantity: Number(r.quantity),
                    total: 0,
                    note: r.note || ''
                };
                if (!this.data.some(t => Number(t.id) === newRow.id)) {
                    this.data.unshift(newRow);
                }
                this.saveCache();
                this.processData();
            }

            this.resetAutoReturnTimer();
            Swal.fire({ title: 'ปรับยอดสำเร็จ!', text: `ปรับเป็น ${this.fmtNum(actualQty)} ${unit} เรียบร้อย`, icon: 'success', timer: 1200, showConfirmButton: false });
        } catch (err) {
            this.resetAutoReturnTimer();
            Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
        }
    },

    populateYearFilters: function() {
        const txYears = this.data.filter(t => t && t.date).map(t => new Date(t.date).getFullYear());
        const expYears = this.expenses.filter(e => e && e.date).map(e => new Date(e.date).getFullYear());
        const years = [...new Set([...txYears, ...expYears])].filter(y => !isNaN(y)).sort((a, b) => b - a);
        const currentYear = new Date().getFullYear();

        if (!years.includes(currentYear)) {
            years.unshift(currentYear);
        }

        const html = '<option value="all">ทุกปี</option>' + years.map(y => `<option value="${y}">${y}</option>`).join('');
        const dashY = document.getElementById('dash-year');
        const filterY = document.getElementById('filter-year');
        const priceY = document.getElementById('price-year');
        const expY = document.getElementById('exp-year');

        const prevDashY = dashY ? dashY.value : null;
        const prevFilterY = filterY ? filterY.value : null;
        const prevPriceY = priceY ? priceY.value : null;
        const prevExpY = expY ? expY.value : null;

        if (filterY) {
            filterY.innerHTML = html;
            if (prevFilterY) filterY.value = prevFilterY;
        }
        if (dashY) {
            dashY.innerHTML = html;
            if (prevDashY) dashY.value = prevDashY;
        }
        if (priceY) {
            priceY.innerHTML = html;
            priceY.value = prevPriceY || currentYear;
        }
        if (expY) {
            expY.innerHTML = html;
            expY.value = prevExpY || currentYear;
        }
    },

    populateDayFilters: function() {
        const days = Array.from({length: 31}, (_, i) => i + 1);
        const html = '<option value="all">ทุกวัน</option>' + days.map(d => `<option value="${d}">${d}</option>`).join('');
        const filterD = document.getElementById('filter-day');
        const dashD = document.getElementById('dash-day');

        const prevFilterD = filterD ? filterD.value : 'all';
        const prevDashD = dashD ? dashD.value : 'all';

        if (filterD) {
            filterD.innerHTML = html;
            filterD.value = prevFilterD || 'all';
        }
        if (dashD) {
            dashD.innerHTML = html;
            dashD.value = prevDashD || 'all';
        }
    },

    populatePriceFilters: function() {
        const catEl = document.getElementById('price-category');
        const prodEl = document.getElementById('price-product');
        const monthEl = document.getElementById('price-month');
        if (!catEl || !prodEl) return;

        const prevCat = catEl.value;
        const prevProd = prodEl.value;

        catEl.innerHTML = '<option value="all">ทุกหมวดหมู่</option>' +
            this.categories.map(c => `<option value="${c.replace(/"/g, '"')}">${c}</option>`).join('');

        if (!this.priceFilterInitialized) {
            catEl.value = 'all';
            if (monthEl) monthEl.value = new Date().getMonth();
            this.updatePriceProductOptions('all', this.products.includes('ทองแดง') ? 'ทองแดง' : (this.products[0] || 'all'));
            this.priceFilterInitialized = true;
        } else {
            catEl.value = prevCat && [...catEl.options].some(o => o.value === prevCat) ? prevCat : 'all';
            this.updatePriceProductOptions(catEl.value, prevProd);
        }
    },

    updatePriceProductOptions: function(selectedCat, preferredProd = null) {
        const prodEl = document.getElementById('price-product');
        if (!prodEl) return;

        let prods = this.products;
        if (selectedCat && selectedCat !== 'all') {
            const set = new Set(this.data.filter(t => t && t.category === selectedCat && t.product).map(t => t.product));
            prods = this.products.filter(p => set.has(p));
        }

        prodEl.innerHTML = '<option value="all">ทุกสินค้าในหมวดนี้</option>' +
            prods.map(p => `<option value="${p.replace(/"/g, '"')}">${p}</option>`).join('');

        if (preferredProd && prods.includes(preferredProd)) {
            prodEl.value = preferredProd;
        } else if (selectedCat === 'all' && prods.includes('ทองแดง') && !preferredProd) {
            prodEl.value = 'ทองแดง';
        } else if (preferredProd === 'all') {
            prodEl.value = 'all';
        } else {
            prodEl.value = prods.length === 1 ? prods[0] : 'all';
        }
    },

    onPriceCategoryChange: function() {
        const catVal = document.getElementById('price-category').value;
        this.updatePriceProductOptions(catVal, 'all');
        this.renderPriceChart();
    },

    setPriceMode: function(mode) {
        this.priceChartMode = mode;
        const btnYear = document.getElementById('price-mode-year');
        const btnMonth = document.getElementById('price-mode-month');
        const monthWrap = document.getElementById('price-month-wrap');
        const yearEl = document.getElementById('price-year');

        if (mode === 'year') {
            btnYear.className = 'px-3 py-1.5 rounded-lg font-bold transition bg-indigo-600 text-white shadow-sm';
            btnMonth.className = 'px-3 py-1.5 rounded-lg font-bold transition text-slate-500 hover:bg-slate-50';
            if (monthWrap) monthWrap.classList.add('hidden');
        } else {
            btnMonth.className = 'px-3 py-1.5 rounded-lg font-bold transition bg-indigo-600 text-white shadow-sm';
            btnYear.className = 'px-3 py-1.5 rounded-lg font-bold transition text-slate-500 hover:bg-slate-50';
            if (monthWrap) monthWrap.classList.remove('hidden');
            if (yearEl && yearEl.value === 'all') {
                yearEl.value = new Date().getFullYear();
            }
        }
        this.renderPriceChart();
    },

    renderPriceChart: function() {
        const yearEl = document.getElementById('price-year');
        const monthEl = document.getElementById('price-month');
        const catEl = document.getElementById('price-category');
        const prodEl = document.getElementById('price-product');
        const canvas = document.getElementById('chart-price-history');
        const emptyEl = document.getElementById('empty-price-chart');
        if (!canvas || !yearEl || !catEl || !prodEl) return;

        const selectedYear = yearEl.value;
        const selectedMonth = monthEl ? Number(monthEl.value) : new Date().getMonth();
        const selectedCat = catEl.value;
        const selectedProd = prodEl.value;
        const mode = this.priceChartMode || 'year';

        const filtered = this.data.filter(t => {
            if (!t || !t.date || isNaN(t.price) || t.price <= 0) return false;
            if (selectedCat !== 'all' && t.category !== selectedCat) return false;
            if (selectedProd !== 'all' && t.product !== selectedProd) return false;

            const d = new Date(t.date);
            if (isNaN(d.getTime())) return false;
            if (selectedYear !== 'all' && d.getFullYear() != selectedYear) return false;
            if (mode === 'month' && d.getMonth() !== selectedMonth) return false;
            return true;
        });

        const titleTarget = selectedProd !== 'all' ? selectedProd : (selectedCat !== 'all' ? `หมวดหมู่: ${selectedCat}` : 'สินค้าทั้งหมด');
        const monthNames = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
        const periodText = mode === 'month'
            ? `${monthNames[selectedMonth]} ${selectedYear === 'all' ? 'ทุกปี' : selectedYear}`
            : (selectedYear === 'all' ? 'ทุกปี (รายเดือน)' : `ปี ${selectedYear} (รายเดือน)`);

        const titleEl = document.getElementById('price-chart-title');
        const subEl = document.getElementById('price-chart-subtitle');
        if (titleEl) titleEl.textContent = `แนวโน้มราคา: ${titleTarget}`;
        if (subEl) subEl.textContent = `ช่วงเวลา: ${periodText} (ราคาเฉลี่ยต่อหน่วย)`;

        const buyRows = filtered.filter(t => t.type === 'ซื้อ');
        const sellRows = filtered.filter(t => t.type === 'ขาย');
        const avgBuy = buyRows.length ? buyRows.reduce((s, t) => s + t.price, 0) / buyRows.length : null;
        const avgSell = sellRows.length ? sellRows.reduce((s, t) => s + t.price, 0) / sellRows.length : null;

        document.getElementById('price-kpi-buy').textContent = avgBuy !== null ? this.fmtDec(avgBuy) + ' ฿' : '-';
        document.getElementById('price-kpi-sell').textContent = avgSell !== null ? this.fmtDec(avgSell) + ' ฿' : '-';
        document.getElementById('price-kpi-diff').textContent = (avgBuy !== null && avgSell !== null)
            ? ((avgSell - avgBuy) >= 0 ? '+' : '') + this.fmtDec(avgSell - avgBuy) + ' ฿'
            : '-';

        document.getElementById('price-kpi-buy-range').textContent = buyRows.length
            ? `ต่ำสุด ${this.fmtNum(Math.min(...buyRows.map(t => t.price)))} / สูงสุด ${this.fmtNum(Math.max(...buyRows.map(t => t.price)))} ฿`
            : 'ยังไม่มีรายการซื้อ';

        document.getElementById('price-kpi-sell-range').textContent = sellRows.length
            ? `ต่ำสุด ${this.fmtNum(Math.min(...sellRows.map(t => t.price)))} / สูงสุด ${this.fmtNum(Math.max(...sellRows.map(t => t.price)))} ฿`
            : 'ยังไม่มีรายการขาย';

        document.getElementById('price-kpi-count').textContent = `ซื้อ ${this.fmtNum(buyRows.length)} ครั้ง • ขาย ${this.fmtNum(sellRows.length)} ครั้ง`;

        this.renderPriceRankings(selectedYear, selectedMonth, selectedCat, mode);

        if (this.charts.price) {
            this.charts.price.destroy();
            this.charts.price = null;
        }

        if (filtered.length === 0) {
            canvas.style.display = 'none';
            if (emptyEl) emptyEl.classList.remove('hidden');
            return;
        }

        canvas.style.display = 'block';
        if (emptyEl) emptyEl.classList.add('hidden');

        const grouped = {};
        filtered.forEach(t => {
            const d = new Date(t.date);
            let key;
            if (mode === 'month') {
                key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            } else {
                key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            }
            if (!grouped[key]) grouped[key] = { buySum: 0, buyCnt: 0, sellSum: 0, sellCnt: 0 };
            if (t.type === 'ซื้อ') {
                grouped[key].buySum += t.price;
                grouped[key].buyCnt += 1;
            } else if (t.type === 'ขาย') {
                grouped[key].sellSum += t.price;
                grouped[key].sellCnt += 1;
            }
        });

        const sortedKeys = Object.keys(grouped).sort();
        const labels = sortedKeys.map(k => {
            const parts = k.split('-');
            if (mode === 'month') return `${parts[2]}/${parts[1]}`;
            return `${monthNames[Number(parts[1]) - 1]} ${parts[0].slice(-2)}`;
        });

        const buySeries = sortedKeys.map(k => grouped[k].buyCnt ? Number((grouped[k].buySum / grouped[k].buyCnt).toFixed(2)) : null);
        const sellSeries = sortedKeys.map(k => grouped[k].sellCnt ? Number((grouped[k].sellSum / grouped[k].sellCnt).toFixed(2)) : null);

        const ctx = canvas.getContext('2d');
        this.charts.price = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [
                    {
                        label: 'ราคาซื้อเฉลี่ย (฿)',
                        data: buySeries,
                        borderColor: '#f43f5e',
                        backgroundColor: 'rgba(244, 63, 94, 0.12)',
                        borderWidth: 2.5,
                        pointRadius: 4,
                        pointHoverRadius: 6,
                        tension: 0.25,
                        spanGaps: true,
                        fill: true
                    },
                    {
                        label: 'ราคาขายเฉลี่ย (฿)',
                        data: sellSeries,
                        borderColor: '#10b981',
                        backgroundColor: 'rgba(16, 185, 129, 0.12)',
                        borderWidth: 2.5,
                        pointRadius: 4,
                        pointHoverRadius: 6,
                        tension: 0.25,
                        spanGaps: true,
                        fill: true
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { position: 'top', align: 'end' },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y !== null ? this.fmtDec(ctx.parsed.y) + ' ฿' : '-'}`
                        }
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: {
                        grid: { borderDash: [5, 5] },
                        beginAtZero: false,
                        ticks: { callback: (val) => this.fmtNum(val) + ' ฿' }
                    }
                }
            }
        });
    },

    selectProductForChart: function(productName) {
        const prodEl = document.getElementById('price-product');
        if (prodEl) {
            prodEl.value = productName;
            this.renderPriceChart();
        }
    },

    renderPriceRankings: function(selectedYear, selectedMonth, selectedCat, mode) {
        const profitEl = document.getElementById('top-profit-list');
        const salesEl = document.getElementById('top-sales-list');
        if (!profitEl || !salesEl) return;

        const stats = {};
        this.data.forEach(t => {
            if (!t || !t.date || !t.product || isNaN(t.price) || t.price <= 0) return;
            if (selectedCat !== 'all' && t.category !== selectedCat) return;

            const d = new Date(t.date);
            if (isNaN(d.getTime())) return;
            if (selectedYear !== 'all' && d.getFullYear() != selectedYear) return;
            if (mode === 'month' && d.getMonth() !== selectedMonth) return;

            if (!stats[t.product]) {
                stats[t.product] = {
                    product: t.product,
                    unit: t.unit || 'กก.',
                    buySum: 0,
                    buyCnt: 0,
                    sellSum: 0,
                    sellCnt: 0,
                    sellQty: 0,
                    sellTotal: 0
                };
            }
            if (t.type === 'ซื้อ') {
                stats[t.product].buySum += t.price;
                stats[t.product].buyCnt += 1;
            } else if (t.type === 'ขาย') {
                stats[t.product].sellSum += t.price;
                stats[t.product].sellCnt += 1;
                stats[t.product].sellQty += (t.quantity || 0);
                stats[t.product].sellTotal += Math.round(t.total || (t.price * (t.quantity || 0)));
            }
        });

        const profitList = Object.values(stats)
            .filter(s => s.buyCnt > 0 && s.sellCnt > 0)
            .map(s => {
                const avgBuy = s.buySum / s.buyCnt;
                const avgSell = s.sellSum / s.sellCnt;
                const spread = avgSell - avgBuy;
                const estProfit = Math.round(spread * s.sellQty);
                return { ...s, avgBuy, avgSell, spread, estProfit };
            })
            .sort((a, b) => b.estProfit - a.estProfit)
            .slice(0, 5);

        const salesList = Object.values(stats)
            .filter(s => s.sellCnt > 0 && s.sellTotal > 0)
            .map(s => ({
                ...s,
                avgSell: s.sellSum / s.sellCnt
            }))
            .sort((a, b) => b.sellTotal - a.sellTotal)
            .slice(0, 5);

        const emptyProfitHtml = `<div class="text-center text-slate-400 text-xs py-6">ต้องมีทั้งรายการซื้อและขายในช่วงเวลานี้</div>`;
        const emptySalesHtml = `<div class="text-center text-slate-400 text-xs py-6">ยังไม่มีรายการขายในช่วงเวลานี้</div>`;

        profitEl.innerHTML = profitList.length ? profitList.map((item, i) => {
            const safeProd = item.product.replace(/'/g, "\\'").replace(/"/g, '"');
            return `
            <button type="button" onclick="app.selectProductForChart('${safeProd}')"
                class="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-100 hover:border-indigo-200 hover:bg-indigo-50/40 transition text-left">
                <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-6 h-6 rounded-full ${i === 0 ? 'bg-amber-400 text-white' : 'bg-slate-100 text-slate-600'} text-xs font-bold flex items-center justify-center shrink-0">${i + 1}</span>
                    <div class="min-w-0">
                        <div class="font-bold text-slate-800 text-xs md:text-sm truncate">${item.product}</div>
                        <div class="text-[10px] text-slate-400">ขายไป ${this.fmtNum(Math.round(item.sellQty))} ${item.unit} • ส่วนต่าง ${item.spread >= 0 ? '+' : ''}${this.fmtDec(item.spread)} ฿</div>
                    </div>
                </div>
                <div class="text-right shrink-0 pl-2">
                    <div class="font-extrabold text-sm ${item.estProfit >= 0 ? 'text-indigo-600' : 'text-rose-500'}">${item.estProfit >= 0 ? '+' : ''}${this.fmtNum(item.estProfit)} ฿</div>
                </div>
            </button>`;
        }).join('') : emptyProfitHtml;

        salesEl.innerHTML = salesList.length ? salesList.map((item, i) => {
            const safeProd = item.product.replace(/'/g, "\\'").replace(/"/g, '"');
            return `
            <button type="button" onclick="app.selectProductForChart('${safeProd}')"
                class="w-full flex items-center justify-between p-2.5 rounded-xl border border-slate-100 hover:border-emerald-200 hover:bg-emerald-50/40 transition text-left">
                <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-6 h-6 rounded-full ${i === 0 ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-600'} text-xs font-bold flex items-center justify-center shrink-0">${i + 1}</span>
                    <div class="min-w-0">
                        <div class="font-bold text-slate-800 text-xs md:text-sm truncate">${item.product}</div>
                        <div class="text-[10px] text-slate-400">ขายไป ${this.fmtNum(Math.round(item.sellQty))} ${item.unit} (${this.fmtNum(item.sellCnt)} ครั้ง) • เฉลี่ย ${this.fmtDec(item.avgSell)} ฿</div>
                    </div>
                </div>
                <div class="text-right shrink-0 pl-2">
                    <div class="font-extrabold text-sm text-emerald-600">${this.fmtNum(item.sellTotal)} ฿</div>
                </div>
            </button>`;
        }).join('') : emptySalesHtml;
    },

    switchView: function(viewId) {
        document.querySelectorAll('.view-section').forEach(el => el.classList.add('hidden'));
        const target = document.getElementById('view-' + viewId);

        if (target) target.classList.remove('hidden');

        document.querySelectorAll('.nav-item').forEach(el => {
            el.classList.remove('bg-white/10', 'text-white');
            el.classList.add('text-slate-300');
        });

        const activeNav = document.getElementById('nav-' + viewId);
        if (activeNav) {
            activeNav.classList.add('bg-white/10', 'text-white');
            activeNav.classList.remove('text-slate-300');
        }

        this.resetAutoReturnTimer();

        if (viewId === 'dashboard') {
            if (target) target.classList.remove('opacity-0');
            this.renderDashboard();
        } else if (viewId === 'price-chart') {
            this.renderPriceChart();
        } else if (viewId === 'expenses') {
            this.renderExpenses();
        }
    },

    renderDashboard: function() {
        const yEl = document.getElementById('dash-year');
        const mEl = document.getElementById('dash-month');
        const dDropEl = document.getElementById('dash-day');
        const wEl = document.getElementById('dash-week');
        const dSingleEl = document.getElementById('dash-single-date');
        const dStartEl = document.getElementById('dash-date-start');
        const dEndEl = document.getElementById('dash-date-end');

        if (!yEl || !mEl || !wEl) return;

        const y = yEl.value;
        const m = mEl.value;
        const dDrop = dDropEl ? dDropEl.value : 'all';
        const w = wEl.value;

        const dSingle = dSingleEl && dSingleEl.value ? dSingleEl.value : null;
        const dStart = dStartEl && dStartEl.value ? dStartEl.value : null;
        const dEnd = dEndEl && dEndEl.value ? dEndEl.value : null;
        const hasExactDateFilter = Boolean(dSingle || dStart || dEnd);

        const matchDashDate = (ts) => {
            if (!ts) return false;
            const d = new Date(ts);
            if (isNaN(d.getTime())) return false;

            const yearStr = d.getFullYear();
            const monthStr = String(d.getMonth() + 1).padStart(2, '0');
            const dayStr = String(d.getDate()).padStart(2, '0');
            const dateStr = `${yearStr}-${monthStr}-${dayStr}`;

            if (hasExactDateFilter) {
                if (dSingle && dateStr !== dSingle) return false;
                if (dStart && dateStr < dStart) return false;
                if (dEnd && dateStr > dEnd) return false;
                return true;
            }

            const matchY = y === 'all' || d.getFullYear() == y;
            const matchM = m === 'all' || d.getMonth() == m;
            const matchD = dDrop === 'all' || d.getDate() == dDrop;
            const matchW = w === 'all' || this.getWeekOfMonth(d) == w;

            return matchY && matchM && matchD && matchW;
        };

        const filtered = this.data.filter(t => t && matchDashDate(t.date));
        const filteredExpenses = this.expenses.filter(e => e && matchDashDate(e.date));

        const totalSales = filtered.filter(t => t.type === 'ขาย').reduce((s, t) => s + Math.round(t.total || 0), 0);
        const totalCost = filtered.filter(t => t.type === 'ซื้อ').reduce((s, t) => s + Math.round(t.total || 0), 0);
        const totalExpenses = filteredExpenses.reduce((s, e) => s + Math.round(e.amount || 0), 0);
        const profit = this.includeExpenses ? (totalSales - totalCost - totalExpenses) : (totalSales - totalCost);

        document.getElementById('kpi-sales').textContent = Math.round(totalSales).toLocaleString() + ' ฿';
        document.getElementById('kpi-cost').textContent = Math.round(totalCost).toLocaleString() + ' ฿';
        const kpiExpEl = document.getElementById('kpi-expenses');
        if (kpiExpEl) kpiExpEl.textContent = Math.round(totalExpenses).toLocaleString() + ' ฿';
        const kpiProfitLabel = document.getElementById('kpi-profit-label');
        if (kpiProfitLabel) kpiProfitLabel.textContent = this.includeExpenses ? 'กำไรสุทธิ (หักค่าใช้จ่าย)' : 'กำไรสุทธิ (ขาย - ซื้อ)';
        document.getElementById('kpi-profit').textContent = Math.round(profit).toLocaleString() + ' ฿';

        let profitPercent = 0;
        if (totalSales > 0) {
            profitPercent = Math.max(0, Math.min(100, (profit / totalSales) * 100));
        }

        const profitBar = document.getElementById('profit-bar');
        if (profitBar) {
            profitBar.style.width = profitPercent + '%';
        }

        const recentTable = document.getElementById('dashboard-recent-table');
        const recentItems = [...filtered].sort((a, b) => {
            const timeA = a.date ? new Date(a.date).getTime() : 0;
            const timeB = b.date ? new Date(b.date).getTime() : 0;
            if (timeA !== timeB) return timeB - timeA;
            return Number(b.id) - Number(a.id);
        }).slice(0, 5);

        if (recentItems.length === 0) {
            recentTable.innerHTML = `<tr class="block md:table-row"><td colspan="4" class="p-6 text-center text-slate-400 block md:table-cell">ยังไม่มีรายการในช่วงนี้</td></tr>`;
        } else {
            recentTable.innerHTML = recentItems.map(t => {
                const badge = t.type === 'ขาย'
                    ? `<span class="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded text-[10px] font-bold">ขาย</span>`
                    : `<span class="bg-rose-100 text-rose-700 px-2 py-0.5 rounded text-[10px] font-bold">ซื้อ</span>`;

                let dateStr = '-';
                let timeStr = '-';
                let refId = '-';
                if (t.date) {
                    const dateObj = new Date(t.date);
                    if (!isNaN(dateObj.getTime())) {
                        dateStr = dateObj.toLocaleDateString('th-TH');
                        timeStr = dateObj.toLocaleTimeString('th-TH', {hour: '2-digit', minute: '2-digit'});
                        refId = "Ref-" + String(t.date).slice(-4);
                    }
                }

                const displayTotal = Math.round(t.total || 0);
                const noteBadge = t.note ? `<div class="text-[10px] text-indigo-500 font-medium truncate"><i class="fa-solid fa-tag mr-1"></i>${t.note}</div>` : '';

                return `
                <tr class="block md:table-row bg-white border border-slate-200 md:border-b md:border-slate-100 md:border-x-0 md:border-t-0 rounded-lg md:rounded-none mb-3 shadow-sm hover:bg-slate-50 transition">
                    <td class="md:hidden p-3 block">
                        <div class="flex items-center justify-between mb-3">
                            <div class="flex-1 min-w-0 pr-2">
                                <div class="font-bold text-sm text-slate-800 truncate">${t.product || '-'}</div>
                                <div class="text-[10px] text-slate-400 mb-1 truncate">${t.category || '-'}</div>
                                ${noteBadge}
                                <div class="flex items-center gap-1 text-[9px] text-slate-500">
                                    <i class="fa-regular fa-clock"></i> ${dateStr} ${timeStr}
                                </div>
                                <div class="text-[9px] font-bold text-indigo-500 mt-0.5">${refId}</div>
                            </div>
                            <div class="flex flex-col items-center justify-center px-2 border-x border-slate-100 min-w-[75px] shrink-0">
                                <div class="mb-1">${badge}</div>
                                <div class="text-[10px] text-slate-500 whitespace-nowrap">${(t.price || 0).toLocaleString()} x ${(t.quantity || 0).toLocaleString()}</div>
                                <div class="text-[9px] text-slate-400">${t.unit || ''}</div>
                            </div>
                            <div class="flex flex-col items-end justify-center pl-2 min-w-[70px] shrink-0">
                                <div class="font-bold text-sm text-indigo-600">${displayTotal.toLocaleString()} ฿</div>
                            </div>
                        </div>
                    </td>
                    <td class="hidden md:table-cell p-3 md:p-4 text-slate-500 text-sm">
                        ${dateStr} <span class="text-[10px] text-slate-400 block">${timeStr} <b class="text-indigo-400">${refId}</b></span>
                    </td>
                    <td class="hidden md:table-cell p-3 md:p-4 font-medium text-slate-700">
                        ${t.product || '-'}
                        <div class="text-[10px] md:text-xs text-slate-400">${t.category || '-'}</div>
                        ${noteBadge}
                    </td>
                    <td class="hidden md:table-cell p-3 md:p-4">${badge}</td>
                    <td class="hidden md:table-cell p-3 md:p-4 text-right font-bold text-slate-600 text-xs md:text-sm">${displayTotal.toLocaleString()} ฿</td>
                </tr>
            `}).join('');
        }

        this.renderCharts(filtered, hasExactDateFilter);
    },

    renderCharts: function(data, hasExactDateFilter = false) {
        const ctxTrend = document.getElementById('chart-trend').getContext('2d');
        const emptyTrend = document.getElementById('empty-trend');
        if (this.charts.trend) {
            this.charts.trend.destroy();
        }

        const groupedData = {};
        let hasTrendData = false;
        const isYearView = !hasExactDateFilter && document.getElementById('dash-month').value === 'all';
        data.forEach(t => {
            if (!t || !t.date) return;
            const d = new Date(t.date);
            if (isNaN(d.getTime())) return;

            hasTrendData = true;
            const key = isYearView
                ? `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}`
                : `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;

            if (!groupedData[key]) groupedData[key] = { sales: 0, cost: 0 };
            if (t.type === 'ขาย') { groupedData[key].sales += Math.round(t.total || 0); }
            if (t.type === 'ซื้อ') { groupedData[key].cost += Math.round(t.total || 0); }
        });

        if (!hasTrendData) {
            document.getElementById('chart-trend').style.display = 'none';
            if (emptyTrend) emptyTrend.classList.remove('hidden');
        } else {
            document.getElementById('chart-trend').style.display = 'block';
            if (emptyTrend) emptyTrend.classList.add('hidden');

            const sortedKeys = Object.keys(groupedData).sort();
            const labels = sortedKeys.map(k => {
                const parts = k.split('-');
                return parts.length === 3 ? `${parts[2]}/${parts[1]}` : `${parts[1]}/${parts[0]}`;
            });

            this.charts.trend = new Chart(ctxTrend, {
                type: 'bar',
                data: {
                    labels: labels,
                    datasets: [
                        { label: 'รายได้', data: sortedKeys.map(k => groupedData[k].sales), backgroundColor: '#4f46e5', borderRadius: 4 },
                        { label: 'รายจ่ายซื้อ', data: sortedKeys.map(k => groupedData[k].cost), backgroundColor: '#f43f5e', borderRadius: 4 }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: { legend: { position: 'top', align: 'end' } },
                    scales: { x: { grid: { display: false } }, y: { grid: { borderDash: [5, 5] }, beginAtZero: true } }
                }
            });
        }

        const ctxCat = document.getElementById('chart-category').getContext('2d');
        const emptyCat = document.getElementById('empty-cat');
        if (this.charts.cat) {
            this.charts.cat.destroy();
        }

        const productSales = {};
        let hasCatData = false;
        data.filter(t => t && t.type === 'ขาย').forEach(t => {
            if (t.product) {
                productSales[t.product] = (productSales[t.product] || 0) + Math.round(t.total || 0);
                hasCatData = true;
            }
        });

        if (!hasCatData) {
            document.getElementById('chart-category').style.display = 'none';
            if (emptyCat) emptyCat.classList.remove('hidden');
        } else {
            document.getElementById('chart-category').style.display = 'block';
            if (emptyCat) emptyCat.classList.add('hidden');

            const topProducts = Object.entries(productSales).sort((a, b) => b[1] - a[1]).slice(0, 5);

            this.charts.cat = new Chart(ctxCat, {
                type: 'doughnut',
                data: {
                    labels: topProducts.map(p => p[0]),
                    datasets: [{ data: topProducts.map(p => p[1]), backgroundColor: ['#4f46e5', '#f43f5e', '#0ea5e9', '#8b5cf6', '#10b981'], borderWidth: 0 }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '70%',
                    plugins: { legend: { position: window.innerWidth < 1280 ? 'bottom' : 'right' } }
                }
            });
        }
    },

    filterType: function(type) {
        this.currentTab = type;
        this.currentPage = 1;

        ['all', 'buy', 'sell'].forEach(t => {
            let btnId = 'tab-all';
            if (t === 'buy') btnId = 'tab-buy';
            if (t === 'sell') btnId = 'tab-sell';
            const btn = document.getElementById(btnId);
            if (btn) {
                btn.className = "flex-1 md:flex-none px-3 md:px-5 py-2 md:py-2 rounded-md font-medium transition text-slate-500 hover:bg-slate-50";
            }
        });

        let activeId = 'tab-all';
        if (type === 'ซื้อ') activeId = 'tab-buy';
        if (type === 'ขาย') activeId = 'tab-sell';

        const activeBtn = document.getElementById(activeId);
        if (activeBtn) {
            activeBtn.className = "flex-1 md:flex-none px-3 md:px-5 py-2 md:py-2 rounded-md font-medium transition bg-slate-800 text-white shadow";
        }

        this.applyFilters();
    },

    sortData: function(col) {
        if (this.sortCol === col) {
            this.sortAsc = !this.sortAsc;
        } else {
            this.sortCol = col;
            this.sortAsc = false;
        }
        this.applyFilters();
    },

    applyFilters: function() {
        const searchEl = document.getElementById('search-input');
        const yEl = document.getElementById('filter-year');
        const mEl = document.getElementById('filter-month');
        const dDropEl = document.getElementById('filter-day');
        const wEl = document.getElementById('filter-week');
        const dSingleEl = document.getElementById('filter-single-date');
        const dStartEl = document.getElementById('filter-date-start');
        const dEndEl = document.getElementById('filter-date-end');

        const search = searchEl ? searchEl.value.toLowerCase() : '';
        const y = yEl ? yEl.value : 'all';
        const m = mEl ? mEl.value : 'all';
        const dDrop = dDropEl ? dDropEl.value : 'all';
        const w = wEl ? wEl.value : 'all';

        const dSingle = dSingleEl && dSingleEl.value ? dSingleEl.value : null;
        const dStart = dStartEl && dStartEl.value ? dStartEl.value : null;
        const dEnd = dEndEl && dEndEl.value ? dEndEl.value : null;
        const hasExactDateFilter = Boolean(dSingle || dStart || dEnd);

        let temp = this.data.filter(t => {
            if (!t) return false;

            const prodStr = t.product ? String(t.product).toLowerCase() : '';
            const catStr = t.category ? String(t.category).toLowerCase() : '';
            const noteStr = t.note ? String(t.note).toLowerCase() : '';
            const matchSearch = prodStr.includes(search) || catStr.includes(search) || noteStr.includes(search);
            const matchTab = this.currentTab === 'all' || t.type === this.currentTab;

            if (!t.date) return matchSearch && matchTab;

            const d = new Date(t.date);
            if (isNaN(d.getTime())) return matchSearch && matchTab;

            const yearStr = d.getFullYear();
            const monthStr = String(d.getMonth() + 1).padStart(2, '0');
            const dayStr = String(d.getDate()).padStart(2, '0');
            const dateStr = `${yearStr}-${monthStr}-${dayStr}`;

            if (hasExactDateFilter) {
                if (dSingle && dateStr !== dSingle) return false;
                if (dStart && dateStr < dStart) return false;
                if (dEnd && dateStr > dEnd) return false;
                return matchSearch && matchTab;
            }

            const matchY = y === 'all' || d.getFullYear() == y;
            const matchM = m === 'all' || d.getMonth() == m;
            const matchD = dDrop === 'all' || d.getDate() == dDrop;
            const matchW = w === 'all' || this.getWeekOfMonth(d) == w;

            return matchSearch && matchTab && matchY && matchM && matchD && matchW;
        });

        temp.sort((a, b) => {
            if (this.sortCol === 'date') {
                const timeA = a.date ? new Date(a.date).getTime() : 0;
                const timeB = b.date ? new Date(b.date).getTime() : 0;
                if (timeA !== timeB) {
                    return this.sortAsc ? timeA - timeB : timeB - timeA;
                }
                return this.sortAsc ? Number(a.id) - Number(b.id) : Number(b.id) - Number(a.id);
            }

            let vA = a[this.sortCol];
            let vB = b[this.sortCol];

            if (typeof vA === 'string') vA = vA.toLowerCase();
            if (typeof vB === 'string') vB = vB.toLowerCase();

            if (vA < vB) return this.sortAsc ? -1 : 1;
            if (vA > vB) return this.sortAsc ? 1 : -1;
            return Number(b.id) - Number(a.id);
        });

        this.filteredData = temp;
        this.renderTable();
    },

    renderTable: function() {
        const tbody = document.getElementById('table-transactions');
        if (!tbody) return;
        tbody.innerHTML = '';

        const start = (this.currentPage - 1) * this.rowsPerPage;
        const pageData = this.filteredData.slice(start, start + this.rowsPerPage);

        if (pageData.length === 0) {
            tbody.innerHTML = `<tr class="block xl:table-row"><td colspan="7" class="p-8 text-center text-slate-400 block xl:table-cell">ไม่พบข้อมูล</td></tr>`;
            this.renderPagination(0);
            return;
        }

        pageData.forEach(t => {
            const badge = t.type === 'ขาย'
                ? `<span class="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded text-[10px] font-bold">ขาย</span>`
                : `<span class="bg-rose-100 text-rose-700 px-2 py-0.5 rounded text-[10px] font-bold">ซื้อ</span>`;

            let dateStr = '-';
            let timeStr = '-';
            let refId = '-';
            if (t.date) {
                const dateObj = new Date(t.date);
                if (!isNaN(dateObj.getTime())) {
                    dateStr = dateObj.toLocaleDateString('th-TH');
                    timeStr = dateObj.toLocaleTimeString('th-TH', {hour: '2-digit', minute: '2-digit'});
                    refId = "Ref-" + String(t.date).slice(-4);
                }
            }

            const displayTotal = Math.round(t.total || 0);
            const noteHtml = t.note ? `<div class="text-[10px] text-indigo-500 font-medium mt-0.5 truncate"><i class="fa-solid fa-tag mr-1"></i>${t.note}</div>` : '';

            const tr = document.createElement('tr');
            tr.className = "block xl:table-row bg-white border border-slate-200 xl:border-b xl:border-slate-100 xl:border-x-0 xl:border-t-0 rounded-lg xl:rounded-none mb-3 xl:mb-0 shadow-sm xl:shadow-none hover:bg-slate-50 transition";

            tr.innerHTML = `
                <td class="xl:hidden p-3 block">
                    <div class="flex items-center justify-between mb-3">
                        <div class="flex-1 min-w-0 pr-2">
                            <div class="font-bold text-sm text-slate-800 truncate">${t.product || '-'}</div>
                            <div class="text-[10px] text-slate-400 mb-1 truncate">${t.category || '-'}</div>
                            ${noteHtml}
                            <div class="flex items-center gap-1 text-[10px] text-slate-500 mt-0.5">
                                <i class="fa-regular fa-clock"></i> ${dateStr} ${timeStr}
                            </div>
                            <div class="text-[10px] font-bold text-indigo-500 mt-0.5">${refId}</div>
                        </div>

                        <div class="flex flex-col items-center justify-center px-2 border-x border-slate-100 min-w-[80px] shrink-0">
                            <div class="mb-1">${badge}</div>
                            <div class="text-[11px] text-slate-500 whitespace-nowrap">${(t.price || 0).toLocaleString()} x ${(t.quantity || 0).toLocaleString()}</div>
                            <div class="text-[10px] text-slate-400">${t.unit || ''}</div>
                        </div>

                        <div class="flex flex-col items-end justify-center pl-2 min-w-[75px] shrink-0">
                            <div class="font-bold text-sm text-indigo-600">${displayTotal.toLocaleString()} ฿</div>
                        </div>
                    </div>

                    <div class="pt-2 border-t border-slate-100 grid grid-cols-3 gap-2">
                        <button class="text-indigo-500 py-1.5 bg-indigo-50 rounded-md text-xs font-medium hover:bg-indigo-100 active:scale-95 transition flex items-center justify-center gap-1.5" onclick="app.reprintReceipt(${t.date}, '${t.type}')"><i class="fa-solid fa-print"></i> พิมพ์</button>
                        <button class="text-amber-500 py-1.5 bg-amber-50 rounded-md text-xs font-medium hover:bg-amber-100 active:scale-95 transition flex items-center justify-center gap-1.5" onclick="app.openEditModal(${t.id})"><i class="fa-solid fa-edit"></i> แก้ไข</button>
                        <button class="text-rose-500 py-1.5 bg-rose-50 rounded-md text-xs font-medium hover:bg-rose-100 active:scale-95 transition flex items-center justify-center gap-1.5" onclick="app.deleteItem(${t.id})"><i class="fa-solid fa-trash"></i> ลบ</button>
                    </div>
                </td>

                <td class="hidden xl:table-cell p-4 text-slate-500 text-sm whitespace-nowrap">
                    ${dateStr} <span class="text-[10px] text-slate-400 block">${timeStr} <b class="text-indigo-400">${refId}</b></span>
                </td>
                <td class="hidden xl:table-cell p-4">${badge}</td>
                <td class="hidden xl:table-cell p-4 font-medium text-slate-700 text-sm">
                    ${t.product || '-'}
                    <div class="text-xs text-slate-400">${t.category || '-'}</div>
                    ${noteHtml}
                </td>
                <td class="hidden xl:table-cell p-4 text-right text-sm whitespace-nowrap">${(t.price || 0).toLocaleString()}</td>
                <td class="hidden xl:table-cell p-4 text-right text-sm whitespace-nowrap">${(t.quantity || 0).toLocaleString()} ${t.unit || ''}</td>
                <td class="hidden xl:table-cell p-4 text-right font-bold text-slate-700 text-sm whitespace-nowrap">${displayTotal.toLocaleString()}</td>
                <td class="hidden xl:table-cell p-4 text-center whitespace-nowrap">
                    <div class="inline-flex items-center gap-1">
                        <button class="text-indigo-500 hover:text-indigo-700 w-7 h-7 bg-indigo-50 rounded-full transition flex items-center justify-center" onclick="app.reprintReceipt(${t.date}, '${t.type}')" title="พิมพ์ใบเสร็จ"><i class="fa-solid fa-print text-xs"></i></button>
                        <button class="text-amber-500 hover:text-amber-700 w-7 h-7 bg-amber-50 rounded-full transition flex items-center justify-center" onclick="app.openEditModal(${t.id})" title="แก้ไข"><i class="fa-solid fa-edit text-xs"></i></button>
                        <button class="text-rose-400 hover:text-rose-600 w-7 h-7 bg-rose-50 rounded-full transition flex items-center justify-center" onclick="app.deleteItem(${t.id})" title="ลบ"><i class="fa-solid fa-trash text-xs"></i></button>
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        });

        this.renderPagination(Math.ceil(this.filteredData.length / this.rowsPerPage));
    },

    renderPagination: function(totalPages) {
        const div = document.getElementById('pagination');
        if (!div) return;

        if (totalPages === 0) {
            div.innerHTML = '';
            return;
        }

        div.innerHTML = `
            <span>หน้า ${this.fmtNum(this.currentPage)}/${this.fmtNum(totalPages)} (${this.fmtNum(this.filteredData.length)} รายการ)</span>
            <div class="space-x-1">
                <button onclick="app.changePage(-1)" class="px-3 py-1 border border-slate-200 rounded hover:bg-slate-100 transition" ${this.currentPage === 1 ? 'disabled' : ''}>ก่อนหน้า</button>
                <button onclick="app.changePage(1)" class="px-3 py-1 border border-slate-200 rounded hover:bg-slate-100 transition" ${this.currentPage >= totalPages ? 'disabled' : ''}>ถัดไป</button>
            </div>`;
    },

    changePage: function(d) {
        this.currentPage += d;
        this.renderTable();
    },

    getWeekOfMonth: function(date) {
        return Math.ceil(new Date(date).getDate() / 7);
    },

    openMultiModal: function() {
        document.getElementById('modal-multi').classList.remove('hidden');
        if (this.autoReturnTimer) {
            clearTimeout(this.autoReturnTimer);
            this.autoReturnTimer = null;
        }
        document.getElementById('multi-items-body').innerHTML = '';
        const emptyState = document.getElementById('multi-empty-state');
        if (emptyState) emptyState.classList.remove('hidden');

        const noteEl = document.getElementById('multi-note');
        if (noteEl) noteEl.value = '';

        this.quickCategory = 'all';
        const searchBox = document.getElementById('quick-pick-search');
        if (searchBox) searchBox.value = '';

        const typeSelect = document.getElementById('multi-type');
        typeSelect.value = 'ซื้อ';
        typeSelect.className = "modal-input w-[100px] shrink-0 bg-white/95 border-0 rounded-xl shadow-sm focus:ring-2 focus:ring-indigo-400 outline-none font-bold text-rose-600";

        typeSelect.onchange = () => {
            if (typeSelect.value === 'ขาย') {
                typeSelect.className = "modal-input w-[100px] shrink-0 bg-white/95 border-0 rounded-xl shadow-sm focus:ring-2 focus:ring-indigo-400 outline-none font-bold text-emerald-600";
            } else {
                typeSelect.className = "modal-input w-[100px] shrink-0 bg-white/95 border-0 rounded-xl shadow-sm focus:ring-2 focus:ring-indigo-400 outline-none font-bold text-rose-600";
            }
            this.renderQuickPick();
        };

        this.renderQuickPickCats();
        this.renderQuickPick();
        this.updateInfoDashboard(null);
        this.calcMultiTotal();

        const dateInput = document.getElementById('multi-date');
        if (dateInput) {
            dateInput.valueAsDate = new Date();
        }
    },

    closeMultiModal: function() {
        document.getElementById('modal-multi').classList.add('hidden');
        this.resetAutoReturnTimer();
    },

    getCategoryTheme: function(category) {
        const c = (category || '').toLowerCase();
        if (c.includes('เหล็ก') || c.includes('สแตนเลส') || c.includes('สังกะสี')) {
            return { border: 'border-l-slate-500', iconBg: 'bg-slate-100 text-slate-600', icon: 'fa-cubes' };
        }
        if (c.includes('ทองแดง') || c.includes('ทองเหลือง')) {
            return { border: 'border-l-amber-500', iconBg: 'bg-amber-100 text-amber-700', icon: 'fa-coins' };
        }
        if (c.includes('อลูมิเนียม') || c.includes('กระป๋อง')) {
            return { border: 'border-l-sky-500', iconBg: 'bg-sky-100 text-sky-600', icon: 'fa-recycle' };
        }
        if (c.includes('พลาสติก') || c.includes('ขวดน้ำ')) {
            return { border: 'border-l-blue-500', iconBg: 'bg-blue-100 text-blue-600', icon: 'fa-bottle-water' };
        }
        if (c.includes('แก้ว') || c.includes('เบียร์')) {
            return { border: 'border-l-emerald-500', iconBg: 'bg-emerald-100 text-emerald-600', icon: 'fa-wine-bottle' };
        }
        if (c.includes('กระดาษ') || c.includes('ลัง')) {
            return { border: 'border-l-orange-400', iconBg: 'bg-orange-100 text-orange-600', icon: 'fa-box-open' };
        }
        if (c.includes('สายไฟ') || c.includes('ไฟฟ้า')) {
            return { border: 'border-l-rose-500', iconBg: 'bg-rose-100 text-rose-600', icon: 'fa-bolt' };
        }
        return { border: 'border-l-indigo-500', iconBg: 'bg-indigo-100 text-indigo-600', icon: 'fa-tag' };
    },

    setQuickCategory: function(cat) {
        this.quickCategory = cat;
        this.renderQuickPickCats();
        this.renderQuickPick();
    },

    renderQuickPickCats: function() {
        const container = document.getElementById('quick-pick-cats');
        if (!container) return;

        const topCats = ['all', ...this.categories];
        container.innerHTML = topCats.map(cat => {
            const isActive = (this.quickCategory || 'all') === cat;
            const label = cat === 'all' ? '⭐ ยอดนิยม' : cat;
            const safeCat = cat.replace(/'/g, "\\'").replace(/"/g, '"');
            return `
            <button type="button" onclick="app.setQuickCategory('${safeCat}')"
                class="px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-all ${
                    isActive
                        ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-200'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }">
                ${label}
            </button>`;
        }).join('');
    },

    getProductMeta: function(productName, currentType) {
        const history = this.data.filter(t => t && t.product === productName);
        if (history.length === 0) {
            return { category: 'อื่นๆ', unit: 'กก.', price: '' };
        }
        const latestAny = history[0];
        const latestByType = history.find(t => t.type === currentType && t.price > 0);
        return {
            category: latestAny.category || 'อื่นๆ',
            unit: latestAny.unit || 'กก.',
            price: latestByType ? latestByType.price : ''
        };
    },

    renderQuickPick: function() {
        const grid = document.getElementById('quick-pick-grid');
        if (!grid) return;

        const searchEl = document.getElementById('quick-pick-search');
        const labelEl = document.getElementById('quick-pick-label');
        const keyword = searchEl ? searchEl.value.trim().toLowerCase() : '';
        const currentType = document.getElementById('multi-type') ? document.getElementById('multi-type').value : 'ซื้อ';
        const activeCat = this.quickCategory || 'all';

        let list = [];
        if (keyword) {
            list = this.products.filter(p => {
                const meta = this.getProductMeta(p, currentType);
                return p.toLowerCase().includes(keyword) || meta.category.toLowerCase().includes(keyword);
            });
            if (labelEl) labelEl.textContent = `พบ ${list.length} รายการ`;
        } else if (activeCat !== 'all') {
            list = this.products.filter(p => this.getProductMeta(p, currentType).category === activeCat);
            if (labelEl) labelEl.textContent = `${activeCat} (${list.length})`;
        } else {
            list = this.products.slice(0, 25);
            if (labelEl) labelEl.textContent = `สินค้าประจำ (${list.length})`;
        }

        let html = list.map(prod => {
            const meta = this.getProductMeta(prod, currentType);
            const theme = this.getCategoryTheme(meta.category);
            const safeProd = prod.replace(/'/g, "\\'").replace(/"/g, '"');
            const priceText = meta.price !== '' ? `${Number(meta.price).toLocaleString()} ฿/${meta.unit}` : `-`;
            return `
            <button type="button" onclick="app.quickAddProduct('${safeProd}')"
                class="bg-white hover:bg-indigo-50/40 active:scale-[0.97] border border-slate-200/90 border-l-4 ${theme.border} rounded-2xl p-3 text-left shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all flex flex-col justify-between min-h-[82px] group">
                <div class="flex items-start justify-between gap-2">
                    <div class="font-bold text-slate-800 text-xs md:text-sm leading-snug line-clamp-2 group-hover:text-indigo-700">${prod}</div>
                    <div class="w-7 h-7 rounded-lg ${theme.iconBg} flex items-center justify-center shrink-0 text-xs">
                        <i class="fa-solid ${theme.icon}"></i>
                    </div>
                </div>
                <div class="flex justify-between items-center mt-2 gap-1 pt-1.5 border-t border-slate-100">
                    <span class="text-[10px] text-slate-400 font-medium truncate">${meta.category}</span>
                    <span class="text-[11px] font-bold ${currentType === 'ขาย' ? 'text-emerald-700 bg-emerald-50 border border-emerald-200/60' : 'text-indigo-700 bg-indigo-50 border border-indigo-200/60'} px-2 py-0.5 rounded-lg shrink-0">${priceText}</span>
                </div>
            </button>`;
        }).join('');

        if (keyword && !list.some(p => p.toLowerCase() === keyword)) {
            const rawKeyword = searchEl.value.trim();
            const safeNew = rawKeyword.replace(/'/g, "\\'").replace(/"/g, '"');
            html += `
            <button type="button" onclick="app.quickAddProduct('${safeNew}')"
                class="bg-indigo-50/80 hover:bg-indigo-100 active:scale-95 border-2 border-dashed border-indigo-300 rounded-2xl p-3 text-center transition-all flex flex-col items-center justify-center min-h-[82px] text-indigo-700">
                <i class="fa-solid fa-plus-circle text-xl mb-1"></i>
                <span class="text-xs font-bold line-clamp-1">เพิ่ม "${rawKeyword}"</span>
            </button>`;
        }

        grid.innerHTML = html || `<div class="col-span-full text-center text-slate-400 py-8 text-sm">ไม่พบสินค้า</div>`;
    },

    quickAddProduct: function(productName) {
        const row = this.addMultiRow(productName);
        this.updateInfoDashboard(productName);

        const scrollArea = document.getElementById('multi-scroll-area');
        if (scrollArea) scrollArea.scrollTop = scrollArea.scrollHeight;

        const qtyInput = row.querySelector('[name="qty"]');
        if (qtyInput) {
            qtyInput.focus();
            qtyInput.select();
        }
    },

    addMultiRow: function(productName = '') {
        const tbody = document.getElementById('multi-items-body');
        const emptyState = document.getElementById('multi-empty-state');
        if (emptyState) emptyState.classList.add('hidden');

        const currentType = document.getElementById('multi-type') ? document.getElementById('multi-type').value : 'ซื้อ';
        const meta = productName ? this.getProductMeta(productName, currentType) : { category: 'อื่นๆ', unit: 'กก.', price: '' };
        const rowIdx = tbody.children.length + 1;
        const div = document.createElement('div');

        div.className = "multi-row relative bg-white p-2.5 md:px-3 md:py-1.5 border border-slate-200 md:border-b md:border-x-0 md:border-t-0 rounded-xl md:rounded-none shadow-sm md:shadow-none hover:bg-indigo-50/30 transition-all";
        div.innerHTML = `
            <div class="flex justify-between items-center md:hidden mb-2 pb-1.5 border-b border-slate-100">
                <span class="text-xs font-bold text-slate-600 row-num">#${rowIdx}</span>
                <span class="text-[11px] text-slate-400">${meta.category}</span>
                <button type="button" onclick="app.removeMultiRow(this)" class="text-white bg-rose-500 w-6 h-6 flex items-center justify-center rounded-full shadow"><i class="fa-solid fa-times text-xs"></i></button>
            </div>
            <div class="grid grid-cols-3 md:flex md:flex-row md:items-center gap-2 md:gap-0">
                <div class="hidden md:block w-8 text-center text-slate-400 text-xs font-bold row-num">${rowIdx}</div>
                <div class="col-span-3 md:flex-1 md:px-2">
                    <input type="text" name="prod" value="${productName.replace(/"/g, '"')}" class="modal-input w-full border border-slate-200 rounded-lg font-bold text-slate-800 bg-slate-50/70 focus:bg-white outline-none focus:ring-2 focus:ring-indigo-500" placeholder="ชื่อสินค้า" onfocus="app.updateInfoDashboard(this.value)">
                    <input type="hidden" name="cat" value="${meta.category.replace(/"/g, '"')}">
                    <div class="hidden md:block text-[10px] text-slate-400 mt-0.5 pl-1">${meta.category}</div>
                </div>
                <div class="col-span-1 md:w-24 md:px-1">
                    <label class="md:hidden text-[10px] text-slate-400 font-bold ml-1">ราคา</label>
                    <input type="number" inputmode="decimal" name="price" value="${meta.price}" class="modal-input w-full border border-slate-300 rounded-lg text-right outline-none focus:ring-2 focus:ring-indigo-500" step="0.01" oninput="app.calcMultiTotal()" onclick="this.select()">
                </div>
                <div class="col-span-1 md:w-24 md:px-1">
                    <label class="md:hidden text-[10px] text-slate-400 font-bold ml-1">จำนวน</label>
                    <input type="number" inputmode="decimal" name="qty" class="modal-input w-full border-2 border-indigo-300 bg-indigo-50/40 rounded-lg text-right font-bold text-indigo-700 outline-none focus:ring-2 focus:ring-indigo-500" step="0.01" placeholder="0" oninput="app.calcMultiTotal()" onclick="this.select()">
                </div>
                <div class="col-span-1 md:w-16 md:px-1">
                    <label class="md:hidden text-[10px] text-slate-400 font-bold ml-1">หน่วย</label>
                    <input type="text" name="unit" value="${meta.unit.replace(/"/g, '"')}" class="modal-input w-full border border-slate-300 rounded-lg text-center outline-none focus:ring-2 focus:ring-indigo-500" placeholder="หน่วย" onclick="this.select()">
                </div>
                <div class="col-span-3 md:w-24 md:px-2 text-right bg-indigo-50 md:bg-transparent p-1.5 md:p-0 rounded-lg flex flex-row md:flex-col justify-between md:justify-center items-center">
                    <span class="md:hidden text-xs text-indigo-400 font-bold">รวม:</span>
                    <span class="font-bold text-indigo-600 md:text-slate-800 row-total text-base md:text-sm block">0</span>
                </div>
                <div class="hidden md:block w-8 text-center">
                    <button type="button" onclick="app.removeMultiRow(this)" class="text-slate-300 hover:text-rose-500 p-1.5 rounded-lg hover:bg-rose-50 transition"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>
        `;
        tbody.appendChild(div);
        this.calcMultiTotal();
        return div;
    },

    removeMultiRow: function(btn) {
        const row = btn.closest('.multi-row');
        if (row) row.remove();
        const rows = document.querySelectorAll('.multi-row');
        rows.forEach((r, idx) => {
            r.querySelectorAll('.row-num').forEach(el => {
                el.textContent = el.classList.contains('md:block') ? (idx + 1) : `#${idx + 1}`;
            });
        });
        const emptyState = document.getElementById('multi-empty-state');
        if (emptyState && rows.length === 0) emptyState.classList.remove('hidden');
        this.calcMultiTotal();
    },

    calcMultiTotal: function() {
        let grandTotal = 0;
        const rows = document.querySelectorAll('.multi-row');

        rows.forEach(row => {
            const p = parseFloat(row.querySelector('[name="price"]').value) || 0;
            const q = parseFloat(row.querySelector('[name="qty"]').value) || 0;
            const total = Math.round(p * q);
            row.querySelector('.row-total').textContent = total.toLocaleString();
            grandTotal += total;
        });

        const totalDisplay = document.getElementById('multi-grand-total');
        if (totalDisplay) totalDisplay.textContent = grandTotal.toLocaleString();

        const countDisplay = document.getElementById('multi-item-count');
        if (countDisplay) countDisplay.textContent = rows.length;
    },

    updateInfoDashboard: function(productName) {
        const nameEl = document.getElementById('info-name');
        const stockEl = document.getElementById('info-stock');
        const buyEl = document.getElementById('info-buy');
        const sellEl = document.getElementById('info-sell');

        if (!productName) {
            if (nameEl) nameEl.textContent = 'ยังไม่ได้เลือกสินค้า';
            if (stockEl) stockEl.textContent = '-';
            if (buyEl) buyEl.textContent = '-';
            if (sellEl) sellEl.textContent = '-';
            return;
        }

        if (nameEl) nameEl.textContent = productName;

        const history = this.data.filter(t => t && t.product === productName).sort((a, b) => {
            const timeA = a.date ? new Date(a.date).getTime() : 0;
            const timeB = b.date ? new Date(b.date).getTime() : 0;
            if (timeA !== timeB) return timeB - timeA;
            return Number(b.id) - Number(a.id);
        });
        const buy = history.find(t => t.type === 'ซื้อ' && t.price > 0);
        const sell = history.find(t => t.type === 'ขาย' && t.price > 0);
        const stock = history.reduce((acc, t) => t.type === 'ซื้อ' ? acc + (t.quantity || 0) : acc - (t.quantity || 0), 0);

        if (stockEl) { stockEl.textContent = (Math.round(stock * 100) / 100).toLocaleString(); }
        if (buyEl) { buyEl.textContent = buy ? (buy.price || 0).toLocaleString() : '-'; }
        if (sellEl) { sellEl.textContent = sell ? (sell.price || 0).toLocaleString() : '-'; }
    },

    saveMultiItems: async function(printRequested = false) {
        if (this.isSaving) return;

        const dateVal = document.getElementById('multi-date').value;
        const type = document.getElementById('multi-type').value;
        const noteVal = (document.getElementById('multi-note')?.value || '').trim();
        const itemsToInsert = [];
        const itemsForReceipt = [];
        const warnings = [];

        const now = new Date();
        const [y, m, d] = dateVal.split('-').map(Number);
        const selectedDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
        const isoDate = selectedDate.toISOString();

        let grandTotal = 0;

        document.querySelectorAll('.multi-row').forEach(row => {
            const cat = row.querySelector('[name="cat"]').value.trim();
            const prod = row.querySelector('[name="prod"]').value.trim();
            const price = parseFloat(row.querySelector('[name="price"]').value);
            const qty = parseFloat(row.querySelector('[name="qty"]').value);
            const unitInput = row.querySelector('[name="unit"]');
            const unit = unitInput && unitInput.value.trim() ? unitInput.value.trim() : 'ชิ้น';

            if (cat && prod && !isNaN(price) && !isNaN(qty)) {
                const meta = this.getProductMeta(prod, type);
                if (price > 0 && meta.price > 0 && (price > meta.price * 2.5 || price < meta.price * 0.35)) {
                    warnings.push(`<b>${prod}</b>: ราคา ${price} ฿ (ล่าสุด ${meta.price} ฿)`);
                }

                const total = Math.round(price * qty);
                grandTotal += total;
                itemsToInsert.push({
                    date: isoDate,
                    category: cat,
                    type: type,
                    product: prod,
                    price: price,
                    quantity: qty,
                    unit: unit,
                    total: total,
                    note: noteVal || null
                });
                itemsForReceipt.push({
                    category: cat,
                    product: prod,
                    price: price,
                    quantity: qty,
                    unit: unit,
                    total: total
                });
            }
        });

        if (itemsToInsert.length === 0) {
            return Swal.fire('ข้อมูลไม่ครบ', 'กรุณากรอกข้อมูลให้ครบอย่างน้อย 1 รายการ', 'warning');
        }

        if (warnings.length > 0) {
            const confirmWarn = await Swal.fire({
                title: 'ตรวจสอบราคาผิดปกติ',
                html: `<div class="text-sm text-left space-y-1">${warnings.join('<br>')}</div>`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'ยืนยันราคาถูกต้อง',
                cancelButtonText: 'กลับไปแก้ไข',
                confirmButtonColor: '#4f46e5'
            });
            if (!confirmWarn.isConfirmed) return;
        }

        this.isSaving = true;
        const loadingText = printRequested ? 'กำลังบันทึกและส่งเข้าคิวพริ้นต์...' : 'กำลังบันทึกข้อมูล...';
        Swal.fire({ title: loadingText, allowOutsideClick: false, didOpen: () => { Swal.showLoading() } });

        try {
            const { data: insertedRows, error: txError } = await db
                .from('transactions')
                .insert(itemsToInsert)
                .select();
            if (txError) throw txError;

            if (printRequested) {
                const yy = String(selectedDate.getFullYear()).slice(-2);
                const mm = String(selectedDate.getMonth() + 1).padStart(2, '0');
                const dd = String(selectedDate.getDate()).padStart(2, '0');
                const hh = String(selectedDate.getHours()).padStart(2, '0');
                const min = String(selectedDate.getMinutes()).padStart(2, '0');
                const receiptNumber = `REC${yy}${mm}${dd}${hh}${min}`;

                const { error: qError } = await db.from('print_queue').insert([{
                    receipt_number: receiptNumber,
                    date: isoDate,
                    type: type,
                    items: itemsForReceipt,
                    total: grandTotal,
                    status: 'Pending'
                }]);
                if (qError) throw qError;
            }

            if (insertedRows && insertedRows.length > 0) {
                insertedRows.forEach(r => {
                    const newRow = {
                        ...r,
                        id: Number(r.id),
                        date: new Date(r.date).getTime(),
                        price: Number(r.price),
                        quantity: Number(r.quantity),
                        total: Math.round(Number(r.total) || (Number(r.price) * Number(r.quantity))),
                        note: r.note || ''
                    };
                    if (!this.data.some(t => Number(t.id) === newRow.id)) {
                        this.data.unshift(newRow);
                    }
                });
                this.saveCache();
                this.processData();
            }

            Swal.fire({
                title: 'สำเร็จ!',
                text: printRequested ? 'ส่งเข้าคิวพริ้นต์เรียบร้อย' : 'บันทึกข้อมูลเรียบร้อย',
                icon: 'success',
                timer: 1000,
                showConfirmButton: false
            });
            this.closeMultiModal();

        } catch (err) {
            Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
        } finally {
            this.isSaving = false;
        }
    },

    sendToCloudPrint: async function(data) {
        Swal.fire({
            title: 'กำลังส่งเข้าคิวพริ้นต์...',
            allowOutsideClick: false,
            didOpen: () => { Swal.showLoading() }
        });

        try {
            const { error } = await db.from('print_queue').insert([{
                receipt_number: data.receiptNumber,
                date: new Date(data.date).toISOString(),
                type: data.type,
                items: data.items,
                total: Math.round(Number(data.total)),
                status: 'Pending'
            }]);

            if (error) throw error;

            Swal.fire({
                title: 'ส่งเข้าคิวสำเร็จ!',
                text: 'สลิปจะพิมพ์ออกที่ร้านอัตโนมัติ',
                icon: 'success',
                timer: 1500,
                showConfirmButton: false
            });
            const printModal = document.getElementById('native-print-modal');
            if (printModal) printModal.remove();
            this.resetAutoReturnTimer();
        } catch (err) {
            Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
        }
    },

    showPrintModal: function(data) {
        let modal = document.getElementById('native-print-modal');
        if (modal) modal.remove();

        const d = new Date(data.date);
        const dateStr = d.toLocaleDateString('th-TH') + ' ' + d.toLocaleTimeString('th-TH', {hour: '2-digit', minute: '2-digit'});

        const itemsHtml = data.items.map(item => {
            const itemTotal = Math.round(item.total !== undefined ? Number(item.total) : (item.price * item.quantity));
            return `
            <div class="flex justify-between text-xs py-1 border-b border-dashed border-slate-200">
                <div>
                    <div class="font-bold text-slate-700">${item.product}</div>
                    <div class="text-[11px] text-slate-400">${Number(item.quantity).toLocaleString()} ${item.unit} x ${Number(item.price).toLocaleString()}</div>
                </div>
                <div class="font-bold text-slate-700 self-end">${itemTotal.toLocaleString()} ฿</div>
            </div>
        `}).join('');

        modal = document.createElement('div');
        modal.id = 'native-print-modal';
        modal.className = 'fixed inset-0 bg-slate-900/80 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm transition-opacity';

        modal.innerHTML = `
            <div class="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-5 flex flex-col gap-3 max-h-[90vh]">
                <div class="bg-slate-50 p-4 rounded-2xl border border-slate-200 overflow-y-auto flex-1">
                    <div class="text-center border-b border-dashed border-slate-300 pb-2 mb-2">
                        <h4 class="font-bold text-base text-slate-800">ร้าน บ้านนาค้าของเก่า</h4>
                        <p class="text-xs text-slate-500">โทร : 082-447-8795</p>
                    </div>
                    <div class="text-[11px] text-slate-600 mb-2 space-y-0.5 border-b border-dashed border-slate-300 pb-2">
                        <div><b>เลขที่:</b> ${data.receiptNumber}</div>
                        <div><b>วันที่:</b> ${dateStr}</div>
                        <div><b>ประเภท:</b> <span class="${data.type === 'ขาย' ? 'text-emerald-600' : 'text-rose-600'} font-bold">${data.type}</span></div>
                        ${data.note ? `<div><b>ลูกค้า/หมายเหตุ:</b> ${data.note}</div>` : ''}
                    </div>
                    <div class="space-y-1 mb-3">
                        ${itemsHtml}
                    </div>
                    <div class="flex justify-between items-center pt-2 border-t-2 border-slate-800 font-bold text-base text-slate-800">
                        <span>ยอดรวมทั้งสิ้น</span>
                        <span class="text-indigo-600">${Math.round(Number(data.total)).toLocaleString()} ฿</span>
                    </div>
                </div>

                <button onclick="app.sendToCloudPrint(app.lastReceiptData)" class="w-full py-3.5 bg-indigo-600 text-white rounded-2xl font-bold text-base shadow-md hover:bg-indigo-700 transition flex justify-center items-center gap-3">
                    <i class="fa-solid fa-cloud-arrow-up text-xl"></i> พิมพ์สลิป (ออกเครื่องที่ร้าน)
                </button>

                <button id="btn-print-bt" onclick="app.printWebBluetoothCanvas(app.lastReceiptData)" class="w-full py-3.5 bg-blue-600 text-white rounded-2xl font-bold text-base shadow-md hover:bg-blue-700 transition flex justify-center items-center gap-3">
                    <i class="fa-brands fa-bluetooth text-xl"></i> พิมพ์ไร้สาย (Bluetooth มือถือ)
                </button>

                <button onclick="document.getElementById('native-print-modal').remove(); app.resetAutoReturnTimer();" class="w-full py-2.5 bg-slate-100 border border-slate-200 text-slate-500 rounded-2xl font-bold hover:bg-slate-200 transition">ปิดหน้าต่าง</button>
            </div>
        `;
        document.body.appendChild(modal);
        app.lastReceiptData = data;
        this.resetAutoReturnTimer();
    },

    printWebBluetoothCanvas: async function(data) {
        try {
            if (!navigator.bluetooth) {
                alert("เบราว์เซอร์นี้ไม่รองรับการพิมพ์ผ่าน Bluetooth\n\n- หากใช้ PC: ต้องเปิดใช้งาน Bluetooth ในเครื่องและตั้งค่าจับคู่อุปกรณ์\n- หากใช้ มือถือ: ต้องใช้เบราว์เซอร์ Chrome และเปิด GPS ตำแหน่งที่ตั้ง");
                return;
            }

            const device = await navigator.bluetooth.requestDevice({
                acceptAllDevices: true,
                optionalServices: [ '000018f0-0000-1000-8000-00805f9b34fb', '49535343-fe7d-4ae5-8fa9-9fafd205e455', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '0000180a-0000-1000-8000-00805f9b34fb', '0000ff00-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb' ]
            });

            const printModal = document.getElementById('native-print-modal');
            if (printModal) printModal.classList.add('hidden');

            Swal.fire({ title: 'กำลังเตรียมบิล...', text: 'ห้ามปิดหน้าจอ', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

            const server = await device.gatt.connect();
            const services = await server.getPrimaryServices();
            let printCharacteristic = null;

            for (let service of services) {
                const characteristics = await service.getCharacteristics();
                for (let char of characteristics) {
                    if (char.properties.writeWithoutResponse || char.properties.write) {
                        printCharacteristic = char;
                        break;
                    }
                }
                if (printCharacteristic) break;
            }

            if (!printCharacteristic) throw new Error('ไม่สามารถคุยกับเครื่องปริ้นท์ได้');

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const width = 384;
            canvas.width = width;
            let currentY = 30;
            canvas.height = 390 + (data.items.length * 60);

            ctx.fillStyle = 'white';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = 'black';
            ctx.textBaseline = 'top';

            ctx.font = 'bold 26px "Sarabun", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText("ร้าน บ้านนาค้าของเก่า", width / 2, currentY);
            currentY += 35;

            ctx.font = '22px "Sarabun", sans-serif';
            ctx.fillText("โทร : 082-447-8795", width / 2, currentY);
            currentY += 40;

            ctx.textAlign = 'left';
            ctx.fillText("---------------------------------------", 0, currentY);
            currentY += 25;

            ctx.fillText("เลขที่: " + data.receiptNumber, 10, currentY);
            currentY += 30;

            const d = new Date(data.date);
            ctx.fillText("วันที่: " + d.toLocaleDateString('th-TH') + ' ' + d.toLocaleTimeString('th-TH', {hour: '2-digit', minute: '2-digit'}), 10, currentY);
            currentY += 30;

            ctx.fillText("ประเภท: " + data.type, 10, currentY);
            currentY += 30;

            if (data.note) {
                ctx.fillText("ลูกค้า: " + data.note, 10, currentY);
                currentY += 30;
            }

            ctx.fillText("---------------------------------------", 0, currentY);
            currentY += 25;

            ctx.font = 'bold 22px "Sarabun", sans-serif';
            data.items.forEach(item => {
                const itemTotal = Math.round(item.total !== undefined ? Number(item.total) : (item.price * item.quantity));
                ctx.textAlign = 'left';
                ctx.fillText(item.product, 10, currentY);
                currentY += 30;

                ctx.font = '22px "Sarabun", sans-serif';
                ctx.fillText(`  ${Number(item.quantity).toLocaleString()} ${item.unit} x ${item.price.toLocaleString()}`, 10, currentY);

                ctx.textAlign = 'right';
                ctx.fillText(itemTotal.toLocaleString(), width - 10, currentY);
                currentY += 30;

                ctx.font = 'bold 22px "Sarabun", sans-serif';
            });

            ctx.textAlign = 'left';
            ctx.fillText("---------------------------------------", 0, currentY);
            currentY += 25;

            ctx.font = 'bold 26px "Sarabun", sans-serif';
            ctx.fillText("ยอดรวมทั้งสิ้น", 10, currentY);

            ctx.textAlign = 'right';
            ctx.fillText(Math.round(Number(data.total)).toLocaleString() + " ฿", width - 10, currentY);
            currentY += 40;

            ctx.textAlign = 'left';
            ctx.font = '22px "Sarabun", sans-serif';
            ctx.fillText("---------------------------------------", 0, currentY);
            currentY += 30;

            ctx.textAlign = 'center';
            ctx.fillText("ขอบคุณที่ใช้บริการ", width / 2, currentY);

            Swal.fire({ title: 'กำลังส่งไปพิมพ์...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });

            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const pixels = imgData.data;
            const widthBytes = Math.ceil(canvas.width / 8);
            const heightDots = canvas.height;
            let bytes = [0x1B, 0x40, 0x1D, 0x76, 0x30, 0x00, widthBytes % 256, Math.floor(widthBytes / 256), heightDots % 256, Math.floor(heightDots / 256)];

            for (let y = 0; y < heightDots; y++) {
                for (let xByte = 0; xByte < widthBytes; xByte++) {
                    let byte = 0;
                    for (let bit = 0; bit < 8; bit++) {
                        let x = xByte * 8 + bit;
                        if (x < canvas.width && pixels[(y * canvas.width + x) * 4] < 128) {
                            byte |= (1 << (7 - bit));
                        }
                    }
                    bytes.push(byte);
                }
            }

            bytes.push(0x0A, 0x0A, 0x0A);
            let payload = new Uint8Array(bytes);
            let chunkSize = 120;

            for (let i = 0; i < payload.length; i += chunkSize) {
                let chunk = payload.slice(i, i + chunkSize);
                if (printCharacteristic.properties.writeWithoutResponse) {
                    await printCharacteristic.writeValueWithoutResponse(chunk);
                } else {
                    await printCharacteristic.writeValue(chunk);
                }
                await new Promise(r => setTimeout(r, 10));
            }

            setTimeout(() => {
                if (device.gatt.connected) device.gatt.disconnect();
                Swal.fire('พิมพ์สำเร็จ!', '', 'success');
            }, 1000);
        } catch (err) {
            console.error(err);
            Swal.close();
            if (err.name === 'NotFoundError') {
                return;
            } else if (err.name === 'SecurityError') {
                alert('บลูทูธถูกบล็อก! กรุณาอนุญาตสิทธิ์ในเบราว์เซอร์\n(บนมือถือต้องเปิด GPS ด้วยครับ)');
            } else {
                alert('ข้อผิดพลาด:\n' + err.message);
            }

            const printModal = document.getElementById('native-print-modal');
            if (printModal) printModal.classList.remove('hidden');
        }
    },

    reprintReceipt: function(timestamp, type) {
        const itemsToPrint = this.data.filter(t => t && t.date === timestamp && t.type === type).sort((a, b) => Number(a.id) - Number(b.id));
        if (itemsToPrint.length === 0) return;

        let grandTotal = 0;
        const formattedItems = itemsToPrint.map(item => {
            const lineTotal = Math.round(item.price * item.quantity);
            grandTotal += lineTotal;
            return {
                category: item.category,
                product: item.product,
                price: item.price,
                quantity: item.quantity,
                unit: item.unit,
                total: lineTotal
            };
        });

        const d = new Date(timestamp);
        const receiptNum = "REC" + d.getFullYear().toString().slice(-2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
        const note = itemsToPrint.find(i => i.note)?.note || '';

        this.lastReceiptData = { date: timestamp, type: type, items: formattedItems, total: grandTotal, receiptNumber: receiptNum, note: note };
        this.showPrintModal(this.lastReceiptData);
    },

    openEditModal: function(id) {
        const item = this.data.find(t => t && Number(t.id) === Number(id));
        if (!item) return;

        document.getElementById('edit-id').value = item.id;
        const d = new Date(item.date);
        if (!isNaN(d.getTime())) {
            document.getElementById('edit-date').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        }
        document.getElementById('edit-type').value = item.type;
        document.getElementById('edit-category').value = item.category;
        document.getElementById('edit-product').value = item.product;
        document.getElementById('edit-price').value = item.price;
        document.getElementById('edit-qty').value = item.quantity;
        document.getElementById('edit-unit').value = item.unit;
        const noteEl = document.getElementById('edit-note');
        if (noteEl) noteEl.value = item.note || '';

        document.getElementById('modal-edit').classList.remove('hidden');
        this.resetAutoReturnTimer();
    },

    saveEditItem: async function() {
        const id = Number(document.getElementById('edit-id').value);
        const editDateStr = document.getElementById('edit-date').value;
        const price = parseFloat(document.getElementById('edit-price').value) || 0;
        const quantity = parseFloat(document.getElementById('edit-qty').value) || 0;
        const noteVal = (document.getElementById('edit-note')?.value || '').trim();

        const oldItem = this.data.find(t => t && Number(t.id) === id);
        const [y, m, d] = editDateStr.split('-').map(Number);
        let finalDate = new Date(y, m - 1, d);

        if (oldItem && oldItem.date) {
            const oldDateObj = new Date(oldItem.date);
            finalDate.setHours(
                oldDateObj.getHours(),
                oldDateObj.getMinutes(),
                oldDateObj.getSeconds(),
                oldDateObj.getMilliseconds()
            );
        }

        const payload = {
            date: finalDate.toISOString(),
            type: document.getElementById('edit-type').value,
            category: document.getElementById('edit-category').value,
            product: document.getElementById('edit-product').value,
            price: price,
            quantity: quantity,
            unit: document.getElementById('edit-unit').value,
            total: Math.round(price * quantity),
            note: noteVal || null
        };

        Swal.showLoading();

        try {
            const { data: updatedRows, error } = await db
                .from('transactions')
                .update(payload)
                .eq('id', id)
                .select();
            if (error) throw error;

            if (updatedRows && updatedRows.length > 0) {
                const r = updatedRows[0];
                const updatedRow = {
                    ...r,
                    id: Number(r.id),
                    date: new Date(r.date).getTime(),
                    price: Number(r.price),
                    quantity: Number(r.quantity),
                    total: Math.round(Number(r.total) || (Number(r.price) * Number(r.quantity))),
                    note: r.note || ''
                };
                const idx = this.data.findIndex(t => Number(t.id) === updatedRow.id);
                if (idx !== -1) this.data[idx] = updatedRow;
                this.saveCache();
                this.processData();
            }

            Swal.fire({ title: 'สำเร็จ', text: 'แก้ไขเรียบร้อย', icon: 'success', timer: 1000, showConfirmButton: false });
            document.getElementById('modal-edit').classList.add('hidden');
            this.resetAutoReturnTimer();
        } catch (err) {
            Swal.fire('Error', err.message, 'error');
        }
    },

    deleteItem: function(id) {
        Swal.fire({
            title: 'ยืนยันลบ?',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#f43f5e'
        }).then(async (r) => {
            if (r.isConfirmed) {
                try {
                    const { error } = await db.from('transactions').delete().eq('id', Number(id));
                    if (error) throw error;

                    this.data = this.data.filter(t => Number(t.id) !== Number(id));
                    this.saveCache();
                    this.processData();
                    this.resetAutoReturnTimer();

                    Swal.fire({ title: 'ลบแล้ว', icon: 'success', timer: 1000, showConfirmButton: false });
                } catch (err) {
                    Swal.fire('Error', err.message, 'error');
                }
            }
        });
    },

    renderStock: function() {
        const inv = {};
        const stockSearch = document.getElementById('stock-search-input') ? document.getElementById('stock-search-input').value.toLowerCase() : '';

        [...this.data].filter(t => t).sort((a, b) => {
            const timeA = a.date ? new Date(a.date).getTime() : 0;
            const timeB = b.date ? new Date(b.date).getTime() : 0;
            if (timeA !== timeB) return timeA - timeB;
            return Number(a.id) - Number(b.id);
        }).forEach(t => {
            const k = t.category + '-' + t.product;
            if (!inv[k]) {
                inv[k] = { n: t.product, c: t.category, q: 0, u: t.unit, lastBuy: '-', lastSell: '-' };
            }

            if (t.type === 'ซื้อ') {
                inv[k].q += (t.quantity || 0);
                if (t.price > 0) inv[k].lastBuy = t.price;
            } else {
                inv[k].q -= (t.quantity || 0);
                if (t.price > 0) inv[k].lastSell = t.price;
            }

            inv[k].q = Math.round(inv[k].q * 100) / 100;
            inv[k].u = t.unit;
        });

        const div = document.getElementById('stock-cards');
        if (!div) return;
        div.innerHTML = '';

        Object.values(inv).forEach(i => {
            const searchStrN = i.n ? i.n.toLowerCase() : '';
            const searchStrC = i.c ? i.c.toLowerCase() : '';
            if (stockSearch && !searchStrN.includes(stockSearch) && !searchStrC.includes(stockSearch)) { return; }
            const isLow = i.q <= 5;
            const safeCat = (i.c || '').replace(/'/g, "\\'").replace(/"/g, '"');
            const safeProd = (i.n || '').replace(/'/g, "\\'").replace(/"/g, '"');
            const safeUnit = (i.u || 'กก.').replace(/'/g, "\\'").replace(/"/g, '"');

            div.innerHTML += `
            <div class="bg-white p-4 md:p-5 rounded-2xl shadow-sm border border-slate-200 hover:shadow-md hover:-translate-y-1 transition-all duration-300 flex flex-col justify-between group h-full">
                <div>
                    <div class="flex justify-between items-start mb-2">
                        <span class="text-[10px] md:text-xs font-bold text-slate-400 uppercase tracking-wider group-hover:text-indigo-600 transition">${i.c || '-'}</span>
                        <div class="flex items-center gap-1.5">
                            ${isLow ? '<span class="px-2 py-0.5 bg-rose-100 text-rose-600 text-[9px] md:text-[10px] rounded-full font-bold">สินค้าใกล้หมด</span>' : ''}
                            <button type="button" onclick="app.openAdjustStockModal('${safeCat}', '${safeProd}', ${i.q}, '${safeUnit}')" class="text-slate-400 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 px-2 py-0.5 rounded-lg text-[10px] font-bold transition" title="ปรับยอดสต็อก">
                                <i class="fa-solid fa-sliders"></i> ปรับยอด
                            </button>
                        </div>
                    </div>
                    <h3 class="text-sm md:text-lg font-bold text-slate-700 mb-3 line-clamp-2" title="${i.n || '-'}">${i.n || '-'}</h3>
                </div>
                <div>
                    <div class="flex justify-between items-end mb-3 md:mb-4 pb-3 md:pb-4 border-b border-slate-100 border-dashed">
                        <span class="text-xs md:text-sm text-slate-500 mb-1">คงเหลือ:</span>
                        <div class="text-right">
                            <span class="text-2xl md:text-3xl font-bold ${i.q < 0 ? 'text-rose-500' : 'text-slate-800'}">${i.q.toLocaleString()}</span>
                            <span class="text-xs md:text-sm text-slate-400 ml-1">${i.u || ''}</span>
                        </div>
                    </div>
                    <div class="flex justify-between text-[10px] md:text-xs text-slate-500">
                        <div class="flex flex-col">
                            <span class="text-slate-400 mb-1">ซื้อล่าสุด</span>
                            <span class="font-bold text-slate-700 text-[11px] md:text-sm">${i.lastBuy !== '-' ? Number(i.lastBuy).toLocaleString() : '-'} ฿</span>
                        </div>
                        <div class="flex flex-col text-right">
                            <span class="text-slate-400 mb-1">ขายล่าสุด</span>
                            <span class="font-bold text-emerald-600 text-[11px] md:text-sm">${i.lastSell !== '-' ? Number(i.lastSell).toLocaleString() : '-'} ฿</span>
                        </div>
                    </div>
                </div>
            </div>`;
        });
    },

    setupListeners: function() {
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.addEventListener('input', () => this.applyFilters());
        }

        const rowsSelect = document.getElementById('rows-per-page');
        if (rowsSelect) {
            rowsSelect.addEventListener('change', (e) => {
                this.rowsPerPage = parseInt(e.target.value);
                this.currentPage = 1;
                this.renderTable();
            });
        }
    }
};

document.addEventListener('DOMContentLoaded', () => {
    app.init();
});