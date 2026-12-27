// Pagina di autorizzazione: la persona conferma e il ponte rimanda a Muse.
const BRIDGE = 'https://lista-spesa-muse.vercel.app';
const el = id => document.getElementById(id);
const request = location.hash.slice(1);

function fail(message) {
    el('error').textContent = message;
    el('error').hidden = !message;
}

async function ask(data) {
    let response, answer;
    try {
        response = await fetch(BRIDGE + '/consent', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({request, ...data})
        });
        answer = await response.json();
    } catch { throw new Error('Connessione non riuscita. Controlla internet e riprova.'); }
    if (!response.ok) throw new Error(answer.error_description || 'Collegamento non riuscito. Riprova.');
    return answer;
}

async function run(buttons, action) {
    fail('');
    buttons.forEach(button => button.disabled = true);
    try { await action(); }
    catch (error) { fail(error.message); }
    finally { buttons.forEach(button => button.disabled = false); }
}

async function start() {
    // Dentro la cornice di un altro sito qualcuno potrebbe far premere "Collega" con l'inganno.
    if (window.top !== window.self) return;
    if (!request) {
        el('intro').textContent = 'Per iniziare, chiedi a Muse di collegarsi alla lista della spesa: ti rimanderà qui.';
        return;
    }
    let client;
    try { client = await ask({}); }
    catch (error) { el('intro').textContent = ''; return fail(error.message); }
    el('host').textContent = client.host;

    firebase.initializeApp(firebaseConfig);
    const auth = firebase.auth();
    auth.onAuthStateChanged(user => {
        el('login').hidden = !!user;
        el('confirm').hidden = !user;
        el('intro').textContent = user ? `“${client.name}” chiede di usare la tua lista della spesa.` : 'Accedi con l\'account che usi nell\'app.';
        el('account').textContent = user?.email || '';
        fail('');
    });
    el('login-form').onsubmit = event => {
        event.preventDefault();
        run([event.submitter || el('login-form').querySelector('button')], () =>
            auth.signInWithEmailAndPassword(el('email').value.trim(), el('password').value).catch(error => {
                throw new Error(error.code === 'auth/network-request-failed' ? 'Connessione non riuscita. Riprova.'
                    : error.code === 'auth/too-many-requests' ? 'Troppi tentativi. Riprova tra qualche minuto.'
                    : 'Email o password non corretti.');
            }));
    };
    el('google').onclick = () => run([el('google')], () =>
        auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(error => {
            if (error.code === 'auth/popup-closed-by-user' || error.code === 'auth/cancelled-popup-request') return;
            throw new Error('Accesso con Google non riuscito. Apri questa pagina in Chrome o Safari e riprova.');
        }));
    const choices = [el('allow'), el('deny')];
    el('allow').onclick = () => run(choices, async () =>
        location.replace((await ask({login: auth.currentUser.refreshToken})).redirect));
    el('deny').onclick = () => run(choices, async () => location.replace((await ask({deny: true})).redirect));
}
start();
