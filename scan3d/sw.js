// Service worker do Scan3D: deixa o app funcionando sem internet (obra sem sinal).
// Escopo: só /scan3d/ — não interfere no viewer, nas APIs nem no login do resto do site.
//
// Estratégia:
// - arquivos do /scan3d/: rede primeiro (sempre a versão mais nova quando há sinal),
//   com o cache como reserva offline. Assim não é preciso lembrar de mudar a versão a cada deploy;
// - three.js do CDN (URL com versão fixa): cache primeiro.
// Mude CACHE_VERSION só se quiser forçar a limpeza completa do cache nos aparelhos.

const CACHE_VERSION = "scan3d-v2";
const THREE = "https://cdn.jsdelivr.net/npm/three@0.170.0/";

const PRECACHE = [
    "/scan3d/",
    "/scan3d/style.css",
    "/scan3d/app.js",
    "/scan3d/viewer3d.js",
    "/scan3d/plan2d.js",
    "/scan3d/pwa.js",
    "/scan3d/core/parsers.js",
    "/scan3d/core/process.js",
    "/scan3d/core/walls.js",
    "/scan3d/core/exporters.js",
    "/scan3d/core/ifc-writer.js",
    "/scan3d/core/walls-grid.js",
    "/scan3d/core/wallgeom.js",
    "/scan3d/core/surface.js",
    "/scan3d/vendor/xkt-points.js",
    "/scan3d/manifest.webmanifest",
    "/scan3d/icons/apple-touch-icon.png",
    "/scan3d/icons/icon-192.png",
    "/scan3d/icons/favicon-32.png",
    `${THREE}build/three.module.js`,
    `${THREE}examples/jsm/controls/OrbitControls.js`
];

self.addEventListener("install", (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_VERSION);
        await Promise.all(PRECACHE.map(async (url) => {
            try {
                const res = await fetch(url, { cache: "no-cache" });
                if (res.ok) await cache.put(url, res);
            } catch { /* segue sem esse arquivo */ }
        }));
        await self.skipWaiting();
    })());
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        for (const key of await caches.keys()) if (key.startsWith("scan3d-") && key !== CACHE_VERSION) await caches.delete(key);
        await self.clients.claim();
    })());
});

function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("timeout")), ms);
        promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
}

async function networkFirst(request) {
    const cache = await caches.open(CACHE_VERSION);
    try {
        const res = await withTimeout(fetch(request), 4000);
        if (res.ok) cache.put(request, res.clone());
        return res;
    } catch (err) {
        const hit = await cache.match(request, { ignoreSearch: true });
        if (hit) return hit;
        if (request.mode === "navigate") {
            const page = await cache.match("/scan3d/");
            if (page) return page;
        }
        throw err;
    }
}

async function cacheFirst(request) {
    const cache = await caches.open(CACHE_VERSION);
    const hit = await cache.match(request);
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
}

self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin === self.location.origin && url.pathname.startsWith("/scan3d")) {
        event.respondWith(networkFirst(request));
    } else if (request.url.startsWith(THREE)) {
        event.respondWith(cacheFirst(request));
    }
    // qualquer outra requisição segue direto para a rede
});
