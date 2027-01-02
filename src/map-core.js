// ==========================================
// [Module 2/10] src/map-core.js
// MapLibre GL 初始化、6 種底圖切換、車輛補間動畫、動態縮放、文字 viewport 轉正、WebGL 自救、視角控制、語音佇列與雙層語音預警引擎
// ==========================================

// --- 1. 初始化 MapLibre GL 向量／圖磚旋轉地圖（預設採用 Google 地圖，支援 6 種免費免 Key 圖層隨時切換、localStorage 記憶偏好，向量圖層強制路名永遠水平 viewport） ---
const MAP_LAYER_STORAGE_KEY = 'selectedMapLayer';

function buildRasterMapStyle(tileUrl, layerTitle, attributionText = '© Google', maxZoom = 19, styleKey = 'default') {
    const safeKey = String(styleKey || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
    const sourceId = `custom-raster-tiles-${safeKey}`;
    const layerId = `custom-raster-base-layer-${safeKey}`;
    const sourceDef = {
        type: 'raster',
        tiles: [tileUrl],
        tileSize: 256,
        attribution: attributionText
    };
    if (typeof maxZoom === 'number') {
        sourceDef.maxzoom = maxZoom;
    }
    return {
        version: 8,
        name: layerTitle,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: {
            [sourceId]: sourceDef
        },
        layers: [
            {
                id: layerId,
                type: 'raster',
                source: sourceId,
                minzoom: 0,
                maxzoom: 22
            }
        ]
    };
}

const MAP_LAYER_PRESETS = [
    {
        id: 'google_roadmap',
        name: 'Google 地圖（預設）',
        shortName: 'Google 地圖',
        desc: 'Google 標準街道地圖',
        icon: '🗺️',
        isVector: false,
        pureChineseOverride: false,
        getStyle: () => buildRasterMapStyle(
            'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
            'Google 地圖（預設）',
            '© Google',
            20,
            'google_roadmap'
        )
    },
    {
        id: 'google_hybrid',
        name: 'Google 衛星混合',
        shortName: 'Google 衛星',
        desc: 'Google 衛星實景＋道路門牌標記',
        icon: '🛰️',
        isVector: false,
        pureChineseOverride: false,
        getStyle: () => buildRasterMapStyle(
            'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
            'Google 衛星混合',
            '© Google',
            20,
            'google_hybrid'
        )
    },
    {
        id: 'nlsc_emap',
        name: '門牌詳細（國土測繪）',
        shortName: '門牌詳細',
        desc: '內政部國土測繪通用電子地圖',
        icon: '🏠',
        isVector: false,
        pureChineseOverride: false,
        getStyle: () => buildRasterMapStyle(
            'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
            '門牌詳細（國土測繪）',
            '© 內政部國土測繪中心 NLSC',
            19,
            'nlsc_emap'
        )
    },
    {
        id: 'voyager',
        name: '清爽向量（路名轉正）',
        shortName: '清爽向量',
        desc: 'Carto Voyager 向量（路名永遠水平）',
        icon: '🌤️',
        isVector: true,
        pureChineseOverride: false,
        getStyle: () => 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json'
    },
    {
        id: 'positron',
        name: '極簡灰白（路名轉正）',
        shortName: '極簡灰白',
        desc: 'OpenFreeMap 極簡向量（路名永遠水平）',
        icon: '⚪',
        isVector: true,
        pureChineseOverride: true,
        getStyle: () => 'https://tiles.openfreemap.org/styles/positron'
    },
    {
        id: 'liberty',
        name: '標準立體（路名轉正）',
        shortName: '標準立體',
        desc: 'OpenFreeMap 立體向量（路名永遠水平）',
        icon: '🏙️',
        isVector: true,
        pureChineseOverride: true,
        getStyle: () => 'https://tiles.openfreemap.org/styles/liberty'
    }
];

function getSavedMapLayerPreset() {
    try {
        const savedId = localStorage.getItem(MAP_LAYER_STORAGE_KEY);
        if (savedId) {
            const found = MAP_LAYER_PRESETS.find(item => item.id === savedId);
            if (found) return found;
        }
    } catch (e) {}
    return MAP_LAYER_PRESETS[0]; // 未設定時一律預設載入 Google 地圖
}

let currentMapLayerPreset = getSavedMapLayerPreset();

const PURE_CHINESE_TEXT_FIELD = [
    'coalesce',
    ['get', 'name:zh-Hant'],
    ['get', 'name:zh'],
    ['get', 'name:nonlatin'],
    ['get', 'name']
];

// 記錄最後一次繪製的路線 GeoJSON 資料，確保切換任何底圖樣式 (map.setStyle) 後自動無縫重繪所有自訂路線圖層
let cachedBgRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedFutureSilentRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedFutureMusicRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedSilentRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedMusicRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedRibbonArrowsGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedUTurnBadgeGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedInactiveDayBranchGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedCalloutLinesGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedBrushStrokesGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedBrushDraftGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedFurnitureOwnRouteGeoJSON = { type: 'FeatureCollection', features: [] };
let cachedFurnitureManualDraftGeoJSON = { type: 'FeatureCollection', features: [] };

// 📌 路線註記／備忘圖層顯示開關（預設開啟；控制預覽與導航模式下的畫筆記號、自訂插釘與引線備忘框）
let showRouteAnnotationsLayer = localStorage.getItem('yingge_show_route_annotations_v1') !== 'false';

function isRouteAnnotationsVisible() {
    if (typeof isUserFeatureAllowed === 'function' && !isUserFeatureAllowed('routeAnnotations')) {
        return false;
    }
    return Boolean(showRouteAnnotationsLayer);
}

function toggleRouteAnnotationsVisibility() {
    showRouteAnnotationsLayer = !showRouteAnnotationsLayer;
    try {
        localStorage.setItem('yingge_show_route_annotations_v1', showRouteAnnotationsLayer ? 'true' : 'false');
    } catch (e) {}
    const activeRoute = (typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null)
        || (Array.isArray(savedRoutes) && selectedRouteIdx >= 0 ? savedRoutes[selectedRouteIdx] : null);
    if (activeRoute) {
        refreshCurrentRouteMarkers(activeRoute);
    } else {
        if (typeof updateRouteBrushStrokesLayer === 'function') updateRouteBrushStrokesLayer(null);
        if (typeof updateCalloutLeaderLines === 'function') updateCalloutLeaderLines(null);
    }
    if (typeof renderMapLayerMenuOptions === 'function') {
        renderMapLayerMenuOptions();
    }
    if (typeof showNavAlert === 'function') {
        showNavAlert(
            showRouteAnnotationsLayer ? '📌' : '🙈',
            showRouteAnnotationsLayer ? '已顯示路線畫筆記號、自訂插釘與備忘' : '已隱藏路線畫筆記號、自訂插釘與備忘',
            showRouteAnnotationsLayer ? 'bg-indigo-600' : 'bg-slate-700'
        );
    }
}
window.isRouteAnnotationsVisible = isRouteAnnotationsVisible;
window.toggleRouteAnnotationsVisibility = toggleRouteAnnotationsVisibility;

// 記錄外部模組綁定於 map.on(...) 與 map.getCanvasContainer().addEventListener(...) 的監聽器，
// 確保 WebGL Context Lost 真正重建 MapLibre 實例（map.remove() + new maplibregl.Map()）後自動無損重放所有互動與圖層同步事件
const recordedExternalMapOnListeners = [];
const recordedCanvasContainerListeners = [];
let isInternalMapBinding = false;
let hasBoundGlobalViewportResizeGuards = false;

function installMapInstanceListenerRecorder(targetMap) {
    if (!targetMap || targetMap.__listenerRecorderInstalled) return;
    targetMap.__listenerRecorderInstalled = true;

    const origOn = targetMap.on.bind(targetMap);
    const origOff = targetMap.off.bind(targetMap);

    targetMap.on = function patchedMapOn(type, layerOrListener, maybeListener) {
        if (!isInternalMapBinding && typeof type === 'string' && type !== 'load') {
            recordedExternalMapOnListeners.push({
                type,
                layerId: typeof layerOrListener === 'string' ? layerOrListener : null,
                listener: typeof layerOrListener === 'function' ? layerOrListener : maybeListener
            });
        }
        return maybeListener !== undefined
            ? origOn(type, layerOrListener, maybeListener)
            : origOn(type, layerOrListener);
    };

    targetMap.off = function patchedMapOff(type, layerOrListener, maybeListener) {
        const targetListener = typeof layerOrListener === 'function' ? layerOrListener : maybeListener;
        const targetLayer = typeof layerOrListener === 'string' ? layerOrListener : null;
        for (let i = recordedExternalMapOnListeners.length - 1; i >= 0; i--) {
            const entry = recordedExternalMapOnListeners[i];
            if (entry.type === type && entry.layerId === targetLayer && entry.listener === targetListener) {
                recordedExternalMapOnListeners.splice(i, 1);
            }
        }
        return maybeListener !== undefined
            ? origOff(type, layerOrListener, maybeListener)
            : origOff(type, layerOrListener);
    };

    const canvasContainer = targetMap.getCanvasContainer?.();
    if (canvasContainer && !canvasContainer.__listenerRecorderInstalled) {
        canvasContainer.__listenerRecorderInstalled = true;
        const origAdd = canvasContainer.addEventListener.bind(canvasContainer);
        const origRemove = canvasContainer.removeEventListener.bind(canvasContainer);

        canvasContainer.addEventListener = function patchedCanvasAdd(type, listener, options) {
            if (!isInternalMapBinding && typeof type === 'string' && typeof listener === 'function') {
                const exists = recordedCanvasContainerListeners.some(
                    entry => entry.type === type && entry.listener === listener
                );
                if (!exists) {
                    recordedCanvasContainerListeners.push({ type, listener, options });
                }
            }
            return origAdd(type, listener, options);
        };

        canvasContainer.removeEventListener = function patchedCanvasRemove(type, listener, options) {
            for (let i = recordedCanvasContainerListeners.length - 1; i >= 0; i--) {
                const entry = recordedCanvasContainerListeners[i];
                if (entry.type === type && entry.listener === listener) {
                    recordedCanvasContainerListeners.splice(i, 1);
                }
            }
            return origRemove(type, listener, options);
        };
    }
}

function replayExternalListenersToMapInstance(targetMap) {
    if (!targetMap) return;
    isInternalMapBinding = true;
    try {
        recordedExternalMapOnListeners.forEach(entry => {
            if (!entry || !entry.type || typeof entry.listener !== 'function') return;
            try {
                if (entry.layerId) {
                    targetMap.on(entry.type, entry.layerId, entry.listener);
                } else {
                    targetMap.on(entry.type, entry.listener);
                }
            } catch (e) {}
        });
        const canvasContainer = targetMap.getCanvasContainer?.();
        if (canvasContainer) {
            recordedCanvasContainerListeners.forEach(entry => {
                if (!entry || !entry.type || typeof entry.listener !== 'function') return;
                try {
                    canvasContainer.addEventListener(entry.type, entry.listener, entry.options);
                } catch (e) {}
            });
        }
    } finally {
        isInternalMapBinding = false;
    }
}

function bindCoreMapInstanceListeners(targetMap) {
    if (!targetMap) return;
    isInternalMapBinding = true;
    try {
        // 攔截 MapLibre GL 背景圖磚／字型請求瞬斷或取消時的預設 console.error，避免離線或切換視窗時拋出未處理的 Failed to fetch
        targetMap.on('error', (e) => {
            const errMsg = String(e?.error?.message || e?.message || '');
            if (
                errMsg.includes('Failed to fetch') ||
                errMsg.includes('AbortError') ||
                errMsg.includes('Load failed') ||
                errMsg.includes('NetworkError')
            ) {
                return;
            }
            console.warn('[MapLibre Warning]', errMsg || e);
        });

        targetMap.on('zoom', updateMapMarkersZoomScale);
        targetMap.on('load', updateMapMarkersZoomScale);

        targetMap.on('rotate', () => {
            const activeHeading = (typeof vehicleVisualHeading === 'number' && !isNaN(vehicleVisualHeading))
                ? vehicleVisualHeading
                : currentHeading;
            window.syncCarHeading?.(activeHeading, map ? map.getBearing() : 0);
            window.syncAllFleetMarkersHeading?.(true);
        });

        targetMap.on('style.load', () => {
            restoreCustomLayersAndAlignmentAfterStyleLoad();
        });

        // 🧭 跟隨中拖曳／縮放僅暫停自動置中 3 秒（離屏 3 秒後平滑吸回車輛），不再自動切換成「自由看」
        ['dragstart', 'touchstart', 'zoomstart', 'rotatestart', 'pitchstart'].forEach(evt => {
            targetMap.on(evt, (e) => {
                if (e.originalEvent) pauseCameraFollowTemporarily(false);
            });
        });
        targetMap.on('wheel', (e) => {
            if (e.originalEvent) pauseCameraFollowTemporarily(true);
        });
        ['dragend', 'touchend', 'touchcancel', 'zoomend', 'rotateend', 'pitchend'].forEach(evt => {
            targetMap.on(evt, (e) => {
                if (e.originalEvent || isTemporarilyPanning) scheduleCameraFollowAutoResume();
            });
        });
    } finally {
        isInternalMapBinding = false;
    }
}

let mapInstanceCreatedAt = Date.now();
let map = new maplibregl.Map({
    container: 'map',
    style: currentMapLayerPreset.getStyle(),
    center: [121.346, 24.954],
    zoom: 16, maxZoom: 21, bearing: 0, pitch: 0, dragRotate: true, touchZoomRotate: true
});
installMapInstanceListenerRecorder(map);
bindCoreMapInstanceListeners(map);

function updateMapMarkersZoomScale() {
    if (!map) return;
    const currentZoom = map.getZoom();
    const mapEl = map.getContainer();
    if (!mapEl) return;

    // 1. ⚠️ 警告膠囊、🎵 音樂開關與黃色引線備忘框：依 zoom 等比例縮小（下限 0.55 倍）
    const rawScale = Math.max(0.55, Math.min(1, Math.pow(1.25, currentZoom - 15.5)));
    mapEl.style.setProperty('--map-pin-scale', rawScale.toFixed(3));

    // 1.5 📸 測速照相標記：依 zoom 動態放大／縮小（下限 0.55 倍、上限 1.35 倍）
    const speedCamScale = Math.max(0.55, Math.min(1.35, Math.pow(1.22, currentZoom - 15.5)));
    mapEl.style.setProperty('--speed-cam-scale', speedCamScale.toFixed(3));

    // 2. 🏢 社區大樓三段式隨 zoom 變形 (zoom < 14.2 遠景小圓點 / 14.2~15.6 中景 0.65x 水滴無標籤 / >= 15.6 近景完整顯示)
    let tierClass = 'zoom-tier-near';
    if (currentZoom < 14.2) {
        tierClass = 'zoom-tier-far';
    } else if (currentZoom < 15.6) {
        tierClass = 'zoom-tier-mid';
    }
    if (!mapEl.classList.contains(tierClass)) {
        mapEl.classList.remove('zoom-tier-far', 'zoom-tier-mid', 'zoom-tier-near');
        mapEl.classList.add(tierClass);
    }
}
updateMapMarkersZoomScale();

setTimeout(() => { if (map) { map.resize(); updateMapMarkersZoomScale(); } }, 500);
window.addEventListener('resize', () => { if (map) map.resize(); });

if (typeof injectCarAnimations === 'function') {
    injectCarAnimations();
}

const puckEl = document.createElement('div');
puckEl.id = 'my-puck';
puckEl.className = 'nav-puck my-car-marker';
puckEl.style.cursor = 'pointer';
puckEl.style.pointerEvents = 'auto';
puckEl.title = '點擊切換車款';

let isMyVehicleMovingAnim = false;
let vehicleMarker = null;
let lastRecordedSpeedKmh = 0;
let vehicleAnimFrameId = null;
let vehicleVisualLngLat = [...lastKnownLngLat];
let vehicleVisualHeading = currentHeading;

function renderMyVehicleCarSvg() {
    if (typeof getCarSvg === 'function' && typeof getMyCarType === 'function') {
        puckEl.innerHTML = getCarSvg(getMyCarType(), isMyVehicleMovingAnim);
    }
    const svgEl = puckEl.querySelector('svg');
    if (svgEl) {
        svgEl.style.width = '100%';
        svgEl.style.height = '100%';
        svgEl.style.display = 'block';
    }
    window.syncCarMovingState?.(isMyVehicleMovingAnim);
    const activeHeading = (typeof vehicleVisualHeading === 'number' && !isNaN(vehicleVisualHeading))
        ? vehicleVisualHeading
        : currentHeading;
    const currentBearing = (typeof map !== 'undefined' && map && typeof map.getBearing === 'function')
        ? map.getBearing()
        : 0;
    window.syncCarHeading?.(activeHeading, currentBearing);
}

function setMyVehicleMovingState(isMoving) {
    const nextState = Boolean(isMoving);
    isMyVehicleMovingAnim = nextState;
    const animSvg = puckEl.querySelector('.vehicle-anim');
    if (animSvg) {
        animSvg.classList.toggle('is-moving', nextState);
    }
    window.syncCarMovingState?.(nextState);
}

renderMyVehicleCarSvg();

// 🚗 確保本機車輛標記永遠已建立、可見且掛載於目前最新的 MapLibre map 實例上（防止實例重建或冷啟動競態導致車輛消失）
function ensureVehicleMarkerOnMap(lngLatOverride = null, headingOverride = null) {
    if (!map) return null;
    const targetLngLat = (Array.isArray(lngLatOverride) && lngLatOverride.length >= 2 && Number.isFinite(lngLatOverride[0]) && Number.isFinite(lngLatOverride[1]))
        ? [lngLatOverride[0], lngLatOverride[1]]
        : ((Array.isArray(vehicleVisualLngLat) && vehicleVisualLngLat.length >= 2 && Number.isFinite(vehicleVisualLngLat[0]) && Number.isFinite(vehicleVisualLngLat[1]))
            ? [vehicleVisualLngLat[0], vehicleVisualLngLat[1]]
            : ((Array.isArray(lastKnownLngLat) && lastKnownLngLat.length >= 2) ? [lastKnownLngLat[0], lastKnownLngLat[1]] : [121.346, 24.954]));
    const targetHeading = (typeof headingOverride === 'number' && !isNaN(headingOverride))
        ? headingOverride
        : ((typeof vehicleVisualHeading === 'number' && !isNaN(vehicleVisualHeading)) ? vehicleVisualHeading : currentHeading);

    if (!puckEl.innerHTML || !puckEl.innerHTML.trim()) {
        renderMyVehicleCarSvg();
    }
    puckEl.style.display = 'flex';
    puckEl.style.opacity = '1';
    puckEl.style.visibility = 'visible';
    puckEl.style.zIndex = '35';

    if (!vehicleMarker) {
        vehicleMarker = new maplibregl.Marker({ element: puckEl, rotationAlignment: 'viewport', pitchAlignment: 'viewport' })
            .setLngLat(targetLngLat)
            .setRotation(0)
            .addTo(map);
        vehicleMarker.setRotation = function (headingDeg) {
            const h = (typeof headingDeg === 'number' && !isNaN(headingDeg)) ? headingDeg : currentHeading;
            window.syncCarHeading?.(h, map ? map.getBearing() : 0);
            return this;
        };
    } else {
        const el = vehicleMarker.getElement?.();
        if (!el || !el.isConnected || vehicleMarker._map !== map) {
            try { vehicleMarker.addTo(map); } catch (e) {}
        }
        try { vehicleMarker.setLngLat(targetLngLat); } catch (e) {}
    }

    vehicleVisualLngLat = [...targetLngLat];
    vehicleVisualHeading = targetHeading;
    window.syncCarHeading?.(targetHeading, map ? map.getBearing() : 0);
    return vehicleMarker;
}

// 頁面初始化即掛載車輛標記，不等候 map.once('load')，避免冷啟動或前景重建競態導致 vehicleMarker 為 null
ensureVehicleMarkerOnMap();

// 🚗 點擊自己車輛 Marker 彈出橫向「換車選單」（選單內動態展示烏龜划水與千陽號破浪）
function closeCarModelPickerMenu() {
    const overlay = document.getElementById('carModelPickerOverlay');
    if (overlay) overlay.classList.add('hidden');
}

function openCarModelPickerMenu() {
    if (typeof window.CAR_MODELS !== 'object' || !window.CAR_MODELS) return;
    if (typeof injectCarAnimations === 'function') injectCarAnimations();

    let overlay = document.getElementById('carModelPickerOverlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'carModelPickerOverlay';
        overlay.className = 'fixed inset-0 z-[100001] bg-black/45 backdrop-blur-[2px] flex items-end justify-center pb-24 px-3 pointer-events-auto';
        overlay.innerHTML = `
            <div id="carModelPickerSheet" class="w-full max-w-md bg-white/95 backdrop-blur-md rounded-3xl shadow-2xl border-2 border-amber-300 p-3.5">
                <div class="flex items-center justify-between mb-2.5 px-1">
                    <div class="flex items-center gap-1.5">
                        <span class="text-base">🚗</span>
                        <span class="text-sm font-black text-slate-900">切換專屬車款</span>
                        <span class="text-[10px] font-bold text-slate-400">全車隊雷達同步顯示</span>
                    </div>
                    <button type="button" id="btnCloseCarModelPicker" class="w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center active:scale-90">
                        <i class="fa-solid fa-xmark text-xs"></i>
                    </button>
                </div>
                <div id="carModelPickerList" class="flex items-stretch gap-2.5 overflow-x-auto pb-1.5 pt-0.5 px-0.5 snap-x"></div>
            </div>
        `;
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeCarModelPickerMenu();
        });
        document.body.appendChild(overlay);
        overlay.querySelector('#btnCloseCarModelPicker')?.addEventListener('click', (e) => {
            e.stopPropagation();
            closeCarModelPickerMenu();
        });
    }

    const listEl = overlay.querySelector('#carModelPickerList');
    const currentId = typeof getMyCarType === 'function' ? getMyCarType() : 'garbage_yellow';
    if (listEl) {
        listEl.innerHTML = '';
        Object.values(window.CAR_MODELS).forEach(model => {
            const isSelected = model.id === currentId;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = isSelected
                ? 'flex-shrink-0 w-[86px] snap-center flex flex-col items-center justify-between gap-1.5 p-2 rounded-2xl bg-amber-50 border-2 border-amber-500 shadow-md active:scale-95 transition-all'
                : 'flex-shrink-0 w-[86px] snap-center flex flex-col items-center justify-between gap-1.5 p-2 rounded-2xl bg-slate-50 hover:bg-slate-100 border border-slate-200 active:scale-95 transition-all';
            btn.innerHTML = `
                <div class="w-12 h-16 flex items-center justify-center pointer-events-none">
                    ${getCarSvg(model.id, true)}
                </div>
                <div class="text-[11px] font-black leading-tight text-center ${isSelected ? 'text-amber-800' : 'text-slate-700'} truncate w-full">${model.name}</div>
            `;
            const previewSvg = btn.querySelector('svg');
            if (previewSvg) {
                previewSvg.style.width = '100%';
                previewSvg.style.height = '100%';
            }
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (typeof setMyCarType === 'function') setMyCarType(model.id);
                renderMyVehicleCarSvg();
                ensureVehicleMarkerOnMap();
                try { navigator.vibrate?.(25); } catch (_) {}
                if (typeof window.broadcastRadarNow === 'function') {
                    window.broadcastRadarNow({ reason: 'carTypeChange' });
                }
                closeCarModelPickerMenu();
                if (typeof showMapRefreshToast === 'function') {
                    showMapRefreshToast(`🚗 已切換為「${model.name}」並同步車隊雷達`, 2000);
                }
            });
            listEl.appendChild(btn);
        });
    }

    overlay.classList.remove('hidden');
}

puckEl.addEventListener('click', (e) => {
    e.stopPropagation();
    openCarModelPickerMenu();
});

window.setMyVehicleMovingState = setMyVehicleMovingState;
window.renderMyVehicleCarSvg = renderMyVehicleCarSvg;
window.openCarModelPickerMenu = openCarModelPickerMenu;
window.closeCarModelPickerMenu = closeCarModelPickerMenu;

// ==========================================
// 🏎️ 車輛 Marker 補間動畫（requestAnimationFrame 平滑位移與轉向，消除一秒跳一格瞬移感）
// ==========================================
function smoothMoveVehicleMarker(targetLngLat, targetHeading, durationMs = 750) {
    // 🛡️ 重播期間嚴禁真實 GPS 補間動畫介入移動黃色垃圾車 Marker
    if (isReplaying) {
        if (vehicleAnimFrameId !== null) {
            cancelAnimationFrame(vehicleAnimFrameId);
            vehicleAnimFrameId = null;
        }
        return;
    }
    if (!Array.isArray(targetLngLat) || targetLngLat.length < 2) return;
    if (!vehicleMarker || !vehicleMarker.getElement?.()?.isConnected || vehicleMarker._map !== map) {
        ensureVehicleMarkerOnMap(targetLngLat, targetHeading);
    }
    if (!vehicleMarker) return;
    let endLng = Number(targetLngLat[0]);
    let endLat = Number(targetLngLat[1]);
    let endHeading = typeof targetHeading === 'number' && !isNaN(targetHeading) ? targetHeading : vehicleVisualHeading;

    // v5.12 路線吸附（僅顯示）：approach 導航（逐站/前往起點/自由）進行中，
    // 原始 GPS 距路線 ≤30m 時車標吸附到路線投影點、朝向沿路線；>30m 不吸附。
    // 只改顯示目標，不動 lastKnownLngLat/currentHeading 等原始判定座標；
    // 補間動畫本身即平滑過渡，吸附進出不會瞬跳。
    if (window.ApproachNav?.isAnyNavActive?.()) {
        const displaySnap = window.ApproachNav.getDisplaySnappedPosition?.(endLng, endLat);
        if (displaySnap) {
            endLng = displaySnap.lng;
            endLat = displaySnap.lat;
            if (typeof displaySnap.bearing === 'number' && !isNaN(displaySnap.bearing)) {
                endHeading = displaySnap.bearing;
            }
        }
    }

    if (vehicleAnimFrameId !== null) {
        cancelAnimationFrame(vehicleAnimFrameId);
        vehicleAnimFrameId = null;
    }

    const startLng = Number(vehicleVisualLngLat[0]);
    const startLat = Number(vehicleVisualLngLat[1]);
    const startHeading = Number(vehicleVisualHeading) || 0;
    const jumpMeters = getDistanceKm(startLng, startLat, endLng, endLat) * 1000;

    // 若初始定位跳距過大 (> 250m) 或 durationMs <= 0，直接瞬間對齊不補間
    if (durationMs <= 0 || isNaN(startLng) || isNaN(startLat) || jumpMeters > 250) {
        vehicleVisualLngLat = [endLng, endLat];
        vehicleVisualHeading = endHeading;
        vehicleMarker.setLngLat(vehicleVisualLngLat);
        window.syncCarHeading?.(vehicleVisualHeading, map ? map.getBearing() : 0);
        return;
    }

    const deltaHeading = getAngleDiff(startHeading, endHeading);
    const startTimePerf = performance.now();

    function stepFrame(nowPerf) {
        if (isReplaying) {
            vehicleAnimFrameId = null;
            return;
        }
        const elapsed = nowPerf - startTimePerf;
        const t = Math.min(Math.max(elapsed / durationMs, 0), 1);
        const curLng = startLng + (endLng - startLng) * t;
        const curLat = startLat + (endLat - startLat) * t;
        const curHead = (startHeading + deltaHeading * t + 360) % 360;

        vehicleVisualLngLat = [curLng, curLat];
        vehicleVisualHeading = curHead;
        if (vehicleMarker) {
            vehicleMarker.setLngLat(vehicleVisualLngLat);
        }
        window.syncCarHeading?.(vehicleVisualHeading, map ? map.getBearing() : 0);

        if (t < 1) {
            vehicleAnimFrameId = requestAnimationFrame(stepFrame);
        } else {
            vehicleAnimFrameId = null;
        }
    }

    vehicleAnimFrameId = requestAnimationFrame(stepFrame);
}

// ==========================================
// 🔍 車速動態縮放（v5.13 溫和版，使用者真機回饋舊曲線太激進）
// - 速度錨點：0~10km/h Zoom 18、20km/h 17.5、40km/h 16.5、60km/h 15.5、90km/h 以上 14.5
// - 錨點間平滑線性插值；20→60 只縮 2 級（舊版縮 4 級），巷弄慢行不再衝 19.5
// - lowSpeedZoom=低速錨點（預設 18）、highSpeedZoom=90km/h 錨點（預設 14.5），
//   中間錨點依兩端等比例內插；舊預設組合 18.5/14.5 視為舊預設自動遷移，不拉回激進曲線
// - 縮放限速：回傳值每秒變化不超過 0.5 級，配合既有 easeTo 平滑，避免速度跳動忽大忽小
// - 若管理員關閉「車速動態縮放」，維持當前地圖縮放不自動變動
// ==========================================
const DYNAMIC_ZOOM_MAX_LIMIT = 18.25;
const DYNAMIC_ZOOM_RATE_PER_SEC = 0.5;
var dynamicZoomLastValue = null;
var dynamicZoomLastAtMs = 0;

function getDynamicZoomBySpeed(speedKmh) {
    const spd = typeof speedKmh === 'number' && !isNaN(speedKmh) ? Math.max(0, speedKmh) : 0;
    lastRecordedSpeedKmh = spd;

    if (!systemNavConfig.enableDynamicZoom) {
        dynamicZoomLastValue = null;
        return map ? map.getZoom() : DEFAULT_SYSTEM_CONFIG.lowSpeedZoom;
    }

    let cfgLow = Number(systemNavConfig.lowSpeedZoom);
    let cfgHigh = Number(systemNavConfig.highSpeedZoom);
    if (!isFinite(cfgLow)) cfgLow = DEFAULT_SYSTEM_CONFIG.lowSpeedZoom;
    if (!isFinite(cfgHigh)) cfgHigh = DEFAULT_SYSTEM_CONFIG.highSpeedZoom;
    // 舊預設組合（18.5/14.5，含更舊的 17.5）自動遷移為溫和版低速錨點 18
    if ((cfgLow === 18.5 && cfgHigh === 14.5) || cfgLow === 17.5) cfgLow = 18;
    const lowZoom = Math.min(DYNAMIC_ZOOM_MAX_LIMIT, Math.max(16, cfgLow));
    const highZoom = Math.min(lowZoom - 2, Math.max(13, cfgHigh));
    const range = lowZoom - highZoom;

    // 錨點：[速度, 縮放]，預設值下即 18 / 17.5 / 16.5 / 15.5 / 14.5
    const anchors = [
        [0, lowZoom],
        [10, lowZoom],
        [20, lowZoom - range * (0.5 / 3.5)],
        [40, lowZoom - range * (1.5 / 3.5)],
        [60, lowZoom - range * (2.5 / 3.5)],
        [90, highZoom]
    ];
    let targetZoom = highZoom;
    if (spd <= 90) {
        for (let i = 1; i < anchors.length; i++) {
            if (spd <= anchors[i][0]) {
                const [s0, z0] = anchors[i - 1];
                const [s1, z1] = anchors[i];
                targetZoom = z0 + (z1 - z0) * ((spd - s0) / (s1 - s0));
                break;
            }
        }
    }

    // 縮放限速：每秒最多變 0.5 級（間隔久未呼叫視為新一段，直接到位）
    const nowMs = Date.now();
    if (dynamicZoomLastValue !== null && nowMs - dynamicZoomLastAtMs < 10000) {
        const maxDelta = DYNAMIC_ZOOM_RATE_PER_SEC * Math.max(0, nowMs - dynamicZoomLastAtMs) / 1000;
        targetZoom = Math.min(dynamicZoomLastValue + maxDelta, Math.max(dynamicZoomLastValue - maxDelta, targetZoom));
    }
    dynamicZoomLastValue = targetZoom;
    dynamicZoomLastAtMs = nowMs;
    return Number(targetZoom.toFixed(2));
}

// ==========================================
// 🛣️ 自訂路線圖層（保留「音樂開（綠色）／音樂關（藍色）／已行駛（半透明淺灰）」分段顏色與俐落外框邊線 line-casing）
// 支援在任何底圖切換 (map.setStyle) 後自動重建並無縫還原所有路線與標記資料
// ==========================================
function ensureCustomRouteSourcesAndLayers() {
    if (!map) return;
    try {
        const currentStyle = map.getStyle();
        if (!currentStyle) return;
    } catch (e) {
        return;
    }

    try {
        // 0. 在 OpenFreeMap (openmaptiles) 樣式上補齊放大時的門牌號碼圖層 (housenumber-label)
        if (map.getSource('openmaptiles') && !map.getLayer('housenumber-label')) {
            map.addLayer({
                id: 'housenumber-label',
                type: 'symbol',
                source: 'openmaptiles',
                'source-layer': 'housenumber',
                minzoom: 17,
                layout: {
                    'text-rotation-alignment': 'viewport',
                    'icon-rotation-alignment': 'viewport',
                    'text-pitch-alignment': 'viewport',
                    'icon-pitch-alignment': 'viewport',
                    'text-keep-upright': true,
                    'text-field': '{housenumber}',
                    'text-font': ['Noto Sans Regular'],
                    'text-size': 10.5,
                    'text-padding': 4
                },
                paint: {
                    'text-color': '#64748b',
                    'text-halo-color': 'rgba(255,255,255,0.95)',
                    'text-halo-width': 1.8
                }
            });
        }

        // 🛣️ 道路帶雙層寬度規格（無底圖新路保底填滿規則：不依賴外部道路圖資幾何，統一以路線節點骨架套用縮放連動之車道填滿寬度與圓角平滑）
        const ROAD_RIBBON_BG_CASING_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 7, 15, 10.5, 17, 16, 18.5, 22, 20, 28];
        const ROAD_RIBBON_BG_FILL_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 4.5, 15, 7, 17, 11.5, 18.5, 16, 20, 21];
        const ROAD_RIBBON_FUTURE_SILENT_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 4.2, 15, 6.8, 17, 10.5, 18.5, 14.5, 20, 18.5];
        const ROAD_RIBBON_FUTURE_MUSIC_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 4.8, 15, 7.5, 17, 11.5, 18.5, 16, 20, 20.5];
        const ROAD_RIBBON_SILENT_CASING_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 8.5, 15, 12.5, 17, 19.5, 18.5, 26.5, 20, 34];
        const ROAD_RIBBON_SILENT_FILL_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 5.2, 15, 8.2, 17, 13.5, 18.5, 19, 20, 25];
        const ROAD_RIBBON_MUSIC_CASING_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 9, 15, 13.5, 17, 21, 18.5, 28.5, 20, 36];
        const ROAD_RIBBON_MUSIC_FILL_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 5.8, 15, 9, 17, 15, 18.5, 21, 20, 27];

        // 1. 已行駛路段（走過路線變灰：半透明灰藍底帶 + 深灰柔和外框，維持與填滿帶一致的平順寬度比例）
        if (!map.getSource('bg-route')) {
            map.addSource('bg-route', { type: 'geojson', data: cachedBgRouteGeoJSON || emptyGeoJSON() });
        }
        if (!map.getLayer('bg-route-casing')) {
            map.addLayer({
                id: 'bg-route-casing',
                type: 'line',
                source: 'bg-route',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#475569',
                    'line-width': ROAD_RIBBON_BG_CASING_WIDTH,
                    'line-opacity': 0.36
                }
            });
        }
        if (!map.getLayer('bg-route-line')) {
            map.addLayer({
                id: 'bg-route-line',
                type: 'line',
                source: 'bg-route',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#94a3b8',
                    'line-width': ROAD_RIBBON_BG_FILL_WIDTH,
                    'line-opacity': 0.60
                }
            });
        }

        // 1.5 遠期尚未行駛路段（超過前方點亮距離或迴轉折返點後之未點亮底色，低透明度淡化不干擾當前路口與折返判斷）
        if (!map.getSource('route-future-silent')) {
            map.addSource('route-future-silent', { type: 'geojson', data: cachedFutureSilentRouteGeoJSON || emptyGeoJSON() });
        }
        if (!map.getLayer('route-future-silent-line')) {
            map.addLayer({
                id: 'route-future-silent-line',
                type: 'line',
                source: 'route-future-silent',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#3b82f6',
                    'line-width': ROAD_RIBBON_FUTURE_SILENT_WIDTH,
                    'line-opacity': 0.28
                }
            });
        }
        if (!map.getSource('route-future-music')) {
            map.addSource('route-future-music', { type: 'geojson', data: cachedFutureMusicRouteGeoJSON || emptyGeoJSON() });
        }
        if (!map.getLayer('route-future-music-line')) {
            map.addLayer({
                id: 'route-future-music-line',
                type: 'line',
                source: 'route-future-music',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#16a34a',
                    'line-width': ROAD_RIBBON_FUTURE_MUSIC_WIDTH,
                    'line-opacity': 0.28
                }
            });
        }

        // 2. 音樂關閉路段（雙層整條路填滿道路帶：深藍高對比外框 + 飽滿亮藍主色帶，圓角平順）
        if (!map.getSource('route-Silent')) {
            map.addSource('route-Silent', { type: 'geojson', data: cachedSilentRouteGeoJSON || emptyGeoJSON() });
        }
        if (!map.getLayer('route-silent-casing')) {
            map.addLayer({
                id: 'route-silent-casing',
                type: 'line',
                source: 'route-Silent',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#1e3a8a',
                    'line-width': ROAD_RIBBON_SILENT_CASING_WIDTH,
                    'line-opacity': 0.94
                }
            });
        }
        if (!map.getLayer('route-silent-line')) {
            map.addLayer({
                id: 'route-silent-line',
                type: 'line',
                source: 'route-Silent',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#3b82f6',
                    'line-width': ROAD_RIBBON_SILENT_FILL_WIDTH,
                    'line-opacity': 1.0
                }
            });
        }

        // 3. 音樂開啟清運路段（雙層整條路填滿道路帶：深翠綠高對比外框 + 飽滿鮮綠主色帶，圓角平順）
        if (!map.getSource('route-music')) {
            map.addSource('route-music', { type: 'geojson', data: cachedMusicRouteGeoJSON || emptyGeoJSON() });
        }
        if (!map.getLayer('route-music-casing')) {
            map.addLayer({
                id: 'route-music-casing',
                type: 'line',
                source: 'route-music',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#14532d',
                    'line-width': ROAD_RIBBON_MUSIC_CASING_WIDTH,
                    'line-opacity': 0.94
                }
            });
        }
        if (!map.getLayer('route-music-line')) {
            map.addLayer({
                id: 'route-music-line',
                type: 'line',
                source: 'route-music',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#22c55e',
                    'line-width': ROAD_RIBBON_MUSIC_FILL_WIDTH,
                    'line-opacity': 1.0
                }
            });
        }

        // 3.1 🎯 路線編輯器「標記模式」鎖定路段高亮圖層（加粗高對比發光邊框＋原線色內帶，一眼辨識鎖定的是去程或回程）
        if (!map.getSource('editor-marker-highlight-route')) {
            map.addSource('editor-marker-highlight-route', { type: 'geojson', data: emptyGeoJSON() });
        }
        if (!map.getLayer('editor-marker-highlight-glow')) {
            map.addLayer({
                id: 'editor-marker-highlight-glow',
                type: 'line',
                source: 'editor-marker-highlight-route',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#fde047',
                    'line-width': 14,
                    'line-opacity': 0.92,
                    'line-blur': 1.5
                }
            });
        }
        if (!map.getLayer('editor-marker-highlight-line')) {
            map.addLayer({
                id: 'editor-marker-highlight-line',
                type: 'line',
                source: 'editor-marker-highlight-route',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'lineColor'], '#3b82f6'],
                    'line-width': 7.5,
                    'line-opacity': 1.0
                }
            });
        }

        // 3.2 ➡️ 亮色填滿道路帶內之順向白色流動小箭頭（>>>，僅繪製於前方點亮區段，於迴轉頂點前自然停住）
        if (!map.hasImage('route-ribbon-chevron-icon')) {
            const cSize = 36;
            const cCanvas = document.createElement('canvas');
            cCanvas.width = cSize;
            cCanvas.height = cSize;
            const cCtx = cCanvas.getContext('2d');
            if (cCtx) {
                cCtx.clearRect(0, 0, cSize, cSize);
                cCtx.lineCap = 'round';
                cCtx.lineJoin = 'round';
                const drawChevron = (tipY) => {
                    cCtx.beginPath();
                    cCtx.moveTo(9, tipY + 8);
                    cCtx.lineTo(cSize / 2, tipY);
                    cCtx.lineTo(cSize - 9, tipY + 8);
                    cCtx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
                    cCtx.lineWidth = 5.4;
                    cCtx.stroke();
                    cCtx.strokeStyle = '#ffffff';
                    cCtx.lineWidth = 3.0;
                    cCtx.stroke();
                };
                drawChevron(7);
                drawChevron(18);
                const imgData = cCtx.getImageData(0, 0, cSize, cSize);
                map.addImage(
                    'route-ribbon-chevron-icon',
                    { width: cSize, height: cSize, data: new Uint8Array(imgData.data.buffer) },
                    { pixelRatio: 2 }
                );
            }
        }
        if (!map.getSource('route-ribbon-arrows-source')) {
            map.addSource('route-ribbon-arrows-source', {
                type: 'geojson',
                data: cachedRibbonArrowsGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('route-ribbon-arrows-layer')) {
            map.addLayer({
                id: 'route-ribbon-arrows-layer',
                type: 'symbol',
                source: 'route-ribbon-arrows-source',
                layout: {
                    'icon-image': 'route-ribbon-chevron-icon',
                    'icon-size': [
                        'interpolate', ['linear'], ['zoom'],
                        14, 0.48,
                        17, 0.72,
                        19, 0.92
                    ],
                    'icon-rotate': ['get', 'bearing'],
                    'icon-rotation-alignment': 'map',
                    'icon-pitch-alignment': 'map',
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true
                },
                paint: {
                    'icon-opacity': 0.95
                }
            });
        }

        // 3.5 🔄 迴轉（U-Turn）折返頂點高對比「U型迴轉箭頭徽章」（不論有無底圖圖資皆生效）
        const ensureUTurnBadgeIcon = (iconId, isRightTurn) => {
            if (map.hasImage(iconId)) return;
            const bSize = 72;
            const bCanvas = document.createElement('canvas');
            bCanvas.width = bSize;
            bCanvas.height = bSize;
            const bCtx = bCanvas.getContext('2d');
            if (!bCtx) return;
            bCtx.clearRect(0, 0, bSize, bSize);
            const cx = bSize / 2;
            const cy = bSize / 2;

            // 外層深色陰影環 + 高對比白框 + 橘紅警示漸層圓底
            bCtx.beginPath();
            bCtx.arc(cx, cy, 31, 0, Math.PI * 2);
            bCtx.fillStyle = 'rgba(15, 23, 42, 0.85)';
            bCtx.fill();

            bCtx.beginPath();
            bCtx.arc(cx, cy, 28, 0, Math.PI * 2);
            bCtx.fillStyle = '#ffffff';
            bCtx.fill();

            const grad = bCtx.createLinearGradient(cx, cy - 24, cx, cy + 24);
            grad.addColorStop(0, '#f59e0b');
            grad.addColorStop(1, '#ea580c');
            bCtx.beginPath();
            bCtx.arc(cx, cy, 24, 0, Math.PI * 2);
            bCtx.fillStyle = grad;
            bCtx.fill();

            // 白色粗體 U 型迴轉箭頭（左迴轉／右迴轉鏡像繪製）
            bCtx.save();
            bCtx.translate(cx, cy);
            if (isRightTurn) bCtx.scale(-1, 1);
            bCtx.strokeStyle = '#ffffff';
            bCtx.fillStyle = '#ffffff';
            bCtx.lineWidth = 5.4;
            bCtx.lineCap = 'round';
            bCtx.lineJoin = 'round';

            // 右側直幹向上 -> 頂部圓弧左彎 -> 左側直幹向下
            bCtx.beginPath();
            bCtx.moveTo(8, 12);
            bCtx.lineTo(8, -4);
            bCtx.arc(0, -4, 8, 0, Math.PI, true);
            bCtx.lineTo(-8, 8);
            bCtx.stroke();

            // 左下箭頭尖端
            bCtx.beginPath();
            bCtx.moveTo(-8, 15);
            bCtx.lineTo(-15.5, 5.5);
            bCtx.lineTo(-0.5, 5.5);
            bCtx.closePath();
            bCtx.fill();
            bCtx.restore();

            const imgData = bCtx.getImageData(0, 0, bSize, bSize);
            map.addImage(
                iconId,
                { width: bSize, height: bSize, data: new Uint8Array(imgData.data.buffer) },
                { pixelRatio: 2 }
            );
        };
        ensureUTurnBadgeIcon('route-uturn-badge-left', false);
        ensureUTurnBadgeIcon('route-uturn-badge-right', true);

        if (!map.getSource('route-uturn-badge-source')) {
            map.addSource('route-uturn-badge-source', {
                type: 'geojson',
                data: cachedUTurnBadgeGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('route-uturn-badge-layer')) {
            map.addLayer({
                id: 'route-uturn-badge-layer',
                type: 'symbol',
                source: 'route-uturn-badge-source',
                layout: {
                    'icon-image': ['coalesce', ['get', 'iconId'], 'route-uturn-badge-left'],
                    'icon-size': [
                        'interpolate', ['linear'], ['zoom'],
                        14, 0.78,
                        17, 1.0,
                        19, 1.15
                    ],
                    'icon-rotate': ['coalesce', ['get', 'bearing'], 0],
                    'icon-rotation-alignment': 'map',
                    'icon-pitch-alignment': 'map',
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true
                },
                paint: {
                    'icon-opacity': 1.0
                }
            });
        }

        // 4. 📌 引線備忘框高對比引線圖層（含白色外框與主題顏色引線）
        if (!map.getSource('callout-lines-source')) {
            map.addSource('callout-lines-source', {
                type: 'geojson',
                data: cachedCalloutLinesGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('callout-lines-casing')) {
            map.addLayer({
                id: 'callout-lines-casing',
                type: 'line',
                source: 'callout-lines-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#ffffff',
                    'line-width': 6.5,
                    'line-opacity': 0.92
                }
            });
        }
        if (!map.getLayer('callout-lines-layer')) {
            map.addLayer({
                id: 'callout-lines-layer',
                type: 'line',
                source: 'callout-lines-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'color'], '#d97706'],
                    'line-width': 3.5,
                    'line-dasharray': [2, 1.2],
                    'line-opacity': 0.98
                }
            });
        }

        // 4.2 📅 今日免進支線淡化灰色細虛線圖層（與主線明顯區隔，不誘導轉入）
        if (!map.getSource('route-inactive-day-branch')) {
            map.addSource('route-inactive-day-branch', {
                type: 'geojson',
                data: cachedInactiveDayBranchGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('route-inactive-day-branch-layer')) {
            map.addLayer({
                id: 'route-inactive-day-branch-layer',
                type: 'line',
                source: 'route-inactive-day-branch',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#94a3b8',
                    'line-width': 3.5,
                    'line-dasharray': [2.2, 2.2],
                    'line-opacity': 0.55
                }
            });
        }

        // 4.5 ✏️ 路線畫筆記號圖層（獨立儲存於路線 brushStrokes，不影響清運主軌跡與距離）
        if (!map.getSource('route-brush-strokes-source')) {
            map.addSource('route-brush-strokes-source', {
                type: 'geojson',
                data: cachedBrushStrokesGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('route-brush-strokes-casing')) {
            map.addLayer({
                id: 'route-brush-strokes-casing',
                type: 'line',
                source: 'route-brush-strokes-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['case', ['==', ['get', 'color'], '#ffffff'], '#0f172a', '#ffffff'],
                    'line-width': 8.5,
                    'line-opacity': 0.92
                }
            });
        }
        if (!map.getLayer('route-brush-strokes-layer')) {
            map.addLayer({
                id: 'route-brush-strokes-layer',
                type: 'line',
                source: 'route-brush-strokes-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'color'], '#ef4444'],
                    'line-width': ['coalesce', ['get', 'width'], 5],
                    'line-opacity': 0.98
                }
            });
        }

        if (!map.getSource('route-brush-draft-source')) {
            map.addSource('route-brush-draft-source', {
                type: 'geojson',
                data: cachedBrushDraftGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('route-brush-draft-casing')) {
            map.addLayer({
                id: 'route-brush-draft-casing',
                type: 'line',
                source: 'route-brush-draft-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['case', ['==', ['get', 'color'], '#ffffff'], '#0f172a', '#ffffff'],
                    'line-width': 8.5,
                    'line-opacity': 0.92
                }
            });
        }
        if (!map.getLayer('route-brush-draft-layer')) {
            map.addLayer({
                id: 'route-brush-draft-layer',
                type: 'line',
                source: 'route-brush-draft-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'color'], '#ef4444'],
                    'line-width': 5,
                    'line-dasharray': [1.8, 1.2],
                    'line-opacity': 0.98
                }
            });
        }

        if (!map.getSource('freehand-temp-source')) {
            map.addSource('freehand-temp-source', {
                type: 'geojson',
                data: (typeof freehandDraftCoords !== 'undefined' && Array.isArray(freehandDraftCoords) && freehandDraftCoords.length >= 2)
                    ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: freehandDraftCoords } }] }
                    : emptyGeoJSON()
            });
        }
        if (!map.getLayer('freehand-temp-layer')) {
            map.addLayer({
                id: 'freehand-temp-layer',
                type: 'line',
                source: 'freehand-temp-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: { 'line-color': '#f97316', 'line-width': 6, 'line-dasharray': [2, 1.5], 'line-opacity': 0.95 }
            });
        }

        if (!map.getSource('custom-route-symbols')) {
            map.addSource('custom-route-symbols', { type: 'geojson', data: emptyGeoJSON() });
        }
        if (!map.getLayer('custom-route-symbols-layer')) {
            map.addLayer({
                id: 'custom-route-symbols-layer',
                type: 'symbol',
                source: 'custom-route-symbols',
                layout: {
                    'text-rotation-alignment': 'viewport',
                    'icon-rotation-alignment': 'viewport',
                    'text-pitch-alignment': 'viewport',
                    'icon-pitch-alignment': 'viewport',
                    'text-keep-upright': true,
                    'text-field': ['get', 'label'],
                    'text-font': ['Noto Sans Regular'],
                    'text-size': 12,
                    'text-offset': [0, 1.2]
                },
                paint: {
                    'text-color': '#0f172a',
                    'text-halo-color': '#ffffff',
                    'text-halo-width': 2
                }
            });
        }

        // 5. 🛋️ 家具模式專屬圖層（共用主路線＋手動拉線草稿）
        if (!map.getSource('furniture-own-route-source')) {
            map.addSource('furniture-own-route-source', {
                type: 'geojson',
                data: cachedFurnitureOwnRouteGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('furniture-own-route-casing')) {
            map.addLayer({
                id: 'furniture-own-route-casing',
                type: 'line',
                source: 'furniture-own-route-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#ffffff',
                    'line-width': 11,
                    'line-opacity': 0.92
                }
            });
        }
        if (!map.getLayer('furniture-own-route-line')) {
            map.addLayer({
                id: 'furniture-own-route-line',
                type: 'line',
                source: 'furniture-own-route-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': ['coalesce', ['get', 'color'], '#9333ea'],
                    'line-width': 7,
                    'line-opacity': 0.96
                }
            });
        }

        if (!map.getSource('furniture-manual-draft-source')) {
            map.addSource('furniture-manual-draft-source', {
                type: 'geojson',
                data: cachedFurnitureManualDraftGeoJSON || emptyGeoJSON()
            });
        }
        if (!map.getLayer('furniture-manual-draft-layer')) {
            map.addLayer({
                id: 'furniture-manual-draft-layer',
                type: 'line',
                source: 'furniture-manual-draft-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#f97316',
                    'line-width': 5.5,
                    'line-dasharray': [2, 1.2],
                    'line-opacity': 0.95
                }
            });
        }

        if (typeof activeDistanceGuidePin !== 'undefined' && activeDistanceGuidePin && typeof updatePinDistanceGuideRender === 'function') {
            updatePinDistanceGuideRender();
        }
    } catch (e) {
        console.warn('建立自訂路線圖層時發生例外:', e);
    }
}

// ==========================================
// 🗺️ 地圖路名、地名、地標文字與自訂符號圖層永遠與手機螢幕水平對齊 (viewport + text-keep-upright: true)
// ==========================================
function fixSymbolTextAlignment() {
    try {
        const style = map.getStyle();
        if (!style || !style.layers) return;
        const usePureChinese = Boolean(currentMapLayerPreset?.pureChineseOverride);

        style.layers.forEach(layer => {
            if (layer.type === 'symbol') {
                const lid = String(layer.id || '');

                if (usePureChinese && lid.includes('shield')) {
                    try {
                        map.setLayoutProperty(lid, 'visibility', 'none');
                    } catch (e) {}
                    return;
                }

                try {
                    map.setLayoutProperty(lid, 'text-rotation-alignment', 'viewport');
                    map.setLayoutProperty(lid, 'icon-rotation-alignment', 'viewport');
                    map.setLayoutProperty(lid, 'text-pitch-alignment', 'viewport');
                    map.setLayoutProperty(lid, 'icon-pitch-alignment', 'viewport');
                    map.setLayoutProperty(lid, 'text-keep-upright', true);
                } catch (e) {}

                if (
                    usePureChinese &&
                    lid !== 'custom-route-symbols-layer' &&
                    lid !== 'housenumber-label' &&
                    !lid.includes('one_way_arrow') &&
                    layer.layout &&
                    layer.layout['text-field']
                ) {
                    try {
                        map.setLayoutProperty(lid, 'text-field', PURE_CHINESE_TEXT_FIELD);
                    } catch (e) {}
                }
            }
        });
    } catch (e) {
        console.error("修正字體對齊時發生錯誤:", e);
    }
}

// 確保所有 DOM Marker（黃色垃圾車、橘黃色警示膠囊、起終點、隊友雷達、共享地標、編輯節點、家具插針）在底圖切換或前景回切後完整保留且座標不偏移
function ensureDomMarkersIntactAfterStyleSwitch() {
    try {
        ensureVehicleMarkerOnMap();
        const reconnectMarkerList = (list) => {
            if (!Array.isArray(list)) return;
            list.forEach(m => {
                if (m && typeof m.getElement === 'function') {
                    const el = m.getElement();
                    if (el && !el.isConnected) m.addTo(map);
                    else if (typeof m.getLngLat === 'function') m.setLngLat(m.getLngLat());
                }
            });
        };
        if (typeof domMarkers !== 'undefined') reconnectMarkerList(domMarkers);
        if (typeof pathEditMarkers !== 'undefined') reconnectMarkerList(pathEditMarkers);
        if (typeof editNodeMarkers !== 'undefined') reconnectMarkerList(editNodeMarkers);
        if (typeof manualDrawMarkers !== 'undefined') reconnectMarkerList(manualDrawMarkers);
        if (typeof furnitureDomMarkers !== 'undefined') reconnectMarkerList(furnitureDomMarkers);

        if (typeof fleetLayerGroup === 'object' && fleetLayerGroup) {
            if (typeof pruneOfflineFleetMarkers === 'function') {
                pruneOfflineFleetMarkers(Date.now());
            }
            Object.values(fleetLayerGroup).forEach(entry => {
                const m = entry?.marker;
                if (m && typeof m.getElement === 'function') {
                    const el = m.getElement();
                    if (el && !el.isConnected) m.addTo(map);
                    else if (typeof m.getLngLat === 'function') m.setLngLat(m.getLngLat());
                }
            });
        }
        if (typeof pinsLayerGroup === 'object' && pinsLayerGroup) {
            Object.values(pinsLayerGroup).forEach(entry => {
                const m = entry?.marker;
                if (m && typeof m.getElement === 'function') {
                    const el = m.getElement();
                    if (el && !el.isConnected) m.addTo(map);
                    else if (typeof m.getLngLat === 'function') m.setLngLat(m.getLngLat());
                }
            });
        }
        if (window.SpeedCameraManager && typeof window.SpeedCameraManager.ensureMarkersIntact === 'function') {
            window.SpeedCameraManager.ensureMarkersIntact();
        }

        const singleMarkers = [
            typeof furnitureSearchPreviewMarker !== 'undefined' ? furnitureSearchPreviewMarker : null,
            typeof activeFurniturePopupMarker !== 'undefined' ? activeFurniturePopupMarker : null,
            typeof activeAlertPopupMarker !== 'undefined' ? activeAlertPopupMarker : null,
            typeof activeNodeTrimBubbleMarker !== 'undefined' ? activeNodeTrimBubbleMarker : null,
            typeof pendingCalloutAnchorMarker !== 'undefined' ? pendingCalloutAnchorMarker : null,
            typeof tempMarkerA !== 'undefined' ? tempMarkerA : null,
            typeof pinDistanceLineMarker !== 'undefined' ? pinDistanceLineMarker : null
        ];
        singleMarkers.forEach(m => {
            if (m && typeof m.getElement === 'function') {
                const el = m.getElement();
                if (el && !el.isConnected) m.addTo(map);
                else if (typeof m.getLngLat === 'function') m.setLngLat(m.getLngLat());
            }
        });
    } catch (e) {}
}

let isRestoringCustomStyleLayers = false;
function restoreCustomLayersAndAlignmentAfterStyleLoad() {
    if (isRestoringCustomStyleLayers) return;
    isRestoringCustomStyleLayers = true;
    try {
        ensureCustomRouteSourcesAndLayers();
        map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-future-silent')?.setData(cachedFutureSilentRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-future-music')?.setData(cachedFutureMusicRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-ribbon-arrows-source')?.setData(cachedRibbonArrowsGeoJSON || emptyGeoJSON());
        map.getSource('route-uturn-badge-source')?.setData(cachedUTurnBadgeGeoJSON || emptyGeoJSON());
        map.getSource('callout-lines-source')?.setData(cachedCalloutLinesGeoJSON || emptyGeoJSON());
        map.getSource('route-brush-strokes-source')?.setData(cachedBrushStrokesGeoJSON || emptyGeoJSON());
        map.getSource('route-brush-draft-source')?.setData(cachedBrushDraftGeoJSON || emptyGeoJSON());
        map.getSource('furniture-own-route-source')?.setData(cachedFurnitureOwnRouteGeoJSON || emptyGeoJSON());
        map.getSource('furniture-manual-draft-source')?.setData(cachedFurnitureManualDraftGeoJSON || emptyGeoJSON());
        if (currentMapLayerPreset?.isVector) {
            fixSymbolTextAlignment();
        }
        ensureDomMarkersIntactAfterStyleSwitch();
        if (typeof renderAllFurnitureMapElements === 'function') {
            renderAllFurnitureMapElements();
        }
    } finally {
        isRestoringCustomStyleLayers = false;
    }
}

// ==========================================
// 🛡️ WebGL Context Lost 偵測、前景恢復重繪與真正 MapLibre 實例重建引擎
// ==========================================
let isMapWebglContextLost = false;
let isRebuildingMapInstance = false;
let mapRebuildSafetyUnlockTimer = null;
let mapRefreshToastTimer = null;
let mapWakeupResizeTimer = null;
let mapWakeupSecondaryTimer = null;
let mapViewportResizeTimer = null;

function showMapRefreshToast(message, durationMs = 2300) {
    let banner = document.getElementById('mapRefreshToastBanner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'mapRefreshToastBanner';
        banner.className = 'fixed top-20 left-1/2 -translate-x-1/2 bg-slate-900/92 backdrop-blur-md text-white text-xs font-extrabold px-4 py-2 rounded-full shadow-2xl border border-sky-400/40 pointer-events-none whitespace-nowrap z-[99999] transition-opacity duration-200';
        document.body.appendChild(banner);
    }
    if (mapRefreshToastTimer) {
        clearTimeout(mapRefreshToastTimer);
        mapRefreshToastTimer = null;
    }
    banner.textContent = message;
    banner.classList.remove('hidden');
    mapRefreshToastTimer = setTimeout(() => {
        banner.classList.add('hidden');
        mapRefreshToastTimer = null;
    }, durationMs);
}

function isMapWebglContextBroken() {
    if (isMapWebglContextLost) return true;
    try {
        if (!map) return true;
        const canvas = map.getCanvas?.();
        if (!canvas || !canvas.isConnected || canvas.width === 0 || canvas.height === 0) return true;
        const gl = map?.painter?.context?.gl;
        if (!gl) return true;
        if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
            return true;
        }
    } catch (e) {
        return true;
    }
    return false;
}

function isMapBaseStyleAbnormal() {
    if (!map) return true;
    if (isMapWebglContextBroken()) return true;
    // 實例剛建立 2.5 秒內正處於正常初始載入期，避免 pageshow/focus 誤判 isStyleLoaded()=false 而打斷首次載入
    if ((Date.now() - mapInstanceCreatedAt) < 2500) return false;
    try {
        if (typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded()) return true;
        const style = map.getStyle?.();
        if (!style || !Array.isArray(style.layers) || style.layers.length === 0) return true;
        const hasBaseSource = style.sources && Object.keys(style.sources).length > 0;
        if (!hasBaseSource) return true;
    } catch (e) {
        return true;
    }
    return false;
}

let lastMapStyleRebuildAt = 0;

// 🔄 真正的 MapLibre 實例重建（map.remove() + new maplibregl.Map()）：
// 徹底釋放壞死的 WebGL Context 並無損還原座標、底圖樣式、錄製/預覽/編輯路線、黃色提醒、車隊雷達、測速照相與純黑省電狀態
function rebuildMapInstanceAndRestoreAllState(reason = 'webgl-recovery') {
    if (!currentMapLayerPreset) return false;
    if (isRebuildingMapInstance) return false;

    const now = Date.now();
    const isManualTrigger = (reason === 'toolbar-button' || reason === 'menu-button' || reason === 'manual');
    if (!isManualTrigger && (now - lastMapStyleRebuildAt) < 1600) return false;

    isRebuildingMapInstance = true;
    lastMapStyleRebuildAt = now;
    if (mapRebuildSafetyUnlockTimer) {
        clearTimeout(mapRebuildSafetyUnlockTimer);
        mapRebuildSafetyUnlockTimer = null;
    }
    // 最長 4.5 秒自動解鎖，防止極端弱網環境下鎖死無法再次觸發
    mapRebuildSafetyUnlockTimer = setTimeout(() => {
        isRebuildingMapInstance = false;
        mapRebuildSafetyUnlockTimer = null;
    }, 4500);

    try {
        window.scrollTo(0, 0);

        // 1. 完整保存當前視角與狀態
        let savedCenter = [121.346, 24.954];
        let savedZoom = 16;
        let savedBearing = 0;
        let savedPitch = 0;
        try {
            const c = map?.getCenter?.();
            if (c && Number.isFinite(c.lng) && Number.isFinite(c.lat)) {
                savedCenter = [c.lng, c.lat];
            } else if (Array.isArray(lastKnownLngLat) && lastKnownLngLat.length >= 2) {
                savedCenter = [lastKnownLngLat[0], lastKnownLngLat[1]];
            }
            const z = map?.getZoom?.();
            if (typeof z === 'number' && Number.isFinite(z)) savedZoom = z;
            const b = map?.getBearing?.();
            if (typeof b === 'number' && Number.isFinite(b)) savedBearing = b;
            const p = map?.getPitch?.();
            if (typeof p === 'number' && Number.isFinite(p)) savedPitch = p;
        } catch (e) {}

        const oldMap = map;
        const containerEl = document.getElementById('map');

        // 2. 徹底銷毀舊壞死 MapLibre 實例並清空殘留 canvas DOM
        if (oldMap) {
            try { oldMap.remove(); } catch (e) {}
        }
        if (containerEl) {
            containerEl.innerHTML = '';
        }

        // 3. 重新建立全新的 MapLibre 實例（取得嶄新健康的 WebGL Context）
        mapInstanceCreatedAt = Date.now();
        const nextMap = new maplibregl.Map({
            container: 'map',
            style: currentMapLayerPreset.getStyle(),
            center: savedCenter,
            zoom: savedZoom,
            maxZoom: 21,
            bearing: savedBearing,
            pitch: savedPitch,
            dragRotate: true,
            touchZoomRotate: true
        });
        map = nextMap;
        ensureVehicleMarkerOnMap();

        // 4. 掛載事件紀錄代理、核心監聽器、WebGL 監聽與自動重放所有外部模組監聽器
        installMapInstanceListenerRecorder(nextMap);
        bindCoreMapInstanceListeners(nextMap);
        attachMapWebglAndViewportGuards(nextMap);
        replayExternalListenersToMapInstance(nextMap);

        let restoredOnce = false;
        const restoreAllAfterInstanceLoad = () => {
            if (map !== nextMap) return;
            isMapWebglContextLost = false;
            if (!restoredOnce) {
                restoredOnce = true;
                isRebuildingMapInstance = false;
                if (mapRebuildSafetyUnlockTimer) {
                    clearTimeout(mapRebuildSafetyUnlockTimer);
                    mapRebuildSafetyUnlockTimer = null;
                }
            }
            try {
                restoreCustomLayersAndAlignmentAfterStyleLoad();
                nextMap.jumpTo({
                    center: savedCenter,
                    zoom: savedZoom,
                    bearing: savedBearing,
                    pitch: savedPitch
                });
                ensureDomMarkersIntactAfterStyleSwitch();
                if (typeof ensurePureBlackSystemBars === 'function') {
                    ensurePureBlackSystemBars();
                }
                updateMapMarkersZoomScale();
                nextMap.resize();
                nextMap.triggerRepaint();
            } catch (err) {
                console.warn('[MapRecovery] 實例重建後還原圖層時發生例外:', err);
            }
        };

        nextMap.once('load', restoreAllAfterInstanceLoad);

        // 二次與三次補償（吸收弱網 style 載入較慢或系統列高度變化）
        setTimeout(() => {
            if (map !== nextMap) return;
            restoreCustomLayersAndAlignmentAfterStyleLoad();
            ensureDomMarkersIntactAfterStyleSwitch();
            updateMapMarkersZoomScale();
            nextMap.resize();
            nextMap.triggerRepaint();
        }, 420);

        setTimeout(() => {
            if (map !== nextMap) return;
            if (!restoredOnce) restoreAllAfterInstanceLoad();
            else {
                ensureDomMarkersIntactAfterStyleSwitch();
                updateMapMarkersZoomScale();
                nextMap.resize();
                nextMap.triggerRepaint();
            }
        }, 1100);

        return true;
    } catch (e) {
        isRebuildingMapInstance = false;
        if (mapRebuildSafetyUnlockTimer) {
            clearTimeout(mapRebuildSafetyUnlockTimer);
            mapRebuildSafetyUnlockTimer = null;
        }
        console.warn(`[MapRecovery:${reason}] 重建 MapLibre 實例時發生例外:`, e);
        return false;
    }
}

// 保持向下相容別名（既有呼叫點直接受惠於真正 MapLibre 實例重建）
function rebuildMapStyleAndRestoreAllState(reason = 'webgl-recovery') {
    return rebuildMapInstanceAndRestoreAllState(reason);
}

function refreshMapCanvasAndLayers({ forceRebuildStyle = false, showToast = false, reason = 'manual' } = {}) {
    if (!map && !currentMapLayerPreset) return;
    try {
        window.scrollTo(0, 0);
        const refreshIcon = document.getElementById('refreshMapIcon');
        if (showToast && refreshIcon) {
            refreshIcon.style.transform = 'rotate(360deg)';
            setTimeout(() => {
                refreshIcon.style.transform = 'rotate(0deg)';
            }, 520);
        }

        const shouldRebuildInstance = Boolean(forceRebuildStyle || isMapBaseStyleAbnormal());
        if (shouldRebuildInstance) {
            const started = rebuildMapInstanceAndRestoreAllState(reason);
            if (showToast) {
                showMapRefreshToast(
                    started
                        ? '🔄 已重建地圖引擎與圖層（完整保留路線、地標與車輛狀態）'
                        : '⏳ 地圖引擎正在重建中，請稍候...'
                );
            }
            return;
        }

        map.resize();
        restoreCustomLayersAndAlignmentAfterStyleLoad();
        updateMapMarkersZoomScale();
        map.triggerRepaint();

        // 二次穩定重算（吸收 iOS / Android 系統列或螢幕旋轉動畫完成後的高度差）
        setTimeout(() => {
            try {
                if (!map || isRebuildingMapInstance) return;
                window.scrollTo(0, 0);
                map.resize();
                ensureDomMarkersIntactAfterStyleSwitch();
                updateMapMarkersZoomScale();
                map.triggerRepaint();
            } catch (err) {}
        }, 260);

        if (showToast) {
            showMapRefreshToast('🔄 地圖尺寸與圖層已重整（已保留目前路線狀態）');
        }
    } catch (e) {
        console.warn('輕量重整地圖時發生例外:', e);
    }
}

function attachMapWebglAndViewportGuards(targetMap = map) {
    if (!targetMap) return;
    const canvas = targetMap.getCanvas?.();
    if (canvas && !canvas.__webglGuardAttached) {
        canvas.__webglGuardAttached = true;
        canvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            isMapWebglContextLost = true;
            console.warn('[WebGL] 偵測到 webglcontextlost，待返回前景時自動重建 MapLibre 實例');
        }, false);

        canvas.addEventListener('webglcontextrestored', () => {
            isMapWebglContextLost = false;
            setTimeout(() => {
                if (document.visibilityState === 'visible') {
                    rebuildMapInstanceAndRestoreAllState('webglcontextrestored');
                }
            }, 160);
        }, false);
    }

    isInternalMapBinding = true;
    try {
        targetMap.on('webglcontextlost', () => {
            isMapWebglContextLost = true;
        });
        targetMap.on('webglcontextrestored', () => {
            isMapWebglContextLost = false;
            setTimeout(() => {
                if (document.visibilityState === 'visible') {
                    rebuildMapInstanceAndRestoreAllState('map-webglcontextrestored');
                }
            }, 160);
        });
    } finally {
        isInternalMapBinding = false;
    }

    if (hasBoundGlobalViewportResizeGuards) return;
    hasBoundGlobalViewportResizeGuards = true;

    const scheduleViewportMapResize = (source = 'resize') => {
        if (mapViewportResizeTimer) {
            clearTimeout(mapViewportResizeTimer);
        }
        mapViewportResizeTimer = setTimeout(() => {
            mapViewportResizeTimer = null;
            if (document.visibilityState === 'visible' && !isRebuildingMapInstance) {
                refreshMapCanvasAndLayers({ forceRebuildStyle: false, showToast: false, reason: source });
            }
        }, 150);
    };

    window.addEventListener('orientationchange', () => {
        scheduleViewportMapResize('orientationchange');
        setTimeout(() => scheduleViewportMapResize('orientationchange-late'), 380);
    });

    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', () => {
            scheduleViewportMapResize('visualViewport-resize');
        });
    }
}
attachMapWebglAndViewportGuards(map);

// ==========================================
// 🗺️ 右上角「圖層」雙書籤分頁面板（🗺️ 地圖圖層 / ⚙️ 功能開關）渲染與切換邏輯
// ==========================================
let currentMapLayerMenuTab = 'layers'; // 'layers'（預設顯示）| 'features'

function syncMapLayerMenuTabUI() {
    const isLayersTab = (currentMapLayerMenuTab !== 'features');
    const tabBtnLayers = document.getElementById('mapLayerTabBtnLayers');
    const tabBtnFeatures = document.getElementById('mapLayerTabBtnFeatures');
    const panelLayers = document.getElementById('mapLayerTabPanelLayers');
    const panelFeatures = document.getElementById('mapLayerTabPanelFeatures');

    if (tabBtnLayers) {
        tabBtnLayers.className = isLayersTab
            ? 'px-2.5 py-1.5 rounded-lg text-xs font-black flex items-center justify-center gap-1 transition-all active:scale-95 bg-emerald-600 text-white shadow-sm'
            : 'px-2.5 py-1.5 rounded-lg text-xs font-black flex items-center justify-center gap-1 transition-all active:scale-95 text-gray-600 hover:bg-white/70';
    }
    if (tabBtnFeatures) {
        tabBtnFeatures.className = !isLayersTab
            ? 'px-2.5 py-1.5 rounded-lg text-xs font-black flex items-center justify-center gap-1 transition-all active:scale-95 bg-indigo-600 text-white shadow-sm'
            : 'px-2.5 py-1.5 rounded-lg text-xs font-black flex items-center justify-center gap-1 transition-all active:scale-95 text-gray-600 hover:bg-white/70';
    }
    if (panelLayers) {
        panelLayers.classList.toggle('hidden', !isLayersTab);
    }
    if (panelFeatures) {
        panelFeatures.classList.toggle('hidden', isLayersTab);
    }
}

function switchMapLayerMenuTab(tabKey) {
    currentMapLayerMenuTab = (tabKey === 'features') ? 'features' : 'layers';
    syncMapLayerMenuTabUI();
    positionMapLayerMenuPanel();
}

function renderMapLayerMenuOptions() {
    const listEl = document.getElementById('mapLayerOptionList');
    const featureListEl = document.getElementById('mapFeatureSwitchList');
    const badgeEl = document.getElementById('currentMapLayerBadge');
    if (badgeEl && currentMapLayerPreset) {
        badgeEl.textContent = currentMapLayerPreset.shortName;
    }

    syncMapLayerMenuTabUI();

    // --------------------------------------------------
    // 分頁 2（「⚙️ 功能開關」）：集中放置聖誕節主題（含音樂開關）、測速照相、車隊無線電對講
    // --------------------------------------------------
    const targetFeatureContainer = featureListEl || listEl;
    if (targetFeatureContainer) {
        if (featureListEl) {
            featureListEl.innerHTML = '';
        } else if (listEl) {
            listEl.innerHTML = '';
        }

        // 🎄 1. 使用者節慶主題開關（耶誕節主題開啟時，右側內嵌專屬「水晶音樂開／關」切換膠囊）
        if (typeof getEffectiveFestivalThemeState === 'function' && (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('festivalTheme'))) {
            const themeState = getEffectiveFestivalThemeState();
            const themeMeta = themeState.themeMeta;
            const isThemeOn = Boolean(themeState.isActive);
            const showXmasMusicBtn = Boolean(isThemeOn && themeState.themeKey === 'christmas');
            const isBgmOn = Boolean(window.BgmPlayer && typeof window.BgmPlayer.isEnabled === 'function' && window.BgmPlayer.isEnabled());

            const themeCard = document.createElement('div');
            themeCard.setAttribute('role', 'button');
            themeCard.setAttribute('tabindex', '0');
            themeCard.id = 'mapLayerFestivalThemeToggleBtn';
            themeCard.className = isThemeOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-red-50 border-2 border-red-400 text-red-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98] cursor-pointer select-none'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98] cursor-pointer select-none';

            themeCard.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">${themeMeta.icon}</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isThemeOn ? 'text-red-800' : 'text-gray-800'}">${themeMeta.name}</div>
                        <div class="text-[10px] font-bold truncate ${isThemeOn ? 'text-red-600' : 'text-gray-400'}">${isThemeOn ? '已開啟 · 點擊關閉' : '已關閉 · 點擊開啟'}</div>
                    </div>
                </div>
                <div class="flex items-center gap-1.5 flex-shrink-0">
                    ${showXmasMusicBtn ? `
                    <button type="button" id="mapLayerXmasBgmBtn" class="px-2 py-1 rounded-full text-[10px] font-black flex items-center gap-1 shadow-sm active:scale-90 transition-all whitespace-nowrap border ${
                        isBgmOn
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-400'
                            : 'bg-white hover:bg-gray-100 text-gray-600 border-gray-300'
                    }" title="${isBgmOn ? '點擊關閉聖誕水晶音樂' : '點擊開啟聖誕水晶音樂'}">
                        <span>${isBgmOn ? '🎵 音樂開' : '🔇 音樂關'}</span>
                    </button>` : ''}
                    <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isThemeOn ? 'bg-red-600 text-white' : 'bg-gray-200 text-gray-600'}">${isThemeOn ? '開' : '關'}</span>
                </div>
            `;

            themeCard.addEventListener('click', (e) => {
                e.stopPropagation();
                if (typeof toggleUserFestivalTheme === 'function') {
                    toggleUserFestivalTheme();
                }
            });

            const xmasBgmBtn = themeCard.querySelector('#mapLayerXmasBgmBtn');
            if (xmasBgmBtn) {
                xmasBgmBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    window.BgmPlayer?.toggle();
                });
            }

            targetFeatureContainer.appendChild(themeCard);
        }

        // 📸 2. 固定式測速照相圖標開關（預設開啟）
        if (window.SpeedCameraManager && typeof window.SpeedCameraManager.isVisible === 'function' && (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('speedCamera'))) {
            const isCamOn = Boolean(window.SpeedCameraManager.isVisible());
            const camBtn = document.createElement('button');
            camBtn.type = 'button';
            camBtn.id = 'mapLayerSpeedCameraToggleBtn';
            camBtn.className = isCamOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-rose-50 border-2 border-rose-400 text-rose-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            camBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">📸</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isCamOn ? 'text-rose-800' : 'text-gray-800'}">測速照相</div>
                        <div class="text-[10px] font-bold truncate ${isCamOn ? 'text-rose-600' : 'text-gray-400'}">${isCamOn ? '已顯示 · 接近 300m 語音提醒' : '已隱藏 · 點擊開啟圖標'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isCamOn ? 'bg-rose-600 text-white' : 'bg-gray-200 text-gray-600'}">${isCamOn ? '開' : '關'}</span>
            `;
            camBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                window.SpeedCameraManager.toggle();
            });
            targetFeatureContainer.appendChild(camBtn);
        }

        // 🎙️ 3. 車隊無線電對講開關（預設開啟；內嵌左：房號輸入框、右：選擇房間膠囊，空白即無條件預設清潔隊大廳）
        if (window.FleetRadioPTT && typeof window.FleetRadioPTT.isEnabled === 'function' && (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('fleetRadio'))) {
            const isRadioOn = Boolean(window.FleetRadioPTT.isEnabled());
            const roomState = typeof window.FleetRadioPTT.getRoomState === 'function'
                ? window.FleetRadioPTT.getRoomState()
                : { mode: 0, code: '', isLobby: true, isDualWatch: false, isSingleRoom: false, displayLabel: '🟢 清潔隊大廳', shortLabel: '大廳', presets: [] };
            const presets = Array.isArray(roomState.presets) && roomState.presets.length > 0
                ? roomState.presets
                : [
                    { code: '', label: '🟢 清潔隊大廳（預設）', shortLabel: '大廳' },
                    { code: 'lunch', label: '🍱 午餐閒聊', shortLabel: '午餐' },
                    { code: 'chill', label: '🎣 休閒哈啦', shortLabel: '休閒' }
                ];

            const subtitleText = !isRadioOn
                ? '已關閉 · 隱藏對講鈕並停止收音'
                : (roomState.isDualWatch
                    ? `🟢 大廳＋${roomState.displayLabel}（雙守候）`
                    : (roomState.isSingleRoom
                        ? `${roomState.displayLabel} · 單一包廂（已隔離大廳）`
                        : '🟢 清潔隊大廳 · 顯示對講鈕並接收語音'));

            const radioCard = document.createElement('div');
            radioCard.setAttribute('role', 'button');
            radioCard.setAttribute('tabindex', '0');
            radioCard.id = 'mapLayerFleetRadioToggleBtn';
            radioCard.className = isRadioOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-sky-50 border-2 border-sky-400 text-sky-900 flex flex-col gap-2 transition-all cursor-pointer select-none'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex flex-col gap-2 transition-all cursor-pointer select-none';

            radioCard.innerHTML = `
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0 flex-1">
                        <span class="text-base flex-shrink-0">🎙️</span>
                        <div class="min-w-0">
                            <div class="text-xs font-black truncate ${isRadioOn ? 'text-sky-800' : 'text-gray-800'}">車隊無線電對講</div>
                            <div id="mapLayerFleetRadioSubText" class="text-[10px] font-bold truncate ${isRadioOn ? (roomState.isSingleRoom ? 'text-violet-700' : 'text-sky-600') : 'text-gray-400'}">${subtitleText}</div>
                        </div>
                    </div>
                    <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isRadioOn ? 'bg-sky-600 text-white' : 'bg-gray-200 text-gray-600'}">${isRadioOn ? '開' : '關'}</span>
                </div>
                <div id="mapLayerFleetRadioRoomBar" class="pt-1.5 border-t ${isRadioOn ? 'border-sky-200/80' : 'border-gray-200/80'} flex items-center gap-1.5">
                    <input id="mapLayerFleetRadioRoomInput" type="text" maxlength="16" autocomplete="off" spellcheck="false"
                        placeholder="大廳（輸入房號切換）"
                        class="flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-white border ${isRadioOn ? 'border-sky-300 focus:border-violet-500' : 'border-gray-300 focus:border-gray-500'} text-[11px] font-black text-gray-800 placeholder-gray-400 outline-none">
                    <button type="button" id="mapLayerFleetRadioRoomPickerBtn"
                        class="px-2 py-1 rounded-full text-[10px] font-black flex items-center gap-0.5 shadow-sm active:scale-95 transition-all whitespace-nowrap flex-shrink-0 border ${
                            roomState.isLobby
                                ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-400'
                                : 'bg-violet-600 hover:bg-violet-700 text-white border-violet-400'
                        }" title="選擇預設大廳或公開包廂">
                        <span id="mapLayerFleetRadioRoomPickerLabel">${roomState.shortLabel} ▾</span>
                    </button>
                </div>
                <div id="mapLayerFleetRadioRoomDropdown" class="hidden bg-white rounded-xl border border-sky-200 shadow-md p-1 flex flex-col gap-0.5"></div>
            `;

            const roomBarEl = radioCard.querySelector('#mapLayerFleetRadioRoomBar');
            const roomInputEl = radioCard.querySelector('#mapLayerFleetRadioRoomInput');
            const roomPickerBtn = radioCard.querySelector('#mapLayerFleetRadioRoomPickerBtn');
            const roomPickerLabelEl = radioCard.querySelector('#mapLayerFleetRadioRoomPickerLabel');
            const roomDropdownEl = radioCard.querySelector('#mapLayerFleetRadioRoomDropdown');
            const subTextEl = radioCard.querySelector('#mapLayerFleetRadioSubText');

            if (roomInputEl) {
                roomInputEl.value = roomState.code || '';
            }

            // 徹底隔離房號輸入框與選房按鈕的點擊／觸控冒泡，嚴禁誤觸整張卡片的對講機總開關
            const stopCardToggle = (e) => {
                e.stopPropagation();
            };
            [roomBarEl, roomInputEl, roomPickerBtn, roomDropdownEl].forEach((el) => {
                if (!el) return;
                el.addEventListener('click', stopCardToggle);
                el.addEventListener('pointerdown', stopCardToggle);
                el.addEventListener('mousedown', stopCardToggle);
                el.addEventListener('touchstart', stopCardToggle, { passive: true });
            });

            if (roomInputEl) {
                roomInputEl.addEventListener('keydown', (e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (typeof window.FleetRadioPTT.setRoomCode === 'function') {
                            window.FleetRadioPTT.setRoomCode(roomInputEl.value, { rerenderMenu: true });
                        }
                        roomInputEl.blur();
                    }
                });
                roomInputEl.addEventListener('input', (e) => {
                    e.stopPropagation();
                    // 只要清空輸入框，立刻無條件切回清潔隊公務大廳（不搶焦點）
                    if (roomInputEl.value.trim() === '' && typeof window.FleetRadioPTT.setRoomCode === 'function') {
                        const res = window.FleetRadioPTT.setRoomCode('', { rerenderMenu: false });
                        if (roomPickerLabelEl) roomPickerLabelEl.textContent = '大廳 ▾';
                        if (roomPickerBtn) {
                            roomPickerBtn.className = 'px-2 py-1 rounded-full text-[10px] font-black flex items-center gap-0.5 shadow-sm active:scale-95 transition-all whitespace-nowrap flex-shrink-0 border bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-400';
                        }
                        if (subTextEl && isRadioOn && res && res.isLobby) {
                            subTextEl.textContent = '🟢 清潔隊大廳 · 顯示對講鈕並接收語音';
                            subTextEl.className = 'text-[10px] font-bold truncate text-sky-600';
                        }
                    }
                });
                roomInputEl.addEventListener('change', (e) => {
                    e.stopPropagation();
                    if (typeof window.FleetRadioPTT.setRoomCode === 'function') {
                        window.FleetRadioPTT.setRoomCode(roomInputEl.value, { rerenderMenu: true });
                    }
                });
            }

            if (roomDropdownEl) {
                presets.forEach((preset) => {
                    const isCurrent = (preset.code === '' && roomState.isLobby) ||
                        (preset.code !== '' && roomState.code.toLowerCase() === preset.code.toLowerCase());
                    const itemBtn = document.createElement('button');
                    itemBtn.type = 'button';
                    itemBtn.className = isCurrent
                        ? 'w-full text-left px-2.5 py-1.5 rounded-lg bg-sky-50 text-sky-900 text-[11px] font-black flex items-center justify-between gap-1'
                        : 'w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-gray-50 text-gray-700 text-[11px] font-bold flex items-center justify-between gap-1';
                    itemBtn.innerHTML = `
                        <span class="truncate">${preset.label}</span>
                        ${isCurrent ? '<span class="text-[10px] text-sky-600 font-black">✓</span>' : ''}
                    `;
                    itemBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        roomDropdownEl.classList.add('hidden');
                        if (typeof window.FleetRadioPTT.setRoomCode === 'function') {
                            window.FleetRadioPTT.setRoomCode(preset.code, { rerenderMenu: true });
                        }
                    });
                    roomDropdownEl.appendChild(itemBtn);
                });
            }

            if (roomPickerBtn && roomDropdownEl) {
                roomPickerBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    roomDropdownEl.classList.toggle('hidden');
                });
            }

            radioCard.addEventListener('click', (e) => {
                e.stopPropagation();
                window.FleetRadioPTT.toggle();
            });
            targetFeatureContainer.appendChild(radioCard);
        }

        // 🧭 4. 自由導航開關（預設關閉；開啟時長按地圖可預覽路線並啟動導航）
        if (window.ApproachNav && typeof window.ApproachNav.isFreeNavEnabled === 'function' && (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('freeNav'))) {
            const isFreeNavOn = Boolean(window.ApproachNav.isFreeNavEnabled());
            const freeNavBtn = document.createElement('button');
            freeNavBtn.type = 'button';
            freeNavBtn.id = 'mapLayerFreeNavToggleBtn';
            freeNavBtn.className = isFreeNavOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-cyan-50 border-2 border-cyan-400 text-cyan-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            freeNavBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">🧭</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isFreeNavOn ? 'text-cyan-800' : 'text-gray-800'}">自由導航</div>
                        <div class="text-[10px] font-bold truncate ${isFreeNavOn ? 'text-cyan-600' : 'text-gray-400'}">${isFreeNavOn ? '已開啟 · 長按地圖設定目的地' : '已關閉 · 點擊開啟長按導航'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isFreeNavOn ? 'bg-cyan-600 text-white' : 'bg-gray-200 text-gray-600'}">${isFreeNavOn ? '開' : '關'}</span>
            `;
            freeNavBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                window.ApproachNav.toggleFreeNav();
            });
            targetFeatureContainer.appendChild(freeNavBtn);
        }

        // 🏢 5. 社區名稱開關（預設開啟；關閉時一併隱藏地圖上所有社區名稱文字與橘色水滴標記）
        {
            const isBuildingOn = (window.BuildingPinManager && typeof window.BuildingPinManager.isVisible === 'function')
                ? Boolean(window.BuildingPinManager.isVisible())
                : (localStorage.getItem('yingge_show_building_pins_v1') !== 'false');
            const buildingBtn = document.createElement('button');
            buildingBtn.type = 'button';
            buildingBtn.id = 'mapLayerBuildingPinsToggleBtn';
            buildingBtn.className = isBuildingOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-orange-50 border-2 border-orange-400 text-orange-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            buildingBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">🏢</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isBuildingOn ? 'text-orange-800' : 'text-gray-800'}">社區名稱</div>
                        <div class="text-[10px] font-bold truncate ${isBuildingOn ? 'text-orange-600' : 'text-gray-400'}">${isBuildingOn ? '已顯示 · 社區名稱與橘色水滴標記' : '已隱藏 · 點擊顯示社區與橘色水滴'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isBuildingOn ? 'bg-orange-600 text-white' : 'bg-gray-200 text-gray-600'}">${isBuildingOn ? '開' : '關'}</span>
            `;
            buildingBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (window.BuildingPinManager && typeof window.BuildingPinManager.toggle === 'function') {
                    window.BuildingPinManager.toggle();
                }
            });
            targetFeatureContainer.appendChild(buildingBtn);
        }

        // 📌 6. 路線註記／備忘開關（預設開啟；控制預覽與導航模式下的畫筆記號、自訂插釘與引線備忘框）
        if (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('routeAnnotations')) {
            const isAnnotOn = isRouteAnnotationsVisible();
            const annotBtn = document.createElement('button');
            annotBtn.type = 'button';
            annotBtn.id = 'mapLayerRouteAnnotationsToggleBtn';
            annotBtn.className = isAnnotOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-indigo-50 border-2 border-indigo-400 text-indigo-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            annotBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">📌</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isAnnotOn ? 'text-indigo-800' : 'text-gray-800'}">路線註記／插釘</div>
                        <div class="text-[10px] font-bold truncate ${isAnnotOn ? 'text-indigo-600' : 'text-gray-400'}">${isAnnotOn ? '已顯示 · 畫筆記號、自訂插釘與備忘' : '已隱藏 · 點擊顯示畫筆、插釘與備忘'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isAnnotOn ? 'bg-indigo-600 text-white' : 'bg-gray-200 text-gray-600'}">${isAnnotOn ? '開' : '關'}</span>
            `;
            annotBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleRouteAnnotationsVisibility();
            });
            targetFeatureContainer.appendChild(annotBtn);
        }

        // 🎮 7. 路線遊戲進度條開關（預設關閉 OFF，開啟時於遵循導航／路線重播顯示左側垂直進度條）
        if (typeof isUserFeatureAllowed !== 'function' || isUserFeatureAllowed('routeProgressHud')) {
            const isHudOn = (window.RouteProgressHud && typeof window.RouteProgressHud.isEnabled === 'function')
                ? Boolean(window.RouteProgressHud.isEnabled())
                : (localStorage.getItem('yingge_route_progress_hud_enabled_v1') === 'true');
            const hudBtn = document.createElement('button');
            hudBtn.type = 'button';
            hudBtn.id = 'mapLayerRouteProgressHudToggleBtn';
            hudBtn.className = isHudOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-emerald-50 border-2 border-emerald-400 text-emerald-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            hudBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">🎮</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isHudOn ? 'text-emerald-800' : 'text-gray-800'}">路線遊戲進度條</div>
                        <div class="text-[10px] font-bold truncate ${isHudOn ? 'text-emerald-600' : 'text-gray-400'}">${isHudOn ? '已開啟 · 導航與重播顯示左側進度條' : '已關閉（省電預設） · 點擊開啟左側進度條'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isHudOn ? 'bg-emerald-600 text-white' : 'bg-gray-200 text-gray-600'}">${isHudOn ? '開' : '關'}</span>
            `;
            hudBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (window.RouteProgressHud && typeof window.RouteProgressHud.toggle === 'function') {
                    window.RouteProgressHud.toggle();
                }
            });
            targetFeatureContainer.appendChild(hudBtn);
        }

        // 🎞️ 8. 到點 3D 動線自動播開關（預設開啟；開啟時導航觸發具 3D 動線之黃色提醒照片自動播 1 次並返回地圖）
        if (window.PhotoMotionBox && typeof window.PhotoMotionBox.isArrivalAutoPlayEnabled === 'function') {
            const isAutoMotionOn = Boolean(window.PhotoMotionBox.isArrivalAutoPlayEnabled());
            const autoMotionBtn = document.createElement('button');
            autoMotionBtn.type = 'button';
            autoMotionBtn.id = 'mapLayerMotionBoxAutoPlayToggleBtn';
            autoMotionBtn.className = isAutoMotionOn
                ? 'w-full text-left px-3 py-2 rounded-xl bg-amber-50 border-2 border-amber-400 text-amber-900 flex items-center justify-between gap-2 transition-all active:scale-[0.98]'
                : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-[0.98]';
            autoMotionBtn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">🎞️</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black truncate ${isAutoMotionOn ? 'text-amber-800' : 'text-gray-800'}">到點 3D 動線自動播</div>
                        <div class="text-[10px] font-bold truncate ${isAutoMotionOn ? 'text-amber-600' : 'text-gray-400'}">${isAutoMotionOn ? '已開啟 · 到點自動播 1 次後返回地圖' : '已關閉 · 到點僅維持既有警示橫幅'}</div>
                    </div>
                </div>
                <span class="text-[10px] font-black px-2 py-0.5 rounded-full flex-shrink-0 ${isAutoMotionOn ? 'bg-amber-600 text-white' : 'bg-gray-200 text-gray-600'}">${isAutoMotionOn ? '開' : '關'}</span>
            `;
            autoMotionBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                window.PhotoMotionBox.toggleArrivalAutoPlay();
            });
            targetFeatureContainer.appendChild(autoMotionBtn);
        }
    }

    // --------------------------------------------------
    // 分頁 1（「🗺️ 地圖圖層」預設顯示）：集中放置 6 種底圖樣式切換
    // --------------------------------------------------
    if (!listEl) return;
    if (featureListEl) {
        listEl.innerHTML = '';
    }

    MAP_LAYER_PRESETS.forEach(preset => {
        const isSelected = (preset.id === currentMapLayerPreset?.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isSelected
            ? 'w-full text-left px-3 py-2 rounded-xl bg-emerald-50 border-2 border-emerald-500 text-emerald-900 flex items-center justify-between gap-2 transition-all active:scale-95'
            : 'w-full text-left px-3 py-2 rounded-xl bg-gray-50 hover:bg-gray-100 border border-gray-200 text-gray-800 flex items-center justify-between gap-2 transition-all active:scale-95';

        btn.innerHTML = `
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="text-base flex-shrink-0">${preset.icon}</span>
                <div class="min-w-0">
                    <div class="text-xs font-black truncate ${isSelected ? 'text-emerald-800' : 'text-gray-800'}">${preset.name}</div>
                    <div class="text-[10px] font-bold truncate ${isSelected ? 'text-emerald-600' : 'text-gray-400'}">${preset.desc}</div>
                </div>
            </div>
            ${isSelected ? '<i class="fa-solid fa-circle-check text-emerald-600 text-sm flex-shrink-0"></i>' : ''}
        `;

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            switchMapBaseLayer(preset.id);
            document.getElementById('mapLayerMenuPanel')?.classList.add('hidden');
        });
        listEl.appendChild(btn);
    });
}

function switchMapBaseLayer(layerId) {
    const targetPreset = MAP_LAYER_PRESETS.find(item => item.id === layerId);
    if (!targetPreset || !map) return;

    currentMapLayerPreset = targetPreset;
    try {
        localStorage.setItem(MAP_LAYER_STORAGE_KEY, targetPreset.id);
    } catch (e) {}

    renderMapLayerMenuOptions();

    // 若目前 WebGL Context 已遺失或底圖異常，直接走完整 MapLibre 實例重建即可立即以新底圖復活
    if (isMapWebglContextBroken()) {
        rebuildMapInstanceAndRestoreAllState('layer-switch-recovery');
        return;
    }

    // 一律使用 { diff: false } 強制完整重載樣式，確保不同網格／向量底圖切換必定觸發 map.on('style.load') 並依序重建所有自訂路線、插針、社區與車隊雷達圖層
    try {
        map.setStyle(targetPreset.getStyle(), { diff: false });
    } catch (e) {
        console.error('切換底圖圖層時發生錯誤:', e);
        rebuildMapInstanceAndRestoreAllState('layer-switch-error');
    }
}

function positionMapLayerMenuPanel() {
    const switchBtn = document.getElementById('mapLayerSwitchBtn');
    const menuPanel = document.getElementById('mapLayerMenuPanel');
    if (!switchBtn || !menuPanel || menuPanel.classList.contains('hidden')) return;

    const btnRect = switchBtn.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 360;
    const vh = window.innerHeight || document.documentElement.clientHeight || 640;
    const panelHeight = menuPanel.offsetHeight || 360;
    const rightPx = Math.max(12, Math.round(vw - btnRect.left + 8));
    const maxTop = Math.max(12, vh - panelHeight - 14);
    const topPx = Math.max(12, Math.min(Math.round(btnRect.top), maxTop));

    menuPanel.style.right = `${rightPx}px`;
    menuPanel.style.top = `${topPx}px`;
}

(function initMapLayerSwitcherUI() {
    const switchBtn = document.getElementById('mapLayerSwitchBtn');
    const menuPanel = document.getElementById('mapLayerMenuPanel');
    const refreshMapBtn = document.getElementById('refreshMapBtn');
    const menuRefreshMapBtn = document.getElementById('menuRefreshMapBtn');
    const tabBtnLayers = document.getElementById('mapLayerTabBtnLayers');
    const tabBtnFeatures = document.getElementById('mapLayerTabBtnFeatures');

    if (tabBtnLayers) {
        tabBtnLayers.addEventListener('click', (e) => {
            e.stopPropagation();
            switchMapLayerMenuTab('layers');
        });
    }
    if (tabBtnFeatures) {
        tabBtnFeatures.addEventListener('click', (e) => {
            e.stopPropagation();
            switchMapLayerMenuTab('features');
        });
    }

    renderMapLayerMenuOptions();

    if (switchBtn && menuPanel) {
        switchBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = menuPanel.classList.contains('hidden');
            if (willOpen) {
                currentMapLayerMenuTab = 'layers';
                renderMapLayerMenuOptions();
                menuPanel.classList.remove('hidden');
                positionMapLayerMenuPanel();
            } else {
                menuPanel.classList.add('hidden');
            }
        });
    }

    window.addEventListener('resize', () => {
        positionMapLayerMenuPanel();
    });

    if (refreshMapBtn) {
        refreshMapBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            menuPanel?.classList.add('hidden');
            refreshMapCanvasAndLayers({ forceRebuildStyle: true, showToast: true, reason: 'toolbar-button' });
        });
    }

    if (menuRefreshMapBtn) {
        menuRefreshMapBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            menuPanel?.classList.add('hidden');
            refreshMapCanvasAndLayers({ forceRebuildStyle: true, showToast: true, reason: 'menu-button' });
        });
    }

    // 點擊面板與圖層按鈕外部任意處自動關閉圖層選單
    document.addEventListener('pointerdown', (e) => {
        if (!menuPanel || menuPanel.classList.contains('hidden')) return;
        const clickedInsideMenu = menuPanel.contains(e.target);
        const clickedSwitchBtn = switchBtn && switchBtn.contains(e.target);
        if (!clickedInsideMenu && !clickedSwitchBtn) {
            menuPanel.classList.add('hidden');
        }
    });
})();

map.once('load', () => {
    ensureVehicleMarkerOnMap();
    restoreCustomLayersAndAlignmentAfterStyleLoad();

    startIdleGPS();
    navigator.geolocation?.getCurrentPosition(pos => {
        if (!isReplaying && map) {
            const lngLat = [pos.coords.longitude, pos.coords.latitude];
            lastKnownLngLat = lngLat;
            ensureVehicleMarkerOnMap(lngLat, currentHeading);
            map.jumpTo({ center: lngLat, zoom: 17 });
            window.syncCarHeading?.(currentHeading, map.getBearing());
        }
    });
});

function emptyGeoJSON() { return { type: 'FeatureCollection', features: [] }; }

// --- 2. 視角操作 ---
const CAMERA_TEMP_PAN_RESUME_MS = 3000;
let temporaryPanResumeTimer = null;

function clearTemporaryPanResumeTimer() {
    if (temporaryPanResumeTimer !== null) {
        clearTimeout(temporaryPanResumeTimer);
        temporaryPanResumeTimer = null;
    }
}

function cancelTemporaryCameraAutoResume() {
    isTemporarilyPanning = false;
    clearTemporaryPanResumeTimer();
}

function isRouteReplayActive() {
    const playbackEl = document.getElementById('playbackUI');
    const isPlaybackVisible = Boolean(playbackEl && !playbackEl.classList.contains('hidden'));
    return isPlaybackVisible || (typeof isPlaying !== 'undefined' && isPlaying);
}
window.isRouteReplayActive = isRouteReplayActive;

// 單一權威開關條件：僅在「遵循導航中（followWatchId !== null）、逐站／前往起點／自由導航中（ApproachNav 任一導航）或路線重播複習中 ＋ 跟隨中（非自由看）＋ 非路線預覽／非路線編輯／非手繪模式」才允許自動吸回或自動置中（v5.06：逐站導航鏡頭跟車）
function canAutoPullBack() {
    if (!isFollowingCamera) return false;
    if (typeof isEditingMode !== 'undefined' && isEditingMode) return false;
    if (typeof isManualDrawMode !== 'undefined' && isManualDrawMode) return false;
    const routeDetailEl = document.getElementById('routeDetailUI');
    if (routeDetailEl && !routeDetailEl.classList.contains('hidden')) return false;
    const isFollowNavActive = (typeof followWatchId !== 'undefined' && followWatchId !== null);
    const isApproachNavActive = Boolean(window.ApproachNav?.isAnyNavActive?.());
    return isFollowNavActive || isApproachNavActive || isRouteReplayActive();
}
window.canAutoPullBack = canAutoPullBack;

function canAutoResumeCameraFollow() {
    return canAutoPullBack();
}

function recenterCameraToVehicle(durationMs = 450) {
    if (!map) return;
    const replayActive = isRouteReplayActive();
    // v5.12：approach 導航中鏡頭跟吸附後位置（≤30m），畫面穩定；原始座標不動
    const displaySnap = (!replayActive && window.ApproachNav?.isAnyNavActive?.()
        && Array.isArray(lastKnownLngLat) && lastKnownLngLat.length >= 2)
        ? window.ApproachNav.getDisplaySnappedPosition?.(lastKnownLngLat[0], lastKnownLngLat[1])
        : null;
    const targetCenter = displaySnap
        ? [displaySnap.lng, displaySnap.lat]
        : ((replayActive && Array.isArray(vehicleVisualLngLat) && vehicleVisualLngLat.length >= 2)
            ? vehicleVisualLngLat
            : lastKnownLngLat);
    if (!targetCenter) return;
    const resumeZoom = replayActive
        ? map.getZoom()
        : ((followWatchId !== null || isRecording || window.ApproachNav?.isAnyNavActive?.())
            ? getDynamicZoomBySpeed(lastRecordedSpeedKmh)
            : Math.max(map.getZoom(), 17));
    const activeHeading = (displaySnap && typeof displaySnap.bearing === 'number' && !isNaN(displaySnap.bearing))
        ? displaySnap.bearing
        : ((typeof vehicleVisualHeading === 'number' && !isNaN(vehicleVisualHeading))
            ? vehicleVisualHeading
            : currentHeading);
    if (!displaySnap) currentHeading = activeHeading;
    vehicleVisualHeading = activeHeading;
    const targetBearing = isHeadingUpMode ? activeHeading : 0;
    map.easeTo({
        center: targetCenter,
        zoom: resumeZoom,
        bearing: targetBearing,
        offset: [0, 100],
        duration: durationMs
    });
    window.syncCarHeading?.(activeHeading, map.getBearing());
}

function pauseCameraFollowTemporarily(scheduleImmediately = false) {
    if (!canAutoResumeCameraFollow()) {
        cancelTemporaryCameraAutoResume();
        return;
    }
    isTemporarilyPanning = true;
    clearTemporaryPanResumeTimer();
    if (scheduleImmediately) {
        scheduleCameraFollowAutoResume();
    }
}

function scheduleCameraFollowAutoResume() {
    if (!canAutoResumeCameraFollow() || !isTemporarilyPanning) {
        clearTemporaryPanResumeTimer();
        if (!canAutoResumeCameraFollow()) isTemporarilyPanning = false;
        return;
    }
    clearTemporaryPanResumeTimer();
    temporaryPanResumeTimer = setTimeout(() => {
        temporaryPanResumeTimer = null;
        if (!canAutoResumeCameraFollow()) {
            isTemporarilyPanning = false;
            return;
        }
        isTemporarilyPanning = false;
        if (!isPowerSaveMapPaused()) {
            recenterCameraToVehicle(500);
        }
    }, CAMERA_TEMP_PAN_RESUME_MS);
}

function setCameraFollow(follow) {
    isFollowingCamera = Boolean(follow);
    // 試用版：跟隨中＝追蹤＋螢幕常亮；自由看放掉常亮
    if (isFollowingCamera) { if (typeof requestScreenWakeLock === 'function') requestScreenWakeLock(); }
    else if (typeof releaseScreenWakeLockIfIdle === 'function') releaseScreenWakeLockIfIdle();
    isTemporarilyPanning = false;
    clearTemporaryPanResumeTimer();
    const btn = document.getElementById('locateBtn');
    const label = document.getElementById('followLabel');
    if (!btn || !label) return;
    if (isFollowingCamera) {
        btn.className = "bg-white text-blue-600 w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95 border-2 border-blue-500";
        label.innerText = "跟隨中";
    } else {
        btn.className = "bg-white text-gray-400 w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95 border border-gray-200";
        label.innerText = "自由看";
    }
}

// 右側視角切換按鈕：手動切換「跟隨中 ⇄ 自由看」（僅手動點擊才真正進入自由看並停止自動吸回）
document.getElementById('locateBtn').onclick = () => {
    if (isFollowingCamera) {
        setCameraFollow(false);
    } else {
        setCameraFollow(true);
        recenterCameraToVehicle(400);
    }
};

document.getElementById('headingModeBtn').onclick = () => {
    isHeadingUpMode = !isHeadingUpMode;
    const btn = document.getElementById('headingModeBtn');
    const label = document.getElementById('headingLabel');
    const activeHeading = (typeof vehicleVisualHeading === 'number' && !isNaN(vehicleVisualHeading))
        ? vehicleVisualHeading
        : currentHeading;
    currentHeading = activeHeading;
    vehicleVisualHeading = activeHeading;
    const targetBearing = isHeadingUpMode ? activeHeading : 0;
    if (isHeadingUpMode) {
        btn.className = "bg-blue-600 text-white w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95";
        label.innerText = "車頭上";
        if (isFollowingCamera) map.easeTo({ bearing: targetBearing, duration: 300 });
    } else {
        btn.className = "bg-white text-gray-700 w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95";
        label.innerText = "正北上";
        if (isFollowingCamera) map.easeTo({ bearing: targetBearing, duration: 300 });
    }
    window.syncCarHeading?.(activeHeading, map.getBearing());
};

// --- 3. 幾何數學計算 ---
function getDistanceKm(lng1, lat1, lng2, lat2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getBearing(lng1, lat1, lng2, lat2) {
    const toRad = d => d * Math.PI / 180;
    const toDeg = r => r * 180 / Math.PI;
    const dLon = toRad(lng2 - lng1);
    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function getAngleDiff(angle1, angle2) {
    let diff = (angle2 - angle1 + 180) % 360 - 180;
    return diff < -180 ? diff + 360 : diff;
}

// ==========================================
// 🔊 語音播報排隊管理器（FIFO Queue，防連續觸發切斷與 3 秒防重複鎖）
// ==========================================
let isVoiceEnabled = true;
window._activeSpeechUtterance = null;

// ==========================================
// 🔊 LINE 內建瀏覽器偵測、首次觸控音訊解鎖與 Web Audio 備援提示音
// ==========================================
const IS_LINE_IN_APP_BROWSER = /Line/i.test(navigator.userAgent || '');
let voiceFallbackAudioCtx = null;
let voiceFallbackSuspendTimer = null;
let hasUnlockedVoiceAndAudio = false;
let cachedSpeechVoices = [];

function applyAmbientAudioSession() {
    if (typeof window.ensureAmbientAudioSession === 'function') {
        window.ensureAmbientAudioSession();
        return;
    }
    try {
        if (typeof navigator !== 'undefined' && 'audioSession' in navigator && navigator.audioSession) {
            navigator.audioSession.type = 'ambient';
        }
    } catch (e) {
        // 忽略不支援的瀏覽器環境
    }
}
applyAmbientAudioSession();

function refreshCachedSpeechVoices() {
    if (!('speechSynthesis' in window) || typeof window.speechSynthesis.getVoices !== 'function') {
        cachedSpeechVoices = [];
        return cachedSpeechVoices;
    }
    try {
        const list = window.speechSynthesis.getVoices() || [];
        if (list.length > 0) cachedSpeechVoices = list;
    } catch (e) {}
    return cachedSpeechVoices;
}

if ('speechSynthesis' in window && typeof window.speechSynthesis.addEventListener === 'function') {
    window.speechSynthesis.addEventListener('voiceschanged', refreshCachedSpeechVoices);
}
refreshCachedSpeechVoices();

function findPreferredChineseVoice() {
    const voices = refreshCachedSpeechVoices();
    if (!voices || voices.length === 0) return null;
    return voices.find(v => /^zh[-_]TW/i.test(v.lang || ''))
        || voices.find(v => /^zh/i.test(v.lang || '') || /chinese|mandarin|國語|中文|臺灣|台灣/i.test(v.name || ''))
        || null;
}

function hasUsableChineseSpeechSupport() {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') {
        return false;
    }
    const voices = refreshCachedSpeechVoices();
    if (voices.length > 0) {
        return Boolean(findPreferredChineseVoice());
    }
    // LINE 內建瀏覽器若 getVoices() 為空，通常無可用的系統 TTS 語音包，直接改走備援提示音
    if (IS_LINE_IN_APP_BROWSER) {
        return false;
    }
    return true;
}

function scheduleVoiceFallbackSuspend(delayMs = 280) {
    if (voiceFallbackSuspendTimer) {
        clearTimeout(voiceFallbackSuspendTimer);
        voiceFallbackSuspendTimer = null;
    }
    voiceFallbackSuspendTimer = setTimeout(() => {
        voiceFallbackSuspendTimer = null;
        try {
            if (voiceFallbackAudioCtx && voiceFallbackAudioCtx.state === 'running') {
                voiceFallbackAudioCtx.suspend().catch(() => {});
            }
        } catch (e) {}
    }, delayMs);
}

function ensureVoiceFallbackAudioContext() {
    try {
        applyAmbientAudioSession();
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        if (!voiceFallbackAudioCtx) {
            voiceFallbackAudioCtx = new AudioCtx();
        }
        return voiceFallbackAudioCtx;
    } catch (e) {
        return null;
    }
}

function playVoiceFallbackChime() {
    try {
        applyAmbientAudioSession();
        const ctx = ensureVoiceFallbackAudioContext();
        if (!ctx) return;

        const triggerChime = () => {
            try {
                if (!voiceFallbackAudioCtx || voiceFallbackAudioCtx.state !== 'running') return;
                const now = ctx.currentTime;
                const playTone = (freq, startOffset, duration) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'triangle';
                    osc.frequency.setValueAtTime(freq, now + startOffset);
                    gain.gain.setValueAtTime(0.0001, now + startOffset);
                    gain.gain.exponentialRampToValueAtTime(0.22, now + startOffset + 0.015);
                    gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.onended = () => {
                        try { osc.disconnect(); gain.disconnect(); } catch (_) {}
                    };
                    osc.start(now + startOffset);
                    osc.stop(now + startOffset + duration + 0.02);
                };
                playTone(880, 0, 0.09);
                playTone(1318.5, 0.085, 0.13);
                // 提示音播畢後立即 suspend，避免 AudioContext 常駐搶佔 iOS 音訊通道
                scheduleVoiceFallbackSuspend(280);
            } catch (e) {
                scheduleVoiceFallbackSuspend(150);
            }
        };

        if (ctx.state === 'suspended') {
            ctx.resume().then(triggerChime).catch(() => {});
        } else {
            triggerChime();
        }
    } catch (e) {}
}

// LINE 內建瀏覽器頂部警示橫幅初始化
(function initLineBrowserWarningBanner() {
    if (!IS_LINE_IN_APP_BROWSER) return;
    const banner = document.getElementById('lineBrowserVoiceWarningBanner');
    const closeBtn = document.getElementById('btnCloseLineBrowserBanner');
    if (banner) {
        banner.classList.remove('hidden');
    }
    if (closeBtn && banner) {
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            banner.classList.add('hidden');
        });
    }
})();

const VoiceQueue = {
    queue: [],
    maxSize: 4,
    debounceMs: 3000,
    isSpeaking: false,
    recentHistory: new Map(),
    _watchdogTimer: null,

    enqueue(text, options = {}) {
        if (!isVoiceEnabled || !text) return;
        const cleanText = String(text).trim();
        if (!cleanText) return;

        const priority = (options && options.priority === 'high') ? 'high' : 'normal';
        const bypassDebounce = Boolean(options && options.bypassDebounce);

        // 3 秒內相同文字防重複鎖（Debounce），高優先級關鍵提醒（如音樂開關）可略過防抖避免漏報
        const now = Date.now();
        for (const [k, ts] of this.recentHistory.entries()) {
            if (now - ts >= this.debounceMs) {
                this.recentHistory.delete(k);
            }
        }
        const lastTime = this.recentHistory.get(cleanText);
        if (!bypassDebounce && lastTime && (now - lastTime) < this.debounceMs) {
            return;
        }
        this.recentHistory.set(cleanText, now);

        // v5.34：高優先級語音（轉彎播報等）插隊到佇列最前，不等站牌／音樂播報唸完（不打斷正在唸的那句）
        // 佇列上限 4 句，滿載時優先淘汰最舊的一般語音，保護高優先級提醒不被擠掉
        if (priority === 'high') {
            const firstNormalIdx = this.queue.findIndex(item => item && item.priority !== 'high');
            if (firstNormalIdx >= 0) this.queue.splice(firstNormalIdx, 0, { text: cleanText, priority, retries: 0 });
            else this.queue.push({ text: cleanText, priority, retries: 0 });
        } else {
            this.queue.push({ text: cleanText, priority, retries: 0 });
        }
        while (this.queue.length > this.maxSize) {
            const normalDropIdx = this.queue.findIndex(item => item && item.priority !== 'high');
            if (normalDropIdx >= 0) {
                this.queue.splice(normalDropIdx, 1);
            } else {
                this.queue.shift();
            }
        }

        this.processNext();
    },

    processNext() {
        if (!isVoiceEnabled) {
            this.clear();
            return;
        }
        if (this.isSpeaking || this.queue.length === 0) return;

        const rawItem = this.queue.shift();
        const queueItem = (typeof rawItem === 'string')
            ? { text: rawItem, priority: 'normal', retries: 0 }
            : rawItem;
        const nextText = queueItem && queueItem.text ? queueItem.text : '';
        if (!nextText) return;

        // 若環境不支援 speechSynthesis 或無可用中文語音包，自動改用 Web Audio 清脆提示音效作為備援
        if (!hasUsableChineseSpeechSupport()) {
            this.isSpeaking = true;
            playVoiceFallbackChime();
            this._watchdogTimer = setTimeout(() => {
                this._watchdogTimer = null;
                this.isSpeaking = false;
                this.processNext();
            }, 320);
            return;
        }

        this.isSpeaking = true;
        let started = false;
        let fallbackChimePlayed = false;
        let startCheckTimer = null;

        try {
            applyAmbientAudioSession();
            if (window.speechSynthesis.paused) {
                window.speechSynthesis.resume();
            }
            const u = new SpeechSynthesisUtterance(nextText);
            u.lang = 'zh-TW';
            const zhVoice = findPreferredChineseVoice();
            if (zhVoice) {
                u.voice = zhVoice;
            }
            const baseRate = clampNum(systemNavConfig.voiceRate, 0.8, 1.5, DEFAULT_SYSTEM_CONFIG.voiceRate);
            u.rate = (typeof this.rateOverride === 'number' && Number.isFinite(this.rateOverride) && this.rateOverride > 0)
                ? clampNum(this.rateOverride, 0.8, 3.0, baseRate)
                : baseRate;

            let finished = false;
            const onComplete = () => {
                if (finished) return;
                finished = true;
                if (startCheckTimer) {
                    clearTimeout(startCheckTimer);
                    startCheckTimer = null;
                }
                if (this._watchdogTimer) {
                    clearTimeout(this._watchdogTimer);
                    this._watchdogTimer = null;
                }
                if (window._activeSpeechUtterance === u) {
                    window._activeSpeechUtterance = null;
                }
                this.isSpeaking = false;
                if (this.queue.length === 0) {
                    window.BgmPlayer?.setVoiceDucking(false);
                    try {
                        if ('speechSynthesis' in window && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
                            window.speechSynthesis.cancel();
                        }
                    } catch (e) {}
                }
                this.processNext();
            };

            u.onstart = () => {
                started = true;
                if (startCheckTimer) {
                    clearTimeout(startCheckTimer);
                    startCheckTimer = null;
                }
                window.BgmPlayer?.setVoiceDucking(true);
            };
            u.onend = onComplete;
            u.onerror = () => {
                if (!started && !fallbackChimePlayed) {
                    fallbackChimePlayed = true;
                    playVoiceFallbackChime();
                }
                // 高優先級提醒（例如開關音樂）若在尚未發聲前因 WebView 暫時中斷失敗，延遲重試一次補播
                if (!started && queueItem.priority === 'high' && (queueItem.retries || 0) < 1 && isVoiceEnabled) {
                    const retryItem = { text: nextText, priority: 'high', retries: (queueItem.retries || 0) + 1 };
                    setTimeout(() => {
                        if (!isVoiceEnabled) return;
                        this.queue.unshift(retryItem);
                        this.processNext();
                    }, 450);
                }
                onComplete();
            };

            // 若 WebView 吞掉 speechSynthesis（900ms 內未真正發聲），自動補播 Web Audio 備援提示音確保不完全無聲
            startCheckTimer = setTimeout(() => {
                startCheckTimer = null;
                if (!started && !finished && !fallbackChimePlayed && !window.speechSynthesis.speaking) {
                    fallbackChimePlayed = true;
                    playVoiceFallbackChime();
                }
            }, 900);

            // 安全保底：防止行動裝置瀏覽器偶發未觸發 onend 卡住佇列
            this._watchdogTimer = setTimeout(onComplete, 12000);

            // 將 SpeechSynthesisUtterance 實例保存於全域變數中，避免被瀏覽器垃圾回收機制中途切斷導致無聲
            window._activeSpeechUtterance = u;
            window.BgmPlayer?.setVoiceDucking(true);
            window.speechSynthesis.speak(u);
        } catch (e) {
            if (startCheckTimer) clearTimeout(startCheckTimer);
            if (!started && !fallbackChimePlayed) {
                playVoiceFallbackChime();
            }
            window._activeSpeechUtterance = null;
            this.isSpeaking = false;
            window.BgmPlayer?.setVoiceDucking(false);
            this.processNext();
        }
    },

    rateOverride: null,

    setRateOverride(rate) {
        if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
            this.rateOverride = clampNum(rate, 0.8, 3.0, DEFAULT_SYSTEM_CONFIG.voiceRate);
        } else {
            this.rateOverride = null;
        }
    },

    clearRateOverride() {
        this.rateOverride = null;
    },

    clear() {
        this.queue.length = 0;
        this.isSpeaking = false;
        this.recentHistory.clear();
        if (this._watchdogTimer) {
            clearTimeout(this._watchdogTimer);
            this._watchdogTimer = null;
        }
        window._activeSpeechUtterance = null;
        window.BgmPlayer?.setVoiceDucking(false);
        if ('speechSynthesis' in window) {
            try { window.speechSynthesis.cancel(); } catch (e) {}
        }
        scheduleVoiceFallbackSuspend(0);
    }
};
window.VoiceQueue = VoiceQueue;

function unlockSpeechSynthesis() {
    hasUnlockedVoiceAndAudio = true;
    // 1. 啟用 iOS Web Audio Session Ambient 混音模式（嚴禁建立無聲 AudioContext / Audio 元素，避免搶佔背景音樂焦點）
    applyAmbientAudioSession();
    // 2. 僅以純 speechSynthesis 喚醒語音清單與暫停狀態
    if ('speechSynthesis' in window) {
        try {
            refreshCachedSpeechVoices();
            if (window.speechSynthesis.paused) {
                window.speechSynthesis.resume();
            }
        } catch (e) {}
    }
}
window.unlockSpeechSynthesis = unlockSpeechSynthesis;

// 首次使用者點擊畫面時同步喚醒 speechSynthesis 與設定 Ambient 混音模式
(function bindFirstGestureAudioAndSpeechUnlock() {
    const onFirstGesture = () => {
        if (!hasUnlockedVoiceAndAudio) {
            unlockSpeechSynthesis();
        }
        window.removeEventListener('pointerdown', onFirstGesture, true);
        window.removeEventListener('touchstart', onFirstGesture, true);
        window.removeEventListener('click', onFirstGesture, true);
    };
    window.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
    window.addEventListener('touchstart', onFirstGesture, { capture: true, passive: true });
    window.addEventListener('click', onFirstGesture, { capture: true, passive: true });
})();

function speakText(text, options = {}) {
    if (!isVoiceEnabled || !text) return;
    applyAmbientAudioSession();
    if ('speechSynthesis' in window) {
        try {
            if (window.speechSynthesis.paused) {
                window.speechSynthesis.resume();
            }
        } catch (e) {}
    }
    VoiceQueue.enqueue(text, options);
}

// 🚀 綁定語音開關按鈕切換邏輯
document.getElementById('voiceToggleBtn').onclick = () => {
    isVoiceEnabled = !isVoiceEnabled;
    const btn = document.getElementById('voiceToggleBtn');
    const icon = document.getElementById('voiceIcon');
    const label = document.getElementById('voiceLabel');
    
    if (isVoiceEnabled) {
        // 開啟狀態的樣式 (紫色)
        btn.className = "bg-indigo-500 text-white w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95 border border-indigo-400";
        icon.className = "fa-solid fa-volume-high text-base";
        label.innerText = "語音開";
        applyAmbientAudioSession();
        // 先清除可能卡住的 speechSynthesis 佇列再透過 speechSynthesis 測試發聲
        VoiceQueue.clear();
        if ('speechSynthesis' in window) {
            try {
                if (window.speechSynthesis.paused) {
                    window.speechSynthesis.resume();
                }
            } catch (e) {}
        }
        speakText("語音播報已開啟", { priority: 'high', bypassDebounce: true }); // 唸出提示音
    } else {
        // 關閉狀態的樣式 (灰色)
        btn.className = "bg-gray-400 text-white w-11 h-11 rounded-2xl shadow-lg flex flex-col items-center justify-center active:scale-95 border border-gray-300";
        icon.className = "fa-solid fa-volume-xmark text-base";
        label.innerText = "語音關";
        
        // 切換為「語音關」時，呼叫 speechSynthesis.cancel() 並清空排隊佇列
        VoiceQueue.clear();
    }
};

function vibrate(pattern) { if ('vibrate' in navigator) navigator.vibrate(pattern); }

// ==========================================
// 🛣️ 來回重複路段「往右側平行偏移（雙線分離顯示）」視覺座標引擎
// - 資料與距離維持真實道路中心線座標不變（不汙染 route.points 與距離計算）
// - 在 MapLibre 路線圖層與編輯/手繪節點渲染時，自動偵測同一條路線上與既有線段重疊或反向折返（距離 < 15m）的路段，
//   依該段行進方向往右側平行偏移（約 5.5px 隨地圖縮放比例適度錯開），讓去程與回程雙線並排清楚可辨識
// ==========================================
function pointToSegmentDistMeters(pLng, pLat, aLng, aLat, bLng, bLat) {
    const cosLat = Math.cos(((pLat + aLat) * 0.5 * Math.PI) / 180);
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * cosLat;

    const px = (pLng - aLng) * mPerDegLng;
    const py = (pLat - aLat) * mPerDegLat;
    const bx = (bLng - aLng) * mPerDegLng;
    const by = (bLat - aLat) * mPerDegLat;

    const lenSq = bx * bx + by * by;
    if (lenSq <= 0.0001) {
        return Math.hypot(px, py);
    }
    const t = Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
    const projX = t * bx;
    const projY = t * by;
    return Math.hypot(px - projX, py - projY);
}

function computeVisualRightOffsetCoords(points) {
    if (!Array.isArray(points) || points.length === 0) return [];
    const n = points.length;
    if (n < 2) {
        return points.map(p => ({ lng: p.lng, lat: p.lat, dLng: 0, dLat: 0, isOffset: false }));
    }

    // 1. 計算累積里程 (cumM) 與每個點的穩定前進方向角 (bearings)
    const cumM = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
        if (points[i].isSegmentStart) {
            cumM[i] = cumM[i - 1];
        } else {
            cumM[i] = cumM[i - 1] + getDistanceKm(points[i - 1].lng, points[i - 1].lat, points[i].lng, points[i].lat) * 1000;
        }
    }

    const bearings = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
        let found = false;
        for (let k = i + 1; k < n; k++) {
            if (points[k].isSegmentStart) break;
            const dM = cumM[k] - cumM[i];
            if (dM >= 1.2) {
                bearings[i] = getBearing(points[i].lng, points[i].lat, points[k].lng, points[k].lat);
                found = true;
                break;
            }
        }
        if (!found) {
            for (let k = i - 1; k >= 0; k--) {
                if (points[k + 1]?.isSegmentStart) break;
                const dM = cumM[i] - cumM[k];
                if (dM >= 1.2) {
                    bearings[i] = getBearing(points[k].lng, points[k].lat, points[i].lng, points[i].lat);
                    found = true;
                    break;
                }
            }
        }
        if (!found && typeof points[i].bearing === 'number') {
            bearings[i] = points[i].bearing;
        }
    }

    // 2. 偵測每個節點是否與先前已走過的線段重疊或反向折返（距離 < 15m）
    const rawOverlapLevel = new Array(n).fill(0);
    for (let i = 1; i < n; i++) {
        const pI = points[i];
        const bI = bearings[i];
        let isOverlappingEarlier = false;

        for (let j = 0; j < i - 1; j++) {
            if (points[j + 1]?.isSegmentStart) continue;
            const pathGapM = cumM[i] - cumM[j + 1];
            if (pathGapM < 10) break;

            // 快速經緯度 Bounding Box 過濾（約 22m 範圍）
            if (Math.abs(pI.lat - points[j].lat) > 0.00022 && Math.abs(pI.lat - points[j + 1].lat) > 0.00022) continue;
            if (Math.abs(pI.lng - points[j].lng) > 0.00025 && Math.abs(pI.lng - points[j + 1].lng) > 0.00025) continue;

            const segDistM = pointToSegmentDistMeters(
                pI.lng, pI.lat,
                points[j].lng, points[j].lat,
                points[j + 1].lng, points[j + 1].lat
            );

            if (segDistM < 15) {
                const angleDiff = getAngleDiff(bI, bearings[j]);
                // 若為反向折返 (angleDiff >= 90°)，只要路徑間隔 >= 10m 即判定為回程折返；
                // 若為同向重疊 (angleDiff < 90°)，路徑間隔 >= 42m 判定為重疊繞回
                if ((angleDiff >= 90 && pathGapM >= 10) || pathGapM >= 42) {
                    isOverlappingEarlier = true;
                    break;
                }
            }
        }

        if (isOverlappingEarlier) {
            rawOverlapLevel[i] = 1;
        }
    }

    // 3. 針對短暫 1~2 點缺口進行填補並做平滑過渡，避免路口或折返頂點出現鋸齒跳動
    const filledLevel = [...rawOverlapLevel];
    for (let i = 1; i < n - 1; i++) {
        if (filledLevel[i] === 0 && filledLevel[i - 1] === 1 && filledLevel[i + 1] === 1) {
            filledLevel[i] = 1;
        }
    }
    const smoothFactor = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
        const prev = filledLevel[Math.max(0, i - 1)];
        const curr = filledLevel[i];
        const next = filledLevel[Math.min(n - 1, i + 1)];
        smoothFactor[i] = prev * 0.22 + curr * 0.56 + next * 0.22;
    }

    // 4. 依當前地圖縮放層級換算約 5.5px 對應的實際公尺偏移量（限制於 3.6m ~ 8.5m 之間）
    let currentZoom = 16.8;
    try {
        if (typeof map !== 'undefined' && map && typeof map.getZoom === 'function') {
            currentZoom = map.getZoom();
        }
    } catch (e) {}
    const metersPerPx = (156543.03392 * Math.cos((24.95 * Math.PI) / 180)) / Math.pow(2, currentZoom + 1);
    const baseOffsetMeters = Math.max(3.6, Math.min(8.5, metersPerPx * 5.8));

    const result = new Array(n);
    for (let i = 0; i < n; i++) {
        const pt = points[i];
        const factor = smoothFactor[i];
        if (factor <= 0.02) {
            result[i] = { lng: pt.lng, lat: pt.lat, dLng: 0, dLat: 0, isOffset: false };
            continue;
        }

        const offsetM = baseOffsetMeters * factor;
        const rightRad = (((bearings[i] + 90) % 360) * Math.PI) / 180;
        const eastM = offsetM * Math.sin(rightRad);
        const northM = offsetM * Math.cos(rightRad);

        const dLat = northM / 111320;
        const cosLat = Math.max(0.2, Math.cos((pt.lat * Math.PI) / 180));
        const dLng = eastM / (111320 * cosLat);

        result[i] = {
            lng: Number((pt.lng + dLng).toFixed(6)),
            lat: Number((pt.lat + dLat).toFixed(6)),
            dLng,
            dLat,
            isOffset: true
        };
    }

    return result;
}

// 取得目前對應 points 的支線星期停用遮罩（編輯模式下不隱藏支線，保留完整可編輯視覺；未設定 daySegments 時回傳 null 零開銷）
function resolveInactiveDayEdgeMaskForPoints(points) {
    if (!Array.isArray(points) || points.length < 2) return null;
    if (typeof isEditingMode !== 'undefined' && isEditingMode) return null;
    if (typeof buildInactiveDayEdgeMaskForRoute !== 'function') return null;
    let route = null;
    if (typeof getActivePlaybackOrFollowRoute === 'function') {
        const active = getActivePlaybackOrFollowRoute();
        if (active && active.points === points) route = active;
    }
    if (!route && Array.isArray(savedRoutes) && typeof selectedRouteIdx === 'number' && selectedRouteIdx >= 0) {
        const candidate = savedRoutes[selectedRouteIdx];
        if (candidate && candidate.points === points) route = candidate;
    }
    if (!route) return null;
    return buildInactiveDayEdgeMaskForRoute(route);
}

// ==========================================
// 🛣️ 路線視覺平順去抖動引擎 & 🔄 迴轉（U-Turn）防呆偵測引擎（無底圖新路同樣生效）
// - 僅作用於渲染座標，絕不改動原始 route.points 或導航吸附核心邏輯
// ==========================================
function simplifyCoordsDouglasPeuckerMeters(coords, epsilonM = 1.6) {
    if (!Array.isArray(coords) || coords.length <= 2) return coords;
    const n = coords.length;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length > 0) {
        const [startIdx, endIdx] = stack.pop();
        if (endIdx - startIdx <= 1) continue;
        let maxDistM = -1;
        let maxIdx = -1;
        const a = coords[startIdx];
        const b = coords[endIdx];
        for (let i = startIdx + 1; i < endIdx; i++) {
            const dM = pointToSegmentDistMeters(coords[i][0], coords[i][1], a[0], a[1], b[0], b[1]);
            if (dM > maxDistM) {
                maxDistM = dM;
                maxIdx = i;
            }
        }
        if (maxDistM > epsilonM && maxIdx > startIdx && maxIdx < endIdx) {
            keep[maxIdx] = 1;
            stack.push([startIdx, maxIdx], [maxIdx, endIdx]);
        }
    }
    const result = [];
    for (let i = 0; i < n; i++) {
        if (keep[i]) result.push(coords[i]);
    }
    return result.length >= 2 ? result : [coords[0], coords[n - 1]];
}

function chaikinSmoothClampedMeters(coords, maxCutM = 4.2) {
    if (!Array.isArray(coords) || coords.length < 3) return coords;
    const out = [coords[0]];
    for (let i = 1; i < coords.length - 1; i++) {
        const prev = coords[i - 1];
        const curr = coords[i];
        const next = coords[i + 1];
        const dPrev = getDistanceKm(prev[0], prev[1], curr[0], curr[1]) * 1000;
        const dNext = getDistanceKm(curr[0], curr[1], next[0], next[1]) * 1000;
        if (dPrev < 0.4 || dNext < 0.4) {
            out.push(curr);
            continue;
        }
        const fPrev = Math.min(0.25, maxCutM / dPrev);
        const fNext = Math.min(0.25, maxCutM / dNext);
        out.push([
            curr[0] + (prev[0] - curr[0]) * fPrev,
            curr[1] + (prev[1] - curr[1]) * fPrev
        ]);
        out.push([
            curr[0] + (next[0] - curr[0]) * fNext,
            curr[1] + (next[1] - curr[1]) * fNext
        ]);
    }
    out.push(coords[coords.length - 1]);
    return out;
}

function smoothRouteLineCoords(coords) {
    if (!Array.isArray(coords) || coords.length < 3) return coords;
    // 路線編輯模式下保留原始節點 1:1 對齊，不套用視覺平滑
    if (typeof isEditingMode !== 'undefined' && isEditingMode) return coords;

    // 1. 移除極近重複點（< 0.6m），嚴格保留頭尾端點以確保相鄰線段無縫銜接
    const deduped = [coords[0]];
    for (let i = 1; i < coords.length - 1; i++) {
        const prev = deduped[deduped.length - 1];
        const dM = getDistanceKm(prev[0], prev[1], coords[i][0], coords[i][1]) * 1000;
        if (dM >= 0.6) deduped.push(coords[i]);
    }
    deduped.push(coords[coords.length - 1]);
    if (deduped.length < 3) return deduped;

    // 2. 輕量去抖動（1.6m 容差），過濾 GPS 微幅飄移鋸齒並完整保留真實轉折與迴轉頂點
    const dejittered = simplifyCoordsDouglasPeuckerMeters(deduped, 1.6);
    if (dejittered.length < 3) return dejittered;

    // 3. 兩階段限距圓角平滑（單側最大切角 4.2m -> 2.0m），確保長直線不切建築、彎道自然圓潤
    const pass1 = chaikinSmoothClampedMeters(dejittered, 4.2);
    return chaikinSmoothClampedMeters(pass1, 2.0);
}

// 🔄 偵測路線上所有 150° ~ 180° 大角度迴轉折返頂點（純節點幾何計算，無底圖新路同樣精準生效）
function detectRouteUTurns(pts, cumMeters = null, inactiveEdgeMask = null) {
    if (!Array.isArray(pts) || pts.length < 3) return [];
    const cum = (Array.isArray(cumMeters) && cumMeters.length === pts.length)
        ? cumMeters
        : buildCumulativeRouteMeters(pts);
    const n = pts.length;
    const uturns = [];
    let lastUTurnDistM = -999;

    const isInactiveNode = (idx) => Boolean(
        inactiveEdgeMask && (inactiveEdgeMask[idx] === 1 || inactiveEdgeMask[idx + 1] === 1)
    );

    for (let i = 1; i < n - 1; i++) {
        if (pts[i]?.isSegmentStart || isInactiveNode(i)) continue;
        const cornerDistM = cum[i] || 0;
        if (cornerDistM - lastUTurnDistM < 25) continue;

        let inIdx = i - 1;
        while (
            inIdx > 0 &&
            !pts[inIdx + 1]?.isSegmentStart &&
            !(inactiveEdgeMask && inactiveEdgeMask[inIdx + 1] === 1) &&
            (cornerDistM - (cum[inIdx] || 0)) < 16
        ) {
            inIdx--;
        }
        const inSpanM = cornerDistM - (cum[inIdx] || 0);
        if (inSpanM < 7) continue;

        let outIdx = i + 1;
        while (
            outIdx < n - 1 &&
            !pts[outIdx]?.isSegmentStart &&
            !(inactiveEdgeMask && inactiveEdgeMask[outIdx] === 1) &&
            ((cum[outIdx] || 0) - cornerDistM) < 16
        ) {
            outIdx++;
        }
        if (pts[outIdx]?.isSegmentStart || (inactiveEdgeMask && inactiveEdgeMask[outIdx] === 1)) continue;
        const outSpanM = (cum[outIdx] || 0) - cornerDistM;
        if (outSpanM < 7) continue;

        const inChordM = getDistanceKm(pts[inIdx].lng, pts[inIdx].lat, pts[i].lng, pts[i].lat) * 1000;
        const outChordM = getDistanceKm(pts[i].lng, pts[i].lat, pts[outIdx].lng, pts[outIdx].lat) * 1000;
        if (inChordM < 5.5 || outChordM < 5.5) continue;

        const inBearing = getBearing(pts[inIdx].lng, pts[inIdx].lat, pts[i].lng, pts[i].lat);
        const outBearing = getBearing(pts[i].lng, pts[i].lat, pts[outIdx].lng, pts[outIdx].lat);
        const angleDiff = getAngleDiff(inBearing, outBearing);
        const absAngle = Math.abs(angleDiff);

        if (absAngle >= 150) {
            // 在局部視窗（向前最多 5 點 / 18m）內鎖定沿進入方向延伸最遠的真實折返頂點
            const inRad = (inBearing * Math.PI) / 180;
            const dirEast = Math.sin(inRad);
            const dirNorth = Math.cos(inRad);
            const cosLat = Math.max(0.2, Math.cos((pts[i].lat * Math.PI) / 180));

            let bestApexIdx = i;
            let bestForwardProj = 0;
            let bestAbsAngle = absAngle;
            let bestAngleDiff = angleDiff;
            let bestInBearing = inBearing;
            let bestOutIdx = outIdx;
            let bestOutBearing = outBearing;

            for (let c = i + 1; c <= Math.min(n - 2, i + 5); c++) {
                if (pts[c]?.isSegmentStart || isInactiveNode(c)) break;
                const cDist = cum[c] || 0;
                if (cDist - cornerDistM > 18) break;
                const dNorth = (pts[c].lat - pts[i].lat) * 111320;
                const dEast = (pts[c].lng - pts[i].lng) * 111320 * cosLat;
                const projM = dEast * dirEast + dNorth * dirNorth;

                let cOut = c + 1;
                while (
                    cOut < n - 1 &&
                    !pts[cOut]?.isSegmentStart &&
                    !(inactiveEdgeMask && inactiveEdgeMask[cOut] === 1) &&
                    ((cum[cOut] || 0) - cDist) < 16
                ) {
                    cOut++;
                }
                const cOutB = getBearing(pts[c].lng, pts[c].lat, pts[cOut].lng, pts[cOut].lat);
                const cDiff = getAngleDiff(inBearing, cOutB);
                const cAbs = Math.abs(cDiff);

                if (cAbs >= 145 && (projM > bestForwardProj + 0.5 || (Math.abs(projM - bestForwardProj) <= 0.5 && cAbs > bestAbsAngle))) {
                    bestForwardProj = projM;
                    bestApexIdx = c;
                    bestAbsAngle = cAbs;
                    bestAngleDiff = cDiff;
                    bestOutIdx = cOut;
                    bestOutBearing = cOutB;
                }
            }

            // 判斷實際左／右迴轉方向（依台灣靠右行駛習慣）：
            // 以進入方向 (bestInBearing) 之「右側法向量」計算回程節點相對來程的側向偏移（公尺）：
            // - 僅在回程節點明確偏向來程右側 > 3.0m（真實順時針右迴轉圓環／右側掉頭彎）時顯示右迴轉；
            // - 其餘（回程位於左側，或窄巷原路折返重疊）一律採台灣標準靠右行駛「向上後左彎折返 (uturn-left)」
            const apexPt = pts[bestApexIdx];
            const outPt = pts[bestOutIdx];
            const midOutIdx = Math.min(n - 1, Math.max(bestApexIdx + 1, Math.floor((bestApexIdx + bestOutIdx) / 2)));
            const midOutPt = pts[midOutIdx] || outPt;
            const inRadFinal = (bestInBearing * Math.PI) / 180;
            const rightEast = Math.cos(inRadFinal);
            const rightNorth = -Math.sin(inRadFinal);
            const apexCosLat = Math.max(0.2, Math.cos((apexPt.lat * Math.PI) / 180));
            const calcLateralRightM = (targetPt) => {
                const dN = (targetPt.lat - apexPt.lat) * 111320;
                const dE = (targetPt.lng - apexPt.lng) * 111320 * apexCosLat;
                return dE * rightEast + dN * rightNorth;
            };
            const outLatRightM = calcLateralRightM(outPt);
            const midLatRightM = calcLateralRightM(midOutPt);
            const effectiveLateralRightM = (Math.abs(midLatRightM) > Math.abs(outLatRightM)) ? midLatRightM : outLatRightM;
            const uturnDir = (effectiveLateralRightM > 3.0) ? 'uturn-right' : 'uturn-left';

            const apexDistM = cum[bestApexIdx] || 0;
            lastUTurnDistM = apexDistM;
            i = bestApexIdx;

            uturns.push({
                apexIdx: bestApexIdx,
                afterIdx: bestOutIdx,
                apexDistM,
                lng: pts[bestApexIdx].lng,
                lat: pts[bestApexIdx].lat,
                inBearing: bestInBearing,
                outBearing: bestOutBearing,
                absAngle: bestAbsAngle,
                dir: uturnDir
            });
        }
    }

    return uturns;
}

const routeUTurnCacheWeakMap = new WeakMap();
function getCachedRouteUTurns(points, inactiveEdgeMask = null) {
    if (!Array.isArray(points) || points.length < 3) return [];
    let maskKey = 'none';
    if (inactiveEdgeMask && inactiveEdgeMask.length === points.length) {
        let count = 0;
        let sum = 0;
        for (let i = 0; i < inactiveEdgeMask.length; i++) {
            if (inactiveEdgeMask[i] === 1) {
                count++;
                sum = (sum + i) % 1000003;
            }
        }
        maskKey = `${count}_${sum}`;
    }
    const cacheKey = `${points.length}_${maskKey}`;
    const existing = routeUTurnCacheWeakMap.get(points);
    if (existing && existing.key === cacheKey) {
        return existing.uturns;
    }
    const uturns = detectRouteUTurns(points, null, inactiveEdgeMask);
    routeUTurnCacheWeakMap.set(points, { key: cacheKey, uturns });
    return uturns;
}

// 沿前方點亮道路帶繪製順向白色流動小箭頭（>>>），自動停在點亮截點或迴轉頂點前
function buildRibbonDirectionArrowsGeoJSON(litFeatures, flowOffsetM = 0, hasUTurnTip = false) {
    if (!Array.isArray(litFeatures) || litFeatures.length === 0) return emptyGeoJSON();
    const arrowFeatures = [];
    const spacingM = 22;
    const tipMarginM = hasUTurnTip ? 14 : 8;

    for (let f = 0; f < litFeatures.length; f++) {
        const coords = litFeatures[f]?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;

        let totalLenM = 0;
        const segLens = new Array(coords.length - 1);
        for (let i = 0; i < coords.length - 1; i++) {
            const len = getDistanceKm(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]) * 1000;
            segLens[i] = len;
            totalLenM += len;
        }
        if (totalLenM < 12) continue;

        const maxArrowDistM = Math.max(0, totalLenM - tipMarginM);
        let nextDistM = 8 + (flowOffsetM % spacingM);
        if (nextDistM > maxArrowDistM && maxArrowDistM >= 8) {
            nextDistM = maxArrowDistM * 0.55;
        }

        let accumM = 0;
        for (let i = 0; i < coords.length - 1 && arrowFeatures.length < 40; i++) {
            const segLen = segLens[i];
            const segEndM = accumM + segLen;
            if (segLen >= 0.3) {
                const bearing = getBearing(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
                while (nextDistM <= segEndM && nextDistM <= maxArrowDistM && arrowFeatures.length < 40) {
                    const frac = Math.min(1, Math.max(0, (nextDistM - accumM) / segLen));
                    arrowFeatures.push({
                        type: 'Feature',
                        geometry: {
                            type: 'Point',
                            coordinates: [
                                coords[i][0] + (coords[i + 1][0] - coords[i][0]) * frac,
                                coords[i][1] + (coords[i + 1][1] - coords[i][1]) * frac
                            ]
                        },
                        properties: { bearing }
                    });
                    nextDistM += spacingM;
                }
            }
            accumM = segEndM;
        }
    }

    return { type: 'FeatureCollection', features: arrowFeatures };
}

// 優化軌跡圖層更新：合併連續同狀態線段，套用來回重複路段右側平行偏移與平順去抖動幾何（若遇到 isSegmentStart 獨立手繪線段則斷開不自動接頭尾）
function buildRouteLayerFeatures(points, inactiveEdgeMask = null) {
    const musicFeatures = [], silentFeatures = [], inactiveFeatures = [];
    let lastVisualCoord = null;
    if (Array.isArray(points) && points.length >= 2) {
        const visualPts = computeVisualRightOffsetCoords(points);
        lastVisualCoord = [visualPts[visualPts.length - 1].lng, visualPts[visualPts.length - 1].lat];
        const getEdgeKind = (idx) => {
            if (inactiveEdgeMask && inactiveEdgeMask[idx] === 1) return 'inactive';
            return Boolean(points[idx].musicActive) ? 'music' : 'silent';
        };
        const pushSegment = (kind, coords) => {
            if (coords.length < 2) return;
            const smoothedCoords = smoothRouteLineCoords(coords);
            const feature = { type: 'Feature', geometry: { type: 'LineString', coordinates: smoothedCoords } };
            if (kind === 'inactive') inactiveFeatures.push(feature);
            else if (kind === 'music') musicFeatures.push(feature);
            else silentFeatures.push(feature);
        };

        let currentCoords = [[visualPts[0].lng, visualPts[0].lat]];
        let currentKind = getEdgeKind(1);

        for (let i = 1; i < points.length; i++) {
            const pt = points[i];
            const vPt = visualPts[i];
            const edgeKind = getEdgeKind(i);

            // 若為獨立手繪筆畫起點 (isSegmentStart === true)，先結束前一段，嚴禁將前段尾巴與新筆畫起點連成跨區直線
            if (pt.isSegmentStart) {
                pushSegment(currentKind, currentCoords);
                currentCoords = [[vPt.lng, vPt.lat]];
                currentKind = (i + 1 < points.length && !points[i + 1].isSegmentStart)
                    ? getEdgeKind(i + 1)
                    : edgeKind;
                continue;
            }

            if (edgeKind === currentKind) {
                currentCoords.push([vPt.lng, vPt.lat]);
            } else {
                pushSegment(currentKind, currentCoords);
                const prevVPt = visualPts[i - 1];
                currentCoords = [[prevVPt.lng, prevVPt.lat], [vPt.lng, vPt.lat]];
                currentKind = edgeKind;
            }
        }
        pushSegment(currentKind, currentCoords);
    }
    return { musicFeatures, silentFeatures, inactiveFeatures, lastVisualCoord };
}

function updateRouteLayers(points, throttleMs = 0) {
    if (throttleMs > 0) {
        const now = performance.now();
        if (now - lastRouteLayerRenderTime < throttleMs) return;
        lastRouteLayerRenderTime = now;
    } else {
        lastRouteLayerRenderTime = performance.now();
    }

    const inactiveMask = resolveInactiveDayEdgeMaskForPoints(points);
    const { musicFeatures, silentFeatures, inactiveFeatures } = buildRouteLayerFeatures(points, inactiveMask);
    cachedBgRouteGeoJSON = emptyGeoJSON();
    cachedFutureMusicRouteGeoJSON = emptyGeoJSON();
    cachedFutureSilentRouteGeoJSON = emptyGeoJSON();
    cachedMusicRouteGeoJSON = { type: 'FeatureCollection', features: musicFeatures };
    cachedSilentRouteGeoJSON = { type: 'FeatureCollection', features: silentFeatures };
    cachedRibbonArrowsGeoJSON = emptyGeoJSON();
    cachedUTurnBadgeGeoJSON = emptyGeoJSON();
    cachedInactiveDayBranchGeoJSON = { type: 'FeatureCollection', features: inactiveFeatures };
    ensureCustomRouteSourcesAndLayers();
    map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);
    map.getSource('route-future-music')?.setData(cachedFutureMusicRouteGeoJSON);
    map.getSource('route-future-silent')?.setData(cachedFutureSilentRouteGeoJSON);
    map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
    map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
    map.getSource('route-ribbon-arrows-source')?.setData(cachedRibbonArrowsGeoJSON);
    map.getSource('route-uturn-badge-source')?.setData(cachedUTurnBadgeGeoJSON);
    map.getSource('route-inactive-day-branch')?.setData(cachedInactiveDayBranchGeoJSON);
}

// 🎯 路線編輯器「標記模式」高亮被選中節點所屬的同向連續路段，並暫時降低其他非選中路段不透明度
function highlightEditorMarkerSegment(points, lockedIdx, precomputedVisualPts = null) {
    if (!map || !Array.isArray(points) || points.length < 2) return;
    const n = points.length;
    const idx = Math.min(Math.max(Math.floor(Number(lockedIdx)), 0), n - 1);
    if (!Number.isFinite(idx)) return;

    ensureCustomRouteSourcesAndLayers();
    const visualPts = (Array.isArray(precomputedVisualPts) && precomputedVisualPts.length === n)
        ? precomputedVisualPts
        : computeVisualRightOffsetCoords(points);

    const lockedIsOffset = Boolean(visualPts[idx]?.isOffset);
    const lockedMusicOn = Boolean(points[idx]?.musicActive !== undefined ? points[idx].musicActive : points[idx]?.music);

    const isSharpUTurnAt = (k) => {
        if (k <= 1 || k >= n - 2) return false;
        if (points[k]?.isSegmentStart || points[k + 1]?.isSegmentStart) return false;
        const prev = points[Math.max(0, k - 2)];
        const curr = points[k];
        const next = points[Math.min(n - 1, k + 2)];
        const d1 = getDistanceKm(prev.lng, prev.lat, curr.lng, curr.lat) * 1000;
        const d2 = getDistanceKm(curr.lng, curr.lat, next.lng, next.lat) * 1000;
        if (d1 < 3 || d2 < 3) return false;
        const b1 = getBearing(prev.lng, prev.lat, curr.lng, curr.lat);
        const b2 = getBearing(curr.lng, curr.lat, next.lng, next.lat);
        return getAngleDiff(b1, b2) >= 125;
    };

    let segStart = idx;
    while (segStart > 0) {
        if (points[segStart]?.isSegmentStart) break;
        const prevIdx = segStart - 1;
        const prevIsOffset = Boolean(visualPts[prevIdx]?.isOffset);
        const prevMusicOn = Boolean(points[prevIdx]?.musicActive !== undefined ? points[prevIdx].musicActive : points[prevIdx]?.music);
        if (prevIsOffset !== lockedIsOffset || prevMusicOn !== lockedMusicOn) break;
        if (prevIdx !== idx && isSharpUTurnAt(prevIdx)) {
            segStart = prevIdx;
            break;
        }
        segStart = prevIdx;
    }

    let segEnd = idx;
    while (segEnd < n - 1) {
        const nextIdx = segEnd + 1;
        if (points[nextIdx]?.isSegmentStart) break;
        const nextIsOffset = Boolean(visualPts[nextIdx]?.isOffset);
        const nextMusicOn = Boolean(points[nextIdx]?.musicActive !== undefined ? points[nextIdx].musicActive : points[nextIdx]?.music);
        if (nextIsOffset !== lockedIsOffset || nextMusicOn !== lockedMusicOn) break;
        segEnd = nextIdx;
        if (nextIdx !== idx && isSharpUTurnAt(nextIdx)) break;
    }

    // 確保至少包含 2 個點可形成高亮線段
    if (segEnd === segStart) {
        if (segEnd + 1 < n && !points[segEnd + 1]?.isSegmentStart) segEnd += 1;
        else if (segStart > 0 && !points[segStart]?.isSegmentStart) segStart -= 1;
    }

    const coords = [];
    for (let k = segStart; k <= segEnd; k++) {
        const v = visualPts[k] || points[k];
        if (v && Number.isFinite(v.lng) && Number.isFinite(v.lat)) {
            coords.push([v.lng, v.lat]);
        }
    }

    if (coords.length >= 2) {
        const smoothed = smoothRouteLineCoords(coords);
        const highlightGeoJSON = {
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                properties: {
                    lineColor: lockedMusicOn ? '#22c55e' : '#3b82f6'
                },
                geometry: {
                    type: 'LineString',
                    coordinates: smoothed
                }
            }]
        };
        map.getSource('editor-marker-highlight-route')?.setData(highlightGeoJSON);

        // 暫時降低非選中平行路段的不透明度，讓被鎖定的同向連續路段一目了然
        try {
            if (map.getLayer('route-silent-casing')) map.setPaintProperty('route-silent-casing', 'line-opacity', 0.25);
            if (map.getLayer('route-silent-line')) map.setPaintProperty('route-silent-line', 'line-opacity', 0.28);
            if (map.getLayer('route-music-casing')) map.setPaintProperty('route-music-casing', 'line-opacity', 0.25);
            if (map.getLayer('route-music-line')) map.setPaintProperty('route-music-line', 'line-opacity', 0.28);
        } catch (e) {}
    }
}
window.highlightEditorMarkerSegment = highlightEditorMarkerSegment;

function clearEditorMarkerSegmentHighlight() {
    if (!map) return;
    try {
        map.getSource('editor-marker-highlight-route')?.setData(emptyGeoJSON());
        if (map.getLayer('route-silent-casing')) map.setPaintProperty('route-silent-casing', 'line-opacity', 0.94);
        if (map.getLayer('route-silent-line')) map.setPaintProperty('route-silent-line', 'line-opacity', 1.0);
        if (map.getLayer('route-music-casing')) map.setPaintProperty('route-music-casing', 'line-opacity', 0.94);
        if (map.getLayer('route-music-line')) map.setPaintProperty('route-music-line', 'line-opacity', 1.0);
    } catch (e) {}
}
window.clearEditorMarkerSegmentHighlight = clearEditorMarkerSegmentHighlight;

// ==========================================
// 👾 動態軌跡變色（小精靈吃路線）與路線進度／雙層語音預警核心輔助函數
// - 已行駛路段（索引 0 至 currentTrackIndex）：渲染於 bg-route（半透明淺灰平滑道路帶）
// - 前方點亮路段（currentTrackIndex 至前方設定點亮公尺數，若遇迴轉則先於迴轉頂點截斷）：雙層填滿高亮主色帶＋順向流動小箭頭＋迴轉 U 型徽章
// - 遠期未行駛路段（超過點亮距離或迴轉頂點之後）：低透明度未點亮底色
// ==========================================
function updateProgressRouteLayers(points, currentTrackIndex, exactPos = null, throttleMs = 0) {
    if (throttleMs > 0) {
        const now = performance.now();
        if (now - lastRouteLayerRenderTime < throttleMs) return;
        lastRouteLayerRenderTime = now;
    } else {
        lastRouteLayerRenderTime = performance.now();
    }

    ensureCustomRouteSourcesAndLayers();

    if (!Array.isArray(points) || points.length < 2) {
        cachedBgRouteGeoJSON = emptyGeoJSON();
        cachedFutureMusicRouteGeoJSON = emptyGeoJSON();
        cachedFutureSilentRouteGeoJSON = emptyGeoJSON();
        cachedMusicRouteGeoJSON = emptyGeoJSON();
        cachedSilentRouteGeoJSON = emptyGeoJSON();
        cachedRibbonArrowsGeoJSON = emptyGeoJSON();
        cachedUTurnBadgeGeoJSON = emptyGeoJSON();
        map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);
        map.getSource('route-future-music')?.setData(cachedFutureMusicRouteGeoJSON);
        map.getSource('route-future-silent')?.setData(cachedFutureSilentRouteGeoJSON);
        map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
        map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
        map.getSource('route-ribbon-arrows-source')?.setData(cachedRibbonArrowsGeoJSON);
        map.getSource('route-uturn-badge-source')?.setData(cachedUTurnBadgeGeoJSON);
        return;
    }

    const maxIdx = points.length - 1;
    const clampedIdx = Math.min(Math.max(Math.floor(currentTrackIndex), 0), maxIdx);

    // 1. 已行駛路段（0 至 currentTrackIndex）：半透明淺灰色平滑道路帶 (bg-route)
    const traveledFeatures = [];
    let currentTraveledCoords = [];
    for (let i = 0; i <= clampedIdx; i++) {
        if (i > 0 && points[i].isSegmentStart) {
            if (currentTraveledCoords.length >= 2) {
                traveledFeatures.push({
                    type: 'Feature',
                    geometry: { type: 'LineString', coordinates: smoothRouteLineCoords(currentTraveledCoords) }
                });
            }
            currentTraveledCoords = [[points[i].lng, points[i].lat]];
        } else {
            currentTraveledCoords.push([points[i].lng, points[i].lat]);
        }
    }
    if (exactPos && typeof exactPos.lng === 'number' && typeof exactPos.lat === 'number') {
        const lastC = currentTraveledCoords[currentTraveledCoords.length - 1];
        if (!lastC || lastC[0] !== exactPos.lng || lastC[1] !== exactPos.lat) {
            currentTraveledCoords.push([exactPos.lng, exactPos.lat]);
        }
    }
    if (currentTraveledCoords.length >= 2) {
        traveledFeatures.push({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: smoothRouteLineCoords(currentTraveledCoords) }
        });
    }
    if (traveledFeatures.length > 0) {
        cachedBgRouteGeoJSON = {
            type: 'FeatureCollection',
            features: traveledFeatures
        };
    } else {
        cachedBgRouteGeoJSON = emptyGeoJSON();
    }
    map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);

    // 2. 未行駛路段（currentTrackIndex 至終點）：今日免進支線改繪為淡化灰色細虛線
    const fullInactiveMask = resolveInactiveDayEdgeMaskForPoints(points);
    let remainingPoints = [];
    let remainingInactiveMask = null;
    if (exactPos && typeof exactPos.lng === 'number' && typeof exactPos.lat === 'number') {
        const nextIdx = Math.min(clampedIdx + 1, maxIdx);
        const startPt = {
            lng: exactPos.lng,
            lat: exactPos.lat,
            musicActive: exactPos.musicActive !== undefined ? exactPos.musicActive : Boolean(points[nextIdx]?.musicActive)
        };
        remainingPoints = [startPt, ...points.slice(clampedIdx + 1)];
        if (fullInactiveMask) {
            remainingInactiveMask = new Uint8Array(remainingPoints.length);
            for (let k = 1; k < remainingPoints.length; k++) {
                remainingInactiveMask[k] = fullInactiveMask[clampedIdx + k] || 0;
            }
        }
    } else {
        remainingPoints = points.slice(clampedIdx);
        if (fullInactiveMask) {
            remainingInactiveMask = new Uint8Array(remainingPoints.length);
            for (let k = 1; k < remainingPoints.length; k++) {
                remainingInactiveMask[k] = fullInactiveMask[clampedIdx + k] || 0;
            }
        }
    }

    // 2. 三段式動態視覺階層切分（僅於遵循導航／路線重播複習生效）：
    //    - 眼前當前區段（往前約 350m 或約 35 個節點內）：100% 不透明度雙層填滿道路帶，繪製於最上層（route-music / route-Silent）
    //    - 遠期尚未行駛路段（超過當前區段之後）：0.28 透明度未點亮底色，繪製於中層（route-future-music / route-future-silent）
    //    - 已行駛過路段（0 ~ currentTrackIndex）：灰化淡出，繪製於最底層（bg-route）
    const NAV_AHEAD_HIGHLIGHT_METERS = 350;
    const NAV_AHEAD_HIGHLIGHT_MIN_METERS = 180;
    const NAV_AHEAD_HIGHLIGHT_MAX_NODES = 35;
    let aheadSplitIdx = remainingPoints.length - 1;
    let aheadCutPoint = null;
    let accumAheadM = 0;
    let activeAheadNodes = 0;
    for (let k = 1; k < remainingPoints.length; k++) {
        // 今日免進（非當日執行）支線維持暗淡虛線，且不計入前方高亮距離／節點額度，
        // 繼續往後累計直到補滿實際要行駛的有效主線路段
        if (remainingInactiveMask && remainingInactiveMask[k] === 1) {
            continue;
        }
        const prevP = remainingPoints[k - 1];
        const currP = remainingPoints[k];
        activeAheadNodes++;
        const segM = currP.isSegmentStart ? 0 : (getDistanceKm(prevP.lng, prevP.lat, currP.lng, currP.lat) * 1000);
        const nextAccumM = accumAheadM + segM;
        if (nextAccumM >= NAV_AHEAD_HIGHLIGHT_METERS) {
            // 若本段跨過目標距離門檻，依剩餘距離比例線性插值精準切點，避免稀疏手繪節點造成高亮線整段拉長
            if (segM > 0.5 && accumAheadM < NAV_AHEAD_HIGHLIGHT_METERS && nextAccumM > NAV_AHEAD_HIGHLIGHT_METERS) {
                const remainM = NAV_AHEAD_HIGHLIGHT_METERS - accumAheadM;
                const ratio = Math.min(1, Math.max(0, remainM / segM));
                aheadCutPoint = {
                    lng: prevP.lng + (currP.lng - prevP.lng) * ratio,
                    lat: prevP.lat + (currP.lat - prevP.lat) * ratio,
                    musicActive: Boolean(currP.musicActive),
                    isSegmentStart: false
                };
            }
            aheadSplitIdx = k;
            break;
        }
        accumAheadM = nextAccumM;
        if (activeAheadNodes >= NAV_AHEAD_HIGHLIGHT_MAX_NODES && accumAheadM >= NAV_AHEAD_HIGHLIGHT_MIN_METERS) {
            aheadSplitIdx = k;
            break;
        }
    }

    // 🔄 迴轉（U-Turn）防呆折返視覺截斷機制：
    // 車頭尚未通過迴轉頂點（apexIdx > clampedIdx）前，將前方高亮填滿精準截斷在該迴轉頂點，
    // 回程路段暫時維持未點亮底色，避免去回兩條填滿帶重疊誤導為直通路段；待車頭通過折返點進入回程後即自動點亮回程。
    let activeAheadUTurn = null;
    const routeUTurns = getCachedRouteUTurns(points, fullInactiveMask);
    for (let u = 0; u < routeUTurns.length; u++) {
        const ut = routeUTurns[u];
        if (ut.apexIdx > clampedIdx) {
            const apexRemIdx = ut.apexIdx - clampedIdx;
            if (apexRemIdx >= 1 && apexRemIdx < remainingPoints.length && apexRemIdx <= aheadSplitIdx) {
                aheadSplitIdx = apexRemIdx;
                aheadCutPoint = null;
                activeAheadUTurn = ut;
            }
            break;
        }
    }

    let immediatePoints;
    let immediateInactiveMask = null;
    if (aheadCutPoint) {
        immediatePoints = [...remainingPoints.slice(0, aheadSplitIdx), aheadCutPoint];
        if (remainingInactiveMask) {
            immediateInactiveMask = new Uint8Array(immediatePoints.length);
            for (let k = 1; k < aheadSplitIdx; k++) {
                immediateInactiveMask[k] = remainingInactiveMask[k] || 0;
            }
            immediateInactiveMask[aheadSplitIdx] = 0; // 切點所在段必為有效主線段
        }
    } else {
        immediatePoints = remainingPoints.slice(0, aheadSplitIdx + 1);
        immediateInactiveMask = remainingInactiveMask ? remainingInactiveMask.slice(0, aheadSplitIdx + 1) : null;
    }
    const { musicFeatures, silentFeatures, inactiveFeatures, lastVisualCoord } = buildRouteLayerFeatures(immediatePoints, immediateInactiveMask);

    let futureMusicFeatures = [];
    let futureSilentFeatures = [];
    if (aheadCutPoint || aheadSplitIdx < remainingPoints.length - 1) {
        const futurePoints = aheadCutPoint
            ? [aheadCutPoint, ...remainingPoints.slice(aheadSplitIdx)]
            : remainingPoints.slice(aheadSplitIdx);
        let futureInactiveMask = null;
        if (remainingInactiveMask) {
            futureInactiveMask = new Uint8Array(futurePoints.length);
            if (aheadCutPoint) {
                futureInactiveMask[1] = 0; // 切點至 currP 後半段仍為有效主線段
                for (let k = 2; k < futurePoints.length; k++) {
                    futureInactiveMask[k] = remainingInactiveMask[aheadSplitIdx + k - 1] || 0;
                }
            } else {
                for (let k = 1; k < futurePoints.length; k++) {
                    futureInactiveMask[k] = remainingInactiveMask[aheadSplitIdx + k] || 0;
                }
            }
        }
        const futureBuilt = buildRouteLayerFeatures(futurePoints, futureInactiveMask);
        futureMusicFeatures = futureBuilt.musicFeatures;
        futureSilentFeatures = futureBuilt.silentFeatures;
    }

    // 沿前方亮色填滿帶繪製順向白色流動小箭頭（>>>），並在偵測到的迴轉折返頂點疊加高對比 U 型迴轉徽章
    const litRibbonFeatures = [...musicFeatures, ...silentFeatures];
    const arrowFlowOffsetM = (performance.now() * 0.006) % 22;
    cachedRibbonArrowsGeoJSON = buildRibbonDirectionArrowsGeoJSON(litRibbonFeatures, arrowFlowOffsetM, Boolean(activeAheadUTurn));
    if (activeAheadUTurn) {
        const badgeCoord = lastVisualCoord || [activeAheadUTurn.lng, activeAheadUTurn.lat];
        cachedUTurnBadgeGeoJSON = {
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                geometry: { type: 'Point', coordinates: badgeCoord },
                properties: {
                    iconId: activeAheadUTurn.dir === 'uturn-right' ? 'route-uturn-badge-right' : 'route-uturn-badge-left',
                    bearing: activeAheadUTurn.inBearing || 0
                }
            }]
        };
    } else {
        cachedUTurnBadgeGeoJSON = emptyGeoJSON();
    }

    cachedFutureMusicRouteGeoJSON = { type: 'FeatureCollection', features: futureMusicFeatures };
    cachedFutureSilentRouteGeoJSON = { type: 'FeatureCollection', features: futureSilentFeatures };
    cachedMusicRouteGeoJSON = { type: 'FeatureCollection', features: musicFeatures };
    cachedSilentRouteGeoJSON = { type: 'FeatureCollection', features: silentFeatures };
    cachedInactiveDayBranchGeoJSON = fullInactiveMask
        ? { type: 'FeatureCollection', features: buildRouteLayerFeatures(points, fullInactiveMask).inactiveFeatures }
        : { type: 'FeatureCollection', features: inactiveFeatures };
    map.getSource('route-future-music')?.setData(cachedFutureMusicRouteGeoJSON);
    map.getSource('route-future-silent')?.setData(cachedFutureSilentRouteGeoJSON);
    map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
    map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
    map.getSource('route-ribbon-arrows-source')?.setData(cachedRibbonArrowsGeoJSON);
    map.getSource('route-uturn-badge-source')?.setData(cachedUTurnBadgeGeoJSON);
    map.getSource('route-inactive-day-branch')?.setData(cachedInactiveDayBranchGeoJSON);
}

// 計算路線各節點的累積里程（公尺），用於精準計算沿路線前瞻距離（Look-ahead Distance）
function buildCumulativeRouteMeters(pts) {
    if (!Array.isArray(pts) || pts.length === 0) return [];
    const cum = new Array(pts.length).fill(0);
    for (let i = 1; i < pts.length; i++) {
        if (pts[i].isSegmentStart) {
            cum[i] = cum[i - 1];
        } else {
            const segM = getDistanceKm(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat) * 1000;
            cum[i] = cum[i - 1] + segM;
        }
    }
    return cum;
}

// 取得路線指定索引處的真實路段行進方向（Bearing）
function getRouteSegmentBearing(pts, idx) {
    if (!Array.isArray(pts) || pts.length < 2) return 0;
    const clamped = Math.min(Math.max(idx, 0), pts.length - 1);
    for (let j = clamped + 1; j < pts.length; j++) {
        const dM = getDistanceKm(pts[clamped].lng, pts[clamped].lat, pts[j].lng, pts[j].lat) * 1000;
        if (dM >= 1.5) {
            return getBearing(pts[clamped].lng, pts[clamped].lat, pts[j].lng, pts[j].lat);
        }
    }
    for (let j = clamped - 1; j >= 0; j--) {
        const dM = getDistanceKm(pts[j].lng, pts[j].lat, pts[clamped].lng, pts[clamped].lat) * 1000;
        if (dM >= 1.5) {
            return getBearing(pts[j].lng, pts[j].lat, pts[clamped].lng, pts[clamped].lat);
        }
    }
    return typeof pts[clamped]?.bearing === 'number' ? pts[clamped].bearing : 0;
}

// 進度鎖定追蹤器（前方滑動視窗 Sliding Window）：
// 初次進入「遵循路線」導航時決定起始進度索引：
// 1. 起點 80m 內優先從起點端開始匹配（防止與回程重疊誤跳後段）
// 2. 半路切入時僅從最接近的軌跡段起算，禁止直接跳至路線終點末端
function findInitialFollowTrackIndex(pts, lng, lat, vehicleHeading, isMoving, cumMeters = null) {
    if (!Array.isArray(pts) || pts.length === 0) return { trackIndex: 0, minDistMeters: Infinity };
    const maxIdx = pts.length - 1;
    const distToStart = getDistanceKm(lng, lat, pts[0].lng, pts[0].lat) * 1000;

    // 情況 1：起點在 80 公尺內 -> 僅於起點前端 80 公尺視窗內匹配
    if (distToStart <= 80) {
        let bestIdx = 0;
        let bestDist = distToStart;
        for (let i = 0; i <= maxIdx; i++) {
            const alongM = (Array.isArray(cumMeters) && cumMeters.length === pts.length)
                ? (cumMeters[i] || 0)
                : 0;
            if (i > 1 && alongM > 80) break;
            const d = getDistanceKm(lng, lat, pts[i].lng, pts[i].lat) * 1000;
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return { trackIndex: bestIdx, minDistMeters: bestDist };
    }

    // 情況 2：半路切入 -> 搜尋最接近軌跡段，但排除路線終點最末端（避免直接跳至終點）
    const safeMaxInitialIdx = pts.length >= 15
        ? Math.max(0, Math.min(maxIdx - 5, Math.floor(maxIdx * 0.9)))
        : Math.max(0, maxIdx - 1);

    let bestIdx = 0;
    let bestScore = Infinity;
    let bestDist = Infinity;
    for (let i = 0; i <= safeMaxInitialIdx; i++) {
        const d = getDistanceKm(lng, lat, pts[i].lng, pts[i].lat) * 1000;
        let penalty = 0;
        if (isMoving) {
            const segB = getRouteSegmentBearing(pts, i);
            const angDiff = Math.abs(getAngleDiff(vehicleHeading, segB));
            if (angDiff > 60) penalty += 35;
        }
        const score = d + penalty;
        if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
            bestDist = d;
        }
    }
    return { trackIndex: bestIdx, minDistMeters: bestDist };
}

// 僅從目前 prevTrackIndex 往前方合理視窗範圍（有效主線沿線約 220 公尺內、最多 60 個有效節點）順序搜尋下一進度點，
// 遇到今日免進（非當日執行）支線自動忽略且不消耗視窗距離／節點額度，避免車標卡在免進巷口停滯或瞬移
function computeNextTrackIndex(pts, prevTrackIndex, lng, lat, vehicleHeading, isMoving, cumMeters = null) {
    if (!Array.isArray(pts) || pts.length === 0) return { trackIndex: 0, minDistMeters: Infinity };
    const maxIdx = pts.length - 1;
    const startIdx = Math.min(Math.max(0, prevTrackIndex), maxIdx);
    const MAX_WINDOW_ACTIVE_NODES = 60;
    const MAX_WINDOW_ALONG_METERS = 220;
    const inactiveMask = (typeof resolveInactiveDayEdgeMaskForPoints === 'function')
        ? resolveInactiveDayEdgeMaskForPoints(pts)
        : null;

    let bestLocalIdx = startIdx;
    let bestLocalScore = Infinity;
    let bestLocalDist = Infinity;
    let accumulatedAlongMeters = 0;
    let activeScannedNodes = 0;

    for (let i = startIdx; i <= maxIdx; i++) {
        // 今日免進支線節點直接略過，不參與候選吸附，也不消耗前方視窗距離與節點額度
        if (i > startIdx && inactiveMask && inactiveMask[i] === 1) {
            continue;
        }
        if (i > startIdx) {
            const prevWasInactive = Boolean(inactiveMask && inactiveMask[i - 1] === 1);
            if (!pts[i].isSegmentStart && !prevWasInactive) {
                accumulatedAlongMeters += getDistanceKm(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat) * 1000;
            }
            activeScannedNodes++;
            // 至少允許檢查緊鄰的下一個有效節點，超過 60 個有效節點或有效沿線 220 公尺則停止往後擴張視窗
            if (activeScannedNodes > MAX_WINDOW_ACTIVE_NODES || (activeScannedNodes > 1 && accumulatedAlongMeters > MAX_WINDOW_ALONG_METERS)) {
                break;
            }
        }

        const d = getDistanceKm(lng, lat, pts[i].lng, pts[i].lat) * 1000;
        let penalty = activeScannedNodes * 0.25; // 微小順序權重：依有效節點序計權，跨過免進支線不額外加罰
        if (isMoving) {
            const segB = getRouteSegmentBearing(pts, i);
            const angDiff = Math.abs(getAngleDiff(vehicleHeading, segB));
            if (angDiff > 60) penalty += 35; // 逆向或垂直重疊路段加權懲罰，避免跳到回程
        }
        const score = d + penalty;
        if (score < bestLocalScore) {
            bestLocalScore = score;
            bestLocalIdx = i;
            bestLocalDist = d;
        }
    }

    // 僅在車輛位於前方滑動視窗軌跡附近 (<= 45m，容許現場 GPS 15~30m 飄移) 時順序推進 currentTrackIndex，絕不全域跳號
    if (bestLocalDist <= 45) {
        return {
            trackIndex: Math.max(startIdx, bestLocalIdx),
            minDistMeters: bestLocalDist
        };
    }

    return {
        trackIndex: startIdx,
        minDistMeters: bestLocalDist
    };
}

// 🎵 音樂開／音樂關提醒沿線往後配對前方支線上限（僅限緊鄰支線入口區間，避免誤將主線上的音樂開關連坐移除）
const MUSIC_BRANCH_PAIR_MAX_DIST_METERS = 80;
const MUSIC_BRANCH_PAIR_MAX_NODE_SPAN = 18;

function isMusicToggleEventType(evtType) {
    return evtType === 'on' || evtType === 'off' || evtType === 'music_on' || evtType === 'music_off';
}

function resolvePairedDayBranchForMusicEvent(evPtIdx, sortedDaySegs, pts, cumMeters, musicEventIndices) {
    if (!Array.isArray(sortedDaySegs) || sortedDaySegs.length === 0) return null;

    // 1. 若音樂開／關標記本身就落在某條支線區段內，直接配對該支線
    for (let i = 0; i < sortedDaySegs.length; i++) {
        const seg = sortedDaySegs[i];
        if (evPtIdx >= seg.startIdx && evPtIdx <= seg.endIdx) {
            return seg;
        }
    }

    // 2. 位於支線外時，沿路線前進方向往後尋找「最近一條即將進入的前方支線」
    let nextSeg = null;
    for (let i = 0; i < sortedDaySegs.length; i++) {
        if (sortedDaySegs[i].startIdx > evPtIdx) {
            nextSeg = sortedDaySegs[i];
            break;
        }
    }
    if (!nextSeg) return null;

    // 2a. 檢查合理搜尋上限（沿線距離 <= 300m 且節點跨度 <= 65）
    const nodeSpan = nextSeg.startIdx - evPtIdx;
    if (nodeSpan > MUSIC_BRANCH_PAIR_MAX_NODE_SPAN) return null;
    const aheadDistM = (cumMeters[nextSeg.startIdx] || 0) - (cumMeters[evPtIdx] || 0);
    if (aheadDistM > MUSIC_BRANCH_PAIR_MAX_DIST_METERS) return null;

    // 2b. 遇到獨立手繪斷段（isSegmentStart）或主線時刻站牌（is_stop）代表屬於主線獨立區段，不予配對該支線
    for (let k = evPtIdx + 1; k <= nextSeg.startIdx; k++) {
        if (pts[k]?.isSegmentStart || pts[k]?.is_stop) return null;
    }

    // 2c. 若本標記與前方支線入口之間已有其他音樂開／關事件，代表本標記屬於前段主線而非該支線，避免過度連坐
    if (Array.isArray(musicEventIndices)) {
        for (let m = 0; m < musicEventIndices.length; m++) {
            const otherIdx = musicEventIndices[m];
            if (otherIdx > evPtIdx && otherIdx < nextSeg.startIdx) {
                return null;
            }
        }
    }

    return nextSeg;
}

// 整理並重置路線所有語音標記點（包含開關音樂與黃色提醒點），重置 played / prePlayed 狀態
function prepareVoiceMarkerEvents(route, includeImplicitMusicTransitions = false) {
    if (window.PhotoMotionBox && typeof window.PhotoMotionBox.resetArrivalAutoPlaySession === 'function') {
        window.PhotoMotionBox.resetArrivalAutoPlaySession();
    }
    const pts = route?.points || [];
    if (pts.length === 0) return [];

    const rawList = (route.events || []).map(ev => {
        ev.played = false;
        ev.prePlayed = false;

        const hasExplicitPointIndex = (
            typeof ev.pointIndex === 'number' &&
            Number.isInteger(ev.pointIndex) &&
            ev.pointIndex >= 0 &&
            ev.pointIndex < pts.length
        );
        let evPtIdx = hasExplicitPointIndex
            ? ev.pointIndex
            : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < pts.length) ? ev.ptIdx : -1);
        if (evPtIdx === -1) {
            let bestScore = Infinity;
            let bestIdx = 0;
            for (let i = 0; i < pts.length; i++) {
                const d = getDistanceKm(ev.lng, ev.lat, pts[i].lng, pts[i].lat) * 1000;
                let dirPenalty = 0;
                if (typeof ev.bearing === 'number') {
                    const segB = getRouteSegmentBearing(pts, i);
                    if (Math.abs(getAngleDiff(ev.bearing, segB)) > 45) dirPenalty = 25;
                }
                if (d + dirPenalty < bestScore) {
                    bestScore = d + dirPenalty;
                    bestIdx = i;
                }
            }
            evPtIdx = bestIdx;
        }
        const segmentBearing = getRouteSegmentBearing(pts, evPtIdx);
        return {
            ...ev,
            ptIdx: evPtIdx,
            pointIndex: hasExplicitPointIndex ? ev.pointIndex : undefined,
            hasExplicitPointIndex,
            segmentBearing,
            played: false,
            prePlayed: false,
            sourceEvent: ev
        };
    });

    if (includeImplicitMusicTransitions && pts.length >= 2) {
        for (let i = 1; i < pts.length; i++) {
            const currActive = Boolean(pts[i].musicActive);
            const prevActive = Boolean(pts[i - 1].musicActive);
            if (currActive !== prevActive) {
                const evtType = currActive ? 'on' : 'off';
                const alreadyExists = rawList.some(e => e.type === evtType && Math.abs(e.ptIdx - i) <= 2);
                if (!alreadyExists) {
                    rawList.push({
                        type: evtType,
                        lng: pts[i].lng,
                        lat: pts[i].lat,
                        ptIdx: i,
                        pointIndex: i,
                        hasExplicitPointIndex: true,
                        segmentBearing: getRouteSegmentBearing(pts, i),
                        played: false,
                        prePlayed: false,
                        sourceEvent: null
                    });
                }
            }
        }
    }

    rawList.sort((a, b) => a.ptIdx - b.ptIdx);

    // 📅 音樂開／關提醒往後配對前方支線：若配對到的支線於當日（或目前模擬星期）為免進／跳過狀態，一併跳過該音樂提醒
    if (
        !window.isFurnitureNavOrReplayActive &&
        Array.isArray(route?.daySegments) &&
        route.daySegments.length > 0 &&
        typeof normalizeRouteDaySegments === 'function'
    ) {
        const sortedDaySegs = normalizeRouteDaySegments(route.daySegments, pts.length)
            .sort((a, b) => a.startIdx - b.startIdx);
        if (sortedDaySegs.length > 0) {
            const effectiveWeekday = (typeof getEffectiveRouteWeekday === 'function')
                ? getEffectiveRouteWeekday()
                : new Date().getDay();
            const cumMeters = buildCumulativeRouteMeters(pts);
            const musicEventIndices = rawList
                .filter(e => isMusicToggleEventType(e.type))
                .map(e => e.ptIdx);

            return rawList.filter(ev => {
                if (!isMusicToggleEventType(ev.type)) return true;
                const pairedBranch = resolvePairedDayBranchForMusicEvent(
                    ev.ptIdx,
                    sortedDaySegs,
                    pts,
                    cumMeters,
                    musicEventIndices
                );
                if (pairedBranch && !pairedBranch.days.includes(effectiveWeekday)) {
                    return false;
                }
                return true;
            });
        }
    }

    return rawList;
}

// ==========================================
// 🔊 綁定路線進度的雙層語音防誤報引擎
// 必須同時滿足 3 大條件才加入語音佇列：
// 1. 距離條件：進入觸發半徑（第一層：沿路線前瞻約 100m 預告；第二層：進入 40~50m 內完整確認）
// 2. 方向一致：當前車輛行進方向（vehicleBearing）與所屬路段方向誤差在 ±30° 以內
// 3. 進度鎖定：currentTrackIndex 已推進至該標記點綁定的路線索引區間，且本趟尚未播報（played !== true）
// ==========================================
function evaluateVoiceMarkersWithProgress({
    events,
    pts,
    cumMeters,
    currentTrackIndex,
    prevTrackIndex = null,
    lng,
    lat,
    vehicleBearing,
    onTriggerWake = false,
    isFollowMode = false
}) {
    if (!Array.isArray(events) || events.length === 0 || !Array.isArray(pts) || pts.length < 2) return;
    const maxIdx = pts.length - 1;
    const trackIdx = Math.min(Math.max(Math.floor(currentTrackIndex), 0), maxIdx);
    const prevIdx = (typeof prevTrackIndex === 'number' && !isNaN(prevTrackIndex))
        ? Math.min(Math.max(Math.floor(prevTrackIndex), 0), maxIdx)
        : trackIdx;
    const currentTrackCumM = cumMeters[trackIdx] || 0;
    const currentSegBearing = getRouteSegmentBearing(pts, trackIdx);

    const lookAheadDist = Number(systemNavConfig.lookAheadDistMeters) || DEFAULT_SYSTEM_CONFIG.lookAheadDistMeters;
    const rawConfirmDist = Number(systemNavConfig.confirmDistMeters) || DEFAULT_SYSTEM_CONFIG.confirmDistMeters;
    // 遵循導航模式確保至少 42 公尺（35~45m 區間）容錯半徑，吸收現場 GPS 飄移
    const confirmDist = isFollowMode ? Math.max(rawConfirmDist, 42) : rawConfirmDist;
    const bearingTol = Number(systemNavConfig.bearingToleranceDeg) || DEFAULT_SYSTEM_CONFIG.bearingToleranceDeg;
    const lookAheadLabel = Math.round(lookAheadDist);

    events.forEach(ev => {
        if (!ev || ev.played === true) return;
        const evIdx = Math.min(Math.max(ev.ptIdx || 0, 0), maxIdx);
        const evCumM = cumMeters[evIdx] || 0;
        const aheadRouteMeters = evCumM - currentTrackCumM;
        const directDistMeters = getDistanceKm(lng, lat, ev.lng, ev.lat) * 1000;
        const markerSegBearing = typeof ev.segmentBearing === 'number'
            ? ev.segmentBearing
            : getRouteSegmentBearing(pts, evIdx);

        const REMINDER_POINT_INDEX_WINDOW = 22;
        const LEGACY_POINT_INDEX_WINDOW = 28;
        const idxDeltaToEvent = Math.abs(trackIdx - evIdx);
        const radiusIndexWindow = ev.hasExplicitPointIndex ? REMINDER_POINT_INDEX_WINDOW : LEGACY_POINT_INDEX_WINDOW;
        const isInRadiusIndexWindow = (idxDeltaToEvent <= radiusIndexWindow);
        const hasValidVehicleBearing = (typeof vehicleBearing === 'number' && Number.isFinite(vehicleBearing));
        const bearingDiffConfirm = hasValidVehicleBearing
            ? Math.abs(getAngleDiff(vehicleBearing, markerSegBearing))
            : 0;
        const bearingDiffCurrentSeg = hasValidVehicleBearing
            ? Math.abs(getAngleDiff(vehicleBearing, currentSegBearing))
            : 0;
        const followDirTol = Math.max(bearingTol, 65);

        // --- 第二層：近距離確認提醒（含語音開啟、關閉、注意點） ---
        let shouldTriggerConfirm = false;
        if (isFollowMode) {
            // 雙重防呆觸發條件（同時加入行進方向比對與節點進度窗口，防止去程誤觸發對向回程標記）：
            // A. 實際座標進入容錯半徑（>= 42m），且位於該路段進度區間與順向夾角內
            const isFollowConfirmDirAligned = (!hasValidVehicleBearing || bearingDiffConfirm <= followDirTol);
            const enteredRadius = (
                isInRadiusIndexWindow &&
                isFollowConfirmDirAligned &&
                directDistMeters <= confirmDist &&
                aheadRouteMeters <= (confirmDist + 35) &&
                aheadRouteMeters >= -75
            );
            // B. 路線進度索引已順序推進越過該提醒點所在軌跡位置（放寬單次 GPS 跳點追趕窗口至 80 節點 / 260m，避免訊號恢復或鎖線重接漏報）
            const crossedInThisStep = (
                prevIdx <= evIdx &&
                trackIdx >= evIdx &&
                (trackIdx - prevIdx) <= 80 &&
                aheadRouteMeters >= -260
            );
            const recentlyPassed = (
                trackIdx >= evIdx &&
                (trackIdx - evIdx) <= 30 &&
                aheadRouteMeters >= -130
            );
            const passedByProgress = (crossedInThisStep || recentlyPassed);
            shouldTriggerConfirm = (enteredRadius || passedByProgress);
        } else {
            // 重播模式維持原有嚴格三條件（同步套用前後節點窗口保護）
            const isWithinConfirmRadius = (directDistMeters <= confirmDist && aheadRouteMeters <= (confirmDist + 5) && aheadRouteMeters >= -30);
            const isConfirmDirectionAligned = (!hasValidVehicleBearing || bearingDiffConfirm <= bearingTol);
            const isConfirmIndexInZone = (isInRadiusIndexWindow && trackIdx <= evIdx + 12 && aheadRouteMeters <= (confirmDist + 5) && aheadRouteMeters >= -30);
            shouldTriggerConfirm = (isWithinConfirmRadius && isConfirmDirectionAligned && isConfirmIndexInZone);
        }

        if (shouldTriggerConfirm && ev.played !== true) {
            ev.played = true;
            ev.prePlayed = true;
            if (ev.sourceEvent) {
                ev.sourceEvent.played = true;
                ev.sourceEvent.prePlayed = true;
            }
            if (onTriggerWake) autoWakeScreen();
            if (ev.type === 'on') {
                showNavAlert('🎵', '開啟音樂！', 'bg-green-600');
                speakText('請開啟音樂', { priority: 'high', bypassDebounce: true });
            } else if (ev.type === 'off') {
                showNavAlert('🔇', '關閉音樂！', 'bg-red-600');
                speakText('請關閉音樂', { priority: 'high', bypassDebounce: true });
            } else if (ev.type === 'alert') {
                showNavAlert('⚠️', ev.note || '注意路況', 'bg-amber-600', ev.photo || null);
                speakText(ev.note || '注意路況', { priority: 'high' });
                if (window.PhotoMotionBox && typeof window.PhotoMotionBox.triggerArrivalAutoPlay === 'function') {
                    window.PhotoMotionBox.triggerArrivalAutoPlay(ev);
                }
            }
            if (onTriggerWake) autoSleepScreen();
            return;
        }

        // --- 第一層：沿路線前方約 lookAheadDist (預設 100 公尺) 處觸發簡短預告語音 ---
        if (ev.prePlayed === true) return;
        const lookAheadUpper = Math.max(lookAheadDist + 15, confirmDist + 15);
        const lookAheadLower = confirmDist + 5;
        // 條件 1：沿路線前方距離到達預警區間（且物理距離 > lookAheadLower 避免與第二層重疊）
        const isWithinLookAheadZone = (aheadRouteMeters <= lookAheadUpper && aheadRouteMeters > lookAheadLower && directDistMeters > lookAheadLower);
        // 條件 2：嚴格要求當前車輛行進方向同時與目前路段及標記點所屬路段方向一致（以 && 取代寬鬆 ||，杜絕去程提前預告對向回程標記）
        const isLookAheadDirectionAligned = !hasValidVehicleBearing
            ? true
            : (isFollowMode
                ? (bearingDiffCurrentSeg <= followDirTol && bearingDiffConfirm <= followDirTol)
                : (bearingDiffCurrentSeg <= bearingTol && bearingDiffConfirm <= bearingTol));
        // 條件 3：currentTrackIndex 位於標記點前瞻索引區間（trackIdx < evIdx）且於合理前瞻節點範圍內
        const isLookAheadIndexInZone = (trackIdx < evIdx && (evIdx - trackIdx) <= 45);

        if (isWithinLookAheadZone && isLookAheadDirectionAligned && isLookAheadIndexInZone && ev.prePlayed !== true) {
            ev.prePlayed = true;
            if (ev.sourceEvent) {
                ev.sourceEvent.prePlayed = true;
            }
            if (onTriggerWake) autoWakeScreen();
            if (ev.type === 'on') {
                showNavAlert('🎵', `前方 ${lookAheadLabel} 公尺：準備開啟音樂`, 'bg-green-600');
                speakText(`前方 ${lookAheadLabel} 公尺，準備開啟音樂`, { priority: 'high' });
            } else if (ev.type === 'off') {
                showNavAlert('🔇', `前方 ${lookAheadLabel} 公尺：準備關閉音樂`, 'bg-red-600');
                speakText(`前方 ${lookAheadLabel} 公尺，準備關閉音樂`, { priority: 'high' });
            } else if (ev.type === 'alert') {
                showNavAlert('⚠️', `前方 ${lookAheadLabel} 公尺：${ev.note || '注意路況'}`, 'bg-amber-600', ev.photo || null);
                speakText(`前方 ${lookAheadLabel} 公尺，注意${ev.note || '路況'}`);
            }
            if (onTriggerWake) autoSleepScreen();
        }
    });
}

// ==========================================
// 🔘 路線注意提醒與音樂提醒「已碰觸／已通過」變灰狀態管理
// ==========================================
const ROUTE_REMINDER_TOUCH_RADIUS_METERS = 30;
const passedReminderKeys = new Set();
let routeReminderMarkerEntries = [];

function buildRouteReminderKey(type, lng, lat, ptIdx = null) {
    if (type !== 'on' && type !== 'off' && type !== 'alert') return '';
    const lngNum = Number(lng);
    const latNum = Number(lat);
    if (!Number.isFinite(lngNum) || !Number.isFinite(latNum)) return '';
    const baseKey = `${type}:${lngNum.toFixed(6)},${latNum.toFixed(6)}`;
    if (typeof ptIdx === 'number' && Number.isInteger(ptIdx) && ptIdx >= 0) {
        return `${baseKey}@${ptIdx}`;
    }
    return baseKey;
}

function registerRouteReminderMarker(type, lng, lat, targetEl, ptIdx = null) {
    const validPtIdx = (typeof ptIdx === 'number' && Number.isInteger(ptIdx) && ptIdx >= 0) ? ptIdx : null;
    const key = buildRouteReminderKey(type, lng, lat, validPtIdx);
    const baseKey = buildRouteReminderKey(type, lng, lat, null);
    if (!key || !targetEl) return;
    routeReminderMarkerEntries.push({
        key,
        baseKey,
        ptIdx: validPtIdx,
        type,
        lng: Number(lng),
        lat: Number(lat),
        targetEl
    });
    if (passedReminderKeys.has(key) || (validPtIdx === null && passedReminderKeys.has(baseKey))) {
        targetEl.classList.add('is-reminder-passed');
    }
}

function markRouteReminderKeyPassed(key, baseKey = null) {
    if (!key || passedReminderKeys.has(key)) return;
    passedReminderKeys.add(key);
    for (let i = 0; i < routeReminderMarkerEntries.length; i++) {
        const entry = routeReminderMarkerEntries[i];
        if (!entry.targetEl) continue;
        // 若圖釘帶有明確 ptIdx，僅精準比對 key（避免同路口去回程標記一起被變灰）；舊資料無 ptIdx 時才以 baseKey 向下相容匹配
        if (entry.key === key || (entry.ptIdx === null && baseKey && entry.baseKey === baseKey)) {
            entry.targetEl.classList.add('is-reminder-passed');
        }
    }
}

function resetPassedRouteReminders() {
    passedReminderKeys.clear();
    for (let i = 0; i < routeReminderMarkerEntries.length; i++) {
        const entry = routeReminderMarkerEntries[i];
        if (entry.targetEl) {
            entry.targetEl.classList.remove('is-reminder-passed');
        }
    }
}

function updatePassedRouteReminders({
    events,
    pts,
    cumMeters,
    currentTrackIndex,
    lng,
    lat,
    touchRadiusMeters = ROUTE_REMINDER_TOUCH_RADIUS_METERS
}) {
    if (!Array.isArray(events) || events.length === 0 || !Array.isArray(pts) || pts.length < 2) return;
    const maxIdx = pts.length - 1;
    const trackIdx = Math.min(Math.max(Math.floor(currentTrackIndex), 0), maxIdx);
    const currentTrackCumM = (Array.isArray(cumMeters) && cumMeters.length > trackIdx) ? (cumMeters[trackIdx] || 0) : 0;

    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || (ev.type !== 'on' && ev.type !== 'off' && ev.type !== 'alert')) continue;
        const evIdx = Math.min(Math.max(typeof ev.ptIdx === 'number' ? ev.ptIdx : 0, 0), maxIdx);
        const key = buildRouteReminderKey(ev.type, ev.lng, ev.lat, evIdx);
        const baseKey = buildRouteReminderKey(ev.type, ev.lng, ev.lat, null);
        if (!key || passedReminderKeys.has(key)) continue;

        const evCumM = (Array.isArray(cumMeters) && cumMeters.length > evIdx) ? (cumMeters[evIdx] || 0) : 0;
        const aheadRouteMeters = evCumM - currentTrackCumM;
        const directDistMeters = getDistanceKm(lng, lat, ev.lng, ev.lat) * 1000;

        // 雙重條件（一律套用節點進度窗口保護，避免同路口去回程標記提前變灰）：
        const idxDelta = Math.abs(evIdx - trackIdx);
        const withinPointWindow = (idxDelta <= (ev.hasExplicitPointIndex ? 22 : 28));
        // 1. 車輛座標進入合理觸發半徑（約 30 公尺）且位於該提醒對應的軌跡進度區間內
        const enteredTouchRadius = (
            withinPointWindow &&
            directDistMeters <= touchRadiusMeters &&
            aheadRouteMeters <= (touchRadiusMeters + 35) &&
            aheadRouteMeters >= -60
        );
        // 2. 路線行進／重播進度已通過該提醒綁定的軌跡節點（或該事件已正式播報完成）
        const passedTrackNode = (
            ev.played === true ||
            (trackIdx >= evIdx && (trackIdx - evIdx) <= 30)
        );

        if (enteredTouchRadius || passedTrackNode) {
            markRouteReminderKeyPassed(key, baseKey);
        }
    }
}

let activeAlertPopupMarker = null;
let activeAlertPopupKey = null;
let activeAlertPinElement = null;

function closeActiveAlertPopup() {
    if (activeAlertPopupMarker) {
        try { activeAlertPopupMarker.remove(); } catch (e) {}
        activeAlertPopupMarker = null;
    }
    activeAlertPopupKey = null;
    if (activeAlertPinElement) {
        activeAlertPinElement.classList.remove('is-active');
        activeAlertPinElement = null;
    }
}

function refreshCurrentRouteMarkers(route) {
    if (!route) return;
    const detailEventsEl = document.getElementById('detailEvents');
    if (detailEventsEl) {
        detailEventsEl.innerText = `${(route.events || []).length} 處`;
    }
    if (isEditingMode) {
        renderEditableRouteMarkers(route);
    } else {
        renderRouteMarkers(route);
    }
}

function openAlertPopupCard(route, ev, eventIdx, pinEl) {
    if (!route || !ev) return;
    const key = `${eventIdx}_${ev.lng}_${ev.lat}`;
    if (activeAlertPopupKey === key && activeAlertPopupMarker) {
        closeActiveAlertPopup();
        return;
    }

    closeActiveAlertPopup();
    activeAlertPopupKey = key;
    if (pinEl) {
        pinEl.classList.add('is-active');
        activeAlertPinElement = pinEl;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'alert-popup-wrapper';
    wrapper.onclick = (e) => e.stopPropagation();

    const card = document.createElement('div');
    card.className = 'alert-popup-card';

    // 頂部標題列與關閉按鈕
    const headerRow = document.createElement('div');
    headerRow.className = 'flex items-center justify-between gap-2 pb-1 border-b border-amber-100';
    headerRow.innerHTML = `
        <span class="text-[11px] font-black text-amber-700 flex items-center gap-1">
            <i class="fa-solid fa-triangle-exclamation text-amber-500"></i> 警示提醒
        </span>
    `;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'w-5 h-5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 flex items-center justify-center text-[11px] font-black active:scale-90';
    closeBtn.innerHTML = '✕';
    closeBtn.title = '收合';
    closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeActiveAlertPopup();
    };
    headerRow.appendChild(closeBtn);
    card.appendChild(headerRow);

    // 完整警示文字（自動換行 max-width: 220px, white-space: normal, word-break: break-word）
    const noteEl = document.createElement('div');
    noteEl.className = 'alert-popup-note';
    noteEl.textContent = ev.note || '注意路況';
    card.appendChild(noteEl);

    // 若附有實景照片，顯示縮圖供點擊放大
    if (ev.photo) {
        const photoBtn = document.createElement('button');
        photoBtn.type = 'button';
        photoBtn.className = 'w-full h-24 mb-2 rounded-xl overflow-hidden border border-amber-200 relative block active:scale-[0.98] transition-transform';
        photoBtn.title = '點擊放大檢視照片';
        const img = document.createElement('img');
        img.src = ev.photo;
        img.alt = '提醒照片';
        img.className = 'w-full h-full object-cover';
        const badge = document.createElement('span');
        badge.className = 'absolute bottom-1 right-1 bg-black/70 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-md';
        badge.innerHTML = '<i class="fa-solid fa-magnifying-glass-plus mr-0.5"></i>放大照片';
        photoBtn.appendChild(img);
        photoBtn.appendChild(badge);
        photoBtn.onclick = (e) => {
            e.stopPropagation();
            if (typeof window.openPhotoLightbox === 'function') {
                window.openPhotoLightbox(ev.photo, ev.motionBox || null);
            }
        };
        card.appendChild(photoBtn);
    }

    // 底部操作按鈕列（✏️ 編輯 / 🗑️ 刪除）：僅限在「路線編輯模式」(isEditingMode === true) 下顯示；
    // 在「遵循導航」與一般「路線預覽」模式下完全隱藏，避免行車或預覽途中誤觸修改或刪除路線提醒
    if (typeof isEditingMode !== 'undefined' && isEditingMode) {
        const actionRow = document.createElement('div');
        actionRow.className = 'flex items-center gap-1.5 pt-1 border-t border-gray-100';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'flex-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-xl py-1.5 px-2 text-xs font-extrabold flex items-center justify-center gap-1 active:scale-95 transition-all';
        editBtn.innerHTML = '<span>✏️ 編輯</span>';
        editBtn.onclick = (e) => {
            e.stopPropagation();
            closeActiveAlertPopup();
            openAlertModalForEdit(route, eventIdx);
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-xl py-1.5 px-2.5 text-xs font-extrabold flex items-center justify-center gap-1 active:scale-95 transition-all';
        delBtn.innerHTML = '<i class="fa-regular fa-trash-can"></i><span>刪除</span>';
        delBtn.onclick = (e) => {
            e.stopPropagation();
            if (!confirm(`確定要刪除【${ev.note || '提醒'}】這筆黃色提醒嗎？`)) return;
            closeActiveAlertPopup();
            if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
                pushEditUndoSnapshot(route);
            }
            if (Array.isArray(route.events) && eventIdx >= 0 && eventIdx < route.events.length) {
                route.events.splice(eventIdx, 1);
            }
            refreshCurrentRouteMarkers(route);
        };

        actionRow.appendChild(editBtn);
        actionRow.appendChild(delBtn);
        card.appendChild(actionRow);
    }

    const arrow = document.createElement('div');
    arrow.className = 'alert-popup-arrow';

    wrapper.appendChild(card);
    wrapper.appendChild(arrow);

    activeAlertPopupMarker = new maplibregl.Marker({
        element: wrapper,
        anchor: 'bottom',
        offset: [0, -40],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    }).setLngLat([ev.lng, ev.lat]).addTo(map);
}

function formatCompactAlertShortText(rawNote) {
    const clean = String(rawNote || '提醒').trim() || '提醒';
    const chars = Array.from(clean);
    return chars.length > 5 ? `${chars.slice(0, 5).join('')}...` : clean;
}

function createCompactAlertPinMarker(route, ev, eventIdx, options = {}) {
    // 外層 markerEl 作為傳給 new maplibregl.Marker({ element: markerEl }) 的根容器，
    // 嚴禁在外層設定 CSS transform 或負 margin，避免干擾 MapLibre 的 translate3d 經緯度定位！
    const markerEl = document.createElement('div');
    markerEl.className = 'alert-compact-pin';
    markerEl.title = '點擊展開完整警示內容';

    // 內層膠囊（⚠️ ＋ 前 5 字 ＋ 22x22 照片縮圖），點擊與 active 縮放效果皆寫在內層
    const pillEl = document.createElement('div');
    pillEl.className = 'alert-compact-pill';

    const iconSpan = document.createElement('span');
    iconSpan.className = 'text-xs leading-none flex-shrink-0';
    iconSpan.textContent = '⚠️';
    pillEl.appendChild(iconSpan);

    const textSpan = document.createElement('span');
    textSpan.textContent = formatCompactAlertShortText(ev.note);
    pillEl.appendChild(textSpan);

    if (ev.photo) {
        const thumbImg = document.createElement('img');
        thumbImg.src = ev.photo;
        thumbImg.alt = '縮圖';
        thumbImg.className = 'alert-compact-thumb';
        pillEl.appendChild(thumbImg);
    }

    // 正下方小橘色倒三角形指標，讓指標尖端精準對齊綠色路線上的觸發點 [ev.lng, ev.lat]
    const arrowEl = document.createElement('div');
    arrowEl.className = 'alert-compact-arrow';

    // 內層等比例縮放容器（transform-origin: bottom center），確保縮放時尖端不偏移且不覆蓋外層 MapLibre translate3d
    const scaleWrapEl = document.createElement('div');
    scaleWrapEl.className = 'alert-compact-scale-wrap';
    scaleWrapEl.appendChild(pillEl);
    scaleWrapEl.appendChild(arrowEl);

    markerEl.appendChild(scaleWrapEl);

    markerEl.onclick = (e) => {
        e.stopPropagation();
        openAlertPopupCard(route, ev, eventIdx, markerEl);
    };
    const renderLngLat = (Array.isArray(options?.lngLat) && options.lngLat.length >= 2)
        ? options.lngLat
        : [ev.lng, ev.lat];
    const offsetY = (typeof options?.offsetY === 'number' && !isNaN(options.offsetY))
        ? options.offsetY
        : -4;
    const m = new maplibregl.Marker({
        element: markerEl,
        anchor: 'bottom',
        offset: [0, offsetY],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    }).setLngLat(renderLngLat).addTo(map);
    domMarkers.push(m);
    const alertPtIdx = (typeof ev.pointIndex === 'number' && Number.isInteger(ev.pointIndex) && ev.pointIndex >= 0)
        ? ev.pointIndex
        : ((typeof ev.ptIdx === 'number' && Number.isInteger(ev.ptIdx) && ev.ptIdx >= 0) ? ev.ptIdx : null);
    registerRouteReminderMarker('alert', ev.lng, ev.lat, markerEl, alertPtIdx);
    return m;
}

function clearDomMarkers() {
    closeActiveAlertPopup();
    if (typeof closeActiveCustomRoutePinPopup === 'function') {
        closeActiveCustomRoutePinPopup();
    }
    if (typeof clearPendingCalloutAnchor === 'function') {
        clearPendingCalloutAnchor();
    }
    if (typeof updateCalloutLeaderLines === 'function') {
        updateCalloutLeaderLines(null);
    }
    if (typeof updateRouteBrushStrokesLayer === 'function') {
        updateRouteBrushStrokesLayer(null);
    }
    if (typeof updateBrushDraftLayer === 'function') {
        updateBrushDraftLayer([]);
    }
    domMarkers.forEach(m => {
        try { m.remove(); } catch (e) {}
    });
    domMarkers = [];
    routeReminderMarkerEntries = [];
    const isActiveRouteRun = Boolean(
        (typeof isReplaying !== 'undefined' && isReplaying) ||
        (typeof followWatchId !== 'undefined' && followWatchId !== null)
    );
    if (!isActiveRouteRun) {
        passedReminderKeys.clear();
    }
}

function addPinMarker(lngLat, htmlContent, options = {}) {
    // 使用乾淨無 transform 的外層 el 傳給 MapLibre Marker，避免內層 .pin-s / .pin-e 的 rotate(-45deg) 與 MapLibre translate3d 衝突
    const el = document.createElement('div');
    el.className = options?.wrapperClass || 'pin-se-wrapper';
    el.innerHTML = htmlContent;
    const m = new maplibregl.Marker({
        element: el,
        anchor: options?.anchor || 'center',
        offset: Array.isArray(options?.offset) ? options.offset : [0, 0],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    }).setLngLat(lngLat).addTo(map);
    domMarkers.push(m);
    const musicBadgeEl = el.querySelector('.music-marker.music-on-pin, .music-marker.music-off-pin');
    const keyLngLat = (Array.isArray(options?.rawLngLat) && options.rawLngLat.length >= 2) ? options.rawLngLat : lngLat;
    if (musicBadgeEl && Array.isArray(keyLngLat) && keyLngLat.length >= 2) {
        const reminderType = musicBadgeEl.classList.contains('music-on-pin') ? 'on' : 'off';
        const markerPtIdx = (typeof options?.ptIdx === 'number' && Number.isInteger(options.ptIdx) && options.ptIdx >= 0)
            ? options.ptIdx
            : null;
        registerRouteReminderMarker(reminderType, keyLngLat[0], keyLngLat[1], musicBadgeEl, markerPtIdx);
    }
}

