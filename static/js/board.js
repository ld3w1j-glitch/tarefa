(() => {
    "use strict";

    const app = document.querySelector("[data-board-app]");
    const dataElement = document.getElementById("board-data");
    if (!app || !dataElement) return;

    const data = JSON.parse(dataElement.textContent);
    const viewport = app.querySelector("[data-board-viewport]");
    const world = app.querySelector("[data-board-world]");
    const itemsLayer = app.querySelector("[data-board-items]");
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

    const WORLD_WIDTH = 6000;
    const WORLD_HEIGHT = 4000;
    const MIN_SCALE = 0.12;
    const MAX_SCALE = 4;
    const state = {
        items: data.items.map(normalizeItem),
        strokes: data.strokes.map(normalizeStroke),
        mode: "select",
        selectedId: null,
        view: { x: 35, y: 35, scale: 1 },
        interaction: null,
        currentStroke: null,
        layoutTimer: null,
        spacePressed: false,
        drawFrame: null,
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
        drawMinimap();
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
                    const imageBox = document.createElement("div");
                    imageBox.className = "board-image";
                    const image = document.createElement("img");
                    image.src = item.preview_url;
                    image.alt = item.original_name || "Imagem de referência";
                    image.draggable = false;
                    imageBox.append(image);
                    element.append(imageBox);
                } else {
                    const placeholder = document.createElement("div");
                    placeholder.className = `board-file-placeholder type-${item.category || "outro"}`;
                    const extension = document.createElement("span");
                    extension.textContent = (item.extension || "ARQ").slice(0, 4).toUpperCase();
                    placeholder.append(extension);
                    element.append(placeholder);
                }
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

            const resize = document.createElement("span");
            resize.className = "resize-handle";
            resize.dataset.resizeHandle = "true";
            element.append(resize);
            if (item.item_type === "file") {
                const rotationHandle = document.createElement("span");
                rotationHandle.className = "rotation-handle";
                rotationHandle.dataset.rotationHandle = "true";
                rotationHandle.title = "Arraste para rotacionar. Segure Shift para ajustar de 15° em 15°.";
                const rotationValue = document.createElement("span");
                rotationValue.className = "rotation-value";
                rotationValue.dataset.rotationValue = "true";
                rotationValue.textContent = `${Math.round(item.rotation || 0)}°`;
                element.append(rotationHandle, rotationValue);
            }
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
        const rotationValue = element.querySelector("[data-rotation-value]");
        if (rotationValue) rotationValue.textContent = `${Math.round(item.rotation || 0)}°`;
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
            interaction.item.height = clamp(interaction.startHeight + (event.clientY - interaction.startClientY) / state.view.scale, 70, 2400);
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
        if (mode === "pen") selectItem(null, false);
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
        emptyState.hidden = state.items.length > 0 || state.strokes.length > 0;
    }

    function drawMinimap() {
        if (!minimapContext || !minimapCanvas || !minimapViewport) return;
        const width = minimapCanvas.width;
        const height = minimapCanvas.height;
        minimapContext.clearRect(0, 0, width, height);
        minimapContext.fillStyle = "#1b2327";
        minimapContext.fillRect(0, 0, width, height);
        const sx = width / WORLD_WIDTH;
        const sy = height / WORLD_HEIGHT;
        state.items.forEach((item) => {
            minimapContext.fillStyle = item.item_type === "text" ? "#d8c970" : item.preview_url ? "#5793a2" : "#6d7a80";
            minimapContext.fillRect(item.x * sx, item.y * sy, Math.max(2, item.width * sx), Math.max(2, item.height * sy));
        });
        const rect = viewport.getBoundingClientRect();
        const worldLeft = -state.view.x / state.view.scale;
        const worldTop = -state.view.y / state.view.scale;
        const visibleWidth = rect.width / state.view.scale;
        const visibleHeight = rect.height / state.view.scale;
        minimapViewport.style.left = `${clamp(worldLeft * sx, 0, width)}px`;
        minimapViewport.style.top = `${clamp(worldTop * sy, 0, height)}px`;
        minimapViewport.style.width = `${clamp(visibleWidth * sx, 3, width)}px`;
        minimapViewport.style.height = `${clamp(visibleHeight * sy, 3, height)}px`;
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
        context.clearRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
        state.strokes.forEach(drawStroke);
        if (state.currentStroke) drawStroke(state.currentStroke);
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
        brush.preview.style.width = `${clamp(Number(brush.width.value), 12, 34)}px`;
        brush.preview.style.height = `${clamp(Number(brush.width.value), 12, 34)}px`;
        brush.preview.style.opacity = "1";
        brush.preview.style.background = gradientEnabled()
            ? `linear-gradient(${Number(brush.angle.value) + 90}deg, ${rgba(brush.color.value, startAlpha)}, ${rgba(brush.endColor.value, endAlpha)})`
            : rgba(brush.color.value, startAlpha);
    }

    function startDrawing(event) {
        if (state.mode !== "pen" || state.spacePressed || event.button !== 0) return;
        event.preventDefault();
        const point = worldPoint(event.clientX, event.clientY);
        state.currentStroke = { ...brushSettings(), points: [[point.x, point.y]], pointerId: event.pointerId };
        drawingCanvas.setPointerCapture(event.pointerId);
    }

    function continueDrawing(event) {
        if (!state.currentStroke || state.currentStroke.pointerId !== event.pointerId) return;
        const point = worldPoint(event.clientX, event.clientY);
        const previous = state.currentStroke.points[state.currentStroke.points.length - 1];
        if (Math.hypot(point.x - previous[0], point.y - previous[1]) < 1.2 / state.view.scale) return;
        state.currentStroke.points.push([point.x, point.y]);
        requestRedraw();
    }

    async function finishDrawing(event) {
        if (!state.currentStroke || state.currentStroke.pointerId !== event.pointerId) return;
        const completed = { ...state.currentStroke };
        delete completed.pointerId;
        state.currentStroke = null;
        if (completed.points.length < 2) {
            requestRedraw();
            return;
        }
        state.strokes.push(completed);
        requestRedraw();
        markSaving();
        try {
            const result = await api(data.urls.add_stroke, { method: "POST", body: JSON.stringify(completed) });
            completed.id = Number(result.id);
            markSaved();
            updateEmptyState();
        } catch (error) {
            state.strokes = state.strokes.filter((stroke) => stroke !== completed);
            requestRedraw();
            markSaveError();
            window.alert(error.message);
        }
    }

    async function undoStroke() {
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
    app.querySelector("[data-rotate-left]").addEventListener("click", () => rotateSelected(-90));
    app.querySelector("[data-rotate-right]").addEventListener("click", () => rotateSelected(90));
    app.querySelector("[data-add-note]").addEventListener("click", openNoteDialog);
    app.querySelector("[data-empty-add-note]").addEventListener("click", openNoteDialog);
    app.querySelector("[data-delete-selected]").addEventListener("click", deleteSelected);
    app.querySelector("[data-undo-stroke]").addEventListener("click", undoStroke);

    brush.gradientToggle.addEventListener("click", () => {
        const enabled = !gradientEnabled();
        brush.gradientToggle.setAttribute("aria-checked", String(enabled));
        brush.gradientControls.hidden = !enabled;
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
        else if (event.key === "Escape") setMode("select");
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
    window.addEventListener("resize", applyView);

    minimap?.addEventListener("pointerdown", (event) => {
        const rect = minimap.getBoundingClientRect();
        const targetX = ((event.clientX - rect.left) / rect.width) * WORLD_WIDTH;
        const targetY = ((event.clientY - rect.top) / rect.height) * WORLD_HEIGHT;
        const viewportRect = viewport.getBoundingClientRect();
        state.view.x = viewportRect.width / 2 - targetX * state.view.scale;
        state.view.y = viewportRect.height / 2 - targetY * state.view.scale;
        applyView();
    });

    renderItems();
    redrawStrokes();
    updateBrushUI();
    window.requestAnimationFrame(() => {
        if (state.items.length || state.strokes.length) fitContent();
        else applyView();
    });
})();
