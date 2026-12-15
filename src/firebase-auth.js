// ==========================================
// [Module 7/10] src/firebase-auth.js
// 三層權限驗證、fleet_users/{deviceId} 全站門禁與即時封鎖中斷、路線管理與社區標註拆分權限、人員權限管理中心與雲端系統參數同步
// ==========================================

// ==========================================
// ⚙️ 10. 管理員隱藏設定面板（三層權限驗證＋全隊導航參數＋👥 管理使用者雙向即時同步 v3.27）
// ==========================================
const ADMIN_SETTINGS_PASSWORD = '888888';

// --- 10.1 從 Firebase 精準讀取純系統設定（只讀 /system_config/app_settings.json，絕不整棵下載 /system_config.json 夾帶對講機音訊、users 或測速照相） ---
const SYSTEM_APP_SETTINGS_URL = `${FIREBASE_BASE_URL}/system_config/app_settings.json`;
const SYSTEM_APP_SETTINGS_TS_URL = `${FIREBASE_BASE_URL}/system_config/app_settings/updatedAt.json`;
const SYSTEM_CONFIG_PURE_KEYS = [
    'radarDataSource', 'radarIntervalSec', 'rosterIntervalSec', 'lookAheadDistMeters', 'confirmDistMeters', 'bearingToleranceDeg',
    'voiceRate', 'lowSpeedZoom', 'highSpeedZoom', 'enableDynamicZoom', 'enableFleetRadar', 'enableFleetRadio',
    'showOnlineFleetList', 'onlineFleetListDevOnly', 'hiddenRadarDeviceIds', 'showFleetSleepStatus', 'fleetSleepMaxMinutes',
    'maxAccuracyMeters', 'maxSpeedKmh', 'minLockSpeedKmh', 'announcementText',
    'requireApproval', 'requireUserApproval', 'festivalTheme', 'festivalThemeEnabled',
    'buildingManagerPassword', 'aiDispatchModel', 'aiApiKeys', 'activeAiKeyId', 'updatedAt'
];
let lastSystemConfigFetchAt = 0;
let lastSystemConfigRemoteTs = '';
let systemConfigBlockedUntil = 0;

async function fetchSystemConfig(forceFull = false) {
    if (!navigator.onLine) return normalizeSystemConfig(systemNavConfig);
    const now = Date.now();
    if (now < systemConfigBlockedUntil) return normalizeSystemConfig(systemNavConfig);
    try {
        // 1. 定期檢查先比對 13 bytes 的 updatedAt 時間戳，未變更則零下載設定本體
        if (!forceFull && lastSystemConfigFetchAt > 0 && lastSystemConfigRemoteTs) {
            const tsRes = await fetchWithTimeout(SYSTEM_APP_SETTINGS_TS_URL, { cache: 'no-store' }, 4000);
            if (tsRes.status === 401 || tsRes.status === 403 || tsRes.status === 423 || tsRes.status === 429) {
                systemConfigBlockedUntil = Date.now() + 5 * 60 * 1000;
                return normalizeSystemConfig(systemNavConfig);
            }
            if (tsRes.ok) {
                const tsVal = await tsRes.json();
                if (tsVal && String(tsVal) === lastSystemConfigRemoteTs) {
                    return normalizeSystemConfig(systemNavConfig);
                }
            }
        }

        // 2. 只讀取純設定子節點 /system_config/app_settings.json（< 1 KB，不含對講機音訊／users／speed_cameras／pin_photos）
        const res = await fetchWithTimeout(SYSTEM_APP_SETTINGS_URL, { cache: 'no-store' }, 5000);
        if (res.status === 401 || res.status === 403 || res.status === 423 || res.status === 429) {
            systemConfigBlockedUntil = Date.now() + 5 * 60 * 1000;
            return normalizeSystemConfig(systemNavConfig);
        }
        if (!res.ok) return normalizeSystemConfig(systemNavConfig);
        const data = await res.json();
        if (data && typeof data === 'object') {
            lastSystemConfigFetchAt = Date.now();
            lastSystemConfigRemoteTs = data.updatedAt ? String(data.updatedAt) : String(lastSystemConfigFetchAt);
            return normalizeSystemConfig(data);
        }

        // 3. 首次自動遷移（舊資料庫尚無 app_settings 時）：逐欄平行讀取純設定純量欄位（絕不讀整棵 /system_config.json），並一次寫回 app_settings
        const seeded = {};
        await Promise.all(SYSTEM_CONFIG_PURE_KEYS.map(async (k) => {
            try {
                const r = await fetchWithTimeout(`${FIREBASE_BASE_URL}/system_config/${k}.json`, { cache: 'no-store' }, 4000);
                if (r.ok) {
                    const v = await r.json();
                    if (v !== null && v !== undefined) seeded[k] = v;
                }
            } catch (e) {}
        }));
        const normalized = normalizeSystemConfig(seeded);
        const seedTs = Number(seeded.updatedAt) || Date.now();
        lastSystemConfigFetchAt = Date.now();
        lastSystemConfigRemoteTs = String(seedTs);
        fetchWithTimeout(`${SYSTEM_APP_SETTINGS_URL}?print=silent`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...normalized, updatedAt: seedTs })
        }, 4000).catch(() => {});
        return normalized;
    } catch (e) {
        return normalizeSystemConfig(systemNavConfig);
    }
}

// --- 10.1.5 停止車隊雷達廣播與同步（當裝置被封鎖或進入門禁待核准時立即執行） ---
function stopAndClearMyFleetRadarImmediately() {
    if (fleetRadarWatchId !== null) {
        try { navigator.geolocation.clearWatch(fleetRadarWatchId); } catch (e) {}
        fleetRadarWatchId = null;
    }
    if (fleetPollTimer !== null) {
        clearInterval(fleetPollTimer);
        fleetPollTimer = null;
    }
    if (fleetHeartbeatTimer !== null) {
        clearInterval(fleetHeartbeatTimer);
        fleetHeartbeatTimer = null;
    }
    fleetRadarStarted = false;

    // 立即從雲端 live_fleet 移除本機廣播節點
    if (fleetDeviceId && navigator.onLine) {
        fetchWithTimeout(`${LIVE_FLEET_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`, {
            method: 'DELETE',
            keepalive: true
        }, 4000).catch(() => {});
    }

    // 清除畫面上其他友車標記與在線名單
    Object.keys(fleetLayerGroup).forEach(devId => {
        try { fleetLayerGroup[devId].marker.remove(); } catch (e) {}
        delete fleetLayerGroup[devId];
    });
    onlineFleetMembersList = [];
    renderOnlineFleetListUI();
}

// --- 10.1.6 檢查本機在 fleet_users/{deviceId} 的核准／封鎖／路線管理／社區標註／功能白名單授權狀態 ---
const USER_FEATURE_PERMISSION_ITEMS = [
    { key: 'fleetRadio',       icon: '📻', label: '車隊無線電對講', desc: '顯示懸浮對講鈕、接收語音與大廳／包廂切換' },
    { key: 'speedCamera',      icon: '📸', label: '測速照相',       desc: '顯示測速圖標與接近 300m 語音提醒' },
    { key: 'freeNav',          icon: '🧭', label: '自由導航',       desc: '長按地圖設定目的地並啟動自由導航' },
    { key: 'routeAnnotations', icon: '📌', label: '路線註記／插釘', desc: '顯示畫筆記號、自訂插釘與引線備忘' },
    { key: 'routeProgressHud', icon: '🎮', label: '路線遊戲進度條', desc: '於功能開關顯示左側垂直路線進度條選項' },
    { key: 'festivalTheme',    icon: '🎄', label: '節慶主題與音樂', desc: '開啟節慶飄雪視覺主題與水晶音樂播放' }
];

function normalizeUserAllowedFeatures(rawFeatures, fallbackFeatures = null) {
    const src = (rawFeatures && typeof rawFeatures === 'object') ? rawFeatures : {};
    const fb = (fallbackFeatures && typeof fallbackFeatures === 'object') ? fallbackFeatures : {};
    const result = {};
    USER_FEATURE_PERMISSION_ITEMS.forEach(item => {
        if (src[item.key] !== undefined) {
            result[item.key] = Boolean(src[item.key]);
        } else if (fb[item.key] !== undefined) {
            result[item.key] = Boolean(fb[item.key]);
        } else {
            result[item.key] = true; // 預設全開，向下相容既有成員
        }
    });
    return result;
}

function isUserFeatureAllowed(featureKey) {
    if (!featureKey) return true;
    // 若開發者關閉全站「車隊對講機（語音功能）總開關」，立即統一停用所有裝置的對講機按鈕與頻道面板
    if (featureKey === 'fleetRadio' && typeof systemNavConfig !== 'undefined' && systemNavConfig && systemNavConfig.enableFleetRadio === false) {
        return false;
    }
    if (!myCloudUserProfile || typeof myCloudUserProfile !== 'object') return true;
    const af = myCloudUserProfile.allowedFeatures;
    if (!af || typeof af !== 'object') return true;
    return af[featureKey] !== false;
}
window.isUserFeatureAllowed = isUserFeatureAllowed;

// 🛡️ 即時套用本機的功能白名單權限：未勾選的功能一律隱藏 UI 並強制停止背景執行與渲染
function enforceMyAllowedFeatures() {
    try {
        // 1. 📻 車隊無線電對講
        if (window.FleetRadioPTT && typeof window.FleetRadioPTT.syncFeaturePermission === 'function') {
            window.FleetRadioPTT.syncFeaturePermission();
        }
        // 2. 📸 測速照相
        if (!isUserFeatureAllowed('speedCamera') && window.SpeedCameraManager && typeof window.SpeedCameraManager.isVisible === 'function' && window.SpeedCameraManager.isVisible()) {
            window.SpeedCameraManager.setVisible(false);
        }
        // 3. 🧭 自由導航
        if (!isUserFeatureAllowed('freeNav') && window.ApproachNav) {
            if (typeof window.ApproachNav.isFreeNavEnabled === 'function' && window.ApproachNav.isFreeNavEnabled()) {
                window.ApproachNav.toggleFreeNav();
            }
            if (typeof window.ApproachNav.stop === 'function') {
                window.ApproachNav.stop(true);
            }
        }
        // 4. 📌 路線註記／插釘
        if (!isUserFeatureAllowed('routeAnnotations')) {
            if (typeof updateRouteBrushStrokesLayer === 'function') updateRouteBrushStrokesLayer(null);
            if (typeof updateCalloutLeaderLines === 'function') updateCalloutLeaderLines(null);
            const activeRoute = (typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null)
                || (Array.isArray(savedRoutes) && typeof selectedRouteIdx === 'number' && selectedRouteIdx >= 0 ? savedRoutes[selectedRouteIdx] : null);
            if (activeRoute && typeof refreshCurrentRouteMarkers === 'function') {
                refreshCurrentRouteMarkers(activeRoute);
            }
        }
        // 5. 🎮 路線遊戲進度條
        if (!isUserFeatureAllowed('routeProgressHud') && window.RouteProgressHud && typeof window.RouteProgressHud.isEnabled === 'function' && window.RouteProgressHud.isEnabled()) {
            window.RouteProgressHud.setEnabled(false);
        }
        // 6. 🎄 節慶主題與音樂
        if (typeof applyFestivalThemeToRuntime === 'function') {
            applyFestivalThemeToRuntime();
        }
        if (!isUserFeatureAllowed('festivalTheme') && window.BgmPlayer && typeof window.BgmPlayer.isEnabled === 'function' && window.BgmPlayer.isEnabled()) {
            window.BgmPlayer.setEnabled(false);
        }
        if (typeof renderMapLayerMenuOptions === 'function') {
            renderMapLayerMenuOptions();
        }
    } catch (e) {}
}

let isCheckingMyUserAccess = false;
async function checkMyFleetUserAccessStatus() {
    if (!fleetDeviceId || !navigator.onLine || isCheckingMyUserAccess) return;
    isCheckingMyUserAccess = true;
    try {
        const res = await fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`, { cache: 'no-store' }, 4500);
        if (res.ok) {
            const data = await res.json();
            if (data && typeof data === 'object') {
                myCloudUserProfile = data;
            } else if (fleetUserName) {
                // 若雲端紀錄還沒建立但已有本機名稱，自動補建一次
                await syncMyFleetUserRecordToCloud({ displayName: fleetUserName });
            } else {
                myCloudUserProfile = null;
            }
        }
        syncAdminCurrentRoleBadgeUI();
        syncRoutePermissionControlsUI();
        evaluateAndRenderAccessGateOverlay();
        enforceMyAllowedFeatures();
    } catch (e) {
    } finally {
        isCheckingMyUserAccess = false;
    }
}

function evaluateAndRenderAccessGateOverlay() {
    const overlay = document.getElementById('deviceAccessGateOverlay');
    if (!overlay) return;

    const blockedView = document.getElementById('gateBlockedMaintenanceView');
    const pendingCardWrap = document.getElementById('gatePendingCardWrap');
    const iconWrap = document.getElementById('gateOverlayIconWrap');
    const iconEl = document.getElementById('gateOverlayIcon');
    const badgeEl = document.getElementById('gateOverlayStatusBadge');
    const titleEl = document.getElementById('gateOverlayTitle');
    const descEl = document.getElementById('gateOverlayDesc');
    const formWrap = document.getElementById('gateApplyFormWrap');
    const nameInput = document.getElementById('gateApplyNameInput');

    const blocked = isCurrentDeviceBlocked();
    const pendingApproval = !blocked && isCurrentDevicePendingApproval();

    if (blocked) {
        // 🚫 此裝置已被封鎖：全螢幕不透明遮罩完全屏蔽地圖，僅顯示「施工中...請稍後」並停止同步與車隊雷達廣播
        stopAndClearMyFleetRadarImmediately();
        overlay.className = 'fixed inset-0 bg-slate-950 z-[100003] flex items-center justify-center p-5 pointer-events-auto';
        overlay.style.backgroundColor = '#020617';
        pendingCardWrap?.classList.add('hidden');
        blockedView?.classList.remove('hidden');
        overlay.classList.remove('hidden');
        return;
    }

    if (pendingApproval) {
        // ⏳ 全站門禁開啟且尚未核准：進入待核准狀態並暫停雷達廣播
        stopAndClearMyFleetRadarImmediately();
        overlay.className = 'fixed inset-0 bg-slate-950/92 backdrop-blur-md z-[100003] flex items-center justify-center p-5 pointer-events-auto';
        overlay.style.backgroundColor = '';
        blockedView?.classList.add('hidden');
        pendingCardWrap?.classList.remove('hidden');
        if (iconWrap) iconWrap.className = 'w-16 h-16 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center mx-auto mb-3 text-3xl shadow-inner';
        if (iconEl) iconEl.className = 'fa-solid fa-user-clock';
        if (badgeEl) {
            badgeEl.className = 'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-amber-100 text-amber-800 mb-2';
            badgeEl.textContent = (myCloudUserProfile && myCloudUserProfile.displayName)
                ? `⏳ 待核准中（${myCloudUserProfile.displayName}）`
                : '⏳ 待開發者核准授權';
        }
        if (titleEl) titleEl.textContent = '需核准授權才可使用';
        if (descEl) descEl.textContent = '目前系統已開啟全站門禁管制。請輸入您的稱呼並送出申請，待開發者（凱哥）開啟准許使用後即可自動放行。';
        formWrap?.classList.remove('hidden');
        if (nameInput && !nameInput.value.trim()) {
            nameInput.value = fleetUserName || (myCloudUserProfile?.displayName || '');
        }
        overlay.classList.remove('hidden');
        return;
    }

    // 已核准且未封鎖：放行畫面，若原本雷達因門禁暫停且已有姓名，自動恢復啟動車隊雷達
    const wasGateVisible = !overlay.classList.contains('hidden');
    overlay.style.backgroundColor = '';
    blockedView?.classList.add('hidden');
    pendingCardWrap?.classList.remove('hidden');
    overlay.classList.add('hidden');
    if (wasGateVisible && fleetUserName && !fleetRadarStarted) {
        startFleetRadarSystem();
        if (currentFleetLat !== null && currentFleetLng !== null) {
            uploadMyFleetLocation(currentFleetLat, currentFleetLng, true);
        }
    }
}

// 綁定全站門禁遮罩按鈕事件
(function setupDeviceAccessGateOverlayEvents() {
    const nameInput = document.getElementById('gateApplyNameInput');
    const submitBtn = document.getElementById('btnSubmitGateApprovalRequest');
    const feedbackEl = document.getElementById('gateApplyFeedback');
    const checkNowBtn = document.getElementById('btnGateCheckNow');
    const devUnlockBtn = document.getElementById('btnGateDeveloperUnlock');

    submitBtn?.addEventListener('click', async () => {
        const val = (nameInput?.value || '').trim();
        if (!val) {
            alert('請輸入您的顯示名稱或稱呼！');
            nameInput?.focus();
            return;
        }
        fleetUserName = val;
        localStorage.setItem('fleet_user_name', fleetUserName);
        localStorage.setItem('yinggeRouteLastAuthor', fleetUserName);
        syncFleetUserNameUI();
        fleetUserNameModal?.classList.add('hidden');

        const origText = submitBtn.textContent;
        submitBtn.disabled = true;
        submitBtn.textContent = '送出中...';
        try {
            await syncMyFleetUserRecordToCloud({ displayName: fleetUserName, requestApproval: true });
            if (feedbackEl) {
                feedbackEl.textContent = `✅ 已以「${fleetUserName}」送出申請！等待開發者核准放行中...`;
                feedbackEl.classList.remove('hidden');
            }
            evaluateAndRenderAccessGateOverlay();
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = origText;
        }
    });

    checkNowBtn?.addEventListener('click', async () => {
        const origHtml = checkNowBtn.innerHTML;
        checkNowBtn.disabled = true;
        checkNowBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>檢查中...';
        try {
            await checkAndApplyRadarInterval();
            await checkMyFleetUserAccessStatus();
        } finally {
            checkNowBtn.disabled = false;
            checkNowBtn.innerHTML = origHtml;
        }
    });

    devUnlockBtn?.addEventListener('click', () => {
        openAdminPasswordModal();
    });
})();

// --- 10.2 套用完整系統參數至當前導航與畫面 ---
function applySystemConfigToRuntime(newCfg) {
    const normalized = normalizeSystemConfig(newCfg);
    const prevDynamicZoom = systemNavConfig.enableDynamicZoom;
    const prevLowZoom = systemNavConfig.lowSpeedZoom;
    const prevHighZoom = systemNavConfig.highSpeedZoom;
    const prevEnableFleetRadar = systemNavConfig.enableFleetRadar !== false;

    systemNavConfig = normalized;
    try {
        localStorage.setItem('yingge_system_nav_config_v31', JSON.stringify(normalized));
    } catch (e) {}

    // 1. 全隊頂部公告橫幅即時顯示／隱藏
    renderFleetAnnouncementBanner(normalized.announcementText);

    // 1.1 全隊節慶主題即時同步套用（尊重隊員本機手動開關偏好）
    if (typeof applyFestivalThemeToRuntime === 'function') {
        applyFestivalThemeToRuntime();
    }
    if (typeof renderMapLayerMenuOptions === 'function') {
        renderMapLayerMenuOptions();
    }

    // 1.15 📻 車隊對講機（語音功能）總開關即時同步：關閉時立即徹底停止公頻／私頻輪詢、語音下載並隱藏按鈕與頻道面板
    if (window.FleetRadioPTT && typeof window.FleetRadioPTT.syncFeaturePermission === 'function') {
        window.FleetRadioPTT.syncFeaturePermission();
    }

    // 1.2 全站門禁總開關狀態同步檢查
    evaluateAndRenderAccessGateOverlay();
    syncAdminGateStatusBadgeUI(normalized.requireUserApproval);

    // 1.5 左上角車隊雷達在線名單與地圖友車標記三段式自動連動（模式一完整雷達 / 模式二 30 秒輕量名單 / 模式三雙停零流量）
    if (typeof syncFleetRadarAndRosterMode === 'function') {
        syncFleetRadarAndRosterMode();
    }
    if (typeof pruneOfflineFleetMarkers === 'function') {
        pruneOfflineFleetMarkers(Date.now());
    }
    if (typeof renderOnlineFleetListUI === 'function') {
        renderOnlineFleetListUI();
    }
    if (normalized.enableFleetRadar !== false && typeof fleetLayerGroup === 'object' && fleetLayerGroup) {
        const now = Date.now();
        if (typeof pruneOfflineFleetMarkers === 'function') {
            pruneOfflineFleetMarkers(now);
        }
        Object.values(fleetLayerGroup).forEach(entry => {
            if (entry && entry.el && entry.lastUpdatedAt) {
                updateFleetTruckMarkerAppearance(entry.el, entry.name, entry.lastUpdatedAt, now);
            }
        });
    }
    if (typeof renderOnlineFleetListUI === 'function') {
        renderOnlineFleetListUI();
    }

    // 3. 若跟隨中且縮放設定變更，平滑更新當前視野縮放
    if (
        (typeof canAutoPullBack === 'function' && canAutoPullBack()) &&
        !isTemporarilyPanning &&
        !isPowerSaveMapPaused() &&
        normalized.enableDynamicZoom &&
        (prevDynamicZoom !== normalized.enableDynamicZoom ||
         prevLowZoom !== normalized.lowSpeedZoom ||
         prevHighZoom !== normalized.highSpeedZoom)
    ) {
        const targetZoom = getDynamicZoomBySpeed(lastRecordedSpeedKmh);
        try {
            map.easeTo({
                center: lastKnownLngLat,
                zoom: targetZoom,
                bearing: isHeadingUpMode ? currentHeading : map.getBearing(),
                offset: [0, 100],
                duration: 450
            });
        } catch (e) {}
    }

    // 4. 車隊雷達與省流在線名單兩條管道輪詢秒數變更時各自即時重設計時器並刷新實際生效狀態
    const cloudRadarSec = normalized.radarIntervalSec;
    const cloudRosterSec = normalized.rosterIntervalSec;
    if (cloudRadarSec && cloudRadarSec !== currentRadarIntervalSec) {
        currentRadarIntervalSec = cloudRadarSec;
        lastKnownCloudInterval = cloudRadarSec;
        restartFleetRadarWithNewInterval(cloudRadarSec);
    }
    if (cloudRosterSec && cloudRosterSec !== currentRosterIntervalSec) {
        currentRosterIntervalSec = cloudRosterSec;
        if (normalized.enableFleetRadar === false && typeof syncFleetRadarAndRosterMode === 'function') {
            syncFleetRadarAndRosterMode();
        }
    }
    if (typeof updateAdminIntervalDisplay === 'function') {
        updateAdminIntervalDisplay();
    }
}

// --- 10.3 檢查雲端系統設定是否變更，若變更則即時套用（無須重開 App） ---
let isCheckingSystemConfig = false;
async function checkAndApplyRadarInterval() {
    if (isCheckingSystemConfig) return;
    isCheckingSystemConfig = true;
    try {
        const cloudCfg = await fetchSystemConfig();
        applySystemConfigToRuntime(cloudCfg);
        await checkMyFleetUserAccessStatus();
        if (window.SpeedCameraManager && typeof window.SpeedCameraManager.syncFromCloud === 'function') {
            window.SpeedCameraManager.syncFromCloud(false);
        }
    } finally {
        isCheckingSystemConfig = false;
    }
}

// --- 10.4 以新秒數重新啟動車隊雷達輪詢（GPS 上傳 + 雷達讀取，下限 2 秒防呆） ---
function restartFleetRadarWithNewInterval(intervalSec) {
    if (!fleetUserName || isDeviceRestrictedByGatekeeper()) return;
    if (systemNavConfig.enableFleetRadar === false) {
        if (typeof pauseFleetRadarPolling === 'function') pauseFleetRadarPolling();
        if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();
        return;
    }
    if (document.visibilityState === 'hidden') return;

    if (fleetPollTimer !== null) {
        clearInterval(fleetPollTimer);
        fleetPollTimer = null;
    }
    const effectiveSec = Math.max(2, Math.round(Number(intervalSec) || getConfiguredRadarIntervalSec()));
    const intervalMs = effectiveSec * 1000;
    currentRadarIntervalSec = effectiveSec;
    activeRadarPollIntervalMs = intervalMs;
    fetchAndRenderFleetRadar();
    fleetPollTimer = setInterval(fetchAndRenderFleetRadar, intervalMs);
    if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();
}

// --- 10.6 在每次 fetchAndRenderFleetRadar 時一併檢查雲端參數與門禁是否變更（節流至每 30 秒最多一次，避免每 5 秒整包重抓 system_config.json） ---
let lastRadarConfigCheckAt = 0;
const _originalFetchAndRenderFleetRadar = fetchAndRenderFleetRadar;
fetchAndRenderFleetRadar = async function() {
    if (document.visibilityState === 'hidden') return;
    if (isDeviceRestrictedByGatekeeper()) {
        stopAndClearMyFleetRadarImmediately();
        return;
    }
    await _originalFetchAndRenderFleetRadar();
    const now = Date.now();
    if (now - lastRadarConfigCheckAt >= 30000) {
        lastRadarConfigCheckAt = now;
        checkAndApplyRadarInterval();
    }
};

function isAdminModalSuppressedByNav() {
    if (typeof window._suppressAdminModalUntil === 'number' && Date.now() < window._suppressAdminModalUntil) {
        return true;
    }
    if (window.ApproachNav) {
        if (typeof window.ApproachNav.isPromptVisible === 'function' && window.ApproachNav.isPromptVisible()) return true;
        if (typeof window.ApproachNav.isActive === 'function' && window.ApproachNav.isActive()) return true;
    }
    return false;
}

// --- 10.7 版本徽章（連點 5 次，1500ms 逾時重置）與標題連點 5 次觸發開發者模式驗證 ---
(function setupAdminTitleTrigger() {
    const versionBadgeEl = document.getElementById('appVersionBadge');
    if (versionBadgeEl) {
        let badgeTapCount = 0;
        let badgeTapTimer = null;

        versionBadgeEl.addEventListener('click', (e) => {
            e.stopPropagation();
            if (isAdminModalSuppressedByNav()) {
                badgeTapCount = 0;
                if (badgeTapTimer) { clearTimeout(badgeTapTimer); badgeTapTimer = null; }
                return;
            }
            badgeTapCount++;
            if (badgeTapTimer) {
                clearTimeout(badgeTapTimer);
                badgeTapTimer = null;
            }
            if (badgeTapCount >= 5) {
                badgeTapCount = 0;
                openAdminPasswordModal();
                return;
            }
            badgeTapTimer = setTimeout(() => {
                badgeTapCount = 0;
                badgeTapTimer = null;
            }, 1500);
        });
    }

    const titleEl = document.getElementById('appStatusTitle');
    if (!titleEl) return;

    let tapCount = 0;
    let tapTimer = null;

    titleEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isAdminModalSuppressedByNav()) {
            tapCount = 0;
            return;
        }
        tapCount++;
        if (tapTimer) clearTimeout(tapTimer);
        tapTimer = setTimeout(() => { tapCount = 0; }, 3000);

        if (tapCount >= 5) {
            tapCount = 0;
            if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; }
            openAdminPasswordModal();
        }
    });
})();

// --- 10.8 開發者模式密碼驗證彈窗與裝置角色徽章同步 ---
function syncAdminCurrentRoleBadgeUI() {
    const badgeEl = document.getElementById('adminCurrentRoleBadge');
    const logoutBtn = document.getElementById('btnLogoutAdminRole');
    const routePermLevel = (typeof getCurrentUserRoutePermission === 'function')
        ? getCurrentUserRoutePermission()
        : (Boolean(!isDeviceRestrictedByGatekeeper() && myCloudUserProfile && myCloudUserProfile.canManageRoute === true) ? 2 : 0);
    const hasBldgAuth = Boolean(!isDeviceRestrictedByGatekeeper() && myCloudUserProfile && (myCloudUserProfile.canEditCommunity === true || myCloudUserProfile.canManageBuildings === true));

    if (badgeEl) {
        if (localUserPermissionRole === 'developer') {
            badgeEl.className = 'text-[11px] font-black px-2.5 py-0.5 rounded-lg bg-amber-500 text-white shadow-sm';
            badgeEl.textContent = '🛠️ 開發者模式（最高權限）';
        } else if (routePermLevel >= 2) {
            badgeEl.className = 'text-[11px] font-black px-2.5 py-0.5 rounded-lg bg-indigo-600 text-white shadow-sm';
            badgeEl.textContent = '🛡️ 授權路線管理者（路線＋社區）';
        } else if (routePermLevel === 1) {
            badgeEl.className = 'text-[11px] font-black px-2.5 py-0.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-300';
            badgeEl.textContent = '✏️ 路線編輯員（可編輯／上傳待審區）';
        } else if (hasBldgAuth) {
            badgeEl.className = 'text-[11px] font-black px-2.5 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-300';
            badgeEl.textContent = '🏢 社區標註員（僅社區大樓授權）';
        } else {
            badgeEl.className = 'text-[11px] font-black px-2.5 py-0.5 rounded-lg bg-gray-200 text-gray-700';
            badgeEl.textContent = '一般使用者（唯讀）';
        }
    }
    if (logoutBtn) {
        logoutBtn.classList.toggle('hidden', localUserPermissionRole !== 'developer');
    }
}

function setLocalUserPermissionRole(newRole) {
    localUserPermissionRole = (newRole === 'developer') ? 'developer' : 'normal';
    try {
        localStorage.setItem('yingge_user_permission_role', localUserPermissionRole);
    } catch (e) {}
    syncAdminCurrentRoleBadgeUI();
    syncRoutePermissionControlsUI();
    evaluateAndRenderAccessGateOverlay();
    if (typeof renderOnlineFleetListUI === 'function') {
        renderOnlineFleetListUI();
    }
    if (window.SpeedCameraManager && typeof window.SpeedCameraManager.syncCalibrationUI === 'function') {
        window.SpeedCameraManager.syncCalibrationUI();
    }
}

function openAdminPasswordModal() {
    if (isAdminModalSuppressedByNav()) return;
    const modal = document.getElementById('adminPasswordModal');
    const input = document.getElementById('adminPasswordInput');
    const errorEl = document.getElementById('adminPasswordError');
    if (!modal || !input) return;
    syncAdminCurrentRoleBadgeUI();
    input.value = '';
    errorEl?.classList.add('hidden');
    modal.classList.remove('hidden');
    setTimeout(() => input.focus(), 100);
}

document.getElementById('btnVerifyAdminPassword')?.addEventListener('click', () => {
    const input = document.getElementById('adminPasswordInput');
    const errorEl = document.getElementById('adminPasswordError');
    const pwd = (input?.value || '').trim();

    if (pwd === ADMIN_SETTINGS_PASSWORD) {
        // 開發者最高權限密碼（凱哥）
        setLocalUserPermissionRole('developer');
        document.getElementById('adminPasswordModal')?.classList.add('hidden');
        // 若自己這台裝置尚未核准或誤被封鎖，開發者登入時自動將本機設為核准且解除封鎖
        if (fleetDeviceId && navigator.onLine) {
            const now = Date.now();
            fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    displayName: fleetUserName || '凱哥(開發者)',
                    approved: true,
                    isApproved: true,
                    blocked: false,
                    isBlocked: false,
                    routePermission: 2,
                    canManageRoute: true,
                    canEditCommunity: true,
                    canManageBuildings: true,
                    lastSeen: now,
                    lastActiveAt: now
                })
            }, 4000).catch(() => {});
        }
        openAdminSettingsPanel();
    } else {
        errorEl?.classList.remove('hidden');
        if (input) { input.value = ''; input.focus(); }
        try { navigator.vibrate?.(200); } catch (e) {}
    }
});

document.getElementById('btnLogoutAdminRole')?.addEventListener('click', () => {
    setLocalUserPermissionRole('normal');
    document.getElementById('adminPasswordModal')?.classList.add('hidden');
    alert('ℹ️ 已退出開發者模式，切回依裝置授權自動辨識模式。');
    if (activeViewingMapPin) {
        openViewMapPinModal(activeViewingMapPin);
    }
});

document.getElementById('adminPasswordInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        document.getElementById('btnVerifyAdminPassword')?.click();
    }
});

document.getElementById('btnCancelAdminPassword')?.addEventListener('click', () => {
    document.getElementById('adminPasswordModal')?.classList.add('hidden');
});

// --- 10.8.5 開發者模式雙書籤頁切換（⚙️ 系統與 AI 參數 | 👥 管理使用者）與人員權限管理中心 ---
let activeAdminTab = 'system'; // 'system' | 'users'
let isFetchingAdminFleetUsers = false;

function switchAdminSettingsTab(tabName) {
    activeAdminTab = tabName === 'users' ? 'users' : 'system';
    const tabBtnSystem = document.getElementById('btnAdminTabSystem');
    const tabBtnUsers = document.getElementById('btnAdminTabUsers');
    const panelSystem = document.getElementById('adminTabPanelSystem');
    const panelUsers = document.getElementById('adminTabPanelUsers');

    if (activeAdminTab === 'users') {
        if (tabBtnUsers) {
            tabBtnUsers.className = 'py-2 px-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 bg-white text-amber-900 shadow-sm';
        }
        if (tabBtnSystem) {
            tabBtnSystem.className = 'py-2 px-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 text-amber-800/75 hover:text-amber-950';
        }
        panelSystem?.classList.add('hidden');
        panelUsers?.classList.remove('hidden');
        fetchAndRenderAdminFleetUsersList();
    } else {
        if (tabBtnSystem) {
            tabBtnSystem.className = 'py-2 px-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 bg-white text-amber-900 shadow-sm';
        }
        if (tabBtnUsers) {
            tabBtnUsers.className = 'py-2 px-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 text-amber-800/75 hover:text-amber-950';
        }
        panelUsers?.classList.add('hidden');
        panelSystem?.classList.remove('hidden');
    }
}

document.getElementById('btnAdminTabSystem')?.addEventListener('click', (e) => {
    e.stopPropagation();
    switchAdminSettingsTab('system');
});

document.getElementById('btnAdminTabUsers')?.addEventListener('click', (e) => {
    e.stopPropagation();
    switchAdminSettingsTab('users');
});

function syncAdminGateStatusBadgeUI(requireApproval) {
    const badgeEl = document.getElementById('adminGateStatusBadge');
    const checkboxEl = document.getElementById('adminRequireUserApprovalInput');
    if (checkboxEl) {
        checkboxEl.checked = Boolean(requireApproval);
    }
    if (badgeEl) {
        if (requireApproval) {
            badgeEl.className = 'text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 border border-amber-400';
            badgeEl.textContent = '🔒 需核准放行';
        } else {
            badgeEl.className = 'text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200';
            badgeEl.textContent = '🔓 自由進入';
        }
    }
}

async function saveAdminUserGateSettingsToCloud() {
    const reqApprovalEl = document.getElementById('adminRequireUserApprovalInput');
    const nextRequireApproval = Boolean(reqApprovalEl?.checked);

    systemNavConfig.requireApproval = nextRequireApproval;
    systemNavConfig.requireUserApproval = nextRequireApproval;
    syncAdminGateStatusBadgeUI(nextRequireApproval);

    try {
        localStorage.setItem('yingge_system_nav_config_v31', JSON.stringify(systemNavConfig));
    } catch (e) {}

    try {
        const nowTs = Date.now();
        const res = await fetchWithTimeout(`${SYSTEM_CONFIG_URL}?print=silent`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                requireApproval: nextRequireApproval,
                requireUserApproval: nextRequireApproval,
                updatedAt: nowTs,
                app_settings: {
                    ...normalizeSystemConfig(systemNavConfig),
                    requireApproval: nextRequireApproval,
                    requireUserApproval: nextRequireApproval,
                    updatedAt: nowTs
                }
            })
        }, 5000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        lastSystemConfigRemoteTs = String(nowTs);
        showAdminUserActionToast(
            nextRequireApproval ? '🔒 已開啟全站門禁（需核准授權才可使用）' : '🔓 已關閉全站門禁（自由進入）',
            nextRequireApproval ? 'info' : 'success'
        );
        fetchAndRenderAdminFleetUsersList();
    } catch (e) {
        alert('⚠️ 儲存門禁設定失敗，請檢查網路連線！');
    }
}

document.getElementById('adminRequireUserApprovalInput')?.addEventListener('change', () => {
    saveAdminUserGateSettingsToCloud();
});

document.getElementById('btnRefreshFleetUsers')?.addEventListener('click', (e) => {
    e.stopPropagation();
    fetchAndRenderAdminFleetUsersList(true);
});

let pendingAdminFleetUsersRefresh = false;
let adminUserToastTimer = null;

function showAdminUserActionToast(message, tone = 'info') {
    let toastEl = document.getElementById('adminUserActionToast');
    const modalBox = document.querySelector('#adminSettingsModal > div') || document.body;
    if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.id = 'adminUserActionToast';
        modalBox.appendChild(toastEl);
    }
    const toneClasses = tone === 'danger'
        ? 'bg-rose-600 text-white border-rose-400'
        : tone === 'success'
            ? 'bg-emerald-600 text-white border-emerald-400'
            : 'bg-slate-900 text-white border-slate-700';

    toastEl.className = `fixed top-16 left-1/2 -translate-x-1/2 z-[1400] px-4 py-2 rounded-xl border shadow-xl text-xs font-black tracking-wide transition-all duration-200 pointer-events-none ${toneClasses}`;
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');

    if (adminUserToastTimer) clearTimeout(adminUserToastTimer);
    adminUserToastTimer = setTimeout(() => {
        toastEl?.classList.add('hidden');
    }, 2600);
}

function normalizeFleetUserRecord(devId, u, existingUser = null) {
    const base = (existingUser && typeof existingUser === 'object') ? existingUser : {};
    const raw = (u && typeof u === 'object') ? u : {};

    // 統一優先讀取標準欄位 blocked / approved / canManageRoute / canEditCommunity / realName / lastSeen
    const isBlockedVal = raw.blocked !== undefined
        ? Boolean(raw.blocked)
        : raw.isBlocked !== undefined
            ? Boolean(raw.isBlocked)
            : Boolean(base.blocked || base.isBlocked);

    let isApprovedVal;
    if (isBlockedVal) {
        isApprovedVal = false;
    } else if (raw.approved !== undefined) {
        isApprovedVal = Boolean(raw.approved);
    } else if (raw.isApproved !== undefined) {
        isApprovedVal = Boolean(raw.isApproved);
    } else if (base.approved !== undefined) {
        isApprovedVal = Boolean(base.approved);
    } else if (base.isApproved !== undefined) {
        isApprovedVal = Boolean(base.isApproved);
    } else {
        isApprovedVal = true;
    }

    const normRoutePerm = (val) => (typeof normalizeRoutePermission === 'function')
        ? normalizeRoutePermission(val)
        : (val === true ? 2 : (Number(val) === 2 ? 2 : (Number(val) === 1 ? 1 : 0)));

    const routePermissionVal = isBlockedVal
        ? 0
        : (raw.routePermission !== undefined && raw.routePermission !== null
            ? normRoutePerm(raw.routePermission)
            : (raw.canManageRoute !== undefined
                ? normRoutePerm(raw.canManageRoute)
                : (base.routePermission !== undefined && base.routePermission !== null
                    ? normRoutePerm(base.routePermission)
                    : normRoutePerm(base.canManageRoute))));
    const canManageRouteVal = (routePermissionVal >= 2);

    const canEditVal = isBlockedVal
        ? false
        : (raw.canEditCommunity !== undefined
            ? Boolean(raw.canEditCommunity)
            : raw.canManageBuildings !== undefined
                ? Boolean(raw.canManageBuildings)
                : (base.canEditCommunity !== undefined
                    ? Boolean(base.canEditCommunity)
                    : Boolean(base.canManageBuildings)));

    const displayNameVal = String(raw.displayName || raw.name || base.displayName || '車隊隊員').trim() || '車隊隊員';
    const realNameVal = String(
        raw.realName !== undefined
            ? raw.realName
            : (raw.originalName !== undefined
                ? raw.originalName
                : (base.realName !== undefined ? base.realName : (base.originalName || '')))
    ).trim();

    const lastSeenVal = Number(
        raw.lastSeen || raw.lastActiveAt || raw.updatedAt || base.lastSeen || base.lastActiveAt || raw.createdAt || base.createdAt || 0
    );
    const createdAtVal = Number(raw.createdAt || base.createdAt || lastSeenVal || 0);
    const updatedAtVal = Number(raw.updatedAt || raw.updatedByAdminAt || base.updatedAt || lastSeenVal || 0);

    const hiddenFromRadarVal = raw.hiddenFromRadar !== undefined
        ? Boolean(raw.hiddenFromRadar)
        : (raw.hidden !== undefined ? Boolean(raw.hidden) : Boolean(base.hiddenFromRadar || base.hidden));

    const allowedFeaturesVal = normalizeUserAllowedFeatures(raw.allowedFeatures, base.allowedFeatures);

    return {
        deviceId: devId,
        displayName: displayNameVal,
        realName: realNameVal,
        originalName: realNameVal,
        approved: isApprovedVal,
        isApproved: isApprovedVal,
        blocked: isBlockedVal,
        isBlocked: isBlockedVal,
        routePermission: routePermissionVal,
        canManageRoute: canManageRouteVal,
        canEditCommunity: canEditVal,
        canManageBuildings: canEditVal,
        hiddenFromRadar: hiddenFromRadarVal,
        hidden: hiddenFromRadarVal,
        allowedFeatures: allowedFeaturesVal,
        lastSeen: lastSeenVal,
        lastActiveAt: lastSeenVal,
        createdAt: createdAtVal,
        updatedAt: updatedAtVal
    };
}

async function deleteFirebaseUserNodeStrict(url, nodeLabel, timeoutMs = 5000) {
    let res;
    try {
        res = await fetchWithTimeout(url, { method: 'DELETE' }, timeoutMs);
    } catch (netErr) {
        const reason = netErr?.name === 'AbortError' ? '連線逾時' : (netErr?.message || '網路請求失敗');
        throw new Error(`[${nodeLabel}] ${reason}`);
    }

    if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        let rawErrMsg = '';
        try {
            const errJson = await res.json();
            if (errJson && errJson.error) {
                rawErrMsg = String(errJson.error);
                errDetail += ` (${rawErrMsg})`;
            }
        } catch (_) {}
        const isPermissionDenied = res.status === 401 || res.status === 403 || /permission\s*denied/i.test(rawErrMsg);
        const readableReason = isPermissionDenied ? `Firebase 權限遭拒 ${errDetail}` : errDetail;
        throw new Error(`[${nodeLabel}] ${readableReason}`);
    }

    if (res.status !== 204) {
        try {
            const bodyData = await res.json();
            if (bodyData && typeof bodyData === 'object' && bodyData.error) {
                const rawErrMsg = String(bodyData.error);
                const isPermissionDenied = /permission\s*denied/i.test(rawErrMsg);
                throw new Error(`[${nodeLabel}] ${isPermissionDenied ? 'Firebase 權限遭拒: ' : ''}${rawErrMsg}`);
            }
        } catch (parseErr) {
            if (parseErr && String(parseErr.message || '').startsWith(`[${nodeLabel}]`)) {
                throw parseErr;
            }
        }
    }
}

function renderAdminFleetUsersCardsFromMap(mergedMap) {
    const listContainer = document.getElementById('adminUsersListContainer');
    const countSummaryEl = document.getElementById('adminUsersCountSummary');
    const pendingBadgeEl = document.getElementById('adminUsersPendingBadge');
    const now = Date.now();

    // 確保所有在 Firebase 使用者節點下的紀錄（不論權限開關為 true 或 false）皆完整顯示，絕不過濾隱藏
    const userList = Object.values(mergedMap || {}).filter(u => u && u.deviceId);

    // 與車隊雷達圖層共用同一套心跳逾時判定（isFleetHeartbeatOnline / getFleetOnlineTimeoutMs）
    const fallbackOnlineMs = (typeof getFleetOnlineTimeoutMs === 'function')
        ? getFleetOnlineTimeoutMs()
        : (3 * 60 * 1000);
    let onlineCount = 0;
    let pendingCount = 0;

    userList.forEach(u => {
        const blocked = Boolean(u.blocked !== undefined ? u.blocked : u.isBlocked);
        const approved = (u.approved !== undefined ? Boolean(u.approved) : Boolean(u.isApproved));
        const rawLastTs = Number(u.lastSeen || u.lastActiveAt || 0);
        const lastTs = (typeof getSharedFleetHeartbeatTimestamp === 'function')
            ? getSharedFleetHeartbeatTimestamp(u.deviceId, rawLastTs)
            : rawLastTs;
        u._effectiveLastTs = lastTs;
        u._unifiedStatus = (typeof formatUnifiedFleetTimeAndSleepStatus === 'function')
            ? formatUnifiedFleetTimeAndSleepStatus(lastTs, now, blocked)
            : null;
        u.isOnline = u._unifiedStatus
            ? u._unifiedStatus.isOnline
            : ((typeof isFleetHeartbeatOnline === 'function')
                ? isFleetHeartbeatOnline(lastTs, now, blocked)
                : (!blocked && lastTs > 0 && (now - lastTs <= fallbackOnlineMs)));
        if (u.isOnline) onlineCount++;
        if (!approved && !blocked) pendingCount++;
    });

    // 排序：1. 在線人員一律最上方 ➔ 2. 離線人員依最後上線時間由新到舊（同時間以 deviceId 穩定排序避免跳動）
    userList.sort((a, b) => {
        if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
        const timeDiff = Number(b._effectiveLastTs || b.lastSeen || b.lastActiveAt || 0) - Number(a._effectiveLastTs || a.lastSeen || a.lastActiveAt || 0);
        if (timeDiff !== 0) return timeDiff;
        return String(a.deviceId).localeCompare(String(b.deviceId));
    });

    if (countSummaryEl) {
        countSummaryEl.textContent = `(共 ${userList.length} 人・🟢 上線 ${onlineCount}${pendingCount > 0 ? `・⏳ 待核准 ${pendingCount}` : ''})`;
    }
    if (pendingBadgeEl) {
        if (pendingCount > 0) {
            pendingBadgeEl.textContent = String(pendingCount);
            pendingBadgeEl.classList.remove('hidden');
        } else {
            pendingBadgeEl.classList.add('hidden');
        }
    }

    if (!listContainer) return;
    listContainer.innerHTML = '';

    if (userList.length === 0) {
        listContainer.innerHTML = `
            <div class="bg-white border border-slate-200 rounded-2xl p-6 text-center text-xs font-bold text-slate-400">
                目前尚無車隊裝置連線紀錄
            </div>
        `;
        return;
    }

    // 頂部極簡表頭：左側「成員」，右側五欄緊湊單行對齊「准許」、「路線」、「社區」、「隱藏」、「功能」
    const headerRow = document.createElement('div');
    headerRow.className = 'flex items-center justify-between gap-1 px-2 py-1 text-[10px] font-black text-slate-500 border-b border-slate-200 select-none';
    headerRow.innerHTML = `
        <div class="min-w-0 flex-1">成員</div>
        <div class="flex items-center gap-0.5 flex-shrink-0">
            <span class="w-[28px] text-center">准許</span>
            <span class="w-[28px] text-center">路線</span>
            <span class="w-[28px] text-center">社區</span>
            <span class="w-[28px] text-center text-indigo-600">隱藏</span>
            <span class="w-[30px] text-center text-violet-600">功能</span>
        </div>
    `;
    listContainer.appendChild(headerRow);

    userList.forEach(user => {
        const targetDeviceId = user.deviceId;
        const isSelf = (targetDeviceId === fleetDeviceId);
        // 統一讀取與寫入完全相同的欄位（approved / blocked / routePermission / canManageRoute / canEditCommunity / hiddenFromRadar / realName）
        const isBlocked = Boolean(user.blocked !== undefined ? user.blocked : user.isBlocked);
        const isApproved = !isBlocked && (user.approved !== undefined ? Boolean(user.approved) : Boolean(user.isApproved));
        const isPending = !isApproved && !isBlocked;
        const routePermLevel = isBlocked
            ? 0
            : (typeof getUserRoutePermissionLevel === 'function'
                ? getUserRoutePermissionLevel(user)
                : (user.canManageRoute ? 2 : 0));
        const canEditCommunity = !isBlocked && Boolean(
            user.canEditCommunity !== undefined ? user.canEditCommunity : user.canManageBuildings
        );
        const isHiddenFromRadar = Boolean(user.hiddenFromRadar);
        const annotatedRealName = String(user.realName || user.originalName || '').trim();
        const displayNickname = String(user.displayName || '隊員').trim();

        const card = document.createElement('div');
        card.className = isBlocked
            ? 'bg-rose-50/90 border border-rose-300 rounded-xl px-2.5 py-1.5 shadow-sm transition-all'
            : isPending
                ? 'bg-amber-50/90 border border-amber-300 rounded-xl px-2.5 py-1.5 shadow-sm transition-all'
                : 'bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 shadow-sm transition-all';

        // 與左上角在線名單共用同一套時間差與休眠判定函式，確保兩處顯示完全同步
        const unifiedStatus = user._unifiedStatus || (typeof formatUnifiedFleetTimeAndSleepStatus === 'function'
            ? formatUnifiedFleetTimeAndSleepStatus(user._effectiveLastTs || user.lastSeen || user.lastActiveAt || 0, now, isBlocked)
            : null);
        const isStaleSleep = Boolean(unifiedStatus && unifiedStatus.isStale);
        const compactTimeLabel = unifiedStatus ? unifiedStatus.label : (user.isOnline ? '在線' : '無紀錄');

        // 主緊湊橫列（左雙行小字 ＋ 右三開關，高度約 52px）
        const mainRow = document.createElement('div');
        mainRow.className = 'flex items-center justify-between gap-2 min-h-[40px]';

        // 左側：雙行緊湊小字
        const leftCol = document.createElement('div');
        leftCol.className = 'min-w-0 flex-1 flex flex-col justify-center gap-0.5';

        const statusDot = unifiedStatus ? unifiedStatus.statusDot : (user.isOnline ? '🟢' : '⚪');
        const primaryName = annotatedRealName || displayNickname;
        const nicknameSuffixHtml = (annotatedRealName && displayNickname && displayNickname !== annotatedRealName)
            ? `<span class="text-[10px] font-bold text-slate-400 truncate">(${escapeHtmlSafe(displayNickname)})</span>`
            : '';
        const selfBadgeHtml = isSelf
            ? `<span class="px-1 py-0 rounded text-[9px] font-black bg-indigo-100 text-indigo-700 leading-tight flex-shrink-0">本機</span>`
            : '';
        const hiddenBadgeHtml = isHiddenFromRadar
            ? `<span class="px-1 py-0 rounded text-[9px] font-black bg-slate-200 text-slate-700 leading-tight flex-shrink-0" title="已對其他隊員隱藏雷達位置">👻</span>`
            : '';

        const line1 = document.createElement('div');
        line1.className = 'flex items-center gap-1 min-w-0 leading-tight';
        line1.innerHTML = `
            <span class="text-[10px] leading-none flex-shrink-0">${statusDot}</span>
            <span class="text-xs font-black text-slate-900 truncate">${escapeHtmlSafe(primaryName)}</span>
            ${nicknameSuffixHtml}
            ${selfBadgeHtml}
            ${hiddenBadgeHtml}
        `;

        const line2 = document.createElement('div');
        line2.className = 'flex items-center gap-1.5 text-[10px] font-bold text-slate-400 leading-tight flex-wrap';

        const timeSpan = document.createElement('span');
        timeSpan.className = isBlocked
            ? 'text-rose-500 font-black'
            : (user.isOnline
                ? (isStaleSleep ? 'text-amber-600 font-black' : 'text-emerald-600 font-black')
                : 'text-slate-400');
        timeSpan.textContent = isBlocked ? `${compactTimeLabel}·已封鎖` : compactTimeLabel;

        const dotSep1 = document.createElement('span');
        dotSep1.className = 'text-slate-300';
        dotSep1.textContent = '·';

        const editOrigNameBtn = document.createElement('button');
        editOrigNameBtn.type = 'button';
        editOrigNameBtn.className = 'text-amber-700 hover:text-amber-900 font-black active:scale-95 transition cursor-pointer';
        editOrigNameBtn.textContent = '✏️ 改原名';

        const dotSep2 = document.createElement('span');
        dotSep2.className = 'text-slate-300';
        dotSep2.textContent = '·';

        const deleteRecordBtn = document.createElement('button');
        deleteRecordBtn.type = 'button';
        deleteRecordBtn.className = 'text-rose-500 hover:text-rose-700 font-black active:scale-95 transition cursor-pointer';
        deleteRecordBtn.textContent = '🗑️ 刪除';

        line2.appendChild(timeSpan);
        line2.appendChild(dotSep1);
        line2.appendChild(editOrigNameBtn);
        line2.appendChild(dotSep2);
        line2.appendChild(deleteRecordBtn);

        leftCol.appendChild(line1);
        leftCol.appendChild(line2);

        // 右側：4 顆迷你切換開關 ＋ 第 5 欄「功能」單行並排（五欄齊平，確保 360px 窄螢幕絕不換行溢出）
        const rightToggles = document.createElement('div');
        rightToggles.className = 'flex items-center gap-0.5 flex-shrink-0';

        // 開關 1：「准許（准許使用／封鎖）」(控制 approved，同步 blocked: !approved)
        const accessCell = document.createElement('div');
        accessCell.className = 'w-[28px] flex items-center justify-center';
        const accessSwitchBtn = document.createElement('button');
        accessSwitchBtn.type = 'button';
        accessSwitchBtn.title = '准許使用／封鎖';
        accessSwitchBtn.setAttribute('role', 'switch');
        accessSwitchBtn.setAttribute('aria-checked', isApproved ? 'true' : 'false');
        accessSwitchBtn.className = `admin-user-toggle-switch ${isApproved ? 'is-on' : 'is-off'}`;
        accessSwitchBtn.style.transform = 'scale(0.58)';
        accessSwitchBtn.innerHTML = `<span class="admin-user-toggle-knob"></span>`;

        const handleToggleApprovedAccess = async (e) => {
            e.stopPropagation();
            if (accessSwitchBtn.disabled) return;
            accessSwitchBtn.disabled = true;
            try { navigator.vibrate?.(30); } catch (err) {}

            const nextApproved = !isApproved;
            if (nextApproved) {
                const ok = await updateCloudFleetUserFields(targetDeviceId, {
                    approved: true,
                    isApproved: true,
                    blocked: false,
                    isBlocked: false
                });
                if (ok) {
                    showAdminUserActionToast(`✅ 已開啟「${annotatedRealName || user.displayName}」准許使用`, 'success');
                }
            } else {
                // 關閉准許使用 -> 封鎖停用，並同步關閉路線管理與社區標註權限
                const ok = await updateCloudFleetUserFields(targetDeviceId, {
                    approved: false,
                    isApproved: false,
                    blocked: true,
                    isBlocked: true,
                    routePermission: 0,
                    canManageRoute: false,
                    canEditCommunity: false,
                    canManageBuildings: false
                });
                if (ok) {
                    fetchWithTimeout(`${LIVE_FLEET_BASE_URL}/${encodeURIComponent(targetDeviceId)}.json`, {
                        method: 'DELETE'
                    }, 4000).catch(() => {});
                    showAdminUserActionToast(`⛔ 已封鎖「${annotatedRealName || user.displayName}」並暫停使用權限`, 'danger');
                }
            }
        };
        accessSwitchBtn.addEventListener('click', handleToggleApprovedAccess);
        accessCell.appendChild(accessSwitchBtn);

        // 開關 2：「路線（三段式：0 灰一般隊員 → 1 黃路線編輯員 → 2 綠授權管理者）」(同步寫入 routePermission 與 canManageRoute)
        const routeCell = document.createElement('div');
        routeCell.className = 'w-[28px] flex items-center justify-center';
        const routeSwitchBtn = document.createElement('button');
        routeSwitchBtn.type = 'button';
        const routeLevelMeta = routePermLevel === 2
            ? { cls: 'is-on', label: '授權路線管理者（完整編輯／直發正式庫／審核／刪除）', short: '管理' }
            : (routePermLevel === 1
                ? { cls: 'is-mid', label: '路線編輯員（可編輯本機路線／僅可上傳待審區）', short: '編輯' }
                : { cls: 'is-off', label: '一般隊員（僅瀏覽與導航）', short: '唯讀' });
        routeSwitchBtn.title = `路線權限：${routeLevelMeta.label}（點擊切換下一段）`;
        routeSwitchBtn.setAttribute('role', 'slider');
        routeSwitchBtn.setAttribute('aria-label', `路線權限：${routeLevelMeta.short}`);
        routeSwitchBtn.setAttribute('aria-valuemin', '0');
        routeSwitchBtn.setAttribute('aria-valuemax', '2');
        routeSwitchBtn.setAttribute('aria-valuenow', String(routePermLevel));
        routeSwitchBtn.setAttribute('aria-valuetext', routeLevelMeta.label);
        routeSwitchBtn.className = `admin-user-toggle-switch ${routeLevelMeta.cls}`;
        routeSwitchBtn.style.transform = 'scale(0.58)';
        routeSwitchBtn.innerHTML = `<span class="admin-user-toggle-knob"></span>`;

        const handleToggleRouteManagerAuth = async (e) => {
            e.stopPropagation();
            if (routeSwitchBtn.disabled) return;
            routeSwitchBtn.disabled = true;
            try { navigator.vibrate?.(25); } catch (err) {}

            // 三段式循環：0（灰）→ 1（黃）→ 2（綠）→ 0（灰）
            const nextRouteLevel = (routePermLevel + 1) % 3;
            const patchPayload = {
                routePermission: nextRouteLevel,
                canManageRoute: nextRouteLevel >= 2,
                updatedAt: Date.now()
            };
            // 若升階為路線編輯員(1)或授權管理者(2)時該帳號原本被封鎖或未核准，一併設為准許使用
            if (nextRouteLevel > 0 && (!isApproved || isBlocked)) {
                patchPayload.approved = true;
                patchPayload.isApproved = true;
                patchPayload.blocked = false;
                patchPayload.isBlocked = false;
            }

            const ok = await updateCloudFleetUserFields(targetDeviceId, patchPayload);
            if (ok) {
                const targetName = annotatedRealName || user.displayName;
                if (nextRouteLevel === 1) {
                    showAdminUserActionToast(`✏️ 已設「${targetName}」為路線編輯員（黃：可編輯／上傳待審區）`, 'info');
                } else if (nextRouteLevel === 2) {
                    showAdminUserActionToast(`🛡️ 已授權「${targetName}」授權路線管理者（綠：完整權限）`, 'success');
                } else {
                    showAdminUserActionToast(`🔒 已將「${targetName}」切回一般隊員（灰：僅瀏覽導航）`, 'info');
                }
            }
        };
        routeSwitchBtn.addEventListener('click', handleToggleRouteManagerAuth);
        routeCell.appendChild(routeSwitchBtn);

        // 開關 3：「社區（僅社區標註）」(控制 canEditCommunity)
        const bldgCell = document.createElement('div');
        bldgCell.className = 'w-[28px] flex items-center justify-center';
        const toggleSwitchBtn = document.createElement('button');
        toggleSwitchBtn.type = 'button';
        toggleSwitchBtn.title = '僅社區標註';
        toggleSwitchBtn.setAttribute('role', 'switch');
        toggleSwitchBtn.setAttribute('aria-checked', canEditCommunity ? 'true' : 'false');
        toggleSwitchBtn.className = `admin-user-toggle-switch ${canEditCommunity ? 'is-on' : 'is-off'}`;
        toggleSwitchBtn.style.transform = 'scale(0.58)';
        toggleSwitchBtn.innerHTML = `<span class="admin-user-toggle-knob"></span>`;

        const handleToggleCommunityAuth = async (e) => {
            e.stopPropagation();
            if (toggleSwitchBtn.disabled) return;
            toggleSwitchBtn.disabled = true;
            try { navigator.vibrate?.(25); } catch (err) {}

            const nextState = !canEditCommunity;
            const patchPayload = {
                canEditCommunity: Boolean(nextState),
                canManageBuildings: Boolean(nextState),
                updatedAt: Date.now()
            };
            // 若開啟社區標註授權時該帳號原本被封鎖或未核准，一併解除封鎖並設為已核准
            if (nextState && (!isApproved || isBlocked)) {
                patchPayload.blocked = false;
                patchPayload.isBlocked = false;
                patchPayload.approved = true;
                patchPayload.isApproved = true;
            }

            const ok = await updateCloudFleetUserFields(targetDeviceId, patchPayload);
            if (ok) {
                showAdminUserActionToast(
                    nextState
                        ? `✅ 已開啟「${annotatedRealName || user.displayName}」僅社區標註授權`
                        : `🔒 已關閉「${annotatedRealName || user.displayName}」僅社區標註開關`,
                    nextState ? 'success' : 'info'
                );
            }
        };
        toggleSwitchBtn.addEventListener('click', handleToggleCommunityAuth);
        bldgCell.appendChild(toggleSwitchBtn);

        // 開關 4：「隱藏（隱身雷達）」(控制 hiddenFromRadar，對他人完全隱藏車標與在線統計，自身操作與管理員列表不受影響)
        const hiddenCell = document.createElement('div');
        hiddenCell.className = 'w-[28px] flex items-center justify-center';
        const hiddenSwitchBtn = document.createElement('button');
        hiddenSwitchBtn.type = 'button';
        hiddenSwitchBtn.title = '隱身雷達（對其他隊員隱藏車標與上線狀態）';
        hiddenSwitchBtn.setAttribute('role', 'switch');
        hiddenSwitchBtn.setAttribute('aria-checked', isHiddenFromRadar ? 'true' : 'false');
        hiddenSwitchBtn.className = `admin-user-toggle-switch ${isHiddenFromRadar ? 'is-on' : 'is-off'}`;
        hiddenSwitchBtn.style.transform = 'scale(0.58)';
        hiddenSwitchBtn.innerHTML = `<span class="admin-user-toggle-knob"></span>`;

        const handleToggleHiddenFromRadar = async (e) => {
            e.stopPropagation();
            if (hiddenSwitchBtn.disabled) return;
            hiddenSwitchBtn.disabled = true;
            try { navigator.vibrate?.(25); } catch (err) {}

            const nextHidden = !isHiddenFromRadar;
            const ok = await updateCloudFleetUserFields(targetDeviceId, {
                hiddenFromRadar: Boolean(nextHidden),
                updatedAt: Date.now()
            });
            if (ok) {
                showAdminUserActionToast(
                    nextHidden
                        ? `👻 已開啟「${annotatedRealName || user.displayName}」雷達隱身（對他人不可見）`
                        : `👁️ 已關閉「${annotatedRealName || user.displayName}」雷達隱身（恢復顯示）`,
                    nextHidden ? 'info' : 'success'
                );
            }
        };
        hiddenSwitchBtn.addEventListener('click', handleToggleHiddenFromRadar);
        hiddenCell.appendChild(hiddenSwitchBtn);

        // 第 5 欄：「功能（個別功能白名單勾選）」
        const userAllowedFeatures = normalizeUserAllowedFeatures(user.allowedFeatures);
        const enabledFeatureCount = USER_FEATURE_PERMISSION_ITEMS.reduce((acc, item) => acc + (userAllowedFeatures[item.key] ? 1 : 0), 0);
        const allFeaturesEnabled = enabledFeatureCount === USER_FEATURE_PERMISSION_ITEMS.length;
        const featureCell = document.createElement('div');
        featureCell.className = 'w-[30px] flex items-center justify-center';
        const featureBtn = document.createElement('button');
        featureBtn.type = 'button';
        featureBtn.title = `個別功能白名單設定（目前開放 ${enabledFeatureCount}/${USER_FEATURE_PERMISSION_ITEMS.length} 項）`;
        featureBtn.className = allFeaturesEnabled
            ? 'w-[28px] h-[22px] rounded-lg bg-violet-50 hover:bg-violet-100 border border-violet-300 text-violet-700 text-[10px] font-black flex items-center justify-center active:scale-90 transition-all leading-none'
            : 'w-[28px] h-[22px] rounded-lg bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-900 text-[9px] font-black flex items-center justify-center active:scale-90 transition-all leading-none';
        featureBtn.textContent = allFeaturesEnabled ? '⚙️' : `${enabledFeatureCount}/${USER_FEATURE_PERMISSION_ITEMS.length}`;
        featureBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openAdminUserFeaturesModal(user);
        });
        featureCell.appendChild(featureBtn);

        rightToggles.appendChild(accessCell);
        rightToggles.appendChild(routeCell);
        rightToggles.appendChild(bldgCell);
        rightToggles.appendChild(hiddenCell);
        rightToggles.appendChild(featureCell);

        mainRow.appendChild(leftCol);
        mainRow.appendChild(rightToggles);
        card.appendChild(mainRow);

        // 內嵌單向原名編輯列（預設隱藏，點擊「✏️ 改原名」展開，修改 realName / originalName）
        const inlineOrigEditRow = document.createElement('div');
        inlineOrigEditRow.className = 'hidden mt-1.5 bg-amber-50/90 border border-amber-300 rounded-lg p-1.5 space-y-1';
        inlineOrigEditRow.innerHTML = `
            <div class="text-[10px] font-black text-amber-900">✏️ 標註「${escapeHtmlSafe(displayNickname)}」原名（僅開發者可見）：</div>
            <div class="flex items-center gap-1.5">
                <input type="text" class="admin-inline-orig-input flex-1 min-w-0 bg-white border border-amber-300 rounded-lg px-2 py-1 text-xs font-black text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500" placeholder="輸入原名備註（如：阿翔）" value="${escapeHtmlSafe(annotatedRealName || displayNickname || '')}">
                <button type="button" class="admin-inline-orig-save bg-amber-600 hover:bg-amber-700 text-white font-black text-[11px] px-2.5 py-1 rounded-lg shadow active:scale-95 whitespace-nowrap">儲存</button>
                <button type="button" class="admin-inline-orig-cancel bg-white hover:bg-slate-100 text-slate-600 border border-slate-300 font-bold text-[11px] px-2 py-1 rounded-lg active:scale-95 whitespace-nowrap">取消</button>
            </div>
        `;
        card.appendChild(inlineOrigEditRow);

        const origInputEl = inlineOrigEditRow.querySelector('.admin-inline-orig-input');
        const origSaveBtn = inlineOrigEditRow.querySelector('.admin-inline-orig-save');
        const origCancelBtn = inlineOrigEditRow.querySelector('.admin-inline-orig-cancel');

        origSaveBtn?.addEventListener('click', async (e) => {
            e.stopPropagation();
            const cleanOrig = (origInputEl?.value || '').trim();
            origSaveBtn.disabled = true;
            const ok = await updateCloudFleetUserFields(targetDeviceId, {
                realName: cleanOrig,
                originalName: cleanOrig
            });
            if (ok) {
                showAdminUserActionToast(cleanOrig ? `🏷️ 已標註原名：${cleanOrig}` : '🏷️ 已清除原名標註', 'success');
            }
        });

        origCancelBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            inlineOrigEditRow.classList.add('hidden');
        });

        editOrigNameBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isHidden = inlineOrigEditRow.classList.contains('hidden');
            if (isHidden) {
                inlineOrigEditRow.classList.remove('hidden');
                setTimeout(() => {
                    origInputEl?.focus();
                    origInputEl?.select();
                }, 50);
            } else {
                inlineOrigEditRow.classList.add('hidden');
            }
        });

        // 刪除紀錄前必須輸入開發者密碼驗證，防止誤刪
        deleteRecordBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (deleteRecordBtn.disabled) return;
            const targetLabel = annotatedRealName || displayNickname;
            const enteredPwd = window.prompt(`⚠️ 確定要刪除「${targetLabel}」的使用者紀錄嗎？\n請輸入開發者密碼驗證以防誤刪：`);
            if (enteredPwd === null) return;
            if (String(enteredPwd).trim() !== ADMIN_SETTINGS_PASSWORD) {
                alert('❌ 開發者密碼錯誤，已中止刪除操作！');
                showAdminUserActionToast('❌ 密碼錯誤，未刪除紀錄', 'danger');
                return;
            }

            deleteRecordBtn.disabled = true;
            deleteRecordBtn.textContent = '刪除中...';
            const encodedTargetId = encodeURIComponent(targetDeviceId);
            const onlineRosterBaseUrl = (typeof ONLINE_ROSTER_BASE_URL === 'string' && ONLINE_ROSTER_BASE_URL)
                ? ONLINE_ROSTER_BASE_URL
                : `${FIREBASE_BASE_URL}/online_roster`;

            try {
                // 等待 Firebase 所有相關使用者節點（system_config/users、live_fleet、online_roster）皆確認刪除成功
                const deleteTargets = [
                    { url: `${FLEET_USERS_BASE_URL}/${encodedTargetId}.json`, label: 'system_config/users' },
                    { url: `${LIVE_FLEET_BASE_URL}/${encodedTargetId}.json`, label: 'live_fleet' },
                    { url: `${onlineRosterBaseUrl}/${encodedTargetId}.json`, label: 'online_roster' }
                ];
                const deleteResults = await Promise.allSettled(
                    deleteTargets.map(t => deleteFirebaseUserNodeStrict(t.url, t.label, 5000))
                );
                const failedErrors = deleteResults
                    .filter(r => r.status === 'rejected')
                    .map(r => r.reason?.message || String(r.reason || '未知錯誤'));
                if (failedErrors.length > 0) {
                    throw new Error(failedErrors.join('；'));
                }

                // 確認所有雲端節點皆已成功刪除後，才移除本機快取、畫面清單並顯示「已刪除」提示
                delete allCloudFleetUsersMap[targetDeviceId];
                if (window.latestOnlineRosterCache && Object.prototype.hasOwnProperty.call(window.latestOnlineRosterCache, targetDeviceId)) {
                    delete window.latestOnlineRosterCache[targetDeviceId];
                }
                if (typeof onlineFleetMembersList !== 'undefined' && Array.isArray(onlineFleetMembersList)) {
                    onlineFleetMembersList = onlineFleetMembersList.filter(m => m && m.devId !== targetDeviceId);
                }
                if (typeof fleetLayerGroup !== 'undefined' && fleetLayerGroup && fleetLayerGroup[targetDeviceId]) {
                    try { fleetLayerGroup[targetDeviceId]?.marker?.remove(); } catch (_) {}
                    delete fleetLayerGroup[targetDeviceId];
                }
                saveCloudUsersToLocalCache(allCloudFleetUsersMap);
                renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap);
                if (typeof pruneOfflineFleetMarkers === 'function') {
                    pruneOfflineFleetMarkers(Date.now());
                }
                if (typeof renderOnlineFleetListUI === 'function') {
                    renderOnlineFleetListUI();
                }

                showAdminUserActionToast(`🗑️ 已刪除「${targetLabel}」的使用者紀錄`, 'info');
                await fetchAndRenderAdminFleetUsersList(true);
            } catch (err) {
                deleteRecordBtn.disabled = false;
                deleteRecordBtn.textContent = '🗑️ 刪除';
                const errMsg = err?.message || '網路異常或 Firebase 權限遭拒';
                console.error('[AdminUsers] 刪除使用者紀錄失敗:', err);
                showAdminUserActionToast(`❌ 刪除失敗：${errMsg}`, 'danger');
                alert(`❌ 刪除「${targetLabel}」的使用者紀錄失敗！\n原因：${errMsg}\n\n（未從清單移除，請檢查 Firebase 資料庫權限規則或網路連線後重試）`);
            }
        });

        listContainer.appendChild(card);
    });
}

const STORAGE_KEY_CLOUD_USERS_CACHE = 'yingge_cloud_users_cache_v1';
const CLOUD_USERS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 分鐘本機快取冷卻，避免每次開頁／重連重複下載 9.9 kB users.json
let lastCloudUsersFetchAt = 0;
let lastCloudUsersShallowCount = -1;

function loadCloudUsersFromLocalCache() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_CLOUD_USERS_CACHE);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.users || typeof parsed.users !== 'object') return null;
        return parsed;
    } catch (e) {
        return null;
    }
}

function saveCloudUsersToLocalCache(usersMap) {
    try {
        if (!usersMap || typeof usersMap !== 'object') return;
        const count = Object.keys(usersMap).length;
        const now = Date.now();
        lastCloudUsersFetchAt = now;
        lastCloudUsersShallowCount = count;
        localStorage.setItem(STORAGE_KEY_CLOUD_USERS_CACHE, JSON.stringify({
            savedAt: now,
            count,
            users: usersMap
        }));
    } catch (e) {}
}

async function fetchAndRenderAdminFleetUsersList(forceRefresh = false) {
    if (isFetchingAdminFleetUsers) {
        pendingAdminFleetUsersRefresh = true;
        return;
    }
    isFetchingAdminFleetUsers = true;

    try {
        // 優先讀取 localStorage 本機快取（30 分鐘冷卻，且可透過 ?shallow=true 比對成員數量；僅於管理員主動重整、過期或成員數異動時重抓 users.json）
        const cachedObj = loadCloudUsersFromLocalCache();
        if (cachedObj && Object.keys(allCloudFleetUsersMap || {}).length === 0) {
            allCloudFleetUsersMap = cachedObj.users;
            lastCloudUsersFetchAt = Number(cachedObj.savedAt || 0);
            lastCloudUsersShallowCount = Number(cachedObj.count ?? Object.keys(cachedObj.users).length);
        }

        const nowCheck = Date.now();
        const isCacheFresh = Boolean(
            cachedObj &&
            lastCloudUsersFetchAt > 0 &&
            (nowCheck - lastCloudUsersFetchAt < CLOUD_USERS_CACHE_TTL_MS)
        );
        if (!forceRefresh && isCacheFresh) {
            let memberCountChanged = false;
            if (navigator.onLine) {
                const shallowRes = await fetchWithTimeout(`${FLEET_USERS_ALL_URL}?shallow=true`, { cache: 'no-store' }, 4000).catch(() => null);
                if (shallowRes && shallowRes.ok) {
                    const shallowData = await shallowRes.json();
                    const remoteCount = (shallowData && typeof shallowData === 'object') ? Object.keys(shallowData).length : 0;
                    if (remoteCount !== lastCloudUsersShallowCount) {
                        memberCountChanged = true;
                    }
                }
            }
            if (!memberCountChanged) {
                renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap || {});
                return;
            }
        }

        // 省流模式（雷達關閉）時不額外拉取 live_fleet，改直接共用記憶體快取的 online_roster 時間戳記；雷達開啟時維持原樣讀取
        const isRadarPowerSaveMode = (typeof systemNavConfig !== 'undefined' && systemNavConfig.enableFleetRadar === false);
        const [usersRes, liveRes] = await Promise.all([
            fetchWithTimeout(FLEET_USERS_ALL_URL, { cache: 'no-store' }, 5000).catch(() => null),
            isRadarPowerSaveMode
                ? Promise.resolve(null)
                : fetchWithTimeout(LIVE_FLEET_ALL_URL, { cache: 'no-store' }, 5000).catch(() => null)
        ]);

        const rawUsers = (usersRes && usersRes.ok) ? (await usersRes.json() || {}) : {};
        const rawLive = isRadarPowerSaveMode
            ? (window.latestOnlineRosterCache || {})
            : ((liveRes && liveRes.ok) ? (await liveRes.json() || {}) : {});
        const now = Date.now();

        const mergedMap = {};

        // 1. 先載入 Firebase system_config/users 節點中的所有使用者（嚴格以資料庫回傳的 canManageRoute / canEditCommunity / approved / realName 為準）
        if (rawUsers && typeof rawUsers === 'object') {
            Object.entries(rawUsers).forEach(([devId, u]) => {
                if (!devId || !u || typeof u !== 'object') return;
                mergedMap[devId] = normalizeFleetUserRecord(devId, u, null);
            });
        }

        // 2. 合併 live_fleet 中的線上裝置：若已在 system_config/users 中則只更新活躍時間（保留資料庫中的權限與原名）
        if (rawLive && typeof rawLive === 'object') {
            Object.entries(rawLive).forEach(([devId, liveInfo]) => {
                if (!devId || !liveInfo || typeof liveInfo !== 'object') return;
                const liveTs = Number(liveInfo.updatedAt || 0);
                const liveName = String(liveInfo.name || '車隊隊員').trim();
                if (mergedMap[devId]) {
                    if (liveTs > mergedMap[devId].lastSeen) {
                        mergedMap[devId].lastSeen = liveTs;
                        mergedMap[devId].lastActiveAt = liveTs;
                    }
                    if (liveName && (!mergedMap[devId].displayName || mergedMap[devId].displayName === '未命名隊員' || mergedMap[devId].displayName === '車隊隊員')) {
                        mergedMap[devId].displayName = liveName;
                    }
                    const hasRawRoutePerm = rawUsers?.[devId]?.routePermission !== undefined || rawUsers?.[devId]?.canManageRoute !== undefined;
                    if (!hasRawRoutePerm && (liveInfo.routePermission !== undefined || liveInfo.canManageRoute !== undefined)) {
                        const liveRouteLvl = mergedMap[devId].blocked
                            ? 0
                            : (typeof getUserRoutePermissionLevel === 'function' ? getUserRoutePermissionLevel(liveInfo) : (liveInfo.canManageRoute ? 2 : 0));
                        mergedMap[devId].routePermission = liveRouteLvl;
                        mergedMap[devId].canManageRoute = (liveRouteLvl >= 2);
                    }
                    if (liveInfo.canEditCommunity !== undefined && rawUsers?.[devId]?.canEditCommunity === undefined) {
                        const canEditFromLive = !mergedMap[devId].blocked && Boolean(liveInfo.canEditCommunity);
                        mergedMap[devId].canEditCommunity = canEditFromLive;
                        mergedMap[devId].canManageBuildings = canEditFromLive;
                    }
                } else {
                    const liveRouteLvl = (typeof getUserRoutePermissionLevel === 'function')
                        ? getUserRoutePermissionLevel(liveInfo)
                        : (liveInfo.canManageRoute ? 2 : 0);
                    const liveCanEdit = Boolean(liveInfo.canEditCommunity !== undefined ? liveInfo.canEditCommunity : liveInfo.canManageBuildings);
                    const liveBlocked = Boolean(liveInfo.blocked !== undefined ? liveInfo.blocked : liveInfo.isBlocked);
                    const liveApproved = liveBlocked ? false : (liveInfo.approved !== undefined ? Boolean(liveInfo.approved) : (liveInfo.isApproved !== undefined ? Boolean(liveInfo.isApproved) : true));
                    const liveRealName = String(liveInfo.realName || liveInfo.originalName || '').trim();
                    mergedMap[devId] = normalizeFleetUserRecord(devId, {
                        displayName: liveName || '車隊隊員',
                        realName: liveRealName,
                        originalName: liveRealName,
                        approved: liveApproved,
                        isApproved: liveApproved,
                        blocked: liveBlocked,
                        isBlocked: liveBlocked,
                        routePermission: liveBlocked ? 0 : liveRouteLvl,
                        canManageRoute: liveBlocked ? false : (liveRouteLvl >= 2),
                        canEditCommunity: liveBlocked ? false : liveCanEdit,
                        canManageBuildings: liveBlocked ? false : liveCanEdit,
                        lastSeen: liveTs || now,
                        lastActiveAt: liveTs || now,
                        createdAt: liveTs || now,
                        updatedAt: liveTs || now
                    }, null);

                    // 自動將新發現的線上裝置寫入 system_config/users/{devId} 建檔持久化
                    fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(devId)}.json?print=silent`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(mergedMap[devId])
                    }, 4000).catch(() => {});
                }
            });
        }

        allCloudFleetUsersMap = mergedMap;
        saveCloudUsersToLocalCache(mergedMap);
        // 若現有已設定「隱藏」之成員尚未同步至 system_config/app_settings.hiddenRadarDeviceIds，自動補同步供全體裝置（GAS／Firebase）過濾
        const syncedHiddenIds = Object.values(mergedMap || {})
            .filter(u => u && u.deviceId && (u.hiddenFromRadar === true || u.hidden === true))
            .map(u => String(u.deviceId).trim())
            .filter(Boolean)
            .sort();
        const prevHiddenIds = (typeof systemNavConfig === 'object' && Array.isArray(systemNavConfig.hiddenRadarDeviceIds))
            ? [...systemNavConfig.hiddenRadarDeviceIds].map(id => String(id || '').trim()).filter(Boolean).sort()
            : [];
        if (syncedHiddenIds.join(',') !== prevHiddenIds.join(',')) {
            if (typeof systemNavConfig === 'object' && systemNavConfig) {
                systemNavConfig.hiddenRadarDeviceIds = syncedHiddenIds;
                try {
                    localStorage.setItem('yingge_system_nav_config_v31', JSON.stringify(systemNavConfig));
                } catch (_) {}
            }
            fetchWithTimeout(`${SYSTEM_APP_SETTINGS_URL}?print=silent`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    hiddenRadarDeviceIds: syncedHiddenIds,
                    updatedAt: Date.now()
                })
            }, 4000).catch(() => {});
            if (typeof pruneOfflineFleetMarkers === 'function') {
                pruneOfflineFleetMarkers(Date.now());
            }
            if (typeof renderOnlineFleetListUI === 'function') {
                renderOnlineFleetListUI();
            }
        }
        if (fleetDeviceId && mergedMap[fleetDeviceId]) {
            myCloudUserProfile = mergedMap[fleetDeviceId];
            syncAdminCurrentRoleBadgeUI();
            syncRoutePermissionControlsUI();
        }

        renderAdminFleetUsersCardsFromMap(mergedMap);
    } finally {
        isFetchingAdminFleetUsers = false;
        if (pendingAdminFleetUsersRefresh) {
            pendingAdminFleetUsersRefresh = false;
            fetchAndRenderAdminFleetUsersList();
        }
    }
}

function escapeHtmlSafe(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function updateCloudFleetUserFields(targetDeviceId, patchFields) {
    if (!targetDeviceId || !patchFields || typeof patchFields !== 'object') return false;
    const now = Date.now();
    // 備份修改前的完整紀錄，若 Firebase 寫入失敗或遭拒時可精準還原開關狀態
    const previousRecord = allCloudFleetUsersMap[targetDeviceId]
        ? { ...allCloudFleetUsersMap[targetDeviceId] }
        : null;
    const existingRecord = previousRecord || {};

    // 建立局部更新欄位，同時保留既有 displayName / realName / lastSeen，並寫入明確的權限欄位與 updatedAt
    const syncedPatch = {
        ...(existingRecord.displayName ? { displayName: existingRecord.displayName } : {}),
        ...(existingRecord.realName !== undefined ? { realName: existingRecord.realName, originalName: existingRecord.realName } : {}),
        ...(existingRecord.lastSeen ? { lastSeen: existingRecord.lastSeen, lastActiveAt: existingRecord.lastSeen } : {}),
        ...(existingRecord.createdAt ? { createdAt: existingRecord.createdAt } : {}),
        ...patchFields,
        updatedAt: now,
        updatedByAdminAt: now
    };

    // 統一讀寫欄位名稱（realName <-> originalName、canManageRoute、canEditCommunity <-> canManageBuildings、approved <-> isApproved、blocked <-> isBlocked）
    if (patchFields.realName !== undefined || patchFields.originalName !== undefined) {
        const nameVal = String(patchFields.realName !== undefined ? patchFields.realName : patchFields.originalName).trim();
        syncedPatch.realName = nameVal;
        syncedPatch.originalName = nameVal;
    }
    if (patchFields.routePermission !== undefined || patchFields.canManageRoute !== undefined) {
        const rawPerm = (patchFields.routePermission !== undefined) ? patchFields.routePermission : patchFields.canManageRoute;
        const normLvl = (typeof normalizeRoutePermission === 'function')
            ? normalizeRoutePermission(rawPerm)
            : (rawPerm === true ? 2 : (Number(rawPerm) === 2 ? 2 : (Number(rawPerm) === 1 ? 1 : 0)));
        syncedPatch.routePermission = normLvl;
        syncedPatch.canManageRoute = (normLvl >= 2);
    }
    if (patchFields.canEditCommunity !== undefined || patchFields.canManageBuildings !== undefined) {
        const val = Boolean(patchFields.canEditCommunity !== undefined ? patchFields.canEditCommunity : patchFields.canManageBuildings);
        syncedPatch.canEditCommunity = val;
        syncedPatch.canManageBuildings = val;
    }
    if (patchFields.approved !== undefined || patchFields.isApproved !== undefined) {
        const val = Boolean(patchFields.approved !== undefined ? patchFields.approved : patchFields.isApproved);
        syncedPatch.approved = val;
        syncedPatch.isApproved = val;
    }
    if (patchFields.blocked !== undefined || patchFields.isBlocked !== undefined) {
        const val = Boolean(patchFields.blocked !== undefined ? patchFields.blocked : patchFields.isBlocked);
        syncedPatch.blocked = val;
        syncedPatch.isBlocked = val;
    }
    if (patchFields.hiddenFromRadar !== undefined || patchFields.hidden !== undefined) {
        const hiddenVal = Boolean(patchFields.hiddenFromRadar !== undefined ? patchFields.hiddenFromRadar : patchFields.hidden);
        syncedPatch.hiddenFromRadar = hiddenVal;
        syncedPatch.hidden = hiddenVal;
    }
    if (patchFields.allowedFeatures !== undefined) {
        syncedPatch.allowedFeatures = normalizeUserAllowedFeatures(patchFields.allowedFeatures, existingRecord.allowedFeatures);
    }

    // 1. 先更新前端 UI 狀態讓滑動開關流暢切換
    allCloudFleetUsersMap[targetDeviceId] = normalizeFleetUserRecord(targetDeviceId, syncedPatch, existingRecord);
    if (targetDeviceId === fleetDeviceId) {
        myCloudUserProfile = allCloudFleetUsersMap[targetDeviceId];
        syncAdminCurrentRoleBadgeUI();
        syncRoutePermissionControlsUI();
        evaluateAndRenderAccessGateOverlay();
        enforceMyAllowedFeatures();
    }
    renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap);
    if (typeof pruneOfflineFleetMarkers === 'function') {
        pruneOfflineFleetMarkers(now);
    }
    if (typeof renderOnlineFleetListUI === 'function') {
        renderOnlineFleetListUI();
    }

    // 2. 實際呼叫 Firebase PATCH (update) 寫入資料庫 system_config/users/{uid}
    try {
        const writeRes = await fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(targetDeviceId)}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(syncedPatch)
        }, 5000);

        if (!writeRes.ok) {
            let errDetail = `HTTP ${writeRes.status}`;
            try {
                const errJson = await writeRes.json();
                if (errJson && errJson.error) errDetail += ` (${errJson.error})`;
            } catch (_) {}
            throw new Error(errDetail);
        }

        const savedData = await writeRes.json();
        if (savedData && typeof savedData === 'object' && savedData.error) {
            throw new Error(savedData.error);
        }

        // 若該使用者並非封鎖狀態，一併把最新權限與隱藏狀態局部同步到 live_fleet/{uid}（若有在線節點時作為雙重備援）
        if (!syncedPatch.blocked) {
            fetchWithTimeout(`${LIVE_FLEET_BASE_URL}/${encodeURIComponent(targetDeviceId)}.json`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    routePermission: (typeof getUserRoutePermissionLevel === 'function')
                        ? getUserRoutePermissionLevel(allCloudFleetUsersMap[targetDeviceId])
                        : (allCloudFleetUsersMap[targetDeviceId].canManageRoute ? 2 : 0),
                    canManageRoute: Boolean(allCloudFleetUsersMap[targetDeviceId].canManageRoute),
                    canEditCommunity: Boolean(allCloudFleetUsersMap[targetDeviceId].canEditCommunity),
                    canManageBuildings: Boolean(allCloudFleetUsersMap[targetDeviceId].canEditCommunity),
                    approved: Boolean(allCloudFleetUsersMap[targetDeviceId].approved),
                    blocked: Boolean(allCloudFleetUsersMap[targetDeviceId].blocked),
                    hiddenFromRadar: Boolean(allCloudFleetUsersMap[targetDeviceId].hiddenFromRadar),
                    hidden: Boolean(allCloudFleetUsersMap[targetDeviceId].hiddenFromRadar),
                    ...(allCloudFleetUsersMap[targetDeviceId].realName !== undefined
                        ? { realName: allCloudFleetUsersMap[targetDeviceId].realName, originalName: allCloudFleetUsersMap[targetDeviceId].realName }
                        : {})
                })
            }, 4000).catch(() => {});
        }

        // 若有變更「隱藏」開關：同步更新全站輕量名單 system_config/app_settings.hiddenRadarDeviceIds，
        // 確保 GAS 管道與 Firebase 管道的所有裝置（含未載入 users 清單的一般隊員）皆立即套用隱藏過濾
        if (patchFields.hiddenFromRadar !== undefined || patchFields.hidden !== undefined) {
            const nextHiddenIds = Object.values(allCloudFleetUsersMap || {})
                .filter(u => u && u.deviceId && (u.hiddenFromRadar === true || u.hidden === true))
                .map(u => String(u.deviceId).trim())
                .filter(Boolean)
                .sort();
            if (typeof systemNavConfig === 'object' && systemNavConfig) {
                systemNavConfig.hiddenRadarDeviceIds = nextHiddenIds;
                try {
                    localStorage.setItem('yingge_system_nav_config_v31', JSON.stringify(systemNavConfig));
                } catch (_) {}
            }
            fetchWithTimeout(`${SYSTEM_APP_SETTINGS_URL}?print=silent`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    hiddenRadarDeviceIds: nextHiddenIds,
                    updatedAt: Date.now()
                })
            }, 4000).catch(() => {});

            if (typeof pruneOfflineFleetMarkers === 'function') {
                pruneOfflineFleetMarkers(Date.now());
            }
            if (typeof renderOnlineFleetListUI === 'function') {
                renderOnlineFleetListUI();
            }
            // 若剛取消隱藏，立即觸發一次對應管道刷新讓隊員立刻恢復顯示
            if (!syncedPatch.hiddenFromRadar) {
                if (typeof isGasRadarSourceEnabled === 'function' && isGasRadarSourceEnabled()) {
                    if (typeof fetchAndRenderGasFleetRadar === 'function') {
                        fetchAndRenderGasFleetRadar(systemNavConfig?.enableFleetRadar !== false);
                    }
                } else if (typeof fetchAndRenderFleetRadar === 'function' && systemNavConfig?.enableFleetRadar !== false) {
                    fetchAndRenderFleetRadar();
                }
            }
        }

        if (targetDeviceId === fleetDeviceId) {
            await checkMyFleetUserAccessStatus();
        }
        return true;
    } catch (e) {
        // 寫入失敗或權限遭拒時：立即將該使用者的開關狀態還原至修改前，並彈出明確錯誤提示
        if (previousRecord) {
            allCloudFleetUsersMap[targetDeviceId] = previousRecord;
        }
        if (targetDeviceId === fleetDeviceId && previousRecord) {
            myCloudUserProfile = previousRecord;
            syncAdminCurrentRoleBadgeUI();
            syncRoutePermissionControlsUI();
            evaluateAndRenderAccessGateOverlay();
            enforceMyAllowedFeatures();
        }
        renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap);
        if (typeof pruneOfflineFleetMarkers === 'function') {
            pruneOfflineFleetMarkers(Date.now());
        }
        if (typeof renderOnlineFleetListUI === 'function') {
            renderOnlineFleetListUI();
        }

        const errMsg = e?.message || '網路異常或權限遭拒';
        showAdminUserActionToast(`⚠️ Firebase 寫入失敗 (${errMsg})，已自動還原開關狀態！`, 'danger');
        alert(`⚠️ 儲存使用者權限至 Firebase 失敗（${errMsg}）！\n系統已自動將開關還原為原本狀態，請確認網路連線後重試。`);
        return false;
    }
}

// 🎛️ 個別使用者功能權限白名單勾選視窗（預設全勾選，取消勾選即於對方裝置隱藏 UI 並強制停用背景執行）
let adminUserFeaturesModalEl = null;
let adminUserFeaturesEditingTargetId = '';
let adminUserFeaturesEditingName = '';

function openAdminUserFeaturesModal(user) {
    if (!user || !user.deviceId) return;
    adminUserFeaturesEditingTargetId = user.deviceId;
    adminUserFeaturesEditingName = String(user.realName || user.originalName || user.displayName || '車隊隊員').trim();
    const currentFeatures = normalizeUserAllowedFeatures(user.allowedFeatures);

    if (!adminUserFeaturesModalEl) {
        adminUserFeaturesModalEl = document.createElement('div');
        adminUserFeaturesModalEl.id = 'adminUserFeaturesModal';
        adminUserFeaturesModalEl.className = 'hidden fixed inset-0 bg-black/75 flex items-center justify-center p-4 pointer-events-auto';
        adminUserFeaturesModalEl.style.zIndex = '100008';
        adminUserFeaturesModalEl.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-3xl p-5 shadow-2xl border-2 border-violet-300 flex flex-col gap-3 max-h-[90vh] overflow-y-auto">
                <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <h3 class="text-base font-black text-violet-900 flex items-center gap-1.5 truncate">
                            <span>🎛️</span>
                            <span id="adminUserFeaturesModalTitle" class="truncate">功能權限設定</span>
                        </h3>
                        <p class="text-[11px] font-bold text-gray-500 mt-0.5">取消勾選將即時隱藏並停用對方該項功能</p>
                    </div>
                    <button type="button" id="btnCloseAdminUserFeaturesModal" class="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 flex items-center justify-center active:scale-95 flex-shrink-0">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>

                <div class="flex items-center justify-between gap-2 bg-violet-50/80 border border-violet-200 rounded-xl px-3 py-1.5">
                    <span class="text-[11px] font-extrabold text-violet-800">快速套用</span>
                    <div class="flex items-center gap-1.5">
                        <button type="button" id="btnAdminFeaturesCheckAll" class="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-black active:scale-95">全部開放</button>
                        <button type="button" id="btnAdminFeaturesUncheckAll" class="px-2.5 py-1 rounded-lg bg-white hover:bg-gray-100 border border-gray-300 text-gray-700 text-[11px] font-black active:scale-95">全部關閉</button>
                    </div>
                </div>

                <div id="adminUserFeaturesCheckboxList" class="flex flex-col gap-1.5"></div>

                <p class="text-[10px] font-bold text-gray-400 leading-snug px-1">※ 基本路線導航與「社區名稱」為基礎預設功能，永遠保留不受此白名單影響。</p>

                <div class="grid grid-cols-2 gap-2 pt-1">
                    <button type="button" id="btnCancelAdminUserFeaturesModal" class="py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold text-xs active:scale-95">取消</button>
                    <button type="button" id="btnSaveAdminUserFeaturesModal" class="py-2.5 rounded-2xl bg-violet-600 hover:bg-violet-700 text-white font-black text-xs shadow-md active:scale-95">💾 儲存權限</button>
                </div>
            </div>
        `;
        document.body.appendChild(adminUserFeaturesModalEl);

        const closeModal = () => adminUserFeaturesModalEl.classList.add('hidden');
        adminUserFeaturesModalEl.addEventListener('click', (e) => {
            if (e.target === adminUserFeaturesModalEl) closeModal();
        });
        adminUserFeaturesModalEl.querySelector('#btnCloseAdminUserFeaturesModal')?.addEventListener('click', closeModal);
        adminUserFeaturesModalEl.querySelector('#btnCancelAdminUserFeaturesModal')?.addEventListener('click', closeModal);
        adminUserFeaturesModalEl.querySelector('#btnAdminFeaturesCheckAll')?.addEventListener('click', () => {
            adminUserFeaturesModalEl.querySelectorAll('input[data-feature-key]').forEach(cb => { cb.checked = true; });
        });
        adminUserFeaturesModalEl.querySelector('#btnAdminFeaturesUncheckAll')?.addEventListener('click', () => {
            adminUserFeaturesModalEl.querySelectorAll('input[data-feature-key]').forEach(cb => { cb.checked = false; });
        });
        adminUserFeaturesModalEl.querySelector('#btnSaveAdminUserFeaturesModal')?.addEventListener('click', async () => {
            const saveBtn = adminUserFeaturesModalEl.querySelector('#btnSaveAdminUserFeaturesModal');
            if (!adminUserFeaturesEditingTargetId || (saveBtn && saveBtn.disabled)) return;
            const nextFeatures = {};
            adminUserFeaturesModalEl.querySelectorAll('input[data-feature-key]').forEach(cb => {
                nextFeatures[cb.dataset.featureKey] = Boolean(cb.checked);
            });
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = '同步中...';
            }
            const ok = await updateCloudFleetUserFields(adminUserFeaturesEditingTargetId, {
                allowedFeatures: nextFeatures
            });
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.textContent = '💾 儲存權限';
            }
            if (ok) {
                const enabledCount = USER_FEATURE_PERMISSION_ITEMS.reduce((acc, item) => acc + (nextFeatures[item.key] ? 1 : 0), 0);
                closeModal();
                showAdminUserActionToast(`🎛️ 已更新「${adminUserFeaturesEditingName}」功能權限（${enabledCount}/${USER_FEATURE_PERMISSION_ITEMS.length} 項開放）`, 'success');
            }
        });
    }

    const titleEl = adminUserFeaturesModalEl.querySelector('#adminUserFeaturesModalTitle');
    const listEl = adminUserFeaturesModalEl.querySelector('#adminUserFeaturesCheckboxList');
    if (titleEl) {
        titleEl.textContent = `功能權限 — ${adminUserFeaturesEditingName}`;
    }
    if (listEl) {
        listEl.innerHTML = '';
        USER_FEATURE_PERMISSION_ITEMS.forEach(item => {
            const checked = Boolean(currentFeatures[item.key]);
            const row = document.createElement('label');
            row.className = 'flex items-center justify-between gap-2.5 p-2.5 rounded-2xl bg-gray-50 hover:bg-violet-50/60 border border-gray-200 cursor-pointer transition-colors';
            row.innerHTML = `
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="text-base flex-shrink-0">${item.icon}</span>
                    <div class="min-w-0">
                        <div class="text-xs font-black text-gray-900 truncate">${item.label}</div>
                        <div class="text-[10px] font-bold text-gray-500 truncate">${item.desc}</div>
                    </div>
                </div>
                <input type="checkbox" data-feature-key="${item.key}" ${checked ? 'checked' : ''} class="w-5 h-5 accent-violet-600 rounded cursor-pointer flex-shrink-0">
            `;
            listEl.appendChild(row);
        });
    }

    adminUserFeaturesModalEl.classList.remove('hidden');
}

