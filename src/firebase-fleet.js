// ==========================================
// [Module 5/10] src/firebase-fleet.js
// Firebase 雲端路線庫（shared_routes / pending_routes）、全自動車隊即時雷達（live_fleet）、背景保活與前景 GPS 自救看門狗
// ==========================================

// --- 8.5 ☁️ 車隊雲端路線共享（改接 Google Apps Script Web App API，完全停止 Firebase RTDB 路線讀寫以節省流量） ---
const FIREBASE_BASE_URL = 'https://route-warehouse-default-rtdb.asia-southeast1.firebasedatabase.app';
const GAS_CLOUD_ROUTES_URL = 'https://script.google.com/macros/s/AKfycbyxFjY5-8e0ZLfX3nMV_C0N3Xf6XIF1YT8Ade5rmupRXNCDkmmCeg2jY1w9o_F8aCf8/exec';
window.GAS_WEB_APP_URL = GAS_CLOUD_ROUTES_URL;
const GAS_ROUTES_GET_TIMEOUT_MS = 15000;
const GAS_ROUTES_POST_TIMEOUT_MS = 20000;

const cloudRoutesModal = document.getElementById('cloudRoutesModal');
const cloudRoutesList = document.getElementById('cloudRoutesList');
const cloudCountBadge = document.getElementById('cloudCountBadge');
const importAllCloudBtn = document.getElementById('importAllCloudBtn');
const refreshCloudIcon = document.getElementById('refreshCloudIcon');
const adminToggleBtn = document.getElementById('adminToggleBtn');
const cloudAdminTabBar = document.getElementById('cloudAdminTabBar');
const tabSharedRoutesBtn = document.getElementById('tabSharedRoutesBtn');
const tabPendingRoutesBtn = document.getElementById('tabPendingRoutesBtn');
const pendingCountPill = document.getElementById('pendingCountPill');
const uploadConflictModal = document.getElementById('uploadConflictModal');

let cachedCloudRoutes = [];
let cachedPendingRoutes = [];
let isAdminUnlocked = false;
let currentCloudTab = 'shared'; // 'shared' | 'pending'
let lastToastedUpdateSignature = '';
let isCheckingCloudUpdatesBg = false;

// 🛡️ 雲端路線庫本機快取優先與節流控制（完全改走 GAS Web App API，不存取 Firebase RTDB）
const STORAGE_KEY_CLOUD_ROUTES_TS = 'yingge_cloud_routes_synced_ts_v1';
const STORAGE_KEY_CLOUD_ROUTES_SHALLOW = 'yingge_cloud_routes_shallow_sig_v1';
const CLOUD_ROUTES_CACHE_TTL_MS = 5 * 60 * 1000;      // 記憶體快取有效期 5 分鐘
const CLOUD_BG_CHECK_COOLDOWN_MS = 5 * 60 * 1000;     // 背景輕量版本比對冷卻 5 分鐘
const FIREBASE_AUTH_DENIED_BACKOFF_MS = 5 * 60 * 1000; // 遇 401/403/423 熔斷冷卻 5 分鐘
let lastCloudRoutesFetchAt = 0;
let lastCloudBgCheckAt = 0;
let firebaseRoutesBlockedUntil = 0;
let firebaseRadarBlockedUntil = 0;
let lastFleetRadarFetchAt = 0;
let lastForegroundWakeupSyncAt = 0;
let lastSignificantFleetMoveAt = 0;
const IDLE_HEARTBEAT_INTERVAL_MS = 50000; // 待機靜止時裝置心跳拉長至 50 秒（45~60s）
const IDLE_RADAR_POLL_INTERVAL_MS = 50000; // 停留首頁待機／長時間靜止時雷達降頻至 50 秒（45~60s）

function isFleetActiveNavOrMoving() {
    const inRecording = typeof isRecording !== 'undefined' && Boolean(isRecording);
    const inFollowNav = typeof followWatchId !== 'undefined' && followWatchId !== null;
    const inFurniture = typeof isFurnitureModeActive !== 'undefined' && Boolean(isFurnitureModeActive);
    const inApproachOrFree = typeof window.ApproachNav?.isActive === 'function' && Boolean(window.ApproachNav.isActive());
    if (inRecording || inFollowNav || inFurniture || inApproachOrFree) return true;
    if (lastSignificantFleetMoveAt > 0 && (Date.now() - lastSignificantFleetMoveAt) < 60000) return true;
    return false;
}

let cachedCloudRoutesRemoteTs = '';
let cachedCloudRoutesShallowSig = '';

function markCloudRoutesSyncSignature(tsVal, shallowSig) {
    try {
        if (tsVal !== undefined) {
            cachedCloudRoutesRemoteTs = String(tsVal || '').trim();
            if (cachedCloudRoutesRemoteTs) {
                localStorage.setItem(STORAGE_KEY_CLOUD_ROUTES_TS, cachedCloudRoutesRemoteTs);
            } else {
                localStorage.removeItem(STORAGE_KEY_CLOUD_ROUTES_TS);
            }
        }
        if (shallowSig !== undefined) {
            cachedCloudRoutesShallowSig = String(shallowSig || '').trim();
            if (cachedCloudRoutesShallowSig) {
                localStorage.setItem(STORAGE_KEY_CLOUD_ROUTES_SHALLOW, cachedCloudRoutesShallowSig);
            } else {
                localStorage.removeItem(STORAGE_KEY_CLOUD_ROUTES_SHALLOW);
            }
        }
    } catch (e) {}
}

function isCloudRoutesMetaUnchanged(meta, localTs, localShallow) {
    if (!meta || meta.blocked) return false;
    const rTs = String(meta.remoteTs || '').trim();
    const lTs = String(localTs || '').trim();
    const rShallow = String(meta.remoteShallowSig || '').trim();
    const lShallow = String(localShallow || '').trim();

    const tsBothPresent = Boolean(rTs && lTs);
    const tsMatch = tsBothPresent && (rTs === lTs);
    const shallowBothPresent = Boolean(rShallow && lShallow);
    const shallowMatch = shallowBothPresent && (rShallow === lShallow);

    // 1. 雲端與本機皆有版本戳與 shallow 清單：兩者皆一致即無異動
    if (tsBothPresent && shallowBothPresent) {
        return tsMatch && shallowMatch;
    }
    // 2. 版本戳一致且 shallow 未取回（例如網路逾時）：仍判定無異動，避免誤下載 6.8MB
    if (tsMatch && !rShallow) {
        return true;
    }
    // 3. 雲端尚未建立 routesUpdatedAt（null）但 shallow key 清單與本機完全一致：判定無異動
    if (!rTs && shallowMatch) {
        return true;
    }
    return false;
}

function bumpCloudRoutesVersionTimestamp() {
    const ts = Date.now();
    markCloudRoutesSyncSignature(ts);
}

// 💾 雲端路線庫本機持久快取（IndexedDB）：支援儲存約 6~10MB 整包路線列表，跨重整開啟雲端路線庫免重複下載 shared_routes.json
const CLOUD_ROUTES_IDB_NAME = 'yingge_cloud_routes_idb_v1';
const CLOUD_ROUTES_IDB_STORE = 'snapshot';
const CloudRoutesIDB = (() => {
    let dbPromise = null;
    function openDb() {
        if (dbPromise) return dbPromise;
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(CLOUD_ROUTES_IDB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(CLOUD_ROUTES_IDB_STORE)) {
                        db.createObjectStore(CLOUD_ROUTES_IDB_STORE, { keyPath: 'id' });
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
        return dbPromise;
    }

    async function load() {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(CLOUD_ROUTES_IDB_STORE, 'readonly');
                const req = tx.objectStore(CLOUD_ROUTES_IDB_STORE).get('latest');
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
    }

    async function save(payload) {
        const db = await openDb();
        if (!db || !payload) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(CLOUD_ROUTES_IDB_STORE, 'readwrite');
                tx.objectStore(CLOUD_ROUTES_IDB_STORE).put({ id: 'latest', ...payload });
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (e) {
                resolve();
            }
        });
    }

    return { load, save };
})();

function parseTimestampMsSafe(val) {
    if (typeof val === 'number' && isFinite(val) && val > 0) return val;
    if (typeof val === 'string' && val.trim()) {
        const asNum = Number(val);
        if (isFinite(asNum) && asNum > 0) return asNum;
        const parsed = new Date(val).getTime();
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    return 0;
}

function normalizeGasRouteRecord(rawItem, fallbackKey = '') {
    if (!rawItem || typeof rawItem !== 'object') return null;

    // 1. 解析內層完整路線 JSON（優先相容 payloadJson / route / data / payload / routeJson / json；若同時存在多個則選取版本／時間最新且具完整 points 者）
    let innerObj = {};
    let bestInnerScore = -1;
    const innerCandidates = [rawItem.payloadJson, rawItem.route, rawItem.data, rawItem.payload, rawItem.routeJson, rawItem.json];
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

    // 2. 以內層完整軌跡／標記／距離為底，再由試算表外層非空欄位覆蓋 metadata（若內層已有有效距離且外層未同步更新則保留內層距離）
    const outerClean = { ...rawItem };
    delete outerClean.payloadJson;
    delete outerClean.route;
    delete outerClean.data;
    delete outerClean.payload;
    delete outerClean.routeJson;
    delete outerClean.json;
    const src = { ...innerObj };
    const contentKeysPreferInner = new Set(['points', 'events', 'callouts', 'brushStrokes', 'customPins', 'textLabels', 'daySegments', 'autoChainConfig']);
    Object.entries(outerClean).forEach(([k, v]) => {
        if (v === undefined || v === null || v === '') return;
        if (contentKeysPreferInner.has(k) && Array.isArray(innerObj[k]) && innerObj[k].length > 0) return;
        if (k === 'distance' && innerObj.distance && Number(innerObj.distance) > 0 && innerObj.updatedAt && parseTimestampMsSafe(innerObj.updatedAt) >= parseTimestampMsSafe(outerClean.updatedAt)) return;
        src[k] = v;
    });

    const parseJsonField = (val, fallback) => {
        if (typeof val === 'string') {
            try { return JSON.parse(val); } catch (e) { return fallback; }
        }
        return val !== undefined ? val : fallback;
    };

    const points = parseJsonField(src.points, []);
    const name = String(outerClean.name || src.name || '').trim();
    if (!name || !Array.isArray(points) || points.length < 2) return null;

    const events = parseJsonField(src.events, []);
    const callouts = parseJsonField(src.callouts, []);
    const brushStrokes = parseJsonField(src.brushStrokes, []);
    const customPins = parseJsonField(src.customPins, []);
    const textLabels = parseJsonField(src.textLabels, []);
    const daySegmentsRaw = src.daySegments !== undefined ? src.daySegments : src.branchSchedules;
    const daySegments = parseJsonField(daySegmentsRaw, []);
    const autoChainConfig = parseJsonField(src.autoChainConfig, null);
    const resolvedKey = String(outerClean.firebaseKey || outerClean.routeId || outerClean.id || src.firebaseKey || src.routeId || src.id || fallbackKey || '').trim();

    // 版本號與更新時間一律以試算表外層與內層之較新者為準，絕不被內層舊版 v1 降版覆蓋
    const outerVer = Math.max(parseInt(outerClean.version, 10) || 0, parseInt(outerClean.routeVersion, 10) || 0);
    const innerVer = Math.max(parseInt(innerObj.version, 10) || 0, parseInt(innerObj.routeVersion, 10) || 0);
    const resolvedVer = Math.max(outerVer, innerVer, 1);

    const outerUpd = Math.max(parseTimestampMsSafe(outerClean.updatedAt), parseTimestampMsSafe(outerClean.uploadedAt));
    const innerUpd = Math.max(parseTimestampMsSafe(innerObj.updatedAt), parseTimestampMsSafe(innerObj.uploadedAt));
    const resolvedUpdatedAt = Math.max(outerUpd, innerUpd);

    return {
        ...src,
        id: outerClean.id || src.id || resolvedKey,
        routeId: outerClean.routeId || src.routeId || resolvedKey,
        firebaseKey: resolvedKey,
        name,
        version: resolvedVer,
        routeVersion: resolvedVer,
        baseVersion: resolvedVer,
        ...(resolvedUpdatedAt > 0 ? { updatedAt: resolvedUpdatedAt } : {}),
        points,
        events: Array.isArray(events) ? events : [],
        callouts: Array.isArray(callouts) ? callouts : [],
        brushStrokes: Array.isArray(brushStrokes) ? brushStrokes : [],
        customPins: Array.isArray(customPins) ? customPins : [],
        textLabels: Array.isArray(textLabels) ? textLabels : [],
        stickers: Array.isArray(routeObj?.stickers) ? routeObj.stickers : [],
        daySegments: Array.isArray(daySegments) ? daySegments : [],
        autoChainConfig: (autoChainConfig && typeof autoChainConfig === 'object') ? autoChainConfig : null
    };
}

// ☁️ 透過 GAS Web App 即時讀取雲端路線清單（強制帶 _t 時間戳防快取 ＋ cache: 'no-store'，絕不讀取舊 Firebase 路線節點）
async function fetchGasCloudRoutes(bucket = 'shared') {
    const url = `${GAS_CLOUD_ROUTES_URL}?type=routes&action=list&bucket=${encodeURIComponent(bucket)}&_t=${Date.now()}`;
    const res = await fetchWithTimeout(url, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'follow'
    }, GAS_ROUTES_GET_TIMEOUT_MS);
    if (!res.ok) throw new Error(`GAS GET HTTP ${res.status}`);
    const text = await res.text();
    let parsed;
    try {
        parsed = text ? JSON.parse(text) : {};
    } catch (e) {
        throw new Error('GAS 回傳格式非有效 JSON');
    }
    if (parsed && parsed.ok === false) {
        throw new Error(parsed.error || parsed.message || 'GAS 雲端路線庫回傳錯誤');
    }

    let rawList = [];
    if (Array.isArray(parsed?.routes)) {
        rawList = parsed.routes;
    } else if (Array.isArray(parsed?.data)) {
        rawList = parsed.data;
    } else if (Array.isArray(parsed)) {
        rawList = parsed;
    } else if (parsed && typeof parsed === 'object') {
        const candidateObj = (parsed.routes && typeof parsed.routes === 'object') ? parsed.routes : parsed;
        rawList = Object.entries(candidateObj)
            .filter(([, val]) => val && typeof val === 'object')
            .map(([k, val]) => ({ ...val, firebaseKey: val.firebaseKey || k }));
    }

    const normalized = rawList
        .map((item, idx) => normalizeGasRouteRecord(item, `gas_${idx}`))
        .filter(Boolean);

    if (bucket === 'pending') {
        return normalized.filter(r => r.bucket === 'pending' || r.status === 'pending');
    }
    return normalized.filter(r => r.bucket !== 'pending' && r.status !== 'pending');
}

// ☁️ 透過 GAS Web App 寫入／刪除雲端路線（標準 CORS POST + text/plain;charset=utf-8 避免 OPTIONS 預檢，嚴格驗證 res.ok === true）
async function postGasCloudRouteAction(payloadObj) {
    const res = await fetchWithTimeout(GAS_CLOUD_ROUTES_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        redirect: 'follow',
        body: JSON.stringify(payloadObj)
    }, GAS_ROUTES_POST_TIMEOUT_MS);
    if (!res.ok) throw new Error(`GAS POST HTTP ${res.status}`);
    const text = await res.text();
    if (!text || !text.trim()) {
        throw new Error('GAS 寫入回傳空內容（未確認 ok: true）');
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (e) {
        const preview = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
        throw new Error(`GAS 回傳非有效 JSON（${preview || '無法解析'}）`);
    }
    if (!parsed || parsed.ok !== true) {
        throw new Error(parsed?.error || parsed?.message || 'GAS 雲端寫入未回傳 ok: true');
    }
    return parsed;
}

// ☁️ 寫入單條路線至 GAS routes_store（確保外層與內層 route 物件的 version / routeVersion / updatedAt / 完整軌跡與標記皆已同步為新版）
async function postGasSaveRoute(routeObj, bucket = 'shared', overwrite = false) {
    const resolvedVer = Math.max(parseInt(routeObj.version, 10) || 0, parseInt(routeObj.routeVersion, 10) || 0, 1);
    const resolvedId = String(routeObj.id || routeObj.routeId || '').trim() || generateRouteId();
    const resolvedRouteId = String(routeObj.routeId || resolvedId).trim();
    const resolvedUpdatedAt = Number(routeObj.updatedAt) || Date.now();
    const resolvedUploadedAt = routeObj.uploadedAt || new Date(resolvedUpdatedAt).toISOString();
    const resolvedUploadedAtText = routeObj.uploadedAtText || new Date(resolvedUpdatedAt).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const cleanRouteSource = { ...routeObj };
    delete cleanRouteSource.payloadJson;
    delete cleanRouteSource.route;
    delete cleanRouteSource.data;
    delete cleanRouteSource.routeJson;
    delete cleanRouteSource.json;

    const normalizedRoute = {
        ...cleanRouteSource,
        id: resolvedId,
        routeId: resolvedRouteId,
        name: String(routeObj.name || '').trim(),
        author: String(routeObj.author || '熱心隊員').trim(),
        version: resolvedVer,
        routeVersion: resolvedVer,
        baseVersion: resolvedVer,
        updatedAt: resolvedUpdatedAt,
        uploadedAt: resolvedUploadedAt,
        uploadedAtText: resolvedUploadedAtText,
        date: resolvedUploadedAtText,
        distance: routeObj.distance || '0.00',
        timeStr: routeObj.timeStr || '0m 0s',
        points: Array.isArray(routeObj.points) ? routeObj.points : [],
        events: Array.isArray(routeObj.events) ? routeObj.events : [],
        callouts: Array.isArray(routeObj.callouts) ? routeObj.callouts : [],
        brushStrokes: Array.isArray(routeObj.brushStrokes) ? routeObj.brushStrokes : [],
        customPins: Array.isArray(routeObj.customPins) ? routeObj.customPins : [],
        textLabels: Array.isArray(routeObj.textLabels) ? routeObj.textLabels : [],
        stickers: Array.isArray(routeObj.stickers) ? routeObj.stickers : [],
        daySegments: Array.isArray(routeObj.daySegments) ? routeObj.daySegments : [],
        branchSchedules: Array.isArray(routeObj.daySegments) ? routeObj.daySegments : [],
        autoChainConfig: routeObj.autoChainConfig ? JSON.parse(JSON.stringify(routeObj.autoChainConfig)) : null,
        bucket: bucket,
        status: bucket
    };
    const serializedRouteJson = JSON.stringify(normalizedRoute);
    const buildPayload = (actionName) => ({
        ...normalizedRoute,
        action: actionName,
        bucket: bucket,
        overwrite: Boolean(overwrite),
        route: normalizedRoute,
        data: normalizedRoute,
        payloadJson: serializedRouteJson
    });

    // 直接讀取送出前最終序列化物件計算實際送出統計
    const finalPayloadForStats = buildPayload('saveRoute');
    const sentRouteForStats = finalPayloadForStats.route;
    const sentPayloadSummary = {
        km: sentRouteForStats.distance || '0.00',
        pointsCount: Array.isArray(sentRouteForStats.points) ? sentRouteForStats.points.length : 0,
        markersCount: Array.isArray(sentRouteForStats.events) ? sentRouteForStats.events.length : 0,
        stopsCount: Array.isArray(sentRouteForStats.points) ? sentRouteForStats.points.filter(p => p && p.is_stop).length : 0,
        branchCount: Array.isArray(sentRouteForStats.daySegments) ? sentRouteForStats.daySegments.length : 0
    };

    try {
        const resObj = await postGasCloudRouteAction(finalPayloadForStats);
        return { ...resObj, _sentPayloadSummary: sentPayloadSummary };
    } catch (err) {
        const msg = String(err?.message || '');
        if (/unknown\s*action|unsupported\s*action|invalid\s*action|未知.*action|不支援/i.test(msg)) {
            const fallbackRes = await postGasCloudRouteAction(buildPayload('save'));
            return { ...fallbackRes, _sentPayloadSummary: sentPayloadSummary };
        }
        throw err;
    }
}

function getRouteTimestampKey(r) {
    return String(r.routeId || r.originId || r.id || r.uploadedAt || r.date || '').trim();
}

// 雲端清單自動去重（若雲端存在同名或同 ID 的重複節點，僅保留版本較高或更新時間較新的那一筆）
function deduplicateCloudRoutesList(cloudList) {
    if (!Array.isArray(cloudList)) return [];
    const uniqueCloud = [];
    for (let i = 0; i < cloudList.length; i++) {
        const item = cloudList[i];
        if (!item || !item.name) continue;
        const matchIdx = uniqueCloud.findIndex(existing => isSameRouteIdentity(existing, item));
        if (matchIdx !== -1) {
            const verA = getRouteVersion(uniqueCloud[matchIdx]);
            const verB = getRouteVersion(item);
            const updA = getRouteUpdatedAt(uniqueCloud[matchIdx]);
            const updB = getRouteUpdatedAt(item);
            if (verB > verA || (verB === verA && updB > updA)) {
                uniqueCloud[matchIdx] = item;
            }
        } else {
            uniqueCloud.push(item);
        }
    }
    return uniqueCloud;
}

// 尋找與本機路線對應的雲端正式庫路線（依原路線 id、routeId 或相同名稱 name.trim() 比對）
function findMatchingCloudRoute(localRoute, cloudList = cachedCloudRoutes) {
    if (!localRoute || localRoute.isPendingPreview || !Array.isArray(cloudList) || cloudList.length === 0) return null;
    const matches = cloudList.filter(cr => isSameRouteIdentity(localRoute, cr));
    if (matches.length === 0) return null;
    // 若雲端有多筆相符，取版本最高、時間最新的一筆
    return matches.reduce((best, cur) => {
        const bestVer = getRouteVersion(best);
        const curVer = getRouteVersion(cur);
        if (curVer > bestVer) return cur;
        if (curVer === bestVer && getRouteUpdatedAt(cur) > getRouteUpdatedAt(best)) return cur;
        return best;
    }, matches[0]);
}


// 略過更新：記住使用者略過的雲端版本，該版本不再提示；雲端再出更新版才重新提示
const SKIPPED_ROUTE_UPDATES_KEY = 'yinggeSkippedRouteUpdates_v1';
function getSkippedRouteUpdates() {
    try { return JSON.parse(localStorage.getItem(SKIPPED_ROUTE_UPDATES_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function skipRouteUpdate(routeKey, cloudVer) {
    if (!routeKey || !cloudVer) return;
    const skipped = getSkippedRouteUpdates();
    skipped[String(routeKey)] = Number(cloudVer);
    try { localStorage.setItem(SKIPPED_ROUTE_UPDATES_KEY, JSON.stringify(skipped)); } catch (e) {}
}
function getRouteSkipKey(localRoute, cloudRoute) {
    return String(cloudRoute?.routeId || localRoute?.routeId || cloudRoute?.id || localRoute?.id || cloudRoute?.name || localRoute?.name || '').trim();
}

// 判斷本機路線是否在雲端有新版本（routeVersion 與 baseVersion 比對）
function getCloudRouteUpdateInfo(localRoute, cloudList = cachedCloudRoutes) {
    const localVer = getRouteVersion(localRoute);
    const localBaseVer = getRouteBaseVersion(localRoute);
    const matchingCloud = findMatchingCloudRoute(localRoute, cloudList);
    if (!matchingCloud) {
        return { hasUpdate: false, localVer, localBaseVer, cloudVer: null, cloudRoute: null, updateTimeText: '' };
    }
    const cloudVer = getRouteVersion(matchingCloud);
    // 若雲端版本大於本機版本，或本機雖有未同步修改但雲端版本已超越本機編輯基準版本（baseVersion），皆代表雲端有他人發布的新版
    const skippedVer = Number(getSkippedRouteUpdates()[getRouteSkipKey(localRoute, matchingCloud)] || 0);
    const hasUpdate = (cloudVer > skippedVer) && ((cloudVer > localVer) || (Boolean(localRoute?.hasLocalEdit) && cloudVer > localBaseVer));
    return {
        hasUpdate,
        localVer,
        localBaseVer,
        cloudVer,
        cloudRoute: matchingCloud,
        updateTimeText: formatRouteUpdateTimeText(matchingCloud)
    };
}

// 同步首頁「有更新／新路線」徽章、藍色「雲端路線庫」按鈕未讀紅點數字徽章與頂端橘色雙重主動提示橫幅
function syncRouteUpdateBadgesAndAllBar(shouldShowTopToast = false) {
    const updatableList = [];
    const newRoutesList = [];
    const validLocalRoutes = Array.isArray(savedRoutes)
        ? savedRoutes.filter(r => r && !r.isPendingPreview)
        : [];

    if (Array.isArray(savedRoutes) && Array.isArray(cachedCloudRoutes) && cachedCloudRoutes.length > 0) {
        // 1. 可更新路線（updates）：本機已有同 id 或同名路線，且雲端版本號大於本機版本號
        savedRoutes.forEach((localRoute, idx) => {
            const info = getCloudRouteUpdateInfo(localRoute);
            if (info.hasUpdate && info.cloudRoute) {
                updatableList.push({ localIdx: idx, localRoute, ...info });
            }
        });
        // 2. 雲端新路線（newRoutes）：雲端正式路線庫中有，但本機路線庫尚未匯入（無同 id 且無同名）
        cachedCloudRoutes.forEach((cloudRoute) => {
            if (!cloudRoute || !cloudRoute.name) return;
            const existsLocally = validLocalRoutes.some(local => isSameRouteIdentity(local, cloudRoute));
            if (!existsLocally) {
                newRoutesList.push(cloudRoute);
            }
        });
    }

    const updatesCount = updatableList.length;
    const newCount = newRoutesList.length;
    const totalCount = updatesCount + newCount;

    const homeBadgeEl = document.getElementById('historyUpdateBadge');
    if (homeBadgeEl) {
        if (totalCount > 0) {
            homeBadgeEl.textContent = (updatesCount === 0 && newCount > 0)
                ? `新路線 (${newCount})`
                : `有更新 (${totalCount})`;
            homeBadgeEl.classList.remove('hidden');
        } else {
            homeBadgeEl.classList.add('hidden');
        }
    }

    // 藍色「雲端路線庫」按鈕右上角紅底白字未讀數字徽章（總數 = newRoutes + updates，為 0 時自動隱藏）
    const cloudUnreadBadgeEl = document.getElementById('cloudModalUnreadBadge');
    if (cloudUnreadBadgeEl) {
        if (totalCount > 0) {
            cloudUnreadBadgeEl.textContent = String(totalCount);
            cloudUnreadBadgeEl.classList.remove('hidden');
        } else {
            cloudUnreadBadgeEl.classList.add('hidden');
        }
    }

    const updateAllBarEl = document.getElementById('historyUpdateAllBar');
    const updateAllTextEl = document.getElementById('historyUpdateAllText');
    const updateAllSubTextEl = document.getElementById('historyUpdateAllSubText');
    const updateAllBtnEl = document.getElementById('btnUpdateAllLocalRoutes');
    if (updateAllBarEl) {
        if (totalCount > 0) {
            if (newCount > 0 && updatesCount > 0) {
                if (updateAllTextEl) {
                    updateAllTextEl.textContent = `偵測到 ${newCount} 條雲端新路線、${updatesCount} 條可更新`;
                }
                if (updateAllSubTextEl) {
                    updateAllSubTextEl.textContent = '一鍵更新既有路線，或點「雲端路線庫」匯入新路線';
                }
                if (updateAllBtnEl) {
                    updateAllBtnEl.dataset.mode = 'update';
                    updateAllBtnEl.innerHTML = '<span>🔄 一鍵全部更新</span>';
                }
            } else if (newCount > 0) {
                const firstNewName = String(newRoutesList[0]?.name || '新路線').trim();
                if (updateAllTextEl) {
                    updateAllTextEl.textContent = `偵測到 ${newCount} 條雲端新路線（${firstNewName}${newCount > 1 ? ' 等' : ''}）`;
                }
                if (updateAllSubTextEl) {
                    updateAllSubTextEl.textContent = '點擊前往車隊雲端路線庫挑選匯入';
                }
                if (updateAllBtnEl) {
                    updateAllBtnEl.dataset.mode = 'browse';
                    updateAllBtnEl.innerHTML = '<span>☁️ 前往查看</span>';
                }
            } else {
                if (updateAllTextEl) {
                    updateAllTextEl.textContent = `偵測到 ${updatesCount} 條路線在雲端有新版本`;
                }
                if (updateAllSubTextEl) {
                    updateAllSubTextEl.textContent = '一鍵同步最新軌跡與語音標記點';
                }
                if (updateAllBtnEl) {
                    updateAllBtnEl.dataset.mode = 'update';
                    updateAllBtnEl.innerHTML = '<span>🔄 一鍵全部更新</span>';
                }
            }
            updateAllBarEl.classList.remove('hidden');
        } else {
            updateAllBarEl.classList.add('hidden');
        }
    }

    if (shouldShowTopToast && totalCount > 0) {
        const sig = [
            ...updatableList.map(u => `U:${u.localRoute.routeId || u.localRoute.name}:${u.localVer}->${u.cloudVer}`),
            ...newRoutesList.map(nr => `N:${nr.routeId || nr.name}`)
        ].join('|');
        if (sig && sig !== lastToastedUpdateSignature) {
            lastToastedUpdateSignature = sig;
            const toastMsg = (newCount > 0 && updatesCount > 0)
                ? `偵測到 ${newCount} 條雲端新路線、${updatesCount} 條可更新`
                : (newCount > 0
                    ? `偵測到 ${newCount} 條雲端新路線（${newRoutesList[0]?.name || ''}${newCount > 1 ? ' 等' : ''}）`
                    : `偵測到 ${updatesCount} 條路線在雲端有新版本，請至已儲存路線更新`);
            showNavAlert('🔄', toastMsg, 'bg-orange-600');
        }
    }

    return updatableList;
}

// 雲端路線新版本背景自動檢查設定（啟動延遲 1.8 秒查一次 ＋ 每 30 分鐘定時檢查 ＋ 切回前景逾 30 分鐘補查 ＋ 防併發鎖定）
const CLOUD_ROUTE_AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
let isCheckingCloudRoutes = false;
let lastRouteCheckAt = 0;
let cloudRouteAutoCheckTimer = null;
let hasInitializedCloudRouteAutoChecker = false;

// 背景靜默比對雲端路線庫版本（絕不彈出雲端路線庫視窗或打擾導航的 alert）
async function checkCloudRouteUpdatesInBackground(shouldShowTopToast = false, forceCheck = false) {
    if (!navigator.onLine) return;
    if (document.hidden || document.visibilityState === 'hidden') return;
    if (isCheckingCloudRoutes || isCheckingCloudUpdatesBg || isFetchingCloudRoutesNow) return;

    const now = Date.now();
    if (!forceCheck && lastRouteCheckAt > 0 && (now - lastRouteCheckAt) < CLOUD_ROUTE_AUTO_CHECK_INTERVAL_MS) {
        if (cachedCloudRoutes.length > 0) {
            syncRouteUpdateBadgesAndAllBar(false);
        }
        return;
    }

    isCheckingCloudRoutes = true;
    isCheckingCloudUpdatesBg = true;
    lastRouteCheckAt = now;
    lastCloudBgCheckAt = now;
    try {
        const rawShared = await fetchGasCloudRoutes('shared');
        rawShared.sort((a, b) => {
            const tA = getRouteUpdatedAt(a);
            const tB = getRouteUpdatedAt(b);
            return tB - tA;
        });
        cachedCloudRoutes = deduplicateCloudRoutesList(rawShared);
        hasFetchedCloudRoutesInSession = true;
        lastCloudRoutesFetchAt = Date.now();
        lastRouteCheckAt = lastCloudRoutesFetchAt;
        const computedShallowSig = rawShared.map(r => r.firebaseKey || r.routeId).filter(Boolean).sort().join(',');
        const syncedTs = String(lastCloudRoutesFetchAt);
        markCloudRoutesSyncSignature(syncedTs, computedShallowSig);
        await CloudRoutesIDB.save({
            savedAt: lastCloudRoutesFetchAt,
            remoteTs: syncedTs,
            shallowSig: computedShallowSig,
            sharedRoutes: cachedCloudRoutes,
            pendingRoutes: cachedPendingRoutes
        });

        // 靜默更新首頁「有更新」徽章、橘色「偵測到 X 條路線在雲端有新版本」提示條與路線卡片 vX -> vY 按鈕
        syncRouteUpdateBadgesAndAllBar(Boolean(shouldShowTopToast));
        if (typeof renderHistoryList === 'function') {
            renderHistoryList();
        }
    } catch (e) {
        if (e && /HTTP (401|403|423)/.test(String(e.message || ''))) {
            firebaseRoutesBlockedUntil = Date.now() + FIREBASE_AUTH_DENIED_BACKOFF_MS;
        }
    } finally {
        isCheckingCloudRoutes = false;
        isCheckingCloudUpdatesBg = false;
    }
}

function initCloudRouteAutoVersionChecker() {
    if (hasInitializedCloudRouteAutoChecker) return;
    hasInitializedCloudRouteAutoChecker = true;

    // 1. 開啟 App 延遲 1.8 秒避開首屏地圖渲染後，靜默執行一次背景版本比對
    setTimeout(() => {
        if (document.hidden || document.visibilityState === 'hidden') return;
        checkCloudRouteUpdatesInBackground(false, true);
    }, 1800);

    // 2. 每 30 分鐘定時靜默檢查一次
    if (cloudRouteAutoCheckTimer !== null) {
        clearInterval(cloudRouteAutoCheckTimer);
    }
    cloudRouteAutoCheckTimer = setInterval(() => {
        if (document.hidden || document.visibilityState === 'hidden') return;
        if (!navigator.onLine) return;
        if (Date.now() - lastRouteCheckAt >= CLOUD_ROUTE_AUTO_CHECK_INTERVAL_MS) {
            checkCloudRouteUpdatesInBackground(false, false);
        }
    }, CLOUD_ROUTE_AUTO_CHECK_INTERVAL_MS);

    // 3. 切回頁面可見狀態且距離上次檢查已超過 30 分鐘時，立即背景補查（未滿 30 分鐘不重複請求）
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !document.hidden && navigator.onLine) {
            if (lastRouteCheckAt === 0 || (Date.now() - lastRouteCheckAt) >= CLOUD_ROUTE_AUTO_CHECK_INTERVAL_MS) {
                checkCloudRouteUpdatesInBackground(false, false);
            }
        }
    });
}

// 單條路線一鍵升級至雲端最新版（原地覆蓋 In-Place Overwrite，保留原排序位置與本機 id）
function applySingleCloudRouteUpdate(localIdx, cloudRoute) {
    if (!cloudRoute) return;
    const targetBefore = (localIdx >= 0 && localIdx < savedRoutes.length) ? savedRoutes[localIdx] : null;
    const oldVer = targetBefore ? getRouteVersion(targetBefore) : 1;
    const updatedLocal = upsertLocalRouteFromCloud(cloudRoute, localIdx);

    persistSavedRoutesToStorage().then(() => {
        syncRouteUpdateBadgesAndAllBar(false);
        renderHistoryList();
        if (cloudRoutesModal && !cloudRoutesModal.classList.contains('hidden')) {
            renderCloudRoutesList();
        }
        showNavAlert('✅', `已將「${updatedLocal.name}」由 v${oldVer} 原地覆蓋更新至 v${updatedLocal.routeVersion} 最新版！`, 'bg-emerald-600');
    });
}

// 多條路線一鍵全部更新至雲端最新版（原地覆蓋 In-Place Overwrite，保留原排序位置與本機 id）
function applyAllCloudRouteUpdates() {
    const updatableList = syncRouteUpdateBadgesAndAllBar(false);
    if (updatableList.length === 0) return;

    updatableList.forEach(item => {
        if (item.cloudRoute) {
            upsertLocalRouteFromCloud(item.cloudRoute, item.localIdx);
        }
    });

    persistSavedRoutesToStorage().then(() => {
        syncRouteUpdateBadgesAndAllBar(false);
        renderHistoryList();
        if (cloudRoutesModal && !cloudRoutesModal.classList.contains('hidden')) {
            renderCloudRoutesList();
        }
        showNavAlert('✅', `已完成一鍵更新！共 ${updatableList.length} 條路線原地升級為雲端最新版`, 'bg-emerald-600');
    });
}

document.getElementById('btnUpdateAllLocalRoutes')?.addEventListener('click', (e) => {
    const mode = e.currentTarget?.dataset?.mode || 'update';
    if (mode === 'browse') {
        if (cloudRoutesModal) cloudRoutesModal.classList.remove('hidden');
        fetchCloudRoutes(true, true);
        return;
    }
    applyAllCloudRouteUpdates();
});


document.getElementById('btnSkipAllRouteUpdates')?.addEventListener('click', () => {
    const updatableList = syncRouteUpdateBadgesAndAllBar(false);
    updatableList.forEach(item => skipRouteUpdate(getRouteSkipKey(item.localRoute, item.cloudRoute), item.cloudVer));
    syncRouteUpdateBadgesAndAllBar(false);
    if (typeof renderHistoryList === 'function') renderHistoryList();
    showNavAlert('⏭️', '已略過這次更新，雲端有更新版時會再提醒', 'bg-gray-600');
});

function isRouteAlreadyInLocal(cloudRoute) {
    if (!cloudRoute) return false;
    const cVer = Number(getRouteVersion(cloudRoute));
    const cUpd = Number(getRouteUpdatedAt(cloudRoute)) || 0;

    return savedRoutes.some(local => {
        if (!local || local.isPendingPreview) return false;
        if (!isSameRouteIdentity(local, cloudRoute)) return false;
        const lVer = Number(getRouteVersion(local));
        const lBaseVer = Number(getRouteBaseVersion(local));
        const lUpd = Number(getRouteUpdatedAt(local)) || 0;

        // 優先比對版本號：雲端版本號大於本機版本號（或本機修改但雲端已超越基準版）才需更新
        if (cVer > lVer) return false;
        if (local.hasLocalEdit && cVer > lBaseVer) return false;
        if (lVer > cVer) return true;

        // 版號相同時：時間差在 60 秒內一律視為同版本（吸收 GAS 與手機端時鐘誤差，避免剛上傳完仍顯示「匯入/更新」）
        if (cUpd > 0 && lUpd > 0) {
            if (Math.abs(cUpd - lUpd) <= 60000) return true;
            if (cUpd > lUpd + 60000) return false;
        }
        return true;
    });
}

function askUploadConflictChoice(existingRoute, localRoute) {
    return new Promise((resolve) => {
        const titleEl = document.getElementById('uploadConflictTitle');
        const descEl = document.getElementById('uploadConflictDesc');
        const overwriteBtn = document.getElementById('btnConflictOverwrite');
        const cancelBtn = document.getElementById('btnConflictCancel');

        const cloudLatestVer = getRouteVersion(existingRoute);
        const localBaseVer = getRouteBaseVersion(localRoute);
        const nextCloudVer = cloudLatestVer + 1;
        const isVersionConflict = cloudLatestVer > localBaseVer;

        const matchReason = (existingRoute.routeId && existingRoute.routeId === localRoute.routeId)
            ? `相同路線 ID (${localRoute.routeId})`
            : `相同路線名稱【${existingRoute.name}】`;

        if (isVersionConflict) {
            if (titleEl) {
                titleEl.innerText = `⚠️ 版本衝突：雲端已有較新版本 v${cloudLatestVer}`;
            }
            if (descEl) {
                descEl.innerText = `雲端已有較新版本 v${cloudLatestVer}（由【${existingRoute.author || '其他同仁'}】更新），你目前是基於 v${localBaseVer} 修改。是否強制以你的版本覆蓋並升為 v${nextCloudVer}？`;
            }
            if (overwriteBtn) {
                overwriteBtn.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> 強制覆蓋並升為 v${nextCloudVer}`;
            }
            if (cancelBtn) {
                cancelBtn.innerText = `取消並保留雲端新版 (v${cloudLatestVer})`;
            }
        } else {
            if (titleEl) {
                titleEl.innerText = '偵測到雲端已有同名或同 ID 路線';
            }
            if (descEl) {
                descEl.innerText = `雲端已存在${matchReason}（目前雲端版本 v${cloudLatestVer}，與您的編輯基準 v${localBaseVer} 一致，期間無人更動）。請選擇要「覆蓋升版為 v${nextCloudVer}」還是「另存為新路線」：`;
            }
            if (overwriteBtn) {
                overwriteBtn.innerHTML = `<i class="fa-solid fa-arrows-rotate"></i> 覆蓋更新並升為 v${nextCloudVer}`;
            }
            if (cancelBtn) {
                cancelBtn.innerText = '取消上傳';
            }
        }

        uploadConflictModal.classList.remove('hidden');

        const cleanup = (choice) => {
            uploadConflictModal.classList.add('hidden');
            resolve(choice);
        };

        document.getElementById('btnConflictOverwrite').onclick = () => cleanup('overwrite');
        document.getElementById('btnConflictSaveNew').onclick = () => cleanup('new');
        document.getElementById('btnConflictCancel').onclick = () => cleanup(null);
    });
}

async function publishRouteToSharedDB(payload, overwriteMode = true, options = {}) {
    if (!isAdminUnlocked) {
        throw new Error('PERMISSION_DENIED_ADMIN_REQUIRED');
    }

    const sharedList = (cachedCloudRoutes.length > 0 && (Date.now() - lastCloudRoutesFetchAt < CLOUD_ROUTES_CACHE_TTL_MS))
        ? cachedCloudRoutes
        : await fetchGasCloudRoutes('shared');
    const cleanTargetName = (payload.name || '').replace(/^\[待審預覽\]\s*/, '').trim();
    const targetMatches = sharedList.filter(item =>
        (payload.routeId && item.routeId && item.routeId === payload.routeId) ||
        (payload.targetRouteId && item.routeId && item.routeId === payload.targetRouteId) ||
        ((item.name || '').trim().toLowerCase() === cleanTargetName.toLowerCase())
    );

    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const uploadedAtText = new Date(nowTs).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

    const cleanPayload = { ...payload, name: cleanTargetName };
    delete cleanPayload.firebaseKey;
    delete cleanPayload.uploadAction;
    delete cleanPayload.targetFirebaseKey;
    delete cleanPayload.targetRouteId;
    delete cleanPayload.isPendingPreview;
    delete cleanPayload.hasLocalEdit;
    cleanPayload.bucket = 'shared';
    cleanPayload.status = 'shared';

    const isOverwritingExisting = Boolean(overwriteMode && targetMatches.length > 0);
    if (isOverwritingExisting) {
        const primaryMatch = targetMatches[0];
        const maxExistingCloudVer = targetMatches.reduce((maxV, item) => Math.max(maxV, getRouteVersion(item)), 1);
        const payloadBaseVer = getRouteBaseVersion(payload);

        // 上傳寫入前進行衝突檢查：若雲端最新 version > 編輯基準 baseVersion，且尚未在對話框確認過該雲端版本，必須明確提示詢問
        if (maxExistingCloudVer > payloadBaseVer && options.confirmedForceUpToVer !== maxExistingCloudVer) {
            const forceConfirmed = confirm(
                `⚠️ 版本衝突提醒！\n\n雲端已有較新版本 v${maxExistingCloudVer}，目前此修改是基於 v${payloadBaseVer} 修改。\n是否強制以你的版本覆蓋並升為 v${maxExistingCloudVer + 1}？\n（按「取消」將中止寫入並保留雲端新版 v${maxExistingCloudVer}）`
            );
            if (!forceConfirmed) {
                throw new Error('USER_CANCELLED_VERSION_CONFLICT');
            }
        }

        // 真正成功寫入雲端時，新版本號一律以「雲端當下最新 version + 1」計算（嚴禁採用本機自行累加的數字）
        const nextVer = maxExistingCloudVer + 1;

        cleanPayload.routeId = primaryMatch.routeId || payload.targetRouteId || cleanPayload.routeId || generateRouteId();
        cleanPayload.id = options.forceNewRecordId ? (payload.id || generateRouteId()) : (primaryMatch.id || cleanPayload.routeId);
        cleanPayload.version = nextVer;
        cleanPayload.routeVersion = nextVer;
        cleanPayload.baseVersion = nextVer;
        cleanPayload.updatedAt = nowTs;
        cleanPayload.uploadedAt = nowIso;
        cleanPayload.uploadedAtText = uploadedAtText;
        cleanPayload.date = uploadedAtText;
    } else {
        cleanPayload.routeId = cleanPayload.routeId || payload.targetRouteId || generateRouteId();
        cleanPayload.id = cleanPayload.id || cleanPayload.routeId;
        cleanPayload.version = 1;
        cleanPayload.routeVersion = 1;
        cleanPayload.baseVersion = 1;
        cleanPayload.updatedAt = nowTs;
        cleanPayload.uploadedAt = cleanPayload.uploadedAt || nowIso;
        cleanPayload.uploadedAtText = cleanPayload.uploadedAtText || uploadedAtText;
        cleanPayload.date = cleanPayload.date || uploadedAtText;
    }

    // 寫入 GAS Web App API（嚴格等待並確認 res.ok === true，失敗直接拋出 res.error 中止，絕不顯示假成功或更動本機路線）
    const saveRes = await postGasSaveRoute(cleanPayload, 'shared', isOverwritingExisting);
    if (!saveRes || saveRes.ok !== true) {
        throw new Error(saveRes?.error || saveRes?.message || 'GAS 雲端寫入未確認成功');
    }

    // 若 GAS 回傳標準化的 version / updatedAt，優先對齊為雲端標準值，確保本機與雲端路線庫 100% 一致
    const gasReturnedRoute = (saveRes.route && typeof saveRes.route === 'object') ? saveRes.route : saveRes;
    const finalSyncedVer = Math.max(
        parseInt(gasReturnedRoute.version, 10) || 0,
        parseInt(gasReturnedRoute.routeVersion, 10) || 0,
        Number(cleanPayload.version || cleanPayload.routeVersion || 1)
    );
    const gasReturnedUpd = parseTimestampMsSafe(gasReturnedRoute.updatedAt);
    const finalSyncedUpd = gasReturnedUpd > 0 ? gasReturnedUpd : cleanPayload.updatedAt;
    cleanPayload.version = finalSyncedVer;
    cleanPayload.routeVersion = finalSyncedVer;
    cleanPayload.cloudVersion = finalSyncedVer;
    cleanPayload.baseVersion = finalSyncedVer;
    cleanPayload.updatedAt = finalSyncedUpd;

    // 寫入成功後，立即同步更新本機對應路線的 version / cloudVersion / updatedAt 並寫回 localStorage
    for (let i = savedRoutes.length - 1; i >= 0; i--) {
        if (savedRoutes[i]?.isPendingPreview) {
            savedRoutes.splice(i, 1);
        }
    }
    upsertLocalRouteFromCloud(cleanPayload);
    await persistSavedRoutesToStorage();

    bumpCloudRoutesVersionTimestamp();
    // 確認寫入成功後，立即重新呼叫 GET {GAS_URL}?type=routes 刷新雲端路線庫列表
    await checkCloudRouteUpdatesInBackground(false, true);
    if (cloudRoutesModal && !cloudRoutesModal.classList.contains('hidden')) {
        renderCloudRoutesList();
    }
    return {
        ...cleanPayload,
        _sentPayloadSummary: saveRes._sentPayloadSummary || {
            km: cleanPayload.distance || '0.00',
            pointsCount: Array.isArray(cleanPayload.points) ? cleanPayload.points.length : 0,
            markersCount: Array.isArray(cleanPayload.events) ? cleanPayload.events.length : 0,
            stopsCount: Array.isArray(cleanPayload.points) ? cleanPayload.points.filter(p => p && p.is_stop).length : 0,
            branchCount: Array.isArray(cleanPayload.daySegments) ? cleanPayload.daySegments.length : 0
        }
    };
}

async function uploadRouteToCloud(routeIdx, btnEl) {
    let r = savedRoutes[routeIdx];
    if (!r) return;

    const initialRoutePerm = (typeof getCurrentUserRoutePermission === 'function')
        ? getCurrentUserRoutePermission()
        : (isAdminUnlocked ? 2 : 0);
    if (initialRoutePerm < 1) {
        alert('🔒 目前為一般隊員（唯讀）權限，僅可瀏覽路線與導航，無法上傳至雲端路線庫！');
        return;
    }

    if (!navigator.onLine) {
        alert('⚠️ 目前無網路連線，請確認網路狀態後再上傳至雲端！');
        return;
    }

    // 確保具備唯一 routeId、routeVersion 與 baseVersion 並寫回本機
    if (!r.routeId) {
        r.routeId = generateRouteId();
    }
    r.routeVersion = getRouteVersion(r);
    r.baseVersion = getRouteBaseVersion(r);
    r.updatedAt = getRouteUpdatedAt(r);
    await localforage.setItem('yinggeCleanRoutes_v2', savedRoutes);

    const confirmUploadMsg = initialRoutePerm >= 2
        ? `確定要將路線【${r.name}】上傳至車隊雲端路線庫嗎？`
        : `確定要將路線【${r.name}】上傳至「雲端待審核區」嗎？\n（待授權路線管理者審核確認後才會上架至正式庫）`;
    if (!confirm(confirmUploadMsg)) return;

    const defaultAuthor = r.author || localStorage.getItem('fleet_user_name') || localStorage.getItem('yinggeRouteLastAuthor') || '凱哥';
    const authorInput = prompt('請輸入分享者（創作者）名稱：', defaultAuthor);
    if (authorInput === null) return;
    const finalAuthor = authorInput.trim() || defaultAuthor;
    localStorage.setItem('yinggeRouteLastAuthor', finalAuthor);

    if (r.author !== finalAuthor) {
        r.author = finalAuthor;
        localforage.setItem('yinggeCleanRoutes_v2', savedRoutes).then(() => renderHistoryList());
    }

    const originalBtnHtml = btnEl ? btnEl.innerHTML : '⬆️ 上傳至雲端';
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 檢查中...';
        btnEl.classList.add('opacity-70');
    }

    try {
        // 1. 優先使用 5 分鐘內之雲端快取清單比對 version，過期則從 GAS 雲端路線庫拉取
        const existingShared = (cachedCloudRoutes.length > 0 && (Date.now() - lastCloudRoutesFetchAt < CLOUD_ROUTES_CACHE_TTL_MS))
            ? cachedCloudRoutes
            : await fetchGasCloudRoutes('shared');
        const conflictMatches = existingShared.filter(item =>
            (item.routeId && item.routeId === r.routeId) ||
            ((item.name || '').trim().toLowerCase() === (r.name || '').trim().toLowerCase())
        );
        const conflictRoute = conflictMatches.length > 0
            ? conflictMatches.reduce((best, cur) => (getRouteVersion(cur) >= getRouteVersion(best) ? cur : best), conflictMatches[0])
            : null;

        let uploadAction = 'new';
        let finalRouteId = r.routeId;
        let finalRouteName = r.name;
        let nextRouteVersion = 1;
        let localBaseVer = getRouteBaseVersion(r);
        let confirmedCloudVer = null;

        if (conflictRoute) {
            const cloudLatestVer = getRouteVersion(conflictRoute);
            const choice = await askUploadConflictChoice(conflictRoute, r);
            if (!choice) return; // 使用者選擇「取消並保留雲端新版」或取消上傳
            uploadAction = choice;
            if (choice === 'overwrite') {
                finalRouteId = conflictRoute.routeId || r.routeId;
                r.routeId = finalRouteId;
                // 新版本號一律嚴格以「雲端當下最新 version + 1」計算，並同步校正本機等待上傳的目標版本
                nextRouteVersion = cloudLatestVer + 1;
                confirmedCloudVer = cloudLatestVer;
                await localforage.setItem('yinggeCleanRoutes_v2', savedRoutes);
            } else if (choice === 'new') {
                const newNameInput = prompt('您選擇「另存為新路線」，請確認或修改路線名稱：', r.name);
                if (newNameInput === null) return;
                const requestedName = newNameInput.trim() || r.name;
                // 另存新路線一律產生全新唯一序號／路線 ID 並以新紀錄寫入本機路線庫，嚴禁覆蓋原路線
                const freshIdentity = generateUniqueRouteIdentity(savedRoutes);
                finalRouteId = freshIdentity.routeId;
                finalRouteName = resolveUniqueNewRouteName(requestedName, savedRoutes, '新版本');
                nextRouteVersion = 1;
                localBaseVer = 1;
                const clonedNewRoute = {
                    ...JSON.parse(JSON.stringify(r)),
                    id: freshIdentity.id,
                    originId: freshIdentity.originId,
                    routeId: finalRouteId,
                    name: finalRouteName,
                    routeVersion: 1,
                    baseVersion: 1,
                    hasLocalEdit: false,
                    updatedAt: Date.now()
                };
                delete clonedNewRoute.firebaseKey;
                delete clonedNewRoute.isPendingPreview;
                savedRoutes.unshift(clonedNewRoute);
                r = clonedNewRoute;
                await persistSavedRoutesToStorage();
                renderHistoryList();
            }
        }

        // 2. 嚴格三段式權限隔離（送出請求前再次檢查最新權限）：
        // - 等級 0（灰）：禁止上傳
        // - 等級 1（黃，路線編輯員）：強制寫入 pending_routes（status: 'pending'），嚴禁直發正式庫
        // - 等級 2（綠，授權路線管理者／開發者）：允許直接發布／覆蓋 shared_routes
        const sendTimeRoutePerm = (typeof getCurrentUserRoutePermission === 'function')
            ? getCurrentUserRoutePermission()
            : (isAdminUnlocked ? 2 : 0);
        if (sendTimeRoutePerm < 1) {
            throw new Error('權限不足：目前為一般隊員（唯讀），無法上傳雲端路線');
        }
        const publishDirectlyAsAdmin = (sendTimeRoutePerm >= 2);

        if (btnEl) {
            btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 上傳中...';
        }

        const nowTs = Date.now();
        const nowIso = new Date(nowTs).toISOString();
        const uploadedAtText = new Date(nowTs).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        const isSavingAsNew = (uploadAction === 'new');
        const payload = {
            routeId: finalRouteId,
            targetRouteId: (!isSavingAsNew && conflictRoute) ? (conflictRoute.routeId || finalRouteId) : finalRouteId,
            id: r.id || nowTs,
            originId: r.originId || r.id || nowTs,
            name: finalRouteName,
            author: finalAuthor,
            routeVersion: nextRouteVersion,
            baseVersion: localBaseVer,
            updatedAt: nowTs,
            date: r.date || uploadedAtText,
            uploadedAt: nowIso,
            uploadedAtText: uploadedAtText,
            distance: r.distance || '0.00',
            timeStr: r.timeStr || '0m 0s',
            uploadAction: uploadAction,
            targetFirebaseKey: (!isSavingAsNew && conflictRoute) ? conflictRoute.firebaseKey : null,
            points: r.points || [],
            events: r.events || [],
            callouts: Array.isArray(r.callouts) ? r.callouts : [],
            brushStrokes: Array.isArray(r.brushStrokes) ? r.brushStrokes : [],
            customPins: Array.isArray(r.customPins) ? r.customPins : [],
            textLabels: Array.isArray(r.textLabels) ? r.textLabels : [],
            stickers: Array.isArray(r.stickers) ? r.stickers : [],
            daySegments: Array.isArray(r.daySegments) ? r.daySegments : [],
            autoChainConfig: r.autoChainConfig ? JSON.parse(JSON.stringify(r.autoChainConfig)) : null
        };

        const syncPreviewDetailCardIfVisible = () => {
            const detailUI = document.getElementById('routeDetailUI');
            if (detailUI && !detailUI.classList.contains('hidden')) {
                const activeRoute = savedRoutes[selectedRouteIdx] || r;
                if (activeRoute) {
                    const curVer = getRouteVersion(activeRoute);
                    const titleEl = document.getElementById('detailTitle');
                    const dateEl = document.getElementById('detailDate');
                    if (titleEl) titleEl.innerText = `${activeRoute.name} (v${curVer})`;
                    if (dateEl) dateEl.innerText = `更新於 ${activeRoute.date} · 創作者：${activeRoute.author || '隊員'}`;
                }
            }
        };

        if (publishDirectlyAsAdmin) {
            const published = await publishRouteToSharedDB(payload, uploadAction === 'overwrite', {
                confirmedForceUpToVer: confirmedCloudVer
            });
            renderHistoryList();
            syncPreviewDetailCardIfVisible();
            const sentStats = published._sentPayloadSummary || {
                km: published.distance || '0.00',
                pointsCount: Array.isArray(published.points) ? published.points.length : 0,
                markersCount: Array.isArray(published.events) ? published.events.length : 0,
                stopsCount: Array.isArray(published.points) ? published.points.filter(p => p && p.is_stop).length : 0,
                branchCount: Array.isArray(published.daySegments) ? published.daySegments.length : 0
            };
            alert(`✅ 管理員直通上架成功！\n路線【${finalRouteName}】(v${published.routeVersion}) 已${uploadAction === 'overwrite' ? '覆蓋更新至' : '新增至'}正式雲端路線庫。\n實際送出：${sentStats.km} km / ${sentStats.pointsCount} 點 / ${sentStats.markersCount} 標記 / ${sentStats.stopsCount} 站 / ${sentStats.branchCount} 支線`);
        } else {
            // 一般隊員上傳至待審核區（GAS）：先確認 GAS 回傳 ok: true，再同步更新本機紀錄，失敗絕不動本機路線
            const pendingPayload = { ...payload, version: nextRouteVersion, bucket: 'pending', status: 'pending' };
            const pendingSaveRes = await postGasSaveRoute(pendingPayload, 'pending', uploadAction === 'overwrite');
            if (!pendingSaveRes || pendingSaveRes.ok !== true) {
                throw new Error(pendingSaveRes?.error || pendingSaveRes?.message || 'GAS 待審核區寫入未確認成功');
            }

            r.version = nextRouteVersion;
            r.routeVersion = nextRouteVersion;
            r.cloudVersion = nextRouteVersion;
            r.updatedAt = parseTimestampMsSafe(pendingSaveRes?.updatedAt || pendingSaveRes?.route?.updatedAt) || nowTs;
            r.uploadedAt = nowIso;
            r.uploadedAtText = uploadedAtText;
            await persistSavedRoutesToStorage();
            renderHistoryList();
            syncPreviewDetailCardIfVisible();
            alert(`✅ 已提交至雲端待審核區，待管理員審核確認後發布正式版！\n\n路線名稱：${finalRouteName} (目標版本 v${nextRouteVersion})\n分享隊員：${finalAuthor}\n提交模式：${uploadAction === 'overwrite' ? '🔄 覆蓋更新原路線' : '🆕 新增路線'}`);
        }
    } catch (err) {
        if (err && err.message === 'USER_CANCELLED_VERSION_CONFLICT') {
            showNavAlert('ℹ️', '已取消覆蓋上傳，保留雲端較新版本', 'bg-slate-700');
            return;
        }
        const errDetail = (err && err.message) ? err.message : '網路不穩或連線逾時';
        console.error('上傳雲端失敗:', err);
        alert(`❌ 上傳失敗！\n原因：${errDetail}`);
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = originalBtnHtml;
            btnEl.classList.remove('opacity-70');
        }
    }
}

function setAdminModeUI(unlocked) {
    isAdminUnlocked = Boolean(unlocked);
    if (!adminToggleBtn) return;

    const isDev = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const routePermLevel = (typeof getCurrentUserRoutePermission === 'function')
        ? getCurrentUserRoutePermission()
        : (isAdminUnlocked ? 2 : 0);
    const isRouteEditorOnly = !isAdminUnlocked && routePermLevel === 1;
    const isCommunityOnly = !isAdminUnlocked && !isRouteEditorOnly && (typeof canCurrentUserManageBuildings === 'function' && canCurrentUserManageBuildings());

    if (isAdminUnlocked) {
        adminToggleBtn.className = "px-2.5 h-9 rounded-xl bg-indigo-600 text-white border border-indigo-700 text-xs font-extrabold flex items-center gap-1 shadow-sm active:scale-95 transition-all whitespace-nowrap";
        adminToggleBtn.innerHTML = isDev ? '🛠️ 開發者管理' : '🛡️ 路線管理員';
        cloudAdminTabBar?.classList.remove('hidden');
    } else if (isRouteEditorOnly) {
        adminToggleBtn.className = "px-2.5 h-9 rounded-xl bg-amber-50 text-amber-700 border border-amber-300 text-xs font-extrabold flex items-center gap-1 active:scale-95 transition-all whitespace-nowrap";
        adminToggleBtn.innerHTML = '✏️ 路線編輯員';
        cloudAdminTabBar?.classList.add('hidden');
        currentCloudTab = 'shared';
        updateCloudTabButtons();
    } else if (isCommunityOnly) {
        adminToggleBtn.className = "px-2.5 h-9 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-300 text-xs font-extrabold flex items-center gap-1 active:scale-95 transition-all whitespace-nowrap";
        adminToggleBtn.innerHTML = '🏢 社區標註員';
        cloudAdminTabBar?.classList.add('hidden');
        currentCloudTab = 'shared';
        updateCloudTabButtons();
    } else {
        // 一般使用者不顯示「一般唯讀」徽章與鎖頭圖示
        adminToggleBtn.className = "hidden";
        adminToggleBtn.innerHTML = '';
        cloudAdminTabBar?.classList.add('hidden');
        currentCloudTab = 'shared';
        updateCloudTabButtons();
    }
}

function updateCloudTabButtons() {
    if (currentCloudTab === 'shared') {
        tabSharedRoutesBtn.className = "flex-1 py-2 rounded-xl text-xs font-extrabold bg-blue-600 text-white shadow-sm transition-all active:scale-95 flex items-center justify-center gap-1";
        tabPendingRoutesBtn.className = "flex-1 py-2 rounded-xl text-xs font-extrabold bg-gray-100 text-gray-600 hover:bg-gray-200 transition-all active:scale-95 flex items-center justify-center gap-1.5";
    } else {
        tabSharedRoutesBtn.className = "flex-1 py-2 rounded-xl text-xs font-extrabold bg-gray-100 text-gray-600 hover:bg-gray-200 transition-all active:scale-95 flex items-center justify-center gap-1";
        tabPendingRoutesBtn.className = "flex-1 py-2 rounded-xl text-xs font-extrabold bg-amber-500 text-white shadow-sm transition-all active:scale-95 flex items-center justify-center gap-1.5";
    }
}

adminToggleBtn.onclick = () => {
    const isDev = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const routePermLevel = typeof getCurrentUserRoutePermission === 'function' ? getCurrentUserRoutePermission() : 0;
    const hasBldgAuth = typeof canCurrentUserManageBuildings === 'function' && canCurrentUserManageBuildings();
    if (routePermLevel >= 2) {
        alert(isDev ? '本裝置已獲得開發者管理授權' : '本裝置已獲得授權路線管理者權限（完整編輯／直發正式庫／審核／刪除）');
    } else if (routePermLevel === 1) {
        alert('本裝置已獲得「路線編輯員」授權（可編輯本機路線，並上傳至雲端待審核區）');
    } else if (hasBldgAuth) {
        alert('本裝置已獲得社區標註授權');
    }
};

let isFetchingCloudRoutesNow = false;
let hasFetchedCloudRoutesInSession = false;
let lastManualCloudRefreshAt = 0;
let lastPendingRoutesFetchAt = 0;
const CLOUD_REFRESH_BTN_COOLDOWN_MS = 30000; // 重新整理按鈕 30 秒防連點冷卻鎖

async function fetchPendingRoutesLazy(forceRefresh = false) {
    if (!navigator.onLine) return;
    if (!forceRefresh && lastPendingRoutesFetchAt > 0 && (Date.now() - lastPendingRoutesFetchAt < 60000)) {
        return;
    }
    try {
        const rawPending = await fetchGasCloudRoutes('pending').catch(() => []);
        rawPending.sort((a, b) => getRouteUpdatedAt(b) - getRouteUpdatedAt(a));
        cachedPendingRoutes = rawPending;
        lastPendingRoutesFetchAt = Date.now();
        if (pendingCountPill) pendingCountPill.innerText = cachedPendingRoutes.length;
        if (currentCloudTab === 'pending') {
            renderCloudRoutesList();
        }
    } catch (e) {}
}

tabSharedRoutesBtn.onclick = () => {
    currentCloudTab = 'shared';
    updateCloudTabButtons();
    renderCloudRoutesList();
};

tabPendingRoutesBtn.onclick = () => {
    currentCloudTab = 'pending';
    updateCloudTabButtons();
    renderCloudRoutesList();
    // 僅於使用者切換至「待審核區」分頁時按需拉取 pending_routes.json
    fetchPendingRoutesLazy(false);
};

async function fetchCloudRoutes(forceRefresh = false, bypassVersionCheck = false) {
    if (isFetchingCloudRoutesNow || isCheckingCloudRoutes) return;
    isFetchingCloudRoutesNow = true;
    isCheckingCloudRoutes = true;
    const refreshBtnEl = document.getElementById('refreshCloudBtn');
    if (refreshBtnEl) refreshBtnEl.disabled = true;

    try {
        // 1. 若記憶體快取為空（如剛重整頁面），先從本機 IndexedDB 還原雲端路線快取清單，避免單純開窗就下載 6.8 MB
        if (cachedCloudRoutes.length === 0) {
            const idbSnap = await CloudRoutesIDB.load();
            if (idbSnap && Array.isArray(idbSnap.sharedRoutes) && idbSnap.sharedRoutes.length > 0) {
                cachedCloudRoutes = idbSnap.sharedRoutes;
                if (Array.isArray(idbSnap.pendingRoutes)) {
                    cachedPendingRoutes = idbSnap.pendingRoutes;
                }
                if (typeof idbSnap.savedAt === 'number' && idbSnap.savedAt > 0) {
                    lastCloudRoutesFetchAt = idbSnap.savedAt;
                }
                markCloudRoutesSyncSignature(idbSnap.remoteTs || '', idbSnap.shallowSig || '');
            }
        }

        if (!navigator.onLine) {
            if (cachedCloudRoutes.length > 0) {
                if (pendingCountPill) pendingCountPill.innerText = cachedPendingRoutes.length;
                syncRouteUpdateBadgesAndAllBar(false);
                renderCloudRoutesList();
                cloudCountBadge.innerText = `📦 離線快取（共 ${cachedCloudRoutes.length} 條）`;
                return;
            }
            cloudCountBadge.innerText = '⚠️ 目前離線中';
            importAllCloudBtn.classList.add('hidden');
            cloudRoutesList.innerHTML = `
                <div class="text-center text-gray-400 py-14">
                    <i class="fa-solid fa-wifi text-3xl mb-3 text-red-400"></i>
                    <p class="text-sm font-extrabold text-gray-600">偵測不到網路連線</p>
                    <p class="text-xs text-gray-400 mt-1">請開啟行動數據或 Wi-Fi 後點擊右上角重新整理</p>
                </div>`;
            alert('⚠️ 目前無網路連線，無法讀取雲端路線庫！');
            return;
        }

        // 2. 工作階段記憶體快取優先（Lazy Load）：本工作階段已透過 GAS 載入過且非手動點擊「重新整理」時，直接顯示記憶體快取清單，不再重複呼叫 action=list
        if (!bypassVersionCheck && !forceRefresh && hasFetchedCloudRoutesInSession && cachedCloudRoutes.length > 0) {
            if (pendingCountPill) pendingCountPill.innerText = cachedPendingRoutes.length;
            syncRouteUpdateBadgesAndAllBar(false);
            renderCloudRoutesList();
            return;
        }

        cloudCountBadge.innerText = '⏳ 正在連線 Google 雲端路線庫...';
        importAllCloudBtn.classList.add('hidden');
        refreshCloudIcon?.classList.add('fa-spin');
        if (cachedCloudRoutes.length === 0) {
            cloudRoutesList.innerHTML = `
                <div class="text-center text-gray-400 py-14">
                    <i class="fa-solid fa-circle-notch fa-spin text-3xl mb-3 text-blue-500"></i>
                    <p class="text-sm font-extrabold text-gray-600">正在載入車隊雲端路線...</p>
                </div>`;
        }

        try {
            const rawShared = await fetchGasCloudRoutes('shared');

            rawShared.sort((a, b) => getRouteUpdatedAt(b) - getRouteUpdatedAt(a));
            cachedCloudRoutes = deduplicateCloudRoutesList(rawShared);
            hasFetchedCloudRoutesInSession = true;
            lastCloudRoutesFetchAt = Date.now();
            lastRouteCheckAt = lastCloudRoutesFetchAt;
            const computedShallowSig = rawShared.map(r => r.firebaseKey || r.routeId).filter(Boolean).sort().join(',');
            const syncedTs = String(lastCloudRoutesFetchAt);
            markCloudRoutesSyncSignature(syncedTs, computedShallowSig);

            if (currentCloudTab === 'pending') {
                await fetchPendingRoutesLazy(true);
            }
            if (pendingCountPill) pendingCountPill.innerText = cachedPendingRoutes.length;

            await CloudRoutesIDB.save({
                savedAt: lastCloudRoutesFetchAt,
                remoteTs: syncedTs,
                shallowSig: computedShallowSig,
                sharedRoutes: cachedCloudRoutes,
                pendingRoutes: cachedPendingRoutes
            });

            syncRouteUpdateBadgesAndAllBar(false);
            renderHistoryList();
            renderCloudRoutesList();
        } catch (err) {
            console.error('讀取雲端路線失敗:', err);
            cloudCountBadge.innerText = '❌ 連線失敗';
            importAllCloudBtn.classList.add('hidden');
            if (cachedCloudRoutes.length === 0) {
                cloudRoutesList.innerHTML = `
                    <div class="text-center text-gray-400 py-14">
                        <i class="fa-solid fa-triangle-exclamation text-3xl mb-3 text-amber-500"></i>
                        <p class="text-sm font-extrabold text-gray-600">無法連線至雲端路線庫</p>
                        <p class="text-xs text-gray-400 mt-1">請確認網路連線正常，再點擊右上角重新整理（本機路線不受影響）</p>
                    </div>`;
            }
            alert('❌ 無法連線至雲端路線庫（連線逾時或網路不穩），本機路線不受影響，請稍後再試！');
        } finally {
            refreshCloudIcon?.classList.remove('fa-spin');
        }
    } finally {
        isFetchingCloudRoutesNow = false;
        isCheckingCloudRoutes = false;
        if (refreshBtnEl) refreshBtnEl.disabled = false;
    }
}

// 🩹 核准發布自癒驗證：刪待審後讀回正式庫確認路線還在，不見就自動補寫一次
async function verifyPublishedRouteOrRepair(published) {
    const existsInShared = async () => {
        const list = await fetchGasCloudRoutes('shared');
        return list.some(item =>
            (published.routeId && item.routeId === published.routeId) ||
            (published.id && String(item.id) === String(published.id)));
    };
    if (await existsInShared()) return 'ok';
    await postGasSaveRoute(published, 'shared', true);
    return (await existsInShared()) ? 'repaired' : 'failed';
}

async function verifyPendingRouteRemoved(pendingId) {
    if (!pendingId) return true;
    const list = await fetchGasCloudRoutes('pending');
    return !list.some(item => String(item.id) === String(pendingId));
}

async function approvePendingRoute(pendingIdx, btnEl) {
    const pr = cachedPendingRoutes[pendingIdx];
    if (!pr || !isAdminUnlocked) return;

    const cleanName = (pr.name || '').replace(/^\[待審預覽\]\s*/, '').trim();
    const matchingShared = cachedCloudRoutes.find(item =>
        (pr.routeId && item.routeId && item.routeId === pr.routeId) ||
        (pr.targetRouteId && item.routeId && item.routeId === pr.targetRouteId) ||
        ((item.name || '').trim().toLowerCase() === cleanName.toLowerCase())
    );
    const isOverwrite = Boolean(matchingShared || pr.uploadAction === 'overwrite');
    const resolvedTargetId = matchingShared?.routeId || (isOverwrite ? (pr.targetRouteId || pr.routeId) : generateRouteId()) || generateRouteId();
    const modeText = isOverwrite ? '【原地覆蓋升版】正式庫路線' : '【新增發布】至正式路線庫';
    if (!confirm(`確定要核准【${pr.author || '隊員'}】投稿的路線「${cleanName}」並${modeText}嗎？`)) return;

    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 發布中';
    }

    try {
        const payloadToPublish = {
            ...pr,
            // 正式版換新 id，與待審紀錄脫鉤，發布後刪待審才不會誤刪正式版
            id: generateRouteId(),
            name: cleanName,
            routeId: resolvedTargetId,
            targetRouteId: resolvedTargetId
        };
        const published = await publishRouteToSharedDB(payloadToPublish, true, { forceNewRecordId: true });
        await postGasCloudRouteAction({
            action: 'delete',
            bucket: 'pending',
            id: pr.id || '',
            firebaseKey: pr.firebaseKey || ''
        }).catch(() => {});

        const verify1 = await verifyPublishedRouteOrRepair(published);
        const pendingGone1 = await verifyPendingRouteRemoved(pr.id).catch(() => true);
        if (!pendingGone1) alert(`⚠️「${cleanName}」已發布正式庫，但待審紀錄仍在，請手動駁回該筆待審紀錄！`);
        if (verify1 === 'failed') {
            alert(`⚠️ 核准後讀回正式庫找不到「${cleanName}」，自動補寫也未成功，路線尚未上雲端，請重新上傳！`);
        } else {
            showNavAlert('✅', verify1 === 'repaired'
                ? `已核准發布「${cleanName}」(v${published.routeVersion})，偵測到正式庫遺失已自動補上！`
                : `已核准並發布「${cleanName}」(v${published.routeVersion})，並自動清除待審紀錄！`, 'bg-emerald-600');
        }
        await fetchCloudRoutes(true, true);
    } catch (err) {
        if (err && err.message === 'USER_CANCELLED_VERSION_CONFLICT') {
            showNavAlert('ℹ️', '已取消核准覆蓋，保留雲端較新版本', 'bg-slate-700');
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = '✅ 直接核准';
            }
            return;
        }
        console.error('核准失敗:', err);
        alert('❌ 核准上架失敗（網路不穩或逾時），請檢查網路連線後再試！');
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '✅ 直接核准';
        }
    }
}

// 🔍 1. 新增「審核預覽／直接微調」入口：
// 點擊後直接在地圖載入該筆待審路線並進入「審核模式」（記錄 reviewingPendingId 與 targetRouteId），
// 嚴禁將它重複新增到本機 savedRoutes 清單，並直接使用現有路線編輯器（拖曳微調／手繪延伸剪接／標記編輯）進行二次修改
function previewPendingRoute(pendingIdx) {
    const pr = cachedPendingRoutes[pendingIdx];
    if (!pr || !isAdminUnlocked) {
        alert('⚠️ 僅限管理員權限可進入待審路線審核微調模式！');
        return;
    }

    const cleanBaseName = (pr.name || '未命名路線').replace(/^\[待審預覽\]\s*/, '').trim();
    const matchingOfficial = cachedCloudRoutes.find(item =>
        (pr.routeId && item.routeId && item.routeId === pr.routeId) ||
        (pr.targetRouteId && item.routeId && item.routeId === pr.targetRouteId) ||
        ((item.name || '').trim().toLowerCase() === cleanBaseName.toLowerCase())
    );

    reviewingPendingId = pr.firebaseKey;
    targetRouteId = matchingOfficial?.routeId || pr.targetRouteId || pr.routeId || generateRouteId();
    isReviewingPendingMode = true;

    reviewingPendingRoute = {
        ...JSON.parse(JSON.stringify(pr)),
        name: cleanBaseName,
        routeId: targetRouteId,
        targetRouteId: targetRouteId,
        author: pr.author || '熱心隊員',
        distance: pr.distance || '0.00',
        timeStr: pr.timeStr || '0m 0s',
        points: JSON.parse(JSON.stringify(pr.points || [])),
        events: JSON.parse(JSON.stringify(pr.events || [])),
        callouts: JSON.parse(JSON.stringify(pr.callouts || [])),
        brushStrokes: JSON.parse(JSON.stringify(pr.brushStrokes || [])),
        customPins: JSON.parse(JSON.stringify(pr.customPins || [])),
        textLabels: JSON.parse(JSON.stringify(pr.textLabels || [])),
            stickers: JSON.parse(JSON.stringify(pr.stickers || [])),
        daySegments: JSON.parse(JSON.stringify(pr.daySegments || [])),
        autoChainConfig: pr.autoChainConfig ? JSON.parse(JSON.stringify(pr.autoChainConfig)) : null
    };

    // 確保距離、方位角與標記索引同步
    syncRouteMarkersAndIndicesAfterSpline(reviewingPendingRoute, null, false);

    // 關閉雲端彈窗與主畫面面板，直接進入地圖審核編輯器
    cloudRoutesModal.classList.add('hidden');
    historyModal.classList.add('hidden');
    document.getElementById('mainUI').classList.add('hidden');
    document.getElementById('routeDetailUI').classList.add('hidden');
    document.getElementById('playbackUI').classList.add('hidden');
    document.getElementById('topBackBtn').classList.remove('hidden');

    isEditingMode = true;
    editStep = 0;
    selectedEditNodeIdx = -1;
    freehandUndoStack = [];
    freehandSpliceStartIdx = -1;
    freehandDraftCoords = [];
    originalEventsBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.events || []));
    originalPointsBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.points || []));
    originalCalloutsBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.callouts || []));
    originalBrushStrokesBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.brushStrokes || []));
    originalCustomPinsBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.customPins || []));
    originalTextLabelsBackup = JSON.parse(JSON.stringify(reviewingPendingRoute.textLabels || []));

    // 切換編輯面板為「待審微調審核模式」專屬 UI
    if (pendingReviewBanner) pendingReviewBanner.classList.remove('hidden');
    if (pendingReviewRouteTitle) {
        const nextVerHint = matchingOfficial ? `覆蓋升版 ➔ v${getRouteVersion(matchingOfficial) + 1}` : '全新路線 v1';
        pendingReviewRouteTitle.textContent = `${cleanBaseName}（${nextVerHint}）`;
    }
    if (pendingReviewMetaText) {
        pendingReviewMetaText.textContent = `投稿隊員：${reviewingPendingRoute.author} · 可直接微調路線/標記後一鍵核准發布`;
    }
    if (normalEditActionRow) normalEditActionRow.classList.add('hidden');
    if (pendingReviewActionRow) pendingReviewActionRow.classList.remove('hidden');

    document.getElementById('editRouteBar').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = `🔍 審核微調：${cleanBaseName}`;

    map.getSource('bg-route')?.setData(emptyGeoJSON());
    updateRouteLayers(reviewingPendingRoute.points);
    ensureEditorMapZoomEnabled();
    setEditSubMode('path');
    renderEditableRouteMarkers(reviewingPendingRoute);

    if (Array.isArray(reviewingPendingRoute.points) && reviewingPendingRoute.points.length >= 2) {
        const bounds = new maplibregl.LngLatBounds();
        reviewingPendingRoute.points.forEach(p => bounds.extend([p.lng, p.lat]));
        map.fitBounds(bounds, { padding: { top: 90, bottom: 300, left: 50, right: 50 }, bearing: 0, duration: 500 });
    }

    showNavAlert('🔍', `已載入待審路線「${cleanBaseName}」，可直接微調後按底部「✅ 核准並發布正式版」`, 'bg-amber-600');
}

function exitPendingReviewMode(reopenCloudPendingModal = true) {
    isEditingMode = false;
    isReviewingPendingMode = false;
    reviewingPendingId = null;
    targetRouteId = null;
    reviewingPendingRoute = null;
    selectedEditNodeIdx = -1;

    clearPathEditMarkers();
    clearPendingCalloutAnchor();
    cancelActiveFreehandStroke(true);
    freehandUndoStack = [];
    updateUndoFreehandBtnUI();
    updateNodeTrimPanelUI(null);
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    try { map.dragPan.enable(); } catch (e) {}
    ensureEditorMapZoomEnabled();

    if (pendingReviewBanner) pendingReviewBanner.classList.add('hidden');
    if (pendingReviewActionRow) pendingReviewActionRow.classList.add('hidden');
    if (normalEditActionRow) normalEditActionRow.classList.remove('hidden');
    document.getElementById('editRouteBar').classList.add('hidden');
    document.getElementById('topBackBtn').classList.add('hidden');
    document.getElementById('mainUI').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = '鶯歌清運路線助手';

    clearDomMarkers();
    updateRouteLayers([]);
    map.getSource('bg-route')?.setData(emptyGeoJSON());

    if (reopenCloudPendingModal) {
        currentCloudTab = 'pending';
        updateCloudTabButtons();
        cloudRoutesModal.classList.remove('hidden');
        fetchCloudRoutes();
    }
}

if (btnExitPendingReview) {
    btnExitPendingReview.onclick = () => {
        exitPendingReviewMode(true);
    };
}

// ✅ 2. 「✅ 核准並發布正式版」一鍵自動化（免改名 ＋ 自動升版寫入 shared_routes ＋ 自動刪除 pending_routes ＋ 同步原地更新本機 localStorage）
async function approveAndPublishReviewedPendingRoute() {
    if (!isAdminUnlocked || !isReviewingPendingMode || !reviewingPendingRoute || !reviewingPendingId) {
        alert('⚠️ 僅限管理員在審核模式下執行核准發布！');
        return;
    }

    if (!navigator.onLine) {
        alert('⚠️ 目前無網路連線，請確認網路狀態後再核准發布！');
        return;
    }

    if (!Array.isArray(reviewingPendingRoute.points) || reviewingPendingRoute.points.length < 2) {
        alert('⚠️ 路線軌跡點不足 2 點，無法發布！');
        return;
    }

    // 1. 取得當前畫面上的最終路線資料（包含管理員剛剛順手做的所有微調、修剪、手繪與標記修改）
    syncRouteMarkersAndIndicesAfterSpline(reviewingPendingRoute, null, true);

    const cleanName = (reviewingPendingRoute.name || '未命名路線').replace(/^\[待審預覽\]\s*/, '').trim();
    const pendingKeyToDelete = reviewingPendingId;
    const rawTargetRouteId = targetRouteId || reviewingPendingRoute.routeId || generateRouteId();
    // 新路線換新 routeId 與待審脫鉤；覆蓋既有正式路線才沿用原 routeId
    const finalTargetRouteId = cachedCloudRoutes.some(item => item.routeId === rawTargetRouteId)
        ? rawTargetRouteId
        : generateRouteId();

    const originalBtnHtml = btnApproveAndPublishReview ? btnApproveAndPublishReview.innerHTML : '✅ 核准並發布正式版';
    if (btnApproveAndPublishReview) {
        btnApproveAndPublishReview.disabled = true;
        btnApproveAndPublishReview.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 正在核准並發布...';
    }
    if (btnRejectAndDeleteReview) btnRejectAndDeleteReview.disabled = true;

    try {
        // 2. 免修改路線名稱，直接以原路線的 routeId (targetRouteId) 寫入 Firebase shared_routes
        // 若已存在同 routeId 或同名路線則原地覆蓋並自動將 routeVersion + 1 與更新 updatedAt；若為全新路線則建立新 ID
        const payloadToPublish = {
            ...reviewingPendingRoute,
            // 正式版換新 id，與待審紀錄脫鉤，發布後刪待審才不會誤刪正式版
            id: generateRouteId(),
            name: cleanName,
            routeId: finalTargetRouteId,
            targetRouteId: finalTargetRouteId
        };

        const published = await publishRouteToSharedDB(payloadToPublish, true, { forceNewRecordId: true });

        // 3. 發布成功後自動刪待審紀錄（id 已脫鉤，不會誤刪正式版）
        await postGasCloudRouteAction({
            action: 'delete',
            bucket: 'pending',
            id: reviewingPendingRoute?.id || '',
            firebaseKey: pendingKeyToDelete || ''
        }).catch(() => {});

        // 4. publishRouteToSharedDB 已同步透過 upsertLocalRouteFromCloud + persistSavedRoutesToStorage 將管理員本機 localStorage 對應路線原地更新為剛發布的最新版本
        renderHistoryList();

        const verify2 = await verifyPublishedRouteOrRepair(published);
        const pendingGone2 = await verifyPendingRouteRemoved(reviewingPendingRoute?.id).catch(() => true);
        if (!pendingGone2) alert(`⚠️「${published.name}」已發布正式庫，但待審紀錄仍在，請手動駁回該筆待審紀錄！`);
        exitPendingReviewMode(true);
        if (verify2 === 'failed') {
            alert(`⚠️ 核准後讀回正式庫找不到「${published.name}」，自動補寫也未成功，路線尚未上雲端，請重新上傳！`);
        } else {
            showNavAlert('✅', verify2 === 'repaired'
                ? `已核准發布「${published.name}」正式版 (v${published.routeVersion})，偵測到正式庫遺失已自動補上！`
                : `已核准發布「${published.name}」正式版 (v${published.routeVersion})，並自動清除待審紀錄與同步更新本機！`, 'bg-emerald-600');
        }
    } catch (err) {
        if (err && err.message === 'USER_CANCELLED_VERSION_CONFLICT') {
            showNavAlert('ℹ️', '已取消核准覆蓋，保留雲端較新版本', 'bg-slate-700');
            return;
        }
        console.error('審核核准並發布失敗:', err);
        alert('❌ 核准並發布正式版失敗（網路不穩或連線逾時），請檢查網路後再試！');
    } finally {
        if (btnApproveAndPublishReview) {
            btnApproveAndPublishReview.disabled = false;
            btnApproveAndPublishReview.innerHTML = originalBtnHtml;
        }
        if (btnRejectAndDeleteReview) btnRejectAndDeleteReview.disabled = false;
    }
}

// 🗑️ 審核模式底部「🗑️ 駁回刪除」按鈕
async function rejectReviewedPendingRoute() {
    if (!isAdminUnlocked || !isReviewingPendingMode || !reviewingPendingRoute || !reviewingPendingId) {
        return;
    }

    const cleanName = (reviewingPendingRoute.name || '未命名路線').replace(/^\[待審預覽\]\s*/, '').trim();
    if (!confirm(`確定要駁回並從待審區永久刪除【${reviewingPendingRoute.author || '隊員'}】投稿的路線「${cleanName}」嗎？`)) {
        return;
    }

    const pendingKeyToDelete = reviewingPendingId;
    const originalBtnHtml = btnRejectAndDeleteReview ? btnRejectAndDeleteReview.innerHTML : '🗑️ 駁回刪除';
    if (btnRejectAndDeleteReview) {
        btnRejectAndDeleteReview.disabled = true;
        btnRejectAndDeleteReview.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 刪除中';
    }
    if (btnApproveAndPublishReview) btnApproveAndPublishReview.disabled = true;

    try {
        await postGasCloudRouteAction({
            action: 'delete',
            bucket: 'pending',
            routeId: reviewingPendingRoute?.routeId || '',
            id: reviewingPendingRoute?.id || '',
            firebaseKey: pendingKeyToDelete || ''
        });

        // 清除本機若曾殘留的舊版待審預覽項目
        let removedLegacyPreview = false;
        for (let i = savedRoutes.length - 1; i >= 0; i--) {
            if (savedRoutes[i]?.isPendingPreview) {
                savedRoutes.splice(i, 1);
                removedLegacyPreview = true;
            }
        }
        if (removedLegacyPreview) {
            await persistSavedRoutesToStorage();
            renderHistoryList();
        }

        exitPendingReviewMode(true);
        showNavAlert('🗑️', `已駁回並刪除待審路線「${cleanName}」`, 'bg-rose-600');
    } catch (err) {
        console.error('駁回刪除待審路線失敗:', err);
        alert('❌ 駁回刪除失敗（網路不穩或逾時），請檢查網路連線後再試！');
    } finally {
        if (btnRejectAndDeleteReview) {
            btnRejectAndDeleteReview.disabled = false;
            btnRejectAndDeleteReview.innerHTML = originalBtnHtml;
        }
        if (btnApproveAndPublishReview) btnApproveAndPublishReview.disabled = false;
    }
}

if (btnApproveAndPublishReview) {
    btnApproveAndPublishReview.onclick = () => approveAndPublishReviewedPendingRoute();
}
if (btnRejectAndDeleteReview) {
    btnRejectAndDeleteReview.onclick = () => rejectReviewedPendingRoute();
}

async function rejectPendingRoute(pendingIdx, btnEl) {
    const pr = cachedPendingRoutes[pendingIdx];
    if (!pr || !isAdminUnlocked) return;

    if (!confirm(`確定要駁回刪除待審核路線【${pr.name}】（投稿者：${pr.author || '隊員'}）嗎？`)) return;

    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    }

    try {
        await postGasCloudRouteAction({
            action: 'delete',
            bucket: 'pending',
            routeId: pr.routeId || '',
            id: pr.id || '',
            firebaseKey: pr.firebaseKey || ''
        });
        showNavAlert('🗑️', `已駁回刪除待審核路線【${pr.name}】`, 'bg-rose-600');
        await fetchCloudRoutes();
    } catch (err) {
        console.error('刪除待審核路線失敗:', err);
        alert('❌ 刪除失敗（網路不穩或逾時），請檢查網路連線後再試！');
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '🗑️ 駁回刪除';
        }
    }
}

async function deleteSharedCloudRoute(sharedIdx, btnEl) {
    const cr = cachedCloudRoutes[sharedIdx];
    if (!cr || !isAdminUnlocked) return;

    if (!confirm(`⚠️ 管理員確認：\n確定要從「正式雲端路線庫」永久刪除【${cr.name}】嗎？`)) return;

    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    }

    try {
        await postGasCloudRouteAction({
            action: 'delete',
            bucket: 'shared',
            routeId: cr.routeId || '',
            id: cr.id || '',
            firebaseKey: cr.firebaseKey || ''
        });
        bumpCloudRoutesVersionTimestamp();
        alert(`🗑️ 已從正式雲端路線庫刪除【${cr.name}】。`);
        await fetchCloudRoutes(true, true);
    } catch (err) {
        console.error('刪除雲端路線失敗:', err);
        alert('❌ 刪除失敗（網路不穩或逾時），請檢查網路連線後再試！');
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.innerHTML = '🗑️ 刪除';
        }
    }
}

function formatCompactCloudRouteTime(routeObj) {
    const ts = typeof getRouteUpdatedAt === 'function' ? getRouteUpdatedAt(routeObj) : 0;
    if (ts && !isNaN(ts)) {
        const d = new Date(ts);
        if (!isNaN(d.getTime())) {
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            const hh = String(d.getHours()).padStart(2, '0');
            const min = String(d.getMinutes()).padStart(2, '0');
            return `${mm}/${dd} ${hh}:${min}`;
        }
    }
    const rawText = String(routeObj?.uploadedAtText || routeObj?.date || '').trim();
    return rawText ? rawText.replace(/\s+/g, ' ') : '未知';
}

function renderCloudRoutesList() {
    cloudRoutesList.innerHTML = '';
    if (pendingCountPill) pendingCountPill.innerText = cachedPendingRoutes.length;

    // --- 管理員「待審核投稿區」視圖 ---
    if (isAdminUnlocked && currentCloudTab === 'pending') {
        importAllCloudBtn.classList.add('hidden');
        if (cachedPendingRoutes.length === 0) {
            cloudCountBadge.innerText = '目前共 0 條待審核路線';
            cloudRoutesList.innerHTML = `
                <div class="text-center text-gray-400 py-14">
                    <i class="fa-solid fa-clipboard-check text-3xl mb-2 opacity-40"></i>
                    <p class="text-sm font-bold">目前沒有待審核的投稿路線</p>
                </div>`;
            return;
        }

        cloudCountBadge.innerText = `⏳ 待審核投稿共 ${cachedPendingRoutes.length} 條`;
        cachedPendingRoutes.forEach((pr, idx) => {
            const stopsCount = (pr.points || []).filter(p => p.is_stop).length;
            const eventsCount = (pr.events || []).length;
            const timeDisplay = formatCompactCloudRouteTime(pr);
            const cleanName = (pr.name || '').replace(/^\[待審預覽\]\s*/, '').trim();
            const matchingOfficial = cachedCloudRoutes.find(item =>
                (pr.routeId && item.routeId && item.routeId === pr.routeId) ||
                (pr.targetRouteId && item.routeId && item.routeId === pr.targetRouteId) ||
                ((item.name || '').trim().toLowerCase() === cleanName.toLowerCase())
            );
            const isOverwrite = Boolean(matchingOfficial || pr.uploadAction === 'overwrite');
            const actionBadge = isOverwrite
                ? `<span class="bg-amber-100 text-amber-800 text-[10px] px-1.5 py-0.5 rounded-md font-extrabold whitespace-nowrap">🔄 升版${matchingOfficial ? ` v${getRouteVersion(matchingOfficial)}➔v${getRouteVersion(matchingOfficial) + 1}` : ''}</span>`
                : `<span class="bg-emerald-100 text-emerald-800 text-[10px] px-1.5 py-0.5 rounded-md font-extrabold whitespace-nowrap">🆕 新增 v1</span>`;

            const card = document.createElement('div');
            card.className = "bg-white px-3 py-2.5 rounded-2xl shadow-sm border-2 border-amber-200 flex flex-col gap-2";
            card.innerHTML = `
                <div class="min-w-0 flex flex-col gap-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="font-black text-gray-900 text-[14px] leading-snug break-words">${cleanName}</span>
                        ${actionBadge}
                        <span class="bg-blue-100 text-blue-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold whitespace-nowrap">
                            <i class="fa-solid fa-user-ninja mr-0.5"></i>${pr.author || '熱心隊員'}
                        </span>
                    </div>
                    <div class="flex items-center gap-2.5 flex-wrap text-[11px] font-bold">
                        <span class="text-blue-600 whitespace-nowrap"><i class="fa-solid fa-route mr-0.5"></i>${pr.distance || '0.00'} km</span>
                        <span class="text-green-600 whitespace-nowrap"><i class="fa-solid fa-music mr-0.5"></i>${eventsCount} 處</span>
                        ${stopsCount > 0 ? `<span class="text-indigo-600 whitespace-nowrap"><i class="fa-regular fa-clock mr-0.5"></i>${stopsCount} 站</span>` : ''}
                        <span class="text-gray-400 font-semibold whitespace-nowrap ml-auto">${timeDisplay}</span>
                    </div>
                </div>
                <div class="flex items-center gap-1.5 pt-1.5 border-t border-gray-100">
                    <button type="button" class="preview-pending-btn flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold py-1.5 px-2 rounded-xl text-xs shadow-sm active:scale-95 transition-all whitespace-nowrap">
                        🔍 審核預覽／微調
                    </button>
                    <button type="button" class="approve-pending-btn bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-2.5 py-1.5 rounded-xl text-xs shadow-sm active:scale-95 transition-all whitespace-nowrap">
                        ✅ 直接核准
                    </button>
                    <button type="button" class="reject-pending-btn bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 font-extrabold px-2 py-1.5 rounded-xl text-xs active:scale-95 transition-all whitespace-nowrap">
                        🗑️ 駁回
                    </button>
                </div>
            `;

            const previewBtn = card.querySelector('.preview-pending-btn');
            const approveBtn = card.querySelector('.approve-pending-btn');
            const rejectBtn = card.querySelector('.reject-pending-btn');
            previewBtn.onclick = () => previewPendingRoute(idx);
            approveBtn.onclick = () => approvePendingRoute(idx, approveBtn);
            rejectBtn.onclick = () => rejectPendingRoute(idx, rejectBtn);
            cloudRoutesList.appendChild(card);
        });
        return;
    }

    // --- 「正式路線庫」視圖 ---
    if (cachedCloudRoutes.length === 0) {
        cloudCountBadge.innerText = '目前共 0 條雲端路線';
        importAllCloudBtn.classList.add('hidden');
        cloudRoutesList.innerHTML = `
            <div class="text-center text-gray-400 py-14">
                <i class="fa-solid fa-cloud text-3xl mb-2 opacity-40"></i>
                <p class="text-sm font-bold">雲端尚無共享的清運路線</p>
                <p class="text-xs text-gray-400 mt-1">可從本機路線卡片點擊「⬆️ 上傳至雲端」分享第一條路線！</p>
            </div>`;
        return;
    }

    cloudCountBadge.innerText = `共 ${cachedCloudRoutes.length} 條雲端共享路線`;
    importAllCloudBtn.classList.remove('hidden');

    cachedCloudRoutes.forEach((cr, idx) => {
        const alreadyLocal = isRouteAlreadyInLocal(cr);
        const cloudVer = getRouteVersion(cr);
        const stopsCount = (cr.points || []).filter(p => p.is_stop).length;
        const eventsCount = (cr.events || []).length;
        const timeDisplay = formatCompactCloudRouteTime(cr);

        const card = document.createElement('div');
        card.className = "route-lib-card bg-white px-3 py-2 rounded-2xl shadow-sm border border-gray-100 flex flex-col gap-1.5";
        card.innerHTML = `
            <div class="flex items-start justify-between gap-2 min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
                    <span class="route-lib-title font-black text-gray-900 text-[14px] leading-snug break-words">${cr.name}</span>
                    <span class="route-lib-ver-badge bg-indigo-100 text-indigo-700 text-[10px] px-1.5 py-0.5 rounded-md font-extrabold whitespace-nowrap flex-shrink-0">v${cloudVer}</span>
                    <span class="route-lib-author-badge bg-blue-100 text-blue-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold whitespace-nowrap flex-shrink-0">
                        <i class="fa-solid fa-user-ninja mr-0.5"></i>${cr.author || '熱心隊員'}
                    </span>
                </div>
                <span class="route-lib-date text-[10px] font-bold text-gray-400 whitespace-nowrap flex-shrink-0 pt-0.5">${timeDisplay}</span>
            </div>
            <div class="flex items-center justify-between gap-2">
                <div class="route-lib-stats flex items-center gap-2.5 flex-wrap text-[11px] font-bold min-w-0">
                    <span class="route-lib-stat-dist text-blue-600 whitespace-nowrap"><i class="fa-solid fa-route mr-0.5"></i>${cr.distance || '0.00'} km</span>
                    <span class="route-lib-stat-events text-green-600 whitespace-nowrap"><i class="fa-solid fa-music mr-0.5"></i>${eventsCount} 處</span>
                    ${stopsCount > 0 ? `<span class="route-lib-stat-stops text-indigo-600 whitespace-nowrap"><i class="fa-regular fa-clock mr-0.5"></i>${stopsCount} 站</span>` : ''}
                </div>
                <div class="flex items-center gap-1.5 flex-shrink-0">
                    <button type="button" class="single-cloud-import-btn px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold transition-all active:scale-95 whitespace-nowrap ${
                        alreadyLocal
                            ? 'bg-gray-100 text-gray-500 border border-gray-200'
                            : 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
                    }">
                        ${alreadyLocal ? '✅ 已是最新' : '⬇️ 匯入/更新'}
                    </button>
                    ${isAdminUnlocked ? `
                    <button type="button" class="admin-delete-shared-btn bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 px-2 py-1.5 rounded-xl text-[11px] font-extrabold active:scale-95 transition-all whitespace-nowrap" title="管理員刪除此雲端路線">
                        🗑️
                    </button>` : ''}
                </div>
            </div>
        `;

        card.querySelector('.single-cloud-import-btn').onclick = () => importSingleCloudRoute(idx);
        const delBtn = card.querySelector('.admin-delete-shared-btn');
        if (delBtn) {
            delBtn.onclick = () => deleteSharedCloudRoute(idx, delBtn);
        }
        cloudRoutesList.appendChild(card);
    });
}

function cloneCloudRouteForLocal(cr, existingLocal = null) {
    const rawName = String(cr.name || existingLocal?.name || '未命名路線').trim();
    const cleanName = rawName.replace(/\s+[vV]\d+(\.\d+)?$/i, '').trim() || rawName;
    const isLocalDraft = Boolean(cr?.hasLocalEdit);
    const resolvedVersion = getRouteVersion(cr);
    const resolvedBaseVersion = isLocalDraft ? getRouteBaseVersion(cr) : resolvedVersion;
    return {
        routeId: cr.routeId || existingLocal?.routeId || generateRouteId(),
        id: existingLocal?.id || cr.id || (Date.now() + Math.floor(Math.random() * 1000)),
        originId: existingLocal?.originId || existingLocal?.id || cr.originId || cr.id || Date.now(),
        name: cleanName,
        author: cr.author || existingLocal?.author || '熱心隊員',
        version: resolvedVersion,
        routeVersion: resolvedVersion,
        cloudVersion: resolvedVersion,
        baseVersion: resolvedBaseVersion,
        hasLocalEdit: isLocalDraft,
        updatedAt: getRouteUpdatedAt(cr),
        date: cr.date || cr.uploadedAtText || existingLocal?.date || new Date().toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
        uploadedAt: cr.uploadedAt || existingLocal?.uploadedAt || '',
        uploadedAtText: cr.uploadedAtText || existingLocal?.uploadedAtText || '',
        distance: cr.distance || existingLocal?.distance || '0.00',
        timeStr: cr.timeStr || existingLocal?.timeStr || '0m 0s',
        points: JSON.parse(JSON.stringify(cr.points || [])),
        events: JSON.parse(JSON.stringify(cr.events || [])),
        callouts: JSON.parse(JSON.stringify(cr.callouts || [])),
        brushStrokes: JSON.parse(JSON.stringify(cr.brushStrokes || [])),
        customPins: JSON.parse(JSON.stringify(cr.customPins || [])),
        textLabels: JSON.parse(JSON.stringify(cr.textLabels || [])),
            stickers: JSON.parse(JSON.stringify(cr.stickers || [])),
        daySegments: JSON.parse(JSON.stringify(cr.daySegments || [])),
        autoChainConfig: cr.autoChainConfig ? JSON.parse(JSON.stringify(cr.autoChainConfig)) : null
    };
}

// 原地覆蓋（In-Place Overwrite）：先以「原路線 id / routeId」或「相同的路線名稱（name.trim()）」比對本機清單
// 若已存在則直接 savedRoutes[index] = updatedRoute 原地替換（保留原本排序位置與本機 id），嚴禁重複新增；僅在完全找不到同名／同 ID 路線時才新增
function upsertLocalRouteFromCloud(cr, preferredLocalIdx = -1) {
    const matchingIndices = [];
    for (let i = 0; i < savedRoutes.length; i++) {
        const local = savedRoutes[i];
        if (!local || local.isPendingPreview) continue;
        if (isSameRouteIdentity(local, cr)) {
            matchingIndices.push(i);
        }
    }

    let targetIdx = -1;
    if (matchingIndices.length > 0) {
        // 優先保留最早出現的原始排序位置（若有多筆歷史殘留重複，以第一筆位置為準並清除後續重複項）
        targetIdx = matchingIndices[0];
    } else if (preferredLocalIdx >= 0 && preferredLocalIdx < savedRoutes.length && !savedRoutes[preferredLocalIdx]?.isPendingPreview) {
        targetIdx = preferredLocalIdx;
    }

    let savedItem;
    if (targetIdx !== -1) {
        const existingLocal = savedRoutes[targetIdx];
        savedItem = cloneCloudRouteForLocal(cr, existingLocal);
        savedRoutes[targetIdx] = savedItem;

        // 若本機清單曾有其餘同名/同 ID 的重複殘留項，一併從後往前移除
        for (let k = matchingIndices.length - 1; k >= 0; k--) {
            const dupIdx = matchingIndices[k];
            if (dupIdx !== targetIdx) {
                savedRoutes.splice(dupIdx, 1);
            }
        }
    } else {
        savedItem = cloneCloudRouteForLocal(cr, null);
        savedRoutes.unshift(savedItem);
    }

    deduplicateSavedRoutes(false);
    return savedItem;
}

function importSingleCloudRoute(cloudIdx) {
    const cr = cachedCloudRoutes[cloudIdx];
    if (!cr) return;

    if (isRouteAlreadyInLocal(cr)) {
        alert(`ℹ️ 路線【${cr.name}】已是最新版本並存在於本機路線庫中，無須重複匯入！`);
        renderCloudRoutesList();
        return;
    }

    const hadExisting = savedRoutes.some(local => !local?.isPendingPreview && isSameRouteIdentity(local, cr));
    const newRoute = upsertLocalRouteFromCloud(cr);
    persistSavedRoutesToStorage().then(() => {
        syncRouteUpdateBadgesAndAllBar(false);
        renderHistoryList();
        renderCloudRoutesList();
        alert(`✅ 成功${hadExisting ? '原地覆蓋更新' : '下載匯入'}【${newRoute.author}】分享的路線：${newRoute.name} (v${newRoute.routeVersion})`);
    });
}

importAllCloudBtn.onclick = () => {
    if (!cachedCloudRoutes || cachedCloudRoutes.length === 0) return;

    let addedCount = 0;
    let skippedCount = 0;

    // 由舊到新依序處理，已存在者原地覆蓋、全新路線維持最新在最上方
    [...cachedCloudRoutes].reverse().forEach(cr => {
        if (isRouteAlreadyInLocal(cr)) {
            skippedCount++;
        } else {
            upsertLocalRouteFromCloud(cr);
            addedCount++;
        }
    });

    if (addedCount === 0) {
        alert(`ℹ️ 雲端共 ${skippedCount} 條路線皆已存在於本機且為最新版，無須重複匯入！`);
        renderCloudRoutesList();
        return;
    }

    persistSavedRoutesToStorage().then(() => {
        syncRouteUpdateBadgesAndAllBar(false);
        renderHistoryList();
        renderCloudRoutesList();
        alert(`✅ 一鍵匯入/更新完成！\n成功新增或原地覆蓋 ${addedCount} 條路線${skippedCount > 0 ? `（已自動略過 ${skippedCount} 條已是最新版的路線）` : ''}。`);
    });
};

document.getElementById('openCloudModalBtn').onclick = () => {
    cloudRoutesModal.classList.remove('hidden');
    // 開啟「車隊雲端路線庫」時向 GAS 發起即時請求，確保顯示試算表最新路線資料
    fetchCloudRoutes(true, true);
};
document.getElementById('refreshCloudBtn').onclick = () => {
    if (isFetchingCloudRoutesNow) return;
    const now = Date.now();
    if (lastManualCloudRefreshAt > 0 && (now - lastManualCloudRefreshAt) < 1500) {
        return;
    }
    lastManualCloudRefreshAt = now;
    fetchCloudRoutes(true, true);
};
document.getElementById('closeCloudModalBtn').onclick = () => cloudRoutesModal.classList.add('hidden');

document.getElementById('settingsBtn').onclick = () => document.getElementById('settingsModal').classList.remove('hidden');
document.getElementById('closeSettings').onclick = () => document.getElementById('settingsModal').classList.add('hidden');
window.setMode = function(sec, meters, text) {
    gpsFreqMs = sec * 1000; minMoveMeters = meters;
    document.getElementById('currentModeText').innerText = text;
    document.getElementById('settingsModal').classList.add('hidden');
};

// ==========================================
// 🚛 9. 全自動車隊支援定位雷達（全模式通用）＋ 👥 三層權限與人員門禁管理系統
// ==========================================
const LIVE_FLEET_BASE_URL = 'https://route-warehouse-default-rtdb.asia-southeast1.firebasedatabase.app/live_fleet';
const LIVE_FLEET_ALL_URL = `${LIVE_FLEET_BASE_URL}.json`;
const ONLINE_ROSTER_BASE_URL = `${FIREBASE_BASE_URL}/online_roster`;
const ONLINE_ROSTER_ALL_URL = `${ONLINE_ROSTER_BASE_URL}.json`;
let onlineRosterPollTimer = null;
let onlineRosterHeartbeatTimer = null;
let isFetchingOnlineRoster = false;
let lastOnlineRosterHeartbeatAt = 0;
let lastOnlineRosterFetchAt = 0;
let activeRadarPollIntervalMs = 0;
let activeRosterPollIntervalMs = 0;
let gasRadarLoopTimer = null;
let gasCarTypeSyncDebounceTimer = null;
const GAS_CAR_TYPE_SYNC_DEBOUNCE_MS = 3000;
let isGasRadarLoopActive = false;
let isFetchingGasRadar = false;
let isUploadingGasRadar = false;
let activeGasRadarMode = '';
let lastActiveRadarSource = '';
// 📡 共用記憶體快取：保存最近一次抓回來的 online_roster 時間戳記（供左上角名單與「管理使用者」共用，零額外 Firebase 讀取）
window.latestOnlineRosterCache = window.latestOnlineRosterCache || {};
// 使用 Firebase RTDB 已開放讀寫權限的 /system_config/users 作為正式使用者權限節點（並同步寫入 live_fleet/{uid} 確保多端點一致）
const FLEET_USERS_BASE_URL = 'https://route-warehouse-default-rtdb.asia-southeast1.firebasedatabase.app/system_config/users';
const FLEET_USERS_ALL_URL = `${FLEET_USERS_BASE_URL}.json`;
const SYSTEM_CONFIG_URL = `${FIREBASE_BASE_URL}/system_config.json`;

function getConfiguredRadarIntervalSec() {
    const raw = Number(typeof systemNavConfig !== 'undefined' ? systemNavConfig.radarIntervalSec : NaN);
    const fallback = (typeof DEFAULT_SYSTEM_CONFIG !== 'undefined' && DEFAULT_SYSTEM_CONFIG.radarIntervalSec) || 10;
    return (!isNaN(raw) && raw >= 2) ? Math.round(raw) : fallback;
}

function getConfiguredRosterIntervalSec() {
    const raw = Number(typeof systemNavConfig !== 'undefined' ? systemNavConfig.rosterIntervalSec : NaN);
    const fallback = (typeof DEFAULT_SYSTEM_CONFIG !== 'undefined' && DEFAULT_SYSTEM_CONFIG.rosterIntervalSec) || 40;
    const base = (!isNaN(raw) && raw >= 30) ? Math.round(raw) : Math.max(30, fallback);
    return Math.min(300, Math.max(30, base));
}

window.getEffectiveFleetIntervalStatus = function() {
    const radarOn = (typeof systemNavConfig === 'undefined') ? true : (systemNavConfig.enableFleetRadar !== false);
    const rosterOn = Boolean(typeof systemNavConfig !== 'undefined' && systemNavConfig.showOnlineFleetList);
    const configuredRadarSec = getConfiguredRadarIntervalSec();
    const configuredRosterSec = getConfiguredRosterIntervalSec();
    const activeRadarSec = (fleetPollTimer !== null && activeRadarPollIntervalMs > 0)
        ? Math.round(activeRadarPollIntervalMs / 1000)
        : 0;
    const activeRosterSec = ((onlineRosterPollTimer !== null || onlineRosterHeartbeatTimer !== null) && activeRosterPollIntervalMs > 0)
        ? Math.round(activeRosterPollIntervalMs / 1000)
        : 0;
    return {
        radarOn,
        rosterOn,
        configuredRadarSec,
        configuredRosterSec,
        activeRadarSec,
        activeRosterSec
    };
};

let currentRadarIntervalSec = getConfiguredRadarIntervalSec();
let currentRosterIntervalSec = getConfiguredRosterIntervalSec();
let lastKnownCloudInterval = currentRadarIntervalSec;

// 獨立的友車圖層群組（不受 clearDomMarkers 影響，進入導航或切換路線時依然保留）
const fleetLayerGroup = {};

let fleetDeviceId = localStorage.getItem('deviceId') || localStorage.getItem('fleet_device_id');
if (!fleetDeviceId) {
    fleetDeviceId = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8);
    localStorage.setItem('deviceId', fleetDeviceId);
    localStorage.setItem('fleet_device_id', fleetDeviceId);
} else {
    localStorage.setItem('deviceId', fleetDeviceId);
    localStorage.setItem('fleet_device_id', fleetDeviceId);
}

// 🔐 Device ID 自動辨識權限架構（移除管理員密碼，僅保留開發者模式密碼）：
// 1. 一般使用者（canManageRoute !== true 且 canEditCommunity !== true）：唯讀瀏覽地圖、搜尋、播放與導航
// 2. 社區標註員（canEditCommunity === true 且 canManageRoute !== true）：僅解鎖社區大樓新增、修改、刪除權限
// 3. 路線管理員（canManageRoute === true）：解鎖路線審核、修改、刪除權限，並同時具備社區大樓新增、修改、刪除權限
// 4. 開發者模式（輸入開發者密碼 localUserPermissionRole === 'developer'）：全站最高權限
let localUserPermissionRole = localStorage.getItem('yingge_user_permission_role') || 'normal';
if (localUserPermissionRole !== 'developer') {
    localUserPermissionRole = 'normal';
}
let myCloudUserProfile = null;
let allCloudFleetUsersMap = {};

function isCurrentDeviceBlocked() {
    if (localUserPermissionRole === 'developer') return false;
    if (!myCloudUserProfile) return false;
    // 當開發者將「准許使用／封鎖」開關切為關閉時，blocked 會設為 true（同時 approved 設為 false），立即鎖定畫面
    if (myCloudUserProfile.blocked === true || myCloudUserProfile.isBlocked === true) {
        return true;
    }
    return false;
}

function isCurrentDevicePendingApproval() {
    if (localUserPermissionRole === 'developer') return false;
    const gateRequired = Boolean(systemNavConfig.requireApproval || systemNavConfig.requireUserApproval);
    if (!gateRequired) return false;
    if (!myCloudUserProfile) return true;
    const approvedVal = (myCloudUserProfile.approved !== undefined) ? myCloudUserProfile.approved : myCloudUserProfile.isApproved;
    return approvedVal !== true;
}

function isDeviceRestrictedByGatekeeper() {
    return isCurrentDeviceBlocked() || isCurrentDevicePendingApproval();
}

// 🛡️ 三段式路線權限正規化（向下相容舊版布林值 canManageRoute）：
// - 0（灰 / none）：一般隊員（僅瀏覽與導航，禁止編輯與雲端上傳／審核／刪除）
// - 1（黃 / editor）：路線編輯員（可本機新增編輯，僅可上傳至待審核區）
// - 2（綠 / admin）：授權路線管理者（完整編輯、直發正式庫、待審區審核、刪除雲端路線）
function normalizeRoutePermission(rawVal) {
    if (rawVal === true) return 2;
    if (rawVal === false || rawVal === null || rawVal === undefined) return 0;
    if (typeof rawVal === 'number') {
        if (!Number.isFinite(rawVal)) return 0;
        if (rawVal >= 2) return 2;
        if (rawVal >= 1) return 1;
        return 0;
    }
    const str = String(rawVal).trim().toLowerCase();
    if (str === '2' || str === 'admin' || str === 'true' || str === 'manager') return 2;
    if (str === '1' || str === 'editor' || str === 'edit') return 1;
    return 0;
}
window.normalizeRoutePermission = normalizeRoutePermission;

function getUserRoutePermissionLevel(userObj) {
    if (!userObj || typeof userObj !== 'object') return 0;
    if (userObj.blocked === true || userObj.isBlocked === true) return 0;
    if (userObj.routePermission !== undefined && userObj.routePermission !== null) {
        return normalizeRoutePermission(userObj.routePermission);
    }
    return normalizeRoutePermission(userObj.canManageRoute);
}
window.getUserRoutePermissionLevel = getUserRoutePermissionLevel;

function getCurrentUserRoutePermission() {
    if (localUserPermissionRole === 'developer') {
        return 2;
    }
    if (isDeviceRestrictedByGatekeeper()) {
        return 0;
    }
    return getUserRoutePermissionLevel(myCloudUserProfile);
}
window.getCurrentUserRoutePermission = getCurrentUserRoutePermission;

// ✏️ 路線編輯權限判斷：等級 >= 1（路線編輯員／授權路線管理者／開發者）
function canCurrentUserEditRoutes() {
    return getCurrentUserRoutePermission() >= 1;
}
window.canCurrentUserEditRoutes = canCurrentUserEditRoutes;

// 🛡️ 路線管理者權限判斷：等級 >= 2（授權路線管理者／開發者：直發正式庫、審核待審區、刪除雲端路線）
function canCurrentUserManageRoutes() {
    return getCurrentUserRoutePermission() >= 2;
}
window.canCurrentUserManageRoutes = canCurrentUserManageRoutes;

// 🏢 社區大樓標註權限判斷：開發者模式 或 授權路線管理者(等級 2) 或 社區標註員(canEditCommunity === true)
function canCurrentUserManageBuildings() {
    if (localUserPermissionRole === 'developer') {
        return true;
    }
    if (isDeviceRestrictedByGatekeeper()) {
        return false;
    }
    if (getCurrentUserRoutePermission() >= 2) {
        return true;
    }
    if (
        myCloudUserProfile &&
        (myCloudUserProfile.canEditCommunity === true ||
         myCloudUserProfile.canManageBuildings === true)
    ) {
        return true;
    }
    return false;
}

// 即時同步三段式路線權限與社區標註相關 UI 按鈕顯示／隱藏狀態（當雲端權限異動時立即生效）
function syncRoutePermissionControlsUI() {
    const routePermLevel = getCurrentUserRoutePermission();
    const canEditRoute = routePermLevel >= 1;
    const isRouteAdmin = routePermLevel >= 2;
    isAdminUnlocked = isRouteAdmin;

    const editBtnEl = document.getElementById('editRouteBtn');
    const delBtnEl = document.getElementById('deleteRouteBtn');
    const detailUploadBtnEl = document.getElementById('detailUploadCloudBtn');
    if (editBtnEl) {
        editBtnEl.classList.toggle('hidden', !canEditRoute);
    }
    if (delBtnEl) {
        delBtnEl.classList.toggle('hidden', !canEditRoute);
    }
    if (detailUploadBtnEl) {
        detailUploadBtnEl.classList.toggle('hidden', !canEditRoute);
        if (routePermLevel === 1) {
            detailUploadBtnEl.title = '上傳至雲端待審核區';
            detailUploadBtnEl.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> 上傳待審區';
        } else if (routePermLevel >= 2) {
            detailUploadBtnEl.title = '上傳至車隊雲端正式路線庫';
            detailUploadBtnEl.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> 上傳雲端';
        }
    }

    // 若原本正在路線編輯模式但編輯權限被收回（降為 0），立即退出編輯
    if (!canEditRoute) {
        if (typeof isEditingMode !== 'undefined' && isEditingMode && typeof exitEditRouteMode === 'function') {
            exitEditRouteMode();
        }
        if (typeof isEditingRoute !== 'undefined' && isEditingRoute && typeof exitEditRouteMode === 'function') {
            exitEditRouteMode();
        }
    }
    // 若原本正在審核待審路線但管理者權限被收回（降為 < 2），立即退出審核
    if (!isRouteAdmin) {
        if (typeof isReviewingPendingMode !== 'undefined' && isReviewingPendingMode && typeof closePendingReviewMode === 'function') {
            closePendingReviewMode();
        }
        if (typeof currentReviewingPendingRoute !== 'undefined' && currentReviewingPendingRoute && typeof closePendingReviewMode === 'function') {
            closePendingReviewMode();
        }
    }

    if (typeof setAdminModeUI === 'function') {
        setAdminModeUI(isRouteAdmin);
    }

    const historyModalEl = document.getElementById('historyModal');
    if (historyModalEl && !historyModalEl.classList.contains('hidden') && typeof renderHistoryList === 'function') {
        renderHistoryList(document.getElementById('searchInput')?.value || '');
    }

    const cloudModalEl = document.getElementById('cloudRoutesModal');
    if (cloudModalEl && !cloudModalEl.classList.contains('hidden')) {
        if (!isRouteAdmin && typeof currentCloudTab !== 'undefined' && currentCloudTab === 'pending') {
            currentCloudTab = 'shared';
        }
        if (!isRouteAdmin && typeof currentCloudModalTab !== 'undefined' && currentCloudModalTab === 'pending') {
            currentCloudModalTab = 'shared';
        }
        if (typeof renderCloudRoutesList === 'function') {
            renderCloudRoutesList();
        }
    }

    if (typeof activeViewingMapPin !== 'undefined' && activeViewingMapPin && typeof openViewMapPinModal === 'function') {
        const viewModalEl = document.getElementById('viewMapPinModal');
        if (viewModalEl && !viewModalEl.classList.contains('hidden')) {
            openViewMapPinModal(activeViewingMapPin);
        }
    }
}

let fleetUserName = (localStorage.getItem('fleet_user_name') || '').trim();
let currentFleetLat = null;
let currentFleetLng = null;
let lastUploadedFleetLat = null;
let lastUploadedFleetLng = null;
let lastUploadedFleetHeading = null;
let lastFleetUploadTime = 0;
let fleetRadarStarted = false;
let fleetPollTimer = null;
let fleetHeartbeatTimer = null;
let fleetRadarWatchId = null;
let isUploadingFleetLocation = false;
let isFetchingFleetRadar = false;

const fleetUserNameModal = document.getElementById('fleetUserNameModal');
const fleetUserNameInput = document.getElementById('fleetUserNameInput');
const btnSaveFleetUserName = document.getElementById('btnSaveFleetUserName');
const btnCancelFleetUserName = document.getElementById('btnCancelFleetUserName');
const fleetUserBadgeBtn = document.getElementById('fleetUserBadgeBtn');
const fleetUserBadgeText = document.getElementById('fleetUserBadgeText');
const settingsFleetNameText = document.getElementById('settingsFleetNameText');
const settingsEditFleetNameBtn = document.getElementById('settingsEditFleetNameBtn');
const welcomeProfileModal = document.getElementById('welcomeProfileModal');
const welcomeProfileTitle = document.getElementById('welcomeProfileTitle');
const btnCloseWelcomeModal = document.getElementById('btnCloseWelcomeModal');

function showWelcomeProfileModal(name) {
    if (!welcomeProfileModal || !welcomeProfileTitle) return;
    welcomeProfileTitle.textContent = `🎉 歡迎 ${name} 使用智能循跡導航系統！`;
    welcomeProfileModal.classList.remove('hidden');
}

if (btnCloseWelcomeModal) {
    btnCloseWelcomeModal.onclick = () => {
        if (welcomeProfileModal) welcomeProfileModal.classList.add('hidden');
    };
}
if (welcomeProfileModal) {
    welcomeProfileModal.onclick = (e) => {
        if (e.target === welcomeProfileModal) welcomeProfileModal.classList.add('hidden');
    };
}

function syncFleetUserNameUI() {
    const display = fleetUserName || '設定名稱';
    if (fleetUserBadgeText) fleetUserBadgeText.innerText = display;
    if (settingsFleetNameText) settingsFleetNameText.innerText = fleetUserName || '未設定';
    if (fleetUserName) {
        localStorage.setItem('yinggeRouteLastAuthor', fleetUserName);
    }
}

function openFleetUserNameModal(isInitial) {
    fleetUserNameInput.value = fleetUserName || localStorage.getItem('yinggeRouteLastAuthor') || '';
    if (isInitial) {
        btnCancelFleetUserName.classList.add('hidden');
    } else {
        btnCancelFleetUserName.classList.remove('hidden');
    }
    fleetUserNameModal.classList.remove('hidden');
    setTimeout(() => fleetUserNameInput.focus(), 100);
}

// 同步本機使用者資料至 Firebase system_config/users/{deviceId}（嚴格使用 PATCH 只更新 displayName 與 lastSeen/lastActiveAt，絕不覆蓋開發者設定的 canManageRoute、canEditCommunity、realName/originalName 或權限欄位）
async function syncMyFleetUserRecordToCloud(options = {}) {
    if (!fleetDeviceId || !navigator.onLine) return null;
    const cleanDisplayName = (options.displayName !== undefined ? String(options.displayName) : fleetUserName).trim();
    if (!cleanDisplayName) return null;

    const now = Date.now();
    try {
        // 先讀取雲端是否已有此裝置紀錄
        const getRes = await fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`, { cache: 'no-store' }, 4500);
        const existing = getRes.ok ? await getRes.json() : null;

        let patchPayload;
        if (existing && typeof existing === 'object') {
            patchPayload = {
                displayName: cleanDisplayName,
                lastSeen: now,
                lastActiveAt: now
            };
            const existingApproved = (existing.approved !== undefined) ? existing.approved : existing.isApproved;
            if (options.requestApproval === true && existingApproved !== true) {
                patchPayload.requestedAt = now;
            }
        } else {
            // 新裝置首次建立紀錄：若全站門禁開啟且非開發者，預設 approved: false（待核准）；否則預設 approved: true
            const gateRequired = Boolean(systemNavConfig.requireApproval || systemNavConfig.requireUserApproval);
            const defaultApproved = (localUserPermissionRole === 'developer') || !gateRequired;
            patchPayload = {
                displayName: cleanDisplayName,
                realName: '',
                originalName: '',
                approved: defaultApproved,
                isApproved: defaultApproved,
                blocked: false,
                isBlocked: false,
                routePermission: 0,
                canManageRoute: false,
                canEditCommunity: false,
                canManageBuildings: false,
                createdAt: now,
                lastSeen: now,
                lastActiveAt: now,
                updatedAt: now
            };
        }

        const writeRes = await fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchPayload)
        }, 4500);
        if (!writeRes.ok) {
            throw new Error(`HTTP ${writeRes.status}`);
        }

        myCloudUserProfile = {
            ...(existing && typeof existing === 'object' ? existing : {}),
            ...patchPayload
        };
        syncAdminCurrentRoleBadgeUI();
        syncRoutePermissionControlsUI();
        if (typeof evaluateAndRenderAccessGateOverlay === 'function') {
            evaluateAndRenderAccessGateOverlay();
        }
        return myCloudUserProfile;
    } catch (e) {
        return myCloudUserProfile;
    }
}

function saveFleetUserNameFromModal() {
    const val = (fleetUserNameInput.value || '').trim();
    if (!val) {
        alert('請輸入您的名稱（例如：凱哥、阿翔）！');
        fleetUserNameInput.focus();
        return;
    }
    fleetUserName = val;
    localStorage.setItem('fleet_user_name', fleetUserName);
    localStorage.setItem('yinggeRouteLastAuthor', fleetUserName);
    syncFleetUserNameUI();
    fleetUserNameModal.classList.add('hidden');

    // 同步更新雲端使用者的 displayName（絕不影響開發者標註的 realName/originalName、canManageRoute 或 canEditCommunity）
    syncMyFleetUserRecordToCloud({ displayName: fleetUserName, requestApproval: true }).then(() => {
        if (isDeviceRestrictedByGatekeeper()) {
            if (typeof evaluateAndRenderAccessGateOverlay === 'function') {
                evaluateAndRenderAccessGateOverlay();
            }
            return;
        }
        showWelcomeProfileModal(fleetUserName);
        startFleetRadarSystem();
        if (currentFleetLat !== null && currentFleetLng !== null) {
            uploadMyFleetLocation(currentFleetLat, currentFleetLng, true);
        }
    });
}

btnSaveFleetUserName.onclick = saveFleetUserNameFromModal;
fleetUserNameInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        saveFleetUserNameFromModal();
    }
};
btnCancelFleetUserName.onclick = () => fleetUserNameModal.classList.add('hidden');

fleetUserBadgeBtn.onclick = () => openFleetUserNameModal(false);
if (settingsEditFleetNameBtn) {
    settingsEditFleetNameBtn.onclick = () => {
        document.getElementById('settingsModal').classList.add('hidden');
        openFleetUserNameModal(false);
    };
}

let pendingForcedFleetUpload = null;

async function uploadMyFleetLocation(lat, lng, forceUpload = false) {
    if (!fleetUserName || typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return;
    if (!navigator.onLine) return;
    if (typeof systemNavConfig !== 'undefined' && systemNavConfig.enableFleetRadar === false) return;
    // 若此裝置已被封鎖或處於門禁待核准狀態，立即停止同步與車隊雷達廣播
    if (isDeviceRestrictedByGatekeeper()) return;
    // 若雷達資料來源為 GAS 通道，改以 POST updateRadar 送往 GAS（不套用固定秒數限制，切背景時暫停）
    if (isGasRadarSourceEnabled()) {
        if (document.hidden || document.visibilityState === 'hidden') return;
        lastUploadedFleetLat = lat;
        lastUploadedFleetLng = lng;
        lastFleetUploadTime = Date.now();
        uploadMyGasRadar(lat, lng);
        return;
    }
    if (isUploadingFleetLocation) {
        if (forceUpload) {
            pendingForcedFleetUpload = { lat, lng };
        }
        return;
    }

    const now = Date.now();
    const isActiveDuty = isFleetActiveNavOrMoving();
    const minUploadIntervalMs = Math.max(2, getConfiguredRadarIntervalSec()) * 1000;
    if (lastUploadedFleetLat !== null && lastUploadedFleetLng !== null) {
        const distMeters = getDistanceKm(lastUploadedFleetLng, lastUploadedFleetLat, lng, lat) * 1000;
        if (distMeters > 12) {
            lastSignificantFleetMoveAt = now;
        }
        if (!forceUpload) {
            if (now - lastFleetUploadTime < minUploadIntervalMs) return; // 依雲端設定秒數（下限 8 秒）節流上傳
            // 待機且靜止（位移 <= 12m）拉長至 50 秒才補傳一次心跳；導航／收運中靜止則 30 秒補傳一次
            const stationaryGapMs = isActiveDuty ? 30000 : IDLE_HEARTBEAT_INTERVAL_MS;
            if (distMeters <= 12 && (now - lastFleetUploadTime < stationaryGapMs)) return;
        }
    }

    const prevLat = lastUploadedFleetLat;
    const prevLng = lastUploadedFleetLng;
    lastUploadedFleetLat = lat;
    lastUploadedFleetLng = lng;
    lastFleetUploadTime = now;
    isUploadingFleetLocation = true;

    // 計算並補齊有效航向角（Heading）：位移超過 3 公尺時優先以上一筆有效座標計算實際方位角，否則沿用 GPS 航向或上次有效角度
    let resolvedHeading = lastUploadedFleetHeading;
    if (prevLat !== null && prevLng !== null && typeof getDistanceKm === 'function' && typeof getBearing === 'function') {
        const movedMeters = getDistanceKm(prevLng, prevLat, lng, lat) * 1000;
        if (movedMeters > 3) {
            const calcH = getBearing(prevLng, prevLat, lng, lat);
            if (typeof calcH === 'number' && isFinite(calcH)) {
                resolvedHeading = calcH;
            }
        }
    }
    if (typeof resolvedHeading !== 'number' || !isFinite(resolvedHeading)) {
        if (typeof lastRealGpsHeading === 'number' && isFinite(lastRealGpsHeading)) {
            resolvedHeading = lastRealGpsHeading;
        } else if (typeof currentHeading === 'number' && isFinite(currentHeading)) {
            resolvedHeading = currentHeading;
        }
    }
    let normalizedHeading = null;
    if (typeof resolvedHeading === 'number' && isFinite(resolvedHeading)) {
        normalizedHeading = Number((((resolvedHeading % 360) + 360) % 360).toFixed(1));
        lastUploadedFleetHeading = normalizedHeading;
    }

    const currentSpeedRounded = Math.round(Math.max(0, lastRecordedSpeedKmh || 0));
    const payload = {
        name: fleetUserName,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        speedKmh: currentSpeedRounded,
        speed: currentSpeedRounded,
        ...(normalizedHeading !== null ? { heading: normalizedHeading } : {}),
        carType: (typeof getMyCarType === 'function') ? getMyCarType() : 'garbage_yellow',
        ...(myCloudUserProfile && myCloudUserProfile.hiddenFromRadar !== undefined
            ? { hiddenFromRadar: Boolean(myCloudUserProfile.hiddenFromRadar) }
            : {}),
        updatedAt: now
    };

    try {
        // 重要：使用 PATCH + ?print=silent（回傳 204 No Content 消除多餘下載流量），且不覆蓋 live_fleet/{deviceId} 擴充屬性
        await fetchWithTimeout(`${LIVE_FLEET_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json?print=silent`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true
        }, 5000);
        // 同步寫入極輕量在線名單節點 /online_roster/{deviceId}.json（僅精簡 4 欄位、?print=silent 回傳 204 零下載）
        uploadMyOnlineRosterHeartbeat(false);
        // 順便每 60 秒更新一次 system_config/users 的 lastSeen/lastActiveAt 與 displayName（僅局部更新，絕不覆蓋權限欄位）
        if (!myCloudUserProfile || (now - Number(myCloudUserProfile.lastSeen || myCloudUserProfile.lastActiveAt || 0) >= 60000)) {
            fetchWithTimeout(`${FLEET_USERS_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json?print=silent`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    displayName: fleetUserName,
                    lastSeen: now,
                    lastActiveAt: now
                }),
                keepalive: true
            }, 4000).catch(() => {});
            if (myCloudUserProfile) {
                myCloudUserProfile.lastSeen = now;
                myCloudUserProfile.lastActiveAt = now;
            }
        }
    } catch (err) {
        // 巷弄斷網或超時靜默略過，還原座標基準以便下一週期自動恢復補傳
        lastUploadedFleetLat = prevLat;
        lastUploadedFleetLng = prevLng;
    } finally {
        isUploadingFleetLocation = false;
        if (pendingForcedFleetUpload) {
            const nextUpload = pendingForcedFleetUpload;
            pendingForcedFleetUpload = null;
            uploadMyFleetLocation(nextUpload.lat, nextUpload.lng, true);
        }
    }
}

window.onFleetPositionUpdate = function(lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return;
    currentFleetLat = lat;
    currentFleetLng = lng;
    if (fleetUserName && !isDeviceRestrictedByGatekeeper()) {
        uploadMyFleetLocation(lat, lng, false);
    }
};

window.broadcastRadarNow = function(options = {}) {
    if (!fleetUserName || isDeviceRestrictedByGatekeeper()) return;
    const lat = (typeof currentFleetLat === 'number' && !isNaN(currentFleetLat))
        ? currentFleetLat
        : (Array.isArray(lastKnownLngLat) ? Number(lastKnownLngLat[1]) : null);
    const lng = (typeof currentFleetLng === 'number' && !isNaN(currentFleetLng))
        ? currentFleetLng
        : (Array.isArray(lastKnownLngLat) ? Number(lastKnownLngLat[0]) : null);
    if (isGasRadarSourceEnabled() && options && options.reason === 'carTypeChange') {
        scheduleDebouncedGasRadarUpload(lat, lng);
        return;
    }
    if (typeof lat === 'number' && !isNaN(lat) && typeof lng === 'number' && !isNaN(lng)) {
        uploadMyFleetLocation(lat, lng, true);
    }
};

// ==========================================
// 🟢 左上角「車隊雷達在線名單」即時清單（支援超過 3 人自動收折＋點擊快速 flyTo 追蹤隊友＋超過 30 秒休眠提示）
// ==========================================
let onlineFleetMembersList = [];
let isOnlineFleetListExpanded = false;
const FLEET_STALE_SLEEP_THRESHOLD_MS = 30 * 1000;        // 超過 30 秒未更新視為手機休眠／過期座標
const FLEET_ONLINE_HEARTBEAT_FALLBACK_MS = 3 * 60 * 1000; // 預設 3 分鐘在線心跳逾時門檻（與管理使用者／上線人數共用）

// 共用在線心跳逾時門檻：優先採用系統設定 fleetSleepMaxMinutes（預設 3 分鐘），設為 0 時退回預設 3 分鐘避免幽靈車標殘留
function getFleetOnlineTimeoutMs() {
    const rawMaxMin = Number(systemNavConfig?.fleetSleepMaxMinutes);
    if (!isNaN(rawMaxMin) && rawMaxMin > 0) {
        return rawMaxMin * 60 * 1000;
    }
    return FLEET_ONLINE_HEARTBEAT_FALLBACK_MS;
}

// 車隊雷達圖層與「管理使用者／上線人數」共用同一套在線心跳逾時判定
function isFleetHeartbeatOnline(lastTimestamp, now = Date.now(), isBlocked = false) {
    if (isBlocked) return false;
    const ts = typeof lastTimestamp === 'number'
        ? lastTimestamp
        : new Date(lastTimestamp || 0).getTime();
    if (!ts || isNaN(ts)) return false;
    return (now - ts) <= getFleetOnlineTimeoutMs();
}

// 立即清除地圖上已逾時離線、被封鎖或設為隱身的友車標記與名牌，並同步更新在線名單
function isFleetDeviceHidden(devId, info = null) {
    if (info && (info.hiddenFromRadar === true || info.hidden === true)) return true;
    if (!devId) return false;
    const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap)
        ? allCloudFleetUsersMap[devId]
        : null;
    if (cloudUserRecord && (cloudUserRecord.hiddenFromRadar === true || cloudUserRecord.hidden === true)) {
        return true;
    }
    const hiddenIds = (typeof systemNavConfig !== 'undefined' && Array.isArray(systemNavConfig.hiddenRadarDeviceIds))
        ? systemNavConfig.hiddenRadarDeviceIds
        : [];
    return hiddenIds.includes(devId);
}

function pruneOfflineFleetMarkers(now = Date.now()) {
    let removedAny = false;
    Object.keys(fleetLayerGroup).forEach(devId => {
        const entry = fleetLayerGroup[devId];
        const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap) ? allCloudFleetUsersMap[devId] : null;
        const isBlocked = Boolean(entry?.blocked === true || cloudUserRecord?.blocked === true || cloudUserRecord?.isBlocked === true);
        const isHidden = isFleetDeviceHidden(devId, entry);
        if (!entry || isHidden || !isFleetHeartbeatOnline(entry.lastUpdatedAt, now, isBlocked)) {
            try { entry?.marker?.remove(); } catch (e) {}
            delete fleetLayerGroup[devId];
            removedAny = true;
        }
    });
    if (Array.isArray(onlineFleetMembersList) && onlineFleetMembersList.length > 0) {
        const filtered = onlineFleetMembersList.filter(member => {
            if (!member || !member.devId) return false;
            const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap) ? allCloudFleetUsersMap[member.devId] : null;
            const isBlocked = Boolean(cloudUserRecord?.blocked === true || cloudUserRecord?.isBlocked === true);
            const isHidden = isFleetDeviceHidden(member.devId, member);
            return !isHidden && isFleetHeartbeatOnline(member.updatedAt, now, isBlocked);
        });
        if (filtered.length !== onlineFleetMembersList.length) {
            onlineFleetMembersList = filtered;
            removedAny = true;
        }
    }
    return removedAny;
}

function getFleetStaleStatus(updatedAt, now = Date.now()) {
    const elapsedMs = Math.max(0, now - Number(updatedAt || 0));
    const isOver30s = elapsedMs > FLEET_STALE_SLEEP_THRESHOLD_MS;
    const rawStaleMinutes = isOver30s ? Math.max(1, Math.floor(elapsedMs / 60000)) : 0;

    // 開發者模式設定：休眠提示開關（預設開啟）與在線心跳逾時上限（預設 3 分鐘）
    const showSleepEnabled = systemNavConfig.showFleetSleepStatus !== false;
    const isExceededMaxMinutes = !isFleetHeartbeatOnline(updatedAt, now, false);

    // 僅當「休眠提示開關為開啟」且「超過 30 秒」且「仍在線心跳門檻內」時，才顯示（X分前・休眠）與半透明休眠樣式
    const isStale = Boolean(showSleepEnabled && isOver30s && !isExceededMaxMinutes);
    const staleMinutes = isStale ? rawStaleMinutes : 0;
    const staleText = isStale ? `（${staleMinutes}分前・休眠）` : '';

    return { isStale, isOver30s, isExceededMaxMinutes, staleMinutes, staleText, elapsedMs };
}

// 🕒 共用時間戳記取得函式：合併既有記錄時間與記憶體快取 online_roster 最新心跳（不發送任何額外網路請求）
function getSharedFleetHeartbeatTimestamp(devId, fallbackTs = 0) {
    const baseTs = Number(fallbackTs || 0) || 0;
    const cachedTs = (devId && window.latestOnlineRosterCache && window.latestOnlineRosterCache[devId])
        ? (Number(window.latestOnlineRosterCache[devId].updatedAt) || 0)
        : 0;
    return Math.max(baseTs, cachedTs);
}

// 🟢⚪ 共用時間差與休眠狀態判定函式（左上角在線名單與「管理使用者」列表共用，確保顯示 100% 同步）
function formatUnifiedFleetTimeAndSleepStatus(updatedAt, now = Date.now(), isBlocked = false) {
    const ts = Number(updatedAt || 0) || 0;
    const isOnline = isFleetHeartbeatOnline(ts, now, isBlocked);
    const staleInfo = getFleetStaleStatus(ts, now);
    const isStale = Boolean(isOnline && staleInfo.isStale);
    const elapsedSec = Math.max(0, Math.floor((now - ts) / 1000));

    let label = '在線';
    if (isOnline) {
        label = isStale ? `${staleInfo.staleMinutes}分前・休眠` : '在線';
    } else if (!ts) {
        label = '無紀錄';
    } else if (elapsedSec < 60) {
        label = '剛剛';
    } else if (elapsedSec < 3600) {
        label = `${Math.max(1, Math.floor(elapsedSec / 60))}分前`;
    } else if (elapsedSec < 86400) {
        label = `${Math.floor(elapsedSec / 3600)}小時前`;
    } else {
        label = `${Math.floor(elapsedSec / 86400)}天前`;
    }

    const statusDot = (isOnline && !isStale) ? '🟢' : '⚪';
    return {
        isOnline,
        isStale,
        staleMinutes: staleInfo.staleMinutes,
        staleText: staleInfo.staleText,
        statusDot,
        label,
        elapsedMs: staleInfo.elapsedMs
    };
}

// 🧭 依隊友實際移動方位角減去地圖旋轉角 (map.getBearing()) 與車模基準角，平滑旋轉隊友車標
function applyFleetMarkerHeadingRotation(el, worldHeadingDeg, peerCarType = 'garbage_yellow', immediate = false) {
    if (!el || typeof worldHeadingDeg !== 'number' || !isFinite(worldHeadingDeg)) return;
    const rotatorEl = el.querySelector('.vehicle-heading-rotator');
    if (!rotatorEl) return;

    const mapBearing = (typeof map !== 'undefined' && map && typeof map.getBearing === 'function')
        ? (Number(map.getBearing()) || 0)
        : 0;
    const model = (window.CAR_MODELS && peerCarType && window.CAR_MODELS[peerCarType])
        ? window.CAR_MODELS[peerCarType]
        : null;
    const baseAngle = (model && typeof model.baseAngle === 'number') ? model.baseAngle : 0;
    const targetDeg = worldHeadingDeg - mapBearing - baseAngle;

    const prevRaw = el.dataset.appliedRotationDeg;
    let nextApplied;
    if (prevRaw === undefined || prevRaw === '' || isNaN(Number(prevRaw))) {
        nextApplied = ((targetDeg % 360) + 360) % 360;
        if (nextApplied > 180) nextApplied -= 360;
    } else {
        const prevApplied = Number(prevRaw);
        const delta = ((targetDeg - prevApplied + 540) % 360) - 180;
        nextApplied = prevApplied + delta;
    }
    el.dataset.appliedRotationDeg = String(nextApplied);
    rotatorEl.style.transition = immediate ? 'none' : 'transform 0.35s ease-out';
    rotatorEl.style.transform = `rotate(${nextApplied.toFixed(1)}deg)`;
}

window.syncAllFleetMarkersHeading = function(immediate = true) {
    if (typeof fleetLayerGroup !== 'object' || !fleetLayerGroup) return;
    Object.values(fleetLayerGroup).forEach(entry => {
        if (entry && entry.el && typeof entry.heading === 'number' && isFinite(entry.heading)) {
            applyFleetMarkerHeadingRotation(entry.el, entry.heading, entry.carType, immediate);
        }
    });
};

function updateFleetTruckMarkerAppearance(el, memberName, updatedAt, now = Date.now(), peerCarType = null, peerIsMoving = false, peerHeadingDeg = null) {
    if (!el) return;
    const cleanName = (memberName || '隊員').trim();
    const { isStale, staleText } = getFleetStaleStatus(updatedAt, now);
    const nameSpan = el.querySelector('.fleet-member-name');
    if (nameSpan) {
        nameSpan.textContent = isStale ? `${cleanName}${staleText}` : cleanName;
    }
    if (isStale) {
        el.classList.add('is-stale-sleeping');
    } else {
        el.classList.remove('is-stale-sleeping');
    }

    const carWrap = el.querySelector('.fleet-car-svg-wrap');
    if (carWrap && typeof getCarSvg === 'function') {
        const effectiveCarType = (peerCarType && window.CAR_MODELS && window.CAR_MODELS[peerCarType])
            ? peerCarType
            : (el.dataset.carType || 'garbage_yellow');
        const effectiveMoving = !isStale && Boolean(peerIsMoving) && !document.body.classList.contains('power-saving');
        const rebuilt = (el.dataset.carType !== effectiveCarType || !carWrap.firstElementChild);
        if (rebuilt) {
            el.dataset.carType = effectiveCarType;
            carWrap.innerHTML = getCarSvg(effectiveCarType, effectiveMoving);
            const stageEl = carWrap.querySelector('.vehicle-puck-stage');
            if (stageEl) {
                stageEl.style.width = '48px';
                stageEl.style.height = '48px';
            }
            const rotatorEl = carWrap.querySelector('.vehicle-heading-rotator');
            if (rotatorEl) {
                rotatorEl.style.width = '48px';
                rotatorEl.style.height = '48px';
            }
            const spriteStackEl = carWrap.querySelector('.vehicle-sprite-stack');
            if (spriteStackEl) {
                spriteStackEl.style.width = '48px';
                spriteStackEl.style.height = '48px';
            }
            const svgEl = carWrap.querySelector('svg');
            if (svgEl) {
                svgEl.style.width = '48px';
                svgEl.style.height = '48px';
                svgEl.style.display = 'block';
            }
            const imgEl = carWrap.querySelector('img');
            if (imgEl) {
                imgEl.style.width = '48px';
                imgEl.style.height = '48px';
                imgEl.style.maxWidth = '48px';
                imgEl.style.maxHeight = '48px';
                imgEl.style.objectFit = 'contain';
                imgEl.style.display = 'block';
            }
        } else {
            const animEls = carWrap.querySelectorAll('.vehicle-anim, .vehicle-img-wrap');
            animEls.forEach((animEl) => {
                animEl.classList.toggle('is-moving', effectiveMoving);
            });
        }
        if (typeof peerHeadingDeg === 'number' && isFinite(peerHeadingDeg)) {
            applyFleetMarkerHeadingRotation(el, peerHeadingDeg, effectiveCarType, rebuilt);
        }
        carWrap.querySelectorAll('.turtle-anim-el').forEach((anim) => {
            try {
                if (effectiveMoving) anim.beginElement();
                else anim.endElement();
            } catch (_) {}
        });
    }
}

function renderOnlineFleetListUI() {
    const container = document.getElementById('onlineFleetListContainer');
    if (!container) return;

    const now = Date.now();
    // 渲染前先套用共用在線心跳逾時判定，確保離線或被封鎖成員不殘留於在線名單與地圖上
    pruneOfflineFleetMarkers(now);

    const isDevMode = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const isHiddenByDevOnly = Boolean(systemNavConfig.onlineFleetListDevOnly && !isDevMode);

    // 若管理員關閉在線名單、僅開發者可見且非開發者、或無其他同事在線，自動隱藏（雷達關閉但名單開啟時由輕量名單驅動顯示）
    if (!systemNavConfig.showOnlineFleetList || isHiddenByDevOnly || !Array.isArray(onlineFleetMembersList) || onlineFleetMembersList.length === 0) {
        container.innerHTML = '';
        container.classList.add('hidden');
        return;
    }

    container.classList.remove('hidden');
    container.innerHTML = '';

    const totalOnline = onlineFleetMembersList.length;
    const maxVisible = 3;
    const shouldCollapse = totalOnline > maxVisible && !isOnlineFleetListExpanded;
    const visibleMembers = shouldCollapse
        ? onlineFleetMembersList.slice(0, maxVisible)
        : onlineFleetMembersList;

    visibleMembers.forEach(member => {
        const { isStale, staleText } = getFleetStaleStatus(member.updatedAt, now);
        const pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = isStale
            ? 'bg-slate-100/90 hover:bg-slate-200/90 backdrop-blur px-3 py-1.5 rounded-xl shadow-sm text-xs font-extrabold text-slate-500 border border-slate-300 flex items-center gap-1.5 active:scale-95 transition-all whitespace-nowrap opacity-75'
            : 'bg-white/95 hover:bg-emerald-50 backdrop-blur px-3 py-1.5 rounded-xl shadow-md text-xs font-extrabold text-gray-800 border border-emerald-200 flex items-center gap-1.5 active:scale-95 transition-all whitespace-nowrap';
        const hasMemberCoords = typeof member.lng === 'number' && typeof member.lat === 'number' && isFinite(member.lng) && isFinite(member.lat);
        pillBtn.title = !hasMemberCoords
            ? `${member.name}（輕量在線名單）`
            : (isStale
                ? `${member.name} 目前可能鎖屏休眠，點擊查看最後回報位置`
                : `點擊追蹤 ${member.name} 的即時位置`);

        const dotSpan = document.createElement('span');
        dotSpan.textContent = isStale ? '⚪' : '🟢';
        dotSpan.className = 'text-[10px] leading-none';

        const textSpan = document.createElement('span');
        textSpan.textContent = isStale
            ? `${member.name}${staleText}`
            : `${member.name} · ${member.speedKmh} km/h`;

        pillBtn.appendChild(dotSpan);
        pillBtn.appendChild(textSpan);

        pillBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!hasMemberCoords) return;
            // 暫時解除自己的車頭鎖定（按右側「置中」按鈕即可切回自己）
            setCameraFollow(false);
            map.flyTo({
                center: [member.lng, member.lat],
                zoom: Math.max(map.getZoom(), 16.5),
                duration: 900
            });
        });

        container.appendChild(pillBtn);
    });

    if (totalOnline > maxVisible) {
        const hiddenCount = totalOnline - maxVisible;
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'bg-white/90 hover:bg-amber-50 backdrop-blur px-3 py-1 rounded-xl shadow-md text-[11px] font-black text-emerald-700 border border-emerald-200 flex items-center gap-1 active:scale-95 transition-all whitespace-nowrap';
        toggleBtn.textContent = isOnlineFleetListExpanded
            ? `收合在線名單 ▴`
            : `+ 還有 ${hiddenCount} 位在線 ▾`;

        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            isOnlineFleetListExpanded = !isOnlineFleetListExpanded;
            renderOnlineFleetListUI();
        });

        container.appendChild(toggleBtn);
    }
}

function createFleetTruckMarkerElement(memberName, updatedAt = Date.now(), peerCarType = 'garbage_yellow', peerIsMoving = false, peerHeadingDeg = 0) {
    const wrapper = document.createElement('div');
    wrapper.className = 'fleet-truck-marker flex flex-col items-center justify-center gap-[3px] pointer-events-none select-none';
    wrapper.style.filter = 'drop-shadow(0 3px 6px rgba(0,0,0,0.38))';
    wrapper.innerHTML = `
        <div class="fleet-truck-pill bg-emerald-600 text-white px-2.5 py-0.5 rounded-full border-2 border-white font-black text-[11px] flex items-center gap-1 whitespace-nowrap shadow-md leading-tight">
            <span class="fleet-member-name"></span>
        </div>
        <div class="fleet-car-svg-wrap w-12 h-12 flex items-center justify-center flex-shrink-0"></div>
    `;
    updateFleetTruckMarkerAppearance(wrapper, memberName, updatedAt, Date.now(), peerCarType, peerIsMoving, peerHeadingDeg);
    return wrapper;
}

async function fetchAndRenderFleetRadar() {
    if (!fleetUserName || !navigator.onLine || isFetchingFleetRadar) return;
    if (typeof systemNavConfig !== 'undefined' && systemNavConfig.enableFleetRadar === false) return;
    if (document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;
    if (typeof isUserFeatureAllowed === 'function' && !isUserFeatureAllowed('fleetRadar')) return;
    // 純黑省電模式下暫停地圖友車標記重繪，於喚醒畫面時立即同步更新
    if (isPowerSaveMapPaused()) return;
    const reqNow = Date.now();
    if (reqNow < firebaseRadarBlockedUntil) return;
    // 導航／收運／移動中維持 8~10 秒拉取；停留首頁待機且長時間靜止時自動降頻為 50 秒一次
    const isActiveDuty = isFleetActiveNavOrMoving();
    const minRadarGapMs = isActiveDuty ? 4000 : IDLE_RADAR_POLL_INTERVAL_MS;
    if (lastFleetRadarFetchAt > 0 && (reqNow - lastFleetRadarFetchAt < minRadarGapMs)) return;
    lastFleetRadarFetchAt = reqNow;
    isFetchingFleetRadar = true;
    try {
        const res = await fetchWithTimeout(LIVE_FLEET_ALL_URL, { cache: 'no-store' }, 5000);
        if (res.status === 401 || res.status === 403 || res.status === 423 || res.status === 429) {
            firebaseRadarBlockedUntil = Date.now() + FIREBASE_AUTH_DENIED_BACKOFF_MS;
            return;
        }
        if (!res.ok) return;
        const data = await res.json();
        const now = Date.now();
        const activeIds = new Set();
        const nextOnlineMembers = [];

        if (data && typeof data === 'object') {
            Object.entries(data).forEach(([devId, info]) => {
                if (!info || devId === fleetDeviceId) return; // 排除自己
                const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap) ? allCloudFleetUsersMap[devId] : null;
                // 👻 雷達隱身過濾：hiddenFromRadar / hidden === true 者對所有其他使用者完全不可見（不顯示車標、不列在線名單、不計入在線人數）
                if (isFleetDeviceHidden(devId, info)) {
                    return;
                }
                const isMemberBlocked = Boolean(
                    info.blocked === true ||
                    info.isBlocked === true ||
                    cloudUserRecord?.blocked === true ||
                    cloudUserRecord?.isBlocked === true
                );
                const lat = Number(info.lat);
                const lng = Number(info.lng);
                const updatedAt = typeof info.updatedAt === 'number'
                    ? info.updatedAt
                    : new Date(info.updatedAt || 0).getTime();

                if (isNaN(lat) || isNaN(lng) || !updatedAt) return;
                // 與「管理使用者／在線人數」共用同一套心跳逾時與在線判定：逾時或非在線狀態立即不繪製並由下方移除幽靈車標與名牌
                if (!isFleetHeartbeatOnline(updatedAt, now, isMemberBlocked)) return;

                activeIds.add(devId);
                const memberName = (info.name || '隊員').trim();
                const isStaleMember = (now - updatedAt) > FLEET_STALE_SLEEP_THRESHOLD_MS;

                // 計算同事即時時速 (km/h)：優先採用雲端回報之 speedKmh / speed，若超過 30 秒休眠則歸零
                let memberSpeedKmh = 0;
                const existingEntry = fleetLayerGroup[devId];
                const rawCloudSpeed = (typeof info.speedKmh === 'number' && !isNaN(info.speedKmh))
                    ? info.speedKmh
                    : ((typeof info.speed === 'number' && !isNaN(info.speed)) ? info.speed : null);
                if (isStaleMember) {
                    memberSpeedKmh = 0;
                } else if (rawCloudSpeed !== null && rawCloudSpeed >= 0) {
                    memberSpeedKmh = Math.round(rawCloudSpeed);
                } else if (existingEntry && existingEntry.lastLat !== undefined && existingEntry.lastUpdatedAt && updatedAt > existingEntry.lastUpdatedAt) {
                    const distKm = getDistanceKm(existingEntry.lastLng, existingEntry.lastLat, lng, lat);
                    const dtSec = Math.max(1, (updatedAt - existingEntry.lastUpdatedAt) / 1000);
                    const implied = (distKm / dtSec) * 3600;
                    const maxSpd = Number(systemNavConfig.maxSpeedKmh) || 160;
                    memberSpeedKmh = (distKm * 1000 < 5 || implied < 2) ? 0 : Math.round(Math.min(implied, maxSpd));
                } else if (existingEntry && typeof existingEntry.speedKmh === 'number' && (now - updatedAt <= 20000)) {
                    memberSpeedKmh = existingEntry.speedKmh;
                }

                const peerCarType = (info.carType && window.CAR_MODELS && window.CAR_MODELS[info.carType])
                    ? info.carType
                    : 'garbage_yellow';
                const peerIsMoving = !isStaleMember && memberSpeedKmh > 1.8;

                // 計算隊友實際行進方位角：位移超過 3 公尺優先以「上一筆座標 -> 最新座標」計算；靜止時維持上次有效朝向不歸零
                const rawCloudHeading = (typeof info.heading === 'number' && isFinite(info.heading)) ? info.heading : null;
                let peerHeading = (existingEntry && typeof existingEntry.heading === 'number' && isFinite(existingEntry.heading))
                    ? existingEntry.heading
                    : (rawCloudHeading !== null ? rawCloudHeading : 0);

                if (existingEntry && typeof existingEntry.lastLat === 'number' && typeof existingEntry.lastLng === 'number') {
                    const movedMeters = getDistanceKm(existingEntry.lastLng, existingEntry.lastLat, lng, lat) * 1000;
                    if (movedMeters > 3 && typeof getBearing === 'function') {
                        const calcBearing = getBearing(existingEntry.lastLng, existingEntry.lastLat, lng, lat);
                        if (typeof calcBearing === 'number' && isFinite(calcBearing)) {
                            peerHeading = calcBearing;
                        }
                    } else if (!isStaleMember && memberSpeedKmh > 1.8 && rawCloudHeading !== null) {
                        peerHeading = rawCloudHeading;
                    }
                }
                peerHeading = (((peerHeading % 360) + 360) % 360);

                if (existingEntry) {
                    existingEntry.marker.setLngLat([lng, lat]);
                    existingEntry.name = memberName;
                    existingEntry.lastLat = lat;
                    existingEntry.lastLng = lng;
                    existingEntry.lastUpdatedAt = updatedAt;
                    existingEntry.speedKmh = memberSpeedKmh;
                    existingEntry.carType = peerCarType;
                    existingEntry.heading = peerHeading;
                    updateFleetTruckMarkerAppearance(existingEntry.el, memberName, updatedAt, now, peerCarType, peerIsMoving, peerHeading);
                } else {
                    const el = createFleetTruckMarkerElement(memberName, updatedAt, peerCarType, peerIsMoving, peerHeading);
                    const marker = new maplibregl.Marker({
                        element: el,
                        anchor: 'center',
                        rotationAlignment: 'viewport',
                        pitchAlignment: 'viewport'
                    })
                        .setLngLat([lng, lat])
                        .addTo(map);
                    fleetLayerGroup[devId] = {
                        marker,
                        el,
                        name: memberName,
                        lastLat: lat,
                        lastLng: lng,
                        lastUpdatedAt: updatedAt,
                        speedKmh: memberSpeedKmh,
                        carType: peerCarType,
                        heading: peerHeading
                    };
                }

                nextOnlineMembers.push({
                    devId,
                    name: memberName,
                    lat,
                    lng,
                    speedKmh: memberSpeedKmh,
                    updatedAt,
                    isStale: isStaleMember
                });
            });
        }

        // 移除已逾時離線、被封鎖、隱身或非在線狀態的友車標記與名牌
        Object.keys(fleetLayerGroup).forEach(devId => {
            if (!activeIds.has(devId)) {
                try { fleetLayerGroup[devId].marker.remove(); } catch (e) {}
                delete fleetLayerGroup[devId];
            }
        });

        // 排序：30 秒內活躍隊員優先排前，休眠隊員排後，同狀態依名稱排序
        nextOnlineMembers.sort((a, b) => {
            if (a.isStale !== b.isStale) return a.isStale ? 1 : -1;
            return a.name.localeCompare(b.name, 'zh-Hant');
        });
        onlineFleetMembersList = nextOnlineMembers;
        renderOnlineFleetListUI();
    } catch (err) {
        // 巷弄斷網或 5 秒逾時靜默略過，不干擾導航，同時以共用在線心跳門檻即時清除已逾時離線的幽靈車標並刷新休眠狀態
        const now = Date.now();
        pruneOfflineFleetMarkers(now);
        Object.values(fleetLayerGroup).forEach(entry => {
            if (entry && entry.el && entry.lastUpdatedAt) {
                updateFleetTruckMarkerAppearance(entry.el, entry.name, entry.lastUpdatedAt, now);
            }
        });
        renderOnlineFleetListUI();
    } finally {
        isFetchingFleetRadar = false;
    }
}

// ==========================================
// 📡 極輕量在線名單節點（/online_roster/{deviceId}.json）與三段式開關自動連動
// - 僅寫入 { name, speed, updatedAt, isDev }（?print=silent 回傳 204 零下載，整包 < 1 kB）
// - 模式一（雷達開）：走 live_fleet.json，嚴禁同時輪詢 online_roster.json
// - 模式二（雷達關 ＋ 名單開）：停用 live_fleet.json 並隱藏地圖友車，每 30 秒輪詢 online_roster.json（非開發者在 devOnly 模式下不送請求）
// - 模式三（雷達關 ＋ 名單關）：兩者皆停止輪詢並隱藏名單（零下載流量）
// ==========================================
async function uploadMyOnlineRosterHeartbeat(force = false) {
    if (!fleetUserName || !fleetDeviceId || !navigator.onLine) return;
    if (document.hidden || document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;
    const now = Date.now();
    const rosterThrottleMs = Math.max(30000, getConfiguredRosterIntervalSec() * 1000);
    if (!force && (now - lastOnlineRosterHeartbeatAt) < rosterThrottleMs) return;
    if (now < firebaseRadarBlockedUntil) return;
    lastOnlineRosterHeartbeatAt = now;

    const currentSpeedRounded = Math.round(Math.max(0, lastRecordedSpeedKmh || 0));
    const isDev = Boolean(typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const lightPayload = {
        name: fleetUserName,
        speed: currentSpeedRounded,
        updatedAt: now,
        isDev
    };
    window.latestOnlineRosterCache[fleetDeviceId] = lightPayload;

    try {
        await fetchWithTimeout(`${ONLINE_ROSTER_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json?print=silent`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(lightPayload),
            keepalive: true
        }, 4000);
    } catch (e) {}
}

function stopOnlineRosterPolling() {
    if (onlineRosterPollTimer !== null) {
        clearInterval(onlineRosterPollTimer);
        onlineRosterPollTimer = null;
    }
    if (onlineRosterHeartbeatTimer !== null) {
        clearInterval(onlineRosterHeartbeatTimer);
        onlineRosterHeartbeatTimer = null;
    }
    activeRosterPollIntervalMs = 0;
}

async function fetchAndRenderOnlineRoster() {
    if (!fleetUserName || !navigator.onLine || isFetchingOnlineRoster) return;
    if (document.hidden || document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;
    // 雷達總開關關閉或名單關閉時，完全停止所有 online_roster.json 讀取輪詢
    if (typeof systemNavConfig === 'undefined' || systemNavConfig.enableFleetRadar === false || !systemNavConfig.showOnlineFleetList) {
        onlineFleetMembersList = [];
        renderOnlineFleetListUI();
        return;
    }
    // 完整繼承「僅開發者可見在線名單」規則：非開發者裝置絕不發送 online_roster.json 讀取請求
    const isDevMode = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    if (systemNavConfig.onlineFleetListDevOnly && !isDevMode) {
        onlineFleetMembersList = [];
        renderOnlineFleetListUI();
        return;
    }
    const reqNow = Date.now();
    if (reqNow < firebaseRadarBlockedUntil) return;
    const minRosterFetchGapMs = Math.max(30, getConfiguredRosterIntervalSec()) * 1000;
    if (lastOnlineRosterFetchAt > 0 && (reqNow - lastOnlineRosterFetchAt) < minRosterFetchGapMs) return;

    isFetchingOnlineRoster = true;
    lastOnlineRosterFetchAt = reqNow;
    try {
        const res = await fetchWithTimeout(ONLINE_ROSTER_ALL_URL, { cache: 'no-store' }, 5000);
        if (res.status === 401 || res.status === 403 || res.status === 423 || res.status === 429) {
            firebaseRadarBlockedUntil = Date.now() + FIREBASE_AUTH_DENIED_BACKOFF_MS;
            return;
        }
        if (!res.ok) return;
        const data = await res.json();
        const now = Date.now();
        const nextOnlineMembers = [];
        const nextRosterCache = {};

        if (data && typeof data === 'object') {
            Object.entries(data).forEach(([devId, info]) => {
                if (!info || typeof info !== 'object') return;
                const updatedAt = Number(info.updatedAt) || 0;
                nextRosterCache[devId] = {
                    name: String(info.name || '').trim(),
                    speed: Number(info.speed) || 0,
                    updatedAt,
                    isDev: Boolean(info.isDev)
                };
                if (devId === fleetDeviceId) return;
                const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap) ? allCloudFleetUsersMap[devId] : null;
                const isBlocked = Boolean(cloudUserRecord?.blocked === true || cloudUserRecord?.isBlocked === true);
                const isHidden = isFleetDeviceHidden(devId, info);
                if (isHidden || !isFleetHeartbeatOnline(updatedAt, now, isBlocked)) return;

                const memberName = String(info.name || cloudUserRecord?.displayName || '隊員').trim() || '隊員';
                const memberSpeedKmh = Math.round(Math.max(0, Number(info.speed) || 0));
                const { isStale } = getFleetStaleStatus(updatedAt, now);
                nextOnlineMembers.push({
                    devId,
                    name: memberName,
                    speedKmh: memberSpeedKmh,
                    updatedAt,
                    isStale,
                    isDev: Boolean(info.isDev)
                });
            });
        }
        window.latestOnlineRosterCache = nextRosterCache;

        nextOnlineMembers.sort((a, b) => {
            if (a.isStale !== b.isStale) return a.isStale ? 1 : -1;
            return a.name.localeCompare(b.name, 'zh-Hant');
        });
        onlineFleetMembersList = nextOnlineMembers;
        renderOnlineFleetListUI();
        // 若「管理使用者」視窗正開著，直接用記憶體中的共用快取重繪，零額外流量且即時同步時間／休眠狀態
        const adminUsersModalEl = document.getElementById('adminFleetUsersModal');
        if (adminUsersModalEl && !adminUsersModalEl.classList.contains('hidden') && typeof renderAdminFleetUsersCardsFromMap === 'function') {
            renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap || {});
        }
    } catch (e) {
        const now = Date.now();
        pruneOfflineFleetMarkers(now);
        renderOnlineFleetListUI();
    } finally {
        isFetchingOnlineRoster = false;
    }
}

// ==========================================
// ☁️ GAS 雷達與在線人員管道（POST action: "updateRadar" ＋ GET ?type=radar）
// ==========================================
function isGasRadarSourceEnabled() {
    return typeof systemNavConfig !== 'undefined' && systemNavConfig.radarDataSource === 'gas';
}

function getCurrentActiveRouteNameForRadar() {
    try {
        if (typeof activeFollowRoute !== 'undefined' && activeFollowRoute && activeFollowRoute.name) {
            return String(activeFollowRoute.name).trim();
        }
        if (typeof currentViewingRouteIdx !== 'undefined' && currentViewingRouteIdx >= 0 && Array.isArray(savedRoutes) && savedRoutes[currentViewingRouteIdx]?.name) {
            return String(savedRoutes[currentViewingRouteIdx].name).trim();
        }
    } catch (e) {}
    return '';
}

function resolveValidCarType(rawValue) {
    const fallback = 'garbage_yellow';
    if (rawValue === undefined || rawValue === null) return fallback;
    const trimmed = String(rawValue).trim();
    if (!trimmed) return fallback;
    if (window.CAR_MODELS && window.CAR_MODELS[trimmed]) return trimmed;
    const lower = trimmed.toLowerCase();
    if (window.CAR_MODELS) {
        const matchedKey = Object.keys(window.CAR_MODELS).find(k => k.toLowerCase() === lower);
        if (matchedKey) return matchedKey;
    }
    return fallback;
}

function extractCarTypeFromRadarItem(item) {
    if (!item || typeof item !== 'object') return 'garbage_yellow';
    const raw = item.carType ?? item.cartype ?? item.car_type ?? item.carModel ?? item.car_model ?? item.vehicleType ?? item.vehicle_type ?? '';
    return resolveValidCarType(raw);
}

function scheduleDebouncedGasRadarUpload(lat, lng) {
    if (gasCarTypeSyncDebounceTimer !== null) {
        clearTimeout(gasCarTypeSyncDebounceTimer);
        gasCarTypeSyncDebounceTimer = null;
    }
    gasCarTypeSyncDebounceTimer = setTimeout(() => {
        gasCarTypeSyncDebounceTimer = null;
        if (!isGasRadarSourceEnabled()) return;
        if (document.hidden || document.visibilityState === 'hidden') return;
        const resolvedLat = (typeof currentFleetLat === 'number' && !isNaN(currentFleetLat)) ? currentFleetLat : lat;
        const resolvedLng = (typeof currentFleetLng === 'number' && !isNaN(currentFleetLng)) ? currentFleetLng : lng;
        uploadMyGasRadar(resolvedLat, resolvedLng);
    }, GAS_CAR_TYPE_SYNC_DEBOUNCE_MS);
}

function stopGasRadarLoop() {
    isGasRadarLoopActive = false;
    activeGasRadarMode = '';
    if (gasRadarLoopTimer !== null) {
        clearTimeout(gasRadarLoopTimer);
        gasRadarLoopTimer = null;
    }
    if (gasCarTypeSyncDebounceTimer !== null) {
        clearTimeout(gasCarTypeSyncDebounceTimer);
        gasCarTypeSyncDebounceTimer = null;
    }
}

async function uploadMyGasRadar(lat, lng) {
    if (!fleetUserName || !fleetDeviceId || !navigator.onLine) return;
    if (document.hidden || document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;
    if (isUploadingGasRadar) return;

    const now = Date.now();
    const resolvedLat = (typeof lat === 'number' && !isNaN(lat))
        ? Number(lat.toFixed(6))
        : ((typeof currentFleetLat === 'number' && !isNaN(currentFleetLat)) ? Number(currentFleetLat.toFixed(6)) : 0);
    const resolvedLng = (typeof lng === 'number' && !isNaN(lng))
        ? Number(lng.toFixed(6))
        : ((typeof currentFleetLng === 'number' && !isNaN(currentFleetLng)) ? Number(currentFleetLng.toFixed(6)) : 0);
    const currentSpeedRounded = Math.round(Math.max(0, lastRecordedSpeedKmh || 0));
    const myCarType = resolveValidCarType((typeof getMyCarType === 'function') ? getMyCarType() : 'garbage_yellow');
    const isDev = Boolean(typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');

    window.latestOnlineRosterCache[fleetDeviceId] = {
        name: fleetUserName,
        speed: currentSpeedRounded,
        carType: myCarType,
        updatedAt: now,
        isDev
    };

    isUploadingGasRadar = true;
    try {
        await fetchWithTimeout(GAS_CLOUD_ROUTES_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
                action: 'updateRadar',
                radar: {
                    deviceId: fleetDeviceId,
                    author: fleetUserName,
                    routeName: getCurrentActiveRouteNameForRadar(),
                    lat: resolvedLat,
                    lng: resolvedLng,
                    speed: currentSpeedRounded,
                    carType: myCarType,
                    updatedAt: now
                }
            })
        }, 8000);
    } catch (e) {
        // 弱訊號或逾時靜默略過，由下一自然週期繼續
    } finally {
        isUploadingGasRadar = false;
    }
}

function parseGasRadarResponseToMap(rawJson) {
    const resultMap = {};
    if (!rawJson || typeof rawJson !== 'object') return resultMap;

    const listCandidate = Array.isArray(rawJson)
        ? rawJson
        : (Array.isArray(rawJson.radar) ? rawJson.radar
            : (Array.isArray(rawJson.data) ? rawJson.data
                : (Array.isArray(rawJson.items) ? rawJson.items
                    : (Array.isArray(rawJson.list) ? rawJson.list : null))));

    if (listCandidate) {
        listCandidate.forEach(item => {
            if (!item || typeof item !== 'object') return;
            const devId = String(item.deviceId || item.id || '').trim();
            if (!devId) return;
            const ts = typeof item.updatedAt === 'number' ? item.updatedAt : new Date(item.updatedAt || 0).getTime();
            const existing = resultMap[devId];
            if (!existing || ts >= Number(existing.updatedAt || 0)) {
                resultMap[devId] = {
                    deviceId: devId,
                    name: String(item.author || item.name || '隊員').trim() || '隊員',
                    author: String(item.author || item.name || '隊員').trim() || '隊員',
                    routeName: String(item.routeName || '').trim(),
                    lat: Number(item.lat),
                    lng: Number(item.lng),
                    speed: Number(item.speed ?? item.speedKmh ?? 0) || 0,
                    speedKmh: Number(item.speed ?? item.speedKmh ?? 0) || 0,
                    carType: extractCarTypeFromRadarItem(item),
                    hiddenFromRadar: Boolean(item.hiddenFromRadar === true || item.hidden === true),
                    hidden: Boolean(item.hiddenFromRadar === true || item.hidden === true),
                    updatedAt: isNaN(ts) ? 0 : ts
                };
            }
        });
        return resultMap;
    }

    const objSource = (rawJson.radar && typeof rawJson.radar === 'object' && !Array.isArray(rawJson.radar))
        ? rawJson.radar
        : ((rawJson.data && typeof rawJson.data === 'object' && !Array.isArray(rawJson.data)) ? rawJson.data : rawJson);

    Object.entries(objSource).forEach(([key, item]) => {
        if (!item || typeof item !== 'object') return;
        const devId = String(item.deviceId || key || '').trim();
        if (!devId) return;
        const ts = typeof item.updatedAt === 'number' ? item.updatedAt : new Date(item.updatedAt || 0).getTime();
        resultMap[devId] = {
            deviceId: devId,
            name: String(item.author || item.name || '隊員').trim() || '隊員',
            author: String(item.author || item.name || '隊員').trim() || '隊員',
            routeName: String(item.routeName || '').trim(),
            lat: Number(item.lat),
            lng: Number(item.lng),
            speed: Number(item.speed ?? item.speedKmh ?? 0) || 0,
            speedKmh: Number(item.speed ?? item.speedKmh ?? 0) || 0,
            carType: extractCarTypeFromRadarItem(item),
            updatedAt: isNaN(ts) ? 0 : ts
        };
    });
    return resultMap;
}

async function fetchAndRenderGasFleetRadar(renderMarkers = true) {
    if (!fleetUserName || !navigator.onLine || isFetchingGasRadar) return;
    if (document.hidden || document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;
    if (renderMarkers && typeof isUserFeatureAllowed === 'function' && !isUserFeatureAllowed('fleetRadar')) return;
    if (renderMarkers && isPowerSaveMapPaused()) return;

    const isDevMode = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const blockedByDevOnly = Boolean(typeof systemNavConfig !== 'undefined' && systemNavConfig.onlineFleetListDevOnly && !isDevMode);
    if (!renderMarkers && blockedByDevOnly) {
        onlineFleetMembersList = [];
        renderOnlineFleetListUI();
        return;
    }

    isFetchingGasRadar = true;
    try {
        const res = await fetchWithTimeout(`${GAS_CLOUD_ROUTES_URL}?type=radar`, { cache: 'no-store' }, 10000);
        if (!res.ok) return;
        const rawJson = await res.json();
        const dataMap = parseGasRadarResponseToMap(rawJson);
        const now = Date.now();
        const activeIds = new Set();
        const nextOnlineMembers = [];
        const nextRosterCache = {};

        Object.entries(dataMap).forEach(([devId, info]) => {
            if (!info) return;
            const updatedAt = Number(info.updatedAt || 0);
            const memberName = String(info.name || info.author || '隊員').trim() || '隊員';
            const memberSpeedKmh = Math.round(Math.max(0, Number(info.speed ?? info.speedKmh ?? 0) || 0));

            nextRosterCache[devId] = {
                name: memberName,
                speed: memberSpeedKmh,
                updatedAt,
                isDev: false
            };

            if (devId === fleetDeviceId) return; // 排除自己
            const cloudUserRecord = (typeof allCloudFleetUsersMap === 'object' && allCloudFleetUsersMap) ? allCloudFleetUsersMap[devId] : null;
            if (isFleetDeviceHidden(devId, info)) return;
            const isMemberBlocked = Boolean(cloudUserRecord?.blocked === true || cloudUserRecord?.isBlocked === true);
            if (!updatedAt || !isFleetHeartbeatOnline(updatedAt, now, isMemberBlocked)) return;

            const isStaleMember = (now - updatedAt) > FLEET_STALE_SLEEP_THRESHOLD_MS;
            const effectiveSpeed = isStaleMember ? 0 : memberSpeedKmh;
            const lat = Number(info.lat);
            const lng = Number(info.lng);
            const hasValidCoords = !isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0);

            if (renderMarkers && hasValidCoords) {
                activeIds.add(devId);
                const existingEntry = fleetLayerGroup[devId];
                const peerCarType = extractCarTypeFromRadarItem(info);
                const peerIsMoving = !isStaleMember && effectiveSpeed > 1.8;
                let peerHeading = (existingEntry && typeof existingEntry.heading === 'number' && isFinite(existingEntry.heading))
                    ? existingEntry.heading
                    : 0;
                if (existingEntry && typeof existingEntry.lastLat === 'number' && typeof existingEntry.lastLng === 'number') {
                    const movedMeters = getDistanceKm(existingEntry.lastLng, existingEntry.lastLat, lng, lat) * 1000;
                    if (movedMeters > 3 && typeof getBearing === 'function') {
                        const calcBearing = getBearing(existingEntry.lastLng, existingEntry.lastLat, lng, lat);
                        if (typeof calcBearing === 'number' && isFinite(calcBearing)) {
                            peerHeading = (((calcBearing % 360) + 360) % 360);
                        }
                    }
                }

                if (existingEntry) {
                    existingEntry.marker.setLngLat([lng, lat]);
                    existingEntry.name = memberName;
                    existingEntry.lastLat = lat;
                    existingEntry.lastLng = lng;
                    existingEntry.lastUpdatedAt = updatedAt;
                    existingEntry.speedKmh = effectiveSpeed;
                    existingEntry.carType = peerCarType;
                    existingEntry.heading = peerHeading;
                    updateFleetTruckMarkerAppearance(existingEntry.el, memberName, updatedAt, now, peerCarType, peerIsMoving, peerHeading);
                } else {
                    const el = createFleetTruckMarkerElement(memberName, updatedAt, peerCarType, peerIsMoving, peerHeading);
                    const marker = new maplibregl.Marker({
                        element: el,
                        anchor: 'center',
                        rotationAlignment: 'viewport',
                        pitchAlignment: 'viewport'
                    })
                        .setLngLat([lng, lat])
                        .addTo(map);
                    fleetLayerGroup[devId] = {
                        marker,
                        el,
                        name: memberName,
                        lastLat: lat,
                        lastLng: lng,
                        lastUpdatedAt: updatedAt,
                        speedKmh: effectiveSpeed,
                        carType: peerCarType,
                        heading: peerHeading
                    };
                }
            }

            nextOnlineMembers.push({
                devId,
                name: memberName,
                ...(hasValidCoords ? { lat, lng } : {}),
                speedKmh: effectiveSpeed,
                updatedAt,
                isStale: isStaleMember
            });
        });

        window.latestOnlineRosterCache = nextRosterCache;

        if (renderMarkers) {
            Object.keys(fleetLayerGroup).forEach(devId => {
                if (!activeIds.has(devId)) {
                    try { fleetLayerGroup[devId].marker.remove(); } catch (e) {}
                    delete fleetLayerGroup[devId];
                }
            });
        }

        nextOnlineMembers.sort((a, b) => {
            if (a.isStale !== b.isStale) return a.isStale ? 1 : -1;
            return a.name.localeCompare(b.name, 'zh-Hant');
        });
        onlineFleetMembersList = nextOnlineMembers;
        renderOnlineFleetListUI();

        const adminUsersModalEl = document.getElementById('adminFleetUsersModal');
        if (adminUsersModalEl && !adminUsersModalEl.classList.contains('hidden') && typeof renderAdminFleetUsersCardsFromMap === 'function') {
            renderAdminFleetUsersCardsFromMap(allCloudFleetUsersMap || {});
        }
    } catch (e) {
        const now = Date.now();
        pruneOfflineFleetMarkers(now);
        renderOnlineFleetListUI();
    } finally {
        isFetchingGasRadar = false;
    }
}

function startGasRadarLoop(mode = 'radar') {
    stopGasRadarLoop();
    if (!isGasRadarSourceEnabled()) return;
    if (!fleetUserName || document.hidden || document.visibilityState === 'hidden') return;
    if (typeof isDeviceRestrictedByGatekeeper === 'function' && isDeviceRestrictedByGatekeeper()) return;

    isGasRadarLoopActive = true;
    activeGasRadarMode = mode;

    const runNaturalGasCycle = async () => {
        gasRadarLoopTimer = null;
        if (!isGasRadarLoopActive || !isGasRadarSourceEnabled()) {
            stopGasRadarLoop();
            return;
        }
        if (document.hidden || document.visibilityState === 'hidden') {
            stopGasRadarLoop();
            return;
        }

        const isDevMode = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
        const blockedByDevOnly = Boolean(typeof systemNavConfig !== 'undefined' && systemNavConfig.onlineFleetListDevOnly && !isDevMode);

        if (activeGasRadarMode === 'radar') {
            if (currentFleetLat !== null && currentFleetLng !== null) {
                await uploadMyGasRadar(currentFleetLat, currentFleetLng);
            }
            await fetchAndRenderGasFleetRadar(true);
        } else if (activeGasRadarMode === 'roster') {
            await uploadMyGasRadar(currentFleetLat, currentFleetLng);
            if (!blockedByDevOnly) {
                await fetchAndRenderGasFleetRadar(false);
            } else {
                onlineFleetMembersList = [];
                renderOnlineFleetListUI();
            }
        }

        if (isGasRadarLoopActive && isGasRadarSourceEnabled() && !document.hidden && document.visibilityState === 'visible') {
            // 不套用固定秒數限制，待本次請求自然完成後銜接下一次週期
            gasRadarLoopTimer = setTimeout(runNaturalGasCycle, 1500);
        }
    };

    runNaturalGasCycle();
}

function syncFleetRadarAndRosterMode() {
    const useGasSource = isGasRadarSourceEnabled();
    const radarOn = (typeof systemNavConfig === 'undefined') ? true : (systemNavConfig.enableFleetRadar !== false);
    const rosterOn = Boolean(typeof systemNavConfig !== 'undefined' && systemNavConfig.showOnlineFleetList);
    const isDevMode = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
    const blockedByDevOnly = Boolean(typeof systemNavConfig !== 'undefined' && systemNavConfig.onlineFleetListDevOnly && !isDevMode);
    const canRunForeground = Boolean(
        fleetUserName &&
        !document.hidden &&
        document.visibilityState === 'visible' &&
        (typeof isDeviceRestrictedByGatekeeper !== 'function' || !isDeviceRestrictedByGatekeeper())
    );

    const nextSourceTag = useGasSource ? 'gas' : 'firebase';
    if (lastActiveRadarSource && lastActiveRadarSource !== nextSourceTag) {
        pauseFleetRadarPolling();
        stopOnlineRosterPolling();
        stopGasRadarLoop();
    }
    lastActiveRadarSource = nextSourceTag;

    if (useGasSource) {
        // GAS 通道：完全停止 Firebase live_fleet / online_roster 輪詢
        pauseFleetRadarPolling();
        stopOnlineRosterPolling();
        if (radarOn) {
            if (canRunForeground) {
                if (fleetRadarWatchId === null) {
                    startFleetRadarGpsWatch();
                }
                if (!isGasRadarLoopActive || activeGasRadarMode !== 'radar') {
                    startGasRadarLoop('radar');
                }
            } else {
                stopGasRadarLoop();
            }
        } else {
            // 雷達同步關閉：清除地圖友車，但若仍需顯示在線人員則由 GAS ?type=radar 讀取，不再讀取 Firebase online_roster.json
            if (typeof fleetLayerGroup === 'object' && fleetLayerGroup) {
                Object.keys(fleetLayerGroup).forEach(devId => {
                    try { fleetLayerGroup[devId].marker.remove(); } catch (e) {}
                    delete fleetLayerGroup[devId];
                });
            }
            if (rosterOn && canRunForeground) {
                if (!isGasRadarLoopActive || activeGasRadarMode !== 'roster') {
                    startGasRadarLoop('roster');
                }
            } else {
                stopGasRadarLoop();
                onlineFleetMembersList = [];
                renderOnlineFleetListUI();
            }
        }
        if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();
        return;
    }

    // 切回 Firebase 通道時先確保 GAS 迴圈已停用，再走原本既有的 Firebase 雷達與秒數設定邏輯
    stopGasRadarLoop();

    if (radarOn) {
        // 模式一：雷達總開關開啟 -> 僅由 live_fleet.json 提供完整雷達與名單，嚴禁同時輪詢 online_roster.json
        stopOnlineRosterPolling();
        if (canRunForeground && fleetPollTimer === null) {
            startFleetRadarSystem();
        }
        if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();
        return;
    }

    // 雷達總開關關閉 -> 立即停止 live_fleet.json 與所有 online_roster.json 讀取輪詢，並清除地圖友車圖示
    pauseFleetRadarPolling();
    stopOnlineRosterPolling();
    if (typeof fleetLayerGroup === 'object' && fleetLayerGroup) {
        Object.keys(fleetLayerGroup).forEach(devId => {
            try { fleetLayerGroup[devId].marker.remove(); } catch (e) {}
            delete fleetLayerGroup[devId];
        });
    }
    onlineFleetMembersList = [];
    renderOnlineFleetListUI();

    if (rosterOn && canRunForeground) {
        // 雷達關閉時不再讀取／輪詢 online_roster.json，僅保留極低頻（>= 40 秒）自身在線心跳寫入（?print=silent 零下載）
        const rosterIntervalSec = Math.max(30, getConfiguredRosterIntervalSec());
        const heartbeatIntervalMs = Math.max(40, rosterIntervalSec) * 1000;
        currentRosterIntervalSec = rosterIntervalSec;
        activeRosterPollIntervalMs = heartbeatIntervalMs;
        uploadMyOnlineRosterHeartbeat(false);
        onlineRosterHeartbeatTimer = setInterval(() => {
            if (document.hidden || document.visibilityState !== 'visible') return;
            uploadMyOnlineRosterHeartbeat(false);
        }, heartbeatIntervalMs);
    }
    if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();
}

function removeMyFleetLocationOnUnload() {
    if (!fleetDeviceId) return;
    const targetUrl = `${LIVE_FLEET_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`;
    const rosterUrl = `${ONLINE_ROSTER_BASE_URL}/${encodeURIComponent(fleetDeviceId)}.json`;
    try {
        fetchWithTimeout(targetUrl, {
            method: 'DELETE',
            keepalive: true
        }, 5000).catch(() => {});
        fetchWithTimeout(rosterUrl, {
            method: 'DELETE',
            keepalive: true
        }, 5000).catch(() => {});
    } catch (e) {}
}

// 僅於實際關閉分頁 (beforeunload) 時嘗試清除，移除 pagehide / visibilitychange 刪除動作，
// 避免司機切換至 LINE 或講電話時在地圖上瞬間消失
window.addEventListener('beforeunload', removeMyFleetLocationOnUnload);

// ==========================================
// 🔇 背景保活：停用無聲 AudioContext 與靜音音軌循環，避免進入 App 或觸碰畫面時搶佔手機系統音訊焦點（Audio Focus）而壓低外部背景音樂音量
// ==========================================
let bgSilentAudioCtx = null;
let bgSilentAudioEl = null;
let bgSilentKeepAliveStarted = false;

function ensureBackgroundSilentKeepAlive() {
    // 嚴禁建立或播放常駐無聲 AudioContext / Audio，確保手機背景播放音樂（Spotify / Apple Music / YouTube Music 等）不被壓低音量
}

// ==========================================
// 📍 共享地圖地標核心狀態變數（提前宣告以避免 startFleetRadarSystem 啟動時觸發 TDZ ReferenceError）
// ==========================================
const MAP_PINS_BASE_URL = 'https://route-warehouse-default-rtdb.asia-southeast1.firebasedatabase.app/map_pins';
const MAP_PINS_ALL_URL = `${MAP_PINS_BASE_URL}.json`;

// 獨立的共享地標圖層群組（不受 clearDomMarkers 影響，於一般、錄製、預覽、重播與導航模式皆保留）
const pinsLayerGroup = {};
window.pinsLayerGroup = pinsLayerGroup;

let mapPinsPollTimer = null;
let isFetchingMapPins = false;
let pendingMapPinLat = null;
let pendingMapPinLng = null;
let currentMapPinPhotoBase64 = '';
let activeViewingMapPin = null;
let activeDistanceGuidePin = null;
let pinDistanceGuideTimer = null;
let pinDistanceLineMarker = null;

function startFleetRadarGpsWatch() {
    if (!('geolocation' in navigator) || !fleetUserName) return;
    if (fleetRadarWatchId !== null) {
        navigator.geolocation.clearWatch(fleetRadarWatchId);
        fleetRadarWatchId = null;
    }
    fleetRadarWatchId = navigator.geolocation.watchPosition(pos => {
        markGpsUpdateReceived();
        const filtered = processFilteredGpsPosition(pos);
        if (!filtered) return;
        window.onFleetPositionUpdate(filtered.lat, filtered.lng);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

// ==========================================
// 🍎 iOS 螢幕解鎖／切回前景「強制重啟 GPS 定位」＋「12 秒前景定位看門狗（Watchdog）」
// ==========================================
function forceRestartGpsAndPushLatestLocation(triggerReason = 'wakeup') {
    if (!('geolocation' in navigator)) return;
    const now = Date.now();
    // 防止 visibilitychange / pageshow / focus 於同一瞬間重複觸發取消剛建立的請求
    if (triggerReason !== 'watchdog' && (now - lastGpsForceRestartAt < 600)) {
        return;
    }
    lastGpsForceRestartAt = now;

    // 1. 立即呼叫 clearWatch() 清除所有可能已在 iOS 背景休眠假死的舊監聽器
    if (idleWatchId !== null) {
        navigator.geolocation.clearWatch(idleWatchId);
        idleWatchId = null;
    }
    if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }
    if (followWatchId !== null) {
        navigator.geolocation.clearWatch(followWatchId);
        followWatchId = null;
    }
    if (fleetRadarWatchId !== null) {
        navigator.geolocation.clearWatch(fleetRadarWatchId);
        fleetRadarWatchId = null;
    }

    // 2. 立刻重新啟動新的 watchPosition（強制設定 enableHighAccuracy: true, maximumAge: 0, timeout: 15000，不使用舊快取座標）
    if (isRecording && typeof activeRecordingGpsHandler === 'function') {
        watchId = navigator.geolocation.watchPosition(
            activeRecordingGpsHandler,
            () => {},
            { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
        );
    } else if (typeof activeFollowGpsHandler === 'function') {
        followWatchId = navigator.geolocation.watchPosition(
            activeFollowGpsHandler,
            () => {},
            { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
        );
    } else {
        startIdleGPS();
    }

    if (fleetRadarStarted && fleetUserName) {
        startFleetRadarGpsWatch();
    }

    // 3. 秒抓最新位置推上 Firebase：單次呼叫 getCurrentPosition 取得最新硬體座標，立即更新地圖車標並寫入 Firebase 車隊即時位置節點
    navigator.geolocation.getCurrentPosition(pos => {
        markGpsUpdateReceived();
        if (!pos || !pos.coords) return;
        const filtered = processFilteredGpsPosition(pos, { forceBaselineReset: true });
        const rawLat = Number(pos.coords.latitude);
        const rawLng = Number(pos.coords.longitude);
        if (isNaN(rawLat) || isNaN(rawLng)) return;

        const latestLat = filtered ? filtered.lat : rawLat;
        const latestLng = filtered ? filtered.lng : rawLng;
        const latestHeading = filtered ? filtered.heading : lastRealGpsHeading;
        const latestAcc = Math.round(
            filtered
                ? filtered.accuracy
                : (typeof pos.coords.accuracy === 'number' && !isNaN(pos.coords.accuracy) ? pos.coords.accuracy : 10)
        );

        if (!isReplaying) {
            lastKnownLngLat = [latestLng, latestLat];
            currentHeading = latestHeading;
            if (!isPowerSaveMapPaused()) {
                const accEl = document.getElementById('accuracyText');
                if (accEl) accEl.innerText = `± ${latestAcc} m`;
                const recAccEl = document.getElementById('recAccuracyText');
                if (recAccEl) recAccEl.innerText = `± ${latestAcc} m`;

                if (vehicleMarker) {
                    smoothMoveVehicleMarker([latestLng, latestLat], latestHeading, 450);
                }
                const allowPullBack = (typeof canAutoPullBack === 'function') ? canAutoPullBack() : false;
                const inReplay = (typeof isRouteReplayActive === 'function') && isRouteReplayActive();
                if (allowPullBack && !inReplay && !isTemporarilyPanning && map) {
                    const targetZoom = getDynamicZoomBySpeed(filtered ? filtered.speedKmh : 0);
                    map.easeTo({
                        center: [latestLng, latestLat],
                        zoom: targetZoom,
                        bearing: isHeadingUpMode ? latestHeading : map.getBearing(),
                        offset: [0, 100],
                        duration: 500
                    });
                }
            }
        }

        // 若正在錄製或導航中，同步將最新座標餵入當前狀態處理器
        if (isRecording && typeof activeRecordingGpsHandler === 'function') {
            activeRecordingGpsHandler(pos);
        } else if (typeof activeFollowGpsHandler === 'function') {
            activeFollowGpsHandler(pos);
        }

        // 立刻更新並強制寫入 Firebase 車隊即時位置節點
        currentFleetLat = latestLat;
        currentFleetLng = latestLng;
        if (fleetUserName) {
            uploadMyFleetLocation(latestLat, latestLng, true);
        }
    }, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
}

function startForegroundGpsWatchdog() {
    if (gpsWatchdogTimer !== null) {
        clearInterval(gpsWatchdogTimer);
        gpsWatchdogTimer = null;
    }
    // 每 10 秒檢查一次前景 GPS 是否超過 12 秒未收到新座標
    gpsWatchdogTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (!('geolocation' in navigator)) return;
        const isPositioningActive = Boolean(
            idleWatchId !== null ||
            isRecording ||
            watchId !== null ||
            typeof activeFollowGpsHandler === 'function' ||
            followWatchId !== null ||
            fleetRadarStarted ||
            fleetRadarWatchId !== null
        );
        if (!isPositioningActive) return;

        const now = Date.now();
        if (lastGpsUpdateTime === 0 || (now - lastGpsUpdateTime) > 12000) {
            forceRestartGpsAndPushLatestLocation('watchdog');
        }
    }, 10000);
}
startForegroundGpsWatchdog();

function startFleetRadarSystem() {
    if (!fleetUserName) return;

    // 單一實例保護：啟動前先清除舊的監聽 ID 與計時器，保證全域永遠只有單一實例在運作
    if (fleetRadarWatchId !== null) {
        navigator.geolocation.clearWatch(fleetRadarWatchId);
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

    fleetRadarStarted = true;

    // 啟動全模式定位監聽（maximumAge: 0, timeout: 15000）
    startFleetRadarGpsWatch();

    // 啟動瞬間立即單次抓取最新硬體座標並推上 Firebase
    if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(pos => {
            markGpsUpdateReceived();
            const filtered = processFilteredGpsPosition(pos, { forceBaselineReset: true });
            const lat = filtered ? filtered.lat : Number(pos?.coords?.latitude);
            const lng = filtered ? filtered.lng : Number(pos?.coords?.longitude);
            if (typeof lat === 'number' && !isNaN(lat) && typeof lng === 'number' && !isNaN(lng)) {
                currentFleetLat = lat;
                currentFleetLng = lng;
                uploadMyFleetLocation(lat, lng, true);
            }
        }, () => {
            if (lastKnownLngLat && Array.isArray(lastKnownLngLat) && currentFleetLat !== null) {
                uploadMyFleetLocation(currentFleetLat, currentFleetLng, true);
            }
        }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
    }

    // 若開發者關閉「車隊雷達總開關」，或目前雷達資料來源為 GAS 通道，交由 syncFleetRadarAndRosterMode() 統一派發
    if ((typeof systemNavConfig !== 'undefined' && systemNavConfig.enableFleetRadar === false) || isGasRadarSourceEnabled()) {
        syncFleetRadarAndRosterMode();
        return;
    }

    // 模式一啟動時確保關閉輕量名單輪詢，絕不與 live_fleet.json 重複拉取
    stopOnlineRosterPolling();

    // 靜默讀取 /live_fleet.json 更新友車圖層（依雲端動態設定秒數，下限 2 秒）
    fetchAndRenderFleetRadar();
    const radarSec = getConfiguredRadarIntervalSec();
    const pollIntervalMs = Math.max(2, radarSec) * 1000;
    currentRadarIntervalSec = radarSec;
    activeRadarPollIntervalMs = pollIntervalMs;
    fleetPollTimer = setInterval(fetchAndRenderFleetRadar, pollIntervalMs);
    if (typeof updateAdminIntervalDisplay === 'function') updateAdminIntervalDisplay();

    // 前景活躍定點心跳機制：導航／收運中每 30 秒補送，停留首頁待機靜止時拉長至每 50 秒補送一次（減少 dev_*.json 寫入與 preflight）
    fleetHeartbeatTimer = setInterval(() => {
        if (!fleetUserName || currentFleetLat === null || currentFleetLng === null) return;
        if (document.visibilityState !== 'visible') return;
        const now = Date.now();
        const heartbeatGapMs = isFleetActiveNavOrMoving() ? 30000 : IDLE_HEARTBEAT_INTERVAL_MS;
        if (lastGpsUpdateTime > 0 && (now - lastGpsUpdateTime) <= 25000 && (now - lastFleetUploadTime) >= heartbeatGapMs) {
            uploadMyFleetLocation(currentFleetLat, currentFleetLng, true);
        }
    }, 15000);
}

function pauseFleetRadarPolling() {
    if (fleetPollTimer !== null) {
        clearInterval(fleetPollTimer);
        fleetPollTimer = null;
    }
    if (fleetHeartbeatTimer !== null) {
        clearInterval(fleetHeartbeatTimer);
        fleetHeartbeatTimer = null;
    }
    activeRadarPollIntervalMs = 0;
}

async function handlePageForegroundWakeup(sourceEvent = 'visibilitychange') {
    if (sourceEvent === 'visibilitychange' && document.visibilityState !== 'visible') return;
    ensurePureBlackSystemBars();

    // 切回前台後延遲 150ms 執行 map.resize() 與 map.triggerRepaint()；若偵測到 webglcontextlost 則自動重建底圖渲染避免白屏
    if (mapWakeupResizeTimer) {
        clearTimeout(mapWakeupResizeTimer);
        mapWakeupResizeTimer = null;
    }
    if (mapWakeupSecondaryTimer) {
        clearTimeout(mapWakeupSecondaryTimer);
        mapWakeupSecondaryTimer = null;
    }
    mapWakeupResizeTimer = setTimeout(() => {
        mapWakeupResizeTimer = null;
        if (document.visibilityState === 'hidden') return;
        if (typeof isRebuildingMapInstance !== 'undefined' && isRebuildingMapInstance) return;
        if (map) {
            window.scrollTo(0, 0);
            map.resize();
            if (typeof isMapBaseStyleAbnormal === 'function' ? isMapBaseStyleAbnormal() : isMapWebglContextBroken()) {
                rebuildMapInstanceAndRestoreAllState(`wakeup-${sourceEvent}`);
            } else {
                restoreCustomLayersAndAlignmentAfterStyleLoad();
                updateMapMarkersZoomScale();
                map.triggerRepaint();
            }
        }
    }, 150);

    // 二次穩定檢查（420ms）：吸收 iOS Safari / Android Chrome 切換 App 時頂部/底部系統列動畫收合延遲；若底圖仍黑屏或 WebGL 異常則觸發真正實例重建
    mapWakeupSecondaryTimer = setTimeout(() => {
        mapWakeupSecondaryTimer = null;
        if (document.visibilityState === 'hidden' || !map) return;
        if (typeof isRebuildingMapInstance !== 'undefined' && isRebuildingMapInstance) return;
        window.scrollTo(0, 0);
        map.resize();
        if (typeof isMapBaseStyleAbnormal === 'function' && isMapBaseStyleAbnormal()) {
            rebuildMapInstanceAndRestoreAllState(`wakeup-late-${sourceEvent}`);
        } else {
            ensureDomMarkersIntactAfterStyleSwitch();
            updateMapMarkersZoomScale();
            map.triggerRepaint();
        }
    }, 420);

    if (isBlackScreenActive || isRecording || followWatchId !== null || typeof activeFollowGpsHandler === 'function') {
        await requestScreenWakeLock();
    }
    // 強制清除舊 watchPosition、重啟新 watchPosition 並立刻以 getCurrentPosition 秒抓最新位置推上 Firebase
    forceRestartGpsAndPushLatestLocation(sourceEvent);
    const wakeupNow = Date.now();
    if (wakeupNow - lastForegroundWakeupSyncAt >= 10000) {
        lastForegroundWakeupSyncAt = wakeupNow;
        if (isGasRadarSourceEnabled()) {
            syncFleetRadarAndRosterMode();
        } else if (typeof systemNavConfig === 'undefined' || systemNavConfig.enableFleetRadar !== false) {
            if (fleetPollTimer === null && fleetUserName) {
                startFleetRadarSystem();
            } else {
                fetchAndRenderFleetRadar();
            }
        } else {
            syncFleetRadarAndRosterMode();
        }
        if (typeof fetchAndRenderSharedMapPins === 'function') {
            fetchAndRenderSharedMapPins(false);
        }
    }
}

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && document.visibilityState === 'visible') {
        handlePageForegroundWakeup('visibilitychange');
    } else if (document.hidden || document.visibilityState === 'hidden') {
        // 離頁／切背景／鎖屏立即停止車隊雷達、GAS 迴圈與輕量在線名單輪詢／心跳，避免背景無效流量消耗
        pauseFleetRadarPolling();
        stopOnlineRosterPolling();
        stopGasRadarLoop();
    }
});

window.addEventListener('pageshow', (e) => {
    handlePageForegroundWakeup(e.persisted ? 'pageshow-bfcache' : 'pageshow');
});

window.addEventListener('focus', () => {
    handlePageForegroundWakeup('focus');
});

window.addEventListener('pageshow', () => {
    handlePageForegroundWakeup('pageshow');
});

