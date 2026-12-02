// Superfície escaneada (malha colorida) para IFC/XKT/GLB — é o que faz o levantamento aparecer
// "como foi escaneado" no viewer do 3Datt (o viewer não desenha nuvem de pontos vinda de IFC).
//
// Formato: { positions: Float32Array (mesmo referencial da nuvem), indices: Uint32Array,
//            colors: Uint8Array (RGB por TRIÂNGULO) }

/** Malha importada (GLB/OBJ/PLY) → superfície com uma cor por triângulo (textura, cor de vértice ou base). */
export function meshToSurface(mesh, origin = [0, 0, 0], textures = null) {
    let nv = 0, nt = 0;
    for (const p of mesh.parts) { if (!p.indices) continue; nv += p.positions.length / 3; nt += p.indices.length / 3; }
    const positions = new Float32Array(nv * 3), indices = new Uint32Array(nt * 3), colors = new Uint8Array(nt * 3);
    let vo = 0, to = 0;
    for (const part of mesh.parts) {
        if (!part.indices) continue;
        const P = part.positions, I = part.indices, C = part.colors, UV = part.uvs;
        const tex = part.texture && textures ? textures.get(part.texture.key) : null;
        const base = part.baseColor || [190, 190, 190];
        const n = P.length / 3;
        for (let i = 0; i < n; i++) {
            positions[(vo + i) * 3] = P[i * 3] - origin[0];
            positions[(vo + i) * 3 + 1] = P[i * 3 + 1] - origin[1];
            positions[(vo + i) * 3 + 2] = P[i * 3 + 2] - origin[2];
        }
        const sample = (u, v) => {
            u -= Math.floor(u); v -= Math.floor(v);
            const x = Math.min(tex.width - 1, Math.floor(u * tex.width)), y = Math.min(tex.height - 1, Math.floor(v * tex.height));
            const k = (y * tex.width + x) * 4;
            return [tex.pixels[k], tex.pixels[k + 1], tex.pixels[k + 2]];
        };
        for (let t = 0; t < I.length / 3; t++) {
            const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
            indices[(to + t) * 3] = a + vo; indices[(to + t) * 3 + 1] = b + vo; indices[(to + t) * 3 + 2] = c + vo;
            let rgb;
            if (tex && UV) {
                const s = [sample(UV[a * 2], UV[a * 2 + 1]), sample(UV[b * 2], UV[b * 2 + 1]), sample(UV[c * 2], UV[c * 2 + 1]),
                    sample((UV[a * 2] + UV[b * 2] + UV[c * 2]) / 3, (UV[a * 2 + 1] + UV[b * 2 + 1] + UV[c * 2 + 1]) / 3)];
                rgb = [0, 1, 2].map((ch) => (s[0][ch] + s[1][ch] + s[2][ch] + 2 * s[3][ch]) / 5);
            } else if (C) {
                rgb = [0, 1, 2].map((ch) => (C[a * 3 + ch] + C[b * 3 + ch] + C[c * 3 + ch]) / 3);
            } else rgb = base;
            colors[(to + t) * 3] = rgb[0]; colors[(to + t) * 3 + 1] = rgb[1]; colors[(to + t) * 3 + 2] = rgb[2];
        }
        vo += n; to += I.length / 3;
    }
    return { positions, indices, colors };
}

/** Y-para-cima → Z-para-cima (mesmo mapeamento de toZUp da nuvem). */
export function surfaceToZUp(s, upAxis) {
    if (!s || upAxis !== "y") return s;
    const P = s.positions, out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) { out[i] = P[i]; out[i + 1] = -P[i + 2]; out[i + 2] = P[i + 1]; }
    return { ...s, positions: out };
}

/** Aplica rotação R (3×3, linhas) e translação t. */
export function transformSurface(s, R, t = [0, 0, 0]) {
    if (!s) return s;
    const P = s.positions, out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
        const x = P[i], y = P[i + 1], z = P[i + 2];
        out[i] = R[0] * x + R[1] * y + R[2] * z + t[0];
        out[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1];
        out[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2];
    }
    return { ...s, positions: out };
}

/** Mantém triângulos cujo centro está dentro da caixa. */
export function cropSurface(s, box) {
    if (!s) return s;
    const P = s.positions, I = s.indices, keepT = [];
    for (let t = 0; t < I.length / 3; t++) {
        let ok = true;
        for (let ax = 0; ax < 3 && ok; ax++) {
            const v = (P[I[t * 3] * 3 + ax] + P[I[t * 3 + 1] * 3 + ax] + P[I[t * 3 + 2] * 3 + ax]) / 3;
            if (v < box.min[ax] || v > box.max[ax]) ok = false;
        }
        if (ok) keepT.push(t);
    }
    return compact(s, keepT);
}

function compact(s, tris) {
    const map = new Int32Array(s.positions.length / 3).fill(-1);
    const pos = [], idx = new Uint32Array(tris.length * 3), col = new Uint8Array(tris.length * 3);
    tris.forEach((t, j) => {
        for (let k = 0; k < 3; k++) {
            const v = s.indices[t * 3 + k];
            if (map[v] < 0) { map[v] = pos.length / 3; pos.push(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]); }
            idx[j * 3 + k] = map[v];
        }
        col[j * 3] = s.colors[t * 3]; col[j * 3 + 1] = s.colors[t * 3 + 1]; col[j * 3 + 2] = s.colors[t * 3 + 2];
    });
    return { positions: Float32Array.from(pos), indices: idx, colors: col };
}

/** Simplificação por agrupamento de vértices (célula em metros). */
export function decimateSurface(s, cell) {
    const P = s.positions, nv = P.length / 3;
    const key = new Map(), rep = new Int32Array(nv), acc = [];
    for (let i = 0; i < nv; i++) {
        const k = `${Math.floor(P[i * 3] / cell)},${Math.floor(P[i * 3 + 1] / cell)},${Math.floor(P[i * 3 + 2] / cell)}`;
        let r = key.get(k);
        if (r === undefined) { r = acc.length / 4; key.set(k, r); acc.push(0, 0, 0, 0); }
        acc[r * 4] += P[i * 3]; acc[r * 4 + 1] += P[i * 3 + 1]; acc[r * 4 + 2] += P[i * 3 + 2]; acc[r * 4 + 3]++;
        rep[i] = r;
    }
    const m = acc.length / 4, pos = new Float32Array(m * 3);
    for (let r = 0; r < m; r++) { const n = acc[r * 4 + 3]; pos[r * 3] = acc[r * 4] / n; pos[r * 3 + 1] = acc[r * 4 + 1] / n; pos[r * 3 + 2] = acc[r * 4 + 2] / n; }
    const idx = [], col = [], seen = new Set();
    for (let t = 0; t < s.indices.length / 3; t++) {
        const a = rep[s.indices[t * 3]], b = rep[s.indices[t * 3 + 1]], c = rep[s.indices[t * 3 + 2]];
        if (a === b || b === c || a === c) continue;
        const sk = [a, b, c].sort((x, y) => x - y).join(",");
        if (seen.has(sk)) continue;
        seen.add(sk);
        idx.push(a, b, c); col.push(s.colors[t * 3], s.colors[t * 3 + 1], s.colors[t * 3 + 2]);
    }
    return { positions: pos, indices: Uint32Array.from(idx), colors: Uint8Array.from(col) };
}

/** Limita o número de triângulos aumentando a célula de simplificação. */
export function limitTriangles(s, maxTriangles) {
    if (!s || s.indices.length / 3 <= maxTriangles) return s;
    let cell = 0.03, out = s;
    for (let i = 0; i < 12 && out.indices.length / 3 > maxTriangles; i++) { out = decimateSurface(s, cell); cell *= 1.35; }
    return out;
}

/**
 * Superfície a partir da nuvem (quando não há malha): faces expostas de voxels ocupados,
 * coloridas pela cor média dos pontos do voxel.
 */
export function voxelSurface(cloud, { cell = 0.08, maxTriangles = 400000 } = {}) {
    for (let attempt = 0; attempt < 6; attempt++) {
        const out = voxelSurfaceOnce(cloud, cell);
        if (out.indices.length / 3 <= maxTriangles) return out;
        cell *= 1.3;
    }
    return voxelSurfaceOnce(cloud, cell);
}

function voxelSurfaceOnce(cloud, cell) {
    const P = cloud.positions, C = cloud.colors, n = cloud.count;
    const vox = new Map(); // "i,j,k" → [r,g,b,count]
    for (let i = 0; i < n; i++) {
        const k = `${Math.floor(P[i * 3] / cell)},${Math.floor(P[i * 3 + 1] / cell)},${Math.floor(P[i * 3 + 2] / cell)}`;
        let v = vox.get(k);
        if (!v) vox.set(k, (v = [0, 0, 0, 0]));
        if (C) { v[0] += C[i * 3]; v[1] += C[i * 3 + 1]; v[2] += C[i * 3 + 2]; } else { v[0] += 200; v[1] += 200; v[2] += 200; }
        v[3]++;
    }
    const verts = new Map(), pos = [], idx = [], col = [];
    const vid = (x, y, z) => {
        const k = `${x},${y},${z}`;
        let id = verts.get(k);
        if (id === undefined) { id = pos.length / 3; verts.set(k, id); pos.push(x * cell, y * cell, z * cell); }
        return id;
    };
    // [deslocamento do vizinho, 4 cantos da face (anti-horário visto de fora)]
    const faces = [
        [[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]], [[-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]],
        [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]], [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
        [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]], [[0, 0, -1], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]]
    ];
    for (const [k, v] of vox) {
        const [x, y, z] = k.split(",").map(Number);
        const rgb = [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
        for (const [d, corners] of faces) {
            if (vox.has(`${x + d[0]},${y + d[1]},${z + d[2]}`)) continue;
            const q = corners.map(([a, b, c]) => vid(x + a, y + b, z + c));
            idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
            col.push(...rgb, ...rgb);
        }
    }
    return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), colors: Uint8Array.from(col.map((v) => Math.round(v))) };
}

/**
 * Agrupa os triângulos por cor (paleta de até `maxColors`) — IFC e XKT aplicam uma cor por grupo.
 * @returns [{ color:[r,g,b], positions, indices }]
 */
export function colorGroups(s, maxColors = 24) {
    const nt = s.indices.length / 3;
    // histograma 4 bits por canal
    const q = (r, g, b) => ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const hist = new Map();
    for (let t = 0; t < nt; t++) {
        const k = q(s.colors[t * 3], s.colors[t * 3 + 1], s.colors[t * 3 + 2]);
        const h = hist.get(k) || [0, 0, 0, 0];
        h[0] += s.colors[t * 3]; h[1] += s.colors[t * 3 + 1]; h[2] += s.colors[t * 3 + 2]; h[3]++;
        hist.set(k, h);
    }
    // escolhe cores frequentes e distintas (distância mínima)
    const cands = [...hist.values()].sort((a, b) => b[3] - a[3]).map((h) => [h[0] / h[3], h[1] / h[3], h[2] / h[3]]);
    const palette = [];
    for (const c of cands) {
        if (palette.length >= maxColors) break;
        if (palette.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 22)) palette.push(c);
    }
    if (!palette.length) palette.push([190, 190, 190]);
    const assign = new Uint16Array(nt);
    const cache = new Map();
    for (let t = 0; t < nt; t++) {
        const k = q(s.colors[t * 3], s.colors[t * 3 + 1], s.colors[t * 3 + 2]);
        let best = cache.get(k);
        if (best === undefined) {
            let bd = Infinity;
            const r = s.colors[t * 3], g = s.colors[t * 3 + 1], b = s.colors[t * 3 + 2];
            palette.forEach((p, i) => { const d = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2; if (d < bd) { bd = d; best = i; } });
            cache.set(k, best);
        }
        assign[t] = best;
    }
    // cor final do grupo = média real dos triângulos atribuídos
    return palette.map((_, gi) => {
        const tris = [];
        for (let t = 0; t < nt; t++) if (assign[t] === gi) tris.push(t);
        if (!tris.length) return null;
        const sub = compact(s, tris);
        let r = 0, g = 0, b = 0;
        for (let t = 0; t < tris.length; t++) { r += sub.colors[t * 3]; g += sub.colors[t * 3 + 1]; b += sub.colors[t * 3 + 2]; }
        return { color: [r / tris.length, g / tris.length, b / tris.length].map((v) => Math.round(v)), positions: sub.positions, indices: sub.indices };
    }).filter(Boolean);
}
