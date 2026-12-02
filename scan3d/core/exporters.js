// Exportadores: GLB (pontos + paredes), PLY binário, XKT (xeokit) e utilidades comuns.
// Coordenadas internas: Z para cima (IFC). glTF e XKT usam Y para cima → (x, y, z) ↦ (x, z, -y).

import { wallMesh, wallLength } from "./wallgeom.js";
import { colorGroups } from "./surface.js";

const enc = new TextEncoder();

function toYUp(positions) {
    const out = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) { out[i] = positions[i]; out[i + 1] = positions[i + 2]; out[i + 2] = -positions[i + 1]; }
    return out;
}

function minMax3(a) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) { const v = a[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    return { min, max };
}

/** Sólido de uma parede (reta, curva ou inclinada). Mantido com este nome por compatibilidade. */
export function wallBox(w, z0 = 0) { return wallMesh(w, z0); }

// ---------------------------------------------------------------------------
// GLB
// ---------------------------------------------------------------------------

/**
 * GLB com a nuvem (mode POINTS, COLOR_0) e, opcionalmente, as paredes como malha.
 * @returns Uint8Array
 */
export function exportGLB(cloud, { walls = [], name = "scan3d", surface = null, includePoints = true } = {}) {
    const chunks = [];
    let byteLength = 0;
    const bufferViews = [], accessors = [];
    const add = (typed, target) => {
        const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
        const pad = (4 - (byteLength % 4)) % 4;
        if (pad) { chunks.push(new Uint8Array(pad)); byteLength += pad; }
        bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, ...(target ? { target } : {}) });
        chunks.push(bytes); byteLength += bytes.length;
        return bufferViews.length - 1;
    };
    const nodes = [], meshes = [], materials = [];

    if (includePoints) {
    const pos = toYUp(cloud.positions);
    const mm = minMax3(pos);
    const posView = add(pos, 34962);
    accessors.push({ bufferView: posView, componentType: 5126, count: cloud.count, type: "VEC3", min: mm.min, max: mm.max });
    const attributes = { POSITION: accessors.length - 1 };
    if (cloud.colors) {
        // RGBA de 4 bytes: atributos de vértice precisam de alinhamento a 4 bytes no glTF
        const rgba = new Uint8Array(cloud.count * 4);
        for (let i = 0; i < cloud.count; i++) { rgba[i * 4] = cloud.colors[i * 3]; rgba[i * 4 + 1] = cloud.colors[i * 3 + 1]; rgba[i * 4 + 2] = cloud.colors[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
        const colView = add(rgba, 34962);
        accessors.push({ bufferView: colView, componentType: 5121, normalized: true, count: cloud.count, type: "VEC4" });
        attributes.COLOR_0 = accessors.length - 1;
    }
    materials.push({ name: "pontos", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 }, extensions: { KHR_materials_unlit: {} } });
    meshes.push({ name: "nuvem", primitives: [{ attributes, mode: 0, material: materials.length - 1 }] });
    nodes.push({ name: "Nuvem de pontos", mesh: meshes.length - 1 });
    }

    if (surface?.indices?.length) {
        for (const g of colorGroups(surface)) {
            materials.push({ name: `superficie-${g.color.join("-")}`, pbrMetallicRoughness: { baseColorFactor: [...g.color.map((v) => srgbToLinear(v / 255)), 1], metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true });
            const p = toYUp(g.positions), m2 = minMax3(p);
            const pv = add(p, 34962);
            accessors.push({ bufferView: pv, componentType: 5126, count: p.length / 3, type: "VEC3", min: m2.min, max: m2.max });
            const pa = accessors.length - 1;
            const iv = add(g.indices, 34963);
            accessors.push({ bufferView: iv, componentType: 5125, count: g.indices.length, type: "SCALAR" });
            meshes.push({ name: "superficie", primitives: [{ attributes: { POSITION: pa }, indices: accessors.length - 1, material: materials.length - 1 }] });
            nodes.push({ name: "Superfície escaneada", mesh: meshes.length - 1 });
        }
    }

    if (walls.length) {
        materials.push({ name: "parede", pbrMetallicRoughness: { baseColorFactor: [0.85, 0.87, 0.9, 0.55], metallicFactor: 0, roughnessFactor: 0.9 }, alphaMode: "BLEND", doubleSided: true });
        const wallMat = materials.length - 1;
        for (const w of walls) {
            const box = wallBox(w);
            const p = toYUp(box.positions), m2 = minMax3(p);
            const pv = add(p, 34962);
            accessors.push({ bufferView: pv, componentType: 5126, count: p.length / 3, type: "VEC3", min: m2.min, max: m2.max });
            const pa = accessors.length - 1;
            const iv = add(box.indices, 34963);
            accessors.push({ bufferView: iv, componentType: 5125, count: box.indices.length, type: "SCALAR" });
            meshes.push({ name: w.id || "parede", primitives: [{ attributes: { POSITION: pa }, indices: accessors.length - 1, material: wallMat }] });
            nodes.push({ name: `Parede ${w.id || ""}`.trim(), mesh: meshes.length - 1 });
        }
    }

    const json = {
        asset: { version: "2.0", generator: "3Datt Scan3D" },
        extensionsUsed: ["KHR_materials_unlit"],
        scene: 0,
        scenes: [{ name, nodes: nodes.map((_, i) => i) }],
        nodes, meshes, materials, accessors, bufferViews,
        buffers: [{ byteLength: Math.ceil(byteLength / 4) * 4 }],
        extras: { origem: cloud.origin, eixoVertical: "Y (glTF)" }
    };
    return packGLB(json, chunks, byteLength);
}

function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }

function packGLB(json, chunks, byteLength) {
    let jsonBytes = enc.encode(JSON.stringify(json));
    const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
    const binLen = Math.ceil(byteLength / 4) * 4;
    const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + binLen;
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, jsonBytes.length + jsonPad, true); dv.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.length + i] = 0x20;
    let off = 20 + jsonBytes.length + jsonPad;
    dv.setUint32(off, binLen, true); dv.setUint32(off + 4, 0x004e4942, true);
    off += 8;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
}

// ---------------------------------------------------------------------------
// PLY binário (compatível com CloudCompare, ReCap, Meshlab)
// ---------------------------------------------------------------------------

export function exportPLY(cloud) {
    const hasColor = !!cloud.colors;
    const header = [
        "ply", "format binary_little_endian 1.0", "comment gerado por 3Datt Scan3D (Z para cima, metros)",
        `comment origem ${cloud.origin.join(" ")}`,
        `element vertex ${cloud.count}`, "property float x", "property float y", "property float z",
        ...(hasColor ? ["property uchar red", "property uchar green", "property uchar blue"] : []),
        "end_header", ""
    ].join("\n");
    const hb = enc.encode(header);
    const stride = 12 + (hasColor ? 3 : 0);
    const out = new Uint8Array(hb.length + cloud.count * stride);
    out.set(hb, 0);
    const dv = new DataView(out.buffer);
    let o = hb.length;
    const P = cloud.positions, C = cloud.colors;
    for (let i = 0; i < cloud.count; i++) {
        dv.setFloat32(o, P[i * 3], true); dv.setFloat32(o + 4, P[i * 3 + 1], true); dv.setFloat32(o + 8, P[i * 3 + 2], true);
        if (hasColor) { out[o + 12] = C[i * 3]; out[o + 13] = C[i * 3 + 1]; out[o + 14] = C[i * 3 + 2]; }
        o += stride;
    }
    return out;
}

// ---------------------------------------------------------------------------
// XKT (formato nativo do viewer xeokit do 3Datt)
// ---------------------------------------------------------------------------

const MAX_POINTS_PER_GEOMETRY = 500000; // mesmo limite do parser LAS do xeokit-convert

/**
 * @param lib { XKTModel, writeXKTModelToArrayBuffer } — bundle vendor/xkt-points.js
 * @returns Promise<ArrayBuffer>
 */
export async function exportXKT(cloud, { walls = [], name = "Scan3D", lib, surface = null, includePoints = true } = {}) {
    if (!lib) lib = await import("../vendor/xkt-points.js");
    const { XKTModel, writeXKTModelToArrayBuffer } = lib;
    const model = new XKTModel({ modelId: name });
    const rootId = "scan3d-modelo";
    model.createMetaObject({ metaObjectId: rootId, metaObjectType: "Model", metaObjectName: name });

    const pos = toYUp(cloud.positions);
    const meshIds = [];
    for (let s = 0, k = 0; includePoints && s < cloud.count; s += MAX_POINTS_PER_GEOMETRY, k++) {
        const e = Math.min(cloud.count, s + MAX_POINTS_PER_GEOMETRY);
        const colors = new Uint8Array((e - s) * 4);
        for (let i = s; i < e; i++) {
            const j = (i - s) * 4;
            if (cloud.colors) { colors[j] = cloud.colors[i * 3]; colors[j + 1] = cloud.colors[i * 3 + 1]; colors[j + 2] = cloud.colors[i * 3 + 2]; }
            else { colors[j] = colors[j + 1] = colors[j + 2] = 200; }
            colors[j + 3] = 255;
        }
        model.createGeometry({ geometryId: `nuvem-g${k}`, primitiveType: "points", positions: pos.subarray(s * 3, e * 3), colorsCompressed: colors });
        model.createMesh({ meshId: `nuvem-m${k}`, geometryId: `nuvem-g${k}` });
        meshIds.push(`nuvem-m${k}`);
    }
    if (meshIds.length) {
        model.createEntity({ entityId: "scan3d-nuvem", meshIds });
        model.createMetaObject({ metaObjectId: "scan3d-nuvem", metaObjectType: "PointCloud", metaObjectName: "Nuvem de pontos", parentMetaObjectId: rootId });
    }

    if (surface?.indices?.length) {
        const sIds = [];
        colorGroups(surface).forEach((g, i) => {
            model.createGeometry({ geometryId: `sup-g${i}`, primitiveType: "triangles", positions: toYUp(g.positions), indices: g.indices });
            model.createMesh({ meshId: `sup-m${i}`, geometryId: `sup-g${i}`, color: g.color.map((v) => v / 255), opacity: 1 });
            sIds.push(`sup-m${i}`);
        });
        model.createEntity({ entityId: "scan3d-superficie", meshIds: sIds });
        model.createMetaObject({ metaObjectId: "scan3d-superficie", metaObjectType: "IfcBuildingElementProxy", metaObjectName: "Superfície escaneada", parentMetaObjectId: rootId });
    }

    walls.forEach((w, i) => {
        const box = wallBox(w);
        const gid = `parede-g${i}`, mid = `parede-m${i}`, eid = `scan3d-parede-${w.id || i}`;
        model.createGeometry({ geometryId: gid, primitiveType: "triangles", positions: toYUp(box.positions), indices: box.indices });
        model.createMesh({ meshId: mid, geometryId: gid, color: [0.82, 0.85, 0.9], opacity: 0.5 });
        model.createEntity({ entityId: eid, meshIds: [mid] });
        model.createMetaObject({ metaObjectId: eid, metaObjectType: "IfcWall", metaObjectName: `Parede ${w.id || i + 1}${w.kind === "arc" ? " curva" : ""}${w.lean ? " inclinada" : ""} (e=${Math.round(w.thickness * 100)} cm)`, parentMetaObjectId: rootId });
    });

    await model.finalize();
    const stats = { texturesSize: 0 };
    return writeXKTModelToArrayBuffer(model, null, stats, { zip: true });
}

// ---------------------------------------------------------------------------
// Relatório JSON (metadados do levantamento)
// ---------------------------------------------------------------------------

export function exportMetadata({ cloud, walls, footprint, height, fileName }) {
    return enc.encode(JSON.stringify({
        gerador: "3Datt Scan3D",
        arquivoOrigem: fileName,
        data: new Date().toISOString(),
        unidades: "metros",
        eixoVertical: "Z (IFC/PLY) · Y (GLB/XKT)",
        origem: cloud.origin,
        pontos: cloud.count,
        peDireito: height,
        areaPiso: footprint?.area ?? null,
        contornoPiso: footprint?.polygon ?? [],
        paredes: walls.map((w) => ({ id: w.id, tipo: w.kind === "arc" ? "curva" : "reta", a: w.a, b: w.b, ...(w.m ? { meio: w.m } : {}), espessura: w.thickness, altura: w.height, inclinacao: w.lean || 0, comprimento: wallLength(w), facesMedidas: w.paired ? 2 : 1 }))
    }, null, 2));
}
