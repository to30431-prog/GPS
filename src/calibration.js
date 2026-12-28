// 共識校準（v4.84）：遵循導航背景蒐集實跑軌跡、完整跑完靜默上傳、
// 全隊多趟共識校準預覽套用。獨立模組，不開第二條 watchPosition，
// 不修改 savedRoutes 本體（蒐集階段），不干擾吸附/播報/省電模式。
(function () {
    'use strict';
    const QUEUE_KEY = 'calibrationUploadQueue_v1';
    const CACHE_KEY = 'calibrationSampleCache_v1';
    const BACKUP_KEY = 'calibrationBackup_v1';
    const MAX_QUEUE = 3;
    const MAX_ACCURACY_M = 25;
    const DOWNSAMPLE_M = 10;
    const MIN_COMPLETION = 0.85;
    const MIN_SAMPLE_POINTS = 30;
    const MIN_TRIPS = 3;

    // ---------- 純函式（可模擬測試） ----------
    function haversineM(lat1, lng1, lat2, lng2) {
        const R = 6371000, rad = Math.PI / 180;
        const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(a));
    }
    function bearingDeg(lat1, lng1, lat2, lng2) {
        const rad = Math.PI / 180;
        const y = Math.sin((lng2 - lng1) * rad) * Math.cos(lat2 * rad);
        const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) -
            Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lng2 - lng1) * rad);
        return (Math.atan2(y, x) / rad + 360) % 360;
    }
    function angleDiff(a, b) {
        let d = Math.abs(a - b) % 360;
        return d > 180 ? 360 - d : d;
    }
    // 蒐集器：過濾低精度/靜止雜訊，距離降採樣
    function createCollector() {
        return { points: [], last: null };
    }
    function collectorFeed(c, fix) {
        if (!fix || !isFinite(fix.lat) || !isFinite(fix.lng)) return false;
        if (typeof fix.accuracy === 'number' && fix.accuracy > MAX_ACCURACY_M) return false;
        if (fix.isStationary) return false;
        if (c.last && haversineM(c.last[0], c.last[1], fix.lat, fix.lng) < DOWNSAMPLE_M * 0.95) return false;
        const p = [fix.lat, fix.lng,
            typeof fix.accuracy === 'number' ? Math.round(fix.accuracy) : 10,
            typeof fix.heading === 'number' && isFinite(fix.heading) ? Math.round(fix.heading) : 0];
        c.points.push(p); c.last = p;
        return true;
    }
    function shouldUpload(completionRatio, pointCount) {
        return completionRatio >= MIN_COMPLETION && pointCount >= MIN_SAMPLE_POINTS;
    }
    function enqueue(queue, item) {
        const q = Array.isArray(queue) ? queue.slice() : [];
        q.push(item);
        while (q.length > MAX_QUEUE) q.shift();
        return q;
    }
    function weightedMedian(values) { // [{v,w}]
        const s = values.slice().sort((a, b) => a.v - b.v);
        const total = s.reduce((t, x) => t + x.w, 0);
        let acc = 0;
        for (const x of s) { acc += x.w; if (acc >= total / 2) return x.v; }
        return s.length ? s[s.length - 1].v : null;
    }
    // 共識校準：回傳 {points: 新節點(只改lat/lng), stats, replaceSegments:[{startIdx,endIdx}]}
    function computeConsensus(routePoints, samples) {
        const pts = routePoints || [];
        const trips = (samples || []).filter(s => s && Array.isArray(s.points) && s.points.length >= 10);
        const corrected = pts.map(p => ({ lat: p.lat, lng: p.lng, shiftM: 0, matched: 0 }));
        let shiftedCount = 0, maxShift = 0;
        for (let i = 0; i < pts.length; i++) {
            const node = pts[i];
            const next = pts[Math.min(i + 1, pts.length - 1)];
            const prev = pts[Math.max(i - 1, 0)];
            const nodeBearing = bearingDeg(prev.lat, prev.lng, next.lat, next.lng);
            const candidates = [];
            for (const trip of trips) {
                let best = null, bestD = Infinity;
                for (const sp of trip.points) {
                    if (sp[2] > MAX_ACCURACY_M) continue;
                    if (angleDiff(sp[3] || 0, nodeBearing) > 60) continue; // 同方向
                    const d = haversineM(node.lat, node.lng, sp[0], sp[1]);
                    if (d < bestD) { bestD = d; best = sp; }
                }
                if (best && bestD <= 60) candidates.push({ lat: best[0], lng: best[1], acc: best[2] || 10, d: bestD });
            }
            if (candidates.length < MIN_TRIPS) continue;
            // 離群剔除：距中位中心 >25m 者剔除（偶發繞路/GPS飄移）
            const medLat0 = weightedMedian(candidates.map(c => ({ v: c.lat, w: 1 / Math.max(c.acc, 1) })));
            const medLng0 = weightedMedian(candidates.map(c => ({ v: c.lng, w: 1 / Math.max(c.acc, 1) })));
            const inliers = candidates.filter(c => haversineM(medLat0, medLng0, c.lat, c.lng) <= 25);
            if (inliers.length < MIN_TRIPS) continue;
            const w = c => 1 / Math.max(c.acc, 1);
            const newLat = weightedMedian(inliers.map(c => ({ v: c.lat, w: w(c) })));
            const newLng = weightedMedian(inliers.map(c => ({ v: c.lng, w: w(c) })));
            const shift = haversineM(node.lat, node.lng, newLat, newLng);
            corrected[i] = { lat: newLat, lng: newLng, shiftM: shift, matched: inliers.length };
            if (shift >= 3) shiftedCount++;
            if (shift > maxShift) maxShift = shift;
        }
        // 平滑：3~25m 拉正（鄰居平均平滑）；<3m 不動；>25m 不直接拉、標示建議替換區段
        const out = pts.map((p, i) => {
            const c = corrected[i];
            if (c.shiftM < 3 || c.shiftM > 25) return { ...p };
            const lo = corrected[Math.max(0, i - 1)], hi = corrected[Math.min(pts.length - 1, i + 1)];
            const useLo = lo.shiftM >= 3 && lo.shiftM <= 25, useHi = hi.shiftM >= 3 && hi.shiftM <= 25;
            const lat = (c.lat * 2 + (useLo ? lo.lat : c.lat) + (useHi ? hi.lat : c.lat)) / 4;
            const lng = (c.lng * 2 + (useLo ? lo.lng : c.lng) + (useHi ? hi.lng : c.lng)) / 4;
            return { ...p, lat, lng };
        });
        const replaceSegments = [];
        let segStart = -1;
        for (let i = 0; i <= pts.length; i++) {
            const big = i < pts.length && corrected[i].shiftM > 25;
            if (big && segStart < 0) segStart = i;
            if (!big && segStart >= 0) {
                if (i - segStart >= 3) replaceSegments.push({ startIdx: segStart, endIdx: i - 1 });
                segStart = -1;
            }
        }
        return { points: out, corrected, replaceSegments,
            stats: { trips: trips.length, shiftedCount, maxShiftM: Math.round(maxShift * 10) / 10 } };
    }

    // ---------- 瀏覽器端 ----------
    let session = null; // {routeId, routeVersion, totalPoints, collector, maxProgressIdx}
    function gasUrl() {
        return (typeof GAS_CLOUD_ROUTES_URL !== 'undefined') ? GAS_CLOUD_ROUTES_URL : null;
    }
    function deviceId() {
        try { return localStorage.getItem('deviceId') || localStorage.getItem('fleet_device_id') || 'unknown'; }
        catch (e) { return 'unknown'; }
    }
    function readJson(key, fallback) {
        try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v === null ? fallback : v; }
        catch (e) { return fallback; }
    }
    function writeJson(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }

    function postGas(payload) {
        const url = gasUrl();
        if (!url) return Promise.reject(new Error('no gas url'));
        return fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify(payload) }).then(r => r.json());
    }
    function flushQueue() {
        const queue = readJson(QUEUE_KEY, []);
        if (!queue.length || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        const item = queue[0];
        postGas(item).then(res => {
            if (res && res.ok) { writeJson(QUEUE_KEY, queue.slice(1)); flushQueue(); }
        }).catch(() => {});
    }
    function uploadSample(payload) {
        postGas(payload).then(res => {
            if (!res || !res.ok) writeJson(QUEUE_KEY, enqueue(readJson(QUEUE_KEY, []), payload));
        }).catch(() => writeJson(QUEUE_KEY, enqueue(readJson(QUEUE_KEY, []), payload)));
    }

    function resolveEffectiveLastIdx(route) {
        const lastIdx = Math.max(0, (route && Array.isArray(route.points) ? route.points.length : 1) - 1);
        try {
            if (typeof getInactiveDaySegmentsForRoute === 'function') {
                const inactiveSegs = getInactiveDaySegmentsForRoute(route);
                if (Array.isArray(inactiveSegs) && inactiveSegs.length > 0) {
                    for (let i = lastIdx; i >= 0; i--) {
                        const isInactive = inactiveSegs.some(seg => i >= seg.startIdx && i <= seg.endIdx);
                        if (!isInactive) return i;
                    }
                }
            }
        } catch (e) {}
        return lastIdx;
    }

    function start(route) {
        try {
            if (!route || !Array.isArray(route.points) || route.points.length < 10) { session = null; return; }
            session = {
                routeId: String(route.routeId || route.id),
                routeVersion: (typeof getRouteVersion === 'function') ? getRouteVersion(route) : (route.version || 1),
                totalPoints: route.points.length,
                effectiveLastIdx: resolveEffectiveLastIdx(route),
                collector: createCollector(),
                maxProgressIdx: 0
            };
            flushQueue();
        } catch (e) { session = null; }
    }
    function feed(fix) {
        if (!session) return;
        try {
            collectorFeed(session.collector, fix);
            if (typeof fix.progressIdx === 'number' && fix.progressIdx > session.maxProgressIdx) {
                session.maxProgressIdx = fix.progressIdx;
            }
        } catch (e) {}
    }
    function finish() {
        if (!session) return;
        const s = session; session = null;
        try {
            const denom = s.effectiveLastIdx > 0 ? s.effectiveLastIdx : (s.totalPoints - 1);
            const ratio = denom > 0 ? Math.min(1, s.maxProgressIdx / denom) : 0;
            if (!shouldUpload(ratio, s.collector.points.length)) return; // 不足捨棄，靜默
            uploadSample({ action: 'uploadCalibrationSample', routeId: s.routeId,
                routeVersion: s.routeVersion, deviceId: deviceId(), points: s.collector.points });
        } catch (e) {}
    }
    function cancel() { session = null; }

    // ---------- 管理者預覽 ----------
    function permLevel() {
        return (typeof getCurrentUserRoutePermission === 'function') ? getCurrentUserRoutePermission() : 0;
    }
    function fetchSamples(route) {
        const routeId = String(route.routeId || route.id);
        const routeVersion = (typeof getRouteVersion === 'function') ? getRouteVersion(route) : (route.version || 1);
        const cache = readJson(CACHE_KEY, {});
        const hit = cache[routeId];
        if (hit && hit.routeVersion !== routeVersion) { delete cache[routeId]; writeJson(CACHE_KEY, cache); }
        return postGas({ action: 'getCalibrationSamples', routeId, routeVersion })
            .then(res => {
                const samples = (res && res.ok && Array.isArray(res.samples)) ? res.samples : [];
                const c2 = readJson(CACHE_KEY, {});
                c2[routeId] = { routeVersion, samples, fetchedAt: Date.now() };
                writeJson(CACHE_KEY, c2);
                return samples;
            })
            .catch(() => (hit && hit.routeVersion === routeVersion) ? hit.samples : []);
    }
    let previewState = null;
    function clearPreviewLayers() {
        try {
            if (typeof map === 'undefined' || !map) return;
            ['calibration-new-line', 'calibration-old-line'].forEach(id => {
                if (map.getLayer(id)) map.removeLayer(id);
            });
            ['calibration-new', 'calibration-old'].forEach(id => {
                if (map.getSource(id)) map.removeSource(id);
            });
        } catch (e) {}
    }
    function drawPreview(route, result) {
        try {
            if (typeof map === 'undefined' || !map) return;
            clearPreviewLayers();
            const line = pts => ({ type: 'Feature', geometry: { type: 'LineString',
                coordinates: pts.map(p => [p.lng, p.lat]) } });
            map.addSource('calibration-old', { type: 'geojson', data: line(route.points) });
            map.addLayer({ id: 'calibration-old-line', type: 'line', source: 'calibration-old',
                paint: { 'line-color': '#9ca3af', 'line-width': 4, 'line-dasharray': [2, 2] } });
            map.addSource('calibration-new', { type: 'geojson', data: line(result.points) });
            map.addLayer({ id: 'calibration-new-line', type: 'line', source: 'calibration-new',
                paint: { 'line-color': '#16a34a', 'line-width': 4 } });
        } catch (e) {}
    }
    function closePreview() {
        clearPreviewLayers(); previewState = null;
        document.getElementById('calibrationPreviewModal')?.remove();
    }
    function persistRoutes() {
        try {
            if (typeof localforage !== 'undefined') localforage.setItem('yinggeCleanRoutes_v2', savedRoutes).catch(() => {});
        } catch (e) {}
    }
    function openPreview(route, routeIdx, samples) {
        const result = computeConsensus(route.points, samples);
        previewState = { route, routeIdx, result };
        drawPreview(route, result);
        document.getElementById('calibrationPreviewModal')?.remove();
        const segText = result.replaceSegments.length
            ? `<div class="text-amber-700 font-bold">⚠️ ${result.replaceSegments.length} 段連續大偏移（&gt;25m，疑似長期改道），已標示為建議替換區段，未自動拉正，請人工確認。</div>` : '';
        const modal = document.createElement('div');
        modal.id = 'calibrationPreviewModal';
        modal.className = 'pointer-events-auto fixed inset-x-3 bottom-3 z-[9999] bg-white rounded-2xl shadow-2xl border-2 border-emerald-300 p-4 text-sm';
        modal.innerHTML = `
            <div class="font-black text-base mb-1">✨ 共識校準預覽（已蒐集 ${result.stats.trips} 趟）</div>
            <div class="text-gray-600 mb-1">灰色虛線＝舊路線，綠色＝共識修正線。共 ${result.stats.shiftedCount} 個節點一致偏移 3~25m 將平滑拉正，最大偏移 ${result.stats.maxShiftM}m。音樂點、提醒、照片、停靠排程全部保留。</div>
            ${segText}
            <div class="flex gap-2 mt-3">
                <button id="calApplyBtn" class="flex-1 bg-emerald-600 text-white font-black py-2.5 rounded-xl active:scale-95">一鍵套用至本機路線</button>
                <button id="calRestoreBtn" class="flex-1 bg-gray-100 text-gray-700 font-black py-2.5 rounded-xl active:scale-95">還原</button>
                <button id="calCloseBtn" class="flex-1 bg-gray-100 text-gray-700 font-black py-2.5 rounded-xl active:scale-95">關閉</button>
            </div>
            <div class="text-[11px] text-gray-400 mt-2">套用後請依原本流程上傳待審區／雲端，不會自動上傳。</div>`;
        document.body.appendChild(modal);
        modal.querySelector('#calCloseBtn').onclick = closePreview;
        modal.querySelector('#calApplyBtn').onclick = () => {
            writeJson(BACKUP_KEY, { routeId: String(route.routeId || route.id),
                points: JSON.parse(JSON.stringify(route.points)) });
            route.points = result.points;
            route.hasLocalEdit = true;
            route.updatedAt = Date.now();
            persistRoutes();
            closePreview();
            if (typeof window.openRouteDetail === 'function') window.openRouteDetail(routeIdx, true);
            if (typeof renderHistoryList === 'function') renderHistoryList();
        };
        modal.querySelector('#calRestoreBtn').onclick = () => {
            const bak = readJson(BACKUP_KEY, null);
            if (bak && bak.routeId === String(route.routeId || route.id) && Array.isArray(bak.points)) {
                route.points = bak.points;
                route.hasLocalEdit = true;
                route.updatedAt = Date.now();
                persistRoutes();
                if (typeof window.openRouteDetail === 'function') window.openRouteDetail(routeIdx, true);
            }
            closePreview();
        };
    }
    // 路線詳情開啟時呼叫：權限>=1 才查樣本，>=3趟且有一致偏移才顯示按鈕
    function checkRouteDetail(route, routeIdx) {
        try {
            closePreview();
            document.getElementById('calibrationCheckBtn')?.remove();
            if (!route || permLevel() < 1) return;
            fetchSamples(route).then(samples => {
                if (!samples || samples.length < MIN_TRIPS) return;
                const result = computeConsensus(route.points, samples);
                if (result.stats.shiftedCount === 0 && result.replaceSegments.length === 0) return;
                const host = document.getElementById('routeDetailUI');
                if (!host || document.getElementById('calibrationCheckBtn')) return;
                const btn = document.createElement('button');
                btn.id = 'calibrationCheckBtn';
                btn.className = 'pointer-events-auto absolute -top-11 left-1/2 -translate-x-1/2 bg-emerald-600 text-white text-xs font-black px-3 py-2 rounded-full shadow-lg active:scale-95 whitespace-nowrap z-[9998]';
                btn.textContent = `✨ 可校準（已蒐集 ${samples.length} 趟）`;
                btn.onclick = () => openPreview(route, routeIdx, samples);
                host.appendChild(btn);
            }).catch(() => {});
        } catch (e) {}
    }

    if (typeof window !== 'undefined') {
        window.Calibration = { start, feed, finish, cancel, checkRouteDetail, closePreview, flushQueue };
        window.addEventListener('online', flushQueue);
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { haversineM, bearingDeg, createCollector, collectorFeed,
            shouldUpload, enqueue, weightedMedian, computeConsensus,
            MAX_ACCURACY_M, DOWNSAMPLE_M, MIN_TRIPS };
    }
})();
