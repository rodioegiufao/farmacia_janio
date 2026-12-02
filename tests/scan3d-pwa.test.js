// Scan3D como app: salvar pelo menu Compartilhar do iPhone e reserva com download comum.
const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");

function fakeEnvironment({ ios, share, canShare = true }) {
    const downloads = [];
    Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
            userAgent: ios ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" : "Mozilla/5.0 (Windows NT 10.0)",
            platform: ios ? "iPhone" : "Win32", maxTouchPoints: ios ? 5 : 0,
            canShare: () => canShare, share
        }
    });
    globalThis.document = {
        createElement: () => ({ click() { downloads.push(this.download); }, remove() {} }),
        body: { append() {} }
    };
    globalThis.URL.createObjectURL = () => "blob:x";
    globalThis.URL.revokeObjectURL = () => {};
    return downloads;
}

(async () => {
    const { saveFile } = await import(pathToFileURL(path.join(__dirname, "../scan3d/pwa.js")).href);
    const data = new Uint8Array([1, 2, 3]);

    // iPhone: abre o Compartilhar com o arquivo
    let shared = null;
    let dl = fakeEnvironment({ ios: true, share: async (d) => { shared = d; } });
    assert.strictEqual(await saveFile(data, "sala.ifc", "application/x-step"), "shared");
    assert.strictEqual(shared.files[0].name, "sala.ifc");
    assert.deepStrictEqual(dl, []);

    // iPhone, toque "expirou" enquanto o arquivo era gerado → pede um novo toque
    let retry = null, calls = 0;
    dl = fakeEnvironment({ ios: true, share: async () => { calls++; if (calls === 1) { const e = new Error("x"); e.name = "NotAllowedError"; throw e; } } });
    assert.strictEqual(await saveFile(data, "sala.xkt", "application/octet-stream", { onNeedTap: (fn) => { retry = fn; } }), "pending");
    await retry();
    assert.strictEqual(calls, 2, "segundo toque compartilha");

    // usuário cancelou o Compartilhar: não baixa nada
    dl = fakeEnvironment({ ios: true, share: async () => { const e = new Error("x"); e.name = "AbortError"; throw e; } });
    assert.strictEqual(await saveFile(data, "a.glb", "model/gltf-binary"), "cancelled");
    assert.deepStrictEqual(dl, []);

    // iOS que não compartilha esse tipo de arquivo → download comum
    dl = fakeEnvironment({ ios: true, canShare: false, share: async () => assert.fail("não deveria compartilhar") });
    assert.strictEqual(await saveFile(data, "a.ply", "application/octet-stream"), "downloaded");
    assert.deepStrictEqual(dl, ["a.ply"]);

    // computador: download direto, mesmo com Web Share disponível
    dl = fakeEnvironment({ ios: false, share: async () => assert.fail("não deveria compartilhar") });
    assert.strictEqual(await saveFile(data, "a.json", "application/json"), "downloaded");
    assert.deepStrictEqual(dl, ["a.json"]);

    console.log("scan3d-pwa: OK");
})().catch((e) => { console.error(e); process.exit(1); });
