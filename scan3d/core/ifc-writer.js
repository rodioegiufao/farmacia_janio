// Gerador IFC4 (STEP) para o levantamento as-built: pavimento com paredes (IfcWall),
// piso (IfcSlab), ambiente (IfcSpace com área/pé-direito) e, opcionalmente, a nuvem de
// pontos como representação 'PointCloud' (IfcCartesianPointList3D).
// Sem dependências: texto STEP escrito diretamente, no mesmo espírito dos parsers do 3Datt.

import { wallLength, wallOutline, wallPath, wallMesh } from "./wallgeom.js";
import { colorGroups } from "./surface.js";

const IFC_B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

/** GlobalId IFC (22 caracteres) a partir de 16 bytes aleatórios. */
export function newGlobalId(randomBytes) {
    const bytes = randomBytes || globalThis.crypto.getRandomValues(new Uint8Array(16));
    let n = 0n;
    for (const b of bytes) n = (n << 8n) | BigInt(b);
    let s = "";
    for (let i = 0; i < 22; i++) { s = IFC_B64[Number(n & 63n)] + s; n >>= 6n; }
    return s;
}

/** Número real no formato STEP (sempre com ponto decimal). */
export function real(v) {
    if (!Number.isFinite(v)) throw new Error(`Valor inválido no IFC: ${v}`);
    let r = Math.round(v * 1e5) / 1e5;
    if (Object.is(r, -0)) r = 0;
    let s = String(r);
    if (/e/i.test(s)) {
        const [m, e] = s.split(/e/i);
        const exp = parseInt(e, 10);
        s = `${m.includes(".") ? m : m + "."}E${exp < 0 ? "-" : ""}${String(Math.abs(exp)).padStart(2, "0")}`;
    } else if (!s.includes(".")) s += ".";
    return s;
}

/** Texto STEP: aspas duplicadas e caracteres não-ASCII em \X2\…\X0\. */
export function str(v) {
    if (v === null || v === undefined) return "$";
    let out = "";
    for (const ch of String(v)) {
        const code = ch.codePointAt(0);
        if (ch === "'") out += "''";
        else if (ch === "\\") out += "\\\\";
        else if (code >= 32 && code < 127) out += ch;
        else if (code <= 0xffff) out += `\\X2\\${code.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
        else out += `\\X4\\${code.toString(16).toUpperCase().padStart(8, "0")}\\X0\\`;
    }
    return `'${out}'`;
}

class StepWriter {
    constructor() { this.lines = []; this.cache = new Map(); }
    add(entity) { this.lines.push(entity); return `#${this.lines.length}`; }
    cached(key, make) { if (!this.cache.has(key)) this.cache.set(key, this.add(make())); return this.cache.get(key); }
    point3(x, y, z) { return this.cached(`p3:${real(x)},${real(y)},${real(z)}`, () => `IFCCARTESIANPOINT((${real(x)},${real(y)},${real(z)}))`); }
    point2(x, y) { return this.cached(`p2:${real(x)},${real(y)}`, () => `IFCCARTESIANPOINT((${real(x)},${real(y)}))`); }
    dir3(x, y, z) { return this.cached(`d3:${real(x)},${real(y)},${real(z)}`, () => `IFCDIRECTION((${real(x)},${real(y)},${real(z)}))`); }
}

/** Estilo de superfície (cor RGB 0–1) reaproveitado por cor. */
function surfaceStyle(w, rgb, name, transparency = 0) {
    const key = `style:${rgb.map((v) => v.toFixed(3)).join(",")}:${transparency}`;
    return w.cached(key, () => {
        const col = w.add(`IFCCOLOURRGB($,${real(rgb[0])},${real(rgb[1])},${real(rgb[2])})`);
        // Rendering (não só Shading): é a que o web-ifc do viewer lê para transparência
        const shading = w.add(`IFCSURFACESTYLERENDERING(${col},${real(transparency)},$,$,$,$,$,$,.NOTDEFINED.)`);
        return `IFCSURFACESTYLE(${str(name)},.BOTH.,(${shading}))`;
    });
}

/** IfcTriangulatedFaceSet a partir de { positions, indices }. */
function triangulatedFaceSet(w, mesh) {
    const P = mesh.positions, I = mesh.indices;
    const coords = [];
    for (let i = 0; i < P.length; i += 3) coords.push(`(${real(P[i])},${real(P[i + 1])},${real(P[i + 2])})`);
    const list = w.add(`IFCCARTESIANPOINTLIST3D((${coords.join(",")}))`);
    const tris = [];
    for (let t = 0; t < I.length; t += 3) tris.push(`(${I[t] + 1},${I[t + 1] + 1},${I[t + 2] + 1})`);
    return w.add(`IFCTRIANGULATEDFACESET(${list},$,.F.,(${tris.join(",")}),$)`);
}

function polygonArea(poly) {
    let s = 0;
    for (let i = 0; i < poly.length; i++) { const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length]; s += x1 * y2 - x2 * y1; }
    return s / 2;
}

/**
 * @param opts.walls [{ id, a:[x,y], b:[x,y], thickness, height, paired }]
 * @param opts.floor { polygon:[[x,y]...], area } — contorno do piso (opcional)
 * @param opts.height pé-direito (m) para o IfcSpace
 * @param opts.cloud nuvem (opcional, só se includeCloud)
 * @param opts.includeCloud bool
 * @param opts.maxCloudPoints teto de pontos no IFC (arquivo cresce ~40 bytes/ponto)
 * @returns string (conteúdo .ifc)
 */
export function buildIFC({
    projectName = "Levantamento Scan3D", siteName = "Terreno", buildingName = "Edificação",
    storeyName = "Pavimento escaneado", spaceName = "Ambiente 01", organization = "3Datt",
    author = "3Datt Scan3D", fileName = "scan3d.ifc",
    walls = [], floor = null, height = 2.8, slabThickness = 0.1,
    cloud = null, includeCloud = false, maxCloudPoints = 100000, origin = [0, 0, 0], surface = null,
    now = new Date(), randomBytes = null
} = {}) {
    const w = new StepWriter();
    const gid = () => newGlobalId(randomBytes ? randomBytes() : null);

    const person = w.add(`IFCPERSON($,${str(author)},$,$,$,$,$,$)`);
    const org = w.add(`IFCORGANIZATION($,${str(organization)},$,$,$)`);
    const pao = w.add(`IFCPERSONANDORGANIZATION(${person},${org},$)`);
    const app = w.add(`IFCAPPLICATION(${org},'1.0','3Datt Scan3D','3Datt-Scan3D')`);
    const ts = Math.floor(now.getTime() / 1000);
    const oh = w.add(`IFCOWNERHISTORY(${pao},${app},$,.ADDED.,${ts},${pao},${app},${ts})`);

    const units = [
        w.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"),
        w.add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"),
        w.add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)"),
        w.add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")
    ];
    const unitAssign = w.add(`IFCUNITASSIGNMENT((${units.join(",")}))`);

    const origin3 = w.point3(0, 0, 0);
    const zDir = w.dir3(0, 0, 1), xDir = w.dir3(1, 0, 0);
    const wcs = w.add(`IFCAXIS2PLACEMENT3D(${origin3},${zDir},${xDir})`);
    const north = w.add("IFCDIRECTION((0.,1.))");
    const ctx = w.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${wcs},${north})`);
    const bodyCtx = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
    const axisCtx = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,${ctx},$,.GRAPH_VIEW.,$)`);

    const project = w.add(`IFCPROJECT('${gid()}',${oh},${str(projectName)},${str("Levantamento as-built por nuvem de pontos (LiDAR)")},$,$,$,(${ctx}),${unitAssign})`);

    const sitePl = w.add(`IFCLOCALPLACEMENT($,${wcs})`);
    const site = w.add(`IFCSITE('${gid()}',${oh},${str(siteName)},$,$,${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
    const bldPl = w.add(`IFCLOCALPLACEMENT(${sitePl},${wcs})`);
    const building = w.add(`IFCBUILDING('${gid()}',${oh},${str(buildingName)},$,$,${bldPl},$,$,.ELEMENT.,$,$,$)`);
    const stPl = w.add(`IFCLOCALPLACEMENT(${bldPl},${wcs})`);
    const storey = w.add(`IFCBUILDINGSTOREY('${gid()}',${oh},${str(storeyName)},$,$,${stPl},$,$,.ELEMENT.,0.)`);
    w.add(`IFCRELAGGREGATES('${gid()}',${oh},$,$,${project},(${site}))`);
    w.add(`IFCRELAGGREGATES('${gid()}',${oh},$,$,${site},(${building}))`);
    w.add(`IFCRELAGGREGATES('${gid()}',${oh},$,$,${building},(${storey}))`);

    const contained = [];
    const levantamentoProps = (extra) => [
        w.add(`IFCPROPERTYSINGLEVALUE('Fonte',$,IFCLABEL(${str("Levantamento por nuvem de pontos (LiDAR/fotogrametria)")}),$)`),
        w.add(`IFCPROPERTYSINGLEVALUE('OrigemLocal',$,IFCLABEL(${str(origin.map((v) => v.toFixed(3)).join(", "))}),$)`),
        ...extra
    ];

    // ---------------- Paredes ----------------
    const wallIds = [];
    // estilo das paredes (cinza claro) — o viewer e o Revit mostram a cor do IfcStyledItem
    // com a superfície escaneada junto, paredes e piso ficam translúcidos para o escaneamento aparecer
    const see = surface?.indices?.length ? 0.55 : 0;
    const wallStyle = surfaceStyle(w, [0.82, 0.84, 0.87], "Parede as-built", see);
    for (const wall of walls) {
        const L = wallLength(wall);
        if (L < 0.01) continue;
        const tag = wall.id || `P${wallIds.length + 1}`;
        const isArc = wall.kind === "arc" && wall.m;
        const lean = wall.lean || 0;
        let pl, shape;
        if (!isArc && !lean) {
            // parede reta vertical: retângulo extrudado (melhor para editar no Revit)
            const dx = wall.b[0] - wall.a[0], dy = wall.b[1] - wall.a[1];
            const ux = dx / L, uy = dy / L;
            pl = w.add(`IFCLOCALPLACEMENT(${stPl},${w.add(`IFCAXIS2PLACEMENT3D(${w.point3(wall.a[0], wall.a[1], 0)},${zDir},${w.dir3(ux, uy, 0)})`)})`);
            const axisLine = w.add(`IFCPOLYLINE((${w.point2(0, 0)},${w.point2(L, 0)}))`);
            const axisRep = w.add(`IFCSHAPEREPRESENTATION(${axisCtx},'Axis','Curve2D',(${axisLine}))`);
            const profPl = w.add(`IFCAXIS2PLACEMENT2D(${w.point2(L / 2, 0)},$)`);
            const prof = w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${profPl},${real(L)},${real(wall.thickness)})`);
            const solid = w.add(`IFCEXTRUDEDAREASOLID(${prof},${wcs},${zDir},${real(wall.height)})`);
            w.add(`IFCSTYLEDITEM(${solid},(${wallStyle}),$)`);
            const bodyRep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','SweptSolid',(${solid}))`);
            shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${axisRep},${bodyRep}))`);
        } else {
            pl = w.add(`IFCLOCALPLACEMENT(${stPl},${wcs})`);
            const axisPts = wallPath(wall).map(([x, y]) => w.point2(x, y));
            const axisLine = w.add(`IFCPOLYLINE((${axisPts.join(",")}))`);
            const axisRep = w.add(`IFCSHAPEREPRESENTATION(${axisCtx},'Axis','Curve2D',(${axisLine}))`);
            let bodyRep;
            if (!lean) {
                // curva vertical: contorno da faixa extrudado
                const outline = wallOutline(wall);
                if (polygonArea(outline) < 0) outline.reverse();
                const pts = outline.map(([x, y]) => w.point2(x, y));
                const curve = w.add(`IFCPOLYLINE((${pts.join(",")},${pts[0]}))`);
                const prof = w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${curve})`);
                const solid = w.add(`IFCEXTRUDEDAREASOLID(${prof},${wcs},${zDir},${real(wall.height)})`);
                w.add(`IFCSTYLEDITEM(${solid},(${wallStyle}),$)`);
                bodyRep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','SweptSolid',(${solid}))`);
            } else {
                // inclinada (muro de arrimo/talude): sólido triangulado
                const fs = triangulatedFaceSet(w, wallMesh(wall));
                w.add(`IFCSTYLEDITEM(${fs},(${wallStyle}),$)`);
                bodyRep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','Tessellation',(${fs}))`);
            }
            shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${axisRep},${bodyRep}))`);
        }
        const desc = [
            isArc ? "Parede curva" : "Parede reta",
            lean ? `inclinada ${(Math.atan(Math.abs(lean)) * 180 / Math.PI).toFixed(1)}° da vertical` : null,
            wall.paired ? "espessura medida (duas faces)" : "espessura adotada (uma face medida)"
        ].filter(Boolean).join(", ");
        const id = w.add(`IFCWALL('${gid()}',${oh},${str(`Parede ${tag}`)},${str(desc)},$,${pl},${shape},${str(tag)},.NOTDEFINED.)`);
        wallIds.push(id);
        contained.push(id);
        const q = [
            w.add(`IFCQUANTITYLENGTH('Length',$,$,${real(L)},$)`),
            w.add(`IFCQUANTITYLENGTH('Width',$,$,${real(wall.thickness)},$)`),
            w.add(`IFCQUANTITYLENGTH('Height',$,$,${real(wall.height)},$)`),
            w.add(`IFCQUANTITYAREA('NetSideArea',$,$,${real(L * wall.height * Math.sqrt(1 + lean * lean))},$)`),
            w.add(`IFCQUANTITYVOLUME('NetVolume',$,$,${real(L * wall.height * wall.thickness)},$)`)
        ];
        const qto = w.add(`IFCELEMENTQUANTITY('${gid()}',${oh},'Qto_WallBaseQuantities',$,$,(${q.join(",")}))`);
        w.add(`IFCRELDEFINESBYPROPERTIES('${gid()}',${oh},$,$,(${id}),${qto})`);
        const props = levantamentoProps([
            w.add(`IFCPROPERTYSINGLEVALUE('FacesMedidas',$,IFCINTEGER(${wall.paired ? 2 : 1}),$)`),
            w.add(`IFCPROPERTYSINGLEVALUE('Forma',$,IFCLABEL(${str(isArc ? "curva" : "reta")}),$)`),
            w.add(`IFCPROPERTYSINGLEVALUE('InclinacaoGraus',$,IFCPLANEANGLEMEASURE(${real(Math.atan(lean))}),$)`)
        ]);
        const pset = w.add(`IFCPROPERTYSET('${gid()}',${oh},'3Datt_Levantamento',$,(${props.join(",")}))`);
        w.add(`IFCRELDEFINESBYPROPERTIES('${gid()}',${oh},$,$,(${id}),${pset})`);
    }
    if (wallIds.length) {
        const mat = w.add(`IFCMATERIAL(${str("Alvenaria (as-built, a confirmar)")},$,$)`);
        w.add(`IFCRELASSOCIATESMATERIAL('${gid()}',${oh},$,$,(${wallIds.join(",")}),${mat})`);
    }

    // ---------------- Piso e ambiente ----------------
    const poly = floor?.polygon?.length >= 3 ? (polygonArea(floor.polygon) < 0 ? floor.polygon.slice().reverse() : floor.polygon) : null;
    if (poly) {
        const pts = poly.map(([x, y]) => w.point2(x, y));
        const curve = w.add(`IFCPOLYLINE((${pts.join(",")},${pts[0]}))`);
        const area = Math.abs(polygonArea(poly));

        const slabProf = w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${curve})`);
        const slabSolid = w.add(`IFCEXTRUDEDAREASOLID(${slabProf},${wcs},${zDir},${real(slabThickness)})`);
        w.add(`IFCSTYLEDITEM(${slabSolid},(${surfaceStyle(w, [0.75, 0.75, 0.72], "Piso as-built", see)}),$)`);
        const slabRep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','SweptSolid',(${slabSolid}))`);
        const slabShape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${slabRep}))`);
        const slabTop = see ? -0.01 : 0; // 1 cm abaixo do piso escaneado: evita "piscar" sobreposto no viewer
        const slabPl = w.add(`IFCLOCALPLACEMENT(${stPl},${w.add(`IFCAXIS2PLACEMENT3D(${w.point3(0, 0, slabTop - slabThickness)},$,$)`)})`);
        const slab = w.add(`IFCSLAB('${gid()}',${oh},'Piso (contorno escaneado)',$,$,${slabPl},${slabShape},$,.FLOOR.)`);
        contained.push(slab);

        const spaceSolid = w.add(`IFCEXTRUDEDAREASOLID(${slabProf},${wcs},${zDir},${real(height)})`);
        const spaceRep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','SweptSolid',(${spaceSolid}))`);
        const spaceShape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${spaceRep}))`);
        const spacePl = w.add(`IFCLOCALPLACEMENT(${stPl},${wcs})`);
        const space = w.add(`IFCSPACE('${gid()}',${oh},${str(spaceName)},$,$,${spacePl},${spaceShape},${str("Ambiente escaneado")},.ELEMENT.,.INTERNAL.,$)`);
        w.add(`IFCRELAGGREGATES('${gid()}',${oh},$,$,${storey},(${space}))`);
        const q = [
            w.add(`IFCQUANTITYAREA('NetFloorArea',$,$,${real(area)},$)`),
            w.add(`IFCQUANTITYLENGTH('Height',$,$,${real(height)},$)`),
            w.add(`IFCQUANTITYVOLUME('NetVolume',$,$,${real(area * height)},$)`)
        ];
        const qto = w.add(`IFCELEMENTQUANTITY('${gid()}',${oh},'Qto_SpaceBaseQuantities',$,$,(${q.join(",")}))`);
        w.add(`IFCRELDEFINESBYPROPERTIES('${gid()}',${oh},$,$,(${space}),${qto})`);
    }

    // ---------------- Superfície escaneada (malha colorida) ----------------
    if (surface?.indices?.length) {
        const items = [];
        for (const g of colorGroups(surface)) {
            const fs = triangulatedFaceSet(w, g);
            w.add(`IFCSTYLEDITEM(${fs},(${surfaceStyle(w, g.color.map((v) => v / 255), `Escaneado ${g.color.join(",")}`)}),$)`);
            items.push(fs);
        }
        const rep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','Tessellation',(${items.join(",")}))`);
        const shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
        const pl = w.add(`IFCLOCALPLACEMENT(${stPl},${wcs})`);
        const nt = surface.indices.length / 3;
        const proxy = w.add(`IFCBUILDINGELEMENTPROXY('${gid()}',${oh},${str("Superfície escaneada")},${str(`Malha do levantamento (${nt} triângulos, ${items.length} cores)`)},$,${pl},${shape},$,.NOTDEFINED.)`);
        contained.push(proxy);
    }

    // ---------------- Nuvem (opcional) ----------------
    if (includeCloud && cloud?.count) {
        const step = Math.max(1, Math.ceil(cloud.count / maxCloudPoints));
        const coords = [];
        for (let i = 0; i < cloud.count; i += step) {
            const P = cloud.positions;
            coords.push(`(${real(P[i * 3])},${real(P[i * 3 + 1])},${real(P[i * 3 + 2])})`);
        }
        const list = w.add(`IFCCARTESIANPOINTLIST3D((${coords.join(",")}))`);
        const rep = w.add(`IFCSHAPEREPRESENTATION(${bodyCtx},'Body','PointCloud',(${list}))`);
        const shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`);
        const pl = w.add(`IFCLOCALPLACEMENT(${stPl},${wcs})`);
        const proxy = w.add(`IFCBUILDINGELEMENTPROXY('${gid()}',${oh},${str("Nuvem de pontos")},${str(`${coords.length} pontos (1 a cada ${step})`)},$,${pl},${shape},$,.NOTDEFINED.)`);
        contained.push(proxy);
    }

    if (contained.length) w.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${gid()}',${oh},$,$,(${contained.join(",")}),${storey})`);

    const stamp = now.toISOString().replace(/\.\d+Z$/, "");
    const header = [
        "ISO-10303-21;",
        "HEADER;",
        "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
        `FILE_NAME(${str(fileName)},'${stamp}',(${str(author)}),(${str(organization)}),'3Datt Scan3D','3Datt Scan3D','');`,
        "FILE_SCHEMA(('IFC4'));",
        "ENDSEC;",
        "DATA;"
    ];
    const body = w.lines.map((e, i) => `#${i + 1}=${e};`);
    return [...header, ...body, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n");
}
