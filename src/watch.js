// ==========================================
// ⌚ 鶯歌清運路線｜手錶精簡版 (Wear OS / Xiaomi Watch 2 Pro)
// 獨立 GAS 選線快取、休眠零耗電單次定位、去回程防呆百分比引擎
// ==========================================

(function (global) {
    'use strict';

    const WATCH_VERSION = 'v4.69';
    const GAS_CLOUD_ROUTES_URL = 'https://script.google.com/macros/s/AKfycbyxFjY5-8e0ZLfX3nMV_C0N3Xf6XIF1YT8Ade5rmupRXNCDkmmCeg2jY1w9o_F8aCf8/exec';
    const GAS_GET_TIMEOUT_MS = 15000;

    // 本機快取鍵值（完全獨立於手機主程式，不依賴手機同步）
    const STORAGE_KEY_ROUTE = 'yingge_watch_cached_route_v1';
    const STORAGE_KEY_STATE = 'yingge_watch_progress_state_v1';

    // 定位與防呆參數
    const GEO_OPTIONS = {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 5000
    };
    const AUTO_LOCATE_DEBOUNCE_MS = 2000;
    const MAX_GPS_ACCURACY_M = 80;
    const MAX_ROUTE_MATCH_DIST_M = 150;
    const FINISH_SNAP_DIST_M = 35;
    const LOCAL_FORWARD_LOOKAHEAD_M = 800;
    const LOCAL_FORWARD_MIN_NODES = 30;
    const RESET_CONFIRM_WINDOW_MS = 3000;

    // ==========================================
    // 📐 純數學與軌跡進度引擎（完全離線本機運算）
    // ==========================================

    function haversineMeters(lat1, lng1, lat2, lng2) {
        const R = 6371000;
        const toRad = Math.PI / 180;
        const dLat = (lat2 - lat1) * toRad;
        const dLng = (lng2 - lng1) * toRad;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function normalizePointTuple(pt) {
        if (!pt) return null;
        let lat, lng;
        if (Array.isArray(pt) && pt.length >= 2) {
            lat = Number(pt[0]);
            lng = Number(pt[1]);
        } else if (typeof pt === 'object') {
            lat = Number(pt.lat !== undefined ? pt.lat : pt.latitude);
            lng = Number(pt.lng !== undefined ? pt.lng : (pt.lon !== undefined ? pt.lon : pt.longitude));
        } else {
            return null;
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        return [
            Math.round(lat * 1e6) / 1e6,
            Math.round(lng * 1e6) / 1e6
        ];
    }

    function normalizePointsArray(rawPoints) {
        if (!Array.isArray(rawPoints)) return [];
        const result = [];
        for (let i = 0; i < rawPoints.length; i++) {
            const tuple = normalizePointTuple(rawPoints[i]);
            if (tuple) result.push(tuple);
        }
        return result;
    }

    function buildCumulativeDistances(points) {
        const n = Array.isArray(points) ? points.length : 0;
        if (n === 0) {
            return { cumDist: new Float64Array(0), totalDist: 0 };
        }
        const cumDist = new Float64Array(n);
        cumDist[0] = 0;
        for (let i = 1; i < n; i++) {
            const d = haversineMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
            cumDist[i] = cumDist[i - 1] + (Number.isFinite(d) && d > 0 ? d : 0);
        }
        return { cumDist, totalDist: cumDist[n - 1] || 0 };
    }

    function findNearestInRange(lat, lng, points, fromIdx, toIdx) {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = fromIdx; i <= toIdx; i++) {
            const d = haversineMeters(lat, lng, points[i][0], points[i][1]);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return { index: bestIdx, dist: bestDist };
    }

    function evaluateRouteProgress(lat, lng, accuracy, points, cumDist, totalDist, prevMatchedIndex) {
        if (!Array.isArray(points) || points.length < 2 || !Number.isFinite(totalDist) || totalDist <= 0) {
            return {
                accepted: false,
                reason: 'zero_length',
                done: 0,
                remain: 100,
                matchedIndex: 0
            };
        }

        if (Number.isFinite(accuracy) && accuracy > MAX_GPS_ACCURACY_M) {
            return {
                accepted: false,
                reason: 'weak_signal',
                accuracy: Math.round(accuracy)
            };
        }

        const lastIdx = points.length - 1;
        const hasPrev = Number.isInteger(prevMatchedIndex) && prevMatchedIndex >= 0 && prevMatchedIndex <= lastIdx;
        let matchedIdx = -1;
        let matchedDist = Infinity;

        if (hasPrev) {
            // 去回程重疊防呆：
            // 1. 先在 [lastMatchedIndex, 局部前方視窗] 找合理距離 (<= 150m) 最近節點，避免去程直接誤跳到同條路上的回程節點
            let localEndIdx = prevMatchedIndex;
            const startCum = cumDist[prevMatchedIndex];
            while (localEndIdx < lastIdx) {
                const movedDist = cumDist[localEndIdx] - startCum;
                const movedNodes = localEndIdx - prevMatchedIndex;
                if (movedDist >= LOCAL_FORWARD_LOOKAHEAD_M && movedNodes >= LOCAL_FORWARD_MIN_NODES) {
                    break;
                }
                localEndIdx++;
            }

            const localBest = findNearestInRange(lat, lng, points, prevMatchedIndex, localEndIdx);
            if (localBest.index !== -1 && localBest.dist <= MAX_ROUTE_MATCH_DIST_M) {
                matchedIdx = localBest.index;
                matchedDist = localBest.dist;
            } else if (localEndIdx < lastIdx) {
                // 2. 若久未喚醒已大幅前進，再於剩餘全段 [localEndIdx + 1, 全線終點] 尋找合理距離 (<= 150m) 最近節點（仍絕不倒退）
                const farBest = findNearestInRange(lat, lng, points, localEndIdx + 1, lastIdx);
                if (farBest.index !== -1 && farBest.dist <= MAX_ROUTE_MATCH_DIST_M) {
                    matchedIdx = farBest.index;
                    matchedDist = farBest.dist;
                } else {
                    matchedDist = Math.min(localBest.dist, farBest.dist);
                }
            } else {
                matchedDist = localBest.dist;
            }
        } else {
            // 首次定位：全線尋找最近節點
            const fullBest = findNearestInRange(lat, lng, points, 0, lastIdx);
            if (fullBest.index !== -1 && fullBest.dist <= MAX_ROUTE_MATCH_DIST_M) {
                matchedIdx = fullBest.index;
                matchedDist = fullBest.dist;
            } else {
                matchedDist = fullBest.dist;
            }
        }

        if (matchedIdx === -1) {
            return {
                accepted: false,
                reason: 'off_route',
                nearestDist: Number.isFinite(matchedDist) ? Math.round(matchedDist) : null
            };
        }

        // 終點收尾：已進入路線末段且距離終點 <= 35m 時自動判定為 100%
        const distToEnd = haversineMeters(lat, lng, points[lastIdx][0], points[lastIdx][1]);
        const progressRatio = cumDist[matchedIdx] / totalDist;
        const remainingRouteDist = totalDist - cumDist[matchedIdx];
        const isNearEndSegment = progressRatio >= 0.75 || remainingRouteDist <= 250 || (lastIdx - matchedIdx) <= 5;

        let done;
        if (isNearEndSegment && distToEnd <= FINISH_SNAP_DIST_M) {
            matchedIdx = lastIdx;
            done = 100;
        } else {
            done = Math.round((cumDist[matchedIdx] / totalDist) * 100);
            if (!Number.isFinite(done) || done < 0) done = 0;
            if (done > 100) done = 100;
        }
        const remain = 100 - done;

        return {
            accepted: true,
            matchedIndex: matchedIdx,
            done,
            remain,
            distToNode: Math.round(matchedDist),
            distToEnd: Math.round(distToEnd),
            accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : null
        };
    }

    // 供 Node 單元測試使用（瀏覽器環境不影響）
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            haversineMeters,
            normalizePointsArray,
            buildCumulativeDistances,
            evaluateRouteProgress
        };
        return;
    }

    // ==========================================
    // ☁️ GAS 雲端路線解析（沿用主系統 GAS API 格式）
    // ==========================================

    function parseTimestampMsSafe(val) {
        if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
        if (typeof val === 'string' && val.trim()) {
            const asNum = Number(val);
            if (Number.isFinite(asNum) && asNum > 0) return asNum;
            const parsed = new Date(val).getTime();
            if (!Number.isNaN(parsed) && parsed > 0) return parsed;
        }
        return 0;
    }

    function normalizeGasRouteItem(rawItem, fallbackKey) {
        if (!rawItem || typeof rawItem !== 'object') return null;

        let innerObj = {};
        let bestInnerScore = -1;
        const innerCandidates = [
            rawItem.payloadJson,
            rawItem.route,
            rawItem.data,
            rawItem.payload,
            rawItem.routeJson,
            rawItem.json
        ];

        for (let i = 0; i < innerCandidates.length; i++) {
            const cand = innerCandidates[i];
            if (!cand) continue;
            let parsedCand = null;
            if (typeof cand === 'string') {
                try {
                    const p = JSON.parse(cand);
                    if (p && typeof p === 'object' && !Array.isArray(p)) parsedCand = p;
                } catch (e) {}
            } else if (typeof cand === 'object' && !Array.isArray(cand)) {
                parsedCand = cand;
            }
            if (!parsedCand) continue;
            const candVer = Math.max(parseInt(parsedCand.version, 10) || 0, parseInt(parsedCand.routeVersion, 10) || 0);
            const candUpd = Math.max(parseTimestampMsSafe(parsedCand.updatedAt), parseTimestampMsSafe(parsedCand.uploadedAt));
            const hasPts = Array.isArray(parsedCand.points) && parsedCand.points.length >= 2 ? 1 : 0;
            const score = hasPts * 1e15 + candVer * 1e13 + candUpd;
            if (score > bestInnerScore) {
                bestInnerScore = score;
                innerObj = parsedCand;
            }
        }

        const outerClean = Object.assign({}, rawItem);
        delete outerClean.payloadJson;
        delete outerClean.route;
        delete outerClean.data;
        delete outerClean.payload;
        delete outerClean.routeJson;
        delete outerClean.json;

        const src = Object.assign({}, innerObj);
        Object.keys(outerClean).forEach(function (k) {
            const v = outerClean[k];
            if (v === undefined || v === null || v === '') return;
            if (k === 'points' && Array.isArray(innerObj.points) && innerObj.points.length > 0) return;
            src[k] = v;
        });

        let rawPoints = src.points;
        if (typeof rawPoints === 'string') {
            try { rawPoints = JSON.parse(rawPoints); } catch (e) { rawPoints = []; }
        }
        const points = normalizePointsArray(rawPoints);
        const name = String(outerClean.name || src.name || '').trim();
        if (!name || points.length < 2) return null;

        const bucket = String(outerClean.bucket || src.bucket || '').trim().toLowerCase();
        const status = String(outerClean.status || src.status || '').trim().toLowerCase();
        if (bucket === 'pending' || status === 'pending') return null;

        const resolvedId = String(
            outerClean.routeId || outerClean.id || outerClean.firebaseKey ||
            src.routeId || src.id || src.firebaseKey || fallbackKey || ''
        ).trim();

        const outerVer = Math.max(parseInt(outerClean.version, 10) || 0, parseInt(outerClean.routeVersion, 10) || 0);
        const innerVer = Math.max(parseInt(innerObj.version, 10) || 0, parseInt(innerObj.routeVersion, 10) || 0);
        const version = Math.max(outerVer, innerVer, 1);

        const outerUpd = Math.max(parseTimestampMsSafe(outerClean.updatedAt), parseTimestampMsSafe(outerClean.uploadedAt));
        const innerUpd = Math.max(parseTimestampMsSafe(innerObj.updatedAt), parseTimestampMsSafe(innerObj.uploadedAt));
        const updatedAt = Math.max(outerUpd, innerUpd);

        return {
            id: resolvedId || ('route_' + name),
            name: name,
            points: points,
            version: version,
            updatedAt: updatedAt
        };
    }

    function deduplicateRoutes(list) {
        const byKey = new Map();
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            const key = (item.id || item.name).toLowerCase();
            const existing = byKey.get(key);
            if (!existing ||
                item.version > existing.version ||
                (item.version === existing.version && item.updatedAt > existing.updatedAt)) {
                byKey.set(key, item);
            }
        }
        const deduped = Array.from(byKey.values());
        deduped.sort(function (a, b) {
            if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
            return a.name.localeCompare(b.name, 'zh-Hant');
        });
        return deduped;
    }

    // ==========================================
    // 💾 本機狀態存取 (localStorage)
    // ==========================================

    function loadCachedRoute() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_ROUTE);
            if (!raw) return null;
            const obj = JSON.parse(raw);
            if (!obj || typeof obj !== 'object' || !obj.name) return null;
            const points = normalizePointsArray(obj.points);
            if (points.length < 2) return null;
            return {
                id: String(obj.id || obj.name),
                name: String(obj.name),
                points: points,
                version: Number(obj.version) || 1,
                savedAt: Number(obj.savedAt) || Date.now()
            };
        } catch (e) {
            return null;
        }
    }

    function saveCachedRoute(routeObj) {
        const payload = {
            id: routeObj.id,
            name: routeObj.name,
            points: routeObj.points,
            version: routeObj.version || 1,
            savedAt: Date.now()
        };
        try {
            localStorage.setItem(STORAGE_KEY_ROUTE, JSON.stringify(payload));
            return true;
        } catch (e) {
            return false;
        }
    }

    function loadProgressState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_STATE);
            if (!raw) {
                return {
                    selectedRouteId: null,
                    lastMatchedIndex: null,
                    lastDonePercent: 0,
                    lastUpdatedAt: null
                };
            }
            const obj = JSON.parse(raw);
            const done = Number.isFinite(Number(obj.lastDonePercent))
                ? Math.max(0, Math.min(100, Math.round(Number(obj.lastDonePercent))))
                : 0;
            const matchedIdx = Number.isInteger(obj.lastMatchedIndex) && obj.lastMatchedIndex >= 0
                ? obj.lastMatchedIndex
                : null;
            const updatedAt = Number.isFinite(Number(obj.lastUpdatedAt)) && Number(obj.lastUpdatedAt) > 0
                ? Number(obj.lastUpdatedAt)
                : null;
            return {
                selectedRouteId: obj.selectedRouteId ? String(obj.selectedRouteId) : null,
                lastMatchedIndex: matchedIdx,
                lastDonePercent: done,
                lastUpdatedAt: updatedAt
            };
        } catch (e) {
            return {
                selectedRouteId: null,
                lastMatchedIndex: null,
                lastDonePercent: 0,
                lastUpdatedAt: null
            };
        }
    }

    function saveProgressState(stateObj) {
        try {
            localStorage.setItem(STORAGE_KEY_STATE, JSON.stringify({
                selectedRouteId: stateObj.selectedRouteId,
                lastMatchedIndex: stateObj.lastMatchedIndex,
                lastDonePercent: stateObj.lastDonePercent,
                lastUpdatedAt: stateObj.lastUpdatedAt
            }));
        } catch (e) {}
    }

    // ==========================================
    // 🖥️ DOM 與執行期狀態
    // ==========================================

    const progressView = document.getElementById('progressView');
    const pickerView = document.getElementById('pickerView');
    const routeSwitchBtn = document.getElementById('routeSwitchBtn');
    const routeNameText = document.getElementById('routeNameText');
    const donePercentText = document.getElementById('donePercentText');
    const remainPercentText = document.getElementById('remainPercentText');
    const statusText = document.getElementById('statusText');
    const locateBtn = document.getElementById('locateBtn');
    const resetBtn = document.getElementById('resetBtn');

    const backToProgressBtn = document.getElementById('backToProgressBtn');
    const refreshRoutesBtn = document.getElementById('refreshRoutesBtn');
    const pickerStatusText = document.getElementById('pickerStatusText');
    const routeListContainer = document.getElementById('routeListContainer');

    let cachedRoute = null;
    let routeCumDist = new Float64Array(0);
    let routeTotalDist = 0;
    let progressState = loadProgressState();
    let fetchedRoutesList = [];

    let isLocating = false;
    let activeLocateToken = 0;
    let lastAutoLocateAt = 0;
    let autoLocateTimer = null;
    let statusTickTimer = null;
    let resetConfirmTimer = null;
    let isResetConfirming = false;
    let fetchAbortController = null;
    let lastStatusOverride = null; // { text, tone }

    // ==========================================
    // 🎨 畫面渲染輔助
    // ==========================================

    function formatRelativeUpdateTime(ts) {
        if (!ts) return '已快取離線可用';
        const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
        if (diffSec < 45) return '剛剛更新';
        const diffMin = Math.floor(diffSec / 60);
        if (diffMin < 60) return diffMin + ' 分鐘前更新';
        const diffHr = Math.floor(diffMin / 60);
        if (diffHr < 24) return diffHr + ' 小時前更新';
        return '已快取離線可用';
    }

    function setStatusDisplay(text, tone) {
        statusText.textContent = text;
        statusText.className = 'status-line' + (tone ? ' is-' + tone : '');
    }

    function renderProgressUI() {
        if (!cachedRoute) return;

        routeNameText.textContent = cachedRoute.name;

        const done = Math.max(0, Math.min(100, Math.round(progressState.lastDonePercent || 0)));
        const remain = 100 - done;

        donePercentText.textContent = done + '%';
        remainPercentText.textContent = '剩餘 ' + remain + '%';

        const isComplete = done >= 100;
        donePercentText.classList.toggle('is-complete', isComplete);
        remainPercentText.classList.toggle('is-complete', isComplete);

        if (isLocating) {
            locateBtn.disabled = true;
            locateBtn.textContent = '📡 定位中...';
            setStatusDisplay('單次定位中...', '');
        } else {
            locateBtn.disabled = false;
            locateBtn.textContent = '🔄 更新位置';
            if (lastStatusOverride) {
                setStatusDisplay(lastStatusOverride.text, lastStatusOverride.tone);
            } else {
                const rel = formatRelativeUpdateTime(progressState.lastUpdatedAt);
                setStatusDisplay(rel, progressState.lastUpdatedAt ? 'ok' : '');
            }
        }
    }

    function showProgressView() {
        pickerView.classList.add('hidden');
        progressView.classList.remove('hidden');
        renderProgressUI();
        startVisibleStatusTicker();
    }

    function showPickerView(shouldFetchIfEmpty) {
        stopVisibleStatusTicker();
        cancelResetConfirm();
        progressView.classList.add('hidden');
        pickerView.classList.remove('hidden');

        if (cachedRoute) {
            backToProgressBtn.classList.remove('hidden');
        } else {
            backToProgressBtn.classList.add('hidden');
        }

        renderRouteList();
        if (shouldFetchIfEmpty && fetchedRoutesList.length === 0) {
            fetchRoutesFromGas();
        }
    }

    function renderRouteList() {
        routeListContainer.innerHTML = '';
        const list = fetchedRoutesList.length > 0
            ? fetchedRoutesList
            : (cachedRoute ? [cachedRoute] : []);

        if (list.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-hint';
            empty.textContent = navigator.onLine
                ? '尚無路線資料，請點擊上方「重整清單」'
                : '目前離線且無快取路線，連線後請點擊「重整清單」';
            routeListContainer.appendChild(empty);
            return;
        }

        const currentId = cachedRoute ? cachedRoute.id : null;
        const frag = document.createDocumentFragment();

        for (let i = 0; i < list.length; i++) {
            const route = list[i];
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'route-item' + (currentId && route.id === currentId ? ' is-selected' : '');

            const nameSpan = document.createElement('span');
            nameSpan.className = 'route-item-name';
            nameSpan.textContent = route.name;
            btn.appendChild(nameSpan);

            if (currentId && route.id === currentId) {
                const tagSpan = document.createElement('span');
                tagSpan.className = 'route-item-tag';
                tagSpan.textContent = '目前';
                btn.appendChild(tagSpan);
            }

            btn.addEventListener('click', function () {
                selectRoute(route);
            });

            frag.appendChild(btn);
        }

        routeListContainer.appendChild(frag);
    }

    function setActiveRouteGeometry(routeObj) {
        cachedRoute = routeObj;
        const built = buildCumulativeDistances(routeObj.points);
        routeCumDist = built.cumDist;
        routeTotalDist = built.totalDist;
    }

    function selectRoute(routeObj) {
        const isDifferentRoute = !cachedRoute || cachedRoute.id !== routeObj.id;
        const savedOk = saveCachedRoute(routeObj);

        setActiveRouteGeometry(routeObj);

        if (isDifferentRoute) {
            progressState = {
                selectedRouteId: routeObj.id,
                lastMatchedIndex: null,
                lastDonePercent: 0,
                lastUpdatedAt: null
            };
        } else {
            progressState.selectedRouteId = routeObj.id;
            if (progressState.lastMatchedIndex !== null &&
                progressState.lastMatchedIndex >= routeObj.points.length) {
                progressState.lastMatchedIndex = null;
                progressState.lastDonePercent = 0;
            }
        }
        saveProgressState(progressState);

        lastStatusOverride = savedOk
            ? { text: '已快取離線可用', tone: 'ok' }
            : { text: '本機儲存空間不足', tone: 'warn' };

        showProgressView();
        requestSingleLocation(true);
    }

    // ==========================================
    // 🌐 GAS 路線清單讀取（具逾時與背景中止保護）
    // ==========================================

    async function fetchRoutesFromGas() {
        if (fetchAbortController) {
            try { fetchAbortController.abort(); } catch (e) {}
            fetchAbortController = null;
        }

        if (!navigator.onLine) {
            pickerStatusText.textContent = cachedRoute
                ? '目前離線（下方顯示已快取路線）'
                : '目前離線，請連線後再重整';
            pickerStatusText.className = 'picker-status is-error';
            renderRouteList();
            return;
        }

        refreshRoutesBtn.disabled = true;
        pickerStatusText.textContent = '連線讀取路線清單中...';
        pickerStatusText.className = 'picker-status';

        const controller = new AbortController();
        fetchAbortController = controller;
        const timeoutId = setTimeout(function () {
            try { controller.abort(); } catch (e) {}
        }, GAS_GET_TIMEOUT_MS);

        try {
            const url = GAS_CLOUD_ROUTES_URL + '?type=routes&action=list&bucket=shared&_t=' + Date.now();
            const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                redirect: 'follow',
                signal: controller.signal
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);

            const text = await res.text();
            const parsed = text ? JSON.parse(text) : {};
            if (parsed && parsed.ok === false) {
                throw new Error(parsed.error || parsed.message || '雲端路線回傳錯誤');
            }

            let rawList = [];
            if (Array.isArray(parsed && parsed.routes)) {
                rawList = parsed.routes;
            } else if (Array.isArray(parsed && parsed.data)) {
                rawList = parsed.data;
            } else if (Array.isArray(parsed)) {
                rawList = parsed;
            } else if (parsed && typeof parsed === 'object') {
                const candObj = (parsed.routes && typeof parsed.routes === 'object') ? parsed.routes : parsed;
                rawList = Object.keys(candObj)
                    .filter(function (k) { return candObj[k] && typeof candObj[k] === 'object'; })
                    .map(function (k) { return Object.assign({ firebaseKey: k }, candObj[k]); });
            }

            const normalized = [];
            for (let i = 0; i < rawList.length; i++) {
                const rec = normalizeGasRouteItem(rawList[i], 'gas_' + i);
                if (rec) normalized.push(rec);
            }

            fetchedRoutesList = deduplicateRoutes(normalized);
            pickerStatusText.textContent = fetchedRoutesList.length > 0
                ? '共 ' + fetchedRoutesList.length + ' 條路線（點擊即可快取）'
                : '雲端目前無可用路線';
            pickerStatusText.className = 'picker-status';
            renderRouteList();
        } catch (err) {
            if (err && err.name === 'AbortError') {
                if (!document.hidden) {
                    pickerStatusText.textContent = '連線逾時，請稍後重整';
                    pickerStatusText.className = 'picker-status is-error';
                }
            } else {
                pickerStatusText.textContent = '讀取失敗，請檢查網路後重整';
                pickerStatusText.className = 'picker-status is-error';
            }
            renderRouteList();
        } finally {
            clearTimeout(timeoutId);
            if (fetchAbortController === controller) {
                fetchAbortController = null;
            }
            refreshRoutesBtn.disabled = false;
        }
    }

    // ==========================================
    // 📍 休眠零耗電：單次定位 + 喚醒 2 秒防抖
    // （嚴禁使用 navigator.geolocation.watchPosition）
    // ==========================================

    function requestSingleLocation(isManual) {
        if (document.hidden) return;
        if (!cachedRoute || progressView.classList.contains('hidden')) return;
        if (isLocating && !isManual) return;

        if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
            lastStatusOverride = { text: '裝置不支援 GPS 定位', tone: 'error' };
            renderProgressUI();
            return;
        }

        const myToken = ++activeLocateToken;
        isLocating = true;
        lastAutoLocateAt = Date.now();
        lastStatusOverride = null;
        renderProgressUI();

        navigator.geolocation.getCurrentPosition(
            function onSuccess(pos) {
                if (myToken !== activeLocateToken || document.hidden) return;
                isLocating = false;

                const coords = pos && pos.coords;
                if (!coords || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) {
                    lastStatusOverride = { text: '無法取得有效座標', tone: 'warn' };
                    renderProgressUI();
                    return;
                }

                const result = evaluateRouteProgress(
                    coords.latitude,
                    coords.longitude,
                    coords.accuracy,
                    cachedRoute.points,
                    routeCumDist,
                    routeTotalDist,
                    progressState.lastMatchedIndex
                );

                if (result.accepted) {
                    progressState.lastMatchedIndex = result.matchedIndex;
                    progressState.lastDonePercent = result.done;
                    progressState.lastUpdatedAt = Date.now();
                    saveProgressState(progressState);
                    lastStatusOverride = null;
                } else if (result.reason === 'zero_length') {
                    progressState.lastDonePercent = 0;
                    lastStatusOverride = { text: '路線長度異常 (0%)', tone: 'warn' };
                } else if (result.reason === 'weak_signal') {
                    // 保留上次有效百分比與節點索引
                    lastStatusOverride = {
                        text: '訊號較弱 (±' + result.accuracy + 'm)',
                        tone: 'warn'
                    };
                } else {
                    // 距離路線過遠：保留上次有效百分比與節點索引
                    const distHint = result.nearestDist ? ' (距' + result.nearestDist + 'm)' : '';
                    lastStatusOverride = {
                        text: '未在路線上' + distHint,
                        tone: 'warn'
                    };
                }

                renderProgressUI();
            },
            function onError(err) {
                if (myToken !== activeLocateToken || document.hidden) return;
                isLocating = false;

                let msg = '定位失敗，請稍後再試';
                if (err && err.code === 1) {
                    msg = '請允許手錶定位權限';
                } else if (err && err.code === 2) {
                    msg = 'GPS 訊號無法取得';
                } else if (err && err.code === 3) {
                    msg = '定位逾時，請按更新';
                }
                lastStatusOverride = { text: msg, tone: 'warn' };
                renderProgressUI();
            },
            GEO_OPTIONS
        );
    }

    function scheduleAutoLocate() {
        if (document.hidden) return;
        if (!cachedRoute || progressView.classList.contains('hidden')) return;

        if (autoLocateTimer) {
            clearTimeout(autoLocateTimer);
            autoLocateTimer = null;
        }

        const elapsed = Date.now() - lastAutoLocateAt;
        if (elapsed < AUTO_LOCATE_DEBOUNCE_MS) {
            const waitMs = AUTO_LOCATE_DEBOUNCE_MS - elapsed;
            autoLocateTimer = setTimeout(function () {
                autoLocateTimer = null;
                if (!document.hidden) {
                    requestSingleLocation(false);
                }
            }, waitMs);
            return;
        }

        // 避免 visibilitychange 與 focus 同毫秒連發：統一收斂在短防抖後單次觸發
        autoLocateTimer = setTimeout(function () {
            autoLocateTimer = null;
            if (!document.hidden && (Date.now() - lastAutoLocateAt >= AUTO_LOCATE_DEBOUNCE_MS)) {
                requestSingleLocation(false);
            }
        }, 120);
    }

    function startVisibleStatusTicker() {
        stopVisibleStatusTicker();
        if (document.hidden) return;
        statusTickTimer = setInterval(function () {
            if (document.hidden) {
                stopVisibleStatusTicker();
                return;
            }
            if (!isLocating && !lastStatusOverride && progressState.lastUpdatedAt) {
                setStatusDisplay(formatRelativeUpdateTime(progressState.lastUpdatedAt), 'ok');
            }
        }, 30000);
    }

    function stopVisibleStatusTicker() {
        if (statusTickTimer) {
            clearInterval(statusTickTimer);
            statusTickTimer = null;
        }
    }

    function cancelResetConfirm() {
        if (resetConfirmTimer) {
            clearTimeout(resetConfirmTimer);
            resetConfirmTimer = null;
        }
        isResetConfirming = false;
        resetBtn.textContent = '重設';
        resetBtn.classList.remove('is-confirm');
    }

    // 進入背景／休眠時：立即中止所有未完成定位、網路請求與計時器，確保休眠零耗電
    function stopAllBackgroundActivity() {
        activeLocateToken++;
        isLocating = false;

        if (autoLocateTimer) {
            clearTimeout(autoLocateTimer);
            autoLocateTimer = null;
        }
        stopVisibleStatusTicker();
        cancelResetConfirm();

        if (fetchAbortController) {
            try { fetchAbortController.abort(); } catch (e) {}
            fetchAbortController = null;
        }

        if (locateBtn) {
            locateBtn.disabled = false;
            locateBtn.textContent = '🔄 更新位置';
        }
    }

    // ==========================================
    // 🎯 事件綁定與初始化
    // ==========================================

    routeSwitchBtn.addEventListener('click', function () {
        showPickerView(true);
    });

    backToProgressBtn.addEventListener('click', function () {
        if (cachedRoute) {
            showProgressView();
        }
    });

    refreshRoutesBtn.addEventListener('click', function () {
        fetchRoutesFromGas();
    });

    locateBtn.addEventListener('click', function () {
        if (isLocating) return;
        cancelResetConfirm();
        requestSingleLocation(true);
    });

    resetBtn.addEventListener('click', function () {
        if (!cachedRoute) return;
        if (!isResetConfirming) {
            isResetConfirming = true;
            resetBtn.textContent = '確定重設?';
            resetBtn.classList.add('is-confirm');
            resetConfirmTimer = setTimeout(cancelResetConfirm, RESET_CONFIRM_WINDOW_MS);
            return;
        }
        cancelResetConfirm();
        progressState.lastMatchedIndex = null;
        progressState.lastDonePercent = 0;
        progressState.lastUpdatedAt = null;
        saveProgressState(progressState);
        lastStatusOverride = { text: '已重設進度', tone: '' };
        renderProgressUI();
    });

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            stopAllBackgroundActivity();
        } else if (cachedRoute && !progressView.classList.contains('hidden')) {
            startVisibleStatusTicker();
            scheduleAutoLocate();
        }
    });

    window.addEventListener('focus', function () {
        if (!document.hidden && cachedRoute && !progressView.classList.contains('hidden')) {
            startVisibleStatusTicker();
            scheduleAutoLocate();
        }
    });

    window.addEventListener('pagehide', stopAllBackgroundActivity);

    // 註冊現有 Service Worker，讓手錶直接開 /watch.html 也能離線開啟頁面
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('./sw.js?v=' + WATCH_VERSION.replace(/^v/, '')).catch(function () {});
        });
    }

    // 啟動：優先從本機 localStorage 還原上次選線與進度（即使分頁被手錶系統回收仍無縫接續）
    (function bootstrap() {
        const storedRoute = loadCachedRoute();
        if (storedRoute) {
            setActiveRouteGeometry(storedRoute);
            if (progressState.selectedRouteId && progressState.selectedRouteId !== storedRoute.id) {
                progressState = {
                    selectedRouteId: storedRoute.id,
                    lastMatchedIndex: null,
                    lastDonePercent: 0,
                    lastUpdatedAt: null
                };
                saveProgressState(progressState);
            } else {
                progressState.selectedRouteId = storedRoute.id;
                if (progressState.lastMatchedIndex !== null &&
                    progressState.lastMatchedIndex >= storedRoute.points.length) {
                    progressState.lastMatchedIndex = null;
                    progressState.lastDonePercent = 0;
                    saveProgressState(progressState);
                }
            }
            showProgressView();
            if (!document.hidden) {
                requestSingleLocation(false);
            }
        } else {
            showPickerView(true);
        }
    })();
})(typeof window !== 'undefined' ? window : globalThis);
