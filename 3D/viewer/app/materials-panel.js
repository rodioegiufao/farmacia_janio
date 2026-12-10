// Módulo "materials-panel" extraído de viewer-authenticated.js (mesma lógica, só reorganizada).
import { currentModels, focusObjectById, generateMaterialsButton, lastMaterialsResults, loadedModels, materialsIdsPanel, materialsIdsSummary, materialsPanel, materialsPanelToggleButton, materialsResultsList, materialsSearchInput, materialsSummary, viewer } from "../viewer-authenticated.js";
import { materialsFeatureAllowed } from "./access.js";
import { abrirGeradorMemorial, downloadMaterialsAsExcel } from "./excel.js";
import { applyMaterialsSearch, findMaterialObjectIds, generateAndRenderMaterialsList, groupMaterialsByModelAndStorey, groupMaterialsByStorey, materialsAllResults, materialsByStoreyEnabled, normalizeSearchText, setMaterialsByStorey } from "./materials.js";
import { activeProjectKey } from "./model-loading.js";
import { PROJECT_CONFIGS } from "../project-config.js";

export const closeMaterialsPanelButton = document.getElementById("closeMaterialsPanel");
export const downloadMaterialsExcelButton = document.getElementById("downloadMaterialsExcel");
export const generateMemorialButton = document.getElementById("generateMemorialWord");
export const materialsSearchButton = document.getElementById("materialsSearchButton");
export const materialsIdsList = document.getElementById("materialsIdsList");
export const materialsByStoreyToggle = document.getElementById("materialsByStoreyToggle");
export function setupMaterialsPanelControls() {
    if (!materialsPanel || !materialsSummary || !materialsResultsList) {
        return;
    }

    const togglePanel = (forceState) => {
        const shouldOpen = typeof forceState === "boolean" ? forceState : materialsPanel.hidden;
        materialsPanel.hidden = !shouldOpen;
        materialsPanelToggleButton?.classList.toggle("active", shouldOpen);
        if (!shouldOpen) {
            resetMaterialsIdsPanel();
        }
    };

    materialsPanelToggleButton?.addEventListener("click", () => {
        if (!materialsFeatureAllowed) return;
        togglePanel();
    });
    closeMaterialsPanelButton?.addEventListener("click", () => togglePanel(false));

    generateMaterialsButton?.addEventListener("click", async () => {
        if (!materialsFeatureAllowed) return;
        await generateAndRenderMaterialsList();
        resetMaterialsIdsPanel();
    });
    materialsSearchButton?.addEventListener("click", () => {
        applyMaterialsSearch();
    });
    materialsSearchInput?.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            applyMaterialsSearch();
        }
    });
    // Gerar por pavimento ou não: muda a lista já gerada e o Excel, sem recalcular.
    if (materialsByStoreyToggle) {
        materialsByStoreyToggle.checked = materialsByStoreyEnabled;
        materialsByStoreyToggle.addEventListener("change", () => {
            setMaterialsByStorey(materialsByStoreyToggle.checked);
            resetMaterialsIdsPanel();
            if (materialsAllResults.length) applyMaterialsSearch({ skipAssociationsLoad: true });
        });
    }
    downloadMaterialsExcelButton?.addEventListener("click", () => {
        if (!materialsFeatureAllowed) return;
        if (!materialsByStoreyEnabled) {
            downloadMaterialsAsExcel(lastMaterialsResults, normalizeSearchText);
            return;
        }
        const modelos = modelosCarregados();
        const nomes = new Map(modelos.map((m) => [m.id, m.displayName]));
        downloadMaterialsAsExcel(lastMaterialsResults, normalizeSearchText, {
            pavimentos: groupMaterialsByStorey(lastMaterialsResults),
            modelos: groupMaterialsByModelAndStorey(lastMaterialsResults, modelos.map((m) => m.id))
                .map((modelo) => ({ ...modelo, nome: nomes.get(modelo.modelId) || modelo.modelId || "Modelo" }))
        });
    });
    generateMemorialButton?.addEventListener("click", () => {
        if (!materialsFeatureAllowed) return;
        // Um memorial por IFC: lista completa (ignora o filtro de busca) + modelos carregados
        const modelos = modelosCarregados();
        abrirGeradorMemorial({
            itens: materialsAllResults,
            modelos,
            viewer,
            normalizarBusca: normalizeSearchText,
            obraPadrao: PROJECT_CONFIGS[activeProjectKey]?.name || ""
        });
    });

    updateMaterialsDownloadButton();
}

// Modelos carregados com o nome que aparece para o usuário (no upload, o nome do arquivo).
function modelosCarregados() {
    return [...loadedModels.keys()].map((id) => {
        const configurado = currentModels.find((m) => m.id === id);
        const carregado = loadedModels.get(id);
        return {
            id,
            src: configurado?.src || carregado?.uploadDateSrc || "",
            // modelos enviados pelo upload não têm nome no cadastro: usa o nome do arquivo
            displayName: configurado?.displayName || configurado?.label || carregado?.displayName
                || String(configurado?.src || "").split(/[\\/]/).pop() || id
        };
    });
}

export function updateMaterialsDownloadButton() {
    if (!downloadMaterialsExcelButton) {
        return;
    }

    downloadMaterialsExcelButton.disabled = !lastMaterialsResults.length;
    if (generateMemorialButton) {
        generateMemorialButton.disabled = !materialsAllResults.length;
    }
}

export function resetMaterialsIdsPanel() {
    if (!materialsIdsPanel || !materialsIdsSummary || !materialsIdsList) {
        return;
    }

    materialsIdsPanel.hidden = true;
    materialsIdsSummary.textContent = "";
    materialsIdsList.innerHTML = "";
}

export function renderMaterialsIdsList(materialName, { storeyKey = null } = {}) {
    if (!materialsIdsPanel || !materialsIdsSummary || !materialsIdsList) {
        return;
    }

    materialsIdsPanel.hidden = false;
    materialsIdsList.innerHTML = "";

    if (!materialName) {
        materialsIdsSummary.textContent = "Selecione um material na lista para visualizar os IDs associados.";
        return;
    }

    const ids = findMaterialObjectIds(materialName, { storeyKey });
    if (!ids.length) {
        materialsIdsSummary.textContent = `Nenhum ID encontrado para "${materialName}".`;
        return;
    }

    materialsIdsSummary.textContent = `${ids.length} ID(s) encontrados para "${materialName}". Clique em um ID para focar no modelo.`;

    ids.forEach((id) => {
        const li = document.createElement("li");
        li.className = "materials-id-item";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "materials-id-button";
        button.textContent = id;
        button.addEventListener("click", () => {
            focusObjectById(id);
        });
        li.appendChild(button);
        materialsIdsList.appendChild(li);
    });
}
