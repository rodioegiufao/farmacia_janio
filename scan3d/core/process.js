// Processamento da nuvem: eixo vertical, limites, subamostragem, recorte, outliers,
// detecção de piso/teto (RANSAC) e nivelamento. Internamente tudo é Z para cima (padrão BIM/IFC).

export function cloneCloud(c) {
    return { ...c, positions: c.positions.slice(), colors: c.colors ? c.colors.slice() : null, origin: c.origin.slice() };
}

/** Converte Y-para-cima (ARKit/glTF) para Z-para-cima: (x, y, z) → (x, -z, y). */
export function toZUp(cloud, upAxis = cloud.upAxis) {
    if (upAxis !== "y") return { ...cloud, upAxis: "z" };
    const P = cloud.positions, out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) { out[i] = P[i]; out[i + 1] = -P[i + 2]; out[i + 2] = P[i + 1]; }
    const o = cloud.origin;
    return { ...cloud, positions: out, origin: [o[0], -o[2], o[1]], upAxis: "z" };
}

export function bounds(positions) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
        for (let a = 0; a < 3; a++) { const v = positions[i + a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
    }
    return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/** Mantém pontos que passam no filtro (índice → bool). */
export function filterCloud(cloud, keep) {
    const n = cloud.count;
    let m = 0;
    for (let i = 0; i < n; i++) if (keep(i)) m++;
    const P = new Float32Array(m * 3), C = cloud.colors ? new Uint8Array(m * 3) : null;
    let j = 0;
    for (let i = 0; i < n; i++) {
        if (!keep(i)) continue;
        P[j * 3] = cloud.positions[i * 3]; P[j * 3 + 1] = cloud.positions[i * 3 + 1]; P[j * 3 + 2] = cloud.positions[i * 3 + 2];
        if (C) { C[j * 3] = cloud.colors[i * 3]; C[j * 3 + 1] = cloud.colors[i * 3 + 1]; C[j * 3 + 2] = cloud.colors[i * 3 + 2]; }
        j++;
    }
    return { ...cloud, positions: P, colors: C, count: m };
}

export function crop(cloud, box) {
    const P = cloud.positions;
    return filterCloud(cloud, (i) => {
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
        return x >= box.min[0] && x <= box.max[0] && y >= box.min[1] && y <= box.max[1] && z >= box.min[2] && z <= box.max[2];
    });
}

function voxelKey(x, y, z, min, inv) {
    const ix = Math.floor((x - min[0]) * inv), iy = Math.floor((y - min[1]) * inv), iz = Math.floor((z - min[2]) * inv);
    return ix + iy * 131072 + iz * 17179869184; // 2^17 e 2^34: exato até 2^51
}

/** Subamostragem por voxel: um ponto (média) por cubo de lado `size` metros. */
export function voxelDownsample(cloud, size) {
    if (!(size > 0)) return cloud;
    const P = cloud.positions, C = cloud.colors, n = cloud.count;
    const { min, size: ext } = bounds(P);
    const inv = 1 / size;
    if (Math.max(...ext) * inv >= 131072) throw new Error("Voxel pequeno demais para o tamanho da nuvem.");
    const map = new Map();
    const acc = []; // [sx, sy, sz, r, g, b, n]
    for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
        const k = voxelKey(x, y, z, min, inv);
        let a = map.get(k);
        if (a === undefined) { a = acc.length; map.set(k, a); acc.push(0, 0, 0, 0, 0, 0, 0); a = a; }
        acc[a] += x; acc[a + 1] += y; acc[a + 2] += z;
        if (C) { acc[a + 3] += C[i * 3]; acc[a + 4] += C[i * 3 + 1]; acc[a + 5] += C[i * 3 + 2]; }
        acc[a + 6]++;
    }
    const m = acc.length / 7;
    const out = new Float32Array(m * 3), oc = C ? new Uint8Array(m * 3) : null;
    for (let j = 0; j < m; j++) {
        const a = j * 7, cnt = acc[a + 6];
        out[j * 3] = acc[a] / cnt; out[j * 3 + 1] = acc[a + 1] / cnt; out[j * 3 + 2] = acc[a + 2] / cnt;
        if (oc) { oc[j * 3] = acc[a + 3] / cnt; oc[j * 3 + 1] = acc[a + 4] / cnt; oc[j * 3 + 2] = acc[a + 5] / cnt; }
    }
    return { ...cloud, positions: out, colors: oc, count: m };
}

/** Escolhe o voxel que deixa a nuvem com no máximo `maxPoints` (busca aproximada). */
export function downsampleTo(cloud, maxPoints) {
    if (cloud.count <= maxPoints) return cloud;
    const { size } = bounds(cloud.positions);
    // estimativa inicial: superfície ~ área do envelope
    const area = 2 * (size[0] * size[1] + size[1] * size[2] + size[0] * size[2]) || 1;
    let v = Math.sqrt(area / maxPoints);
    let out = voxelDownsample(cloud, v);
    for (let k = 0; k < 6 && out.count > maxPoints; k++) { v *= Math.sqrt(out.count / maxPoints) * 1.05; out = voxelDownsample(cloud, v); }
    return out;
}

/** Remove pontos isolados: soma de pontos nos 27 voxels vizinhos abaixo do mínimo. */
export function removeOutliers(cloud, { voxel = 0.05, minNeighbors = 4 } = {}) {
    const P = cloud.positions, n = cloud.count;
    const { min } = bounds(P);
    const inv = 1 / voxel;
    const counts = new Map();
    const keys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const k = voxelKey(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], min, inv);
        keys[i] = k;
        counts.set(k, (counts.get(k) || 0) + 1);
    }
    const neigh = new Map();
    const score = (k) => {
        let s = neigh.get(k);
        if (s !== undefined) return s;
        s = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            s += counts.get(k + dx + dy * 131072 + dz * 17179869184) || 0;
        }
        neigh.set(k, s);
        return s;
    };
    return filterCloud(cloud, (i) => score(keys[i]) > minNeighbors);
}

// ---------------------------------------------------------------------------
// Álgebra pequena
// ---------------------------------------------------------------------------

/** Autovetores de matriz simétrica 3×3 (Jacobi). Retorna { values, vectors[colunas] } em ordem crescente. */
export function eigenSym3(m) {
    const a = [[m[0], m[1], m[2]], [m[1], m[4], m[5]], [m[2], m[5], m[8]]];
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; sweep++) {
        const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
        if (off < 1e-14) break;
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
            if (Math.abs(a[p][q]) < 1e-18) continue;
            const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(t * t + 1), s = t * c;
            for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
            for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
            for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
        }
    }
    const idx = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
    return { values: idx.map((i) => a[i][i]), vectors: idx.map((i) => [v[0][i], v[1][i], v[2][i]]) };
}

/** Plano por mínimos quadrados (PCA). Retorna { normal, d } com normal·p + d = 0. */
export function fitPlane(points) {
    const n = points.length / 3;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += points[i * 3]; cy += points[i * 3 + 1]; cz += points[i * 3 + 2]; }
    cx /= n; cy /= n; cz /= n;
    const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
        const x = points[i * 3] - cx, y = points[i * 3 + 1] - cy, z = points[i * 3 + 2] - cz;
        m[0] += x * x; m[1] += x * y; m[2] += x * z; m[4] += y * y; m[5] += y * z; m[8] += z * z;
    }
    m[3] = m[1]; m[6] = m[2]; m[7] = m[5];
    const normal = eigenSym3(m).vectors[0];
    return { normal, d: -(normal[0] * cx + normal[1] * cy + normal[2] * cz), centroid: [cx, cy, cz] };
}

function makeRng(seed = 987654321) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function samplePoints(P, n, max, rand) {
    if (n <= max) return P.slice(0, n * 3);
    const out = new Float32Array(max * 3);
    for (let i = 0; i < max; i++) {
        const k = Math.floor(rand() * n);
        out[i * 3] = P[k * 3]; out[i * 3 + 1] = P[k * 3 + 1]; out[i * 3 + 2] = P[k * 3 + 2];
    }
    return out;
}

/**
 * Procura planos aproximadamente horizontais (normal até `maxTiltDeg` do eixo Z).
 * Retorna lista ordenada por altura: [{ normal, d, height, inliers }].
 */
export function findHorizontalPlanes(cloud, { maxTiltDeg = 20, tolerance = 0.025, iterations = 400, maxPlanes = 5, sampleSize = 60000 } = {}) {
    const rand = makeRng();
    let S = samplePoints(cloud.positions, cloud.count, sampleSize, rand);
    const cosTilt = Math.cos(maxTiltDeg * Math.PI / 180);
    const planes = [];
    let firstBest = 0;
    for (let p = 0; p < maxPlanes; p++) {
        const n = S.length / 3;
        if (n < 50) break;
        let best = null, bestCount = 0;
        for (let it = 0; it < iterations; it++) {
            const a = Math.floor(rand() * n), b = Math.floor(rand() * n), c = Math.floor(rand() * n);
            const ux = S[b * 3] - S[a * 3], uy = S[b * 3 + 1] - S[a * 3 + 1], uz = S[b * 3 + 2] - S[a * 3 + 2];
            const vx = S[c * 3] - S[a * 3], vy = S[c * 3 + 1] - S[a * 3 + 1], vz = S[c * 3 + 2] - S[a * 3 + 2];
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const len = Math.hypot(nx, ny, nz);
            if (len < 1e-9) continue;
            nx /= len; ny /= len; nz /= len;
            if (Math.abs(nz) < cosTilt) continue;
            if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
            const d = -(nx * S[a * 3] + ny * S[a * 3 + 1] + nz * S[a * 3 + 2]);
            let cnt = 0;
            for (let i = 0; i < n; i += 4) if (Math.abs(nx * S[i * 3] + ny * S[i * 3 + 1] + nz * S[i * 3 + 2] + d) < tolerance) cnt++;
            if (cnt > bestCount) { bestCount = cnt; best = [nx, ny, nz, d]; }
        }
        if (!best) break;
        const [nx, ny, nz, d] = best;
        const inl = [], rest = [];
        for (let i = 0; i < n; i++) {
            const dist = Math.abs(nx * S[i * 3] + ny * S[i * 3 + 1] + nz * S[i * 3 + 2] + d);
            (dist < tolerance ? inl : rest).push(S[i * 3], S[i * 3 + 1], S[i * 3 + 2]);
        }
        const inliers = inl.length / 3;
        if (!firstBest) firstBest = inliers;
        if (inliers < Math.max(100, firstBest * 0.08)) break;
        const fit = fitPlane(Float32Array.from(inl));
        let normal = fit.normal, dd = fit.d;
        if (normal[2] < 0) { normal = normal.map((v) => -v); dd = -dd; }
        planes.push({ normal, d: dd, height: -dd / normal[2], inliers, share: inliers / (cloud.count <= sampleSize ? cloud.count : sampleSize) });
        S = Float32Array.from(rest);
    }
    return planes.sort((a, b) => a.height - b.height);
}

/** Matriz de rotação (3×3, linhas) que leva o vetor unitário a → b. */
export function rotationBetween(a, b) {
    const v = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (c > 1 - 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const k = 1 / (1 + c);
    return [
        v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1],
        v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0],
        v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c
    ];
}

/** Aplica R (3×3) e depois translação t a todos os pontos. */
export function transformCloud(cloud, R, t = [0, 0, 0]) {
    const P = cloud.positions, out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
        const x = P[i], y = P[i + 1], z = P[i + 2];
        out[i] = R[0] * x + R[1] * y + R[2] * z + t[0];
        out[i + 1] = R[3] * x + R[4] * y + R[5] * z + t[1];
        out[i + 2] = R[6] * x + R[7] * y + R[8] * z + t[2];
    }
    return { ...cloud, positions: out };
}

export function rotationZ(angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/**
 * Nivela a nuvem: o maior plano horizontal mais baixo vira piso em Z = 0.
 * Retorna { cloud, floor, ceiling, height } (height = pé-direito estimado, ou null).
 */
export function levelFloor(cloud, opts = {}) {
    const planes = findHorizontalPlanes(cloud, opts);
    if (!planes.length) throw new Error("Não encontrei um plano de piso. Verifique o eixo vertical (Y/Z) e tente de novo.");
    const biggest = Math.max(...planes.map((p) => p.inliers));
    const relevant = planes.filter((p) => p.inliers >= biggest * 0.2);
    const floor = relevant[0];
    const R = rotationBetween(floor.normal, [0, 0, 1]);
    // após rotacionar, a altura do piso é -d (normal alinhada a Z)
    const leveled = transformCloud(cloud, R, [0, 0, floor.d]);
    let ceiling = null;
    const top = relevant[relevant.length - 1];
    if (top !== floor && top.height - floor.height > 1.8) ceiling = top;
    const height = ceiling ? ceiling.height - floor.height : null;
    return { cloud: leveled, floor, ceiling, height, planes, R, t: [0, 0, floor.d] };
}

/** Pontos dentro de uma faixa de altura, projetados em XY (Float32Array [x,y,...]). */
export function horizontalSlice(cloud, z0, z1) {
    const P = cloud.positions, out = [];
    for (let i = 0; i < cloud.count; i++) {
        const z = P[i * 3 + 2];
        if (z >= z0 && z <= z1) out.push(P[i * 3], P[i * 3 + 1]);
    }
    return Float32Array.from(out);
}

/** Percentil de altura (z) — usado para estimar teto quando o RANSAC não acha. */
export function heightPercentile(cloud, q) {
    const n = cloud.count, step = Math.max(1, Math.floor(n / 100000));
    const zs = [];
    for (let i = 0; i < n; i += step) zs.push(cloud.positions[i * 3 + 2]);
    zs.sort((a, b) => a - b);
    return zs[Math.min(zs.length - 1, Math.floor(q * zs.length))];
}
