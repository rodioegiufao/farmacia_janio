// Recursos de app (PWA): service worker, dica de instalação no iPhone e salvar arquivos
// pelo menu Compartilhar do iOS (Arquivos, AirDrop, WhatsApp, e-mail…).

export const isStandalone = () =>
    window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    navigator.serviceWorker.register("/scan3d/sw.js", { scope: "/scan3d/" }).catch((e) => console.warn("Service worker não registrado:", e));
}

/** Mostra, uma vez, como instalar no iPhone (o iOS não tem botão "Instalar" automático). */
export function setupInstallTip(el) {
    if (!el || isStandalone()) return;
    let dismissed = false;
    try { dismissed = localStorage.getItem("scan3d-dica-instalar") === "1"; } catch { /* modo privado */ }
    if (dismissed) return;
    if (isIOS()) {
        el.querySelector("[data-tip]").innerHTML = "Instale como app: toque em <b>Compartilhar</b> <span aria-hidden=\"true\">⎋</span> e depois em <b>Adicionar à Tela de Início</b>. Funciona sem internet.";
        el.hidden = false;
    } else {
        window.addEventListener("beforeinstallprompt", (e) => {
            e.preventDefault();
            el.querySelector("[data-tip]").innerHTML = "Este site pode ser instalado como app.";
            const btn = el.querySelector("[data-install]");
            btn.hidden = false;
            btn.onclick = async () => { e.prompt(); await e.userChoice; el.hidden = true; };
            el.hidden = false;
        });
    }
    el.querySelector("[data-close]").addEventListener("click", () => {
        el.hidden = true;
        try { localStorage.setItem("scan3d-dica-instalar", "1"); } catch { /* ignora */ }
    });
}

/**
 * Entrega um arquivo gerado.
 * No iPhone/iPad usa o menu Compartilhar (download de blob em app instalado no iOS é instável).
 * Se o iOS recusar por ter passado tempo demais desde o toque (gerar o arquivo leva alguns
 * segundos), mostra um botão "Salvar" para um novo toque.
 * @returns Promise<"shared"|"downloaded"|"pending"|"cancelled">
 */
export async function saveFile(data, name, mime, { onNeedTap } = {}) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    const file = typeof File === "function" ? new File([blob], name, { type: mime }) : null;
    const canShareFile = file && isIOS() && navigator.canShare?.({ files: [file] });
    if (canShareFile) {
        try {
            await navigator.share({ files: [file], title: name });
            return "shared";
        } catch (e) {
            if (e?.name === "AbortError") return "cancelled";
            if (e?.name === "NotAllowedError" && onNeedTap) {
                onNeedTap(async () => {
                    try { await navigator.share({ files: [file], title: name }); }
                    catch (err) { if (err?.name !== "AbortError") downloadBlob(blob, name); }
                });
                return "pending";
            }
            // outro erro: tenta o download comum
        }
    }
    downloadBlob(blob, name);
    return "downloaded";
}

export function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Em navegadores com File Handling (Chrome/Edge desktop), abrir .ply/.las com o app importa direto. */
export function setupFileHandling(importFile) {
    if (!("launchQueue" in window)) return;
    window.launchQueue.setConsumer(async (params) => {
        const handle = params.files?.[0];
        if (handle) importFile(await handle.getFile());
    });
}

export function setupOnlineIndicator(el) {
    if (!el) return;
    const upd = () => { el.hidden = navigator.onLine; };
    window.addEventListener("online", upd);
    window.addEventListener("offline", upd);
    upd();
}
