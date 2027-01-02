// ==========================================
// [Module 9/10] src/furniture-osrm.js
// 家具模式（0.5s 長按插針與拖曳解鎖、OSRM 兩階段順路＋靠右保護＋1.35x 死胡同保底、手動拉線、循跡導航/播放接通、AI 派工與三層定位）
// ==========================================

// ==========================================
// 🛋️ 11. 家具模式（單一共用作業空間 ＋ ✨ Gemini AI 智慧批次派工插針 ＋ 🔥 純木頭垃圾車支援火紅標記系統 v3.27）
// - 徹底移除所有「第 1/2/3 組」分組邏輯與文案，改為全隊單一共用作業空間
// - Firebase 路徑簡化為：furniture_collab/{YYYY-MM-DD}/active
// - 按下右下角「🗑️ 清空」時，提示訊息顯示為：「🗑️ 已清空家具定位針與路線」
// - 畫面頂部搜尋列右側配備「✨ AI 派工」按鈕，結合全隊已標註之「🏢 社區大樓（橘色水滴）」精確經緯度、OSM Nominatim 門牌定位與純木頭火紅標記自動批次插針
// ==========================================
let isFurnitureModeActive = false;
window.isFurnitureModeActive = false;
// 模式分流（v4.96）：'furniture'＝開發者模式內的家具模式（全隊共享插針）；'community'＝右上角公開的社區模式（個人插針，只存本機）
let furnitureModeVariant = 'furniture';
window.furnitureModeVariant = furnitureModeVariant;
function isCommunityModeVariant() { return furnitureModeVariant === 'community'; }
// 非同步防串資料（v4.96 紅燈修復）：每次進出／直切模式都換 generation。
// async 開始時捕捉 context，完成寫入／存檔／上傳後處理／render 前先確認仍是同一代，
// 若使用者已切換模式就丟棄舊回應，避免共享針寫進社區 key、或社區路線被上傳共享。
let furnitureModeGeneration = 0;
// 🧭 逐站導航狀態（v5.05 前移宣告：同步列/面板 UI 在檔案前段就會讀 active 決定隱藏，避免 TDZ）
let furnitureStationNavState = { active: false, currentPinId: null, skippedIds: new Set(), paused: false, pauseNextAfterIdx: -1, overshoot: false };
let furnitureStationPauseTimer = null;
// v5.11 到站暫停移動判定：位移 >25m，或速度 >8km/h 連續 2 次檢查（約 4 秒，防 GPS 飄移）
function stationPauseShouldResume(dispM, speedKmh, speedConfirmCount) {
    if (dispM > 25) return true;
    return speedKmh > 8 && speedConfirmCount >= 2;
}
// 目前記憶體中的家具資料是否已確認載入雲端共享版；未載入前禁止 PUT，避免空／舊資料覆寫全隊空間
let isFurnitureSharedDataLoaded = false;
let furnitureFetchQueued = false;
function captureFurnitureModeContext() {
    return { generation: furnitureModeGeneration, variant: furnitureModeVariant, dateStr: currentFurnitureDateStr };
}
function isFurnitureModeContextCurrent(ctx) {
    return Boolean(ctx) && ctx.generation === furnitureModeGeneration && ctx.variant === furnitureModeVariant;
}

function getTodayDateString() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

let currentFurnitureDateStr = getTodayDateString();

// 單一共用家具作業空間資料結構
let furnitureActiveData = {
    pins: [],
    routeCoords: [],
    distanceKm: '0.00',
    updatedAt: 0,
    author: ''
};

let isLocalFurnitureDirty = false;
// 🔄 手動同步開關：預設開（每 15 秒自動同步，行為不變）；關閉後只存本機，按「立即同步」才更新共享。
// 設定存 localStorage（每台裝置各自），社區模式不受影響。
const FURNITURE_AUTO_SYNC_STORAGE_KEY = 'yingge_furniture_auto_sync_v1';
const FURNITURE_LAST_SYNC_STORAGE_KEY = 'yingge_furniture_last_sync_at_v1';
let isFurnitureAutoSyncEnabled = true;
let furnitureLastSyncAt = 0;
try {
    isFurnitureAutoSyncEnabled = localStorage.getItem(FURNITURE_AUTO_SYNC_STORAGE_KEY) !== 'false';
    furnitureLastSyncAt = Number(localStorage.getItem(FURNITURE_LAST_SYNC_STORAGE_KEY)) || 0;
} catch (e) {}
let isFurnitureManualSyncInProgress = false;
function updateFurnitureSyncUI() {
    const bar = document.getElementById('furnitureSyncBar');
    // v5.05：逐站導航中左下只留導航時速/ETA 卡，同步列隱藏（結束後由 updateFurnitureStationNavUI 恢復）
    if (bar) bar.classList.toggle('hidden', isCommunityModeVariant() || furnitureStationNavState.active);
    const toggle = document.getElementById('furnitureAutoSyncToggle');
    if (toggle) toggle.checked = isFurnitureAutoSyncEnabled;
    const btn = document.getElementById('btnFurnitureManualSync');
    if (btn) {
        btn.disabled = isFurnitureManualSyncInProgress;
        btn.textContent = isFurnitureManualSyncInProgress ? '⏳ 同步中...' : '🔄 立即同步';
        btn.classList.toggle('opacity-50', isFurnitureManualSyncInProgress);
    }
    const status = document.getElementById('furnitureSyncStatusText');
    if (status) {
        if (isLocalFurnitureDirty) {
            status.textContent = '● 有未同步修改';
            status.className = 'text-[10px] font-black text-red-400';
        } else if (furnitureLastSyncAt > 0) {
            const d = new Date(furnitureLastSyncAt);
            const hh = String(d.getHours()).padStart(2, '0');
            const mm = String(d.getMinutes()).padStart(2, '0');
            status.textContent = `上次同步 ${hh}:${mm}`;
            status.className = 'text-[10px] font-bold text-white/70';
        } else {
            status.textContent = '尚未同步';
            status.className = 'text-[10px] font-bold text-white/70';
        }
    }
}
function markFurnitureSyncedNow() {
    furnitureLastSyncAt = Date.now();
    try { localStorage.setItem(FURNITURE_LAST_SYNC_STORAGE_KEY, String(furnitureLastSyncAt)); } catch (e) {}
    updateFurnitureSyncUI();
    updateFurnitureStationNavUI();
}
let furnitureDomMarkers = [];
let activeFurniturePopupMarker = null;
let furnitureSearchPreviewMarker = null;
let lastSelectedSearchCandidate = null;
let furnitureSearchDebounceTimer = null;
let furnitureToastTimer = null;

// 手動拉線串聯狀態
let isFurnitureManualConnecting = false;
let furnitureManualTargetPinIdx = 1;
let furnitureManualConnectedCoords = [];
let furnitureManualSegmentDraft = [];
let isFurnitureDrawingStroke = false;
let furnitureManualSelectedPinIndices = [];
let furnitureManualRollingHeading = null;
let isFurnitureManualRouting = false;
let furnitureManualQueuedPinIndices = [];
let furnitureManualSegmentCoordCounts = [];
let manualConnectBarEl = null;

// 左上角火紅提醒輪播索引
let woodSupportAlertCycleIdx = 0;

// 記錄切換進家具模式前的一般收運介面與路線圖層快照，以便切回時 100% 完整還原
let normalModeRestoreSnapshot = null;

function getLocalFurnitureStorageKey(dateStr = currentFurnitureDateStr, variant = furnitureModeVariant) {
    // 社區個人針跨日保留（使用者定案）：不帶日期的固定 key；家具共享仍以日期分空間
    return variant === 'community'
        ? 'yingge_community_active'
        : `yingge_furniture_active_${dateStr}`;
}

function saveLocalFurnitureBackup(variant = furnitureModeVariant, data = furnitureActiveData, dateStr = currentFurnitureDateStr) {
    try {
        localStorage.setItem(
            getLocalFurnitureStorageKey(dateStr, variant),
            JSON.stringify(data)
        );
    } catch (e) {}
}

function loadLocalFurnitureBackup(variant = furnitureModeVariant, dateStr = currentFurnitureDateStr) {
    try {
        let raw = localStorage.getItem(getLocalFurnitureStorageKey(dateStr, variant));
        if (raw === null && variant === 'community') {
            // 舊版帶日期 key 遷移：由新到舊找第一份可解析且有針／路線的，
            // 空資料或 JSON 壞掉的跳過，不讓空的吃掉較舊的針；新 key 已存在（含已清空）絕不從舊 key 復活
            const datedKeys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && /^yingge_community_active_\d{4}-\d{2}-\d{2}$/.test(k)) datedKeys.push(k);
            }
            datedKeys.sort().reverse();
            for (const k of datedKeys) {
                try {
                    const candidateRaw = localStorage.getItem(k);
                    const candidate = candidateRaw ? JSON.parse(candidateRaw) : null;
                    const hasData = candidate && typeof candidate === 'object'
                        && ((Array.isArray(candidate.pins) && candidate.pins.length > 0)
                            || (Array.isArray(candidate.routeCoords) && candidate.routeCoords.length > 0));
                    if (hasData) {
                        raw = candidateRaw;
                        break;
                    }
                } catch (e) {}
            }
            let migrationPersisted = !raw;
            if (raw) {
                try {
                    localStorage.setItem(getLocalFurnitureStorageKey(dateStr, variant), raw);
                    migrationPersisted = true;
                } catch (e) {
                    // 寫入失敗（容量滿等）：保留舊 key，下次 load 再遷移，絕不先刪
                    showFurnitureToast('⚠️ 本機儲存空間不足，社區針先保留在舊資料，下次再遷移');
                }
            }
            if (migrationPersisted) {
                datedKeys.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
            }
        }
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            const normalized = normalizeFurniturePayload(parsed);
            if (variant === 'community') {
                normalized.pins.forEach(pin => {
                    pin.needsWoodTruckSupport = false;
                    pin.collected = false;
                });
            }
            return normalized;
        }
    } catch (e) {}
    return null;
}

function normalizeFurniturePayload(raw) {
    const pins = Array.isArray(raw?.pins)
        ? raw.pins
            .filter(p => p && !isNaN(Number(p.lng)) && !isNaN(Number(p.lat)))
            .map((p, idx) => ({
                id: String(p.id || `fpin_${Date.now()}_${idx}`),
                lng: Number(Number(p.lng).toFixed(6)),
                lat: Number(Number(p.lat).toFixed(6)),
                label: String(p.label || `家具點位 #${idx + 1}`),
                note: String(p.note || ''),
                needsWoodTruckSupport: Boolean(p.needsWoodTruckSupport),
                collected: Boolean(p.collected),
                updatedAt: Number(p.updatedAt) || Date.now()
            }))
        : [];

    const routeCoords = Array.isArray(raw?.routeCoords)
        ? raw.routeCoords
            .filter(c => Array.isArray(c) && c.length >= 2 && !isNaN(Number(c[0])) && !isNaN(Number(c[1])))
            .map(c => [Number(Number(c[0]).toFixed(6)), Number(Number(c[1]).toFixed(6))])
        : [];

    let distKm = 0;
    for (let i = 1; i < routeCoords.length; i++) {
        distKm += getDistanceKm(routeCoords[i - 1][0], routeCoords[i - 1][1], routeCoords[i][0], routeCoords[i][1]);
    }

    return {
        pins,
        routeCoords,
        distanceKm: distKm.toFixed(2),
        updatedAt: Number(raw?.updatedAt) || 0,
        author: String(raw?.author || '')
    };
}

function computeCoordsDistanceKm(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return '0.00';
    let km = 0;
    for (let i = 1; i < coords.length; i++) {
        km += getDistanceKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    return km.toFixed(2);
}

// 顯示家具模式輕量快顯膠囊（如「🗑️ 已清空家具定位針與路線」）
function showFurnitureToast(message, durationMs = 2400) {
    const toastEl = document.getElementById('furnitureToastBanner');
    if (!toastEl) return;
    if (furnitureToastTimer) {
        clearTimeout(furnitureToastTimer);
        furnitureToastTimer = null;
    }
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    furnitureToastTimer = setTimeout(() => {
        toastEl.classList.add('hidden');
        furnitureToastTimer = null;
    }, durationMs);
}

// 🏢 v5.32 社區模式長按使用說明提醒：長按是插針排路線，不是新增社區大樓；
// 有社區標註權限者引導退出至一般模式新增，權限被關閉者引導洽管理員。
let communityLongPressHintTimer = null;
function showCommunityLongPressHint() {
    if (!isCommunityModeVariant()) return;
    const canAddBuilding = (typeof canCurrentUserManageBuildings === 'function')
        ? Boolean(canCurrentUserManageBuildings())
        : false;
    const hintText = canAddBuilding
        ? '社區模式長按是插針路線排序，如要新增社區大樓請退出至一般模式'
        : '社區模式長按是插針路線排序，如要新增社區大樓請洽管理員';
    let hintEl = document.getElementById('communityLongPressHint');
    if (!hintEl) {
        hintEl = document.createElement('div');
        hintEl.id = 'communityLongPressHint';
        hintEl.style.cssText = 'position:fixed;left:50%;bottom:110px;transform:translateX(-50%);width:92%;max-width:360px;background:rgba(17,24,39,0.94);color:#fff;border:1px solid rgba(255,255,255,0.25);border-radius:16px;box-shadow:0 12px 32px rgba(0,0,0,0.35);padding:12px 14px;z-index:100002;pointer-events:none;text-align:center;';
        document.body.appendChild(hintEl);
    }
    hintEl.innerHTML = '';
    const titleEl = document.createElement('div');
    titleEl.textContent = '🏢 社區模式使用說明';
    titleEl.style.cssText = 'font-size:13px;font-weight:900;margin-bottom:4px;';
    const bodyEl = document.createElement('div');
    bodyEl.textContent = hintText;
    bodyEl.style.cssText = 'font-size:13px;font-weight:700;line-height:1.55;';
    hintEl.appendChild(titleEl);
    hintEl.appendChild(bodyEl);
    hintEl.style.display = 'block';
    if (communityLongPressHintTimer) clearTimeout(communityLongPressHintTimer);
    communityLongPressHintTimer = setTimeout(() => {
        hintEl.style.display = 'none';
        communityLongPressHintTimer = null;
    }, 10000);
}
window.showCommunityLongPressHint = showCommunityLongPressHint;

function setFurniturePrompt(text) {
    if (text) {
        showFurnitureToast(text, 2400);
    }
}

function clearFurnitureDomMarkers() {
    closeFurniturePinPopup();
    furnitureDomMarkers.forEach(m => {
        try { m.remove(); } catch (e) {}
    });
    furnitureDomMarkers = [];
}

function closeFurniturePinPopup() {
    if (activeFurniturePopupMarker) {
        try { activeFurniturePopupMarker.remove(); } catch (e) {}
        activeFurniturePopupMarker = null;
    }
}

function clearFurnitureSearchPreviewMarker() {
    if (furnitureSearchPreviewMarker) {
        try { furnitureSearchPreviewMarker.remove(); } catch (e) {}
        furnitureSearchPreviewMarker = null;
    }
}

// 收集當日所有未處理的「🔥 需垃圾車支援（純木頭）」點位
function getActiveWoodSupportPinsList() {
    const list = [];
    // 純木頭支援提醒只認家具共享資料；社區模式的個人針絕不進一般模式支援提醒
    if (isFurnitureModeActive && isCommunityModeVariant()) return list;
    if (!furnitureActiveData || !Array.isArray(furnitureActiveData.pins)) return list;
    furnitureActiveData.pins.forEach((pin, idx) => {
        if (pin && pin.needsWoodTruckSupport && !pin.collected) {
            list.push({
                pinIndex: idx,
                pinNumber: idx + 1,
                pin
            });
        }
    });
    return list;
}

// 更新螢幕左上角「🔥 需垃圾車支援：N 處」火紅色提醒徽章（無論在一般收運模式或家具模式皆即時提醒支援垃圾車司機！）
function updateWoodSupportTopLeftAlertUI() {
    const alertBtn = document.getElementById('furnitureWoodSupportAlertBtn');
    const titleEl = document.getElementById('furnitureWoodSupportAlertText');
    const subEl = document.getElementById('furnitureWoodSupportSubText');
    if (!alertBtn || !titleEl) return;

    const supportList = getActiveWoodSupportPinsList();
    if (supportList.length === 0) {
        alertBtn.classList.add('hidden');
        return;
    }

    alertBtn.classList.remove('hidden');
    titleEl.textContent = `需垃圾車支援：${supportList.length} 處`;
    const previewItem = supportList[woodSupportAlertCycleIdx % supportList.length];
    if (subEl && previewItem) {
        const shortAddr = (previewItem.pin.label || '').replace(/^新北市鶯歌區/, '').slice(0, 12);
        subEl.textContent = `#${previewItem.pinNumber} ${shortAddr || '純木頭'} · 點擊飛往`;
    }
}

// 點擊左上角火紅色提醒徽章：依序飛往各個「🔥 需垃圾車支援（純木頭）」點位並自動打開操作卡片
document.getElementById('furnitureWoodSupportAlertBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const supportList = getActiveWoodSupportPinsList();
    if (supportList.length === 0) return;

    const target = supportList[woodSupportAlertCycleIdx % supportList.length];
    woodSupportAlertCycleIdx = (woodSupportAlertCycleIdx + 1) % supportList.length;
    updateWoodSupportTopLeftAlertUI();

    setCameraFollow(false);
    map.flyTo({
        center: [target.pin.lng, target.pin.lat],
        zoom: Math.max(map.getZoom(), 17.5),
        duration: 650
    });

    renderAllFurnitureMapElements();
    setTimeout(() => {
        openFurniturePinActionPopup(target.pinIndex);
    }, 300);
});

// 更新家具模式左下角插針統計小膠囊（📍 0 支針 ｜ 0.00 km）與各邊角按鈕啟用狀態
// 🏢 v5.01 社區模式標籤碰撞避讓：密集區重疊的社區名稱先隱藏（水滴保留），已插針的站優先顯示，其次離畫面中心近的
function syncLabelDeclutterMode() {
    // v5.01：三種模式同一套社區標記，全部啟用縮小＋碰撞避讓，不擋道路
    document.body.classList.add('label-declutter-active');
}
let communityDeclutterRaf = null;
let communityDeclutterMapHooked = false;
function scheduleCommunityLabelDeclutter() {
    if (!communityDeclutterMapHooked && typeof map !== 'undefined' && map && typeof map.on === 'function') {
        communityDeclutterMapHooked = true;
        map.on('moveend', scheduleCommunityLabelDeclutter);
        map.on('zoomend', scheduleCommunityLabelDeclutter);
    }
    if (communityDeclutterRaf) return;
    communityDeclutterRaf = requestAnimationFrame(() => {
        communityDeclutterRaf = null;
        declutterCommunityLabels();
    });
}
function declutterCommunityLabels() {
    if (!document.body.classList.contains('label-declutter-active')) return;
    if (typeof pinsLayerGroup !== 'object' || !pinsLayerGroup) return;
    const mapEl = document.getElementById('map');
    if (!mapEl || mapEl.classList.contains('zoom-tier-far') || mapEl.classList.contains('zoom-tier-mid')) return;
    const pinnedTitles = new Set((furnitureActiveData.pins || []).map(p => String(p.label || '').trim()));
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const entries = Object.values(pinsLayerGroup)
        .filter(e => e && e.el && e.data && e.data.pinType === 'building' && e.el.style.display !== 'none')
        .map(e => {
            e.el.classList.remove('label-collided');
            const label = e.el.querySelector('.shared-pin-label.is-building');
            if (!label) return null;
            const r = label.getBoundingClientRect();
            if (r.width === 0 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return null;
            return {
                el: e.el,
                rect: r,
                pinned: pinnedTitles.has(String(e.data.title || '').trim()),
                dist: Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy)
            };
        })
        .filter(Boolean)
        .sort((a, b) => (b.pinned - a.pinned) || (a.dist - b.dist));
    const placed = [];
    entries.forEach(item => {
        const hit = placed.some(r => !(item.rect.right < r.left - 2 || item.rect.left > r.right + 2 || item.rect.bottom < r.top - 2 || item.rect.top > r.bottom + 2));
        if (hit) {
            item.el.classList.add('label-collided');
        } else {
            placed.push(item.rect);
        }
    });
}
function updateFurniturePanelUI() {
    const pinsCount = Array.isArray(furnitureActiveData.pins) ? furnitureActiveData.pins.length : 0;
    const hasConnectedRoute = Array.isArray(furnitureActiveData.routeCoords) && furnitureActiveData.routeCoords.length >= 2;
    furnitureActiveData.distanceKm = computeCoordsDistanceKm(furnitureActiveData.routeCoords);

    const pinCountBadge = document.getElementById('furniturePinCountBadge');
    const distBadge = document.getElementById('furnitureRouteDistBadge');
    if (pinCountBadge) pinCountBadge.textContent = `📍 ${pinsCount} 支針`;
    if (distBadge) distBadge.textContent = `${furnitureActiveData.distanceKm} km`;

    const undoBtn = document.getElementById('btnFurnitureUndoPin');
    const clearBtn = document.getElementById('btnFurnitureClearPins');
    const autoOsrmBtn = document.getElementById('btnFurnitureAutoOsrmConnect');
    const smartSortBtn = document.getElementById('btnFurnitureSmartSortConnect');
    const manualConnectBtn = document.getElementById('btnFurnitureManualConnect');
    const manualConnectText = document.getElementById('furnitureManualConnectBtnText');
    const routeNavBar = document.getElementById('furnitureRouteNavBar');

    if (undoBtn) undoBtn.disabled = (pinsCount === 0);
    if (clearBtn) clearBtn.disabled = (pinsCount === 0 && furnitureActiveData.routeCoords.length === 0);
    const clearRouteBtn = document.getElementById('btnFurnitureClearRoute');
    if (clearRouteBtn) clearRouteBtn.disabled = !(Array.isArray(furnitureActiveData.routeCoords) && furnitureActiveData.routeCoords.length >= 2);
    if (autoOsrmBtn) autoOsrmBtn.disabled = (pinsCount < 1);
    if (smartSortBtn) smartSortBtn.disabled = (pinsCount < 1);
    if (manualConnectBtn) {
        manualConnectBtn.disabled = (pinsCount < 2);
        if (isFurnitureManualConnecting) {
            manualConnectBtn.className = 'bg-amber-500/95 hover:bg-amber-600 backdrop-blur text-white font-black py-1.5 px-2.5 rounded-xl text-[11px] shadow-md border border-amber-200 active:scale-95 transition-all flex items-center gap-1 ring-2 ring-amber-300 whitespace-nowrap';
            if (manualConnectText) manualConnectText.textContent = `✅ 完成手拉 (${furnitureManualSelectedPinIndices.length}/${pinsCount})`;
        } else {
            manualConnectBtn.className = 'bg-orange-600/95 hover:bg-orange-700 backdrop-blur text-white font-extrabold py-1.5 px-2.5 rounded-xl text-[11px] shadow-md border border-orange-300/80 active:scale-95 transition-all flex items-center gap-1 disabled:opacity-45 whitespace-nowrap';
            if (manualConnectText) manualConnectText.textContent = (isFurnitureModeActive && isCommunityModeVariant()) ? '✍️ 手動排' : '✍️ 手動拉線串';
        }
    }

    // 二、家具路線串接完成後，動態顯示「🧭 循跡導航」與「▶️ 路線播放」兩顆按鈕
    // v5.05：逐站導航中隱藏（會蓋住 approach 右下 Google 導航/一般捷徑懸浮鈕），結束後面板重算自動恢復
    if (routeNavBar) {
        if (hasConnectedRoute && !isFurnitureManualConnecting && !furnitureStationNavState.active) {
            routeNavBar.classList.remove('hidden');
        } else {
            routeNavBar.classList.add('hidden');
        }
    }

    // 社區模式專屬：範本按鈕常駐、「存路線庫」在串好路線後出現
    const isCommunity = isFurnitureModeActive && isCommunityModeVariant();
    syncLabelDeclutterMode();
    scheduleCommunityLabelDeclutter();
    const templatesBtn = document.getElementById('btnCommunityTemplates');
    if (templatesBtn) {
        templatesBtn.classList.toggle('hidden', !isCommunity);
        templatesBtn.classList.toggle('flex', isCommunity);
    }
    // v4.98：按鈕名稱只在社區模式改（循序排／智慧排／手動排三顆同一排），家具模式維持原名原排版
    const autoConnectText = document.getElementById('furnitureAutoConnectBtnText');
    if (autoConnectText) autoConnectText.textContent = isCommunity ? '🤖 循序排' : '🤖 自動沿路串（OSRM）';
    const smartSortText = document.getElementById('furnitureSmartSortBtnText');
    if (smartSortText) smartSortText.textContent = isCommunity ? '⚡ 智慧排' : '⚡ 順排';
    if (manualConnectBtn) {
        manualConnectBtn.style.flexBasis = isCommunity ? '' : '100%';
        manualConnectBtn.style.width = isCommunity ? '' : 'fit-content';
        if (manualConnectBtn.parentElement) manualConnectBtn.parentElement.style.flexWrap = isCommunity ? 'nowrap' : 'wrap';
    }
    // v4.99：社區模式三顆排按鈕移到右側直排（使用者紅圈位置），家具模式維持左上原位
    const connectControls = document.getElementById('furnitureLeftConnectControls');
    if (connectControls) {
        if (isCommunity) {
            connectControls.style.position = 'fixed';
            connectControls.style.right = '8px';
            connectControls.style.top = 'auto';
            connectControls.style.bottom = '122px'; // v5.00：剛好在「存路線庫」那排上面
            connectControls.style.zIndex = '70';
            connectControls.style.marginTop = '0';
            connectControls.style.alignItems = 'flex-end';
            const drawBtn = document.getElementById('btnFurnitureDrawSaveRoute');
            if (drawBtn) drawBtn.innerHTML = '<span>✏️ 手繪</span>';
            if (manualConnectBtn && manualConnectBtn.parentElement) {
                manualConnectBtn.parentElement.style.flexDirection = 'column';
                manualConnectBtn.parentElement.style.alignItems = 'flex-end';
                manualConnectBtn.parentElement.style.gap = '8px';
            }
        } else {
            connectControls.style.position = '';
            connectControls.style.right = '';
            connectControls.style.top = '';
            connectControls.style.bottom = '';
            connectControls.style.zIndex = '';
            connectControls.style.marginTop = '';
            connectControls.style.alignItems = '';
            const drawBtn2 = document.getElementById('btnFurnitureDrawSaveRoute');
            if (drawBtn2) drawBtn2.innerHTML = '<span>✏️ 照針手繪存路線</span>';
            if (manualConnectBtn && manualConnectBtn.parentElement) {
                manualConnectBtn.parentElement.style.flexDirection = '';
                manualConnectBtn.parentElement.style.alignItems = '';
                manualConnectBtn.parentElement.style.gap = '';
            }
        }
    }
    // v4.98：社區模式拿掉 AI 派工，範本按鈕佔原位；家具模式保留 AI 派工
    const aiDispatchBtn = document.getElementById('btnOpenAiDispatchModal');
    if (aiDispatchBtn) {
        aiDispatchBtn.classList.toggle('hidden', isCommunity);
        aiDispatchBtn.classList.toggle('flex', !isCommunity);
    }
    const saveLibraryBtn = document.getElementById('btnSaveCommunityRouteToLibrary');
    if (saveLibraryBtn) {
        saveLibraryBtn.classList.toggle('hidden', !isCommunity);
        saveLibraryBtn.classList.toggle('flex', isCommunity);
    }

    updateFurnitureSyncUI();
    // v5.04：逐站導航按鈕顯示跟著面板一起更新（進模式/pins 變化/render 都會走到這裡）
    updateFurnitureStationNavUI();
    updateWoodSupportTopLeftAlertUI();
}

// 當長按 0.5 秒拖曳既有家具插針放開後，若已有串接好的路線，自動依目前插針順序重新更新 OSRM 順向靠右路線
async function refreshFurnitureRouteAfterPinDragged() {
    if (!Array.isArray(furnitureActiveData.routeCoords) || furnitureActiveData.routeCoords.length < 2) return;
    if (!Array.isArray(furnitureActiveData.pins) || furnitureActiveData.pins.length < 1) return;
    const modeCtx = captureFurnitureModeContext();

    try {
        const origin = await resolveVehicleOriginForFurnitureOsrm();
        if (myGen !== furnitureOsrmConnectGen || !isFurnitureModeContextCurrent(modeCtx)) return;
        const waypoints = [];
        const p0 = furnitureActiveData.pins[0];
        const distOriginToFirstM = getDistanceKm(origin.lng, origin.lat, p0.lng, p0.lat) * 1000;
        if (distOriginToFirstM >= 12) {
            waypoints.push({ lng: origin.lng, lat: origin.lat, isOrigin: true });
        }
        furnitureActiveData.pins.forEach(p => {
            waypoints.push({ lng: p.lng, lat: p.lat, isOrigin: false });
        });

        if (waypoints.length >= 2) {
            const updatedCoords = await fetchOsrmMultiWaypointRoute(waypoints, origin.heading);
            if (!isFurnitureModeContextCurrent(modeCtx)) return;
            if (Array.isArray(updatedCoords) && updatedCoords.length >= 2) {
                furnitureActiveData.routeCoords = updatedCoords;
                furnitureActiveData.distanceKm = computeCoordsDistanceKm(updatedCoords);
                furnitureActiveData.updatedAt = Date.now();
                isLocalFurnitureDirty = true;
                saveLocalFurnitureBackup();
                renderAllFurnitureMapElements();
                syncActiveFurnitureToFirebase(false);
            }
        }
    } catch (e) {}
}

// 渲染地圖上的家具路線圖層與所有定位針
function renderAllFurnitureMapElements() {
    // v5.04：地圖未就緒也要先更新逐站按鈕顯示，避免 pins 已載入但按鈕一直 hidden
    updateFurnitureStationNavUI();
    if (!map) return;
    ensureCustomRouteSourcesAndLayers();

    clearFurnitureDomMarkers();

    if (!isFurnitureModeActive) {
        cachedFurnitureOwnRouteGeoJSON = emptyGeoJSON();
        cachedFurnitureManualDraftGeoJSON = emptyGeoJSON();
        try {
            map.getSource('furniture-own-route-source')?.setData(cachedFurnitureOwnRouteGeoJSON);
            map.getSource('furniture-manual-draft-source')?.setData(cachedFurnitureManualDraftGeoJSON);
        } catch (e) {}

        // 在一般收運模式下，仍把當日「未處理的火紅純木頭支援點」顯示在地圖上，方便垃圾車司機邊收運邊支援
        const activeSupportPins = getActiveWoodSupportPinsList();
        activeSupportPins.forEach(item => {
            createFurniturePinDomMarker(item.pin, item.pinIndex);
        });
        updateWoodSupportTopLeftAlertUI();
        return;
    }

    // 1. 建構共用家具路線 GeoJSON Feature
    const ownFeatures = [];
    if (Array.isArray(furnitureActiveData.routeCoords) && furnitureActiveData.routeCoords.length >= 2) {
        ownFeatures.push({
            type: 'Feature',
            properties: {
                color: '#7c3aed'
            },
            geometry: {
                type: 'LineString',
                coordinates: furnitureActiveData.routeCoords
            }
        });
    }
    cachedFurnitureOwnRouteGeoJSON = { type: 'FeatureCollection', features: ownFeatures };

    // 2. 手動拉線串聯草稿圖層
    const draftCoords = isFurnitureManualConnecting && furnitureManualSegmentDraft.length >= 2
        ? furnitureManualSegmentDraft
        : [];
    cachedFurnitureManualDraftGeoJSON = draftCoords.length >= 2
        ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: draftCoords } }] }
        : emptyGeoJSON();

    try {
        map.getSource('furniture-own-route-source')?.setData(cachedFurnitureOwnRouteGeoJSON);
        map.getSource('furniture-manual-draft-source')?.setData(cachedFurnitureManualDraftGeoJSON);
    } catch (e) {}

    // 3. 渲染所有家具定位針（預設鎖定防誤拉，長按 0.5 秒才解鎖拖曳）
    if (Array.isArray(furnitureActiveData.pins)) {
        furnitureActiveData.pins.forEach((pin, idx) => {
            createFurniturePinDomMarker(pin, idx);
        });
    }

    updateFurniturePanelUI();
    if (typeof updateManualConnectBar === 'function') updateManualConnectBar();
}

function createFurniturePinDomMarker(pin, pinIdx) {
    const isCommunity = isFurnitureModeActive && isCommunityModeVariant();
    const isUrgentWood = !isCommunity && Boolean(pin.needsWoodTruckSupport && !pin.collected);
    const isCollected = !isCommunity && Boolean(pin.collected);
    const pinNumber = pinIdx + 1;

    // 外層 wrapper 嚴禁設 CSS transform
    const wrapperEl = document.createElement('div');
    wrapperEl.className = `furniture-pin-wrapper ${isUrgentWood ? 'is-wood-support' : ''}`;

    const pillEl = document.createElement('div');
    pillEl.className = `furniture-pin-pill ${isUrgentWood ? 'is-wood-support' : ''} ${isCollected ? 'is-collected' : ''}`;

    let statusPrefix = '';
    if (isUrgentWood) statusPrefix = '🔥 ';
    else if (isCollected) statusPrefix = '✅ ';
    // v5.46 手拉模式：已拉的針變綠＋站序，排隊中的變黃，一眼看出拉到哪
    const manualOrder = isFurnitureManualConnecting ? furnitureManualSelectedPinIndices.indexOf(pinIdx) : -1;
    const manualQueued = isFurnitureManualConnecting && furnitureManualQueuedPinIndices.includes(pinIdx);
    if (manualOrder >= 0) statusPrefix = `✓${manualOrder + 1} `;

    const shortLabel = (pin.label || '').replace(/^新北市鶯歌區/, '').trim();
    const displayAddr = shortLabel && !shortLabel.startsWith('點位') && !shortLabel.startsWith('家具點位')
        ? ` · ${Array.from(shortLabel).slice(0, 7).join('')}`
        : '';

    pillEl.innerHTML = `
        <span>${statusPrefix}#${pinNumber}</span>
        ${isUrgentWood ? '<span class="bg-yellow-300 text-red-900 text-[9px] font-black px-1 py-0.2 rounded">純木頭支援</span>' : (displayAddr ? `<span class="text-[10px] opacity-95">${displayAddr}</span>` : '')}
    `;

    const arrowEl = document.createElement('div');
    arrowEl.className = `furniture-pin-arrow ${isUrgentWood ? 'is-wood-support' : ''}`;

    if (manualOrder >= 0) {
        pillEl.style.background = '#16a34a';
        pillEl.style.color = '#fff';
        pillEl.style.borderColor = '#bbf7d0';
        if (manualOrder === furnitureManualSelectedPinIndices.length - 1) {
            pillEl.style.boxShadow = '0 0 0 3px #f97316, 0 4px 14px rgba(0,0,0,.45)';
            pillEl.style.transform = 'scale(1.15)';
        }
    } else if (manualQueued) {
        pillEl.style.background = '#eab308';
        pillEl.style.color = '#422006';
    }
    wrapperEl.appendChild(pillEl);
    wrapperEl.appendChild(arrowEl);

    // 預設鎖定位置不可直接拖曳（draggable: false），防止瀏覽地圖時誤拉動
    const marker = new maplibregl.Marker({
        element: wrapperEl,
        anchor: 'bottom',
        offset: [0, -4],
        draggable: false,
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    })
        .setLngLat([Number(pin.lng), Number(pin.lat)])
        .addTo(map);

    let suppressNextClick = false;
    let pinHoldTimer = null;
    let isPinDragUnlocked = false;
    let hasPinMovedAfterUnlock = false;
    let holdStartX = 0;
    let holdStartY = 0;

    function clearPinHoldTimer() {
        if (pinHoldTimer !== null) {
            clearTimeout(pinHoldTimer);
            pinHoldTimer = null;
        }
    }

    function unlockPinDrag() {
        pinHoldTimer = null;
        if (!isFurnitureModeActive) return;
        isPinDragUnlocked = true;
        hasPinMovedAfterUnlock = false;
        suppressNextClick = true;
        closeFurniturePinPopup();
        wrapperEl.classList.add('is-drag-unlocked');
        pillEl.classList.add('is-drag-unlocked');
        try { map.dragPan.disable(); } catch (e) {}
        try { navigator.vibrate?.(45); } catch (e) {}
        showFurnitureToast(`🔓 已解鎖 #${pinNumber} 號針拖曳，滑動移至新位置後放開`);
    }

    function moveUnlockedPinToClientXY(clientX, clientY) {
        if (!isPinDragUnlocked) return;
        const canvasContainer = map.getCanvasContainer();
        const rect = canvasContainer.getBoundingClientRect();
        const lngLat = map.unproject([clientX - rect.left, clientY - rect.top]);
        if (lngLat && !isNaN(lngLat.lng) && !isNaN(lngLat.lat)) {
            hasPinMovedAfterUnlock = true;
            marker.setLngLat([lngLat.lng, lngLat.lat]);
        }
    }

    function finishPinHoldOrDrag() {
        clearPinHoldTimer();
        if (!isPinDragUnlocked) return;
        isPinDragUnlocked = false;
        wrapperEl.classList.remove('is-drag-unlocked');
        pillEl.classList.remove('is-drag-unlocked');
        try { map.dragPan.enable(); } catch (e) {}

        const pos = marker.getLngLat();
        const newLng = Number(pos.lng.toFixed(6));
        const newLat = Number(pos.lat.toFixed(6));
        const movedMeters = getDistanceKm(pin.lng, pin.lat, newLng, newLat) * 1000;

        if (hasPinMovedAfterUnlock && movedMeters >= 0.5) {
            pin.lng = newLng;
            pin.lat = newLat;
            pin.updatedAt = Date.now();
            furnitureActiveData.updatedAt = Date.now();
            isLocalFurnitureDirty = true;
            saveLocalFurnitureBackup();
            try { navigator.vibrate?.(30); } catch (e) {}
            renderAllFurnitureMapElements();
            syncActiveFurnitureToFirebase(false);
            showFurnitureToast(`📍 已更新 #${pinNumber} 號針位置並重新鎖定`);

            // 若已有串聯路線，同步自動更新路線
            if (isFurnitureManualConnecting) {
                // v5.46 手拉中移針：已拉的針移動後，照已拉順序重串，不自動亂串全部
                if (furnitureManualSelectedPinIndices.includes(pinIdx)) rerouteManualConnectChain();
            } else if (Array.isArray(furnitureActiveData.routeCoords) && furnitureActiveData.routeCoords.length >= 2) {
                refreshFurnitureRouteAfterPinDragged();
            }
        } else {
            showFurnitureToast(`🔒 #${pinNumber} 號針已重新鎖定`);
        }

        setTimeout(() => {
            suppressNextClick = false;
        }, 120);
    }

    // 觸控長按 0.5 秒（500ms）解鎖拖曳
    wrapperEl.addEventListener('touchstart', (ev) => {
        if (!isFurnitureModeActive) return;
        if (!ev.touches || ev.touches.length !== 1) {
            clearPinHoldTimer();
            return;
        }
        const touch = ev.touches[0];
        holdStartX = touch.clientX;
        holdStartY = touch.clientY;
        clearPinHoldTimer();
        pinHoldTimer = setTimeout(() => {
            unlockPinDrag();
        }, 500);
    }, { passive: true });

    wrapperEl.addEventListener('touchmove', (ev) => {
        if (!ev.touches || ev.touches.length !== 1) {
            clearPinHoldTimer();
            return;
        }
        const touch = ev.touches[0];
        if (isPinDragUnlocked) {
            if (ev.cancelable) ev.preventDefault();
            ev.stopPropagation();
            moveUnlockedPinToClientXY(touch.clientX, touch.clientY);
            return;
        }
        if (pinHoldTimer !== null) {
            const dist = Math.hypot(touch.clientX - holdStartX, touch.clientY - holdStartY);
            if (dist >= 10) {
                clearPinHoldTimer();
            }
        }
    }, { passive: false });

    wrapperEl.addEventListener('touchend', () => {
        finishPinHoldOrDrag();
    }, { passive: true });

    wrapperEl.addEventListener('touchcancel', () => {
        finishPinHoldOrDrag();
    }, { passive: true });

    // 滑鼠左鍵長按 0.5 秒（500ms）解鎖拖曳
    wrapperEl.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0 || !isFurnitureModeActive) return;
        holdStartX = ev.clientX;
        holdStartY = ev.clientY;
        clearPinHoldTimer();

        const onWindowMouseMove = (moveEv) => {
            if (isPinDragUnlocked) {
                moveEv.preventDefault();
                moveUnlockedPinToClientXY(moveEv.clientX, moveEv.clientY);
                return;
            }
            if (pinHoldTimer !== null) {
                const dist = Math.hypot(moveEv.clientX - holdStartX, moveEv.clientY - holdStartY);
                if (dist >= 10) {
                    clearPinHoldTimer();
                }
            }
        };

        const onWindowMouseUp = () => {
            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', onWindowMouseUp);
            finishPinHoldOrDrag();
        };

        window.addEventListener('mousemove', onWindowMouseMove);
        window.addEventListener('mouseup', onWindowMouseUp);

        pinHoldTimer = setTimeout(() => {
            unlockPinDrag();
        }, 500);
    });

    wrapperEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (suppressNextClick) {
            suppressNextClick = false;
            return;
        }
        if (isFurnitureModeActive && isFurnitureManualConnecting) {
            handleManualConnectSnapToPin(pinIdx);
            return;
        }
        openFurniturePinActionPopup(pinIdx);
    });

    furnitureDomMarkers.push(marker);
    return marker;
}

// 點擊定位針彈出簡潔操作卡片：可切換「🔥 需垃圾車支援（純木頭）」或「✅ 已收運／解除支援」並即時同步 Firebase
function openFurniturePinActionPopup(pinIdx) {
    closeFurniturePinPopup();
    const pin = furnitureActiveData?.pins?.[pinIdx];
    if (!pin) return;

    const isCommunity = isFurnitureModeActive && isCommunityModeVariant();
    const isUrgentWood = !isCommunity && Boolean(pin.needsWoodTruckSupport && !pin.collected);
    const pinNumber = pinIdx + 1;

    const wrapper = document.createElement('div');
    wrapper.className = 'furniture-popup-wrapper';
    wrapper.addEventListener('click', (e) => e.stopPropagation());
    wrapper.addEventListener('pointerdown', (e) => e.stopPropagation());

    const card = document.createElement('div');
    card.className = `furniture-popup-card ${isUrgentWood ? 'is-wood-support' : ''}`;

    const headerRow = document.createElement('div');
    headerRow.className = 'flex items-center justify-between gap-2 pb-1.5 border-b border-gray-100';
    headerRow.innerHTML = `
        <div class="flex items-center gap-1.5 min-w-0">
            <span class="bg-violet-600 text-white text-[10px] font-black px-2 py-0.5 rounded-full whitespace-nowrap">${isCommunity ? '社區' : '家具'}點位 #${pinNumber}</span>
            ${!isCommunity && isUrgentWood ? '<span class="bg-red-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full whitespace-nowrap">🔥 待垃圾車支援</span>' : (!isCommunity && pin.collected ? '<span class="bg-emerald-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full whitespace-nowrap">✅ 已收運</span>' : '')}
        </div>
    `;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'w-5 h-5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 text-[11px] font-black flex items-center justify-center';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => closeFurniturePinPopup();
    headerRow.appendChild(closeBtn);
    card.appendChild(headerRow);

    const addrDiv = document.createElement('div');
    addrDiv.className = 'text-xs font-extrabold text-gray-800 mt-1.5 break-words leading-snug';
    addrDiv.textContent = pin.label || `${isCommunity ? '社區' : '大型家具'}點位 #${pinNumber}`;
    card.appendChild(addrDiv);

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.value = pin.note || '';
    noteInput.placeholder = isCommunity ? '備註...' : '備註（如：純木衣櫃3件、巷口電線桿旁）...';
    noteInput.className = 'mt-1.5 w-full bg-gray-50 border border-gray-200 focus:border-amber-500 rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-800 outline-none';
    noteInput.addEventListener('change', async () => {
        pin.note = noteInput.value.trim();
        pin.updatedAt = Date.now();
        saveLocalFurnitureBackup();
        await syncActiveFurnitureToFirebase(false);
    });
    card.appendChild(noteInput);

    const actionsCol = document.createElement('div');
    actionsCol.className = 'flex flex-col gap-1.5 mt-2.5 pt-2 border-t border-gray-100';

    // 社區模式不需要垃圾車支援與已收運標記，兩顆按鈕只在家具模式顯示
    if (!isCommunity) {
    // 按鈕 1：🔥 需垃圾車支援（純木頭）
    const woodBtn = document.createElement('button');
    woodBtn.type = 'button';
    if (isUrgentWood) {
        woodBtn.className = 'w-full bg-red-100 hover:bg-red-200 text-red-800 border-2 border-red-500 font-black py-2 px-2.5 rounded-xl text-xs active:scale-95 transition-all flex items-center justify-center gap-1';
        woodBtn.innerHTML = '<span>🔥 已標記需垃圾車支援（點擊取消）</span>';
    } else {
        woodBtn.className = 'w-full bg-gradient-to-r from-red-600 to-orange-600 hover:from-red-700 hover:to-orange-700 text-white font-black py-2 px-2.5 rounded-xl text-xs shadow-md active:scale-95 transition-all flex items-center justify-center gap-1';
        woodBtn.innerHTML = '<span>🔥 需垃圾車支援（純木頭）</span>';
    }
    woodBtn.onclick = async () => {
        pin.note = noteInput.value.trim();
        if (isUrgentWood) {
            pin.needsWoodTruckSupport = false;
        } else {
            pin.needsWoodTruckSupport = true;
            pin.collected = false;
        }
        pin.updatedAt = Date.now();
        vibrate([35, 25, 35]);
        closeFurniturePinPopup();
        saveLocalFurnitureBackup();
        renderAllFurnitureMapElements();
        await syncActiveFurnitureToFirebase(true);
    };
    actionsCol.appendChild(woodBtn);

    // 按鈕 2：✅ 已收運／解除支援
    const collectedBtn = document.createElement('button');
    collectedBtn.type = 'button';
    collectedBtn.className = 'w-full bg-emerald-600 hover:bg-emerald-700 text-white font-black py-2 px-2.5 rounded-xl text-xs shadow-sm active:scale-95 transition-all flex items-center justify-center gap-1';
    collectedBtn.innerHTML = isUrgentWood
        ? '<span>✅ 垃圾車已收運／解除火紅支援</span>'
        : (pin.collected ? '<span>↩️ 恢復為待收運狀態</span>' : '<span>✅ 標記已收運完成</span>');
    collectedBtn.onclick = async () => {
        pin.note = noteInput.value.trim();
        if (isUrgentWood) {
            pin.needsWoodTruckSupport = false;
            pin.collected = true;
        } else {
            pin.collected = !pin.collected;
            if (pin.collected) pin.needsWoodTruckSupport = false;
        }
        pin.updatedAt = Date.now();
        vibrate(30);
        closeFurniturePinPopup();
        saveLocalFurnitureBackup();
        renderAllFurnitureMapElements();
        await syncActiveFurnitureToFirebase(true);
    };
    actionsCol.appendChild(collectedBtn);
    }

    // 底部列：Google 導航 ＋ 刪除此針
    const bottomRow = document.createElement('div');
    bottomRow.className = 'flex items-center gap-1.5 mt-0.5';

    const gNavBtn = document.createElement('button');
    gNavBtn.type = 'button';
    gNavBtn.className = 'flex-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-extrabold py-1.5 px-2 rounded-xl text-[11px] active:scale-95 flex items-center justify-center gap-1';
    gNavBtn.innerHTML = '<span>🧭 Google 導航</span>';
    gNavBtn.onclick = () => {
        const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${pin.lat},${pin.lng}&travelmode=driving`;
        window.location.href = navUrl;
    };
    bottomRow.appendChild(gNavBtn);

    if (isFurnitureModeActive) {
        const delPinBtn = document.createElement('button');
        delPinBtn.type = 'button';
        delPinBtn.className = 'bg-gray-100 hover:bg-red-50 text-red-600 border border-gray-200 font-extrabold py-1.5 px-2.5 rounded-xl text-[11px] active:scale-95 flex items-center justify-center gap-1';
        delPinBtn.innerHTML = '<span>🗑️ 刪針</span>';
        delPinBtn.onclick = () => {
            furnitureActiveData.pins.splice(pinIdx, 1);
            if (furnitureActiveData.pins.length < 2) {
                furnitureActiveData.routeCoords = [];
                furnitureActiveData.distanceKm = '0.00';
            }
            isLocalFurnitureDirty = true;
            closeFurniturePinPopup();
            saveLocalFurnitureBackup();
            renderAllFurnitureMapElements();
            syncActiveFurnitureToFirebase(false);
        };
        bottomRow.appendChild(delPinBtn);
    }

    actionsCol.appendChild(bottomRow);
    card.appendChild(actionsCol);

    const arrow = document.createElement('div');
    arrow.className = 'alert-popup-arrow';
    wrapper.appendChild(card);
    wrapper.appendChild(arrow);

    activeFurniturePopupMarker = new maplibregl.Marker({
        element: wrapper,
        anchor: 'bottom',
        offset: [0, -34],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    })
        .setLngLat([Number(pin.lng), Number(pin.lat)])
        .addTo(map);
}

// 新增定位針至家具作業空間
function addFurniturePinToWorkspace(lng, lat, labelText = '', options = {}) {
    const cleanLng = Number(Number(lng).toFixed(6));
    const cleanLat = Number(Number(lat).toFixed(6));
    const nextNum = furnitureActiveData.pins.length + 1;

    furnitureActiveData.pins.push({
        id: `fpin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lng: cleanLng,
        lat: cleanLat,
        label: labelText ? String(labelText).trim() : `${isCommunityModeVariant() ? '社區' : '家具'}點位 #${nextNum}`,
        note: options.note ? String(options.note).trim() : '',
        needsWoodTruckSupport: !isCommunityModeVariant() && Boolean(options.needsWoodTruckSupport),
        collected: false,
        updatedAt: Date.now()
    });
    furnitureActiveData.updatedAt = Date.now();
    isLocalFurnitureDirty = true;
    saveLocalFurnitureBackup();
    if (!options.silent) {
        vibrate(40);
        renderAllFurnitureMapElements();
        syncActiveFurnitureToFirebase(false);
    }
}

// 家具模式下點擊「🏢 社區大樓（橘色水滴）」：直接標註為收運點（不開啟社區編輯彈窗）
function handleFurnitureBuildingPinClick(buildingPin) {
    if (!isFurnitureModeActive || !buildingPin) return;
    if (window.isFurnitureNavOrReplayActive) return;

    const cleanLng = Number(Number(buildingPin.lng).toFixed(6));
    const cleanLat = Number(Number(buildingPin.lat).toFixed(6));
    if (isNaN(cleanLng) || isNaN(cleanLat)) return;

    const buildingTitle = String(buildingPin.title || '社區大樓').trim();

    if (!Array.isArray(furnitureActiveData.pins)) {
        furnitureActiveData.pins = [];
    }

    // 檢查該社區水滴是否已被標註為收運點（座標 8m 內，或同名且 30m 內）
    const existingIdx = furnitureActiveData.pins.findIndex(p => {
        if (!p) return false;
        const distM = getDistanceKm(Number(p.lng), Number(p.lat), cleanLng, cleanLat) * 1000;
        if (distM <= 8) return true;
        if (buildingTitle && p.label && p.label.trim() === buildingTitle && distM <= 30) return true;
        return false;
    });

    // 若目前正處於「手動拉線串」模式
    if (isFurnitureManualConnecting) {
        if (existingIdx !== -1) {
            handleManualConnectSnapToPin(existingIdx);
            return;
        }
        closeFurniturePinPopup();
        addFurniturePinToWorkspace(cleanLng, cleanLat, buildingTitle, {
            note: buildingPin.note || ''
        });
        showFurnitureToast(`📍 已標註收運點 #${furnitureActiveData.pins.length}：${buildingTitle}`);
        return;
    }

    if (existingIdx !== -1) {
        vibrate(20);
        showFurnitureToast(`ℹ️ 「${buildingTitle}」已標註為收運點（#${existingIdx + 1} 號針）`);
        return;
    }

    closeFurniturePinPopup();
    addFurniturePinToWorkspace(cleanLng, cleanLat, buildingTitle, {
        note: buildingPin.note || ''
    });
    showFurnitureToast(`📍 已標註收運點 #${furnitureActiveData.pins.length}：${buildingTitle}`);

    // 若目前已有串接好的路線，依既有串接模式自動連動更新 OSRM 路線
    if (Array.isArray(furnitureActiveData.routeCoords) && furnitureActiveData.routeCoords.length >= 2 && !isFurnitureOsrmBusy) {
        refreshFurnitureRouteAfterPinDragged();
    }
}

// 家具模式下輕點地圖：取消單擊直接插針（防誤觸），僅在「手動拉線串」模式下保留點擊加點／吸附目標針
function handleFurnitureMapClick(e) {
    if (!isFurnitureModeActive || !e?.lngLat) return;
    if (isFurnitureManualConnecting) {
        const clickLng = Number(e.lngLat.lng.toFixed(6));
        const clickLat = Number(e.lngLat.lat.toFixed(6));
        handleFurnitureManualClickPoint(clickLng, clickLat);
    }
}

// 一、家具模式「長按地圖 0.5 秒（500ms）才插針」（移動距離 < 10px，防滑動或縮放地圖時誤插針）
(function setupFurnitureMapLongPressToPin() {
    const FURNITURE_HOLD_MS = 500;
    let mapHoldTimer = null;
    let startX = 0;
    let startY = 0;
    let holdLngLat = null;
    const canvasContainer = map.getCanvasContainer();

    function clearMapHoldTimer() {
        if (mapHoldTimer !== null) {
            clearTimeout(mapHoldTimer);
            mapHoldTimer = null;
        }
        holdLngLat = null;
    }

    function isPinOrPopupTarget(targetEl) {
        if (!targetEl || !targetEl.closest) return false;
        return Boolean(
            targetEl.closest('.furniture-pin-wrapper, .furniture-popup-wrapper, .shared-pin-wrapper, .fleet-truck-marker, .music-marker, .alert-compact-pin, .alert-popup-wrapper')
        );
    }

    canvasContainer.addEventListener('touchstart', (e) => {
        clearMapHoldTimer();
        if (!isFurnitureModeActive || isFurnitureManualConnecting || window.isFurnitureNavOrReplayActive) return;
        if (!e.touches || e.touches.length !== 1) return;
        if (isPinOrPopupTarget(e.target)) return;

        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        const rect = canvasContainer.getBoundingClientRect();
        holdLngLat = map.unproject([touch.clientX - rect.left, touch.clientY - rect.top]);

        mapHoldTimer = setTimeout(() => {
            mapHoldTimer = null;
            if (!isFurnitureModeActive || isFurnitureManualConnecting || window.isFurnitureNavOrReplayActive || !holdLngLat) return;
            const pinLng = Number(holdLngLat.lng.toFixed(6));
            const pinLat = Number(holdLngLat.lat.toFixed(6));
            closeFurniturePinPopup();
            try { navigator.vibrate?.(40); } catch (err) {}
            addFurniturePinToWorkspace(pinLng, pinLat, '');
            showFurnitureToast(`📍 已長按新增${isCommunityModeVariant() ? '社區' : '家具'}插針 #${furnitureActiveData.pins.length}`); showCommunityLongPressHint();
        }, FURNITURE_HOLD_MS);
    }, { passive: true });

    canvasContainer.addEventListener('touchmove', (e) => {
        if (mapHoldTimer === null) return;
        if (!e.touches || e.touches.length !== 1) {
            clearMapHoldTimer();
            return;
        }
        const touch = e.touches[0];
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) >= 10) {
            clearMapHoldTimer();
        }
    }, { passive: true });

    canvasContainer.addEventListener('touchend', clearMapHoldTimer, { passive: true });
    canvasContainer.addEventListener('touchcancel', clearMapHoldTimer, { passive: true });

    canvasContainer.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        clearMapHoldTimer();
        if (!isFurnitureModeActive || isFurnitureManualConnecting || window.isFurnitureNavOrReplayActive) return;
        if (isPinOrPopupTarget(e.target)) return;

        startX = e.clientX;
        startY = e.clientY;
        const rect = canvasContainer.getBoundingClientRect();
        holdLngLat = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);

        mapHoldTimer = setTimeout(() => {
            mapHoldTimer = null;
            if (!isFurnitureModeActive || isFurnitureManualConnecting || window.isFurnitureNavOrReplayActive || !holdLngLat) return;
            const pinLng = Number(holdLngLat.lng.toFixed(6));
            const pinLat = Number(holdLngLat.lat.toFixed(6));
            closeFurniturePinPopup();
            try { navigator.vibrate?.(40); } catch (err) {}
            addFurniturePinToWorkspace(pinLng, pinLat, '');
            showFurnitureToast(`📍 已長按新增${isCommunityModeVariant() ? '社區' : '家具'}插針 #${furnitureActiveData.pins.length}`); showCommunityLongPressHint();
        }, FURNITURE_HOLD_MS);
    });

    canvasContainer.addEventListener('mousemove', (e) => {
        if (mapHoldTimer === null) return;
        if (Math.hypot(e.clientX - startX, e.clientY - startY) >= 10) {
            clearMapHoldTimer();
        }
    });

    canvasContainer.addEventListener('mouseup', clearMapHoldTimer);

    ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart', 'wheel'].forEach(evtName => {
        map.on(evtName, clearMapHoldTimer);
    });
})();

// ==========================================
// 🔍 免費 OSM Nominatim 地址／地標搜尋（400ms Debounce，優先偏向新北市鶯歌區範圍）
// ==========================================
const YINGGE_VIEWBOX = '121.30,24.99,121.39,24.92';

async function searchYinggeAddressNominatim(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return [];

    const hasDistrictKeyword = /鶯歌|三峽|樹林|桃園|八德|新北/.test(q);
    const primaryQuery = hasDistrictKeyword ? q : `新北市鶯歌區 ${q}`;
    const urlPrimary = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=tw&limit=5&viewbox=${YINGGE_VIEWBOX}&bounded=0&q=${encodeURIComponent(primaryQuery)}`;

    try {
        const res = await fetchWithTimeout(urlPrimary, {
            headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
        }, 4500);
        if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list) && list.length > 0) {
                return list;
            }
        }
    } catch (e) {}

    if (!hasDistrictKeyword) {
        try {
            const urlFallback = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=tw&limit=5&viewbox=${YINGGE_VIEWBOX}&bounded=0&q=${encodeURIComponent(q)}`;
            const res2 = await fetchWithTimeout(urlFallback, {
                headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
            }, 4500);
            if (res2.ok) {
                const list2 = await res2.json();
                if (Array.isArray(list2)) return list2;
            }
        } catch (e) {}
    }
    return [];
}

function formatNominatimDisplayTitle(item) {
    if (!item) return '未知地點';
    const addr = item.address || {};
    const road = addr.road || addr.pedestrian || addr.suburb || addr.neighbourhood || '';
    const houseNum = addr.house_number || '';
    const amenity = item.name || addr.amenity || addr.building || addr.shop || '';
    const district = addr.city_district || addr.town || addr.county || '';
    let built = `${district}${road}${houseNum}`;
    if (amenity && !built.includes(amenity)) {
        built = built ? `${amenity}（${built}）` : amenity;
    }
    if (!built) {
        built = String(item.display_name || '').split(',').slice(0, 3).join(' ');
    }
    return built.trim();
}

function showFurnitureSearchPreviewPin(lng, lat, label) {
    clearFurnitureSearchPreviewMarker();
    const el = document.createElement('div');
    el.className = 'furniture-pin-wrapper';
    el.innerHTML = `
        <div class="bg-amber-500 text-white text-xs font-black px-3 py-1 rounded-full shadow-xl border-2 border-white flex items-center gap-1">
            <span>🔍 ${Array.from(label).slice(0, 12).join('')}</span>
        </div>
        <div class="furniture-pin-arrow"></div>
    `;
    furnitureSearchPreviewMarker = new maplibregl.Marker({
        element: el,
        anchor: 'bottom',
        offset: [0, -4],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    })
        .setLngLat([lng, lat])
        .addTo(map);
}

(function setupFurnitureAddressSearchUI() {
    const inputEl = document.getElementById('furnitureAddressSearchInput');
    const clearBtn = document.getElementById('btnClearFurnitureSearch');
    const resultsPanel = document.getElementById('furnitureSearchResultsPanel');
    const quickPinBtn = document.getElementById('btnQuickDropSearchPin');
    if (!inputEl || !resultsPanel) return;

    function renderSearchResults(items, queryText) {
        resultsPanel.innerHTML = '';
        if (!Array.isArray(items) || items.length === 0) {
            resultsPanel.innerHTML = `
                <div class="p-3 text-xs font-bold text-gray-500 text-center">
                    找不到「${queryText}」相關地址，可直接移動地圖點擊插針
                </div>
            `;
            resultsPanel.classList.remove('hidden');
            return;
        }

        items.forEach(item => {
            const lng = Number(parseFloat(item.lon).toFixed(6));
            const lat = Number(parseFloat(item.lat).toFixed(6));
            if (isNaN(lng) || isNaN(lat)) return;
            const title = formatNominatimDisplayTitle(item);
            const fullSub = String(item.display_name || '');

            const row = document.createElement('div');
            row.className = 'p-2.5 hover:bg-amber-50 flex items-center justify-between gap-2 cursor-pointer transition-colors';
            row.innerHTML = `
                <div class="min-w-0 flex-1">
                    <div class="text-xs font-black text-gray-900 truncate">📍 ${title}</div>
                    <div class="text-[10px] font-bold text-gray-400 truncate">${fullSub}</div>
                </div>
                <button type="button" class="bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black px-2.5 py-1.5 rounded-xl shadow-sm active:scale-95 whitespace-nowrap flex-shrink-0">
                    📍 插針
                </button>
            `;

            row.addEventListener('click', (e) => {
                e.stopPropagation();
                lastSelectedSearchCandidate = { lng, lat, label: title };
                inputEl.value = title;
                resultsPanel.classList.add('hidden');
                quickPinBtn?.classList.remove('hidden');
                setCameraFollow(false);
                map.flyTo({ center: [lng, lat], zoom: 18, duration: 550 });
                showFurnitureSearchPreviewPin(lng, lat, title);
                showFurnitureToast(`🔍 已定位至「${title}」，點右側「📍 插針」加入`);
            });

            const directPinBtn = row.querySelector('button');
            directPinBtn?.addEventListener('click', (e) => {
                e.stopPropagation();
                resultsPanel.classList.add('hidden');
                clearFurnitureSearchPreviewMarker();
                quickPinBtn?.classList.add('hidden');
                inputEl.value = '';
                clearBtn?.classList.add('hidden');
                setCameraFollow(false);
                map.flyTo({ center: [lng, lat], zoom: 17.5, duration: 500 });
                addFurniturePinToWorkspace(lng, lat, title);
            });

            resultsPanel.appendChild(row);
        });

        resultsPanel.classList.remove('hidden');
    }

    inputEl.addEventListener('input', () => {
        const val = inputEl.value.trim();
        if (val.length > 0) {
            clearBtn?.classList.remove('hidden');
        } else {
            clearBtn?.classList.add('hidden');
            resultsPanel.classList.add('hidden');
            quickPinBtn?.classList.add('hidden');
            clearFurnitureSearchPreviewMarker();
            return;
        }

        if (furnitureSearchDebounceTimer) {
            clearTimeout(furnitureSearchDebounceTimer);
        }
        furnitureSearchDebounceTimer = setTimeout(async () => {
            const q = inputEl.value.trim();
            if (q.length < 2) return;
            resultsPanel.innerHTML = `<div class="p-3 text-xs font-bold text-amber-700 text-center"><i class="fa-solid fa-spinner fa-spin mr-1"></i> 正在搜尋鶯歌地址「${q}」...</div>`;
            resultsPanel.classList.remove('hidden');
            const results = await searchYinggeAddressNominatim(q);
            if (inputEl.value.trim() !== q) return;
            renderSearchResults(results, q);
        }, 400);
    });

    clearBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        inputEl.value = '';
        clearBtn.classList.add('hidden');
        resultsPanel.classList.add('hidden');
        quickPinBtn?.classList.add('hidden');
        lastSelectedSearchCandidate = null;
        clearFurnitureSearchPreviewMarker();
    });

    quickPinBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!lastSelectedSearchCandidate) return;
        const { lng, lat, label } = lastSelectedSearchCandidate;
        clearFurnitureSearchPreviewMarker();
        quickPinBtn.classList.add('hidden');
        inputEl.value = '';
        clearBtn?.classList.add('hidden');
        lastSelectedSearchCandidate = null;
        addFurniturePinToWorkspace(lng, lat, label);
    });

    document.addEventListener('pointerdown', (e) => {
        if (resultsPanel.classList.contains('hidden')) return;
        if (!resultsPanel.contains(e.target) && e.target !== inputEl) {
            resultsPanel.classList.add('hidden');
        }
    });
})();

// ==========================================
// 🤖 串聯方式 1：自動沿路串（OSRM 以目前車輛即時 GPS 位置與車頭方向角為起點，強制靠右順向停靠＋禁止原地 U 型迴轉）
// - 完全獨立於一般路線編輯器（src/route-editor.js），不共用或覆蓋任何一般畫線狀態與 OSRM 函式
// ==========================================
function normalizeFurnitureHeadingDeg(rawHeading) {
    if (typeof rawHeading !== 'number' || isNaN(rawHeading) || !isFinite(rawHeading)) {
        return null;
    }
    return ((Math.round(rawHeading) % 360) + 360) % 360;
}

// 家具模式 OSRM 雙軌距離比對門檻：順向抑制迴轉 (路徑A) 若比允許迴轉保底 (路徑B) 多繞超過 400 公尺，即改採路徑B
const FURNITURE_OSRM_DETOUR_THRESHOLD_M = 400;
const FURNITURE_OSRM_SNAP_RADIUS_M = 200;

function parseFurnitureOsrmRoutePayload(data, startLng, startLat, fallbackHeading) {
    const routeObj = data?.routes?.[0];
    const coords = routeObj?.geometry?.coordinates;
    if (data?.code !== 'Ok' || !Array.isArray(coords) || coords.length < 2) {
        return null;
    }
    // 路線本體保留 OSRM 吸附到馬路的座標，不換回插針原座標（大樓中心），
    // 否則第一段會從建築物裡直線切到路口、紫線拐離馬路（v4.95）
    const alignedCoords = coords;
    const distM = (typeof routeObj.distance === 'number' && isFinite(routeObj.distance) && routeObj.distance > 0)
        ? Number(routeObj.distance)
        : (computeCoordsDistanceKm(alignedCoords) * 1000);
    let endHeading = fallbackHeading;
    if (alignedCoords.length >= 2) {
        const pPrev = alignedCoords[alignedCoords.length - 2];
        const pLast = alignedCoords[alignedCoords.length - 1];
        if (pPrev[0] !== pLast[0] || pPrev[1] !== pLast[1]) {
            endHeading = getBearing(pPrev[0], pPrev[1], pLast[0], pLast[1]);
        }
    }
    return { coords: alignedCoords, distM, endHeading };
}

// 家具模式專屬：兩點間 OSRM driving 雙軌比對（路徑A：continue_straight=true 順向抑制迴轉 vs 路徑B：不強制直行允許迴轉保底，門檻 400 公尺，並附 radiuses 吸附容許半徑）
async function fetchFurnitureOsrmSegmentGeometry(lng1, lat1, lng2, lat2, options = {}) {
    const validHeading = normalizeFurnitureHeadingDeg(options?.startHeading);
    const bearingsQuery = validHeading !== null ? `&bearings=${validHeading},45;` : '';
    const snapRadius = (typeof options?.snapRadiusM === 'number' && options.snapRadiusM > 0)
        ? Math.round(options.snapRadiusM)
        : FURNITURE_OSRM_SNAP_RADIUS_M;
    const radiusesQuery = `&radiuses=${snapRadius};${snapRadius}`;

    // 1. 請求路徑 B（允許迴轉保底版：不帶 continue_straight=true 與強制航向，優先帶 radiuses 避免門牌微偏跨街繞路，失敗時退回無 radiuses）
    const pathBUrls = [
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson${radiusesQuery}`,
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson`
    ];
    const fetchPathBPromise = (async () => {
        for (const pathBUrl of pathBUrls) {
            try {
                const res = await fetchWithTimeout(pathBUrl, {}, 8000);
                if (!res.ok) continue;
                const data = await res.json();
                const parsed = parseFurnitureOsrmRoutePayload(data, lng1, lat1, validHeading);
                if (parsed) return parsed;
            } catch (e) {}
        }
        return null;
    })();

    // 2. 請求路徑 A（順向抑制迴轉版：補上 continue_straight=true、radiuses 與起點車頭方位角 bearings，取得順向距離 D_順向）
    const pathAUrls = [
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&continue_straight=true&approaches=${isCommunityModeVariant() ? 'unrestricted;unrestricted' : (options?.originUnrestricted ? 'unrestricted;curb' : 'curb;curb')}${bearingsQuery}${radiusesQuery}`,
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&continue_straight=true${bearingsQuery}${radiusesQuery}`,
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&continue_straight=true${radiusesQuery}`,
        `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&continue_straight=true`
    ];

    let routeA = null;
    for (const osrmUrl of pathAUrls) {
        try {
            const res = await fetchWithTimeout(osrmUrl, {}, 8000);
            if (!res.ok) continue;
            const data = await res.json();
            const parsed = parseFurnitureOsrmRoutePayload(data, lng1, lat1, validHeading);
            if (parsed) {
                routeA = parsed;
                break;
            }
        } catch (err) {
            // 單次嘗試失敗或超時，繼續嘗試下一組順向參數
        }
    }

    const routeB = await fetchPathBPromise;

    // 決策規則：
    // - 若路徑 A 與路徑 B 皆成功：當 (D_順向 - D_最短) > 400 公尺時採用路徑 B（允許迴轉保底），<= 400 公尺時採用路徑 A（順向不迴轉）
    // - 若路徑 A 算不出路線（如死巷盡頭 NoRoute），自動退回採用路徑 B
    if (routeA && routeB) {
        const detourDiffM = routeA.distM - routeB.distM;
        const chosen = (detourDiffM > FURNITURE_OSRM_DETOUR_THRESHOLD_M) ? routeB : routeA;
        return { coords: chosen.coords, usedOsrm: true, endHeading: chosen.endHeading };
    }
    if (routeA) {
        return { coords: routeA.coords, usedOsrm: true, endHeading: routeA.endHeading };
    }
    if (routeB) {
        return { coords: routeB.coords, usedOsrm: true, endHeading: routeB.endHeading };
    }

    // v5.35：雙軌都失敗多半是手機網路／OSRM 逾時，不要直接畫直線穿建築。
    // 用最單純的參數再重試 2 次（間隔遞增），真的算不出才退直線保底並標記失敗段。
    for (let attempt = 1; attempt <= 2; attempt++) {
        await new Promise(r => setTimeout(r, 700 * attempt));
        try {
            const retryUrl = `https://router.project-osrm.org/route/v1/driving/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson&radiuses=${snapRadius};${snapRadius}`;
            const res = await fetchWithTimeout(retryUrl, {}, 10000);
            if (!res.ok) continue;
            const data = await res.json();
            const parsed = parseFurnitureOsrmRoutePayload(data, lng1, lat1, validHeading);
            if (parsed) {
                return { coords: parsed.coords, usedOsrm: true, endHeading: parsed.endHeading };
            }
        } catch (e) {}
    }

    return {
        coords: [[lng1, lat1], [lng2, lat2]],
        usedOsrm: false,
        endHeading: getBearing(lng1, lat1, lng2, lat2)
    };
}

function getCurrentValidVehicleHeading() {
    if (typeof lastRealGpsHeading === 'number' && !isNaN(lastRealGpsHeading) && lastRealGpsHeading >= 0 && lastRealGpsHeading <= 360 && lastValidGpsTime > 0) {
        return normalizeFurnitureHeadingDeg(lastRealGpsHeading);
    }
    if (typeof currentHeading === 'number' && !isNaN(currentHeading) && currentHeading >= 0 && currentHeading <= 360) {
        return normalizeFurnitureHeadingDeg(currentHeading);
    }
    return null;
}

async function resolveVehicleOriginForFurnitureOsrm() {
    // 1. 優先使用目前已取得的即時有效 GPS 座標與車頭方向角
    if (typeof lastValidGpsLng === 'number' && typeof lastValidGpsLat === 'number' && !isNaN(lastValidGpsLng) && !isNaN(lastValidGpsLat)) {
        return {
            lng: Number(lastValidGpsLng.toFixed(6)),
            lat: Number(lastValidGpsLat.toFixed(6)),
            heading: getCurrentValidVehicleHeading(),
            source: 'gps'
        };
    }

    // 2. 嘗試即時向瀏覽器請求一次最新 GPS 座標（2.2 秒超時防卡死）
    if ('geolocation' in navigator) {
        try {
            const pos = await new Promise((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(resolve, reject, {
                    enableHighAccuracy: true,
                    maximumAge: 15000,
                    timeout: 2200
                });
            });
            if (pos && pos.coords && typeof pos.coords.longitude === 'number' && typeof pos.coords.latitude === 'number') {
                const lng = Number(pos.coords.longitude.toFixed(6));
                const lat = Number(pos.coords.latitude.toFixed(6));
                const hwHeading = (typeof pos.coords.heading === 'number' && !isNaN(pos.coords.heading) && pos.coords.heading >= 0 && pos.coords.heading <= 360)
                    ? normalizeFurnitureHeadingDeg(pos.coords.heading)
                    : getCurrentValidVehicleHeading();
                lastValidGpsLng = lng;
                lastValidGpsLat = lat;
                lastKnownLngLat = [lng, lat];
                if (hwHeading !== null) {
                    lastRealGpsHeading = hwHeading;
                    currentHeading = hwHeading;
                }
                if (vehicleMarker) {
                    try { vehicleMarker.setLngLat([lng, lat]); } catch (e) {}
                }
                return { lng, lat, heading: hwHeading, source: 'gps' };
            }
        } catch (e) {}
    }

    // 3. 若無即時 GPS 定位，退回使用目前車輛圖示位置 / 地圖中心點或第一支針座標
    if (Array.isArray(lastKnownLngLat) && lastKnownLngLat.length === 2 && typeof lastKnownLngLat[0] === 'number' && typeof lastKnownLngLat[1] === 'number') {
        return {
            lng: Number(lastKnownLngLat[0].toFixed(6)),
            lat: Number(lastKnownLngLat[1].toFixed(6)),
            heading: getCurrentValidVehicleHeading(),
            source: 'vehicle_marker'
        };
    }
    if (map && typeof map.getCenter === 'function') {
        const c = map.getCenter();
        if (c && typeof c.lng === 'number' && typeof c.lat === 'number') {
            return { lng: Number(c.lng.toFixed(6)), lat: Number(c.lat.toFixed(6)), heading: null, source: 'map_center' };
        }
    }
    const p0 = furnitureActiveData.pins[0];
    return { lng: Number(p0.lng.toFixed(6)), lat: Number(p0.lat.toFixed(6)), heading: null, source: 'first_pin' };
}

// 家具模式多點分段 OSRM 雙軌距離比對規劃（維持原本分段拆解架構，每段獨立進行「路徑A 順向不迴轉 vs 路徑B 允許迴轉保底」之 400 公尺繞路門檻決策）：
async function fetchOsrmMultiWaypointRoute(waypoints, originHeading = null, connectGen = null) {
    window.lastFurnitureOsrmFailedSegments = [];
    if (!Array.isArray(waypoints) || waypoints.length < 2) {
        return (waypoints || []).map(w => [w.lng, w.lat]);
    }

    const validHeading = normalizeFurnitureHeadingDeg(originHeading);

    // 社區模式：整條 A→B→C 最短路徑一次算，continue_straight 避免到站直接調頭，
    // 不強制靠右、不帶車頭方向；家具模式維持逐段雙軌＋靠右
    if (isCommunityModeVariant()) {
        try {
            const coordStr = waypoints.map(w => `${w.lng},${w.lat}`).join(';');
            const radiusStr = waypoints.map(() => '200').join(';');
            const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=true&radiuses=${radiusStr}`;
            const res = await fetchWithTimeout(url, {}, 10000);
            if (res.ok) {
                const data = await res.json();
                const coords = data?.routes?.[0]?.geometry?.coordinates;
                if (data?.code === 'Ok' && Array.isArray(coords) && coords.length >= 2) {
                    return densifyRoadCoordinates(coords, 8);
                }
            }
        } catch (e) {}
        // 整條算不出才退回下方逐段雙軌
    }

    // 依序逐段拆解計算：每段皆攜帶前一段抵達時的真實車頭航向 rollingHeading，並執行「路徑A (continue_straight=true + bearings) vs 路徑B (無強制直行)」雙軌 400 公尺門檻比對
    const combinedCoords = [];
    const failedSegments = [];
    let rollingHeading = validHeading;
    for (let i = 0; i < waypoints.length - 1; i++) {
        if (connectGen !== null && connectGen !== furnitureOsrmConnectGen) return [];
        const pA = waypoints[i];
        const pB = waypoints[i + 1];
        const { coords, endHeading, usedOsrm } = await fetchFurnitureOsrmSegmentGeometry(pA.lng, pA.lat, pB.lng, pB.lat, {
            startHeading: rollingHeading,
            originUnrestricted: (i === 0)
        });
        if (!usedOsrm) failedSegments.push(i);
        if (typeof endHeading === 'number' && !isNaN(endHeading)) {
            rollingHeading = endHeading;
        }
        const densified = densifyRoadCoordinates(coords, 8);
        // 每段完整接上（含吸附起點），只去重幾乎重合的接縫點，
        // 避免跳過吸附起點造成段間直線切角（v4.95）
        for (let k = 0; k < densified.length; k++) {
            const pt = densified[k];
            const last = combinedCoords[combinedCoords.length - 1];
            if (last && getDistanceKm(last[0], last[1], pt[0], pt[1]) < 0.001) continue;
            combinedCoords.push(pt);
        }
    }
    // v5.35：記錄算路失敗改直線的段號，串接完成時提醒使用者重串，不默默畫穿建築的假路
    window.lastFurnitureOsrmFailedSegments = failedSegments;
    return combinedCoords;
}

// 計算兩方位角之夾角差（0° ~ 180°，越接近 180° 代表原地折返／掉頭）
function getFurnitureTurnAngleDiffDeg(headingFrom, headingTo) {
    if (typeof headingFrom !== 'number' || typeof headingTo !== 'number' || isNaN(headingFrom) || isNaN(headingTo)) {
        return 0;
    }
    return Math.abs(((headingFrom - headingTo + 540) % 360) - 180);
}

// 評估單段點位銜接成本（距離 km ＋ 順向折返懲罰權重：當轉折夾角接近 180° 急轉／掉頭時附加折返懲罰）
function computeFurnitureStepTransitionCostKm(fromLng, fromLat, toLng, toLat, prevHeading = null) {
    const distKm = getDistanceKm(fromLng, fromLat, toLng, toLat);
    if (distKm < 0.003 || prevHeading === null || typeof prevHeading !== 'number' || isNaN(prevHeading)) {
        return distKm;
    }
    const stepBearing = getBearing(fromLng, fromLat, toLng, toLat);
    const turnDiffDeg = getFurnitureTurnAngleDiffDeg(prevHeading, stepBearing);

    // 夾角 > 110° 開始累加折返懲罰；接近 180° 掉頭時施加顯著懲罰（固定掉頭成本 + 距離比例懲罰），優先引導順向推進
    let turnPenaltyKm = 0;
    if (turnDiffDeg >= 145) {
        const ratio = (turnDiffDeg - 145) / 35; // 145°~180° -> 0~1
        turnPenaltyKm = 0.18 + 0.27 * ratio + distKm * (0.25 + 0.35 * ratio);
    } else if (turnDiffDeg >= 110) {
        const ratio = (turnDiffDeg - 110) / 35; // 110°~145° -> 0~1
        turnPenaltyKm = 0.05 * ratio + distKm * (0.12 * ratio);
    }
    return distKm + turnPenaltyKm;
}

// 評估整條候選點位序列之總成本（含起點銜接、各段距離與每段順向折返懲罰）
function evaluateFurnitureSequenceTotalCost(seqPins, anchorLng, anchorLat, initialHeading = null) {
    if (!Array.isArray(seqPins) || seqPins.length === 0) return 0;
    let totalCost = 0;
    let curLng = anchorLng;
    let curLat = anchorLat;
    let curHeading = normalizeFurnitureHeadingDeg(initialHeading);

    for (let i = 0; i < seqPins.length; i++) {
        const p = seqPins[i];
        const segDistKm = getDistanceKm(curLng, curLat, p.lng, p.lat);
        if (segDistKm >= 0.002) {
            totalCost += computeFurnitureStepTransitionCostKm(curLng, curLat, p.lng, p.lat, curHeading);
            curHeading = getBearing(curLng, curLat, p.lng, p.lat);
        }
        curLng = p.lng;
        curLat = p.lat;
    }
    return totalCost;
}

// 對候選序列執行輕量 2-opt 路徑反轉交換優化（消除路徑交叉與跨區來回折返）
function optimizeFurnitureSequenceWith2Opt(initialSeq, anchorLng, anchorLat, initialHeading = null, lockFirstPin = false) {
    if (!Array.isArray(initialSeq) || initialSeq.length <= 2) {
        return Array.isArray(initialSeq) ? [...initialSeq] : [];
    }

    let bestSeq = [...initialSeq];
    let bestCost = evaluateFurnitureSequenceTotalCost(bestSeq, anchorLng, anchorLat, initialHeading);
    const startSwapIdx = lockFirstPin ? 1 : 0;
    const n = bestSeq.length;
    const maxPasses = Math.min(24, n * 3);

    for (let pass = 0; pass < maxPasses; pass++) {
        let improved = false;
        for (let i = startSwapIdx; i < n - 1; i++) {
            for (let k = i + 1; k < n; k++) {
                // 反轉區間 [i..k]
                const candidate = [
                    ...bestSeq.slice(0, i),
                    ...bestSeq.slice(i, k + 1).reverse(),
                    ...bestSeq.slice(k + 1)
                ];
                const candidateCost = evaluateFurnitureSequenceTotalCost(candidate, anchorLng, anchorLat, initialHeading);
                if (candidateCost + 1e-6 < bestCost) {
                    bestSeq = candidate;
                    bestCost = candidateCost;
                    improved = true;
                }
            }
        }
        if (!improved) break;
    }
    return bestSeq;
}

// ⚡ 獨立前置排序函式：固定起點（第一點／當前出發點），結合「環線角度掃描（Sweep 順/逆時針）＋順向折返懲罰最近鄰＋2-opt 消除交叉折返」
function sortFurniturePinsByNearestNeighbor(pins, origin = null) {
    if (!Array.isArray(pins) || pins.length <= 1) {
        return Array.isArray(pins) ? [...pins] : [];
    }

    // 若有即時出發點 (origin) 且距離第一點 >= 12m，以當前出發點為固定起點；否則固定第一支插針 (pins[0]) 為起點排列後續點位
    const useOriginAsAnchor = Boolean(
        origin &&
        typeof origin.lng === 'number' &&
        typeof origin.lat === 'number' &&
        (origin.source === 'gps' || origin.source === 'vehicle_marker') &&
        (getDistanceKm(origin.lng, origin.lat, pins[0].lng, pins[0].lat) * 1000 >= 12)
    );

    const anchorLng = useOriginAsAnchor ? origin.lng : pins[0].lng;
    const anchorLat = useOriginAsAnchor ? origin.lat : pins[0].lat;
    const initialHeading = useOriginAsAnchor ? normalizeFurnitureHeadingDeg(origin?.heading) : null;
    const fixedFirstPin = useOriginAsAnchor ? null : pins[0];
    const sortablePool = useOriginAsAnchor ? [...pins] : pins.slice(1);

    if (sortablePool.length <= 1) {
        return fixedFirstPin ? [fixedFirstPin, ...sortablePool] : [...sortablePool];
    }

    const candidateSequences = [];

    // 候選策略 1：含順向折返懲罰權重的啟發式最近鄰（Greedy Nearest Neighbor with Turn Penalty）
    {
        const rem = [...sortablePool];
        const seq = fixedFirstPin ? [fixedFirstPin] : [];
        let curLng = anchorLng;
        let curLat = anchorLat;
        let curHeading = initialHeading;

        while (rem.length > 0) {
            let bestIdx = 0;
            let bestStepCost = Infinity;
            for (let i = 0; i < rem.length; i++) {
                const stepCost = computeFurnitureStepTransitionCostKm(curLng, curLat, rem[i].lng, rem[i].lat, curHeading);
                if (stepCost < bestStepCost) {
                    bestStepCost = stepCost;
                    bestIdx = i;
                }
            }
            const nextPin = rem.splice(bestIdx, 1)[0];
            if (getDistanceKm(curLng, curLat, nextPin.lng, nextPin.lat) >= 0.002) {
                curHeading = getBearing(curLng, curLat, nextPin.lng, nextPin.lat);
            }
            seq.push(nextPin);
            curLng = nextPin.lng;
            curLat = nextPin.lat;
        }
        candidateSequences.push(seq);
    }

    // 候選策略 2 & 3：環線角度掃描（Centroid Polar Sweep 順時針 CW 與逆時針 CCW）
    if (sortablePool.length >= 3) {
        let sumLng = anchorLng;
        let sumLat = anchorLat;
        for (let i = 0; i < sortablePool.length; i++) {
            sumLng += sortablePool[i].lng;
            sumLat += sortablePool[i].lat;
        }
        const centroidLng = sumLng / (sortablePool.length + 1);
        const centroidLat = sumLat / (sortablePool.length + 1);
        const baseAngle = getBearing(centroidLng, centroidLat, anchorLng, anchorLat);

        const annotated = sortablePool.map(p => {
            const rawAngle = getBearing(centroidLng, centroidLat, p.lng, p.lat);
            const cwDelta = ((rawAngle - baseAngle) % 360 + 360) % 360;
            const ccwDelta = ((baseAngle - rawAngle) % 360 + 360) % 360;
            const distFromAnchor = getDistanceKm(anchorLng, anchorLat, p.lng, p.lat);
            return { pin: p, cwDelta, ccwDelta, distFromAnchor };
        });

        const cwSorted = [...annotated]
            .sort((a, b) => (Math.abs(a.cwDelta - b.cwDelta) > 2 ? a.cwDelta - b.cwDelta : a.distFromAnchor - b.distFromAnchor))
            .map(item => item.pin);
        const ccwSorted = [...annotated]
            .sort((a, b) => (Math.abs(a.ccwDelta - b.ccwDelta) > 2 ? a.ccwDelta - b.ccwDelta : a.distFromAnchor - b.distFromAnchor))
            .map(item => item.pin);

        candidateSequences.push(fixedFirstPin ? [fixedFirstPin, ...cwSorted] : cwSorted);
        candidateSequences.push(fixedFirstPin ? [fixedFirstPin, ...ccwSorted] : ccwSorted);

        // 候選策略 4 & 5：以起點為圓心之相對方位角扇形掃描（Anchor Azimuth Sweep CW & CCW）
        const refNearest = [...sortablePool].sort(
            (a, b) => getDistanceKm(anchorLng, anchorLat, a.lng, a.lat) - getDistanceKm(anchorLng, anchorLat, b.lng, b.lat)
        )[0];
        const anchorBaseBearing = initialHeading !== null
            ? initialHeading
            : getBearing(anchorLng, anchorLat, refNearest.lng, refNearest.lat);

        const anchorAnnotated = sortablePool.map(p => {
            const b = getBearing(anchorLng, anchorLat, p.lng, p.lat);
            const cw = ((b - anchorBaseBearing) % 360 + 360) % 360;
            const ccw = ((anchorBaseBearing - b) % 360 + 360) % 360;
            const d = getDistanceKm(anchorLng, anchorLat, p.lng, p.lat);
            return { pin: p, cw, ccw, d };
        });

        const anchorCw = [...anchorAnnotated]
            .sort((a, b) => (Math.abs(a.cw - b.cw) > 3 ? a.cw - b.cw : a.d - b.d))
            .map(item => item.pin);
        const anchorCcw = [...anchorAnnotated]
            .sort((a, b) => (Math.abs(a.ccw - b.ccw) > 3 ? a.ccw - b.ccw : a.d - b.d))
            .map(item => item.pin);

        candidateSequences.push(fixedFirstPin ? [fixedFirstPin, ...anchorCw] : anchorCw);
        candidateSequences.push(fixedFirstPin ? [fixedFirstPin, ...anchorCcw] : anchorCcw);
    }

    // 對所有候選序列執行 2-opt 消除路徑交叉與折返，選出總成本（距離＋順向折返懲罰）最低的最優序列
    const lockFirstPin = Boolean(fixedFirstPin);
    let globalBestSeq = null;
    let globalBestCost = Infinity;

    for (const candidate of candidateSequences) {
        const optimized = optimizeFurnitureSequenceWith2Opt(candidate, anchorLng, anchorLat, initialHeading, lockFirstPin);
        const cost = evaluateFurnitureSequenceTotalCost(optimized, anchorLng, anchorLat, initialHeading);
        if (cost < globalBestCost) {
            globalBestCost = cost;
            globalBestSeq = optimized;
        }
    }

    return globalBestSeq || [...pins];
}

// ==========================================
// ⚡ OSRM /table/v1/driving/ 實際行車距離矩陣（meters）＋ 開放式最短路徑排序（Nearest Neighbor + 2-opt）
// ==========================================
async function fetchFurnitureOsrmDistanceMatrix(points) {
    if (!Array.isArray(points) || points.length < 2) return null;
    const coordStr = points.map(p => `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`).join(';');
    const radiusStr = points.map(() => String(FURNITURE_OSRM_SNAP_RADIUS_M)).join(';');
    const tableUrls = [
        `https://router.project-osrm.org/table/v1/driving/${coordStr}?annotations=distance&radiuses=${radiusStr}`,
        `https://router.project-osrm.org/table/v1/driving/${coordStr}?annotations=distance`
    ];

    for (const url of tableUrls) {
        try {
            const res = await fetchWithTimeout(url, {}, 5500);
            if (!res.ok) continue;
            const data = await res.json();
            if (data?.code === 'Ok' && Array.isArray(data.distances) && data.distances.length === points.length) {
                const n = points.length;
                const matrix = Array.from({ length: n }, (_, i) =>
                    Array.from({ length: n }, (_, j) => {
                        if (i === j) return 0;
                        const raw = data.distances[i]?.[j];
                        if (typeof raw === 'number' && isFinite(raw) && raw >= 0) {
                            return raw;
                        }
                        return getDistanceKm(points[i].lng, points[i].lat, points[j].lng, points[j].lat) * 1000;
                    })
                );
                return matrix;
            }
        } catch (e) {
            // 嘗試下一組備援 URL
        }
    }
    return null;
}

function computeOpenPathMatrixDistanceM(order, matrix) {
    let total = 0;
    for (let i = 0; i < order.length - 1; i++) {
        total += matrix[order[i]][order[i + 1]];
    }
    return total;
}

function optimizeOpenOrderWithNNAnd2Opt(n, matrix) {
    if (n <= 2) return Array.from({ length: n }, (_, i) => i);

    // 1. 開放式最近鄰（Nearest Neighbor）：固定索引 0 為起點，不返回起點
    const visited = new Array(n).fill(false);
    const order = [0];
    visited[0] = true;
    let cur = 0;

    for (let step = 1; step < n; step++) {
        let bestNext = -1;
        let bestDist = Infinity;
        for (let cand = 1; cand < n; cand++) {
            if (visited[cand]) continue;
            const d = matrix[cur][cand];
            if (d < bestDist) {
                bestDist = d;
                bestNext = cand;
            }
        }
        if (bestNext === -1) break;
        visited[bestNext] = true;
        order.push(bestNext);
        cur = bestNext;
    }

    // 2. 開放式 2-opt 局部交換優化（固定索引 0 不動，支援非對稱單行道矩陣精準重算開放總距離）
    let bestOrder = order;
    let bestDist = computeOpenPathMatrixDistanceM(bestOrder, matrix);
    const maxPasses = Math.min(30, n * 3);

    for (let pass = 0; pass < maxPasses; pass++) {
        let improved = false;
        for (let i = 1; i < bestOrder.length - 1; i++) {
            for (let k = i + 1; k < bestOrder.length; k++) {
                const candidate = [
                    ...bestOrder.slice(0, i),
                    ...bestOrder.slice(i, k + 1).reverse(),
                    ...bestOrder.slice(k + 1)
                ];
                const candDist = computeOpenPathMatrixDistanceM(candidate, matrix);
                if (candDist + 0.5 < bestDist) {
                    bestOrder = candidate;
                    bestDist = candDist;
                    improved = true;
                }
            }
        }
        if (!improved) break;
    }

    return bestOrder;
}

async function sortFurniturePinsWithOsrmTable(pins, origin = null) {
    if (!Array.isArray(pins) || pins.length <= 1) {
        return {
            sortedPins: Array.isArray(pins) ? [...pins] : [],
            usedOsrmTable: false,
            usedGpsOrigin: Boolean(origin && (origin.source === 'gps' || origin.source === 'vehicle_marker'))
        };
    }

    // 僅在已取得 GPS／車輛即時定位座標時，強制作為第 0 站起點（不納入插針編號）；完全無 GPS 時才退回第 1 支插針
    const hasGpsOrigin = Boolean(
        origin &&
        typeof origin.lng === 'number' &&
        typeof origin.lat === 'number' &&
        !isNaN(origin.lng) &&
        !isNaN(origin.lat) &&
        (origin.source === 'gps' || origin.source === 'vehicle_marker')
    );

    const matrixPoints = hasGpsOrigin
        ? [{ lng: origin.lng, lat: origin.lat }, ...pins]
        : [...pins];

    const distMatrix = await fetchFurnitureOsrmDistanceMatrix(matrixPoints);
    if (distMatrix) {
        const bestOrder = optimizeOpenOrderWithNNAnd2Opt(matrixPoints.length, distMatrix);
        const sortedPins = hasGpsOrigin
            ? bestOrder.slice(1).map(idx => pins[idx - 1])
            : bestOrder.map(idx => pins[idx]);
        return { sortedPins, usedOsrmTable: true, usedGpsOrigin: hasGpsOrigin };
    }

    // OSRM /table/v1/driving/ 失敗或逾時時，優雅退回既有直線／順向 2-opt 排序
    const fallbackOrigin = hasGpsOrigin ? origin : null;
    return {
        sortedPins: sortFurniturePinsByNearestNeighbor(pins, fallbackOrigin),
        usedOsrmTable: false,
        usedGpsOrigin: hasGpsOrigin
    };
}

let isFurnitureOsrmBusy = false;
let furnitureOsrmConnectGen = 0;
let furnitureOsrmConnectSnapshot = null;
function cancelFurnitureOsrmConnect() {
    if (!isFurnitureOsrmBusy) return;
    furnitureOsrmConnectGen++;
    if (furnitureOsrmConnectSnapshot) {
        furnitureActiveData.pins = furnitureOsrmConnectSnapshot.pins;
        furnitureActiveData.routeCoords = furnitureOsrmConnectSnapshot.routeCoords;
        furnitureActiveData.distanceKm = furnitureOsrmConnectSnapshot.distanceKm;
        furnitureOsrmConnectSnapshot = null;
    }
    isFurnitureOsrmBusy = false;
    renderAllFurnitureMapElements();
    showFurnitureToast('🛑 已取消串接，針和原本路線保留');
}

async function executeFurnitureOsrmConnect(options = {}) {
    const shouldSortNearestNeighbor = Boolean(options?.sortNearestNeighbor);
    if (isFurnitureOsrmBusy) return;
    if (!Array.isArray(furnitureActiveData.pins) || furnitureActiveData.pins.length < 1) return;

    if (isFurnitureManualConnecting) {
        stopFurnitureManualConnectMode(false);
    }

    isFurnitureOsrmBusy = true;
    const myGen = ++furnitureOsrmConnectGen;
    furnitureOsrmConnectSnapshot = {
        pins: [...furnitureActiveData.pins],
        routeCoords: [...(furnitureActiveData.routeCoords || [])],
        distanceKm: furnitureActiveData.distanceKm
    };
    const modeCtx = captureFurnitureModeContext();
    const autoBtn = document.getElementById('btnFurnitureAutoOsrmConnect');
    const sortBtn = document.getElementById('btnFurnitureSmartSortConnect');
    const origAutoHtml = autoBtn ? autoBtn.innerHTML : '';
    const origSortHtml = sortBtn ? sortBtn.innerHTML : '';

    if (autoBtn) autoBtn.disabled = shouldSortNearestNeighbor;
    if (sortBtn) sortBtn.disabled = !shouldSortNearestNeighbor;
    if (shouldSortNearestNeighbor) {
        if (sortBtn) sortBtn.innerHTML = '<span>🛑 取消串接</span>';
        showFurnitureToast('⚡ 順排串接中，按「取消串接」可停止');
    } else {
        if (autoBtn) autoBtn.innerHTML = '<span>🛑 取消串接</span>';
        showFurnitureToast('🤖 沿路串接中，按「取消串接」可停止');
    }

    try {
        const origin = await resolveVehicleOriginForFurnitureOsrm();
        if (myGen !== furnitureOsrmConnectGen || !isFurnitureModeContextCurrent(modeCtx)) return;
        const hasGpsOrigin = Boolean(
            origin &&
            typeof origin.lng === 'number' &&
            typeof origin.lat === 'number' &&
            (origin.source === 'gps' || origin.source === 'vehicle_marker')
        );

        let sortResult = { usedOsrmTable: false, usedGpsOrigin: hasGpsOrigin };
        // 僅在使用者主動點擊「⚡ 順排」時才重新排列 furnitureActiveData.pins；未點擊時完全維持原本手動順序
        if (shouldSortNearestNeighbor && furnitureActiveData.pins.length >= 2) {
            sortResult = await sortFurniturePinsWithOsrmTable(furnitureActiveData.pins, origin);
            if (myGen !== furnitureOsrmConnectGen || !isFurnitureModeContextCurrent(modeCtx)) return;
            furnitureActiveData.pins = sortResult.sortedPins;
            renderAllFurnitureMapElements();
        }

        const activePins = furnitureActiveData.pins;
        const waypoints = [];
        const distOriginToFirstM = getDistanceKm(origin.lng, origin.lat, activePins[0].lng, activePins[0].lat) * 1000;
        if (shouldSortNearestNeighbor) {
            // 「⚡ 順排」：有 GPS 時強制從 GPS 起點連到第 1 針（除非與第 1 針完全重疊 < 1m）；無 GPS 時才從第 1 針起算
            if (hasGpsOrigin && distOriginToFirstM >= 1) {
                waypoints.push({ lng: origin.lng, lat: origin.lat, isOrigin: true });
            }
        } else if (distOriginToFirstM >= 12) {
            waypoints.push({ lng: origin.lng, lat: origin.lat, isOrigin: true });
        }
        activePins.forEach(p => {
            waypoints.push({ lng: p.lng, lat: p.lat, isOrigin: false });
        });

        const combinedCoords = await fetchOsrmMultiWaypointRoute(waypoints, origin.heading, myGen);
        if (myGen !== furnitureOsrmConnectGen || !isFurnitureModeContextCurrent(modeCtx)) return;

        furnitureActiveData.routeCoords = combinedCoords;
        furnitureActiveData.distanceKm = computeCoordsDistanceKm(combinedCoords);
        furnitureActiveData.updatedAt = Date.now();
        isLocalFurnitureDirty = true;
        saveLocalFurnitureBackup();
        vibrate([40, 25, 40]);

        renderAllFurnitureMapElements();
        await syncActiveFurnitureToFirebase(false);
        const failedSegs = Array.isArray(window.lastFurnitureOsrmFailedSegments) ? window.lastFurnitureOsrmFailedSegments : [];
        if (failedSegs.length > 0) {
            showFurnitureToast(`⚠️ 有 ${failedSegs.length} 段算路失敗暫以直線連接（第 ${failedSegs.map(i => i + 1).join('、')} 段），請再按一次串接重算`, 6000);
        } else showFurnitureToast(
            shouldSortNearestNeighbor
                ? (sortResult.usedGpsOrigin
                    ? `⚡ 已從車輛 GPS 起點完成 OSRM ${sortResult.usedOsrmTable ? '距離矩陣 + 2-opt' : '備援'} 順排與沿路串接（共 ${furnitureActiveData.distanceKm} km）`
                    : `⚡ 尚未取得 GPS，已從 #1 號針完成 OSRM 順排與沿路串接（共 ${furnitureActiveData.distanceKm} km）`)
                : `✅ 已依目前順序完成 OSRM 雙軌路線串接（共 ${furnitureActiveData.distanceKm} km）`
        );
    } finally {
        if (myGen === furnitureOsrmConnectGen) {
            isFurnitureOsrmBusy = false;
            furnitureOsrmConnectSnapshot = null;
        }
        if (myGen === furnitureOsrmConnectGen && isFurnitureModeContextCurrent(modeCtx)) {
            const hasPins = Array.isArray(furnitureActiveData.pins) && furnitureActiveData.pins.length >= 1;
            if (autoBtn) {
                autoBtn.innerHTML = origAutoHtml;
                autoBtn.disabled = !hasPins;
            }
            if (sortBtn) {
                sortBtn.innerHTML = origSortHtml;
                sortBtn.disabled = !hasPins;
            }
        }
    }
}

document.getElementById('btnFurnitureAutoOsrmConnect')?.addEventListener('click', () => {
    if (isFurnitureOsrmBusy) { cancelFurnitureOsrmConnect(); return; }
    executeFurnitureOsrmConnect({ sortNearestNeighbor: false });
});

document.getElementById('btnFurnitureSmartSortConnect')?.addEventListener('click', () => {
    if (isFurnitureOsrmBusy) { cancelFurnitureOsrmConnect(); return; }
    executeFurnitureOsrmConnect({ sortNearestNeighbor: true });
});

// v5.36：照針手繪存路線——慕斯先插針，使用者自己照針手繪實際跑法，存成路線（不算路、不畫假路）
document.getElementById('btnFurnitureDrawSaveRoute')?.addEventListener('click', () => {
    const pins = Array.isArray(furnitureActiveData?.pins) ? furnitureActiveData.pins.filter(p => p && isFinite(p.lng) && isFinite(p.lat)) : [];
    if (pins.length === 0) {
        showFurnitureToast('⚠️ 目前沒有插針，先插針（或請慕斯插）再照針手繪');
        return;
    }
    const snapshot = pins.map(p => ({ lng: Number(p.lng), lat: Number(p.lat), label: String(p.label || '').trim() }));
    window.manualDrawReturnVariant = furnitureModeVariant;
    setFurnitureModeActive(false);
    if (typeof enterManualDrawMode === 'function') enterManualDrawMode(snapshot);
});

// ==========================================
// ✍️ 串聯方式 2：手動拉線串（依序點選插針 A ➔ B ➔ C，立即透過 OSRM 雙軌道路規則自動依附實際道路最短路徑）
// ==========================================
function startFurnitureManualConnectMode() {
    if (!Array.isArray(furnitureActiveData.pins) || furnitureActiveData.pins.length < 2) return;

    isFurnitureManualConnecting = true;
    isFurnitureManualRouting = false;
    furnitureManualSelectedPinIndices = [];
    furnitureManualQueuedPinIndices = [];
    furnitureManualSegmentCoordCounts = [];
    furnitureManualRollingHeading = getCurrentValidVehicleHeading();
    furnitureManualTargetPinIdx = 0;
    furnitureManualConnectedCoords = [];
    furnitureManualSegmentDraft = [];
    isFurnitureDrawingStroke = false;

    furnitureActiveData.routeCoords = [];
    showFurnitureToast(isCommunityModeVariant() ? '✍️ 手動排：請依序點選插針（A ➔ B ➔ C），將自動依附道路最短路徑繪製' : '✍️ 手動拉線串：請依序點選插針（A ➔ B ➔ C），將自動依附道路最短路徑繪製');
    renderAllFurnitureMapElements();
}

function stopFurnitureManualConnectMode(commitDraft = true) {
    if (commitDraft && furnitureManualConnectedCoords.length >= 2) {
        furnitureActiveData.routeCoords = [...furnitureManualConnectedCoords];
        furnitureActiveData.distanceKm = computeCoordsDistanceKm(furnitureActiveData.routeCoords);
        furnitureActiveData.updatedAt = Date.now();
        isLocalFurnitureDirty = true;
        saveLocalFurnitureBackup();
        syncActiveFurnitureToFirebase(false);
    }
    isFurnitureManualConnecting = false;
    isFurnitureManualRouting = false;
    isFurnitureDrawingStroke = false;
    furnitureManualSegmentDraft = [];
    furnitureManualSelectedPinIndices = [];
    furnitureManualQueuedPinIndices = [];
    furnitureManualSegmentCoordCounts = [];
    furnitureManualRollingHeading = null;
    updateManualConnectBar();
    try { map.dragPan.enable(); } catch (e) {}
    renderAllFurnitureMapElements();
}

async function handleManualConnectSnapToPin(targetIdx) {
    if (!isFurnitureManualConnecting) return;
    if (targetIdx < 0 || targetIdx >= furnitureActiveData.pins.length) return;
    if (isFurnitureManualRouting) {
        // v5.46：算路中可以繼續點下一支，排隊依序串，不用等
        const lastQueued = furnitureManualQueuedPinIndices[furnitureManualQueuedPinIndices.length - 1];
        const lastSelected = furnitureManualSelectedPinIndices[furnitureManualSelectedPinIndices.length - 1];
        if (targetIdx !== lastQueued && targetIdx !== lastSelected) {
            furnitureManualQueuedPinIndices.push(targetIdx);
            vibrate(15);
            renderAllFurnitureMapElements();
        }
        return;
    }

    const targetPin = furnitureActiveData.pins[targetIdx];
    const targetCoord = [targetPin.lng, targetPin.lat];

    // 1. 點選第 1 支起點插針（A）
    if (furnitureManualSelectedPinIndices.length === 0) {
        furnitureManualSelectedPinIndices.push(targetIdx);
        furnitureManualConnectedCoords = [targetCoord];
        furnitureManualSegmentCoordCounts = [1];
        furnitureManualSegmentDraft = [targetCoord];
        furnitureManualTargetPinIdx = 1;
        furnitureActiveData.routeCoords = [...furnitureManualConnectedCoords];
        vibrate(25);
        renderAllFurnitureMapElements();
        showFurnitureToast(`📍 已設定起點 #${targetIdx + 1} 號針！請點選下一支要串接的插針`);
        return;
    }

    // 避免連續重複點擊同一支針
    const prevIdx = furnitureManualSelectedPinIndices[furnitureManualSelectedPinIndices.length - 1];
    if (targetIdx === prevIdx) {
        showFurnitureToast(`ℹ️ 目前已停在 #${targetIdx + 1} 號針，請點選其他插針`);
        return;
    }

    const prevPin = furnitureActiveData.pins[prevIdx];
    const modeCtx = captureFurnitureModeContext();
    isFurnitureManualRouting = true;
    showFurnitureToast(`🛣️ 正在依附道路串接 #${prevIdx + 1} ➔ #${targetIdx + 1}...`);

    try {
        const { coords, usedOsrm, endHeading } = await fetchFurnitureOsrmSegmentGeometry(
            prevPin.lng,
            prevPin.lat,
            targetPin.lng,
            targetPin.lat,
            {
                startHeading: furnitureManualRollingHeading,
                originUnrestricted: (furnitureManualSelectedPinIndices.length === 1),
                snapRadiusM: FURNITURE_OSRM_SNAP_RADIUS_M
            }
        );

        // 若等待 OSRM 回傳期間使用者已結束手動模式或切換模式，安全中止不覆寫
        if (!isFurnitureManualConnecting || !isFurnitureModeContextCurrent(modeCtx)) return;

        if (typeof endHeading === 'number' && !isNaN(endHeading)) {
            furnitureManualRollingHeading = endHeading;
        }

        const densified = densifyRoadCoordinates(coords, 8);
        // 同自動串：每段完整接上吸附座標，只去重接縫重合點（v4.95）
        for (let i = 0; i < densified.length; i++) {
            const pt = densified[i];
            const lastPt = furnitureManualConnectedCoords[furnitureManualConnectedCoords.length - 1];
            if (lastPt && getDistanceKm(lastPt[0], lastPt[1], pt[0], pt[1]) < 0.001) continue;
            furnitureManualConnectedCoords.push(pt);
        }

        furnitureManualSelectedPinIndices.push(targetIdx);
        furnitureManualSegmentCoordCounts.push(furnitureManualConnectedCoords.length);
        furnitureManualTargetPinIdx = furnitureManualSelectedPinIndices.length;
        furnitureManualSegmentDraft = [targetCoord];

        furnitureActiveData.routeCoords = [...furnitureManualConnectedCoords];
        furnitureActiveData.distanceKm = computeCoordsDistanceKm(furnitureActiveData.routeCoords);
        furnitureActiveData.updatedAt = Date.now();
        isLocalFurnitureDirty = true;
        saveLocalFurnitureBackup();
        vibrate(35);

        const uniqueSelectedCount = new Set(furnitureManualSelectedPinIndices).size;
        if (uniqueSelectedCount >= furnitureActiveData.pins.length) {
            const totalKm = furnitureActiveData.distanceKm;
            const totalCount = furnitureManualSelectedPinIndices.length;
            stopFurnitureManualConnectMode(true);
            showFurnitureToast(
                usedOsrm
                    ? `🎉 已完成手動沿路串聯（共 ${totalCount} 針，${totalKm} km）`
                    : `⚠️ 末段道路算路逾時改以直線保底，已完成手動串聯（${totalKm} km）`
            );
        } else {
            renderAllFurnitureMapElements();
            showFurnitureToast(
                usedOsrm
                    ? `✅ 已沿路串接 #${prevIdx + 1} ➔ #${targetIdx + 1}（累計 ${furnitureActiveData.distanceKm} km），請點選下一支針或按「完成手拉」`
                    : `⚠️ #${prevIdx + 1} ➔ #${targetIdx + 1} 道路算路逾時／失敗，已暫以直線連接該段`
            );
        }
    } finally {
        isFurnitureManualRouting = false;
        if (isFurnitureManualConnecting && furnitureManualQueuedPinIndices.length > 0) {
            const nextIdx = furnitureManualQueuedPinIndices.shift();
            handleManualConnectSnapToPin(nextIdx);
        } else {
            updateManualConnectBar();
        }
    }
}

// v5.46 手拉工具列：退一步＋還沒拉的針清單（點名字就串，不用在地圖找）
function updateManualConnectBar() {
    if (!isFurnitureManualConnecting) {
        if (manualConnectBarEl) manualConnectBarEl.style.display = 'none';
        return;
    }
    if (!manualConnectBarEl) {
        manualConnectBarEl = document.createElement('div');
        manualConnectBarEl.style.cssText = 'position:fixed;left:8px;right:8px;bottom:118px;z-index:55;background:rgba(255,255,255,.96);border:2px solid #f97316;border-radius:16px;box-shadow:0 8px 24px rgba(0,0,0,.35);padding:8px;';
        document.body.appendChild(manualConnectBarEl);
    }
    const pins = furnitureActiveData.pins || [];
    const done = new Set([...furnitureManualSelectedPinIndices, ...furnitureManualQueuedPinIndices]);
    const remaining = pins.map((pin, idx) => ({ pin, idx })).filter(x => !done.has(x.idx));
    const chips = remaining.map(({ pin, idx }) => {
        const name = String(pin.label || ('#' + (idx + 1))).replace(/^\d+\.\s*/, '').slice(0, 8);
        return `<button type="button" data-manual-pin="${idx}" style="flex:0 0 auto;background:#7c3aed;color:#fff;font-weight:800;font-size:13px;padding:8px 10px;border-radius:999px;border:none;">#${idx + 1} ${name}</button>`;
    }).join('');
    manualConnectBarEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
            <span style="font-weight:900;font-size:14px;color:#9a3412;">✍️ 已拉 ${furnitureManualSelectedPinIndices.length}/${pins.length} 站</span>
            <button type="button" id="btnManualConnectUndo" style="margin-left:auto;background:#fff;border:2px solid #f97316;color:#9a3412;font-weight:900;font-size:13px;padding:7px 12px;border-radius:999px;" ${furnitureManualSelectedPinIndices.length === 0 ? 'disabled style="opacity:.4"' : ''}>↩️ 退一步</button>
        </div>
        <div style="display:flex;gap:6px;overflow-x:auto;padding-bottom:2px;">${chips || '<span style="font-size:13px;font-weight:800;color:#16a34a;">全部拉完了，按完成手拉</span>'}</div>`;
    manualConnectBarEl.style.display = 'block';
    manualConnectBarEl.querySelectorAll('[data-manual-pin]').forEach(btn => {
        btn.addEventListener('click', () => handleManualConnectSnapToPin(Number(btn.getAttribute('data-manual-pin'))));
    });
    const undoBtn = manualConnectBarEl.querySelector('#btnManualConnectUndo');
    if (undoBtn) undoBtn.addEventListener('click', undoManualConnectStep);
}

function undoManualConnectStep() {
    if (!isFurnitureManualConnecting || isFurnitureManualRouting) return;
    if (furnitureManualQueuedPinIndices.length > 0) {
        furnitureManualQueuedPinIndices.pop();
        renderAllFurnitureMapElements();
        return;
    }
    if (furnitureManualSelectedPinIndices.length === 0) return;
    furnitureManualSelectedPinIndices.pop();
    furnitureManualSegmentCoordCounts.pop();
    const keep = furnitureManualSegmentCoordCounts.length
        ? furnitureManualSegmentCoordCounts[furnitureManualSegmentCoordCounts.length - 1] : 0;
    furnitureManualConnectedCoords = furnitureManualConnectedCoords.slice(0, keep);
    furnitureActiveData.routeCoords = [...furnitureManualConnectedCoords];
    furnitureActiveData.distanceKm = furnitureManualConnectedCoords.length >= 2
        ? computeCoordsDistanceKm(furnitureManualConnectedCoords) : '0.00';
    vibrate(20);
    renderAllFurnitureMapElements();
    showFurnitureToast('↩️ 已退一步，點下一支針繼續');
}

async function rerouteManualConnectChain() {
    if (!isFurnitureManualConnecting || furnitureManualSelectedPinIndices.length === 0) return;
    if (isFurnitureManualRouting) { setTimeout(rerouteManualConnectChain, 600); return; }
    isFurnitureManualRouting = true;
    try {
        const first = furnitureActiveData.pins[furnitureManualSelectedPinIndices[0]];
        let coords = [[first.lng, first.lat]];
        let counts = [1];
        let heading = furnitureManualRollingHeading;
        for (let i = 1; i < furnitureManualSelectedPinIndices.length; i++) {
            const a = furnitureActiveData.pins[furnitureManualSelectedPinIndices[i - 1]];
            const b = furnitureActiveData.pins[furnitureManualSelectedPinIndices[i]];
            const seg = await fetchFurnitureOsrmSegmentGeometry(a.lng, a.lat, b.lng, b.lat, {
                startHeading: heading, originUnrestricted: i === 1, snapRadiusM: FURNITURE_OSRM_SNAP_RADIUS_M
            });
            if (typeof seg.endHeading === 'number') heading = seg.endHeading;
            const densified = densifyRoadCoordinates(seg.coords, 8);
            for (const pt of densified) {
                const lastPt = coords[coords.length - 1];
                if (lastPt && getDistanceKm(lastPt[0], lastPt[1], pt[0], pt[1]) < 0.001) continue;
                coords.push(pt);
            }
            counts.push(coords.length);
        }
        if (!isFurnitureManualConnecting) return;
        furnitureManualConnectedCoords = coords;
        furnitureManualSegmentCoordCounts = counts;
        furnitureManualRollingHeading = heading;
        furnitureActiveData.routeCoords = [...coords];
        furnitureActiveData.distanceKm = coords.length >= 2 ? computeCoordsDistanceKm(coords) : '0.00';
        isLocalFurnitureDirty = true;
        saveLocalFurnitureBackup();
        renderAllFurnitureMapElements();
        showFurnitureToast('📍 針已移動，路線照手拉順序重串好了');
    } finally {
        isFurnitureManualRouting = false;
        if (isFurnitureManualConnecting && furnitureManualQueuedPinIndices.length > 0) {
            handleManualConnectSnapToPin(furnitureManualQueuedPinIndices.shift());
        }
    }
}

function handleFurnitureManualClickPoint(lng, lat) {
    if (!isFurnitureManualConnecting) return;
    if (!Array.isArray(furnitureActiveData.pins) || furnitureActiveData.pins.length === 0) return;

    // v5.46：用螢幕距離找最近的針（70px 內），縮小地圖時也點得到；點不到給提示
    let nearestIdx = -1;
    let nearestPx = 70;
    try {
        const clickPt = map.project([lng, lat]);
        for (let i = 0; i < furnitureActiveData.pins.length; i++) {
            const p = furnitureActiveData.pins[i];
            const pt = map.project([p.lng, p.lat]);
            const d = Math.hypot(pt.x - clickPt.x, pt.y - clickPt.y);
            if (d <= nearestPx) { nearestPx = d; nearestIdx = i; }
        }
    } catch (e) {}
    if (nearestIdx !== -1) {
        handleManualConnectSnapToPin(nearestIdx);
    } else {
        showFurnitureToast('👆 沒點到針，點針附近或用下方清單點名字');
    }
}

(function setupFurnitureManualFreehandGesture() {
    // 手動拉線串已升級為「點選插針自動依附 OSRM 道路最短路徑」，保留地圖正常拖曳縮放，不再攔截手繪直線
})();

document.getElementById('btnFurnitureManualConnect')?.addEventListener('click', () => {
    if (isFurnitureManualConnecting) {
        stopFurnitureManualConnectMode(true);
        showFurnitureToast(isCommunityModeVariant() ? '✅ 已完成手動排串聯並同步雲端' : '✅ 已完成手動拉線串聯並同步雲端');
    } else {
        startFurnitureManualConnectMode();
    }
});

// ==========================================
// 🧭▶️ 二、家具路線串接完成後：「🧭 循跡導航」與「▶️ 路線播放」引擎接通
// ==========================================
function buildSyntheticRouteFromActiveFurniture() {
    if (!furnitureActiveData || !Array.isArray(furnitureActiveData.routeCoords) || furnitureActiveData.routeCoords.length < 2) {
        return null;
    }

    const points = furnitureActiveData.routeCoords.map((coord, idx) => ({
        lng: Number(coord[0]),
        lat: Number(coord[1]),
        time: Date.now() + idx * 1000,
        musicActive: true,
        music: true
    }));

    const events = (furnitureActiveData.pins || []).map((pin, idx) => {
        const cleanAddr = String(pin.label || `家具點位 #${idx + 1}`).replace(/^新北市鶯歌區/, '').trim();
        const notePart = pin.note ? `（${pin.note}）` : '';
        const woodPart = pin.needsWoodTruckSupport ? '，純木頭需垃圾車支援' : '';
        return {
            type: 'alert',
            lng: Number(pin.lng),
            lat: Number(pin.lat),
            // v4.96：社區模式播報只報站號＋社區名；家具模式維持原播報
            note: isCommunityModeVariant()
                ? `第 ${idx + 1} 站，${cleanAddr}`
                : `第 ${idx + 1} 站家具清運點：${cleanAddr}${notePart}${woodPart}`,
            played: false,
            prePlayed: false
        };
    });

    const pinsCount = Array.isArray(furnitureActiveData.pins) ? furnitureActiveData.pins.length : 0;
    const isCommunity = isCommunityModeVariant();
    return {
        id: `furniture_active_${currentFurnitureDateStr}`,
        name: isCommunity
            ? `社區路線（${pinsCount} 站 · ${furnitureActiveData.distanceKm || '0.00'} km）`
            : `家具清運路線（${pinsCount} 站 · ${furnitureActiveData.distanceKm || '0.00'} km）`,
        date: currentFurnitureDateStr,
        distance: furnitureActiveData.distanceKm || computeCoordsDistanceKm(furnitureActiveData.routeCoords),
        timeStr: isCommunity ? `${pinsCount} 站社區點位` : `${pinsCount} 站家具點位`,
        author: furnitureActiveData.author
            || localStorage.getItem('fleet_user_name')
            || localStorage.getItem('yinggeRouteLastAuthor')
            || (isCommunity ? '社區清運隊員' : '家具清運隊員'),
        points,
        events,
        callouts: []
    };
}

function restoreFurnitureModeAfterNavOrReplay() {
    window.isFurnitureNavOrReplayActive = false;
    window.activeFurnitureSyntheticRoute = null;

    // 清除一般路線重播／導航殘留的進度線圖層与 S/E DOM 標記
    clearDomMarkers();
    cachedBgRouteGeoJSON = emptyGeoJSON();
    cachedSilentRouteGeoJSON = emptyGeoJSON();
    cachedMusicRouteGeoJSON = emptyGeoJSON();
    try {
        map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);
        map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
        map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
    } catch (e) {}

    isFurnitureModeActive = true;
    window.isFurnitureModeActive = true;

    document.getElementById('routeDetailUI')?.classList.add('hidden');
    document.getElementById('mainUI')?.classList.add('hidden');
    document.getElementById('playbackUI')?.classList.add('hidden');
    document.getElementById('topBackBtn')?.classList.add('hidden');

    const topNavHeaderBar = document.getElementById('topNavHeaderBar');
    if (topNavHeaderBar) {
        topNavHeaderBar.classList.remove('top-6', 'top-14');
        topNavHeaderBar.classList.add('top-16');
    }
    const appStatusTitle = document.getElementById('appStatusTitle');
    if (appStatusTitle) {
        appStatusTitle.innerText = isCommunityModeVariant() ? '🏢 社區模式' : '🛋️ 家具模式';
    }

    document.getElementById('furnitureModeUI')?.classList.remove('hidden');
    document.getElementById('furnitureLeftConnectControls')?.classList.remove('hidden');
    renderAllFurnitureMapElements();
}

document.getElementById('btnFurnitureStartFollowNav')?.addEventListener('click', () => {
    stopFurnitureStationNav();
    if (isFurnitureManualConnecting) {
        stopFurnitureManualConnectMode(true);
    }
    const syntheticRoute = buildSyntheticRouteFromActiveFurniture();
    if (!syntheticRoute) {
        showFurnitureToast(isCommunityModeVariant() ? '⚠️ 請先透過「循序排」「智慧排」或「手動排」建立路線' : '⚠️ 請先透過「自動沿路串」或「手動拉線串」建立家具路線');
        return;
    }
    closeFurniturePinPopup();
    window.activeFurnitureSyntheticRoute = syntheticRoute;
    window.isFurnitureNavOrReplayActive = true;
    vibrate(35);
    document.getElementById('startFollowBtn')?.click();
});


// ==========================================
// 🧭 逐站導航：真導航逐站算路（重用 approach-nav 引擎），偏離自動重算、到站切下一站
// 與循跡導航並存；家具/社區共用（針來源相同）。到站自動標記完成（v5.07），控制列只留跳過/結束。
// ==========================================
function findNextStationPinIndex(pins, afterIdx, skippedIds) {
    if (!Array.isArray(pins)) return -1;
    for (let i = Math.max(0, afterIdx + 1); i < pins.length; i++) {
        const pin = pins[i];
        if (pin && !pin.collected && !(skippedIds && skippedIds.has(pin.id))) return i;
    }
    return -1;
}

function updateFurnitureStationNavUI() {
    const startBtn = document.getElementById('btnFurnitureStationNav');
    const bar = document.getElementById('furnitureStationNavBar');
    const pinsCount = Array.isArray(furnitureActiveData?.pins) ? furnitureActiveData.pins.length : 0;
    const active = furnitureStationNavState.active;
    const showStart = isFurnitureModeActive && !active && pinsCount > 0;
    if (startBtn) {
        startBtn.classList.toggle('hidden', !showStart);
        startBtn.classList.toggle('flex', showStart);
    }
    const paused = Boolean(furnitureStationNavState.paused);
    const overshoot = Boolean(furnitureStationNavState.overshoot);
    if (bar) {
        const showBar = active && !paused && !overshoot;
        bar.classList.toggle('hidden', !showBar);
        bar.classList.toggle('flex', showBar);
    }
    const pauseCard = document.getElementById('furnitureStationPauseCard');
    if (pauseCard) {
        const showPause = active && paused;
        pauseCard.classList.toggle('hidden', !showPause);
        pauseCard.classList.toggle('flex', showPause);
    }
    const overshootCard = document.getElementById('furnitureStationOvershootCard');
    if (overshootCard) {
        const showOver = active && overshoot && !paused;
        overshootCard.classList.toggle('hidden', !showOver);
        overshootCard.classList.toggle('flex', showOver);
    }
    // v5.05 UI 重疊修復：逐站導航中隱藏家具左右下角舊按鈕列，讓 approach 導航懸浮鈕
    // （右下 Google 導航/一般捷徑 bottom-[5.8rem]、左下時速/ETA 卡）完整露出；
    // 右下只剩逐站控制列（站名＋跳過/結束，bottom-4 起算高約 72px，頂部低於懸浮鈕不重疊）。
    // 結束（active=false）時成對恢復；循跡/播放列由 updateFurniturePanelUI 依路線狀態重算。
    const undoClearBar = document.getElementById('furnitureUndoClearBar');
    if (undoClearBar) {
        undoClearBar.classList.toggle('hidden', active);
        undoClearBar.classList.toggle('flex', !active);
    }
    const routeNavBar = document.getElementById('furnitureRouteNavBar');
    if (routeNavBar && active) routeNavBar.classList.add('hidden');
    const statsCapsule = document.getElementById('furnitureStatsCapsule');
    if (statsCapsule) {
        statsCapsule.classList.toggle('hidden', active);
        statsCapsule.classList.toggle('flex', !active);
    }
    const syncBar = document.getElementById('furnitureSyncBar');
    if (syncBar) syncBar.classList.toggle('hidden', active || isCommunityModeVariant());
    // 社區模式串線三顆在右側直排（bottom:122px），逐站導航中同樣會壓到懸浮鈕，一併隱藏
    const connectControls = document.getElementById('furnitureLeftConnectControls');
    // 此列在家具 UI 容器外，非家具模式本來就隱藏，恢復時不可誤顯示到一般模式
    if (connectControls) connectControls.classList.toggle('hidden', active || !isFurnitureModeActive);
}

function resetFurnitureStationNavState() {
    if (furnitureStationPauseTimer) { clearInterval(furnitureStationPauseTimer); furnitureStationPauseTimer = null; }
    furnitureStationNavState = { active: false, currentPinId: null, skippedIds: new Set(), paused: false, pauseNextAfterIdx: -1, overshoot: false };
    updateFurnitureStationNavUI();
    // v5.05：結束逐站導航後面板重算，恢復循跡/播放列（依路線狀態）與同步列/統計膠囊
    // 所有結束路徑（結束鈕、轉彎卡✕ onStop、全部跑完、切模式/清空 stop）都經此函式
    if (isFurnitureModeActive) updateFurniturePanelUI();
}

function stopFurnitureStationNav() {
    if (!furnitureStationNavState.active) return;
    resetFurnitureStationNavState();
    window.ApproachNav?.stopStationNavigation?.(false);
}

function finishFurnitureStationNavAllDone() {
    resetFurnitureStationNavState();
    window.ApproachNav?.stopStationNavigation?.(false);
    showFurnitureToast('🏁 逐站導航完成，全部站點跑完了');
    if (typeof speakText === 'function') speakText('逐站導航完成，全部站點跑完了');
    vibrate([120, 60, 120]);
}

function resumeFurnitureStationFromPause() {
    if (!furnitureStationNavState.active || !furnitureStationNavState.paused) return;
    if (furnitureStationPauseTimer) { clearInterval(furnitureStationPauseTimer); furnitureStationPauseTimer = null; }
    furnitureStationNavState.paused = false;
    const afterIdx = furnitureStationNavState.pauseNextAfterIdx;
    furnitureStationNavState.pauseNextAfterIdx = -1;
    updateFurnitureStationNavUI();
    goToNextFurnitureStation(afterIdx);
}

function enterFurnitureStationPause(arrivedLabel, afterIdx) {
    // v5.11：到站暫停——停引擎（不播轉彎語音、不重算），顯示暫停卡＋下一站預覽
    const pins = furnitureActiveData?.pins || [];
    const nextIdx = findNextStationPinIndex(pins, afterIdx, furnitureStationNavState.skippedIds);
    if (nextIdx < 0) { finishFurnitureStationNavAllDone(); return; }
    window.ApproachNav?.stopStationNavigation?.(false);
    furnitureStationNavState.paused = true;
    furnitureStationNavState.overshoot = false;
    furnitureStationNavState.pauseNextAfterIdx = afterIdx;
    const nextPin = pins[nextIdx];
    const nextLabel = nextPin.label || `點位 #${nextIdx + 1}`;
    const titleEl = document.getElementById('furnitureStationPauseTitle');
    if (titleEl) titleEl.textContent = `🏁 已到達：${arrivedLabel}`;
    const nextEl = document.getElementById('furnitureStationPauseNext');
    if (nextEl) {
        let distText = '';
        if (Array.isArray(lastKnownLngLat) && typeof getDistanceKm === 'function') {
            const dKm = getDistanceKm(lastKnownLngLat[0], lastKnownLngLat[1], nextPin.lng, nextPin.lat);
            distText = dKm >= 1 ? `（直線約 ${dKm.toFixed(1)} 公里）` : `（直線約 ${Math.round(dKm * 1000)} 公尺）`;
        }
        nextEl.textContent = `下一站 第 ${nextIdx + 1}/${pins.length} 站：${nextLabel}${distText}`;
    }
    updateFurnitureStationNavUI();
    // 移動偵測：先等停穩（速度 <3 或滿 20 秒）才武裝並定錨，避免還在停車就觸發
    let anchor = Array.isArray(lastKnownLngLat) ? [lastKnownLngLat[0], lastKnownLngLat[1]] : null;
    let armed = false;
    let speedConfirm = 0;
    const pauseStartAt = Date.now();
    if (furnitureStationPauseTimer) clearInterval(furnitureStationPauseTimer);
    furnitureStationPauseTimer = setInterval(() => {
        if (!furnitureStationNavState.active || !furnitureStationNavState.paused) {
            clearInterval(furnitureStationPauseTimer); furnitureStationPauseTimer = null; return;
        }
        const speedKmh = (typeof lastRecordedSpeedKmh === 'number' && isFinite(lastRecordedSpeedKmh)) ? lastRecordedSpeedKmh : 0;
        if (!armed) {
            if (speedKmh < 3 || (Date.now() - pauseStartAt) > 20000) {
                armed = true;
                if (Array.isArray(lastKnownLngLat)) anchor = [lastKnownLngLat[0], lastKnownLngLat[1]];
            }
            return;
        }
        let dispM = 0;
        if (anchor && Array.isArray(lastKnownLngLat) && typeof getDistanceKm === 'function') {
            dispM = getDistanceKm(anchor[0], anchor[1], lastKnownLngLat[0], lastKnownLngLat[1]) * 1000;
        }
        speedConfirm = speedKmh > 8 ? speedConfirm + 1 : 0;
        if (stationPauseShouldResume(dispM, speedKmh, speedConfirm)) {
            showFurnitureToast('🧭 開始移動，導航下一站');
            resumeFurnitureStationFromPause();
        }
    }, 2000);
}

function goToNextFurnitureStation(afterIdx) {
    const pins = furnitureActiveData?.pins || [];
    const nextIdx = findNextStationPinIndex(pins, afterIdx, furnitureStationNavState.skippedIds);
    if (nextIdx < 0) {
        finishFurnitureStationNavAllDone();
        return false;
    }
    const pin = pins[nextIdx];
    furnitureStationNavState.currentPinId = pin.id;
    const label = pin.label || `點位 #${nextIdx + 1}`;
    const labelEl = document.getElementById('furnitureStationNavLabel');
    if (labelEl) labelEl.textContent = `🧭 第 ${nextIdx + 1}/${pins.length} 站：${label}`;
    updateFurnitureStationNavUI();
    const started = window.ApproachNav?.startStationNavigation?.(pin.lng, pin.lat, label, {
        onArrive: async (arrivedLabel) => {
            // v5.07：到站自動標記完成（以 id 找針，同步下載換 pins 物件也不怕），
            // 存本機＋走既有同步（尊重手動同步開關；社區模式只存本機），再切下一站
            const arrivedPinId = furnitureStationNavState.currentPinId;
            const pinsNow = furnitureActiveData?.pins || [];
            const curIdx = pinsNow.findIndex(p => p && p.id === arrivedPinId);
            if (curIdx >= 0) {
                pinsNow[curIdx].collected = true;
                pinsNow[curIdx].needsWoodTruckSupport = false;
                pinsNow[curIdx].updatedAt = Date.now();
                saveLocalFurnitureBackup();
                renderAllFurnitureMapElements();
                await syncActiveFurnitureToFirebase(false);
            }
            showFurnitureToast(`🏁 已到達並標記完成：${arrivedLabel}`);
            if (typeof speakText === 'function') speakText(`已到達${arrivedLabel}`);
            // v5.11：到站先暫停（最後一站直接完成提示），移動或按「導下一站」才繼續
            const nextAfterIdx = (furnitureActiveData?.pins || []).findIndex(p => p && p.id === arrivedPinId);
            enterFurnitureStationPause(arrivedLabel, nextAfterIdx);
        },
        onOvershoot: (overLabel) => {
            // v5.11 疑似過站（引擎保守判定、同站只跳一次）：跳過或繼續返回由使用者選
            if (!furnitureStationNavState.active || furnitureStationNavState.paused) return;
            furnitureStationNavState.overshoot = true;
            updateFurnitureStationNavUI();
            showFurnitureToast(`⚠️ 疑似過站：${overLabel}`);
            vibrate([80, 50, 80]);
        },
        onStop: () => {
            // 使用者按轉彎卡 ✕ 結束
            resetFurnitureStationNavState();
            showFurnitureToast('🧭 逐站導航已結束');
        }
    });
    if (!started) {
        resetFurnitureStationNavState();
        return false;
    }
    return true;
}

function startFurnitureStationNav() {
    const pins = furnitureActiveData?.pins || [];
    if (pins.length === 0) {
        showFurnitureToast('⚠️ 先插針才能逐站導航');
        return;
    }
    if (findNextStationPinIndex(pins, -1, new Set()) < 0) {
        showFurnitureToast('✅ 全部站點都已完成');
        return;
    }
    if (isFurnitureManualConnecting) stopFurnitureManualConnectMode(true);
    closeFurniturePinPopup();
    furnitureStationNavState = { active: true, currentPinId: null, skippedIds: new Set(), paused: false, pauseNextAfterIdx: -1, overshoot: false };
    vibrate(35);
    goToNextFurnitureStation(-1);
}

document.getElementById('btnFurnitureStationNav')?.addEventListener('click', startFurnitureStationNav);

document.getElementById('btnFurnitureStationSkip')?.addEventListener('click', () => {
    if (!furnitureStationNavState.active) return;
    const pins = furnitureActiveData?.pins || [];
    const curIdx = pins.findIndex(p => p && p.id === furnitureStationNavState.currentPinId);
    if (curIdx >= 0) furnitureStationNavState.skippedIds.add(pins[curIdx].id);
    furnitureStationNavState.overshoot = false;
    showFurnitureToast('⏭️ 已跳過此站');
    goToNextFurnitureStation(curIdx);
});

document.getElementById('btnFurnitureStationStop')?.addEventListener('click', () => {
    stopFurnitureStationNav();
    showFurnitureToast('🧭 逐站導航已結束');
});

document.getElementById('btnFurnitureStationResume')?.addEventListener('click', resumeFurnitureStationFromPause);

document.getElementById('btnFurnitureStationPauseStop')?.addEventListener('click', () => {
    stopFurnitureStationNav();
    showFurnitureToast('🧭 逐站導航已結束');
});

document.getElementById('btnFurnitureStationOvershootSkip')?.addEventListener('click', () => {
    if (!furnitureStationNavState.active) return;
    furnitureStationNavState.overshoot = false;
    const pins = furnitureActiveData?.pins || [];
    const curIdx = pins.findIndex(p => p && p.id === furnitureStationNavState.currentPinId);
    if (curIdx >= 0) furnitureStationNavState.skippedIds.add(pins[curIdx].id);
    showFurnitureToast('⏭️ 已跳過此站');
    goToNextFurnitureStation(curIdx);
});

document.getElementById('btnFurnitureStationOvershootContinue')?.addEventListener('click', () => {
    furnitureStationNavState.overshoot = false;
    updateFurnitureStationNavUI();
    showFurnitureToast('↩️ 繼續導航返回此站');
});

document.getElementById('btnFurnitureStartReplay')?.addEventListener('click', () => {
    if (isFurnitureManualConnecting) {
        stopFurnitureManualConnectMode(true);
    }
    const syntheticRoute = buildSyntheticRouteFromActiveFurniture();
    if (!syntheticRoute) {
        showFurnitureToast(isCommunityModeVariant() ? '⚠️ 請先透過「循序排」「智慧排」或「手動排」建立路線' : '⚠️ 請先透過「自動沿路串」或「手動拉線串」建立家具路線');
        return;
    }
    closeFurniturePinPopup();
    window.activeFurnitureSyntheticRoute = syntheticRoute;
    window.isFurnitureNavOrReplayActive = true;
    vibrate(35);
    document.getElementById('startReplayBtn')?.click();
});

// ==========================================
// 📂 社區範本＋💾 存一般路線庫（v4.96）
// 範本：針＋路線存本機多條，載入回社區模式可改針重串。
// 路線庫：串好的社區路線存進一般模式 savedRoutes，之後直接載入跑。
// ==========================================
const COMMUNITY_TEMPLATES_STORAGE_KEY = 'yingge_community_templates';

function loadCommunityTemplates() {
    try {
        const parsed = JSON.parse(localStorage.getItem(COMMUNITY_TEMPLATES_STORAGE_KEY) || '[]');
        return Array.isArray(parsed) ? parsed.filter(t => t && t.id && t.name) : [];
    } catch (e) {
        return [];
    }
}

function persistCommunityTemplates(templates) {
    try {
        localStorage.setItem(COMMUNITY_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
        return true;
    } catch (e) {
        return false;
    }
}

function renderCommunityTemplateList() {
    const listEl = document.getElementById('communityTemplateList');
    if (!listEl) return;
    const templates = loadCommunityTemplates();
    listEl.innerHTML = '';
    if (templates.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'text-xs font-bold text-gray-400 text-center py-4';
        empty.textContent = '還沒有範本，先插針串好路線再存第一條。';
        listEl.appendChild(empty);
        return;
    }
    templates.forEach(tpl => {
        const row = document.createElement('div');
        row.className = 'flex items-center gap-2 bg-teal-50 border border-teal-200 rounded-2xl px-3 py-2.5';
        const info = document.createElement('div');
        info.className = 'flex-1 min-w-0';
        const nameEl = document.createElement('div');
        nameEl.className = 'text-sm font-black text-gray-800 truncate';
        nameEl.textContent = tpl.name;
        const metaEl = document.createElement('div');
        metaEl.className = 'text-[11px] font-bold text-gray-500';
        const pinsCount = Array.isArray(tpl.pins) ? tpl.pins.length : 0;
        metaEl.textContent = `${pinsCount} 站 · ${tpl.distanceKm || '0.00'} km`;
        info.appendChild(nameEl);
        info.appendChild(metaEl);
        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'bg-teal-600 hover:bg-teal-700 text-white font-black text-xs px-3 py-2 rounded-xl active:scale-95 transition-all whitespace-nowrap';
        loadBtn.textContent = '載入';
        loadBtn.onclick = () => {
            if ((furnitureActiveData?.pins?.length || 0) > 0
                && !confirm(`載入範本「${tpl.name}」會取代目前社區模式的針與路線，確定嗎？`)) return;
            if (isFurnitureManualConnecting) stopFurnitureManualConnectMode(false);
            furnitureActiveData = normalizeFurniturePayload({
                pins: JSON.parse(JSON.stringify(tpl.pins || [])),
                routeCoords: JSON.parse(JSON.stringify(tpl.routeCoords || [])),
                updatedAt: Date.now(),
                author: furnitureActiveData?.author || ''
            });
            furnitureActiveData.pins.forEach(pin => {
                pin.needsWoodTruckSupport = false;
                pin.collected = false;
            });
            isLocalFurnitureDirty = false;
            saveLocalFurnitureBackup('community', furnitureActiveData, currentFurnitureDateStr);
            closeFurniturePinPopup();
            document.getElementById('communityTemplateModal')?.classList.add('hidden');
            renderAllFurnitureMapElements();
            showFurnitureToast(`📂 已載入範本「${tpl.name}」`);
        };
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'bg-white hover:bg-red-50 text-red-600 border border-red-200 font-black text-xs px-2.5 py-2 rounded-xl active:scale-95 transition-all whitespace-nowrap';
        delBtn.textContent = '刪除';
        delBtn.onclick = () => {
            if (!confirm(`確定刪除範本「${tpl.name}」嗎？`)) return;
            persistCommunityTemplates(loadCommunityTemplates().filter(t => t.id !== tpl.id));
            renderCommunityTemplateList();
        };
        row.appendChild(info);
        row.appendChild(loadBtn);
        row.appendChild(delBtn);
        listEl.appendChild(row);
    });
}

document.getElementById('btnCommunityTemplates')?.addEventListener('click', () => {
    renderCommunityTemplateList();
    document.getElementById('communityTemplateModal')?.classList.remove('hidden');
});

document.getElementById('btnCloseCommunityTemplates')?.addEventListener('click', () => {
    document.getElementById('communityTemplateModal')?.classList.add('hidden');
});

document.getElementById('btnSaveCommunityTemplate')?.addEventListener('click', () => {
    if (!isCommunityModeVariant()) return;
    const pinsCount = furnitureActiveData?.pins?.length || 0;
    if (pinsCount === 0) {
        showFurnitureToast('⚠️ 先插針再存範本');
        return;
    }
    const defaultName = `社區範本（${pinsCount} 站 · ${furnitureActiveData.distanceKm || '0.00'} km）`;
    const rawName = prompt('範本名稱（例如：垃圾、資收、廚餘）', defaultName);
    if (rawName === null) return;
    const name = String(rawName).trim() || defaultName;
    const templates = loadCommunityTemplates();
    const existingIdx = templates.findIndex(t => t.name === name);
    const tpl = {
        id: existingIdx >= 0 ? templates[existingIdx].id : `ctpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        pins: JSON.parse(JSON.stringify(furnitureActiveData.pins || [])),
        routeCoords: JSON.parse(JSON.stringify(furnitureActiveData.routeCoords || [])),
        distanceKm: furnitureActiveData.distanceKm || '0.00',
        updatedAt: Date.now()
    };
    if (existingIdx >= 0) {
        if (!confirm(`已有同名範本「${name}」，覆寫嗎？`)) return;
        templates[existingIdx] = tpl;
    } else {
        templates.unshift(tpl);
    }
    if (!persistCommunityTemplates(templates)) {
        showFurnitureToast('⚠️ 本機儲存空間不足，範本沒存成功');
        return;
    }
    renderCommunityTemplateList();
    showFurnitureToast(`💾 已存範本「${name}」`);
});

document.getElementById('btnSaveCommunityRouteToLibrary')?.addEventListener('click', () => {
    if (!isCommunityModeVariant()) return;
    const syntheticRoute = buildSyntheticRouteFromActiveFurniture();
    if (!syntheticRoute) {
        showFurnitureToast('⚠️ 請先串好社區路線再存路線庫');
        return;
    }
    const rawName = prompt('存到一般模式路線庫的名稱', syntheticRoute.name);
    if (rawName === null) return;
    const identity = generateUniqueRouteIdentity(savedRoutes);
    // 播放時間依距離分配（假設均速 30 km/h），不用每點固定 1 秒
    const totalDistKm = parseFloat(syntheticRoute.distance) || 0;
    const totalDurationMs = Math.max(60000, (totalDistKm / 30) * 3600000);
    const startTime = Date.now();
    let cumulativeKm = 0;
    const timedPoints = syntheticRoute.points.map((pt, idx) => {
        if (idx > 0) {
            const prev = syntheticRoute.points[idx - 1];
            cumulativeKm += getDistanceKm(prev.lng, prev.lat, pt.lng, pt.lat);
        }
        const ratio = totalDistKm > 0 ? Math.min(1, cumulativeKm / totalDistKm) : 0;
        return { ...pt, time: startTime + Math.round(totalDurationMs * ratio) };
    });
    const durationMin = Math.max(1, Math.round(totalDurationMs / 60000));
    const routeToSave = {
        ...syntheticRoute,
        id: identity.id,
        originId: identity.originId,
        routeId: identity.routeId,
        name: resolveUniqueNewRouteName(String(rawName).trim() || syntheticRoute.name, savedRoutes, '社區路線'),
        date: new Date().toLocaleDateString('zh-TW'),
        distance: syntheticRoute.distance,
        timeStr: `約 ${durationMin} 分鐘 · ${(furnitureActiveData.pins || []).length} 站社區點位`,
        points: timedPoints,
        events: syntheticRoute.events,
        alerts: [],
        warnings: [],
        callouts: [],
        brushStrokes: [],
        customPins: [],
        textLabels: [],
        routeVersion: 1,
        baseVersion: 1,
        hasLocalEdit: false,
        createdAt: Date.now(),
        updatedAt: Date.now()
    };
    savedRoutes.unshift(routeToSave);
    // unshift 後原選中路線索引後移一格，修正避免回一般模式開錯路線
    if (typeof selectedRouteIdx === 'number' && selectedRouteIdx >= 0) selectedRouteIdx += 1;
    persistSavedRoutesToStorage();
    showFurnitureToast(`💾 已存到路線庫「${routeToSave.name}」，回一般模式直接載入就好`);
});

// 撤銷上一支針與清空全部家具定位針按鈕
document.getElementById('btnFurnitureUndoPin')?.addEventListener('click', () => {
    if (!Array.isArray(furnitureActiveData.pins) || furnitureActiveData.pins.length === 0) return;
    if (isFurnitureManualConnecting) stopFurnitureManualConnectMode(false);
    furnitureActiveData.pins.pop();
    if (furnitureActiveData.pins.length < 2) {
        furnitureActiveData.routeCoords = [];
        furnitureActiveData.distanceKm = '0.00';
    }
    furnitureActiveData.updatedAt = Date.now();
    isLocalFurnitureDirty = true;
    saveLocalFurnitureBackup();
    vibrate(25);
    renderAllFurnitureMapElements();
    syncActiveFurnitureToFirebase(false);
    showFurnitureToast('↩️ 已撤銷上一支定位針');
});

// v5.45：清除路線——只清串好的紫線，定位針保留
document.getElementById('btnFurnitureClearRoute')?.addEventListener('click', () => {
    if (!furnitureActiveData || !Array.isArray(furnitureActiveData.routeCoords) || furnitureActiveData.routeCoords.length < 2) return;
    stopFurnitureStationNav();
    if (isFurnitureManualConnecting) stopFurnitureManualConnectMode(false);
    furnitureActiveData.routeCoords = [];
    furnitureActiveData.distanceKm = '0.00';
    furnitureActiveData.updatedAt = Date.now();
    isLocalFurnitureDirty = true;
    saveLocalFurnitureBackup();
    vibrate(25);
    renderAllFurnitureMapElements();
    syncActiveFurnitureToFirebase(false);
    showFurnitureToast('🧹 已清除路線，定位針保留');
});

document.getElementById('btnFurnitureClearPins')?.addEventListener('click', async () => {
    if (!furnitureActiveData) return;
    if (!confirm(isCommunityModeVariant() ? '確定要清空你的社區定位針與路線嗎？' : '確定要清空今日的家具定位針與路線嗎？')) return;
    stopFurnitureStationNav();
    if (isFurnitureManualConnecting) stopFurnitureManualConnectMode(false);
    furnitureActiveData.pins = [];
    furnitureActiveData.routeCoords = [];
    furnitureActiveData.distanceKm = '0.00';
    furnitureActiveData.updatedAt = Date.now();
    isLocalFurnitureDirty = false;
    saveLocalFurnitureBackup();
    renderAllFurnitureMapElements();
    await syncActiveFurnitureToFirebase(false);
    showFurnitureToast(isCommunityModeVariant() ? '🗑️ 已清空社區定位針與路線' : '🗑️ 已清空家具定位針與路線');
});

// ==========================================
// ☁️ 家具模式（開發者）：Firebase 當日單一共用作業空間雙向同步 furniture_collab/{YYYY-MM-DD}/active
// 🏢 社區模式（公開）：插針個人專屬，只存本機 localStorage，不上傳也不下載共用空間
// ==========================================
function getFurnitureActiveFirebaseUrl(dateStr = currentFurnitureDateStr) {
    return `${FIREBASE_BASE_URL}/furniture_collab/${dateStr}/active.json`;
}

async function syncActiveFurnitureToFirebase(showToast = false, options = {}) {
    if (!furnitureActiveData) return false;
    const modeCtx = captureFurnitureModeContext();
    if (modeCtx.variant === 'community') {
        furnitureActiveData.updatedAt = Date.now();
        furnitureActiveData.distanceKm = computeCoordsDistanceKm(furnitureActiveData.routeCoords);
        isLocalFurnitureDirty = false;
        saveLocalFurnitureBackup('community', furnitureActiveData, modeCtx.dateStr);
        updateWoodSupportTopLeftAlertUI();
        if (showToast) showFurnitureToast('📍 已保存在本機（個人專屬）');
        return true;
    }
    if (!isFurnitureAutoSyncEnabled && !options.force) {
        // 手動同步模式：只存本機並標記未同步，不上傳；updatedAt 保留雲端基準版號供衝突比對
        furnitureActiveData.distanceKm = computeCoordsDistanceKm(furnitureActiveData.routeCoords);
        isLocalFurnitureDirty = true;
        saveLocalFurnitureBackup('furniture', furnitureActiveData, modeCtx.dateStr);
        updateFurnitureSyncUI();
        updateWoodSupportTopLeftAlertUI();
        if (showToast) showFurnitureToast('📍 已存本機，按「立即同步」才上傳共享');
        return true;
    }
    if (!isFurnitureSharedDataLoaded && !options.force) {
        isLocalFurnitureDirty = true;
        fetchAndSyncTodayFurnitureCollab();
        if (showToast) showFurnitureToast('⏳ 家具共享資料載入中，載入完成後自動同步');
        return false;
    }
    const authorName = localStorage.getItem('fleet_user_name') || localStorage.getItem('yinggeRouteLastAuthor') || '家具清運隊員';
    const payload = {
        author: authorName,
        updatedAt: Date.now(),
        distanceKm: computeCoordsDistanceKm(furnitureActiveData.routeCoords),
        pins: furnitureActiveData.pins || [],
        routeCoords: furnitureActiveData.routeCoords || []
    };
    try {
        const res = await fetchWithTimeout(`${getFurnitureActiveFirebaseUrl(modeCtx.dateStr)}?print=silent`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }, 5000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // 上傳的是開始當下的家具快照；若期間已切模式，不再碰目前模式的資料／本機 key
        if (!isFurnitureModeContextCurrent(modeCtx)) return true;
        furnitureActiveData.updatedAt = payload.updatedAt;
        furnitureActiveData.author = authorName;
        isLocalFurnitureDirty = false;
        isFurnitureSharedDataLoaded = true;
        saveLocalFurnitureBackup('furniture', furnitureActiveData, modeCtx.dateStr);
        markFurnitureSyncedNow();
        updateWoodSupportTopLeftAlertUI();
        if (showToast) showFurnitureToast('☁️ 已同步家具定位針與路線至全車隊');
        return true;
    } catch (e) {
        if (isFurnitureModeContextCurrent(modeCtx)) {
            isLocalFurnitureDirty = true;
            saveLocalFurnitureBackup('furniture', furnitureActiveData, modeCtx.dateStr);
            updateFurnitureSyncUI();
        }
        if (showToast && isFurnitureModeContextCurrent(modeCtx)) showFurnitureToast('⚠️ 網路訊號不佳，已先自動保存在本機');
        return false;
    }
}

let isFetchingFurnitureCloud = false;
let furnitureCollabBlockedUntil = 0;
async function fetchAndSyncTodayFurnitureCollab(options = {}) {
    const todayStr = getTodayDateString();
    if (todayStr !== currentFurnitureDateStr) {
        if (isFurnitureModeActive && isCommunityModeVariant()) {
            // 社區針跨日保留：只換日期標記，針與路線原地保留
            saveLocalFurnitureBackup('community', furnitureActiveData, currentFurnitureDateStr);
            currentFurnitureDateStr = todayStr;
        } else {
            currentFurnitureDateStr = todayStr;
            furnitureActiveData = { pins: [], routeCoords: [], distanceKm: '0.00', updatedAt: 0, author: '' };
            isLocalFurnitureDirty = false;
            isFurnitureSharedDataLoaded = false;
            furnitureModeGeneration++;
        }
    }
    const modeCtx = captureFurnitureModeContext();
    // 社區模式：只讀本機個人備份，絕不下載共用針
    if (isFurnitureModeActive && isCommunityModeVariant()) {
        if ((furnitureActiveData?.pins?.length || 0) === 0) {
            const backup = loadLocalFurnitureBackup('community', modeCtx.dateStr);
            if (backup && backup.pins.length > 0) {
                furnitureActiveData = backup;
                renderAllFurnitureMapElements();
                return;
            }
        }
        updateWoodSupportTopLeftAlertUI();
        return;
    }
    // 🔄 手動同步模式：不自動下載共享資料（進模式／定時／其他呼叫都擋），只載本機備份顯示
    if (!isFurnitureAutoSyncEnabled && !options.force) {
        if ((furnitureActiveData?.pins?.length || 0) === 0) {
            const backup = loadLocalFurnitureBackup('furniture', modeCtx.dateStr);
            if (backup && backup.pins.length > 0) {
                furnitureActiveData = backup;
                if (isFurnitureModeActive) renderAllFurnitureMapElements();
            }
        }
        updateFurnitureSyncUI();
        updateWoodSupportTopLeftAlertUI();
        return;
    }
    if (isFetchingFurnitureCloud) {
        // 已有 GET 在飛（例如社區 exit 的重抓）：排隊，舊回應丟棄後立即重跑，不等定時 fetch
        furnitureFetchQueued = true;
        return;
    }
    if (!navigator.onLine) return;
    if (document.visibilityState === 'hidden') return;
    if (Date.now() < furnitureCollabBlockedUntil) return;
    isFetchingFurnitureCloud = true;
    let fetchDiscarded = false;
    try {
        if (isFurnitureModeActive && isLocalFurnitureDirty && isFurnitureSharedDataLoaded) return;
        const res = await fetchWithTimeout(getFurnitureActiveFirebaseUrl(modeCtx.dateStr), { cache: 'no-store' }, 5000);
        // GET 期間若已切換模式，共享回應直接丟棄，絕不寫進社區資料／key；finally 會視需要重跑
        if (!isFurnitureModeContextCurrent(modeCtx)) { fetchDiscarded = true; return; }
        if (res.status === 401 || res.status === 403 || res.status === 423 || res.status === 429) {
            furnitureCollabBlockedUntil = Date.now() + 10 * 60 * 1000;
            return;
        }
        if (!res.ok) return;
        const rawActive = await res.json();
        if (!isFurnitureModeContextCurrent(modeCtx)) { fetchDiscarded = true; return; }
        let hasAnyChange = false;
        let mergedLocalEdits = false;
        if (rawActive && typeof rawActive === 'object') {
            const normalized = normalizeFurniturePayload(rawActive);
            if (!isFurnitureSharedDataLoaded && isLocalFurnitureDirty && (furnitureActiveData?.pins?.length || 0) > 0) {
                // 載入完成前就插的針：保留本機新針併入雲端版，路線以不完整資料算的先丟棄，避免覆寫全隊
                const cloudIds = new Set(normalized.pins.map(pin => pin.id));
                const localOnlyPins = furnitureActiveData.pins.filter(pin => pin && !cloudIds.has(pin.id));
                furnitureActiveData = {
                    ...normalized,
                    pins: [...normalized.pins, ...localOnlyPins],
                    routeCoords: [],
                    distanceKm: '0.00'
                };
                mergedLocalEdits = localOnlyPins.length > 0;
                hasAnyChange = true;
            } else {
                const curUpdated = furnitureActiveData?.updatedAt || 0;
                if (normalized.updatedAt !== curUpdated || JSON.stringify(normalized.pins) !== JSON.stringify(furnitureActiveData?.pins)) {
                    furnitureActiveData = normalized;
                    hasAnyChange = true;
                }
            }
            saveLocalFurnitureBackup('furniture', furnitureActiveData, modeCtx.dateStr);
        } else if (!isFurnitureSharedDataLoaded && isLocalFurnitureDirty && (furnitureActiveData?.pins?.length || 0) > 0) {
            // 雲端確認為空、但載入期間已插針：保留本機針，載入完成後上傳
            mergedLocalEdits = true;
            hasAnyChange = true;
        } else {
            const localBackup = loadLocalFurnitureBackup('furniture', modeCtx.dateStr);
            if (localBackup && (furnitureActiveData?.pins?.length || 0) === 0 && localBackup.pins.length > 0) {
                furnitureActiveData = localBackup;
                hasAnyChange = true;
            } else if (!localBackup && ((furnitureActiveData?.pins?.length || 0) > 0 || (furnitureActiveData?.routeCoords?.length || 0) > 0)) {
                furnitureActiveData = { pins: [], routeCoords: [], distanceKm: '0.00', updatedAt: 0, author: '' };
                hasAnyChange = true;
            }
        }
        isFurnitureSharedDataLoaded = true;
        if (!mergedLocalEdits) markFurnitureSyncedNow();
        if (hasAnyChange) renderAllFurnitureMapElements();
        else updateWoodSupportTopLeftAlertUI();
        if (mergedLocalEdits) syncActiveFurnitureToFirebase(false);
    } catch (e) {
        if (!isFurnitureModeContextCurrent(modeCtx)) { fetchDiscarded = true; return; }
        if ((furnitureActiveData?.pins?.length || 0) === 0) {
            const backup = loadLocalFurnitureBackup('furniture', modeCtx.dateStr);
            if (backup) furnitureActiveData = backup;
        }
        updateWoodSupportTopLeftAlertUI();
    } finally {
        isFetchingFurnitureCloud = false;
        const shouldRerunFetch = isFurnitureAutoSyncEnabled && (furnitureFetchQueued
            || (fetchDiscarded && furnitureModeVariant === 'furniture'));
        furnitureFetchQueued = false;
        if (shouldRerunFetch && !(isFurnitureModeActive && isCommunityModeVariant())) {
            setTimeout(() => fetchAndSyncTodayFurnitureCollab(), 0);
        }
    }
}

// 🔄 立即同步：先下載雲端比對，再依衝突／本機修改／雲端更新決定上傳或套用
async function manualFurnitureSyncNow() {
    if (isCommunityModeVariant() || isFurnitureManualSyncInProgress) return;
    const modeCtx = captureFurnitureModeContext();
    isFurnitureManualSyncInProgress = true;
    updateFurnitureSyncUI();
    try {
        const res = await fetchWithTimeout(getFurnitureActiveFirebaseUrl(modeCtx.dateStr), { cache: 'no-store' }, 5000);
        if (!isFurnitureModeContextCurrent(modeCtx)) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawActive = await res.json();
        if (!isFurnitureModeContextCurrent(modeCtx)) return;
        const cloud = (rawActive && typeof rawActive === 'object') ? normalizeFurniturePayload(rawActive) : null;
        const cloudUpdatedAt = cloud ? cloud.updatedAt : 0;
        const localUpdatedAt = furnitureActiveData?.updatedAt || 0;
        const applyCloud = () => {
            furnitureActiveData = cloud;
            isLocalFurnitureDirty = false;
            isFurnitureSharedDataLoaded = true;
            saveLocalFurnitureBackup('furniture', furnitureActiveData, modeCtx.dateStr);
            markFurnitureSyncedNow();
            renderAllFurnitureMapElements();
        };
        if (cloud && cloudUpdatedAt > localUpdatedAt && isLocalFurnitureDirty) {
            const useCloud = confirm('雲端有更新的共享資料，你本機也有未上傳修改。\n\n確定＝用雲端覆蓋本機\n取消＝用本機上傳覆蓋雲端');
            if (!isFurnitureModeContextCurrent(modeCtx)) return;
            if (useCloud) {
                applyCloud();
                showFurnitureToast('☁️ 已用雲端最新資料覆蓋本機');
            } else {
                await syncActiveFurnitureToFirebase(true, { force: true });
            }
        } else if (isLocalFurnitureDirty) {
            await syncActiveFurnitureToFirebase(true, { force: true });
        } else if (cloud && (cloudUpdatedAt !== localUpdatedAt
            || JSON.stringify(cloud.pins) !== JSON.stringify(furnitureActiveData?.pins || []))) {
            applyCloud();
            showFurnitureToast('☁️ 已下載雲端最新共享資料');
        } else {
            isFurnitureSharedDataLoaded = true;
            markFurnitureSyncedNow();
            showFurnitureToast('✅ 已是最新，不用更新');
        }
    } catch (e) {
        if (isFurnitureModeContextCurrent(modeCtx)) showFurnitureToast('⚠️ 同步失敗，網路訊號不佳，請稍後再按一次');
    } finally {
        isFurnitureManualSyncInProgress = false;
        updateFurnitureSyncUI();
    }
}

// 🔄 同步開關／立即同步按鈕綁定（家具模式專屬，社區模式隱藏）
(function initFurnitureSyncControls() {
    const bind = () => {
        const toggle = document.getElementById('furnitureAutoSyncToggle');
        const btn = document.getElementById('btnFurnitureManualSync');
        if (toggle && !toggle.dataset.syncBound) {
            toggle.dataset.syncBound = '1';
            toggle.addEventListener('change', () => {
                isFurnitureAutoSyncEnabled = toggle.checked;
                try { localStorage.setItem(FURNITURE_AUTO_SYNC_STORAGE_KEY, isFurnitureAutoSyncEnabled ? 'true' : 'false'); } catch (e) {}
                updateFurnitureSyncUI();
                if (isFurnitureAutoSyncEnabled) {
                    showFurnitureToast('☁️ 自動同步已開啟');
                    // 有未上傳修改先走衝突比對，避免自動下載蓋掉本機修改
                    if (isLocalFurnitureDirty) manualFurnitureSyncNow();
                    else fetchAndSyncTodayFurnitureCollab();
                } else {
                    showFurnitureToast('📍 自動同步已關閉，按「立即同步」才更新共享');
                }
            });
        }
        if (btn && !btn.dataset.syncBound) {
            btn.dataset.syncBound = '1';
            btn.addEventListener('click', () => manualFurnitureSyncNow());
        }
        updateFurnitureSyncUI();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
    else bind();
})();

// ==========================================
// ✨ 11.5 家具模式「✨ AI 批次派工自動插針」（結合全隊已標註橘色水滴社區大樓＋門牌定位＋純木頭火紅標記）
// ==========================================
async function fetchAllSharedCommunityBuildings() {
    const buildingMap = new Map();

    // 1. 先收錄目前已載入在記憶體 pinsLayerGroup 中的橘色水滴社區大樓
    if (typeof pinsLayerGroup === 'object' && pinsLayerGroup) {
        Object.values(pinsLayerGroup).forEach(entry => {
            const d = entry?.data;
            if (d && d.pinType === 'building' && d.title && !isNaN(Number(d.lat)) && !isNaN(Number(d.lng))) {
                const titleClean = String(d.title).trim();
                buildingMap.set(titleClean, {
                    title: titleClean,
                    lat: Number(Number(d.lat).toFixed(6)),
                    lng: Number(Number(d.lng).toFixed(6))
                });
            }
        });
    }

    // 2. 僅當本機記憶體 pinsLayerGroup 尚未載入任何社區大樓時，才向 Firebase 補抓 /map_pins.json（避免重複下載整包地標）
    if (buildingMap.size === 0) {
        try {
            const res = await fetchWithTimeout(MAP_PINS_ALL_URL, { cache: 'no-store' }, 4500);
            if (res.ok) {
                const data = await res.json();
                if (data && typeof data === 'object') {
                    Object.values(data).forEach(pin => {
                        if (pin && pin.pinType === 'building' && pin.title && !isNaN(Number(pin.lat)) && !isNaN(Number(pin.lng))) {
                            const titleClean = String(pin.title).trim();
                            buildingMap.set(titleClean, {
                                title: titleClean,
                                lat: Number(Number(pin.lat).toFixed(6)),
                                lng: Number(Number(pin.lng).toFixed(6))
                            });
                        }
                    });
                }
            }
        } catch (e) {}
    }

    return Array.from(buildingMap.values());
}

// Gemini 金鑰只放在 GAS 代理後台；App 只送派工文字與社區名稱，不接觸金鑰
async function callGeminiProxy(payload, timeoutMs) {
    const resp = await fetchWithTimeout(GEMINI_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
    }, timeoutMs || 35000);
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || data.ok !== true) {
        throw new Error((data && data.error) || `HTTP ${resp.status}：AI 後台回應錯誤`);
    }
    return data;
}

async function testGeminiProxyConnection(rawModelName) {
    const selectedModel = getCurrentSelectedAiModel(rawModelName);
    const startMs = performance.now();
    const data = await callGeminiProxy({ action: 'test', model: selectedModel }, 120000);
    return {
        ok: true,
        elapsedSec: ((performance.now() - startMs) / 1000).toFixed(1),
        testedModel: selectedModel,
        actualEndpointModel: data.usedModel || selectedModel
    };
}

// 相容舊呼叫名稱：不再接受或使用任何前端金鑰，一律測試後台代理
async function testSingleGeminiApiKey(_rawApiKey, rawModelName) {
    return testGeminiProxyConnection(rawModelName);
}

async function requestAiDispatchParseWithRotation(dispatchText, communities, onStatusUpdate) {
    const selectedModel = getCurrentSelectedAiModel();
    const startMs = performance.now();
    if (typeof onStatusUpdate === 'function') {
        onStatusUpdate(`🤖 正在請 AI 後台整理派工單（模型：${selectedModel}），約需 1 分鐘，請稍候不要關閉...`);
    }
    const data = await callGeminiProxy({
        action: 'dispatch',
        model: selectedModel,
        dispatchText,
        communities
    }, 150000);
    return {
        items: Array.isArray(data.items) ? data.items : [],
        usedKeyNote: '後台代理',
        elapsedSec: ((performance.now() - startMs) / 1000).toFixed(1)
    };
}

// ==========================================
// 🎯 二、三層優先定位機制（1. 社區大樓資料庫 -> 2. ArcGIS 台灣門牌接口 -> 3. OSM Nominatim 鶯歌範圍備援）
// ==========================================

// 規範化為以「新北市鶯歌區」開頭的標準門牌查詢字串（去除樓層與電話雜訊）
function normalizeYinggeFullAddress(rawAddr) {
    let addr = String(rawAddr || '').trim();
    if (!addr) return '';
    // 移除電話號碼、括號備註與幾樓之幾尾綴，保留到「X號(之X)」
    addr = addr
        .replace(/09\d{2}[-\s]?\d{3}[-\s]?\d{3}/g, '')
        .replace(/02[-\s]?\d{4}[-\s]?\d{4}/g, '')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/(\d+號(?:之\d+)?)\s*\d+\s*[樓Ff].*$/g, '$1')
        .trim();
    if (!addr) return '';
    if (!/新北市|鶯歌區/.test(addr)) {
        addr = `新北市鶯歌區${addr}`;
    } else if (!addr.includes('新北市') && addr.includes('鶯歌區')) {
        addr = `新北市${addr}`;
    } else if (addr.includes('新北市') && !addr.includes('鶯歌區')) {
        addr = addr.replace('新北市', '新北市鶯歌區');
    }
    return addr;
}

// 【第一順位】最優先比對現有社區大樓資料庫（完全保留既有社區大樓資料結構與橘色標記邏輯）
function findMatchingCommunityBuilding(item, communities) {
    if (!Array.isArray(communities) || communities.length === 0) return null;
    const candidates = [
        String(item?.matchedCommunity || '').trim(),
        String(item?.name || '').trim(),
        String(item?.fullAddress || '').trim(),
        String(item?.rawName || '').trim(),
        String(item?.normalizedAddress || '').trim()
    ].filter(Boolean);

    for (const cText of candidates) {
        const cleanTarget = cText.replace(/社區|大樓|大廈|公寓|新北市|鶯歌區/g, '').trim();
        for (const b of communities) {
            const bTitle = String(b.title || '').trim();
            const bClean = bTitle.replace(/社區|大樓|大廈|公寓/g, '').trim();
            if (bTitle === cText || (bClean.length >= 2 && (cText.includes(bClean) || cleanTarget === bClean))) {
                return b;
            }
        }
    }
    return null;
}

// 【第二順位】純門牌交由 ArcGIS 台灣門牌接口查詢（score >= 70 即採用精準門牌座標）
async function geocodeAddressWithArcGIS(rawAddress) {
    const fullAddress = normalizeYinggeFullAddress(rawAddress);
    if (!fullAddress) return null;

    const queryVariants = [fullAddress];
    // 若含「之X號」或樓層殘留，加入基礎門牌號作為二次嘗試
    const baseHouseAddr = fullAddress.replace(/(號)之\d+.*$/, '$1');
    if (baseHouseAddr !== fullAddress) {
        queryVariants.push(baseHouseAddr);
    }

    for (const candidateAddr of queryVariants) {
        const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(candidateAddr)}&countryCode=TWN&searchExtent=121.30,24.92,121.39,25.01&location=121.348,24.955&outSr=4326&maxLocations=1&forStorage=false&f=json`;
        try {
            const res = await fetchWithTimeout(url, {}, 7000);
            if (!res.ok) continue;
            const data = await res.json();
            const topCandidate = data?.candidates?.[0];
            if (!topCandidate || !topCandidate.location) continue;

            const score = Number(topCandidate.score || 0);
            const lat = Number(topCandidate.location.y);
            const lng = Number(topCandidate.location.x);
            const isInYinggeBounds = (
                !isNaN(lat) &&
                !isNaN(lng) &&
                lat >= 24.90 &&
                lat <= 25.02 &&
                lng >= 121.29 &&
                lng <= 121.41
            );

            if (score >= 70 && isInYinggeBounds) {
                return {
                    lat: Number(lat.toFixed(6)),
                    lng: Number(lng.toFixed(6)),
                    score,
                    matchedAddr: topCandidate.address || candidateAddr
                };
            }
        } catch (e) {}
    }
    return null;
}

// 【第三順位】鶯歌區範圍備援：OpenStreetMap Nominatim（bounded=1&viewbox=121.30,25.01,121.39,24.92 限制在鶯歌區範圍內）
async function geocodeAddressWithNominatimBounded(rawAddress) {
    const fullAddress = normalizeYinggeFullAddress(rawAddress);
    if (!fullAddress) return null;

    // 先查完整門牌，若無結果再退回查該路名／巷弄以確保路段座標命中
    const queries = [fullAddress];
    const roadOnly = fullAddress.replace(/\d+號.*$/, '').trim();
    if (roadOnly && roadOnly !== fullAddress && roadOnly.length > 6) {
        queries.push(roadOnly);
    }

    for (const q of queries) {
        const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=tw&limit=1&bounded=1&viewbox=121.30,25.01,121.39,24.92&q=${encodeURIComponent(q)}`;
        try {
            const res = await fetchWithTimeout(url, {
                headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
            }, 6500);
            if (!res.ok) continue;
            const list = await res.json();
            const first = Array.isArray(list) ? list[0] : null;
            if (!first) continue;

            const lat = Number(first.lat);
            const lng = Number(first.lon);
            const isInYinggeBounds = (
                !isNaN(lat) &&
                !isNaN(lng) &&
                lat >= 24.90 &&
                lat <= 25.02 &&
                lng >= 121.29 &&
                lng <= 121.41
            );
            if (isInYinggeBounds) {
                return {
                    lat: Number(lat.toFixed(6)),
                    lng: Number(lng.toFixed(6)),
                    matchedAddr: first.display_name || q
                };
            }
        } catch (e) {}
    }
    return null;
}

let cachedAiDispatchCommunities = [];

async function openAiDispatchModal() {
    const modal = document.getElementById('aiDispatchModal');
    const modelBadge = document.getElementById('aiDispatchActiveModelBadge');
    const communityBadge = document.getElementById('aiDispatchCommunityCountBadge');
    const resultBox = document.getElementById('aiDispatchResultBox');
    const textInput = document.getElementById('aiDispatchTextInput');

    if (!modal) return;
    if (modelBadge) {
        modelBadge.textContent = getCurrentSelectedAiModel();
    }
    if (resultBox) {
        resultBox.classList.add('hidden');
        resultBox.innerHTML = '';
    }

    window.history.pushState({ pwa: true }, '');
    modal.classList.remove('hidden');
    setTimeout(() => {
        textInput?.focus();
    }, 80);

    if (communityBadge) {
        communityBadge.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 正在同步社區大樓...';
    }
    cachedAiDispatchCommunities = await fetchAllSharedCommunityBuildings();
    if (communityBadge) {
        communityBadge.innerHTML = `<i class="fa-solid fa-building"></i> 已同步社區大樓：${cachedAiDispatchCommunities.length} 處`;
    }
}

function closeAiDispatchModal() {
    document.getElementById('aiDispatchModal')?.classList.add('hidden');
}

(function setupAiDispatchModalEvents() {
    const modalEl = document.getElementById('aiDispatchModal');
    if (modalEl) {
        ['pointerdown', 'touchstart', 'mousedown', 'wheel'].forEach(evtName => {
            modalEl.addEventListener(evtName, (e) => {
                e.stopPropagation();
            }, { passive: true });
        });
    }

    const openBtn = document.getElementById('btnOpenAiDispatchModal');
    openBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        vibrate(20);
        openAiDispatchModal();
    });

    document.getElementById('btnCloseAiDispatchTop')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeAiDispatchModal();
    });

    document.getElementById('btnCancelAiDispatch')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeAiDispatchModal();
    });

    document.getElementById('btnClearAiDispatchText')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const ta = document.getElementById('aiDispatchTextInput');
        if (ta) {
            ta.value = '';
            ta.focus();
        }
        const resultBox = document.getElementById('aiDispatchResultBox');
        if (resultBox) resultBox.classList.add('hidden');
    });

    const taEl = document.getElementById('aiDispatchTextInput');
    if (taEl) {
        ['pointerdown', 'touchstart', 'mousedown', 'click'].forEach(evt => {
            taEl.addEventListener(evt, (e) => {
                e.stopPropagation();
            }, { passive: true });
        });
    }

    const runBtn = document.getElementById('btnRunAiDispatch');
    runBtn?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const textInput = document.getElementById('aiDispatchTextInput');
        const resultBox = document.getElementById('aiDispatchResultBox');
        const replaceCheckbox = document.getElementById('aiDispatchReplaceExistingInput');
        const rawText = (textInput?.value || '').trim();

        if (!rawText) {
            if (resultBox) {
                resultBox.className = 'rounded-2xl p-3 text-xs font-extrabold leading-relaxed border bg-amber-50 border-amber-300 text-amber-800';
                resultBox.textContent = '⚠️ 請先在上方輸入框貼上今日派工單文字！';
                resultBox.classList.remove('hidden');
            }
            textInput?.focus();
            return;
        }

        const modeCtx = captureFurnitureModeContext();
        const origBtnHtml = runBtn.innerHTML;
        runBtn.disabled = true;
        runBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>AI 正在整理地址並精準定位...</span>';

        const showProgressStatus = (msg, style = 'info') => {
            if (!resultBox) return;
            resultBox.classList.remove('hidden');
            if (style === 'error') {
                resultBox.className = 'rounded-2xl p-3 text-xs font-extrabold leading-relaxed border bg-red-50 border-red-300 text-red-700';
            } else if (style === 'success') {
                resultBox.className = 'rounded-2xl p-3 text-xs font-extrabold leading-relaxed border bg-emerald-50 border-emerald-300 text-emerald-900';
            } else {
                resultBox.className = 'rounded-2xl p-3 text-xs font-extrabold leading-relaxed border bg-violet-50 border-violet-200 text-violet-800';
            }
            resultBox.innerHTML = msg;
        };

        try {
            const communities = cachedAiDispatchCommunities.length > 0
                ? cachedAiDispatchCommunities
                : await fetchAllSharedCommunityBuildings();

            showProgressStatus(
                `<i class="fa-solid fa-wand-magic-sparkles fa-spin mr-1"></i> 步驟 1/2：正在使用 Gemini（${getCurrentSelectedAiModel()}）整理派工地址與比對社區大樓（${communities.length} 處）...`
            );

            const { items: parsedItems, usedKeyNote, elapsedSec } = await requestAiDispatchParseWithRotation(
                rawText,
                communities,
                (rotMsg) => {
                    showProgressStatus(rotMsg, 'info');
                }
            );
            if (!isFurnitureModeContextCurrent(modeCtx)) return;

            if (!Array.isArray(parsedItems) || parsedItems.length === 0) {
                showProgressStatus(
                    `<div>🟢 Gemini 派工單解析完成（使用 Key：${usedKeyNote}｜耗時 ${elapsedSec}s）</div>` +
                    `<div class="mt-1 text-red-700">⚠️ AI 未能從文字中識別出任何有效地址或社區名稱，請確認派工單內容。</div>`,
                    'error'
                );
                return;
            }

            // 依 order 排序確保 1, 2, 3... 順序一致
            parsedItems.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

            if (replaceCheckbox?.checked) {
                furnitureActiveData.pins = [];
                furnitureActiveData.routeCoords = [];
                furnitureActiveData.distanceKm = '0.00';
            }

            const addedPins = [];
            const unresolvedItems = [];
            let woodCount = 0;

            for (let i = 0; i < parsedItems.length; i++) {
                if (!isFurnitureModeContextCurrent(modeCtx)) return;
                const item = parsedItems[i];
                const rawLabel = String(item.name || item.matchedCommunity || item.fullAddress || item.rawName || item.normalizedAddress || `派工點 #${i + 1}`).trim();
                const fullAddrForGeocode = String(item.fullAddress || item.normalizedAddress || rawLabel).trim();
                const noteText = String(item.note || '').trim();
                const isWood = modeCtx.variant !== 'community' && Boolean(
                    item.isPureWood ||
                    /純木|全木|木頭|垃圾車支援/.test(rawLabel) ||
                    /純木|全木|木頭|垃圾車支援/.test(noteText)
                );

                showProgressStatus(
                    `<i class="fa-solid fa-location-crosshairs fa-spin mr-1"></i> 步驟 2/2：正在執行三層精準定位 (${i + 1}/${parsedItems.length})「${rawLabel}」...`
                );

                // 【第一順位】最優先比對現有社區大樓資料庫（命中直接採用該社區原本精準座標）
                const matchedBld = findMatchingCommunityBuilding(item, communities);
                if (matchedBld) {
                    const pinNumber = (furnitureActiveData.pins?.length || 0) + 1;
                    addFurniturePinToWorkspace(matchedBld.lng, matchedBld.lat, `🏢 ${matchedBld.title}`, {
                        note: noteText,
                        needsWoodTruckSupport: isWood,
                        silent: true
                    });
                    if (isWood) woodCount++;
                    addedPins.push({
                        order: pinNumber,
                        lng: matchedBld.lng,
                        lat: matchedBld.lat,
                        label: matchedBld.title,
                        sourceLabel: '[社區庫]',
                        isWood
                    });
                    continue;
                }

                // 【第二順位】純門牌交由 ArcGIS 台灣門牌接口查詢（score >= 70 即採用該精準門牌座標）
                const arcgisHit = await geocodeAddressWithArcGIS(fullAddrForGeocode);
                if (arcgisHit) {
                    const pinNumber = (furnitureActiveData.pins?.length || 0) + 1;
                    const displayLabel = rawLabel.replace(/^新北市鶯歌區/, '').trim() || rawLabel;
                    addFurniturePinToWorkspace(arcgisHit.lng, arcgisHit.lat, displayLabel, {
                        note: noteText,
                        needsWoodTruckSupport: isWood,
                        silent: true
                    });
                    if (isWood) woodCount++;
                    addedPins.push({
                        order: pinNumber,
                        lng: arcgisHit.lng,
                        lat: arcgisHit.lat,
                        label: displayLabel,
                        sourceLabel: '[ArcGIS門牌]',
                        isWood
                    });
                    continue;
                }

                // 【第三順位】鶯歌區範圍備援：呼叫 OpenStreetMap Nominatim (bounded=1&viewbox=121.30,25.01,121.39,24.92)
                const osmHit = await geocodeAddressWithNominatimBounded(fullAddrForGeocode);
                if (osmHit) {
                    const pinNumber = (furnitureActiveData.pins?.length || 0) + 1;
                    const displayLabel = rawLabel.replace(/^新北市鶯歌區/, '').trim() || rawLabel;
                    addFurniturePinToWorkspace(osmHit.lng, osmHit.lat, displayLabel, {
                        note: noteText,
                        needsWoodTruckSupport: isWood,
                        silent: true
                    });
                    if (isWood) woodCount++;
                    addedPins.push({
                        order: pinNumber,
                        lng: osmHit.lng,
                        lat: osmHit.lat,
                        label: displayLabel,
                        sourceLabel: '[OSM備援]',
                        isWood
                    });
                    continue;
                }

                unresolvedItems.push(`${rawLabel}（查無鶯歌區對應社區或門牌座標）`);
            }

            if (!isFurnitureModeContextCurrent(modeCtx)) return;
            renderAllFurnitureMapElements();
            await syncActiveFurnitureToFirebase(false);
            if (!isFurnitureModeContextCurrent(modeCtx)) return;
            vibrate([40, 30, 50]);

            // 自動將地圖視野縮放涵蓋所有新插的定位針
            if (addedPins.length === 1) {
                setCameraFollow(false);
                map.flyTo({ center: [addedPins[0].lng, addedPins[0].lat], zoom: 17.5, duration: 650 });
            } else if (addedPins.length >= 2) {
                setCameraFollow(false);
                const bounds = new maplibregl.LngLatBounds();
                addedPins.forEach(p => bounds.extend([p.lng, p.lat]));
                map.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 60, right: 60 }, maxZoom: 17.5, duration: 700 });
            }

            // 組裝結果區頂部連線狀態列 ＋ 每筆插針來源明細 ([社區庫] / [ArcGIS門牌] / [OSM備援])
            const headerHtml = `<div class="pb-1.5 mb-1.5 border-b border-emerald-200 font-black text-emerald-900">🟢 AI 地址整理＋三層精準定位完成（Key：${usedKeyNote}｜AI 耗時 ${elapsedSec}s）</div>`;

            const pinsListHtml = addedPins.length > 0
                ? `<div class="space-y-1 max-h-40 overflow-y-auto pr-1">` +
                  addedPins.map(p => {
                      let badgeCls = 'bg-blue-100 text-blue-800 border-blue-300';
                      if (p.sourceLabel === '[社區庫]') {
                          badgeCls = 'bg-orange-100 text-orange-800 border-orange-300';
                      } else if (p.sourceLabel === '[OSM備援]') {
                          badgeCls = 'bg-amber-100 text-amber-800 border-amber-300';
                      }
                      const woodTag = p.isWood
                          ? '<span class="bg-red-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded ml-1">🔥純木頭</span>'
                          : '';
                      return `<div class="flex items-center justify-between gap-1.5 text-[11px] bg-white/85 px-2 py-1 rounded-lg border border-emerald-200/80">` +
                          `<span class="font-black text-gray-900 truncate">#${p.order} ${p.label}${woodTag}</span>` +
                          `<span class="text-[10px] font-black px-1.5 py-0.5 rounded border flex-shrink-0 ${badgeCls}">${p.sourceLabel}</span>` +
                          `</div>`;
                  }).join('') +
                  `</div>`
                : '';

            const outOfRangeHtml = unresolvedItems.length > 0
                ? `<div class="mt-2 pt-1.5 border-t border-amber-300 text-amber-800">` +
                  `⚠️ 以下 <b>${unresolvedItems.length}</b> 筆地址未能查得鶯歌區座標，請透過上方搜尋欄手動確認：` +
                  `<ul class="mt-1 ml-4 list-disc text-[11px]">${unresolvedItems.map(x => `<li>${x}</li>`).join('')}</ul>` +
                  `</div>`
                : '';

            showProgressStatus(
                headerHtml +
                `<div class="mb-1.5 text-emerald-800">✅ 已自動在地圖依序插針 <b>${addedPins.length}</b> 處${woodCount > 0 ? `（含 🔥 純木頭火紅標記 <b>${woodCount}</b> 處）` : ''}：</div>` +
                pinsListHtml +
                outOfRangeHtml,
                'success'
            );

            showFurnitureToast(`✨ 已精準插針 ${addedPins.length} 處${woodCount > 0 ? `（含 🔥 純木頭 ${woodCount} 處）` : ''}`);
        } catch (err) {
            showProgressStatus(
                `🔴 AI 派工失敗：${err?.message || '未知連線或解析錯誤，請檢查開發者模式 API Key 設定'}`,
                'error'
            );
        } finally {
            runBtn.disabled = false;
            runBtn.innerHTML = origBtnHtml;
        }
    });
})();

// ==========================================
// 🔀 開發者模式「🛋️ 家具模式」與「一般收運模式」嚴格隔離切換邏輯
// ==========================================
function syncAdminFurnitureEntryButtonUI() {
    const adminLaunchBtn = document.getElementById('btnAdminLaunchFurnitureMode');
    const adminBtnIcon = document.getElementById('adminFurnitureBtnIcon');
    const adminBtnLabel = document.getElementById('adminFurnitureBtnLabel');
    // 🏢 右上角「社區模式」公開切換按鈕（v4.97：縮小一半；進社區模式後隱藏不擋地圖，離開用「返回一般清運」）
    const communityBtn = document.getElementById('btnCommunityModeToggle');
    if (communityBtn) {
        communityBtn.className = (isFurnitureModeActive && isCommunityModeVariant())
            ? 'hidden'
            : 'bg-orange-600 hover:bg-orange-700 text-white h-8 px-2 rounded-xl shadow-md border border-white font-black text-[11px] flex items-center gap-1 pointer-events-auto flex-shrink-0 active:scale-95 transition-all whitespace-nowrap';
    }

    if (isFurnitureModeActive) {
        if (adminLaunchBtn) {
            adminLaunchBtn.className = 'bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs px-3.5 py-2.5 rounded-xl shadow-md active:scale-95 transition-all whitespace-nowrap flex-shrink-0 flex items-center gap-1.5';
        }
        if (adminBtnIcon) adminBtnIcon.textContent = '🚛';
        if (adminBtnLabel) adminBtnLabel.textContent = '返回一般收運';
    } else {
        if (adminLaunchBtn) {
            adminLaunchBtn.className = 'bg-amber-600 hover:bg-amber-700 text-white font-black text-xs px-3.5 py-2.5 rounded-xl shadow-md active:scale-95 transition-all whitespace-nowrap flex-shrink-0 flex items-center gap-1.5';
        }
        if (adminBtnIcon) adminBtnIcon.textContent = '🛋️';
        if (adminBtnLabel) adminBtnLabel.textContent = '切換家具模式';
    }
}

let communityPrevBuildingPinsVisible = null; // v4.98：進社區模式前的社區名稱開關狀態，離開時恢復
function setFurnitureModeActive(enable, options = {}) {
    const furnitureUI = document.getElementById('furnitureModeUI');
    const furnitureLeftConnectControls = document.getElementById('furnitureLeftConnectControls');
    const exitFurnitureBtn = document.getElementById('btnExitFurnitureMode');
    const topNavHeaderBar = document.getElementById('topNavHeaderBar');
    const mainUI = document.getElementById('mainUI');
    const routeDetailUI = document.getElementById('routeDetailUI');
    const editRouteBar = document.getElementById('editRouteBar');
    const playbackUI = document.getElementById('playbackUI');
    const manualDrawUI = document.getElementById('manualDrawUI');
    const manualDrawTopBanner = document.getElementById('manualDrawTopBanner');
    const topBackBtn = document.getElementById('topBackBtn');
    const appStatusTitle = document.getElementById('appStatusTitle');

    if (enable) {
        const targetVariant = options.variant || furnitureModeVariant;
        if (isFurnitureModeActive) {
            if (targetVariant === furnitureModeVariant) return;
            // 模式直切：先完整退出目前模式（社區先存個人針／家具照原邏輯收起暫存），再載入目標模式，絕不沿用同一份資料
            setFurnitureModeActive(false, { clearTemporaryFurnitureState: true });
        }
        furnitureModeGeneration++;
        furnitureModeVariant = targetVariant;
        window.furnitureModeVariant = furnitureModeVariant;
        isFurnitureModeActive = true;
        window.isFurnitureModeActive = true;
        if (isCommunityModeVariant()) {
            isFurnitureSharedDataLoaded = false;
            // v4.98：社區模式預設打開社區名稱（原本關的，離開社區模式恢復關閉）
            communityPrevBuildingPinsVisible = (window.BuildingPinManager && typeof window.BuildingPinManager.isVisible === 'function')
                ? Boolean(window.BuildingPinManager.isVisible())
                : (localStorage.getItem('yingge_show_building_pins_v1') !== 'false');
            if (window.BuildingPinManager && typeof window.BuildingPinManager.setVisibleTemporary === 'function') {
                window.BuildingPinManager.setVisibleTemporary(true);
            }
            // 社區模式載入個人本機資料（與家具共享資料完全分開）
            furnitureActiveData = loadLocalFurnitureBackup('community', currentFurnitureDateStr)
                || { pins: [], routeCoords: [], distanceKm: '0.00', updatedAt: 0, author: '' };
            isLocalFurnitureDirty = false;
        } else {
            // 每次進家具模式都等本次共享資料確認載入後才准 PUT，避免用舊資料覆寫全隊
            isFurnitureSharedDataLoaded = false;
        }

        normalModeRestoreSnapshot = {
            mainHidden: mainUI ? mainUI.classList.contains('hidden') : false,
            detailHidden: routeDetailUI ? routeDetailUI.classList.contains('hidden') : true,
            editHidden: editRouteBar ? editRouteBar.classList.contains('hidden') : true,
            playbackHidden: playbackUI ? playbackUI.classList.contains('hidden') : true,
            manualHidden: manualDrawUI ? manualDrawUI.classList.contains('hidden') : true,
            manualBannerHidden: manualDrawTopBanner ? manualDrawTopBanner.classList.contains('hidden') : true,
            topBackHidden: topBackBtn ? topBackBtn.classList.contains('hidden') : true,
            statusTitle: appStatusTitle ? appStatusTitle.innerText : '鶯歌清運路線助手 Pro Max',
            bgGeoJSON: cachedBgRouteGeoJSON,
            silentGeoJSON: cachedSilentRouteGeoJSON,
            musicGeoJSON: cachedMusicRouteGeoJSON,
            calloutGeoJSON: cachedCalloutLinesGeoJSON
        };

        mainUI?.classList.add('hidden');
        routeDetailUI?.classList.add('hidden');
        editRouteBar?.classList.add('hidden');
        playbackUI?.classList.add('hidden');
        manualDrawUI?.classList.add('hidden');
        manualDrawTopBanner?.classList.add('hidden');
        topBackBtn?.classList.add('hidden');

        clearDomMarkers();
        cachedBgRouteGeoJSON = emptyGeoJSON();
        cachedSilentRouteGeoJSON = emptyGeoJSON();
        cachedMusicRouteGeoJSON = emptyGeoJSON();
        cachedCalloutLinesGeoJSON = emptyGeoJSON();
        try {
            map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);
            map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
            map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
            map.getSource('callout-lines-source')?.setData(cachedCalloutLinesGeoJSON);
        } catch (e) {}

        if (appStatusTitle) {
            appStatusTitle.innerText = isCommunityModeVariant() ? '🏢 社區模式' : '🛋️ 家具模式';
        }
        // 往下移至 top-16 (64px)，徹底避開頂部搜尋框與右側「✨ AI 派工」按鈕，確保手機窄螢幕絕不重疊遮擋
        if (topNavHeaderBar) {
            topNavHeaderBar.classList.remove('top-6', 'top-14');
            topNavHeaderBar.classList.add('top-16');
        }

        furnitureUI?.classList.remove('hidden');
        furnitureLeftConnectControls?.classList.remove('hidden');
        exitFurnitureBtn?.classList.remove('hidden');
        syncAdminFurnitureEntryButtonUI();
        fetchAndSyncTodayFurnitureCollab();
        renderAllFurnitureMapElements();
    } else {
        furnitureModeGeneration++;
        stopFurnitureStationNav();
        // 1. 自動結束家具模式的循跡導航或路線播放狀態
        if (window.isFurnitureNavOrReplayActive) {
            window.isFurnitureNavOrReplayActive = false;
            window.activeFurnitureSyntheticRoute = null;

            if (isReplaying) {
                stopSmoothPlayback();
                VoiceQueue.clear();
                document.getElementById('playbackUI')?.classList.add('hidden');
                document.getElementById('musicAlertBanner')?.classList.add('hidden');
                restoreRealGpsAfterReplay(true);
            }

            if (followWatchId !== null || activeFollowGpsHandler !== null) {
                VoiceQueue.clear();
                activeFollowGpsHandler = null;
                if (followWatchId !== null) {
                    navigator.geolocation.clearWatch(followWatchId);
                    followWatchId = null;
                }
                if (window.tacticalTimer !== null) {
                    clearInterval(window.tacticalTimer);
                    window.tacticalTimer = null;
                }
                window.activeFollowMappedEvents = null;
                document.getElementById('tacticalTimePanel')?.classList.add('hidden');
                document.getElementById('tacticalStopBtn')?.classList.add('hidden');
                document.getElementById('tacticalQuickAlertBtn')?.classList.add('hidden');
                document.getElementById('musicAlertBanner')?.classList.add('hidden');
                document.getElementById('offRouteWarning')?.classList.add('hidden');
                exitBlackPowerSaveMode(false);
                releaseScreenWakeLockIfIdle();
                startIdleGPS();
            }
        }

        // 2. 自動結束手動拉線、搜尋預覽與彈窗狀態
        if (isFurnitureManualConnecting) {
            stopFurnitureManualConnectMode(false);
        }
        clearFurnitureSearchPreviewMarker();
        closeFurniturePinPopup();
        closeAiDispatchModal();

        const searchInput = document.getElementById('furnitureAddressSearchInput');
        if (searchInput) searchInput.value = '';
        document.getElementById('btnClearFurnitureSearch')?.classList.add('hidden');
        document.getElementById('btnQuickDropSearchPin')?.classList.add('hidden');
        document.getElementById('furnitureSearchResultsPanel')?.classList.add('hidden');

        // 3. 家具模式暫存插針收起／清空；社區模式完全跳過清空，個人插針與路線保留在本機，下次進來還在
        if (isCommunityModeVariant() && furnitureActiveData) {
            // v4.98：離開社區模式，社區名稱開關恢復進來前的狀態
            if (communityPrevBuildingPinsVisible !== null
                && window.BuildingPinManager && typeof window.BuildingPinManager.setVisibleTemporary === 'function') {
                window.BuildingPinManager.setVisibleTemporary(communityPrevBuildingPinsVisible);
            }
            communityPrevBuildingPinsVisible = null;
            saveLocalFurnitureBackup('community', furnitureActiveData, currentFurnitureDateStr);
            furnitureActiveData = { pins: [], routeCoords: [], distanceKm: '0.00', updatedAt: 0, author: '' };
            furnitureModeVariant = 'furniture';
            window.furnitureModeVariant = furnitureModeVariant;
            fetchAndSyncTodayFurnitureCollab();
        } else if (options.clearTemporaryFurnitureState && furnitureActiveData
            && !(!isFurnitureAutoSyncEnabled && isLocalFurnitureDirty)) {
            // 手動同步模式且有未上傳修改：不清針，保留本機資料下次進來繼續／按立即同步上傳
            // 保留已標記「🔥 需垃圾車支援（純木頭）」且未收運的點位供一般垃圾車檢視，其餘暫存插針與未完成路線全部清空收起
            const keptWoodSupportPins = Array.isArray(furnitureActiveData.pins)
                ? furnitureActiveData.pins.filter(p => p && p.needsWoodTruckSupport && !p.collected)
                : [];
            furnitureActiveData.pins = keptWoodSupportPins;
            furnitureActiveData.routeCoords = [];
            furnitureActiveData.distanceKm = '0.00';
            furnitureActiveData.updatedAt = Date.now();
            isLocalFurnitureDirty = false;
            saveLocalFurnitureBackup();
            syncActiveFurnitureToFirebase(false);
        }

        isFurnitureModeActive = false;
        window.isFurnitureModeActive = false;

        syncLabelDeclutterMode();
        scheduleCommunityLabelDeclutter();
        furnitureUI?.classList.add('hidden');
        furnitureLeftConnectControls?.classList.add('hidden');
        exitFurnitureBtn?.classList.add('hidden');
        document.getElementById('furnitureRouteNavBar')?.classList.add('hidden');

        if (topNavHeaderBar) {
            topNavHeaderBar.classList.remove('top-14', 'top-16');
            topNavHeaderBar.classList.add('top-6');
        }
        syncAdminFurnitureEntryButtonUI();

        if (normalModeRestoreSnapshot) {
            if (mainUI) mainUI.classList.toggle('hidden', normalModeRestoreSnapshot.mainHidden);
            if (routeDetailUI) routeDetailUI.classList.toggle('hidden', normalModeRestoreSnapshot.detailHidden);
            if (editRouteBar) editRouteBar.classList.toggle('hidden', normalModeRestoreSnapshot.editHidden);
            if (playbackUI) playbackUI.classList.toggle('hidden', normalModeRestoreSnapshot.playbackHidden);
            if (manualDrawUI) manualDrawUI.classList.toggle('hidden', normalModeRestoreSnapshot.manualHidden);
            if (manualDrawTopBanner) manualDrawTopBanner.classList.toggle('hidden', normalModeRestoreSnapshot.manualBannerHidden);
            if (topBackBtn) topBackBtn.classList.toggle('hidden', normalModeRestoreSnapshot.topBackHidden);
            if (appStatusTitle) appStatusTitle.innerText = normalModeRestoreSnapshot.statusTitle;

            cachedBgRouteGeoJSON = normalModeRestoreSnapshot.bgGeoJSON || emptyGeoJSON();
            cachedSilentRouteGeoJSON = normalModeRestoreSnapshot.silentGeoJSON || emptyGeoJSON();
            cachedMusicRouteGeoJSON = normalModeRestoreSnapshot.musicGeoJSON || emptyGeoJSON();
            cachedCalloutLinesGeoJSON = normalModeRestoreSnapshot.calloutGeoJSON || emptyGeoJSON();
            try {
                map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON);
                map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON);
                map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON);
                map.getSource('callout-lines-source')?.setData(cachedCalloutLinesGeoJSON);
            } catch (e) {}

            if (!normalModeRestoreSnapshot.editHidden && isEditingMode) {
                const activeRoute = getActiveWorkingRoute();
                if (activeRoute) {
                    renderEditableRouteMarkers(activeRoute);
                    renderPathEditNodes(activeRoute);
                }
            } else if (!normalModeRestoreSnapshot.detailHidden && selectedRouteIdx >= 0 && savedRoutes[selectedRouteIdx]) {
                renderRouteMarkers(savedRoutes[selectedRouteIdx]);
            }
        } else {
            mainUI?.classList.remove('hidden');
            if (appStatusTitle) appStatusTitle.innerText = '鶯歌清運路線助手 Pro Max';
        }

        renderAllFurnitureMapElements();
    }
}

document.getElementById('btnAdminLaunchFurnitureMode')?.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('adminSettingsModal')?.classList.add('hidden');
    vibrate(30);
    if (isFurnitureModeActive && !isCommunityModeVariant()) {
        setFurnitureModeActive(false, { clearTemporaryFurnitureState: true });
    } else {
        // 社區模式中點此＝直切家具模式（先存個人針再載入共享資料）
        setFurnitureModeActive(true, { variant: 'furniture' });
    }
});

// 🏢 右上角「社區模式」公開切換按鈕（新增模式，個人插針；家具共享模式仍藏開發者模式）
document.getElementById('btnCommunityModeToggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    vibrate(30);
    if (isFurnitureModeActive && isCommunityModeVariant()) {
        setFurnitureModeActive(false, { clearTemporaryFurnitureState: true });
    } else {
        // 家具模式中點此＝直切社區模式（先收起家具暫存再載入個人針）
        setFurnitureModeActive(true, { variant: 'community' });
    }
});

document.getElementById('btnExitFurnitureMode')?.addEventListener('click', (e) => {
    e.stopPropagation();
    vibrate(30);
    setFurnitureModeActive(false, { clearTemporaryFurnitureState: true });
});


// v5.01：一般模式一進來就避讓社區標籤
syncLabelDeclutterMode();
scheduleCommunityLabelDeclutter();


// 試用版：社區搜尋——放大鏡按鈕，點了才跳出輸入框
(function setupCommunitySearch() {
    const wrap = document.createElement('div');
    wrap.id = 'communitySearchWrap';
    wrap.style.cssText = 'position:fixed;top:118px;right:12px;z-index:75;display:none;text-align:right;';
    wrap.innerHTML = '<button id="communitySearchBtn" type="button" title="搜尋社區" style="width:44px;height:44px;border-radius:14px;border:2px solid #fb923c;background:rgba(255,255,255,.96);font-size:19px;box-shadow:0 6px 18px rgba(0,0,0,.18);">🔍</button>'
        + '<div id="communitySearchBox" style="display:none;margin-top:6px;width:min(78vw,300px);">'
        + '<input id="communitySearchInput" type="text" placeholder="搜尋社區名稱" autocomplete="off" style="width:100%;padding:9px 14px;border-radius:999px;border:2px solid #fb923c;background:rgba(255,255,255,.97);font-weight:800;font-size:13px;box-shadow:0 6px 18px rgba(0,0,0,.18);outline:none;">'
        + '<div id="communitySearchResults" style="margin-top:6px;background:rgba(255,255,255,.97);border-radius:14px;box-shadow:0 10px 24px rgba(0,0,0,.2);overflow:hidden;display:none;max-height:46vh;overflow-y:auto;text-align:left;"></div></div>';
    document.body.appendChild(wrap);
    const btn = wrap.querySelector('#communitySearchBtn');
    const box = wrap.querySelector('#communitySearchBox');
    const input = wrap.querySelector('#communitySearchInput');
    const results = wrap.querySelector('#communitySearchResults');
    btn.addEventListener('click', () => {
        const open = box.style.display === 'none';
        box.style.display = open ? 'block' : 'none';
        if (open) input.focus(); else { input.value=''; results.style.display='none'; }
    });
    input.addEventListener('input', () => {
        const q = input.value.trim();
        if (!q) { results.style.display = 'none'; results.innerHTML = ''; return; }
        const hits = Object.values(typeof pinsLayerGroup === 'object' && pinsLayerGroup ? pinsLayerGroup : {})
            .map(e => e && e.data).filter(d => d && d.pinType === 'building' && String(d.title || '').includes(q))
            .slice(0, 12);
        results.innerHTML = hits.length
            ? hits.map((d, i) => `<button type="button" data-i="${i}" style="display:block;width:100%;text-align:left;padding:10px 14px;font-weight:800;font-size:13px;border-bottom:1px solid #f1f5f9;background:#fff;">🏢 ${String(d.title).replace(/</g,'&lt;')}</button>`).join('')
            : '<div style="padding:10px 14px;font-weight:700;font-size:12px;color:#64748b;">找不到這個社區</div>';
        results.style.display = 'block';
        results.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
            const d = hits[Number(b.dataset.i)];
            box.style.display = 'none'; input.value = ''; input.blur();
            if (typeof map !== 'undefined' && map) map.flyTo({ center: [Number(d.lng), Number(d.lat)], zoom: Math.max(map.getZoom(), 17), duration: 700 });
            handleFurnitureBuildingPinClick(d);
        }));
    });
    setInterval(() => {
        const show = Boolean(typeof isFurnitureModeActive !== 'undefined' && isFurnitureModeActive && isCommunityModeVariant());
        wrap.style.display = show ? 'block' : 'none';
        if (!show) box.style.display = 'none';
    }, 600);
})();
