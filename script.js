'use strict';

/* مدير الميزانية — منطق التطبيق كاملاً في المتصفح.
   البيانات تُحفظ محلياً في localStorage فقط؛ لا خادم ولا تتبّع. */

const STORAGE_KEY = 'cbm-budget-v1';

const CATEGORY_LABELS = {
    food: 'طعام',
    transport: 'نقل',
    shopping: 'تسوق',
    entertainment: 'ترفيه',
    health: 'صحة',
    education: 'تعليم',
    bills: 'فواتير',
    other: 'أخرى'
};

const CATEGORY_ICONS = {
    food: 'fa-utensils',
    transport: 'fa-car',
    shopping: 'fa-shopping-bag',
    entertainment: 'fa-film',
    health: 'fa-heart-pulse',
    education: 'fa-book',
    bills: 'fa-file-invoice-dollar',
    other: 'fa-box'
};

const CHART_COLORS = ['#2ecc71', '#3498db', '#e74c3c', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#95a5a6'];

/* ---------- أدوات نقية (قابلة للاختبار) ---------- */

function roundMoney(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function isValidDateString(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function monthKeyOf(dateString) {
    return String(dateString).slice(0, 7);
}

function categoryLabel(transaction) {
    if (transaction.type === 'income') return transaction.category || 'دخل';
    return CATEGORY_LABELS[transaction.category] || transaction.category || 'أخرى';
}

/* التحقق من عملية واحدة وتطبيعها؛ تُرجع null عند أي قيمة غير صالحة. */
function normalizeTransaction(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = raw.type === 'income' || raw.type === 'expense' ? raw.type : null;
    const amount = roundMoney(raw.amount);
    if (!type || !Number.isFinite(amount) || amount <= 0) return null;
    if (!isValidDateString(raw.date)) return null;
    const category = String(raw.category == null ? '' : raw.category).trim();
    if (!category) return null;
    return {
        id: String(raw.id || ('tx-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9))),
        type,
        amount,
        category,
        description: String(raw.description == null ? '' : raw.description).trim(),
        date: raw.date,
        createdAt: Number(raw.createdAt) || Date.now()
    };
}

function summarize(transactions) {
    let income = 0;
    let expense = 0;
    for (const tx of transactions) {
        if (tx.type === 'income') income += tx.amount;
        else expense += tx.amount;
    }
    income = roundMoney(income);
    expense = roundMoney(expense);
    return { income, expense, balance: roundMoney(income - expense) };
}

function monthExpense(transactions, monthKey) {
    return roundMoney(transactions
        .filter((tx) => tx.type === 'expense' && monthKeyOf(tx.date) === monthKey)
        .reduce((sum, tx) => sum + tx.amount, 0));
}

function filterTransactions(transactions, filters) {
    const { type = 'all', category = 'all', search = '', sort = 'newest' } = filters || {};
    const query = String(search).trim().toLowerCase();
    const result = transactions.filter((tx) => {
        if (type !== 'all' && tx.type !== type) return false;
        if (category !== 'all' && tx.category !== category) return false;
        if (query) {
            const haystack = [categoryLabel(tx), tx.category, tx.description, String(tx.amount), tx.date]
                .join(' ').toLowerCase();
            if (!haystack.includes(query)) return false;
        }
        return true;
    });
    const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt);
    switch (sort) {
        case 'oldest': result.sort(byDate); break;
        case 'highest': result.sort((a, b) => b.amount - a.amount || byDate(b, a)); break;
        case 'lowest': result.sort((a, b) => a.amount - b.amount || byDate(b, a)); break;
        default: result.sort((a, b) => byDate(b, a));
    }
    return result;
}

function periodTransactions(transactions, period, now) {
    if (period === 'all') return transactions.slice();
    const ref = now || new Date();
    const prefix = period === 'year'
        ? String(ref.getFullYear())
        : ref.getFullYear() + '-' + String(ref.getMonth() + 1).padStart(2, '0');
    return transactions.filter((tx) => tx.date.startsWith(prefix));
}

function expenseByCategory(transactions) {
    const totals = new Map();
    for (const tx of transactions) {
        if (tx.type !== 'expense') continue;
        const label = categoryLabel(tx);
        totals.set(label, roundMoney((totals.get(label) || 0) + tx.amount));
    }
    return [...totals.entries()]
        .map(([label, total]) => ({ label, total }))
        .sort((a, b) => b.total - a.total);
}

function monthlyTrend(transactions) {
    const months = new Map();
    for (const tx of transactions) {
        const key = monthKeyOf(tx.date);
        if (!months.has(key)) months.set(key, { month: key, income: 0, expense: 0 });
        months.get(key)[tx.type] = roundMoney(months.get(key)[tx.type] + tx.amount);
    }
    return [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
}

/* تحليل ملف الاستيراد: JSON بصيغة التصدير أو مصفوفة عمليات، أو CSV
   بأعمدة type,amount,category,date,description. */
function parseImport(text, filename) {
    const trimmed = String(text || '').trim();
    if (!trimmed) throw new Error('الملف فارغ');
    const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[') ||
        /\.json$/i.test(filename || '');
    if (looksJson) {
        const data = JSON.parse(trimmed);
        const rawList = Array.isArray(data) ? data : data.transactions;
        if (!Array.isArray(rawList)) throw new Error('لا توجد قائمة عمليات في الملف');
        return {
            transactions: rawList,
            budgets: (!Array.isArray(data) && data.budgets && typeof data.budgets === 'object') ? data.budgets : null,
            currency: (!Array.isArray(data) && typeof data.currency === 'string') ? data.currency : null
        };
    }
    const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
    const splitRow = (line) => line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
    let header = splitRow(lines[0]).map((h) => h.toLowerCase());
    let start = 1;
    if (!header.includes('type') || !header.includes('amount')) {
        header = ['type', 'amount', 'category', 'date', 'description'];
        start = 0;
    }
    const transactions = lines.slice(start).map((line) => {
        const cells = splitRow(line);
        const row = {};
        header.forEach((name, i) => { row[name] = cells[i] || ''; });
        return row;
    });
    return { transactions, budgets: null, currency: null };
}

function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------- حالة التطبيق ---------- */

function defaultState() {
    return { transactions: [], budgets: {}, currency: 'USD', theme: 'light' };
}

function loadState(storage) {
    try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return defaultState();
        const data = JSON.parse(raw);
        const state = defaultState();
        if (Array.isArray(data.transactions)) {
            state.transactions = data.transactions.map(normalizeTransaction).filter(Boolean);
        }
        if (data.budgets && typeof data.budgets === 'object') {
            for (const [month, budget] of Object.entries(data.budgets)) {
                const amount = roundMoney(budget && budget.amount);
                if (/^\d{4}-\d{2}$/.test(month) && Number.isFinite(amount) && amount > 0) {
                    state.budgets[month] = { amount, alert: Boolean(budget.alert) };
                }
            }
        }
        if (typeof data.currency === 'string' && data.currency) state.currency = data.currency;
        if (data.theme === 'dark' || data.theme === 'light') state.theme = data.theme;
        return state;
    } catch (error) {
        return defaultState();
    }
}

/* ---------- واجهة المتصفح ---------- */

function initApp() {
    const $ = (id) => document.getElementById(id);
    const state = loadState(window.localStorage);
    const charts = {};
    const alertedMonths = new Set();

    function save() {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (error) {
            /* التخزين ممتلئ أو محظور: يبقى التطبيق عاملاً في الذاكرة */
        }
    }

    function formatMoney(amount) {
        try {
            return new Intl.NumberFormat('ar', {
                style: 'currency', currency: state.currency, maximumFractionDigits: 2
            }).format(amount);
        } catch (error) {
            return amount.toLocaleString('ar') + ' ' + state.currency;
        }
    }

    function todayString() {
        const now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') +
            '-' + String(now.getDate()).padStart(2, '0');
    }

    function applyTheme() {
        document.documentElement.setAttribute('data-theme', state.theme);
        const icon = $('themeToggle').querySelector('i');
        if (icon) icon.className = state.theme === 'dark' ? 'fas fa-sun' : 'fas fa-moon';
    }

    function renderSummary() {
        const totals = summarize(state.transactions);
        $('totalIncome').textContent = formatMoney(totals.income);
        $('totalExpense').textContent = formatMoney(totals.expense);
        $('remainingBalance').textContent = formatMoney(totals.balance);

        const currentMonth = monthKeyOf(todayString());
        const budget = state.budgets[currentMonth];
        const spent = monthExpense(state.transactions, currentMonth);
        $('monthlyBudget').textContent = formatMoney(budget ? budget.amount : 0);
        const percent = budget && budget.amount > 0 ? Math.round((spent / budget.amount) * 100) : 0;
        const fill = $('budgetProgressFill');
        fill.style.width = Math.min(percent, 100) + '%';
        fill.style.background = percent >= 100
            ? 'var(--accent-color)'
            : percent >= 80 ? 'var(--warning-color)' : '';
        $('budgetProgressText').textContent = budget
            ? percent + '% (' + formatMoney(spent) + ' من ' + formatMoney(budget.amount) + ')'
            : 'لم تُعيَّن ميزانية لهذا الشهر';
    }

    function renderCategoryFilter() {
        const select = $('transactionCategoryFilter');
        const previous = select.value;
        const seen = new Map();
        for (const tx of state.transactions) {
            if (!seen.has(tx.category)) seen.set(tx.category, categoryLabel(tx));
        }
        select.innerHTML = '<option value="all">جميع التصنيفات</option>' +
            [...seen.entries()]
                .sort((a, b) => a[1].localeCompare(b[1], 'ar'))
                .map(([value, label]) => '<option value="' + escapeHtml(value) + '">' + escapeHtml(label) + '</option>')
                .join('');
        select.value = seen.has(previous) ? previous : 'all';
    }

    function renderTransactions() {
        const list = filterTransactions(state.transactions, {
            type: $('transactionTypeFilter').value,
            category: $('transactionCategoryFilter').value,
            search: $('transactionSearch').value,
            sort: $('transactionSort').value
        });
        const container = $('transactionsList');
        if (!list.length) {
            container.innerHTML = '<div class="empty-state"><i class="fas fa-receipt"></i>' +
                '<p>' + (state.transactions.length
                    ? 'لا عمليات مطابقة للفلاتر الحالية'
                    : 'لا عمليات بعد — أضف أول دخل أو مصروف') + '</p></div>';
            return;
        }
        container.innerHTML = list.map((tx) => {
            const isIncome = tx.type === 'income';
            const title = isIncome ? tx.category : (tx.description || categoryLabel(tx));
            const sub = categoryLabel(tx) + (!isIncome || !tx.description ? '' : ' — ' + tx.description);
            const icon = isIncome ? 'fa-arrow-trend-up' : (CATEGORY_ICONS[tx.category] || 'fa-box');
            return '<div class="transaction-item transaction-' + tx.type + '">' +
                '<div class="transaction-info">' +
                '<div class="transaction-icon"><i class="fas ' + icon + '"></i></div>' +
                '<div class="transaction-details"><h4>' + escapeHtml(title) + '</h4>' +
                '<div class="category">' + escapeHtml(sub) + '</div></div></div>' +
                '<span class="transaction-date">' + escapeHtml(tx.date) + '</span>' +
                '<span class="transaction-amount">' + (isIncome ? '+' : '−') + formatMoney(tx.amount) + '</span>' +
                '<div class="transaction-actions">' +
                '<button type="button" class="delete-btn" data-delete="' + escapeHtml(tx.id) +
                '" aria-label="حذف العملية" title="حذف"><i class="fas fa-trash"></i></button>' +
                '</div></div>';
        }).join('');
    }

    function drawChart(key, canvasId, config) {
        if (typeof window.Chart === 'undefined') return; /* CDN غير متاح: بقية التطبيق يعمل */
        if (charts[key]) charts[key].destroy();
        charts[key] = new window.Chart($(canvasId), config);
    }

    function renderCharts() {
        const scoped = periodTransactions(state.transactions, $('chartPeriod').value);
        const byCategory = expenseByCategory(scoped);
        drawChart('expense', 'expenseChart', {
            type: 'doughnut',
            data: {
                labels: byCategory.map((item) => item.label),
                datasets: [{
                    data: byCategory.map((item) => item.total),
                    backgroundColor: byCategory.map((_, i) => CHART_COLORS[i % CHART_COLORS.length])
                }]
            },
            options: { responsive: true, maintainAspectRatio: false }
        });

        const totals = summarize(scoped);
        drawChart('comparison', 'comparisonChart', {
            type: 'bar',
            data: {
                labels: ['الدخل', 'المصروفات'],
                datasets: [{
                    label: state.currency,
                    data: [totals.income, totals.expense],
                    backgroundColor: ['#2ecc71', '#e74c3c']
                }]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
        });

        const trend = monthlyTrend(scoped);
        drawChart('trend', 'trendChart', {
            type: 'line',
            data: {
                labels: trend.map((item) => item.month),
                datasets: [
                    { label: 'الدخل', data: trend.map((item) => item.income), borderColor: '#2ecc71', tension: 0.3 },
                    { label: 'المصروفات', data: trend.map((item) => item.expense), borderColor: '#e74c3c', tension: 0.3 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
        });
    }

    function renderAll() {
        renderSummary();
        renderCategoryFilter();
        renderTransactions();
        renderCharts();
    }

    function checkBudgetAlert(monthKey) {
        const budget = state.budgets[monthKey];
        if (!budget || !budget.alert || alertedMonths.has(monthKey)) return;
        const spent = monthExpense(state.transactions, monthKey);
        if (spent >= budget.amount * 0.8) {
            alertedMonths.add(monthKey);
            window.alert('تنبيه الميزانية: بلغت مصروفات ' + monthKey + ' ' +
                formatMoney(spent) + ' من أصل ' + formatMoney(budget.amount) +
                ' (' + Math.round((spent / budget.amount) * 100) + '%).');
        }
    }

    /* النوافذ المنبثقة */
    function openModal(id) {
        $(id).classList.add('show');
        const first = $(id).querySelector('input, select, textarea');
        if (first) first.focus();
    }
    function closeModal(modal) { modal.classList.remove('show'); }

    document.querySelectorAll('.modal').forEach((modal) => {
        modal.querySelectorAll('.close-btn, .cancel-btn').forEach((btn) =>
            btn.addEventListener('click', () => closeModal(modal)));
        modal.addEventListener('click', (event) => {
            if (event.target === modal) closeModal(modal);
        });
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            document.querySelectorAll('.modal.show').forEach(closeModal);
        }
    });

    $('addIncomeBtn').addEventListener('click', () => {
        $('incomeDate').value = todayString();
        openModal('incomeModal');
    });
    $('addExpenseBtn').addEventListener('click', () => {
        $('expenseDate').value = todayString();
        openModal('expenseModal');
    });
    $('setBudgetBtn').addEventListener('click', () => {
        const currentMonth = monthKeyOf(todayString());
        $('budgetMonth').value = currentMonth;
        const existing = state.budgets[currentMonth];
        $('budgetAmount').value = existing ? existing.amount : '';
        $('budgetAlert').checked = existing ? existing.alert : true;
        openModal('budgetModal');
    });
    $('viewReportsBtn').addEventListener('click', () => {
        document.querySelector('.charts-section').scrollIntoView({ behavior: 'smooth' });
    });

    function addTransaction(raw, form, modalId) {
        const tx = normalizeTransaction(raw);
        if (!tx) {
            window.alert('تحقق من المبلغ (أكبر من صفر) والتاريخ والتصنيف/المصدر.');
            return;
        }
        state.transactions.push(tx);
        save();
        form.reset();
        closeModal($(modalId));
        renderAll();
        if (tx.type === 'expense') checkBudgetAlert(monthKeyOf(tx.date));
    }

    $('incomeForm').addEventListener('submit', (event) => {
        event.preventDefault();
        addTransaction({
            type: 'income',
            amount: $('incomeAmount').value,
            category: $('incomeSource').value,
            date: $('incomeDate').value,
            description: $('incomeDescription').value
        }, event.target, 'incomeModal');
    });

    $('expenseForm').addEventListener('submit', (event) => {
        event.preventDefault();
        addTransaction({
            type: 'expense',
            amount: $('expenseAmount').value,
            category: $('expenseCategory').value,
            date: $('expenseDate').value,
            description: $('expenseDescription').value
        }, event.target, 'expenseModal');
    });

    $('budgetForm').addEventListener('submit', (event) => {
        event.preventDefault();
        const amount = roundMoney($('budgetAmount').value);
        const month = $('budgetMonth').value;
        if (!/^\d{4}-\d{2}$/.test(month) || !Number.isFinite(amount) || amount <= 0) {
            window.alert('تحقق من مبلغ الميزانية والشهر.');
            return;
        }
        state.budgets[month] = { amount, alert: $('budgetAlert').checked };
        alertedMonths.delete(month);
        save();
        closeModal($('budgetModal'));
        renderAll();
        checkBudgetAlert(month);
    });

    $('transactionsList').addEventListener('click', (event) => {
        const button = event.target.closest('[data-delete]');
        if (!button) return;
        if (!window.confirm('حذف هذه العملية نهائياً؟')) return;
        state.transactions = state.transactions.filter((tx) => tx.id !== button.dataset.delete);
        save();
        renderAll();
    });

    ['transactionTypeFilter', 'transactionCategoryFilter', 'transactionSort'].forEach((id) =>
        $(id).addEventListener('change', renderTransactions));
    $('transactionSearch').addEventListener('input', renderTransactions);
    $('chartPeriod').addEventListener('change', renderCharts);

    $('currencySelector').value = state.currency;
    if ($('currencySelector').value !== state.currency) {
        state.currency = $('currencySelector').value; /* عملة محفوظة غير موجودة في القائمة */
    }
    $('currencySelector').addEventListener('change', (event) => {
        state.currency = event.target.value;
        save();
        renderAll();
    });

    $('themeToggle').addEventListener('click', () => {
        state.theme = state.theme === 'dark' ? 'light' : 'dark';
        save();
        applyTheme();
    });

    $('exportData').addEventListener('click', () => {
        const payload = JSON.stringify({
            app: 'comprehensive-budget-management',
            exportedAt: new Date().toISOString(),
            currency: state.currency,
            budgets: state.budgets,
            transactions: state.transactions
        }, null, 2);
        const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'budget-export-' + todayString() + '.json';
        link.click();
        URL.revokeObjectURL(url);
    });

    $('importData').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', (event) => {
        const file = event.target.files[0];
        event.target.value = '';
        if (!file) return;
        file.text().then((text) => {
            let parsed;
            try {
                parsed = parseImport(text, file.name);
            } catch (error) {
                window.alert('تعذّرت قراءة الملف: ' + error.message);
                return;
            }
            const existingIds = new Set(state.transactions.map((tx) => tx.id));
            let added = 0;
            let skipped = 0;
            for (const raw of parsed.transactions) {
                const tx = normalizeTransaction(raw);
                if (!tx || existingIds.has(tx.id)) { skipped += 1; continue; }
                existingIds.add(tx.id);
                state.transactions.push(tx);
                added += 1;
            }
            if (parsed.budgets) {
                for (const [month, budget] of Object.entries(parsed.budgets)) {
                    const amount = roundMoney(budget && budget.amount);
                    if (/^\d{4}-\d{2}$/.test(month) && Number.isFinite(amount) && amount > 0) {
                        state.budgets[month] = { amount, alert: Boolean(budget.alert) };
                    }
                }
            }
            if (parsed.currency) {
                state.currency = parsed.currency;
                $('currencySelector').value = state.currency;
                if ($('currencySelector').value !== state.currency) {
                    state.currency = $('currencySelector').value;
                }
            }
            save();
            renderAll();
            window.alert('اكتمل الاستيراد: أُضيفت ' + added + ' عملية، وتُخطّيت ' + skipped +
                ' (مكررة أو غير صالحة).');
        }).catch(() => window.alert('تعذّرت قراءة الملف.'));
    });

    applyTheme();
    renderAll();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initApp);
    } else {
        initApp();
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        STORAGE_KEY, CATEGORY_LABELS, roundMoney, isValidDateString, monthKeyOf,
        categoryLabel, normalizeTransaction, summarize, monthExpense,
        filterTransactions, periodTransactions, expenseByCategory, monthlyTrend,
        parseImport, escapeHtml, defaultState, loadState
    };
}
