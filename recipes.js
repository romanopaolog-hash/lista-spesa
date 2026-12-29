// Ricette della famiglia: elenco, dettaglio e modifica nella scheda accanto alla lista.
const RECIPE_BRIDGE = 'https://lista-spesa-muse.vercel.app';
const recipeEl = id => document.getElementById(id);
let recipesRef = null;
let recipes = {};
let atHome = new Set(); // Ingredienti senza spunta nella ricetta aperta: non vanno in lista.
let shownRecipe = null;
const photos = new Map(); // Foto già scaricate: ogni foto ha un id suo, quindi non cambia mai.
let recipeDraft = null; // Nel modulo: {id} foto salvata, {data} foto nuova, null nessuna.
let recipeDraftVersion = 0;

// ---------- Navigazione: il tasto Indietro del telefono chiude la ricetta, non l'app ----------

function showView(state) {
    const view = state?.view === 'recipes' ? 'recipes' : 'list';
    const page = view === 'list' ? null : state.edit ? 'edit' : state.recipe ? 'detail' : 'index';
    recipeEl('view-list').hidden = view !== 'list';
    recipeEl('view-recipes').hidden = view !== 'recipes';
    for (const name of ['list', 'recipes']) {
        if (name === view) recipeEl('tab-' + name).setAttribute('aria-current', 'page');
        else recipeEl('tab-' + name).removeAttribute('aria-current');
    }
    for (const name of ['index', 'detail', 'edit']) recipeEl('recipe-' + name).hidden = name !== page;
    if (page === 'detail') {
        if (shownRecipe !== state.recipe) atHome = new Set();
        shownRecipe = state.recipe;
    }
    renderRecipes();
}

function goTo(state, replace = false) {
    history[replace ? 'replaceState' : 'pushState'](state, '');
    showView(state);
    window.scrollTo(0, 0);
}

// Scorrendo di lato si passa da Lista a Ricette e viceversa, ma non da dentro una ricetta.
// La sezione segue il dito e sfuma; al rilascio lascia il posto all'altra.
function initSwipe(area) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    let start = null, drag = null, leaving = false;
    const pose = (x, opacity) => ({transform: `translateX(${x}px)`, opacity});
    const release = () => {
        const last = drag;
        start = drag = null;
        if (last) last.page.style.transform = last.page.style.opacity = '';
        return last;
    };
    const settle = () => {
        const last = release();
        if (last && !calm.matches) last.page.animate([last.pose, pose(0, 1)], {duration: 180, easing: 'ease-out'});
    };
    area.addEventListener('touchstart', event => {
        settle();
        const {clientX: x, clientY: y} = event.touches[0];
        // Dal bordo dello schermo il telefono usa già questo gesto per tornare indietro.
        const free = !leaving && event.touches.length === 1 && x > 24 && x < innerWidth - 24 && !(visualViewport?.scale > 1.01);
        start = free && !event.target.closest('input, textarea, select, .frequent-products') ? {x, y, time: event.timeStamp} : null;
    }, {passive: true});
    area.addEventListener('touchmove', event => {
        if (!start) return;
        const {clientX, clientY} = event.touches[0];
        const dx = clientX - start.x, dy = clientY - start.y;
        if (!drag) {
            if (Math.hypot(dx, dy) < 10) return;
            const {view = 'list', recipe, edit} = history.state || {};
            const next = dx < 0 ? 'recipes' : 'list';
            const held = event.timeStamp - start.time > 400; // Pressione lunga: si sta selezionando il testo.
            if (held || Math.abs(dx) < Math.abs(dy) * 1.5 || view === next || recipe || edit) { start = null; return; }
            drag = {page: recipeEl('view-' + view), next, side: Math.sign(dx), from: history.state};
        }
        drag.x = drag.side * Math.max(0, dx * drag.side);
        drag.pose = pose(drag.x, 1 - Math.abs(drag.x) / innerWidth);
        if (!calm.matches) Object.assign(drag.page.style, drag.pose);
    }, {passive: true});
    area.addEventListener('touchcancel', settle, {passive: true});
    area.addEventListener('touchend', () => {
        if (!drag || Math.abs(drag.x) < 60) return settle();
        const {page, next, side, from, x, pose: last} = release();
        if (calm.matches) return goTo({view: next}, true);
        leaving = true;
        const exit = page.animate([last, pose(x + side * 40, 0)], {duration: 90, easing: 'ease-in', fill: 'forwards'});
        exit.onfinish = () => {
            leaving = false;
            if (history.state === from) {
                goTo({view: next}, true);
                recipeEl('view-' + next).animate([pose(-side * 40, 0), pose(0, 1)], {duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)'});
            }
            exit.cancel();
        };
    }, {passive: true});
}

function resetRecipes() {
    recipesRef = null;
    recipes = {};
    photos.clear();
    setDraftPhoto(null);
    recipeEl('recipe-form').reset();
    recipeEl('recipe-start').reset();
    recipeEl('recipe-status').textContent = '';
    if (history.state) history.replaceState(null, '');
    showView(null);
}

function openRecipes(ref) {
    recipesRef = ref;
    return watch(ref, snap => {
        recipes = snap.val() || {};
        renderRecipes();
    }, () => { recipeEl('recipe-status').textContent = 'Le ricette non sono disponibili in questo momento.'; });
}

// ---------- Foto ----------

async function loadPhoto(id) {
    if (!photos.has(id)) {
        const loading = recipesRef.parent.child('recipePhotos').child(id).once('value').then(snap => snap.val());
        photos.set(id, loading);
        loading.catch(() => photos.delete(id));
    }
    return photos.get(id);
}

// L'elenco scarica solo le foto che si vedono.
const photoObserver = new IntersectionObserver(entries => {
    for (const {isIntersecting, target} of entries) if (isIntersecting) { photoObserver.unobserve(target); fillPhoto(target); }
}, {rootMargin: '300px'});

async function fillPhoto(box) {
    const id = box.dataset.photo;
    const data = await loadPhoto(id).catch(() => null);
    if (data && box.dataset.photo === id) showPhoto(box, data);
}

function showPhoto(box, data) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = data;
    box.replaceChildren(image);
}

function setPhoto(box, id) {
    if (id && box.dataset.photo === id) return;
    photoObserver.unobserve(box);
    box.dataset.photo = id || '';
    box.replaceChildren(createLucideIcon('cooking-pot'));
    if (id) photoObserver.observe(box);
}

// Al massimo 900 px e circa 110 KB: nitida sul telefono, leggera da scaricare.
async function shrinkPhoto(file) {
    const image = await loadProfilePhoto(file);
    const scale = Math.min(1, 900 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let data;
    for (const quality of [.8, .65, .5, .35]) {
        data = canvas.toDataURL('image/jpeg', quality);
        if (data.length <= 150000) break;
    }
    return data;
}

function setDraftPhoto(photo) {
    recipeDraftVersion++;
    recipeDraft = photo;
    const box = recipeEl('edit-photo');
    setPhoto(box, photo?.id);
    if (photo?.data) showPhoto(box, photo.data);
    recipeEl('edit-photo-label').textContent = photo ? 'Cambia foto' : 'Aggiungi foto';
    recipeEl('edit-photo-remove').hidden = !photo;
    recipeEl('edit-photo-error').textContent = '';
    refreshIcons();
}

async function chooseDraftPhoto(file) {
    const version = ++recipeDraftVersion;
    try {
        const data = await shrinkPhoto(file);
        if (version === recipeDraftVersion) setDraftPhoto({data});
    } catch {
        if (version === recipeDraftVersion) recipeEl('edit-photo-error').textContent = 'Foto non leggibile. Scegli una foto JPEG, PNG o WebP.';
    }
}

// ---------- Elenco e dettaglio ----------

function safeLink(url) {
    try { return /^https?:$/.test(new URL(url).protocol) ? new URL(url) : null; } catch { return null; }
}

function recipeSource(recipe) {
    const host = safeLink(recipe.url)?.hostname.replace(/^(www|m|vm|vt|ricette|blog)\./, '');
    return {'instagram.com': 'Instagram', 'tiktok.com': 'TikTok', 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'facebook.com': 'Facebook'}[host] || host || '';
}

const recipeLines = text => (text || '').split('\n').map(line => line.trim()).filter(Boolean);

function renderRecipes() {
    const state = history.state;
    if (state?.view !== 'recipes') return;
    if (state.recipe && !state.edit) return renderRecipe(state.recipe);
    if (state.edit) return;
    const rows = Object.entries(recipes).reverse().map(([id, recipe]) => {
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'recipe-row';
        const title = document.createElement('span');
        title.className = 'item-name';
        title.textContent = recipe.title;
        const source = document.createElement('span');
        source.className = 'item-note';
        source.textContent = recipeSource(recipe);
        const photo = document.createElement('span');
        photo.className = 'recipe-photo';
        setPhoto(photo, recipe.photo);
        const text = document.createElement('span');
        text.className = 'recipe-card-text';
        text.append(title, source);
        button.append(photo, text);
        button.onclick = () => goTo({view: 'recipes', recipe: id});
        li.append(button);
        return li;
    });
    recipeEl('recipe-list').replaceChildren(...(rows.length ? rows : [emptyRow('Ancora nessuna ricetta. Incolla il link di quella che vuoi provare.')]));
    refreshIcons();
}

function renderRecipe(id) {
    const recipe = recipes[id];
    recipeEl('recipe-missing').hidden = !!recipe;
    recipeEl('recipe-content').hidden = !recipe;
    if (!recipe) return; // Ancora in arrivo, o eliminata da un familiare
    setPhoto(recipeEl('recipe-photo'), recipe.photo);
    recipeEl('recipe-title').textContent = recipe.title;
    recipeEl('recipe-servings').textContent = recipe.servings || '';
    const link = recipeEl('recipe-link'), url = safeLink(recipe.url);
    link.hidden = !url;
    if (url) { link.href = url.href; link.textContent = 'Apri su ' + recipeSource(recipe); }
    else link.removeAttribute('href');

    const lines = recipeLines(recipe.ingredients);
    const focused = [...recipeEl('recipe-ingredients').querySelectorAll('button')].indexOf(document.activeElement);
    recipeEl('recipe-ingredients-section').hidden = !lines.length;
    recipeEl('recipe-ingredients').replaceChildren(...lines.map(line => {
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'item-info';
        button.setAttribute('role', 'checkbox');
        button.setAttribute('aria-checked', String(!atHome.has(line)));
        const circle = document.createElement('span');
        circle.className = 'check-circle';
        circle.setAttribute('aria-hidden', 'true');
        circle.append(createLucideIcon('check'));
        const name = document.createElement('span');
        name.className = 'item-name';
        name.textContent = line;
        button.append(circle, name);
        button.onclick = () => {
            if (!atHome.delete(line)) atHome.add(line);
            button.setAttribute('aria-checked', String(!atHome.has(line)));
            countIngredients(lines);
        };
        li.append(button);
        return li;
    }));
    if (focused >= 0) recipeEl('recipe-ingredients').querySelectorAll('button')[focused]?.focus({preventScroll: true});
    countIngredients(lines);

    const steps = recipeLines(recipe.steps);
    recipeEl('recipe-steps-section').hidden = !steps.length;
    recipeEl('recipe-steps').replaceChildren(...steps.map(step => {
        const p = document.createElement('p');
        p.textContent = step;
        return p;
    }));
    refreshIcons();
}

function countIngredients(lines) {
    const count = lines.filter(line => !atHome.has(line)).length;
    recipeEl('recipe-add').textContent = count ? `Aggiungi ${count} alla lista` : 'Scegli cosa comprare';
    recipeEl('recipe-add').disabled = !count;
}

// ---------- Dagli ingredienti alla lista ----------

const UNIT = '(?:kg|hg|g|gr|grammi|mg|l|lt|litr[oi]|ml|cl|dl|ett[oi]|chil[oi]|cucchiain[oi]|cucchiai|cucchiaio|tazz[ae]|tazzin[ae]|bicchier[ei]|bicchierin[oi]|spicchi|spicchio|fett[ae]|fettin[ae]|pizzic[oh]i?|bustin[ae]|confezion[ei]|scatol[ae]|scatolett[ae]|barattol[oi]|vasett[oi]|lattin[ae]|panett[oi]|mazzett[oi]|ciuff[oi]|rametti|rametto|fogli[ae]|cost[ae]|manciat[ae]|manciate|noci|noce|pezz[oi]|pz|rotol[oi]|fil[oi])\\.?';
const NUMBER = '(?:\\d+(?:[.,/]\\d+)?(?:\\s*[-–]\\s*\\d+(?:[.,/]\\d+)?)?\\s*[½¼¾]?|[½¼¾])';
const AMOUNT = `(?:(?:circa\\s+)?(?:${NUMBER}\\s*${UNIT}|(?:un|uno|una|mezzo|mezza|qualche)\\s+${UNIT})(?![\\p{L}])|q\\.?\\s?b\\.?)`;
const OF = "(?:(?:di|del|dello|della|dei|degli|delle)\\s+|d['’]\\s*|dell['’]\\s*)?";

// "400 g di pomodorini" → Pomodorini, nota "400 g": così i doppioni e i Frequenti riconoscono il prodotto.
function ingredientToItem(line) {
    const text = line.replace(/^[-–•*·]\s*/, '').replace(/\s+/g, ' ').trim();
    let name = text, note = '', quantity = 1, match;
    if ((match = new RegExp(`^(${AMOUNT})\\s*${OF}(.+)$`, 'iu').exec(text))) [, note, name] = match;
    else if ((match = new RegExp(`^(.+?)[\\s,:]+(${AMOUNT})$`, 'iu').exec(text))) [, name, note] = match;
    else if ((match = /^(\d{1,2})\s+(\p{L}.*)$/u.exec(text)) || (match = /^(\p{L}.*?)[\s:]+(\d{1,2})$/u.exec(text))) {
        const first = /^\d/.test(match[1]);
        quantity = Number(match[first ? 1 : 2]) || 1;
        name = match[first ? 2 : 1];
    }
    else if ((match = /^(\d+[.,/]\d+|\d*\s?[½¼¾])\s+(\p{L}.*)$/u.exec(text))) [, note, name] = match;
    const extra = /^(.*?\S)\s*\(([^()]+)\)$/.exec(name);
    if (extra) { name = extra[1]; note = [note, extra[2]].filter(Boolean).join(', '); }
    if (/^q\.?\s?b\.?$/i.test(note)) note = '';
    return {name: formatItemName(name).slice(0, 160), quantity, ...(note && {note: note.slice(0, 500)})};
}

function addIngredients() {
    const recipe = recipes[history.state?.recipe];
    if (!recipe || !itemsRef) return;
    const present = new Set(Object.values(latestItems).filter(item => !item.bought).map(item => productKey(item.name)));
    const update = {}, skipped = [];
    for (const line of recipeLines(recipe.ingredients)) {
        if (atHome.has(line)) continue;
        const item = ingredientToItem(line);
        if (present.has(productKey(item.name))) { skipped.push(item.name); continue; }
        present.add(productKey(item.name));
        update[itemsRef.push().key] = {...item, bought: false, category: DEFAULT_CATEGORY};
    }
    const count = Object.keys(update).length;
    if (count) itemsRef.update(update).catch(shoppingError);
    showInfoModal([
        count === 1 ? 'Aggiunto 1 prodotto alla lista.' : count ? `Aggiunti ${count} prodotti alla lista.` : 'Non c’era niente da aggiungere.',
        skipped.length && 'Già in lista: ' + skipped.join(', ') + '.'
    ].filter(Boolean).join(' '));
}

// ---------- Nuova ricetta e modifica ----------

const RECIPE_FIELDS = ['title', 'servings', 'ingredients', 'steps', 'url'];

function editRecipe(id, values, hint = '') {
    for (const field of RECIPE_FIELDS) recipeEl('edit-' + field).value = values[field] || '';
    setDraftPhoto(values.photo ? {id: values.photo} : null);
    recipeEl('recipe-hint').textContent = hint;
    recipeEl('recipe-error').textContent = '';
    recipeEl('edit-heading').textContent = id ? 'Modifica ricetta' : 'Nuova ricetta';
    goTo({view: 'recipes', recipe: id, edit: true});
}

async function startRecipe() {
    const text = recipeEl('recipe-input').value.trim();
    const found = /https?:\/\/[^\s<>"]+/i.exec(text)?.[0];
    if (!found) return editRecipe(null, {title: formatItemName(text).slice(0, 160)});
    const url = safeLink(found);
    if (!url) return editRecipe(null, {}, 'Il link non è valido. Puoi scrivere la ricetta a mano.');
    const values = {url: url.href.slice(0, 1000)};
    if (['Instagram', 'TikTok', 'YouTube', 'Facebook'].includes(recipeSource(values))) {
        return editRecipe(null, values, `${recipeSource(values)} non lascia leggere la ricetta all’app: incolla qui sotto il testo del post e aggiungi uno screenshot come foto. Se hai collegato Muse, puoi mandarle il video e dirle “salva questa ricetta nell’app”.`);
    }
    const ref = recipesRef;
    recipeEl('recipe-status').textContent = 'Leggo la ricetta…';
    let recipe;
    try {
        const response = await fetch(RECIPE_BRIDGE + '/import', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(30000),
            body: JSON.stringify({url: url.href, idToken: await auth.currentUser.getIdToken()})
        });
        if (response.ok) recipe = await response.json();
    } catch { /* Senza risposta si compila a mano: il link resta. */ }
    // La foto arriva intera dal sito: qui si riduce prima di salvarla.
    const {photo, ...fields} = recipe || {};
    const data = photo && await fetch(photo).then(response => response.blob()).then(shrinkPhoto).catch(() => null);
    recipeEl('recipe-status').textContent = '';
    // Nel frattempo si può aver cambiato scheda o account.
    if (ref !== recipesRef || history.state?.view !== 'recipes' || history.state.recipe || history.state.edit) return;
    if (fields.ingredients || fields.steps) editRecipe(null, fields, 'Controlla che sia tutto giusto, poi salva.');
    else editRecipe(null, {...values, title: fields.title}, 'Non sono riuscito a leggere la ricetta da questo link. Copia ingredienti e preparazione dalla pagina.');
    if (data) setDraftPhoto({data});
}

function saveRecipe() {
    const values = Object.fromEntries(RECIPE_FIELDS.map(field => [field, recipeEl('edit-' + field).value.trim()]).filter(([, value]) => value));
    const error = recipeEl('recipe-error');
    error.textContent = !values.title ? 'Scrivi il nome della ricetta.' : values.url && !safeLink(values.url) ? 'Il link deve iniziare con https://' : '';
    if (error.textContent) return recipeEl(values.title ? 'edit-url' : 'edit-title').focus();
    if (values.url) values.url = safeLink(values.url).href;
    if (!recipesRef) return;
    const id = history.state?.recipe;
    const target = id ? recipesRef.child(id) : recipesRef.push();
    const oldPhoto = recipes[id]?.photo, update = {};
    if (recipeDraft?.data) {
        values.photo = recipesRef.push().key;
        photos.set(values.photo, Promise.resolve(recipeDraft.data));
        update['recipePhotos/' + values.photo] = recipeDraft.data;
    } else if (recipeDraft) values.photo = recipeDraft.id;
    if (oldPhoto && oldPhoto !== values.photo) update['recipePhotos/' + oldPhoto] = null;
    update['recipes/' + target.key] = values;
    recipesRef.parent.update(update).catch(shoppingError);
    recipeEl('recipe-start').reset();
    // Dopo il salvataggio "Indietro" porta all'elenco, non di nuovo al modulo.
    if (id) history.back();
    else goTo({view: 'recipes', recipe: target.key}, true);
}

function initRecipes() {
    if (history.state) history.replaceState(null, ''); // Dopo un ricaricamento si riparte dalla lista.
    window.addEventListener('popstate', event => showView(event.state));
    recipeEl('tab-list').onclick = () => goTo({view: 'list'}, true);
    recipeEl('tab-recipes').onclick = () => goTo({view: 'recipes'}, true);
    initSwipe(document.querySelector('#screen-app main'));
    for (const button of document.querySelectorAll('.recipe-back')) button.onclick = () => history.back();
    recipeEl('recipe-start').onsubmit = async event => {
        event.preventDefault();
        const submit = event.target.querySelector('button');
        submit.disabled = true;
        try { await startRecipe(); } finally { submit.disabled = false; }
    };
    recipeEl('recipe-form').onsubmit = event => { event.preventDefault(); saveRecipe(); };
    recipeEl('recipe-add').onclick = addIngredients;
    recipeEl('edit-photo-file').onchange = event => {
        const file = event.target.files[0];
        event.target.value = '';
        if (file) chooseDraftPhoto(file);
    };
    recipeEl('edit-photo-remove').onclick = () => setDraftPhoto(null);
    recipeEl('recipe-edit-btn').onclick = () => {
        const id = history.state?.recipe;
        if (recipes[id]) editRecipe(id, recipes[id]);
    };
    recipeEl('recipe-delete').onclick = () => {
        const id = history.state?.recipe, ref = recipesRef;
        if (!recipes[id]) return;
        showModal(`Eliminare la ricetta “${recipes[id].title}”?`, () => {
            if (ref !== recipesRef) return;
            ref.parent.update({['recipes/' + id]: null, ...(recipes[id]?.photo && {['recipePhotos/' + recipes[id].photo]: null})}).catch(shoppingError);
            if (history.state?.recipe === id) history.back();
        });
    };
}
