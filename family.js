const pushCacheName = 'lista-spesa-push';
const pushStateKey = new URL('./push-owner', document.baseURI).href;

async function forgetPushOwner() {
    if ('caches' in window) await (await caches.open(pushCacheName)).delete(pushStateKey);
}

const el = id => document.getElementById(id);
let auth, family, ownerId, admin = false;
let stopProfile = () => {};
let stopPerson = () => {};
const subscriptions = [];

function watch(ref, receive, fail = accessError) {
    let active = true;
    const callback = snap => { if (active) receive(snap); };
    ref.on('value', callback, error => { if (active) fail(error); });
    return () => { active = false; ref.off('value', callback); };
}

function screen(name) {
    document.querySelectorAll('.screen').forEach(section =>
        section.classList.toggle('screen-active', section.id === 'screen-' + name));
}

function drawer(open) {
    const panel = el('members-drawer');
    const trigger = el('members-btn');
    const wasOpen = !panel.inert;
    el('screen-app').inert = open;
    panel.inert = !open;
    panel.setAttribute('aria-hidden', String(!open));
    trigger.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('area-open', open);
    if (open) el('close-drawer-btn').focus({preventScroll: true});
    else if (wasOpen) trigger.focus({preventScroll: true});
}

function clearFamilyView() {
    subscriptions.splice(0).forEach(stop => stop());
    clearMemberProfiles();
    resetRecipes();
    drawer(false);
    setSyncState(true);
    ownerId = null;
    admin = false;
    el('push-section').hidden = true;
    el('push-status').textContent = '';
    el('pending-requests-section').style.display = 'none';
    itemsRef = null;
    renderItems(latestItems = {});
    purchaseHistory = {};
    hiddenFrequent = {};
    renderFrequentProducts();
    resetInputs();
    el('members-list').replaceChildren();
    el('pending-requests-list').replaceChildren();
    el('members-btn').removeAttribute('data-count');
    el('members-btn').setAttribute('aria-label', 'Menu');
    for (const id of ['drawer-family-name','drawer-invite-code']) el(id).textContent = '';
    modal.style.display = 'none';
    modalConfirm.onclick = null;
}

function accessError() {
    clearFamilyView();
    screen(auth?.currentUser ? 'onboarding' : 'auth');
    showInfoModal('Accesso ai dati non riuscito. Verifica la connessione e le regole Firebase, poi ricarica la pagina.');
}

function action(button, run) {
    button.onclick = async () => {
        button.disabled = true;
        try { await run(); }
        catch { showInfoModal('Operazione non riuscita. Controlla la connessione e riprova.'); }
        finally { button.disabled = false; }
    };
}

function markOwner() {
    for (const row of el('members-list').children) {
        const owner = row.dataset.uid === ownerId;
        row.classList.toggle('owner', owner);
        row.querySelector('button').hidden = !admin || owner;
    }
}

function peopleList(snapshot, pending) {
    const list = el(pending ? 'pending-requests-list' : 'members-list');
    if (!pending) clearMemberProfiles();
    list.replaceChildren();
    snapshot.forEach(child => {
        const row = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = child.val().name;
        if (!pending) {
            row.dataset.uid = child.key;
            const photo = document.createElement('div');
            photo.className = 'avatar';
            photo.setAttribute('aria-hidden', 'true');
            row.append(photo);
            bindMemberProfile(child.key, child.val().name, label, photo);
        }
        row.append(label);
        if (pending) {
            for (const approve of [true, false]) {
                const button = document.createElement('button');
                button.textContent = approve ? 'Approva' : 'Rifiuta';
                action(button, () => approve ? child.ref.update({status: 'approved'}) : child.ref.remove());
                row.append(button);
            }
        }
        if (!pending) {
            const remove = document.createElement('button');
            remove.textContent = 'Rimuovi';
            remove.id = 'remove-' + child.key;
            label.id = 'member-' + child.key;
            remove.setAttribute('aria-labelledby', remove.id + ' ' + label.id);
            remove.onclick = () => showModal('Rimuovere ' + label.textContent + ' dalla famiglia? Non vedrà più la lista.', () => {
                child.ref.remove().catch(() => showInfoModal('Operazione non riuscita. Controlla la connessione e riprova.'));
            });
            row.append(remove);
        }
        list.append(row);
    });
    if (!pending) markOwner();
    if (pending) {
        el('pending-requests-section').style.display = snapshot.exists() ? '' : 'none';
        const button = el('members-btn');
        if (snapshot.exists()) button.dataset.count = snapshot.numChildren();
        else button.removeAttribute('data-count');
        button.setAttribute('aria-label', 'Menu, richieste in attesa: ' + snapshot.numChildren());
    }
}

function openShopping(ref, uid) {
    itemsRef = ref.child('items');
    el('drawer-invite-code').textContent = ref.key;
    subscriptions.push(watch(ref.child('owner'), snap => {
        ownerId = snap.val();
        admin = ownerId === uid;
        markOwner();
        el('push-section').hidden = !admin;
        el('leave-family-btn').querySelector('span').textContent = admin ? 'Elimina famiglia' : 'Esci dalla famiglia';
        if (admin) subscriptions.push(watch(ref.child('people').orderByChild('status').equalTo('pending'), snap => peopleList(snap, true)));
    }));
    subscriptions.push(watch(ref.child('name'), snap => {
        el('drawer-family-name').textContent = snap.val();
        screen('app');
    }));
    subscriptions.push(watch(ref.child('people').orderByChild('status').equalTo('approved'), snap => peopleList(snap, false)));
    subscriptions.push(watch(itemsRef, snap => {
        renderItems(latestItems = snap.val() || {});
        renderFrequentProducts();
    }));
    subscriptions.push(openRecipes(ref.child('recipes')));
    subscriptions.push(watch(ref.child('hiddenFrequent'), snap => {
        hiddenFrequent = snap.val() || {};
        renderFrequentProducts();
    }));
    subscriptions.push(watch(ref.child('purchases'), snap => {
        purchaseHistory = snap.val() || {};
        renderFrequentProducts();
    }));
    subscriptions.push(watch(db.ref('.info/connected'), snap =>
        setSyncState(snap.val())));
}

function session(user) {
    resetProfileEditor();
    stopProfile();
    stopPerson();
    clearFamilyView();
    family = null;
    for (const id of ['login-form','register-form','create-family-form','join-family-form']) el(id).reset();
    if (!user) {
        el('tab-login').click();
        el('login-password').type = el('reg-password').type = 'password';
        forgetPushOwner().catch(() => {});
        return screen('auth');
    }
    screen('loading');
    const link = db.ref('users').child(user.uid);
    stopProfile = watch(link, snap => {
        stopPerson();
        clearFamilyView();
        family = null;
        if (!snap.exists()) return screen('onboarding');
        const code = snap.val();
        const ref = db.ref('families').child(code);
        family = ref;
        screen('loading');
        stopPerson = watch(ref.child('people').child(user.uid), person => {
            clearFamilyView();
            if (!person.exists()) {
                screen('onboarding');
                link.transaction(value => value === code ? null : undefined).catch(accessError);
            } else if (person.val().status === 'pending') {
                el('pending-family-name').textContent = 'famiglia ' + code;
                screen('pending');
                subscriptions.push(watch(ref.child('name'), name => {
                    el('pending-family-name').textContent = name.val();
                }));
            } else {
                openShopping(ref, user.uid);
            }
        });
    });
}

function form(id, errorId, run) {
    const form = el(id);
    form.onsubmit = async event => {
        event.preventDefault();
        const errorBox = el(errorId);
        errorBox.style.display = 'none';
        const submit = form.querySelector('button[type=submit]');
        submit.disabled = true;
        try { await run(); }
        catch (error) {
            const messages = {
                'auth/network-request-failed': 'Connessione assente. Riprova tra poco.',
                'auth/operation-not-allowed': 'Attivare il provider Email/password in Firebase Authentication.',
                'auth/too-many-requests': 'Troppi tentativi. Attendi qualche minuto.',
                'auth/weak-password': 'Scegli una password più lunga.'
            };
            errorBox.textContent = error instanceof InputError ? error.message : messages[error.code] ||
                (id === 'login-form' ? 'Accesso non riuscito. Controlla email e password.' :
                 id === 'join-family-form' ? 'Richiesta non inviata. Verifica il codice famiglia.' : 'Operazione non riuscita. Controlla i dati e riprova.');
            errorBox.style.display = '';
        } finally { submit.disabled = false; }
    };
}

class InputError extends Error {}
for (const tab of ['login', 'register']) {
    el('tab-' + tab).onclick = event => {
        for (const name of ['login', 'register']) el('panel-' + name).style.display = name === tab ? '' : 'none';
        // Il pulsante premuto scompare: il fuoco passa a quello che ne prende il posto.
        if (event.isTrusted) el('tab-' + (tab === 'login' ? 'register' : 'login')).focus({preventScroll: true});
    };
}
for (const prefix of ['login', 'reg']) {
    el('toggle-' + prefix + '-pwd').onclick = () => {
        const field = el(prefix + '-password');
        field.type = field.type === 'password' ? 'text' : 'password';
    };
}
form('login-form', 'login-error', () => auth.signInWithEmailAndPassword(el('login-email').value.trim(), el('login-password').value));
el('google-login').onclick = async () => {
    const button = el('google-login');
    const message = el('google-error');
    message.hidden = true;
    button.disabled = true;
    try {
        const provider = new firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({prompt: 'select_account'});
        await auth.signInWithPopup(provider);
    } catch (error) {
        if (error.code === 'auth/popup-closed-by-user' || error.code === 'auth/cancelled-popup-request') return;
        const messages = {
            'auth/popup-blocked': 'Consenti le finestre popup per questo sito e riprova.',
            'auth/account-exists-with-different-credential': 'Hai già un account con questa email. Accedi con il metodo che hai usato per registrarti.'
        };
        message.textContent = messages[error.code] || 'Accesso con Google non riuscito. Riprova dal browser.';
        message.hidden = false;
    } finally {
        button.disabled = false;
    }
};
let registrationName = '';
form('register-form', 'register-error', async () => {
    const name = el('reg-name').value.trim();
    if (!name) throw new InputError('Inserisci il tuo nome.');
    const password = el('reg-password').value;
    if (password !== el('reg-confirm').value) throw new InputError('Le due password devono coincidere.');
    registrationName = name;
    try {
        const result = await auth.createUserWithEmailAndPassword(el('reg-email').value.trim(), password);
        await result.user.updateProfile({displayName: name});
    } finally { registrationName = ''; }
});

function personName() {
    return auth.currentUser.displayName || registrationName || 'Membro della famiglia';
}

form('create-family-form', 'create-error', async () => {
    const uid = auth.currentUser.uid;
    const name = el('family-name').value.trim();
    if (!name) throw new InputError('Inserisci il nome della famiglia.');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => alphabet[b % 32]).join('');
    await db.ref().update({
        ['users/' + uid]: code,
        ['families/' + code]: {owner: uid, name,
            people: {[uid]: {name: personName(), status: 'approved'}}}
    });
});
form('join-family-form', 'join-error', async () => {
    const uid = auth.currentUser.uid;
    const code = el('invite-code').value.trim().toUpperCase();
    if (!/^[A-Z2-9]{8}$/.test(code)) throw new InputError('Inserisci gli 8 caratteri del codice.');
    await db.ref().update({['users/' + uid]: code,
        ['families/' + code + '/people/' + uid]: {name: personName(), status:'pending'}});
});

function leave() {
    const ref = family;
    const uid = auth.currentUser.uid;
    const deleting = admin;
    const path = 'families/' + ref.key + (deleting ? '' : '/people/' + uid);
    const message = deleting ? 'Eliminare la famiglia e la sua lista per tutti i membri?' : 'Confermi di voler uscire dalla famiglia?';
    showModal(message, () => {
        if (ref === family) db.ref().update({[path]: null, ['users/' + uid]: null}).catch(accessError);
    });
}
el('cancel-request-btn').onclick = leave;
el('leave-family-btn').onclick = leave;
el('members-btn').onclick = () => drawer(true);
el('members-overlay').onclick = el('close-drawer-btn').onclick = () => drawer(false);
document.addEventListener('keydown', event => {
    if (el('members-drawer').inert || el('profile-dialog').open || modal.style.display === 'flex') return;
    if (event.key === 'Escape') drawer(false);
    if (event.key !== 'Tab') return;
    const buttons = [...el('members-drawer').querySelectorAll('button:not(:disabled)')].filter(button => button.offsetWidth);
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
action(el('copy-code-btn'), async () => {
    await navigator.clipboard.writeText(family.key);
    showInfoModal('Codice di invito copiato.');
});
const appLink = new URL('./', location.href).href;
el('share-link').textContent = appLink;
action(el('copy-link-btn'), async () => {
    await navigator.clipboard.writeText(appLink);
    showInfoModal('Link dell’app copiato.');
});
const musePrompt = `Crea un connettore personalizzato chiamato "La nostra spesa" verso il server MCP https://lista-spesa-muse.vercel.app/mcp

Serve a gestire la lista della spesa e le ricette della mia famiglia: leggere, aggiungere, modificare ed eliminare. Usa tutti gli strumenti che il server mette a disposizione.

Accesso OAuth: issuer https://lista-spesa-muse.vercel.app, scope "lista", client pubblico senza secret, PKCE S256.

Non ho un ID cliente, quindi non chiedermelo: ottienilo con la registrazione dinamica. Fai una richiesta POST a https://lista-spesa-muse.vercel.app/register con Content-Type application/json e questo contenuto, mettendo il tuo vero indirizzo di callback OAuth:
{"client_name": "Muse", "redirect_uris": ["IL_TUO_INDIRIZZO_DI_CALLBACK"]}
Usa per intero il client_id della risposta.

Poi dammi il link per accedere e autorizzare. Quando ho finito, leggi la lista per controllare che funzioni. Da quel momento usa questo connettore ogni volta che ti chiedo di aggiungere qualcosa alla spesa o di salvare una ricetta, anche da un reel o da un video: in quel caso salva anche la foto del piatto.`;
el('assistant-text').value = musePrompt;
function setMuseCopied(copied) {
    el('assistant-copy-step').classList.toggle('done', copied);
    el('assistant-copy').className = `btn-full ${copied ? 'btn-secondary' : 'btn-primary'}`;
    el('assistant-copy').textContent = copied ? 'Copia di nuovo' : 'Copia il messaggio';
    el('assistant-open').className = `btn-full ${copied ? 'btn-primary' : 'btn-secondary'}`;
}
el('muse-btn').onclick = () => {
    setMuseCopied(false);
    el('assistant-status').textContent = '';
    el('assistant-text').hidden = true;
    el('assistant-dialog').showModal();
};
el('assistant-close').onclick = () => el('assistant-dialog').close();
el('assistant-copy').onclick = async () => {
    let copied = true;
    try { await navigator.clipboard.writeText(musePrompt); } catch { copied = false; }
    setMuseCopied(copied);
    el('assistant-text').hidden = copied;
    if (!copied) el('assistant-text').select();
    el('assistant-status').textContent = copied ? '✓ Copiato! Ora passa al punto 2.' : 'Copia non riuscita. Seleziona il testo qui sotto e copialo a mano.';
};
for (const id of ['pending','app','onboarding']) action(el(id + '-signout-btn'), async () => { await forgetPushOwner().catch(() => {}); await auth.signOut(); });

initProfileEditor();
initRecipes();

try {
    firebase.initializeApp(firebaseConfig);
    db = firebase.database();
    db.ref(); // Apre la connessione al database mentre si compila il login.
    auth = firebase.auth();
    auth.languageCode = 'it';
    auth.onAuthStateChanged(session, accessError);
} catch {
    screen('auth');
    el('login-error').textContent = 'Firebase non disponibile. Controlla la connessione e ricarica la pagina.';
    el('login-error').style.display = '';
}
