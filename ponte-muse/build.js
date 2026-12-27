// La chiave viene dalla variabile CHIAVE_PONTE del progetto Vercel e resta la stessa a ogni pubblicazione.
// Senza variabile nasce qui e cambia ogni volta: Muse va ricollegata.
const fs = require('fs');
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
if (!host) throw new Error('Manca VERCEL_PROJECT_PRODUCTION_URL');
const crypto = require('crypto');
const secret = process.env.CHIAVE_PONTE || '';
if (secret && secret.length < 32) throw new Error('CHIAVE_PONTE deve avere almeno 32 caratteri');
console.log(secret ? 'Chiave fissa' : 'Chiave nuova: Muse va ricollegata');
const out = '.vercel/output/functions/index.func';
fs.mkdirSync(out, { recursive: true });
for (const file of ['index.js', 'ricetta.js']) fs.copyFileSync(file, out + '/' + file);
fs.writeFileSync(out + '/config.json', JSON.stringify({
    issuer: 'https://' + host,
    key: (secret ? crypto.scryptSync(secret, 'lista-spesa-muse', 32) : crypto.randomBytes(32)).toString('base64')
}));
fs.writeFileSync(out + '/.vc-config.json', JSON.stringify({
    runtime: 'nodejs22.x', handler: 'index.js', launcherType: 'Nodejs', shouldAddHelpers: false, regions: ['fra1'], maxDuration: 30
}));
fs.writeFileSync('.vercel/output/config.json', JSON.stringify({ version: 3, routes: [{ src: '/.*', dest: '/index' }] }));
