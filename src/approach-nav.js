// ==========================================
// [Module] src/approach-nav.js
// 獨立「前往起點導航」＋「自由導航（長按地圖預覽／導航）」雙引擎（Valhalla 優先 → OSRM 無縫降級）模組
// ＋ 右側功能按鈕列「一鍵收合／展開（預設關）」
// - 統一雙引擎算路：Valhalla (auto, use_highways:0.3, precision 6 解碼) → 逾時 3.5s / CORS / 非200 / 解析失敗無縫降級 OSRM
// - 繞路偵測（路線總距 / 直線距 > 1.8 顯示「疑似繞遠路」）＋ 極簡引擎標記（· V / · O）
// - 頂部轉彎提示卡右側附「Google 導航」一鍵跳轉按鈕；完全不影響既有清運路線、雷達、家具與圖釘功能
// ==========================================

(function initApproachNavAndRightToolbarModule() {
    'use strict';

    // --- 核心參數常數 ---
    const MANUAL_PROMPT_THRESHOLD_M = 100;
    const ENGINE_TIMEOUT_MS = 3500;
    const OSRM_ORIGIN_RADIUS_M = 30;
    const OSRM_BEARING_TOLERANCE_DEG = 45;
    const OFF_ROUTE_RECALC_DIST_M = 40;
    const OFF_ROUTE_RECALC_INTERVAL_MS = 10000;
    const NEAR_START_VOICE_DIST_M = 80;
    const ARRIVE_START_SWITCH_DIST_M = 30;
    const ON_MAIN_ROUTE_SWITCH_DIST_M = 20;
    const FREE_NAV_ARRIVE_DIST_M = 25;
    const STATION_NAV_ARRIVE_DIST_M = 40;
    const STATION_OFF_ROUTE_DIST_M = 50;
    const STATION_OFF_ROUTE_CONFIRM_COUNT = 3;
    // v5.12 路線吸附（僅顯示）：原始 GPS 距路線 ≤30m 時車標/鏡頭吸附到路線投影點，
    // >30m 不吸附讓真偏離看得出來；到站/偏離重算/過站/暫停判定仍用原始座標。
    const DISPLAY_SNAP_MAX_DIST_M = 30;
    const DISPLAY_SNAP_BACKWARD_HOLD_M = 20; // 沿線倒退 ≤20m 視為抖動先 hold，超過才接受（真倒車/重接）
    const DETOUR_WARNING_RATIO = 1.8;
    const FREE_NAV_LONG_PRESS_MS = 650;
    const FREE_NAV_LONG_PRESS_MOVE_PX = 10;
    const MODE_SWITCH_COOLDOWN_MS = 800;
    const ROUTE_PREF_OPTIONS = {
        normal: { use_highways: 0.95, use_tolls: 0.5, shortest: false },
        shortcut: { use_highways: 0.05, use_tolls: 0.0, shortest: true }
    };

    const VALHALLA_API_URL = 'https://valhalla1.openstreetmap.de/route';
    const APPROACH_TRAVELED_SOURCE_ID = 'approach-nav-traveled-source';
    const APPROACH_TRAVELED_CASING_LAYER_ID = 'approach-nav-traveled-casing';
    const APPROACH_TRAVELED_LINE_LAYER_ID = 'approach-nav-traveled-line';
    const APPROACH_FUTURE_SOURCE_ID = 'approach-nav-future-source';
    const APPROACH_FUTURE_LINE_LAYER_ID = 'approach-nav-future-line';
    const APPROACH_SOURCE_ID = 'approach-nav-route-source';
    const APPROACH_CASING_LAYER_ID = 'approach-nav-route-casing';
    const APPROACH_LINE_LAYER_ID = 'approach-nav-route-line';
    const APPROACH_ARROWS_SOURCE_ID = 'approach-nav-arrows-source';
    const APPROACH_ARROWS_LAYER_ID = 'approach-nav-arrows-layer';
    const APPROACH_UTURN_SOURCE_ID = 'approach-nav-uturn-source';
    const APPROACH_UTURN_LAYER_ID = 'approach-nav-uturn-layer';
    // v5.07：前方發亮段隨地圖縮放等比（螢幕長度比例大致固定）：
    // 發亮公尺數 ≈ 可視高度公尺 × 0.45，夾在 150m～2500m。
    // zoom 17（約舊固定值）≈350m；高速拉遠變長、巷弄拉近變短。
    const APPROACH_AHEAD_HIGHLIGHT_MIN_M = 150;
    const APPROACH_AHEAD_HIGHLIGHT_MAX_M = 2500;
    const APPROACH_AHEAD_HIGHLIGHT_SCREEN_RATIO = 0.45;
    function calcApproachAheadHighlightMeters(zoom, latDeg, viewportHeightPx) {
        const z = (typeof zoom === 'number' && isFinite(zoom)) ? zoom : 17;
        const lat = (typeof latDeg === 'number' && isFinite(latDeg)) ? Math.min(85, Math.abs(latDeg)) : 25;
        const h = (typeof viewportHeightPx === 'number' && viewportHeightPx > 0) ? viewportHeightPx : 800;
        const metersPerPixel = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z);
        const meters = metersPerPixel * h * APPROACH_AHEAD_HIGHLIGHT_SCREEN_RATIO;
        return Math.min(APPROACH_AHEAD_HIGHLIGHT_MAX_M, Math.max(APPROACH_AHEAD_HIGHLIGHT_MIN_M, meters));
    }
    function getApproachAheadHighlightMeters() {
        try {
            if (typeof map !== 'undefined' && map && typeof map.getZoom === 'function') {
                const center = (typeof map.getCenter === 'function') ? map.getCenter() : null;
                const canvas = (typeof map.getCanvas === 'function') ? map.getCanvas() : null;
                const h = canvas ? (canvas.clientHeight || canvas.height) : 0;
                return calcApproachAheadHighlightMeters(map.getZoom(), center ? center.lat : 25, h);
            }
        } catch (e) {}
        return calcApproachAheadHighlightMeters(17, 25, 800);
    }
    let lastApproachLineCoords = null;
    let lastApproachLineIsFallback = false;
    let isApproachZoomListenerAttached = false;

    // --- 模組私有狀態（完全獨立，不汙染正式路線狀態） ---
    let activeNavMode = null; // null | 'approach' | 'free' | 'station'
    let routePrefMode = 'normal'; // 'normal'（一般主幹道）| 'shortcut'（捷徑）
    let isSwitchingRoutePref = false;
    let lastModeSwitchClickTime = 0;

    let activeTargetRoute = null;
    let targetStartLngLat = null; // 正式路線起點座標 [lng, lat]
    let activeDestLngLat = null;  // 目前導航（前往起點或自由點）目的地座標 [lng, lat]
    let activeDestLabel = '';

    let isFollowSessionActive = false;
    let isApproachPromptVisible = false;
    let isApproachActive = false;
    let isApproachFallbackMode = false;
    let isFetchingRoute = false;
    let fetchSeqId = 0;

    let activeEngineCode = '';       // 'V' | 'O' | ''
    let isDetourSuspected = false;
    let activeRouteTotalDistM = 0;
    let activeRouteTotalDurationSec = 0;
    let latestRemainingDurationSec = 0;
    let latestRawSpeedMps = null;

    let lastVehicleLngLat = null;
    let lastVehicleHeading = null;
    let lastDistToStartM = Infinity;
    let lastRecalcTimestamp = 0;

    let approachPolylineCoords = [];
    let approachSteps = [];
    let currentStepIndex = 0;
    let approachTraveledSegIdx = 0;
    let approachSnappedState = null;
    // v5.12 顯示吸附狀態（與引導用 approachSnappedState 分開，門檻 30m、沿線單調前進防倒退抖動）
    let approachDisplaySnapState = null;
    let approachDisplaySnapRouteRef = null;
    let hasSpokenNearStart80m = false;
    let lastFallbackSpokenTime = 0;
    let promptRefreshTimer = null;
    let hudEtaRefreshTimer = null;

    // 導航進行中畫面精簡快照（結束導航時精準還原原本顯示狀態）
    let isNavChromeImmersed = false;
    let wasMainUiHiddenBeforeNav = false;
    let wasQuickAlertHiddenBeforeNav = false;

    // 自由導航專屬狀態（預設關閉）
    let isFreeNavEnabled = false;
    let freeNavPendingConfirmLngLat = null;
    let freeNavPreviewRoute = null;
    let freeNavDestMarker = null;
    // 逐站導航（家具/社區針）：callbacks 由 furniture-osrm 注入 { onArrive(label), onStop() }
    let stationNavCallbacks = null;
    let stationOffRouteCount = 0;
    let stationArriveFired = false;
    // v5.11 疑似過站判定：曾接近目的地又離開且距離持續變大（保守，同站只跳一次）
    let stationMinDistToDestM = Infinity;
    let stationPrevDistToDestM = null;
    let stationDistIncreasingCount = 0;
    let stationOvershootPrompted = false;
    function stationOvershootShouldPrompt(minDistM, distM, increasingCount, alreadyPrompted) {
        if (alreadyPrompted) return false;
        return minDistM <= 100 && minDistM > 40 && distM > 150 && increasingCount >= 3;
    }
    // v5.11 語音時機依速度：預告＝速度×12秒（夾 150~800m）、轉彎＝速度×4秒（夾 32~200m），低速維持原門檻
    function approachVoiceDistances(speedMps) {
        const v = (typeof speedMps === 'number' && isFinite(speedMps) && speedMps > 0) ? speedMps : 0;
        return {
            preM: Math.min(800, Math.max(150, v * 12)),
            turnM: Math.min(200, Math.max(32, v * 4))
        };
    }
    // v5.11 語音去重：同文案 30 秒內不重播（偏離重算後不重播同一句）
    const approachVoiceHistory = new Map();
    function approachVoiceShouldSpeak(text, nowMs, history) {
        if (!text) return false;
        const last = history.get(text);
        if (typeof last === 'number' && (nowMs - last) < 30000) return false;
        history.set(text, nowMs);
        if (history.size > 60) {
            for (const [k, t] of history) { if (nowMs - t >= 30000) history.delete(k); }
        }
        return true;
    }

    let cachedApproachGeoJSON = { type: 'FeatureCollection', features: [] };
    let cachedApproachFutureGeoJSON = { type: 'FeatureCollection', features: [] };
    let cachedApproachTraveledGeoJSON = { type: 'FeatureCollection', features: [] };
    let cachedApproachArrowsGeoJSON = { type: 'FeatureCollection', features: [] };
    let cachedApproachUTurnGeoJSON = { type: 'FeatureCollection', features: [] };

    // DOM 元素參考（建立／綁定一次後永久複用，杜絕重繪吃點擊）
    let statusPillContainerEl = null;
    let statusTitleEl = null;
    let isStatusPillBound = false;

    let turnCardEl = null;
    let turnIconEl = null;
    let turnDistEl = null;
    let turnActionEl = null;
    let turnRoadEl = null;
    let turnStartRemEl = null;
    let turnModeBadgeEl = null;
    let turnDetourBadgeEl = null;
    let turnDetourRowEl = null;

    // 左下角行車儀表卡（時速 ＋ ETA）＆ 右下角導航懸浮控制區（一般/捷徑 ＋ 藍色 Google 導航）
    let drivingHudCardEl = null;
    let drivingHudSpeedEl = null;
    let drivingHudEtaEl = null;
    let bottomRightControlsEl = null;
    let floatingRoutePrefBtn = null;
    let floatingGoogleNavBtn = null;

    let freeNavConfirmModalEl = null;
    let freeNavConfirmCoordEl = null;
    let freeNavPreviewBarEl = null;
    let freeNavPreviewDistEl = null;
    let freeNavPreviewDetourEl = null;
    let freeNavPreviewCoordEl = null;
    let freeNavPreviewPrefBtn = null;
    let freeNavPreviewStartBtn = null;
    let freeNavPreviewGoogleBtn = null;

    let rightToolbarToggleBtn = null;
    let isRightToolbarCollapsed = true; // 預設收合（關）

    // ==========================================
    // 1. 右側功能按鈕列「一鍵收合／展開（預設關）」（非侵入式 CSS Class ＋ 內聯顯隱同步切換）
    // ==========================================
    function setRightToolbarCollapsed(collapsed) {
        const toolbar = document.getElementById('rightMapToolbar');
        if (!toolbar) return;
        isRightToolbarCollapsed = Boolean(collapsed);
        toolbar.classList.toggle('is-collapsed', isRightToolbarCollapsed);

        Array.from(toolbar.children).forEach((child) => {
            if (!child || child.id === 'rightToolbarToggleBtn' || child.id === 'followStopBtn') return;
            if (child.id === 'collapsedFleetBoardBtn') {
                if (isRightToolbarCollapsed) {
                    child.style.removeProperty('display');
                } else {
                    child.style.setProperty('display', 'none', 'important');
                }
                return;
            }
            if (isRightToolbarCollapsed) {
                child.style.setProperty('display', 'none', 'important');
            } else {
                child.style.removeProperty('display');
            }
        });

        if (isRightToolbarCollapsed) {
            document.getElementById('mapLayerMenuPanel')?.classList.add('hidden');
        }

        if (rightToolbarToggleBtn) {
            const iconEl = rightToolbarToggleBtn.querySelector('i');
            const labelEl = rightToolbarToggleBtn.querySelector('span');
            if (isRightToolbarCollapsed) {
                rightToolbarToggleBtn.className = 'bg-slate-800/90 text-white w-11 h-11 rounded-2xl shadow-lg border-2 border-slate-500/80 flex flex-col items-center justify-center active:scale-95 transition-all';
                if (iconEl) iconEl.className = 'fa-solid fa-sliders text-sm';
                if (labelEl) labelEl.textContent = '工具列';
                rightToolbarToggleBtn.title = '展開右側功能按鈕列';
            } else {
                rightToolbarToggleBtn.className = 'bg-slate-700 text-amber-300 w-11 h-11 rounded-2xl shadow-lg border-2 border-amber-400/90 flex flex-col items-center justify-center active:scale-95 transition-all';
                if (iconEl) iconEl.className = 'fa-solid fa-chevron-up text-sm';
                if (labelEl) labelEl.textContent = '收合';
                rightToolbarToggleBtn.title = '收合右側功能按鈕列';
            }
        }
    }

    function toggleRightToolbar() {
        setRightToolbarCollapsed(!isRightToolbarCollapsed);
        try { if (typeof vibrate === 'function') vibrate(20); } catch (e) {}
    }

    function setupRightToolbarCollapseControl() {
        const toolbar = document.getElementById('rightMapToolbar');
        if (!toolbar) return;

        let btn = document.getElementById('rightToolbarToggleBtn');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'rightToolbarToggleBtn';
            btn.type = 'button';
            btn.innerHTML = '<i class="fa-solid fa-sliders text-sm"></i><span class="text-[9px] font-bold leading-none mt-0.5">工具列</span>';
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleRightToolbar();
            });
            toolbar.insertBefore(btn, toolbar.firstChild);
        }
        rightToolbarToggleBtn = btn;
        setRightToolbarCollapsed(true);

        // 進入或返回主畫面時確保維持預設收合狀態，僅在使用者主動點擊開關時展開
        ['btnCloseWelcomeModal', 'btnSaveFleetUserName', 'closeHistory', 'topBackBtn', 'btnManualCancel', 'btnExitFurnitureMode'].forEach((id) => {
            const el = document.getElementById(id);
            if (el && !el.dataset.rightToolbarResetBound) {
                el.dataset.rightToolbarResetBound = '1';
                el.addEventListener('click', () => {
                    setRightToolbarCollapsed(true);
                });
            }
        });
    }

    // ==========================================
    // 2. 幾何、座標驗證、Polyline6 解碼與方位輔助工具
    // ==========================================
    function isValidLngLat(lng, lat) {
        return (
            typeof lng === 'number' && typeof lat === 'number' &&
            isFinite(lng) && isFinite(lat) &&
            !isNaN(lng) && !isNaN(lat) &&
            lng >= -180 && lng <= 180 &&
            lat >= -90 && lat <= 90 &&
            (Math.abs(lng) > 0.001 || Math.abs(lat) > 0.001)
        );
    }

    function resolveValidGpsOrigin() {
        if (Array.isArray(lastVehicleLngLat) && lastVehicleLngLat.length >= 2 &&
            isValidLngLat(lastVehicleLngLat[0], lastVehicleLngLat[1])) {
            return { lng: lastVehicleLngLat[0], lat: lastVehicleLngLat[1] };
        }
        if (typeof lastValidGpsLng === 'number' && typeof lastValidGpsLat === 'number' &&
            isValidLngLat(lastValidGpsLng, lastValidGpsLat)) {
            return { lng: lastValidGpsLng, lat: lastValidGpsLat };
        }
        return null;
    }

    function notifyNoValidGps() {
        const msg = '尚未取得有效 GPS 定位，請稍候定位完成後再試';
        if (typeof showNavAlert === 'function') {
            showNavAlert('📡', msg, 'bg-amber-600');
        } else {
            try { alert(msg); } catch (e) {}
        }
    }

    function calcDistMeters(lng1, lat1, lng2, lat2) {
        if (typeof getDistanceKm === 'function') {
            return getDistanceKm(lng1, lat1, lng2, lat2) * 1000;
        }
        const R = 6371000;
        const dLat = ((lat2 - lat1) * Math.PI) / 180;
        const dLng = ((lng2 - lng1) * Math.PI) / 180;
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function calcPolylineLengthMeters(coords) {
        if (!Array.isArray(coords) || coords.length < 2) return 0;
        let totalM = 0;
        for (let i = 1; i < coords.length; i++) {
            totalM += calcDistMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
        }
        return totalM;
    }

    function calcBearingDeg(lng1, lat1, lng2, lat2) {
        if (typeof getBearing === 'function') {
            return getBearing(lng1, lat1, lng2, lat2);
        }
        const toRad = d => (d * Math.PI) / 180;
        const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
        const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
            Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
        return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    }

    function calcPointToPolylineDistM(lng, lat, coords) {
        if (!Array.isArray(coords) || coords.length === 0) return Infinity;
        if (coords.length === 1) return calcDistMeters(lng, lat, coords[0][0], coords[0][1]);
        let minM = Infinity;
        for (let i = 0; i < coords.length - 1; i++) {
            const a = coords[i];
            const b = coords[i + 1];
            const dM = (typeof pointToSegmentDistMeters === 'function')
                ? pointToSegmentDistMeters(lng, lat, a[0], a[1], b[0], b[1])
                : calcDistMeters(lng, lat, a[0], a[1]);
            if (dM < minM) minM = dM;
        }
        return minM;
    }

    function projectPointOntoApproachPolyline(lng, lat, coords, anchorSegIdx = 0) {
        if (!Array.isArray(coords) || coords.length < 2) return null;
        const maxSeg = coords.length - 2;
        const cosLat = Math.cos((lat * Math.PI) / 180);
        const mPerDegLat = 111320;
        const mPerDegLng = 111320 * cosLat;

        const evalRange = (startIdx, endIdx) => {
            let best = null;
            for (let i = startIdx; i <= endIdx; i++) {
                const a = coords[i];
                const b = coords[i + 1];
                const ax = (a[0] - lng) * mPerDegLng;
                const ay = (a[1] - lat) * mPerDegLat;
                const bx = (b[0] - lng) * mPerDegLng;
                const by = (b[1] - lat) * mPerDegLat;
                const dx = bx - ax;
                const dy = by - ay;
                const lenSq = dx * dx + dy * dy;
                const t = lenSq > 1e-6 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lenSq)) : 0;
                const distMeters = Math.hypot(ax + dx * t, ay + dy * t);
                if (!best || distMeters < best.distMeters) {
                    const projLng = a[0] + (b[0] - a[0]) * t;
                    const projLat = a[1] + (b[1] - a[1]) * t;
                    const bearing = (typeof getBearing === 'function')
                        ? getBearing(a[0], a[1], b[0], b[1])
                        : lastVehicleHeading;
                    best = { segIdx: i, t, projLng, projLat, distMeters, bearing };
                }
            }
            return best;
        };

        const safeAnchor = Math.min(Math.max(0, anchorSegIdx || 0), maxSeg);
        const winStart = Math.max(0, safeAnchor - 3);
        const winEnd = Math.min(maxSeg, safeAnchor + 35);
        let best = evalRange(winStart, winEnd);
        if (!best || best.distMeters > 45) {
            const globalBest = evalRange(0, maxSeg);
            if (globalBest && (!best || globalBest.distMeters + 5 < best.distMeters)) {
                best = globalBest;
            }
        }
        if (!best) return null;

        let totalM = 0;
        let traveledM = 0;
        for (let i = 0; i <= maxSeg; i++) {
            const segM = calcDistMeters(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
            if (i < best.segIdx) traveledM += segM;
            else if (i === best.segIdx) traveledM += segM * best.t;
            totalM += segM;
        }
        best.traveledM = traveledM;
        best.remainingM = Math.max(0, totalM - traveledM);
        best.progressRatio = totalM > 1 ? Math.min(1, Math.max(0, traveledM / totalM)) : 0;
        return best;
    }

    // v5.12：清除顯示吸附（導航結束/暫停/換路線時呼叫，顯示恢復原始定位）
    function clearApproachDisplaySnap() {
        approachDisplaySnapState = null;
        approachDisplaySnapRouteRef = null;
    }

    // v5.12：顯示吸附投影。只回傳顯示用位置/朝向，不寫回原始 GPS 座標或判定狀態。
    // ≤30m 吸附、>30m 回 null（真偏離看得出來）；沿線 traveledM 單調前進，
    // 小幅倒退（≤20m）hold 上一個顯示點防抖動，大幅倒退才接受新投影。
    function computeApproachDisplaySnap(rawLng, rawLat) {
        if (!isApproachActive || isApproachFallbackMode
            || !Array.isArray(approachPolylineCoords) || approachPolylineCoords.length < 2
            || !isValidLngLat(rawLng, rawLat)) {
            return null;
        }
        if (approachDisplaySnapRouteRef !== approachPolylineCoords) {
            // 新路線（重算/切站）：舊沿線進度作廢，從原始位置重新投影
            approachDisplaySnapState = null;
            approachDisplaySnapRouteRef = approachPolylineCoords;
        }
        const anchorSegIdx = Math.max(
            approachTraveledSegIdx || 0,
            approachDisplaySnapState ? (approachDisplaySnapState.segIdx || 0) : 0
        );
        const proj = projectPointOntoApproachPolyline(rawLng, rawLat, approachPolylineCoords, anchorSegIdx);
        if (!proj || proj.distMeters > DISPLAY_SNAP_MAX_DIST_M) {
            return null;
        }
        const prev = approachDisplaySnapState;
        if (prev && proj.traveledM < prev.traveledM
            && (prev.traveledM - proj.traveledM) <= DISPLAY_SNAP_BACKWARD_HOLD_M) {
            return { ...prev, distMeters: proj.distMeters, held: true };
        }
        approachDisplaySnapState = {
            lng: proj.projLng,
            lat: proj.projLat,
            bearing: proj.bearing,
            segIdx: proj.segIdx,
            t: proj.t,
            distMeters: proj.distMeters,
            traveledM: proj.traveledM,
            remainingM: proj.remainingM,
            progressRatio: proj.progressRatio
        };
        return { ...approachDisplaySnapState };
    }

    function formatDistanceText(meters) {
        const m = Math.max(0, Math.round(Number(meters) || 0));
        if (m >= 1000) {
            return `${(m / 1000).toFixed(1)} 公里`;
        }
        return `${m} 公尺`;
    }

    function bearingToCompassZh(deg) {
        const dirs = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
        const norm = ((Number(deg) % 360) + 360) % 360;
        return dirs[Math.round(norm / 45) % 8];
    }

    function normalizeValidHeading(raw) {
        if (typeof raw !== 'number' || isNaN(raw) || !isFinite(raw) || raw < 0 || raw > 360) {
            return null;
        }
        return ((Math.round(raw) % 360) + 360) % 360;
    }

    // Valhalla Precision 6 (1e6) Encoded Polyline 解碼 → 回傳 GeoJSON [lng, lat] 座標陣列
    function decodePolyline6(encoded) {
        if (typeof encoded !== 'string' || !encoded.length) return [];
        const coords = [];
        let index = 0;
        let lat = 0;
        let lng = 0;
        const len = encoded.length;

        while (index < len) {
            let b = 0;
            let shift = 0;
            let result = 0;
            do {
                if (index >= len) break;
                b = encoded.charCodeAt(index++) - 63;
                result |= (b & 0x1f) << shift;
                shift += 5;
            } while (b >= 0x20);
            const dLat = (result & 1) ? ~(result >> 1) : (result >> 1);
            lat += dLat;

            shift = 0;
            result = 0;
            do {
                if (index >= len) break;
                b = encoded.charCodeAt(index++) - 63;
                result |= (b & 0x1f) << shift;
                shift += 5;
            } while (b >= 0x20);
            const dLng = (result & 1) ? ~(result >> 1) : (result >> 1);
            lng += dLng;

            coords.push([Number((lng / 1e6).toFixed(6)), Number((lat / 1e6).toFixed(6))]);
        }
        return coords;
    }

    function openExternalGoogleMapsNav(destLngLat) {
        if (!Array.isArray(destLngLat) || destLngLat.length < 2) return;
        const lng = Number(destLngLat[0]);
        const lat = Number(destLngLat[1]);
        if (!isValidLngLat(lng, lat)) return;
        const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
        try {
            const win = window.open(url, '_blank', 'noopener,noreferrer');
            if (!win) window.location.href = url;
        } catch (e) {
            window.location.href = url;
        }
    }

    function getEngineTagSuffix(engineCode) {
        if (engineCode === 'V') return ' · V';
        if (engineCode === 'O') return ' · O';
        return '';
    }

    // ==========================================
    // 3. 獨立地圖圖層（approach-nav-route-*）與自由點目的地標記
    //    - 同步套用與主路線一致之雙層整路填滿道路帶、無底圖新路保底寬度、圓角平順、前方點亮距離、走過變灰與迴轉折返截斷／徽章機制
    // ==========================================
    function smoothApproachCoordsSafe(coords) {
        if (!Array.isArray(coords) || coords.length < 3) return coords;
        if (typeof smoothRouteLineCoords === 'function') {
            return smoothRouteLineCoords(coords);
        }
        return coords;
    }

    function ensureApproachMapLayers() {
        if (typeof map === 'undefined' || !map) return;
        try {
            if (!map.getStyle()) return;
            // 確保共用箭頭與迴轉 U 型徽章圖示（route-ribbon-chevron-icon / route-uturn-badge-*）已註冊於地圖樣式
            if (typeof ensureCustomRouteSourcesAndLayers === 'function') {
                ensureCustomRouteSourcesAndLayers();
            }

            const APPROACH_BG_CASING_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 7, 15, 10.5, 17, 16, 18.5, 22, 20, 28];
            const APPROACH_BG_FILL_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 4.5, 15, 7, 17, 11.5, 18.5, 16, 20, 21];
            const APPROACH_FUTURE_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 4.5, 15, 7.2, 17, 11, 18.5, 15, 20, 19.5];
            const APPROACH_CASING_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 9, 15, 13.5, 17, 21, 18.5, 28.5, 20, 36];
            const APPROACH_FILL_WIDTH = ['interpolate', ['exponential', 1.7], ['zoom'], 13, 5.8, 15, 9, 17, 15, 18.5, 21, 20, 27];

            // 1. 已行駛路段（走過路線變灰：雙層平滑道路帶，置於未行駛路段下方）
            if (!map.getSource(APPROACH_TRAVELED_SOURCE_ID)) {
                map.addSource(APPROACH_TRAVELED_SOURCE_ID, {
                    type: 'geojson',
                    data: cachedApproachTraveledGeoJSON
                });
            }
            if (!map.getLayer(APPROACH_TRAVELED_CASING_LAYER_ID)) {
                map.addLayer({
                    id: APPROACH_TRAVELED_CASING_LAYER_ID,
                    type: 'line',
                    source: APPROACH_TRAVELED_SOURCE_ID,
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: {
                        'line-color': '#475569',
                        'line-width': APPROACH_BG_CASING_WIDTH,
                        'line-opacity': 0.36
                    }
                });
            }
            if (!map.getLayer(APPROACH_TRAVELED_LINE_LAYER_ID)) {
                map.addLayer({
                    id: APPROACH_TRAVELED_LINE_LAYER_ID,
                    type: 'line',
                    source: APPROACH_TRAVELED_SOURCE_ID,
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: {
                        'line-color': '#94a3b8',
                        'line-width': APPROACH_BG_FILL_WIDTH,
                        'line-opacity': 0.60
                    }
                });
            }

            // 1.5 遠期未點亮路段（超過前方 350m 點亮距離或迴轉頂點後之回程，低透明度不干擾路口與折返判斷）
            if (!map.getSource(APPROACH_FUTURE_SOURCE_ID)) {
                map.addSource(APPROACH_FUTURE_SOURCE_ID, {
                    type: 'geojson',
                    data: cachedApproachFutureGeoJSON
                });
            }
            if (!map.getLayer(APPROACH_FUTURE_LINE_LAYER_ID)) {
                map.addLayer({
                    id: APPROACH_FUTURE_LINE_LAYER_ID,
                    type: 'line',
                    source: APPROACH_FUTURE_SOURCE_ID,
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: {
                        'line-color': '#06b6d4',
                        'line-width': APPROACH_FUTURE_WIDTH,
                        'line-opacity': 0.28
                    }
                });
            }

            // 2. 前方點亮高亮主色帶（雙層整路填滿道路帶：深青藍高對比外框 + 飽滿亮青主色帶，圓角平順）
            if (!map.getSource(APPROACH_SOURCE_ID)) {
                map.addSource(APPROACH_SOURCE_ID, {
                    type: 'geojson',
                    data: cachedApproachGeoJSON
                });
            }
            if (!map.getLayer(APPROACH_CASING_LAYER_ID)) {
                map.addLayer({
                    id: APPROACH_CASING_LAYER_ID,
                    type: 'line',
                    source: APPROACH_SOURCE_ID,
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: {
                        'line-color': '#0e7490',
                        'line-width': APPROACH_CASING_WIDTH,
                        'line-opacity': 0.95
                    }
                });
            }
            if (!map.getLayer(APPROACH_LINE_LAYER_ID)) {
                map.addLayer({
                    id: APPROACH_LINE_LAYER_ID,
                    type: 'line',
                    source: APPROACH_SOURCE_ID,
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: {
                        'line-color': '#06b6d4',
                        'line-width': APPROACH_FILL_WIDTH,
                        'line-opacity': 1.0
                    }
                });
            }

            // 3. 亮色填滿帶內順向白色流動小箭頭（>>>）
            if (!map.getSource(APPROACH_ARROWS_SOURCE_ID)) {
                map.addSource(APPROACH_ARROWS_SOURCE_ID, {
                    type: 'geojson',
                    data: cachedApproachArrowsGeoJSON
                });
            }
            if (!map.getLayer(APPROACH_ARROWS_LAYER_ID) && map.hasImage('route-ribbon-chevron-icon')) {
                map.addLayer({
                    id: APPROACH_ARROWS_LAYER_ID,
                    type: 'symbol',
                    source: APPROACH_ARROWS_SOURCE_ID,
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

            // 4. 迴轉（U-Turn）折返頂點高對比 U 型迴轉箭頭徽章
            if (!map.getSource(APPROACH_UTURN_SOURCE_ID)) {
                map.addSource(APPROACH_UTURN_SOURCE_ID, {
                    type: 'geojson',
                    data: cachedApproachUTurnGeoJSON
                });
            }
            if (!map.getLayer(APPROACH_UTURN_LAYER_ID) && map.hasImage('route-uturn-badge-left')) {
                map.addLayer({
                    id: APPROACH_UTURN_LAYER_ID,
                    type: 'symbol',
                    source: APPROACH_UTURN_SOURCE_ID,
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
        } catch (e) {}
    }

    function setApproachTraveledMapLine(traveledCoords) {
        if (Array.isArray(traveledCoords) && traveledCoords.length >= 2) {
            cachedApproachTraveledGeoJSON = {
                type: 'FeatureCollection',
                features: [{
                    type: 'Feature',
                    properties: {},
                    geometry: { type: 'LineString', coordinates: smoothApproachCoordsSafe(traveledCoords) }
                }]
            };
        } else {
            cachedApproachTraveledGeoJSON = { type: 'FeatureCollection', features: [] };
        }
        ensureApproachMapLayers();
        try {
            map.getSource(APPROACH_TRAVELED_SOURCE_ID)?.setData(cachedApproachTraveledGeoJSON);
        } catch (e) {}
    }

    function setApproachMapLine(coords, isFallback = false, keepTraveled = false) {
        lastApproachLineCoords = (Array.isArray(coords) && coords.length >= 2) ? coords : null;
        lastApproachLineIsFallback = Boolean(isFallback);
        if (!keepTraveled) {
            approachTraveledSegIdx = 0;
            approachSnappedState = null;
            clearApproachDisplaySnap();
            cachedApproachTraveledGeoJSON = { type: 'FeatureCollection', features: [] };
        }
        cachedApproachFutureGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachArrowsGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachUTurnGeoJSON = { type: 'FeatureCollection', features: [] };

        if (Array.isArray(coords) && coords.length >= 2) {
            let immediateCoords = coords;
            let futureCoords = null;
            let activeAheadUTurn = null;

            // 導航進行中遵守「前方點亮距離（隨 zoom 等比，見 getApproachAheadHighlightMeters）」與「遇大角度迴轉於頂點截斷停住」
            const aheadHighlightMeters = getApproachAheadHighlightMeters();
            if (isApproachActive && !isFallback) {
                let splitIdx = coords.length - 1;
                let cutCoord = null;
                let accumM = 0;
                for (let k = 1; k < coords.length; k++) {
                    const segM = calcDistMeters(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]);
                    const nextAccumM = accumM + segM;
                    if (nextAccumM >= aheadHighlightMeters) {
                        if (segM > 0.5 && accumM < aheadHighlightMeters && nextAccumM > aheadHighlightMeters) {
                            const ratio = Math.min(1, Math.max(0, (aheadHighlightMeters - accumM) / segM));
                            cutCoord = [
                                coords[k - 1][0] + (coords[k][0] - coords[k - 1][0]) * ratio,
                                coords[k - 1][1] + (coords[k][1] - coords[k - 1][1]) * ratio
                            ];
                        }
                        splitIdx = k;
                        break;
                    }
                    accumM = nextAccumM;
                }

                // 偵測前方 150° ~ 180° 大角度迴轉：未過頂點前於頂點截斷高亮，回程留作未點亮底色
                if (typeof detectRouteUTurns === 'function' && coords.length >= 3) {
                    const ptsForUTurn = coords.map(c => ({ lng: c[0], lat: c[1] }));
                    const uturns = detectRouteUTurns(ptsForUTurn);
                    if (uturns.length > 0 && uturns[0].apexIdx >= 1 && uturns[0].apexIdx <= splitIdx) {
                        splitIdx = uturns[0].apexIdx;
                        cutCoord = null;
                        activeAheadUTurn = uturns[0];
                    }
                }

                if (cutCoord) {
                    immediateCoords = [...coords.slice(0, splitIdx), cutCoord];
                    futureCoords = [cutCoord, ...coords.slice(splitIdx)];
                } else if (splitIdx < coords.length - 1) {
                    immediateCoords = coords.slice(0, splitIdx + 1);
                    futureCoords = coords.slice(splitIdx);
                }
            }

            const smoothedImmediate = smoothApproachCoordsSafe(immediateCoords);
            const litFeature = {
                type: 'Feature',
                properties: { fallback: Boolean(isFallback) },
                geometry: { type: 'LineString', coordinates: smoothedImmediate }
            };
            cachedApproachGeoJSON = {
                type: 'FeatureCollection',
                features: [litFeature]
            };

            if (Array.isArray(futureCoords) && futureCoords.length >= 2) {
                cachedApproachFutureGeoJSON = {
                    type: 'FeatureCollection',
                    features: [{
                        type: 'Feature',
                        properties: {},
                        geometry: { type: 'LineString', coordinates: smoothApproachCoordsSafe(futureCoords) }
                    }]
                };
            }

            if (isApproachActive && typeof buildRibbonDirectionArrowsGeoJSON === 'function') {
                const flowOffsetM = (performance.now() * 0.006) % 22;
                cachedApproachArrowsGeoJSON = buildRibbonDirectionArrowsGeoJSON([litFeature], flowOffsetM, Boolean(activeAheadUTurn));
            }

            if (activeAheadUTurn) {
                const apexCoord = smoothedImmediate[smoothedImmediate.length - 1] || [activeAheadUTurn.lng, activeAheadUTurn.lat];
                cachedApproachUTurnGeoJSON = {
                    type: 'FeatureCollection',
                    features: [{
                        type: 'Feature',
                        geometry: { type: 'Point', coordinates: apexCoord },
                        properties: {
                            iconId: activeAheadUTurn.dir === 'uturn-right' ? 'route-uturn-badge-right' : 'route-uturn-badge-left',
                            bearing: activeAheadUTurn.inBearing || 0
                        }
                    }]
                };
            }
        } else {
            cachedApproachGeoJSON = { type: 'FeatureCollection', features: [] };
        }

        ensureApproachMapLayers();
        try {
            if (!keepTraveled) {
                map.getSource(APPROACH_TRAVELED_SOURCE_ID)?.setData(cachedApproachTraveledGeoJSON);
            }
            map.getSource(APPROACH_FUTURE_SOURCE_ID)?.setData(cachedApproachFutureGeoJSON);
            map.getSource(APPROACH_SOURCE_ID)?.setData(cachedApproachGeoJSON);
            map.getSource(APPROACH_ARROWS_SOURCE_ID)?.setData(cachedApproachArrowsGeoJSON);
            map.getSource(APPROACH_UTURN_SOURCE_ID)?.setData(cachedApproachUTurnGeoJSON);
            if (map.getLayer(APPROACH_CASING_LAYER_ID)) {
                map.setPaintProperty(APPROACH_CASING_LAYER_ID, 'line-color', isFallback ? '#0369a1' : '#0e7490');
            }
            if (map.getLayer(APPROACH_LINE_LAYER_ID)) {
                map.setPaintProperty(APPROACH_LINE_LAYER_ID, 'line-color', isFallback ? '#38bdf8' : '#06b6d4');
            }
        } catch (e) {}
    }

    function clearApproachMapLine() {
        lastApproachLineCoords = null;
        approachTraveledSegIdx = 0;
        approachSnappedState = null;
        clearApproachDisplaySnap();
        cachedApproachGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachFutureGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachTraveledGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachArrowsGeoJSON = { type: 'FeatureCollection', features: [] };
        cachedApproachUTurnGeoJSON = { type: 'FeatureCollection', features: [] };
        try {
            if (typeof map !== 'undefined' && map) {
                map.getSource(APPROACH_SOURCE_ID)?.setData(cachedApproachGeoJSON);
                map.getSource(APPROACH_FUTURE_SOURCE_ID)?.setData(cachedApproachFutureGeoJSON);
                map.getSource(APPROACH_TRAVELED_SOURCE_ID)?.setData(cachedApproachTraveledGeoJSON);
                map.getSource(APPROACH_ARROWS_SOURCE_ID)?.setData(cachedApproachArrowsGeoJSON);
                map.getSource(APPROACH_UTURN_SOURCE_ID)?.setData(cachedApproachUTurnGeoJSON);
            }
        } catch (e) {}
    }

    function setFreeNavDestMarker(lngLat) {
        clearFreeNavDestMarker();
        if (typeof map === 'undefined' || !map || !Array.isArray(lngLat) || lngLat.length < 2) return;
        try {
            const el = document.createElement('div');
            el.className = 'pointer-events-none flex flex-col items-center';
            el.innerHTML = `
                <div class="bg-cyan-600 text-white text-[10px] font-black px-2 py-0.5 rounded-full shadow-lg border-2 border-white whitespace-nowrap mb-0.5">🧭 目的地</div>
                <div class="w-4 h-4 rounded-full bg-cyan-500 border-[3px] border-white shadow-lg"></div>
            `;
            freeNavDestMarker = new maplibregl.Marker({
                element: el,
                anchor: 'bottom',
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            })
                .setLngLat([lngLat[0], lngLat[1]])
                .addTo(map);
        } catch (e) {}
    }

    function clearFreeNavDestMarker() {
        if (freeNavDestMarker) {
            try { freeNavDestMarker.remove(); } catch (e) {}
            freeNavDestMarker = null;
        }
    }

    function attachStyleDataListener() {
        if (typeof map === 'undefined' || !map) return;
        // v5.07：zoom 改變即時重切發亮段（靜止縮放也生效；行駛中 GPS 更新本來就會重切）
        if (!isApproachZoomListenerAttached) {
            isApproachZoomListenerAttached = true;
            map.on('zoomend', () => {
                if (isApproachActive && !lastApproachLineIsFallback && lastApproachLineCoords) {
                    setApproachMapLine(lastApproachLineCoords, false, true);
                }
            });
        }
        map.on('styledata', () => {
            if ((isApproachActive || freeNavPreviewRoute) && (cachedApproachGeoJSON.features.length > 0 || cachedApproachTraveledGeoJSON.features.length > 0 || cachedApproachFutureGeoJSON.features.length > 0)) {
                setTimeout(() => {
                    ensureApproachMapLayers();
                    try {
                        map.getSource(APPROACH_TRAVELED_SOURCE_ID)?.setData(cachedApproachTraveledGeoJSON);
                        map.getSource(APPROACH_FUTURE_SOURCE_ID)?.setData(cachedApproachFutureGeoJSON);
                        map.getSource(APPROACH_SOURCE_ID)?.setData(cachedApproachGeoJSON);
                        map.getSource(APPROACH_ARROWS_SOURCE_ID)?.setData(cachedApproachArrowsGeoJSON);
                        map.getSource(APPROACH_UTURN_SOURCE_ID)?.setData(cachedApproachUTurnGeoJSON);
                    } catch (e) {}
                }, 120);
            }
        });
    }

    // ==========================================
    // 4. 頂部既有狀態膠囊掛載（綁定一次於外層固定容器，不新增第二顆按鈕）
    // ==========================================
    let lastStatusPillClickTime = 0;

    function dismissResidualAdminOverlay() {
        const pwdModal = document.getElementById('adminPasswordModal');
        if (pwdModal && !pwdModal.classList.contains('hidden')) {
            pwdModal.classList.add('hidden');
        }
        const pwdInput = document.getElementById('adminPasswordInput');
        if (pwdInput && document.activeElement === pwdInput) {
            try { pwdInput.blur(); } catch (e) {}
        }
    }

    function ensureStatusPillApproachBinding() {
        if (isStatusPillBound && statusPillContainerEl && statusTitleEl) return;
        const titleEl = document.getElementById('appStatusTitle');
        const pillEl = document.getElementById('topStatusPill') || titleEl?.parentElement;
        if (!titleEl || !pillEl) return;

        statusTitleEl = titleEl;
        statusPillContainerEl = pillEl;
        isStatusPillBound = true;

        statusPillContainerEl.addEventListener('click', (e) => {
            if (!isApproachPromptVisible || isApproachActive || !isFollowSessionActive || !targetStartLngLat) return;
            // 徹底阻斷事件冒泡與同層開發者模式監聽，並防連點
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();

            const now = Date.now();
            window._suppressAdminModalUntil = now + 1500;
            dismissResidualAdminOverlay();

            if (now - lastStatusPillClickTime < 800) return;
            lastStatusPillClickTime = now;

            try {
                if (typeof unlockSpeechSynthesis === 'function') unlockSpeechSynthesis();
            } catch (err) {}
            try { if (typeof vibrate === 'function') vibrate(35); } catch (err) {}
            startApproachNavigation();
        }, true);
    }

    function updateStatusPillPromptText(distM) {
        if (!statusTitleEl) statusTitleEl = document.getElementById('appStatusTitle');
        if (!statusTitleEl || !isFinite(distM)) return;
        statusTitleEl.textContent = `前往起點 (${Math.round(distM)}m) · 按我導航`;
    }

    function showPromptButton(distM) {
        ensureStatusPillApproachBinding();
        if (!statusPillContainerEl || !statusTitleEl) return;
        isApproachPromptVisible = true;

        // 顯示「按我導航」期間暫時停用版本號點擊並隱藏版本號，杜絕誤觸開發者密碼視窗
        const verBadge = document.getElementById('appVersionBadge');
        if (verBadge) {
            verBadge.classList.add('hidden', 'pointer-events-none');
        }

        statusPillContainerEl.classList.add('cursor-pointer', 'ring-2', 'ring-blue-500/70', 'active:scale-95', 'transition-transform');
        statusPillContainerEl.setAttribute('role', 'button');
        statusPillContainerEl.title = '點擊啟動前往起點導航';
        updateStatusPillPromptText(distM);

        if (!promptRefreshTimer) {
            promptRefreshTimer = setInterval(() => {
                if (!isApproachPromptVisible || isApproachActive || !isFollowSessionActive) {
                    clearInterval(promptRefreshTimer);
                    promptRefreshTimer = null;
                    return;
                }
                if (isFinite(lastDistToStartM)) {
                    updateStatusPillPromptText(lastDistToStartM);
                }
            }, 1000);
        }
    }

    function hidePromptButton() {
        isApproachPromptVisible = false;
        if (promptRefreshTimer) {
            clearInterval(promptRefreshTimer);
            promptRefreshTimer = null;
        }
        const verBadge = document.getElementById('appVersionBadge');
        if (verBadge) {
            verBadge.classList.remove('hidden', 'pointer-events-none');
        }
        if (statusPillContainerEl) {
            statusPillContainerEl.classList.remove('cursor-pointer', 'ring-2', 'ring-blue-500/70', 'active:scale-95', 'transition-transform');
            statusPillContainerEl.removeAttribute('role');
            statusPillContainerEl.removeAttribute('title');
        }
    }

    // ==========================================
    // 5. 頂部轉彎提示卡 DOM（乾淨寬敞：僅轉向圖示、距離／路名／引擎標記與右側 ✕ 關閉鈕）
    //    ＋ 左下角行車儀表卡（目前時速 ＋ ETA）
    //    ＋ 右下角懸浮控制區（一般/捷徑切換 ＋ 獨立藍色 Google 導航鈕）
    // ==========================================
    function formatEtaClockHHMM(remainingSeconds) {
        const sec = Math.max(0, Math.round(Number(remainingSeconds) || 0));
        const etaDate = new Date(Date.now() + sec * 1000);
        const hh = String(etaDate.getHours()).padStart(2, '0');
        const mm = String(etaDate.getMinutes()).padStart(2, '0');
        return `${hh}:${mm} 抵達`;
    }

    function computeDisplaySpeedKmh(rawSpeedMps) {
        if (typeof rawSpeedMps !== 'number' || !isFinite(rawSpeedMps) || isNaN(rawSpeedMps) || rawSpeedMps < 0) {
            return 0;
        }
        const kmh = rawSpeedMps * 3.6;
        return kmh < 2 ? 0 : Math.round(kmh);
    }

    function syncRoutePrefToggleButtonsUI(isBusy = false) {
        const isNormal = (routePrefMode === 'normal');
        const label = isBusy ? '重算中...' : (isNormal ? '🛣️ 一般' : '⚡ 捷徑');

        if (floatingRoutePrefBtn) {
            floatingRoutePrefBtn.disabled = Boolean(isBusy);
            floatingRoutePrefBtn.className = isNormal
                ? 'bg-slate-900/90 hover:bg-slate-800 backdrop-blur-md text-white text-xs font-black px-3 py-2 rounded-2xl shadow-xl border-2 border-slate-500/80 active:scale-95 transition-all flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-60'
                : 'bg-amber-600/95 hover:bg-amber-700 backdrop-blur-md text-white text-xs font-black px-3 py-2 rounded-2xl shadow-xl border-2 border-amber-300 active:scale-95 transition-all flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-60';
            floatingRoutePrefBtn.innerHTML = isBusy
                ? '<i class="fa-solid fa-spinner fa-spin text-[11px]"></i><span>重算中...</span>'
                : `<span>${label}</span>`;
        }

        if (freeNavPreviewPrefBtn) {
            freeNavPreviewPrefBtn.disabled = Boolean(isBusy);
            freeNavPreviewPrefBtn.className = isNormal
                ? 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 font-black text-[11px] px-2.5 py-1.5 rounded-xl active:scale-95 whitespace-nowrap flex items-center gap-1 flex-shrink-0 disabled:opacity-60'
                : 'bg-amber-100 hover:bg-amber-200 text-amber-800 border border-amber-400 font-black text-[11px] px-2.5 py-1.5 rounded-xl active:scale-95 whitespace-nowrap flex items-center gap-1 flex-shrink-0 disabled:opacity-60';
            freeNavPreviewPrefBtn.innerHTML = isBusy
                ? '<i class="fa-solid fa-spinner fa-spin text-[10px]"></i><span>重算中</span>'
                : `<span>${label}</span>`;
        }
    }

    async function handleToggleRoutePrefMode() {
        const now = Date.now();
        if (isSwitchingRoutePref || isFetchingRoute || (now - lastModeSwitchClickTime) < MODE_SWITCH_COOLDOWN_MS) return;
        lastModeSwitchClickTime = now;
        const prevDistM = freeNavPreviewRoute?.totalDistanceMeters || activeRouteTotalDistM || 0;
        routePrefMode = (routePrefMode === 'normal') ? 'shortcut' : 'normal';
        try { if (typeof vibrate === 'function') vibrate(25); } catch (e) {}

        // 情境 1：目前處於自由導航預覽階段 → 立即重算預覽路線（帶入前次距離以觸發差異化備選）
        if (freeNavPreviewRoute && Array.isArray(freeNavPreviewRoute.destLngLat) && !isApproachActive) {
            isSwitchingRoutePref = true;
            syncRoutePrefToggleButtonsUI(true);
            try {
                await planFreeNavPreviewTo(freeNavPreviewRoute.destLngLat[0], freeNavPreviewRoute.destLngLat[1], true, prevDistM);
            } finally {
                isSwitchingRoutePref = false;
                syncRoutePrefToggleButtonsUI(false);
            }
            return;
        }

        // 情境 2：目前處於導航進行中（前往起點或自由導航）→ 立即重算導航路線（帶入前次距離以觸發差異化備選）
        if (isApproachActive) {
            const dest = activeDestLngLat || targetStartLngLat;
            const origin = resolveValidGpsOrigin();
            if (!dest || !origin) {
                syncRoutePrefToggleButtonsUI(false);
                if (!origin) notifyNoValidGps();
                return;
            }
            isSwitchingRoutePref = true;
            syncRoutePrefToggleButtonsUI(true);
            if (turnRoadEl) {
                turnRoadEl.textContent = `切換為「${routePrefMode === 'normal' ? '一般主幹道' : '捷徑'}」重算中...`;
            }
            try {
                await fetchAndApplyActiveNavigationRoute(
                    origin.lng,
                    origin.lat,
                    dest[0],
                    dest[1],
                    lastVehicleHeading,
                    false,
                    prevDistM
                );
            } finally {
                isSwitchingRoutePref = false;
                syncRoutePrefToggleButtonsUI(false);
            }
            return;
        }

        syncRoutePrefToggleButtonsUI(false);
    }

    function ensureDrivingHudAndFloatingControlsDOM() {
        if (!drivingHudCardEl) {
            const hud = document.createElement('div');
            hud.id = 'navDrivingHudCard';
            hud.className = 'hidden fixed bottom-5 left-3.5 z-[61] rounded-3xl px-4 py-3 pointer-events-none select-none min-w-[168px]';
            // 高對比深色底與明確 inline 色彩，放大車速與抵達時間字級以利車架遠距辨識
            hud.style.cssText = 'background: rgba(15, 23, 42, 0.95) !important; border: 2px solid rgba(148, 163, 184, 0.85) !important; color: #ffffff !important; box-shadow: 0 10px 25px rgba(0, 0, 0, 0.48) !important; backdrop-filter: blur(8px);';
            hud.innerHTML = `
                <div class="flex items-baseline gap-1.5 leading-none">
                    <span id="navDrivingHudSpeed" class="text-[32px] sm:text-[36px] font-black font-mono tracking-tight leading-none" style="color: #ffffff !important; text-shadow: 0 2px 4px rgba(0,0,0,0.75);">0</span>
                    <span class="text-[15px] sm:text-[16px] font-black" style="color: #38bdf8 !important;">km/h</span>
                </div>
                <div id="navDrivingHudEta" class="text-[18px] sm:text-[20px] font-black font-mono mt-1.5 whitespace-nowrap" style="color: #4ade80 !important; text-shadow: 0 1px 3px rgba(0,0,0,0.65);">--:-- 抵達</div>
            `;
            document.body.appendChild(hud);
            drivingHudCardEl = hud;
            drivingHudSpeedEl = hud.querySelector('#navDrivingHudSpeed');
            drivingHudEtaEl = hud.querySelector('#navDrivingHudEta');
        }

        if (!bottomRightControlsEl) {
            const box = document.createElement('div');
            box.id = 'navBottomRightControls';
            // 置於右下角紅色 ✕ 結束鈕（bottom-6, h-14）上方，保留安全間距
            box.className = 'hidden fixed bottom-[5.8rem] right-3.5 z-[61] flex flex-col items-end gap-2 pointer-events-auto select-none';
            box.innerHTML = `
                <button id="navFloatingRoutePrefBtn" type="button" title="切換一般主幹道 / 捷徑模式並重算">
                    <span>🛣️ 一般</span>
                </button>
                <button id="navFloatingGoogleBtn" type="button" class="bg-blue-600 hover:bg-blue-500 text-white text-xs font-black px-3 py-2.5 rounded-2xl shadow-xl border-2 border-white/90 active:scale-95 transition-all flex items-center gap-1.5 whitespace-nowrap" title="開啟 Google Maps 外部導航">
                    <i class="fa-solid fa-diamond-turn-right text-xs"></i>
                    <span>Google 導航</span>
                </button>
            `;

            box.querySelector('#navFloatingRoutePrefBtn')?.addEventListener('click', (e) => {
                e.stopPropagation();
                handleToggleRoutePrefMode();
            });
            box.querySelector('#navFloatingGoogleBtn')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const dest = activeDestLngLat || targetStartLngLat;
                openExternalGoogleMapsNav(dest);
            });

            document.body.appendChild(box);
            bottomRightControlsEl = box;
            floatingRoutePrefBtn = box.querySelector('#navFloatingRoutePrefBtn');
            floatingGoogleNavBtn = box.querySelector('#navFloatingGoogleBtn');
            syncRoutePrefToggleButtonsUI(false);
        }
    }

    function updateDrivingHudUI(rawSpeedMps, remainingDurationSec) {
        ensureDrivingHudAndFloatingControlsDOM();
        if (rawSpeedMps !== undefined) {
            latestRawSpeedMps = rawSpeedMps;
        }
        if (typeof remainingDurationSec === 'number' && isFinite(remainingDurationSec) && remainingDurationSec >= 0) {
            latestRemainingDurationSec = remainingDurationSec;
        }
        if (drivingHudSpeedEl) {
            drivingHudSpeedEl.textContent = String(computeDisplaySpeedKmh(latestRawSpeedMps));
        }
        if (drivingHudEtaEl) {
            drivingHudEtaEl.textContent = latestRemainingDurationSec > 0 || activeRouteTotalDurationSec > 0
                ? formatEtaClockHHMM(latestRemainingDurationSec)
                : '--:-- 抵達';
        }
    }

    function enterActiveNavChrome() {
        ensureDrivingHudAndFloatingControlsDOM();
        const mainUiEl = document.getElementById('mainUI');
        const quickAlertEl = document.getElementById('tacticalQuickAlertBtn');

        if (!isNavChromeImmersed) {
            wasMainUiHiddenBeforeNav = mainUiEl ? mainUiEl.classList.contains('hidden') : true;
            wasQuickAlertHiddenBeforeNav = quickAlertEl ? quickAlertEl.classList.contains('hidden') : true;
            isNavChromeImmersed = true;
        }

        // 統一隱藏底部白色控制面板與左下角黃色 +⚠️ 圖釘按鈕
        mainUiEl?.classList.add('hidden');
        quickAlertEl?.classList.add('hidden');

        // 顯示左下角精簡行車儀表卡與右下角懸浮控制區（一般/捷徑 ＋ 藍色 Google 導航）
        drivingHudCardEl?.classList.remove('hidden');
        bottomRightControlsEl?.classList.remove('hidden');
        syncRoutePrefToggleButtonsUI(isSwitchingRoutePref);
        updateDrivingHudUI(latestRawSpeedMps, latestRemainingDurationSec);

        if (!hudEtaRefreshTimer) {
            hudEtaRefreshTimer = setInterval(() => {
                if (!isApproachActive) {
                    clearInterval(hudEtaRefreshTimer);
                    hudEtaRefreshTimer = null;
                    return;
                }
                updateDrivingHudUI(latestRawSpeedMps, latestRemainingDurationSec);
            }, 15000);
        }
    }

    function exitActiveNavChrome() {
        if (hudEtaRefreshTimer) {
            clearInterval(hudEtaRefreshTimer);
            hudEtaRefreshTimer = null;
        }
        drivingHudCardEl?.classList.add('hidden');
        bottomRightControlsEl?.classList.add('hidden');

        if (isNavChromeImmersed) {
            isNavChromeImmersed = false;
            const mainUiEl = document.getElementById('mainUI');
            const quickAlertEl = document.getElementById('tacticalQuickAlertBtn');
            if (mainUiEl && !wasMainUiHiddenBeforeNav) {
                mainUiEl.classList.remove('hidden');
            }
            if (quickAlertEl && !wasQuickAlertHiddenBeforeNav) {
                quickAlertEl.classList.remove('hidden');
            }
        }
    }

    function ensureTurnCardDOM() {
        if (turnCardEl) return;

        const card = document.createElement('div');
        card.id = 'approachTurnCard';
        // 前往起點導航頂部全寬深色懸浮大卡片（青藍邊框、本體 pointer-events-none 不擋手勢，僅關閉與繞路鈕可點；無圖示時自動隱藏左側方框）
        card.className = 'hidden fixed top-2.5 sm:top-3 left-1/2 -translate-x-1/2 z-[115] w-[95vw] max-w-[540px] bg-slate-900/95 backdrop-blur-md text-white rounded-3xl shadow-2xl border-2 border-cyan-400 px-3 sm:px-3.5 py-2.5 pointer-events-none select-none';
        card.innerHTML = `
            <style>@keyframes approachTurnSpin{to{transform:rotate(360deg)}}</style>
            <div class="flex items-center gap-3">
                <div id="approachTurnIconBox" class="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-cyan-500/25 border-2 border-cyan-300/80 flex items-center justify-center flex-shrink-0 text-white shadow-inner">
                    <div id="approachTurnIcon" class="w-8 h-8 sm:w-9 sm:h-9" aria-hidden="true"></div>
                </div>
                <div class="flex-1 min-w-0">
                    <div class="flex items-baseline gap-2.5 flex-wrap leading-none">
                        <span id="approachTurnDist" class="text-[26px] sm:text-[30px] font-black text-cyan-300 tracking-tight leading-none whitespace-nowrap">-- 公尺</span>
                    </div>
                    <div id="approachTurnAction" class="text-[24px] sm:text-[28px] font-black text-white leading-snug whitespace-nowrap mt-0.5">規劃中...</div>
                    <div id="approachTurnRoad" class="text-[18px] sm:text-[20px] font-extrabold text-slate-100 leading-snug whitespace-normal break-words mt-0.5">正在計算導航路線</div>
                    <div class="flex items-center gap-2 mt-1.5 flex-wrap">
                        <span id="approachStartRem" class="text-[15px] sm:text-[17px] font-black text-amber-300 whitespace-nowrap">距目標 -- 公尺</span>
                        <span id="approachModeBadge" class="hidden text-[11px] font-black bg-amber-500/25 text-amber-300 border border-amber-400/50 px-2 py-0.5 rounded-full whitespace-nowrap">直線方位</span>
                    </div>
                </div>
                <button id="approachCancelBtn" type="button" class="pointer-events-auto w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-slate-200 flex items-center justify-center flex-shrink-0 active:scale-90" title="結束導航">
                    <i class="fa-solid fa-xmark text-base"></i>
                </button>
            </div>
            <!-- 第二層繞路修正出路：僅在重算後仍 > 1.8 倍時顯示「疑似繞遠路」＋ 一鍵「改用 Google 導航」 -->
            <div id="approachDetourRow" class="hidden pointer-events-auto mt-2.5 pt-2.5 border-t border-slate-700/80 flex items-center justify-between gap-2">
                <span id="approachDetourBadge" class="text-[11px] font-black text-orange-300 flex items-center gap-1 whitespace-nowrap">
                    <span>⚠️</span> 疑似繞遠路
                </span>
                <button id="btnDetourSwitchGoogle" type="button" class="bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-black px-2.5 py-1 rounded-xl shadow active:scale-95 transition-all flex items-center gap-1 whitespace-nowrap border border-blue-300/70">
                    <i class="fa-solid fa-diamond-turn-right text-[10px]"></i>
                    <span>改用 Google 導航</span>
                </button>
            </div>
        `;

        card.querySelector('#approachCancelBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeNavMode === 'station') {
                stopStationNavigation(true);
            } else if (activeNavMode === 'free') {
                stopFreeNavigationCompletely();
            } else {
                exitApproachToWaitingOrFollow(false);
            }
        });

        card.querySelector('#btnDetourSwitchGoogle')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const dest = activeDestLngLat || targetStartLngLat;
            openExternalGoogleMapsNav(dest);
        });

        document.body.appendChild(card);
        turnCardEl = card;
        turnIconEl = card.querySelector('#approachTurnIcon');
        turnDistEl = card.querySelector('#approachTurnDist');
        turnActionEl = card.querySelector('#approachTurnAction');
        turnRoadEl = card.querySelector('#approachTurnRoad');
        turnStartRemEl = card.querySelector('#approachStartRem');
        turnModeBadgeEl = card.querySelector('#approachModeBadge');
        turnDetourBadgeEl = card.querySelector('#approachDetourBadge');
        turnDetourRowEl = card.querySelector('#approachDetourRow');
    }


    // ==========================================
    // 自繪 SVG 轉彎圖示（不靠 FontAwesome）：粗圓角白線＋青色輔助線，左側類以鏡射右側保證一致
    // ==========================================
    const TURN_ICON_PATHS = {
        'straight': '<path d="M24 42V17" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M12.5 26L24 12l11.5 14" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'depart': '<circle cx="24" cy="41" r="4" fill="#22d3ee"/><path d="M24 36V17" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M12.5 26L24 12l11.5 14" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'keep-straight': '<path d="M14 42c0-8-3-12-7-16M34 42c0-8 3-12 7-16" stroke="#22d3ee" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/><path d="M24 42V17" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M12.5 26L24 12l11.5 14" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'slight-right': '<path d="M14 42c0-13 7-22 19-27" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M23.5 12.5L37 12l-.5 13.5" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'right': '<path d="M15 42V29c0-7 4-11 11-11h7" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M26 7l12 11-12 11" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'sharp-right': '<path d="M15 42V27c0-8 6-13 14-11l6 2" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M28 9l11 11-13 6" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'uturn': '<path d="M34 42V20c0-7-5-12-11-12S12 13 12 20v13" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M3.5 26L12 37l8.5-11" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'keep-right': '<path d="M20 42V31c0-8-6-13-12-17" stroke="#22d3ee" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/><path d="M20 42V33c0-7 9-8 10-16" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M20.5 20L30 9l9.5 11" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'ramp-on-right': '<path d="M15 42V8" stroke="#22d3ee" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/><path d="M15 42c0-12 9-16 15-24l4-6" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M24 10l12-1-1 12" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'ramp-off-right': '<path d="M16 42V8" stroke="#22d3ee" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/><path d="M16 42V33c0-6 8-8 15-10l2-.5" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M31 13.5L42 21l-10 8.5" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'ramp-straight': '<path d="M11 43L18 12M37 43L30 12" stroke="#22d3ee" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.6"/><path d="M24 40V19" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M14.5 27L24 14l9.5 13" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'merge': '<path d="M12 42c0-10 5-15 12-19M36 42c0-10-5-15-12-19" stroke="#22d3ee" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.75"/><path d="M24 26V16" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M13.5 24L24 11l10.5 13" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'roundabout': '<path d="M17 43v-6c0-3 3-4 7-4" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M24 33a13 13 0 1 0-13-13" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M3.5 14L11 25l7.5-11" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'roundabout-exit': '<path d="M17 43v-6c0-3 3-4 7-4" stroke="#22d3ee" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.7"/><path d="M24 33a13 13 0 0 0 0-26" stroke="#22d3ee" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.7"/><path d="M24 18V10" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M15.5 16L24 6l8.5 10" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
        'arrive': '<path d="M15 43V7" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M18 9h19l-5 7 5 7H18z" fill="#22d3ee"/><path d="M24 9v6h6V9zM30 15v8h-6v-8z" fill="#fff" opacity="0.9"/>',
        'compass': '<circle cx="24" cy="24" r="17" stroke="#22d3ee" stroke-width="4.5" fill="none" opacity="0.8"/><path d="M31 15l-4.5 11.5L15 31l4.5-11.5z" fill="#fff"/><circle cx="24" cy="24" r="2.6" fill="#0f172a"/>',
        'spinner': '<path d="M24 7a17 17 0 1 1-12 5" stroke="#fff" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M7 4l5 10 9-6" stroke="#22d3ee" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
    };
    const TURN_ICON_MIRROR = {
        'slight-left': 'slight-right', 'left': 'right', 'sharp-left': 'sharp-right',
        'keep-left': 'keep-right', 'ramp-on-left': 'ramp-on-right', 'ramp-off-left': 'ramp-off-right',
        'uturn-right': 'uturn'
    };
    function turnIconSvg(iconKey) {
        const key = String(iconKey || '').trim();
        const mirrorOf = TURN_ICON_MIRROR[key];
        const paths = TURN_ICON_PATHS[mirrorOf || key] || TURN_ICON_PATHS['straight'];
        const spin = key === 'spinner' ? ' style="animation: approachTurnSpin 0.9s linear infinite;"' : '';
        const inner = mirrorOf ? `<g transform="translate(48 0) scale(-1 1)">${paths}</g>` : paths;
        return `<svg viewBox="0 0 48 48" class="w-full h-full drop-shadow-md" fill="none" xmlns="http://www.w3.org/2000/svg"${spin}>${inner}</svg>`;
    }

    function updateTurnCardUI({ iconClass, distText, actionText, roadText, startRemM, isFallback }) {
        ensureTurnCardDOM();
        if (!turnCardEl) return;
        const iconBoxEl = turnCardEl.querySelector('#approachTurnIconBox');
        // 自繪 SVG 圖示：iconClass 現在是圖示 key（如 'slight-right'），不再用 FontAwesome
        const iconKey = typeof iconClass === 'string' ? iconClass.trim() : '';
        if (iconBoxEl) iconBoxEl.classList.toggle('hidden', !iconKey);
        if (turnIconEl && iconKey) turnIconEl.innerHTML = turnIconSvg(iconKey);
        if (turnDistEl && distText !== undefined) turnDistEl.textContent = distText;
        if (turnActionEl && actionText !== undefined) {
            const cleanAction = String(actionText || '').trim();
            turnActionEl.textContent = cleanAction;
            const isExtraLong = cleanAction.length > 9;
            turnActionEl.className = isExtraLong
                ? 'text-[20px] sm:text-[24px] font-black text-white leading-snug whitespace-normal break-words mt-0.5'
                : 'text-[24px] sm:text-[28px] font-black text-white leading-snug whitespace-nowrap mt-0.5';
        }
        if (turnRoadEl && roadText !== undefined) {
            const trimmedRoad = String(roadText || '').trim();
            turnRoadEl.textContent = trimmedRoad;
            turnRoadEl.classList.toggle('hidden', !trimmedRoad);
        }
        if (turnStartRemEl && isFinite(startRemM)) {
            const labelPrefix = (activeNavMode === 'station') ? '距下一站' : ((activeNavMode === 'free') ? '距目的地' : '距路線起點');
            turnStartRemEl.textContent = `${labelPrefix} ${formatDistanceText(startRemM)}${getEngineTagSuffix(activeEngineCode)}`;
        }
        if (turnModeBadgeEl) {
            turnModeBadgeEl.classList.toggle('hidden', !isFallback);
        }
        if (turnDetourRowEl) {
            turnDetourRowEl.classList.toggle('hidden', !(isDetourSuspected && !isFallback));
        }
        turnCardEl.classList.remove('hidden');
    }

    function hideTurnCardUI() {
        if (turnCardEl) {
            turnCardEl.classList.add('hidden');
        }
    }

    // ==========================================
    // 6. 自由導航：長按確認彈窗 ＋ 預覽控制列 DOM
    // ==========================================
    function ensureFreeNavConfirmModalDOM() {
        if (freeNavConfirmModalEl) return;

        const modal = document.createElement('div');
        modal.id = 'freeNavConfirmModal';
        modal.className = 'hidden fixed inset-0 bg-black/55 z-[100002] flex items-center justify-center p-4 pointer-events-auto';
        modal.innerHTML = `
            <div class="bg-white w-full max-w-xs rounded-3xl p-4 shadow-2xl border-2 border-cyan-400 flex flex-col gap-3">
                <div class="flex items-center justify-between">
                    <h3 class="text-sm font-black text-cyan-800 flex items-center gap-1.5">
                        <span>🧭</span> 自由導航目的地
                    </h3>
                    <button type="button" id="btnCloseFreeNavConfirm" class="w-7 h-7 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 flex items-center justify-center active:scale-90">
                        <i class="fa-solid fa-xmark text-xs"></i>
                    </button>
                </div>
                <div class="bg-cyan-50 border border-cyan-200 rounded-2xl px-3 py-2 text-center">
                    <div class="text-[10px] font-extrabold text-cyan-700">目標座標</div>
                    <div id="freeNavConfirmCoordText" class="text-xs font-black font-mono text-gray-800 mt-0.5">--</div>
                </div>
                <div class="grid grid-cols-2 gap-2">
                    <button type="button" id="btnCancelFreeNavConfirm" class="bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold py-2.5 rounded-2xl text-xs active:scale-95">
                        取消
                    </button>
                    <button type="button" id="btnConfirmFreeNavHere" class="bg-cyan-600 hover:bg-cyan-700 text-white font-black py-2.5 rounded-2xl text-xs shadow-md active:scale-95 flex items-center justify-center gap-1">
                        <i class="fa-solid fa-location-arrow text-[11px]"></i> 導航到此
                    </button>
                </div>
            </div>
        `;

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeFreeNavConfirmModal();
        });
        modal.querySelector('#btnCloseFreeNavConfirm')?.addEventListener('click', closeFreeNavConfirmModal);
        modal.querySelector('#btnCancelFreeNavConfirm')?.addEventListener('click', closeFreeNavConfirmModal);
        modal.querySelector('#btnConfirmFreeNavHere')?.addEventListener('click', () => {
            const target = freeNavPendingConfirmLngLat ? [...freeNavPendingConfirmLngLat] : null;
            closeFreeNavConfirmModal();
            if (target) {
                planFreeNavPreviewTo(target[0], target[1]);
            }
        });

        document.body.appendChild(modal);
        freeNavConfirmModalEl = modal;
        freeNavConfirmCoordEl = modal.querySelector('#freeNavConfirmCoordText');
    }

    function openFreeNavConfirmModal(lng, lat) {
        ensureFreeNavConfirmModalDOM();
        freeNavPendingConfirmLngLat = [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
        if (freeNavConfirmCoordEl) {
            freeNavConfirmCoordEl.textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
        }
        freeNavConfirmModalEl?.classList.remove('hidden');
    }

    function closeFreeNavConfirmModal() {
        freeNavPendingConfirmLngLat = null;
        freeNavConfirmModalEl?.classList.add('hidden');
    }

    function ensureFreeNavPreviewBarDOM() {
        if (freeNavPreviewBarEl) return;

        const bar = document.createElement('div');
        bar.id = 'freeNavPreviewBar';
        bar.className = 'hidden fixed bottom-4 left-3 right-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-full sm:max-w-md z-[62] bg-white/95 backdrop-blur-md rounded-3xl p-3.5 shadow-2xl border-2 border-cyan-400 pointer-events-auto flex flex-col gap-2.5';
        bar.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-xs font-black text-cyan-800">🧭 自由導航預覽</span>
                        <span id="freeNavPreviewDist" class="text-xs font-black bg-cyan-50 text-cyan-700 border border-cyan-200 px-2 py-0.5 rounded-full whitespace-nowrap">計算中...</span>
                        <span id="freeNavPreviewDetour" class="hidden text-[10px] font-black bg-orange-100 text-orange-700 border border-orange-300 px-2 py-0.5 rounded-full whitespace-nowrap">疑似繞遠路</span>
                    </div>
                    <div id="freeNavPreviewCoord" class="text-[10px] font-bold font-mono text-gray-500 truncate mt-0.5">--</div>
                </div>
                <div class="flex items-center gap-1.5 flex-shrink-0">
                    <button type="button" id="btnFreeNavPreviewPref" title="切換一般主幹道 / 捷徑模式並重算">
                        <span>🛣️ 一般</span>
                    </button>
                    <button type="button" id="btnFreeNavPreviewGoogle" class="bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-black text-[11px] px-2.5 py-1.5 rounded-xl active:scale-95 whitespace-nowrap flex items-center gap-1 flex-shrink-0" title="開啟 Google Maps 外部導航">
                        <i class="fa-solid fa-diamond-turn-right text-[10px]"></i> Google 導航
                    </button>
                </div>
            </div>
            <div class="grid grid-cols-3 gap-2">
                <button type="button" id="btnFreeNavPreviewCancel" class="col-span-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold py-2.5 rounded-2xl text-xs active:scale-95">
                    取消
                </button>
                <button type="button" id="btnFreeNavPreviewStart" class="col-span-2 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-700 hover:to-blue-700 text-white font-black py-2.5 rounded-2xl text-xs shadow-lg active:scale-95 flex items-center justify-center gap-1.5 disabled:opacity-50">
                    <i class="fa-solid fa-play text-[11px]"></i> 開始導航
                </button>
            </div>
        `;

        bar.querySelector('#btnFreeNavPreviewPref')?.addEventListener('click', (e) => {
            e.stopPropagation();
            handleToggleRoutePrefMode();
        });

        bar.querySelector('#btnFreeNavPreviewCancel')?.addEventListener('click', (e) => {
            e.stopPropagation();
            stopFreeNavigationCompletely();
        });

        bar.querySelector('#btnFreeNavPreviewGoogle')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const dest = freeNavPreviewRoute?.destLngLat || activeDestLngLat;
            openExternalGoogleMapsNav(dest);
        });

        bar.querySelector('#btnFreeNavPreviewStart')?.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                if (typeof unlockSpeechSynthesis === 'function') unlockSpeechSynthesis();
            } catch (err) {}
            try { if (typeof vibrate === 'function') vibrate(35); } catch (err) {}
            startFreeNavigationFromPreview();
        });

        document.body.appendChild(bar);
        freeNavPreviewBarEl = bar;
        freeNavPreviewDistEl = bar.querySelector('#freeNavPreviewDist');
        freeNavPreviewDetourEl = bar.querySelector('#freeNavPreviewDetour');
        freeNavPreviewCoordEl = bar.querySelector('#freeNavPreviewCoord');
        freeNavPreviewPrefBtn = bar.querySelector('#btnFreeNavPreviewPref');
        freeNavPreviewStartBtn = bar.querySelector('#btnFreeNavPreviewStart');
        freeNavPreviewGoogleBtn = bar.querySelector('#btnFreeNavPreviewGoogle');
        syncRoutePrefToggleButtonsUI(false);
    }

    function hideFreeNavPreviewBar() {
        if (freeNavPreviewBarEl) {
            freeNavPreviewBarEl.classList.add('hidden');
        }
    }

    // ==========================================
    // 7. Valhalla 與 OSRM Maneuver 統一轉換為頂部轉彎提示卡與語音格式
    // ==========================================
    function parseValhallaManeuver(m, coords) {
        const type = Number(m?.type) || 0;
        let actionText = '直行';
        let iconClass = 'straight';
        let normType = 'turn';

        switch (type) {
            case 1: case 2: case 3:
                actionText = '出發'; iconClass = 'depart'; normType = 'depart'; break;
            case 4: case 5: case 6:
                actionText = (activeNavMode === 'free') ? '抵達目的地' : '抵達路線起點';
                iconClass = 'arrive'; normType = 'arrive'; break;
            case 7: case 8:
                actionText = '直行'; iconClass = 'straight'; break;
            case 9:
                actionText = '靠右轉'; iconClass = 'slight-right'; break;
            case 10:
                actionText = '右轉'; iconClass = 'right'; break;
            case 11:
                actionText = '大幅右轉'; iconClass = 'sharp-right'; break;
            case 12: case 13:
                actionText = '前方迴轉'; iconClass = 'uturn'; break;
            case 14:
                actionText = '大幅左轉'; iconClass = 'sharp-left'; break;
            case 15:
                actionText = '左轉'; iconClass = 'left'; break;
            case 16:
                actionText = '靠左轉'; iconClass = 'slight-left'; break;
            case 17:
                actionText = '直行上匝道'; iconClass = 'ramp-straight'; break;
            case 18:
                actionText = '靠右上匝道'; iconClass = 'ramp-on-right'; break;
            case 19:
                actionText = '靠左上匝道'; iconClass = 'ramp-on-left'; break;
            case 20:
                actionText = '靠右下匝道'; iconClass = 'ramp-off-right'; break;
            case 21:
                actionText = '靠左下匝道'; iconClass = 'ramp-off-left'; break;
            case 22:
                actionText = '保持直行'; iconClass = 'keep-straight'; break;
            case 23:
                actionText = '靠右行駛'; iconClass = 'keep-right'; break;
            case 24:
                actionText = '靠左行駛'; iconClass = 'keep-left'; break;
            case 25: case 37: case 38:
                actionText = '匯入主線'; iconClass = 'merge'; break;
            case 26: {
                const exitNum = Number(m?.roundabout_exit_count) || 0;
                actionText = exitNum > 0 ? `第 ${exitNum} 出口駛出圓環` : '進入圓環';
                iconClass = 'roundabout';
                break;
            }
            case 27:
                actionText = '駛出圓環'; iconClass = 'roundabout-exit'; break;
            default:
                actionText = '直行'; iconClass = 'straight'; break;
        }

        const beginIdx = Math.max(0, Math.min(coords.length - 1, Number(m?.begin_shape_index) || 0));
        const endIdx = Math.max(beginIdx, Math.min(coords.length - 1, Number(m?.end_shape_index) || beginIdx));
        const roadName = (Array.isArray(m?.street_names) && m.street_names.length > 0)
            ? String(m.street_names[0] || '').trim()
            : '';

        return {
            type: normType,
            actionText,
            iconClass,
            roadName,
            distance: (Number(m?.length) || 0) * 1000, // 公里 × 1000 轉公尺
            durationSec: Number(m?.time) || 0,        // 秒
            maneuverLocation: coords[beginIdx] || coords[coords.length - 1],
            stepCoords: coords.slice(beginIdx, endIdx + 1),
            _preSpoken: false,
            _turnSpoken: false
        };
    }

    function parseOsrmManeuver(step) {
        const m = step?.maneuver || {};
        const type = String(m.type || '').toLowerCase();
        const mod = String(m.modifier || '').toLowerCase();
        const exitNum = Number(m.exit) || 0;

        if (type === 'arrive') {
            return {
                actionText: (activeNavMode === 'free') ? '抵達目的地' : '抵達路線起點',
                iconClass: 'arrive'
            };
        }
        if (type === 'roundabout' || type === 'rotary') {
            const exitText = exitNum > 0 ? `第 ${exitNum} 出口駛出圓環` : '進入圓環';
            return { actionText: exitText, iconClass: 'roundabout' };
        }
        if (type === 'on ramp') {
            if (mod.includes('left')) return { actionText: '靠左上匝道', iconClass: 'ramp-on-left' };
            if (mod.includes('right')) return { actionText: '靠右上匝道', iconClass: 'ramp-on-right' };
            return { actionText: '上匝道', iconClass: 'ramp-straight' };
        }
        if (type === 'off ramp') {
            if (mod.includes('left')) return { actionText: '靠左下匝道', iconClass: 'ramp-off-left' };
            if (mod.includes('right')) return { actionText: '靠右下匝道', iconClass: 'ramp-off-right' };
            return { actionText: '下匝道', iconClass: 'ramp-straight' };
        }
        if (type === 'merge') {
            return { actionText: '匯入主線', iconClass: 'merge' };
        }
        if (type === 'fork') {
            if (mod.includes('left')) return { actionText: '靠左行駛', iconClass: 'keep-left' };
            if (mod.includes('right')) return { actionText: '靠右行駛', iconClass: 'keep-right' };
            return { actionText: '保持直行', iconClass: 'keep-straight' };
        }
        if (mod === 'uturn') return { actionText: '前方迴轉', iconClass: 'uturn' };
        if (mod === 'sharp left') return { actionText: '大幅左轉', iconClass: 'sharp-left' };
        if (mod === 'left') return { actionText: '左轉', iconClass: 'left' };
        if (mod === 'slight left') return { actionText: '靠左轉', iconClass: 'slight-left' };
        if (mod === 'sharp right') return { actionText: '大幅右轉', iconClass: 'sharp-right' };
        if (mod === 'right') return { actionText: '右轉', iconClass: 'right' };
        if (mod === 'slight right') return { actionText: '靠右轉', iconClass: 'slight-right' };
        return { actionText: '直行', iconClass: 'straight' };
    }

    // ==========================================
    // 8. 統一雙引擎算路函式（Valhalla 第一順位 → OSRM 無縫降級）
    //    - 「一般 / 捷徑」差異化：拉開參數權重；若重算距離與前次相同，自動嘗試較短距離偏好或另一引擎並取較短者
    //    - 「疑似繞遠路（> 1.8x）」第一層自動修正：自動嘗試替代權重／另一引擎重算，能縮短則直接替換
    // ==========================================
    async function fetchValhallaRouteCandidate(originLng, originLat, destLng, destLat, headingDeg, autoOptions, straightDistanceMeters) {
        try {
            const originLoc = { lat: originLat, lon: originLng };
            const validHeading = normalizeValidHeading(headingDeg);
            if (validHeading !== null) {
                originLoc.heading = validHeading;
                originLoc.heading_tolerance = OSRM_BEARING_TOLERANCE_DEG;
            }
            const payload = {
                locations: [
                    originLoc,
                    { lat: destLat, lon: destLng }
                ],
                costing: 'auto',
                costing_options: {
                    auto: autoOptions
                },
                units: 'kilometers',
                language: 'zh-TW'
            };

            const valRes = (typeof fetchWithTimeout === 'function')
                ? await fetchWithTimeout(VALHALLA_API_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                }, ENGINE_TIMEOUT_MS)
                : await fetch(VALHALLA_API_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

            if (valRes && valRes.ok && valRes.status === 200) {
                const valData = await valRes.json();
                const leg = valData?.trip?.legs?.[0];
                const shapeStr = leg?.shape;
                const decodedCoords = decodePolyline6(shapeStr);
                if (Array.isArray(decodedCoords) && decodedCoords.length >= 2) {
                    const rawManeuvers = Array.isArray(leg?.maneuvers) ? leg.maneuvers : [];
                    const steps = rawManeuvers.map((m, idx) => ({
                        index: idx,
                        ...parseValhallaManeuver(m, decodedCoords)
                    }));
                    const summaryKm = Number(leg?.summary?.length) || Number(valData?.trip?.summary?.length) || 0;
                    const totalDistanceMeters = summaryKm > 0
                        ? summaryKm * 1000
                        : calcPolylineLengthMeters(decodedCoords);
                    const totalDurationSec = Number(leg?.summary?.time) || Number(valData?.trip?.summary?.time) || Math.round(totalDistanceMeters / (25 / 3.6));
                    const detourRatio = straightDistanceMeters > 10
                        ? (totalDistanceMeters / straightDistanceMeters)
                        : 1;

                    return {
                        ok: true,
                        engine: 'V',
                        coords: decodedCoords,
                        steps,
                        totalDistanceMeters,
                        totalDurationSec,
                        straightDistanceMeters,
                        detourRatio,
                        isDetourSuspected: detourRatio > DETOUR_WARNING_RATIO
                    };
                }
            }
        } catch (err) {
            // 逾時、CORS 或解析失敗靜默返回 null
        }
        return null;
    }

    async function fetchOsrmRouteCandidate(originLng, originLat, destLng, destLat, headingDeg, straightDistanceMeters, relaxHeading = false) {
        const startTs = Date.now();
        const validHeading = relaxHeading ? null : normalizeValidHeading(headingDeg);
        const candidateUrls = [];
        if (validHeading !== null) {
            candidateUrls.push(
                `https://router.project-osrm.org/route/v1/driving/${originLng},${originLat};${destLng},${destLat}?steps=true&overview=full&geometries=geojson&bearings=${validHeading},${OSRM_BEARING_TOLERANCE_DEG};&radiuses=${OSRM_ORIGIN_RADIUS_M};unlimited`
            );
        }
        candidateUrls.push(
            `https://router.project-osrm.org/route/v1/driving/${originLng},${originLat};${destLng},${destLat}?steps=true&overview=full&geometries=geojson&radiuses=${OSRM_ORIGIN_RADIUS_M};unlimited`
        );

        for (const url of candidateUrls) {
            const remainingMs = ENGINE_TIMEOUT_MS - (Date.now() - startTs);
            if (remainingMs < 350) break;
            try {
                const res = (typeof fetchWithTimeout === 'function')
                    ? await fetchWithTimeout(url, {}, remainingMs)
                    : await fetch(url);
                if (!res || !res.ok) continue;
                const data = await res.json();
                const osrmRoute = data?.routes?.[0];
                const coords = osrmRoute?.geometry?.coordinates;
                if (data?.code === 'Ok' && Array.isArray(coords) && coords.length >= 2) {
                    const rawSteps = osrmRoute.legs?.[0]?.steps || [];
                    const steps = rawSteps.map((st, idx) => {
                        const parsed = parseOsrmManeuver(st);
                        const loc = Array.isArray(st.maneuver?.location) && st.maneuver.location.length >= 2
                            ? st.maneuver.location
                            : [destLng, destLat];
                        return {
                            index: idx,
                            type: String(st.maneuver?.type || ''),
                            actionText: parsed.actionText,
                            iconClass: parsed.iconClass,
                            roadName: String(st.name || st.ref || '').trim(),
                            distance: Number(st.distance) || 0,
                            durationSec: Number(st.duration) || 0,
                            maneuverLocation: loc,
                            stepCoords: Array.isArray(st.geometry?.coordinates) ? st.geometry.coordinates : [],
                            _preSpoken: false,
                            _turnSpoken: false
                        };
                    });
                    const totalDistanceMeters = Number(osrmRoute.distance) || calcPolylineLengthMeters(coords);
                    const totalDurationSec = Number(osrmRoute.duration) || Math.round(totalDistanceMeters / (25 / 3.6));
                    const detourRatio = straightDistanceMeters > 10
                        ? (totalDistanceMeters / straightDistanceMeters)
                        : 1;

                    return {
                        ok: true,
                        engine: 'O',
                        coords,
                        steps,
                        totalDistanceMeters,
                        totalDurationSec,
                        straightDistanceMeters,
                        detourRatio,
                        isDetourSuspected: detourRatio > DETOUR_WARNING_RATIO
                    };
                }
            } catch (e) {}
        }
        return null;
    }

    async function requestDualEngineRoute(originLng, originLat, destLng, destLat, headingDeg = null, options = {}) {
        if (!isValidLngLat(originLng, originLat) || !isValidLngLat(destLng, destLat)) {
            return { ok: false, noGps: true };
        }

        const straightDistanceMeters = calcDistMeters(originLng, originLat, destLng, destLat);
        const prefAutoOptions = ROUTE_PREF_OPTIONS[routePrefMode] || ROUTE_PREF_OPTIONS.normal;
        const prevDistanceMeters = Number(options?.prevDistanceMeters) || 0;

        // 1. 第一順位：Valhalla；失敗立即無縫降級 OSRM
        let bestResult = await fetchValhallaRouteCandidate(
            originLng, originLat, destLng, destLat, headingDeg, prefAutoOptions, straightDistanceMeters
        );
        if (!bestResult) {
            bestResult = await fetchOsrmRouteCandidate(
                originLng, originLat, destLng, destLat, headingDeg, straightDistanceMeters, false
            );
        }

        if (!bestResult) {
            return {
                ok: false,
                engine: '',
                totalDurationSec: Math.round(straightDistanceMeters / (25 / 3.6)),
                straightDistanceMeters,
                detourRatio: 1,
                isDetourSuspected: false
            };
        }

        const isSameAsPrevious = prevDistanceMeters > 0 && Math.abs(bestResult.totalDistanceMeters - prevDistanceMeters) < 15;
        const needsDetourRetry = Boolean(bestResult.isDetourSuspected);

        // 2. 模式切換距離相同 OR 疑似繞遠路（> 1.8x）：自動嘗試較短距離偏好與另一引擎，並取較短距離路線
        if (isSameAsPrevious || needsDetourRetry) {
            const altCandidates = [];
            const shorterValhallaOpts = { use_highways: 0.0, use_tolls: 0.0, shortest: true, maneuver_penalty: 0 };

            if (bestResult.engine === 'V') {
                // 先試極致最短距離偏好（放寬出發方向角避免被迫繞圈）與 OSRM 另一引擎
                const [altVal, altOsrm] = await Promise.all([
                    fetchValhallaRouteCandidate(originLng, originLat, destLng, destLat, null, shorterValhallaOpts, straightDistanceMeters),
                    fetchOsrmRouteCandidate(originLng, originLat, destLng, destLat, null, straightDistanceMeters, true)
                ]);
                if (altVal) altCandidates.push(altVal);
                if (altOsrm) altCandidates.push(altOsrm);
            } else {
                // 主結果為 OSRM 時，補試放寬方向角 OSRM 與 Valhalla 最短偏好
                const [altOsrmRelaxed, altVal] = await Promise.all([
                    fetchOsrmRouteCandidate(originLng, originLat, destLng, destLat, null, straightDistanceMeters, true),
                    fetchValhallaRouteCandidate(originLng, originLat, destLng, destLat, null, shorterValhallaOpts, straightDistanceMeters)
                ]);
                if (altOsrmRelaxed) altCandidates.push(altOsrmRelaxed);
                if (altVal) altCandidates.push(altVal);
            }

            for (const cand of altCandidates) {
                if (cand && cand.ok && cand.totalDistanceMeters + 15 < bestResult.totalDistanceMeters) {
                    bestResult = cand;
                }
            }
        }

        return bestResult;
    }

    // ==========================================
    // 9. 語音播報（含 80m 高優先級插播，切回時絕不切斷）
    // ==========================================
    function enqueueRoutineApproachVoice(text) {
        if (!text) return;
        if (activeNavMode === 'approach' && hasSpokenNearStart80m) return;
        if (!approachVoiceShouldSpeak(text, Date.now(), approachVoiceHistory)) return;
        if (typeof speakText === 'function') {
            speakText(text);
        } else if (window.VoiceQueue && typeof window.VoiceQueue.enqueue === 'function') {
            window.VoiceQueue.enqueue(text);
        }
    }

    function speakHighPriorityNearStartVoice() {
        const msg = '即將抵達起始點，準備清運';
        if (typeof isVoiceEnabled !== 'undefined' && !isVoiceEnabled) return;
        if (!('speechSynthesis' in window)) return;

        try {
            if (window.VoiceQueue) {
                window.VoiceQueue.queue.length = 0;
                if (window.VoiceQueue.isSpeaking) {
                    if (window.VoiceQueue._watchdogTimer) {
                        clearTimeout(window.VoiceQueue._watchdogTimer);
                        window.VoiceQueue._watchdogTimer = null;
                    }
                    window.VoiceQueue.isSpeaking = false;
                    window._activeSpeechUtterance = null;
                    try { window.speechSynthesis.cancel(); } catch (e) {}
                }
                window.VoiceQueue.recentHistory?.delete(msg);
                window.VoiceQueue.enqueue(msg);
                return;
            }
        } catch (e) {}

        if (typeof speakText === 'function') {
            speakText(msg);
        }
    }

    // ==========================================
    // 10. 進行中導航算路與單向推進引導（前往起點 & 自由導航共用）
    // ==========================================
    function computeRemainingDurationSec(curLng, curLat, distToDestM) {
        if (!isApproachFallbackMode && Array.isArray(approachSteps) && approachSteps.length > 0) {
            let remSec = 0;
            const curIdx = Math.min(currentStepIndex, approachSteps.length - 1);
            const curStep = approachSteps[curIdx];
            if (curStep) {
                const dToM = calcDistMeters(curLng, curLat, curStep.maneuverLocation[0], curStep.maneuverLocation[1]);
                const stepDist = Number(curStep.distance) || 0;
                const stepDur = Number(curStep.durationSec) || 0;
                if (stepDist > 1 && stepDur > 0) {
                    remSec += stepDur * Math.min(1, dToM / stepDist);
                } else {
                    remSec += stepDur;
                }
            }
            for (let i = curIdx + 1; i < approachSteps.length; i++) {
                remSec += Number(approachSteps[i]?.durationSec) || 0;
            }
            if (remSec > 0) return Math.round(remSec);
        }
        if (activeRouteTotalDurationSec > 0 && activeRouteTotalDistM > 1) {
            return Math.max(0, Math.round(activeRouteTotalDurationSec * Math.min(1, distToDestM / activeRouteTotalDistM)));
        }
        return Math.max(0, Math.round(distToDestM / (25 / 3.6)));
    }

    async function fetchAndApplyActiveNavigationRoute(originLng, originLat, destLng, destLat, headingDeg, isSilentRecalc = false, prevDistanceMeters = 0) {
        if (isFetchingRoute) return;
        isFetchingRoute = true;
        lastRecalcTimestamp = Date.now();
        const mySeq = ++fetchSeqId;

        const result = await requestDualEngineRoute(originLng, originLat, destLng, destLat, headingDeg, { prevDistanceMeters });

        isFetchingRoute = false;
        if (mySeq !== fetchSeqId || !isApproachActive) return;

        if (result.ok && Array.isArray(result.coords) && result.coords.length >= 2) {
            isApproachFallbackMode = false;
            activeEngineCode = result.engine;
            isDetourSuspected = Boolean(result.isDetourSuspected);
            activeRouteTotalDistM = Number(result.totalDistanceMeters) || calcPolylineLengthMeters(result.coords);
            activeRouteTotalDurationSec = Number(result.totalDurationSec) || Math.round(activeRouteTotalDistM / (25 / 3.6));
            approachPolylineCoords = result.coords;
            approachSteps = result.steps;
            currentStepIndex = (approachSteps.length > 1 && approachSteps[0].type === 'depart') ? 1 : 0;

            setApproachMapLine(approachPolylineCoords, false);
            evaluateActiveGuidance(originLng, originLat, !isSilentRecalc);
        } else {
            activeEngineCode = '';
            isDetourSuspected = false;
            activateStraightLineFallback(originLng, originLat, !isSilentRecalc);
        }
    }

    function activateStraightLineFallback(curLng, curLat, announceNow = false) {
        const dest = activeDestLngLat || targetStartLngLat;
        if (!dest) return;
        isApproachFallbackMode = true;
        activeEngineCode = '';
        isDetourSuspected = false;
        approachPolylineCoords = [[curLng, curLat], [dest[0], dest[1]]];
        approachSteps = [];
        currentStepIndex = 0;

        setApproachMapLine(approachPolylineCoords, true);

        const distM = calcDistMeters(curLng, curLat, dest[0], dest[1]);
        activeRouteTotalDistM = distM;
        activeRouteTotalDurationSec = Math.round(distM / (25 / 3.6));
        const bearing = calcBearingDeg(curLng, curLat, dest[0], dest[1]);
        const dirZh = bearingToCompassZh(bearing);
        const destName = activeDestLabel || activeTargetRoute?.name || '目的地';

        updateTurnCardUI({
            iconClass: 'compass',
            distText: formatDistanceText(distM),
            actionText: `往${dirZh}方前進`,
            roadText: `直線前往「${destName}」`,
            startRemM: distM,
            isFallback: true
        });
        updateDrivingHudUI(latestRawSpeedMps, activeRouteTotalDurationSec);

        const now = Date.now();
        if (announceNow || (now - lastFallbackSpokenTime > 20000 && !(activeNavMode === 'approach' && hasSpokenNearStart80m))) {
            lastFallbackSpokenTime = now;
            enqueueRoutineApproachVoice(`路網逾時，請往${dirZh}方前進，距離約 ${Math.round(distM)} 公尺`);
        }
    }

    function updateApproachSnappedProgressAndLine(curLng, curLat) {
        if (!Array.isArray(approachPolylineCoords) || approachPolylineCoords.length < 2) {
            approachSnappedState = null;
            return null;
        }
        const proj = projectPointOntoApproachPolyline(curLng, curLat, approachPolylineCoords, approachTraveledSegIdx);
        if (!proj || proj.distMeters > 45) {
            approachSnappedState = null;
            return null;
        }
        if (proj.segIdx >= approachTraveledSegIdx) {
            approachTraveledSegIdx = proj.segIdx;
        }
        const snapPt = [proj.projLng, proj.projLat];
        approachSnappedState = {
            lng: proj.projLng,
            lat: proj.projLat,
            bearing: proj.bearing,
            segIdx: proj.segIdx,
            t: proj.t,
            distMeters: proj.distMeters,
            traveledM: proj.traveledM,
            remainingM: proj.remainingM,
            progressRatio: proj.progressRatio
        };

        const traveledCoords = approachPolylineCoords.slice(0, proj.segIdx + 1);
        traveledCoords.push(snapPt);
        const remainingCoords = [snapPt, ...approachPolylineCoords.slice(proj.segIdx + 1)];
        setApproachTraveledMapLine(traveledCoords);
        setApproachMapLine(remainingCoords, false, true);
        return approachSnappedState;
    }

    function evaluateActiveGuidance(curLng, curLat, isInitialAfterFetch = false) {
        const dest = activeDestLngLat || targetStartLngLat;
        if (!isApproachActive || !dest) return;

        const distToDestM = calcDistMeters(curLng, curLat, dest[0], dest[1]);

        if (isApproachFallbackMode || approachSteps.length === 0) {
            activateStraightLineFallback(curLng, curLat, false);
            return;
        }

        // 即時計算投影吸附點並切分「已行駛灰色段」與「未行駛亮青色段」
        const snapped = updateApproachSnappedProgressAndLine(curLng, curLat);
        const evalLng = snapped ? snapped.lng : curLng;
        const evalLat = snapped ? snapped.lat : curLat;
        const effectiveRemM = (snapped && isFinite(snapped.remainingM)) ? snapped.remainingM : distToDestM;

        // 單向推進 currentStepIndex（絕不往回跳針）
        while (currentStepIndex < approachSteps.length - 1) {
            const curStep = approachSteps[currentStepIndex];
            const nextStep = approachSteps[currentStepIndex + 1];
            const dToCurManeuver = calcDistMeters(
                evalLng, evalLat,
                curStep.maneuverLocation[0], curStep.maneuverLocation[1]
            );

            if (dToCurManeuver <= 18) {
                currentStepIndex++;
                continue;
            }

            if (nextStep.stepCoords.length >= 2) {
                const dToNextSeg = calcPointToPolylineDistM(evalLng, evalLat, nextStep.stepCoords);
                const prevSegCoords = approachSteps[Math.max(0, currentStepIndex - 1)]?.stepCoords || [];
                const dToPrevSeg = prevSegCoords.length >= 2
                    ? calcPointToPolylineDistM(evalLng, evalLat, prevSegCoords)
                    : Infinity;
                if (dToNextSeg <= 18 && dToNextSeg + 8 < dToPrevSeg && dToCurManeuver <= 45) {
                    currentStepIndex++;
                    continue;
                }
            }
            break;
        }

        const step = approachSteps[Math.min(currentStepIndex, approachSteps.length - 1)];
        if (!step) return;

        const distToManeuverM = calcDistMeters(
            evalLng, evalLat,
            step.maneuverLocation[0], step.maneuverLocation[1]
        );
        const fallbackLabel = (activeNavMode === 'station') ? (activeDestLabel || '下一站') : ((activeNavMode === 'free') ? '目的地' : (activeTargetRoute?.name || '路線起點'));
        const rawRoadCandidate = (step.roadName && step.roadName !== 'undefined' && step.roadName !== 'null')
            ? String(step.roadName).trim()
            : '';
        const cleanRoadName = (typeof sanitizeDetectedRoadName === 'function')
            ? sanitizeDetectedRoadName(rawRoadCandidate)
            : (/^(unnamed|road|street|path|track|service|無名路|未命名|前方道路)$/i.test(rawRoadCandidate) ? '' : rawRoadCandidate);
        const prevStep = currentStepIndex > 0 ? approachSteps[currentStepIndex - 1] : null;
        const prevRoadRaw = (prevStep && prevStep.roadName && prevStep.roadName !== 'undefined' && prevStep.roadName !== 'null')
            ? String(prevStep.roadName).trim()
            : '';
        const prevCleanRoad = (typeof sanitizeDetectedRoadName === 'function')
            ? sanitizeDetectedRoadName(prevRoadRaw)
            : prevRoadRaw;
        const isTurnAction = step.actionText.includes('轉') || step.actionText.includes('迴轉');
        const actionWithRoadText = cleanRoadName
            ? (isTurnAction ? `${step.actionText}${cleanRoadName}` : `${step.actionText}，進入 ${cleanRoadName}`)
            : step.actionText;

        // 螢幕轉向提示框 UI：左右轉移除「右轉／左轉」文字，改以 ↱ / ↰ 箭頭搭配有效目標路名（重複目前路名或無效時僅顯示箭頭與距離）
        const isLeftRightTurn = (step.actionText.includes('左轉') || step.actionText.includes('右轉')) && !step.actionText.includes('迴轉');
        let displayActionText = step.actionText;
        let displayRoadSubText = cleanRoadName || (step.type === 'arrive' ? fallbackLabel : '');
        if (isLeftRightTurn) {
            const turnArrow = step.actionText.includes('右轉') ? '↱' : '↰';
            const validDisplayRoad = (cleanRoadName && cleanRoadName !== prevCleanRoad) ? cleanRoadName : '';
            displayActionText = validDisplayRoad ? `${turnArrow} ${validDisplayRoad}` : turnArrow;
            displayRoadSubText = '';
        }

        updateTurnCardUI({
            iconClass: step.iconClass,
            distText: formatDistanceText(distToManeuverM),
            actionText: displayActionText,
            roadText: displayRoadSubText,
            startRemM: effectiveRemM,
            isFallback: false
        });
        const remSec = computeRemainingDurationSec(evalLng, evalLat, effectiveRemM);
        updateDrivingHudUI(latestRawSpeedMps, remSec);

        if (activeNavMode === 'approach' && hasSpokenNearStart80m) return;

        const startVoicePrefix = (activeNavMode === 'station') ? `開始逐站導航，前往${activeDestLabel || '下一站'}` : ((activeNavMode === 'free') ? '開始導航' : '開始前往起點');
        if (isInitialAfterFetch && !step._preSpoken && !step._turnSpoken) {
            if (distToManeuverM <= 35) {
                step._preSpoken = true;
                step._turnSpoken = true;
                enqueueRoutineApproachVoice(`${startVoicePrefix}，前方20公尺${actionWithRoadText}`);
            } else {
                step._preSpoken = true;
                const rounded = distToManeuverM >= 1000
                    ? `${(distToManeuverM / 1000).toFixed(1)} 公里`
                    : `${Math.max(20, Math.round(distToManeuverM / 10) * 10)} 公尺`;
                enqueueRoutineApproachVoice(`${startVoicePrefix}，前方${rounded}${actionWithRoadText}`);
            }
            return;
        }

        const voiceDist = approachVoiceDistances(latestRawSpeedMps);
        if (distToManeuverM <= voiceDist.preM && distToManeuverM > voiceDist.turnM && !step._preSpoken) {
            step._preSpoken = true;
            const roundedM = Math.max(50, Math.round(distToManeuverM / 10) * 10);
            enqueueRoutineApproachVoice(`前方${roundedM}公尺${actionWithRoadText}`);
        } else if (distToManeuverM <= voiceDist.turnM && !step._turnSpoken) {
            step._preSpoken = true;
            step._turnSpoken = true;
            const turnRoundedM = voiceDist.turnM > 38 ? Math.max(50, Math.round(distToManeuverM / 10) * 10) : 20;
            enqueueRoutineApproachVoice(`前方${turnRoundedM}公尺${actionWithRoadText}`);
        }
    }

    // ==========================================
    // 11. 「前往起點導航」啟動／自動切回／結束生命週期
    // ==========================================
    function startApproachNavigation() {
        if (!isFollowSessionActive || !activeTargetRoute || !targetStartLngLat) return;

        const origin = resolveValidGpsOrigin();
        if (!origin) {
            notifyNoValidGps();
            return;
        }

        // 若有殘留自由導航預覽，先清理
        clearFreeNavPreviewOnly();

        activeNavMode = 'approach';
        activeDestLngLat = [targetStartLngLat[0], targetStartLngLat[1]];
        activeDestLabel = activeTargetRoute.name || '路線起點';
        isApproachActive = true;
        isApproachFallbackMode = false;
        activeEngineCode = '';
        isDetourSuspected = false;
        approachPolylineCoords = [];
        approachSteps = [];
        currentStepIndex = 0;
        lastRecalcTimestamp = 0;
        lastFallbackSpokenTime = 0;

        hidePromptButton();
        setRightToolbarCollapsed(true);
        enterActiveNavChrome();
        if (typeof requestScreenWakeLock === 'function') requestScreenWakeLock();

        // 保底確認正式清運路線維持完整原色（未走過進度 index = 0），不被誤染為灰色
        try {
            if (typeof updateProgressRouteLayers === 'function' &&
                Array.isArray(activeTargetRoute?.points) &&
                activeTargetRoute.points.length >= 2 &&
                !(typeof isPowerSaveMapPaused === 'function' && isPowerSaveMapPaused())) {
                updateProgressRouteLayers(activeTargetRoute.points, 0, null, 0);
            }
        } catch (e) {}

        const titleEl = document.getElementById('appStatusTitle');
        if (titleEl) {
            titleEl.innerText = '前往起點導航中';
        }

        const curDistM = calcDistMeters(origin.lng, origin.lat, targetStartLngLat[0], targetStartLngLat[1]);
        updateTurnCardUI({
            iconClass: 'spinner',
            distText: formatDistanceText(curDistM),
            actionText: '規劃中...',
            roadText: `正在規劃前往「${activeDestLabel}」`,
            startRemM: curDistM,
            isFallback: false
        });

        fetchAndApplyActiveNavigationRoute(
            origin.lng,
            origin.lat,
            targetStartLngLat[0],
            targetStartLngLat[1],
            lastVehicleHeading,
            false
        );
    }

    // 無縫切回遵循畫面（嚴禁呼叫 speechSynthesis.cancel() 或 VoiceQueue.clear()，保留抵達提示語音完整念完）
    function switchBackToFollowNavigation() {
        fetchSeqId++;
        isFetchingRoute = false;
        isApproachActive = false;
        activeNavMode = null;
        activeDestLngLat = null;
        activeDestLabel = '';
        isApproachFallbackMode = false;
        activeEngineCode = '';
        isDetourSuspected = false;
        approachPolylineCoords = [];
        approachSteps = [];
        currentStepIndex = 0;

        clearApproachMapLine();
        hideTurnCardUI();
        hidePromptButton();
        exitActiveNavChrome();

        const titleEl = document.getElementById('appStatusTitle');
        if (titleEl && activeTargetRoute?.name) {
            titleEl.innerText = `導航：${activeTargetRoute.name}`;
        }
    }

    function exitApproachToWaitingOrFollow(forceFullStop = false) {
        fetchSeqId++;
        isFetchingRoute = false;
        if (activeNavMode === 'approach') {
            isApproachActive = false;
            activeNavMode = null;
            activeDestLngLat = null;
            activeDestLabel = '';
            isApproachFallbackMode = false;
            activeEngineCode = '';
            isDetourSuspected = false;
            approachPolylineCoords = [];
            approachSteps = [];
            currentStepIndex = 0;
            clearApproachMapLine();
            hideTurnCardUI();
            exitActiveNavChrome();
        }

        if (forceFullStop) {
            isFollowSessionActive = false;
            activeTargetRoute = null;
            targetStartLngLat = null;
            hasSpokenNearStart80m = false;
            lastDistToStartM = Infinity;
            hidePromptButton();
            if (typeof releaseScreenWakeLockIfIdle === 'function') releaseScreenWakeLockIfIdle();
            return;
        }

        if (isFollowSessionActive && isFinite(lastDistToStartM) && lastDistToStartM > MANUAL_PROMPT_THRESHOLD_M) {
            showPromptButton(lastDistToStartM);
        } else {
            hidePromptButton();
        }
    }

    // ==========================================
    // 12. 自由導航（功能開關 ＋ 長按地圖預覽 ＋ 開始導航 ＋ 完整清除）
    // ==========================================
    function clearFreeNavPreviewOnly() {
        freeNavPreviewRoute = null;
        hideFreeNavPreviewBar();
        if (activeNavMode !== 'free') {
            clearFreeNavDestMarker();
            if (!isApproachActive) {
                clearApproachMapLine();
            }
        }
    }

    function stopFreeNavigationCompletely() {
        fetchSeqId++;
        isFetchingRoute = false;
        closeFreeNavConfirmModal();
        freeNavPreviewRoute = null;
        hideFreeNavPreviewBar();
        clearFreeNavDestMarker();

        if (activeNavMode === 'free' || !isFollowSessionActive) {
            isApproachActive = false;
            activeNavMode = null;
            activeDestLngLat = null;
            activeDestLabel = '';
            isApproachFallbackMode = false;
            activeEngineCode = '';
            isDetourSuspected = false;
            approachPolylineCoords = [];
            approachSteps = [];
            currentStepIndex = 0;
            clearApproachMapLine();
            hideTurnCardUI();
            exitActiveNavChrome();
            if (typeof releaseScreenWakeLockIfIdle === 'function') releaseScreenWakeLockIfIdle();
        }
    }

    async function planFreeNavPreviewTo(destLng, destLat, isPrefToggle = false, prevDistanceMeters = 0) {
        // 先清除先前殘留的預覽線、標記與狀態（切換模式重算時保留目的地標記與預覽列防閃爍）
        if (!isPrefToggle) {
            stopFreeNavigationCompletely();
        }

        const origin = resolveValidGpsOrigin();
        if (!origin) {
            notifyNoValidGps();
            return;
        }

        const mySeq = ++fetchSeqId;
        ensureFreeNavPreviewBarDOM();
        setFreeNavDestMarker([destLng, destLat]);

        if (freeNavPreviewDistEl) freeNavPreviewDistEl.textContent = isPrefToggle ? '重算中...' : '算路中...';
        if (freeNavPreviewDetourEl) freeNavPreviewDetourEl.classList.add('hidden');
        if (freeNavPreviewCoordEl) freeNavPreviewCoordEl.textContent = `目標：${destLat.toFixed(6)}, ${destLng.toFixed(6)}`;
        if (freeNavPreviewStartBtn) freeNavPreviewStartBtn.disabled = true;
        syncRoutePrefToggleButtonsUI(isPrefToggle);
        activeDestLngLat = [destLng, destLat];
        freeNavPreviewBarEl?.classList.remove('hidden');

        const result = await requestDualEngineRoute(origin.lng, origin.lat, destLng, destLat, lastVehicleHeading, { prevDistanceMeters });
        if (mySeq !== fetchSeqId) return;

        if (result.ok && Array.isArray(result.coords) && result.coords.length >= 2) {
            freeNavPreviewRoute = {
                ...result,
                destLngLat: [destLng, destLat],
                isFallback: false
            };
            setApproachMapLine(result.coords, false);
            if (freeNavPreviewDistEl) {
                freeNavPreviewDistEl.textContent = `${formatDistanceText(result.totalDistanceMeters)}${getEngineTagSuffix(result.engine)}`;
            }
            if (freeNavPreviewDetourEl) {
                freeNavPreviewDetourEl.classList.toggle('hidden', !result.isDetourSuspected);
            }
        } else {
            // 雙引擎皆失敗時降級直線預覽，仍可開始直線導航或跳轉 Google Maps
            const straightCoords = [[origin.lng, origin.lat], [destLng, destLat]];
            const straightM = calcDistMeters(origin.lng, origin.lat, destLng, destLat);
            freeNavPreviewRoute = {
                ok: false,
                engine: '',
                coords: straightCoords,
                steps: [],
                totalDistanceMeters: straightM,
                totalDurationSec: Math.round(straightM / (25 / 3.6)),
                straightDistanceMeters: straightM,
                detourRatio: 1,
                isDetourSuspected: false,
                destLngLat: [destLng, destLat],
                isFallback: true
            };
            setApproachMapLine(straightCoords, true);
            if (freeNavPreviewDistEl) {
                freeNavPreviewDistEl.textContent = `${formatDistanceText(straightM)} · 直線`;
            }
            if (freeNavPreviewDetourEl) {
                freeNavPreviewDetourEl.classList.add('hidden');
            }
        }

        if (freeNavPreviewStartBtn) freeNavPreviewStartBtn.disabled = false;
        syncRoutePrefToggleButtonsUI(false);

        // 適度縮放地圖視野涵蓋起點與目的地預覽線
        try {
            if (typeof map !== 'undefined' && map && Array.isArray(freeNavPreviewRoute.coords) && freeNavPreviewRoute.coords.length >= 2) {
                if (typeof setCameraFollow === 'function') setCameraFollow(false);
                const bounds = new maplibregl.LngLatBounds();
                freeNavPreviewRoute.coords.forEach(c => bounds.extend([c[0], c[1]]));
                map.fitBounds(bounds, { padding: { top: 90, bottom: 180, left: 45, right: 45 }, duration: 500 });
            }
        } catch (e) {}
    }

    function startFreeNavigationFromPreview() {
        if (!freeNavPreviewRoute || !Array.isArray(freeNavPreviewRoute.destLngLat)) return;

        const origin = resolveValidGpsOrigin();
        if (!origin) {
            notifyNoValidGps();
            return;
        }

        const preview = freeNavPreviewRoute;
        freeNavPreviewRoute = null;
        hideFreeNavPreviewBar();

        activeNavMode = 'free';
        activeDestLngLat = [preview.destLngLat[0], preview.destLngLat[1]];
        activeDestLabel = '自由目的地';
        isApproachActive = true;
        isApproachFallbackMode = Boolean(preview.isFallback);
        activeEngineCode = preview.engine || '';
        isDetourSuspected = Boolean(preview.isDetourSuspected);
        activeRouteTotalDistM = Number(preview.totalDistanceMeters) || calcPolylineLengthMeters(preview.coords);
        activeRouteTotalDurationSec = Number(preview.totalDurationSec) || Math.round(activeRouteTotalDistM / (25 / 3.6));
        approachPolylineCoords = Array.isArray(preview.coords) ? preview.coords.slice() : [];
        approachSteps = Array.isArray(preview.steps) ? preview.steps : [];
        currentStepIndex = (approachSteps.length > 1 && approachSteps[0].type === 'depart') ? 1 : 0;
        lastRecalcTimestamp = Date.now();
        lastFallbackSpokenTime = 0;

        setRightToolbarCollapsed(true);
        enterActiveNavChrome();
        if (typeof requestScreenWakeLock === 'function') requestScreenWakeLock();
        if (typeof setCameraFollow === 'function') setCameraFollow(true);
        setApproachMapLine(approachPolylineCoords, isApproachFallbackMode);
        evaluateActiveGuidance(origin.lng, origin.lat, true);
    }

    function isOtherMapInteractionModeActive() {
        if (typeof isEditingMode !== 'undefined' && isEditingMode) return true;
        if (typeof isManualDrawingMode !== 'undefined' && isManualDrawingMode) return true;
        if (typeof isFurnitureModeActive !== 'undefined' && isFurnitureModeActive) return true;
        if (typeof isRecording !== 'undefined' && isRecording) return true;
        if (typeof isReplaying !== 'undefined' && isReplaying) return true;
        return false;
    }

    function setupFreeNavLongPressGesture() {
        if (typeof map === 'undefined' || !map) return;
        const canvasContainer = map.getCanvasContainer();
        if (!canvasContainer) return;

        let holdTimer = null;
        let startX = 0;
        let startY = 0;
        let pendingLngLat = null;

        function clearHold() {
            if (holdTimer !== null) {
                clearTimeout(holdTimer);
                holdTimer = null;
            }
            pendingLngLat = null;
        }

        function isIgnoredTarget(targetEl) {
            return Boolean(
                targetEl && targetEl.closest &&
                targetEl.closest('.shared-pin-wrapper, .music-marker, .fleet-truck-marker, .pin-s, .pin-e, .furniture-pin-wrapper, .furniture-popup-wrapper, .callout-box-marker, .callout-anchor-dot, .alert-compact-pin, .alert-popup-wrapper')
            );
        }

        canvasContainer.addEventListener('touchstart', (e) => {
            clearHold();
            if (!isFreeNavEnabled || isOtherMapInteractionModeActive()) return;
            if (!e.touches || e.touches.length !== 1) return;
            if (isIgnoredTarget(e.target)) return;

            const touch = e.touches[0];
            startX = touch.clientX;
            startY = touch.clientY;
            const rect = canvasContainer.getBoundingClientRect();
            pendingLngLat = map.unproject([touch.clientX - rect.left, touch.clientY - rect.top]);

            holdTimer = setTimeout(() => {
                holdTimer = null;
                if (!isFreeNavEnabled || isOtherMapInteractionModeActive() || !pendingLngLat) return;
                try { if (typeof vibrate === 'function') vibrate(45); } catch (err) {}
                openFreeNavConfirmModal(pendingLngLat.lng, pendingLngLat.lat);
            }, FREE_NAV_LONG_PRESS_MS);
        }, { passive: true });

        canvasContainer.addEventListener('touchmove', (e) => {
            if (holdTimer === null) return;
            if (!e.touches || e.touches.length !== 1) {
                clearHold();
                return;
            }
            const touch = e.touches[0];
            if (Math.hypot(touch.clientX - startX, touch.clientY - startY) >= FREE_NAV_LONG_PRESS_MOVE_PX) {
                clearHold();
            }
        }, { passive: true });

        canvasContainer.addEventListener('touchend', clearHold, { passive: true });
        canvasContainer.addEventListener('touchcancel', clearHold, { passive: true });

        canvasContainer.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            clearHold();
            if (!isFreeNavEnabled || isOtherMapInteractionModeActive()) return;
            if (isIgnoredTarget(e.target)) return;

            startX = e.clientX;
            startY = e.clientY;
            const rect = canvasContainer.getBoundingClientRect();
            pendingLngLat = map.unproject([e.clientX - rect.left, e.clientY - rect.top]);

            holdTimer = setTimeout(() => {
                holdTimer = null;
                if (!isFreeNavEnabled || isOtherMapInteractionModeActive() || !pendingLngLat) return;
                openFreeNavConfirmModal(pendingLngLat.lng, pendingLngLat.lat);
            }, FREE_NAV_LONG_PRESS_MS);
        });

        canvasContainer.addEventListener('mousemove', (e) => {
            if (holdTimer === null) return;
            if (Math.hypot(e.clientX - startX, e.clientY - startY) >= FREE_NAV_LONG_PRESS_MOVE_PX) {
                clearHold();
            }
        });

        canvasContainer.addEventListener('mouseup', clearHold);
        ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart', 'wheel'].forEach(evtName => {
            map.on(evtName, clearHold);
        });

        map.on('contextmenu', (e) => {
            clearHold();
            if (!isFreeNavEnabled || isOtherMapInteractionModeActive()) return;
            if (isIgnoredTarget(e.originalEvent?.target)) return;
            if (e.originalEvent) e.originalEvent.preventDefault();
            if (e.lngLat) {
                try { if (typeof vibrate === 'function') vibrate(45); } catch (err) {}
                openFreeNavConfirmModal(e.lngLat.lng, e.lngLat.lat);
            }
        });
    }

    // ==========================================
    // 🧭 逐站導航（家具/社區針）：重用 free 引擎算路/轉彎卡/語音，目的地由外部逐站餵入
    // 偏離 >50m 且連續 3 次定位確認、距上次重算 ≥10 秒才自動重算，避免 GPS 飄移誤觸
    // ==========================================
    function startStationNavigation(destLng, destLat, label, callbacks) {
        if (!isValidLngLat(destLng, destLat)) return false;
        const origin = resolveValidGpsOrigin();
        if (!origin) {
            notifyNoValidGps();
            return false;
        }
        clearFreeNavPreviewOnly();
        activeNavMode = 'station';
        activeDestLngLat = [Number(destLng), Number(destLat)];
        activeDestLabel = String(label || '下一站');
        stationNavCallbacks = callbacks || null;
        stationOffRouteCount = 0;
        stationArriveFired = false;
        stationMinDistToDestM = Infinity;
        stationPrevDistToDestM = null;
        stationDistIncreasingCount = 0;
        stationOvershootPrompted = false;
        isApproachActive = true;
        isApproachFallbackMode = false;
        activeEngineCode = '';
        isDetourSuspected = false;
        approachPolylineCoords = [];
        approachSteps = [];
        currentStepIndex = 0;
        lastRecalcTimestamp = 0;
        lastFallbackSpokenTime = 0;
        setFreeNavDestMarker(activeDestLngLat);
        hidePromptButton();
        setRightToolbarCollapsed(true);
        enterActiveNavChrome();
        if (typeof requestScreenWakeLock === 'function') requestScreenWakeLock();
        if (typeof setCameraFollow === 'function') setCameraFollow(true);
        const curDistM = calcDistMeters(origin.lng, origin.lat, activeDestLngLat[0], activeDestLngLat[1]);
        updateTurnCardUI({
            iconClass: 'spinner',
            distText: formatDistanceText(curDistM),
            actionText: '規劃中...',
            roadText: `正在規劃前往「${activeDestLabel}」`,
            startRemM: curDistM,
            isFallback: false
        });
        fetchAndApplyActiveNavigationRoute(origin.lng, origin.lat, activeDestLngLat[0], activeDestLngLat[1], lastVehicleHeading, false);
        return true;
    }

    function stopStationNavigation(notify = true) {
        if (activeNavMode !== 'station') return;
        const cb = stationNavCallbacks;
        fetchSeqId++;
        isFetchingRoute = false;
        stationNavCallbacks = null;
        stationOffRouteCount = 0;
        stationMinDistToDestM = Infinity;
        stationPrevDistToDestM = null;
        stationDistIncreasingCount = 0;
        stationOvershootPrompted = false;
        isApproachActive = false;
        activeNavMode = null;
        activeDestLngLat = null;
        activeDestLabel = '';
        isApproachFallbackMode = false;
        activeEngineCode = '';
        isDetourSuspected = false;
        approachPolylineCoords = [];
        approachSteps = [];
        currentStepIndex = 0;
        clearFreeNavDestMarker();
        clearApproachMapLine();
        hideTurnCardUI();
        exitActiveNavChrome();
        if (typeof releaseScreenWakeLockIfIdle === 'function') releaseScreenWakeLockIfIdle();
        if (notify && cb && typeof cb.onStop === 'function') cb.onStop();
    }

    function handleStationNavLiveGps(lng, lat, heading) {
        if (activeNavMode !== 'station' || !isApproachActive || !activeDestLngLat) return;
        const distToDestM = calcDistMeters(lng, lat, activeDestLngLat[0], activeDestLngLat[1]);
        if (distToDestM <= STATION_NAV_ARRIVE_DIST_M) {
            if (stationArriveFired) return;
            stationArriveFired = true;
            const cb = stationNavCallbacks;
            const label = activeDestLabel;
            try { if (typeof vibrate === 'function') vibrate([120, 60, 120]); } catch (e) {}
            // 外部 callback 負責切下一站（再次 startStationNavigation）或結束（stopStationNavigation）
            if (cb && typeof cb.onArrive === 'function') cb.onArrive(label);
            else stopStationNavigation(true);
            return;
        }
        // v5.11 疑似過站：曾進 100m 內（未觸發 40m 到站）又離開 >150m 且距離連續變大 3 次
        if (distToDestM < stationMinDistToDestM) stationMinDistToDestM = distToDestM;
        if (stationPrevDistToDestM !== null && distToDestM > stationPrevDistToDestM + 3) {
            stationDistIncreasingCount++;
        } else if (stationPrevDistToDestM !== null && distToDestM < stationPrevDistToDestM - 3) {
            stationDistIncreasingCount = 0;
        }
        stationPrevDistToDestM = distToDestM;
        if (stationOvershootShouldPrompt(stationMinDistToDestM, distToDestM, stationDistIncreasingCount, stationOvershootPrompted)) {
            stationOvershootPrompted = true;
            const cbOver = stationNavCallbacks;
            if (cbOver && typeof cbOver.onOvershoot === 'function') cbOver.onOvershoot(activeDestLabel);
        }
        if (!isFetchingRoute && approachPolylineCoords.length < 2 && !isApproachFallbackMode) {
            // 切站時前一站算路可能還在飛被丟棄，補算本段
            fetchAndApplyActiveNavigationRoute(lng, lat, activeDestLngLat[0], activeDestLngLat[1], heading, true);
            return;
        }
        const now = Date.now();
        if (!isFetchingRoute && approachPolylineCoords.length >= 2) {
            const distFromLineM = isApproachFallbackMode
                ? Infinity
                : calcPointToPolylineDistM(lng, lat, approachPolylineCoords);
            if (distFromLineM > STATION_OFF_ROUTE_DIST_M) {
                stationOffRouteCount++;
                if (stationOffRouteCount >= STATION_OFF_ROUTE_CONFIRM_COUNT
                    && (now - lastRecalcTimestamp) > OFF_ROUTE_RECALC_INTERVAL_MS) {
                    stationOffRouteCount = 0;
                    fetchAndApplyActiveNavigationRoute(lng, lat, activeDestLngLat[0], activeDestLngLat[1], heading, true);
                    return;
                }
            } else {
                stationOffRouteCount = 0;
            }
        }
        evaluateActiveGuidance(lng, lat, false);
    }

    function handleFreeNavLiveGps(lng, lat, heading) {
        if (activeNavMode !== 'free' || !isApproachActive || !activeDestLngLat) return;
        const distToDestM = calcDistMeters(lng, lat, activeDestLngLat[0], activeDestLngLat[1]);

        if (distToDestM <= FREE_NAV_ARRIVE_DIST_M) {
            if (typeof speakText === 'function') speakText('已抵達目的地');
            if (typeof showNavAlert === 'function') showNavAlert('🏁', '已抵達自由導航目的地', 'bg-emerald-600');
            try { if (typeof vibrate === 'function') vibrate([120, 60, 120]); } catch (e) {}
            stopFreeNavigationCompletely();
            return;
        }

        const now = Date.now();
        if (!isFetchingRoute && (now - lastRecalcTimestamp) > OFF_ROUTE_RECALC_INTERVAL_MS) {
            const distFromLineM = isApproachFallbackMode
                ? Infinity
                : calcPointToPolylineDistM(lng, lat, approachPolylineCoords);
            if (isApproachFallbackMode || distFromLineM > OFF_ROUTE_RECALC_DIST_M) {
                fetchAndApplyActiveNavigationRoute(lng, lat, activeDestLngLat[0], activeDestLngLat[1], heading, true);
                return;
            }
        }

        evaluateActiveGuidance(lng, lat, false);
    }

    // ==========================================
    // 13. 對外掛載介面（供 navigation.js / map-core.js / config-state.js 最小限度呼叫）
    // ==========================================
    const ApproachNavAPI = {
        onFollowStart(route, currentLngLat, overrideStartLngLat = null, autoStartIfFar = false) {
            if (activeNavMode === 'station') stopStationNavigation(true);
            stopFreeNavigationCompletely();
            exitApproachToWaitingOrFollow(true);
            if (!route || !Array.isArray(route.points) || route.points.length === 0) return;

            isFollowSessionActive = true;
            activeTargetRoute = route;
            const hasOverrideStart = Array.isArray(overrideStartLngLat) && overrideStartLngLat.length >= 2 && isValidLngLat(overrideStartLngLat[0], overrideStartLngLat[1]);
            targetStartLngLat = hasOverrideStart
                ? [Number(overrideStartLngLat[0]), Number(overrideStartLngLat[1])]
                : [Number(route.points[0].lng), Number(route.points[0].lat)];
            hasSpokenNearStart80m = false;

            const validOrigin = resolveValidGpsOrigin();
            const initOrigin = validOrigin || (
                Array.isArray(currentLngLat) && currentLngLat.length >= 2 && isValidLngLat(currentLngLat[0], currentLngLat[1]) &&
                typeof lastValidGpsLng === 'number' && typeof lastValidGpsLat === 'number'
                    ? { lng: currentLngLat[0], lat: currentLngLat[1] }
                    : null
            );

            if (initOrigin) {
                lastVehicleLngLat = [initOrigin.lng, initOrigin.lat];
                const distM = calcDistMeters(
                    initOrigin.lng, initOrigin.lat,
                    targetStartLngLat[0], targetStartLngLat[1]
                );
                lastDistToStartM = distM;
                if (autoStartIfFar && distM > ARRIVE_START_SWITCH_DIST_M) {
                    startApproachGuidance();
                } else if (distM > MANUAL_PROMPT_THRESHOLD_M) {
                    showPromptButton(distM);
                }
            }
        },

        onGpsUpdate(payload) {
            if (!payload) return;
            const { lng, lat, heading, rawSpeedMps, minDistToRoute, distToStart, hasAnnouncedStart } = payload;
            if (!isValidLngLat(lng, lat)) return;

            lastVehicleLngLat = [lng, lat];
            const validH = normalizeValidHeading(heading);
            if (validH !== null) lastVehicleHeading = validH;
            latestRawSpeedMps = (typeof rawSpeedMps === 'number' && isFinite(rawSpeedMps)) ? rawSpeedMps : null;
            if (isApproachActive) {
                updateDrivingHudUI(latestRawSpeedMps);
            }

            // 若目前處於自由導航進行中，獨立處理自由導航
            if (activeNavMode === 'free' && isApproachActive) {
                handleFreeNavLiveGps(lng, lat, lastVehicleHeading);
                return;
            }
            if (activeNavMode === 'station' && isApproachActive) {
                handleStationNavLiveGps(lng, lat, lastVehicleHeading);
                return;
            }

            if (!isFollowSessionActive || !targetStartLngLat) return;

            const curDistToStartM = (typeof distToStart === 'number' && isFinite(distToStart))
                ? distToStart
                : calcDistMeters(lng, lat, targetStartLngLat[0], targetStartLngLat[1]);
            lastDistToStartM = curDistToStartM;

            const curMinDistRouteM = (typeof minDistToRoute === 'number' && isFinite(minDistToRoute))
                ? minDistToRoute
                : Infinity;

            // A. 若「前往起點導航」尚未手動啟動
            if (!isApproachActive) {
                if (hasAnnouncedStart || curDistToStartM <= ARRIVE_START_SWITCH_DIST_M || curMinDistRouteM <= ON_MAIN_ROUTE_SWITCH_DIST_M) {
                    hidePromptButton();
                    return;
                }
                if (curDistToStartM > MANUAL_PROMPT_THRESHOLD_M) {
                    if (!isApproachPromptVisible) {
                        showPromptButton(curDistToStartM);
                    } else {
                        updateStatusPillPromptText(curDistToStartM);
                    }
                } else {
                    hidePromptButton();
                }
                return;
            }

            // B. 「前往起點導航」進行中
            if (!hasSpokenNearStart80m && curDistToStartM <= NEAR_START_VOICE_DIST_M) {
                hasSpokenNearStart80m = true;
                speakHighPriorityNearStartVoice();
            }

            if (curDistToStartM <= ARRIVE_START_SWITCH_DIST_M || curMinDistRouteM <= ON_MAIN_ROUTE_SWITCH_DIST_M) {
                switchBackToFollowNavigation();
                return;
            }

            if (!isFetchingRoute && approachPolylineCoords.length < 2 && !isApproachFallbackMode) {
                fetchAndApplyActiveNavigationRoute(lng, lat, targetStartLngLat[0], targetStartLngLat[1], lastVehicleHeading, false);
                return;
            }

            const now = Date.now();
            if (!isFetchingRoute && (now - lastRecalcTimestamp) > OFF_ROUTE_RECALC_INTERVAL_MS) {
                const distFromApproachLineM = isApproachFallbackMode
                    ? Infinity
                    : calcPointToPolylineDistM(lng, lat, approachPolylineCoords);
                if (isApproachFallbackMode || distFromApproachLineM > OFF_ROUTE_RECALC_DIST_M) {
                    fetchAndApplyActiveNavigationRoute(lng, lat, targetStartLngLat[0], targetStartLngLat[1], lastVehicleHeading, true);
                    return;
                }
            }

            evaluateActiveGuidance(lng, lat, false);
        },

        onIdleGpsUpdate(filtered, rawSpeedMps = null) {
            if (!filtered || !isValidLngLat(filtered.lng, filtered.lat)) return;
            lastVehicleLngLat = [filtered.lng, filtered.lat];
            const validH = normalizeValidHeading(filtered.heading);
            if (validH !== null) lastVehicleHeading = validH;
            latestRawSpeedMps = (typeof rawSpeedMps === 'number' && isFinite(rawSpeedMps)) ? rawSpeedMps : null;

            if (activeNavMode === 'free' && isApproachActive) {
                updateDrivingHudUI(latestRawSpeedMps);
                handleFreeNavLiveGps(filtered.lng, filtered.lat, lastVehicleHeading);
            } else if (activeNavMode === 'station' && isApproachActive) {
                updateDrivingHudUI(latestRawSpeedMps);
                handleStationNavLiveGps(filtered.lng, filtered.lat, lastVehicleHeading);
            }
        },

        isActive() {
            // 僅在「前往起點導航」進行中回傳 true 以隔離正式清運路線進度與灰線渲染
            return Boolean(isApproachActive && activeNavMode === 'approach');
        },

        isAnyNavActive() {
            // 「前往起點導航」或「自由導航」任一進行中皆回傳 true，供 Wake Lock 防休眠判定
            return Boolean(isApproachActive);
        },

        isPromptVisible() {
            return Boolean(isApproachPromptVisible && !isApproachActive);
        },

        isFreeNavEnabled() {
            return Boolean(isFreeNavEnabled);
        },

        toggleFreeNav() {
            isFreeNavEnabled = !isFreeNavEnabled;
            if (!isFreeNavEnabled) {
                stopFreeNavigationCompletely();
            }
            try { if (typeof vibrate === 'function') vibrate(25); } catch (e) {}
            if (typeof renderMapLayerMenuOptions === 'function') {
                renderMapLayerMenuOptions();
            }
            if (typeof showNavAlert === 'function') {
                showNavAlert(
                    '🧭',
                    isFreeNavEnabled ? '自由導航已開啟（長按地圖可設定目的地）' : '自由導航已關閉',
                    isFreeNavEnabled ? 'bg-cyan-600' : 'bg-gray-700'
                );
            }
            return isFreeNavEnabled;
        },

        stop(isManualExit = true) {
            if (activeNavMode === 'station') stopStationNavigation(true);
            if (isManualExit) {
                stopFreeNavigationCompletely();
            }
            exitApproachToWaitingOrFollow(Boolean(isManualExit));
        },

        startStationNavigation,
        stopStationNavigation(notify = true) { stopStationNavigation(notify); },
        isStationNavActive() {
            return Boolean(isApproachActive && activeNavMode === 'station');
        },

        // v5.12：顯示吸附位置（車標/鏡頭用）。傳原始 GPS 座標；未傳則用最近一筆原始定位。
        // ≤30m 回投影點＋路線朝向，>30m/未導航/直線保底回 null（顯示原始位置）。
        getDisplaySnappedPosition(rawLng, rawLat) {
            const lng = isValidLngLat(rawLng, rawLat) ? Number(rawLng)
                : (Array.isArray(lastVehicleLngLat) ? lastVehicleLngLat[0] : NaN);
            const lat = isValidLngLat(rawLng, rawLat) ? Number(rawLat)
                : (Array.isArray(lastVehicleLngLat) ? lastVehicleLngLat[1] : NaN);
            return computeApproachDisplaySnap(lng, lat);
        },

        getSnappedPosition() {
            // v5.12：與顯示吸附同一門檻（≤30m），避免前往起點路徑吸附到 45m 外
            return this.getDisplaySnappedPosition();
        },

        requestDualEngineRoute,
        setRightToolbarCollapsed,
        toggleRightToolbar
    };

    window.ApproachNav = ApproachNavAPI;

    function bootModule() {
        setupRightToolbarCollapseControl();
        attachStyleDataListener();
        setupFreeNavLongPressGesture();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootModule);
    } else {
        bootModule();
    }
})();
