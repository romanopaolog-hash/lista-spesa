// La chiave nasce qui, su Vercel, e non esce dal progetto.
// Ogni nuova pubblicazione la cambia: Muse va ricollegata.
const fs = require('fs');
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
if (!host) throw new Error('Manca VERCEL_PROJECT_PRODUCTION_URL');
const out = '.vercel/output/functions/index.func';
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync('index.js', out + '/index.js');
fs.writeFileSync(out + '/config.json', JSON.stringify({
    issuer: 'https://' + host,
    key: require('crypto').randomBytes(32).toString('base64')
}));
fs.writeFileSync(out + '/.vc-config.json', JSON.stringify({
    runtime: 'nodejs22.x', handler: 'index.js', launcherType: 'Nodejs', shouldAddHelpers: false, regions: ['fra1'], maxDuration: 20
}));
fs.writeFileSync('.vercel/output/config.json', JSON.stringify({ version: 3, routes: [{ src: '/.*', dest: '/index' }] }));
