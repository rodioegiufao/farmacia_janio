// Vista 3D (three.js). Coordenadas do levantamento são Z para cima; a câmera usa up = +Z.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { wallBox } from "./core/exporters.js";

const MAX_DISPLAY = /iPhone|iPad|Android/i.test(navigator.userAgent) ? 1_200_000 : 3_000_000;

/** Vista substituta quando o navegador não cria contexto WebGL: o resto do app continua funcionando. */
function createNullViewer(error) {
    let count = 0;
    const noop = () => {};
    return {
        ok: false, error,
        setCloud(c) { count = c ? c.count : 0; },
        setWalls: noop, setSurface: noop, setCropBox: noop, setSlice: noop, fit: noop, setClipZ: noop, pick: () => null,
        addMeasure: () => 0, addMarker: noop, clearTemp: noop, clearMeasures: noop,
        setPointSize: noop, setColorMode: noop, resize: noop,
        get displayed() { return count; }
    };
}

export function webglAvailable() {
    try {
        const c = document.createElement("canvas");
        return !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch { return false; }
}

export function createViewer3D(canvas, labelsEl) {
    if (!webglAvailable()) return createNullViewer(new Error("WebGL indisponível"));
    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch (e) {
        return createNullViewer(e);
    }
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.01, 5000);
    camera.up.set(0, 0, 1);
    camera.position.set(6, -8, 6);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;

    scene.add(new THREE.AmbientLight(0xffffff, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 0.8); sun.position.set(3, -5, 8); scene.add(sun);
    const grid = new THREE.GridHelper(20, 20, 0x2e5d57, 0x1a3343);
    grid.rotation.x = Math.PI / 2; // plano XY
    grid.material.transparent = true; grid.material.opacity = 0.55;
    scene.add(grid);

    const groupWalls = new THREE.Group(); scene.add(groupWalls);
    const groupMeasure = new THREE.Group(); scene.add(groupMeasure);
    let points = null, cropHelper = null, sliceHelper = null;
    let displayIndex = null; // índices exibidos (subamostragem só para a tela)
    let pointSize = 2, colorMode = "rgb";
    let clipPlanes = []; // corte horizontal para ver o interior (oculta o teto)
    let cloudRef = null;
    const labels = [];

    function resize() {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        dirty = true;
        camera.aspect = w / h;
        if (w < 760) camera.setViewOffset(w, h, 0, h * 0.23, w, h); else camera.clearViewOffset();
        camera.updateProjectionMatrix();
    }
    new ResizeObserver(resize).observe(canvas);

    function heightColor(t) {
        // azul → verde → amarelo → vermelho
        const stops = [[0.16, 0.36, 0.85], [0.2, 0.8, 0.6], [0.98, 0.85, 0.3], [0.95, 0.35, 0.3]];
        const x = Math.min(0.999, Math.max(0, t)) * (stops.length - 1), i = Math.floor(x), f = x - i;
        return stops[i].map((v, k) => v + (stops[i + 1][k] - v) * f);
    }

    function buildColors(cloud, idx, zmin, zmax) {
        const n = idx ? idx.length : cloud.count;
        const col = new Float32Array(n * 3);
        for (let j = 0; j < n; j++) {
            const i = idx ? idx[j] : j;
            if ((colorMode === "rgb" || colorMode === "mesh") && cloud.colors) {
                col[j * 3] = cloud.colors[i * 3] / 255; col[j * 3 + 1] = cloud.colors[i * 3 + 1] / 255; col[j * 3 + 2] = cloud.colors[i * 3 + 2] / 255;
            } else {
                const c = heightColor((cloud.positions[i * 3 + 2] - zmin) / Math.max(zmax - zmin, 1e-6));
                col[j * 3] = c[0]; col[j * 3 + 1] = c[1]; col[j * 3 + 2] = c[2];
            }
        }
        return col;
    }

    function setCloud(cloud, { keepCamera = false } = {}) {
        cloudRef = cloud;
        if (points) { scene.remove(points); points.geometry.dispose(); points.material.dispose(); points = null; }
        if (!cloud) return;
        displayIndex = null;
        let n = cloud.count;
        if (n > MAX_DISPLAY) {
            const step = n / MAX_DISPLAY;
            displayIndex = new Uint32Array(MAX_DISPLAY);
            for (let j = 0; j < MAX_DISPLAY; j++) displayIndex[j] = Math.floor(j * step);
            n = MAX_DISPLAY;
        }
        const pos = new Float32Array(n * 3);
        let zmin = Infinity, zmax = -Infinity;
        for (let j = 0; j < n; j++) {
            const i = displayIndex ? displayIndex[j] : j;
            pos[j * 3] = cloud.positions[i * 3]; pos[j * 3 + 1] = cloud.positions[i * 3 + 1]; pos[j * 3 + 2] = cloud.positions[i * 3 + 2];
            if (pos[j * 3 + 2] < zmin) zmin = pos[j * 3 + 2]; if (pos[j * 3 + 2] > zmax) zmax = pos[j * 3 + 2];
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        geom.setAttribute("color", new THREE.BufferAttribute(buildColors(cloud, displayIndex, zmin, zmax), 3));
        geom.computeBoundingSphere();
        geom.computeBoundingBox();
        geom.userData = { zmin, zmax };
        const mat = new THREE.PointsMaterial({ size: pointSize, sizeAttenuation: false, vertexColors: true, clippingPlanes: clipPlanes });
        points = new THREE.Points(geom, mat);
        scene.add(points);
        const bb = geom.boundingBox;
        grid.position.set((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, Math.min(0, bb.min.z));
        const span = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, 2);
        grid.scale.setScalar(Math.ceil(span / 20 + 0.5));
        applyMode();
        if (!keepCamera) fit();
    }

    let surfaceMesh = null;
    function setSurface(surf) {
        if (surfaceMesh) { scene.remove(surfaceMesh); surfaceMesh.geometry.dispose(); surfaceMesh.material.dispose(); surfaceMesh = null; }
        if (!surf?.indices?.length) { applyMode(); return; }
        const nt = surf.indices.length / 3;
        const pos = new Float32Array(nt * 9), col = new Float32Array(nt * 9);
        for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
            const v = surf.indices[t * 3 + k];
            pos[t * 9 + k * 3] = surf.positions[v * 3]; pos[t * 9 + k * 3 + 1] = surf.positions[v * 3 + 1]; pos[t * 9 + k * 3 + 2] = surf.positions[v * 3 + 2];
            col[t * 9 + k * 3] = surf.colors[t * 3] / 255; col[t * 9 + k * 3 + 1] = surf.colors[t * 3 + 1] / 255; col[t * 9 + k * 3 + 2] = surf.colors[t * 3 + 2] / 255;
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        g.setAttribute("color", new THREE.BufferAttribute(col, 3));
        surfaceMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, clippingPlanes: clipPlanes }));
        scene.add(surfaceMesh);
        applyMode();
    }
    function applyMode() {
        const meshMode = colorMode === "mesh" && surfaceMesh;
        if (surfaceMesh) surfaceMesh.visible = !!meshMode;
        if (points) points.visible = !meshMode;
    }

    function refreshColors() {
        applyMode();
        if (colorMode === "mesh") return;
        if (!points || !cloudRef) return;
        const { zmin, zmax } = points.geometry.userData;
        points.geometry.setAttribute("color", new THREE.BufferAttribute(buildColors(cloudRef, displayIndex, zmin, zmax), 3));
    }

    function fit() {
        if (!points) return;
        const s = points.geometry.boundingSphere;
        const r = Math.max(s.radius, 0.5);
        const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
        // no celular o painel cobre a metade de baixo: desloca o centro óptico para cima
        const sheet = w < 760 ? h * 0.46 : 0;
        if (sheet) camera.setViewOffset(w, h, 0, sheet / 2, w, h); else camera.clearViewOffset();
        const vfov = camera.fov * Math.PI / 180;
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
        const visible = (h - sheet) / h; // fração útil da altura
        const half = Math.min(Math.atan(Math.tan(vfov / 2) * visible), hfov / 2);
        controls.target.copy(s.center);
        const dir = new THREE.Vector3(0.55, -0.75, 0.6).normalize();
        camera.position.copy(s.center).addScaledVector(dir, r / Math.sin(half) * 0.95);
        camera.near = r / 500; camera.far = r * 50; camera.updateProjectionMatrix();
        controls.update();
    }

    /** Oculta o que estiver acima de z (null desliga). */
    function setClipZ(z) {
        clipPlanes.length = 0;
        if (z !== null && z !== undefined) clipPlanes.push(new THREE.Plane(new THREE.Vector3(0, 0, -1), z));
        if (points) points.material.needsUpdate = true;
        if (surfaceMesh) surfaceMesh.material.needsUpdate = true;
        groupWalls.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
    }

    function setWalls(walls, selectedId = null) {
        groupWalls.clear();
        for (const w of walls) {
            const box = wallBox(w);
            const g = new THREE.BufferGeometry();
            g.setAttribute("position", new THREE.BufferAttribute(box.positions, 3));
            g.setIndex(new THREE.BufferAttribute(box.indices, 1));
            g.computeVertexNormals();
            const sel = w.id === selectedId;
            const m = new THREE.MeshLambertMaterial({ color: sel ? 0x56fbbf : (w.paired ? 0xd9e4ef : 0xffd58a), transparent: true, opacity: sel ? 0.55 : 0.32, side: THREE.DoubleSide, depthWrite: false, clippingPlanes: clipPlanes });
            const mesh = new THREE.Mesh(g, m);
            groupWalls.add(mesh);
            const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: sel ? 0x56fbbf : 0x8fb3c9, clippingPlanes: clipPlanes }));
            groupWalls.add(edges);
        }
    }

    function setCropBox(box) {
        if (cropHelper) { scene.remove(cropHelper); cropHelper = null; }
        if (!box) return;
        const b3 = new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max));
        cropHelper = new THREE.Box3Helper(b3, 0x56fbbf);
        scene.add(cropHelper);
    }

    function setSlice(z0, z1, bb) {
        if (sliceHelper) { scene.remove(sliceHelper); sliceHelper = null; }
        if (z0 === null || !bb) return;
        const b3 = new THREE.Box3(new THREE.Vector3(bb.min[0], bb.min[1], z0), new THREE.Vector3(bb.max[0], bb.max[1], z1));
        sliceHelper = new THREE.Box3Helper(b3, 0xffcf7a);
        scene.add(sliceHelper);
    }

    // ---------------- medição ----------------
    const raycaster = new THREE.Raycaster();
    function pick(clientX, clientY) {
        if (!points) return null;
        const rect = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const dist = camera.position.distanceTo(controls.target);
        raycaster.params.Points.threshold = Math.max(0.005, dist * 0.006);
        if (surfaceMesh?.visible) {
            const h = raycaster.intersectObject(surfaceMesh, false)[0];
            return h ? [h.point.x, h.point.y, h.point.z] : null;
        }
        const hits = raycaster.intersectObject(points, false);
        if (!hits.length) return null;
        // entre os pontos sob o cursor, o mais próximo da câmera
        hits.sort((a, b) => a.distanceToRay - b.distanceToRay || a.distance - b.distance);
        const best = hits.slice(0, 8).sort((a, b) => a.distance - b.distance)[0];
        const p = points.geometry.attributes.position;
        return [p.getX(best.index), p.getY(best.index), p.getZ(best.index)];
    }

    function addMeasure(a, b) {
        const geom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
        const line = new THREE.Line(geom, new THREE.LineBasicMaterial({ color: 0x56fbbf, depthTest: false }));
        line.renderOrder = 10;
        groupMeasure.add(line);
        for (const p of [a, b]) {
            const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0x56fbbf, depthTest: false }));
            dot.position.set(...p); dot.renderOrder = 11; dot.userData.marker = true;
            groupMeasure.add(dot);
        }
        const el = document.createElement("div");
        el.className = "mlabel";
        const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        el.textContent = `${d.toFixed(3)} m`;
        labelsEl.appendChild(el);
        labels.push({ el, at: new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2) });
        return d;
    }
    function addMarker(p) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffcf7a, depthTest: false }));
        dot.position.set(...p); dot.renderOrder = 11; dot.userData.marker = true; dot.userData.temp = true;
        groupMeasure.add(dot);
    }
    function clearTemp() { for (const o of [...groupMeasure.children]) if (o.userData.temp) groupMeasure.remove(o); }
    function clearMeasures() { groupMeasure.clear(); labels.splice(0).forEach((l) => l.el.remove()); }

    const tmp = new THREE.Vector3();
    // desenha só quando algo muda (economiza bateria no celular e não trava em GPUs fracas)
    let dirty = true;
    controls.addEventListener("change", () => { dirty = true; });
    function loop() {
        requestAnimationFrame(loop);
        const moved = controls.update();
        if (!dirty && !moved) return;
        dirty = false;
        if (canvas.offsetParent === null) { dirty = true; return; } // aba 3D oculta: desenha quando voltar
        // marcadores com tamanho constante na tela
        const k = camera.position.distanceTo(controls.target) * 0.008;
        for (const o of groupMeasure.children) if (o.userData.marker) o.scale.setScalar(k);
        const rect = canvas.getBoundingClientRect();
        for (const l of labels) {
            tmp.copy(l.at).project(camera);
            const vis = tmp.z < 1 && canvas.offsetParent !== null;
            l.el.style.display = vis ? "" : "none";
            l.el.style.left = `${(tmp.x * 0.5 + 0.5) * rect.width}px`;
            l.el.style.top = `${(-tmp.y * 0.5 + 0.5) * rect.height}px`;
        }
        renderer.render(scene, camera);
    }
    resize();
    loop();

    // se a GPU for perdida depois (driver reiniciou, aba em segundo plano), tenta recuperar
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());

    const api = {
        ok: true,
        setCloud, setWalls, setSurface, setCropBox, setSlice, fit, setClipZ, pick, addMeasure, addMarker, clearTemp, clearMeasures,
        setPointSize(v) { pointSize = v; if (points) points.material.size = v; },
        setColorMode(m) { colorMode = m; refreshColors(); },
        resize,
        get displayed() { return displayIndex ? displayIndex.length : cloudRef?.count || 0; }
    };
    // qualquer chamada da interface pede um novo quadro
    for (const [k, fn] of Object.entries(api)) {
        if (typeof fn === "function" && k !== "pick") api[k] = (...args) => { const r = fn(...args); dirty = true; return r; };
    }
    return api;
}
