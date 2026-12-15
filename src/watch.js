// ==========================================
// ⌚ 鶯歌清運路線｜手錶精簡版 (Wear OS / Xiaomi Watch 2 Pro)
// 獨立 GAS 選線快取、休眠零耗電單次定位、去回程防呆百分比引擎
// ==========================================

(function (global) {
    'use strict';

    const WATCH_VERSION = 'v4.74';
    const GAS_CLOUD_ROUTES_URL = 'https://script.google.com/macros/s/AKfycbyxFjY5-8e0ZLfX3nMV_C0N3Xf6XIF1YT8Ade5rmupRXNCDkmmCeg2jY1w9o_F8aCf8/exec';
    const GAS_GET_TIMEOUT_MS = 25000;
    const GAS_GET_TIMEOUT_SEC = Math.round(GAS_GET_TIMEOUT_MS / 1000);
    const CLOUD_ROUTES_IDB_NAME = 'yingge_cloud_routes_idb_v1';
    const CLOUD_ROUTES_IDB_STORE = 'snapshot';

    // 本機快取鍵值（完全獨立於手機主程式，不依賴手機同步）
    const STORAGE_KEY_ROUTE = 'yingge_watch_cached_route_v1';
    const STORAGE_KEY_CATALOG = 'yingge_watch_route_catalog_v1';
    const STORAGE_KEY_STATE = 'yingge_watch_progress_state_v1';

    // 定位與防呆參數（步驟 1 快速借用系統快取 ＋ 步驟 2 限時 45 秒 GPS 暖機抓到即停）
    const GEO_FAST_OPTIONS = {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 120000
    };
    const GEO_WARMUP_OPTIONS = {
        enableHighAccuracy: true,
        timeout: 45000,
        maximumAge: 0
    };
    const GEO_WARMUP_FUSE_MS = 45000;
    // v4.74 修復：第一步也要有程式自己的保險絲，且全程有總逾時，
    // 不能只靠瀏覽器 timeout（手錶瀏覽器卡在權限/定位服務時可能永不回呼）
    const GEO_FAST_FUSE_MS = 12000;
    const GEO_TOTAL_FUSE_MS = 60000;
    const AUTO_LOCATE_DEBOUNCE_MS = 2000;
    const MAX_GPS_ACCURACY_M = 200;
    // 粗定位（>200m）不再整筆丟掉：逾時後若最佳精度在 500m 內，先顯示約略進度
    const MAX_COARSE_ACCURACY_M = 500;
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

    function evaluateRouteProgress(lat, lng, accuracy, points, cumDist, totalDist, prevMatchedIndex, maxAccuracyM) {
        if (!Array.isArray(points) || points.length < 2 || !Number.isFinite(totalDist) || totalDist <= 0) {
            return {
                accepted: false,
                reason: 'zero_length',
                done: 0,
                remain: 100,
                matchedIndex: 0
            };
        }

        const accuracyLimit = Number.isFinite(maxAccuracyM) ? maxAccuracyM : MAX_GPS_ACCURACY_M;
        if (Number.isFinite(accuracy) && accuracy > accuracyLimit) {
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
            evaluateRouteProgress,
            normalizeGasRouteItem,
            deduplicateRoutes,
            parseGasRoutesPayload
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
        const hasPointsField = rawPoints !== undefined && rawPoints !== null;
        if (typeof rawPoints === 'string') {
            try { rawPoints = JSON.parse(rawPoints); } catch (e) { rawPoints = []; }
        }
        const points = normalizePointsArray(rawPoints);
        const name = String(outerClean.name || src.name || '').trim();
        if (!name) return null;

        const bucket = String(outerClean.bucket || src.bucket || '').trim().toLowerCase();
        const status = String(outerClean.status || src.status || '').trim().toLowerCase();
        if (bucket === 'pending' || status === 'pending') return null;

        const resolvedRouteId = String(outerClean.routeId || src.routeId || '').trim();
        const resolvedKey = String(
            outerClean.firebaseKey || outerClean.routeId || outerClean.id ||
            src.firebaseKey || src.routeId || src.id || fallbackKey || ''
        ).trim();
        const resolvedId = String(outerClean.id || src.id || resolvedKey || ('route_' + name)).trim();

        // 若伺服器回傳已含內層 route/payload 或 points 欄位但節點不足 2 點（例如空白未命名紀錄），與主程式一致忽略
        // 若伺服器僅回傳純清單摘要（無內層物件且不含 points 欄位），保留供兩段式點選時再抓座標
        const hasFullRecordContainer = bestInnerScore >= 0 || hasPointsField;
        const needsDetailFetch = !hasFullRecordContainer;
        if (hasFullRecordContainer && points.length < 2) return null;

        const outerVer = Math.max(parseInt(outerClean.version, 10) || 0, parseInt(outerClean.routeVersion, 10) || 0);
        const innerVer = Math.max(parseInt(innerObj.version, 10) || 0, parseInt(innerObj.routeVersion, 10) || 0);
        const version = Math.max(outerVer, innerVer, 1);

        const outerUpd = Math.max(parseTimestampMsSafe(outerClean.updatedAt), parseTimestampMsSafe(outerClean.uploadedAt));
        const innerUpd = Math.max(parseTimestampMsSafe(innerObj.updatedAt), parseTimestampMsSafe(innerObj.uploadedAt));
        const updatedAt = Math.max(outerUpd, innerUpd);

        return {
            id: resolvedId,
            routeId: resolvedRouteId || resolvedId,
            firebaseKey: resolvedKey || resolvedId,
            name: name,
            points: points,
            needsDetailFetch: needsDetailFetch,
            version: version,
            updatedAt: updatedAt
        };
    }

    function isSameRouteIdentity(a, b) {
        if (!a || !b) return false;
        const rIdA = String(a.routeId || '').trim();
        const rIdB = String(b.routeId || '').trim();
        if (rIdA && rIdB && rIdA === rIdB) return true;
        const idA = String(a.id || '').trim();
        const idB = String(b.id || '').trim();
        if (idA && idB && idA === idB) return true;
        const nameA = String(a.name || '').trim().toLowerCase();
        const nameB = String(b.name || '').trim().toLowerCase();
        return Boolean(nameA && nameB && nameA === nameB);
    }

    function deduplicateRoutes(list) {
        if (!Array.isArray(list)) return [];
        const unique = [];
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item || !item.name) continue;
            const matchIdx = unique.findIndex(function (existing) {
                return isSameRouteIdentity(existing, item);
            });
            if (matchIdx !== -1) {
                const existing = unique[matchIdx];
                if (item.version > existing.version ||
                    (item.version === existing.version && item.updatedAt > existing.updatedAt)) {
                    unique[matchIdx] = item;
                }
            } else {
                unique.push(item);
            }
        }
        unique.sort(function (a, b) {
            if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
            return a.name.localeCompare(b.name, 'zh-Hant');
        });
        return unique;
    }

    function parseGasRoutesPayload(text) {
        if (typeof text !== 'string' || !text.trim()) {
            throw new Error('伺服器回傳空白內容');
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch (e) {
            const looksHtml = /<\s*(!doctype|html|head|body)/i.test(text);
            throw new Error(looksHtml ? '回傳為網頁而非 JSON（可能權限或網路攔截）' : '回傳非有效 JSON 格式');
        }
        if (!parsed || typeof parsed !== 'object') {
            throw new Error('回傳格式非預期');
        }
        if (parsed.ok === false) {
            throw new Error(String(parsed.error || parsed.message || '雲端路線庫回傳錯誤').slice(0, 60));
        }

        let rawList = null;
        if (Array.isArray(parsed.routes)) {
            rawList = parsed.routes;
        } else if (Array.isArray(parsed.data)) {
            rawList = parsed.data;
        } else if (Array.isArray(parsed)) {
            rawList = parsed;
        } else if (parsed.routes && typeof parsed.routes === 'object') {
            rawList = Object.keys(parsed.routes)
                .filter(function (k) { return parsed.routes[k] && typeof parsed.routes[k] === 'object'; })
                .map(function (k) { return Object.assign({ firebaseKey: k }, parsed.routes[k]); });
        } else {
            const objEntries = Object.keys(parsed)
                .filter(function (k) {
                    const v = parsed[k];
                    return v && typeof v === 'object' && !Array.isArray(v) && (v.name || v.points || v.route || v.payloadJson);
                })
                .map(function (k) { return Object.assign({ firebaseKey: k }, parsed[k]); });
            if (objEntries.length > 0) {
                rawList = objEntries;
            }
        }

        if (!Array.isArray(rawList)) {
            throw new Error('回傳格式非預期（缺少 routes 欄位）');
        }
        if (rawList.length === 0) {
            throw new Error('雲端路線清單為 0 筆');
        }

        const normalized = [];
        for (let i = 0; i < rawList.length; i++) {
            const rec = normalizeGasRouteItem(rawList[i], 'gas_' + i);
            if (rec) normalized.push(rec);
        }

        const routes = deduplicateRoutes(normalized);
        if (routes.length === 0) {
            throw new Error('無可用路線（共 ' + rawList.length + ' 筆皆缺有效座標）');
        }
        return { routes: routes, rawCount: rawList.length };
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
            routeId: routeObj.routeId || routeObj.id,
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

    // 精簡化路線目錄快取（僅留 id/name/版本/壓縮座標陣列，移除 events/標記/圖片等非必要欄位，逾時重整絕不清空）
    function loadCachedCatalog() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_CATALOG);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            const result = [];
            for (let i = 0; i < arr.length; i++) {
                const item = arr[i];
                if (!item || typeof item !== 'object' || !item.name) continue;
                const pts = normalizePointsArray(item.points);
                if (pts.length < 2 && !item.needsDetailFetch) continue;
                result.push({
                    id: String(item.id || item.name),
                    routeId: String(item.routeId || item.id || item.name),
                    firebaseKey: String(item.firebaseKey || item.id || item.name),
                    name: String(item.name),
                    points: pts,
                    needsDetailFetch: Boolean(item.needsDetailFetch && pts.length < 2),
                    version: Number(item.version) || 1,
                    updatedAt: Number(item.updatedAt) || 0
                });
            }
            return deduplicateRoutes(result);
        } catch (e) {
            return [];
        }
    }

    function saveCachedCatalog(routes) {
        if (!Array.isArray(routes) || routes.length === 0) return false;
        const compact = routes.map(function (r) {
            return {
                id: r.id,
                routeId: r.routeId || r.id,
                name: r.name,
                points: r.points,
                needsDetailFetch: Boolean(r.needsDetailFetch),
                version: r.version || 1,
                updatedAt: r.updatedAt || 0
            };
        });
        try {
            localStorage.setItem(STORAGE_KEY_CATALOG, JSON.stringify(compact));
            return true;
        } catch (e) {
            // 若空間不足僅略過全目錄快取，絕不影響已選單條路線快取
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
    let isFetchingRoutes = false;
    let lastPickerError = null;
    let activeLocateToken = 0;
    let activeWatchId = null;
    let warmupFuseTimer = null;
    let fastFuseTimer = null;
    let totalFuseTimer = null;
    let locateWakeLock = null;
    let locateStage = 0; // 0=未定位 1=快速定位 2=GPS暖機
    let lastLocateAccuracy = null;
    let lastLocateErrorCode = null;
    let locateElapsedTimer = null;
    let locateStartedAt = 0;
    let lastAutoLocateAt = 0;
    let autoLocateTimer = null;
    let statusTickTimer = null;
    let fetchElapsedTimer = null;
    let resetConfirmTimer = null;
    let isResetConfirming = false;
    let fetchAbortController = null;
    let lastStatusOverride = null; // { text, tone }

    // 唯讀相容主程式 IndexedDB 快取（yingge_cloud_routes_idb_v1 / snapshot / latest），不修改主程式任何結構
    function loadSharedRoutesFromMainIDB() {
        if (typeof indexedDB === 'undefined') return Promise.resolve([]);
        return new Promise(function (resolve) {
            try {
                const req = indexedDB.open(CLOUD_ROUTES_IDB_NAME, 1);
                req.onupgradeneeded = function () {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(CLOUD_ROUTES_IDB_STORE)) {
                        db.createObjectStore(CLOUD_ROUTES_IDB_STORE, { keyPath: 'id' });
                    }
                };
                req.onerror = function () { resolve([]); };
                req.onsuccess = function () {
                    const db = req.result;
                    try {
                        if (!db.objectStoreNames.contains(CLOUD_ROUTES_IDB_STORE)) {
                            db.close();
                            resolve([]);
                            return;
                        }
                        const tx = db.transaction(CLOUD_ROUTES_IDB_STORE, 'readonly');
                        const getReq = tx.objectStore(CLOUD_ROUTES_IDB_STORE).get('latest');
                        getReq.onsuccess = function () {
                            const snap = getReq.result;
                            db.close();
                            const rawShared = (snap && Array.isArray(snap.sharedRoutes)) ? snap.sharedRoutes : [];
                            const normalized = [];
                            for (let i = 0; i < rawShared.length; i++) {
                                const rec = normalizeGasRouteItem(rawShared[i], 'idb_' + i);
                                if (rec) normalized.push(rec);
                            }
                            resolve(deduplicateRoutes(normalized));
                        };
                        getReq.onerror = function () {
                            db.close();
                            resolve([]);
                        };
                    } catch (e) {
                        try { db.close(); } catch (_) {}
                        resolve([]);
                    }
                };
            } catch (e) {
                resolve([]);
            }
        });
    }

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

    function formatLocatingStatus() {
        const sec = locateStartedAt > 0
            ? Math.max(0, Math.floor((Date.now() - locateStartedAt) / 1000))
            : 0;
        const stageText = locateStage === 2 ? 'GPS暖機' : '快速定位';
        const accText = Number.isFinite(lastLocateAccuracy)
            ? '・±' + Math.round(lastLocateAccuracy) + 'm'
            : '・等待系統回應';
        return '定位中 ' + sec + 's・' + stageText + accText;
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
            setStatusDisplay(formatLocatingStatus(), '');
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
        activeLocateToken++;
        stopActiveGeolocation();
        stopVisibleStatusTicker();
        stopFetchElapsedTimer();
        cancelResetConfirm();
        progressView.classList.add('hidden');
        pickerView.classList.remove('hidden');

        if (cachedRoute) {
            backToProgressBtn.classList.remove('hidden');
        } else {
            backToProgressBtn.classList.add('hidden');
        }

        if (shouldFetchIfEmpty && fetchedRoutesList.length === 0) {
            fetchRoutesFromGas();
        } else {
            renderRouteList();
        }
    }

    function renderRouteList() {
        routeListContainer.innerHTML = '';
        const list = fetchedRoutesList.length > 0
            ? fetchedRoutesList
            : (cachedRoute ? [cachedRoute] : []);

        if (list.length === 0) {
            const empty = document.createElement('div');
            if (isFetchingRoutes) {
                empty.className = 'empty-hint is-loading';
                empty.textContent = '⏳ 正在讀取雲端路線清單...';
            } else if (lastPickerError) {
                empty.className = 'empty-hint is-error';
                empty.textContent = lastPickerError;
            } else if (!navigator.onLine) {
                empty.className = 'empty-hint is-error';
                empty.textContent = '目前無網路連線，請連網後點擊「重整清單」';
            } else {
                empty.className = 'empty-hint';
                empty.textContent = '尚未載入路線，請點擊上方「重整清單」';
            }
            routeListContainer.appendChild(empty);
            return;
        }

        const currentId = cachedRoute ? cachedRoute.id : null;
        const frag = document.createDocumentFragment();

        for (let i = 0; i < list.length; i++) {
            const route = list[i];
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'route-item' + (currentId && isSameRouteIdentity(route, cachedRoute) ? ' is-selected' : '');

            const nameSpan = document.createElement('span');
            nameSpan.className = 'route-item-name';
            nameSpan.textContent = route.name;
            btn.appendChild(nameSpan);

            if (currentId && isSameRouteIdentity(route, cachedRoute)) {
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

    function stopFetchElapsedTimer() {
        if (fetchElapsedTimer) {
            clearInterval(fetchElapsedTimer);
            fetchElapsedTimer = null;
        }
    }

    function startFetchElapsedTimer(stageRef, startMs) {
        stopFetchElapsedTimer();
        function renderElapsed() {
            if (document.hidden) {
                stopFetchElapsedTimer();
                return;
            }
            const sec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
            pickerStatusText.textContent = stageRef.label + '(' + sec + 's)...';
            pickerStatusText.className = 'picker-status';
        }
        renderElapsed();
        fetchElapsedTimer = setInterval(renderElapsed, 1000);
    }

    function formatShortFetchError(err, didTimeout, targetLabel) {
        const prefix = targetLabel || 'GAS';
        if (didTimeout) return prefix + '逾時(' + GAS_GET_TIMEOUT_SEC + 's)，請重試';
        if (!err) return prefix + '讀取失敗：未知錯誤';
        if (err.name === 'AbortError') return prefix + '連線已中止，請重試';
        const rawMsg = String(err.message || '').trim();
        if (!rawMsg) return prefix + '讀取失敗：網路連線異常';
        if (/failed to fetch|networkerror|load failed/i.test(rawMsg)) {
            return prefix + '讀取失敗：無法連線（網路或跨網域受阻）';
        }
        return prefix + '讀取失敗：' + rawMsg.slice(0, 44);
    }

    async function fetchSingleRoutePointsFromGas(routeSummary) {
        const controller = new AbortController();
        fetchAbortController = controller;
        let didTimeout = false;
        const startMs = Date.now();
        const stageRef = { label: '下載GAS路線座標中' };
        startFetchElapsedTimer(stageRef, startMs);

        const timeoutId = setTimeout(function () {
            didTimeout = true;
            try { controller.abort(); } catch (e) {}
        }, GAS_GET_TIMEOUT_MS);

        try {
            const qId = encodeURIComponent(routeSummary.routeId || routeSummary.id || '');
            const url = GAS_CLOUD_ROUTES_URL +
                '?type=routes&action=get&bucket=shared&id=' + qId +
                '&routeId=' + qId + '&_t=' + Date.now();
            const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                redirect: 'follow',
                signal: controller.signal
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            stageRef.label = '解析GAS座標中';
            const text = await res.text();
            if (!text || !text.trim()) throw new Error('路線座標回傳空白');
            const parsed = JSON.parse(text);
            if (parsed && parsed.ok === false) {
                throw new Error(parsed.error || parsed.message || '無法取得路線座標');
            }
            const rawRec = parsed.route || parsed.data || parsed;
            const normalized = normalizeGasRouteItem(rawRec, routeSummary.id);
            if (!normalized || !Array.isArray(normalized.points) || normalized.points.length < 2) {
                throw new Error('該路線缺少有效座標');
            }
            return normalized;
        } catch (err) {
            throw new Error(formatShortFetchError(err, didTimeout, 'GAS'));
        } finally {
            clearTimeout(timeoutId);
            stopFetchElapsedTimer();
            if (fetchAbortController === controller) {
                fetchAbortController = null;
            }
        }
    }

    async function selectRoute(routeObj) {
        let resolvedRoute = routeObj;

        // 支援兩段式載入：若清單項目未內含座標陣列，點選時自動再抓完整座標並寫入 localStorage
        if (routeObj && (routeObj.needsDetailFetch || !Array.isArray(routeObj.points) || routeObj.points.length < 2)) {
            pickerStatusText.textContent = '正在下載【' + routeObj.name + '】座標...';
            pickerStatusText.className = 'picker-status';
            refreshRoutesBtn.disabled = true;
            try {
                resolvedRoute = await fetchSingleRoutePointsFromGas(routeObj);
            } catch (err) {
                const msg = String(err && err.message ? err.message : '讀取失敗：無法下載路線座標');
                lastPickerError = msg;
                pickerStatusText.textContent = msg;
                pickerStatusText.className = 'picker-status is-error';
                return;
            } finally {
                refreshRoutesBtn.disabled = false;
            }
        }

        const isDifferentRoute = !cachedRoute || !isSameRouteIdentity(cachedRoute, resolvedRoute);
        const savedOk = saveCachedRoute(resolvedRoute);

        setActiveRouteGeometry(resolvedRoute);

        if (isDifferentRoute) {
            progressState = {
                selectedRouteId: resolvedRoute.id,
                lastMatchedIndex: null,
                lastDonePercent: 0,
                lastUpdatedAt: null
            };
        } else {
            progressState.selectedRouteId = resolvedRoute.id;
            if (progressState.lastMatchedIndex !== null &&
                progressState.lastMatchedIndex >= resolvedRoute.points.length) {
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
    // 🌐 GAS 路線清單讀取（對齊主程式 firebase-fleet.js，25 秒 AbortController 逾時保護 ＋ 保留舊快取）
    // ==========================================

    async function fetchRoutesFromGas() {
        if (fetchAbortController) {
            try { fetchAbortController.abort(); } catch (e) {}
            fetchAbortController = null;
        }
        stopFetchElapsedTimer();

        // 若記憶體尚未載入目錄，先還原 localStorage 精簡快取，確保重整期間或逾時後仍可點選舊快取
        if (fetchedRoutesList.length === 0) {
            const localCatalog = loadCachedCatalog();
            if (localCatalog.length > 0) {
                fetchedRoutesList = localCatalog;
            }
        }

        if (!navigator.onLine) {
            if (fetchedRoutesList.length === 0) {
                const idbFallback = await loadSharedRoutesFromMainIDB();
                if (idbFallback.length > 0) {
                    fetchedRoutesList = idbFallback;
                }
            }
            if (fetchedRoutesList.length > 0) {
                lastPickerError = null;
                pickerStatusText.textContent = '目前離線（保留本機快取 ' + fetchedRoutesList.length + ' 條）';
                pickerStatusText.className = 'picker-status';
                renderRouteList();
                return;
            }
            const offlineMsg = cachedRoute
                ? '目前離線（下方顯示已快取路線）'
                : 'GAS讀取失敗：目前無網路連線，請連網後重試';
            lastPickerError = offlineMsg;
            pickerStatusText.textContent = offlineMsg;
            pickerStatusText.className = 'picker-status is-error';
            renderRouteList();
            return;
        }

        isFetchingRoutes = true;
        lastPickerError = null;
        refreshRoutesBtn.disabled = true;
        renderRouteList();

        const controller = new AbortController();
        fetchAbortController = controller;
        let didTimeout = false;
        const startMs = Date.now();
        const stageRef = { label: '連線GAS雲端中' };
        startFetchElapsedTimer(stageRef, startMs);

        const timeoutId = setTimeout(function () {
            didTimeout = true;
            try { controller.abort(); } catch (e) {}
        }, GAS_GET_TIMEOUT_MS);

        try {
            // 單次標準 HTTP GET（零 WebSocket），完全對齊 src/firebase-fleet.js fetchGasCloudRoutes('shared')
            const url = GAS_CLOUD_ROUTES_URL + '?type=routes&action=list&bucket=shared&_t=' + Date.now();
            const res = await fetch(url, {
                method: 'GET',
                cache: 'no-store',
                redirect: 'follow',
                signal: controller.signal
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);

            stageRef.label = '下載GAS路線中';
            const text = await res.text();
            stageRef.label = '解析路線清單中';
            const result = parseGasRoutesPayload(text);

            fetchedRoutesList = result.routes;
            saveCachedCatalog(fetchedRoutesList);
            lastPickerError = null;
            pickerStatusText.textContent = '共 ' + fetchedRoutesList.length + ' 條路線（已快取離線可用）';
            pickerStatusText.className = 'picker-status';
        } catch (err) {
            if (err && err.name === 'AbortError' && !didTimeout && document.hidden) {
                // 休眠切背景主動中止，保留既有狀態與快取不誤報
            } else {
                const errMsg = formatShortFetchError(err, didTimeout, 'GAS');
                // 絕不清空既有 localStorage / 記憶體快取；若無記憶體清單則再嘗試讀取主程式 IDB 備援
                if (fetchedRoutesList.length === 0) {
                    const idbFallback = await loadSharedRoutesFromMainIDB();
                    if (idbFallback.length > 0) {
                        fetchedRoutesList = idbFallback;
                        saveCachedCatalog(fetchedRoutesList);
                    }
                }
                const hasPreservedCache = fetchedRoutesList.length > 0 || Boolean(cachedRoute);
                const displayMsg = hasPreservedCache ? (errMsg + '（保留舊快取）') : errMsg;
                lastPickerError = displayMsg;
                pickerStatusText.textContent = displayMsg;
                pickerStatusText.className = 'picker-status is-error';
            }
        } finally {
            clearTimeout(timeoutId);
            stopFetchElapsedTimer();
            if (fetchAbortController === controller) {
                fetchAbortController = null;
            }
            isFetchingRoutes = false;
            refreshRoutesBtn.disabled = false;
            renderRouteList();
        }
    }

    // ==========================================
    // 📍 快速定位優先 ＋ 最長 45 秒限時暖機（抓到即停、休眠強制斷電）
    // ==========================================

    function releaseLocateWakeLock() {
        if (locateWakeLock) {
            try {
                const p = locateWakeLock.release();
                if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e) {}
            locateWakeLock = null;
        }
    }

    function requestLocateWakeLock() {
        // 定位期間保持亮屏，避免手錶休眠取消定位、GPS 暖機永遠重來；定完立刻釋放
        try {
            if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !document.hidden) {
                navigator.wakeLock.request('screen').then(function (lock) {
                    if (!isLocating) {
                        try { lock.release(); } catch (e) {}
                        return;
                    }
                    locateWakeLock = lock;
                }).catch(function () {});
            }
        } catch (e) {}
    }

    function stopActiveGeolocation() {
        if (activeWatchId !== null && navigator.geolocation && typeof navigator.geolocation.clearWatch === 'function') {
            try { navigator.geolocation.clearWatch(activeWatchId); } catch (e) {}
        }
        activeWatchId = null;

        if (warmupFuseTimer) {
            clearTimeout(warmupFuseTimer);
            warmupFuseTimer = null;
        }
        if (fastFuseTimer) {
            clearTimeout(fastFuseTimer);
            fastFuseTimer = null;
        }
        if (totalFuseTimer) {
            clearTimeout(totalFuseTimer);
            totalFuseTimer = null;
        }
        if (locateElapsedTimer) {
            clearInterval(locateElapsedTimer);
            locateElapsedTimer = null;
        }
        locateStage = 0;
        releaseLocateWakeLock();
        isLocating = false;
    }

    function startLocateElapsedTicker(token) {
        if (locateElapsedTimer) {
            clearInterval(locateElapsedTimer);
            locateElapsedTimer = null;
        }
        function tick() {
            if (document.hidden || !isLocating || token !== activeLocateToken) {
                if (locateElapsedTimer) {
                    clearInterval(locateElapsedTimer);
                    locateElapsedTimer = null;
                }
                return;
            }
            setStatusDisplay(formatLocatingStatus(), '');
        }
        tick();
        locateElapsedTimer = setInterval(tick, 1000);
    }

    function applyLocatedPosition(coords, isApproximate) {
        const result = evaluateRouteProgress(
            coords.latitude,
            coords.longitude,
            coords.accuracy,
            cachedRoute.points,
            routeCumDist,
            routeTotalDist,
            progressState.lastMatchedIndex,
            isApproximate ? MAX_COARSE_ACCURACY_M : MAX_GPS_ACCURACY_M
        );

        if (result.accepted) {
            // 粗定位只更新約略百分比，不鎖定 matchedIndex，避免誤跳後進度只進不退卡死
            if (!isApproximate) {
                progressState.lastMatchedIndex = result.matchedIndex;
            }
            progressState.lastDonePercent = result.done;
            progressState.lastUpdatedAt = Date.now();
            saveProgressState(progressState);
            lastStatusOverride = isApproximate
                ? { text: '約略進度(±' + Math.round(coords.accuracy) + 'm)', tone: 'warn' }
                : null;
        } else if (result.reason === 'zero_length') {
            progressState.lastDonePercent = 0;
            lastStatusOverride = { text: '路線長度異常 (0%)', tone: 'warn' };
        } else if (result.reason === 'weak_signal') {
            lastStatusOverride = {
                text: '訊號較弱(±' + result.accuracy + 'm)',
                tone: 'warn'
            };
        } else {
            const distHint = result.nearestDist ? ' (距' + result.nearestDist + 'm)' : '';
            lastStatusOverride = {
                text: '未在路線上' + distHint,
                tone: 'warn'
            };
        }

        renderProgressUI();
    }

    function requestSingleLocation(isManual) {
        if (document.hidden) return;
        if (!cachedRoute || progressView.classList.contains('hidden')) return;
        if (isLocating && !isManual) return;

        if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
            lastStatusOverride = { text: '裝置不支援 GPS 定位', tone: 'error' };
            renderProgressUI();
            return;
        }

        stopActiveGeolocation();
        const myToken = ++activeLocateToken;
        isLocating = true;
        locateStage = 1;
        lastLocateAccuracy = null;
        lastLocateErrorCode = null;
        locateStartedAt = Date.now();
        lastAutoLocateAt = locateStartedAt;
        lastStatusOverride = null;
        let bestCoarseCoords = null;
        let bestCoarseAccuracy = Infinity;
        let warmupStarted = false;

        renderProgressUI();
        startLocateElapsedTicker(myToken);
        requestLocateWakeLock();

        function noteCoarseFix(coords) {
            const acc = Number(coords.accuracy);
            if (Number.isFinite(acc)) {
                lastLocateAccuracy = acc;
                if (acc < bestCoarseAccuracy) {
                    bestCoarseAccuracy = acc;
                    bestCoarseCoords = coords;
                }
            }
        }

        function finishLocateTimeout() {
            if (myToken !== activeLocateToken) return;
            stopActiveGeolocation();
            if (bestCoarseCoords && bestCoarseAccuracy <= MAX_COARSE_ACCURACY_M) {
                // 有粗定位就先給約略進度，不再整筆丟掉
                applyLocatedPosition(bestCoarseCoords, true);
                return;
            }
            if (Number.isFinite(bestCoarseAccuracy)) {
                lastStatusOverride = {
                    text: '訊號較弱±' + Math.round(bestCoarseAccuracy) + 'm・請到戶外',
                    tone: 'warn'
                };
            } else if (lastLocateErrorCode === 2) {
                lastStatusOverride = {
                    text: '定位無回應・檢查定位開關',
                    tone: 'warn'
                };
            } else {
                lastStatusOverride = {
                    text: '定位逾時・檢查定位權限',
                    tone: 'warn'
                };
            }
            renderProgressUI();
        }

        // 總保險絲：不論卡在第幾步、瀏覽器有沒有回呼，最多 60 秒一定結束
        totalFuseTimer = setTimeout(finishLocateTimeout, GEO_TOTAL_FUSE_MS);

        function startWarmupWatch() {
            if (warmupStarted) return;
            warmupStarted = true;
            if (myToken !== activeLocateToken || document.hidden) return;
            locateStage = 2;
            renderProgressUI();
            if (typeof navigator.geolocation.watchPosition !== 'function') {
                finishLocateTimeout();
                return;
            }

            warmupFuseTimer = setTimeout(finishLocateTimeout, GEO_WARMUP_FUSE_MS);

            try {
                activeWatchId = navigator.geolocation.watchPosition(
                    function onWatchSuccess(pos) {
                        if (myToken !== activeLocateToken || document.hidden) {
                            stopActiveGeolocation();
                            return;
                        }
                        const coords = pos && pos.coords;
                        if (!coords || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) {
                            return;
                        }
                        noteCoarseFix(coords);
                        const acc = Number(coords.accuracy);
                        if (!Number.isFinite(acc) || acc <= MAX_GPS_ACCURACY_M) {
                            stopActiveGeolocation();
                            applyLocatedPosition(coords, false);
                        } else {
                            setStatusDisplay(formatLocatingStatus(), '');
                        }
                    },
                    function onWatchError(err) {
                        if (myToken !== activeLocateToken || document.hidden) {
                            stopActiveGeolocation();
                            return;
                        }
                        if (err && err.code === 1) {
                            stopActiveGeolocation();
                            lastStatusOverride = { text: '請允許手錶定位權限', tone: 'warn' };
                            renderProgressUI();
                        } else if (err && err.code === 3) {
                            finishLocateTimeout();
                        } else if (err) {
                            // 定位服務暫時不可用（code 2）：記錄診斷，繼續等保險絲或後續回呼
                            lastLocateErrorCode = err.code;
                        }
                    },
                    GEO_WARMUP_OPTIONS
                );
            } catch (e) {
                finishLocateTimeout();
            }
        }

        // 步驟 1 保險絲：瀏覽器 12 秒不回呼就自己進步驟 2，不再無限等待
        fastFuseTimer = setTimeout(function () {
            if (myToken !== activeLocateToken || document.hidden) return;
            startWarmupWatch();
        }, GEO_FAST_FUSE_MS);

        // 步驟 1：快速借用系統快取／融合定位（10s 逾時、允許 120s 快取）
        navigator.geolocation.getCurrentPosition(
            function onFastSuccess(pos) {
                if (myToken !== activeLocateToken || document.hidden) return;
                if (warmupStarted) return; // 已進步驟 2，遲到的快速定位不干擾暖機
                if (fastFuseTimer) {
                    clearTimeout(fastFuseTimer);
                    fastFuseTimer = null;
                }
                const coords = pos && pos.coords;
                if (coords && Number.isFinite(coords.latitude) && Number.isFinite(coords.longitude)) {
                    noteCoarseFix(coords);
                    const acc = Number(coords.accuracy);
                    if (!Number.isFinite(acc) || acc <= MAX_GPS_ACCURACY_M) {
                        stopActiveGeolocation();
                        applyLocatedPosition(coords, false);
                        return;
                    }
                }
                startWarmupWatch();
            },
            function onFastError(err) {
                if (myToken !== activeLocateToken || document.hidden) return;
                if (warmupStarted) return;
                if (fastFuseTimer) {
                    clearTimeout(fastFuseTimer);
                    fastFuseTimer = null;
                }
                if (err && err.code === 1) {
                    stopActiveGeolocation();
                    lastStatusOverride = { text: '請允許手錶定位權限', tone: 'warn' };
                    renderProgressUI();
                    return;
                }
                if (err) lastLocateErrorCode = err.code;
                startWarmupWatch();
            },
            GEO_FAST_OPTIONS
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

    // 進入背景／休眠時：立即 clearWatch() 並中止所有未完成定位、網路請求與計時器，確保休眠零耗電
    function stopAllBackgroundActivity() {
        const wasLocating = isLocating;
        activeLocateToken++;
        stopActiveGeolocation();
        if (wasLocating && cachedRoute) {
            lastStatusOverride = { text: '定位暫停・喚醒自動重試', tone: 'warn' };
            renderProgressUI();
        }

        if (autoLocateTimer) {
            clearTimeout(autoLocateTimer);
            autoLocateTimer = null;
        }
        stopVisibleStatusTicker();
        stopFetchElapsedTimer();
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

    // 啟動：優先從本機 localStorage 還原上次選線、精簡目錄快取與進度（即使分頁被手錶系統回收仍無縫接續）
    (function bootstrap() {
        const storedCatalog = loadCachedCatalog();
        if (storedCatalog.length > 0) {
            fetchedRoutesList = storedCatalog;
        }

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
