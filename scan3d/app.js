// Scan3D — interface. Núcleo em /scan3d/core (testado em tests/scan3d-core.test.js).
import { parseFile, meshToCloud } from "/scan3d/core/parsers.js";
import {
    toZUp, bounds, voxelDownsample, downsampleTo, removeOutliers, crop, levelFloor,
    horizontalSlice, transformCloud, rotationZ, heightPercentile
} from "/scan3d/core/process.js";
import { footprint as computeFootprint } from "/scan3d/core/walls.js";
import { detectWallsInCloud } from "/scan3d/core/walls-grid.js";
import { wallLength } from "/scan3d/core/wallgeom.js";
import { meshToSurface, surfaceToZUp, transformSurface, cropSurface, voxelSurface, limitTriangles } from "/scan3d/core/surface.js";
import { exportGLB, exportPLY, exportXKT, exportMetadata } from "/scan3d/core/exporters.js";
import { buildIFC } from "/scan3d/core/ifc-writer.js";
import { createViewer3D } from "/scan3d/viewer3d.js";
import { createPlanEditor } from "/scan3d/plan2d.js";
import { registerServiceWorker, setupInstallTip, saveFile, setupFileHandling, setupOnlineIndicator } from "/scan3d/pwa.js";

const $ = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat("pt-BR");
const MAX_WORKING_POINTS = /iPhone|iPad|Android/i.test(navigator.userAgent) ? 3_000_000 : 8_000_000;

const state = {
    fileName: "", source: "", parsed: null, // nuvem como veio do arquivo (antes do eixo)
    cloud: null, history: [], leveled: false, surface: null, parsedSurface: null, voxelCache: null,
    walls: [], footprint: null, slice: null, selected: null,
    measuring: false, measureA: null, measures: [], cropBox: null
};

const viewer = createViewer3D($("view3d"), $("labels"));
const plan = createPlanEditor($("plan"), {
    onChange: () => { renderWalls(); viewer.setWalls(state.walls, state.selected); },
    onSelect: (w) => selectWall(w ? w.id : null),
    getDefaults: () => ({ thickness: num("defThk", 15) / 100, height: num("height", 2.8) })
});

// ---------------------------------------------------------------------------
// Utilidades de interface
// ---------------------------------------------------------------------------
function num(id, def) { const v = parseFloat(String($(id).value).replace(",", ".")); return Number.isFinite(v) ? v : def; }
function setStatus(text, kind = "") { const el = $("status"); el.textContent = text; el.className = `status ${kind}`; }
const nextFrame = () => new Promise((r) => setTimeout(r, 30));
let busy = false;

async function run(message, fn) {
    if (busy) return;
    busy = true;
    setStatus(message, "busy");
    updateUI();
    await nextFrame();
    try { await fn(); }
    catch (e) { console.error(e); setStatus(e?.message || String(e), "error"); }
    finally { busy = false; updateUI(); }
}

function updateUI() {
    const has = {
        cloud: !!state.cloud, cloud3d: !!state.cloud && viewer.ok, history: state.history.length > 0,
        walls: !!state.cloud && (state.walls.length > 0 || state.slice), selection: !!state.selected
    };
    document.querySelectorAll("[data-needs]").forEach((b) => { b.disabled = busy || !has[b.dataset.needs]; });
    $("measure").classList.toggle("active", state.measuring);
    $("addWall").classList.toggle("active", plan.mode === "add");
    $("wallEdit").hidden = !state.selected;
}

function pushHistory() {
    state.history.push({ cloud: state.cloud, surface: state.surface, leveled: state.leveled, walls: state.walls.map((w) => ({ ...w })), footprint: state.footprint, slice: state.slice });
    if (state.history.length > 4) state.history.shift();
}

function setCloud(cloud, { keepCamera = false, note = "" } = {}) {
    state.cloud = cloud;
    state.voxelCache = null;
    viewer.setCloud(cloud, { keepCamera });
    if (!state.slice) plan.setData({ slice: topView(cloud), walls: state.walls, footprint: state.footprint });
    showInfo(note);
}

/** Vista de cima (até 150 mil pontos) para a Planta antes da detecção de paredes. */
function topView(cloud) {
    if (!cloud) return new Float32Array(0);
    const step = Math.max(1, Math.ceil(cloud.count / 150000));
    const out = new Float32Array(Math.ceil(cloud.count / step) * 2);
    let j = 0;
    for (let i = 0; i < cloud.count; i += step) { out[j++] = cloud.positions[i * 3]; out[j++] = cloud.positions[i * 3 + 1]; }
    return out.subarray(0, j);
}

function showInfo(note = "") {
    const c = state.cloud;
    if (!c) { $("info").textContent = "Nenhuma nuvem carregada."; return; }
    const b = bounds(c.positions);
    const lines = [
        `${state.fileName}  ·  ${state.source}`,
        `${fmt.format(c.count)} pontos${c.colors ? " com cor" : ""}`,
        `Dimensões: ${b.size.map((v) => v.toFixed(2)).join(" × ")} m (X × Y × Z)`
    ];
    if (c.origin.some((v) => v !== 0)) lines.push(`Origem retirada: ${c.origin.map((v) => v.toFixed(3)).join(", ")}`);
    if (viewer.displayed < c.count) lines.push(`Exibindo ${fmt.format(viewer.displayed)} pontos (exportação usa todos)`);
    lines.push(state.leveled ? "Piso nivelado em Z = 0" : "Piso ainda não nivelado");
    if (note) lines.push(note);
    $("info").textContent = lines.join("\n");
}

/** Entrega o arquivo (Compartilhar no iPhone, download no computador) e devolve um texto de status. */
async function deliver(data, name, mime) {
    $("saveNow").hidden = true;
    const size = data instanceof Blob ? data.size : data.byteLength ?? data.length;
    const how = await saveFile(data, name, mime, {
        onNeedTap: (share) => {
            const btn = $("saveNow");
            btn.textContent = `⇩ Salvar ${name}`;
            btn.hidden = false;
            btn.onclick = async () => { btn.hidden = true; await share(); };
        }
    });
    if (how === "pending") return `${name} pronto (${sizeMB(size)}) — toque em “Salvar” para guardar.`;
    if (how === "cancelled") return `${name} gerado (${sizeMB(size)}), mas não foi salvo.`;
    return `${name} (${sizeMB(size)})`;
}

const baseName = () => (state.fileName.replace(/\.[^.]+$/, "") || "scan3d").replace(/[^\w.-]+/g, "_");
const sizeMB = (n) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

// ---------------------------------------------------------------------------
// 1. Importar
// ---------------------------------------------------------------------------
async function decodeTextures(mesh) {
    const map = new Map();
    for (const part of mesh.parts) {
        const t = part.texture;
        if (!t || map.has(t.key)) continue;
        try {
            const bmp = await createImageBitmap(new Blob([t.data], { type: t.mimeType }));
            const k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
            const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
            const c = document.createElement("canvas"); c.width = w; c.height = h;
            const g = c.getContext("2d", { willReadFrequently: true });
            g.drawImage(bmp, 0, 0, w, h);
            map.set(t.key, { width: w, height: h, pixels: g.getImageData(0, 0, w, h).data });
            bmp.close?.();
        } catch (e) { console.warn("textura ignorada", e); }
    }
    return map;
}

async function importFile(file) {
    await run(`Lendo ${file.name} (${sizeMB(file.size)})…`, async () => {
        const buffer = await file.arrayBuffer();
        setStatus("Interpretando o arquivo…", "busy"); await nextFrame();
        const result = parseFile(file.name, buffer);
        let cloud, note = "", surface = null;
        if (result.kind === "mesh") {
            const spacing = num("meshSpacing", 0.02);
            setStatus(`Malha recebida: amostrando a superfície a cada ${spacing * 100} cm…`, "busy"); await nextFrame();
            const textures = await decodeTextures(result.mesh);
            cloud = meshToCloud(result.mesh, { spacing, textures, maxPoints: MAX_WORKING_POINTS });
            surface = meshToSurface(result.mesh, cloud.origin, textures);
            note = (textures.size ? "Cores obtidas da textura da malha. " : "") + `Malha com ${fmt.format(surface.indices.length / 3)} triângulos (vai para o IFC/XKT).`;
        } else cloud = result.cloud;
        if (cloud.count > MAX_WORKING_POINTS) {
            setStatus(`Nuvem com ${fmt.format(cloud.count)} pontos: reduzindo para trabalhar no navegador…`, "busy"); await nextFrame();
            const before = cloud.count;
            cloud = downsampleTo(cloud, MAX_WORKING_POINTS);
            note = `Reduzida de ${fmt.format(before)} para ${fmt.format(cloud.count)} pontos (voxel).`;
        }
        state.fileName = file.name;
        state.source = cloud.source;
        state.parsed = cloud;
        state.parsedSurface = surface;
        state.history = [];
        state.leveled = false;
        clearWalls();
        clearMeasures();
        $("upAxis").value = cloud.upAxis;
        setCloud(toZUp(cloud, cloud.upAxis), { note });
        setSurface(surfaceToZUp(surface, cloud.upAxis));
        setCeilingHidden(false);
        showTab("3d");
        if (!viewer.ok) plan.fit();
        setStatus(`Importado: ${fmt.format(cloud.count)} pontos. Próximo passo: Nivelar piso.`, "good");
    });
}

$("file").addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ""; });
let dragDepth = 0;
window.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("drop").hidden = false; });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
    e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
    const f = e.dataTransfer?.files?.[0];
    if (f) importFile(f);
});

$("upAxis").addEventListener("change", () => {
    if (!state.parsed) return;
    run("Trocando eixo vertical…", async () => {
        state.history = []; state.leveled = false; clearWalls();
        setCloud(toZUp(state.parsed, $("upAxis").value));
        setSurface(surfaceToZUp(state.parsedSurface, $("upAxis").value));
        setStatus("Eixo vertical alterado. Nivele o piso novamente.", "good");
    });
});

// ---------------------------------------------------------------------------
// 2. Preparar
// ---------------------------------------------------------------------------
function doLevel() {
    const r = levelFloor(state.cloud);
    state.leveled = true;
    let h = r.height;
    if (!h) { const p = heightPercentile(r.cloud, 0.995); if (p > 1.8 && p < 8) h = p; }
    if (h) $("height").value = h.toFixed(2);
    setCloud(r.cloud, { keepCamera: false });
    setSurface(transformSurface(state.surface, r.R, r.t));
    setCeilingHidden(!!h);
    return { ...r, height: h };
}

$("level").addEventListener("click", () => run("Procurando o plano do piso (RANSAC)…", async () => {
    pushHistory();
    const r = doLevel();
    const tilt = Math.acos(Math.min(1, Math.abs(r.floor.normal[2]))) * 180 / Math.PI;
    setStatus(`Piso nivelado (correção de ${tilt.toFixed(1)}°).${r.height ? ` Pé-direito estimado: ${r.height.toFixed(2)} m.` : ""} Próximo: Detectar paredes.`, "good");
}));

$("align").addEventListener("click", () => run("Calculando a direção das paredes…", async () => {
    pushHistory();
    if (!state.leveled) doLevel();
    const res = detectWallsInCloud(state.cloud, { z0: num("sliceZ0", 0.3), z1: num("sliceZ1", 2.2), measureHeight: false, inclined: false });
    if (!res.walls.some((w) => w.kind === "line")) throw new Error("Não encontrei paredes retas. Ajuste a faixa de altura.");
    const ang = res.angle;
    setCloud(transformCloud(state.cloud, rotationZ(-ang)), { keepCamera: true });
    setSurface(transformSurface(state.surface, rotationZ(-ang)));
    clearWalls();
    setStatus(`Nuvem girada ${(-ang * 180 / Math.PI).toFixed(1)}°: paredes paralelas aos eixos X/Y.`, "good");
}));

$("downsample").addEventListener("click", () => run("Reduzindo pontos…", async () => {
    pushHistory();
    const before = state.cloud.count;
    setCloud(voxelDownsample(state.cloud, num("voxel", 0.02)), { keepCamera: true });
    setStatus(`${fmt.format(before)} → ${fmt.format(state.cloud.count)} pontos.`, "good");
}));

$("denoise").addEventListener("click", () => run("Removendo pontos isolados…", async () => {
    pushHistory();
    const before = state.cloud.count;
    setCloud(removeOutliers(state.cloud, { voxel: 0.05, minNeighbors: 4 }), { keepCamera: true });
    setStatus(`${fmt.format(before - state.cloud.count)} pontos isolados removidos.`, "good");
}));

$("undo").addEventListener("click", () => {
    const h = state.history.pop();
    if (!h) return;
    state.leveled = h.leveled; state.walls = h.walls; state.footprint = h.footprint; state.slice = h.slice; state.selected = null;
    setSurface(h.surface);
    setCloud(h.cloud, { keepCamera: true });
    refreshWallsEverywhere();
    setStatus("Desfeito.", "good");
    updateUI();
});

// recorte
const AX = ["X", "Y", "Z"];
$("cropToggle").addEventListener("click", () => {
    const open = $("cropBox").hidden;
    $("cropBox").hidden = !open;
    if (!open) { viewer.setCropBox(null); return; }
    const b = bounds(state.cloud.positions);
    state.cropBox = { min: b.min.slice(), max: b.max.slice() };
    const host = $("cropSliders");
    host.innerHTML = "";
    AX.forEach((name, a) => {
        const row = document.createElement("div");
        row.className = "axis";
        const lo = b.min[a] - 0.01, hi = b.max[a] + 0.01;
        row.innerHTML = `<b>${name}</b><input type="range" min="${lo}" max="${hi}" step="0.01" value="${lo}" aria-label="${name} mínimo"><input type="range" min="${lo}" max="${hi}" step="0.01" value="${hi}" aria-label="${name} máximo">`;
        const [rMin, rMax] = row.querySelectorAll("input");
        const upd = () => {
            if (+rMin.value > +rMax.value) rMin.value = rMax.value;
            state.cropBox.min[a] = +rMin.value; state.cropBox.max[a] = +rMax.value;
            viewer.setCropBox(state.cropBox);
        };
        rMin.addEventListener("input", upd); rMax.addEventListener("input", upd);
        host.appendChild(row);
    });
    viewer.setCropBox(state.cropBox);
});
$("cropCancel").addEventListener("click", () => { $("cropBox").hidden = true; viewer.setCropBox(null); });
$("cropApply").addEventListener("click", () => run("Recortando…", async () => {
    pushHistory();
    const before = state.cloud.count;
    const out = crop(state.cloud, state.cropBox);
    if (!out.count) throw new Error("O recorte não deixou nenhum ponto.");
    setCloud(out);
    setSurface(cropSurface(state.surface, state.cropBox));
    $("cropBox").hidden = true; viewer.setCropBox(null);
    setStatus(`Recorte aplicado: ${fmt.format(before)} → ${fmt.format(out.count)} pontos.`, "good");
}));

// ---------------------------------------------------------------------------
// 3. Medir
// ---------------------------------------------------------------------------
function clearMeasures() { state.measures = []; state.measureA = null; viewer.clearMeasures(); $("measures").innerHTML = ""; }
$("measure").addEventListener("click", () => {
    state.measuring = !state.measuring; state.measureA = null; viewer.clearTemp();
    $("measureHint").textContent = state.measuring ? "Toque no primeiro ponto…" : "Toque em dois pontos da nuvem.";
    if (state.measuring) showTab("3d");
    updateUI();
});
$("measureClear").addEventListener("click", () => { clearMeasures(); updateUI(); });

let downAt = null;
$("view3d").addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
$("view3d").addEventListener("pointerup", (e) => {
    if (!state.measuring || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) return;
    const p = viewer.pick(e.clientX, e.clientY);
    if (!p) { $("measureHint").textContent = "Nenhum ponto ali — toque mais perto da nuvem."; return; }
    if (!state.measureA) { state.measureA = p; viewer.addMarker(p); $("measureHint").textContent = "Agora o segundo ponto…"; return; }
    viewer.clearTemp();
    const d = viewer.addMeasure(state.measureA, p);
    const dz = Math.abs(p[2] - state.measureA[2]), dxy = Math.hypot(p[0] - state.measureA[0], p[1] - state.measureA[1]);
    state.measures.push(d);
    const li = document.createElement("li");
    li.innerHTML = `<span>M${state.measures.length}: <b>${d.toFixed(3)} m</b></span><span>horiz. ${dxy.toFixed(3)} · vert. ${dz.toFixed(3)}</span>`;
    $("measures").appendChild(li);
    state.measureA = null;
    $("measureHint").textContent = "Medida registrada. Toque em outro ponto para medir de novo.";
});

// ---------------------------------------------------------------------------
// 4. Paredes
// ---------------------------------------------------------------------------
function clearWalls() { state.walls = []; state.footprint = null; state.slice = null; state.selected = null; refreshWallsEverywhere(); }

function refreshWallsEverywhere() {
    plan.setData({ slice: state.slice || topView(state.cloud), walls: state.walls, footprint: state.footprint });
    viewer.setWalls(state.walls, state.selected);
    renderWalls();
}

function renderWalls() {
    const ul = $("walls");
    ul.innerHTML = "";
    let total = 0;
    for (const w of state.walls) {
        const L = wallLength(w);
        total += L;
        const li = document.createElement("li");
        li.className = w.id === state.selected ? "sel" : "";
        li.innerHTML = `<span>${w.id}${w.paired ? "" : ' <span class="one" title="Só uma face medida: espessura adotada">1 face</span>'}</span><span>${w.kind === "arc" ? "curva · " : ""}${w.lean ? `incl. ${(Math.atan(Math.abs(w.lean)) * 180 / Math.PI).toFixed(0)}° · ` : ""}${L.toFixed(2)} m · e ${Math.round(w.thickness * 100)} cm · h ${w.height.toFixed(2)} m</span>`;
        li.addEventListener("click", () => selectWall(w.id));
        ul.appendChild(li);
    }
    const fp = state.footprint;
    $("wallSummary").textContent = state.walls.length || fp
        ? `${state.walls.length} paredes · ${total.toFixed(2)} m lineares${fp?.area ? `\nÁrea do piso: ${fp.area.toFixed(2)} m² · pé-direito ${num("height", 2.8).toFixed(2)} m` : ""}\nAmarelo / “1 face”: só uma face medida (espessura padrão) · azul: curva · laranja: inclinada (topo tracejado)`
        : "";
    updateUI();
}

function selectWall(id) {
    state.selected = id;
    const w = state.walls.find((x) => x.id === id);
    if (w) { $("selThk").value = Math.round(w.thickness * 100); $("selH").value = w.height.toFixed(2); }
    plan.select(id);
    viewer.setWalls(state.walls, id);
    renderWalls();
}

$("detect").addEventListener("click", () => run("Detectando paredes na fatia horizontal…", async () => {
    pushHistory();
    if (!state.leveled) { setStatus("Nivelando o piso antes…", "busy"); await nextFrame(); doLevel(); }
    const z0 = num("sliceZ0", 0.3), z1 = num("sliceZ1", 2.2);
    if (!(z1 - z0 >= 0.6)) throw new Error("Use uma faixa de altura de pelo menos 60 cm (ex.: 0,30 a 2,20 m).");
    const opts = { z0, z1, height: num("height", 2.8), defaultThickness: num("defThk", 15) / 100, orthogonal: $("ortho").checked, curves: $("curves").checked, inclined: $("curves").checked };
    let res = detectWallsInCloud(state.cloud, opts);
    let rotated = 0;
    // paredes ortogonais: deixa a planta alinhada aos eixos X/Y (fica reta no Revit)
    if (opts.orthogonal && res.walls.length && Math.abs(res.angle) > 0.5 * Math.PI / 180) {
        rotated = -res.angle;
        setCloud(transformCloud(state.cloud, rotationZ(rotated)), { keepCamera: true });
        setSurface(transformSurface(state.surface, rotationZ(rotated)));
        setStatus("Planta alinhada aos eixos — refinando as paredes…", "busy"); await nextFrame();
        res = detectWallsInCloud(state.cloud, opts);
    }
    const slice = res.display;
    // contorno do piso: pontos até 6 cm do piso (+ fatia, para cobrir áreas sem leitura do chão)
    const P = state.cloud.positions, floorPts = [];
    for (let i = 0; i < state.cloud.count; i++) if (Math.abs(P[i * 3 + 2]) < 0.06) floorPts.push(P[i * 3], P[i * 3 + 1]);
    const fpSource = floorPts.length / 2 > 500 ? Float32Array.from(floorPts) : slice;
    state.footprint = computeFootprint(fpSource);
    state.walls = res.walls;
    state.slice = slice;
    state.selected = null;
    viewer.setSlice(null);
    refreshWallsEverywhere();
    showTab("plan");
    plan.fit();
    const one = res.walls.filter((w) => !w.paired).length;
    const curved = res.walls.filter((w) => w.kind === "arc").length, leaning = res.walls.filter((w) => w.lean).length;
    setStatus(res.walls.length
        ? `${res.walls.length} paredes detectadas (${res.walls.length - one} com espessura medida${curved ? `, ${curved} curvas` : ""}${leaning ? `, ${leaning} inclinadas` : ""})${rotated ? `; planta girada ${(rotated * 180 / Math.PI).toFixed(1)}° para ficar alinhada aos eixos` : ""}. Ajuste na planta: toque para selecionar, arraste as pontas.`
        : "Nenhuma parede detectada. Tente alinhar às paredes ou mudar a fatia.", res.walls.length ? "good" : "error");
}));

$("ortho").addEventListener("change", () => plan.setOrtho($("ortho").checked));
$("addWall").addEventListener("click", () => {
    plan.setMode(plan.mode === "add" ? "select" : "add");
    if (plan.mode === "add") { showTab("plan"); setStatus("Desenho: toque no início e no fim de cada parede (a próxima continua da última ponta). Toque em ＋ de novo para sair."); }
    updateUI();
});
$("delWall").addEventListener("click", () => {
    if (!state.selected) return;
    state.walls.splice(state.walls.findIndex((w) => w.id === state.selected), 1);
    state.selected = null;
    refreshWallsEverywhere();
});
document.addEventListener("keydown", (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && state.selected && !/INPUT|SELECT/.test(document.activeElement?.tagName)) $("delWall").click();
    if (e.key === "Escape") { plan.setMode("select"); updateUI(); }
});
$("selThk").addEventListener("change", () => { const w = state.walls.find((x) => x.id === state.selected); if (w) { w.thickness = Math.max(0.03, num("selThk", 15) / 100); refreshWallsEverywhere(); } });
$("selH").addEventListener("change", () => { const w = state.walls.find((x) => x.id === state.selected); if (w) { w.height = Math.max(0.1, num("selH", 2.8)); w.manualHeight = true; refreshWallsEverywhere(); } });
$("height").addEventListener("change", () => refreshWallsEverywhere()); // pé-direito do ambiente; paredes mantêm a altura medida

// ---------------------------------------------------------------------------
// 5. Exportar
// ---------------------------------------------------------------------------
function setSurface(surf) {
    state.surface = surf || null;
    viewer.setSurface(state.surface);
    const opt = $("colorMode").querySelector('option[value="mesh"]');
    if (opt) opt.disabled = !state.surface;
    if (!state.surface && $("colorMode").value === "mesh") { $("colorMode").value = "rgb"; viewer.setColorMode("rgb"); }
}

/** Superfície para exportar: malha importada (simplificada) ou superfície de voxels da nuvem. */
async function exportSurface() {
    if (!$("expSurface").checked) return null;
    if (state.surface) return limitTriangles(state.surface, 250000);
    if (!state.voxelCache) {
        setStatus("Gerando a superfície a partir da nuvem (voxels)…", "busy"); await nextFrame();
        state.voxelCache = voxelSurface(state.cloud, { cell: 0.06, maxTriangles: 300000 });
    }
    return state.voxelCache;
}

$("expGLB").addEventListener("click", () => run("Gerando GLB…", async () => {
    const surface = await exportSurface();
    const msg = await deliver(exportGLB(state.cloud, { walls: state.walls, name: $("projName").value, surface, includePoints: !surface }), `${baseName()}.glb`, "model/gltf-binary");
    setStatus(`GLB: ${msg}. ${surface ? "Superfície escaneada" : "Nuvem em pontos"}${state.walls.length ? ` + ${state.walls.length} paredes` : ""}, Y para cima.`, "good");
}));
$("expPLY").addEventListener("click", () => run("Gerando PLY…", async () => {
    const msg = await deliver(exportPLY(state.cloud), `${baseName()}-tratada.ply`, "application/octet-stream");
    setStatus(`PLY: ${msg}. Abre no CloudCompare e no ReCap (para levar ao Revit como RCP).`, "good");
}));
$("expXKT").addEventListener("click", () => run("Gerando XKT (xeokit)…", async () => {
    const surface = await exportSurface();
    const buf = await exportXKT(state.cloud, { walls: state.walls, name: $("projName").value, surface, includePoints: !surface });
    const msg = await deliver(buf, `${baseName()}.xkt`, "application/octet-stream");
    setStatus(`XKT: ${msg}. Mesmo formato dos modelos do viewer 3Datt.`, "good");
}));
$("expIFC").addEventListener("click", () => run("Gerando IFC4…", async () => {
    const surface = await exportSurface();
    if (!state.walls.length && !state.footprint && !surface && !$("ifcCloud").checked) throw new Error("Detecte as paredes (passo 4) ou marque “Incluir superfície escaneada”.");
    setStatus("Escrevendo o IFC…", "busy"); await nextFrame();
    const text = buildIFC({
        surface,
        projectName: $("projName").value, spaceName: $("spaceName").value, fileName: `${baseName()}.ifc`,
        walls: state.walls, floor: state.footprint, height: num("height", 2.8),
        cloud: state.cloud, includeCloud: $("ifcCloud").checked, origin: state.cloud.origin
    });
    const msg = await deliver(new Blob([text], { type: "application/x-step" }), `${baseName()}.ifc`, "application/x-step");
    setStatus(`IFC4: ${msg}. ${state.walls.length} IfcWall${state.footprint ? ", IfcSlab e IfcSpace" : ""}${surface ? ` + superfície escaneada (${fmt.format(surface.indices.length / 3)} triângulos)` : ""}${$("ifcCloud").checked ? " + nuvem" : ""}. Abre no viewer 3D do site.`, "good");
}));
$("expJSON").addEventListener("click", () => run("Gerando relatório…", async () => {
    const msg = await deliver(exportMetadata({ cloud: state.cloud, walls: state.walls, footprint: state.footprint, height: num("height", 2.8), fileName: state.fileName }), `${baseName()}-levantamento.json`, "application/json");
    setStatus(`Relatório JSON: ${msg}.`, "good");
}));

// ---------------------------------------------------------------------------
// Vista, painel
// ---------------------------------------------------------------------------
function showTab(which) {
    const is3d = which === "3d" && viewer.ok;
    $("view3d").hidden = !is3d; $("plan").hidden = is3d; $("labels").hidden = !is3d;
    $("tab3d").classList.toggle("selected", is3d); $("tabPlan").classList.toggle("selected", !is3d);
    $("tab3d").setAttribute("aria-selected", is3d); $("tabPlan").setAttribute("aria-selected", !is3d);
    if (is3d) viewer.resize(); else { plan.resize(); }
}
$("tab3d").addEventListener("click", () => showTab("3d"));
$("tabPlan").addEventListener("click", () => { showTab("plan"); plan.fit(); });
$("colorMode").addEventListener("change", () => viewer.setColorMode($("colorMode").value));
$("pointSize").addEventListener("input", () => viewer.setPointSize(+$("pointSize").value));
$("fit").addEventListener("click", () => ($("plan").hidden ? viewer.fit() : plan.fit()));
$("sheetHandle").addEventListener("click", () => $("panel").classList.toggle("expanded"));

let ceilingHidden = false;
function setCeilingHidden(on) {
    ceilingHidden = on && !!state.cloud;
    let z = null;
    if (ceilingHidden) {
        const top = state.leveled ? num("height", 2.8) : bounds(state.cloud.positions).max[2];
        z = top - 0.25;
    }
    viewer.setClipZ(z);
    $("ceiling").classList.toggle("active", ceilingHidden);
}
$("ceiling").addEventListener("click", () => setCeilingHidden(!ceilingHidden));

// Para testes automatizados e depuração no console
// Sem WebGL: avisa, abre na Planta e mantém o resto do app funcionando
if (!viewer.ok) {
    console.warn("Scan3D sem vista 3D:", viewer.error);
    $("glError").hidden = false;
    $("tab3d").disabled = true;
    $("tab3d").title = "Vista 3D indisponível: WebGL desligado neste navegador";
    $("colorMode").disabled = true; $("pointSize").disabled = true; $("ceiling").hidden = true;
    $("glRetry").addEventListener("click", () => location.reload());
    $("glClose").addEventListener("click", () => { $("glError").hidden = true; });
    showTab("plan");
}

window.scan3d = { state, importFile, viewer, plan };
registerServiceWorker();
setupInstallTip($("installTip"));
setupFileHandling(importFile);
setupOnlineIndicator($("offline"));
updateUI();
