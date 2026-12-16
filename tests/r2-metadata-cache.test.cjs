const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Run the actual R2 reader without starting the app or accessing a real bucket.
function loadReader(file, fetch) {
    const html = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
    const source = html.match(/^        async function r2GetObject\([\s\S]*?^        }/m);
    assert.ok(source, 'Missing r2GetObject in ' + file);
    return vm.runInNewContext(source[0] + '\nr2GetObject', {
        URL, Headers, fetch,
        appData: { settings: { r2Config: { endpoint: 'https://r2.invalid', bucketName: 'test' } } },
        sha256Hex: async () => '', getSignatureKey: async () => '', hmacHex: async () => ''
    });
}

for (const file of ['app/src/main/assets/www/index.html', 'docs/index.html']) {
    test(file + ' reads fresh metadata and ETag even with a warm HTTP cache', async () => {
        let remote = { books: ['first'] };
        const cached = JSON.stringify(remote);
        const read = loadReader(file, async (url, init) => {
            const request = new Request(url, init);
            const hit = request.cache === 'default';
            return new Response(hit ? cached : JSON.stringify(remote), {
                headers: { ETag: hit ? '"old"' : '"new"' }
            });
        });

        // Another device uploads a book while the first response is still fresh.
        remote = { books: ['first', 'second'] };
        assert.deepEqual(JSON.parse(await read('metadata.json')), remote);
        const snapshot = await read('metadata.json', { withMetadata: true });
        assert.deepEqual(JSON.parse(snapshot.data), remote);
        assert.equal(snapshot.etag, '"new"');
    });

    test(file + ' keeps default HTTP caching for PDFs', async () => {
        const read = loadReader(file, async (url, init) => {
            assert.equal(new Request(url, init).cache, 'default');
            return new Response('pdf');
        });
        assert.equal(await read('files/123.pdf'), 'pdf');
    });
}
