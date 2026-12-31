(() => {
    const savedVolume = Number(localStorage.getItem("lumu_volume") ?? "0.85");
    const savedRpOpen = localStorage.getItem("lumu_rp_open");

    const state = {
        tab: "home", // home | library | search
        detail: null, // { type: 'settings' | 'playlist' | 'artist' | 'album', ... }
        librarySection: "favorites", // favorites | playlists | artists | albums | downloads | local
        history: [],
        historyIdx: -1,
        isOnlineMode: JSON.parse(localStorage.getItem("lumu_online_mode") ?? "true"),
        themeMode: localStorage.getItem("lumu_theme_mode") || "system",
        autoDownloadFavorites: JSON.parse(localStorage.getItem("lumu_auto_dl_favs") ?? "false"),
        rightPanelOpen: savedRpOpen !== null ? JSON.parse(savedRpOpen) : window.innerWidth >= 1200,
        rightPanelTab: "lyrics", // lyrics | queue
        fpSideTab: "lyrics", // lyrics | queue
        library: {
            favorites: [],
            playlists: [],
            favoriteArtists: [],
            favoriteAlbums: [],
            downloads: [],
            recentlyPlayed: []
        },
        localTracks: [],
        localSort: { option: "alpha", dir: "asc" },
        searchQuery: "",
        searchResults: { tracks: [], artists: [] },
        searching: false,
        queue: [],
        queueIndex: -1,
        shuffle: false,
        isPlaying: false,
        volume: isFinite(savedVolume) ? Math.max(0, Math.min(1, savedVolume)) : 0.85,
        muted: false,
        fullPlayerOpen: false,
        lyricsData: { forUrl: null, loading: false, syncedLines: [], plainLyrics: null, found: false },
        activeLyricIdx: -1,
        sleepTimerMinutes: null,
        sleepTimerInterval: null,
        aboutExpanded: false
    };

    const audio = document.getElementById("audioEl");
    const desktopShell = document.getElementById("desktopShell");
    const sidebar = document.getElementById("sidebar");
    const sidebarBackdrop = document.getElementById("sidebarBackdrop");
    const mainContent = document.getElementById("mainContent");
    const rightPanelBody = document.getElementById("rightPanelBody");
    const fpSideContent = document.getElementById("fpSideContent");
    const fullPlayerOverlay = document.getElementById("fullPlayerOverlay");
    const fullPlayerBody = document.getElementById("fullPlayerBody");
    const creditsOverlay = document.getElementById("creditsOverlay");
    const modalBackdrop = document.getElementById("modalBackdrop");
    const modalCard = document.getElementById("modalCard");
    const localFilesInput = document.getElementById("localFilesInput");
    const globalSearchInput = document.getElementById("globalSearchInput");
    const globalSearchClear = document.getElementById("globalSearchClear");

    let searchDebounce = null;
    const marqueeTimers = new Map();

    // ---------- Helpers ----------
    function esc(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function fmtDuration(ms) {
        const sec = Math.max(0, Math.floor((ms || 0) / 1000));
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        return `${m}:${String(s).padStart(2, "0")}`;
    }

    function showToast(msg) {
        const el = document.getElementById("toast");
        el.textContent = msg;
        el.classList.remove("hidden");
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.add("hidden"), 2600);
    }

    function applyTheme() {
        const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
        const dark = state.themeMode === "dark" || (state.themeMode === "system" && prefersDark);
        document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
        const icon = document.getElementById("quickThemeIcon");
        if (icon) {
            icon.innerHTML = dark
                ? `<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>`
                : `<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>`;
        }
    }

    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (state.themeMode === "system") applyTheme();
    });

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
    }

    // ---------- Marquee: 3s pausa -> desliza -> 3s pausa ----------
    function setupMarquee(wrapId, textId, text) {
        const wrap = document.getElementById(wrapId);
        const span = document.getElementById(textId);
        if (!wrap || !span) return;

        if (marqueeTimers.has(wrapId)) {
            marqueeTimers.get(wrapId).cancelled = true;
        }
        span.style.transition = "none";
        span.style.transform = "translateX(0px)";
        span.textContent = text || "";

        const token = { cancelled: false };
        marqueeTimers.set(wrapId, token);

        requestAnimationFrame(() => {
            const overflow = span.scrollWidth - wrap.clientWidth;
            if (overflow <= 2) return;
            const durationMs = Math.max(900, Math.round((overflow / 42) * 1000));

            async function loop() {
                while (!token.cancelled) {
                    span.style.transition = "none";
                    span.style.transform = "translateX(0px)";
                    await sleep(3000);
                    if (token.cancelled) break;
                    span.style.transition = `transform ${durationMs}ms linear`;
                    span.style.transform = `translateX(-${overflow}px)`;
                    await sleep(durationMs + 3000);
                }
            }
            loop();
        });
    }

    // ---------- Navigation History (PC Back / Forward) ----------
    function snapshotView() {
        return {
            tab: state.tab,
            librarySection: state.librarySection,
            detail: state.detail ? { ...state.detail } : null
        };
    }

    function pushView(view, skipHistory = false) {
        state.tab = view.tab;
        state.librarySection = view.librarySection || state.librarySection;
        state.detail = view.detail || null;
        if (!skipHistory) {
            state.history = state.history.slice(0, state.historyIdx + 1);
            state.history.push(snapshotView());
            state.historyIdx = state.history.length - 1;
        }
        closeMobileSidebar();
        updateNavButtons();
        render();
        mainContent.scrollTop = 0;
    }

    function goBack() {
        if (state.historyIdx <= 0) return;
        state.historyIdx -= 1;
        const v = state.history[state.historyIdx];
        pushView(v, true);
    }

    function goForward() {
        if (state.historyIdx >= state.history.length - 1) return;
        state.historyIdx += 1;
        const v = state.history[state.historyIdx];
        pushView(v, true);
    }

    function updateNavButtons() {
        document.getElementById("navBackBtn").disabled = state.historyIdx <= 0;
        document.getElementById("navForwardBtn").disabled = state.historyIdx >= state.history.length - 1;
    }

    function closeMobileSidebar() {
        sidebar.classList.remove("mobile-open");
        sidebarBackdrop.classList.add("hidden");
    }

    // ---------- Right Panel (Letra / Cola) ----------
    function applyRightPanelState() {
        desktopShell.classList.toggle("rp-collapsed", !state.rightPanelOpen);
        document.getElementById("toggleRightPanelBtn").classList.toggle("active", state.rightPanelOpen);
        document.getElementById("pbLyricsBtn").classList.toggle("active", state.rightPanelOpen && state.rightPanelTab === "lyrics");
        document.getElementById("pbQueueBtn").classList.toggle("active", state.rightPanelOpen && state.rightPanelTab === "queue");
        document.querySelectorAll("[data-rp]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.rp === state.rightPanelTab);
        });
        localStorage.setItem("lumu_rp_open", JSON.stringify(state.rightPanelOpen));
        renderSidePanels();
    }

    function toggleRightPanel(tab = null) {
        if (tab && state.rightPanelOpen && state.rightPanelTab === tab) {
            state.rightPanelOpen = false;
        } else {
            if (tab) state.rightPanelTab = tab;
            state.rightPanelOpen = true;
        }
        applyRightPanelState();
        if (state.rightPanelOpen && state.rightPanelTab === "lyrics" && currentTrack()) {
            loadLyricsForCurrent(false);
        }
    }

    // ---------- Sidebar Sync ----------
    function updateSidebar() {
        const badge = document.getElementById("sidebarModeBadge");
        badge.textContent = state.isOnlineMode ? "Online" : "Offline";
        badge.classList.toggle("offline", !state.isOnlineMode);

        document.getElementById("sideFavCount").textContent = state.library.favorites.length;
        document.getElementById("sideArtCount").textContent = state.library.favoriteArtists.length;
        document.getElementById("sideAlbCount").textContent = state.library.favoriteAlbums.length;
        document.getElementById("sideDlCount").textContent = state.library.downloads.length;
        document.getElementById("sideLocCount").textContent = state.localTracks.length;

        document.querySelectorAll("[data-nav]").forEach((btn) => {
            const active = !state.detail && state.tab === btn.dataset.nav;
            btn.classList.toggle("active", active);
        });
        document.querySelectorAll("[data-lib]").forEach((btn) => {
            const active = !state.detail && state.tab === "library" && state.librarySection === btn.dataset.lib;
            btn.classList.toggle("active", active);
        });
        document.getElementById("sidebarSettingsBtn").classList.toggle("active", state.detail?.type === "settings");

        const plContainer = document.getElementById("sidebarPlaylists");
        const activePlId = state.detail?.type === "playlist" ? state.detail.data?.id : null;
        if (!state.library.playlists.length) {
            plContainer.innerHTML = `<div class="side-pl-empty">Sin playlists todavía</div>`;
        } else {
            plContainer.innerHTML = state.library.playlists.map((pl, idx) => `
                <button class="side-pl-item ${pl.id === activePlId ? "active" : ""}" data-side-pl="${idx}" title="${esc(pl.name)}">
                    <span class="side-pl-dot">♬</span>
                    <span class="side-pl-name">${esc(pl.name)}</span>
                    <span class="side-count">${pl.tracks.length}</span>
                </button>
            `).join("");
            plContainer.querySelectorAll("[data-side-pl]").forEach((el) => {
                el.onclick = () => {
                    const pl = state.library.playlists[Number(el.dataset.sidePl)];
                    pushView({ tab: "library", librarySection: "playlists", detail: { type: "playlist", data: pl } });
                };
            });
        }
    }

    // ---------- API Calls ----------
    async function fetchLibrary() {
        const resp = await fetch("/api/library");
        if (resp.ok) {
            state.library = await resp.json();
            syncActiveTrackFlags();
            render();
        }
    }

    async function runOnlineSearch(query) {
        const q = query.trim();
        if (!q || !state.isOnlineMode) {
            state.searchResults = { tracks: [], artists: [] };
            state.searching = false;
            renderSearchBodyOnly();
            return;
        }
        state.searching = true;
        renderSearchBodyOnly();
        try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
            if (resp.ok) {
                state.searchResults = await resp.json();
            } else {
                state.searchResults = { tracks: [], artists: [] };
            }
        } catch {
            state.searchResults = { tracks: [], artists: [] };
        } finally {
            state.searching = false;
            renderSearchBodyOnly();
        }
    }

    async function toggleFavoriteTrack(track) {
        if (!track.online) {
            track.favorite = !track.favorite;
            syncActiveTrackFlags();
            render();
            return;
        }
        const resp = await fetch("/api/favorites/toggle", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(track)
        });
        if (resp.ok) {
            const data = await resp.json();
            state.library = data.state;
            showToast(data.favorite ? "Agregado a favoritos" : "Quitado de favoritos");
            if (data.favorite && state.autoDownloadFavorites && !track.downloaded) {
                downloadTrack(track);
            }
            syncActiveTrackFlags();
            render();
        }
    }

    async function downloadTrack(track) {
        if (!track.online) return;
        showToast(`Descargando ${track.title}...`);
        const resp = await fetch("/api/downloads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(track)
        });
        if (resp.ok) {
            const data = await resp.json();
            state.library = data.state;
            showToast(`Descarga completada: ${track.title}`);
            syncActiveTrackFlags();
            render();
        } else {
            showToast("Error al descargar la pista");
        }
    }

    async function deleteDownload(track) {
        const resp = await fetch(`/api/downloads?url=${encodeURIComponent(track.url)}`, {
            method: "DELETE"
        });
        if (resp.ok) {
            state.library = await resp.json();
            showToast("Descarga eliminada");
            syncActiveTrackFlags();
            render();
        }
    }

    async function autoDownloadPendingFavorites() {
        if (!state.autoDownloadFavorites) return;
        const pending = state.library.favorites.filter((t) => t.online && !t.downloaded);
        for (const track of pending) {
            await downloadTrack(track);
        }
    }

    async function toggleFavoriteArtist(artist) {
        const resp = await fetch("/api/favorite-artists/toggle", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(artist)
        });
        if (resp.ok) {
            const data = await resp.json();
            state.library = data.state;
            showToast(data.favorite ? `${artist.name} en artistas favoritos` : `${artist.name} quitado`);
            render();
        }
    }

    async function toggleFavoriteAlbum(release) {
        const resp = await fetch("/api/favorite-albums/toggle", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(release)
        });
        if (resp.ok) {
            const data = await resp.json();
            state.library = data.state;
            showToast(data.favorite ? `${release.title} en álbumes favoritos` : `${release.title} quitado`);
            render();
        }
    }

    async function openArtistProfile(channelUrl, artistName) {
        closeFullPlayer();
        const detail = { type: "artist", loading: true, name: artistName, profile: null };
        pushView({ tab: state.tab, librarySection: state.librarySection, detail });
        const params = new URLSearchParams();
        if (channelUrl) params.set("channelUrl", channelUrl);
        if (artistName) params.set("name", artistName);
        try {
            const resp = await fetch(`/api/artist?${params.toString()}`);
            if (resp.ok) {
                const profile = await resp.json();
                state.detail = { type: "artist", loading: false, name: profile.name, profile };
            } else {
                state.detail = { type: "artist", loading: false, name: artistName, error: "No se encontró el perfil del artista" };
            }
        } catch {
            state.detail = { type: "artist", loading: false, name: artistName, error: "Error de red al cargar perfil" };
        }
        state.history[state.historyIdx] = snapshotView();
        render();
    }

    async function openAlbumView(albumTitle, artistName, releaseUrl = null) {
        closeFullPlayer();
        const detail = { type: "album", loading: true, title: albumTitle, artist: artistName, tracks: [] };
        pushView({ tab: state.tab, librarySection: state.librarySection, detail });
        try {
            let tracks = [];
            if (releaseUrl) {
                const resp = await fetch(`/api/release?url=${encodeURIComponent(releaseUrl)}&artist=${encodeURIComponent(artistName)}&title=${encodeURIComponent(albumTitle)}`);
                if (resp.ok) tracks = await resp.json();
            } else {
                const q = albumTitle && albumTitle !== "YouTube" ? `${albumTitle} ${artistName}` : artistName;
                const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
                if (resp.ok) tracks = (await resp.json()).tracks || [];
            }
            state.detail = { type: "album", loading: false, title: albumTitle, artist: artistName, tracks };
        } catch {
            state.detail = { type: "album", loading: false, title: albumTitle, artist: artistName, tracks: [] };
        }
        state.history[state.historyIdx] = snapshotView();
        render();
    }

    // ---------- Playback Engine ----------
    function currentTrack() {
        return state.queue[state.queueIndex] || null;
    }

    function syncActiveTrackFlags() {
        const favUrls = new Set(state.library.favorites.map((t) => t.url));
        const dlUrls = new Set(state.library.downloads.map((t) => t.url));
        state.queue.forEach((t) => {
            if (t.online) {
                t.favorite = favUrls.has(t.url);
                t.downloaded = dlUrls.has(t.url);
            }
        });
        updatePlayerUi();
    }

    async function playQueue(tracks, startIndex = 0) {
        if (!tracks || !tracks.length) return;
        state.queue = tracks.map((t) => ({ ...t }));
        state.queueIndex = Math.max(0, Math.min(startIndex, state.queue.length - 1));
        await loadAndPlayCurrent();
    }

    async function loadAndPlayCurrent() {
        const track = currentTrack();
        if (!track) return;

        audio.src = track.online
            ? `/api/stream?url=${encodeURIComponent(track.url)}`
            : track.objectUrl;
        audio.load();
        try {
            await audio.play();
            state.isPlaying = true;
        } catch {
            state.isPlaying = false;
        }

        if (track.online) {
            fetch("/api/history", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(track)
            }).then((r) => (r.ok ? r.json() : null)).then((lib) => {
                if (lib) {
                    state.library = lib;
                    updateSidebar();
                }
            }).catch(() => {});
        }

        updateMediaSession(track);
        updatePlayerUi(true);
        loadLyricsForCurrent(true);
        render();
    }

    function togglePlayPause() {
        if (!currentTrack()) return;
        if (audio.paused) {
            audio.play().catch(() => {});
        } else {
            audio.pause();
        }
    }

    function playNext() {
        if (!state.queue.length) return;
        if (state.shuffle && state.queue.length > 1) {
            let nextIdx = state.queueIndex;
            while (nextIdx === state.queueIndex) {
                nextIdx = Math.floor(Math.random() * state.queue.length);
            }
            state.queueIndex = nextIdx;
        } else if (state.queueIndex < state.queue.length - 1) {
            state.queueIndex += 1;
        } else {
            state.queueIndex = 0;
        }
        loadAndPlayCurrent();
    }

    function playPrev() {
        if (!state.queue.length) return;
        if (audio.currentTime > 3) {
            audio.currentTime = 0;
            return;
        }
        state.queueIndex = state.queueIndex > 0 ? state.queueIndex - 1 : state.queue.length - 1;
        loadAndPlayCurrent();
    }

    function applyVolume() {
        audio.volume = state.muted ? 0 : state.volume;
        const slider = document.getElementById("pbVolumeSlider");
        if (slider) slider.value = Math.round((state.muted ? 0 : state.volume) * 100);
        const volIcon = document.getElementById("pbVolumeIcon");
        if (volIcon) {
            const eff = state.muted ? 0 : state.volume;
            if (eff === 0) {
                volIcon.innerHTML = `<path d="M11 5 6 9H2v6h4l5 4V5ZM22 9l-6 6m0-6 6 6"/>`;
            } else if (eff < 0.5) {
                volIcon.innerHTML = `<path d="M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7"/>`;
            } else {
                volIcon.innerHTML = `<path d="M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>`;
            }
        }
        localStorage.setItem("lumu_volume", String(state.volume));
    }

    function updateMediaSession(track) {
        if (!("mediaSession" in navigator)) return;
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artist,
            album: track.album || "Lumu",
            artwork: track.thumbnailUrl ? [{ src: track.thumbnailUrl, sizes: "512x512", type: "image/jpeg" }] : []
        });
        navigator.mediaSession.setActionHandler("play", () => audio.play());
        navigator.mediaSession.setActionHandler("pause", () => audio.pause());
        navigator.mediaSession.setActionHandler("previoustrack", playPrev);
        navigator.mediaSession.setActionHandler("nexttrack", playNext);
    }

    audio.addEventListener("play", () => {
        state.isPlaying = true;
        updatePlayerUi();
        render();
    });
    audio.addEventListener("pause", () => {
        state.isPlaying = false;
        updatePlayerUi();
        render();
    });
    audio.addEventListener("ended", playNext);
    audio.addEventListener("timeupdate", () => {
        const curMs = (audio.currentTime || 0) * 1000;
        const durMs = isFinite(audio.duration) ? audio.duration * 1000 : (currentTrack()?.durationMs || 0);

        const pbSlider = document.getElementById("pbSeekSlider");
        if (pbSlider && !pbSlider._dragging) {
            pbSlider.max = Math.max(1, Math.floor(durMs));
            pbSlider.value = Math.floor(curMs);
        }
        document.getElementById("pbCurrentTime").textContent = fmtDuration(curMs);
        document.getElementById("pbDurationTime").textContent = fmtDuration(durMs);

        const fpSlider = document.getElementById("fpSeekSlider");
        if (fpSlider && !fpSlider._dragging) {
            fpSlider.max = Math.max(1, Math.floor(durMs));
            fpSlider.value = Math.floor(curMs);
        }
        document.getElementById("fpCurrentTime").textContent = fmtDuration(curMs);
        document.getElementById("fpDurationTime").textContent = fmtDuration(durMs);

        if (state.lyricsData.syncedLines.length > 0) {
            updateActiveLyric(curMs);
        }
    });

    // ---------- Lyrics & Queue Panels (Synced across Right Drawer & Full Player) ----------
    async function loadLyricsForCurrent(force = false) {
        const track = currentTrack();
        if (!track) {
            renderSidePanels();
            return;
        }
        if (!force && state.lyricsData.forUrl === track.url) {
            renderSidePanels();
            return;
        }
        state.lyricsData = { forUrl: track.url, loading: true, syncedLines: [], plainLyrics: null, found: false };
        state.activeLyricIdx = -1;
        renderSidePanels();

        try {
            const dur = isFinite(audio.duration) ? Math.floor(audio.duration * 1000) : (track.durationMs || 0);
            const resp = await fetch(`/api/lyrics?title=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}&durationMs=${dur}`);
            if (resp.ok) {
                const data = await resp.json();
                state.lyricsData = {
                    forUrl: track.url,
                    loading: false,
                    syncedLines: data.syncedLines || [],
                    plainLyrics: data.plainLyrics || null,
                    found: data.found
                };
            } else {
                state.lyricsData.loading = false;
            }
        } catch {
            state.lyricsData.loading = false;
        }
        renderSidePanels();
    }

    function buildLyricsHtml() {
        const track = currentTrack();
        if (!track) {
            return `<div class="empty-state">Reproduce una canción para ver su letra sincronizada en tiempo real.</div>`;
        }
        if (state.lyricsData.loading) {
            return `<div class="empty-state">Buscando letra sincronizada...</div>`;
        }
        if (state.lyricsData.syncedLines.length > 0) {
            return `<div class="lyrics-list">` + state.lyricsData.syncedLines.map((line, i) => `
                <div class="lyric-line ${i === state.activeLyricIdx ? "active" : ""}" data-ts="${line.timestampMs}" data-idx="${i}">
                    ${esc(line.text)}
                </div>
            `).join("") + `</div>`;
        }
        if (state.lyricsData.plainLyrics) {
            return `<div style="white-space:pre-line;line-height:1.75;font-size:15px">${esc(state.lyricsData.plainLyrics)}</div>`;
        }
        return `<div class="empty-state">No se encontró letra para esta canción.<br><br><button class="primary-btn" data-retry-lyrics="1">Reintentar</button></div>`;
    }

    function buildQueueHtml() {
        if (!state.queue.length) {
            return `<div class="empty-state">La cola de reproducción está vacía.</div>`;
        }
        return state.queue.map((t, i) => `
            <div class="rp-queue-item ${i === state.queueIndex ? "active" : ""}" data-q-idx="${i}">
                <div class="rp-queue-thumb">${t.thumbnailUrl ? `<img src="${esc(t.thumbnailUrl)}" alt="">` : "♫"}</div>
                <div class="rp-queue-meta">
                    <div class="rp-queue-title">${esc(t.title)}</div>
                    <div class="rp-queue-artist">${esc(t.artist)}</div>
                </div>
                <span class="time-label">${fmtDuration(t.durationMs)}</span>
            </div>
        `).join("");
    }

    function bindSidePanelEvents(container) {
        container.querySelectorAll(".lyric-line").forEach((el) => {
            el.onclick = () => {
                audio.currentTime = Number(el.dataset.ts) / 1000;
            };
        });
        const retry = container.querySelector("[data-retry-lyrics]");
        if (retry) retry.onclick = () => loadLyricsForCurrent(true);
        container.querySelectorAll("[data-q-idx]").forEach((el) => {
            el.onclick = () => {
                state.queueIndex = Number(el.dataset.qIdx);
                loadAndPlayCurrent();
            };
        });
    }

    function renderSidePanels() {
        if (state.rightPanelOpen && rightPanelBody) {
            rightPanelBody.innerHTML = state.rightPanelTab === "lyrics" ? buildLyricsHtml() : buildQueueHtml();
            bindSidePanelEvents(rightPanelBody);
        }
        if (fpSideContent) {
            fpSideContent.innerHTML = state.fpSideTab === "lyrics" ? buildLyricsHtml() : buildQueueHtml();
            bindSidePanelEvents(fpSideContent);
        }
    }

    function updateActiveLyric(posMs) {
        const lines = state.lyricsData.syncedLines;
        let idx = -1;
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].timestampMs <= posMs) idx = i;
            else break;
        }
        if (idx === state.activeLyricIdx) return;
        state.activeLyricIdx = idx;

        [rightPanelBody, fpSideContent].forEach((container) => {
            if (!container) return;
            container.querySelectorAll(".lyric-line").forEach((el) => {
                const isCur = Number(el.dataset.idx) === idx;
                el.classList.toggle("active", isCur);
                if (isCur) {
                    el.scrollIntoView({ behavior: "smooth", block: "center" });
                }
            });
        });
    }

    // ---------- Player UI ----------
    function updatePlayerUi(resetMarquee = false) {
        const track = currentTrack();
        const iconPlay = state.isPlaying ? "❚❚" : "▶";
        document.getElementById("pbPlayBtn").textContent = iconPlay;
        document.getElementById("fpPlayBtn").textContent = iconPlay;

        if (!track) {
            document.getElementById("pbTitle").textContent = "Sin pista seleccionada";
            document.getElementById("pbArtistBtn").textContent = "Lumu Web";
            document.getElementById("pbArt").innerHTML = `<span class="music-glyph">♫</span>`;
            document.getElementById("pbFavBtn").classList.remove("active");
            return;
        }

        document.getElementById("pbArtistBtn").textContent = track.artist;
        document.getElementById("fpSubtitle").textContent = `${track.artist} • ${track.album || "YouTube"}`;
        document.getElementById("fpHeaderTitle").textContent = track.online ? "Reproduciendo Online" : "Reproduciendo Local";

        if (resetMarquee || document.getElementById("pbTitle").textContent !== track.title) {
            setupMarquee("pbTitleWrap", "pbTitle", track.title);
            setupMarquee("fpTitleWrap", "fpTitle", track.title);
        }

        const artHtml = track.thumbnailUrl
            ? `<img src="${esc(track.thumbnailUrl)}" alt="">`
            : `<span class="music-glyph">♫</span>`;
        document.getElementById("pbArt").innerHTML = artHtml;

        const fpCircle = document.getElementById("fpArtworkCircle");
        fpCircle.innerHTML = track.thumbnailUrl
            ? `<img src="${esc(track.thumbnailUrl)}" alt="">`
            : `<span class="music-glyph-lg">♫</span>`;
        fpCircle.classList.toggle("playing", state.isPlaying);

        document.getElementById("pbShuffleBtn").classList.toggle("active", state.shuffle);
        document.getElementById("fpShuffleBtn").classList.toggle("active", state.shuffle);

        const favActive = !!track.favorite;
        [document.getElementById("pbFavBtn"), document.getElementById("fpFavBtn")].forEach((btn) => {
            btn.classList.toggle("active", favActive);
            const path = btn.querySelector("path");
            if (path) path.setAttribute("fill", favActive ? "currentColor" : "none");
        });

        [document.getElementById("pbDownloadAction"), document.getElementById("fpDownloadAction")].forEach((el) => {
            if (!track.online) {
                el.classList.add("hidden");
            } else {
                el.classList.remove("hidden");
                el.innerHTML = track.downloaded
                    ? `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2m-1 0v14a1 1 0 0 1-1 1H10a1 1 0 0 1-1-1V6h6Z"/></svg><span>Eliminar descarga</span>`
                    : `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 19h16"/></svg><span>Descargar</span>`;
            }
        });

        const pbTimerBadge = document.getElementById("pbTimerBadge");
        const fpTimerBadge = document.getElementById("fpTimerBadge");
        if (state.sleepTimerMinutes != null) {
            pbTimerBadge.textContent = `${state.sleepTimerMinutes}m`;
            pbTimerBadge.classList.remove("hidden");
            fpTimerBadge.textContent = `Temporizador: ${state.sleepTimerMinutes}m`;
            fpTimerBadge.classList.remove("hidden");
            document.getElementById("pbTimerBtn").classList.add("active");
        } else {
            pbTimerBadge.classList.add("hidden");
            fpTimerBadge.classList.add("hidden");
            document.getElementById("pbTimerBtn").classList.remove("active");
        }
        renderSidePanels();
    }

    function openFullPlayer() {
        if (!currentTrack()) return;
        state.fullPlayerOpen = true;
        fullPlayerOverlay.classList.add("open");
        fullPlayerOverlay.setAttribute("aria-hidden", "false");
        setupMarquee("fpTitleWrap", "fpTitle", currentTrack().title);
        renderSidePanels();
    }

    function closeFullPlayer() {
        state.fullPlayerOpen = false;
        fullPlayerOverlay.classList.remove("open");
        fullPlayerOverlay.setAttribute("aria-hidden", "true");
        closeCredits();
    }

    function openCredits() {
        const track = currentTrack();
        if (!track) return;
        if (!state.fullPlayerOpen) openFullPlayer();
        fullPlayerBody.classList.add("blurred");
        creditsOverlay.classList.remove("hidden");
        document.getElementById("creditsBody").innerHTML = `
            <div class="credit-tile full">
                <div class="credit-label">Título</div>
                <div class="credit-value">${esc(track.title)}</div>
            </div>
            <div class="credits-grid">
                <div class="credit-tile"><div class="credit-label">Artista</div><div class="credit-value">${esc(track.artist)}</div></div>
                <div class="credit-tile"><div class="credit-label">Álbum</div><div class="credit-value">${esc(track.album || "YouTube")}</div></div>
                <div class="credit-tile"><div class="credit-label">Duración</div><div class="credit-value">${fmtDuration(track.durationMs)}</div></div>
                <div class="credit-tile"><div class="credit-label">Origen</div><div class="credit-value">${track.online ? (track.downloaded ? "Descargada (M4A)" : "Online YouTube") : "Archivo local"}</div></div>
                <div class="credit-tile full"><div class="credit-label">Fuente</div><div class="credit-value">${esc(track.url)}</div></div>
            </div>
        `;
    }

    function closeCredits() {
        fullPlayerBody.classList.remove("blurred");
        creditsOverlay.classList.add("hidden");
    }

    function setSleepTimer(minutes) {
        clearInterval(state.sleepTimerInterval);
        if (!minutes || minutes <= 0) {
            state.sleepTimerMinutes = null;
            showToast("Temporizador desactivado");
            updatePlayerUi();
            return;
        }
        state.sleepTimerMinutes = minutes;
        showToast(`Temporizador: ${minutes} min`);
        updatePlayerUi();
        state.sleepTimerInterval = setInterval(() => {
            state.sleepTimerMinutes -= 1;
            if (state.sleepTimerMinutes <= 0) {
                clearInterval(state.sleepTimerInterval);
                state.sleepTimerMinutes = null;
                audio.pause();
                showToast("Temporizador finalizado");
            }
            updatePlayerUi();
        }, 60_000);
    }

    // ---------- Modals ----------
    function showModal(html) {
        modalCard.innerHTML = html;
        modalBackdrop.classList.remove("hidden");
    }

    function closeModal() {
        modalBackdrop.classList.add("hidden");
    }

    function openTimerModal() {
        showModal(`
            <div class="modal-header">
                <h3>Temporizador de apagado</h3>
                <button class="icon-btn sm" id="closeModalBtn">✕</button>
            </div>
            <div class="settings-group" style="box-shadow:none">
                <div class="settings-row" data-min="15"><div class="settings-row-title">15 minutos</div></div>
                <div class="settings-row" data-min="30"><div class="settings-row-title">30 minutos</div></div>
                <div class="settings-row" id="customMinToggle"><div class="settings-row-title">Personalizada</div></div>
            </div>
            <div id="customMinBox" class="hidden" style="display:flex;gap:8px;align-items:center">
                <input type="number" min="1" max="360" id="customMinInput" class="text-input" placeholder="Minutos">
                <button class="primary-btn" id="applyCustomMinBtn">Activar</button>
            </div>
            ${state.sleepTimerMinutes ? `<button class="pill-btn" id="cancelTimerBtn" style="width:100%;margin-top:8px">Desactivar (${state.sleepTimerMinutes}m)</button>` : ""}
        `);
        document.getElementById("closeModalBtn").onclick = closeModal;
        modalCard.querySelectorAll("[data-min]").forEach((el) => {
            el.onclick = () => { setSleepTimer(Number(el.dataset.min)); closeModal(); };
        });
        document.getElementById("customMinToggle").onclick = () => {
            document.getElementById("customMinBox").classList.toggle("hidden");
        };
        document.getElementById("applyCustomMinBtn").onclick = () => {
            const v = Number(document.getElementById("customMinInput").value);
            if (v > 0) { setSleepTimer(v); closeModal(); }
        };
        const cancel = document.getElementById("cancelTimerBtn");
        if (cancel) cancel.onclick = () => { setSleepTimer(null); closeModal(); };
    }

    function openAddToPlaylistModal(track) {
        const listHtml = state.library.playlists.length
            ? state.library.playlists.map((pl) => `
                <div class="settings-row" data-pl="${esc(pl.id)}">
                    <div>
                        <div class="settings-row-title">${esc(pl.name)}</div>
                        <div class="settings-row-sub">${pl.tracks.length} canciones</div>
                    </div>
                </div>`).join("")
            : `<div class="empty-state">Aún no tienes playlists online. Crea una arriba.</div>`;

        showModal(`
            <div class="modal-header">
                <h3>Agregar a playlist</h3>
                <button class="icon-btn sm" id="closeModalBtn">✕</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
                <input type="text" id="newPlName" class="text-input" placeholder="Nueva playlist online...">
                <button class="primary-btn" id="createPlBtn">Crear</button>
            </div>
            <div class="settings-group" style="max-height:240px;overflow-y:auto;box-shadow:none">
                ${listHtml}
            </div>
        `);
        document.getElementById("closeModalBtn").onclick = closeModal;
        document.getElementById("createPlBtn").onclick = async () => {
            const name = document.getElementById("newPlName").value.trim();
            if (!name) return;
            const resp = await fetch("/api/playlists", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name })
            });
            if (resp.ok) {
                state.library = await resp.json();
                updateSidebar();
                openAddToPlaylistModal(track);
            }
        };
        modalCard.querySelectorAll("[data-pl]").forEach((el) => {
            el.onclick = async () => {
                const resp = await fetch(`/api/playlists/${encodeURIComponent(el.dataset.pl)}/tracks`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(track)
                });
                if (resp.ok) {
                    state.library = await resp.json();
                    showToast("Canción agregada a la playlist");
                    closeModal();
                    render();
                }
            };
        });
    }

    function openCreatePlaylistModal() {
        showModal(`
            <div class="modal-header">
                <h3>Nueva playlist online</h3>
                <button class="icon-btn sm" id="closeModalBtn">✕</button>
            </div>
            <input type="text" id="createPlInput" class="text-input" placeholder="Nombre de la playlist">
            <button class="primary-btn" id="saveNewPlBtn" style="width:100%;justify-content:center;margin-top:8px">Crear playlist</button>
        `);
        document.getElementById("closeModalBtn").onclick = closeModal;
        const input = document.getElementById("createPlInput");
        input.focus();
        const submit = async () => {
            const name = input.value.trim();
            if (!name) return;
            const resp = await fetch("/api/playlists", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name })
            });
            if (resp.ok) {
                state.library = await resp.json();
                showToast("Playlist creada");
                closeModal();
                render();
            }
        };
        document.getElementById("saveNewPlBtn").onclick = submit;
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    }

    // ---------- Desktop Track Table Component ----------
    function renderSongTable(tracks, listId, options = {}) {
        if (!tracks.length) {
            return `<div class="track-table"><div class="empty-state">${esc(options.emptyText || "Sin canciones todavía.")}</div></div>`;
        }
        const cur = currentTrack();
        const favUrls = new Set(state.library.favorites.map((t) => t.url));
        const dlUrls = new Set(state.library.downloads.map((t) => t.url));

        return `
            <div class="track-table" data-list="${listId}">
                <div class="track-table-head">
                    <span style="text-align:center">#</span>
                    <span>Título</span>
                    <span class="col-album">Álbum</span>
                    <span style="text-align:right">Duración</span>
                    <span style="text-align:right">Acciones</span>
                </div>
                <div class="song-list">
                    ${tracks.map((t, idx) => {
                        const isActive = cur && cur.url === t.url;
                        const isFav = t.online ? favUrls.has(t.url) : !!t.favorite;
                        const isDl = t.online ? dlUrls.has(t.url) : false;
                        return `
                            <div class="song-row ${isActive ? "active" : ""}" data-play-idx="${idx}">
                                <div class="song-num-cell">
                                    ${isActive && state.isPlaying
                                        ? `<div class="eq-bars"><span></span><span></span><span></span></div>`
                                        : `<span class="song-num-text">${idx + 1}</span><span class="song-num-play">▶</span>`}
                                </div>
                                <div class="song-main-cell">
                                    <div class="song-avatar">
                                        ${t.thumbnailUrl ? `<img src="${esc(t.thumbnailUrl)}" alt="">` : `♫`}
                                    </div>
                                    <div class="song-info">
                                        <div class="song-title">${esc(t.title)}</div>
                                        <div class="song-sub-line">
                                            ${isDl ? `<span title="Descargada">✓</span>` : ""}
                                            <span class="format-pill">${t.online ? "ONLINE" : esc((t.extension || "MP3").toUpperCase())}</span>
                                            <span>${esc(t.artist)}</span>
                                        </div>
                                    </div>
                                </div>
                                <div class="song-album-cell">${esc(t.album || "YouTube")}</div>
                                <div class="song-dur-cell">${fmtDuration(t.durationMs)}</div>
                                <div class="song-actions" onclick="event.stopPropagation()">
                                    <button class="icon-btn sm ${isFav ? "active" : ""}" data-fav-idx="${idx}" title="Favorito">${isFav ? "♥" : "♡"}</button>
                                    ${t.online ? `<button class="icon-btn sm" data-pl-idx="${idx}" title="Agregar a playlist">＋</button>` : ""}
                                    ${t.online ? `<button class="icon-btn sm" data-dl-idx="${idx}" title="${isDl ? "Eliminar descarga" : "Descargar"}">${isDl ? "🗑" : "⬇"}</button>` : ""}
                                    ${options.removablePlaylistId ? `<button class="icon-btn sm" data-rm-idx="${idx}" title="Quitar de playlist">✕</button>` : ""}
                                </div>
                            </div>
                        `;
                    }).join("")}
                </div>
            </div>
        `;
    }

    function bindSongTableEvents(container, tracks, options = {}) {
        container.querySelectorAll("[data-play-idx]").forEach((row) => {
            row.addEventListener("click", () => playQueue(tracks, Number(row.dataset.playIdx)));
        });
        container.querySelectorAll("[data-fav-idx]").forEach((btn) => {
            btn.addEventListener("click", () => toggleFavoriteTrack(tracks[Number(btn.dataset.favIdx)]));
        });
        container.querySelectorAll("[data-pl-idx]").forEach((btn) => {
            btn.addEventListener("click", () => openAddToPlaylistModal(tracks[Number(btn.dataset.plIdx)]));
        });
        container.querySelectorAll("[data-dl-idx]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const t = tracks[Number(btn.dataset.dlIdx)];
                const isDl = state.library.downloads.some((d) => d.url === t.url);
                if (isDl) deleteDownload(t); else downloadTrack(t);
            });
        });
        if (options.removablePlaylistId) {
            container.querySelectorAll("[data-rm-idx]").forEach((btn) => {
                btn.addEventListener("click", async () => {
                    const t = tracks[Number(btn.dataset.rmIdx)];
                    const resp = await fetch(`/api/playlists/${encodeURIComponent(options.removablePlaylistId)}/tracks?url=${encodeURIComponent(t.url)}`, { method: "DELETE" });
                    if (resp.ok) {
                        state.library = await resp.json();
                        state.detail.data = state.library.playlists.find((p) => p.id === options.removablePlaylistId) || state.detail.data;
                        render();
                    }
                });
            });
        }
    }

    // ---------- Screens ----------
    function renderHome() {
        const cur = currentTrack();
        const favCount = state.library.favorites.length;
        const plCount = state.library.playlists.length;

        mainContent.innerHTML = `<div class="content-container">
            <div class="hero-card">
                <div class="hero-left">
                    <div class="hero-cover ${cur ? "circle" : ""}">
                        ${cur?.thumbnailUrl ? `<img src="${esc(cur.thumbnailUrl)}" alt="">` : "♫"}
                    </div>
                    <div class="hero-info">
                        <div class="hero-eyebrow">${cur ? "Sonando ahora en Lumu" : "Bienvenido a Lumu Web"}</div>
                        <h2>${cur ? esc(cur.title) : "Tu música online y local en escritorio"}</h2>
                        <p>${cur ? esc(`${cur.artist} • ${cur.album || "YouTube"}`) : "Explora YouTube en vivo, letras sincronizadas, artistas y tu biblioteca sin límites."}</p>
                    </div>
                </div>
                <div class="hero-actions">
                    <button class="pill-btn white" id="heroMainBtn">${cur ? (state.isPlaying ? "❚❚ Pausar" : "▶ Continuar") : "⌕ Explorar"}</button>
                    ${cur ? `<button class="pill-btn glass" id="heroOpenFullBtn">⤢ Pantalla completa</button>` : ""}
                </div>
            </div>

            <div class="section-title">Accesos rápidos</div>
            <div class="bento-grid">
                <div class="bento-tile accent" id="bentoFavs">
                    <div><div class="bento-tile-title">Favoritas</div><div class="bento-tile-sub">${favCount} canciones</div></div>
                    <div class="bento-tile-icon">♥</div>
                </div>
                <div class="bento-tile slate" id="bentoPlaylists">
                    <div><div class="bento-tile-title">Playlists</div><div class="bento-tile-sub">${plCount} online</div></div>
                    <div class="bento-tile-icon">♬</div>
                </div>
                <div class="bento-tile blue" id="bentoDownloads">
                    <div><div class="bento-tile-title">Descargas</div><div class="bento-tile-sub">${state.library.downloads.length} guardadas</div></div>
                    <div class="bento-tile-icon">⬇</div>
                </div>
                <div class="bento-tile teal" id="bentoMix">
                    <div><div class="bento-tile-title">Mix Aleatorio</div><div class="bento-tile-sub">Reproducir ya</div></div>
                    <div class="bento-tile-icon">⇄</div>
                </div>
            </div>

            ${state.library.favoriteAlbums.length ? `
                <div class="section-title">Álbumes favoritos</div>
                <div class="mosaic-grid">
                    ${state.library.favoriteAlbums.slice(0, 8).map((a, i) => `
                        <div class="mosaic-card" data-home-alb="${i}">
                            <div class="mosaic-art">${a.thumbnailUrl ? `<img src="${esc(a.thumbnailUrl)}" alt="">` : "💿"}</div>
                            <div class="mosaic-body">
                                <div class="mosaic-name">${esc(a.title)}</div>
                                <div class="mosaic-sub">${esc(a.artistName)}</div>
                            </div>
                        </div>`).join("")}
                </div>` : ""}

            ${state.library.favoriteArtists.length ? `
                <div class="section-title">Artistas favoritos</div>
                <div class="mosaic-grid">
                    ${state.library.favoriteArtists.slice(0, 8).map((a, i) => `
                        <div class="mosaic-card artist-mosaic" data-home-art="${i}">
                            <div class="artist-avatar">${a.avatarUrl ? `<img src="${esc(a.avatarUrl)}" alt="">` : "👤"}</div>
                            <div class="mosaic-name">${esc(a.name)}</div>
                            <div class="mosaic-sub">Artista</div>
                        </div>`).join("")}
                </div>` : ""}

            <div class="section-title">Reproducidas recientemente</div>
            <div id="homeRecentWrap">${renderSongTable(state.library.recentlyPlayed, "recent", { emptyText: "Aún no has reproducido canciones online. Usa la barra de búsqueda superior para empezar." })}</div>
        </div>`;

        document.getElementById("heroMainBtn").onclick = () => {
            if (cur) togglePlayPause(); else { globalSearchInput.focus(); pushView({ tab: "search" }); }
        };
        const openFull = document.getElementById("heroOpenFullBtn");
        if (openFull) openFull.onclick = openFullPlayer;

        document.getElementById("bentoFavs").onclick = () => pushView({ tab: "library", librarySection: "favorites" });
        document.getElementById("bentoPlaylists").onclick = () => pushView({ tab: "library", librarySection: "playlists" });
        document.getElementById("bentoDownloads").onclick = () => pushView({ tab: "library", librarySection: "downloads" });
        document.getElementById("bentoMix").onclick = () => {
            const pool = state.library.favorites.length ? state.library.favorites : state.library.recentlyPlayed;
            if (pool.length) playQueue([...pool].sort(() => Math.random() - 0.5), 0);
            else { globalSearchInput.focus(); pushView({ tab: "search" }); }
        };
        mainContent.querySelectorAll("[data-home-alb]").forEach((el) => {
            el.onclick = () => {
                const a = state.library.favoriteAlbums[Number(el.dataset.homeAlb)];
                openAlbumView(a.title, a.artistName, a.url);
            };
        });
        mainContent.querySelectorAll("[data-home-art]").forEach((el) => {
            el.onclick = () => {
                const a = state.library.favoriteArtists[Number(el.dataset.homeArt)];
                openArtistProfile(a.channelUrl, a.name);
            };
        });
        bindSongTableEvents(document.getElementById("homeRecentWrap"), state.library.recentlyPlayed);
    }

    function renderLibrary() {
        const sections = [
            { id: "favorites", label: "Canciones" },
            { id: "playlists", label: "Playlists" },
            { id: "artists", label: "Artistas" },
            { id: "albums", label: "Álbumes" },
            { id: "downloads", label: "Descargas" },
            { id: "local", label: "Local" }
        ];

        mainContent.innerHTML = `<div class="content-container">
            <div class="screen-header">
                <div class="screen-header-left">
                    <div class="screen-title">Biblioteca</div>
                    <span class="badge ${state.isOnlineMode ? "" : "muted"}">${state.isOnlineMode ? "Online" : "Offline"}</span>
                </div>
            </div>
            <div class="toolbar-row">
                <div class="chip-row">
                    ${sections.map((s) => `<button class="chip ${state.librarySection === s.id ? "active" : ""}" data-sec="${s.id}">${s.label}</button>`).join("")}
                </div>
            </div>
            <div id="libraryBody"></div>
        </div>`;

        mainContent.querySelectorAll("[data-sec]").forEach((btn) => {
            btn.onclick = () => pushView({ tab: "library", librarySection: btn.dataset.sec });
        });

        const body = document.getElementById("libraryBody");
        if (state.librarySection === "favorites") {
            const favs = state.library.favorites;
            body.innerHTML = `
                <div class="hero-card">
                    <div class="hero-left">
                        <div class="hero-cover">♥</div>
                        <div class="hero-info">
                            <div class="hero-eyebrow">Colección</div>
                            <h2>Canciones Favoritas</h2>
                            <p>Tu música online marcada con corazón</p>
                            <div class="hero-tags"><span>${favs.length} pistas</span><span class="hero-tag">ONLINE</span></div>
                        </div>
                    </div>
                    <div class="hero-actions">
                        <button class="pill-btn glass" id="favShuffleBtn" ${favs.length ? "" : "disabled"}>⇄ Aleatorio</button>
                        <button class="pill-btn white" id="favPlayBtn" ${favs.length ? "" : "disabled"}>▶ Reproducir</button>
                    </div>
                </div>
                <div class="settings-group">
                    <label class="settings-row">
                        <div>
                            <div class="settings-row-title">⬇ Descargar automáticamente favoritas</div>
                            <div class="settings-row-sub">Descarga tus canciones favoritas al ingresar a esta lista</div>
                        </div>
                        <span class="switch">
                            <input type="checkbox" id="autoDlSwitch" ${state.autoDownloadFavorites ? "checked" : ""}>
                            <span class="switch-slider"></span>
                        </span>
                    </label>
                </div>
                <div id="favListWrap">${renderSongTable(favs, "favs", { emptyText: "Aún no tienes canciones favoritas." })}</div>
            `;
            document.getElementById("favShuffleBtn").onclick = () => playQueue([...favs].sort(() => Math.random() - 0.5), 0);
            document.getElementById("favPlayBtn").onclick = () => playQueue(favs, 0);
            document.getElementById("autoDlSwitch").onchange = (e) => {
                state.autoDownloadFavorites = e.target.checked;
                localStorage.setItem("lumu_auto_dl_favs", JSON.stringify(state.autoDownloadFavorites));
                if (state.autoDownloadFavorites) autoDownloadPendingFavorites();
            };
            bindSongTableEvents(document.getElementById("favListWrap"), favs);
            if (state.autoDownloadFavorites && favs.some((f) => !f.downloaded)) {
                autoDownloadPendingFavorites();
            }
        } else if (state.librarySection === "playlists") {
            const pls = state.library.playlists;
            body.innerHTML = `
                <div class="toolbar-row">
                    <div class="screen-subtitle">${pls.length} playlists online</div>
                    <button class="primary-btn" id="newPlOpenBtn">＋ Nueva playlist</button>
                </div>
                ${pls.length ? `<div class="mosaic-grid">${pls.map((pl, idx) => `
                    <div class="mosaic-card" data-open-pl="${idx}">
                        <div class="mosaic-art" style="background:linear-gradient(135deg, ${idx % 2 === 0 ? "var(--accent-start), var(--accent-end)" : "var(--slate), var(--slate-alt)"})">♬</div>
                        <button class="card-corner-btn" data-del-pl="${esc(pl.id)}" title="Eliminar">🗑</button>
                        <div class="mosaic-body">
                            <div class="mosaic-name">${esc(pl.name)}</div>
                            <div class="mosaic-sub">${pl.tracks.length} canciones</div>
                        </div>
                    </div>`).join("")}</div>` : `<div class="track-table"><div class="empty-state">No tienes playlists online todavía.</div></div>`}
            `;
            document.getElementById("newPlOpenBtn").onclick = openCreatePlaylistModal;
            body.querySelectorAll("[data-open-pl]").forEach((el) => {
                el.onclick = () => pushView({
                    tab: "library",
                    librarySection: "playlists",
                    detail: { type: "playlist", data: pls[Number(el.dataset.openPl)] }
                });
            });
            body.querySelectorAll("[data-del-pl]").forEach((btn) => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const resp = await fetch(`/api/playlists/${encodeURIComponent(btn.dataset.delPl)}`, { method: "DELETE" });
                    if (resp.ok) {
                        state.library = await resp.json();
                        showToast("Playlist eliminada");
                        render();
                    }
                };
            });
        } else if (state.librarySection === "artists") {
            const arts = state.library.favoriteArtists;
            body.innerHTML = arts.length ? `<div class="mosaic-grid">${arts.map((a, i) => `
                <div class="mosaic-card artist-mosaic" data-open-art="${i}">
                    <button class="card-corner-btn" data-unfav-art="${i}" title="Quitar de favoritos">♥</button>
                    <div class="artist-avatar">${a.avatarUrl ? `<img src="${esc(a.avatarUrl)}" alt="">` : "👤"}</div>
                    <div class="mosaic-name">${esc(a.name)}</div>
                    <div class="mosaic-sub">Ver perfil</div>
                </div>`).join("")}</div>` : `<div class="track-table"><div class="empty-state">Aún no tienes artistas favoritos.</div></div>`;
            body.querySelectorAll("[data-open-art]").forEach((el) => {
                el.onclick = () => {
                    const a = arts[Number(el.dataset.openArt)];
                    openArtistProfile(a.channelUrl, a.name);
                };
            });
            body.querySelectorAll("[data-unfav-art]").forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    toggleFavoriteArtist(arts[Number(btn.dataset.unfavArt)]);
                };
            });
        } else if (state.librarySection === "albums") {
            const albs = state.library.favoriteAlbums;
            body.innerHTML = albs.length ? `<div class="mosaic-grid">${albs.map((a, i) => `
                <div class="mosaic-card" data-open-alb="${i}">
                    <div class="mosaic-art">${a.thumbnailUrl ? `<img src="${esc(a.thumbnailUrl)}" alt="">` : "💿"}</div>
                    <button class="card-corner-btn" data-unfav-alb="${i}" title="Quitar de favoritos">♥</button>
                    <div class="mosaic-body">
                        <div class="mosaic-name">${esc(a.title)}</div>
                        <div class="mosaic-sub">${esc(a.artistName)}</div>
                    </div>
                </div>`).join("")}</div>` : `<div class="track-table"><div class="empty-state">Aún no tienes álbumes favoritos. Abre el perfil de un artista y marca sus álbumes con ♥.</div></div>`;
            body.querySelectorAll("[data-open-alb]").forEach((el) => {
                el.onclick = () => {
                    const a = albs[Number(el.dataset.openAlb)];
                    openAlbumView(a.title, a.artistName, a.url);
                };
            });
            body.querySelectorAll("[data-unfav-alb]").forEach((btn) => {
                btn.onclick = (e) => {
                    e.stopPropagation();
                    toggleFavoriteAlbum(albs[Number(btn.dataset.unfavAlb)]);
                };
            });
        } else if (state.librarySection === "downloads") {
            const dls = state.library.downloads;
            body.innerHTML = `
                <div class="hero-card">
                    <div class="hero-left">
                        <div class="hero-cover">⬇</div>
                        <div class="hero-info">
                            <div class="hero-eyebrow">Almacenamiento local del servidor</div>
                            <h2>Descargas</h2>
                            <p>Música guardada en M4A para reproducción instantánea</p>
                            <div class="hero-tags"><span>${dls.length} pistas</span><span class="hero-tag">OFFLINE</span></div>
                        </div>
                    </div>
                    <div class="hero-actions">
                        <button class="pill-btn glass" id="dlShuffleBtn" ${dls.length ? "" : "disabled"}>⇄ Aleatorio</button>
                        <button class="pill-btn white" id="dlPlayBtn" ${dls.length ? "" : "disabled"}>▶ Reproducir</button>
                    </div>
                </div>
                <div id="dlListWrap">${renderSongTable(dls, "dls", { emptyText: "Aún no tienes descargas." })}</div>
            `;
            document.getElementById("dlShuffleBtn").onclick = () => playQueue([...dls].sort(() => Math.random() - 0.5), 0);
            document.getElementById("dlPlayBtn").onclick = () => playQueue(dls, 0);
            bindSongTableEvents(document.getElementById("dlListWrap"), dls);
        } else if (state.librarySection === "local") {
            const sorted = sortTracks(state.localTracks, state.localSort.option, state.localSort.dir);
            body.innerHTML = `
                <div class="hero-card">
                    <div class="hero-left">
                        <div class="hero-cover">💻</div>
                        <div class="hero-info">
                            <div class="hero-eyebrow">Desde tu PC</div>
                            <h2>Música Local</h2>
                            <p>Archivos MP3 y FLAC cargados directamente en tu navegador</p>
                            <div class="hero-tags"><span>${sorted.length} pistas</span><span class="hero-tag">MP3</span><span class="hero-tag">FLAC</span></div>
                        </div>
                    </div>
                    <div class="hero-actions">
                        <button class="pill-btn glass" id="pickLocalFilesBtn">＋ Cargar MP3 / FLAC</button>
                        <button class="pill-btn glass" id="locShuffleBtn" ${sorted.length ? "" : "disabled"}>⇄ Aleatorio</button>
                        <button class="pill-btn white" id="locPlayBtn" ${sorted.length ? "" : "disabled"}>▶ Reproducir</button>
                    </div>
                </div>
                <div class="toolbar-row">
                    <div class="chip-row">
                        <button class="chip ${state.localSort.option === "alpha" ? "active" : ""}" id="sortAlphaBtn">Alfabético</button>
                        <button class="chip ${state.localSort.option === "date" ? "active" : ""}" id="sortDateBtn">Fecha de modificación</button>
                        <button class="chip" id="sortDirBtn">${state.localSort.dir === "asc" ? "↑ Ascendente" : "↓ Descendente"}</button>
                    </div>
                </div>
                <div id="locListWrap">${renderSongTable(sorted, "local", { emptyText: "Haz clic en \"Cargar MP3 / FLAC\" para reproducir música almacenada en tu PC." })}</div>
            `;
            document.getElementById("pickLocalFilesBtn").onclick = () => localFilesInput.click();
            document.getElementById("locShuffleBtn").onclick = () => playQueue([...sorted].sort(() => Math.random() - 0.5), 0);
            document.getElementById("locPlayBtn").onclick = () => playQueue(sorted, 0);
            document.getElementById("sortAlphaBtn").onclick = () => { state.localSort.option = "alpha"; renderLibrary(); };
            document.getElementById("sortDateBtn").onclick = () => { state.localSort.option = "date"; renderLibrary(); };
            document.getElementById("sortDirBtn").onclick = () => {
                state.localSort.dir = state.localSort.dir === "asc" ? "desc" : "asc";
                renderLibrary();
            };
            bindSongTableEvents(document.getElementById("locListWrap"), sorted);
        }
    }

    function sortTracks(list, option, dir) {
        const copy = [...list];
        copy.sort((a, b) => {
            const cmp = option === "date"
                ? (a.dateAdded || 0) - (b.dateAdded || 0)
                : a.title.toLowerCase().localeCompare(b.title.toLowerCase());
            return dir === "asc" ? cmp : -cmp;
        });
        return copy;
    }

    function renderSearch() {
        mainContent.innerHTML = `<div class="content-container">
            <div class="screen-header">
                <div>
                    <div class="screen-title">${state.isOnlineMode ? "Buscador Online" : "Buscador Local"}</div>
                    <div class="screen-subtitle">${state.searchQuery ? `Resultados para "${esc(state.searchQuery)}"` : "Escribe en la barra superior para buscar al instante"}</div>
                </div>
            </div>
            <div id="searchBody"></div>
        </div>`;
        renderSearchBodyOnly();
    }

    function renderSearchBodyOnly() {
        const body = document.getElementById("searchBody");
        if (!body) return;
        const q = state.searchQuery.trim().toLowerCase();
        const localMatches = q
            ? state.localTracks.filter((t) =>
                t.title.toLowerCase().includes(q) ||
                t.artist.toLowerCase().includes(q) ||
                (t.extension || "").toLowerCase() === q)
            : state.localTracks;

        if (!state.isOnlineMode) {
            body.innerHTML = renderSongTable(localMatches, "search-local", { emptyText: "Sin resultados locales." });
            bindSongTableEvents(body, localMatches);
            return;
        }

        let html = `<div class="section-title">☁ Resultados de YouTube</div>`;
        if (state.searching) {
            html += `<div class="track-table"><div class="empty-state">Buscando en YouTube...</div></div>`;
        } else if (!state.searchResults.tracks.length && !state.searchResults.artists.length) {
            html += `<div class="track-table"><div class="empty-state">${q ? "No se encontraron resultados en YouTube." : "Escribe cualquier canción o artista en la barra superior para buscar en tiempo real."}</div></div>`;
        } else {
            if (state.searchResults.artists.length) {
                html += `<div class="mosaic-grid" style="margin-bottom:20px">${state.searchResults.artists.map((a, i) => `
                    <div class="mosaic-card artist-mosaic" data-s-art="${i}">
                        <div class="artist-avatar">${a.avatarUrl ? `<img src="${esc(a.avatarUrl)}" alt="">` : "👤"}</div>
                        <div class="mosaic-name">${esc(a.name)}</div>
                        <div class="mosaic-sub">Canal / Artista</div>
                    </div>`).join("")}</div>`;
            }
            html += `<div id="searchOnlineSongs">${renderSongTable(state.searchResults.tracks, "search-online")}</div>`;
        }

        if (q) {
            html += `<div class="section-title">💻 Resultados locales</div>`;
            html += `<div id="searchLocalSongs">${renderSongTable(localMatches, "search-local", { emptyText: "No hay archivos locales con ese nombre." })}</div>`;
        }

        body.innerHTML = html;
        body.querySelectorAll("[data-s-art]").forEach((el) => {
            el.onclick = () => {
                const a = state.searchResults.artists[Number(el.dataset.sArt)];
                openArtistProfile(a.channelUrl, a.name);
            };
        });
        const onlineWrap = document.getElementById("searchOnlineSongs");
        if (onlineWrap) bindSongTableEvents(onlineWrap, state.searchResults.tracks);
        const localWrap = document.getElementById("searchLocalSongs");
        if (localWrap) bindSongTableEvents(localWrap, localMatches);
    }

    function renderSettings() {
        const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
        const followSystem = state.themeMode === "system";
        const isDark = state.themeMode === "dark" || (followSystem && prefersDark);

        mainContent.innerHTML = `<div class="content-container">
            <div class="screen-header">
                <div>
                    <div class="screen-title">Ajustes</div>
                    <div class="screen-subtitle">Personaliza Lumu Web para tu escritorio</div>
                </div>
            </div>

            <div class="settings-grid">
                <div>
                    <div class="settings-group">
                        <label class="settings-row">
                            <div>
                                <div class="settings-row-title">☁ Modo Online</div>
                                <div class="settings-row-sub">${state.isOnlineMode ? "Activado: búsqueda y audio en vivo desde YouTube" : "Desactivado: solo archivos locales"}</div>
                            </div>
                            <span class="switch">
                                <input type="checkbox" id="swOnline" ${state.isOnlineMode ? "checked" : ""}>
                                <span class="switch-slider"></span>
                            </span>
                        </label>
                        <label class="settings-row">
                            <div>
                                <div class="settings-row-title">◐ Tema del sistema</div>
                                <div class="settings-row-sub">Sincronizar automáticamente con el tema de tu PC</div>
                            </div>
                            <span class="switch">
                                <input type="checkbox" id="swSysTheme" ${followSystem ? "checked" : ""}>
                                <span class="switch-slider"></span>
                            </span>
                        </label>
                        <label class="settings-row">
                            <div>
                                <div class="settings-row-title">☾ Modo oscuro</div>
                                <div class="settings-row-sub">${followSystem ? "Controlado por el sistema" : (isDark ? "Tema oscuro activo" : "Tema claro activo")}</div>
                            </div>
                            <span class="switch">
                                <input type="checkbox" id="swDark" ${isDark ? "checked" : ""}>
                                <span class="switch-slider"></span>
                            </span>
                        </label>
                    </div>

                    <div class="settings-group">
                        <div class="settings-row" id="aboutToggleRow">
                            <div>
                                <div class="settings-row-title">ℹ Acerca de la app</div>
                                <div class="settings-row-sub">Lumu Web v1.0.0 • Lucio Dev</div>
                            </div>
                            <span>${state.aboutExpanded ? "▲" : "▼"}</span>
                        </div>
                        <div class="expandable-content ${state.aboutExpanded ? "" : "hidden"}">
                            <div class="about-line"><span>Aplicación</span><strong>Lumu Web (Desktop Edition)</strong></div>
                            <div class="about-line"><span>Versión actual</span><strong>1.0.0</strong></div>
                            <div class="about-line"><span>Desarrollador</span><strong>Lucio Dev</strong></div>
                            <div class="about-line"><span>Backend</span><strong>Java / Spring Boot 4 + NewPipe</strong></div>
                            <div class="about-line"><span>Letras</span><strong>LRCLIB sincronizadas (LRC)</strong></div>
                            <div class="about-line"><span>Formatos locales</span><strong>MP3 y FLAC</strong></div>
                        </div>
                    </div>
                </div>

                <div class="settings-group">
                    <div class="settings-row" style="cursor:default">
                        <div>
                            <div class="settings-row-title">⌨ Atajos de teclado para PC</div>
                            <div class="settings-row-sub">Controla Lumu sin despegar las manos del teclado</div>
                        </div>
                    </div>
                    <div class="expandable-content">
                        <div class="about-line"><span>Reproducir / Pausar</span><span class="shortcut-kbd">Espacio</span></div>
                        <div class="about-line"><span>Adelantar / Retroceder 5s</span><span class="shortcut-kbd">← / →</span></div>
                        <div class="about-line"><span>Canción anterior / siguiente</span><span class="shortcut-kbd">Shift + ← / →</span></div>
                        <div class="about-line"><span>Subir / Bajar volumen</span><span class="shortcut-kbd">↑ / ↓</span></div>
                        <div class="about-line"><span>Silenciar audio</span><span class="shortcut-kbd">M</span></div>
                        <div class="about-line"><span>Abrir/cerrar panel de letras</span><span class="shortcut-kbd">L</span></div>
                        <div class="about-line"><span>Reproductor pantalla completa</span><span class="shortcut-kbd">F</span></div>
                        <div class="about-line"><span>Enfocar buscador global</span><span class="shortcut-kbd">/</span></div>
                    </div>
                </div>
            </div>
        </div>`;

        document.getElementById("swOnline").onchange = (e) => {
            state.isOnlineMode = e.target.checked;
            localStorage.setItem("lumu_online_mode", JSON.stringify(state.isOnlineMode));
            showToast(state.isOnlineMode ? "Modo Online activado" : "Modo Offline activado");
            updateSidebar();
            renderSettings();
        };
        document.getElementById("swSysTheme").onchange = (e) => {
            state.themeMode = e.target.checked ? "system" : (prefersDark ? "dark" : "light");
            localStorage.setItem("lumu_theme_mode", state.themeMode);
            applyTheme();
            renderSettings();
        };
        document.getElementById("swDark").onchange = (e) => {
            state.themeMode = e.target.checked ? "dark" : "light";
            localStorage.setItem("lumu_theme_mode", state.themeMode);
            applyTheme();
            renderSettings();
        };
        document.getElementById("aboutToggleRow").onclick = () => {
            state.aboutExpanded = !state.aboutExpanded;
            renderSettings();
        };
    }

    function renderDetail() {
        const d = state.detail;
        if (d.type === "settings") {
            renderSettings();
            return;
        }
        if (d.type === "playlist") {
            const pl = state.library.playlists.find((p) => p.id === d.data.id) || d.data;
            mainContent.innerHTML = `<div class="content-container">
                <div class="hero-card">
                    <div class="hero-left">
                        <div class="hero-cover">♬</div>
                        <div class="hero-info">
                            <div class="hero-eyebrow">Playlist Online</div>
                            <h2>${esc(pl.name)}</h2>
                            <div class="hero-tags"><span>${pl.tracks.length} pistas</span><span class="hero-tag">ONLINE</span></div>
                        </div>
                    </div>
                    <div class="hero-actions">
                        <button class="pill-btn glass" id="dlPlAllBtn" ${pl.tracks.length ? "" : "disabled"}>⬇ Descargar todo</button>
                        <button class="pill-btn glass" id="plShufBtn" ${pl.tracks.length ? "" : "disabled"}>⇄ Aleatorio</button>
                        <button class="pill-btn white" id="plPlayBtn" ${pl.tracks.length ? "" : "disabled"}>▶ Reproducir</button>
                    </div>
                </div>
                <div id="plSongsWrap">${renderSongTable(pl.tracks, "pl-detail", { removablePlaylistId: pl.id, emptyText: "Playlist vacía. Agrega canciones desde el buscador." })}</div>
            </div>`;
            document.getElementById("plShufBtn").onclick = () => playQueue([...pl.tracks].sort(() => Math.random() - 0.5), 0);
            document.getElementById("plPlayBtn").onclick = () => playQueue(pl.tracks, 0);
            document.getElementById("dlPlAllBtn").onclick = async () => {
                for (const t of pl.tracks) {
                    if (!state.library.downloads.some((x) => x.url === t.url)) {
                        await downloadTrack(t);
                    }
                }
            };
            bindSongTableEvents(document.getElementById("plSongsWrap"), pl.tracks, { removablePlaylistId: pl.id });
            return;
        }
        if (d.type === "artist") {
            const p = d.profile;
            const isFavArt = p && state.library.favoriteArtists.some((a) => a.channelUrl === p.channelUrl);
            const favAlbSet = new Set(state.library.favoriteAlbums.map((a) => a.url));
            mainContent.innerHTML = `<div class="content-container">
                ${d.loading ? `<div class="track-table"><div class="empty-state">Cargando perfil de ${esc(d.name)}...</div></div>` : d.error ? `<div class="track-table"><div class="empty-state">${esc(d.error)}</div></div>` : `
                    <div class="hero-card">
                        <div class="hero-left">
                            <div class="hero-cover circle">
                                ${p.avatarUrl ? `<img src="${esc(p.avatarUrl)}" alt="">` : "👤"}
                            </div>
                            <div class="hero-info">
                                <div class="hero-eyebrow">Perfil de Artista</div>
                                <h2>${esc(p.name)}</h2>
                                <p>${p.songs.length} canciones${p.releases.length ? ` • ${p.releases.length} álbumes y EPs` : ""}</p>
                            </div>
                        </div>
                        <div class="hero-actions">
                            <button class="pill-btn glass" id="favArtBtn">${isFavArt ? "♥ En favoritos" : "♡ Seguir artista"}</button>
                            ${p.songs.length ? `<button class="pill-btn white" id="playArtistAllBtn">▶ Reproducir todo</button>` : ""}
                        </div>
                    </div>
                    ${p.releases.length ? `
                        <div class="section-title">Álbumes, EPs y Playlists</div>
                        <div class="mosaic-grid">${p.releases.map((r, i) => `
                            <div class="mosaic-card" data-rel-open="${i}">
                                <div class="mosaic-art">${r.thumbnailUrl ? `<img src="${esc(r.thumbnailUrl)}" alt="">` : "💿"}</div>
                                <button class="card-corner-btn" data-rel-fav="${i}" title="Álbum favorito">${favAlbSet.has(r.url) ? "♥" : "♡"}</button>
                                <div class="mosaic-body">
                                    <div class="mosaic-name">${esc(r.title)}</div>
                                    <div class="mosaic-sub">${r.streamCount > 0 ? `${r.streamCount} pistas` : "Lanzamiento"}</div>
                                </div>
                            </div>`).join("")}</div>` : ""}
                    <div class="section-title">Canciones publicadas</div>
                    <div id="artistSongsWrap">${renderSongTable(p.songs, "artist-songs")}</div>
                `}
            </div>`;
            if (p) {
                document.getElementById("favArtBtn").onclick = () => toggleFavoriteArtist({
                    channelUrl: p.channelUrl, name: p.name, avatarUrl: p.avatarUrl
                });
                const playAll = document.getElementById("playArtistAllBtn");
                if (playAll) playAll.onclick = () => playQueue(p.songs, 0);
                mainContent.querySelectorAll("[data-rel-open]").forEach((el) => {
                    el.onclick = () => {
                        const r = p.releases[Number(el.dataset.relOpen)];
                        openAlbumView(r.title, p.name, r.url);
                    };
                });
                mainContent.querySelectorAll("[data-rel-fav]").forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        toggleFavoriteAlbum(p.releases[Number(btn.dataset.relFav)]);
                    };
                });
                bindSongTableEvents(document.getElementById("artistSongsWrap"), p.songs);
            }
            return;
        }
        if (d.type === "album") {
            mainContent.innerHTML = `<div class="content-container">
                <div class="hero-card">
                    <div class="hero-left">
                        <div class="hero-cover">💿</div>
                        <div class="hero-info">
                            <div class="hero-eyebrow">Álbum / Lanzamiento</div>
                            <h2>${esc(d.title)}</h2>
                            <p>${esc(d.artist)} • ${d.tracks.length} pistas</p>
                        </div>
                    </div>
                    <div class="hero-actions">
                        ${d.tracks.length ? `<button class="pill-btn glass" id="albShufBtn">⇄ Aleatorio</button>` : ""}
                        ${d.tracks.length ? `<button class="pill-btn white" id="playAlbAllBtn">▶ Reproducir</button>` : ""}
                    </div>
                </div>
                ${d.loading ? `<div class="track-table"><div class="empty-state">Cargando pistas del álbum...</div></div>` : `<div id="albSongsWrap">${renderSongTable(d.tracks, "alb-songs", { emptyText: "No se encontraron pistas para este álbum." })}</div>`}
            </div>`;
            const shuf = document.getElementById("albShufBtn");
            if (shuf) shuf.onclick = () => playQueue([...d.tracks].sort(() => Math.random() - 0.5), 0);
            const btn = document.getElementById("playAlbAllBtn");
            if (btn) btn.onclick = () => playQueue(d.tracks, 0);
            const wrap = document.getElementById("albSongsWrap");
            if (wrap) bindSongTableEvents(wrap, d.tracks);
        }
    }

    function render() {
        updateSidebar();
        if (state.detail) {
            renderDetail();
        } else if (state.tab === "home") {
            renderHome();
        } else if (state.tab === "library") {
            renderLibrary();
        } else {
            renderSearch();
        }
        renderSidePanels();
    }

    // ---------- Global Menu Actions ----------
    function handleMenuAction(action) {
        const t = currentTrack();
        if (!t) return;
        if (action === "artist") openArtistProfile(null, t.artist);
        else if (action === "album") openAlbumView(t.album || "YouTube", t.artist);
        else if (action === "credits") openCredits();
        else if (action === "timer") openTimerModal();
        else if (action === "download" && t.online) {
            if (t.downloaded) deleteDownload(t); else downloadTrack(t);
        }
    }

    // ---------- Event Wiring ----------
    document.getElementById("brandHomeBtn").onclick = () => pushView({ tab: "home" });
    document.querySelectorAll("[data-nav]").forEach((btn) => {
        btn.onclick = () => pushView({ tab: btn.dataset.nav });
    });
    document.querySelectorAll("[data-lib]").forEach((btn) => {
        btn.onclick = () => pushView({ tab: "library", librarySection: btn.dataset.lib });
    });
    document.getElementById("sidebarNewPlBtn").onclick = openCreatePlaylistModal;
    document.getElementById("sidebarLoadLocalBtn").onclick = () => localFilesInput.click();
    document.getElementById("sidebarSettingsBtn").onclick = () => pushView({ tab: state.tab, detail: { type: "settings" } });
    document.getElementById("topbarSettingsBtn").onclick = () => pushView({ tab: state.tab, detail: { type: "settings" } });

    document.getElementById("navBackBtn").onclick = goBack;
    document.getElementById("navForwardBtn").onclick = goForward;

    document.getElementById("quickThemeBtn").onclick = () => {
        const isDarkNow = document.documentElement.getAttribute("data-theme") === "dark";
        state.themeMode = isDarkNow ? "light" : "dark";
        localStorage.setItem("lumu_theme_mode", state.themeMode);
        applyTheme();
        if (state.detail?.type === "settings") renderSettings();
    };

    document.getElementById("toggleRightPanelBtn").onclick = () => toggleRightPanel();
    document.getElementById("closeRightPanelBtn").onclick = () => {
        state.rightPanelOpen = false;
        applyRightPanelState();
    };
    document.querySelectorAll("[data-rp]").forEach((btn) => {
        btn.onclick = () => {
            state.rightPanelTab = btn.dataset.rp;
            applyRightPanelState();
            if (state.rightPanelTab === "lyrics" && currentTrack()) loadLyricsForCurrent(false);
        };
    });
    document.querySelectorAll("[data-fp-side]").forEach((btn) => {
        btn.onclick = () => {
            state.fpSideTab = btn.dataset.fpSide;
            document.querySelectorAll("[data-fp-side]").forEach((b) => b.classList.toggle("active", b.dataset.fpSide === state.fpSideTab));
            renderSidePanels();
        };
    });

    // Mobile/Narrow Sidebar toggle
    document.getElementById("mobileMenuBtn").onclick = () => {
        sidebar.classList.add("mobile-open");
        sidebarBackdrop.classList.remove("hidden");
    };
    sidebarBackdrop.onclick = closeMobileSidebar;

    // Global Search Bar (instant live search from anywhere)
    globalSearchInput.addEventListener("input", (e) => {
        state.searchQuery = e.target.value;
        globalSearchClear.classList.toggle("hidden", !state.searchQuery);
        if (state.tab !== "search" || state.detail) {
            pushView({ tab: "search" });
        }
        clearTimeout(searchDebounce);
        if (!state.searchQuery.trim()) {
            state.searchResults = { tracks: [], artists: [] };
            state.searching = false;
            renderSearch();
            return;
        }
        if (state.isOnlineMode && state.searchQuery.trim().length >= 2) {
            searchDebounce = setTimeout(() => runOnlineSearch(state.searchQuery), 420);
        } else {
            renderSearchBodyOnly();
        }
    });
    globalSearchClear.onclick = () => {
        state.searchQuery = "";
        globalSearchInput.value = "";
        globalSearchClear.classList.add("hidden");
        state.searchResults = { tracks: [], artists: [] };
        renderSearch();
        globalSearchInput.focus();
    };

    // Player Bar Controls
    document.getElementById("pbOpenFullBtn").onclick = openFullPlayer;
    document.getElementById("pbExpandBtn").onclick = openFullPlayer;
    document.getElementById("pbArtistBtn").onclick = () => {
        const t = currentTrack();
        if (t && t.online) openArtistProfile(null, t.artist);
    };
    document.getElementById("pbPlayBtn").onclick = togglePlayPause;
    document.getElementById("pbPrevBtn").onclick = playPrev;
    document.getElementById("pbNextBtn").onclick = playNext;
    document.getElementById("pbShuffleBtn").onclick = () => { state.shuffle = !state.shuffle; updatePlayerUi(); };
    document.getElementById("pbFavBtn").onclick = () => { const t = currentTrack(); if (t) toggleFavoriteTrack(t); };
    document.getElementById("pbTimerBtn").onclick = openTimerModal;
    document.getElementById("pbLyricsBtn").onclick = () => toggleRightPanel("lyrics");
    document.getElementById("pbQueueBtn").onclick = () => toggleRightPanel("queue");

    const pbVolumeSlider = document.getElementById("pbVolumeSlider");
    pbVolumeSlider.addEventListener("input", (e) => {
        state.volume = Number(e.target.value) / 100;
        state.muted = state.volume === 0;
        applyVolume();
    });
    document.getElementById("pbMuteBtn").onclick = () => {
        state.muted = !state.muted;
        if (!state.muted && state.volume === 0) state.volume = 0.5;
        applyVolume();
    };

    // Full-Screen Player Controls
    document.getElementById("fpBackBtn").onclick = closeFullPlayer;
    document.getElementById("fpPlayBtn").onclick = togglePlayPause;
    document.getElementById("fpPrevBtn").onclick = playPrev;
    document.getElementById("fpNextBtn").onclick = playNext;
    document.getElementById("fpShuffleBtn").onclick = () => { state.shuffle = !state.shuffle; updatePlayerUi(); };
    document.getElementById("fpFavBtn").onclick = () => { const t = currentTrack(); if (t) toggleFavoriteTrack(t); };

    // Dropdown Menus (Player Bar + Full Player)
    const pbMenu = document.getElementById("pbMenu");
    const fpMenu = document.getElementById("fpMenu");
    document.getElementById("pbMenuBtn").onclick = (e) => {
        e.stopPropagation();
        fpMenu.classList.add("hidden");
        pbMenu.classList.toggle("hidden");
    };
    document.getElementById("fpMenuBtn").onclick = (e) => {
        e.stopPropagation();
        pbMenu.classList.add("hidden");
        fpMenu.classList.toggle("hidden");
    };
    document.addEventListener("click", () => {
        pbMenu.classList.add("hidden");
        fpMenu.classList.add("hidden");
    });
    document.querySelectorAll("[data-menu]").forEach((btn) => {
        btn.onclick = () => handleMenuAction(btn.dataset.menu);
    });

    document.getElementById("closeCreditsBtn").onclick = closeCredits;
    creditsOverlay.onclick = closeCredits;
    modalBackdrop.onclick = closeModal;

    // Seek Sliders
    ["pbSeekSlider", "fpSeekSlider"].forEach((id) => {
        const sl = document.getElementById(id);
        sl.addEventListener("input", () => { sl._dragging = true; });
        sl.addEventListener("change", () => {
            sl._dragging = false;
            audio.currentTime = Number(sl.value) / 1000;
        });
    });

    // PC Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
        const tag = (e.target.tagName || "").toLowerCase();
        const typing = tag === "input" || tag === "textarea" || e.target.isContentEditable;
        if (e.key === "Escape") {
            closeModal();
            if (!creditsOverlay.classList.contains("hidden")) closeCredits();
            else if (state.fullPlayerOpen) closeFullPlayer();
            return;
        }
        if (typing) return;

        if (e.key === "/") {
            e.preventDefault();
            globalSearchInput.focus();
            globalSearchInput.select();
        } else if (e.code === "Space") {
            e.preventDefault();
            togglePlayPause();
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            if (e.shiftKey || e.ctrlKey) playNext();
            else if (isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            if (e.shiftKey || e.ctrlKey) playPrev();
            else audio.currentTime = Math.max(0, audio.currentTime - 5);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            state.muted = false;
            state.volume = Math.min(1, +(state.volume + 0.05).toFixed(2));
            applyVolume();
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            state.volume = Math.max(0, +(state.volume - 0.05).toFixed(2));
            state.muted = state.volume === 0;
            applyVolume();
        } else if (e.key.toLowerCase() === "m") {
            state.muted = !state.muted;
            applyVolume();
        } else if (e.key.toLowerCase() === "l") {
            toggleRightPanel("lyrics");
        } else if (e.key.toLowerCase() === "f") {
            if (state.fullPlayerOpen) closeFullPlayer(); else openFullPlayer();
        }
    });

    // Local MP3 / FLAC File Picker
    localFilesInput.addEventListener("change", (e) => {
        const files = Array.from(e.target.files || []);
        let added = 0;
        for (const f of files) {
            const ext = (f.name.split(".").pop() || "mp3").toLowerCase();
            if (ext !== "mp3" && ext !== "flac") continue;
            const url = URL.createObjectURL(f);
            state.localTracks.push({
                id: `loc_${Date.now()}_${Math.random()}`,
                url,
                objectUrl: url,
                title: f.name.replace(/\.[^.]+$/, ""),
                artist: "Archivo local",
                album: "Local",
                durationMs: 0,
                extension: ext,
                thumbnailUrl: null,
                online: false,
                favorite: false,
                downloaded: false,
                dateAdded: f.lastModified || Date.now()
            });
            added += 1;
        }
        localFilesInput.value = "";
        if (added > 0) {
            showToast(`${added} archivo(s) local(es) cargados`);
            pushView({ tab: "library", librarySection: "local" });
        }
    });

    // Init
    applyTheme();
    applyVolume();
    applyRightPanelState();
    pushView({ tab: "home" });
    fetchLibrary();
})();
