// Scan3D: nuvem sintética de um ambiente (como sai do iPhone: Y para cima, inclinada e girada)
// → importar → nivelar → detectar paredes → contorno → exportar GLB/PLY/XKT/IFC.
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

const mod = (p) => import(pathToFileURL(path.join(__dirname, "..", "scan3d", p)).href);

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

/**
 * Sala 5,0 × 4,0 m, pé-direito 2,70 m, divisória interna em x = 3,00 (e = 12 cm, y de 0 a 2,5 m),
 * janela na parede y = 4 (x 1–2 m, z 1,0–2,1 m) e uma mesa. Pontos ~ a cada 2 cm, ruído 4 mm.
 */
function syntheticRoom() {
    const r = rng(7);
    const pts = [], cols = [];
    const noise = () => (r() - 0.5) * 0.008;
    const push = (x, y, z, c) => { pts.push(x + noise(), y + noise(), z + noise()); cols.push(...c); };
    const step = 0.02;
    for (let x = 0; x <= 5; x += step) for (let y = 0; y <= 4; y += step) { push(x, y, 0, [150, 120, 90]); if (r() < 0.6) push(x, y, 2.7, [240, 240, 240]); }
    for (let t = 0; t <= 5; t += step) for (let z = 0; z <= 2.7; z += step) {
        push(t, 0, z, [220, 210, 200]);
        const inWindow = t > 1 && t < 2 && z > 1.0 && z < 2.1;
        if (!inWindow) push(t, 4, z, [220, 210, 200]);
    }
    for (let t = 0; t <= 4; t += step) for (let z = 0; z <= 2.7; z += step) { push(0, t, z, [210, 220, 200]); push(5, t, z, [210, 220, 200]); }
    for (let t = 0; t <= 2.5; t += step) for (let z = 0; z <= 2.7; z += step) { push(2.94, t, z, [200, 200, 230]); push(3.06, t, z, [200, 200, 230]); }
    for (let x = 0.5; x <= 1.5; x += step) for (let y = 2.8; y <= 3.4; y += step) push(x, y, 0.75, [90, 60, 30]);
    // pose do celular: gira 17° em Z, inclina 2° em X, desloca, e passa para Y-up (ARKit)
    const yaw = 17 * Math.PI / 180, tilt = 2 * Math.PI / 180;
    const out = new Float64Array(pts.length);
    for (let i = 0; i < pts.length; i += 3) {
        let x = pts[i] - 2.5, y = pts[i + 1] - 2, z = pts[i + 2] - 1.4;
        [x, y] = [x * Math.cos(yaw) - y * Math.sin(yaw), x * Math.sin(yaw) + y * Math.cos(yaw)];
        [y, z] = [y * Math.cos(tilt) - z * Math.sin(tilt), y * Math.sin(tilt) + z * Math.cos(tilt)];
        out[i] = x + 0.3; out[i + 1] = z + 0.1; out[i + 2] = -(y - 0.2); // Z-up → Y-up
    }
    return { positions: out, colors: Uint8Array.from(cols), count: pts.length / 3 };
}

function plyBinaryYUp(room) {
    const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${room.count}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`;
    const hb = Buffer.from(header, "ascii");
    const buf = Buffer.alloc(hb.length + room.count * 15);
    hb.copy(buf, 0);
    let o = hb.length;
    for (let i = 0; i < room.count; i++) {
        buf.writeFloatLE(room.positions[i * 3], o); buf.writeFloatLE(room.positions[i * 3 + 1], o + 4); buf.writeFloatLE(room.positions[i * 3 + 2], o + 8);
        buf[o + 12] = room.colors[i * 3]; buf[o + 13] = room.colors[i * 3 + 1]; buf[o + 14] = room.colors[i * 3 + 2];
        o += 15;
    }
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
}

(async () => {
    const parsers = await mod("core/parsers.js");
    const proc = await mod("core/process.js");
    const walls = await mod("core/walls.js");
    const grid = await mod("core/walls-grid.js");
    const geom = await mod("core/wallgeom.js");
    const surf = await mod("core/surface.js");
    const exp = await mod("core/exporters.js");
    const ifc = await mod("core/ifc-writer.js");

    // ---------- utilitários IFC ----------
    assert.strictEqual(ifc.newGlobalId(new Uint8Array(16)).length, 22);
    assert.strictEqual(ifc.newGlobalId(new Uint8Array(16)), "0000000000000000000000");
    assert.strictEqual(ifc.newGlobalId(new Uint8Array(16).fill(255)), "3$$$$$$$$$$$$$$$$$$$$$");
    assert.strictEqual(ifc.real(1), "1.");
    assert.strictEqual(ifc.real(-0.000001), "0.");
    assert.strictEqual(ifc.real(2.5), "2.5");
    assert.strictEqual(ifc.str("Edificação d'água"), "'Edifica\\X2\\00E7\\X0\\\\X2\\00E3\\X0\\o d''\\X2\\00E1\\X0\\gua'");

    // ---------- importadores ----------
    const room = syntheticRoom();
    const parsed = parsers.parseFile("sala.ply", plyBinaryYUp(room));
    assert.strictEqual(parsed.kind, "cloud");
    let cloud = parsed.cloud;
    assert.strictEqual(cloud.count, room.count);
    assert.ok(cloud.colors, "cores lidas");

    const ascii = "ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face 0\nproperty list uchar int vertex_indices\nend_header\n1 2 3 255 0 0\n4 5 6 0 255 0\n";
    const pa = parsers.parsePLY(new TextEncoder().encode(ascii).buffer);
    assert.deepStrictEqual(Array.from(pa.cloud.positions), [1, 2, 3, 4, 5, 6]);
    assert.deepStrictEqual(Array.from(pa.cloud.colors), [255, 0, 0, 0, 255, 0]);

    const xyz = parsers.parseXYZ(new TextEncoder().encode("2\n1,5;2,5;3,0;10;20;30\n4,0;5,0;6,0;40;50;60\n").buffer);
    assert.deepStrictEqual(Array.from(xyz.positions), [1.5, 2.5, 3, 4, 5, 6]);
    assert.deepStrictEqual(Array.from(xyz.colors), [10, 20, 30, 40, 50, 60]);

    // LAS 1.2 formato 2 com coordenadas UTM (precisão preservada pela origem)
    const las = Buffer.alloc(227 + 2 * 26);
    las.write("LASF", 0, "ascii"); las[24] = 1; las[25] = 2;
    las.writeUInt16LE(227, 94); las.writeUInt32LE(227, 96); las[104] = 2; las.writeUInt16LE(26, 105); las.writeUInt32LE(2, 107);
    las.writeDoubleLE(0.001, 131); las.writeDoubleLE(0.001, 139); las.writeDoubleLE(0.001, 147);
    las.writeDoubleLE(750000, 155); las.writeDoubleLE(310000, 163); las.writeDoubleLE(0, 171);
    [[1234, 5678, 90, 65535], [2234, 6678, 1090, 256]].forEach(([x, y, z, c], i) => {
        const o = 227 + i * 26;
        las.writeInt32LE(x, o); las.writeInt32LE(y, o + 4); las.writeInt32LE(z, o + 8);
        las.writeUInt16LE(c, o + 20); las.writeUInt16LE(c, o + 22); las.writeUInt16LE(c, o + 24);
    });
    const lasCloud = parsers.parseLAS(las.buffer.slice(las.byteOffset, las.byteOffset + las.length));
    assert.deepStrictEqual(lasCloud.origin, [750001, 310005, 0]);
    assert.ok(Math.abs(lasCloud.positions[0] - 0.234) < 1e-4 && Math.abs(lasCloud.positions[3] - 1.234) < 1e-4);
    assert.deepStrictEqual(Array.from(lasCloud.colors), [255, 255, 255, 1, 1, 1]);
    assert.throws(() => { const l2 = Buffer.from(las); l2[104] = 0x82; parsers.parseLAS(l2.buffer.slice(l2.byteOffset, l2.byteOffset + l2.length)); }, /LAZ/);

    // OBJ com faces → malha → nuvem por amostragem de área (1 m² a 5 cm ≈ 400 pontos)
    const obj = parsers.parseOBJ(new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n").buffer);
    assert.strictEqual(obj.kind, "mesh");
    const objCloud = parsers.meshToCloud(obj.mesh, { spacing: 0.05 });
    assert.ok(Math.abs(objCloud.count - 400) < 60, `amostragem OBJ: ${objCloud.count}`);

    // ---------- nivelar ----------
    assert.strictEqual(cloud.upAxis, "y", "palpite: Y para cima");
    cloud = proc.toZUp(cloud);
    const lv = proc.levelFloor(cloud);
    cloud = lv.cloud;
    assert.ok(lv.height && Math.abs(lv.height - 2.7) < 0.05, `pé-direito ${lv.height}`);
    // piso em z≈0: a mediana dos pontos baixos fica a menos de 1 cm
    const b = proc.bounds(cloud.positions);
    assert.ok(Math.abs(b.min[2]) < 0.03, `piso em ${b.min[2]}`);
    assert.ok(Math.abs(b.max[2] - 2.7) < 0.05, `teto em ${b.max[2]}`);

    // ---------- paredes (detecção na nuvem: ocupação vertical + esqueleto) ----------
    let det = grid.detectWallsInCloud(cloud, {});
    cloud = proc.transformCloud(cloud, proc.rotationZ(-det.angle));
    det = grid.detectWallsInCloud(cloud, {});
    const W = det.walls;
    const lens = W.map((w) => geom.wallLength(w));
    const paired = W.filter((w) => w.paired);
    assert.strictEqual(paired.length, 1, `divisória pareada: ${JSON.stringify(W)}`);
    assert.ok(Math.abs(paired[0].thickness - 0.12) < 0.025, `espessura divisória ${paired[0].thickness}`);
    // a janela (com peitoril) não quebra a parede: 4 externas + divisória
    if (W.length !== 5) console.log(JSON.stringify(W.map((w) => [w.id, w.a.map((v) => +v.toFixed(2)), w.b.map((v) => +v.toFixed(2)), w.thickness, w.paired])));
    assert.strictEqual(W.length, 5, `paredes detectadas: ${W.length} ${lens.map((l) => l.toFixed(2))}`);
    const sorted = lens.slice().sort((x, y) => y - x);
    assert.ok(Math.abs(sorted[0] - 5.15) < 0.15 && Math.abs(sorted[1] - 5.15) < 0.15, `maiores: ${sorted.map((l) => l.toFixed(2))}`);
    assert.ok(Math.abs(sorted[2] - 4.15) < 0.15 && Math.abs(sorted[3] - 4.15) < 0.15, `médias: ${sorted.map((l) => l.toFixed(2))}`);
    for (const w of W) {
        assert.strictEqual(w.kind, "line");
        assert.ok(!w.lean, `parede vertical marcada inclinada: ${w.id} ${w.lean}`);
        assert.ok(Math.abs(w.height - 2.7) < 0.15, `altura medida ${w.height}`);
        const ang = Math.abs(Math.atan2(w.b[1] - w.a[1], w.b[0] - w.a[0])) % (Math.PI / 2);
        assert.ok(Math.min(ang, Math.PI / 2 - ang) < 0.02, `parede inclinada ${ang}`);
    }
    // a mesa (0,75 m) não vira parede
    assert.ok(!W.some((w) => geom.distanceToWall(w, [-1.5 + 0.5 + 0.5, 0.8]) < 0.2 && geom.wallLength(w) < 1.2), "mesa virou parede");

    // ---------- contorno do piso ----------
    const floorXY = [];
    for (let i = 0; i < cloud.count; i++) if (Math.abs(cloud.positions[i * 3 + 2]) < 0.06) floorXY.push(cloud.positions[i * 3], cloud.positions[i * 3 + 1]);
    const fp = walls.footprint(Float32Array.from(floorXY));
    assert.ok(Math.abs(fp.area - 20) < 0.8, `área do piso ${fp.area}`);
    assert.ok(fp.polygon.length >= 4 && fp.polygon.length <= 12, `vértices ${fp.polygon.length}`);

    // ---------- parede curva e muro inclinado ----------
    {
        const r2 = rng(11), pts = [];
        const noise = () => (r2() - 0.5) * 0.01;
        const addSurface = (path, zTop, lean = 0) => { // path: pontos do pé da parede; lean: m/m para a esquerda
            for (let i = 0; i < path.length - 1; i++) {
                const a = path[i], b = path[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
                const n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
                for (let t = 0; t < L; t += 0.02) for (let z = 0; z <= zTop; z += 0.02) {
                    const x = a[0] + (b[0] - a[0]) * t / L + n[0] * lean * z, y = a[1] + (b[1] - a[1]) * t / L + n[1] * lean * z;
                    pts.push(x + noise(), y + noise(), z + noise());
                }
            }
        };
        // piso só do ambiente: entre a parede curva (r = 4) e o muro (x = 8)
        for (let x = 0; x <= 8; x += 0.03) for (let y = -5; y <= 5; y += 0.03) if (Math.hypot(x, y) > 4.03 && x < 7.97) pts.push(x, y, noise() * 0.5);
        // arco de raio 4 m centrado em (0,0), de -60° a 60° (parede curva de ~8,4 m)
        const arc = [];
        for (let a = -60; a <= 60; a += 2) arc.push([4 * Math.cos(a * Math.PI / 180), 4 * Math.sin(a * Math.PI / 180)]);
        addSurface(arc, 3.0);
        // muro inclinado: pé em x = 8, de y = -5 a 5, deitando 0,35 m/m para dentro (−x)
        addSurface([[8, -5], [8, 5]], 3.5, 0.35); // sentido +y: a esquerda é −x
        const c2 = { positions: Float32Array.from(pts), colors: null, count: pts.length / 3, origin: [0, 0, 0] };
        const d2 = grid.detectWallsInCloud(c2, { orthogonal: false });
        const arcs = d2.walls.filter((w) => w.kind === "arc");
        assert.strictEqual(arcs.length, 1, `arco: ${JSON.stringify(d2.walls.map((w) => [w.kind, geom.wallLength(w).toFixed(2), w.lean]))}`);
        const circ = geom.circleFrom3(arcs[0].a, arcs[0].m, arcs[0].b);
        // face medida em r = 4; parede de 15 cm deslocada para o lado sem piso (dentro do círculo → r = 3,925)
        assert.ok(Math.abs(circ.r - 3.925) < 0.06 && Math.hypot(circ.c[0], circ.c[1]) < 0.12, `círculo ${JSON.stringify(circ)}`);
        assert.ok(Math.abs(geom.wallLength(arcs[0]) - 8.4) < 0.8, `comprimento do arco ${geom.wallLength(arcs[0])}`);
        const inc = d2.walls.filter((w) => w.lean);
        assert.strictEqual(inc.length, 1, `inclinado: ${JSON.stringify(d2.walls.map((w) => [w.kind, w.lean]))}`);
        assert.ok(Math.abs(Math.abs(inc[0].lean) - 0.35) < 0.05, `lean ${inc[0].lean}`);
        assert.ok(Math.abs(inc[0].height - 3.5) < 0.25, `altura do muro ${inc[0].height}`);
        // pé do muro: face em x = 8 → eixo em 8,075 (para fora)
        const midX = (inc[0].a[0] + inc[0].b[0]) / 2;
        assert.ok(Math.abs(midX - 8.075) < 0.06, `pé do muro em x=${midX}`);
        // topo deita para −x: o sólido inclinado tem o topo em x ≈ 8 − 0,35 × 3,5
        const mesh = geom.wallMesh(inc[0]);
        let topX = 0, nTop = 0;
        for (let i = 0; i < mesh.positions.length; i += 3) if (mesh.positions[i + 2] > inc[0].height - 0.01) { topX += mesh.positions[i]; nTop++; }
        assert.ok(Math.abs(topX / nTop - (8.075 - 0.35 * inc[0].height)) < 0.1, `topo em x=${topX / nTop} ${JSON.stringify(inc[0])}`);
        const ifc2 = ifc.buildIFC({ walls: d2.walls, height: 3 });
        assert.ok(/'Tessellation'/.test(ifc2) && /IFCARBITRARYCLOSEDPROFILEDEF/.test(ifc2), "IFC com curva e inclinada");
        if (process.env.SCAN3D_OUT) require("fs").writeFileSync(require("path").join(process.env.SCAN3D_OUT, "curva-inclinada.ifc"), ifc2);
    }

    // ---------- superfície (malha) ----------
    {
        const objMesh = parsers.parseOBJ(new TextEncoder().encode("v 0 0 0 255 0 0\nv 1 0 0 255 0 0\nv 1 1 0 0 0 255\nv 0 1 0 0 0 255\nf 1 2 3\nf 1 3 4\n").buffer);
        const sf = surf.meshToSurface(objMesh.mesh);
        assert.strictEqual(sf.indices.length, 6);
        const groups = surf.colorGroups(sf);
        assert.ok(groups.length >= 1 && groups.length <= 2);
        const vs = surf.voxelSurface({ positions: Float32Array.from([0.01, 0.01, 0.01, 0.15, 0.01, 0.01]), colors: Uint8Array.from([255, 0, 0, 0, 255, 0]), count: 2 }, { cell: 0.1 });
        assert.strictEqual(vs.indices.length / 3, 20, "2 voxels vizinhos = 10 faces expostas");
    }

    // ---------- exportadores ----------
    const small = proc.voxelDownsample(cloud, 0.05);
    assert.ok(small.count < cloud.count / 4 && small.count > 5000, `voxel ${small.count}`);
    const clean = proc.removeOutliers(small);
    assert.ok(clean.count > small.count * 0.95);

    const voxSurf = surf.voxelSurface(small, { cell: 0.1 });
    const glb = exp.exportGLB(small, { walls: W });
    const back = parsers.parseGLTF(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), "glb");
    assert.strictEqual(back.parts[0].positions.length / 3, small.count, "GLB relido");
    assert.strictEqual(back.parts.length, 1 + W.length);
    const glb2 = exp.exportGLB(small, { walls: W, surface: voxSurf, includePoints: false });
    const back2 = parsers.parseGLTF(glb2.buffer.slice(glb2.byteOffset, glb2.byteOffset + glb2.byteLength), "glb");
    assert.ok(back2.parts.length > W.length && back2.parts.every((p) => p.indices), "GLB com superfície");
    // Y-up no GLB: o maior y do GLB é o teto
    let maxY = -Infinity; for (let i = 1; i < back.parts[0].positions.length; i += 3) maxY = Math.max(maxY, back.parts[0].positions[i]);
    assert.ok(Math.abs(maxY - 2.7) < 0.06);

    const ply = exp.exportPLY(small);
    const plyBack = parsers.parsePLY(ply.buffer.slice(ply.byteOffset, ply.byteOffset + ply.byteLength));
    assert.strictEqual(plyBack.cloud.count, small.count);

    const lib = await mod("vendor/xkt-points.js");
    const xkt = await exp.exportXKT(small, { walls: W, lib, surface: voxSurf });
    assert.ok(xkt.byteLength > 10000, `XKT ${xkt.byteLength} bytes`);
    assert.strictEqual(new DataView(xkt).getUint32(0, true) & 0x7fffffff, 12, "XKT v12 (mesma versão do conversor IFC do viewer)");

    let seed = 1;
    const text = ifc.buildIFC({ walls: W, floor: fp, height: 2.7, cloud: small, includeCloud: true, surface: voxSurf, maxCloudPoints: 2000, now: new Date("2026-12-02T12:00:00Z"), randomBytes: () => { const a = new Uint8Array(16); a[15] = seed & 255; a[14] = seed++ >> 8; return a; } });
    assert.ok(text.startsWith("ISO-10303-21;"));
    assert.strictEqual((text.match(/IFCWALL\(/g) || []).length, W.length);
    assert.strictEqual((text.match(/IFCSLAB\(/g) || []).length, 1);
    assert.strictEqual((text.match(/IFCSPACE\(/g) || []).length, 1);
    assert.ok(/'PointCloud'/.test(text));
    assert.ok(/IFCTRIANGULATEDFACESET/.test(text) && /IFCSTYLEDITEM/.test(text), "superfície colorida no IFC");
    // referências: todo #n usado existe
    const max = (text.match(/^#(\d+)=/gm) || []).length;
    for (const m of text.matchAll(/#(\d+)/g)) assert.ok(+m[1] >= 1 && +m[1] <= max, `referência inexistente #${m[1]}`);

    if (process.env.SCAN3D_OUT) {
        const fs = require("fs");
        fs.mkdirSync(process.env.SCAN3D_OUT, { recursive: true });
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "sala.ifc"), text);
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "sala.glb"), glb);
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "sala-superficie.glb"), glb2);
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "sala.xkt"), Buffer.from(xkt));
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "sala-entrada-yup.ply"), Buffer.from(plyBinaryYUp(room)));
        fs.writeFileSync(path.join(process.env.SCAN3D_OUT, "paredes.json"), JSON.stringify(W, null, 1));
    }
    console.log(`scan3d-core: OK (${room.count} pts, ${W.length} paredes, piso ${fp.area.toFixed(2)} m², pé-direito ${lv.height.toFixed(2)} m)`);
})().catch((e) => { console.error(e); process.exit(1); });
