(() => {
    "use strict";

    const sidebar = document.querySelector("[data-sidebar]");
    const backdrop = document.querySelector("[data-sidebar-backdrop]");
    const menuButton = document.querySelector("[data-menu-toggle]");

    function setMenu(open) {
        sidebar?.classList.toggle("open", open);
        backdrop?.classList.toggle("open", open);
        menuButton?.setAttribute("aria-expanded", String(open));
    }

    menuButton?.addEventListener("click", () => setMenu(!sidebar?.classList.contains("open")));
    backdrop?.addEventListener("click", () => setMenu(false));

    document.querySelectorAll("[data-toast-close]").forEach((button) => {
        button.addEventListener("click", () => button.closest("[data-toast]")?.remove());
    });
    window.setTimeout(() => {
        document.querySelectorAll("[data-toast]").forEach((toast) => {
            toast.style.opacity = "0";
            window.setTimeout(() => toast.remove(), 220);
        });
    }, 5500);

    document.querySelectorAll("[data-password-toggle]").forEach((button) => {
        button.addEventListener("click", () => {
            const input = button.closest(".password-field")?.querySelector("input");
            if (!input) return;
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            button.textContent = show ? "Ocultar" : "Exibir";
            button.setAttribute("aria-label", show ? "Ocultar senha" : "Mostrar senha");
        });
    });

    document.querySelectorAll("form[data-confirm]").forEach((form) => {
        form.addEventListener("submit", (event) => {
            if (!window.confirm(form.dataset.confirm)) event.preventDefault();
        });
    });

    document.querySelectorAll("[data-auto-submit]").forEach((select) => {
        select.addEventListener("change", () => select.form?.submit());
    });

    document.querySelectorAll("[data-upload-zone]").forEach((zone) => {
        const input = zone.querySelector("[data-file-input]");
        const list = zone.parentElement?.querySelector("[data-selected-files]");
        if (!input) return;

        const renderFiles = () => {
            if (!list) return;
            list.replaceChildren();
            [...input.files].forEach((file) => {
                const chip = document.createElement("span");
                chip.className = "selected-file-chip";
                const extension = file.name.includes(".") ? file.name.split(".").pop().toUpperCase() : "ARQ";
                const name = document.createElement("b");
                name.textContent = file.name;
                const type = document.createElement("span");
                type.textContent = extension;
                chip.append(type, name);
                list.append(chip);
            });
        };

        input.addEventListener("change", renderFiles);
        ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (event) => {
            event.preventDefault();
            zone.classList.add("dragging");
        }));
        ["dragleave", "drop"].forEach((name) => zone.addEventListener(name, (event) => {
            event.preventDefault();
            zone.classList.remove("dragging");
        }));
        zone.addEventListener("drop", (event) => {
            if (!event.dataTransfer?.files?.length) return;
            const transfer = new DataTransfer();
            [...event.dataTransfer.files].forEach((file) => transfer.items.add(file));
            input.files = transfer.files;
            renderFiles();
        });
    });

    const tabButtons = [...document.querySelectorAll("[data-tab-target]")];
    const tabPanels = [...document.querySelectorAll("[data-tab-panel]")];
    if (tabButtons.length && tabPanels.length) {
        const activateTab = (name, updateUrl = true) => {
            tabButtons.forEach((button) => {
                const active = button.dataset.tabTarget === name;
                button.classList.toggle("active", active);
                button.setAttribute("aria-selected", String(active));
            });
            tabPanels.forEach((panel) => {
                const active = panel.dataset.tabPanel === name;
                panel.classList.toggle("active", active);
                panel.hidden = !active;
            });
            if (updateUrl) {
                const url = new URL(window.location.href);
                if (name === "files") url.searchParams.delete("tab");
                else url.searchParams.set("tab", name);
                window.history.replaceState({}, "", url);
            }
        };
        tabButtons.forEach((button) => button.addEventListener("click", () => activateTab(button.dataset.tabTarget)));
        const initial = new URL(window.location.href).searchParams.get("tab");
        if (tabButtons.some((button) => button.dataset.tabTarget === initial)) activateTab(initial, false);
    }

    const categoryButtons = [...document.querySelectorAll("[data-category-filter]")];
    const categories = [...document.querySelectorAll("[data-file-category]")];
    categoryButtons.forEach((button) => {
        button.addEventListener("click", () => {
            const selected = button.dataset.categoryFilter;
            categoryButtons.forEach((item) => item.classList.toggle("active", item === button));
            categories.forEach((section) => {
                section.hidden = selected !== "all" && section.dataset.fileCategory !== selected;
            });
        });
    });
})();
