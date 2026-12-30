import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const swCode = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const ORIGIN = 'https://app.test';

function normalize(input, ignoreSearch) {
  let raw = input;
  if (input && typeof input === 'object' && input.url) raw = input.url;
  const url = new URL(String(raw), ORIGIN + '/');
  if (ignoreSearch) url.search = '';
  return url.href;
}

function makeResponse(body, status = 200, statusText = 'OK') {
  return new Response(body, { status, statusText });
}

function createHarness({ fetchImpl, seed = {} } = {}) {
  const listeners = {};
  const stores = new Map();
  const skipped = [];

  function ensureStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  }

  for (const [cacheName, entries] of Object.entries(seed)) {
    const store = ensureStore(cacheName);
    for (const [url, response] of Object.entries(entries)) {
      store.set(normalize(url, false), response);
    }
  }

  const caches = {
    async open(name) {
      const store = ensureStore(name);
      return {
        async put(request, response) {
          store.set(normalize(request, false), response);
        },
        async add(request) {
          const response = await fetchImpl(normalize(request, false));
          store.set(normalize(request, false), response);
        },
        async match(request, options = {}) {
          return store.get(normalize(request, Boolean(options.ignoreSearch))) || undefined;
        }
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name) {
      return stores.delete(name);
    },
    async match(request, options = {}) {
      const ignoreSearch = Boolean(options.ignoreSearch);
      const wanted = normalize(request, ignoreSearch);
      for (const store of stores.values()) {
        for (const [key, response] of store.entries()) {
          const normalizedKey = ignoreSearch ? key.split('?')[0] : key;
          if (normalizedKey === wanted) return response;
        }
      }
      return undefined;
    }
  };

  const self = {
    location: new URL('/sw.js', ORIGIN + '/'),
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    skipWaiting() {
      skipped.push(true);
      return Promise.resolve();
    },
    clients: { claim() { return Promise.resolve(); } }
  };

  const context = vm.createContext({
    self,
    caches,
    fetch: fetchImpl,
    Response,
    Request,
    URL,
    setTimeout,
    clearTimeout,
    console
  });
  new vm.Script(swCode, { filename: 'sw.js' }).runInNewContext(context);

  function fetchEvent(request) {
    let respondPromise = null;
    const waits = [];
    const event = {
      request,
      respondWith(promise) {
        respondPromise = Promise.resolve(promise);
      },
      waitUntil(promise) {
        waits.push(Promise.resolve(promise));
      }
    };
    return {
      event,
      async response() {
        return respondPromise;
      },
      async settle() {
        if (respondPromise) await respondPromise.catch(() => {});
        await Promise.allSettled(waits);
        return respondPromise ? await respondPromise : null;
      }
    };
  }

  return { listeners, stores, skipped, fetchEvent };
}

function request(url, mode = 'cors') {
  return { url, method: 'GET', mode };
}

test('sw.js instala offline.html e fontes locais no APP_SHELL', () => {
  assert.match(swCode, /\.\/offline\.html/);
  assert.match(swCode, /\.\/fonts\/fonts\.css/);
  assert.match(swCode, /\.\/fonts\/plus-jakarta-sans-latin\.woff2/);
  assert.doesNotMatch(swCode, /\.then\(\(\) => self\.skipWaiting\(\)\)/);
});

test('SKIP_WAITING só ativa a nova versão quando solicitado pela página', () => {
  const h = createHarness({ fetchImpl: async () => makeResponse('ok') });
  assert.equal(typeof h.listeners.message, 'function');
  h.listeners.message({ data: { type: 'OUTRO' } });
  assert.equal(h.skipped.length, 0);
  h.listeners.message({ data: { type: 'SKIP_WAITING' } });
  assert.equal(h.skipped.length, 1);
});

test('rede responde e atualiza o cache em requisição do mesmo domínio', async () => {
  const h = createHarness({ fetchImpl: async () => makeResponse('conteudo-novo') });
  const fe = h.fetchEvent(request(ORIGIN + '/index.html', 'navigate'));
  h.listeners.fetch(fe.event);
  const res = await fe.settle();
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'conteudo-novo');
  const cached = [...h.stores.values()].flatMap((store) => [...store.keys()]);
  assert.ok(cached.some((u) => u.endsWith('/index.html')));
});

test('navegação offline sem cache cai para offline.html', async () => {
  const h = createHarness({
    fetchImpl: async () => { throw new Error('offline'); },
    seed: {
      precache: {
        './offline.html': makeResponse('<h1>Sem conexão</h1>', 200, 'OK')
      }
    }
  });
  const fe = h.fetchEvent(request(ORIGIN + '/rota-desconhecida', 'navigate'));
  h.listeners.fetch(fe.event);
  const res = await fe.settle();
  assert.ok(res);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Sem conexão/);
});

test('navegação offline com index em cache usa index.html', async () => {
  const h = createHarness({
    fetchImpl: async () => { throw new Error('offline'); },
    seed: {
      precache: {
        './index.html': makeResponse('index-cacheado', 200, 'OK'),
        './offline.html': makeResponse('offline', 200, 'OK')
      }
    }
  });
  const fe = h.fetchEvent(request(ORIGIN + '/?view=inventory', 'navigate'));
  h.listeners.fetch(fe.event);
  const res = await fe.settle();
  assert.equal(await res.text(), 'index-cacheado');
});

test('requisição comum offline sem cache retorna 503', async () => {
  const h = createHarness({ fetchImpl: async () => { throw new Error('offline'); } });
  const fe = h.fetchEvent(request(ORIGIN + '/nao-cacheado.js'));
  h.listeners.fetch(fe.event);
  const res = await fe.settle();
  assert.equal(res.status, 503);
});

test('APIs externas e Supabase não são interceptadas pelo service worker', () => {
  const h = createHarness({ fetchImpl: async () => makeResponse('api') });
  const supabaseReq = h.fetchEvent(request('https://sowiybqammlsiyyqtvyt.supabase.co/rest/v1/rpc/voith_load_state'));
  h.listeners.fetch(supabaseReq.event);
  assert.equal(h.listeners.fetch, h.listeners.fetch);
  assert.equal(supabaseReq.event.respondWith.length, 1);

  let responded = false;
  const event = {
    request: request('https://sowiybqammlsiyyqtvyt.supabase.co/rest/v1/voith_instrument_requests'),
    respondWith() { responded = true; },
    waitUntil() {}
  };
  h.listeners.fetch(event);
  assert.equal(responded, false);
});
