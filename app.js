(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const SVG_NS = "http://www.w3.org/2000/svg";
  const SUPPORTED = /\.(tif|tiff|png|jpe?g|webp)$/i;
  const STORAGE_PREFIX = "fusionmark:v1:";
  const GRID_SETTINGS_KEY = "fusionmark:gridSettings";
  const HISTORY_LIMIT = 60;

  const el = {
    fileInput: $("#fileInput"),
    pasteButton: $("#pasteButton"),
    dropZone: $("#dropZone"),
    imageList: $("#imageList"),
    imageCount: $("#imageCount"),
    queueTools: $("#queueTools"),
    overlayOnly: $("#overlayOnly"),
    previousImage: $("#previousImage"),
    nextImage: $("#nextImage"),
    reviewed: $("#reviewed"),
    reviewProgress: $("#reviewProgress"),
    exportCounts: $("#exportCounts"),
    saveWarning: $("#saveWarning"),
    saveStatus: $("#saveStatus"),
    splitViewport: $("#splitViewport"),
    splitCountInput: $("#splitCountInput"),
    annotationMode: $("#annotationMode"),
    channelPanel: $("#channelPanel"),
    channelButtons: $$("[data-channel]"),
    original: $("#channelOriginal"),
    channelSources: $("#channelSources"),
    channelStatus: $("#channelStatus"),
    sourceDialog: $("#sourceDialog"),
    sourceSelects: $$("#sourceForm select"),
    viewport: $("#viewport"),
    primaryBadge: $("#primaryBadge"),
    stage: $("#stage"),
    canvas: $("#imageCanvas"),
    overlay: $("#overlay"),
    empty: $("#emptyState"),
    loading: $("#loading"),
    hint: $("#canvasHint"),
    currentName: $("#currentName"),
    currentMeta: $("#currentMeta"),
    arrowTally: $("#arrowTally"),
    arrowCount: $("#arrowCount"),
    sizeInput: $("#sizeInput"),
    sizeOutput: $("#sizeOutput"),
    strokeInput: $("#strokeInput"),
    strokeOutput: $("#strokeOutput"),
    alignArrows: $("#alignArrowsButton"),
    alignHint: $("#alignHint"),
    undo: $("#undoButton"),
    redo: $("#redoButton"),
    delete: $("#deleteButton"),
    clear: $("#clearButton"),
    copy: $("#copyButton"),
    export: $("#exportButton"),
    exportNext: $("#exportNextButton"),
    gridToggle: $("#gridToggle"),
    gridSize: $("#gridSize"),
    gridStrength: $("#gridStrength"),
    gridStrengthValue: $("#gridStrengthValue"),
    showGridNumbers: $("#showGridNumbers"),
    gridNumbers: $("#gridNumbers"),
    zoomControls: $(".zoom-controls"),
    zoomIn: $("#zoomInButton"),
    zoomOut: $("#zoomOutButton"),
    fit: $("#fitButton"),
    zoomOutput: $("#zoomOutput"),
    toast: $("#toast")
  };

  const state = {
    items: [],
    queue: [],
    unsaved: new Set(),
    exporting: false,
    current: -1,
    loadedId: null,
    loadToken: 0,
    tool: "arrow",
    pathology: false,
    color: "#ffffff",
    size: 5,
    stroke: 5,
    scale: 1,
    panX: 0,
    panY: 0,
    fitScale: 1,
    selectedId: null,
    interaction: null,
    splitCount: 1,
    compareIndices: [-1, -1, -1],
    compareToken: 0,
    channels: null,
    spacePan: false,
    toastTimer: null
  };

  function currentItem() {
    return state.items[state.current] || null;
  }

  function cloneMarkers(markers) {
    return markers.map((marker) => ({ ...marker }));
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function storageKey(item) {
    return STORAGE_PREFIX + encodeURIComponent(item.id);
  }

  function readSavedMarkers(item) {
    try {
      const raw = localStorage.getItem(storageKey(item));
      if (raw === null) return [];
      const value = JSON.parse(raw);
      if (!Array.isArray(value)) return [];
      const markers = value.filter(validMarker);
      item.reviewed = value.length === markers.length && localStorage.getItem(storageKey(item) + ":reviewed") === "1";
      return markers;
    } catch {
      return [];
    }
  }

  function validMarker(marker) {
    if (!marker || !["arrow", "circle"].includes(marker.type) || typeof marker.id !== "number") return false;
    const numbers = marker.type === "circle"
      ? [marker.cx, marker.cy, marker.r, marker.lineWidth]
      : [marker.x1, marker.y1, marker.x2, marker.y2, marker.lineWidth];
    return numbers.every(Number.isFinite) && typeof marker.color === "string";
  }

  function persist(item, keepReview = false) {
    if (!keepReview) item.reviewed = false;
    const key = storageKey(item);
    try {
      if (!item.reviewed) localStorage.removeItem(key + ":reviewed");
      localStorage.setItem(key, JSON.stringify(item.markers));
      if (item.reviewed) localStorage.setItem(key + ":reviewed", "1");
      state.unsaved.delete(item);
    } catch {
      state.unsaved.add(item);
    }
    el.saveWarning.hidden = !state.unsaved.size;
    el.saveStatus.textContent = state.unsaved.size ? `${state.unsaved.size} 张图未保存，请勿刷新` : "";
  }

  function showToast(message, error = false) {
    clearTimeout(state.toastTimer);
    el.toast.textContent = message;
    el.toast.classList.toggle("error", error);
    el.toast.classList.add("show");
    state.toastTimer = setTimeout(() => el.toast.classList.remove("show"), 2600);
  }

  function fileId(file) {
    return `${file.webkitRelativePath || file.name}|${file.size}|${file.lastModified}`;
  }

  function baseName(name) {
    return name.replace(/\.[^.]+$/, "");
  }

  const channelNames = ["RED", "GREEN", "DAPI"];

  function channelFile(file, lut) {
    const stem = baseName(file.name).toLowerCase();
    const folders = file.webkitRelativePath.toLowerCase().split("/").slice(0, -1);
    const roleFolder = folders.at(-1);
    const inChannel = /^(red|green|dapi|blue|overlay)$/.test(roleFolder);
    if (inChannel) folders.pop();
    const prefix = folders.join("/") + "/";
    const leica = stem.match(/^(.*overlay\d+)_(?:overlay|ch(\d+)_sv)$/);
    if (leica) {
      const group = prefix + leica[1];
      if (!leica[2]) return { group, index: -1, leica: true };
      const color = lut.get(group + ":" + Number(leica[2]));
      const role = inChannel ? (roleFolder === "blue" ? "dapi" : roleFolder) : color;
      if (!role || role === "overlay" || (color && color !== role)) return null;
      return { group, index: channelNames.indexOf(role.toUpperCase()) };
    }
    // Some microscope exports use "overlay001" as the field ID even on single channels.
    const numbered = stem.match(/^(?:(merged?)[ _.-]+)?(.*overlay\d+(?:[_-]\d+)?)[ _.-]+ch(\d+)(?:\.tiff?-\d+)?$/);
    if (numbered) {
      const group = prefix + numbered[2];
      if (numbered[1]) return { group, index: -1 };
      const role = roleFolder === "blue" ? "dapi" : roleFolder;
      const index = inChannel ? channelNames.indexOf(role.toUpperCase()) : -1;
      // Retain the CH identifier when the export has no mapping to a color.
      return index >= 0 ? { group, index } : { group, index: -2, label: "CH" + numbered[3] };
    }
    const matches = [...stem.matchAll(/(?<![a-z])(red|green|blue|dapi|overlay|merged?)(?![a-z])/g)];
    if (inChannel && !matches.length) {
      return { group: prefix + stem, index: channelNames.indexOf(roleFolder === "blue" ? "DAPI" : roleFolder.toUpperCase()) };
    }
    if (matches.length !== 1) return null;
    const role = matches[0][0].toUpperCase();
    const group = stem.slice(0, matches[0].index).replace(/[\s_.-]+$/, "") + "#"
      + stem.slice(matches[0].index + role.length).replace(/^[\s_.-]+/, "");
    return { group: prefix + group, index: channelNames.indexOf(role === "BLUE" ? "DAPI" : role) };
  }

  function autoSources(item) {
    return channelNames.map((_, channel) => {
      if (!item.channel || item.channel.index === -2) return "rgb";
      // Leica exports can have different scale-bar labels baked into the separate files.
      if (item.channel.leica) return item.channel.available?.[channel] === false ? "none" : "rgb";
      const matches = state.items.filter(other => other.channel?.group === item.channel.group && other.channel.index === channel);
      if (matches.length === 1) return String(state.items.indexOf(matches[0]));
      if (item.channel.index === channel) return String(state.items.indexOf(item));
      return item.channel.index === -1 ? "rgb" : "none";
    });
  }

  function clipboardFile(blob, index = 0) {
    const now = new Date();
    const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
      .map((part, position) => position ? String(part).padStart(2, "0") : part)
      .join("");
    const suffix = "_" + String(now.getMilliseconds()).padStart(3, "0") + (index ? `_${index + 1}` : "");
    return new File([blob], `PPT粘贴_${stamp}${suffix}.png`, {
      type: blob.type || "image/png",
      lastModified: Date.now() + index
    });
  }

  function addClipboardImages(blobs) {
    if (!blobs.length) {
      showToast("剪贴板中没有图片，请先在 PowerPoint 中复制图片", true);
      return;
    }
    addFiles(blobs.map(clipboardFile), true);
  }

  async function pasteFromClipboard() {
    if (!navigator.clipboard?.read) {
      showToast("请在 PowerPoint 复制图片后，直接按 Ctrl/⌘+V", true);
      return;
    }
    try {
      const clipboardItems = await navigator.clipboard.read();
      const blobs = [];
      for (const item of clipboardItems) {
        const imageType = item.types.find((type) => type.startsWith("image/"));
        if (imageType) blobs.push(await item.getType(imageType));
      }
      addClipboardImages(blobs);
    } catch {
      showToast("浏览器未允许读取剪贴板，请直接按 Ctrl/⌘+V", true);
    }
  }

  function addFiles(fileList, pasted = false) {
    const existing = new Set(state.items.map((item) => item.id));
    const lut = new Map();
    for (const file of fileList) {
      const key = file.webkitRelativePath.toLowerCase().match(/^(.*)\/metadata\/(.*overlay\d+)_ch(\d+)_lut_(red|green|blue)\.png$/);
      if (key) lut.set(key[1] + "/" + key[2] + ":" + Number(key[3]), key[4] === "blue" ? "dapi" : key[4]);
    }
    const additions = [...fileList]
      .filter(file => {
        if (!SUPPORTED.test(file.name) || /\/metadata\//i.test(file.webkitRelativePath) || existing.has(fileId(file))) return false;
        existing.add(fileId(file));
        return true;
      })
      .map(file => ({ file, channel: channelFile(file, lut) }))
      .sort((a, b) => {
        if (!state.pathology) {
          const order = Number(b.channel?.index === -1) - Number(a.channel?.index === -1);
          if (order) return order;
        }
        return a.file.name.localeCompare(b.file.name, "zh-CN", { numeric: true });
      });

    for (const { file, channel } of additions) {
      if (channel?.leica) {
        const colors = [...lut].filter(([key]) => key.startsWith(channel.group + ":")).map(([, color]) => color);
        if (colors.length) channel.available = channelNames.map(name => colors.includes(name.toLowerCase()));
      }
      const item = {
        id: fileId(file),
        file,
        name: file.name,
        channel,
        markers: [],
        undo: [],
        redo: [],
        width: 0,
        height: 0,
        template: { arrowOffset: null, circleRadius: null }
      };
      item.markers = readSavedMarkers(item);
      state.items.push(item);
    }

    if (!additions.length) {
      if (fileList.length) showToast("没有发现新的受支持图片", true);
      return;
    }

    if (pasted) el.overlayOnly.checked = false;
    rebuildQueue();
    if (pasted) {
      openItem(state.items.length - additions.length);
      showToast(`已打开粘贴的图片，共 ${additions.length} 张`);
    } else if (state.current === -1) {
      const group = state.items[0].channel?.group;
      const inGroup = channel => state.items.find(item => item.channel?.group === group && item.channel?.index === channel);
      const preferred = !state.pathology && group && (inGroup(-1) || inGroup(0));
      openItem(preferred ? state.items.indexOf(preferred) : 0);
    } else {
      renderImageList();
      if (state.channels && !state.pathology && !currentItem().sources) {
        displayChannels(state.channels.mask, autoSources(currentItem()));
      }
      renderComparePanels();
      showToast(`已加入 ${additions.length} 张图片`);
    }
  }

  async function openItem(index) {
    if (!state.items[index] || index === state.current && state.loadedId === currentItem()?.id) return;
    cancelInteraction();
    if (el.overlayOnly.checked && state.items[index].channel?.index !== -1) {
      el.overlayOnly.checked = false;
      rebuildQueue();
    }
    const slot = state.compareIndices.indexOf(index);
    if (slot >= 0) state.compareIndices[slot] = state.current;

    state.current = index;
    state.loadedId = null;
    state.channels = null;
    state.selectedId = null;
    state.interaction = null;
    renderImageList();
    el.imageList.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    updateControls();

    const item = currentItem();
    const token = ++state.loadToken;
    el.empty.hidden = true;
    el.loading.hidden = false;
    el.stage.hidden = true;
    el.gridNumbers.hidden = true;
    el.currentName.textContent = item.name;
    el.currentMeta.textContent = "正在读取图片…";

    try {
      const decodedCanvas = document.createElement("canvas");
      const dimensions = await decodeToCanvas(item.file, decodedCanvas);
      if (token !== state.loadToken) {
        decodedCanvas.width = decodedCanvas.height = 1;
        return;
      }
      item.width = dimensions.width;
      item.height = dimensions.height;
      state.loadedId = item.id;

      el.canvas.width = item.width;
      el.canvas.height = item.height;
      el.canvas.getContext("2d", { alpha: false }).drawImage(decodedCanvas, 0, 0);
      decodedCanvas.width = decodedCanvas.height = 1;

      el.stage.style.width = `${item.width}px`;
      el.stage.style.height = `${item.height}px`;
      el.overlay.setAttribute("viewBox", `0 0 ${item.width} ${item.height}`);
      el.overlay.setAttribute("width", item.width);
      el.overlay.setAttribute("height", item.height);
      el.loading.hidden = true;
      el.stage.hidden = false;
      initChannels(item);
      fitToView();
      updateControls();
      renderComparePanels();
    } catch (error) {
      if (token !== state.loadToken) return;
      state.loadedId = null;
      el.loading.hidden = true;
      el.stage.hidden = true;
      el.empty.hidden = false;
      el.currentMeta.textContent = "读取失败";
      updateControls();
      showToast(error?.message || "无法读取这张图片", true);
      console.error(error);
    }
  }

  async function decodeToCanvas(file, canvas) {
    const context = canvas.getContext("2d", { alpha: false });
    if (/\.tiff?$/i.test(file.name)) {
      if (!window.UTIF) throw new Error("TIFF 解码器未加载，请刷新页面重试");
      const buffer = await file.arrayBuffer();
      const pages = window.UTIF.decode(buffer);
      if (!pages.length) throw new Error("这个 TIFF 文件中没有可读取的图像");
      window.UTIF.decodeImage(buffer, pages[0]);
      const rgba = window.UTIF.toRGBA8(pages[0]);
      const width = pages[0].width;
      const height = pages[0].height;
      if (!width || !height || width * height > 120_000_000) throw new Error("图片尺寸过大，浏览器无法安全打开");
      canvas.width = width;
      canvas.height = height;
      const pixels = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      context.putImageData(new ImageData(pixels, width, height), 0, 0);
      return { width, height };
    }

    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    if (bitmap.width * bitmap.height > 120_000_000) {
      bitmap.close();
      throw new Error("图片尺寸过大，浏览器无法安全打开");
    }
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dimensions;
  }

  function initChannels(item) {
    state.channels = {
      sources: item.sources || autoSources(item),
      original: null, planes: new Map(), mask: 0, shown: 0, request: 0, busy: false
    };
    if (!state.pathology) {
      const mask = item.lastMask ?? (item.channel?.index >= 0 ? 1 << item.channel.index : 0);
      if (mask) displayChannels(mask);
    }
  }

  function updateChannelControls(ready) {
    const view = state.channels;
    el.channelPanel.hidden = state.pathology;
    el.original.disabled = el.channelSources.disabled = !ready;
    el.original.setAttribute("aria-pressed", String(!view?.mask));
    el.channelButtons.forEach((button, channel) => {
      const source = view?.sources[channel];
      button.disabled = !ready;
      button.setAttribute("aria-pressed", String(Boolean(view?.mask & (1 << channel))));
      button.classList.toggle("unassigned", source === "none");
      button.querySelector("small").textContent = source === "none" ? "未指定" : channelNames[channel];
      button.title = source === "rgb" ? "从当前图提取 " + "RGB"[channel] + " 分量"
        : state.items[source]?.name || "请在通道来源中选择图片";
    });
    el.channelStatus.textContent = view?.busy ? "正在叠加…" : view?.mask
      ? ["红", "绿", "蓝"].filter((_, i) => view.mask & (1 << i)).join(" + ")
      : "可多选叠加";
  }

  function editSources() {
    const item = currentItem();
    $("#sourceImage").textContent = item.name + " · " + item.width + " × " + item.height;
    el.sourceSelects.forEach((select, i) => {
      select.replaceChildren(new Option("当前图的 " + "RGB"[i] + " 分量", "rgb"), new Option("未指定", "none"));
      state.items.forEach((other, index) => {
        const role = channelLabel(other);
        select.add(new Option((index + 1) + " · " + (role ? role + " · " : "") + (other.file.webkitRelativePath || other.name), String(index)));
      });
      select.value = state.channels.sources[i];
    });
    el.sourceDialog.showModal();
  }

  async function singlePlane(view, source, item) {
    const file = state.items[source].file;
    const canvas = document.createElement("canvas");
    try {
      let pixels = view.original;
      if (file !== item.file) {
        const { width, height } = await decodeToCanvas(file, canvas);
        if (state.channels !== view) return;
        if (width !== item.width || height !== item.height) {
          throw new Error(file.name + " 为 " + width + " × " + height + "，与主图尺寸不同，请重新选择通道来源");
        }
        pixels = canvas.getContext("2d").getImageData(0, 0, width, height);
      }
      // Standalone files can be grayscale or already tinted. Keep one byte per pixel.
      const plane = new Uint8Array(item.width * item.height);
      const component = state.items[source].channel?.index;
      const data = pixels.data;
      for (let p = 0, j = 0; p < plane.length; p++, j += 4) {
        plane[p] = component >= 0 ? data[j + component] : Math.max(data[j], data[j + 1], data[j + 2]);
      }
      return plane;
    } finally {
      canvas.width = canvas.height = 1;
    }
  }

  async function displayChannels(mask, sources = state.channels.sources) {
    const view = state.channels;
    const item = currentItem();
    if (!view || state.loadedId !== item.id) return;
    const request = ++view.request;
    const active = () => state.channels === view && view.request === request;
    const context = el.canvas.getContext("2d");
    view.mask = mask;
    view.busy = true;
    updateControls();
    try {
      if (!mask) {
        if (view.original) context.putImageData(view.original, 0, 0);
      } else {
        view.original ??= context.getImageData(0, 0, item.width, item.height);
        const planes = [];
        for (let i = 0; i < 3; i++) {
          if (!(mask & (1 << i))) continue;
          const source = sources[i];
          if (source === "none") throw new Error("请在“通道来源”中指定 " + channelNames[i] + " 图片");
          if (source !== "rgb") {
            if (!view.planes.has(source)) {
              const pending = singlePlane(view, source, item);
              view.planes.set(source, pending);
              pending.catch(() => {
                if (view.planes.get(source) === pending) view.planes.delete(source);
              });
            }
            planes[i] = await view.planes.get(source);
            if (!active()) return;
          }
        }
        const output = context.createImageData(item.width, item.height);
        const data = output.data;
        const rgb = view.original.data;
        for (let j = 0, p = 0; j < data.length; j += 4, p++) {
          data[j] = mask & 1 ? planes[0]?.[p] ?? rgb[j] : 0;
          data[j + 1] = mask & 2 ? planes[1]?.[p] ?? rgb[j + 1] : 0;
          data[j + 2] = mask & 4 ? planes[2]?.[p] ?? rgb[j + 2] : 0;
          data[j + 3] = 255;
        }
        context.putImageData(output, 0, 0);
      }
      view.sources = sources;
      view.shown = mask;
      if (!state.pathology) item.lastMask = mask;
      for (const key of view.planes.keys()) if (!sources.includes(key)) view.planes.delete(key);
      refreshCurrentComparisons();
      return true;
    } catch (error) {
      if (!active()) return;
      view.mask = view.shown;
      showToast(error.message || "读取通道失败，请检查通道来源", true);
    } finally {
      if (active()) {
        view.busy = false;
        updateControls();
      }
    }
  }

  function nextCompareIndex(slot) {
    const used = new Set([state.current, ...state.compareIndices.slice(0, slot)]);
    for (const index of state.queue) {
      if (!used.has(index)) return index;
    }
    return -1;
  }

  function ensureCompareIndices() {
    for (let slot = 0; slot < state.splitCount - 1; slot++) {
      const index = state.compareIndices[slot];
      if (index === -1 || index >= state.items.length) state.compareIndices[slot] = nextCompareIndex(slot);
    }
  }

  function setSplitCount(value) {
    state.splitCount = clamp(Number(value) || 1, 1, 4);
    el.splitCountInput.value = String(state.splitCount);
    el.splitViewport.classList.remove("split-1", "split-2", "split-3", "split-4");
    el.splitViewport.classList.add(`split-${state.splitCount}`);
    el.primaryBadge.hidden = state.splitCount === 1;
    ensureCompareIndices();
    renderComparePanels();
    requestAnimationFrame(fitToView);
  }

  function renderComparePanels() {
    const token = ++state.compareToken;
    el.splitViewport.querySelectorAll(".compare-panel").forEach((panel) => panel.remove());
    if (state.splitCount === 1) return;
    ensureCompareIndices();

    const panels = [];
    for (let slot = 0; slot < state.splitCount - 1; slot++) {
      const panel = document.createElement("section");
      panel.className = "compare-panel";
      panel.dataset.slot = slot;
      panel.setAttribute("aria-label", `对照屏 ${slot + 2}`);

      const bar = document.createElement("div");
      bar.className = "compare-panel-bar";
      const label = document.createElement("span");
      label.className = "screen-label";
      label.textContent = `屏 ${slot + 2}`;

      const select = document.createElement("select");
      select.className = "compare-select";
      select.setAttribute("aria-label", `选择对照屏 ${slot + 2} 的图片`);
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "选择对照图片";
      select.append(placeholder);
      state.items.forEach((item, index) => {
        const option = document.createElement("option");
        option.value = index;
        option.textContent = `${String(index + 1).padStart(2, "0")} · ${item.file.webkitRelativePath || item.name}`;
        select.append(option);
      });
      const selectedIndex = state.compareIndices[slot];
      select.value = selectedIndex >= 0 ? String(selectedIndex) : "";
      select.addEventListener("change", () => {
        state.compareIndices[slot] = select.value === "" ? -2 : Number(select.value);
        renderComparePanels();
      });

      const editButton = document.createElement("button");
      editButton.type = "button";
      editButton.className = "edit-compare-button";
      editButton.textContent = "编辑此图";
      editButton.disabled = selectedIndex < 0 || selectedIndex === state.current;
      editButton.addEventListener("click", () => editComparedImage(slot));
      bar.append(label, select, editButton);

      const wrap = document.createElement("div");
      wrap.className = "compare-canvas-wrap";
      const canvas = document.createElement("canvas");
      canvas.className = "compare-canvas";
      canvas.hidden = true;
      const status = document.createElement("div");
      status.className = "compare-status";
      status.textContent = selectedIndex < 0 ? "请先添加并选择一张对照图片" : "正在读取对照图片…";
      wrap.append(canvas, status);
      panel.append(bar, wrap);
      el.splitViewport.append(panel);
      panels.push({ panel, slot });
    }

    (async () => {
      for (const entry of panels) {
        if (token !== state.compareToken) return;
        await renderCompareCanvas(entry.panel, entry.slot, token);
      }
    })();
  }

  async function renderCompareCanvas(panel, slot, token = state.compareToken) {
    const index = state.compareIndices[slot];
    const canvas = panel.querySelector("canvas");
    const status = panel.querySelector(".compare-status");
    if (index < 0 || !state.items[index]) return;
    const item = state.items[index];

    try {
      let source = el.canvas;
      let dimensions = { width: item.width, height: item.height };
      if (index !== state.current || state.loadedId !== item.id) {
        source = document.createElement("canvas");
        dimensions = await decodeToCanvas(item.file, source);
      }
      if (token !== state.compareToken || !panel.isConnected || state.compareIndices[slot] !== index) return;
      item.width = dimensions.width;
      item.height = dimensions.height;
      canvas.width = item.width;
      canvas.height = item.height;
      const context = canvas.getContext("2d", { alpha: false });
      context.drawImage(source, 0, 0);
      item.markers.forEach((marker) => drawMarker(context, marker));
      canvas.hidden = false;
      status.hidden = true;
    } catch (error) {
      if (token !== state.compareToken || !panel.isConnected) return;
      status.textContent = "无法读取这张对照图片";
      console.error(error);
    }
  }

  async function editComparedImage(slot) {
    const target = state.compareIndices[slot];
    if (target < 0 || target === state.current || !state.items[target]) return;
    await openItem(target);
  }

  function refreshCurrentComparisons() {
    el.splitViewport.querySelectorAll(".compare-panel").forEach((panel) => {
      const slot = Number(panel.dataset.slot);
      if (state.compareIndices[slot] === state.current) renderCompareCanvas(panel, slot);
    });
  }

  function rebuildQueue() {
    state.queue = [];
    state.items.forEach((item, index) => {
      if (!el.overlayOnly.checked || item.channel?.index === -1) state.queue.push(index);
    });
    el.queueTools.hidden = !state.items.length;
    el.overlayOnly.disabled = !state.items.some(item => item.channel?.index === -1);
    el.imageCount.textContent = el.overlayOnly.checked ? `${state.queue.length}/${state.items.length}` : state.items.length;
  }

  function changeFilter() {
    rebuildQueue();
    if (!state.queue.includes(state.current)) {
      const group = currentItem()?.channel?.group;
      openItem(state.queue.find(index => state.items[index].channel.group === group) ?? state.queue[0]);
    } else {
      renderImageList();
      updateControls();
    }
  }

  function stepImage(delta) {
    if (state.interaction) return;
    const index = state.queue[state.queue.indexOf(state.current) + delta];
    if (index !== undefined) openItem(index);
  }

  function markerCounts(item) {
    let arrows = 0, cic = 0;
    for (const marker of item.markers) {
      if (marker.type === "arrow") arrows++;
      else if (marker.cic === true) cic++;
    }
    return { arrows, circles: item.markers.length - arrows, cic };
  }

  function channelLabel(item) {
    const channel = item.channel;
    return channel ? channel.label || channelNames[channel.index] || "OVERLAY" : "";
  }

  function updateQueueRow(item, button, index) {
    const { arrows, circles } = markerCounts(item);
    const counts = `${arrows} 支箭头，${circles} 个圆圈`;
    const unsaved = state.unsaved.has(item);
    const status = unsaved ? "未保存" : reviewStatus(item);
    button.classList.toggle("reviewed", item.reviewed);
    button.classList.toggle("unsaved", unsaved);
    button.setAttribute("aria-label", `打开 ${item.name}，${counts}，${status}`);
    button.querySelector(".image-index").textContent = unsaved ? "!" : item.reviewed ? "✓" : String(index + 1).padStart(2, "0");
    const badge = button.querySelector(".marker-count");
    badge.title = counts + " · " + status;
    badge.textContent = [arrows && `↗ ${arrows}`, circles && `○ ${circles}`].filter(Boolean).join("  ") || (item.reviewed ? "0" : "—");
  }

  function updateProgress() {
    const total = state.queue.length;
    const done = state.queue.filter(index => state.items[index].reviewed).length;
    el.reviewProgress.textContent = total ? `已核对 ${done} / ${total}` : "工作队列";
  }

  function updateCurrentRow() {
    const button = el.imageList.querySelector(".active");
    if (button) updateQueueRow(currentItem(), button, state.current);
    updateProgress();
  }

  function renderImageList() {
    updateProgress();
    el.imageList.replaceChildren();
    state.queue.forEach(index => {
      const item = state.items[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className = `image-item${index === state.current ? " active" : ""}`;
      button.setAttribute("role", "listitem");
      button.innerHTML = `
        <span class="image-index"></span>
        <span class="image-copy"><strong></strong><small>${formatBytes(item.file.size)}</small></span>
        <span class="marker-count"></span>`;
      updateQueueRow(item, button, index);
      button.querySelector("strong").textContent = item.name;
      button.title = item.file.webkitRelativePath || item.name;
      if (item.channel) {
        const role = channelLabel(item);
        const available = item.channel.available;
        const detail = available ? ["红", "绿", "蓝"].filter((_, i) => available[i]).join(" + ") : formatBytes(item.file.size);
        button.querySelector("small").textContent = role + " · " + detail;
      }
      button.addEventListener("click", () => openItem(index));
      el.imageList.append(button);
    });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function csvCell(value) {
    if (typeof value === "number") return String(value);
    // Guard user-supplied filenames against spreadsheet formula interpretation.
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }

  function exportCounts() {
    if (!state.queue.length || state.interaction) return;
    const rows = [["文件名", "相对路径", "图像类型", "标注状态", "箭头数", "圆圈数", "CIC圈数"]];
    for (const index of state.queue) {
      const item = state.items[index];
      const { arrows, circles, cic } = markerCounts(item);
      const status = reviewStatus(item);
      const role = channelLabel(item);
      const counts = item.reviewed || item.markers.length ? [arrows, circles, cic] : ["", "", ""];
      rows.push([item.name, item.file.webkitRelativePath || item.name, role, status, ...counts]);
    }
    const csv = rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
    const name = el.overlayOnly.checked ? "FusionMark_OVERLAY计数.csv" : "FusionMark_全部计数.csv";
    downloadBlob(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }), name);
    showToast(`已导出 ${state.queue.length} 张图的计数，未标注项留空`);
  }

  function reviewStatus(item) {
    return item.reviewed ? "已核对" : item.markers.length ? "待核对" : "未标注";
  }

  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function fitToView() {
    const item = currentItem();
    if (!item?.width || state.loadedId !== item.id) return;
    const bounds = el.viewport.getBoundingClientRect();
    // Reserve space for the two number rows outside the image.
    const top = gridTop();
    const usableHeight = el.zoomControls.offsetTop - top;
    state.fitScale = Math.min(1, (bounds.width - 52) / item.width, (usableHeight - 52) / item.height);
    state.scale = Math.max(0.02, state.fitScale);
    state.panX = (bounds.width - item.width * state.scale) / 2;
    state.panY = top + (usableHeight - item.height * state.scale) / 2;
    applyTransform();
  }

  function applyTransform() {
    el.stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
    el.zoomOutput.value = `${Math.round(state.scale * 100)}%`;
    el.zoomOutput.textContent = `${Math.round(state.scale * 100)}%`;
    updateGridNumbers();
    renderMarkers();
  }

  function zoomAt(factor, clientX, clientY) {
    const item = currentItem();
    if (!item?.width || state.loadedId !== item.id) return;
    const rect = el.viewport.getBoundingClientRect();
    const x = (clientX ?? rect.left + rect.width / 2) - rect.left;
    const y = (clientY ?? rect.top + rect.height / 2) - rect.top;
    const imageX = (x - state.panX) / state.scale;
    const imageY = (y - state.panY) / state.scale;
    const next = clamp(state.scale * factor, Math.max(0.01, state.fitScale * 0.25), 8);
    state.panX = x - imageX * next;
    state.panY = y - imageY * next;
    state.scale = next;
    applyTransform();
  }

  function clientToImage(clientX, clientY) {
    const rect = el.viewport.getBoundingClientRect();
    return {
      x: (clientX - rect.left - state.panX) / state.scale,
      y: (clientY - rect.top - state.panY) / state.scale
    };
  }

  function insideImage(point, item = currentItem()) {
    return item && point.x >= 0 && point.y >= 0 && point.x <= item.width && point.y <= item.height;
  }

  function setTool(tool) {
    state.tool = tool;
    if (tool !== "select") state.selectedId = null;
    $$(".tool-button").forEach((button) => button.classList.toggle("active", button.dataset.tool === tool));
    el.viewport.className = `viewport tool-${tool}${state.spacePan ? " space-pan" : ""}`;
    const hints = {
      arrow: "箭头：单击快速放置 · 沿箭头方向拖动",
      circle: "圆圈：单击快速放置 · 拖动可指定大小",
      select: "选择：拖动标记移动 · 拖动控制点调整",
      pan: "移动：拖动画布 · 滚轮缩放"
    };
    el.hint.textContent = state.pathology && tool === "circle"
      ? "CIC 手动圈选：滚轮放大 · 从中心拖出圆圈，随后单击重复 · 按住空格拖动视野"
      : hints[tool];
    renderMarkers();
    updateControls();
  }

  function defaultRadius(item) {
    if (state.pathology) return (8 + state.size * 2) / state.scale;
    return Math.min(item.width, item.height) * (0.012 + state.size * 0.0032);
  }

  function defaultArrowOffset(item) {
    const length = defaultRadius(item) * 2.7;
    return { x: -length / Math.SQRT2, y: -length / Math.SQRT2 };
  }

  function currentLineWidth(item) {
    if (state.pathology) return 0.5 + state.stroke * 0.5;
    return Math.min(item.width, item.height) * (0.0011 + state.stroke * 0.00043);
  }

  function nextMarkerId(item) {
    return Math.max(0, ...item.markers.map((marker) => marker.id)) + 1;
  }

  function createMarker(type, point, item) {
    const common = { id: nextMarkerId(item), type, color: state.color, lineWidth: currentLineWidth(item) };
    if (type === "circle") {
      return { ...common, cic: state.pathology, cx: point.x, cy: point.y, r: item.template.circleRadius || defaultRadius(item) };
    }
    const offset = item.template.arrowOffset || defaultArrowOffset(item);
    let x1 = point.x + offset.x;
    let y1 = point.y + offset.y;
    if (x1 < 0 || x1 > item.width) x1 = point.x - offset.x;
    if (y1 < 0 || y1 > item.height) y1 = point.y - offset.y;
    return {
      ...common,
      x1: clamp(x1, 0, item.width),
      y1: clamp(y1, 0, item.height),
      x2: point.x,
      y2: point.y
    };
  }

  function arrowGeometry(marker) {
    const dx = marker.x2 - marker.x1;
    const dy = marker.y2 - marker.y1;
    const length = Math.max(0.001, Math.hypot(dx, dy));
    const ux = dx / length;
    const uy = dy / length;
    const headLength = Math.min(length * 0.44, Math.max(marker.lineWidth * 5, 12));
    const headWidth = Math.max(marker.lineWidth * 3.2, headLength * 0.68);
    const baseX = marker.x2 - ux * headLength;
    const baseY = marker.y2 - uy * headLength;
    const px = -uy * headWidth / 2;
    const py = ux * headWidth / 2;
    return {
      baseX,
      baseY,
      leftX: baseX + px,
      leftY: baseY + py,
      rightX: baseX - px,
      rightY: baseY - py
    };
  }

  function svgElement(name, attributes = {}) {
    const node = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
    return node;
  }

  function setGridVisible(visible) {
    el.gridToggle.setAttribute("aria-pressed", String(visible));
    updateGridNumbers();
    renderMarkers();
  }

  function gridTop() {
    return el.primaryBadge.hidden ? 0 : el.primaryBadge.offsetTop + el.primaryBadge.offsetHeight;
  }

  function updateGridNumbers() {
    const item = currentItem();
    const labels = el.gridNumbers;
    labels.hidden = !item || state.loadedId !== item.id || !el.showGridNumbers.checked
      || el.gridToggle.getAttribute("aria-pressed") !== "true";
    if (labels.hidden) return;
    const columns = Number(el.gridSize.value);
    const width = item.width * state.scale;
    const gap = width / columns;
    // Pin the rows to the visible edges when zoomed. Keep original column indices.
    const top = Math.max(gridTop(), state.panY - 23);
    const bottom = Math.min(el.zoomControls.offsetTop - 2, state.panY + item.height * state.scale + 23);
    if (bottom - top < 40) {
      labels.hidden = true;
      return;
    }
    labels.style.left = state.panX + "px";
    labels.style.width = width + "px";
    labels.style.top = top + "px";
    labels.style.height = bottom - top + "px";
    labels.style.fontSize = gap < 18 ? "10px" : "12px";
    const stride = Math.max(1, Math.ceil((columns < 10 ? 8 : 14) / gap));
    const layout = columns + ":" + stride;
    if (labels.dataset.layout === layout) return;
    labels.dataset.layout = layout;
    labels.style.setProperty("--columns", columns);
    const row = document.createElement("div");
    for (let i = 1; i <= columns; i += stride) {
      const number = document.createElement("span");
      number.style.gridColumn = i;
      number.textContent = i;
      row.append(number);
    }
    labels.replaceChildren(row, row.cloneNode(true));
  }

  function applyGridStrength() {
    const percent = el.gridStrength.valueAsNumber;
    el.gridStrengthValue.value = percent + "%";
    el.gridStrength.setAttribute("aria-valuetext", percent + "%");
    el.overlay.style.setProperty("--grid-strength", percent / 100);
  }

  function renderGrid({ width, height }) {
    const divisions = Number(el.gridSize.value);
    const step = width / divisions;
    let d = "";
    for (let col = 1; col < divisions; col++) d += `M${col * step} 0V${height}`;
    const rows = Math.ceil(height * divisions / width);
    for (let row = 1; row < rows; row++) d += `M0 ${row * step}H${width}`;
    // Anchor lines to image pixels, but keep dash lengths and strokes in screen pixels.
    const px = 1 / state.scale;
    const grid = svgElement("g", { id: "guideGrid", fill: "none", "stroke-dasharray": `${5 * px} ${4 * px}` });
    grid.append(
      svgElement("path", { d, stroke: "#000", "stroke-width": 2.5 * px, opacity: 0.5 }),
      svgElement("path", { d, stroke: "#fff", "stroke-width": 1.15 * px, opacity: 0.68 })
    );
    el.overlay.append(grid);
  }

  function renderMarkers() {
    const item = currentItem();
    el.overlay.replaceChildren();
    if (!item?.width || state.loadedId !== item.id) return;
    if (el.gridToggle.getAttribute("aria-pressed") === "true") renderGrid(item);

    for (const marker of item.markers) {
      const outline = Math.max(2, marker.lineWidth * 0.5);
      if (marker.type === "circle") {
        if (!marker.cic) el.overlay.append(
          svgElement("circle", { cx: marker.cx, cy: marker.cy, r: marker.r, fill: "none", stroke: "#0a0d0e", "stroke-width": marker.lineWidth + outline * 2 })
        );
        el.overlay.append(
          svgElement("circle", { cx: marker.cx, cy: marker.cy, r: marker.r, fill: "none", stroke: marker.color, "stroke-width": marker.lineWidth })
        );
      } else {
        const geometry = arrowGeometry(marker);
        el.overlay.append(
          svgElement("line", { x1: marker.x1, y1: marker.y1, x2: geometry.baseX, y2: geometry.baseY, stroke: "#0a0d0e", "stroke-width": marker.lineWidth + outline * 2, "stroke-linecap": "round" }),
          svgElement("line", { x1: marker.x1, y1: marker.y1, x2: geometry.baseX, y2: geometry.baseY, stroke: marker.color, "stroke-width": marker.lineWidth, "stroke-linecap": "round" }),
          svgElement("polygon", {
            points: `${marker.x2},${marker.y2} ${geometry.leftX},${geometry.leftY} ${geometry.rightX},${geometry.rightY}`,
            fill: marker.color,
            stroke: "#0a0d0e",
            "stroke-width": outline * 1.4,
            "stroke-linejoin": "round"
          })
        );
      }
    }

    if (state.tool === "select" && state.selectedId !== null) renderSelection(item.markers.find((marker) => marker.id === state.selectedId));
  }

  function renderSelection(marker) {
    if (!marker) return;
    const unit = 1 / state.scale;
    const handleRadius = 6.5 * unit;
    const attrs = { fill: "#0d1717", stroke: "#55e6ff", "stroke-width": 2 * unit };

    if (marker.type === "circle") {
      el.overlay.append(
        svgElement("circle", {
          cx: marker.cx,
          cy: marker.cy,
          r: marker.r + 5 * unit,
          fill: "none",
          stroke: "#55e6ff",
          "stroke-width": 1.5 * unit,
          "stroke-dasharray": `${6 * unit} ${5 * unit}`
        }),
        svgElement("circle", { cx: marker.cx + marker.r, cy: marker.cy, r: handleRadius, ...attrs })
      );
    } else {
      el.overlay.append(
        svgElement("line", {
          x1: marker.x1,
          y1: marker.y1,
          x2: marker.x2,
          y2: marker.y2,
          stroke: "#55e6ff",
          "stroke-width": 1.5 * unit,
          "stroke-dasharray": `${6 * unit} ${5 * unit}`
        }),
        svgElement("circle", { cx: marker.x1, cy: marker.y1, r: handleRadius, ...attrs }),
        svgElement("circle", { cx: marker.x2, cy: marker.y2, r: handleRadius, ...attrs })
      );
    }
  }

  function distanceToSegment(point, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return Math.hypot(point.x - a.x, point.y - a.y);
    const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared, 0, 1);
    return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
  }

  function hitHandle(point, marker) {
    if (!marker) return null;
    const tolerance = 12 / state.scale;
    if (marker.type === "circle") {
      return Math.hypot(point.x - (marker.cx + marker.r), point.y - marker.cy) <= tolerance ? "radius" : null;
    }
    if (Math.hypot(point.x - marker.x1, point.y - marker.y1) <= tolerance) return "tail";
    if (Math.hypot(point.x - marker.x2, point.y - marker.y2) <= tolerance) return "tip";
    return null;
  }

  function hitMarker(point, item) {
    const tolerance = 11 / state.scale;
    for (let index = item.markers.length - 1; index >= 0; index--) {
      const marker = item.markers[index];
      if (marker.type === "circle") {
        if (Math.hypot(point.x - marker.cx, point.y - marker.cy) <= marker.r + tolerance) return marker;
      } else if (distanceToSegment(point, { x: marker.x1, y: marker.y1 }, { x: marker.x2, y: marker.y2 }) <= tolerance + marker.lineWidth / 2) {
        return marker;
      }
    }
    return null;
  }

  function pointerDown(event) {
    if (state.interaction || event.target.closest(".zoom-controls")) return;
    const item = currentItem();
    if (!item?.width || state.loadedId !== item.id || event.button > 1) return;
    el.viewport.focus({ preventScroll: true });

    if (event.button === 1 || state.spacePan || state.tool === "pan") {
      state.interaction = { mode: "pan", pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, panX: state.panX, panY: state.panY };
      el.viewport.classList.add("panning");
      el.viewport.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }

    const point = clientToImage(event.clientX, event.clientY);
    if (!insideImage(point, item)) return;

    if (state.tool === "arrow" || state.tool === "circle") {
      const before = cloneMarkers(item.markers);
      const marker = createMarker(state.tool, point, item);
      item.markers.push(marker);
      state.selectedId = marker.id;
      state.interaction = { mode: "create", pointerId: event.pointerId, markerId: marker.id, type: marker.type, start: point, startClientX: event.clientX, startClientY: event.clientY, before, moved: false };
      el.viewport.setPointerCapture(event.pointerId);
      renderMarkers();
      updateControls();
      event.preventDefault();
      return;
    }

    if (state.tool === "select") {
      const selected = item.markers.find((marker) => marker.id === state.selectedId);
      const handle = hitHandle(point, selected);
      const marker = selected && handle ? selected : hitMarker(point, item);
      if (!marker) {
        state.selectedId = null;
        renderMarkers();
        updateControls();
        return;
      }
      state.selectedId = marker.id;
      state.interaction = {
        mode: handle || "move",
        pointerId: event.pointerId,
        markerId: marker.id,
        start: point,
        original: { ...marker },
        before: cloneMarkers(item.markers),
        changed: false
      };
      el.viewport.setPointerCapture(event.pointerId);
      renderMarkers();
      updateControls();
      event.preventDefault();
    }
  }

  function pointerMove(event) {
    const interaction = state.interaction;
    const item = currentItem();
    if (!interaction || !item || interaction.pointerId !== event.pointerId) return;

    if (interaction.mode === "pan") {
      state.panX = interaction.panX + event.clientX - interaction.clientX;
      state.panY = interaction.panY + event.clientY - interaction.clientY;
      applyTransform();
      return;
    }

    const marker = item.markers.find((candidate) => candidate.id === interaction.markerId);
    if (!marker) return;
    const point = clientToImage(event.clientX, event.clientY);

    if (interaction.mode === "create") {
      const moved = Math.hypot(event.clientX - interaction.startClientX, event.clientY - interaction.startClientY) > 7;
      if (!moved) return;
      interaction.moved = true;
      if (marker.type === "circle") {
        marker.r = clamp(Math.hypot(point.x - marker.cx, point.y - marker.cy), 4 / state.scale, Math.hypot(item.width, item.height));
      } else {
        marker.x1 = interaction.start.x;
        marker.y1 = interaction.start.y;
        marker.x2 = clamp(point.x, 0, item.width);
        marker.y2 = clamp(point.y, 0, item.height);
      }
    } else if (interaction.mode === "move") {
      const dx = point.x - interaction.start.x;
      const dy = point.y - interaction.start.y;
      if (marker.type === "circle") {
        marker.cx = clamp(interaction.original.cx + dx, 0, item.width);
        marker.cy = clamp(interaction.original.cy + dy, 0, item.height);
      } else {
        // A calibrated tail can lie beyond the image. Keep the target under the pointer.
        const limitedX = clamp(dx, -interaction.original.x2, item.width - interaction.original.x2);
        const limitedY = clamp(dy, -interaction.original.y2, item.height - interaction.original.y2);
        marker.x1 = interaction.original.x1 + limitedX;
        marker.y1 = interaction.original.y1 + limitedY;
        marker.x2 = interaction.original.x2 + limitedX;
        marker.y2 = interaction.original.y2 + limitedY;
      }
      interaction.changed = Math.abs(dx) + Math.abs(dy) > 0.01;
    } else if (interaction.mode === "radius") {
      marker.r = clamp(Math.hypot(point.x - marker.cx, point.y - marker.cy), 4 / state.scale, Math.hypot(item.width, item.height));
      interaction.changed = true;
    } else if (interaction.mode === "tail") {
      marker.x1 = clamp(point.x, 0, item.width);
      marker.y1 = clamp(point.y, 0, item.height);
      interaction.changed = true;
    } else if (interaction.mode === "tip") {
      marker.x2 = clamp(point.x, 0, item.width);
      marker.y2 = clamp(point.y, 0, item.height);
      interaction.changed = true;
    }
    renderMarkers();
  }

  function pointerUp(event) {
    const interaction = state.interaction;
    const item = currentItem();
    if (!interaction || !item || interaction.pointerId !== event.pointerId) return;
    if (el.viewport.hasPointerCapture(event.pointerId)) el.viewport.releasePointerCapture(event.pointerId);
    el.viewport.classList.remove("panning");

    state.interaction = null;
    if (interaction.mode === "pan") return;
    if (interaction.mode === "create" || interaction.changed) {
      pushUndo(item, interaction.before);
      rememberTemplate(item, item.markers.find((marker) => marker.id === interaction.markerId));
      persist(item);
      refreshAfterEdit();
    } else {
      renderMarkers();
      updateControls();
    }
  }

  function cancelInteraction(event) {
    const item = currentItem();
    const interaction = state.interaction;
    if (!interaction || !item || (event && event.pointerId !== interaction.pointerId)) return;
    state.interaction = null;
    if (interaction.before) item.markers = interaction.before;
    if (interaction.mode === "create") state.selectedId = null;
    if (el.viewport.hasPointerCapture(interaction.pointerId)) el.viewport.releasePointerCapture(interaction.pointerId);
    el.viewport.classList.remove("panning");
    renderMarkers();
    updateControls();
  }

  function rememberTemplate(item, marker) {
    if (!marker) return;
    if (marker.type === "circle") item.template.circleRadius = marker.r;
    else item.template.arrowOffset = { x: marker.x1 - marker.x2, y: marker.y1 - marker.y2 };
  }

  function pushUndo(item, snapshot) {
    item.undo.push(snapshot);
    if (item.undo.length > HISTORY_LIMIT) item.undo.shift();
    item.redo = [];
  }

  function undo() {
    const item = currentItem();
    if (!item?.undo.length) return;
    item.redo.push(cloneMarkers(item.markers));
    item.markers = item.undo.pop();
    state.selectedId = null;
    persist(item);
    refreshAfterEdit();
  }

  function redo() {
    const item = currentItem();
    if (!item?.redo.length) return;
    item.undo.push(cloneMarkers(item.markers));
    item.markers = item.redo.pop();
    state.selectedId = null;
    persist(item);
    refreshAfterEdit();
  }

  function deleteSelected() {
    const item = currentItem();
    if (!item || state.selectedId === null) return;
    const index = item.markers.findIndex((marker) => marker.id === state.selectedId);
    if (index < 0) return;
    pushUndo(item, cloneMarkers(item.markers));
    item.markers.splice(index, 1);
    state.selectedId = null;
    persist(item);
    refreshAfterEdit();
    showToast("已删除标记");
  }

  function clearMarkers() {
    const item = currentItem();
    if (!item?.markers.length || !confirm(`清空“${item.name}”上的全部 ${item.markers.length} 个标记？`)) return;
    pushUndo(item, cloneMarkers(item.markers));
    item.markers = [];
    state.selectedId = null;
    persist(item);
    refreshAfterEdit();
    showToast("已清空当前图片的标记");
  }

  function refreshAfterEdit() {
    updateCurrentRow();
    renderMarkers();
    updateControls();
    refreshCurrentComparisons();
  }

  function arrowSelection(item) {
    const arrows = item.markers.filter((marker) => marker.type === "arrow");
    const selected = state.tool === "select" && arrows.find((arrow) => arrow.id === state.selectedId);
    return { arrows, selected };
  }

  function alignArrows() {
    const item = currentItem();
    if (!item || state.loadedId !== item.id || state.interaction) return;
    const { arrows, selected } = arrowSelection(item);
    if (arrows.length < 2) return;
    const sample = selected || arrows.at(-1);
    const dx = sample.x1 - sample.x2;
    const dy = sample.y1 - sample.y2;
    if (Math.hypot(dx, dy) < 0.001) {
      showToast("样板箭头太短，请用“选择”工具指定另一支箭头", true);
      return;
    }

    // Keep each target fixed. The SVG and exported canvas clip the same tail at the image edge.
    let clipped = 0;
    let before = null;
    for (const arrow of arrows) {
      const x = arrow.x2 + dx;
      const y = arrow.y2 + dy;
      if (!insideImage({ x, y }, item)) clipped++;
      if (Math.abs(arrow.x1 - x) < 1e-6 && Math.abs(arrow.y1 - y) < 1e-6 && arrow.lineWidth === sample.lineWidth) continue;
      before ??= cloneMarkers(item.markers);
      arrow.x1 = x;
      arrow.y1 = y;
      arrow.lineWidth = sample.lineWidth;
    }
    if (before) {
      pushUndo(item, before);
      persist(item);
      refreshAfterEdit();
    }
    const message = before ? `已统一 ${arrows.length} 支箭头` : "箭头的大小和方向已一致";
    showToast(message + (clipped ? `，其中 ${clipped} 支箭尾超出图框` : ""));
  }

  function updateSelectedStyle(change) {
    const item = currentItem();
    if (state.tool !== "select" || state.selectedId === null || !item) return;
    const marker = item.markers.find((candidate) => candidate.id === state.selectedId);
    if (!marker) return;
    const before = cloneMarkers(item.markers);
    change(marker, item);
    pushUndo(item, before);
    rememberTemplate(item, marker);
    persist(item);
    refreshAfterEdit();
  }

  function updateControls() {
    const item = currentItem();
    const ready = Boolean(item?.width && state.loadedId === item.id);
    const position = state.queue.indexOf(state.current);
    const editing = Boolean(state.interaction && state.interaction.mode !== "pan");
    const last = position < 0 || position >= state.queue.length - 1;
    el.previousImage.disabled = editing || position <= 0;
    el.nextImage.disabled = editing || last;
    el.exportCounts.disabled = editing || !state.queue.length;
    el.reviewed.checked = Boolean(item?.reviewed);
    el.reviewed.disabled = !ready || editing || state.channels.busy;
    updateChannelControls(ready);
    const { arrows, selected } = ready ? arrowSelection(item) : { arrows: [] };
    el.arrowTally.hidden = !ready;
    if (el.arrowCount.textContent !== String(arrows.length)) el.arrowCount.textContent = arrows.length;
    el.alignArrows.disabled = arrows.length < 2 || Boolean(state.interaction);
    el.alignHint.textContent = arrows.length < 2 ? "至少画 2 支" : selected ? "按选中箭头" : "按最后一支";
    el.undo.disabled = editing || !ready || !item.undo.length;
    el.redo.disabled = editing || !ready || !item.redo.length;
    el.delete.disabled = editing || !(ready && state.tool === "select" && state.selectedId !== null);
    el.clear.disabled = editing || !ready || !item.markers.length;
    el.copy.disabled = el.export.disabled = !ready || editing || state.channels.busy || state.exporting;
    el.exportNext.disabled = el.export.disabled || last;
    if (ready) {
      const cicCount = item.markers.filter((marker) => marker.cic === true).length;
      el.currentMeta.textContent = `${item.width} × ${item.height} px · ${item.markers.length} 个标记`
        + (state.pathology || cicCount ? ` · CIC 手动圈选 ${cicCount}` : "");
    }
  }

  function drawMarker(context, marker) {
    const outline = Math.max(2, marker.lineWidth * 0.5);
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    if (marker.type === "circle") {
      context.beginPath();
      context.arc(marker.cx, marker.cy, marker.r, 0, Math.PI * 2);
      if (!marker.cic) {
        context.strokeStyle = "#0a0d0e";
        context.lineWidth = marker.lineWidth + outline * 2;
        context.stroke();
      }
      context.strokeStyle = marker.color;
      context.lineWidth = marker.lineWidth;
      context.stroke();
    } else {
      const geometry = arrowGeometry(marker);
      context.beginPath();
      context.moveTo(marker.x1, marker.y1);
      context.lineTo(geometry.baseX, geometry.baseY);
      context.strokeStyle = "#0a0d0e";
      context.lineWidth = marker.lineWidth + outline * 2;
      context.stroke();
      context.strokeStyle = marker.color;
      context.lineWidth = marker.lineWidth;
      context.stroke();

      context.beginPath();
      context.moveTo(marker.x2, marker.y2);
      context.lineTo(geometry.leftX, geometry.leftY);
      context.lineTo(geometry.rightX, geometry.rightY);
      context.closePath();
      context.fillStyle = marker.color;
      context.strokeStyle = "#0a0d0e";
      context.lineWidth = outline * 1.4;
      context.stroke();
      context.fill();
    }
    context.restore();
  }

  function annotatedCanvas() {
    const item = currentItem();
    if (!item?.width || state.loadedId !== item.id) throw new Error("请先选择一张图片");
    const output = document.createElement("canvas");
    output.width = item.width;
    output.height = item.height;
    const context = output.getContext("2d", { alpha: false });
    context.drawImage(el.canvas, 0, 0);
    item.markers.forEach((marker) => drawMarker(context, marker));
    return output;
  }

  function pngBlob() {
    return new Promise((resolve, reject) => {
      const output = annotatedCanvas();
      output.toBlob((value) => {
        output.width = output.height = 1;
        value ? resolve(value) : reject(new Error("PNG 生成失败"));
      }, "image/png");
    });
  }

  async function copyAnnotatedImage() {
    if (!navigator.clipboard?.write || !window.ClipboardItem) {
      showToast("当前浏览器不支持复制图片，请使用下载 PNG", true);
      return;
    }
    el.copy.disabled = true;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob() })]);
      showToast("标注图已复制，回到 PowerPoint 按 Ctrl/⌘+V 即可粘贴");
    } catch {
      showToast("浏览器未允许复制图片，请重试或使用下载 PNG", true);
    } finally {
      updateControls();
    }
  }

  async function exportPng(advance = false) {
    const item = currentItem();
    if (!item?.width || state.loadedId !== item.id || state.channels.busy || state.exporting || state.interaction) return;
    const token = state.loadToken;
    const next = state.queue[state.queue.indexOf(state.current) + 1];
    const mask = state.channels.shown;
    const suffix = mask ? "_" + channelNames.filter((_, i) => mask & (1 << i)).join("-") : "";
    const type = item.markers.some(marker => marker.cic) || state.pathology ? "CIC标注" : "融合标注";
    const name = `${baseName(item.name)}${suffix}_${type}.png`;
    state.exporting = true;
    updateControls();

    try {
      const blob = await pngBlob();
      downloadBlob(blob, name);
      showToast(`已下载 ${name}`);
      if (advance && token === state.loadToken && !state.interaction && next !== undefined
          && next === state.queue[state.queue.indexOf(state.current) + 1]) await openItem(next);
    } catch (error) {
      showToast(error?.message || "下载失败", true);
    } finally {
      state.exporting = false;
      updateControls();
    }
  }

  function handleKeyDown(event) {
    if (el.sourceDialog.open) return;
    if (state.interaction) {
      if (event.key === "Escape") cancelInteraction();
      if (["Delete", "Backspace", "Escape", " "].includes(event.key) ||
          ((event.ctrlKey || event.metaKey) && /^[zy]$/i.test(event.key))) event.preventDefault();
      return;
    }
    if (!event.altKey && !event.ctrlKey && !event.metaKey && ["[", "]"].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) stepImage(event.key === "[" ? -1 : 1);
      return;
    }
    const tag = event.target.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) && !event.target.closest("#queueTools")
        && !(event.target.closest(".grid-controls") && event.key.toLowerCase() === "g")) return;
    if (currentItem() && state.loadedId !== currentItem().id) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.shiftKey ? redo() : undo();
      return;
    }
    if (modifier && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
      return;
    }
    if (modifier) return;
    if (event.code === "Space" && event.target.closest("#queueTools")) return;
    if (event.code === "Space" && !event.repeat) {
      event.preventDefault();
      state.spacePan = true;
      el.viewport.classList.add("space-pan");
      return;
    }
    const key = event.key.toLowerCase();
    if ({ v: "select", a: "arrow", c: "circle", h: "pan" }[key]) setTool({ v: "select", a: "arrow", c: "circle", h: "pan" }[key]);
    else if (key === "delete" || key === "backspace") { event.preventDefault(); deleteSelected(); }
    else if (key === "escape") { state.selectedId = null; renderMarkers(); updateControls(); }
    else if (key === "g" && !event.repeat) el.gridToggle.click();
    else if (key === "0") fitToView();
    else if (key === "+" || key === "=") zoomAt(1.2);
    else if (key === "-") zoomAt(1 / 1.2);
    else if (key === "e" && currentItem()) exportPng(false);
  }

  function runSelfCheck() {
    if (!new URLSearchParams(location.search).has("selftest")) return;
    const geometry = arrowGeometry({ x1: 0, y1: 0, x2: 100, y2: 0, lineWidth: 5 });
    const ok = Math.abs(distanceToSegment({ x: 50, y: 10 }, { x: 0, y: 0 }, { x: 100, y: 0 }) - 10) < 0.001
      && geometry.baseX < 100 && geometry.leftY !== geometry.rightY;
    document.documentElement.dataset.selftest = ok ? "passed" : "failed";
    if (!ok) throw new Error("FusionMark geometry self-check failed");
  }

  el.overlayOnly.addEventListener("change", changeFilter);
  el.previousImage.addEventListener("click", () => stepImage(-1));
  el.nextImage.addEventListener("click", () => stepImage(1));
  el.exportCounts.addEventListener("click", exportCounts);
  el.reviewed.addEventListener("change", () => {
    const item = currentItem();
    item.reviewed = el.reviewed.checked;
    persist(item, true);
    updateCurrentRow();
  });
  $("#retrySave").addEventListener("click", () => {
    for (const item of [...state.unsaved]) persist(item, true);
    renderImageList();
    if (state.unsaved.size) showToast("仍无法保存，请先导出计数和标注图", true);
  });
  window.addEventListener("beforeunload", event => {
    if (state.unsaved.size) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  $("#folderButton").addEventListener("click", () => $("#folderInput").click());
  [el.fileInput, $("#folderInput")].forEach(input => input.addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  }));

  el.pasteButton.addEventListener("click", pasteFromClipboard);
  el.channelButtons.forEach((button, i) => button.addEventListener("click", () => {
    if (state.channels.sources[i] === "none") {
      editSources();
      el.sourceSelects[i].focus();
      return;
    }
    displayChannels(state.channels.mask ^ (1 << i));
  }));
  el.original.addEventListener("click", () => displayChannels(0));
  el.channelSources.addEventListener("click", editSources);
  $("#cancelSources").addEventListener("click", () => el.sourceDialog.close());
  $("#autoSources").addEventListener("click", () => {
    autoSources(currentItem()).forEach((source, i) => { el.sourceSelects[i].value = source; });
  });
  $("#sourceForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const item = currentItem();
    const sources = el.sourceSelects.map(select => select.value);
    const mask = sources.reduce((bits, source, i) => source === "none" ? bits & ~(1 << i) : bits, state.channels.mask);
    el.sourceDialog.close();
    if (await displayChannels(mask, sources)) {
      const automatic = autoSources(item);
      item.sources = sources.every((value, i) => value === automatic[i]) ? null : sources;
    }
  });
  el.annotationMode.addEventListener("change", () => {
    state.pathology = el.annotationMode.value === "cic";
    if (state.channels && state.pathology) {
      displayChannels(0);
      state.channels.original = null;
      state.channels.planes.clear();
    }
    state.color = state.pathology ? "#d00000" : "#ffffff";
    state.items.forEach((item) => { item.template.circleRadius = null; });
    $$(".swatch").forEach((button) => button.classList.toggle("active", button.dataset.color === state.color));
    setTool(state.pathology ? "circle" : "arrow");
    showToast(state.pathology ? "病理 CIC：请放大后手动圈选，拖动一次可记住圆圈大小" : "已切换到荧光标注");
  });
  window.addEventListener("paste", (event) => {
    if (el.sourceDialog.open) return;
    const blobs = [...(event.clipboardData?.items || [])]
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (!blobs.length) return;
    event.preventDefault();
    addClipboardImages(blobs);
  });

  [$(".sidebar"), el.splitViewport].forEach((target) => {
    target.addEventListener("dragover", (event) => { event.preventDefault(); el.dropZone.classList.add("dragging"); });
    target.addEventListener("dragleave", () => el.dropZone.classList.remove("dragging"));
    target.addEventListener("drop", (event) => {
      event.preventDefault();
      el.dropZone.classList.remove("dragging");
      addFiles(event.dataTransfer.files);
    });
  });

  $$(".tool-button").forEach((button) => button.addEventListener("click", () => setTool(button.dataset.tool)));
  $$(".swatch").forEach((button) => button.addEventListener("click", () => {
    state.color = button.dataset.color;
    $$(".swatch").forEach((swatch) => swatch.classList.toggle("active", swatch === button));
    updateSelectedStyle((marker) => { marker.color = state.color; });
  }));

  el.sizeInput.addEventListener("input", () => { el.sizeOutput.value = el.sizeInput.value; el.sizeOutput.textContent = el.sizeInput.value; });
  el.sizeInput.addEventListener("change", () => {
    state.size = Number(el.sizeInput.value);
    const item = currentItem();
    if (item) item.template = { arrowOffset: null, circleRadius: null };
    updateSelectedStyle((marker, selectedItem) => {
      if (marker.type === "circle") marker.r = defaultRadius(selectedItem);
      else {
        const length = defaultRadius(selectedItem) * 2.7;
        const currentLength = Math.max(0.001, Math.hypot(marker.x2 - marker.x1, marker.y2 - marker.y1));
        marker.x1 = clamp(marker.x2 - (marker.x2 - marker.x1) / currentLength * length, 0, selectedItem.width);
        marker.y1 = clamp(marker.y2 - (marker.y2 - marker.y1) / currentLength * length, 0, selectedItem.height);
      }
    });
  });

  el.strokeInput.addEventListener("input", () => { el.strokeOutput.value = el.strokeInput.value; el.strokeOutput.textContent = el.strokeInput.value; });
  el.strokeInput.addEventListener("change", () => {
    state.stroke = Number(el.strokeInput.value);
    updateSelectedStyle((marker, item) => { marker.lineWidth = currentLineWidth(item); });
  });

  el.gridToggle.addEventListener("click", () => setGridVisible(el.gridToggle.getAttribute("aria-pressed") !== "true"));
  el.gridSize.addEventListener("change", () => {
    setGridVisible(true);
    saveGridSettings();
  });
  try {
    const saved = JSON.parse(localStorage.getItem(GRID_SETTINGS_KEY));
    if ([6, 12, 24, 48].includes(saved?.columns)) el.gridSize.value = saved.columns;
    if (saved?.strength >= 5 && saved.strength <= 100) el.gridStrength.value = saved.strength;
    if (typeof saved?.numbers === "boolean") el.showGridNumbers.checked = saved.numbers;
  } catch { /* Keep the default when browser storage is unavailable. */ }
  applyGridStrength();
  el.gridStrength.addEventListener("input", () => {
    applyGridStrength();
    if (el.gridToggle.getAttribute("aria-pressed") !== "true") setGridVisible(true);
  });
  function saveGridSettings() {
    try {
      localStorage.setItem(GRID_SETTINGS_KEY, JSON.stringify({
        columns: Number(el.gridSize.value), strength: el.gridStrength.valueAsNumber, numbers: el.showGridNumbers.checked
      }));
    } catch { /* The controls still work for this session. */ }
  }
  el.gridStrength.addEventListener("change", saveGridSettings);
  el.showGridNumbers.addEventListener("change", () => {
    if (el.showGridNumbers.checked && el.gridToggle.getAttribute("aria-pressed") !== "true") setGridVisible(true);
    else updateGridNumbers();
    saveGridSettings();
  });
  el.viewport.addEventListener("pointerdown", pointerDown);
  el.viewport.addEventListener("pointermove", pointerMove);
  el.viewport.addEventListener("pointerup", pointerUp);
  el.viewport.addEventListener("pointercancel", cancelInteraction);
  el.viewport.addEventListener("lostpointercapture", cancelInteraction);
  el.viewport.addEventListener("wheel", (event) => {
    if (event.target.closest(".zoom-controls")) return;
    if (state.loadedId && !state.interaction) {
      event.preventDefault();
      zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY);
    }
  }, { passive: false });

  el.undo.addEventListener("click", undo);
  el.alignArrows.addEventListener("click", alignArrows);
  el.redo.addEventListener("click", redo);
  el.delete.addEventListener("click", deleteSelected);
  el.clear.addEventListener("click", clearMarkers);
  el.copy.addEventListener("click", copyAnnotatedImage);
  el.export.addEventListener("click", () => exportPng(false));
  el.exportNext.addEventListener("click", () => exportPng(true));
  el.zoomIn.addEventListener("click", () => zoomAt(1.2));
  el.zoomOut.addEventListener("click", () => zoomAt(1 / 1.2));
  el.fit.addEventListener("click", fitToView);
  $("#actualSizeButton").addEventListener("click", () => zoomAt(1 / state.scale));
  el.splitCountInput.addEventListener("change", () => setSplitCount(el.splitCountInput.value));
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("blur", () => {
    state.spacePan = false;
    el.viewport.classList.remove("space-pan");
    cancelInteraction();
  });
  window.addEventListener("keyup", (event) => {
    if (event.code === "Space") {
      state.spacePan = false;
      el.viewport.classList.remove("space-pan");
    }
  });
  window.addEventListener("resize", () => { if (state.loadedId) fitToView(); });

  runSelfCheck();
  setSplitCount(1);
  updateControls();
})();
