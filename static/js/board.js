(() => {
    "use strict";

    const app = document.querySelector("[data-board-app]");
    const dataElement = document.getElementById("board-data");
    if (!app || !dataElement) return;

    const data = JSON.parse(dataElement.textContent);
    const viewport = app.querySelector("[data-board-viewport]");
    const world = app.querySelector("[data-board-world]");
    const itemsLayer = app.querySelector("[data-board-items]");
    const shapeLayer = app.querySelector("[data-shape-layer]");
    const penTextLayer = app.querySelector("[data-pen-text-layer]");
    const drawingCanvas = app.querySelector("[data-drawing-layer]");
    const context = drawingCanvas.getContext("2d");
    const emptyState = app.querySelector("[data-board-empty]");
    const saveState = app.querySelector("[data-save-state]");
    const zoomLabel = app.querySelector("[data-zoom-reset]");
    const modeIndicator = app.querySelector("[data-mode-indicator]");
    const brushPanel = app.querySelector("[data-brush-panel]");
    const minimap = app.querySelector("[data-minimap]");
    const minimapCanvas = minimap?.querySelector("canvas");
    const minimapContext = minimapCanvas?.getContext("2d");
    const minimapViewport = minimap?.querySelector("span");
    const imageMenu = app.querySelector("[data-image-menu]");
    const imageMenuName = app.querySelector("[data-image-name]");
    const imageMenuMeta = app.querySelector("[data-image-meta]");
    const imageMenuDownload = app.querySelector("[data-image-download]");
    const imageRotation = app.querySelector("[data-image-rotation]");
    const imageRotationOutput = app.querySelector("[data-image-rotation-output]");
    const penTextEditor = app.querySelector("[data-pen-text-editor]");
    const penTextContent = app.querySelector("[data-pen-text-content]");

    const MIN_SCALE = 0.12;
    const MAX_SCALE = 4;
    const state = {
        items: data.items.map(normalizeItem),
        strokes: data.strokes.map(normalizeStroke),
        shapes: (data.shapes || []).map(normalizeShape),
        penTexts: (data.pen_texts || []).map(normalizePenText),
        mode: "select",
        drawTool: "freehand",
        selectedId: null,
        view: { x: 35, y: 35, scale: 1 },
        interaction: null,
        currentStroke: null,
        currentShape: null,
        pendingPenTextPoint: null,
        layoutTimer: null,
        spacePressed: false,
        drawFrame: null,
        canvasPixelRatio: 1,
        minimapMap: null,
    };

    function normalizeItem(item) {
        return {
            ...item,
            id: Number(item.id),
            x: Number(item.x ?? 120),
            y: Number(item.y ?? 120),
            width: Number(item.width ?? 240),
            height: Number(item.height ?? 180),
            z_index: Number(item.z_index ?? 1),
            rotation: Number(item.rotation ?? 0),
            aspect_ratio: Number(item.aspect_ratio || 0) || null,
        };
    }

    function normalizeStroke(stroke) {
        return {
            ...stroke,
            id: stroke.id ? Number(stroke.id) : null,
            width: Number(stroke.width ?? 6),
            opacity: Number(stroke.opacity ?? 1),
            gradient_enabled: Boolean(Number(stroke.gradient_enabled ?? 0)),
            gradient_angle: Number(stroke.gradient_angle ?? 0),
            gradient_intensity: Number(stroke.gradient_intensity ?? 1),
            start_opacity: Number(stroke.start_opacity ?? 1),
            end_opacity: Number(stroke.end_opacity ?? 1),
            points: Array.isArray(stroke.points) ? stroke.points : [],
        };
    }

    function normalizeShape(shape) {
        return {
            ...shape,
            id: shape.id ? Number(shape.id) : null,
            x1: Number(shape.x1 ?? 0),
            y1: Number(shape.y1 ?? 0),
            x2: Number(shape.x2 ?? 0),
            y2: Number(shape.y2 ?? 0),
            stroke_width: Number(shape.stroke_width ?? 4),
        };
    }

    function normalizePenText(entry) {
        return {
            ...entry,
            id: entry.id ? Number(entry.id) : null,
            x: Number(entry.x ?? 0),
            y: Number(entry.y ?? 0),
            font_size: Number(entry.font_size ?? 24),
            content: String(entry.content || ""),
        };
    }

    function clamp(value, minimum, maximum) {
        return Math.max(minimum, Math.min(maximum, value));
    }

    function normalizeAngle(value) {
        return ((value + 180) % 360 + 360) % 360 - 180;
    }

    function api(url, options = {}) {
        return fetch(url, {
            credentials: "same-origin",
            ...options,
            headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": data.csrf_token,
                ...(options.headers || {}),
            },
        }).then(async (response) => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || "Não foi possível salvar a alteração.");
            return payload;
        });
    }

    function itemById(id) {
        return state.items.find((item) => item.id === Number(id));
    }

    function applyView() {
        world.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
        zoomLabel.textContent = `${Math.round(state.view.scale * 100)}%`;
        renderShapes();
        renderPenTexts();
        positionPenTextEditor();
        updateImageMenu();
        requestRedraw();
    }

    function resizeDrawingCanvas() {
        const rect = viewport.getBoundingClientRect();
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(rect.width * ratio));
        const height = Math.max(1, Math.round(rect.height * ratio));
        state.canvasPixelRatio = ratio;
        if (drawingCanvas.width !== width || drawingCanvas.height !== height) {
            drawingCanvas.width = width;
            drawingCanvas.height = height;
            requestRedraw();
        }
    }

    function worldPoint(clientX, clientY) {
        const rect = viewport.getBoundingClientRect();
        return {
            x: (clientX - rect.left - state.view.x) / state.view.scale,
            y: (clientY - rect.top - state.view.y) / state.view.scale,
        };
    }

    function renderItems() {
        itemsLayer.replaceChildren();
        state.items.sort((a, b) => a.z_index - b.z_index).forEach((item) => {
            const element = document.createElement("article");
            element.className = `board-item ${item.item_type === "text" ? "board-note" : "board-file"}`;
            element.dataset.itemId = String(item.id);
            setItemStyle(element, item);

            if (item.item_type === "text") {
                element.style.background = item.color || "#fff1a8";
                const paragraph = document.createElement("p");
                paragraph.textContent = item.content || "";
                element.append(paragraph);
            } else {
                if (item.preview_url) {
                    element.classList.add("board-file-image");
                    const imageBox = document.createElement("div");
                    imageBox.className = "board-image";
                    const image = document.createElement("img");
                    image.alt = item.original_name || "Imagem de referência";
                    image.draggable = false;
                    image.addEventListener("load", () => {
                        if (!image.naturalWidth || !image.naturalHeight) return;
                        item.aspect_ratio = image.naturalWidth / image.naturalHeight;
                        item.natural_width = image.naturalWidth;
                        item.natural_height = image.naturalHeight;
                        const fittedHeight = clamp(item.width / item.aspect_ratio, 70, 2400);
                        if (Math.abs(item.height - fittedHeight) > 1) {
                            item.height = fittedHeight;
                            setItemStyle(element, item);
                            queueLayoutSave();
                            drawMinimap();
                        }
                        updateImageMenu();
                    });
                    image.src = item.preview_url;
                    imageBox.append(image);
                    element.append(imageBox);
                } else {
                    const placeholder = document.createElement("div");
                    placeholder.className = `board-file-placeholder type-${item.category || "outro"}`;
                    const extension = document.createElement("span");
                    extension.textContent = (item.extension || "ARQ").slice(0, 4).toUpperCase();
                    placeholder.append(extension);
                    element.append(placeholder);
                    const caption = document.createElement("div");
                    caption.className = "board-file-caption";
                    const name = document.createElement("strong");
                    name.textContent = item.original_name || "Arquivo";
                    name.title = item.original_name || "Arquivo";
                    const download = document.createElement("a");
                    download.href = item.download_url;
                    download.textContent = "↓";
                    download.title = "Baixar arquivo";
                    download.addEventListener("pointerdown", (event) => event.stopPropagation());
                    caption.append(name, download);
                    element.append(caption);
                }
            }

            const resize = document.createElement("span");
            resize.className = "resize-handle";
            resize.dataset.resizeHandle = "true";
            element.append(resize);
            element.addEventListener("pointerdown", startItemInteraction);
            itemsLayer.append(element);
        });
        updateSelection();
        updateEmptyState();
        drawMinimap();
    }

    function setItemStyle(element, item) {
        element.style.left = `${item.x}px`;
        element.style.top = `${item.y}px`;
        element.style.width = `${item.width}px`;
        element.style.height = `${item.height}px`;
        element.style.zIndex = String(item.z_index);
        element.style.transform = `rotate(${item.rotation || 0}deg)`;
        if (item.id === state.selectedId && element.isConnected) updateImageMenu();
    }

    function formatBoardBytes(value) {
        let size = Number(value || 0);
        const units = ["B", "KB", "MB", "GB"];
        let unit = 0;
        while (size >= 1024 && unit < units.length - 1) {
            size /= 1024;
            unit += 1;
        }
        return unit === 0 ? `${Math.round(size)} ${units[unit]}` : `${size.toFixed(1)} ${units[unit]}`;
    }

    function updateImageMenu() {
        const item = itemById(state.selectedId);
        const element = item ? itemsLayer.querySelector(`[data-item-id="${item.id}"]`) : null;
        if (!item?.preview_url || !element || state.mode !== "select") {
            imageMenu.hidden = true;
            return;
        }

        imageMenuName.textContent = item.original_name || "Imagem";
        imageMenuName.title = item.original_name || "Imagem";
        const dimensions = item.natural_width && item.natural_height
            ? `${item.natural_width} × ${item.natural_height} px`
            : `${Math.round(item.width)} × ${Math.round(item.height)}`;
        imageMenuMeta.textContent = `${(item.extension || "imagem").toUpperCase()} · ${formatBoardBytes(item.size_bytes)} · ${dimensions}`;
        imageMenuDownload.href = item.download_url || item.preview_url;
        imageMenuDownload.setAttribute("download", item.original_name || "imagem");
        imageRotation.value = String(Math.round(normalizeAngle(item.rotation || 0)));
        imageRotationOutput.textContent = `${Math.round(item.rotation || 0)}°`;
        imageMenu.hidden = false;

        const viewportRect = viewport.getBoundingClientRect();
        const itemRect = element.getBoundingClientRect();
        const menuWidth = imageMenu.offsetWidth;
        const menuHeight = imageMenu.offsetHeight;
        const left = clamp(
            itemRect.left - viewportRect.left + itemRect.width / 2,
            menuWidth / 2 + 8,
            viewportRect.width - menuWidth / 2 - 8,
        );
        const opensBelow = itemRect.top - viewportRect.top < menuHeight + 18;
        imageMenu.classList.toggle("below", opensBelow);
        imageMenu.style.left = `${left}px`;
        imageMenu.style.top = opensBelow
            ? `${itemRect.bottom - viewportRect.top + 12}px`
            : `${itemRect.top - viewportRect.top - 12}px`;
    }

    function updateSelection() {
        itemsLayer.querySelectorAll("[data-item-id]").forEach((element) => {
            element.classList.toggle("selected", Number(element.dataset.itemId) === state.selectedId);
        });
        const selected = itemById(state.selectedId);
        const canRotate = selected?.item_type === "file";
        app.querySelectorAll("[data-rotate-left], [data-rotate-right]").forEach((button) => {
            button.disabled = !canRotate;
        });
        updateImageMenu();
    }

    function selectItem(id, bringForward = true) {
        state.selectedId = id === null ? null : Number(id);
        if (state.selectedId !== null && bringForward) {
            const item = itemById(state.selectedId);
            if (item) {
                item.z_index = Math.max(0, ...state.items.map((entry) => entry.z_index)) + 1;
                const element = itemsLayer.querySelector(`[data-item-id="${item.id}"]`);
                if (element) element.style.zIndex = String(item.z_index);
                queueLayoutSave();
            }
        }
        updateSelection();
    }

    function startItemInteraction(event) {
        if (state.mode !== "select" || state.spacePressed || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const element = event.currentTarget;
        const item = itemById(element.dataset.itemId);
        if (!item) return;
        selectItem(item.id);
        element.setPointerCapture(event.pointerId);
        const isRotation = Boolean(event.target.dataset.rotationHandle) && item.item_type === "file";
        const pointer = worldPoint(event.clientX, event.clientY);
        const centerX = item.x + item.width / 2;
        const centerY = item.y + item.height / 2;
        state.interaction = {
            type: isRotation ? "rotate" : event.target.dataset.resizeHandle ? "resize" : "move",
            pointerId: event.pointerId,
            element,
            item,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startX: item.x,
            startY: item.y,
            startWidth: item.width,
            startHeight: item.height,
            startRotation: item.rotation || 0,
            startPointerAngle: Math.atan2(pointer.y - centerY, pointer.x - centerX) * 180 / Math.PI,
            centerX,
            centerY,
        };
    }

    function startPan(event) {
        const wantsPan = state.mode === "hand" || state.spacePressed || event.button === 1;
        if (!wantsPan) {
            if (state.mode === "select" && event.target === viewport) selectItem(null, false);
            return;
        }
        event.preventDefault();
        state.interaction = {
            type: "pan",
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startViewX: state.view.x,
            startViewY: state.view.y,
        };
        viewport.classList.add("panning");
        viewport.setPointerCapture?.(event.pointerId);
    }

    function moveInteraction(event) {
        const interaction = state.interaction;
        if (!interaction || interaction.pointerId !== event.pointerId) return;
        if (interaction.type === "pan") {
            state.view.x = interaction.startViewX + event.clientX - interaction.startClientX;
            state.view.y = interaction.startViewY + event.clientY - interaction.startClientY;
            applyView();
            return;
        }
        if (interaction.type === "move") {
            interaction.item.x = interaction.startX + (event.clientX - interaction.startClientX) / state.view.scale;
            interaction.item.y = interaction.startY + (event.clientY - interaction.startClientY) / state.view.scale;
        } else if (interaction.type === "resize") {
            interaction.item.width = clamp(interaction.startWidth + (event.clientX - interaction.startClientX) / state.view.scale, 90, 2400);
            interaction.item.height = interaction.item.aspect_ratio
                ? clamp(interaction.item.width / interaction.item.aspect_ratio, 70, 2400)
                : clamp(interaction.startHeight + (event.clientY - interaction.startClientY) / state.view.scale, 70, 2400);
        } else if (interaction.type === "rotate") {
            const pointer = worldPoint(event.clientX, event.clientY);
            const currentPointerAngle = Math.atan2(pointer.y - interaction.centerY, pointer.x - interaction.centerX) * 180 / Math.PI;
            let rotation = normalizeAngle(interaction.startRotation + currentPointerAngle - interaction.startPointerAngle);
            if (event.shiftKey) rotation = Math.round(rotation / 15) * 15;
            interaction.item.rotation = rotation;
            interaction.element.classList.add("rotating");
        }
        setItemStyle(interaction.element, interaction.item);
        markSaving();
        drawMinimap();
    }

    function endInteraction(event) {
        if (!state.interaction || state.interaction.pointerId !== event.pointerId) return;
        const changedLayout = ["move", "resize", "rotate"].includes(state.interaction.type);
        state.interaction.element?.classList?.remove("rotating");
        state.interaction = null;
        viewport.classList.remove("panning");
        if (changedLayout) queueLayoutSave();
    }

    function setMode(mode) {
        if (!['select', 'hand', 'pen'].includes(mode)) return;
        state.mode = mode;
        app.querySelectorAll("[data-tool]").forEach((button) => button.classList.toggle("active", button.dataset.tool === mode));
        viewport.classList.toggle("tool-hand", mode === "hand");
        viewport.classList.toggle("tool-pen", mode === "pen");
        brushPanel.hidden = mode !== "pen";
        modeIndicator.classList.toggle("pen", mode === "pen");
        const descriptions = {
            select: ["↖", "Seleção"],
            hand: ["✋", "Mover painel"],
            pen: ["✎", "Caneta — fundo congelado"],
        };
        modeIndicator.replaceChildren();
        const icon = document.createElement("span");
        icon.textContent = descriptions[mode][0];
        modeIndicator.append(icon, document.createTextNode(` ${descriptions[mode][1]}`));
        if (mode === "pen") {
            selectItem(null, false);
        } else {
            closePenTextEditor();
            state.currentStroke = null;
            state.currentShape = null;
            renderShapes();
            requestRedraw();
        }
        updateImageMenu();
        viewport.focus({ preventScroll: true });
    }

    function markSaving() {
        saveState.className = "save-state saving";
        saveState.innerHTML = "<i></i> Salvando...";
    }

    function markSaved() {
        saveState.className = "save-state";
        saveState.innerHTML = "<i></i> Salvo";
    }

    function markSaveError() {
        saveState.className = "save-state error";
        saveState.innerHTML = "<i></i> Erro ao salvar";
    }

    function queueLayoutSave() {
        window.clearTimeout(state.layoutTimer);
        markSaving();
        state.layoutTimer = window.setTimeout(saveLayout, 450);
    }

    async function saveLayout() {
        try {
            await api(data.urls.layout, {
                method: "POST",
                body: JSON.stringify({
                    items: state.items.map(({ id, x, y, width, height, z_index, rotation }) => ({ id, x, y, width, height, z_index, rotation })),
                }),
            });
            markSaved();
        } catch (error) {
            console.error(error);
            markSaveError();
        }
    }

    function zoomAt(clientX, clientY, newScale) {
        const rect = viewport.getBoundingClientRect();
        newScale = clamp(newScale, MIN_SCALE, MAX_SCALE);
        const worldX = (clientX - rect.left - state.view.x) / state.view.scale;
        const worldY = (clientY - rect.top - state.view.y) / state.view.scale;
        state.view.x = clientX - rect.left - worldX * newScale;
        state.view.y = clientY - rect.top - worldY * newScale;
        state.view.scale = newScale;
        applyView();
    }

    function centerZoom(newScale) {
        const rect = viewport.getBoundingClientRect();
        zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, newScale);
    }

    function shapeBounds(shape) {
        return {
            minimumX: Math.min(shape.x1, shape.x2),
            minimumY: Math.min(shape.y1, shape.y2),
            maximumX: Math.max(shape.x1, shape.x2),
            maximumY: Math.max(shape.y1, shape.y2),
        };
    }

    function penTextBounds(entry) {
        const lines = wrapPenText(entry.content);
        const longestLine = Math.max(1, ...lines.map((line) => line.length));
        const width = Math.max(entry.font_size, longestLine * entry.font_size * 0.6);
        const height = Math.max(entry.font_size, lines.length * entry.font_size * 1.25);
        return {
            minimumX: entry.x,
            minimumY: entry.y,
            maximumX: entry.x + width,
            maximumY: entry.y + height,
        };
    }

    function contentBounds() {
        let minimumX = Infinity, minimumY = Infinity, maximumX = -Infinity, maximumY = -Infinity;
        state.items.forEach((item) => {
            minimumX = Math.min(minimumX, item.x);
            minimumY = Math.min(minimumY, item.y);
            maximumX = Math.max(maximumX, item.x + item.width);
            maximumY = Math.max(maximumY, item.y + item.height);
        });
        state.strokes.forEach((stroke) => stroke.points.forEach(([x, y]) => {
            minimumX = Math.min(minimumX, x);
            minimumY = Math.min(minimumY, y);
            maximumX = Math.max(maximumX, x);
            maximumY = Math.max(maximumY, y);
        }));
        state.shapes.forEach((shape) => {
            const bounds = shapeBounds(shape);
            minimumX = Math.min(minimumX, bounds.minimumX);
            minimumY = Math.min(minimumY, bounds.minimumY);
            maximumX = Math.max(maximumX, bounds.maximumX);
            maximumY = Math.max(maximumY, bounds.maximumY);
        });
        state.penTexts.forEach((entry) => {
            const bounds = penTextBounds(entry);
            minimumX = Math.min(minimumX, bounds.minimumX);
            minimumY = Math.min(minimumY, bounds.minimumY);
            maximumX = Math.max(maximumX, bounds.maximumX);
            maximumY = Math.max(maximumY, bounds.maximumY);
        });
        if (!Number.isFinite(minimumX)) return null;
        return { minimumX, minimumY, maximumX, maximumY, width: Math.max(1, maximumX - minimumX), height: Math.max(1, maximumY - minimumY) };
    }

    function fitContent() {
        const bounds = contentBounds();
        const rect = viewport.getBoundingClientRect();
        if (!bounds) {
            state.view = { x: 40, y: 40, scale: 1 };
        } else {
            const margin = 90;
            const scale = clamp(Math.min((rect.width - margin * 2) / bounds.width, (rect.height - margin * 2) / bounds.height, 1.25), MIN_SCALE, MAX_SCALE);
            state.view.scale = scale;
            state.view.x = (rect.width - bounds.width * scale) / 2 - bounds.minimumX * scale;
            state.view.y = (rect.height - bounds.height * scale) / 2 - bounds.minimumY * scale;
        }
        applyView();
    }

    function autoArrange() {
        if (!state.items.length) return;
        const columns = Math.max(1, Math.ceil(Math.sqrt(state.items.length * 1.45)));
        const gap = 45;
        const cellWidth = Math.max(280, ...state.items.map((item) => Math.min(item.width, 420))) + gap;
        const cellHeight = Math.max(220, ...state.items.map((item) => Math.min(item.height, 320))) + gap;
        state.items.forEach((item, index) => {
            item.x = 150 + (index % columns) * cellWidth;
            item.y = 150 + Math.floor(index / columns) * cellHeight;
            item.z_index = index + 1;
            const element = itemsLayer.querySelector(`[data-item-id="${item.id}"]`);
            if (element) setItemStyle(element, item);
        });
        queueLayoutSave();
        window.setTimeout(fitContent, 30);
    }

    function rotateSelected(delta) {
        const item = itemById(state.selectedId);
        if (!item || item.item_type !== "file") return;
        item.rotation = normalizeAngle((item.rotation || 0) + delta);
        const element = itemsLayer.querySelector(`[data-item-id="${item.id}"]`);
        if (element) {
            setItemStyle(element, item);
            element.classList.add("rotation-pulse");
            window.setTimeout(() => element.classList.remove("rotation-pulse"), 220);
        }
        queueLayoutSave();
        drawMinimap();
    }

    function updateEmptyState() {
        emptyState.hidden = state.items.length > 0 || state.strokes.length > 0 || state.shapes.length > 0 || state.penTexts.length > 0;
    }

    function drawMinimap() {
        if (!minimapContext || !minimapCanvas || !minimapViewport) return;
        const width = minimapCanvas.width;
        const height = minimapCanvas.height;
        minimapContext.clearRect(0, 0, width, height);
        minimapContext.fillStyle = "#1b2327";
        minimapContext.fillRect(0, 0, width, height);

        const viewportRect = viewport.getBoundingClientRect();
        const visible = {
            left: -state.view.x / state.view.scale,
            top: -state.view.y / state.view.scale,
            width: viewportRect.width / state.view.scale,
            height: viewportRect.height / state.view.scale,
        };
        visible.right = visible.left + visible.width;
        visible.bottom = visible.top + visible.height;

        let minimumX = visible.left;
        let minimumY = visible.top;
        let maximumX = visible.right;
        let maximumY = visible.bottom;
        state.items.forEach((item) => {
            minimumX = Math.min(minimumX, item.x);
            minimumY = Math.min(minimumY, item.y);
            maximumX = Math.max(maximumX, item.x + item.width);
            maximumY = Math.max(maximumY, item.y + item.height);
        });
        state.strokes.forEach((stroke) => stroke.points.forEach(([x, y]) => {
            minimumX = Math.min(minimumX, x);
            minimumY = Math.min(minimumY, y);
            maximumX = Math.max(maximumX, x);
            maximumY = Math.max(maximumY, y);
        }));
        [...state.shapes, ...(state.currentShape ? [state.currentShape] : [])].forEach((shape) => {
            const bounds = shapeBounds(shape);
            minimumX = Math.min(minimumX, bounds.minimumX);
            minimumY = Math.min(minimumY, bounds.minimumY);
            maximumX = Math.max(maximumX, bounds.maximumX);
            maximumY = Math.max(maximumY, bounds.maximumY);
        });
        state.penTexts.forEach((entry) => {
            const bounds = penTextBounds(entry);
            minimumX = Math.min(minimumX, bounds.minimumX);
            minimumY = Math.min(minimumY, bounds.minimumY);
            maximumX = Math.max(maximumX, bounds.maximumX);
            maximumY = Math.max(maximumY, bounds.maximumY);
        });

        const contentWidth = Math.max(1, maximumX - minimumX);
        const contentHeight = Math.max(1, maximumY - minimumY);
        const padding = Math.max(120, Math.max(contentWidth, contentHeight) * 0.04);
        minimumX -= padding;
        minimumY -= padding;
        maximumX += padding;
        maximumY += padding;
        const overviewWidth = maximumX - minimumX;
        const overviewHeight = maximumY - minimumY;
        const mapScale = Math.min((width - 8) / overviewWidth, (height - 8) / overviewHeight);
        const offsetX = (width - overviewWidth * mapScale) / 2;
        const offsetY = (height - overviewHeight * mapScale) / 2;
        state.minimapMap = { minimumX, minimumY, mapScale, offsetX, offsetY };

        const mapX = (value) => offsetX + (value - minimumX) * mapScale;
        const mapY = (value) => offsetY + (value - minimumY) * mapScale;
        state.strokes.forEach((stroke) => {
            if (stroke.points.length < 2) return;
            minimapContext.save();
            minimapContext.globalAlpha = 0.7;
            minimapContext.strokeStyle = stroke.color || "#d96d65";
            minimapContext.lineWidth = 1;
            minimapContext.beginPath();
            minimapContext.moveTo(mapX(stroke.points[0][0]), mapY(stroke.points[0][1]));
            for (let index = 1; index < stroke.points.length; index += 1) {
                minimapContext.lineTo(mapX(stroke.points[index][0]), mapY(stroke.points[index][1]));
            }
            minimapContext.stroke();
            minimapContext.restore();
        });
        state.items.forEach((item) => {
            minimapContext.fillStyle = item.item_type === "text" ? "#d8c970" : item.preview_url ? "#5793a2" : "#6d7a80";
            minimapContext.fillRect(mapX(item.x), mapY(item.y), Math.max(2, item.width * mapScale), Math.max(2, item.height * mapScale));
        });
        [...state.shapes, ...(state.currentShape ? [state.currentShape] : [])].forEach((shape) => {
            minimapContext.save();
            minimapContext.strokeStyle = shape.color || "#e4493f";
            minimapContext.fillStyle = shape.color || "#e4493f";
            minimapContext.lineWidth = 1.2;
            const startX = mapX(shape.x1), startY = mapY(shape.y1);
            const endX = mapX(shape.x2), endY = mapY(shape.y2);
            if (shape.shape_type === "circle") {
                const bounds = shapeBounds(shape);
                minimapContext.beginPath();
                minimapContext.ellipse(
                    mapX((bounds.minimumX + bounds.maximumX) / 2),
                    mapY((bounds.minimumY + bounds.maximumY) / 2),
                    Math.max(1, (bounds.maximumX - bounds.minimumX) * mapScale / 2),
                    Math.max(1, (bounds.maximumY - bounds.minimumY) * mapScale / 2),
                    0, 0, Math.PI * 2,
                );
                minimapContext.stroke();
            } else if (shape.shape_type === "square") {
                minimapContext.strokeRect(startX, startY, endX - startX, endY - startY);
            } else {
                minimapContext.beginPath();
                minimapContext.moveTo(startX, startY);
                minimapContext.lineTo(endX, endY);
                minimapContext.stroke();
                minimapContext.beginPath();
                minimapContext.arc(endX, endY, 2, 0, Math.PI * 2);
                minimapContext.fill();
            }
            minimapContext.restore();
        });
        state.penTexts.forEach((entry) => {
            minimapContext.save();
            minimapContext.fillStyle = entry.color || "#e4493f";
            minimapContext.font = "bold 6px sans-serif";
            minimapContext.fillText("T", mapX(entry.x), mapY(entry.y) + 5);
            minimapContext.restore();
        });
        minimapViewport.style.left = `${clamp(mapX(visible.left), 0, width)}px`;
        minimapViewport.style.top = `${clamp(mapY(visible.top), 0, height)}px`;
        minimapViewport.style.width = `${clamp(visible.width * mapScale, 3, width)}px`;
        minimapViewport.style.height = `${clamp(visible.height * mapScale, 3, height)}px`;
    }

    async function addNote(content, color) {
        const rect = viewport.getBoundingClientRect();
        const center = worldPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        try {
            const created = await api(data.urls.add_text, {
                method: "POST",
                body: JSON.stringify({ content, color, x: center.x - 120, y: center.y - 90 }),
            });
            state.items.push(normalizeItem(created));
            renderItems();
            selectItem(created.id, false);
            markSaved();
        } catch (error) {
            window.alert(error.message);
        }
    }

    async function deleteSelected() {
        const item = itemById(state.selectedId);
        if (!item) return;
        if (item.item_type !== "text") {
            window.alert("Arquivos devem ser removidos pela tela da tarefa.");
            return;
        }
        if (!window.confirm("Apagar esta nota do storyboard?")) return;
        const url = data.urls.delete_item.replace(/\/0\/delete$/, `/${item.id}/delete`);
        try {
            await api(url, { method: "POST", body: "{}" });
            state.items = state.items.filter((entry) => entry.id !== item.id);
            state.selectedId = null;
            renderItems();
        } catch (error) {
            window.alert(error.message);
        }
    }

    const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

    function svgElement(name, attributes) {
        const element = document.createElementNS(SVG_NAMESPACE, name);
        Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
        return element;
    }

    function screenPoint(x, y) {
        return {
            x: x * state.view.scale + state.view.x,
            y: y * state.view.scale + state.view.y,
        };
    }

    function renderShape(shape, isPreview = false) {
        const color = shape.color || "#e4493f";
        const strokeWidth = clamp(Number(shape.stroke_width || 4), 1, 16);
        const start = screenPoint(shape.x1, shape.y1);
        const end = screenPoint(shape.x2, shape.y2);
        const common = {
            stroke: color,
            "stroke-width": strokeWidth,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            fill: "none",
            opacity: isPreview ? 0.82 : 1,
        };

        if (shape.shape_type === "circle") {
            const left = Math.min(start.x, end.x);
            const top = Math.min(start.y, end.y);
            return svgElement("ellipse", {
                ...common,
                cx: left + Math.abs(end.x - start.x) / 2,
                cy: top + Math.abs(end.y - start.y) / 2,
                rx: Math.abs(end.x - start.x) / 2,
                ry: Math.abs(end.y - start.y) / 2,
            });
        }
        if (shape.shape_type === "square") {
            return svgElement("rect", {
                ...common,
                x: Math.min(start.x, end.x),
                y: Math.min(start.y, end.y),
                width: Math.abs(end.x - start.x),
                height: Math.abs(end.y - start.y),
            });
        }

        const group = svgElement("g", { opacity: isPreview ? 0.82 : 1 });
        const deltaX = end.x - start.x;
        const deltaY = end.y - start.y;
        const length = Math.max(0.001, Math.hypot(deltaX, deltaY));
        const unitX = deltaX / length;
        const unitY = deltaY / length;
        const headLength = clamp(length * 0.24, 9, 17);
        const headWidth = headLength * 0.52;
        const baseX = end.x - unitX * headLength;
        const baseY = end.y - unitY * headLength;
        group.append(
            svgElement("line", { ...common, opacity: 1, x1: start.x, y1: start.y, x2: end.x, y2: end.y }),
            svgElement("polygon", {
                points: `${end.x},${end.y} ${baseX - unitY * headWidth},${baseY + unitX * headWidth} ${baseX + unitY * headWidth},${baseY - unitX * headWidth}`,
                fill: color,
            }),
        );
        return group;
    }

    function renderShapes() {
        const rect = viewport.getBoundingClientRect();
        shapeLayer.setAttribute("viewBox", `0 0 ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`);
        shapeLayer.replaceChildren();
        state.shapes.forEach((shape) => shapeLayer.append(renderShape(shape)));
        if (state.currentShape) shapeLayer.append(renderShape(state.currentShape, true));
    }

    function constrainedShapePoint(shape, point) {
        if (!["circle", "square"].includes(shape.shape_type)) return point;
        const deltaX = point.x - shape.x1;
        const deltaY = point.y - shape.y1;
        const side = Math.max(Math.abs(deltaX), Math.abs(deltaY));
        return {
            x: shape.x1 + side * (deltaX < 0 ? -1 : 1),
            y: shape.y1 + side * (deltaY < 0 ? -1 : 1),
        };
    }

    function wrapPenText(content, maximumCharacters = 34) {
        const lines = [];
        String(content || "").split(/\r?\n/).forEach((paragraph) => {
            const words = paragraph.trim().split(/\s+/).filter(Boolean);
            if (!words.length) {
                lines.push("");
                return;
            }
            let current = "";
            words.forEach((word) => {
                while (word.length > maximumCharacters) {
                    if (current) {
                        lines.push(current);
                        current = "";
                    }
                    lines.push(word.slice(0, maximumCharacters));
                    word = word.slice(maximumCharacters);
                }
                const candidate = current ? `${current} ${word}` : word;
                if (candidate.length > maximumCharacters && current) {
                    lines.push(current);
                    current = word;
                } else {
                    current = candidate;
                }
            });
            if (current) lines.push(current);
        });
        return lines.slice(0, 24);
    }

    function renderPenTexts() {
        const rect = viewport.getBoundingClientRect();
        penTextLayer.setAttribute("viewBox", `0 0 ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`);
        penTextLayer.replaceChildren();
        state.penTexts.forEach((entry) => {
            const point = screenPoint(entry.x, entry.y);
            const fontSize = clamp(entry.font_size * state.view.scale, 12, 96);
            const text = svgElement("text", {
                x: point.x,
                y: point.y + fontSize,
                fill: entry.color || "#e4493f",
                stroke: "#172127",
                "stroke-opacity": 0.55,
                "stroke-width": Math.max(2, fontSize * 0.08),
                "paint-order": "stroke",
                "stroke-linejoin": "round",
                "font-size": fontSize,
                "font-family": "Inter, Arial, sans-serif",
                "font-weight": 750,
            });
            wrapPenText(entry.content).forEach((line, index) => {
                const span = svgElement("tspan", { x: point.x, dy: index === 0 ? 0 : "1.24em" });
                span.textContent = line || " ";
                text.append(span);
            });
            penTextLayer.append(text);
        });
    }

    function positionPenTextEditor() {
        if (penTextEditor.hidden || !state.pendingPenTextPoint) return;
        const viewportRect = viewport.getBoundingClientRect();
        const point = screenPoint(state.pendingPenTextPoint.x, state.pendingPenTextPoint.y);
        const editorWidth = penTextEditor.offsetWidth;
        const editorHeight = penTextEditor.offsetHeight;
        const maximumLeft = Math.max(8, viewportRect.width - editorWidth - 8);
        const maximumTop = Math.max(8, viewportRect.height - editorHeight - 8);
        const preferredTop = point.y + 12 + editorHeight <= viewportRect.height - 8
            ? point.y + 12
            : point.y - editorHeight - 12;
        penTextEditor.style.left = `${clamp(point.x + 12, 8, maximumLeft)}px`;
        penTextEditor.style.top = `${clamp(preferredTop, 8, maximumTop)}px`;
    }

    function closePenTextEditor() {
        penTextEditor.hidden = true;
        state.pendingPenTextPoint = null;
        penTextContent.value = "";
        viewport.focus({ preventScroll: true });
    }

    function openPenTextEditor(point) {
        state.pendingPenTextPoint = {
            x: point.x,
            y: point.y,
            font_size: clamp(24 / state.view.scale, 4, 400),
        };
        penTextContent.value = "";
        penTextEditor.hidden = false;
        positionPenTextEditor();
        window.setTimeout(() => penTextContent.focus(), 20);
    }

    async function addPenText() {
        const content = penTextContent.value.trim();
        const point = state.pendingPenTextPoint;
        if (!content || !point) return;
        const created = normalizePenText({
            ...point,
            content,
            color: brush.color.value,
        });
        closePenTextEditor();
        state.penTexts.push(created);
        renderPenTexts();
        updateEmptyState();
        requestRedraw();
        markSaving();
        try {
            const result = await api(data.urls.add_pen_text, { method: "POST", body: JSON.stringify(created) });
            Object.assign(created, normalizePenText(result));
            markSaved();
        } catch (error) {
            state.penTexts = state.penTexts.filter((entry) => entry !== created);
            renderPenTexts();
            updateEmptyState();
            requestRedraw();
            markSaveError();
            window.alert(error.message);
        }
    }

    function hexToRgb(hex) {
        const value = hex.replace("#", "");
        return {
            r: parseInt(value.slice(0, 2), 16),
            g: parseInt(value.slice(2, 4), 16),
            b: parseInt(value.slice(4, 6), 16),
        };
    }

    function rgba(hex, alpha) {
        const { r, g, b } = hexToRgb(hex);
        return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
    }

    function mixedColor(start, end, intensity) {
        const a = hexToRgb(start);
        const b = hexToRgb(end);
        return {
            r: Math.round(a.r + (b.r - a.r) * intensity),
            g: Math.round(a.g + (b.g - a.g) * intensity),
            b: Math.round(a.b + (b.b - a.b) * intensity),
        };
    }

    function strokeStyle(stroke) {
        if (!stroke.gradient_enabled || stroke.points.length < 2) return rgba(stroke.color, stroke.start_opacity ?? 1);
        const xs = stroke.points.map((point) => point[0]);
        const ys = stroke.points.map((point) => point[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        const length = Math.max(maxX - minX, maxY - minY, 20) * 1.5;
        const radians = (stroke.gradient_angle || 0) * Math.PI / 180;
        const directionX = Math.cos(radians) * length / 2;
        const directionY = Math.sin(radians) * length / 2;
        const gradient = context.createLinearGradient(centerX - directionX, centerY - directionY, centerX + directionX, centerY + directionY);
        const end = mixedColor(stroke.color, stroke.end_color || "#3b82f6", stroke.gradient_intensity ?? 1);
        gradient.addColorStop(0, rgba(stroke.color, stroke.start_opacity ?? 1));
        gradient.addColorStop(1, `rgba(${end.r}, ${end.g}, ${end.b}, ${clamp(stroke.end_opacity ?? 1, 0, 1)})`);
        return gradient;
    }

    function drawStroke(stroke) {
        if (!stroke.points || stroke.points.length < 2) return;
        context.save();
        context.globalAlpha = clamp(stroke.opacity ?? 1, 0, 1);
        context.lineWidth = stroke.width || 6;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.strokeStyle = strokeStyle(stroke);
        context.beginPath();
        context.moveTo(stroke.points[0][0], stroke.points[0][1]);
        for (let index = 1; index < stroke.points.length; index += 1) {
            const previous = stroke.points[index - 1];
            const current = stroke.points[index];
            const midpointX = (previous[0] + current[0]) / 2;
            const midpointY = (previous[1] + current[1]) / 2;
            context.quadraticCurveTo(previous[0], previous[1], midpointX, midpointY);
        }
        const last = stroke.points[stroke.points.length - 1];
        context.lineTo(last[0], last[1]);
        context.stroke();
        context.restore();
    }

    function redrawStrokes() {
        state.drawFrame = null;
        const ratio = state.canvasPixelRatio;
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
        context.setTransform(
            ratio * state.view.scale,
            0,
            0,
            ratio * state.view.scale,
            ratio * state.view.x,
            ratio * state.view.y,
        );
        state.strokes.forEach(drawStroke);
        if (state.currentStroke) drawStroke(state.currentStroke);
        context.setTransform(1, 0, 0, 1, 0, 0);
        drawMinimap();
    }

    function requestRedraw() {
        if (state.drawFrame) return;
        state.drawFrame = window.requestAnimationFrame(redrawStrokes);
    }

    const brush = {
        color: app.querySelector("[data-brush-color]"),
        endColor: app.querySelector("[data-brush-end-color]"),
        width: app.querySelector("[data-brush-width]"),
        opacity: app.querySelector("[data-brush-opacity]"),
        startOpacity: app.querySelector("[data-start-opacity]"),
        endOpacity: app.querySelector("[data-end-opacity]"),
        angle: app.querySelector("[data-gradient-angle]"),
        intensity: app.querySelector("[data-gradient-intensity]"),
        gradientToggle: app.querySelector("[data-gradient-toggle]"),
        gradientControls: app.querySelector("[data-gradient-controls]"),
        preview: app.querySelector("[data-brush-preview]"),
    };
    const drawToolButtons = [...app.querySelectorAll("[data-draw-tool]")];
    const drawToolLabel = app.querySelector("[data-draw-tool-label]");
    const colorLabel = app.querySelector("[data-color-label]");
    const undoLabel = app.querySelector("[data-undo-label]");
    const layerHint = app.querySelector("[data-layer-hint]");

    function gradientEnabled() {
        return brush.gradientToggle.getAttribute("aria-checked") === "true";
    }

    function brushSettings() {
        return {
            color: brush.color.value,
            end_color: brush.endColor.value,
            width: Number(brush.width.value),
            opacity: Number(brush.opacity.value) / 100,
            start_opacity: Number(brush.startOpacity.value) / 100,
            end_opacity: Number(brush.endOpacity.value) / 100,
            gradient_enabled: gradientEnabled(),
            gradient_angle: Number(brush.angle.value),
            gradient_intensity: Number(brush.intensity.value) / 100,
        };
    }

    function setDrawTool(tool) {
        if (!["freehand", "circle", "square", "arrow", "text"].includes(tool)) return;
        closePenTextEditor();
        state.drawTool = tool;
        state.currentStroke = null;
        state.currentShape = null;
        const labels = {
            freehand: "Pincel livre",
            circle: "Círculo",
            square: "Quadrado",
            arrow: "Seta",
            text: "Texto",
        };
        drawToolButtons.forEach((button) => button.classList.toggle("active", button.dataset.drawTool === tool));
        brushPanel.classList.toggle("annotation-mode", tool !== "freehand");
        drawToolLabel.textContent = labels[tool];
        colorLabel.textContent = tool === "freehand" ? "Cor inicial" : tool === "text" ? "Cor do texto" : "Cor da forma";
        undoLabel.textContent = tool === "freehand" ? "Desfazer traço" : tool === "text" ? "Desfazer texto" : "Desfazer forma";
        layerHint.textContent = tool === "text" ? "Clique no board · camada de texto separada" : "Camada de formas separada";
        brush.gradientControls.hidden = tool !== "freehand" || !gradientEnabled();
        renderShapes();
        requestRedraw();
        updateBrushUI();
    }

    function updateBrushUI() {
        app.querySelector("[data-width-output]").textContent = `${brush.width.value} px`;
        app.querySelector("[data-opacity-output]").textContent = `${brush.opacity.value}%`;
        app.querySelector("[data-start-opacity-output]").textContent = `${brush.startOpacity.value}%`;
        app.querySelector("[data-end-opacity-output]").textContent = `${brush.endOpacity.value}%`;
        app.querySelector("[data-angle-output]").textContent = `${brush.angle.value}°`;
        app.querySelector("[data-intensity-output]").textContent = `${brush.intensity.value}%`;
        app.querySelector("[data-angle-arrow]").style.transform = `rotate(${brush.angle.value}deg)`;
        const startAlpha = Number(brush.startOpacity.value) / 100 * Number(brush.opacity.value) / 100;
        const endAlpha = Number(brush.endOpacity.value) / 100 * Number(brush.opacity.value) / 100;
        const previewSize = state.drawTool === "freehand" ? clamp(Number(brush.width.value), 12, 34) : 27;
        brush.preview.style.width = `${previewSize}px`;
        brush.preview.style.height = `${previewSize}px`;
        brush.preview.style.opacity = "1";
        brush.preview.style.borderRadius = state.drawTool === "square" ? "5px" : "50%";
        brush.preview.textContent = state.drawTool === "text" ? "T" : "";
        brush.preview.style.background = state.drawTool === "freehand" && gradientEnabled()
            ? `linear-gradient(${Number(brush.angle.value) + 90}deg, ${rgba(brush.color.value, startAlpha)}, ${rgba(brush.endColor.value, endAlpha)})`
            : rgba(brush.color.value, state.drawTool === "freehand" ? startAlpha : 1);
    }

    function startDrawing(event) {
        if (state.mode !== "pen" || state.spacePressed || event.button !== 0) return;
        event.preventDefault();
        const point = worldPoint(event.clientX, event.clientY);
        if (state.drawTool === "text") {
            openPenTextEditor(point);
            return;
        } else if (state.drawTool === "freehand") {
            state.currentStroke = { ...brushSettings(), points: [[point.x, point.y]], pointerId: event.pointerId };
        } else {
            state.currentShape = {
                shape_type: state.drawTool,
                color: brush.color.value,
                x1: point.x,
                y1: point.y,
                x2: point.x,
                y2: point.y,
                stroke_width: 4,
                pointerId: event.pointerId,
            };
            renderShapes();
        }
        drawingCanvas.setPointerCapture(event.pointerId);
    }

    function continueDrawing(event) {
        if (state.currentShape && state.currentShape.pointerId === event.pointerId) {
            const next = constrainedShapePoint(state.currentShape, worldPoint(event.clientX, event.clientY));
            state.currentShape.x2 = next.x;
            state.currentShape.y2 = next.y;
            renderShapes();
            requestRedraw();
            return;
        }
        if (!state.currentStroke || state.currentStroke.pointerId !== event.pointerId) return;
        const point = worldPoint(event.clientX, event.clientY);
        const previous = state.currentStroke.points[state.currentStroke.points.length - 1];
        if (Math.hypot(point.x - previous[0], point.y - previous[1]) < 1.2 / state.view.scale) return;
        state.currentStroke.points.push([point.x, point.y]);
        requestRedraw();
    }

    async function finishDrawing(event) {
        if (state.currentShape && state.currentShape.pointerId === event.pointerId) {
            const completed = normalizeShape(state.currentShape);
            delete completed.pointerId;
            state.currentShape = null;
            renderShapes();
            if (Math.hypot(completed.x2 - completed.x1, completed.y2 - completed.y1) * state.view.scale < 4) {
                requestRedraw();
                return;
            }
            state.shapes.push(completed);
            updateEmptyState();
            renderShapes();
            requestRedraw();
            markSaving();
            try {
                const result = await api(data.urls.add_shape, { method: "POST", body: JSON.stringify(completed) });
                Object.assign(completed, normalizeShape(result));
                markSaved();
                updateEmptyState();
            } catch (error) {
                state.shapes = state.shapes.filter((shape) => shape !== completed);
                updateEmptyState();
                renderShapes();
                requestRedraw();
                markSaveError();
                window.alert(error.message);
            }
            return;
        }
        if (!state.currentStroke || state.currentStroke.pointerId !== event.pointerId) return;
        const completed = { ...state.currentStroke };
        delete completed.pointerId;
        state.currentStroke = null;
        if (completed.points.length < 2) {
            requestRedraw();
            return;
        }
        state.strokes.push(completed);
        updateEmptyState();
        requestRedraw();
        markSaving();
        try {
            const result = await api(data.urls.add_stroke, { method: "POST", body: JSON.stringify(completed) });
            completed.id = Number(result.id);
            markSaved();
            updateEmptyState();
        } catch (error) {
            state.strokes = state.strokes.filter((stroke) => stroke !== completed);
            updateEmptyState();
            requestRedraw();
            markSaveError();
            window.alert(error.message);
        }
    }

    async function undoStroke() {
        if (state.currentShape) {
            state.currentShape = null;
            renderShapes();
            requestRedraw();
            return;
        }
        if (state.drawTool === "text") {
            if (!penTextEditor.hidden) {
                closePenTextEditor();
                return;
            }
            const entry = state.penTexts[state.penTexts.length - 1];
            if (!entry) return;
            state.penTexts.pop();
            renderPenTexts();
            requestRedraw();
            updateEmptyState();
            if (!entry.id) return;
            const url = data.urls.delete_pen_text.replace(/\/0\/delete$/, `/${entry.id}/delete`);
            markSaving();
            try {
                await api(url, { method: "POST", body: "{}" });
                markSaved();
            } catch (error) {
                state.penTexts.push(entry);
                renderPenTexts();
                requestRedraw();
                updateEmptyState();
                markSaveError();
                window.alert(error.message);
            }
            return;
        }
        if (["circle", "square", "arrow"].includes(state.drawTool)) {
            const shape = state.shapes[state.shapes.length - 1];
            if (!shape) return;
            state.shapes.pop();
            renderShapes();
            requestRedraw();
            updateEmptyState();
            if (!shape.id) return;
            const url = data.urls.delete_shape.replace(/\/0\/delete$/, `/${shape.id}/delete`);
            markSaving();
            try {
                await api(url, { method: "POST", body: "{}" });
                markSaved();
            } catch (error) {
                state.shapes.push(shape);
                renderShapes();
                requestRedraw();
                updateEmptyState();
                markSaveError();
                window.alert(error.message);
            }
            return;
        }
        if (state.currentStroke) {
            state.currentStroke = null;
            requestRedraw();
            return;
        }
        const stroke = state.strokes[state.strokes.length - 1];
        if (!stroke) return;
        state.strokes.pop();
        requestRedraw();
        updateEmptyState();
        if (!stroke.id) return;
        const url = data.urls.delete_stroke.replace(/\/0\/delete$/, `/${stroke.id}/delete`);
        try {
            await api(url, { method: "POST", body: "{}" });
            markSaved();
        } catch (error) {
            state.strokes.push(stroke);
            requestRedraw();
            updateEmptyState();
            markSaveError();
            window.alert(error.message);
        }
    }

    const noteDialog = app.querySelector("[data-note-dialog]");
    const noteForm = app.querySelector("[data-note-form]");
    const noteContent = app.querySelector("[data-note-content]");
    function openNoteDialog() {
        noteDialog.showModal();
        window.setTimeout(() => noteContent.focus(), 50);
    }
    app.querySelectorAll("[data-close-note]").forEach((button) => button.addEventListener("click", () => noteDialog.close()));
    noteForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const content = noteContent.value.trim();
        if (!content) return;
        const color = noteForm.querySelector('input[name="note_color"]:checked').value;
        noteDialog.close();
        noteContent.value = "";
        addNote(content, color);
    });

    viewport.addEventListener("pointerdown", startPan);
    window.addEventListener("pointermove", moveInteraction);
    window.addEventListener("pointerup", endInteraction);
    window.addEventListener("pointercancel", endInteraction);
    viewport.addEventListener("wheel", (event) => {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * 0.0013);
        zoomAt(event.clientX, event.clientY, state.view.scale * factor);
    }, { passive: false });

    drawingCanvas.addEventListener("pointerdown", startDrawing);
    drawingCanvas.addEventListener("pointermove", continueDrawing);
    drawingCanvas.addEventListener("pointerup", finishDrawing);
    drawingCanvas.addEventListener("pointercancel", finishDrawing);

    app.querySelectorAll("[data-tool]").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.tool)));
    app.querySelector("[data-zoom-in]").addEventListener("click", () => centerZoom(state.view.scale * 1.2));
    app.querySelector("[data-zoom-out]").addEventListener("click", () => centerZoom(state.view.scale / 1.2));
    zoomLabel.addEventListener("click", () => centerZoom(1));
    app.querySelector("[data-fit-board]").addEventListener("click", fitContent);
    app.querySelector("[data-auto-arrange]").addEventListener("click", autoArrange);
    app.querySelectorAll("[data-rotate-left], [data-image-rotate-left]").forEach((button) => button.addEventListener("click", () => rotateSelected(-90)));
    app.querySelectorAll("[data-rotate-right], [data-image-rotate-right]").forEach((button) => button.addEventListener("click", () => rotateSelected(90)));
    app.querySelector("[data-add-note]").addEventListener("click", openNoteDialog);
    app.querySelector("[data-empty-add-note]").addEventListener("click", openNoteDialog);
    app.querySelector("[data-delete-selected]").addEventListener("click", deleteSelected);
    app.querySelector("[data-undo-stroke]").addEventListener("click", undoStroke);
    drawToolButtons.forEach((button) => button.addEventListener("click", () => setDrawTool(button.dataset.drawTool)));

    penTextEditor.addEventListener("pointerdown", (event) => event.stopPropagation());
    penTextEditor.addEventListener("submit", (event) => {
        event.preventDefault();
        addPenText();
    });
    app.querySelectorAll("[data-cancel-pen-text]").forEach((button) => button.addEventListener("click", closePenTextEditor));
    penTextContent.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            closePenTextEditor();
        } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            penTextEditor.requestSubmit();
        }
    });

    imageMenu.addEventListener("pointerdown", (event) => event.stopPropagation());
    app.querySelector("[data-image-menu-close]").addEventListener("click", () => selectItem(null, false));
    imageRotation.addEventListener("input", () => {
        const item = itemById(state.selectedId);
        if (!item?.preview_url) return;
        item.rotation = normalizeAngle(Number(imageRotation.value));
        const element = itemsLayer.querySelector(`[data-item-id="${item.id}"]`);
        if (element) setItemStyle(element, item);
        imageRotationOutput.textContent = `${Math.round(item.rotation)}°`;
        queueLayoutSave();
        drawMinimap();
    });

    brush.gradientToggle.addEventListener("click", () => {
        const enabled = !gradientEnabled();
        brush.gradientToggle.setAttribute("aria-checked", String(enabled));
        brush.gradientControls.hidden = state.drawTool !== "freehand" || !enabled;
        updateBrushUI();
    });
    [brush.color, brush.endColor, brush.width, brush.opacity, brush.startOpacity, brush.endOpacity, brush.angle, brush.intensity]
        .forEach((control) => control.addEventListener("input", updateBrushUI));

    window.addEventListener("keydown", (event) => {
        if (event.target.matches("input, textarea, select") || noteDialog.open) return;
        if (event.code === "Space") {
            event.preventDefault();
            state.spacePressed = true;
            viewport.classList.add("space-panning");
        } else if (event.key.toLowerCase() === "v") setMode("select");
        else if (event.key.toLowerCase() === "h") setMode("hand");
        else if (event.key.toLowerCase() === "p") setMode("pen");
        else if (event.key === "Escape") {
            if (state.mode === "select" && state.selectedId !== null) selectItem(null, false);
            else setMode("select");
        }
        else if ((event.key === "Delete" || event.key === "Backspace") && state.mode === "select") deleteSelected();
        else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && state.mode === "pen") {
            event.preventDefault();
            undoStroke();
        }
    });
    window.addEventListener("keyup", (event) => {
        if (event.code === "Space") {
            state.spacePressed = false;
            viewport.classList.remove("space-panning", "panning");
            if (state.interaction?.type === "pan") state.interaction = null;
        }
    });
    function handleViewportResize() {
        resizeDrawingCanvas();
        applyView();
    }
    window.addEventListener("resize", handleViewportResize);
    if ("ResizeObserver" in window) new ResizeObserver(handleViewportResize).observe(viewport);

    minimap?.addEventListener("pointerdown", (event) => {
        if (!state.minimapMap) return;
        const rect = minimap.getBoundingClientRect();
        const localX = (event.clientX - rect.left) * minimapCanvas.width / rect.width;
        const localY = (event.clientY - rect.top) * minimapCanvas.height / rect.height;
        const { minimumX, minimumY, mapScale, offsetX, offsetY } = state.minimapMap;
        const targetX = minimumX + (localX - offsetX) / mapScale;
        const targetY = minimumY + (localY - offsetY) / mapScale;
        const viewportRect = viewport.getBoundingClientRect();
        state.view.x = viewportRect.width / 2 - targetX * state.view.scale;
        state.view.y = viewportRect.height / 2 - targetY * state.view.scale;
        applyView();
    });

    resizeDrawingCanvas();
    renderItems();
    renderShapes();
    renderPenTexts();
    setDrawTool("freehand");
    requestRedraw();
    window.requestAnimationFrame(() => {
        if (state.items.length || state.strokes.length || state.shapes.length || state.penTexts.length) fitContent();
        else applyView();
    });
})();
