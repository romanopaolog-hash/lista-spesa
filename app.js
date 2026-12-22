let db, itemsRef;

// Da aumentare a ogni pubblicazione insieme a CACHE_NAME in sw.js: fa comparire l'avviso di nuova versione.
const APP_VERSION = '20';

// Campo richiesto dalle regole Firebase anche per i prodotti senza reparto.
const DEFAULT_CATEGORY = 'Altro';
const CHECK_DELAY = 220;
const LONG_PRESS_DELAY = 500;
const SETTLE_DELAY = 200;

let purchaseHistory = {};
let hiddenFrequent = {};

let currentQty = 1;
let latestItems = {};
let openItemId = null;
const checkingItems = new Set();
let pressedItemId;
let settleUntil = 0;

let wakeLockSentinel = null;
let wakeLockEnabled = false;
let deferredInstallPrompt = null;

// Elementi DOM
const itemInput = document.getElementById('item-input');
const noteInput = document.getElementById('note-input');
const itemQtySpan = document.getElementById('item-qty');
const increaseQtyBtn = document.getElementById('increase-qty');
const decreaseQtyBtn = document.getElementById('decrease-qty');
const addBtn = document.getElementById('add-btn');
const deleteAllBtn = document.getElementById('delete-all-btn');
const clearPendingBtn = document.getElementById('clear-pending-btn');
const clearBoughtBtn = document.getElementById('clear-bought-btn');
const pendingContainer = document.getElementById('pending-container');
const boughtSection = document.getElementById('bought-section');
const boughtList = document.getElementById('bought-list');
const favoritesSection = document.querySelector('.favorites-section');
const frequentEditBtn = document.getElementById('frequent-edit');
const syncStatusEl = document.getElementById('sync-status');
const composer = document.querySelector('.composer');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const themeColorMeta = document.getElementById('theme-color-meta');
const wakeLockBtn = document.getElementById('wake-lock-btn');

// Modale
const modal = document.getElementById('custom-modal');
const modalMessage = document.getElementById('modal-message');
const modalConfirm = document.getElementById('modal-confirm');
const modalCancel = document.getElementById('modal-cancel');

function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function createLucideIcon(name) {
    const i = document.createElement('i');
    i.setAttribute('data-lucide', name);
    return i;
}

function shoppingError() {
    showInfoModal("Modifica non salvata. Controlla la connessione e riprova.");
}

function showModal(message, onConfirm) {
    modalMessage.textContent = message;
    modalCancel.style.display = '';
    modalConfirm.textContent = 'Conferma';
    modalConfirm.classList.add('danger'); // Tutte le conferme riguardano eliminazioni o uscite.
    modal.style.display = 'flex';

    const cleanup = () => {
        modal.style.display = 'none';
        modalConfirm.onclick = null;
        modalCancel.onclick = null;
    };

    modalConfirm.onclick = () => {
        cleanup();
        onConfirm();
    };
    modalCancel.onclick = cleanup;
}

function showInfoModal(message) {
    modalMessage.textContent = message;
    modalCancel.style.display = 'none';
    modalConfirm.textContent = 'Capito';
    modalConfirm.classList.remove('danger');
    modal.style.display = 'flex';
    modalConfirm.focus(); // Chiude la tastiera del telefono, che coprirebbe il pulsante.

    modalConfirm.onclick = () => {
        modal.style.display = 'none';
        modalCancel.style.display = '';
        modalConfirm.textContent = 'Conferma';
        modalConfirm.onclick = null;
    };
}

// ---------- Tema Chiaro / Scuro ----------
function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    themeToggleBtn.setAttribute('aria-checked', String(theme === 'dark'));
    themeColorMeta.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg-color').trim());
}

applyTheme(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');

themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem('theme', next);
    applyTheme(next);
});

// ---------- Screen Wake Lock ----------
function updateWakeLockUI(active) {
    wakeLockBtn.setAttribute('aria-pressed', String(active));
}

async function requestWakeLock() {
    if (!('wakeLock' in navigator)) {
        showInfoModal('Il tuo browser non supporta la funzione "Schermo attivo".');
        return false;
    }
    try {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
            if (!wakeLockEnabled) updateWakeLockUI(false);
        });
        updateWakeLockUI(true);
        return true;
    } catch {
        updateWakeLockUI(false);
        return false;
    }
}

async function releaseWakeLock() {
    if (wakeLockSentinel) {
        try {
            await wakeLockSentinel.release();
        } catch {
            // Ignora
        }
        wakeLockSentinel = null;
    }
    updateWakeLockUI(false);
}

wakeLockBtn.addEventListener('click', async () => {
    if (wakeLockEnabled) {
        wakeLockEnabled = false;
        await releaseWakeLock();
    } else {
        wakeLockEnabled = await requestWakeLock();
    }
});

document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && wakeLockEnabled) {
        await requestWakeLock();
    }
});

// ---------- Quantità ----------
increaseQtyBtn.addEventListener('click', () => {
    currentQty++;
    itemQtySpan.textContent = currentQty;
});

decreaseQtyBtn.addEventListener('click', () => {
    if (currentQty > 1) {
        currentQty--;
        itemQtySpan.textContent = currentQty;
    }
});

function formatItemName(name) {
    if (!name) return '';
    const trimmed = name.trim();
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function resetInputs() {
    itemInput.value = '';
    noteInput.value = '';
    currentQty = 1;
    itemQtySpan.textContent = currentQty;
}

// ---------- Pannello di aggiunta ----------
function setComposerOpen(open) {
    composer.classList.toggle('open', open);
}

itemInput.addEventListener('focus', () => setComposerOpen(true));
document.getElementById('composer-scrim').addEventListener('click', () => setComposerOpen(false));
composer.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    document.activeElement.blur();
    setComposerOpen(false);
});
// Con la tastiera si può tornare alla lista, che il pannello aperto coprirebbe.
composer.addEventListener('focusout', event => {
    if (event.relatedTarget?.closest('#screen-app') && !composer.contains(event.relatedTarget)) setComposerOpen(false);
});

// ---------- Operazioni su Prodotti ----------

function addItem() {
    itemInput.focus(); // La tastiera resta aperta sul nome, pronta per il prodotto successivo.
    const name = formatItemName(itemInput.value);
    const note = noteInput.value.trim();
    if (!name) return;

    for (const key in latestItems) {
        const existing = latestItems[key];
        if (existing && !existing.bought && existing.name && existing.name.toLowerCase() === name.toLowerCase()) {
            showInfoModal(`“${name}” è già nella lista! Puoi modificarne la quantità dalle opzioni del prodotto.`);
            resetInputs();
            return;
        }
    }

    const payload = {
        name: name,
        quantity: currentQty,
        bought: false,
        category: DEFAULT_CATEGORY
    };
    if (note) {
        payload.note = note;
    }

    if (!itemsRef) return;
    itemsRef.push(payload).catch(shoppingError);

    resetInputs();
}

addBtn.addEventListener('click', addItem);

[itemInput, noteInput].forEach((input) => {
    input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') addItem();
    });
});

function toggleBought(id, currentStatus) {
    const item = latestItems[id];
    if (!itemsRef || !item) return;
    itemsRef.parent.update({
        ['items/' + id + '/bought']: !currentStatus,
        ['purchases/' + id]: currentStatus ? null : { name: item.name, category: item.category }
    }).catch(shoppingError);
}

// Dopo la spunta le righe salgono: il tocco vale solo se era iniziato su questa riga, a lista ferma.
function isMisplacedTap(id) {
    const pressed = pressedItemId;
    pressedItemId = undefined; // Tastiera e lettori di schermo possono cliccare senza pointerdown.
    return pressed !== undefined && pressed !== id;
}

// Mostra la spunta per un attimo prima di spostare la riga; ignora il doppio tocco.
function checkItem(id, currentStatus) {
    if (checkingItems.has(id)) return;
    const ref = itemsRef;
    const reduceMotion = prefersReducedMotion();
    checkingItems.add(id);
    if (openItemId === id) openItemId = null;
    if (reduceMotion) {
        toggleBought(id, currentStatus);
        settleUntil = performance.now() + SETTLE_DELAY;
    } else itemRow(id)?.classList.add('checking');
    setTimeout(() => {
        checkingItems.delete(id);
        itemRow(id)?.classList.remove('checking');
        if (reduceMotion || ref !== itemsRef || Boolean(latestItems[id]?.bought) !== currentStatus) return;
        toggleBought(id, currentStatus);
        settleUntil = performance.now() + SETTLE_DELAY;
    }, reduceMotion ? 500 : CHECK_DELAY);
}

function updateQty(id, delta) {
    if (delta < 0 && latestItems[id]?.quantity === 1) return deleteItem(id, false);
    itemsRef?.child(id).transaction(item => {
        if (!item) return;
        const quantity = item.quantity + delta;
        return quantity > 0 ? { ...item, quantity } : undefined;
    }).catch(shoppingError);
}

function deleteItem(id, countRemoved = true) {
    if (itemsRef && latestItems[id]) removeItems(itemsRef, [[id, latestItems[id]]], countRemoved);
}

function removeItems(ref, entries, countRemoved = true) {
    const changes = {};
    for (const [id, item] of entries) {
        changes['items/' + id] = null;
        if (countRemoved || item.bought) changes['purchases/' + id] = {name: item.name, category: item.category};
    }
    if (entries.length) ref.parent.update(changes).catch(shoppingError);
}

function clearItems(message, matches, countRemoved = true) {
    const ref = itemsRef;
    showModal(message, () => {
        if (!ref || ref !== itemsRef) return;
        removeItems(ref, Object.entries(latestItems).filter(([, item]) => matches(item)), countRemoved);
    });
}

clearPendingBtn.onclick = () => clearItems('Eliminare i prodotti da comprare?', item => !item.bought);
clearBoughtBtn.onclick = () => clearItems('Eliminare i prodotti già comprati?', item => item.bought);
deleteAllBtn.onclick = () => clearItems('Eliminare tutti i prodotti della lista?', () => true, false);

function renderFrequentProducts() {
    const products = new Map();
    // Una riga ancora presente nella lista ha la precedenza sul suo storico.
    const receipts = {...purchaseHistory};
    for (const [id, item] of Object.entries(latestItems)) {
        if (item.bought) receipts[id] = item;
        else delete receipts[id];
    }
    for (const item of Object.values(receipts)) {
        const key = productKey(item.name);
        const previous = products.get(key);
        if (previous) previous.count++;
        else products.set(key, {name: item.name, count: 1});
    }
    const ranked = [...products.values()].filter(product => !hiddenFrequent[frequentId(product.name)]).sort((a, b) =>
        b.count - a.count || a.name.localeCompare(b.name, 'it'));
    const bar = document.getElementById('frequent-products');
    bar.replaceChildren();
    favoritesSection.hidden = !ranked.length;
    if (!ranked.length) setFrequentEditing(false);
    for (const product of ranked) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fav-chip';
        button.textContent = product.name;
        button.setAttribute('aria-label', 'Aggiungi ' + product.name + ' alla lista');
        button.onclick = () => addFrequentProduct(product);
        const chip = document.createElement('div');
        chip.className = 'frequent-chip';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'frequent-remove';
        remove.setAttribute('aria-label', 'Rimuovi ' + product.name + ' dagli acquisti frequenti');
        remove.textContent = '×';
        remove.onclick = () => {
            const ref = itemsRef?.parent.child('hiddenFrequent').child(frequentId(product.name));
            if (ref) ref.set(true).catch(shoppingError);
        };
        chip.append(button, remove);
        bar.append(chip);
    }
}

function setFrequentEditing(editing) {
    favoritesSection.classList.toggle('editing', editing);
    frequentEditBtn.setAttribute('aria-pressed', String(editing));
    frequentEditBtn.textContent = editing ? 'Fine' : 'Modifica';
}

frequentEditBtn.onclick = () => setFrequentEditing(!favoritesSection.classList.contains('editing'));

function frequentId(name) {
    return Array.from(new TextEncoder().encode(productKey(name)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function productKey(name) {
    return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
}

function addFrequentProduct(product) {
    const targetName = productKey(product.name);
    let existingId = null;

    for (const id in latestItems) {
        const item = latestItems[id];
        if (item && !item.bought && item.name && productKey(item.name) === targetName) {
            existingId = id;
            break;
        }
    }

    if (existingId) {
        itemsRef?.child(existingId).transaction(item => item && !item.bought ? {
            ...item, quantity: item.quantity + 1
        } : undefined).catch(shoppingError);

    } else {
        const payload = {
            name: formatItemName(product.name),
            quantity: 1,
            bought: false,
            category: DEFAULT_CATEGORY
        };

        itemsRef?.push(payload).catch(shoppingError);

    }
}

// ---------- Rendering Lista Prodotti ----------
function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function itemRow(id) {
    return document.querySelector(`.shopping-item[data-item-id="${CSS.escape(id)}"]`);
}

function setOpenItem(id) {
    openItemId = id;
    renderItems(latestItems);
    if (!id) return;
    // Le azioni appena aperte non devono restare sotto il composer.
    const hidden = itemRow(id).getBoundingClientRect().bottom - composer.getBoundingClientRect().top;
    if (hidden > 0) window.scrollBy(0, hidden + 8);
}

function createItemElement(id, item) {
    const qty = Number(item.quantity) > 0 ? Number(item.quantity) : 1;
    const isBought = Boolean(item.bought);
    const noteText = item.note ? String(item.note).trim() : '';

    const li = document.createElement('li');
    li.className = 'shopping-item';
    li.classList.toggle('bought', isBought);
    li.classList.toggle('open', id === openItemId);
    li.classList.toggle('checking', checkingItems.has(id) && !prefersReducedMotion());
    li.dataset.itemId = id;

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'item-info';
    toggle.setAttribute('aria-pressed', String(isBought));
    toggle.addEventListener('click', () => {
        if (!isMisplacedTap(id)) checkItem(id, isBought);
    });

    const checkCircle = document.createElement('span');
    checkCircle.className = 'check-circle';
    checkCircle.setAttribute('aria-hidden', 'true');
    checkCircle.appendChild(createLucideIcon('check'));

    const textGroup = document.createElement('span');
    textGroup.className = 'item-text-group';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'item-name';
    nameSpan.textContent = item.name;
    textGroup.appendChild(nameSpan);

    if (noteText) {
        const noteSpan = document.createElement('span');
        noteSpan.className = 'item-note';
        noteSpan.textContent = noteText;
        textGroup.appendChild(noteSpan);
    }

    toggle.append(checkCircle, textGroup);

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'item-more';
    moreBtn.setAttribute('aria-expanded', String(id === openItemId));
    moreBtn.setAttribute('aria-label', `Quantità e opzioni di ${item.name}, quantità ${qty}`);
    if (qty > 1) {
        const badge = document.createElement('span');
        badge.className = 'qty-badge';
        badge.textContent = String(qty);
        moreBtn.append(badge);
    } else {
        moreBtn.textContent = '⋯';
    }
    moreBtn.addEventListener('click', () => setOpenItem(id === openItemId ? null : id));

    li.append(toggle, moreBtn);
    if (id !== openItemId) return li;

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'item-actions';

    const qtyPill = document.createElement('div');
    qtyPill.className = 'item-qty-pill';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'qty-btn';
    minusBtn.appendChild(createLucideIcon('minus'));
    minusBtn.setAttribute('aria-label', `Diminuisci quantità di ${item.name}`);
    minusBtn.addEventListener('click', () => updateQty(id, -1));

    const qtyVal = document.createElement('span');
    qtyVal.className = 'qty-value';
    qtyVal.textContent = String(qty);

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'qty-btn';
    plusBtn.appendChild(createLucideIcon('plus'));
    plusBtn.setAttribute('aria-label', `Aumenta quantità di ${item.name}`);
    plusBtn.addEventListener('click', () => updateQty(id, 1));

    qtyPill.appendChild(minusBtn);
    qtyPill.appendChild(qtyVal);
    qtyPill.appendChild(plusBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'delete-item-btn';
    const delLabel = document.createElement('span');
    delLabel.textContent = 'Elimina';
    delBtn.append(createLucideIcon('trash-2'), delLabel);
    delBtn.setAttribute('aria-label', `Elimina ${item.name}`);
    delBtn.addEventListener('click', () => deleteItem(id));

    actionsDiv.appendChild(qtyPill);
    actionsDiv.appendChild(delBtn);

    li.appendChild(actionsDiv);
    return li;
}

function renderItems(data) {
    const focused = document.activeElement;
    const focusedRow = focused?.closest('.shopping-item');
    const focusedIndex = focusedRow ? [...focusedRow.querySelectorAll('button')].indexOf(focused) : -1;
    const focusedPosition = focusedRow ? [...focusedRow.parentElement.children].indexOf(focusedRow) : -1;
    if (!data[openItemId]?.name) openItemId = null;
    pendingContainer.innerHTML = '';
    boughtList.innerHTML = '';

    let pCount = 0;
    let bCount = 0;

    for (const id in data) {
        const item = data[id];
        if (!item || !item.name) continue;

        if (item.bought) {
            boughtList.appendChild(createItemElement(id, item));
            bCount++;
        } else {
            pendingContainer.appendChild(createItemElement(id, item));
            pCount++;
        }
    }

    if (pCount === 0) {
        const empty = document.createElement('li');
        empty.className = 'empty-state';
        const title = document.createElement('strong');
        title.textContent = bCount ? 'Hai preso tutto' : 'La lista è vuota';
        empty.append(title, 'Scrivi qui sotto quello che manca.');
        pendingContainer.appendChild(empty);
    }

    clearPendingBtn.hidden = !pCount;
    boughtSection.hidden = !bCount;
    if (!bCount) boughtSection.open = false;
    const row = focusedRow && itemRow(focusedRow.dataset.itemId);
    if (row) {
        const buttons = row.querySelectorAll('button');
        const collapsed = boughtSection.contains(row) && !boughtSection.open;
        // Riga finita in Comprati chiuso: si prosegue da quella che ne ha preso il posto.
        const pending = pendingContainer.querySelectorAll('.item-info');
        (collapsed ? pending[Math.min(focusedPosition, pCount - 1)] || boughtSection.querySelector('summary') : buttons[focusedIndex] || buttons[1]).focus({preventScroll: true});
    }
    refreshIcons();
}

// ---------- Pressione lunga: apre le opzioni della riga ----------
let longPress = null;
let ignoreNextClick = false;

function openFromPress(id) {
    cancelLongPress();
    ignoreNextClick = true;
    if (id !== openItemId && latestItems[id]) setOpenItem(id);
}

function cancelLongPress() {
    clearTimeout(longPress?.timer);
    longPress = null;
}

document.addEventListener('pointerdown', event => {
    cancelLongPress();
    ignoreNextClick = false;
    const id = event.target.closest('.item-info')?.parentElement.dataset.itemId;
    pressedItemId = event.timeStamp < settleUntil ? null : id;
    if (!id || event.button !== 0 || !event.isPrimary) return;
    longPress = {x: event.clientX, y: event.clientY, timer: setTimeout(openFromPress, LONG_PRESS_DELAY, id)};
});
document.addEventListener('pointermove', event => {
    if (longPress && Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > 10) cancelLongPress();
});
document.addEventListener('pointerup', cancelLongPress);
document.addEventListener('pointercancel', cancelLongPress);
for (const list of [pendingContainer, boughtList]) {
    list.addEventListener('contextmenu', event => {
        const row = event.target.closest('.shopping-item');
        if (!row) return;
        event.preventDefault();
        // Se la pressione lunga ha già aperto una riga, sotto il dito può essercene un'altra.
        if (!ignoreNextClick) openFromPress(row.dataset.itemId);
    });
    // Il click che chiude la pressione lunga non deve segnare il prodotto; quelli da tastiera hanno detail 0.
    list.addEventListener('click', event => {
        if (ignoreNextClick && event.detail) event.stopPropagation();
        ignoreNextClick = false;
    }, true);
}

// Render iniziale immediato
renderItems(latestItems);

// Sincronizzazione Firebase Realtime Database
let offlineTimer;
function setSyncState(online) {
    clearTimeout(offlineTimer);
    if (online) syncStatusEl.textContent = '';
    // All'avvio Firebase risulta scollegato per un istante: l'avviso compare solo se la rete manca davvero.
    else offlineTimer = setTimeout(() => { syncStatusEl.textContent = 'Sei senza rete. La lista si aggiorna appena torna.'; }, 3000);
}

// ---------- Banner Installazione PWA (Android & iOS) ----------
const installBanner = document.getElementById('install-banner');
const installBannerDesc = document.getElementById('install-banner-desc');
const installActionBtn = document.getElementById('install-action-btn');
const installDismissBtn = document.getElementById('install-dismiss-btn');

function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function showInstallBannerIfNeeded() {
    if (isStandaloneMode() || localStorage.getItem('installBannerDismissed') === '1') {
        return;
    }
    if (deferredInstallPrompt) {
        installBannerDesc.textContent = 'Aggiungi alla schermata Home per usarla come app.';
        installActionBtn.style.display = 'inline-block';
        installBanner.style.display = 'flex';
    } else if (isIosDevice()) {
        installBannerDesc.textContent = 'Tocca Condividi (↑) → "Aggiungi alla schermata Home".';
        installActionBtn.style.display = 'none';
        installBanner.style.display = 'flex';
    }
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    showInstallBannerIfNeeded();
});

installActionBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (choice && choice.outcome === 'accepted') {
        installBanner.style.display = 'none';
    }
});

installDismissBtn.addEventListener('click', () => {
    installBanner.style.display = 'none';
    localStorage.setItem('installBannerDismissed', '1');
});

window.addEventListener('appinstalled', () => {
    installBanner.style.display = 'none';
    deferredInstallPrompt = null;
});

showInstallBannerIfNeeded();
refreshIcons();

// ---------- Avviso di nuova versione ----------
function showVersionNotice(message, canReload) {
    document.getElementById('version-message').textContent = message;
    document.getElementById('version-reload').hidden = !canReload;
    document.getElementById('version-content').hidden = false;
}

document.getElementById('version-reload').onclick = () => location.reload();
document.getElementById('version-close').onclick = () => { document.getElementById('version-content').hidden = true; };

// All'avvio con la rete i file sono già quelli nuovi: basta segnalarlo una volta.
const lastVersion = localStorage.getItem('appVersion');
if (lastVersion && lastVersion !== APP_VERSION) showVersionNotice('L’app è stata aggiornata alla nuova versione.', false);
localStorage.setItem('appVersion', APP_VERSION);

// ---------- Registrazione Service Worker ----------
if ('serviceWorker' in navigator) {
    // Il nuovo service worker ha già riempito la sua cache: se il numero supera il nostro, la pagina aperta è vecchia.
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
        const versions = (await caches.keys()).map(key => Number(key.match(/^lista-spesa-v(\d+)$/)?.[1]));
        if (versions.some(version => version > Number(APP_VERSION))) showVersionNotice('È disponibile una nuova versione dell’app.', true);
    });
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').then(registration => {
            // L'app installata può restare aperta per giorni: ricontrolla quando torna in primo piano.
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') registration.update().catch(() => {});
            });
        }).catch((err) => {
            console.warn('Service Worker non registrato:', err);
        });
    });
}
