// Percorso completo con un Firebase finto: node test.js
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
process.chdir(__dirname);
process.env.VERCEL_PROJECT_PRODUCTION_URL = 'ponte.test';
require('./build.js');
const handler = require('./.vercel/output/functions/index.func/index.js');
const APP = 'https://romanopaolog-hash.github.io';
const ISSUER = 'https://ponte.test';

let loginValid = true, databaseDown = false;
const store = { users: { u1: 'FAMIGLIA' }, families: { FAMIGLIA: { items: { a: { name: 'Latte', quantity: 1, bought: false, category: 'Altro' }, b: { name: 'Pane', quantity: 1, bought: true, category: 'Altro' } } } } };
const family = store.families.FAMIGLIA;
const read = path => path.split('/').reduce((node, key) => node?.[key] ?? null, store);
function write(path, value) {
    const keys = path.split('/'), last = keys.pop();
    const node = keys.reduce((node, key) => node[key] ??= {}, store);
    if (value === null) delete node[last]; else node[last] = value;
}
const realFetch = global.fetch;
global.fetch = async (url, options = {}) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const answer = (status, data) => new Response(JSON.stringify(data), { status });
    if (hostname === 'securetoken.googleapis.com') {
        return loginValid && options.body.get('refresh_token') === 'login-u1' ? answer(200, { user_id: 'u1', id_token: 'id-u1' }) : answer(400, {});
    }
    if (hostname.endsWith('firebasedatabase.app')) {
        if (databaseDown) throw new Error('rete');
        if (searchParams.get('auth') !== 'id-u1') return answer(401, {});
        const path = pathname.slice(1, -5);
        if (options.method === 'PATCH') for (const [key, value] of Object.entries(JSON.parse(options.body))) write(path + '/' + key, value);
        return answer(200, read(path));
    }
    return realFetch(url, options);
};

const server = http.createServer(handler).listen(0, async () => {
    const base = 'http://127.0.0.1:' + server.address().port;
    const json = (path, data, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) });
    const form = data => fetch(base + '/token', { method: 'POST', body: new URLSearchParams(data) });
    const consent = data => json('/consent', data, { Origin: APP });
    try {
        // Scoperta
        const denied = await json('/mcp', {});
        assert.equal(denied.status, 401);
        assert.match(denied.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
        const resource = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json();
        assert.equal(resource.resource, ISSUER + '/mcp');
        const meta = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
        assert.equal(meta.issuer, ISSUER);

        // Registrazione
        const redirect = 'https://muse.example/cb?x=1';
        for (const bad of ['javascript:alert(1)', 'http://evil.example/', 'https://a.example/#x', 'https://u:p@a.example/', 5]) {
            assert.equal((await json('/register', { redirect_uris: [bad] })).status, 400, String(bad));
        }
        const { client_id } = await (await json('/register', { client_name: 'Muse', redirect_uris: [redirect] })).json();

        // Autorizzazione
        const verifier = crypto.randomBytes(32).toString('base64url');
        const query = { client_id, redirect_uri: redirect, response_type: 'code', state: 's1', code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), resource: ISSUER + '/mcp' };
        const authorize = extra => fetch(base + '/authorize?' + new URLSearchParams({ ...query, ...extra }), { redirect: 'manual' });
        assert.equal((await authorize({ redirect_uri: 'https://evil.example/' })).status, 400);
        assert.equal((await authorize({ client_id: 'finto' })).status, 400);
        assert.match((await authorize({ code_challenge_method: 'plain' })).headers.get('location'), /^https:\/\/muse\.example\/cb\?x=1&error=invalid_request/);
        assert.match((await authorize({ resource: 'https://altro.example/' })).headers.get('location'), /invalid_target/);
        const location = (await authorize({})).headers.get('location');
        assert.ok(location.startsWith(APP + '/lista-spesa/muse.html#'));
        const request = location.split('#')[1];

        // Conferma
        assert.equal((await json('/consent', { request, login: 'login-u1' }, { Origin: 'https://evil.example' })).status, 403);
        assert.deepEqual(await (await consent({ request })).json(), { name: 'Muse', host: 'muse.example' });
        assert.equal((await consent({ request: client_id })).status, 400);
        assert.equal((await consent({ request, login: 'sbagliato' })).status, 401);
        assert.match((await (await consent({ request, deny: true })).json()).redirect, /error=access_denied&state=s1/);
        store.users.u1 = null;
        assert.equal((await consent({ request, login: 'login-u1' })).status, 403);
        store.users.u1 = 'FAMIGLIA';
        const approved = new URL((await (await consent({ request, login: 'login-u1' })).json()).redirect);
        assert.equal(approved.searchParams.get('state'), 's1');
        assert.equal(approved.searchParams.get('iss'), ISSUER);
        const code = approved.searchParams.get('code');
        assert.ok(!Buffer.from(code, 'base64url').includes('login-u1'));

        // Token
        const exchange = { grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: verifier };
        for (const bad of [{ code_verifier: 'x' }, { client_id: 'altro' }, { redirect_uri: 'https://evil.example/' }, { code: request }]) {
            assert.equal((await form({ ...exchange, ...bad })).status, 400);
        }
        const tokens = await (await form(exchange)).json();
        assert.equal(tokens.expires_in, 3600);
        const renewed = await (await form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id })).json();
        assert.ok(renewed.access_token);
        assert.equal((await form({ grant_type: 'refresh_token', refresh_token: tokens.access_token, client_id })).status, 400);

        // MCP
        const call = (method, params, token = renewed.access_token) => json('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Authorization: 'Bearer ' + token });
        const tool = async (name, args) => (await (await call('tools/call', { name, arguments: args })).json()).result;
        assert.equal((await call('tools/list', {}, code)).status, 401); // Un codice non vale come token
        assert.equal((await call('tools/list', {}, tokens.refresh_token)).status, 401);
        assert.equal((await (await call('initialize', { protocolVersion: '2025-06-18' })).json()).result.protocolVersion, '2025-06-18');
        assert.equal((await json('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { Authorization: 'Bearer ' + renewed.access_token })).status, 202);
        assert.equal((await fetch(base + '/mcp', { headers: { Authorization: 'Bearer ' + renewed.access_token } })).status, 405);
        assert.equal((await (await call('tools/list')).json()).result.tools.length, 8);
        assert.match((await tool('leggi_lista')).content[0].text, /Da comprare:\n- Latte\n\nComprati:\n- Pane/);

        // Doppioni, comprati, maiuscole, ordine
        const added = await tool('aggiungi_prodotti', { prodotti: [{ nome: ' pasta ', quantita: 2, nota: 'integrale' }, { nome: 'LATTE' }, { nome: 'pane' }, { nome: 'Pasta' }] });
        assert.equal(added.content[0].text, 'Aggiunti: Pasta × 2 (integrale), Pane.\nGià nella lista, non modificati: LATTE, Pasta.');
        const saved = Object.entries(family.items).slice(2);
        assert.deepEqual(saved.map(([, item]) => item), [{ name: 'Pasta', quantity: 2, bought: false, category: 'Altro', note: 'integrale' }, { name: 'Pane', quantity: 1, bought: false, category: 'Altro' }]);
        assert.ok(saved.every(([id]) => /^-[\w-]{19}$/.test(id)) && saved[0][0] < saved[1][0]);
        for (const bad of [undefined, {}, { prodotti: [] }, { prodotti: [null] }, { prodotti: [{ nome: ' ' }] }, { prodotti: [{ nome: 'x', quantita: 1.5 }] }, { prodotti: [{ nome: 'x', nota: 3 }] }, { prodotti: [{ nome: 'x'.repeat(161) }] }]) {
            assert.equal((await tool('aggiungi_prodotti', bad)).isError, true);
        }
        assert.equal(Object.keys(family.items).length, 4);
        assert.ok((await (await call('tools/call', { name: 'constructor' })).json()).error);

        // Modifiche ed eliminazioni nella lista
        const names = () => Object.values(family.items).map(item => item.name).sort().join();
        assert.equal((await tool('modifica_prodotti', { prodotti: [{ nome: 'latte', quantita: 4, nota: 'intero' }, { nome: 'PASTA', nota: '', comprato: true }, { nome: 'Caviale', quantita: 2 }] })).content[0].text,
            'Modificati: Latte × 4 (intero), Pasta × 2 (comprato).\nNon trovati nella lista: Caviale.');
        assert.deepEqual(family.items.a, { name: 'Latte', quantity: 4, bought: false, category: 'Altro', note: 'intero' });
        assert.deepEqual(Object.values(family.purchases), [{ name: 'Pasta', category: 'Altro' }]);
        await tool('modifica_prodotti', { prodotti: [{ nome: 'pasta', comprato: false, nuovo_nome: 'penne' }] });
        assert.equal(Object.keys(family.purchases).length, 0);
        assert.equal(names(), 'Latte,Pane,Pane,Penne');
        for (const bad of [undefined, { prodotti: [{ nome: 'latte' }] }, { prodotti: [{ nome: 'latte', quantita: 0 }] }, { prodotti: [{ nome: 'latte', nuovo_nome: ' ' }] }, { prodotti: [{ nome: 'latte', comprato: 'no' }] }]) assert.equal((await tool('modifica_prodotti', bad)).isError, true);
        for (const bad of [undefined, {}, { gruppo: 'x' }, { nomi: ['latte'], gruppo: 'tutti' }]) assert.equal((await tool('elimina_prodotti', bad)).isError, true);
        await tool('elimina_prodotti', { nomi: ['pane'] }); // Prima quello da comprare
        assert.equal(names(), 'Latte,Pane,Penne');
        assert.equal(family.items.b.bought, true);
        await tool('elimina_prodotti', { gruppo: 'comprati' });
        assert.equal(names(), 'Latte,Penne');
        assert.match((await tool('elimina_prodotti', { gruppo: 'comprati' })).content[0].text, /niente da eliminare/);

        // Ricette
        const recipe = { titolo: ' Pasta feta ', ingredienti: ['200 g feta', ' '], preparazione: ['Inforna', 'Mescola'], link: 'https://www.instagram.com/reel/x/' };
        assert.match((await tool('salva_ricetta', recipe)).content[0].text, /salvata.*senza foto/);
        const [[recipeId, saved1]] = Object.entries(family.recipes);
        assert.match(recipeId, /^-[\w-]{19}$/);
        assert.deepEqual(saved1, { title: 'Pasta feta', ingredients: '200 g feta', steps: 'Inforna\nMescola', url: 'https://www.instagram.com/reel/x/' });
        assert.match((await tool('salva_ricetta', recipe)).content[0].text, /già tra le ricette/);
        for (const bad of [undefined, { titolo: '' }, { titolo: 'x', link: 'javascript:alert(1)' }, { titolo: 'x', ingredienti: [3] }, { titolo: 'x'.repeat(161) }]) assert.equal((await tool('salva_ricetta', bad)).isError, true);
        assert.match((await tool('salva_ricetta', { titolo: 'Altra', immagine: 'https://127.0.0.1/x.jpg' })).content[0].text, /foto non si è potuta salvare/);
        assert.match((await tool('leggi_ricette')).content[0].text, /- Pasta feta \(id: .*\n- Altra/);
        assert.match((await tool('leggi_ricette', { ricetta: 'pasta FETA' })).content[0].text, /Ingredienti:\n200 g feta\n\nPreparazione:\nInforna\nMescola/);
        family.recipes[recipeId].photo = 'foto1'; family.recipePhotos = { foto1: 'x' };
        await tool('modifica_ricetta', { ricetta: 'pasta feta', ingredienti: ['300 g feta'], porzioni: '2 persone', preparazione: [] });
        assert.deepEqual(family.recipes[recipeId], { title: 'Pasta feta', ingredients: '300 g feta', servings: '2 persone', url: 'https://www.instagram.com/reel/x/', photo: 'foto1' });
        await tool('modifica_ricetta', { ricetta: recipeId, nuovo_titolo: 'Altra', immagine: '' });
        assert.deepEqual([family.recipes[recipeId].photo, family.recipePhotos], [undefined, {}]);
        assert.match((await tool('elimina_ricetta', { ricetta: 'altra' })).content[0].text, /più ricette.*indica l'id/);
        for (const bad of [undefined, { ricetta: 'boh', porzioni: '1' }, { ricetta: recipeId }, { ricetta: recipeId, nuovo_titolo: '' }]) assert.equal((await tool('modifica_ricetta', bad)).isError, true);
        await tool('elimina_ricetta', { ricetta: recipeId });
        assert.deepEqual(Object.values(family.recipes), [{ title: 'Altra' }]);

        // Importazione da link
        const { photoType, checkUrl, publicLookup, findRecipe, plain, instructions } = require('./ricetta.js');
        for (const bad of ['http://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'file:///etc/passwd', 'https://a.it:8443/', 'https://u:p@a.it/', 'ciao']) assert.throws(() => checkUrl(bad), undefined, bad);
        assert.equal(checkUrl('http://a.it/x').href, 'https://a.it/x');
        await assert.rejects(new Promise((ok, ko) => publicLookup('localhost', {}, error => error ? ko(error) : ok())), /non consentito/);
        const page = '<script type="application/ld+json">{rotto</script><script type="application/ld+json">{"@graph":[{"@type":["Recipe"],"name":"Torta"}]}</script>';
        assert.equal(findRecipe(page).name, 'Torta');
        assert.equal(plain('Farina &amp;amp; <b>uova</b>&nbsp;l&#39;una'), "Farina & uova l'una");
        assert.deepEqual(instructions([{ '@type': 'HowToSection', itemListElement: [{ text: 'Uno' }, { name: 'Due' }] }, 'Tre', null]), ['Uno', 'Due', 'Tre']);
        assert.equal(photoType(Buffer.from('<svg onload=alert(1)>')), undefined);
        assert.equal(photoType(Buffer.from('ffd8ffe000', 'hex')), 'jpeg');
        const jwt = 'x.' + Buffer.from('{"sub":"u1"}').toString('base64url') + '.x';
        assert.equal((await json('/import', { url: 'https://a.it/', idToken: jwt }, { Origin: APP })).status, 403); // Firma falsa: il database rifiuta
        assert.equal((await json('/import', { url: 'https://a.it/' }, { Origin: APP })).status, 400);
        assert.equal((await json('/import', {}, { Origin: 'https://evil.example' })).status, 403);

        // Guasti, uscita dalla famiglia, accesso revocato
        databaseDown = true;
        const log = console.error; console.error = () => {};
        assert.match((await tool('leggi_lista')).content[0].text, /non risponde/);
        console.error = log; databaseDown = false;
        store.users.u1 = null;
        assert.equal((await tool('leggi_lista')).isError, true);
        loginValid = false;
        assert.equal((await call('tools/call', { name: 'leggi_lista' })).status, 401);
        assert.equal((await form({ grant_type: 'refresh_token', refresh_token: renewed.refresh_token, client_id })).status, 400);
        console.log('ponte: tutto ok');
    } catch (error) { console.error(error); process.exitCode = 1; }
    server.close();
    server.closeAllConnections();
});
