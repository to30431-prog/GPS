// ==========================================
// [Module 10/10] src/main.js
// 應用程式主進入點：實體返回鍵攔截與各核心模組依序初始化啟動
// ==========================================

// ==========================================
// 🚀 【終極防誤關 App】攔截手機實體返回鍵
// ==========================================
(function setupAndroidBackButton() {
    // 1. 監聽實體返回鍵動作
    window.addEventListener('popstate', (e) => {
        const blackOverlay = document.getElementById('blackOverlay');
        const historyModal = document.getElementById('historyModal');
        const cloudRoutesModal = document.getElementById('cloudRoutesModal');
        const routeDetailUI = document.getElementById('routeDetailUI');
        const settingsModal = document.getElementById('settingsModal');
        const editStopModal = document.getElementById('editStopModal');
        const editAlertModal = document.getElementById('editAlertModal');
        const viewAlertModal = document.getElementById('viewAlertModal');
        const photoLightboxModal = document.getElementById('photoLightboxModal');
        const uploadConflictModal = document.getElementById('uploadConflictModal');
        const longPressPinTypeModal = document.getElementById('longPressPinTypeModal');
        const createBuildingPinModal = document.getElementById('createBuildingPinModal');
        const createMapPinModal = document.getElementById('createMapPinModal');
        const viewMapPinModal = document.getElementById('viewMapPinModal');
        const quickNavAlertModal = document.getElementById('quickNavAlertModal');
        const manualDrawUI = document.getElementById('manualDrawUI');
        const adminSettingsModal = document.getElementById('adminSettingsModal');
        const adminPasswordModal = document.getElementById('adminPasswordModal');
        const aiDispatchModal = document.getElementById('aiDispatchModal');
        const speedCameraEditorModal = document.getElementById('speedCameraEditorModal');

        // 依序檢查目前是哪個畫面在最上層，就模擬點擊它的「關閉/返回」按鈕
        if (speedCameraEditorModal && !speedCameraEditorModal.classList.contains('hidden')) {
            window.SpeedCameraManager?.closeEditorModal();
        }
        else if (aiDispatchModal && !aiDispatchModal.classList.contains('hidden')) {
            aiDispatchModal.classList.add('hidden');
        }
        else if (adminSettingsModal && !adminSettingsModal.classList.contains('hidden')) {
            adminSettingsModal.classList.add('hidden');
        }
        else if (adminPasswordModal && !adminPasswordModal.classList.contains('hidden')) {
            adminPasswordModal.classList.add('hidden');
        }
        else if (blackOverlay && !blackOverlay.classList.contains('hidden')) {
            exitBlackPowerSaveMode(false);
        }
        else if (photoLightboxModal && !photoLightboxModal.classList.contains('hidden')) {
            document.getElementById('closePhotoLightboxBtn').click();
        }
        else if (quickNavAlertModal && !quickNavAlertModal.classList.contains('hidden')) {
            document.getElementById('btnCancelQuickNavAlert').click();
        }
        else if (uploadConflictModal && !uploadConflictModal.classList.contains('hidden')) {
            document.getElementById('btnConflictCancel').click();
        }
        else if (viewMapPinModal && !viewMapPinModal.classList.contains('hidden')) {
            document.getElementById('btnCloseViewMapPin').click();
        }
        else if (createBuildingPinModal && !createBuildingPinModal.classList.contains('hidden')) {
            document.getElementById('btnCancelBuildingPin').click();
        }
        else if (createMapPinModal && !createMapPinModal.classList.contains('hidden')) {
            document.getElementById('btnCancelCreateMapPin').click();
        }
        else if (longPressPinTypeModal && !longPressPinTypeModal.classList.contains('hidden')) {
            document.getElementById('btnCancelLongPressPinType').click();
        }
        else if (viewAlertModal && !viewAlertModal.classList.contains('hidden')) {
            document.getElementById('btnCloseViewAlert').click();
        }
        else if (editAlertModal && !editAlertModal.classList.contains('hidden')) {
            document.getElementById('btnCancelAlertEdit').click();
        }
        else if (editStopModal && !editStopModal.classList.contains('hidden')) {
            document.getElementById('btnCancelStopEdit').click();
        }
        else if (cloudRoutesModal && !cloudRoutesModal.classList.contains('hidden')) {
            document.getElementById('closeCloudModalBtn').click();
        }
        else if (settingsModal && !settingsModal.classList.contains('hidden')) {
            document.getElementById('closeSettings').click();
        }
        else if (manualDrawUI && !manualDrawUI.classList.contains('hidden')) {
            document.getElementById('btnManualCancel').click();
        }
        else if (routeDetailUI && !routeDetailUI.classList.contains('hidden')) {
            document.getElementById('topBackBtn').click();
        }
        else if (historyModal && !historyModal.classList.contains('hidden')) {
            document.getElementById('closeHistory').click();
        }
    });

    function pushFakeHistory() {
        window.history.pushState({ pwa: true }, '');
    }

    const hBtn = document.getElementById('historyBtn');
    if (hBtn) hBtn.addEventListener('click', pushFakeHistory);

    const sBtn = document.getElementById('settingsBtn');
    if (sBtn) sBtn.addEventListener('click', pushFakeHistory);

    const cBtn = document.getElementById('openCloudModalBtn');
    if (cBtn) cBtn.addEventListener('click', pushFakeHistory);

    const bBtn = document.getElementById('blackScreenBtn');
    if (bBtn) bBtn.addEventListener('click', pushFakeHistory);

    if (typeof window.openRouteDetail === 'function') {
        const originalOpenRouteDetail = window.openRouteDetail;
        window.openRouteDetail = function(idx) {
            pushFakeHistory();
            originalOpenRouteDetail(idx);
        };
    }
})();

// 初始化檢查使用者名稱（車隊雷達延至 initSystemConfigSync 讀完總開關後再依設定決定是否啟動，避免關閉時偷跑首輪請求）
syncFleetUserNameUI();
if (!fleetUserName) {
    openFleetUserNameModal(true);
}

// 開啟 App 時讀取一次 /map_pins.json 並啟動低頻差異同步（單次啟動避免重複計時器）
if (map.loaded()) {
    startSharedMapPinsSystem();
} else {
    map.once('load', startSharedMapPinsSystem);
}

// --- 10.5 初始化：啟動時先讀取純系統設定（含雷達／對講機總開關）、門禁狀態與公告橫幅，再啟動對應輪詢 ---
(async function initSystemConfigSync() {
    const cloudCfg = await fetchSystemConfig();
    currentRadarIntervalSec = cloudCfg.radarIntervalSec;
    currentRosterIntervalSec = cloudCfg.rosterIntervalSec;
    lastKnownCloudInterval = cloudCfg.radarIntervalSec;
    applySystemConfigToRuntime(cloudCfg);

    if (fleetUserName) {
        await syncMyFleetUserRecordToCloud({ displayName: fleetUserName });
    }
    await checkMyFleetUserAccessStatus();

    if (typeof syncFleetRadarAndRosterMode === 'function') {
        syncFleetRadarAndRosterMode();
    } else if (cloudCfg.enableFleetRadar !== false && fleetUserName && !isDeviceRestrictedByGatekeeper()) {
        startFleetRadarSystem();
    }
    // 啟動雲端路線新版本背景自動檢查機制（延遲 1.8 秒首查 ＋ 每 30 分鐘定時檢查 ＋ 切回前景逾 30 分鐘補查）
    if (typeof initCloudRouteAutoVersionChecker === 'function') {
        initCloudRouteAutoVersionChecker();
    }
    window.addEventListener('online', () => {
        checkMyFleetUserAccessStatus();
    });
    // 每 30 秒（僅於前景）自動同步全隊系統參數、全站門禁與角色權限狀態，大幅降低 RTDB 讀取次數
    setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        checkAndApplyRadarInterval();
    }, 30000);
})();

// 啟動時先秒讀當日本機備份；僅在「已開啟家具模式且位於前景」時才每 15 秒同步 Firebase（未啟用家具模式不送出背景輪詢，杜絕無效 401/403 讀取）
(function initFurnitureCollabSystem() {
    const localData = loadLocalFurnitureBackup();
    if (localData) {
        furnitureActiveData = localData;
    }
    updateFurniturePanelUI();
    setInterval(() => {
        if (typeof isFurnitureModeActive !== 'undefined' && isFurnitureModeActive && document.visibilityState === 'visible'
            && (typeof isFurnitureAutoSyncEnabled === 'undefined' || isFurnitureAutoSyncEnabled)) {
            fetchAndSyncTodayFurnitureCollab();
        }
    }, 15000);
})();
