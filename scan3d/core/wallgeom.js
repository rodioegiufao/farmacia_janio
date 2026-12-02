// Geometria das paredes: retas (a→b) e curvas (arco por 3 pontos a, m, b).
// Usado pela planta, pela vista 3D e por todos os exportadores (GLB, XKT, IFC).
//
// Parede: { id, kind: "line" | "arc", a:[x,y], b:[x,y], m?:[x,y] (ponto no meio do arco),
//           thickness, height, paired }

/** Círculo que passa por 3 pontos (null se colineares). */
export function circleFrom3(a, m, b) {
    const ax = a[0], ay = a[1], bx = m[0], by = m[1], cx = b[0], cy = b[1];
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-12) return null;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    return { c: [ux, uy], r: Math.hypot(ax - ux, ay - uy) };
}

/** Parâmetros angulares do arco a→m→b: ângulo inicial e varredura com sinal. */
export function arcParams(w) {
    const circ = circleFrom3(w.a, w.m, w.b);
    if (!circ) return null;
    const ang = (p) => Math.atan2(p[1] - circ.c[1], p[0] - circ.c[0]);
    const a0 = ang(w.a), am = ang(w.m), a1 = ang(w.b);
    const norm = (x) => { while (x <= -Math.PI) x += 2 * Math.PI; while (x > Math.PI) x -= 2 * Math.PI; return x; };
    // varredura no sentido que passa por m
    let sweep = norm(a1 - a0);
    const tm = norm(am - a0);
    if (sweep > 0 && !(tm > 0 && tm < sweep)) sweep -= 2 * Math.PI;
    else if (sweep < 0 && !(tm < 0 && tm > sweep)) sweep += 2 * Math.PI;
    return { ...circ, a0, sweep };
}

const isArc = (w) => w.kind === "arc" && w.m && arcParams(w);

/** Pontos do eixo da parede (2 para reta; arco amostrado a cada ~maxStep m / 6°). */
export function wallPath(w, maxStep = 0.25) {
    const p = isArc(w);
    if (!p) return [w.a.slice(), w.b.slice()];
    const len = Math.abs(p.sweep) * p.r;
    const n = Math.max(4, Math.ceil(Math.max(len / maxStep, Math.abs(p.sweep) / (6 * Math.PI / 180))));
    const out = [];
    for (let i = 0; i <= n; i++) {
        const t = p.a0 + p.sweep * (i / n);
        out.push([p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t)]);
    }
    out[0] = w.a.slice(); out[n] = w.b.slice();
    return out;
}

export function wallLength(w) {
    const p = isArc(w);
    if (p) return Math.abs(p.sweep) * p.r;
    return Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
}

/** Ponto e direção no meio do eixo (para rótulos). */
export function wallMidpoint(w) {
    const path = wallPath(w);
    if (path.length === 2) return { p: [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], d: unit(w.a, w.b) };
    const k = Math.floor(path.length / 2);
    return { p: path[k], d: unit(path[k - 1], path[k + 1]) };
}

function unit(a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; }

/** Linhas deslocadas ±espessura/2 ao longo do eixo (esquerda = normal à esquerda do sentido a→b). */
export function wallOffsets(w) {
    const path = wallPath(w);
    const h = w.thickness / 2, left = [], right = [];
    for (let i = 0; i < path.length; i++) {
        const d0 = unit(path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + (i === 0 ? 1 : 0))]);
        const d1 = unit(path[Math.max(0, i - (i === path.length - 1 ? 1 : 0))], path[Math.min(path.length - 1, i + 1)]);
        let nx = -(d0[1] + d1[1]), ny = d0[0] + d1[0];
        const l = Math.hypot(nx, ny) || 1;
        nx /= l; ny /= l;
        left.push([path[i][0] + nx * h, path[i][1] + ny * h]);
        right.push([path[i][0] - nx * h, path[i][1] - ny * h]);
    }
    return { path, left, right };
}

/** Contorno fechado (anti-horário não garantido) da parede em planta. */
export function wallOutline(w) {
    const { left, right } = wallOffsets(w);
    return left.concat(right.slice().reverse());
}

/** Distância de um ponto ao eixo da parede. */
export function distanceToWall(w, p) {
    const path = wallPath(w, 0.1);
    let best = Infinity;
    for (let i = 0; i < path.length - 1; i++) {
        const a = path[i], b = path[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
        best = Math.min(best, Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)));
    }
    return best;
}

/** Contorno do topo (parede inclinada: base deslocada lean × altura ao longo da normal esquerda). */
export function wallTopOffsets(w) {
    const o = wallOffsets(w);
    const s = (w.lean || 0) * w.height;
    if (!s) return o;
    const shift = (pts) => pts.map((p, i) => {
        const a = o.path[Math.max(0, i - 1)], b = o.path[Math.min(o.path.length - 1, i + 1)];
        const d = unit(a, b);
        return [p[0] - d[1] * s, p[1] + d[0] * s];
    });
    return { path: shift(o.path), left: shift(o.left), right: shift(o.right) };
}

/** Sólido da parede (faixa extrudada de z0 até z0 + altura, inclinada se houver lean) como triângulos. */
export function wallMesh(w, z0 = 0) {
    const { left, right } = wallOffsets(w);
    const top = wallTopOffsets(w);
    const n = left.length, z1 = z0 + w.height;
    const pos = [];
    // vértices: [L(z0), R(z0), L(z1), R(z1)] por estação
    for (let i = 0; i < n; i++) {
        pos.push(left[i][0], left[i][1], z0, right[i][0], right[i][1], z0, top.left[i][0], top.left[i][1], z1, top.right[i][0], top.right[i][1], z1);
    }
    const idx = [];
    const v = (i, k) => i * 4 + k; // k: 0 Lb, 1 Rb, 2 Lt, 3 Rt
    for (let i = 0; i < n - 1; i++) {
        const j = i + 1;
        idx.push(v(i, 0), v(i, 2), v(j, 2), v(i, 0), v(j, 2), v(j, 0)); // face esquerda
        idx.push(v(i, 1), v(j, 1), v(j, 3), v(i, 1), v(j, 3), v(i, 3)); // face direita
        idx.push(v(i, 2), v(i, 3), v(j, 3), v(i, 2), v(j, 3), v(j, 2)); // topo
        idx.push(v(i, 0), v(j, 0), v(j, 1), v(i, 0), v(j, 1), v(i, 1)); // base
    }
    const e = n - 1;
    idx.push(v(0, 0), v(0, 1), v(0, 3), v(0, 0), v(0, 3), v(0, 2)); // topo inicial
    idx.push(v(e, 0), v(e, 2), v(e, 3), v(e, 0), v(e, 3), v(e, 1)); // topo final
    return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** Recalcula o ponto médio do arco depois de mover uma ponta, mantendo a flecha relativa. */
export function moveArcEnd(w, end, p) {
    if (w.kind !== "arc" || !w.m) { w[end] = p; return w; }
    const chord = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    const sag = (() => { // flecha com sinal (lado esquerdo da corda positivo)
        const d = unit(w.a, w.b), mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
        return (-(d[1]) * (w.m[0] - mid[0]) + d[0] * (w.m[1] - mid[1])) / chord(w.a, w.b);
    })();
    w[end] = p;
    const d = unit(w.a, w.b), mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], L = chord(w.a, w.b);
    w.m = [mid[0] - d[1] * sag * L, mid[1] + d[0] * sag * L];
    return w;
}
