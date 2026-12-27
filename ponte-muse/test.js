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
const store = { 'users/u1': 'FAMIGLIA', 'families/FAMIGLIA/items': { a: { name: 'Latte', quantity: 1, bought: false, category: 'Altro' }, b: { name: 'Pane', quantity: 1, bought: true, category: 'Altro' } } };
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
        if (options.method === 'PATCH') Object.assign(store[path], JSON.parse(options.body));
        return answer(200, store[path] ?? null);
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
        store['users/u1'] = null;
        assert.equal((await consent({ request, login: 'login-u1' })).status, 403);
        store['users/u1'] = 'FAMIGLIA';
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
        assert.equal((await (await call('tools/list')).json()).result.tools.length, 2);
        assert.match((await tool('leggi_lista')).content[0].text, /Da comprare:\n- Latte\n\nComprati:\n- Pane/);

        // Doppioni, comprati, maiuscole, ordine
        const added = await tool('aggiungi_prodotti', { prodotti: [{ nome: ' pasta ', quantita: 2, nota: 'integrale' }, { nome: 'LATTE' }, { nome: 'pane' }, { nome: 'Pasta' }] });
        assert.equal(added.content[0].text, 'Aggiunti: Pasta × 2 (integrale), Pane.\nGià nella lista, non modificati: LATTE, Pasta.');
        const saved = Object.entries(store['families/FAMIGLIA/items']).slice(2);
        assert.deepEqual(saved.map(([, item]) => item), [{ name: 'Pasta', quantity: 2, bought: false, category: 'Altro', note: 'integrale' }, { name: 'Pane', quantity: 1, bought: false, category: 'Altro' }]);
        assert.ok(saved.every(([id]) => /^-[\w-]{19}$/.test(id)) && saved[0][0] < saved[1][0]);
        for (const bad of [undefined, {}, { prodotti: [] }, { prodotti: [null] }, { prodotti: [{ nome: ' ' }] }, { prodotti: [{ nome: 'x', quantita: 1.5 }] }, { prodotti: [{ nome: 'x', nota: 3 }] }, { prodotti: [{ nome: 'x'.repeat(161) }] }]) {
            assert.equal((await tool('aggiungi_prodotti', bad)).isError, true);
        }
        assert.equal(Object.keys(store['families/FAMIGLIA/items']).length, 4);
        assert.ok((await (await call('tools/call', { name: 'cancella' })).json()).error);

        // Guasti, uscita dalla famiglia, accesso revocato
        databaseDown = true;
        const log = console.error; console.error = () => {};
        assert.match((await tool('leggi_lista')).content[0].text, /non risponde/);
        console.error = log; databaseDown = false;
        store['users/u1'] = null;
        assert.equal((await tool('leggi_lista')).isError, true);
        loginValid = false;
        assert.equal((await call('tools/call', { name: 'leggi_lista' })).status, 401);
        assert.equal((await form({ grant_type: 'refresh_token', refresh_token: renewed.refresh_token, client_id })).status, 400);
        console.log('ponte: tutto ok');
    } catch (error) { console.error(error); process.exitCode = 1; }
    server.close();
    server.closeAllConnections();
});
