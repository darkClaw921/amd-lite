(() => {
    const articleSelector = "#dle-content > article";
    const playerBlockSelector = `${articleSelector} .player_blok`;
    const playerSelector = `${articleSelector} > .animefilm1 > .player_blok`;
    const playerFrameSelector = `${playerBlockSelector} .tabs-block__content iframe`;
    const amediaFrameSelector = "iframe.frame_video_mod";
    const bannerSelector = 'body#pmovie .content > .animefilm > .ya-rtb-block > [id="yandex_rtb_R-A-18318466-1"]';
    const homeBannerSelector = "body > .wrapper > .wrapper-main > .content > .animefilm:has(+ #amdHomeLayout)";
    const extraBlocksSelector = [
        "body#pmovie .content > .animefilm > .srochno",
        `${playerBlockSelector} .pmovie__player > .amd-adfree-banner`
    ].join(", ");
    const secondaryImageSelector = `${articleSelector} :is(.animefilm2, .page__reviews-block, .page__comments-list) img`;
    const pendingFrames = new WeakMap();
    const preparedFrames = new WeakSet();
    const initializedPlayers = new WeakSet();
    const episodes = new WeakMap();
    const renderedVoices = new WeakMap();
    const episodeLinkSelector = "a.nav_video_links[href]";
    const episodePath = /^\/(\d+-[^/]+)\/episode\/(\d+)\/seriya-onlayn\.html$/;
    const titlePath = /^\/(\d+)-[^/]+\.html$/;
    const cardLinkSelector = ".poster__desc > a.poster__link[href]";
    const progressPrefix = "amd-lite:lastEpisode:";
    const migratedPrefix = "amd-lite:migratedEpisode:";
    const extensionStorage = (globalThis.browser ?? globalThis.chrome)?.storage;
    const progressCache = new Map();
    let progressChangedWhileReading = new Set();

    function movePlayer() {
        const player = document.querySelector(playerSelector);
        if (!player) return;

        const article = player.closest(articleSelector);
        const card = article.querySelector(":scope > div:first-of-type");
        if (!card || card.contains(player)) return;

        // Move the original block, including the site's tabs and episode controls.
        if (typeof article.moveBefore === "function") {
            article.moveBefore(player, card.nextSibling);
        } else {
            card.after(player);
        }
    }

    function prepareMedia(root) {
        const selector = `${playerFrameSelector}, ${secondaryImageSelector}`;
        if (root.matches?.(selector)) prepareElement(root);
        root.querySelectorAll(selector).forEach(prepareElement);
    }

    function prepareElement(element) {
        if (!element.hasAttribute("loading")) element.setAttribute("loading", "lazy");
        if (!element.matches(playerFrameSelector) || preparedFrames.has(element)) return;

        const source = element.getAttribute("src") || element.getAttribute("data-src");
        if (!source) return;
        // The site's scroll handler promotes every data-src, including inactive tabs.
        preparedFrames.add(element);
        pendingFrames.set(element, source);
        element.removeAttribute("data-src");
        element.removeAttribute("src");
    }

    function selectedPlayer(player) {
        const buttons = Array.from(player.querySelectorAll(".tabs-block__select button"));
        const selected = buttons.findIndex((button) => button.classList.contains("is-active"));
        const panel = player.querySelectorAll(".tabs-block__content")[selected];
        return { provider: buttons[selected]?.dataset.player, panel };
    }

    function isDisplayedFrame(frame) {
        const variant = frame.closest(".show-only-in-pwa, .hide-when-pwa");
        return !variant || getComputedStyle(variant).display !== "none";
    }

    function loadSelectedFrames(player) {
        const { panel } = selectedPlayer(player);
        if (!panel) return;

        for (const frame of panel.querySelectorAll("iframe")) {
            const source = pendingFrames.get(frame);
            if (!source) continue;

            if (!isDisplayedFrame(frame)) continue;

            pendingFrames.delete(frame);
            frame.loading = "eager";
            if (!frame.hasAttribute("src")) frame.src = source;
        }
    }

    function videoUrl(source, base = location.href) {
        if (!source) return null;
        try {
            const url = new URL(source, base);
            return url.protocol === "https:" ? url : null;
        } catch {
            return null;
        }
    }

    function showEpisodeStatus(player, text) {
        let status = player.querySelector(".amd-lite-episode-status");
        if (!status && text) {
            status = document.createElement("p");
            status.className = "amd-lite-episode-status";
            status.setAttribute("role", "status");
            player.querySelector(".pmovie__player-controls").after(status);
        }
        if (status) {
            status.textContent = text;
            status.hidden = !text;
        }
    }

    function setEpisodeFrames(panel, selector, source) {
        for (const frame of panel.querySelectorAll(selector)) {
            pendingFrames.delete(frame);
            const nextSource = source && isDisplayedFrame(frame) ? source.href : null;
            if (frame.getAttribute("src") === nextSource) continue;

            // Replacing the iframe avoids adding its internal navigation to Back/Forward.
            const next = frame.cloneNode(false);
            next.removeAttribute("data-src");
            if (nextSource) {
                next.loading = "eager";
                next.src = nextSource;
            } else {
                next.removeAttribute("src");
            }
            preparedFrames.add(next);
            frame.replaceWith(next);
        }
    }

    async function fetchEpisode(episode, newsId) {
        const response = await fetch(episode.url, { signal: episode.request.signal });
        if (!response.ok || new URL(response.url).origin !== location.origin) throw new Error("Episode unavailable");

        // A template keeps scripts and video embeds from the fetched page inert.
        const template = document.createElement("template");
        template.innerHTML = await response.text();
        const article = template.content.querySelector(articleSelector);
        if (article?.dataset.newsId !== newsId) throw new Error("Unexpected episode page");

        const buttons = [...article.querySelectorAll(".tabs-block__select button")];
        const panels = article.querySelectorAll(".tabs-block__content");
        return new Map(buttons.map(({ dataset }, index) => [dataset.player, {
            available: dataset.hasEp !== "0",
            panel: panels[index]
        }]));
    }

    function updateKodikVoices(panel, sourcePanel, url) {
        if (renderedVoices.get(panel) === sourcePanel) return;
        const voices = new Map();
        for (const voice of sourcePanel.querySelectorAll(".amd-kodik-voice")) {
            voices.set(voice.dataset.voice, voice);
        }
        for (const list of panel.querySelectorAll(".amd-kodik-voices")) {
            list.querySelectorAll(".amd-kodik-voice").forEach((button) => button.remove());
            for (const voice of voices.values()) {
                const source = videoUrl(voice.dataset.kodikSrc || voice.dataset.src, url);
                if (!source) continue;
                const button = document.createElement("button");
                button.type = "button";
                button.className = voice.classList.contains("is-active") ? "amd-kodik-voice is-active" : "amd-kodik-voice";
                button.dataset.voice = voice.dataset.voice;
                button.dataset.kodikSrc = source.href;
                button.textContent = voice.textContent;
                list.append(button);
            }
        }
        renderedVoices.set(panel, sourcePanel);
    }

    function setCdnEpisode(panel, source) {
        const container = panel.querySelector(".plcdn");
        if (!container) return;
        const current = container.querySelector("video-player");
        const attributes = ["id", "data-title-id", "data-publisher-id", "ident", "data-aggregator", "is-show-voice-only", "season", "episode"];
        if (current && attributes.every((attribute) => current.getAttribute(attribute) === source.getAttribute(attribute))) return;

        const video = document.createElement("video-player");
        for (const attribute of attributes) {
            const value = source.getAttribute(attribute);
            if (value !== null) video.setAttribute(attribute, value);
        }
        container.replaceChildren(video);
    }

    function readProgress(newsId) {
        return progressCache.get(progressPrefix + newsId) ?? progressCache.get(migratedPrefix + newsId);
    }

    function cacheProgress(key, number) {
        const prefix = [progressPrefix, migratedPrefix].find((item) => key.startsWith(item));
        if (!prefix || !/^\d+$/.test(key.slice(prefix.length))) return false;
        if (typeof number === "string" && /^\d+$/.test(number)) progressCache.set(key, number);
        else progressCache.delete(key);
        return true;
    }

    async function initializeProgress() {
        try {
            const stored = await extensionStorage?.local.get(null);
            for (const [key, number] of Object.entries(stored || {})) {
                if (!progressChangedWhileReading.has(key)) cacheProgress(key, number);
            }
        } catch {}
        progressChangedWhileReading = null;

        const migrated = {};
        try {
            for (let index = 0; index < localStorage.length; index++) {
                const key = localStorage.key(index);
                if (!key?.startsWith(progressPrefix)) continue;
                const newsId = key.slice(progressPrefix.length);
                const number = localStorage.getItem(key);
                if (!/^\d+$/.test(newsId) || !/^\d+$/.test(number) || readProgress(newsId)) continue;
                migrated[migratedPrefix + newsId] = number;
            }
        } catch {}

        // Legacy entries only fill gaps, even if another tab saves during migration.
        for (const [key, number] of Object.entries(migrated)) cacheProgress(key, number);
        if (Object.keys(migrated).length) {
            try { await extensionStorage?.local.set(migrated); } catch {}
        }
        refreshProgress();
    }

    async function persistProgress(key, number) {
        try {
            if (!extensionStorage) throw new Error("Extension storage unavailable");
            await extensionStorage.local.set({ [key]: number });
        } catch {
            // Retain the choice for migration on a later visit if the API is unavailable.
            try { localStorage.setItem(key, number); } catch {}
        }
    }

    function displayProgress(anchor, badgeClass, number, format) {
        let badge = anchor.parentElement.querySelector(`:scope > .${badgeClass}`);
        if (!badge) {
            if (!number) return;
            badge = document.createElement("span");
            badge.className = badgeClass;
            anchor.after(badge);
        }
        if (!number) badge.remove();
        else if (badge.textContent !== format(number)) badge.textContent = format(number);
    }

    function displayPlayerProgress(player, number = readProgress(player.closest(articleSelector).dataset.newsId)) {
        const controls = player.querySelector(".pmovie__player-controls");
        if (controls) displayProgress(controls, "amd-lite-player-progress", number, (episode) => `Остановились на серии ${episode}`);
    }

    function displayCardProgress(root) {
        const update = (link) => {
            const title = link.origin === location.origin && link.pathname.match(titlePath);
            const number = title && readProgress(title[1]);
            displayProgress(link, "amd-lite-card-progress", number, (episode) => `Остановились на ${episode}-й серии`);
        };
        if (root.matches?.(cardLinkSelector)) update(root);
        root.querySelectorAll(cardLinkSelector).forEach(update);
    }

    function rememberEpisode(player, episode) {
        if (!episode.remember) return;
        episode.remember = false;

        const newsId = player.closest(articleSelector).dataset.newsId;
        const key = progressPrefix + newsId;
        progressChangedWhileReading?.add(key);
        cacheProgress(key, episode.number);
        void persistProgress(key, episode.number);
        displayPlayerProgress(player, episode.number);
        displayCardProgress(document);
    }

    async function renderEpisode(player, episode) {
        const { provider, panel } = selectedPlayer(player);
        if (!provider || !panel) return;
        const isCurrent = () => episodes.get(player) === episode && selectedPlayer(player).provider === provider;
        if (episode.amedia && provider === "amedia") {
            setEpisodeFrames(panel, amediaFrameSelector, episode.amedia);
            showEpisodeStatus(player, "");
            rememberEpisode(player, episode);
            return;
        }

        episode.details ??= fetchEpisode(episode, player.closest(articleSelector).dataset.newsId);
        showEpisodeStatus(player, "Загружаем серию…");
        const frameSelector = provider === "amedia" ? amediaFrameSelector : "iframe.amd-kodik-iframe";
        const clearVideo = () => {
            if (provider === "cdn") panel.querySelector(".plcdn")?.replaceChildren();
            else setEpisodeFrames(panel, frameSelector, null);
        };
        try {
            const players = await episode.details;
            if (episodes.get(player) !== episode) return;
            for (const button of player.querySelectorAll(".tabs-block__select button[data-player]")) {
                const metadata = players.get(button.dataset.player);
                if (metadata) button.dataset.hasEp = metadata.available ? "1" : "0";
            }
            if (!isCurrent()) return;

            const details = players.get(provider);
            const frame = details?.panel?.querySelector(frameSelector);
            const source = videoUrl(frame?.getAttribute("src") || frame?.getAttribute("data-src"), episode.url);
            const cdn = details?.panel?.querySelector(".plcdn video-player");
            if (!details?.available || (provider === "cdn" ? !cdn : !source)) {
                clearVideo();
                showEpisodeStatus(player, "В этом плеере серия недоступна.");
                return;
            }

            if (provider === "cdn") {
                setCdnEpisode(panel, cdn);
            } else {
                if (provider === "kodik") updateKodikVoices(panel, details.panel, episode.url);
                const voice = provider === "kodik" && panel.querySelector(".amd-kodik-voice.is-active");
                setEpisodeFrames(panel, frameSelector, videoUrl(voice?.dataset.kodikSrc, episode.url) || source);
            }
            showEpisodeStatus(player, "");
            rememberEpisode(player, episode);
        } catch {
            if (isCurrent()) {
                episode.details = undefined;
                clearVideo();
                showEpisodeStatus(player, "Не удалось загрузить серию. Попробуйте ещё раз.");
            }
        }
    }

    function enableEpisodeNavigation(player) {
        const firstUrl = new URL(location.href);
        const series = firstUrl.pathname.match(episodePath)?.[1] || firstUrl.pathname.slice(1, -5);
        const firstEpisode = firstUrl.pathname.match(episodePath)?.[2] ||
            player.querySelector(`${episodeLinkSelector}.sel-active`)?.dataset.vid;
        if (!series || !firstEpisode) return;

        const openEpisode = (url, number, remember = false) => {
            const links = [...player.querySelectorAll(episodeLinkSelector)];
            const media = links.find((link) => link.dataset.vid === number && link.dataset.vlnk)?.dataset.vlnk;
            const amedia = videoUrl(media);

            episodes.get(player)?.request.abort();
            const episode = {
                url,
                number,
                remember,
                amedia: amedia?.hostname === "aser.pro" && /^\/vod\/\d+\/?$/.test(amedia.pathname) ? amedia : null,
                request: new AbortController()
            };
            episodes.set(player, episode);
            const amediaButton = player.querySelector('.tabs-block__select button[data-player="amedia"]');
            if (episode.amedia && amediaButton) amediaButton.dataset.hasEp = "1";
            for (const link of links) {
                const active = link.dataset.vid === number;
                link.classList.toggle("sel-active", active);
                if (active) link.setAttribute("aria-current", "true");
                else link.removeAttribute("aria-current");
            }
            void renderEpisode(player, episode);
        };

        player.addEventListener("click", (event) => {
            if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const link = event.target.closest(episodeLinkSelector);
            if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
            const url = new URL(link.href);
            const route = url.pathname.match(episodePath);
            if (url.origin !== location.origin || route?.[1] !== series) return;

            event.preventDefault();
            if (url.href !== location.href) history.pushState(history.state, "", url.href);
            openEpisode(url, route[2], true);
        }, true);

        window.addEventListener("popstate", () => {
            if (!player.isConnected || !episodes.has(player)) return;
            const url = new URL(location.href);
            const route = url.pathname.match(episodePath);
            if (route?.[1] === series) openEpisode(url, route[2]);
            else if (url.pathname === firstUrl.pathname) openEpisode(url, firstEpisode);
        });

        return () => {
            const saved = readProgress(player.closest(articleSelector).dataset.newsId);
            displayPlayerProgress(player, saved);
            if (episodes.has(player) || !saved || !titlePath.test(firstUrl.pathname)) return false;

            const link = Array.from(player.querySelectorAll(episodeLinkSelector))
                .find((item) => item.dataset.vid === saved && item.origin === firstUrl.origin);
            const savedRoute = link?.pathname.match(episodePath);
            if (savedRoute?.[1] !== series || savedRoute[2] !== saved) return false;

            const url = new URL(link.href);
            history.replaceState(history.state, "", url.href);
            openEpisode(url, saved);
            return true;
        };
    }

    function addPlayerPrompt(controls, lastPanel) {
        const placeholder = document.createElement("button");
        placeholder.type = "button";
        placeholder.hidden = true;
        placeholder.dataset.hasEp = "1";
        controls.append(placeholder);

        const prompt = document.createElement("p");
        prompt.className = "tabs-block__content amd-lite-player-prompt d-none";
        prompt.textContent = "Выберите плеер для просмотра.";
        lastPanel.after(prompt);
    }

    function chooseDefaultPlayer(player) {
        if (initializedPlayers.has(player)) return;

        const controls = player.querySelector(".tabs-block__select");
        const buttons = controls && Array.from(controls.querySelectorAll("button"));
        const panels = player.querySelectorAll(".tabs-block__content");
        if (!buttons?.length || panels.length !== buttons.length) return;

        const amedia = buttons.findIndex((button, index) =>
            button.dataset.player === "amedia" && button.dataset.hasEp !== "0" &&
            panels[index].querySelector(amediaFrameSelector));
        if (amedia === -1) addPlayerPrompt(controls, panels[panels.length - 1]);

        const article = player.closest(articleSelector);
        const key = `activeTab_${article.dataset.newsId || "default"}`;
        const defaultIndex = amedia === -1 ? buttons.length : amedia;
        const rememberDefault = () => {
            try { localStorage.setItem(key, String(defaultIndex)); } catch {}
        };

        // template.js reads this key on DOMContentLoaded and handles tab switches.
        rememberDefault();
        controls.addEventListener("pointerdown", () => queueMicrotask(rememberDefault), true);
        controls.addEventListener("click", (event) => {
            // The native player tabs listen for pointerdown, including on touch screens.
            const button = event.target.closest("button[data-player]");
            if (button && event.detail === 0) button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        });

        const applySelectedTab = () => {
            const episode = episodes.get(player);
            if (episode) void renderEpisode(player, episode);
            else loadSelectedFrames(player);
        };
        let waitingForProgress = true;
        const selectedTab = new MutationObserver(() => {
            if (!waitingForProgress) applySelectedTab();
        });
        selectedTab.observe(controls, { attributes: true, attributeFilter: ["class"], subtree: true });
        initializedPlayers.add(player);
        const restore = enableEpisodeNavigation(player);
        void progressReady.then(() => {
            if (!player.isConnected) return;
            waitingForProgress = false;
            if (!restore?.()) applySelectedTab();
        });
    }

    function removePageExtras(root) {
        const banner = root.matches?.(bannerSelector) ? root : root.querySelector(bannerSelector);
        banner?.parentElement.remove();
        if (root.matches?.(extraBlocksSelector)) root.remove();
        root.querySelectorAll(extraBlocksSelector).forEach((block) => block.remove());
    }

    function preparePage() {
        document.querySelector(homeBannerSelector)?.remove();
        removePageExtras(document);
        document.querySelectorAll(playerBlockSelector).forEach(chooseDefaultPlayer);
        displayCardProgress(document);
    }

    function centerPlayerOnOpen() {
        const navigationType = performance.getEntriesByType("navigation")[0]?.type;
        if (navigationType === "back_forward") return;
        const player = document.querySelector(`${playerBlockSelector} .pmovie__player`);
        if (!player) return;

        // Safari and Chromium can otherwise restore the old position over our scroll.
        const previousRestoration = history.scrollRestoration;
        history.scrollRestoration = "manual";
        const pendingScroll = new AbortController();
        const { signal } = pendingScroll;
        const stop = () => pendingScroll.abort();
        const center = () => {
            if (signal.aborted || !player.isConnected) return;
            const activeFrame = Array.from(player.querySelectorAll(".tabs-block__content:not(.d-none) iframe"))
                .find((frame) => frame.getClientRects().length > 0);
            const prompt = player.querySelector(".amd-lite-player-prompt:not(.d-none)");
            const target = activeFrame || prompt || player;
            const { top, height } = target.getBoundingClientRect();
            if (Math.abs(top + height / 2 - innerHeight / 2) > 2) {
                target.scrollIntoView({ block: "center", behavior: "instant" });
            }
        };

        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
            window.addEventListener(event, stop, { capture: true, passive: true, signal });
        }
        requestAnimationFrame(center);
        // Header images can shift the player before the page finishes loading.
        const layoutCheck = setInterval(center, 120);
        const deadline = setTimeout(stop, 2500);
        signal.addEventListener("abort", () => {
            clearInterval(layoutCheck);
            clearTimeout(deadline);
        }, { once: true });
        window.addEventListener("pageshow", () => requestAnimationFrame(() => {
            center();
            history.scrollRestoration = previousRestoration;
        }), { once: true });
    }

    function initializePage() {
        preparePage();
        centerPlayerOnOpen();
    }

    const observer = new MutationObserver((records) => {
        let playerAdded = false;
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE || !node.isConnected) continue;
                prepareMedia(node);
                removePageExtras(node);
                displayCardProgress(node);
                playerAdded ||= node.matches(".player_blok") || Boolean(node.querySelector(".player_blok"));
            }
        }
        if (playerAdded) {
            movePlayer();
            if (document.readyState !== "loading") preparePage();
        }
    });

    // The site's episode navigation can replace the whole article without a page load.
    observer.observe(document, { childList: true, subtree: true });
    function refreshProgress() {
        displayCardProgress(document);
        document.querySelectorAll(playerBlockSelector).forEach((player) => displayPlayerProgress(player));
    }
    window.addEventListener("pageshow", refreshProgress);
    extensionStorage?.onChanged?.addListener((changes, area) => {
        if (area !== "local") return;
        let updated = false;
        for (const [key, { newValue }] of Object.entries(changes)) {
            if (!cacheProgress(key, newValue)) continue;
            progressChangedWhileReading?.add(key);
            updated = true;
        }
        if (updated) refreshProgress();
    });
    const progressReady = initializeProgress();
    prepareMedia(document);
    movePlayer();
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initializePage, { once: true, capture: true });
    } else {
        initializePage();
    }
})();
