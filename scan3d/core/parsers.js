// Importadores de nuvem de pontos / malha para o Scan3D.
// Tudo aqui é JavaScript puro (sem DOM): roda no navegador e nos testes em Node.
//
// Formato interno de uma nuvem:
//   { positions: Float32Array [x,y,z,...] em metros, coordenadas locais,
//     colors: Uint8Array [r,g,b,...] | null,
//     count, origin: [x,y,z] (deslocamento em Float64 retirado na importação),
//     upAxis: "y" | "z" (eixo vertical do arquivo de origem), source }
//
// Coordenadas grandes (UTM em LAS, por exemplo) são lidas em Float64, a origem é
// subtraída e só então convertidas para Float32 — sem isso a precisão cairia a centímetros.

const textDecoder = new TextDecoder("utf-8");

export const SUPPORTED_EXTENSIONS = ["ply", "las", "laz", "xyz", "pts", "txt", "csv", "obj", "glb", "gltf"];

export function extensionOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
}

/**
 * Lê um arquivo (ArrayBuffer) e devolve { kind: "cloud", cloud } ou { kind: "mesh", mesh }.
 * Malhas (OBJ/GLB/PLY com faces) são convertidas em nuvem depois, por meshToCloud().
 */
export function parseFile(name, buffer) {
    const ext = extensionOf(name);
    switch (ext) {
        case "ply": return parsePLY(buffer);
        case "las": return { kind: "cloud", cloud: parseLAS(buffer) };
        case "laz": throw new Error("Arquivo LAZ (comprimido) ainda não é suportado. Exporte como LAS ou PLY no app de captura.");
        case "xyz": case "pts": case "txt": case "csv": return { kind: "cloud", cloud: parseXYZ(buffer) };
        case "obj": return parseOBJ(buffer);
        case "glb": case "gltf": return { kind: "mesh", mesh: parseGLTF(buffer, ext) };
        case "e57": throw new Error("E57 ainda não é suportado. Exporte como PLY ou LAS (o 3d Scanner App e o Polycam oferecem os dois).");
        case "usdz": throw new Error("USDZ não é suportado no navegador. Exporte como GLB, OBJ ou PLY.");
        default: throw new Error(`Formato .${ext || "?"} não reconhecido. Use PLY, LAS, XYZ/PTS, OBJ ou GLB.`);
    }
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/** Monta a nuvem final a partir de posições em Float64 (subtrai a origem). */
export function finalizeCloud(pos64, colors, upAxis, source, { recenter = true } = {}) {
    const count = Math.floor(pos64.length / 3);
    const origin = [0, 0, 0];
    if (recenter && count) {
        // origem = canto mínimo arredondado ao metro: mantém números "limpos" no IFC/XKT
        let mx = Infinity, my = Infinity, mz = Infinity;
        for (let i = 0; i < count; i++) {
            const x = pos64[i * 3], y = pos64[i * 3 + 1], z = pos64[i * 3 + 2];
            if (x < mx) mx = x; if (y < my) my = y; if (z < mz) mz = z;
        }
        // só desloca se as coordenadas forem grandes; arquivos de celular já vêm locais
        const big = Math.max(Math.abs(mx), Math.abs(my), Math.abs(mz)) > 10000;
        if (big) { origin[0] = Math.floor(mx); origin[1] = Math.floor(my); origin[2] = Math.floor(mz); }
    }
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
        positions[i * 3] = pos64[i * 3] - origin[0];
        positions[i * 3 + 1] = pos64[i * 3 + 1] - origin[1];
        positions[i * 3 + 2] = pos64[i * 3 + 2] - origin[2];
    }
    return { positions, colors: colors || null, count, origin, upAxis, source };
}

function clampByte(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }

// ---------------------------------------------------------------------------
// PLY (ascii, binary_little_endian, binary_big_endian)
// ---------------------------------------------------------------------------

const PLY_TYPES = {
    char: ["getInt8", 1], int8: ["getInt8", 1],
    uchar: ["getUint8", 1], uint8: ["getUint8", 1],
    short: ["getInt16", 2], int16: ["getInt16", 2],
    ushort: ["getUint16", 2], uint16: ["getUint16", 2],
    int: ["getInt32", 4], int32: ["getInt32", 4],
    uint: ["getUint32", 4], uint32: ["getUint32", 4],
    float: ["getFloat32", 4], float32: ["getFloat32", 4],
    double: ["getFloat64", 8], float64: ["getFloat64", 8]
};

function findHeaderEnd(bytes) {
    const limit = Math.min(bytes.length, 64 * 1024);
    const pattern = [101, 110, 100, 95, 104, 101, 97, 100, 101, 114]; // "end_header"
    for (let i = 0; i < limit - pattern.length; i++) {
        let ok = true;
        for (let j = 0; j < pattern.length; j++) if (bytes[i + j] !== pattern[j]) { ok = false; break; }
        if (ok) {
            let k = i + pattern.length;
            if (bytes[k] === 13) k++;
            if (bytes[k] === 10) k++;
            return k;
        }
    }
    return -1;
}

export function parsePLY(buffer) {
    const bytes = new Uint8Array(buffer);
    const headerEnd = findHeaderEnd(bytes);
    if (headerEnd < 0 || textDecoder.decode(bytes.subarray(0, 3)) !== "ply") throw new Error("PLY inválido: cabeçalho não encontrado.");
    const header = textDecoder.decode(bytes.subarray(0, headerEnd));
    const lines = header.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let format = "ascii";
    const elements = [];
    for (const line of lines) {
        const parts = line.split(/\s+/);
        if (parts[0] === "format") format = parts[1];
        else if (parts[0] === "element") elements.push({ name: parts[1], count: parseInt(parts[2], 10), props: [] });
        else if (parts[0] === "property" && elements.length) {
            const el = elements[elements.length - 1];
            if (parts[1] === "list") el.props.push({ list: true, countType: parts[2], type: parts[3], name: parts[4] });
            else el.props.push({ list: false, type: parts[1], name: parts[2] });
        }
    }
    const vertexEl = elements.find((e) => e.name === "vertex");
    if (!vertexEl || !vertexEl.count) throw new Error("PLY sem vértices.");
    const faceEl = elements.find((e) => e.name === "face");
    const names = vertexEl.props.map((p) => p.name);
    const ix = names.indexOf("x"), iy = names.indexOf("y"), iz = names.indexOf("z");
    if (ix < 0 || iy < 0 || iz < 0) throw new Error("PLY sem propriedades x, y, z.");
    const pick = (...cands) => { for (const c of cands) { const k = names.indexOf(c); if (k >= 0) return k; } return -1; };
    const ir = pick("red", "r", "diffuse_red"), ig = pick("green", "g", "diffuse_green"), ib = pick("blue", "b", "diffuse_blue");
    const hasColor = ir >= 0 && ig >= 0 && ib >= 0;
    const colorIsFloat = hasColor && /float|double/.test(vertexEl.props[ir].type);

    const n = vertexEl.count;
    const pos = new Float64Array(n * 3);
    const col = hasColor ? new Uint8Array(n * 3) : null;
    const toByte = colorIsFloat ? (v) => clampByte(Math.round(v * 255)) : (v) => clampByte(v > 255 ? v >> 8 : v);
    let faces = null;

    if (format === "ascii") {
        const body = textDecoder.decode(bytes.subarray(headerEnd));
        let p = 0;
        const nextLine = () => {
            while (p < body.length) {
                let e = body.indexOf("\n", p);
                if (e < 0) e = body.length;
                const line = body.slice(p, e).trim();
                p = e + 1;
                if (line) return line;
            }
            return null;
        };
        for (const el of elements) {
            if (el === vertexEl) {
                for (let i = 0; i < n; i++) {
                    const line = nextLine();
                    if (line === null) throw new Error("PLY truncado.");
                    const v = line.split(/\s+/).map(Number);
                    pos[i * 3] = v[ix]; pos[i * 3 + 1] = v[iy]; pos[i * 3 + 2] = v[iz];
                    if (col) { col[i * 3] = toByte(v[ir]); col[i * 3 + 1] = toByte(v[ig]); col[i * 3 + 2] = toByte(v[ib]); }
                }
            } else if (el === faceEl) {
                const tri = [];
                for (let i = 0; i < el.count; i++) {
                    const line = nextLine();
                    if (line === null) break;
                    const v = line.split(/\s+/).map(Number);
                    const k = v[0];
                    for (let j = 2; j < k; j++) tri.push(v[1], v[1 + j - 1], v[1 + j]);
                }
                faces = new Uint32Array(tri);
            } else {
                for (let i = 0; i < el.count; i++) nextLine();
            }
        }
    } else {
        const little = format === "binary_little_endian";
        if (!little && format !== "binary_big_endian") throw new Error(`Formato PLY não suportado: ${format}`);
        const view = new DataView(buffer, 0);
        let off = headerEnd;
        const readScalar = (type) => {
            const t = PLY_TYPES[type];
            if (!t) throw new Error(`Tipo PLY desconhecido: ${type}`);
            const v = t[1] === 1 ? view[t[0]](off) : view[t[0]](off, little);
            off += t[1];
            return v;
        };
        for (const el of elements) {
            if (el === vertexEl && el.props.every((p) => !p.list)) {
                // caminho rápido: registro de tamanho fixo
                const offsets = [];
                let stride = 0;
                for (const p of el.props) { offsets.push(stride); stride += PLY_TYPES[p.type][1]; }
                const get = (i, k) => {
                    const t = PLY_TYPES[el.props[k].type];
                    const o = off + i * stride + offsets[k];
                    return t[1] === 1 ? view[t[0]](o) : view[t[0]](o, little);
                };
                if (off + n * stride > bytes.length) throw new Error("PLY truncado.");
                for (let i = 0; i < n; i++) {
                    pos[i * 3] = get(i, ix); pos[i * 3 + 1] = get(i, iy); pos[i * 3 + 2] = get(i, iz);
                    if (col) { col[i * 3] = toByte(get(i, ir)); col[i * 3 + 1] = toByte(get(i, ig)); col[i * 3 + 2] = toByte(get(i, ib)); }
                }
                off += n * stride;
            } else if (el === faceEl) {
                const tri = [];
                for (let i = 0; i < el.count; i++) {
                    for (const p of el.props) {
                        if (!p.list) { readScalar(p.type); continue; }
                        const k = readScalar(p.countType);
                        const idx = new Array(k);
                        for (let j = 0; j < k; j++) idx[j] = readScalar(p.type);
                        if (p.name === "vertex_indices" || p.name === "vertex_index") {
                            for (let j = 2; j < k; j++) tri.push(idx[0], idx[j - 1], idx[j]);
                        }
                    }
                }
                faces = new Uint32Array(tri);
            } else {
                for (let i = 0; i < el.count; i++) {
                    for (const p of el.props) {
                        if (!p.list) {
                            const v = readScalar(p.type);
                            if (el === vertexEl) {
                                const k = el.props.indexOf(p);
                                if (k === ix) pos[i * 3] = v; else if (k === iy) pos[i * 3 + 1] = v; else if (k === iz) pos[i * 3 + 2] = v;
                                else if (col && k === ir) col[i * 3] = toByte(v); else if (col && k === ig) col[i * 3 + 1] = toByte(v); else if (col && k === ib) col[i * 3 + 2] = toByte(v);
                            }
                        } else {
                            const k = readScalar(p.countType);
                            for (let j = 0; j < k; j++) readScalar(p.type);
                        }
                    }
                }
            }
        }
    }

    // Exportações de celular (ARKit) usam Y para cima.
    if (faces && faces.length) {
        return { kind: "mesh", mesh: { parts: [{ positions: pos, indices: faces, colors: col, uvs: null, texture: null, baseColor: null }], upAxis: "y", source: "PLY (malha)" } };
    }
    return { kind: "cloud", cloud: finalizeCloud(pos, col, guessUpAxis(pos), "PLY") };
}

/** Palpite do eixo vertical: em cenas internas, o eixo de menor amplitude costuma ser o vertical. */
export function guessUpAxis(pos) {
    const n = Math.floor(pos.length / 3);
    if (!n) return "y";
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const step = Math.max(1, Math.floor(n / 50000));
    for (let i = 0; i < n; i += step) for (let a = 0; a < 3; a++) { const v = pos[i * 3 + a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
    const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    // Sem indicação forte, assume Y (padrão ARKit/Polycam/glTF).
    if (ext[2] < ext[1] * 0.8 && ext[2] < ext[0] * 0.8) return "z";
    return "y";
}

// ---------------------------------------------------------------------------
// LAS 1.0–1.4 (formatos de ponto 0–10, sem compressão)
// ---------------------------------------------------------------------------

const LAS_RGB_OFFSET = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };

export function parseLAS(buffer) {
    const view = new DataView(buffer);
    const sig = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (sig !== "LASF") throw new Error("LAS inválido (assinatura LASF ausente).");
    const minor = view.getUint8(25);
    const offsetToData = view.getUint32(96, true);
    const formatRaw = view.getUint8(104);
    if (formatRaw & 0x80 || formatRaw & 0x40) throw new Error("Este LAS está comprimido (LAZ). Exporte como LAS sem compressão ou PLY.");
    const format = formatRaw & 0x3f;
    const recLen = view.getUint16(105, true);
    let count = view.getUint32(107, true);
    if (minor >= 4 && view.byteLength >= 255) {
        const big = Number(view.getBigUint64(247, true));
        if (big > 0) count = big;
    }
    const sx = view.getFloat64(131, true), sy = view.getFloat64(139, true), sz = view.getFloat64(147, true);
    const ox = view.getFloat64(155, true), oy = view.getFloat64(163, true), oz = view.getFloat64(171, true);
    const available = Math.floor((buffer.byteLength - offsetToData) / recLen);
    if (available < count) count = available;
    const rgbOff = LAS_RGB_OFFSET[format];
    const pos = new Float64Array(count * 3);
    let col = rgbOff !== undefined ? new Uint8Array(count * 3) : null;
    let colMax = 0;
    const raw16 = col ? new Uint16Array(count * 3) : null;
    for (let i = 0; i < count; i++) {
        const o = offsetToData + i * recLen;
        pos[i * 3] = view.getInt32(o, true) * sx + ox;
        pos[i * 3 + 1] = view.getInt32(o + 4, true) * sy + oy;
        pos[i * 3 + 2] = view.getInt32(o + 8, true) * sz + oz;
        if (raw16) {
            for (let c = 0; c < 3; c++) {
                const v = view.getUint16(o + rgbOff + c * 2, true);
                raw16[i * 3 + c] = v;
                if (v > colMax) colMax = v;
            }
        }
    }
    if (raw16) {
        if (colMax === 0) col = null;
        else {
            const shift = colMax > 255 ? 8 : 0; // a norma pede 16 bits, mas muitos apps gravam 0–255
            for (let i = 0; i < raw16.length; i++) col[i] = raw16[i] >> shift;
        }
    }
    return finalizeCloud(pos, col, "z", `LAS 1.${minor} (formato ${format})`);
}

// ---------------------------------------------------------------------------
// XYZ / PTS / TXT / CSV
// ---------------------------------------------------------------------------

export function parseXYZ(buffer) {
    const text = textDecoder.decode(new Uint8Array(buffer));
    const lines = text.split(/\r?\n/);
    // separador e vírgula decimal: "1,5;2,3;0,1" ou "1.5,2.3,0.1" ou espaços
    const sample = lines.find((l) => /\d/.test(l) && l.trim().split(/[\s,;]+/).length >= 3) || "";
    const semicolon = sample.includes(";");
    const tabOrSpace = /\d\s+-?\d/.test(sample);
    const decimalComma = semicolon && /\d,\d/.test(sample);
    const splitter = semicolon ? /;/ : tabOrSpace ? /[\s]+/ : /,/;

    const pos = [], col = [];
    let colorCols = null;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line || /^[#/a-zA-Z]/.test(line)) continue;
        const parts = line.split(splitter).filter((s) => s !== "");
        if (parts.length === 1) continue; // contagem no topo do PTS
        if (parts.length < 3) continue;
        const v = parts.map((s) => Number(decimalComma ? s.replace(",", ".") : s));
        if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) continue;
        if (colorCols === null) {
            // xyz rgb (6) | xyz i rgb (7) | xyz rgb + normais etc.
            if (v.length === 7) colorCols = [4, 5, 6];
            else if (v.length >= 6) colorCols = [3, 4, 5];
            else colorCols = [];
        }
        pos.push(v[0], v[1], v[2]);
        if (colorCols.length) {
            const looksFloat = v[colorCols[0]] <= 1 && v[colorCols[1]] <= 1 && v[colorCols[2]] <= 1 && String(parts[colorCols[0]]).includes(".");
            for (const c of colorCols) col.push(clampByte(looksFloat ? Math.round(v[c] * 255) : v[c]));
        }
    }
    if (!pos.length) throw new Error("Nenhum ponto encontrado no arquivo de texto.");
    const p64 = Float64Array.from(pos);
    return finalizeCloud(p64, col.length === pos.length ? Uint8Array.from(col) : null, guessUpAxis(p64), "XYZ/PTS");
}

// ---------------------------------------------------------------------------
// OBJ (v / v com cor / f) — texturas MTL não são lidas
// ---------------------------------------------------------------------------

export function parseOBJ(buffer) {
    const text = textDecoder.decode(new Uint8Array(buffer));
    const pos = [], col = [], idx = [];
    let anyColor = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith("v ")) {
            const v = line.slice(2).trim().split(/\s+/).map(Number);
            pos.push(v[0], v[1], v[2]);
            if (v.length >= 6) { anyColor = true; const f = v[3] <= 1 && v[4] <= 1 && v[5] <= 1 ? 255 : 1; col.push(clampByte(v[3] * f), clampByte(v[4] * f), clampByte(v[5] * f)); }
            else col.push(200, 200, 200);
        } else if (line.startsWith("f ")) {
            const vCount = pos.length / 3;
            const f = line.slice(2).trim().split(/\s+/).map((s) => { const k = parseInt(s.split("/")[0], 10); return k < 0 ? vCount + k : k - 1; });
            for (let j = 2; j < f.length; j++) idx.push(f[0], f[j - 1], f[j]);
        }
    }
    if (!pos.length) throw new Error("OBJ sem vértices.");
    const p64 = Float64Array.from(pos);
    const colors = anyColor ? Uint8Array.from(col) : null;
    if (idx.length) return { kind: "mesh", mesh: { parts: [{ positions: p64, indices: Uint32Array.from(idx), colors, uvs: null, texture: null, baseColor: null }], upAxis: "y", source: "OBJ" } };
    return { kind: "cloud", cloud: finalizeCloud(p64, colors, "y", "OBJ (vértices)") };
}

// ---------------------------------------------------------------------------
// glTF / GLB (malhas e pontos, com textura base opcional)
// ---------------------------------------------------------------------------

const COMPONENT = {
    5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2],
    5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4]
};
const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function decodeDataUri(uri) {
    const m = /^data:[^;]*;base64,(.*)$/.exec(uri);
    if (!m) return null;
    const bin = typeof atob === "function" ? atob(m[1]) : Buffer.from(m[1], "base64").toString("binary");
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export function parseGLTF(buffer, ext = "glb") {
    let json, binChunk = null;
    const bytes = new Uint8Array(buffer);
    if (ext === "glb" || (bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46)) {
        const view = new DataView(buffer);
        if (view.getUint32(0, true) !== 0x46546c67) throw new Error("GLB inválido.");
        let off = 12;
        while (off < buffer.byteLength) {
            const len = view.getUint32(off, true), type = view.getUint32(off + 4, true);
            const chunk = new Uint8Array(buffer, off + 8, len);
            if (type === 0x4e4f534a) json = JSON.parse(textDecoder.decode(chunk));
            else if (type === 0x004e4942) binChunk = chunk;
            off += 8 + len;
        }
    } else {
        json = JSON.parse(textDecoder.decode(bytes));
    }
    if (!json) throw new Error("glTF sem JSON.");
    const required = json.extensionsRequired || [];
    if (required.some((e) => /draco|meshopt/i.test(e))) throw new Error("Este GLB usa compressão Draco/Meshopt. Exporte sem compressão no app de captura.");

    const buffers = (json.buffers || []).map((b, i) => {
        if (b.uri === undefined) return binChunk;
        const d = decodeDataUri(b.uri);
        if (!d) throw new Error(`glTF referencia arquivo externo (${b.uri}). Use .glb (tudo em um arquivo).`);
        return d;
    });
    const viewBytes = (bvIndex) => {
        const bv = json.bufferViews[bvIndex];
        const buf = buffers[bv.buffer];
        return { bytes: new Uint8Array(buf.buffer, buf.byteOffset + (bv.byteOffset || 0), bv.byteLength), stride: bv.byteStride || 0 };
    };
    const readAccessor = (index) => {
        const acc = json.accessors[index];
        const [Typed, csize] = COMPONENT[acc.componentType];
        const ncomp = TYPE_SIZE[acc.type];
        const out = new Float64Array(acc.count * ncomp);
        if (acc.bufferView === undefined) return { data: out, ncomp };
        const { bytes: vb, stride } = viewBytes(acc.bufferView);
        const base = acc.byteOffset || 0;
        const elemSize = csize * ncomp;
        const st = stride || elemSize;
        const dv = new DataView(vb.buffer, vb.byteOffset, vb.byteLength);
        const getter = { 5120: "getInt8", 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[acc.componentType];
        for (let i = 0; i < acc.count; i++) {
            for (let c = 0; c < ncomp; c++) {
                const o = base + i * st + c * csize;
                out[i * ncomp + c] = csize === 1 ? dv[getter](o) : dv[getter](o, true);
            }
        }
        if (acc.normalized) {
            const div = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[acc.componentType] || 1;
            for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, out[i] / div);
        }
        void Typed;
        return { data: out, ncomp };
    };

    // matrizes de nó (hierarquia)
    const nodeMatrix = (node) => {
        if (node.matrix) return node.matrix.slice();
        const t = node.translation || [0, 0, 0], r = node.rotation || [0, 0, 0, 1], s = node.scale || [1, 1, 1];
        const [x, y, z, w] = r;
        const m = [
            (1 - 2 * (y * y + z * z)) * s[0], (2 * (x * y + z * w)) * s[0], (2 * (x * z - y * w)) * s[0], 0,
            (2 * (x * y - z * w)) * s[1], (1 - 2 * (x * x + z * z)) * s[1], (2 * (y * z + x * w)) * s[1], 0,
            (2 * (x * z + y * w)) * s[2], (2 * (y * z - x * w)) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
            t[0], t[1], t[2], 1
        ];
        return m;
    };
    const mul = (a, b) => {
        const o = new Array(16).fill(0);
        for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
        return o;
    };

    const parts = [];
    const visit = (nodeIndex, parent) => {
        const node = json.nodes[nodeIndex];
        const world = mul(parent, nodeMatrix(node));
        if (node.mesh !== undefined) {
            for (const prim of json.meshes[node.mesh].primitives) {
                const mode = prim.mode === undefined ? 4 : prim.mode;
                if (mode !== 4 && mode !== 0) continue;
                if (prim.attributes.POSITION === undefined) continue;
                const p = readAccessor(prim.attributes.POSITION).data;
                const n = p.length / 3;
                const positions = new Float64Array(n * 3);
                for (let i = 0; i < n; i++) {
                    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
                    positions[i * 3] = world[0] * x + world[4] * y + world[8] * z + world[12];
                    positions[i * 3 + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
                    positions[i * 3 + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
                }
                let colors = null;
                if (prim.attributes.COLOR_0 !== undefined) {
                    const { data, ncomp } = readAccessor(prim.attributes.COLOR_0);
                    const isFloat = json.accessors[prim.attributes.COLOR_0].componentType === 5126 || json.accessors[prim.attributes.COLOR_0].normalized;
                    colors = new Uint8Array(n * 3);
                    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) colors[i * 3 + c] = clampByte(isFloat ? Math.round(data[i * ncomp + c] * 255) : data[i * ncomp + c]);
                }
                let uvs = null, texture = null, baseColor = null;
                const mat = prim.material !== undefined ? json.materials?.[prim.material] : null;
                const pbr = mat?.pbrMetallicRoughness;
                if (pbr?.baseColorFactor) baseColor = pbr.baseColorFactor.slice(0, 3).map((v) => clampByte(Math.round(v * 255)));
                if (pbr?.baseColorTexture && prim.attributes[`TEXCOORD_${pbr.baseColorTexture.texCoord || 0}`] !== undefined) {
                    const tex = json.textures?.[pbr.baseColorTexture.index];
                    const img = tex ? json.images?.[tex.source ?? tex.extensions?.EXT_texture_webp?.source] : null;
                    if (img) {
                        let data = null;
                        if (img.bufferView !== undefined) data = viewBytes(img.bufferView).bytes.slice();
                        else if (img.uri) data = decodeDataUri(img.uri);
                        if (data) {
                            texture = { data, mimeType: img.mimeType || "image/jpeg", key: `img${tex.source}` };
                            uvs = readAccessor(prim.attributes[`TEXCOORD_${pbr.baseColorTexture.texCoord || 0}`]).data;
                        }
                    }
                }
                let indices = null;
                if (mode === 4) {
                    if (prim.indices !== undefined) indices = Uint32Array.from(readAccessor(prim.indices).data);
                    else { indices = new Uint32Array(n); for (let i = 0; i < n; i++) indices[i] = i; }
                }
                parts.push({ positions, indices, colors, uvs, texture, baseColor });
            }
        }
        for (const child of node.children || []) visit(child, world);
    };
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const scene = json.scenes?.[json.scene || 0];
    const roots = scene ? scene.nodes : (json.nodes || []).map((_, i) => i);
    for (const r of roots) visit(r, identity);
    if (!parts.length) throw new Error("GLB sem malhas ou pontos legíveis.");
    return { parts, upAxis: "y", source: "glTF/GLB" };
}

// ---------------------------------------------------------------------------
// Malha → nuvem (amostragem por área, com cor de textura opcional)
// ---------------------------------------------------------------------------

/**
 * Converte malha em nuvem de pontos.
 * @param mesh resultado de parseGLTF/parseOBJ/parsePLY(kind=mesh)
 * @param opts.spacing espaçamento médio desejado entre pontos (m) — 0.01 = 1 cm
 * @param opts.maxPoints teto de pontos
 * @param opts.textures Map key → { width, height, pixels: Uint8ClampedArray RGBA } (já decodificadas)
 */
export function meshToCloud(mesh, { spacing = 0.01, maxPoints = 3_000_000, textures = null, includeVertices = true } = {}) {
    // área total para dimensionar a amostragem
    let totalArea = 0;
    for (const part of mesh.parts) {
        if (!part.indices) continue;
        const P = part.positions, I = part.indices;
        for (let t = 0; t < I.length; t += 3) totalArea += triArea(P, I[t], I[t + 1], I[t + 2]);
    }
    const density = 1 / (spacing * spacing);
    let target = Math.min(maxPoints, Math.round(totalArea * density));
    const scale = totalArea > 0 ? target / totalArea : 0;

    const pos = [], col = [];
    let seed = 12345;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

    for (const part of mesh.parts) {
        const P = part.positions, C = part.colors, UV = part.uvs, I = part.indices;
        const tex = part.texture && textures ? textures.get(part.texture.key) : null;
        const fallback = part.baseColor || [190, 190, 190];
        const colorAt = (a, b, c, u, v, w) => {
            if (tex && UV) {
                let s = UV[a * 2] * u + UV[b * 2] * v + UV[c * 2] * w;
                let tt = UV[a * 2 + 1] * u + UV[b * 2 + 1] * v + UV[c * 2 + 1] * w;
                s = s - Math.floor(s); tt = tt - Math.floor(tt);
                const px = Math.min(tex.width - 1, Math.floor(s * tex.width)), py = Math.min(tex.height - 1, Math.floor(tt * tex.height));
                const k = (py * tex.width + px) * 4;
                return [tex.pixels[k], tex.pixels[k + 1], tex.pixels[k + 2]];
            }
            if (C) return [0, 1, 2].map((ch) => C[a * 3 + ch] * u + C[b * 3 + ch] * v + C[c * 3 + ch] * w);
            return fallback;
        };
        if (!I) { // primitiva de pontos
            const n = P.length / 3;
            for (let i = 0; i < n; i++) {
                pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
                if (C) col.push(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]); else col.push(...fallback);
            }
            continue;
        }
        for (let t = 0; t < I.length; t += 3) {
            const a = I[t], b = I[t + 1], c = I[t + 2];
            const expected = triArea(P, a, b, c) * scale;
            let k = Math.floor(expected);
            if (rand() < expected - k) k++;
            for (let s = 0; s < k; s++) {
                let r1 = rand(), r2 = rand();
                if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
                const u = 1 - r1 - r2, v = r1, w = r2;
                pos.push(
                    P[a * 3] * u + P[b * 3] * v + P[c * 3] * w,
                    P[a * 3 + 1] * u + P[b * 3 + 1] * v + P[c * 3 + 1] * w,
                    P[a * 3 + 2] * u + P[b * 3 + 2] * v + P[c * 3 + 2] * w
                );
                const cc = colorAt(a, b, c, u, v, w);
                col.push(clampByte(cc[0]), clampByte(cc[1]), clampByte(cc[2]));
            }
        }
        if (includeVertices && target < 1000) {
            // malha muito pequena: garante ao menos os vértices
            const n = P.length / 3;
            for (let i = 0; i < n; i++) { pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); col.push(...(C ? [C[i * 3], C[i * 3 + 1], C[i * 3 + 2]] : fallback)); }
        }
    }
    const p64 = Float64Array.from(pos);
    return finalizeCloud(p64, Uint8Array.from(col), mesh.upAxis, `${mesh.source} → nuvem (${(spacing * 100).toFixed(1)} cm)`);
}

function triArea(P, a, b, c) {
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
}
