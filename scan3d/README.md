# Scan3D — nuvem de pontos do iPhone → GLB · XKT · IFC

Página independente em `/scan3d/`, no mesmo padrão do `/map3d/`: só HTML + ES Modules, sem `npm install`
e sem API. Todo o processamento roda **no navegador** (inclusive no próprio iPhone); o arquivo não sai do aparelho.

## Instalar como app no iPhone (PWA)

1. Abra `https://<site>/scan3d` no **Safari** do iPhone.
2. Toque em **Compartilhar** → **Adicionar à Tela de Início** (a página mostra essa dica na primeira visita).
3. O ícone **Scan3D** abre em tela cheia e funciona **sem internet** depois da primeira abertura
   (o `sw.js` guarda as páginas e o three.js no aparelho).
4. Os arquivos exportados saem pelo menu **Compartilhar** do iOS: *Salvar em Arquivos*, AirDrop,
   WhatsApp, e-mail. Se o iOS pedir um novo toque, aparece o botão **Salvar arquivo**.

O PWA roda no motor do Safari: **o iOS não libera o LiDAR para ele**. A captura continua num app
gratuito (3d Scanner App ou Scaniverse) e todo o processamento/exportação acontece aqui.

Atualizações: o service worker busca sempre a versão nova quando há sinal (rede primeiro), então um deploy
na Vercel chega ao app na próxima abertura com internet. `CACHE_VERSION` em `sw.js` só precisa mudar para
forçar a limpeza do cache. O `vercel.json` manda o `sw.js` e o manifest sem cache.

## Fluxo

1. **Importar**: PLY (ascii/binário), LAS 1.0–1.4 (formatos 0–10), XYZ/PTS/TXT/CSV, OBJ e GLB/glTF.
   Malhas (GLB/OBJ/PLY com faces) viram nuvem por amostragem de área, com a cor da textura.
   Nuvens com coordenadas grandes (UTM) têm a origem retirada em Float64 antes de virar Float32 — a origem
   vai junto nos exportados (IFC `3Datt_Levantamento.OrigemLocal`, JSON, `extras` do GLB).
2. **Preparar**: eixo vertical (Y do ARKit/glTF ou Z do LAS), **nivelar piso** (RANSAC do plano horizontal
   mais baixo; o mais alto vira teto e dá o pé-direito), **alinhar às paredes** (gira em Z pela direção
   dominante), reduzir por voxel, remover ruído, recortar por caixa, desfazer.
3. **Medir**: distância entre dois pontos (total, horizontal e vertical).
4. **Paredes** (`core/walls-grid.js`): grade de ocupação de 3 cm em que só conta como parede o que tem
   pontos em boa parte da faixa de altura analisada (padrão 0,30–2,20 m) — móveis e vegetação baixa ficam
   de fora. A faixa vira esqueleto (eixos), cada eixo vira **reta ou arco** (paredes curvas) e trechos
   alinhados são unidos. Espessura pelos pontos reais: dois picos = duas faces (espessura medida); um pico =
   uma face (espessura padrão, eixo deslocado para o lado sem piso). A face é acompanhada do pé ao topo:
   **muros inclinados/taludes** recebem a inclinação medida e **todas as paredes recebem a altura medida**.
   Vãos com peitoril (janelas) são atravessados; vãos até o piso (portas) ficam abertos. Retas quase
   ortogonais são alinhadas ao eixo principal. Na **Planta**: arraste as pontas (e o ponto do meio do arco).
5. **Exportar**
   - **IFC4**: IfcProject/Site/Building/Storey, `IfcWall` com `Qto_WallBaseQuantities` (reta: retângulo
     extrudado; curva: contorno extrudado; inclinada: sólido triangulado),
     `IfcSlab` (piso), `IfcSpace` com `Qto_SpaceBaseQuantities` (área, pé-direito, volume) e, opcional,
     a **superfície escaneada colorida** (`IfcTriangulatedFaceSet` por cor, até 250 mil triângulos — é o que
     faz o levantamento aparecer no viewer 3D do site; paredes e piso ficam translúcidos) e, opcional, a nuvem
     como `PointCloud` (o viewer não desenha esta última).
   - **XKT** (v12, xeokit-convert 1.3.2 — o mesmo do conversor IFC do viewer): superfície (ou nuvem) + paredes.
   - **GLB**: superfície colorida (ou nuvem em pontos) + paredes semitransparentes. Validado com o glTF Validator.
   - Quando o arquivo de origem é nuvem (PLY/LAS), a superfície é gerada por voxels de ~6 cm.
   - **PLY** binário da nuvem tratada (CloudCompare / ReCap → RCP → Revit) e **JSON** do levantamento.

Coordenadas: metros; Z para cima no IFC/PLY/JSON, Y para cima no GLB/XKT (padrão desses formatos).

## Como tirar a nuvem do iPhone (hoje)

O Safari **não dá acesso ao LiDAR** para páginas web, então a captura é feita por um app e o arquivo
vem para cá:

- **3d Scanner App** (gratuito): modo LiDAR → *Share* → *Point Cloud* → **PLY** ou **LAS**.
- **Polycam**: *Export* → **GLB** (malha texturizada) ou nuvem **PLY/LAS**. Sem compressão Draco.

Depois é só abrir `https://<site>/scan3d` no próprio iPhone e escolher o arquivo em *Arquivos*.

## Limites conhecidos

- LAZ (comprimido), E57 e USDZ ainda não são lidos (mensagem orienta a exportar PLY/LAS/GLB).
- Portas e janelas ainda não viram `IfcDoor`/`IfcWindow` (portas ficam como vão; janelas são atravessadas).
- Muro inclinado é modelado como plano inclinado (uma inclinação por parede).
- Uma face medida = espessura adotada. Confirme as espessuras na planta antes de levar ao Revit.
- Um pavimento por vez (um `IfcBuildingStorey`).

## Próximo passo sugerido: app de captura próprio

Um app iOS (Swift, ARKit `sceneDepth` + **RoomPlan**) gravaria a nuvem colorida e o `CapturedRoom`
(paredes, portas, janelas e mobiliário já paramétricos). O site ganharia um importador do JSON do RoomPlan
gerando `IfcWall`/`IfcDoor`/`IfcWindow` direto, sem depender do Polycam. Exige Mac com Xcode (ou build
em nuvem) e conta Apple Developer para instalar além de 7 dias.

## Arquivos

| Arquivo | Papel |
|---|---|
| `core/parsers.js` | importadores + malha→nuvem |
| `core/process.js` | eixo, voxel, outliers, recorte, RANSAC de piso/teto, fatia |
| `core/walls-grid.js` | detecção de paredes (ocupação vertical, esqueleto, retas/arcos, faces, inclinação, altura) |
| `core/wallgeom.js` | geometria de parede reta/curva/inclinada (planta, 3D, exportadores) |
| `core/surface.js` | superfície escaneada: malha com cor da textura, voxels, simplificação, paleta |
| `core/walls.js` | cantos, contorno do piso (e o detector antigo por RANSAC) |
| `core/exporters.js` | GLB, PLY, XKT, JSON |
| `core/ifc-writer.js` | escritor IFC4 (STEP) sem dependências |
| `vendor/xkt-points.js` | XKTModel + writer do xeokit-convert 1.3.2 (sem texturas, AGPL-3.0) |
| `viewer3d.js`, `plan2d.js`, `app.js` | interface (three.js 0.170 via CDN) |
| `manifest.webmanifest`, `sw.js`, `pwa.js`, `icons/` | app instalável, offline e salvar via Compartilhar |

Testes: `node tests/scan3d-pwa.test.js` (Compartilhar/download) e `node tests/scan3d-core.test.js` (sala sintética 5×4 m girada 17° e inclinada 2°, com divisória
de 12 cm, janela e mesa; parede curva de raio 4 m e muro inclinado 0,35 m/m: confere piso, pé-direito,
espessuras, comprimentos, raio, inclinação, alturas, área de 20 m² e GLB/PLY/XKT/IFC).
