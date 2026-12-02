// Detecção de paredes robusta para escaneamentos reais (retas e curvas).
//
// 1. Grade de ocupação vertical: uma célula (3 cm) só é "parede" se tiver pontos em boa parte
//    da faixa de altura analisada (ex.: 0,3–2,2 m). Móveis, mato e objetos baixos ficam de fora.
// 2. Fechamento morfológico (junta as duas faces de uma parede fina) e remoção de manchas.
// 3. Esqueleto (Zhang-Suen) → grafo → ramos (eixos), podando espinhos curtos.
// 4. Cada ramo vira reta ou arco (ajuste com tolerância; divide no ponto de maior desvio se precisar)
//    e trechos vizinhos alinhados são unidos — "suaviza" o desenho.
// 5. Espessura pelos pontos reais: dois picos de distância = duas faces (espessura medida);
//    um pico = uma face (espessura padrão, eixo deslocado para o lado sem piso).
// 6. Ortogonalização, fusão colinear (atravessando janelas, não portas), cantos e altura medida.

import { joinCorners, dominantAngle } from "./walls.js";
import { circleFrom3, wallLength, wallPath } from "./wallgeom.js";

// ---------------------------------------------------------------------------
// Índice espacial simples (hash 2D) de pontos 3D
// ---------------------------------------------------------------------------
export function buildIndex(cloud, { cell = 0.25, maxPoints = 800000, zMin = -Infinity, zMax = Infinity } = {}) {
    const P = cloud.positions, n = cloud.count;
    const step = Math.max(1, Math.ceil(n / maxPoints));
    const xs = [], ys = [], zs = [];
    for (let i = 0; i < n; i += step) {
        const z = P[i * 3 + 2];
        if (z < zMin || z > zMax) continue;
        xs.push(P[i * 3]); ys.push(P[i * 3 + 1]); zs.push(z);
    }
    const X = Float32Array.from(xs), Y = Float32Array.from(ys), Z = Float32Array.from(zs);
    const map = new Map();
    const key = (ix, iy) => ix * 65536 + iy;
    for (let i = 0; i < X.length; i++) {
        const k = key(Math.floor(X[i] / cell) + 32768, Math.floor(Y[i] / cell) + 32768);
        let arr = map.get(k);
        if (!arr) map.set(k, (arr = []));
        arr.push(i);
    }
    return {
        X, Y, Z, cell,
        /** índices dos pontos a até `r` metros de (x, y) (aproximado por células) */
        near(x, y, r, out = []) {
            const i0 = Math.floor((x - r) / cell) + 32768, i1 = Math.floor((x + r) / cell) + 32768;
            const j0 = Math.floor((y - r) / cell) + 32768, j1 = Math.floor((y + r) / cell) + 32768;
            for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
                const arr = map.get(key(i, j));
                if (arr) for (const k of arr) out.push(k);
            }
            return out;
        }
    };
}

// ---------------------------------------------------------------------------
// Grade de ocupação
// ---------------------------------------------------------------------------
function occupancyGrid(cloud, { z0, z1, cell, bins = 8, minFill = 0.4 }) {
    const P = cloud.positions, n = cloud.count;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
        const z = P[i * 3 + 2];
        if (z < z0 || z > z1) continue;
        const x = P[i * 3], y = P[i * 3 + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return null;
    const pad = 6;
    let c = cell;
    while (((maxX - minX) / c + 2 * pad) * ((maxY - minY) / c + 2 * pad) > 24e6) c *= 1.25;
    const W = Math.ceil((maxX - minX) / c) + 2 * pad + 1, H = Math.ceil((maxY - minY) / c) + 2 * pad + 1;
    const mask = new Uint16Array(W * H), cnt = new Uint16Array(W * H);
    const bh = (z1 - z0) / bins;
    for (let i = 0; i < n; i++) {
        const z = P[i * 3 + 2];
        if (z < z0 || z > z1) continue;
        const gx = Math.floor((P[i * 3] - minX) / c) + pad, gy = Math.floor((P[i * 3 + 1] - minY) / c) + pad;
        const k = gy * W + gx;
        mask[k] |= 1 << Math.min(bins - 1, Math.floor((z - z0) / bh));
        if (cnt[k] < 65535) cnt[k]++;
    }
    const g = new Uint8Array(W * H);
    const need = Math.max(2, Math.ceil(bins * minFill));
    // máscara "solta": cada faixa de altura dilatada ~30 cm — pega muros inclinados/taludes,
    // cuja face anda na horizontal conforme sobe (não passam no teste vertical estrito)
    const rl = Math.max(1, Math.round(0.3 / c));
    const looseCount = new Uint8Array(W * H);
    for (let bi = 0; bi < bins; bi++) {
        const plane = new Uint8Array(W * H);
        for (let k = 0; k < W * H; k++) if (mask[k] & (1 << bi)) plane[k] = 1;
        const d = dilate(plane, W, H, rl);
        for (let k = 0; k < W * H; k++) looseCount[k] += d[k];
    }
    // ocupação vertical olhando também os vizinhos imediatos (paredes inclinadas/ruído de 1 célula)
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const k = y * W + x;
        if (!cnt[k]) continue;
        let m = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m |= mask[k + dy * W + dx];
        let bits = 0;
        for (let b = 0; b < bins; b++) if (m & (1 << b)) bits++;
        if (bits >= need) g[k] = 1;
    }
    // inclinadas: passam no teste solto, têm pontos e ficam longe das paredes verticais
    const nearStrict = dilate(g, W, H, rl);
    const loose = new Uint8Array(W * H);
    for (let k = 0; k < W * H; k++) if (cnt[k] >= 2 && !nearStrict[k] && looseCount[k] >= need + 1) loose[k] = 1;
    return { g, loose, W, H, cell: c, minX, minY, pad };
}

function dilate(src, W, H, r) {
    const tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
        let run = -1e9;
        for (let x = 0; x < W; x++) { if (src[y * W + x]) run = x; tmp[y * W + x] = x - run <= r ? 1 : 0; }
        run = 1e9;
        for (let x = W - 1; x >= 0; x--) { if (src[y * W + x]) run = x; if (run - x <= r) tmp[y * W + x] = 1; }
    }
    for (let x = 0; x < W; x++) {
        let run = -1e9;
        for (let y = 0; y < H; y++) { if (tmp[y * W + x]) run = y; out[y * W + x] = y - run <= r ? 1 : 0; }
        run = 1e9;
        for (let y = H - 1; y >= 0; y--) { if (tmp[y * W + x]) run = y; if (run - y <= r) out[y * W + x] = 1; }
    }
    return out;
}
function erode(src, W, H, r) {
    const inv = new Uint8Array(W * H);
    for (let i = 0; i < inv.length; i++) inv[i] = src[i] ? 0 : 1;
    const d = dilate(inv, W, H, r);
    for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1;
    return d;
}

function removeSmall(g, W, H, minCells) {
    const label = new Int32Array(W * H);
    let cur = 0;
    const stack = [];
    for (let k = 0; k < W * H; k++) {
        if (!g[k] || label[k]) continue;
        cur++;
        const comp = [k];
        label[k] = cur; stack.push(k);
        while (stack.length) {
            const q = stack.pop(), x = q % W, y = (q / W) | 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                const kk = yy * W + xx;
                if (g[kk] && !label[kk]) { label[kk] = cur; stack.push(kk); comp.push(kk); }
            }
        }
        if (comp.length < minCells) for (const q of comp) g[q] = 0;
    }
}

// ---------------------------------------------------------------------------
// Esqueleto e grafo
// ---------------------------------------------------------------------------
function zhangSuen(img, W, H) {
    const g = img.slice();
    const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : g[y * W + x]);
    let changed = true;
    const del = [];
    while (changed) {
        changed = false;
        for (let pass = 0; pass < 2; pass++) {
            del.length = 0;
            for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
                if (!g[y * W + x]) continue;
                const p2 = at(x, y - 1), p3 = at(x + 1, y - 1), p4 = at(x + 1, y), p5 = at(x + 1, y + 1);
                const p6 = at(x, y + 1), p7 = at(x - 1, y + 1), p8 = at(x - 1, y), p9 = at(x - 1, y - 1);
                const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
                if (B < 2 || B > 6) continue;
                const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
                let A = 0;
                for (let i = 0; i < 8; i++) if (!seq[i] && seq[i + 1]) A++;
                if (A !== 1) continue;
                if (pass === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
                del.push(y * W + x);
            }
            if (del.length) { changed = true; for (const k of del) g[k] = 0; }
        }
    }
    // remove "degraus" redundantes (pixel com exatamente dois vizinhos ortogonais em L)
    let again = true;
    while (again) {
        again = false;
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
            const k = y * W + x;
            if (!g[k]) continue;
            const n = g[k - W], e = g[k + 1], s = g[k + W], w = g[k - 1];
            const ne = g[k - W + 1], se = g[k + W + 1], sw = g[k + W - 1], nw = g[k - W - 1];
            const total = n + e + s + w + ne + se + sw + nw;
            if (total !== 2) continue;
            if ((n && e) || (e && s) || (s && w) || (w && n)) { g[k] = 0; again = true; }
        }
    }
    return g;
}

const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * Ramos do esqueleto como listas de células [x,y] (grade).
 * Nós pelo "número de cruzamentos" (transições 0→1 ao redor do pixel): 1 = ponta, ≥3 = junção.
 * É robusto ao serrilhado de linhas diagonais, onde contar vizinhos cria falsas junções.
 */
function traceBranches(sk, W, H) {
    const RING = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
    const on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && sk[y * W + x] === 1;
    const cross = new Map(), nbs = new Map();
    for (let k = 0; k < W * H; k++) {
        if (!sk[k]) continue;
        const x = k % W, y = (k / W) | 0;
        let cn = 0;
        const list = [];
        for (let i = 0; i < 8; i++) {
            const [dx, dy] = RING[i], [ex, ey] = RING[(i + 1) % 8];
            if (!on(x + dx, y + dy) && on(x + ex, y + ey)) cn++;
            if (on(x + dx, y + dy)) list.push((y + dy) * W + x + dx);
        }
        cross.set(k, list.length === 0 ? 0 : cn);
        nbs.set(k, list);
    }
    const isNode = (k) => cross.get(k) !== 2;
    const isEnd = (k) => cross.get(k) === 1;
    // agrupa nós vizinhos (junções "gordas")
    const cluster = new Map();
    let cid = 0;
    for (const [k] of cross) {
        if (!isNode(k) || cluster.has(k)) continue;
        cid++;
        const st = [k]; cluster.set(k, cid);
        while (st.length) { const q = st.pop(); for (const r of nbs.get(q)) if (isNode(r) && !cluster.has(r)) { cluster.set(r, cid); st.push(r); } }
    }
    const visited = new Set();
    const branches = [];
    const xy = (k) => [k % W, (k / W) | 0];
    const walk = (startNode, first) => {
        const chain = [startNode, first];
        const recent = new Set([startNode, first]);
        visited.add(first);
        let prev = startNode, cur = first;
        const sc = cluster.get(startNode);
        for (let guard = 0; guard < 1e6; guard++) {
            const cand = nbs.get(cur).filter((q) => !recent.has(q) && !(visited.has(q) && !isNode(q)));
            // chegou a um nó (de outro agrupamento, ou o mesmo depois de dar a volta)
            const node = cand.find((q) => isNode(q) && (cluster.get(q) !== sc || chain.length > 6));
            if (node !== undefined) { chain.push(node); return { chain, endFree: isEnd(node), startFree: isEnd(startNode) }; }
            const free = cand.filter((q) => !isNode(q));
            if (!free.length) break;
            const [px, py] = xy(prev);
            free.sort((p, q) => { const [ax, ay] = xy(p), [bx, by] = xy(q); return (Math.hypot(bx - px, by - py)) - (Math.hypot(ax - px, ay - py)); });
            prev = cur; cur = free[0];
            chain.push(cur); visited.add(cur); recent.add(cur);
            if (recent.size > 6) recent.delete(chain[chain.length - 7]);
        }
        return { chain, endFree: false, startFree: isEnd(startNode) };
    };
    for (const [k] of cross) {
        if (!isNode(k)) continue;
        for (const q of nbs.get(k)) if (!isNode(q) && !visited.has(q)) branches.push(walk(k, q));
    }
    // laços fechados sem nós
    for (const [k] of cross) {
        if (isNode(k) || visited.has(k)) continue;
        const [q] = nbs.get(k).filter((r) => !visited.has(r));
        visited.add(k);
        if (q !== undefined) { const b = walk(k, q); b.startFree = b.endFree = false; branches.push(b); }
    }
    return branches.map((b) => ({ cells: b.chain.map(xy), startFree: b.startFree, endFree: b.endFree }));
}

// ---------------------------------------------------------------------------
// Ajuste de retas e arcos
// ---------------------------------------------------------------------------
function fitLinePts(pts) {
    const n = pts.length;
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; }
    cx /= n; cy /= n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of pts) { const x = p[0] - cx, y = p[1] - cy; sxx += x * x; sxy += x * y; syy += y * y; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const d = [Math.cos(ang), Math.sin(ang)];
    let tmin = Infinity, tmax = -Infinity, maxDev = 0, sq = 0;
    for (const p of pts) {
        const t = (p[0] - cx) * d[0] + (p[1] - cy) * d[1];
        const e = -(p[0] - cx) * d[1] + (p[1] - cy) * d[0];
        tmin = Math.min(tmin, t); tmax = Math.max(tmax, t);
        maxDev = Math.max(maxDev, Math.abs(e)); sq += e * e;
    }
    // orienta do primeiro ao último ponto da cadeia
    const t0 = (pts[0][0] - cx) * d[0] + (pts[0][1] - cy) * d[1];
    const t1 = (pts[n - 1][0] - cx) * d[0] + (pts[n - 1][1] - cy) * d[1];
    const [ta, tb] = t0 <= t1 ? [tmin, tmax] : [tmax, tmin];
    return { a: [cx + d[0] * ta, cy + d[1] * ta], b: [cx + d[0] * tb, cy + d[1] * tb], maxDev, rms: Math.sqrt(sq / n), length: tmax - tmin };
}

/** Círculo por mínimos quadrados (Kåsa) + refinamento geométrico (Gauss-Newton). */
function fitCirclePts(pts) {
    const n = pts.length;
    let mx = 0, my = 0;
    for (const p of pts) { mx += p[0]; my += p[1]; }
    mx /= n; my /= n;
    let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const p of pts) {
        const u = p[0] - mx, v = p[1] - my;
        suu += u * u; suv += u * v; svv += v * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
    }
    const det = suu * svv - suv * suv;
    if (Math.abs(det) < 1e-12) return null;
    const bu = 0.5 * (suuu + suvv), bv = 0.5 * (svvv + svuu);
    let cx = (bu * svv - bv * suv) / det + mx, cy = (suu * bv - suv * bu) / det + my;
    let r = 0;
    for (const p of pts) r += Math.hypot(p[0] - cx, p[1] - cy);
    r /= n;
    for (let it = 0; it < 10; it++) {
        // Gauss-Newton em (cx, cy, r)
        let J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], g = [0, 0, 0];
        for (const p of pts) {
            const dx = p[0] - cx, dy = p[1] - cy, d = Math.hypot(dx, dy) || 1e-9;
            const res = d - r, j = [-dx / d, -dy / d, -1];
            for (let a = 0; a < 3; a++) { g[a] += j[a] * res; for (let b = 0; b < 3; b++) J[a][b] += j[a] * j[b]; }
        }
        const s = solve3(J, g.map((v) => -v));
        if (!s) break;
        cx += s[0]; cy += s[1]; r += s[2];
        if (Math.abs(s[0]) + Math.abs(s[1]) + Math.abs(s[2]) < 1e-7) break;
    }
    let maxDev = 0, sq = 0;
    for (const p of pts) { const e = Math.hypot(p[0] - cx, p[1] - cy) - r; maxDev = Math.max(maxDev, Math.abs(e)); sq += e * e; }
    return { c: [cx, cy], r, maxDev, rms: Math.sqrt(sq / n) };
}

function solve3(A, b) {
    const m = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < 3; c++) {
        let p = c;
        for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
        if (Math.abs(m[p][c]) < 1e-14) return null;
        [m[c], m[p]] = [m[p], m[c]];
        for (let r = 0; r < 3; r++) {
            if (r === c) continue;
            const f = m[r][c] / m[c][c];
            for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
        }
    }
    return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

function projectOnCircle(p, c, r) {
    const dx = p[0] - c[0], dy = p[1] - c[1], d = Math.hypot(dx, dy) || 1;
    return [c[0] + dx / d * r, c[1] + dy / d * r];
}

/**
 * Converte uma cadeia de pontos (eixo) em peças reta/arco.
 * tolLine/tolArc: desvio máximo aceito (m).
 */
function fitChain(pts, opt, out) {
    if (pts.length < 3) return;
    const span = Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]);
    const line = fitLinePts(pts);
    if (line.maxDev <= opt.tolLine) { if (line.length >= opt.minPiece) out.push({ kind: "line", a: line.a, b: line.b, pts }); return; }
    if (opt.curves && pts.length >= 8 && span >= opt.minArcLength) {
        const circ = fitCirclePts(pts);
        if (circ && circ.maxDev <= opt.tolArc && circ.r >= opt.minRadius && circ.r <= opt.maxRadius) {
            const a = projectOnCircle(pts[0], circ.c, circ.r), b = projectOnCircle(pts[pts.length - 1], circ.c, circ.r);
            const m = projectOnCircle(pts[Math.floor(pts.length / 2)], circ.c, circ.r);
            const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const sagitta = circ.r - Math.sqrt(Math.max(0, circ.r * circ.r - chord * chord / 4));
            if (sagitta >= opt.minSagitta) { out.push({ kind: "arc", a, b, m, pts }); return; }
        }
    }
    // cadeia fechada (laço): divide no ponto mais distante do início
    if (span < 0.3 * pts.length * opt.cellSize) {
        let far = 0, fd = -1;
        for (let i = 1; i < pts.length - 1; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
        if (far > 1 && far < pts.length - 2) { fitChain(pts.slice(0, far + 1), opt, out); fitChain(pts.slice(far), opt, out); }
        return;
    }
    // divide no ponto mais distante da corda
    const a = pts[0], b = pts[pts.length - 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1e-9;
    let worst = -1, wd = -1;
    for (let i = 1; i < pts.length - 1; i++) {
        const d = Math.abs(dy * (pts[i][0] - a[0]) - dx * (pts[i][1] - a[1])) / L;
        if (d > wd) { wd = d; worst = i; }
    }
    if (worst < 2 || worst > pts.length - 3) { // cadeia curta e torta: usa a corda
        if (span >= opt.minPiece) out.push({ kind: "line", a: a.slice(), b: b.slice(), pts });
        return;
    }
    fitChain(pts.slice(0, worst + 1), opt, out);
    fitChain(pts.slice(worst), opt, out);
}

/** Une peças consecutivas de um mesmo ramo que sejam quase colineares (ou mesmo círculo). */
function mergeSequential(pieces, opt) {
    const out = [];
    for (const p of pieces) {
        const prev = out[out.length - 1];
        if (prev && prev.kind === "line" && p.kind === "line") {
            const pts = prev.pts.concat(p.pts.slice(1));
            const f = fitLinePts(pts);
            if (f.maxDev <= opt.tolLine * 1.25) { out[out.length - 1] = { kind: "line", a: f.a, b: f.b, pts }; continue; }
        }
        if (prev && prev.kind === "arc" && p.kind === "arc") {
            const pts = prev.pts.concat(p.pts.slice(1));
            const c = fitCirclePts(pts);
            if (c && c.maxDev <= opt.tolArc * 1.25 && c.r >= opt.minRadius && c.r <= opt.maxRadius) {
                out[out.length - 1] = { kind: "arc", a: projectOnCircle(pts[0], c.c, c.r), b: projectOnCircle(pts[pts.length - 1], c.c, c.r), m: projectOnCircle(pts[Math.floor(pts.length / 2)], c.c, c.r), pts };
                continue;
            }
        }
        out.push(p);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Espessura e lado (pelos pontos reais)
// ---------------------------------------------------------------------------
function signedOffsets(piece, index, range) {
    const vals = [];
    const path = piece.kind === "arc" ? wallPath({ kind: "arc", a: piece.a, b: piece.b, m: piece.m }, 0.2) : [piece.a, piece.b];
    const circ = piece.kind === "arc" ? circleFrom3(piece.a, piece.m, piece.b) : null;
    // sinal: positivo à esquerda do sentido a→b (para o arco, relativo à normal local)
    const L = wallLength({ kind: piece.kind, a: piece.a, b: piece.b, m: piece.m });
    const samples = Math.max(2, Math.ceil(L / 0.2));
    const tmp = [];
    for (let s = 1; s < samples; s++) {
        const f = s / samples;
        if (f < 0.08 || f > 0.92) continue; // fora das pontas (cantos)
        const k = Math.min(path.length - 2, Math.floor(f * (path.length - 1)));
        const a = path[k], b = path[k + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        const u = [dx / l, dy / l], nrm = [-u[1], u[0]];
        const lf = f * (path.length - 1) - k;
        const c = [a[0] + dx * lf, a[1] + dy * lf];
        tmp.length = 0;
        index.near(c[0], c[1], range, tmp);
        for (const i of tmp) {
            const px = index.X[i] - c[0], py = index.Y[i] - c[1];
            const along = px * u[0] + py * u[1];
            if (Math.abs(along) > 0.1) continue;
            let off = px * nrm[0] + py * nrm[1];
            if (circ) { // distância radial com o mesmo sinal da normal esquerda
                const rr = Math.hypot(index.X[i] - circ.c[0], index.Y[i] - circ.c[1]) - circ.r;
                const toCenter = (circ.c[0] - c[0]) * nrm[0] + (circ.c[1] - c[1]) * nrm[1];
                off = toCenter > 0 ? -rr : rr;
            }
            if (Math.abs(off) <= range) vals.push(off);
        }
    }
    return vals;
}

/** Histograma 1 cm → faces. Retorna { paired, faces:[o1,o2] | [o], spread } */
function analyzeFaces(vals, range) {
    if (vals.length < 20) return null;
    const bin = 0.01, nb = Math.round(2 * range / bin) + 1;
    const h = new Float64Array(nb);
    for (const v of vals) h[Math.min(nb - 1, Math.max(0, Math.round((v + range) / bin)))]++;
    const s = new Float64Array(nb);
    for (let i = 0; i < nb; i++) { let a = 0, w = 0; for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < nb) { const wk = 3 - Math.abs(k); a += h[i + k] * wk; w += wk; } s[i] = a / w; }
    const max = Math.max(...s);
    const peaks = [];
    for (let i = 1; i < nb - 1; i++) if (s[i] >= s[i - 1] && s[i] > s[i + 1] && s[i] >= 0.22 * max) peaks.push(i);
    peaks.sort((a, b) => s[b] - s[a]);
    const at = (i) => i * bin - range;
    if (peaks.length >= 2) {
        const p1 = peaks[0];
        // segundo pico separado por um vale de verdade
        for (const p2 of peaks.slice(1)) {
            if (Math.abs(p2 - p1) * bin < 0.06) continue;
            const lo = Math.min(p1, p2), hi = Math.max(p1, p2);
            let valley = Infinity;
            for (let i = lo; i <= hi; i++) valley = Math.min(valley, s[i]);
            if (valley < 0.55 * Math.min(s[p1], s[p2])) return { paired: true, faces: [at(lo), at(hi)] };
        }
    }
    const sorted = vals.slice().sort((a, b) => a - b);
    return { paired: false, faces: [at(peaks[0] ?? Math.round(range / bin))], spread: sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)] };
}

function offsetPiece(piece, off) {
    if (Math.abs(off) < 1e-6) return piece;
    if (piece.kind === "line") {
        const dx = piece.b[0] - piece.a[0], dy = piece.b[1] - piece.a[1], l = Math.hypot(dx, dy) || 1;
        const n = [-dy / l * off, dx / l * off];
        return { ...piece, a: [piece.a[0] + n[0], piece.a[1] + n[1]], b: [piece.b[0] + n[0], piece.b[1] + n[1]] };
    }
    const circ = circleFrom3(piece.a, piece.m, piece.b);
    if (!circ) return piece;
    // normal esquerda no ponto médio aponta para o centro? então raio diminui com off > 0
    const path = wallPath({ kind: "arc", a: piece.a, b: piece.b, m: piece.m }, 0.2);
    const k = Math.floor(path.length / 2), u = [path[k + 1][0] - path[k - 1][0], path[k + 1][1] - path[k - 1][1]];
    const nrm = [-u[1], u[0]];
    const toCenter = (circ.c[0] - path[k][0]) * nrm[0] + (circ.c[1] - path[k][1]) * nrm[1];
    const r2 = circ.r + (toCenter > 0 ? -off : off);
    const mv = (p) => projectOnCircle(p, circ.c, r2);
    return { ...piece, a: mv(piece.a), b: mv(piece.b), m: mv(piece.m) };
}

// ---------------------------------------------------------------------------
// Pós-processamento de retas
// ---------------------------------------------------------------------------
function dirOf(w) { const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; }

function snapLines(walls, base, tolDeg) {
    const tol = tolDeg * Math.PI / 180;
    for (const w of walls) {
        if (w.kind !== "line") continue;
        const d = dirOf(w), ang = Math.atan2(d[1], d[0]);
        const q = Math.round((ang - base) / (Math.PI / 2));
        const diff = ang - base - q * Math.PI / 2;
        if (Math.abs(diff) > tol) continue;
        const t = base + q * Math.PI / 2, nd = [Math.cos(t), Math.sin(t)];
        const m = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], h = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) / 2;
        w.a = [m[0] - nd[0] * h, m[1] - nd[1] * h]; w.b = [m[0] + nd[0] * h, m[1] + nd[1] * h];
    }
}

/** Funde retas colineares; vãos com peitoril (pontos baixos) são janelas e são atravessados. */
function mergeCollinearLines(walls, { index, maxGap = 0.35, windowGap = 2.6, offsetTol = 0.06 }) {
    let list = walls.slice(), changed = true;
    const sillDensity = (a, b) => {
        if (!index) return 0;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L < 0.05) return 1e9;
        const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], tmp = [];
        let hits = 0;
        for (let s = 0.1; s < L - 0.05; s += 0.2) {
            const c = [a[0] + u[0] * s, a[1] + u[1] * s];
            tmp.length = 0; index.near(c[0], c[1], 0.15, tmp);
            for (const i of tmp) {
                const z = index.Z[i];
                if (z < 0.35 || z > 0.85) continue;
                const off = Math.abs(-(index.X[i] - c[0]) * u[1] + (index.Y[i] - c[1]) * u[0]);
                if (off < 0.12) { hits++; break; }
            }
        }
        return hits / Math.max(1, Math.floor((L - 0.15) / 0.2));
    };
    while (changed) {
        changed = false;
        outer: for (let i = 0; i < list.length; i++) {
            const A = list[i];
            if (A.kind !== "line") continue;
            for (let j = i + 1; j < list.length; j++) {
                const B = list[j];
                if (B.kind !== "line") continue;
                const da = dirOf(A), db = dirOf(B);
                if (Math.abs(da[0] * db[0] + da[1] * db[1]) < Math.cos(4 * Math.PI / 180)) continue;
                const off = (p) => Math.abs(-(p[0] - A.a[0]) * da[1] + (p[1] - A.a[1]) * da[0]);
                if (Math.max(off(B.a), off(B.b)) > offsetTol) continue;
                if (Math.abs(A.thickness - B.thickness) > 0.06 || Math.abs((A.lean || 0) - (B.lean || 0)) > 0.05) continue;
                const t = (p) => (p[0] - A.a[0]) * da[0] + (p[1] - A.a[1]) * da[1];
                const ta = [0, t(A.b)].sort((x, y) => x - y), tb = [t(B.a), t(B.b)].sort((x, y) => x - y);
                const gap = Math.max(ta[0], tb[0]) - Math.min(ta[1], tb[1]);
                if (gap > windowGap) continue;
                if (gap > maxGap) {
                    const g0 = Math.min(ta[1], tb[1]), g1 = Math.max(ta[0], tb[0]);
                    const p0 = [A.a[0] + da[0] * g0, A.a[1] + da[1] * g0], p1 = [A.a[0] + da[0] * g1, A.a[1] + da[1] * g1];
                    if (sillDensity(p0, p1) < 0.6) continue; // sem peitoril → porta/abertura: mantém o vão
                }
                const t0 = Math.min(ta[0], tb[0]), t1 = Math.max(ta[1], tb[1]);
                const LA = Math.hypot(A.b[0] - A.a[0], A.b[1] - A.a[1]), LB = Math.hypot(B.b[0] - B.a[0], B.b[1] - B.a[1]);
                // eixo médio ponderado pelo comprimento
                const nrm = [-da[1], da[0]];
                const sOff = ((-(B.a[0] - A.a[0]) * da[1] + (B.a[1] - A.a[1]) * da[0]) * LB) / (LA + LB);
                const base = [A.a[0] + nrm[0] * sOff, A.a[1] + nrm[1] * sOff];
                list[i] = {
                    ...A, a: [base[0] + da[0] * t0, base[1] + da[1] * t0], b: [base[0] + da[0] * t1, base[1] + da[1] * t1],
                    thickness: (A.thickness * LA + B.thickness * LB) / (LA + LB), paired: A.paired || B.paired
                };
                list.splice(j, 1);
                changed = true;
                break outer;
            }
        }
    }
    return list;
}

/** Duas peças paralelas próximas (faces de parede grossa vistas dos dois lados) → uma parede. */
function pairParallelFaces(pieces, { min = 0.07, max = 0.5 } = {}) {
    const used = new Set(), out = [];
    const lines = pieces.map((p, i) => ({ p, i })).filter((o) => o.p.kind === "line");
    lines.sort((x, y) => Math.hypot(y.p.b[0] - y.p.a[0], y.p.b[1] - y.p.a[1]) - Math.hypot(x.p.b[0] - x.p.a[0], x.p.b[1] - x.p.a[1]));
    for (const { p: A, i } of lines) {
        if (used.has(i)) continue;
        const da = dirOf(A), nA = [-da[1], da[0]], LA = Math.hypot(A.b[0] - A.a[0], A.b[1] - A.a[1]);
        const tA = (q) => (q[0] - A.a[0]) * da[0] + (q[1] - A.a[1]) * da[1];
        let best = null;
        for (const { p: B, i: j } of lines) {
            if (j === i || used.has(j)) continue;
            const db = dirOf(B);
            if (Math.abs(da[0] * db[0] + da[1] * db[1]) < Math.cos(5 * Math.PI / 180)) continue;
            const mid = [(B.a[0] + B.b[0]) / 2, (B.a[1] + B.b[1]) / 2];
            const dist = nA[0] * (mid[0] - A.a[0]) + nA[1] * (mid[1] - A.a[1]);
            if (Math.abs(dist) < min || Math.abs(dist) > max) continue;
            const tb = [tA(B.a), tA(B.b)].sort((x, y) => x - y);
            const overlap = Math.min(LA, tb[1]) - Math.max(0, tb[0]);
            if (overlap < 0.6 * Math.min(LA, tb[1] - tb[0])) continue;
            if (!best || overlap > best.overlap) best = { j, B, dist, tb, overlap };
        }
        if (best) {
            used.add(i); used.add(best.j);
            const t0 = Math.min(0, best.tb[0]), t1 = Math.max(LA, best.tb[1]), sh = best.dist / 2;
            out.push({ kind: "line", a: [A.a[0] + da[0] * t0 + nA[0] * sh, A.a[1] + da[1] * t0 + nA[1] * sh], b: [A.a[0] + da[0] * t1 + nA[0] * sh, A.a[1] + da[1] * t1 + nA[1] * sh], measuredThickness: Math.abs(best.dist), pts: A.pts.concat(best.B.pts) });
        }
    }
    pieces.forEach((p, i) => { if (!used.has(i)) out.push(p); });
    return out;
}

function floorSide(floorIdx, p, nrm) {
    if (!floorIdx) return 0;
    let left = 0, right = 0;
    const tmp = [];
    for (const s of [0.35, 0.6, 0.9]) {
        tmp.length = 0; floorIdx.near(p[0] + nrm[0] * s, p[1] + nrm[1] * s, 0.12, tmp); left += Math.min(tmp.length, 30);
        tmp.length = 0; floorIdx.near(p[0] - nrm[0] * s, p[1] - nrm[1] * s, 0.12, tmp); right += Math.min(tmp.length, 30);
    }
    if (left > right * 1.5 + 3) return 1;
    if (right > left * 1.5 + 3) return -1;
    return 0;
}

/**
 * Acompanha a face da parede subindo e descendo a partir da faixa analisada.
 * Retorna { offset0 (posição da face em z = 0, com sinal: + à esquerda), lean (m/m), top, samples }.
 */
function trackFace(piece, fullIdx, { zRef = 1.25, bin = 0.2, maxStep = 0.22 } = {}) {
    const path = wallPath({ kind: piece.kind, a: piece.a, b: piece.b, m: piece.m }, 0.2);
    const L = wallLength({ kind: piece.kind, a: piece.a, b: piece.b, m: piece.m });
    const nSt = Math.max(2, Math.min(60, Math.round(L / 0.5)));
    const samples = [], tops = [];
    const tmp = [];
    for (let s = 1; s < nSt; s++) {
        const f = s / nSt;
        if (f < 0.1 || f > 0.9) continue;
        const k = Math.min(path.length - 2, Math.floor(f * (path.length - 1)));
        const a = path[k], b = path[k + 1], lf = f * (path.length - 1) - k;
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        const u = [dx / l, dy / l], nrm = [-u[1], u[0]];
        const c = [a[0] + dx * lf, a[1] + dy * lf];
        tmp.length = 0;
        fullIdx.near(c[0], c[1], 3.0, tmp);
        // por faixa de altura: deslocamentos dos pontos que estão nesta "fatia" da parede
        const byBin = new Map();
        for (const i of tmp) {
            const px = fullIdx.X[i] - c[0], py = fullIdx.Y[i] - c[1];
            if (Math.abs(px * u[0] + py * u[1]) > 0.25) continue;
            const off = px * nrm[0] + py * nrm[1];
            if (Math.abs(off) > 3) continue;
            const bi = Math.floor(fullIdx.Z[i] / bin);
            let arr = byBin.get(bi); if (!arr) byBin.set(bi, (arr = [])); arr.push(off);
        }
        const median = (arr) => { arr.sort((x, y) => x - y); return arr[arr.length >> 1]; };
        const startBin = Math.floor(zRef / bin);
        let top = null;
        for (const dir of [1, -1]) {
            let prev = 0, misses = 0;
            for (let bi = dir === 1 ? startBin : startBin - 1; bi >= 0 && bi < 200 && misses < 2; bi += dir) {
                const cand = (byBin.get(bi) || []).filter((o) => Math.abs(o - prev) <= maxStep);
                if (cand.length < 3) { misses++; continue; }
                misses = 0;
                prev = median(cand);
                samples.push([(bi + 0.5) * bin, prev]);
                if (dir === 1) top = (bi + 1) * bin;
            }
        }
        if (top) tops.push(top);
    }
    if (samples.length < 6) return null;
    // reta robusta off(z) = o + k z
    let fit = linreg(samples);
    for (let it = 0; it < 2; it++) {
        const res = samples.map(([z, o]) => Math.abs(o - (fit.o + fit.k * z)));
        const sorted = res.slice().sort((x, y) => x - y), lim = Math.max(0.03, sorted[Math.floor(sorted.length * 0.8)] * 1.5);
        const kept = samples.filter((_, i) => res[i] <= lim);
        if (kept.length < 6) break;
        fit = linreg(kept);
    }
    tops.sort((x, y) => x - y);
    return { offset0: fit.o, lean: fit.k, top: tops.length ? tops[Math.floor(tops.length * 0.75)] : null, samples: samples.length };
}

function linreg(pts) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const n = pts.length, den = n * sxx - sx * sx;
    const k = Math.abs(den) < 1e-12 ? 0 : (n * sxy - sx * sy) / den;
    return { k, o: (sy - k * sx) / n };
}

function wallHeight(fullIdx, w, fallback) {
    const path = wallPath(w, 0.3), tmp = [], zs = [];
    const r = w.thickness / 2 + 0.08;
    for (let i = 0; i < path.length - 1; i++) {
        const a = path[i], b = path[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let s = 0; s <= L; s += 0.3) {
            const c = [a[0] + (b[0] - a[0]) * (s / (L || 1)), a[1] + (b[1] - a[1]) * (s / (L || 1))];
            tmp.length = 0; fullIdx.near(c[0], c[1], r, tmp);
            for (const k of tmp) if (Math.hypot(fullIdx.X[k] - c[0], fullIdx.Y[k] - c[1]) <= r) zs.push(fullIdx.Z[k]);
        }
    }
    if (zs.length < 30) return fallback;
    zs.sort((x, y) => x - y);
    const h = zs[Math.floor(zs.length * 0.98)];
    return Math.round(Math.max(1, Math.min(30, h)) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------
export const DEFAULTS = {
    z0: 0.3, z1: 2.2, cell: 0.03, bins: 8, minFill: 0.45, closeRadius: 0.09,
    minLength: 0.4, minPiece: 0.2, spur: 0.35, tolLine: 0.05, tolArc: 0.045, minArcLength: 1.2, minRadius: 0.8, maxRadius: 120, minSagitta: 0.07, minLean: 0.15,
    curves: true, inclined: true, orthogonal: true, orthoTol: 6, defaultThickness: 0.15, height: null, measureHeight: true
};

/**
 * Detecta paredes direto na nuvem nivelada (piso em z = 0).
 * @returns { walls, display (pontos XY da faixa 1,0–1,6 m para a planta), grid info, angle }
 */
export function detectWallsInCloud(cloud, options = {}) {
    const opt = { ...DEFAULTS, ...options };
    const occ = occupancyGrid(cloud, opt);
    if (!occ) return { walls: [], angle: 0, display: new Float32Array(0) };
    const { W, H, cell, minX, minY, pad } = occ;
    const r = Math.max(1, Math.round(opt.closeRadius / cell));
    if (opt.inclined) {
        const lz = erode(dilate(occ.loose, W, H, r), W, H, r);
        removeSmall(lz, W, H, Math.round((1.5 / cell) * 4)); // só manchas longas (≥ ~1,5 m)
        for (let k = 0; k < W * H; k++) if (lz[k]) occ.g[k] = 1;
    }
    let g = erode(dilate(occ.g, W, H, r), W, H, r);
    removeSmall(g, W, H, Math.round((opt.minLength / cell) * 2));
    const sk = zhangSuen(g, W, H);
    const branches = traceBranches(sk, W, H);
    const toWorld = ([x, y]) => [minX + (x - pad + 0.5) * cell, minY + (y - pad + 0.5) * cell];

    // poda de espinhos: ramos curtos com ponta livre
    const kept = branches.filter((b) => b.cells.length * cell >= opt.spur || !(b.startFree || b.endFree)).map((b) => b.cells);

    // peças reta/arco
    let pieces = [];
    for (const b of kept) {
        // suaviza a cadeia (média móvel) antes do ajuste: tira o serrilhado da grade
        const pts = b.map(toWorld);
        const sm = pts.map((p, i) => {
            if (i === 0 || i === pts.length - 1) return p;
            let sx = 0, sy = 0, n = 0;
            for (let k = -3; k <= 3; k++) { const q = pts[i + k]; if (q) { sx += q[0]; sy += q[1]; n++; } }
            return [sx / n, sy / n];
        });
        const local = [];
        fitChain(sm, { ...opt, cellSize: cell }, local);
        pieces.push(...mergeSequential(local, opt));
    }
    pieces = pieces.filter((p) => wallLength(p) >= opt.minLength * 0.5);

    // índices de pontos: faixa das paredes, piso e nuvem toda (altura)
    const bandIdx = buildIndex(cloud, { zMin: opt.z0, zMax: opt.z1, maxPoints: 600000 });
    const floorIdx = buildIndex(cloud, { zMin: -0.12, zMax: 0.12, maxPoints: 300000 });
    const fullIdx = buildIndex(cloud, { maxPoints: 600000 });

    // faces de parede grossa vistas dos dois lados
    pieces = pairParallelFaces(pieces);

    // espessura e posição pelas faces reais
    const walls = [];
    let cx = 0, cy = 0;
    for (let i = 0; i < floorIdx.X.length; i++) { cx += floorIdx.X[i]; cy += floorIdx.Y[i]; }
    const floorCenter = floorIdx.X.length ? [cx / floorIdx.X.length, cy / floorIdx.X.length] : null;
    for (const p of pieces) {
        let w = { kind: p.kind, a: p.a, b: p.b, ...(p.m ? { m: p.m } : {}), thickness: opt.defaultThickness, paired: false, lean: 0 };
        const tr = opt.inclined && !p.measuredThickness ? trackFace(p, fullIdx, { zRef: (opt.z0 + opt.z1) / 2 }) : null;
        if (tr && Math.abs(tr.lean) >= opt.minLean) {
            // muro inclinado / talude: uma face, acompanhada do pé ao topo
            const mid = wallPath(w, 0.2)[Math.floor(wallPath(w, 0.2).length / 2)];
            const pp = wallPath(w, 0.2), k = Math.floor(pp.length / 2);
            const d = pp.length > 2 ? dirOf({ a: pp[k - 1], b: pp[k + 1] }) : dirOf(w);
            const nrm = [-d[1], d[0]];
            let side = floorSide(floorIdx, mid, nrm);
            if (!side) side = -Math.sign(tr.lean) || 1; // o piso fica do lado para onde a face "deita"
            w = offsetPiece(w, tr.offset0 - side * opt.defaultThickness / 2);
            w.lean = Math.round(tr.lean * 1000) / 1000;
            w.thickness = opt.defaultThickness;
            w.inclined = true;
            if (tr.top) w.trackedTop = tr.top;
            walls.push(w);
            continue;
        }
        if (tr?.top) w.trackedTop = tr.top;
        if (p.measuredThickness) {
            w.thickness = clampT(p.measuredThickness); w.paired = true;
        } else {
            const vals = signedOffsets(p, bandIdx, 0.35);
            const fa = analyzeFaces(vals, 0.35);
            if (fa?.paired) {
                const t = fa.faces[1] - fa.faces[0];
                w = offsetPiece(w, (fa.faces[0] + fa.faces[1]) / 2);
                w.thickness = clampT(t); w.paired = true;
            } else {
                const face = fa ? fa.faces[0] : 0;
                const mid = wallPath(w, 0.2)[Math.floor(wallPath(w, 0.2).length / 2)];
                const d = p.kind === "line" ? dirOf(w) : (() => { const pp = wallPath(w, 0.2), k = Math.floor(pp.length / 2); return dirOf({ a: pp[k - 1], b: pp[k + 1] }); })();
                const nrm = [-d[1], d[0]];
                let side = floorSide(floorIdx, mid, nrm); // +1: piso à esquerda
                if (!side && floorCenter) side = Math.sign(nrm[0] * (floorCenter[0] - mid[0]) + nrm[1] * (floorCenter[1] - mid[1])) || 1;
                w = offsetPiece(w, face - side * opt.defaultThickness / 2);
                w.thickness = opt.defaultThickness;
            }
        }
        walls.push(w);
    }

    // ortogonaliza, une colineares, fecha cantos
    const lines = walls.filter((w) => w.kind === "line");
    const angle = lines.length ? dominantAngle(lines.map((w) => ({ d: dirOf(w), length: Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) }))) : 0;
    if (opt.orthogonal) snapLines(walls, angle, opt.orthoTol);
    let result = mergeCollinearLines(walls, { index: fullIdx });
    const lineWalls = joinCorners(result.filter((w) => w.kind === "line"), { reach: 0.5 });
    const arcs = result.filter((w) => w.kind === "arc");
    // pontas de arco grudam na ponta de reta mais próxima (até 40 cm)
    for (const arc of arcs) for (const end of ["a", "b"]) {
        let best = null, bd = 0.4;
        for (const l of lineWalls) for (const e of ["a", "b"]) {
            const d = Math.hypot(l[e][0] - arc[end][0], l[e][1] - arc[end][1]);
            if (d < bd) { bd = d; best = l[e]; }
        }
        if (best) arc[end] = best.slice();
    }
    result = lineWalls.concat(arcs).filter((w) => wallLength(w) >= opt.minLength);
    result.forEach((w, i) => {
        w.id = `P${String(i + 1).padStart(2, "0")}`;
        w.thickness = Math.round(w.thickness * 100) / 100;
        const measured = opt.measureHeight ? (w.trackedTop ? Math.round(w.trackedTop * 100) / 100 : wallHeight(fullIdx, w, opt.height || 2.8)) : null;
        w.height = measured || opt.height || 2.8;
        delete w.trackedTop;
    });

    // pontos para desenhar a planta (faixa 1,0–1,6 m, até 250 mil)
    const disp = [];
    const P = cloud.positions, step = Math.max(1, Math.ceil(cloud.count / 1500000));
    for (let i = 0; i < cloud.count; i += step) { const z = P[i * 3 + 2]; if (z >= 1.0 && z <= 1.6) disp.push(P[i * 3], P[i * 3 + 1]); }
    let display = Float32Array.from(disp);
    if (display.length > 500000) { const s = Math.ceil(display.length / 500000 / 2) * 2; display = display.filter((_, i) => (i % s) < 2); }

    return { walls: result, angle, display, cell, skeletonBranches: kept.length };
}

function clampT(t) { return Math.max(0.05, Math.min(0.8, t)); }
