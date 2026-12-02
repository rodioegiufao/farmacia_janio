// Detecção de paredes em planta a partir de uma fatia horizontal da nuvem (pontos XY).
// Saída: segmentos de eixo de parede { id, a:[x,y], b:[x,y], thickness, height, paired }.
// Também calcula o contorno do ambiente (piso) para IfcSlab/IfcSpace.

function makeRng(seed = 424242) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Reduz pontos 2D a uma grade (um ponto por célula) — deixa o RANSAC independente da densidade. */
export function gridReduce(xy, cell = 0.02) {
    const seen = new Set(), out = [];
    const inv = 1 / cell;
    for (let i = 0; i < xy.length; i += 2) {
        const k = Math.floor(xy[i] * inv) * 1048576 + Math.floor(xy[i + 1] * inv);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(xy[i], xy[i + 1]);
    }
    return Float32Array.from(out);
}

/** Reta por mínimos quadrados totais (PCA 2D). */
function fitLine(pts) {
    const n = pts.length / 2;
    let cx = 0, cy = 0;
    for (let i = 0; i < n; i++) { cx += pts[i * 2]; cy += pts[i * 2 + 1]; }
    cx /= n; cy /= n;
    let sxx = 0, sxy = 0, syy = 0;
    for (let i = 0; i < n; i++) { const x = pts[i * 2] - cx, y = pts[i * 2 + 1] - cy; sxx += x * x; sxy += x * y; syy += y * y; }
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { c: [cx, cy], d: [Math.cos(angle), Math.sin(angle)] };
}

/**
 * Encontra segmentos de face de parede por RANSAC iterativo.
 * @returns [{ a, b, c, d, n: pontos, length }]
 */
export function detectLineSegments(xyIn, {
    cell = 0.02, tolerance = 0.03, iterations = 500, minLength = 0.4, maxGap = 0.3,
    minDensity = 12, maxLines = 80, sampleScore = 3000
} = {}) {
    let P = gridReduce(xyIn, cell);
    const rand = makeRng();
    const segments = [];
    let misses = 0;
    for (let line = 0; line < maxLines && P.length / 2 > 20 && misses < 8; line++) {
        const n = P.length / 2;
        const scoreStep = Math.max(1, Math.floor(n / sampleScore));
        let best = null, bestScore = 0;
        for (let it = 0; it < iterations; it++) {
            const i = Math.floor(rand() * n);
            // segundo ponto próximo: retas locais são muito mais prováveis de serem paredes
            let j = -1;
            for (let tries = 0; tries < 12; tries++) {
                const k = Math.floor(rand() * n);
                const dist = Math.hypot(P[k * 2] - P[i * 2], P[k * 2 + 1] - P[i * 2 + 1]);
                if (dist > 0.15 && dist < 2.5) { j = k; break; }
            }
            if (j < 0) continue;
            let dx = P[j * 2] - P[i * 2], dy = P[j * 2 + 1] - P[i * 2 + 1];
            const len = Math.hypot(dx, dy);
            dx /= len; dy /= len;
            const nx = -dy, ny = dx, c = -(nx * P[i * 2] + ny * P[i * 2 + 1]);
            let score = 0;
            for (let k = 0; k < n; k += scoreStep) if (Math.abs(nx * P[k * 2] + ny * P[k * 2 + 1] + c) < tolerance) score++;
            if (score > bestScore) { bestScore = score; best = { nx, ny, c }; }
        }
        if (!best) break;
        // inliers completos + refino
        let inl = [];
        for (let k = 0; k < n; k++) if (Math.abs(best.nx * P[k * 2] + best.ny * P[k * 2 + 1] + best.c) < tolerance) inl.push(k);
        if (inl.length < 10) break;
        const pts = new Float32Array(inl.length * 2);
        inl.forEach((k, m) => { pts[m * 2] = P[k * 2]; pts[m * 2 + 1] = P[k * 2 + 1]; });
        const fit = fitLine(pts);
        const nx = -fit.d[1], ny = fit.d[0], c = -(nx * fit.c[0] + ny * fit.c[1]);
        inl = [];
        for (let k = 0; k < n; k++) if (Math.abs(nx * P[k * 2] + ny * P[k * 2 + 1] + c) < tolerance) inl.push(k);
        // projeta e quebra em trechos contínuos
        const proj = inl.map((k) => ({ k, t: (P[k * 2] - fit.c[0]) * fit.d[0] + (P[k * 2 + 1] - fit.c[1]) * fit.d[1] })).sort((a, b) => a.t - b.t);
        const remove = new Set();
        let start = 0, found = 0;
        for (let m = 1; m <= proj.length; m++) {
            if (m === proj.length || proj[m].t - proj[m - 1].t > maxGap) {
                const t0 = proj[start].t, t1 = proj[m - 1].t, count = m - start;
                const length = t1 - t0;
                if (length >= minLength && count / Math.max(length, 1e-6) >= minDensity * (0.02 / cell)) {
                    const a = [fit.c[0] + fit.d[0] * t0, fit.c[1] + fit.d[1] * t0];
                    const b = [fit.c[0] + fit.d[0] * t1, fit.c[1] + fit.d[1] * t1];
                    segments.push({ a, b, d: fit.d.slice(), length, n: count });
                    found++;
                    for (let q = start; q < m; q++) remove.add(proj[q].k);
                }
                start = m;
            }
        }
        if (!found) {
            misses++;
            // retira os pontos do melhor candidato mesmo assim, para não insistir nele
            for (const q of proj) remove.add(q.k);
        } else misses = 0;
        const rest = [];
        for (let k = 0; k < n; k++) if (!remove.has(k)) rest.push(P[k * 2], P[k * 2 + 1]);
        P = Float32Array.from(rest);
    }
    return segments;
}

const angleOf = (d) => Math.atan2(d[1], d[0]);

/** Direção dominante das paredes (radianos, em [-45°, 45°)), média circular ponderada pelo comprimento. */
export function dominantAngle(segments) {
    let sx = 0, sy = 0;
    for (const s of segments) { const a = angleOf(s.d) * 4; sx += Math.cos(a) * s.length; sy += Math.sin(a) * s.length; }
    if (!sx && !sy) return 0;
    return Math.atan2(sy, sx) / 4;
}

function unitDir(a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; }

/** Ajusta segmentos quase ortogonais (até `tolDeg`) ao eixo dominante, girando no ponto médio. */
export function snapOrthogonal(segments, base = dominantAngle(segments), tolDeg = 6) {
    const tol = tolDeg * Math.PI / 180;
    return segments.map((s) => {
        const ang = angleOf(unitDir(s.a, s.b));
        const rel = ang - base;
        const q = Math.round(rel / (Math.PI / 2));
        const diff = rel - q * Math.PI / 2;
        if (Math.abs(diff) > tol) return s;
        const target = base + q * Math.PI / 2;
        const m = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2];
        const half = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) / 2;
        const d = [Math.cos(target), Math.sin(target)];
        return { ...s, a: [m[0] - d[0] * half, m[1] - d[1] * half], b: [m[0] + d[0] * half, m[1] + d[1] * half], d };
    });
}

/** Junta segmentos colineares próximos (mesma reta, distância entre pontas ≤ gap). */
export function mergeCollinear(segments, { angleDeg = 3, offset = 0.04, gap = 0.3 } = {}) {
    const cosTol = Math.cos(angleDeg * Math.PI / 180);
    let list = segments.map((s) => ({ ...s }));
    let changed = true;
    while (changed) {
        changed = false;
        outer: for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const A = list[i], B = list[j];
                const da = unitDir(A.a, A.b), db = unitDir(B.a, B.b);
                if (Math.abs(da[0] * db[0] + da[1] * db[1]) < cosTol) continue;
                const nx = -da[1], ny = da[0];
                const off = Math.abs(nx * (B.a[0] - A.a[0]) + ny * (B.a[1] - A.a[1]));
                const off2 = Math.abs(nx * (B.b[0] - A.a[0]) + ny * (B.b[1] - A.a[1]));
                if (Math.max(off, off2) > offset) continue;
                const t = (p) => (p[0] - A.a[0]) * da[0] + (p[1] - A.a[1]) * da[1];
                const ta = [0, t(A.b)].sort((x, y) => x - y), tb = [t(B.a), t(B.b)].sort((x, y) => x - y);
                const g = Math.max(ta[0], tb[0]) - Math.min(ta[1], tb[1]);
                if (g > gap) continue;
                const t0 = Math.min(ta[0], tb[0]), t1 = Math.max(ta[1], tb[1]);
                const w = (A.n || 1) + (B.n || 1);
                list[i] = { ...A, a: [A.a[0] + da[0] * t0, A.a[1] + da[1] * t0], b: [A.a[0] + da[0] * t1, A.a[1] + da[1] * t1], d: da, length: t1 - t0, n: w };
                list.splice(j, 1);
                changed = true;
                break outer;
            }
        }
    }
    return list;
}

/**
 * Converte faces detectadas em eixos de parede.
 * - Duas faces paralelas a 5–40 cm, com sobreposição → uma parede com espessura medida.
 * - Face isolada (parede de fachada vista só por dentro) → eixo deslocado meia espessura
 *   para o lado oposto ao interior (centro da nuvem), mantendo a face interna onde foi medida.
 */
export function facesToWalls(faces, { interior = [0, 0], defaultThickness = 0.15, minPair = 0.05, maxPair = 0.4, height = 2.8 } = {}) {
    const used = new Set(), walls = [];
    const cosTol = Math.cos(4 * Math.PI / 180);
    const order = faces.map((_, i) => i).sort((i, j) => faces[j].length - faces[i].length);
    for (const i of order) {
        if (used.has(i)) continue;
        const A = faces[i], da = unitDir(A.a, A.b), nA = [-da[1], da[0]];
        const tA = (p) => (p[0] - A.a[0]) * da[0] + (p[1] - A.a[1]) * da[1];
        let bestJ = -1, bestScore = 0, bestDist = 0;
        for (const j of order) {
            if (j === i || used.has(j)) continue;
            const B = faces[j], db = unitDir(B.a, B.b);
            if (Math.abs(da[0] * db[0] + da[1] * db[1]) < cosTol) continue;
            const mid = [(B.a[0] + B.b[0]) / 2, (B.a[1] + B.b[1]) / 2];
            const dist = nA[0] * (mid[0] - A.a[0]) + nA[1] * (mid[1] - A.a[1]);
            if (Math.abs(dist) < minPair || Math.abs(dist) > maxPair) continue;
            const tb = [tA(B.a), tA(B.b)].sort((x, y) => x - y);
            const overlap = Math.min(A.length, tb[1]) - Math.max(0, tb[0]);
            const shorter = Math.min(A.length, tb[1] - tb[0]);
            if (overlap < 0.5 * shorter) continue;
            const score = overlap / Math.abs(dist);
            if (score > bestScore) { bestScore = score; bestJ = j; bestDist = dist; }
        }
        if (bestJ >= 0) {
            const B = faces[bestJ];
            used.add(i); used.add(bestJ);
            const tb = [tA(B.a), tA(B.b)].sort((x, y) => x - y);
            const t0 = Math.min(0, tb[0]), t1 = Math.max(A.length, tb[1]);
            const shift = bestDist / 2;
            const p0 = [A.a[0] + da[0] * t0 + nA[0] * shift, A.a[1] + da[1] * t0 + nA[1] * shift];
            const p1 = [A.a[0] + da[0] * t1 + nA[0] * shift, A.a[1] + da[1] * t1 + nA[1] * shift];
            walls.push({ a: p0, b: p1, thickness: round3(Math.abs(bestDist)), height, paired: true });
        } else {
            used.add(i);
            const mid = [(A.a[0] + A.b[0]) / 2, (A.a[1] + A.b[1]) / 2];
            const side = Math.sign(nA[0] * (interior[0] - mid[0]) + nA[1] * (interior[1] - mid[1])) || 1;
            const shift = -side * defaultThickness / 2; // para fora do ambiente
            walls.push({
                a: [A.a[0] + nA[0] * shift, A.a[1] + nA[1] * shift],
                b: [A.b[0] + nA[0] * shift, A.b[1] + nA[1] * shift],
                thickness: defaultThickness, height, paired: false
            });
        }
    }
    return walls;
}

function round3(v) { return Math.round(v * 1000) / 1000; }

/** Interseção das retas suporte de dois segmentos (ou null se paralelas). */
function lineIntersection(a1, b1, a2, b2) {
    const d1 = [b1[0] - a1[0], b1[1] - a1[1]], d2 = [b2[0] - a2[0], b2[1] - a2[1]];
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((a2[0] - a1[0]) * d2[1] - (a2[1] - a1[1]) * d2[0]) / den;
    return [a1[0] + d1[0] * t, a1[1] + d1[1] * t];
}

/**
 * Fecha cantos: estende/apara pontas até o encontro com paredes vizinhas não paralelas,
 * quando a ponta está a menos de `reach` do ponto de encontro.
 */
export function joinCorners(walls, { reach = 0.45, minAngleDeg = 30 } = {}) {
    const W = walls.map((w) => ({ ...w, a: w.a.slice(), b: w.b.slice() }));
    const sinMin = Math.sin(minAngleDeg * Math.PI / 180);
    for (let i = 0; i < W.length; i++) {
        for (let j = i + 1; j < W.length; j++) {
            const A = W[i], B = W[j];
            const da = unitDir(A.a, A.b), db = unitDir(B.a, B.b);
            if (Math.abs(da[0] * db[1] - da[1] * db[0]) < sinMin) continue;
            const X = lineIntersection(A.a, A.b, B.a, B.b);
            if (!X) continue;
            const endA = Math.hypot(A.a[0] - X[0], A.a[1] - X[1]) < Math.hypot(A.b[0] - X[0], A.b[1] - X[1]) ? "a" : "b";
            const endB = Math.hypot(B.a[0] - X[0], B.a[1] - X[1]) < Math.hypot(B.b[0] - X[0], B.b[1] - X[1]) ? "a" : "b";
            const distA = Math.hypot(A[endA][0] - X[0], A[endA][1] - X[1]);
            const distB = Math.hypot(B[endB][0] - X[0], B[endB][1] - X[1]);
            // X dentro de um dos segmentos (encontro em "T") também vale para o outro
            const inside = (S, P) => { const d = unitDir(S.a, S.b), L = Math.hypot(S.b[0] - S.a[0], S.b[1] - S.a[1]); const t = (P[0] - S.a[0]) * d[0] + (P[1] - S.a[1]) * d[1]; return t > reach && t < L - reach; };
            if (distA <= reach && distB <= reach) { A[endA] = X.slice(); B[endB] = X.slice(); }
            else if (distA <= reach && inside(B, X)) A[endA] = X.slice();
            else if (distB <= reach && inside(A, X)) B[endB] = X.slice();
        }
    }
    return W.filter((w) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) > 0.05);
}

/**
 * Pipeline completo: fatia XY → paredes prontas para o IFC.
 */
export function detectWalls(sliceXY, { interior = null, height = 2.8, defaultThickness = 0.15, orthogonal = true, ...opts } = {}) {
    let faces = detectLineSegments(sliceXY, opts);
    if (!faces.length) return { walls: [], faces: [], angle: 0 };
    const angle = dominantAngle(faces);
    if (orthogonal) faces = snapOrthogonal(faces, angle);
    faces = mergeCollinear(faces);
    if (!interior) {
        let sx = 0, sy = 0; const n = sliceXY.length / 2;
        for (let i = 0; i < sliceXY.length; i += 2) { sx += sliceXY[i]; sy += sliceXY[i + 1]; }
        interior = [sx / n, sy / n];
    }
    let walls = facesToWalls(faces, { interior, defaultThickness, height });
    walls = mergeCollinear(walls.map((w) => ({ ...w, d: unitDir(w.a, w.b), length: Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) })), { offset: 0.06, gap: 0.12 })
        .map(({ a, b, thickness, height: h, paired }) => ({ a, b, thickness, height: h, paired }));
    walls = joinCorners(walls);
    walls.forEach((w, i) => { w.id = `P${String(i + 1).padStart(2, "0")}`; });
    return { walls, faces, angle };
}

// ---------------------------------------------------------------------------
// Contorno do piso (para laje e espaço)
// ---------------------------------------------------------------------------

/**
 * Contorno externo da região ocupada pelos pontos XY (grade + fechamento + preenchimento).
 * Retorna polígono anti-horário simplificado [[x,y],...] e a área em m².
 */
export function footprint(xy, { cell = 0.05, close = 3, simplify = 0.06 } = {}) {
    if (xy.length < 6) return { polygon: [], area: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < xy.length; i += 2) { const x = xy[i], y = xy[i + 1]; if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
    const pad = close + 2;
    const W = Math.ceil((maxX - minX) / cell) + 2 + pad * 2, H = Math.ceil((maxY - minY) / cell) + 2 + pad * 2;
    if (W * H > 25_000_000) throw new Error("Área grande demais para o contorno — aumente a célula.");
    let g = new Uint8Array(W * H);
    for (let i = 0; i < xy.length; i += 2) {
        const cx = Math.floor((xy[i] - minX) / cell + 0.5) + pad, cy = Math.floor((xy[i + 1] - minY) / cell + 0.5) + pad;
        g[cy * W + cx] = 1;
    }
    // fechamento morfológico (dilata e erode com quadrado de raio `close`)
    const morph = (src, val) => {
        const out = new Uint8Array(W * H);
        // separável: horizontal depois vertical
        const tmp = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let hit = !val;
            for (let k = -close; k <= close; k++) { const xx = x + k; const v = xx >= 0 && xx < W ? src[y * W + xx] : 0; if (val ? v : !v) { hit = val; break; } }
            tmp[y * W + x] = hit ? 1 : 0;
        }
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let hit = !val;
            for (let k = -close; k <= close; k++) { const yy = y + k; const v = yy >= 0 && yy < H ? tmp[yy * W + x] : 0; if (val ? v : !v) { hit = val; break; } }
            out[y * W + x] = hit ? 1 : 0;
        }
        return out;
    };
    g = morph(morph(g, true), false);
    // preenche buracos: o que não é alcançável a partir da borda é interior
    const outside = new Uint8Array(W * H);
    const stack = [0];
    outside[0] = 1;
    while (stack.length) {
        const k = stack.pop(), x = k % W, y = (k / W) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            const kk = yy * W + xx;
            if (outside[kk] || g[kk]) continue;
            outside[kk] = 1; stack.push(kk);
        }
    }
    for (let k = 0; k < W * H; k++) g[k] = outside[k] ? 0 : 1;
    // maior componente
    const label = new Int32Array(W * H);
    let bestLabel = 0, bestSize = 0, cur = 0;
    for (let k = 0; k < W * H; k++) {
        if (!g[k] || label[k]) continue;
        cur++;
        let size = 0;
        const st = [k]; label[k] = cur;
        while (st.length) {
            const q = st.pop(); size++;
            const x = q % W, y = (q / W) | 0;
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                const kk = yy * W + xx;
                if (g[kk] && !label[kk]) { label[kk] = cur; st.push(kk); }
            }
        }
        if (size > bestSize) { bestSize = size; bestLabel = cur; }
    }
    if (!bestLabel) return { polygon: [], area: 0 };
    const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H && label[y * W + x] === bestLabel;
    // contorno pelas arestas das células (sentido anti-horário com o interior à esquerda)
    const edges = new Map(); // "x,y" (vértice da grade) → próximo vértice
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!inside(x, y)) continue;
        if (!inside(x, y - 1)) edges.set(`${x},${y}`, [x + 1, y]);
        if (!inside(x + 1, y)) edges.set(`${x + 1},${y}`, [x + 1, y + 1]);
        if (!inside(x, y + 1)) edges.set(`${x + 1},${y + 1}`, [x, y + 1]);
        if (!inside(x - 1, y)) edges.set(`${x},${y + 1}`, [x, y]);
    }
    // percorre o maior laço
    let best = [];
    const visited = new Set();
    for (const startKey of edges.keys()) {
        if (visited.has(startKey)) continue;
        const loop = [];
        let key = startKey;
        while (!visited.has(key) && edges.has(key)) {
            visited.add(key);
            const [x, y] = key.split(",").map(Number);
            loop.push([x, y]);
            const nxt = edges.get(key);
            key = `${nxt[0]},${nxt[1]}`;
        }
        if (loop.length > best.length) best = loop;
    }
    // a borda das células fica até 1 célula para fora; desloca meia célula para dentro
    // (polígono em escada, anti-horário: normal interna = esquerda da aresta)
    const shifted = best.map((v, i) => {
        const prev = best[(i - 1 + best.length) % best.length], next = best[(i + 1) % best.length];
        const din = [v[0] - prev[0], v[1] - prev[1]], dout = [next[0] - v[0], next[1] - v[1]];
        const nin = [-din[1], din[0]], nout = [-dout[1], dout[0]];
        const same = din[0] === dout[0] && din[1] === dout[1];
        const ox = same ? nout[0] : nin[0] + nout[0], oy = same ? nout[1] : nin[1] + nout[1];
        return [v[0] + 0.5 * ox, v[1] + 0.5 * oy];
    });
    let poly = shifted.map(([x, y]) => [minX + (x - pad - 0.5) * cell, minY + (y - pad - 0.5) * cell]);
    poly = simplifyClosed(poly, simplify);
    if (signedArea(poly) < 0) poly.reverse();
    return { polygon: poly, area: Math.abs(signedArea(poly)) };
}

export function signedArea(poly) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) { const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length]; s += x1 * y2 - x2 * y1; }
    return s / 2;
}

function dpSimplify(pts, tol) {
    if (pts.length < 3) return pts;
    const [a, b] = [pts[0], pts[pts.length - 1]];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1e-12;
    let maxD = 0, idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
        const d = Math.abs(dy * (pts[i][0] - a[0]) - dx * (pts[i][1] - a[1])) / L;
        if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD <= tol) return [a, b];
    const left = dpSimplify(pts.slice(0, idx + 1), tol), right = dpSimplify(pts.slice(idx), tol);
    return left.slice(0, -1).concat(right);
}

function simplifyClosed(poly, tol) {
    if (poly.length < 4) return poly;
    // começa pelo ponto mais distante do primeiro, para não ancorar num vértice ruim
    let far = 0, fd = 0;
    for (let i = 1; i < poly.length; i++) { const d = Math.hypot(poly[i][0] - poly[0][0], poly[i][1] - poly[0][1]); if (d > fd) { fd = d; far = i; } }
    const p1 = dpSimplify(poly.slice(0, far + 1), tol);
    const p2 = dpSimplify(poly.slice(far).concat([poly[0]]), tol);
    const out = p1.slice(0, -1).concat(p2.slice(0, -1));
    return out.length >= 3 ? out : poly;
}
