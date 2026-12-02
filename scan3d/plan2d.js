// Planta 2D: fatia horizontal da nuvem + paredes editáveis (selecionar, arrastar pontas, desenhar, excluir).
// Paredes retas e curvas (arco: arraste o ponto do meio para mudar a curvatura); inclinadas mostram o topo tracejado.
import { wallOutline, wallLength, wallMidpoint, distanceToWall, wallTopOffsets, moveArcEnd } from "./core/wallgeom.js";

export function createPlanEditor(canvas, { onChange, onSelect, getDefaults }) {
    const ctx = canvas.getContext("2d");
    let slice = new Float32Array(0), walls = [], footprint = null, selected = null;
    let mode = "select", ortho = true;
    let scale = 60, ox = 0, oy = 0, dpr = 1;
    let drawStart = null, hover = null, drag = null;
    const pointers = new Map();
    let pinch = null;

    const toScreen = (x, y) => [ox + x * scale, oy - y * scale];
    const toWorld = (sx, sy) => [(sx - ox) / scale, (oy - sy) / scale];

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        draw();
    }
    new ResizeObserver(resize).observe(canvas);

    function fit() {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const grow = (x, y) => { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; };
        for (let i = 0; i < slice.length; i += 2) grow(slice[i], slice[i + 1]);
        for (const w of walls) { grow(...w.a); grow(...w.b); }
        if (!Number.isFinite(minX)) { minX = -5; minY = -5; maxX = 5; maxY = 5; }
        const w = canvas.clientWidth, h = canvas.clientHeight;
        const narrow = w < 760;
        // reserva espaço do painel (esquerda no desktop, embaixo no celular)
        const left = narrow ? 20 : 420, top = narrow ? 130 : 90, bottom = narrow ? h * 0.48 : 40, right = 30;
        const availW = Math.max(100, w - left - right), availH = Math.max(100, h - top - bottom);
        scale = Math.min(availW / Math.max(maxX - minX, 0.5), availH / Math.max(maxY - minY, 0.5)) * 0.92;
        ox = left + availW / 2 - ((minX + maxX) / 2) * scale;
        oy = top + availH / 2 + ((minY + maxY) / 2) * scale;
        draw();
    }

    function draw() {
        const W = canvas.width, H = canvas.height;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, W, H);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = W / dpr, h = H / dpr;
        // grade de 1 m (ou 5 m quando afastado)
        const stepM = scale < 12 ? 5 : 1;
        const [x0, y1] = toWorld(0, 0), [x1, y0] = toWorld(w, h);
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#13283a";
        ctx.beginPath();
        for (let x = Math.floor(x0 / stepM) * stepM; x <= x1; x += stepM) { const [sx] = toScreen(x, 0); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); }
        for (let y = Math.floor(y0 / stepM) * stepM; y <= y1; y += stepM) { const [, sy] = toScreen(0, y); ctx.moveTo(0, sy); ctx.lineTo(w, sy); }
        ctx.stroke();

        if (footprint?.polygon?.length >= 3) {
            ctx.beginPath();
            footprint.polygon.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
            ctx.closePath();
            ctx.fillStyle = "#1c4d4433"; ctx.fill();
            ctx.setLineDash([6, 5]); ctx.strokeStyle = "#3dbc97aa"; ctx.stroke(); ctx.setLineDash([]);
        }

        // pontos da fatia
        ctx.fillStyle = "#9fc3dcaa";
        const step = Math.max(1, Math.floor(slice.length / 2 / 200000));
        const r = Math.max(1, Math.min(2.2, scale / 80));
        for (let i = 0; i < slice.length; i += 2 * step) {
            const [sx, sy] = toScreen(slice[i], slice[i + 1]);
            if (sx < -2 || sy < -2 || sx > w + 2 || sy > h + 2) continue;
            ctx.fillRect(sx - r / 2, sy - r / 2, r, r);
        }

        // paredes
        for (const wall of walls) {
            const sel = wall.id === selected;
            const c = wallOutline(wall).map(([x, y]) => toScreen(x, y));
            ctx.beginPath(); c.forEach(([sx, sy], i) => (i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy))); ctx.closePath();
            const color = sel ? "#56fbbf" : wall.lean ? "#ff9b7a" : wall.kind === "arc" ? "#8fd0ff" : wall.paired ? "#d9e4ef" : "#ffd58a";
            ctx.fillStyle = color + (sel ? "66" : "40");
            ctx.fill();
            ctx.lineWidth = sel ? 2 : 1.2;
            ctx.strokeStyle = color;
            ctx.stroke();
            if (wall.lean) { // topo do muro inclinado
                const top = wallTopOffsets(wall);
                ctx.setLineDash([5, 4]); ctx.beginPath();
                top.path.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
                ctx.stroke(); ctx.setLineDash([]);
            }
            const [ax, ay] = toScreen(...wall.a), [bx, by] = toScreen(...wall.b);
            const L = wallLength(wall);
            if (L * scale > 60) {
                const mid = wallMidpoint(wall);
                const [mx, my] = toScreen(...mid.p);
                ctx.save();
                ctx.translate(mx, my);
                let ang = Math.atan2(-mid.d[1], mid.d[0]);
                if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
                ctx.rotate(ang);
                ctx.font = "600 11px Inter,system-ui,sans-serif";
                ctx.textAlign = "center";
                ctx.fillStyle = sel ? "#b4ffe3" : "#e6eef6";
                const extra = (wall.kind === "arc" ? " · curva" : "") + (wall.lean ? ` · ${(Math.atan(Math.abs(wall.lean)) * 180 / Math.PI).toFixed(0)}°` : "");
                ctx.fillText(`${wall.id} · ${L.toFixed(2)} m · ${Math.round(wall.thickness * 100)} cm${extra}`, 0, -Math.max(8, wall.thickness * scale / 2 + 5));
                ctx.restore();
            }
            if (sel) {
                const handles = [[ax, ay], [bx, by]];
                if (wall.kind === "arc" && wall.m) handles.push(toScreen(...wall.m));
                handles.forEach(([sx, sy], i) => {
                    ctx.beginPath(); ctx.arc(sx, sy, i === 2 ? 6 : 7, 0, Math.PI * 2);
                    ctx.fillStyle = i === 2 ? "#56fbbf" : "#07131e"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = "#56fbbf"; ctx.stroke();
                });
            }
        }

        // pré-visualização de desenho
        if (mode === "add" && drawStart && hover) {
            const [ax, ay] = toScreen(...drawStart), [bx, by] = toScreen(...hover);
            ctx.setLineDash([8, 6]); ctx.lineWidth = 2; ctx.strokeStyle = "#56fbbf";
            ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = "#b4ffe3"; ctx.font = "600 12px Inter,system-ui,sans-serif";
            ctx.fillText(`${Math.hypot(hover[0] - drawStart[0], hover[1] - drawStart[1]).toFixed(2)} m`, bx + 10, by - 10);
        }
        if (mode === "add" && hover) { const [sx, sy] = toScreen(...hover); ctx.beginPath(); ctx.arc(sx, sy, 5, 0, Math.PI * 2); ctx.fillStyle = "#56fbbf"; ctx.fill(); }

        // barra de escala
        const barM = scale > 120 ? 0.5 : scale > 25 ? 1 : 5;
        const bx = w < 760 ? 20 : w - 30 - barM * scale, by = h - (w < 760 ? h * 0.48 + 20 : 30);
        ctx.fillStyle = "#e6eef6"; ctx.fillRect(bx, by, barM * scale, 3);
        ctx.font = "600 11px Inter,system-ui,sans-serif"; ctx.textAlign = "center";
        ctx.fillText(`${barM} m`, bx + barM * scale / 2, by - 6);
        ctx.textAlign = "start";
    }

    // ---------------- interação ----------------
    function snap(p, from = null) {
        let best = null, bd = 12 / scale;
        for (const w of walls) for (const q of [w.a, w.b]) {
            if (drag && drag.wall === w) continue;
            const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (d < bd) { bd = d; best = q.slice(); }
        }
        if (best) return best;
        if (ortho && from) {
            const dx = p[0] - from[0], dy = p[1] - from[1], ang = Math.atan2(dy, dx);
            const q = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
            if (Math.abs(ang - q) < 8 * Math.PI / 180) {
                const L = Math.hypot(dx, dy);
                return [from[0] + Math.cos(q) * L, from[1] + Math.sin(q) * L];
            }
        }
        return p;
    }

    function hitWall(p) {
        let best = null, bd = Infinity;
        for (const w of walls) {
            const d = distanceToWall(w, p);
            const lim = Math.max(w.thickness / 2, 10 / scale);
            if (d < lim && d < bd) { bd = d; best = w; }
        }
        return best;
    }

    const eventPos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

    canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, eventPos(e));
        if (pointers.size === 2) {
            const [p1, p2] = [...pointers.values()];
            pinch = { d: Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), c: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2], scale, ox, oy };
            drag = null;
            return;
        }
        const s = eventPos(e), p = toWorld(...s);
        if (mode === "add") { drag = { type: "tap", start: s }; return; }
        const selWall = walls.find((w) => w.id === selected);
        if (selWall) {
            for (const end of ["a", "b", "m"]) {
                if (!selWall[end]) continue;
                const [sx, sy] = toScreen(...selWall[end]);
                if (Math.hypot(sx - s[0], sy - s[1]) < 16) { drag = { type: "end", wall: selWall, end, other: end === "a" ? "b" : "a" }; return; }
            }
        }
        const hit = hitWall(p);
        if (hit) { drag = { type: "tapWall", wall: hit, start: s }; return; }
        drag = { type: "pan", start: s, ox, oy, moved: false };
    });

    canvas.addEventListener("pointermove", (e) => {
        const s = eventPos(e);
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, s);
        if (pinch && pointers.size === 2) {
            const [p1, p2] = [...pointers.values()];
            const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), c = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
            const k = d / pinch.d;
            scale = pinch.scale * k;
            ox = c[0] - (pinch.c[0] - pinch.ox) * k;
            oy = c[1] - (pinch.c[1] - pinch.oy) * k;
            draw();
            return;
        }
        if (mode === "add") { hover = snap(toWorld(...s), drawStart); draw(); }
        if (!drag) return;
        if (drag.type === "pan") {
            ox = drag.ox + s[0] - drag.start[0]; oy = drag.oy + s[1] - drag.start[1];
            if (Math.hypot(s[0] - drag.start[0], s[1] - drag.start[1]) > 4) drag.moved = true;
            draw();
        } else if (drag.type === "end") {
            if (drag.end === "m") drag.wall.m = toWorld(...s);
            else if (drag.wall.kind === "arc") moveArcEnd(drag.wall, drag.end, snap(toWorld(...s)));
            else drag.wall[drag.end] = snap(toWorld(...s), drag.wall[drag.other]);
            drag.changed = true;
            draw();
        }
    });

    const finish = (e) => {
        const s = eventPos(e);
        pointers.delete(e.pointerId);
        if (pinch) { if (pointers.size < 2) pinch = null; drag = null; return; }
        if (!drag) return;
        if (drag.type === "pan" && !drag.moved) { selected = null; onSelect?.(null); draw(); }
        else if (drag.type === "tapWall") { selected = drag.wall.id; onSelect?.(drag.wall); draw(); }
        else if (drag.type === "end" && drag.changed) onChange?.(walls);
        else if (drag.type === "tap" && mode === "add" && Math.hypot(s[0] - drag.start[0], s[1] - drag.start[1]) < 8) {
            const p = snap(toWorld(...s), drawStart);
            if (!drawStart) drawStart = p;
            else {
                if (Math.hypot(p[0] - drawStart[0], p[1] - drawStart[1]) > 0.05) {
                    const def = getDefaults();
                    const id = nextId();
                    walls.push({ id, kind: "line", a: drawStart, b: p, thickness: def.thickness, height: def.height, paired: false, manual: true, lean: 0 });
                    selected = id;
                    onChange?.(walls);
                    onSelect?.(walls[walls.length - 1]);
                }
                drawStart = p; // continua a polilinha a partir da última ponta
            }
            draw();
        }
        drag = null;
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", (e) => { pointers.delete(e.pointerId); pinch = null; drag = null; });
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        const [sx, sy] = eventPos(e);
        const k = Math.exp(-e.deltaY * 0.0015);
        ox = sx - (sx - ox) * k; oy = sy - (sy - oy) * k; scale *= k;
        draw();
    }, { passive: false });
    canvas.addEventListener("dblclick", () => { if (mode === "add") { drawStart = null; draw(); } });

    function nextId() {
        let n = 1;
        const ids = new Set(walls.map((w) => w.id));
        while (ids.has(`P${String(n).padStart(2, "0")}`)) n++;
        return `P${String(n).padStart(2, "0")}`;
    }

    return {
        setData(d) {
            if (d.slice) slice = d.slice;
            if (d.walls) walls = d.walls;
            if ("footprint" in d) footprint = d.footprint;
            draw();
        },
        select(id) { selected = id; draw(); },
        setMode(m) { mode = m; drawStart = null; hover = null; canvas.style.cursor = m === "add" ? "crosshair" : ""; draw(); },
        setOrtho(v) { ortho = v; },
        get mode() { return mode; },
        fit, draw, resize
    };
}
