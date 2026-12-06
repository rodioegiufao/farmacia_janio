(function () {
  'use strict';

  // Conversão IFC → XKT feita no próprio navegador (Web Worker).
  // Nada é enviado ao servidor: sem Supabase, sem limite de upload da Vercel e sem tempo máximo de função.
  // Aceita vários IFCs: eles entram numa fila e são convertidos um de cada vez (um worker por arquivo,
  // encerrado ao final), para não somar o consumo de memória de vários modelos grandes.

  const WORKER_URL = '/ifc-tools/ifc-to-xkt-worker.js';

  const ifcFileInput = document.getElementById('ifcFileInput');
  const dropzone = document.getElementById('xktDropzone');
  const selectedFileName = document.getElementById('selectedFileName');
  const queueElement = document.getElementById('xktQueue');
  const convertButton = document.getElementById('convertButton');
  const clearQueueButton = document.getElementById('clearQueueButton');
  const statusElement = document.getElementById('status');
  const progressFill = document.getElementById('progressFill');

  /** @type {{id:number,file:File,state:'pending'|'running'|'done'|'error',message:string,url:string|null,xktName:string}[]} */
  let queue = [];
  let nextId = 1;
  let isConverting = false;

  function setStatus(message, type = '') {
    statusElement.textContent = message;
    statusElement.className = `status ${type}`.trim();
  }

  function formatFileSize(bytes) {
    const mb = Number(bytes || 0) / (1024 * 1024);
    return `${mb.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  }

  function setProgress(value) {
    const safe = Math.max(0, Math.min(100, value));
    progressFill.style.width = `${safe}%`;
  }

  function baseNameWithoutExtension(fileName = '') {
    return fileName.replace(/\.[^/.]+$/, '');
  }

  function isIfc(file) {
    return Boolean(file?.name?.toLowerCase().endsWith('.ifc'));
  }

  function fileKey(file) {
    return `${file.name}|${file.size}|${file.lastModified}`;
  }

  function revoke(item) {
    if (item.url) URL.revokeObjectURL(item.url);
    item.url = null;
  }

  function addFiles(fileList) {
    const files = Array.from(fileList || []);
    const ifcFiles = files.filter(isIfc);
    const ignored = files.length - ifcFiles.length;
    const existing = new Set(queue.map((item) => fileKey(item.file)));
    let added = 0;

    ifcFiles.forEach((file) => {
      if (existing.has(fileKey(file))) return;
      existing.add(fileKey(file));
      queue.push({
        id: nextId++,
        file,
        state: 'pending',
        message: 'Aguardando',
        url: null,
        xktName: `${baseNameWithoutExtension(file.name) || 'modelo'}.xkt`
      });
      added += 1;
    });

    if (ignored > 0) {
      setStatus(`${ignored} arquivo(s) ignorado(s): selecione apenas arquivos com extensão .ifc.`, 'error');
    } else if (added > 0 && !isConverting) {
      setStatus('');
      setProgress(0);
    }
    render();
  }

  function removeItem(id) {
    const item = queue.find((entry) => entry.id === id);
    if (!item || item.state === 'running') return;
    revoke(item);
    queue = queue.filter((entry) => entry.id !== id);
    render();
  }

  function clearQueue() {
    if (isConverting) return;
    queue.forEach(revoke);
    queue = [];
    ifcFileInput.value = '';
    setProgress(0);
    setStatus('');
    render();
  }

  function render() {
    const pending = queue.filter((item) => item.state === 'pending' || item.state === 'error');
    const totalSize = queue.reduce((sum, item) => sum + item.file.size, 0);

    if (!queue.length) {
      selectedFileName.textContent = 'Nenhum arquivo selecionado.';
    } else {
      selectedFileName.textContent = `${queue.length} arquivo(s) na lista (${formatFileSize(totalSize)}).`;
    }

    queueElement.hidden = queue.length === 0;
    queueElement.replaceChildren(...queue.map((item) => {
      const li = document.createElement('li');
      li.className = `xkt-item is-${item.state}`;

      const info = document.createElement('div');
      info.className = 'xkt-item-info';
      const name = document.createElement('span');
      name.className = 'xkt-item-name';
      name.textContent = `${item.file.name} (${formatFileSize(item.file.size)})`;
      const state = document.createElement('span');
      state.className = 'xkt-item-state';
      state.textContent = item.message;
      info.append(name, state);
      li.append(info);

      if (item.state === 'done' && item.url) {
        const link = document.createElement('a');
        link.className = 'button';
        link.href = item.url;
        link.download = item.xktName;
        link.textContent = 'Baixar XKT';
        li.append(link);
      }

      if (item.state !== 'running') {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'xkt-item-remove';
        remove.setAttribute('aria-label', `Remover ${item.file.name} da lista`);
        remove.title = 'Remover da lista';
        remove.textContent = '✕';
        remove.disabled = isConverting;
        remove.addEventListener('click', () => removeItem(item.id));
        li.append(remove);
      }
      return li;
    }));

    convertButton.disabled = isConverting || pending.length === 0;
    convertButton.textContent = isConverting
      ? 'Convertendo...'
      : pending.length > 1 ? `Converter ${pending.length} arquivos para XKT` : 'Converter para XKT';
    clearQueueButton.hidden = queue.length === 0;
    clearQueueButton.disabled = isConverting;
    ifcFileInput.disabled = isConverting;
  }

  function triggerDownload(url, fileName) {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function convertInWorker(arrayBuffer, onProgress) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(WORKER_URL, { type: 'module' });
      } catch (error) {
        reject(new Error('Este navegador não suporta a conversão local. Use uma versão atual do Chrome, Edge ou Firefox.'));
        return;
      }

      worker.onmessage = ({ data }) => {
        if (data?.type === 'progress') {
          onProgress(data.percent, data.message);
        } else if (data?.type === 'done') {
          worker.terminate();
          resolve(data);
        } else if (data?.type === 'error') {
          worker.terminate();
          reject(new Error(data.message));
        }
      };
      worker.onerror = (event) => {
        worker.terminate();
        reject(new Error(event?.message || 'Falha ao iniciar o conversor.'));
      };

      worker.postMessage({ type: 'convert', buffer: arrayBuffer }, [arrayBuffer]);
    });
  }

  function friendlyError(error) {
    const message = String(error?.message || error || 'Erro desconhecido.');
    return /memory|Out of bounds|allocation/i.test(message)
      ? 'O navegador ficou sem memória para este IFC. Feche outras abas e tente novamente, ou divida o modelo por disciplina/pavimento.'
      : message;
  }

  async function convertItem(item, index, total) {
    const prefix = total > 1 ? `[${index + 1}/${total}] ${item.file.name}: ` : '';
    const overall = (percent) => setProgress(((index + percent / 100) / total) * 100);

    item.state = 'running';
    item.message = 'Lendo o arquivo...';
    revoke(item);
    render();
    overall(5);
    setStatus(`${prefix}Lendo o arquivo...`);

    try {
      const arrayBuffer = await item.file.arrayBuffer();
      const result = await convertInWorker(arrayBuffer, (percent, message) => {
        overall(percent);
        item.message = message;
        setStatus(`${prefix}${message}`);
        const stateEl = queueElement.querySelector('.xkt-item.is-running .xkt-item-state');
        if (stateEl) stateEl.textContent = message;
      });

      item.url = URL.createObjectURL(new Blob([result.xkt], { type: 'application/octet-stream' }));
      const seconds = result.stats.seconds.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
      item.state = 'done';
      item.message = `Concluído em ${seconds} s • ${item.xktName} (${formatFileSize(result.xkt.byteLength)}) • ${result.stats.objects} objetos`;
      overall(100);
      triggerDownload(item.url, item.xktName);
      return true;
    } catch (error) {
      console.error(`Falha na conversão IFC → XKT (${item.file.name})`, error);
      item.state = 'error';
      item.message = `Erro: ${friendlyError(error)}`;
      return false;
    } finally {
      render();
    }
  }

  async function convertAll() {
    const items = queue.filter((item) => item.state === 'pending' || item.state === 'error');
    if (!items.length || isConverting) return;

    isConverting = true;
    setProgress(0);
    render();

    let ok = 0;
    for (let i = 0; i < items.length; i += 1) {
      if (await convertItem(items[i], i, items.length)) ok += 1;
    }

    isConverting = false;
    const failed = items.length - ok;
    if (items.length === 1) {
      const item = items[0];
      setStatus(ok ? `${item.message}. O download começou automaticamente.` : `Erro ao converter: ${item.message.replace(/^Erro: /, '')}`, ok ? 'ok' : 'error');
      if (!ok) setProgress(0);
    } else if (failed === 0) {
      setProgress(100);
      setStatus(`${ok} arquivos convertidos! Os downloads começaram automaticamente. Se o navegador bloquear algum, use "Baixar XKT" na lista (ou permita downloads múltiplos para este site).`, 'ok');
    } else {
      setStatus(`${ok} de ${items.length} arquivos convertidos; ${failed} com erro (veja a lista). Clique em converter de novo para tentar os que falharam.`, 'error');
    }
    render();
  }

  ifcFileInput.addEventListener('change', (event) => {
    addFiles(event.target.files);
    // Limpa o input para permitir selecionar de novo os mesmos arquivos ou adicionar outros depois.
    ifcFileInput.value = '';
  });

  convertButton.addEventListener('click', convertAll);
  clearQueueButton.addEventListener('click', clearQueue);

  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    if (isConverting) return;
    addFiles(event.dataTransfer?.files);
  });

  render();
}());
