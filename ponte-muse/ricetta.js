// Legge una ricetta da un link, usando i dati strutturati che i siti pubblicano per i motori di ricerca.
const https = require('https');
const dns = require('dns');
const net = require('net');

const LIMITS = { title: 160, servings: 40, ingredients: 8000, steps: 20000, url: 1000 };
const MAX_PAGE = 4e6;
const MAX_PHOTO = 3e6; // Convertita in testo deve stare nella risposta di Vercel, al massimo 4,5 MB

const blocked = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(address, bits);

// Controlla l'indirizzo a cui ci si collega davvero: un nome non può puntare alla rete interna.
function publicLookup(host, options, done) {
    dns.lookup(host, { family: 4, all: true }, (error, list) => {
        if (error) return done(error);
        if (!list.length || list.some(({ address }) => blocked.check(address))) return done(new Error('Indirizzo non consentito'));
        options.all ? done(null, list) : done(null, list[0].address, 4);
    });
}

function checkUrl(value, base) {
    const url = new URL(value, base);
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:' || url.port || url.username || url.password || net.isIP(url.hostname) || url.hostname.startsWith('[')) throw new Error('Link non consentito');
    return url;
}

function download(url, limit, signal) {
    return new Promise((resolve, reject) => {
        const request = https.get(url, {
            lookup: publicLookup, signal,
            headers: { 'User-Agent': 'LaNostraSpesa/1.0', 'Accept': 'text/html,image/jpeg,image/png,image/webp', 'Accept-Encoding': 'identity', 'Accept-Language': 'it' }
        }, response => {
            const { statusCode: status, headers } = response;
            if (status >= 300 && status < 400 && headers.location) { response.destroy(); return resolve({ location: headers.location }); }
            if (status !== 200) { response.destroy(); return reject(new Error('Risposta ' + status)); }
            const chunks = [];
            let size = 0;
            response.on('data', chunk => {
                if ((size += chunk.length) > limit) return response.destroy(new Error('Troppo grande'));
                chunks.push(chunk);
            });
            response.on('end', () => resolve({ data: Buffer.concat(chunks) }));
            response.on('error', reject);
        });
        request.on('error', reject);
    });
}

async function fetchUrl(url, limit, timeout) {
    const signal = AbortSignal.timeout(timeout);
    for (let hop = 0; hop < 5; hop++) {
        const page = await download(url, limit, signal);
        if (page.data) return { url, data: page.data };
        url = checkUrl(page.location, url);
    }
    throw new Error('Troppi rimandi');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', agrave: 'à', egrave: 'è', eacute: 'é', igrave: 'ì', ograve: 'ò', ugrave: 'ù', Egrave: 'È', rsquo: '’', lsquo: '‘', frac12: '½', frac14: '¼', frac34: '¾' };
function plain(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return '';
    const decode = text => text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (all, name) => {
        if (name[0] !== '#') return ENTITIES[name] ?? all;
        const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    });
    return decode(decode(String(value))).replace(/<[^<>]{0,500}>/g, ' ').replace(/\s+/g, ' ').trim();
}

function instructions(value) {
    if (Array.isArray(value)) return value.flatMap(instructions);
    if (value && typeof value === 'object') return value.itemListElement ? instructions(value.itemListElement) : instructions(value.text || value.name);
    return plain(value) ? [plain(value)] : [];
}

function findRecipe(html) {
    for (const [, json] of html.matchAll(/<script[^>]{0,300}ld\+json[^>]{0,300}>([\s\S]*?)<\/script>/gi)) {
        let data;
        try { data = JSON.parse(json.replace(/[\u0000-\u001f]/g, ' ')); } catch { continue; }
        const nodes = [data].flat().flatMap(node => [node, node?.['@graph'], node?.mainEntity]).flat();
        const recipe = nodes.find(node => [node?.['@type']].flat().includes('Recipe'));
        if (recipe) return recipe;
    }
}

// Il tipo si legge dal contenuto: quello dichiarato dal sito non basta.
function photoType(data) {
    if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
    if (data.subarray(0, 8).equals(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'))) return 'png';
    if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
}

async function readPhoto(link, limit = MAX_PHOTO, base) {
    const { data } = await fetchUrl(checkUrl(link, base), limit, 6000);
    const type = photoType(data);
    if (!type) throw new Error('Non è una foto');
    return `data:image/${type};base64,${data.toString('base64')}`;
}

async function firstPhoto(links, base) {
    for (const link of links.slice(0, 2)) {
        try { return await readPhoto(link, MAX_PHOTO, base); } catch { /* Si prova la successiva; senza foto la ricetta vale lo stesso. */ }
    }
}

async function readRecipe(link) {
    const { url, data } = await fetchUrl(checkUrl(link), MAX_PAGE, 12000);
    const html = data.toString('utf8');
    const recipe = findRecipe(html);
    const meta = /<meta[^>]{0,200}property=["']og:image["'][^>]{0,200}>/i.exec(html)?.[0];
    const links = [recipe?.image, plain(/content=["']([^"']{1,1000})/i.exec(meta || '')?.[1])].flat()
        .map(image => typeof image === 'string' ? image : image?.url || image?.contentUrl).filter(Boolean);
    const photo = await firstPhoto(links, url);
    const base = { url: url.href.slice(0, LIMITS.url), ...(photo && { photo }) };
    if (!recipe) return { ...base, title: plain(/<title[^>]{0,200}>([^<]{0,300})/i.exec(html)?.[1]).slice(0, LIMITS.title) };
    const servings = plain([recipe.recipeYield].flat().find(value => /\D/.test(value ?? '')) ?? [recipe.recipeYield].flat()[0]);
    return {
        ...base,
        title: plain(recipe.name).slice(0, LIMITS.title),
        servings: (/^\d+$/.test(servings) ? servings + ' porzioni' : servings).slice(0, LIMITS.servings),
        ingredients: [recipe.recipeIngredient ?? recipe.ingredients ?? []].flat().map(plain).filter(Boolean).join('\n').slice(0, LIMITS.ingredients),
        steps: instructions(recipe.recipeInstructions).join('\n').slice(0, LIMITS.steps)
    };
}

module.exports = { readRecipe, readPhoto, photoType, findRecipe, checkUrl, publicLookup, plain, instructions, LIMITS };
