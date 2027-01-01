// ==========================================
// [Module 4/10] src/navigation.js
// 模擬重播引擎、Pro Max 實戰導航引擎、OLED 純黑省電模式、導航中快速語音標記與路線匯出/匯入
// ==========================================

// --- 6. 模擬重播引擎 ---
let animFrameId = null, isPlaying = false, playProgress = 0, lastFrameTime = 0;
let replayVoiceEvents = [];
let replayCumMeters = [];
let replayInactiveDayEdgeMask = null;
let replayPrecomputedTurns = [];
let replayTriggeredTurnIndices = new Set();
let replayLastAnnouncedRoadName = '';
const speedOptions = [1, 2, 4, 6];
let speedMultiplier = 1;

function syncReplayVoiceRate() {
    if (!window.VoiceQueue || typeof window.VoiceQueue.setRateOverride !== 'function') return;
    if (!isReplaying || !isPlaying) {
        window.VoiceQueue.clearRateOverride();
        return;
    }
    const baseRate = clampNum(systemNavConfig.voiceRate, 0.8, 1.5, DEFAULT_SYSTEM_CONFIG.voiceRate);
    if (speedMultiplier <= 1) {
        window.VoiceQueue.clearRateOverride();
    } else {
        const scaledRate = Math.min(3.0, Number((baseRate * speedMultiplier).toFixed(2)));
        window.VoiceQueue.setRateOverride(scaledRate);
    }
}

function restoreReplayVoiceRate() {
    if (window.VoiceQueue && typeof window.VoiceQueue.clearRateOverride === 'function') {
        window.VoiceQueue.clearRateOverride();
    }
}

function resetReplayTurnsState(pts, startTrackIdx = 0) {
    replayTriggeredTurnIndices.clear();
    replayLastAnnouncedRoadName = '';
    if (!Array.isArray(replayPrecomputedTurns) || replayPrecomputedTurns.length === 0) return;
    const safeStartIdx = Math.max(0, Math.floor(startTrackIdx || 0));
    replayPrecomputedTurns.forEach(t => {
        const isInInactiveBranch = Boolean(
            replayInactiveDayEdgeMask &&
            (replayInactiveDayEdgeMask[t.turnIdx] === 1 || replayInactiveDayEdgeMask[t.afterIdx] === 1)
        );
        if (isInInactiveBranch || t.turnIdx < safeStartIdx) {
            t.announced = true;
            replayTriggeredTurnIndices.add(t.turnIdx);
        } else {
            t.announced = false;
        }
    });
}

// 複用遵循導航之轉向預報／路名查詢邏輯，於重播複習期間同步顯示轉向箭頭＋路名並語音播報
function evaluateReplayTurnsAndRoadName({ pts, cumMeters, currentTrackIndex, lng, lat, heading }) {
    if (!isReplaying || !isPlaying || !Array.isArray(replayPrecomputedTurns) || replayPrecomputedTurns.length === 0) return;
    const currentAlongM = (Array.isArray(cumMeters) && cumMeters.length === pts.length)
        ? (cumMeters[currentTrackIndex] || 0)
        : 0;
    const prefetchRangeM = Math.min(200, 130 + (speedMultiplier - 1) * 15);
    const dynamicTurnTriggerM = Math.min(95, Math.max(48, 50 + (speedMultiplier - 1) * 8));

    for (let tIdx = 0; tIdx < replayPrecomputedTurns.length; tIdx++) {
        const turnItem = replayPrecomputedTurns[tIdx];
        if (turnItem.announced || replayTriggeredTurnIndices.has(turnItem.turnIdx)) continue;

        const alongToTurnM = turnItem.turnDistM - currentAlongM;
        if (currentTrackIndex > turnItem.turnIdx + 2 || alongToTurnM < -8) {
            turnItem.announced = true;
            replayTriggeredTurnIndices.add(turnItem.turnIdx);
            continue;
        }

        if (!turnItem.roadName && !turnItem.prefetching && alongToTurnM <= prefetchRangeM && alongToTurnM >= 0) {
            turnItem.roadName = lookupRoadNameFromMapOrPoint(pts, turnItem.afterIdx, turnItem.outBearing);
            if (!turnItem.roadName) {
                turnItem.prefetching = true;
                fetchTurnTargetRoadNameAsync(turnItem.sampleLng, turnItem.sampleLat, turnItem.outBearing)
                    .then(resolvedName => {
                        if (resolvedName && !turnItem.roadName) {
                            turnItem.roadName = resolvedName;
                        }
                    })
                    .catch(() => {});
            }
        }

        const cornerPt = pts[turnItem.turnIdx];
        const directToCornerM = cornerPt
            ? getDistanceKm(lng, lat, cornerPt.lng, cornerPt.lat) * 1000
            : alongToTurnM;
        const effectiveDistToTurnM = Math.min(alongToTurnM, directToCornerM);

        if (alongToTurnM <= (dynamicTurnTriggerM + 12) && effectiveDistToTurnM <= dynamicTurnTriggerM && effectiveDistToTurnM >= 0) {
            turnItem.announced = true;
            for (let k = Math.max(0, turnItem.turnIdx - 4); k <= Math.min(pts.length - 1, turnItem.afterIdx + 2); k++) {
                replayTriggeredTurnIndices.add(k);
            }

            const displayDistM = Math.max(10, Math.round(effectiveDistToTurnM / 5) * 5);
            if (turnItem.isUTurn) {
                showNavAlert(turnItem.iconHtml, {
                    isTurnBanner: true,
                    isUTurn: true,
                    uturnDir: turnItem.dir,
                    arrowSymbol: turnItem.dir === 'uturn-right' ? '↷' : '↶',
                    actionLabel: '準備迴轉',
                    roadName: '',
                    distText: `${displayDistM}m`
                }, 'bg-amber-600');
                if (speedMultiplier >= 2 && window.VoiceQueue && (window.VoiceQueue.queue.length > 0 || window.VoiceQueue.isSpeaking)) {
                    window.VoiceQueue.clear();
                }
                syncReplayVoiceRate();
                speakText('前方準備迴轉');
                break;
            }

            if (!turnItem.roadName) {
                turnItem.roadName = lookupRoadNameFromMapOrPoint(pts, turnItem.afterIdx, turnItem.outBearing);
            }
            const cleanRoad = sanitizeDetectedRoadName(turnItem.roadName);
            const currentRoadNow = sanitizeDetectedRoadName(
                lookupRoadNameFromMapOrPoint(pts, Math.max(0, currentTrackIndex), heading)
            );
            const displayRoadName = (cleanRoad && cleanRoad !== currentRoadNow) ? cleanRoad : '';
            const voiceRoadName = (cleanRoad && cleanRoad !== replayLastAnnouncedRoadName) ? cleanRoad : '';
            if (cleanRoad) replayLastAnnouncedRoadName = cleanRoad;

            const voiceMsg = voiceRoadName
                ? `前方${turnItem.actionZh}進${voiceRoadName}`
                : `前方${turnItem.actionZh}`;
            const arrowSymbol = turnItem.dir === 'right' ? '↱' : '↰';

            showNavAlert(turnItem.iconHtml, {
                isTurnBanner: true,
                arrowSymbol,
                roadName: displayRoadName,
                distText: `${displayDistM}m`
            }, 'bg-blue-600');

            // 高倍速重播防語音排隊積壓：先清除舊排隊語音，確保立即播報當前路口
            if (speedMultiplier >= 2 && window.VoiceQueue && (window.VoiceQueue.queue.length > 0 || window.VoiceQueue.isSpeaking)) {
                window.VoiceQueue.clear();
            }
            syncReplayVoiceRate();
            speakText(voiceMsg);
            break;
        }

        if (alongToTurnM > prefetchRangeM + 10) break;
    }
}

function skipReplayInactiveProgress(rawProgress, maxIdx, inactiveMask) {
    const clamped = Math.min(Math.max(rawProgress, 0), maxIdx);
    if (!inactiveMask || inactiveMask.length <= 1 || clamped >= maxIdx) return clamped;
    let idx = Math.floor(clamped);
    if (idx < maxIdx && inactiveMask[idx + 1] === 1) {
        let nextIdx = idx + 1;
        while (nextIdx < maxIdx && inactiveMask[nextIdx + 1] === 1) {
            nextIdx++;
        }
        return nextIdx;
    }
    return clamped;
}

// ==========================================
// 🎮 左側遊戲化垂直路線進度條（Route Progress HUD，預設關閉，僅一般清運遵循導航／路線重播顯示）
// ==========================================
const STORAGE_KEY_ROUTE_PROGRESS_HUD = 'yingge_route_progress_hud_enabled_v1';
const ROUTE_PROGRESS_HUD_THROTTLE_MS = 1500;   // 最多每 1.5 秒更新一次 DOM
const ROUTE_PROGRESS_HUD_MIN_DELTA_PCT = 0.5;  // 進度百分比變化超過 0.5% 才寫入 DOM

let routeProgressHudEls = null;
let routeProgressHudTickEls = [];
let routeProgressHudActiveRoute = null;
let routeProgressHudLastKnownIdx = 0;
let routeProgressHudLastKnownTotal = 0;
let routeProgressHudLastRenderAt = 0;
let routeProgressHudLastRenderedPct = -1;
let routeProgressHudLastRenderedIntPct = -1;
let routeProgressHudTrackHeightPx = 180;

function isRouteProgressHudEnabled() {
    try {
        return localStorage.getItem(STORAGE_KEY_ROUTE_PROGRESS_HUD) === 'true';
    } catch (e) {
        return false;
    }
}

function setRouteProgressHudEnabled(enabled) {
    const next = Boolean(enabled);
    try {
        localStorage.setItem(STORAGE_KEY_ROUTE_PROGRESS_HUD, next ? 'true' : 'false');
    } catch (e) {}

    if (!next) {
        if (routeProgressHudEls && routeProgressHudEls.root) {
            routeProgressHudEls.root.classList.add('hidden');
            if (routeProgressHudEls.ticksEl) routeProgressHudEls.ticksEl.innerHTML = '';
        }
        routeProgressHudTickEls = [];
        routeProgressHudLastRenderAt = 0;
        routeProgressHudLastRenderedPct = -1;
        routeProgressHudLastRenderedIntPct = -1;
    } else if (routeProgressHudActiveRoute && !window.isFurnitureNavOrReplayActive) {
        showRouteProgressHud(routeProgressHudActiveRoute);
        updateRouteProgressHud(routeProgressHudLastKnownIdx, routeProgressHudLastKnownTotal, { force: true });
    }

    if (typeof renderMapLayerMenuOptions === 'function') {
        renderMapLayerMenuOptions();
    }
}

function toggleRouteProgressHudEnabled() {
    setRouteProgressHudEnabled(!isRouteProgressHudEnabled());
}

window.RouteProgressHud = {
    isEnabled: isRouteProgressHudEnabled,
    setEnabled: setRouteProgressHudEnabled,
    toggle: toggleRouteProgressHudEnabled
};

function measureRouteProgressHudTrackHeight() {
    if (!routeProgressHudEls || !routeProgressHudEls.trackWrapEl) return routeProgressHudTrackHeightPx;
    const h = routeProgressHudEls.trackWrapEl.clientHeight;
    if (h > 20) routeProgressHudTrackHeightPx = h;
    return routeProgressHudTrackHeightPx;
}

window.addEventListener('resize', () => {
    if (!routeProgressHudEls || !routeProgressHudEls.root || routeProgressHudEls.root.classList.contains('hidden')) return;
    measureRouteProgressHudTrackHeight();
    updateRouteProgressHud(routeProgressHudLastKnownIdx, routeProgressHudLastKnownTotal, { force: true });
});

function getOrCreateRouteProgressHud() {
    if (routeProgressHudEls && routeProgressHudEls.root?.isConnected) {
        return routeProgressHudEls;
    }
    const root = document.createElement('div');
    root.id = 'routeProgressHud';
    root.className = 'route-progress-hud hidden';
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML = `
        <div class="route-progress-hud-top">
            <span class="route-progress-hud-flag">🏁</span>
            <span class="route-progress-hud-pct">0%</span>
        </div>
        <div class="route-progress-hud-track-wrap">
            <div class="route-progress-hud-track">
                <div class="route-progress-hud-fill"></div>
            </div>
            <div class="route-progress-hud-ticks"></div>
            <div class="route-progress-hud-cursor">🚛</div>
        </div>
        <div class="route-progress-hud-start">S</div>
    `;
    document.body.appendChild(root);
    routeProgressHudEls = {
        root,
        pctEl: root.querySelector('.route-progress-hud-pct'),
        trackWrapEl: root.querySelector('.route-progress-hud-track-wrap'),
        fillEl: root.querySelector('.route-progress-hud-fill'),
        ticksEl: root.querySelector('.route-progress-hud-ticks'),
        cursorEl: root.querySelector('.route-progress-hud-cursor')
    };
    return routeProgressHudEls;
}

function showRouteProgressHud(route) {
    if (!route || !Array.isArray(route.points) || route.points.length < 2) return;
    routeProgressHudActiveRoute = route;
    routeProgressHudLastKnownIdx = 0;
    routeProgressHudLastKnownTotal = route.points.length;

    // 預設關閉狀態下不建立／不顯示 HUD 且不執行刻度計算，降低舊款手機負擔與耗電
    if (!isRouteProgressHudEnabled()) {
        if (routeProgressHudEls && routeProgressHudEls.root) {
            routeProgressHudEls.root.classList.add('hidden');
        }
        return;
    }

    const hud = getOrCreateRouteProgressHud();
    const totalPts = route.points.length;
    const denom = Math.max(1, totalPts - 1);

    // 萃取時刻站牌與注意／音樂提醒的關卡刻度點（依路線點索引比例定位）
    const milestones = [];
    route.points.forEach((p, idx) => {
        if (p && p.is_stop) {
            milestones.push({ ratio: Math.min(1, Math.max(0, idx / denom)), kind: 'stop' });
        }
    });
    (route.events || []).forEach(ev => {
        if (!ev || (ev.type !== 'alert' && ev.type !== 'on' && ev.type !== 'off')) return;
        let ptIdx = -1;
        if (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < totalPts) {
            ptIdx = ev.pointIndex;
        } else if (typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < totalPts) {
            ptIdx = ev.ptIdx;
        } else {
            let bestD = Infinity;
            for (let i = 0; i < totalPts; i++) {
                const d = getDistanceKm(ev.lng, ev.lat, route.points[i].lng, route.points[i].lat);
                if (d < bestD) { bestD = d; ptIdx = i; }
            }
        }
        if (ptIdx >= 0) {
            milestones.push({
                ratio: Math.min(1, Math.max(0, ptIdx / denom)),
                kind: ev.type === 'alert' ? 'alert' : 'music'
            });
        }
    });
    milestones.sort((a, b) => a.ratio - b.ratio);

    hud.ticksEl.innerHTML = '';
    routeProgressHudTickEls = [];
    let lastRatio = -1;
    for (let i = 0; i < milestones.length; i++) {
        const ms = milestones[i];
        if (ms.ratio <= 0.02 || ms.ratio >= 0.98) continue;
        // 若刻度間距過近（< 1.8%），優先保留站牌或警示點，避免視覺堆疊雜亂
        if (lastRatio >= 0 && (ms.ratio - lastRatio) < 0.018 && ms.kind === 'music') continue;
        lastRatio = ms.ratio;
        const tick = document.createElement('div');
        tick.className = `route-progress-hud-tick${ms.kind === 'stop' ? ' is-stop' : (ms.kind === 'alert' ? ' is-alert' : '')}`;
        tick.style.bottom = `${(ms.ratio * 100).toFixed(2)}%`;
        tick.dataset.ratio = String(ms.ratio);
        hud.ticksEl.appendChild(tick);
        routeProgressHudTickEls.push({ el: tick, ratio: ms.ratio, passed: false });
    }

    routeProgressHudLastRenderAt = 0;
    routeProgressHudLastRenderedPct = -1;
    routeProgressHudLastRenderedIntPct = -1;
    hud.root.classList.remove('hidden');
    measureRouteProgressHudTrackHeight();
    updateRouteProgressHud(0, totalPts, { force: true });
}

function updateRouteProgressHud(currentIdx, totalPoints, options = {}) {
    routeProgressHudLastKnownIdx = Number(currentIdx) || 0;
    routeProgressHudLastKnownTotal = Number(totalPoints) || 0;
    if (!isRouteProgressHudEnabled()) return;
    if (!routeProgressHudEls || !routeProgressHudEls.root || routeProgressHudEls.root.classList.contains('hidden')) return;

    const force = Boolean(options && options.force);
    const denom = Math.max(1, (totalPoints || 2) - 1);
    const ratio = Math.min(1, Math.max(0, routeProgressHudLastKnownIdx / denom));
    const pct = ratio * 100;
    const now = Date.now();

    // 節流降頻：最多每 1.5 秒更新一次，且進度百分比變化超過 0.5% 才寫入 DOM（避免細微跳動觸發重繪）
    if (!force) {
        if (routeProgressHudLastRenderAt > 0 && (now - routeProgressHudLastRenderAt) < ROUTE_PROGRESS_HUD_THROTTLE_MS) {
            return;
        }
        if (routeProgressHudLastRenderedPct >= 0 && Math.abs(pct - routeProgressHudLastRenderedPct) <= ROUTE_PROGRESS_HUD_MIN_DELTA_PCT) {
            return;
        }
    }

    routeProgressHudLastRenderAt = now;
    routeProgressHudLastRenderedPct = pct;

    // 使用純 GPU 合成屬性（scaleY / translate3d）更新填充與小車游標，避免觸發瀏覽器重排（Reflow）
    const trackH = routeProgressHudTrackHeightPx || measureRouteProgressHudTrackHeight();
    const cursorOffsetY = -(ratio * trackH);
    routeProgressHudEls.fillEl.style.transform = `scaleY(${ratio.toFixed(4)})`;
    routeProgressHudEls.cursorEl.style.transform = `translate3d(-50%, ${cursorOffsetY.toFixed(1)}px, 0)`;

    const roundedPct = Math.round(pct);
    if (roundedPct !== routeProgressHudLastRenderedIntPct) {
        routeProgressHudLastRenderedIntPct = roundedPct;
        routeProgressHudEls.pctEl.textContent = `${roundedPct}%`;
    }

    for (let i = 0; i < routeProgressHudTickEls.length; i++) {
        const item = routeProgressHudTickEls[i];
        const passed = ratio >= item.ratio;
        if (item.passed !== passed) {
            item.passed = passed;
            item.el.classList.toggle('is-passed', passed);
        }
    }
}

function hideRouteProgressHud() {
    routeProgressHudActiveRoute = null;
    routeProgressHudLastKnownIdx = 0;
    routeProgressHudLastKnownTotal = 0;
    routeProgressHudLastRenderAt = 0;
    routeProgressHudLastRenderedPct = -1;
    routeProgressHudLastRenderedIntPct = -1;
    if (!routeProgressHudEls || !routeProgressHudEls.root) return;
    routeProgressHudEls.root.classList.add('hidden');
    if (routeProgressHudEls.ticksEl) routeProgressHudEls.ticksEl.innerHTML = '';
    routeProgressHudTickEls = [];
}

function getActivePlaybackOrFollowRoute() {
    if (window.isFurnitureNavOrReplayActive && window.activeFurnitureSyntheticRoute) {
        return window.activeFurnitureSyntheticRoute;
    }
    return savedRoutes[selectedRouteIdx];
}

const playbackSlider = document.getElementById('playbackSlider');
const playPauseBtn = document.getElementById('playPauseBtn');
const speedToggleBtn = document.getElementById('speedToggleBtn');

document.getElementById('startReplayBtn').onclick = () => {
    const route = getActivePlaybackOrFollowRoute();
    if (!route || !route.points || route.points.length < 2) return;

    stopSmoothPlayback();

    // 🛡️ 進入「重播複習」模式：開啟 isReplaying 鎖定車輛控制權，徹底隔離真實 GPS 定位回呼與補間動畫
    isReplaying = true;
    window.isReplaying = true;
    if (vehicleAnimFrameId !== null) {
        cancelAnimationFrame(vehicleAnimFrameId);
        vehicleAnimFrameId = null;
    }

    document.getElementById('routeDetailUI').classList.add('hidden');
    if (window.isFurnitureNavOrReplayActive) {
        document.getElementById('furnitureModeUI')?.classList.add('hidden');
        document.getElementById('furnitureLeftConnectControls')?.classList.add('hidden');
        document.getElementById('topBackBtn')?.classList.add('hidden');
    }
    document.getElementById('playbackUI').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = window.isFurnitureNavOrReplayActive ? '🛋️ 家具路線播放' : '路線重播複習';
    document.getElementById('playbackTitle').innerText = route.name;
    speedToggleBtn.innerText = `${speedMultiplier}x`;

    // 初始化累積里程與語音標記事件，重置所有 played / prePlayed 狀態
    replayCumMeters = buildCumulativeRouteMeters(route.points);
    replayVoiceEvents = prepareVoiceMarkerEvents(route, !window.isFurnitureNavOrReplayActive);
    replayInactiveDayEdgeMask = (!window.isFurnitureNavOrReplayActive && typeof buildInactiveDayEdgeMaskForRoute === 'function')
        ? buildInactiveDayEdgeMaskForRoute(route)
        : null;
    replayPrecomputedTurns = precomputeFollowRouteTurns(route.points, replayCumMeters);
    if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();

    const replayMaxIdx = route.points.length - 1;
    let chainEntryNodeIdx = 0;
    if (window.pendingAutoChainStart && String(window.pendingAutoChainStart.routeId) === String(route.id)) {
        chainEntryNodeIdx = Math.min(Math.max(0, Number(window.pendingAutoChainStart.entryNodeIdx) || 0), Math.max(0, replayMaxIdx - 1));
        window.pendingAutoChainStart = null;
    } else {
        window.pendingAutoChainStart = null;
        window.autoChainVisitedRouteIds?.clear();
    }
    const initialReplayProgress = skipReplayInactiveProgress(chainEntryNodeIdx, replayMaxIdx, replayInactiveDayEdgeMask);
    const initialReplayIdx = Math.floor(initialReplayProgress);
    if (initialReplayIdx > 0 && Array.isArray(replayVoiceEvents)) {
        replayVoiceEvents.forEach(ev => {
            if (typeof ev.ptIdx === 'number' && ev.ptIdx < initialReplayIdx) {
                ev.played = true;
                ev.prePlayed = true;
                if (ev.sourceEvent) {
                    ev.sourceEvent.played = true;
                    ev.sourceEvent.prePlayed = true;
                }
            }
        });
    }
    resetReplayTurnsState(route.points, initialReplayIdx);

    // 初始狀態：若起點即為今日免進支線，自動從第一個今日有效節點開始
    updateProgressRouteLayers(route.points, initialReplayIdx, null, 0);
    if (window.isFurnitureNavOrReplayActive) {
        hideRouteProgressHud();
        if (typeof renderAllFurnitureMapElements === 'function') renderAllFurnitureMapElements();
    } else {
        renderRouteMarkers(route);
        showRouteProgressHud(route);
    }

    playProgress = initialReplayProgress; playbackSlider.max = replayMaxIdx * 100; playbackSlider.value = Math.round(playProgress * 100);
    setCameraFollow(true);

    const startPt = route.points[initialReplayIdx] || route.points[0];
    lastKnownLngLat = [startPt.lng, startPt.lat];
    currentHeading = getRouteSegmentBearing(route.points, initialReplayIdx);
    vehicleVisualLngLat = [...lastKnownLngLat];
    vehicleVisualHeading = currentHeading;
    if (vehicleMarker) {
        vehicleMarker.setLngLat(lastKnownLngLat);
    }
    const targetBearing = isHeadingUpMode ? currentHeading : 0;
    map.jumpTo({
        center: lastKnownLngLat,
        zoom: 17.5,
        bearing: targetBearing,
        offset: [0, 100]
    });
    window.syncCarHeading?.(currentHeading, map.getBearing());

    startSmoothPlayback();
};

function renderInterpolatedStep(floatIdx, forceLayerUpdate = false) {
    const route = getActivePlaybackOrFollowRoute();
    if (!route || !route.points || route.points.length < 2) return;
    const pts = route.points;
    const maxIdx = pts.length - 1;
    const clamped = Math.min(Math.max(floatIdx, 0), maxIdx);
    const currentTrackIndex = Math.min(Math.floor(clamped), maxIdx);
    const frac = clamped - currentTrackIndex;

    const p1 = pts[currentTrackIndex], p2 = pts[Math.min(currentTrackIndex + 1, maxIdx)];
    if (!p1 || !p2) return;
    const curLng = p1.lng + (p2.lng - p1.lng) * frac;
    const curLat = p1.lat + (p2.lat - p1.lat) * frac;
    lastKnownLngLat = [curLng, curLat];

    // 同步計算目前點位到下一個有效點位的方位角（Bearing），即時更新黃色垃圾車的車頭旋轉角度
    const segDistM = getDistanceKm(p1.lng, p1.lat, p2.lng, p2.lat) * 1000;
    if (currentTrackIndex < maxIdx && segDistM >= 0.05) {
        currentHeading = getBearing(p1.lng, p1.lat, p2.lng, p2.lat);
    } else {
        currentHeading = getRouteSegmentBearing(pts, currentTrackIndex);
    }

    // 確保任何殘留的真實 GPS 補間動畫不會干擾重播車輛
    if (vehicleAnimFrameId !== null) {
        cancelAnimationFrame(vehicleAnimFrameId);
        vehicleAnimFrameId = null;
    }
    vehicleVisualLngLat = [curLng, curLat];
    vehicleVisualHeading = currentHeading;
    if (vehicleMarker) {
        vehicleMarker.setLngLat([curLng, curLat]);
    }

    // 👾 動態軌跡變色（小精靈吃路線）：0 ~ currentTrackIndex 為半透明淺灰，currentTrackIndex ~ 終點維持原色高亮
    updateProgressRouteLayers(
        pts,
        currentTrackIndex,
        { lng: curLng, lat: curLat, musicActive: p2.musicActive },
        forceLayerUpdate ? 0 : 40
    );
    if (!window.isFurnitureNavOrReplayActive) {
        updateRouteProgressHud(clamped, pts.length);
    }

    const badge = document.getElementById('replayMusicBadge');
    if (window.isFurnitureNavOrReplayActive) {
        badge.className = "bg-violet-600 text-white text-xs font-extrabold px-4 py-1.5 rounded-full shadow-lg pointer-events-auto";
        badge.innerText = `🛋️ 家具清運路線播放中（共 ${(furnitureActiveData?.pins?.length || 0)} 站）`;
    } else if (p2.musicActive) {
        badge.className = "bg-green-600 text-white text-xs font-extrabold px-4 py-1.5 rounded-full shadow-lg pointer-events-auto";
        badge.innerText = "🎵 目前路段：播放回收音樂中";
    } else {
        badge.className = "bg-gray-800/90 text-white text-xs font-extrabold px-4 py-1.5 rounded-full shadow-lg pointer-events-auto";
        badge.innerText = "🔇 目前路段：音樂已關閉 (中斷移動)";
    }

    // 🔊 綁定路線進度的雙層語音預警（100m 預告 + 45m 確認 + 方向 ±30° + played 鎖定）
    evaluateVoiceMarkersWithProgress({
        events: replayVoiceEvents,
        pts,
        cumMeters: replayCumMeters,
        currentTrackIndex,
        lng: curLng,
        lat: curLat,
        vehicleBearing: currentHeading,
        onTriggerWake: false
    });
    // ↱/↰ 重播複習同步複用遵循導航左右轉預報與路名語音播報（依倍速調整語速）
    evaluateReplayTurnsAndRoadName({
        pts,
        cumMeters: replayCumMeters,
        currentTrackIndex,
        lng: curLng,
        lat: curLat,
        heading: currentHeading
    });
    if (typeof updatePassedRouteReminders === 'function') {
        updatePassedRouteReminders({
            events: replayVoiceEvents,
            pts,
            cumMeters: replayCumMeters,
            currentTrackIndex,
            lng: curLng,
            lat: curLat
        });
    }

    const allowReplayFollow = (typeof canAutoPullBack === 'function') ? canAutoPullBack() : isFollowingCamera;
    if (allowReplayFollow && !isTemporarilyPanning) {
        map.jumpTo({
            center: [curLng, curLat],
            bearing: isHeadingUpMode ? currentHeading : 0,
            offset: [0, 100]
        });
    }
    window.syncCarHeading?.(currentHeading, map.getBearing());
}

function playbackLoop(timestamp) {
    if (!isPlaying) return;
    const route = getActivePlaybackOrFollowRoute();
    if (!route || !route.points || route.points.length < 2) { stopSmoothPlayback(); return; }
    if (!lastFrameTime) lastFrameTime = timestamp;
    const deltaSec = Math.min(Math.max((timestamp - lastFrameTime) / 1000, 0), 0.1);
    lastFrameTime = timestamp;

    const maxIdx = route.points.length - 1;
    playProgress += deltaSec * 2.5 * speedMultiplier;

    // 重播自動跳過「今日免進（非當日執行）」支線區段，直接銜接至下一個今日會走的有效節點
    let didSkipInactiveBranch = false;
    if (replayInactiveDayEdgeMask && playProgress < maxIdx) {
        const skipped = skipReplayInactiveProgress(playProgress, maxIdx, replayInactiveDayEdgeMask);
        if (skipped > playProgress) {
            playProgress = skipped;
            didSkipInactiveBranch = true;
        }
    }

    if (playProgress >= maxIdx) {
        playProgress = maxIdx; renderInterpolatedStep(playProgress, true);
        playbackSlider.value = Math.round(playProgress * 100);
        stopSmoothPlayback();
        // 🔗 自主星期自動接續下一段路線（重播複習）
        const replayChainPlan = (!window.isFurnitureNavOrReplayActive && typeof getActiveAutoChainPlanForRoute === 'function')
            ? getActiveAutoChainPlanForRoute(route)
            : null;
        if (replayChainPlan && !window.autoChainVisitedRouteIds?.has(String(replayChainPlan.targetRoute.id))) {
            window.autoChainVisitedRouteIds?.add(String(route.id));
            speakText('本段完成，自動接續下一段');
            const entrySuffix = replayChainPlan.entryNodeIdx > 0 ? `（自 ${replayChainPlan.entryLabel} 切入）` : '';
            showNavAlert('🔗', `本段完成，自動接續：${replayChainPlan.targetRoute.name}${entrySuffix}`, 'bg-indigo-600');
            selectedRouteIdx = replayChainPlan.targetIdx;
            window.pendingAutoChainStart = {
                routeId: replayChainPlan.targetRoute.id,
                entryNodeIdx: replayChainPlan.entryNodeIdx,
                entryLabel: replayChainPlan.entryLabel,
                fromChain: true
            };
            setTimeout(() => {
                if (!document.getElementById('playbackUI')?.classList.contains('hidden')) {
                    document.getElementById('startReplayBtn')?.click();
                }
            }, 900);
            return;
        }
        playPauseBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i>';
        return;
    }

    renderInterpolatedStep(playProgress, didSkipInactiveBranch);
    playbackSlider.value = Math.round(playProgress * 100);
    animFrameId = requestAnimationFrame(playbackLoop);
}

function startSmoothPlayback() {
    // 單一實例保護：啟動前先清除舊的動畫計時器
    if (animFrameId !== null) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
    }
    isReplaying = true;
    window.isReplaying = true;
    const route = getActivePlaybackOrFollowRoute();
    if (route && playProgress >= route.points.length - 1) {
        playProgress = skipReplayInactiveProgress(0, route.points.length - 1, replayInactiveDayEdgeMask);
        replayVoiceEvents.forEach(ev => {
            ev.played = false;
            ev.prePlayed = false;
            if (ev.sourceEvent) {
                ev.sourceEvent.played = false;
                ev.sourceEvent.prePlayed = false;
            }
        });
        if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();
        resetReplayTurnsState(route.points, Math.floor(playProgress));
        if (!window.isFurnitureNavOrReplayActive) updateRouteProgressHud(playProgress, route.points.length);
    }
    isPlaying = true; lastFrameTime = 0;
    syncReplayVoiceRate();
    if (typeof window.setMyVehicleMovingState === 'function') window.setMyVehicleMovingState(true);
    playPauseBtn.innerHTML = '<i class="fa-solid fa-pause"></i>';
    animFrameId = requestAnimationFrame(playbackLoop);
}

function stopSmoothPlayback() {
    isPlaying = false;
    restoreReplayVoiceRate();
    if (typeof window.setMyVehicleMovingState === 'function') window.setMyVehicleMovingState(false);
    if (animFrameId !== null) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
    }
    playPauseBtn.innerHTML = '<i class="fa-solid fa-play"></i>';
}

playPauseBtn.onclick = () => isPlaying ? stopSmoothPlayback() : startSmoothPlayback();
playbackSlider.oninput = (e) => {
    isReplaying = true;
    window.isReplaying = true;
    const route = getActivePlaybackOrFollowRoute();
    const rawScrub = parseInt(e.target.value, 10) / 100;
    const maxScrubIdx = (route && Array.isArray(route.points) && route.points.length > 0) ? (route.points.length - 1) : rawScrub;
    playProgress = skipReplayInactiveProgress(rawScrub, maxScrubIdx, replayInactiveDayEdgeMask);
    if (playProgress !== rawScrub) {
        playbackSlider.value = Math.round(playProgress * 100);
    }
    const scrubTrackIdx = Math.floor(playProgress);
    const curCumM = replayCumMeters[scrubTrackIdx] || 0;
    const confirmDist = Number(systemNavConfig.confirmDistMeters) || DEFAULT_SYSTEM_CONFIG.confirmDistMeters;
    const lookAheadDist = Number(systemNavConfig.lookAheadDistMeters) || DEFAULT_SYSTEM_CONFIG.lookAheadDistMeters;
    replayVoiceEvents.forEach(ev => {
        const evCumM = replayCumMeters[ev.ptIdx] || 0;
        const aheadM = evCumM - curCumM;
        if (aheadM > confirmDist + 5) {
            ev.played = false;
            if (ev.sourceEvent) ev.sourceEvent.played = false;
        }
        if (aheadM > lookAheadDist + 15) {
            ev.prePlayed = false;
            if (ev.sourceEvent) ev.sourceEvent.prePlayed = false;
        }
    });
    if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();
    VoiceQueue.clear();
    if (route && Array.isArray(route.points)) {
        resetReplayTurnsState(route.points, scrubTrackIdx);
    }
    renderInterpolatedStep(playProgress, true);
};
speedToggleBtn.onclick = () => {
    const nextIdx = (speedOptions.indexOf(speedMultiplier) + 1) % speedOptions.length;
    speedMultiplier = speedOptions[nextIdx];
    speedToggleBtn.innerText = `${speedMultiplier}x`;
    if (isReplaying) {
        if (isPlaying && window.VoiceQueue && (window.VoiceQueue.queue.length > 0 || window.VoiceQueue.isSpeaking)) {
            window.VoiceQueue.clear();
        }
        syncReplayVoiceRate();
        renderInterpolatedStep(playProgress, false);
    }
};
document.getElementById('stopPlaybackBtn').onclick = () => { 
    stopSmoothPlayback();
    restoreReplayVoiceRate();
    replayPrecomputedTurns = [];
    replayTriggeredTurnIndices.clear();
    replayLastAnnouncedRoadName = '';
    VoiceQueue.clear();
    hideRouteProgressHud();
    if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();
    document.getElementById('playbackUI').classList.add('hidden'); 
    document.getElementById('musicAlertBanner').classList.add('hidden');

    if (window.isFurnitureNavOrReplayActive && typeof restoreFurnitureModeAfterNavOrReplay === 'function') {
        restoreFurnitureModeAfterNavOrReplay();
        restoreRealGpsAfterReplay(true);
        return;
    }

    document.getElementById('topBackBtn').classList.remove('hidden');
    // 🚀 結束重播後自動歸位：先渲染路線預覽面板（不覆蓋鏡頭），再立即將 isReplaying 設回 false 並將黃色垃圾車與地圖鏡頭對齊最新真實 GPS 位置
    window.openRouteDetail(selectedRouteIdx, true); 
    restoreRealGpsAfterReplay(true);
};

// 🔋 遵循導航「省電導航」快速開關（localStorage 記憶：開啟時 2D 平面視角 pitch:0、靜態車標、減少重繪，語音與轉彎／偏離提醒 100% 維持）
const ECO_FOLLOW_NAV_STORAGE_KEY = 'yingge_eco_follow_nav_v1';
let isEcoFollowNavEnabled = (() => {
    try { return localStorage.getItem(ECO_FOLLOW_NAV_STORAGE_KEY) === 'true'; } catch (e) { return false; }
})();
window.isEcoFollowNavActive = false;

function syncEcoFollowNavButtonUI() {
    const btn = document.getElementById('tacticalEcoNavBtn');
    const label = document.getElementById('tacticalEcoNavLabel');
    if (!btn) return;
    const isInsideDock = Boolean(btn.parentElement && btn.parentElement.id === 'tacticalNavLeftDock');
    const posCls = isInsideDock ? '' : 'absolute bottom-[8.625rem] left-4 z-[60] ';
    if (isEcoFollowNavEnabled) {
        btn.className = `${posCls}bg-emerald-600/95 hover:bg-emerald-700 text-white px-2.5 py-1.5 rounded-full shadow-xl flex items-center gap-1 active:scale-95 pointer-events-auto border-2 border-white text-[11px] font-black whitespace-nowrap`;
        if (label) label.textContent = '省電開';
    } else {
        btn.className = `${posCls}bg-slate-800/90 hover:bg-slate-700 text-white px-2.5 py-1.5 rounded-full shadow-xl flex items-center gap-1 active:scale-95 pointer-events-auto border border-white/70 text-[11px] font-black whitespace-nowrap`;
        if (label) label.textContent = '省電';
    }
    if (followWatchId === null) {
        btn.classList.add('hidden');
    }
}

function toggleEcoFollowNavMode() {
    isEcoFollowNavEnabled = !isEcoFollowNavEnabled;
    try { localStorage.setItem(ECO_FOLLOW_NAV_STORAGE_KEY, isEcoFollowNavEnabled ? 'true' : 'false'); } catch (e) {}
    window.isEcoFollowNavActive = Boolean(isEcoFollowNavEnabled && followWatchId !== null);
    syncEcoFollowNavButtonUI();
    if (followWatchId !== null && typeof map !== 'undefined' && map) {
        try {
            map.easeTo({ pitch: isEcoFollowNavEnabled ? 0 : 50, duration: 350 });
        } catch (e) {}
        if (isEcoFollowNavEnabled) {
            if (typeof vehicleAnimFrameId !== 'undefined' && vehicleAnimFrameId !== null) {
                cancelAnimationFrame(vehicleAnimFrameId);
                vehicleAnimFrameId = null;
            }
            window.syncCarMovingState?.(false);
        }
    }
    if (typeof showNavAlert === 'function') {
        showNavAlert('🔋', isEcoFollowNavEnabled ? '省電導航已開啟（2D 平面＋靜態車標）' : '省電導航已關閉（3D 動態視角）', isEcoFollowNavEnabled ? 'bg-emerald-600' : 'bg-slate-700');
    }
}

const tacticalEcoNavBtnEl = document.getElementById('tacticalEcoNavBtn');
if (tacticalEcoNavBtnEl) {
    tacticalEcoNavBtnEl.onclick = (e) => {
        e.stopPropagation();
        toggleEcoFollowNavMode();
    };
}

// --- 7. 🔥 Pro Max 級實戰導航引擎 ＆ 全螢幕純黑智慧省電模式 ---
let triggeredMusicIndices = new Set(), triggeredTurnIndices = new Set();

const blackOverlay = document.getElementById('blackOverlay');
const offRouteWarning = document.getElementById('offRouteWarning');
const banner = document.getElementById('musicAlertBanner');

// 喚醒畫面時同步恢復地圖重繪與最新位置
function syncMapRenderOnWake() {
    const mapEl = document.getElementById('map');
    if (mapEl) mapEl.style.visibility = 'visible';
    if (vehicleMarker && lastKnownLngLat) {
        vehicleMarker.setLngLat(lastKnownLngLat);
    }
    if (isRecording && routePoints.length > 0) {
        document.getElementById('distanceText').innerText = totalDistanceKm.toFixed(2);
        updateRouteLayers(routePoints);
    }
    if (isFollowingCamera && lastKnownLngLat) {
        map.jumpTo({
            center: lastKnownLngLat,
            bearing: isHeadingUpMode ? currentHeading : map.getBearing(),
            offset: [0, 100]
        });
    }
    window.syncCarHeading?.(currentHeading, map.getBearing());
    if (typeof fetchAndRenderFleetRadar === 'function') {
        fetchAndRenderFleetRadar();
    }
    if (typeof fetchAndRenderSharedMapPins === 'function') {
        fetchAndRenderSharedMapPins();
    }
}

// 進入全螢幕純黑 (#000000) 智慧省電模式
async function enterBlackPowerSaveMode(fromUserGesture = true) {
    ensurePureBlackSystemBars();
    isBlackScreenActive = true;
    isScreenAutoWoken = false;
    document.body?.classList.add('power-saving');
    window.syncCarMovingState?.(false);
    window.syncFestivalThemeSnowState?.();
    window.BgmPlayer?.syncPlaybackState();
    if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = null; }

    blackOverlay.style.backgroundColor = '#000000';
    blackOverlay.classList.remove('hidden', 'opacity-0');

    // 暫停底層地圖畫面重繪，達到極致省電
    const mapEl = document.getElementById('map');
    if (mapEl) mapEl.style.visibility = 'hidden';

    // 嘗試於使用者點擊手勢中進入全螢幕（隱藏 Android 底部虛擬導覽列與頂部狀態列）
    if (fromUserGesture) {
        try {
            const docEl = document.documentElement;
            const reqFs = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.msRequestFullscreen;
            if (reqFs && !document.fullscreenElement && !document.webkitFullscreenElement) {
                Promise.resolve(reqFs.call(docEl)).catch(() => {});
            }
        } catch (e) {}
    }

    // 持續啟用螢幕喚醒鎖定（Wake Lock API）防止手機休眠斷網
    await requestScreenWakeLock();

    // 確保背景 GPS 追蹤與車隊雷達位置上傳持續運作不中斷
    if (!isRecording && followWatchId === null) startIdleGPS();
    if (typeof startFleetRadarSystem === 'function') startFleetRadarSystem();
}

// 退出全螢幕純黑省電模式
function exitBlackPowerSaveMode(fromUserGesture = true) {
    isBlackScreenActive = false;
    isScreenAutoWoken = false;
    document.body?.classList.remove('power-saving');
    window.syncCarMovingState?.(Boolean(isPlaying || (typeof lastRecordedSpeedKmh === 'number' && lastRecordedSpeedKmh > 1.8)));
    window.syncFestivalThemeSnowState?.();
    window.BgmPlayer?.syncPlaybackState();
    if (sleepTimer) { clearTimeout(sleepTimer); sleepTimer = null; }

    blackOverlay.classList.add('hidden');
    blackOverlay.classList.remove('opacity-0');
    ensurePureBlackSystemBars();

    // 恢復地圖畫面重繪並同步最新座標
    syncMapRenderOnWake();

    if (fromUserGesture) {
        try {
            if (document.fullscreenElement || document.webkitFullscreenElement) {
                const exitFs = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
                if (exitFs) Promise.resolve(exitFs.call(document)).catch(() => {});
            }
        } catch (e) {}
    }

    releaseScreenWakeLockIfIdle();
}

document.getElementById('blackScreenBtn').onclick = () => enterBlackPowerSaveMode(true);
blackOverlay.onclick = () => exitBlackPowerSaveMode(true);

function autoWakeScreen() {
    if (!isBlackScreenActive || isScreenAutoWoken) return;
    isScreenAutoWoken = true;
    syncMapRenderOnWake();
    blackOverlay.classList.add('opacity-0');
    setTimeout(() => { if(isScreenAutoWoken) blackOverlay.classList.add('hidden'); }, 300);
    vibrate([100, 50, 100]);
}

function autoSleepScreen() {
    if (!isBlackScreenActive) return;
    if (sleepTimer) clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => {
        if (isBlackScreenActive) {
            isScreenAutoWoken = false;
            ensurePureBlackSystemBars();
            blackOverlay.style.backgroundColor = '#000000';
            blackOverlay.classList.remove('hidden');
            const mapEl = document.getElementById('map');
            if (mapEl) mapEl.style.visibility = 'hidden';
            setTimeout(() => blackOverlay.classList.remove('opacity-0'), 10);
        }
    }, 5000);
}

let navAlertHideTimer = null;
function showNavAlert(iconHtml, text, bgColorClass, photoUrl = null) {
    if (text === undefined) {
        text = iconHtml;
        iconHtml = '⚠️';
        bgColorClass = 'bg-amber-600';
    }
    if (navAlertHideTimer) clearTimeout(navAlertHideTimer);
    if (text && typeof text === 'object' && text.isTurnBanner) {
        // ↱/↰ 轉向預報頂部全寬深色懸浮大卡片：統一遵循導航（翠綠邊框）與路線重播複習（紫藍邊框＋重播預覽徽章），迴轉預警採高對比琥珀橘邊框與 U 型迴轉箭頭
        const arrowSymbol = typeof text.arrowSymbol === 'string' ? text.arrowSymbol.trim() : '';
        const roadName = typeof text.roadName === 'string' ? text.roadName.trim() : '';
        const distText = typeof text.distText === 'string' ? text.distText.trim() : '';
        const isReplayMode = Boolean(typeof isReplaying !== 'undefined' && isReplaying);
        const isUTurnBanner = Boolean(text.isUTurn);
        const turnActionLabel = typeof text.actionLabel === 'string' && text.actionLabel.trim()
            ? text.actionLabel.trim()
            : (arrowSymbol === '↱' ? '右轉' : (arrowSymbol === '↰' ? '左轉' : '轉向'));

        const borderClass = isUTurnBanner
            ? 'border-amber-400'
            : (isReplayMode ? 'border-violet-400' : 'border-emerald-400');
        const iconBoxClass = isUTurnBanner
            ? 'bg-amber-500/25 border-amber-300/85'
            : (isReplayMode
                ? 'bg-violet-500/25 border-violet-300/80'
                : 'bg-emerald-500/25 border-emerald-300/80');
        const distColorClass = isUTurnBanner
            ? 'text-amber-300'
            : (isReplayMode ? 'text-violet-300' : 'text-emerald-300');
        const modeBadgeHtml = isReplayMode
            ? `<span class="text-[12px] sm:text-[13px] font-black bg-violet-500/30 text-violet-100 border border-violet-300/70 px-2.5 py-0.5 rounded-full whitespace-nowrap flex-shrink-0">🎞️ 重播預覽</span>`
            : '';

        banner.className = `fixed top-2.5 sm:top-3 left-1/2 -translate-x-1/2 z-[120] w-[95vw] max-w-[540px] min-h-[82px] sm:min-h-[90px] bg-slate-900/95 backdrop-blur-md text-white rounded-3xl shadow-2xl nav-alert-pop border-2 ${borderClass} pointer-events-none flex items-center gap-4 px-4 sm:px-5 py-3.5`;

        const uturnSvgHtml = isUTurnBanner
            ? `<svg viewBox="0 0 48 48" class="w-10 h-10 sm:w-11 sm:h-11 drop-shadow-md" style="${text.uturnDir === 'uturn-right' ? 'transform: scaleX(-1);' : ''}" fill="none" xmlns="http://www.w3.org/2000/svg">
                   <path d="M33 38V19C33 12.9249 28.0751 8 22 8C15.9249 8 11 12.9249 11 19V30" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
                   <path d="M11 39L3.5 27.5H18.5L11 39Z" fill="#ffffff"/>
               </svg>`
            : '';

        const leftIconHtml = isUTurnBanner
            ? `<div class="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border-2 ${iconBoxClass} flex items-center justify-center flex-shrink-0 text-white shadow-inner">
                   ${uturnSvgHtml}
               </div>`
            : (arrowSymbol
                ? `<div class="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border-2 ${iconBoxClass} flex items-center justify-center flex-shrink-0 text-white shadow-inner">
                       <span class="text-[36px] sm:text-[42px] leading-none font-black drop-shadow-md">${arrowSymbol}</span>
                   </div>`
                : '');

        if (roadName) {
            const isExtraLongRoad = roadName.length > 7;
            const roadClass = isExtraLongRoad
                ? 'text-[22px] sm:text-[26px] font-black text-white leading-snug tracking-tight text-left whitespace-normal break-words mt-0.5'
                : 'text-[26px] sm:text-[30px] font-black text-white leading-snug tracking-tight text-left whitespace-nowrap mt-0.5';
            banner.innerHTML = `
                ${leftIconHtml}
                <div class="flex-1 min-w-0 flex flex-col justify-center">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-baseline gap-2 min-w-0">
                            ${distText ? `<span class="text-[24px] sm:text-[28px] font-black ${distColorClass} leading-none whitespace-nowrap">${distText}</span>` : ''}
                            <span class="text-[17px] sm:text-[19px] font-black text-slate-200 leading-none whitespace-nowrap">${turnActionLabel}</span>
                        </div>
                        ${modeBadgeHtml}
                    </div>
                    <div class="${roadClass}">${roadName}</div>
                </div>
            `;
        } else {
            banner.innerHTML = `
                ${leftIconHtml}
                <div class="flex-1 min-w-0 flex items-center justify-between gap-2">
                    <div class="flex items-baseline gap-2.5 min-w-0">
                        ${distText ? `<span class="text-[28px] sm:text-[32px] font-black ${distColorClass} leading-none whitespace-nowrap">${distText}</span>` : ''}
                        <span class="text-[24px] sm:text-[28px] font-black text-white leading-none whitespace-nowrap">${turnActionLabel}</span>
                    </div>
                    ${modeBadgeHtml}
                </div>
            `;
        }
    } else if (text === '') {
        // 🚀 無文字模式 (轉彎專用)：水平置中圓角正方形大圖示
        banner.className = `fixed top-3 left-1/2 -translate-x-1/2 z-[120] rounded-3xl shadow-2xl text-white font-black nav-alert-pop border-4 border-white pointer-events-none flex items-center justify-center w-28 h-28 ${bgColorClass}`;
        banner.innerHTML = `<span class="text-[72px] drop-shadow-lg leading-none">${iconHtml}</span>`;
    } else if (bgColorClass && bgColorClass.includes('amber')) {
        // ⚠️ 導航／重播模式下的黃色注意路段：頂部全寬懸浮卡片（完整顯示全部文字不截斷，僅縮圖維持可點放大）
        banner.className = `fixed top-2.5 sm:top-3 left-1/2 -translate-x-1/2 z-[120] w-[95vw] max-w-[540px] min-h-[78px] sm:min-h-[86px] rounded-3xl shadow-2xl text-white font-black nav-alert-pop border-2 border-white/95 pointer-events-none flex items-center justify-between px-4 sm:px-5 py-3.5 gap-3 ${bgColorClass}`;
        const thumbHtml = photoUrl
            ? `<button type="button" onclick="openPhotoLightbox(this.querySelector('img').src)" class="pointer-events-auto relative w-[60px] h-[60px] flex-shrink-0 rounded-2xl overflow-hidden border-2 border-white shadow-md active:scale-95 focus:outline-none" title="點擊放大檢視照片">
                   <img src="${photoUrl}" alt="提醒縮圖" class="w-full h-full object-cover">
                   <span class="absolute bottom-0.5 right-0.5 bg-black/70 text-white text-[9px] leading-none px-1 py-0.5 rounded pointer-events-none">🔍</span>
               </button>`
            : '';
        banner.innerHTML = `
            <div class="flex items-center gap-3 min-w-0 flex-1">
                <span class="text-[36px] sm:text-[40px] leading-none flex-shrink-0 drop-shadow-md">${iconHtml}</span>
                <span class="text-[24px] sm:text-[28px] font-black leading-snug text-left whitespace-normal break-words">${text}</span>
            </div>
            ${thumbHtml}
        `;
    } else {
        // 🎵 開關音樂、抵達起點等頂部全寬懸浮提示卡片：完整呈現全部文字、自然換行絕不截斷
        banner.className = `fixed top-2.5 sm:top-3 left-1/2 -translate-x-1/2 z-[120] w-[95vw] max-w-[540px] min-h-[76px] sm:min-h-[84px] rounded-3xl shadow-2xl text-white font-black nav-alert-pop border-2 border-white/95 pointer-events-none flex items-center justify-center px-4 sm:px-5 py-3.5 gap-3 ${bgColorClass}`;
        const rawText = String(text || '');
        const hasLeadingIcon = Boolean(iconHtml && rawText.startsWith(iconHtml));
        const cleanText = hasLeadingIcon ? rawText.slice(iconHtml.length).trim() : rawText;
        banner.innerHTML = `
            ${iconHtml ? `<span class="text-[36px] sm:text-[40px] leading-none flex-shrink-0 drop-shadow-md">${iconHtml}</span>` : ''}
            <span class="text-[24px] sm:text-[28px] font-black leading-snug text-left whitespace-normal break-words drop-shadow-sm">${cleanText}</span>
        `;
    }
    
    banner.classList.remove('hidden');
    navAlertHideTimer = setTimeout(() => banner.classList.add('hidden'), photoUrl ? 8500 : 6000);
}

window.tacticalTimer = null;
function updateTacticalDisplay() {
    const nameEl = document.getElementById('nextStopName'), timeEl = document.getElementById('timeRemainingDisplay');
    if (!nameEl || !timeEl) return;

    if (!window.stopsQueue || window.currentStopIndex >= window.stopsQueue.length) {
        nameEl.innerText = "🚩 本路線所有定點清運已完成！"; timeEl.innerText = "--:--";
        timeEl.className = "text-3xl font-black text-gray-500 mt-0.5";
        if (window.tacticalTimer !== null) {
            clearInterval(window.tacticalTimer);
            window.tacticalTimer = null;
        }
        return;
    }

    const nextStop = window.stopsQueue[window.currentStopIndex];
    const timeStr = nextStop.scheduled_time || "00:00";
    nameEl.innerText = `下一站 (${window.currentStopIndex + 1}/${window.stopsQueue.length})：${nextStop.stop_name || '定點收運'}`;

    const now = new Date(), [hours, minutes] = timeStr.split(':'), targetTime = new Date();
    targetTime.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0, 0);

    const diffSecs = Math.floor((targetTime - now) / 1000), absSecs = Math.abs(diffSecs);
    const m = Math.floor(absSecs / 60).toString().padStart(2, '0'), s = (absSecs % 60).toString().padStart(2, '0');

    if (diffSecs > 0) {
        timeEl.innerText = `+ ${m}:${s}`;
        timeEl.className = "text-4xl font-black tracking-wider text-green-400 drop-shadow-[0_0_8px_rgba(74,222,128,0.5)] font-mono mt-0.5";
    } else if (diffSecs === 0) {
        timeEl.innerText = "即將抵達";
        timeEl.className = "text-4xl font-black tracking-wider text-yellow-400 animate-pulse font-mono mt-0.5";
    } else {
        timeEl.innerText = `- ${m}:${s}`;
        timeEl.className = "text-4xl font-black tracking-wider text-red-500 drop-shadow-[0_0_8px_rgba(239,68,68,0.6)] font-mono mt-0.5";
    }
}

// ==========================================
// 🔊 遵循導航前方轉彎預先偵測與轉入路名解析（提前約 20 公尺播報「前方20公尺左轉／右轉＋路名」）
// ==========================================
const turnRoadNameCache = new Map();

function sanitizeDetectedRoadName(rawName) {
    if (!rawName || typeof rawName !== 'string') return '';
    let s = rawName.trim();
    if (!s || s === 'undefined' || s === 'null') return '';
    // 剔除純郵遞區號、門牌號碼或無意義泛稱
    s = s.replace(/^\d{3,6}\s*/, '').trim();
    if (/^(unnamed|road|street|path|track|service|無名路|未命名|前方道路)$/i.test(s)) return '';
    // 若包含逗號或斜線（如 Nominatim 地址串），取最前面的道路名
    if (s.includes(',')) s = s.split(',')[0].trim();
    if (s.includes('；')) s = s.split('；')[0].trim();
    return s;
}

// 1. 同步嘗試由向量底圖（若當前為向量圖層）或路線本身的點位屬性擷取轉入路段路名
function lookupRoadNameFromMapOrPoint(pts, afterTurnIdx, targetBearing) {
    for (let k = afterTurnIdx; k <= Math.min(pts.length - 1, afterTurnIdx + 3); k++) {
        const ptName = sanitizeDetectedRoadName(pts[k]?.roadName || pts[k]?.streetName || pts[k]?.street);
        if (ptName) return ptName;
    }
    try {
        if (typeof map !== 'undefined' && map && typeof map.queryRenderedFeatures === 'function' && typeof map.project === 'function') {
            const samplePt = pts[Math.min(pts.length - 1, afterTurnIdx)];
            if (samplePt) {
                const scr = map.project([samplePt.lng, samplePt.lat]);
                if (scr && typeof scr.x === 'number' && typeof scr.y === 'number') {
                    const bbox = [
                        [scr.x - 26, scr.y - 26],
                        [scr.x + 26, scr.y + 26]
                    ];
                    const features = map.queryRenderedFeatures(bbox) || [];
                    for (const f of features) {
                        const props = f?.properties;
                        if (!props) continue;
                        const layerId = String(f?.layer?.id || '').toLowerCase();
                        const srcLayer = String(f?.sourceLayer || '').toLowerCase();
                        if (
                            layerId.includes('road') || layerId.includes('street') || layerId.includes('transportation') ||
                            layerId.includes('highway') || srcLayer.includes('transportation') || srcLayer.includes('road')
                        ) {
                            const raw = props['name:zh-Hant'] || props['name:zh'] || props.name || props.ref || '';
                            const clean = sanitizeDetectedRoadName(String(raw));
                            if (clean) return clean;
                        }
                    }
                }
            }
        }
    } catch (e) {}
    return '';
}

// 2. 非同步向 OSRM nearest（附帶轉彎後行進方向 bearing 鎖定轉入道路）或 Nominatim 查詢轉入路段路名並寫入快取
async function fetchTurnTargetRoadNameAsync(lng, lat, outBearing) {
    const cacheKey = `${lng.toFixed(5)},${lat.toFixed(5)},${Math.round((outBearing || 0) / 15)}`;
    if (turnRoadNameCache.has(cacheKey)) {
        return turnRoadNameCache.get(cacheKey) || '';
    }

    // 優先使用 OSRM nearest API + bearings 鎖定轉彎後進入的目標道路名稱（極快且精準對應轉入方向）
    try {
        const bDeg = Math.round(((outBearing % 360) + 360) % 360);
        const osrmUrl = `https://router.project-osrm.org/nearest/v1/driving/${lng},${lat}?number=1&bearings=${bDeg},45`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1400);
        const res = await fetch(osrmUrl, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res && res.ok) {
            const data = await res.json();
            const wpName = sanitizeDetectedRoadName(data?.waypoints?.[0]?.name || '');
            if (wpName) {
                turnRoadNameCache.set(cacheKey, wpName);
                return wpName;
            }
        }
    } catch (e) {}

    // 備援：使用 Nominatim reverse geocoding 查詢該轉入座標的 road / pedestrian / residential 名稱
    try {
        const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&accept-language=zh-TW`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1500);
        const res = await fetch(nomUrl, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res && res.ok) {
            const data = await res.json();
            const addr = data?.address || {};
            const rd = sanitizeDetectedRoadName(
                addr.road || addr.pedestrian || addr.residential || addr.living_street || addr.cycleway || data?.name || ''
            );
            if (rd) {
                turnRoadNameCache.set(cacheKey, rd);
                return rd;
            }
        }
    } catch (e) {}

    turnRoadNameCache.set(cacheKey, '');
    return '';
}

// 3. 預先掃描整條遵循路線，精準找出所有真實左右轉彎頂點（turnIdx）、轉入後延伸點（afterIdx）與轉入方向角（outBearing）
function precomputeFollowRouteTurns(pts, cumMeters) {
    if (!Array.isArray(pts) || pts.length < 3 || !Array.isArray(cumMeters) || cumMeters.length !== pts.length) {
        return [];
    }
    const n = pts.length;
    const turns = [];
    let lastTurnDistM = -999;

    for (let i = 1; i < n - 1; i++) {
        if (pts[i]?.isSegmentStart) continue;
        const cornerDistM = cumMeters[i] || 0;
        // 同一路口轉彎叢集冷卻至少 28 公尺，避免單一彎道拆成多個點
        if (cornerDistM - lastTurnDistM < 28) continue;

        // 往前找距離頂點 i 約 8~18 公尺的進入起點 inIdx
        let inIdx = i - 1;
        while (inIdx > 0 && !pts[inIdx + 1]?.isSegmentStart && (cornerDistM - (cumMeters[inIdx] || 0)) < 12) {
            inIdx--;
        }
        const inSpanM = cornerDistM - (cumMeters[inIdx] || 0);
        if (inSpanM < 4) continue;

        // 往後找距離頂點 i 約 10~20 公尺的轉出終點 outIdx（此處亦是查詢「轉入後道路名稱」的最佳採樣點）
        let outIdx = i + 1;
        while (outIdx < n - 1 && !pts[outIdx]?.isSegmentStart && ((cumMeters[outIdx] || 0) - cornerDistM) < 15) {
            outIdx++;
        }
        if (pts[outIdx]?.isSegmentStart) continue;
        const outSpanM = (cumMeters[outIdx] || 0) - cornerDistM;
        if (outSpanM < 4) continue;

        const inBearing = getBearing(pts[inIdx].lng, pts[inIdx].lat, pts[i].lng, pts[i].lat);
        const outBearing = getBearing(pts[i].lng, pts[i].lat, pts[outIdx].lng, pts[outIdx].lat);
        const angleDiff = getAngleDiff(inBearing, outBearing);
        const absAngle = Math.abs(angleDiff);

        // 轉角介於 40° ~ 155° 判定為有效左右轉
        if (absAngle > 40 && absAngle < 155) {
            // 往後微調 1~3 點找出彎道中轉折最尖銳的局部峰值頂點
            let bestCornerIdx = i;
            let bestAbsAngle = absAngle;
            let bestAngleDiff = angleDiff;
            let bestOutIdx = outIdx;
            let bestOutBearing = outBearing;

            for (let c = i + 1; c <= Math.min(n - 2, i + 4); c++) {
                if (pts[c]?.isSegmentStart) break;
                const cDist = cumMeters[c] || 0;
                if (cDist - cornerDistM > 12) break;
                let cIn = c - 1;
                while (cIn > 0 && !pts[cIn + 1]?.isSegmentStart && (cDist - (cumMeters[cIn] || 0)) < 12) cIn--;
                let cOut = c + 1;
                while (cOut < n - 1 && !pts[cOut]?.isSegmentStart && ((cumMeters[cOut] || 0) - cDist) < 15) cOut++;
                const bIn = getBearing(pts[cIn].lng, pts[cIn].lat, pts[c].lng, pts[c].lat);
                const bOut = getBearing(pts[c].lng, pts[c].lat, pts[cOut].lng, pts[cOut].lat);
                const diff = getAngleDiff(bIn, bOut);
                if (Math.abs(diff) > bestAbsAngle && Math.abs(diff) < 160 && Math.sign(diff) === Math.sign(angleDiff)) {
                    bestAbsAngle = Math.abs(diff);
                    bestAngleDiff = diff;
                    bestCornerIdx = c;
                    bestOutIdx = cOut;
                    bestOutBearing = bOut;
                }
            }

            const dir = bestAngleDiff > 0 ? 'right' : 'left';
            const turnDistM = cumMeters[bestCornerIdx] || 0;
            lastTurnDistM = turnDistM;
            i = bestCornerIdx;

            const samplePt = pts[bestOutIdx] || pts[bestCornerIdx];
            const initialRoadName = lookupRoadNameFromMapOrPoint(pts, bestOutIdx, bestOutBearing);

            turns.push({
                turnIdx: bestCornerIdx,
                afterIdx: bestOutIdx,
                turnDistM,
                dir,
                actionZh: dir === 'right' ? '右轉' : '左轉',
                iconHtml: dir === 'right'
                    ? '<i class="fa-solid fa-arrow-right"></i>'
                    : '<i class="fa-solid fa-arrow-left"></i>',
                outBearing: bestOutBearing,
                sampleLng: samplePt.lng,
                sampleLat: samplePt.lat,
                roadName: initialRoadName,
                prefetching: false,
                announced: false
            });
        }
    }

    // 🔄 合併 150° ~ 180° 大角度迴轉折返預警（不論有無底圖圖資皆生效），並排除同頂點 22m 內重複之一般左右轉
    if (typeof detectRouteUTurns === 'function') {
        const uturns = detectRouteUTurns(pts, cumMeters);
        if (uturns.length > 0) {
            const filtered = turns.filter(t => !uturns.some(u => Math.abs((t.turnDistM || 0) - (u.apexDistM || 0)) < 22));
            uturns.forEach(u => {
                const samplePt = pts[u.afterIdx] || pts[u.apexIdx];
                filtered.push({
                    turnIdx: u.apexIdx,
                    afterIdx: u.afterIdx,
                    turnDistM: u.apexDistM,
                    dir: u.dir,
                    isUTurn: true,
                    actionZh: '準備迴轉',
                    iconHtml: u.dir === 'uturn-right'
                        ? '<i class="fa-solid fa-rotate-right"></i>'
                        : '<i class="fa-solid fa-rotate-left"></i>',
                    outBearing: u.outBearing,
                    sampleLng: samplePt.lng,
                    sampleLat: samplePt.lat,
                    roadName: '',
                    prefetching: false,
                    announced: false
                });
            });
            filtered.sort((a, b) => (a.turnDistM || 0) - (b.turnDistM || 0));
            return filtered;
        }
    }

    return turns;
}

// ==========================================
// 🧭 一般清運遵循導航：軌跡進度吸附（Map Matching）、防偏離滯後、未行駛方向箭頭引導
// ==========================================
const FOLLOW_SUBDIVIDE_MAX_SEG_METERS = 15;
const FOLLOW_SNAP_RADIUS_METERS = 45;
const FOLLOW_VISIT_RADIUS_METERS = 35;
const FOLLOW_MAX_HEADING_DIFF_DEG = 75;
const FOLLOW_SKIP_WARN_MIN_METERS = 50;
const FOLLOW_OFF_ROUTE_BASE_METERS = 52;
const FOLLOW_OFF_ROUTE_MAX_METERS = 65;
const FOLLOW_OFF_ROUTE_MIN_SPEED_KMH = 3;
const FOLLOW_OFF_ROUTE_STREAK_LIMIT = 3;
const FOLLOW_OFF_ROUTE_DURATION_MS = 4500;
const FOLLOW_DIR_ARROW_SOURCE_ID = 'follow-untraveled-arrows-src';
const FOLLOW_DIR_ARROW_LAYER_ID = 'follow-untraveled-arrows-layer';
const FOLLOW_DIR_ARROW_ICON_ID = 'follow-untraveled-arrow-icon';
const FOLLOW_SKIPPED_SOURCE_ID = 'follow-skipped-segments-src';
const FOLLOW_SKIPPED_CASING_LAYER_ID = 'follow-skipped-segments-casing';
const FOLLOW_SKIPPED_LINE_LAYER_ID = 'follow-skipped-segments-line';
const FOLLOW_UNDO_GUIDE_SOURCE_ID = 'follow-undo-guide-src';
const FOLLOW_UNDO_GUIDE_CASING_LAYER_ID = 'follow-undo-guide-casing';
const FOLLOW_UNDO_GUIDE_LINE_LAYER_ID = 'follow-undo-guide-line';
let lastFollowArrowRenderTime = 0;
let lastFollowSkippedRenderTime = 0;

function buildFollowMatchTrack(pts, inactiveEdgeMask = null) {
    const segments = [];
    if (!Array.isArray(pts) || pts.length < 2) return segments;
    let cumM = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        // 今日免進（非當日執行）支線區段不加入吸附軌跡，避免阻斷局部搜尋視窗與消耗前方距離／索引額度
        if (inactiveEdgeMask && inactiveEdgeMask[i + 1] === 1) continue;
        const p1 = pts[i];
        const p2 = pts[i + 1];
        if (!p1 || !p2 || p2.isSegmentStart) continue;
        const segLenM = getDistanceKm(p1.lng, p1.lat, p2.lng, p2.lat) * 1000;
        if (segLenM < 0.2) continue;
        const steps = segLenM > FOLLOW_SUBDIVIDE_MAX_SEG_METERS
            ? Math.ceil(segLenM / FOLLOW_SUBDIVIDE_MAX_SEG_METERS)
            : 1;
        const bearing = getBearing(p1.lng, p1.lat, p2.lng, p2.lat);
        const musicActive = Boolean(p2.musicActive);
        const stepLenM = segLenM / steps;
        for (let s = 0; s < steps; s++) {
            const t0 = s / steps;
            const t1 = (s + 1) / steps;
            segments.push({
                aLng: p1.lng + (p2.lng - p1.lng) * t0,
                aLat: p1.lat + (p2.lat - p1.lat) * t0,
                bLng: p1.lng + (p2.lng - p1.lng) * t1,
                bLat: p1.lat + (p2.lat - p1.lat) * t1,
                origIdx: i,
                cumM,
                lenM: stepLenM,
                bearing,
                musicActive
            });
            cumM += stepLenM;
        }
    }
    return segments;
}

function projectPointOntoSegment(lng, lat, seg) {
    const cosLat = Math.cos(lat * Math.PI / 180);
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * cosLat;
    const ax = (seg.aLng - lng) * mPerDegLng;
    const ay = (seg.aLat - lat) * mPerDegLat;
    const bx = (seg.bLng - lng) * mPerDegLng;
    const by = (seg.bLat - lat) * mPerDegLat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-6 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lenSq)) : 0;
    const px = ax + dx * t;
    const py = ay + dy * t;
    return {
        t,
        distMeters: Math.hypot(px, py),
        projLng: seg.aLng + (seg.bLng - seg.aLng) * t,
        projLat: seg.aLat + (seg.bLat - seg.aLat) * t
    };
}

function matchGpsToFollowTrackWindow(matchSegments, currentMatchIdx, lng, lat, gpsHeading, isMoving, maxForwardM = 85) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return null;
    const maxSegIdx = matchSegments.length - 1;
    const anchorIdx = Math.min(Math.max(currentMatchIdx || 0, 0), maxSegIdx);
    const anchorCumM = matchSegments[anchorIdx].cumM;
    const clampedForwardM = Math.min(Math.max(maxForwardM || 85, 35), 95);

    // 限制局部搜尋窗口：禁止大幅跨段跳躍（後退 <= 20m、單次向前 <= 35~95m），防止迴轉壓線或重疊去回程跳線
    let startIdx = anchorIdx;
    while (startIdx > 0 && (anchorCumM - matchSegments[startIdx - 1].cumM) <= 20 && (anchorIdx - startIdx) < 3) {
        startIdx--;
    }
    let endIdx = anchorIdx;
    while (endIdx < maxSegIdx && ((matchSegments[endIdx + 1].cumM - anchorCumM) <= clampedForwardM || (endIdx - anchorIdx) < 4)) {
        endIdx++;
        if (endIdx - anchorIdx >= 20) break;
    }

    let bestScore = Infinity;
    let bestResult = null;
    const hasHeading = isMoving && typeof gpsHeading === 'number' && !isNaN(gpsHeading);

    for (let i = startIdx; i <= endIdx; i++) {
        const seg = matchSegments[i];
        const proj = projectPointOntoSegment(lng, lat, seg);
        let score = proj.distMeters;
        let angleDiff = 0;

        if (hasHeading && seg.lenM >= 1.2) {
            angleDiff = Math.abs(getAngleDiff(gpsHeading, seg.bearing));
            if (angleDiff > 110) {
                score += 60;
            } else if (angleDiff > FOLLOW_MAX_HEADING_DIFF_DEG) {
                score += 28;
            }
        }
        if (i < anchorIdx) {
            score += 6;
        }

        if (score < bestScore) {
            bestScore = score;
            bestResult = {
                matchIdx: i,
                origIdx: seg.origIdx,
                projLng: proj.projLng,
                projLat: proj.projLat,
                distMeters: proj.distMeters,
                bearing: seg.bearing,
                musicActive: seg.musicActive,
                angleDiff,
                hasHeading,
                headingAligned: (!hasHeading || angleDiff <= FOLLOW_MAX_HEADING_DIFF_DEG),
                t: proj.t
            };
        }
    }
    return bestResult;
}

// 導航「啟動當下」專用一次性全域對齊（支援中途開導航不強迫回起點，且優先順向匹配）
function findInitialBestMatchSegment(matchSegments, lng, lat, gpsHeading, isMoving, preferStartRange = false) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return null;
    const hasHeading = isMoving && typeof gpsHeading === 'number' && !isNaN(gpsHeading);
    let bestScore = Infinity;
    let bestResult = null;
    const startCumM = matchSegments[0].cumM;

    for (let i = 0; i < matchSegments.length; i++) {
        const seg = matchSegments[i];
        if (preferStartRange && (seg.cumM - startCumM) > 120 && i > 15) break;
        const proj = projectPointOntoSegment(lng, lat, seg);
        let score = proj.distMeters;
        let angleDiff = 0;
        if (hasHeading && seg.lenM >= 1.2) {
            angleDiff = Math.abs(getAngleDiff(gpsHeading, seg.bearing));
            if (angleDiff > 110) score += 50;
            else if (angleDiff > FOLLOW_MAX_HEADING_DIFF_DEG) score += 20;
        }
        if (score < bestScore) {
            bestScore = score;
            bestResult = {
                matchIdx: i,
                origIdx: seg.origIdx,
                projLng: proj.projLng,
                projLat: proj.projLat,
                distMeters: proj.distMeters,
                bearing: seg.bearing,
                musicActive: seg.musicActive,
                angleDiff,
                hasHeading,
                headingAligned: (!hasHeading || angleDiff <= FOLLOW_MAX_HEADING_DIFF_DEG),
                t: proj.t
            };
        }
    }
    return bestResult;
}

// 偏離繞路後重新接回前方路線專用（僅嚴格向前搜尋、需距離 <= 35m 且方向順向 <= 65°）
function findDetourReattachMatchSegment(matchSegments, currentMatchIdx, lng, lat, gpsHeading, isMoving) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return null;
    const startIdx = Math.min(Math.max((currentMatchIdx || 0) + 1, 0), matchSegments.length - 1);
    const hasHeading = isMoving && typeof gpsHeading === 'number' && !isNaN(gpsHeading);
    let bestDist = Infinity;
    let bestResult = null;

    for (let i = startIdx; i < matchSegments.length; i++) {
        const seg = matchSegments[i];
        const proj = projectPointOntoSegment(lng, lat, seg);
        if (proj.distMeters > FOLLOW_VISIT_RADIUS_METERS) continue;
        const angleDiff = (hasHeading && seg.lenM >= 1.2) ? Math.abs(getAngleDiff(gpsHeading, seg.bearing)) : 0;
        if (hasHeading && angleDiff > 65) continue;
        if (proj.distMeters < bestDist) {
            bestDist = proj.distMeters;
            bestResult = {
                matchIdx: i,
                origIdx: seg.origIdx,
                projLng: proj.projLng,
                projLat: proj.projLat,
                distMeters: proj.distMeters,
                bearing: seg.bearing,
                musicActive: seg.musicActive,
                angleDiff,
                hasHeading,
                headingAligned: true,
                t: proj.t
            };
        }
    }
    return bestResult;
}

// 🧲 強制拉回線上專用投影搜尋（往前及鄰近區段優先，避免在迴轉／雙向路段誤吸到對向車道）
function findForceSnapBackMatchSegment(matchSegments, currentMatchIdx, lng, lat, gpsHeading, isMoving) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return null;
    const anchorIdx = Math.min(Math.max(currentMatchIdx || 0, 0), matchSegments.length - 1);
    const anchorSeg = matchSegments[anchorIdx];
    const anchorCumM = anchorSeg.cumM;

    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        return {
            matchIdx: anchorIdx,
            origIdx: anchorSeg.origIdx,
            projLng: anchorSeg.aLng,
            projLat: anchorSeg.aLat,
            distMeters: 0,
            bearing: anchorSeg.bearing,
            musicActive: anchorSeg.musicActive,
            angleDiff: 0,
            hasHeading: false,
            headingAligned: true,
            t: 0
        };
    }

    let startIdx = anchorIdx;
    while (startIdx > 0 && (anchorCumM - matchSegments[startIdx - 1].cumM) <= 60 && (anchorIdx - startIdx) < 12) {
        startIdx--;
    }
    let endIdx = anchorIdx;
    while (endIdx < matchSegments.length - 1 && (matchSegments[endIdx + 1].cumM - anchorCumM) <= 450 && (endIdx - anchorIdx) < 120) {
        endIdx++;
    }

    const hasHeading = isMoving && typeof gpsHeading === 'number' && !isNaN(gpsHeading);
    let bestScore = Infinity;
    let bestResult = null;

    for (let i = startIdx; i <= endIdx; i++) {
        const seg = matchSegments[i];
        const proj = projectPointOntoSegment(lng, lat, seg);
        let score = proj.distMeters;
        let angleDiff = 0;

        if (hasHeading && seg.lenM >= 1.2) {
            angleDiff = Math.abs(getAngleDiff(gpsHeading, seg.bearing));
            if (angleDiff > 110) {
                score += 80;
            } else if (angleDiff > FOLLOW_MAX_HEADING_DIFF_DEG) {
                score += 30;
            }
        }
        if (i < anchorIdx) {
            score += 12;
        } else {
            const segAdvanceM = Math.max(0, seg.cumM - anchorCumM);
            score += Math.min(25, segAdvanceM * 0.04);
        }

        if (score < bestScore) {
            bestScore = score;
            bestResult = {
                matchIdx: i,
                origIdx: seg.origIdx,
                projLng: proj.projLng,
                projLat: proj.projLat,
                distMeters: proj.distMeters,
                bearing: seg.bearing,
                musicActive: seg.musicActive,
                angleDiff,
                hasHeading,
                headingAligned: true,
                t: proj.t
            };
        }
    }

    return bestResult || {
        matchIdx: anchorIdx,
        origIdx: anchorSeg.origIdx,
        projLng: anchorSeg.aLng,
        projLat: anchorSeg.aLat,
        distMeters: 0,
        bearing: anchorSeg.bearing,
        musicActive: anchorSeg.musicActive,
        angleDiff: 0,
        hasHeading: false,
        headingAligned: true,
        t: 0
    };
}

function findInitialMatchSegmentIdx(matchSegments, origTrackIdx) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return 0;
    for (let i = 0; i < matchSegments.length; i++) {
        if (matchSegments[i].origIdx >= origTrackIdx) return i;
    }
    return matchSegments.length - 1;
}

function ensureFollowSkippedSegmentsLayer() {
    if (!map || !map.isStyleLoaded?.()) return false;
    try {
        if (!map.getSource(FOLLOW_SKIPPED_SOURCE_ID)) {
            map.addSource(FOLLOW_SKIPPED_SOURCE_ID, {
                type: 'geojson',
                data: emptyGeoJSON()
            });
        }
        const beforeLayerId = map.getLayer(FOLLOW_DIR_ARROW_LAYER_ID) ? FOLLOW_DIR_ARROW_LAYER_ID : undefined;
        if (!map.getLayer(FOLLOW_SKIPPED_CASING_LAYER_ID)) {
            map.addLayer({
                id: FOLLOW_SKIPPED_CASING_LAYER_ID,
                type: 'line',
                source: FOLLOW_SKIPPED_SOURCE_ID,
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#ffffff',
                    'line-width': 11,
                    'line-opacity': 0.95
                }
            }, beforeLayerId);
        }
        if (!map.getLayer(FOLLOW_SKIPPED_LINE_LAYER_ID)) {
            map.addLayer({
                id: FOLLOW_SKIPPED_LINE_LAYER_ID,
                type: 'line',
                source: FOLLOW_SKIPPED_SOURCE_ID,
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#f97316',
                    'line-width': 7,
                    'line-dasharray': [1.8, 1.4],
                    'line-opacity': 0.98
                }
            }, beforeLayerId);
        }
        return true;
    } catch (e) {
        return false;
    }
}

function updateFollowSkippedSegmentsLayer(matchSegments, visitedSegFlags, currentMatchIdx, throttleMs = 250) {
    if (!map) return;
    if (throttleMs > 0) {
        const now = performance.now();
        if (now - lastFollowSkippedRenderTime < throttleMs) return;
        lastFollowSkippedRenderTime = now;
    } else {
        lastFollowSkippedRenderTime = performance.now();
    }
    if (!ensureFollowSkippedSegmentsLayer()) return;
    const src = map.getSource(FOLLOW_SKIPPED_SOURCE_ID);
    if (!src) return;

    if (!Array.isArray(matchSegments) || !visitedSegFlags || currentMatchIdx <= 0) {
        src.setData(emptyGeoJSON());
        return;
    }

    const limit = Math.min(currentMatchIdx, matchSegments.length);
    const features = [];
    let coords = [];
    for (let i = 0; i < limit; i++) {
        if (visitedSegFlags[i] === 0) {
            const seg = matchSegments[i];
            if (coords.length === 0) {
                coords.push([seg.aLng, seg.aLat], [seg.bLng, seg.bLat]);
            } else {
                const prev = coords[coords.length - 1];
                if (Math.abs(prev[0] - seg.aLng) > 1e-6 || Math.abs(prev[1] - seg.aLat) > 1e-6) {
                    if (coords.length >= 2) {
                        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
                    }
                    coords = [[seg.aLng, seg.aLat], [seg.bLng, seg.bLat]];
                } else {
                    coords.push([seg.bLng, seg.bLat]);
                }
            }
        } else if (coords.length >= 2) {
            features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
            coords = [];
        } else {
            coords = [];
        }
    }
    if (coords.length >= 2) {
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords } });
    }
    src.setData({ type: 'FeatureCollection', features });
}

function clearFollowSkippedSegmentsLayer() {
    lastFollowSkippedRenderTime = 0;
    try {
        map?.getSource(FOLLOW_SKIPPED_SOURCE_ID)?.setData(emptyGeoJSON());
    } catch (e) {}
}

function ensureFollowUndoGuideLayer() {
    if (!map || !map.isStyleLoaded?.()) return false;
    try {
        if (!map.getSource(FOLLOW_UNDO_GUIDE_SOURCE_ID)) {
            map.addSource(FOLLOW_UNDO_GUIDE_SOURCE_ID, {
                type: 'geojson',
                data: emptyGeoJSON()
            });
        }
        const beforeLayerId = map.getLayer(FOLLOW_DIR_ARROW_LAYER_ID) ? FOLLOW_DIR_ARROW_LAYER_ID : undefined;
        if (!map.getLayer(FOLLOW_UNDO_GUIDE_CASING_LAYER_ID)) {
            map.addLayer({
                id: FOLLOW_UNDO_GUIDE_CASING_LAYER_ID,
                type: 'line',
                source: FOLLOW_UNDO_GUIDE_SOURCE_ID,
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#ffffff',
                    'line-width': 10,
                    'line-opacity': 0.92
                }
            }, beforeLayerId);
        }
        if (!map.getLayer(FOLLOW_UNDO_GUIDE_LINE_LAYER_ID)) {
            map.addLayer({
                id: FOLLOW_UNDO_GUIDE_LINE_LAYER_ID,
                type: 'line',
                source: FOLLOW_UNDO_GUIDE_SOURCE_ID,
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#06b6d4',
                    'line-width': 6,
                    'line-dasharray': [2.2, 1.4],
                    'line-opacity': 0.95
                }
            }, beforeLayerId);
        }
        return true;
    } catch (e) {
        return false;
    }
}

function setFollowUndoGuideCoords(coords) {
    if (!map || !Array.isArray(coords) || coords.length < 2) return;
    if (!ensureFollowUndoGuideLayer()) return;
    try {
        map.getSource(FOLLOW_UNDO_GUIDE_SOURCE_ID)?.setData({
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: coords }
            }]
        });
    } catch (e) {}
}

function clearFollowUndoGuideLayer() {
    try {
        map?.getSource(FOLLOW_UNDO_GUIDE_SOURCE_ID)?.setData(emptyGeoJSON());
    } catch (e) {}
}

// 沿既有路線節點序列建構貼合道路的退回引導折線（嚴禁以兩點直線飛鳥方式連線）
function buildRouteNodeFallbackGuideCoords(matchSegments, fromMatchIdx, toMatchIdx) {
    if (!Array.isArray(matchSegments) || matchSegments.length === 0) return [];
    const maxIdx = matchSegments.length - 1;
    const startI = Math.min(Math.max(fromMatchIdx, 0), maxIdx);
    const endI = Math.min(Math.max(toMatchIdx, 0), maxIdx);
    if (startI <= endI) return [];
    const coords = [];
    for (let i = startI; i >= endI; i--) {
        const seg = matchSegments[i];
        if (coords.length === 0) {
            coords.push([seg.bLng, seg.bLat]);
        }
        coords.push([seg.aLng, seg.aLat]);
    }
    return coords;
}

// 在 [floorMatchIdx .. currentMatchIdx) 區間內往回搜尋最近一段「未實走卻被跳過」的連續漏段起點
function findNearestSkippedGapStart(matchSegments, visitedSegFlags, floorMatchIdx, currentMatchIdx) {
    if (!Array.isArray(matchSegments) || !visitedSegFlags || currentMatchIdx <= floorMatchIdx) return null;
    const curCumM = matchSegments[Math.min(currentMatchIdx, matchSegments.length - 1)]?.cumM || 0;
    let i = Math.min(currentMatchIdx - 1, matchSegments.length - 1);
    while (i >= floorMatchIdx) {
        if (visitedSegFlags[i] === 0) {
            const gapEnd = i;
            let gapStart = i;
            let gapLenM = 0;
            while (gapStart >= floorMatchIdx && visitedSegFlags[gapStart] === 0) {
                gapLenM += matchSegments[gapStart].lenM;
                gapStart--;
            }
            gapStart++;
            const gapStartCumM = matchSegments[gapStart]?.cumM || 0;
            // 若目前已在該漏段起點附近（<= 15m），繼續往更早一段漏段尋找
            if (gapLenM >= 10 && (curCumM - gapStartCumM) > 15) {
                return { gapStart, gapEnd, gapLenM };
            }
            i = gapStart - 1;
        } else {
            i--;
        }
    }
    return null;
}

function getOrCreateTacticalUndoProgressBtn() {
    let btn = document.getElementById('tacticalUndoProgressBtn');
    if (btn) return btn;
    const leftDock = document.getElementById('tacticalNavLeftDock');
    btn = document.createElement('button');
    btn.id = 'tacticalUndoProgressBtn';
    btn.type = 'button';
    btn.className = leftDock
        ? 'hidden bg-slate-800/90 hover:bg-slate-700 text-white px-3 py-2 rounded-full shadow-2xl flex items-center gap-1.5 text-xs font-extrabold active:scale-95 pointer-events-auto border-2 border-white whitespace-nowrap'
        : 'hidden absolute bottom-[5.75rem] left-4 z-[60] bg-slate-800/90 hover:bg-slate-700 text-white px-3 py-2 rounded-full shadow-2xl flex items-center gap-1.5 text-xs font-extrabold active:scale-95 pointer-events-auto border-2 border-white whitespace-nowrap';
    btn.title = '一鍵回退導航進度至上一個路口';
    btn.innerHTML = '<span>↩️</span><span>進度回退</span>';
    if (leftDock) {
        leftDock.appendChild(btn);
    } else if (document.body) {
        document.body.appendChild(btn);
    }
    return btn;
}

function getOrCreateTacticalSnapBackBtn() {
    let btn = document.getElementById('tacticalSnapBackBtn');
    if (btn) return btn;
    btn = document.createElement('button');
    btn.id = 'tacticalSnapBackBtn';
    btn.type = 'button';
    btn.className = 'hidden absolute bottom-[5.75rem] left-[7.6rem] z-[60] bg-sky-600/90 hover:bg-sky-500 text-white px-3 py-2 rounded-full shadow-2xl flex items-center gap-1.5 text-xs font-extrabold active:scale-95 pointer-events-auto border-2 border-white whitespace-nowrap transition-colors';
    btn.title = '強制拉回路線並啟動 20 秒抗 GPS 飄移鎖線';
    btn.innerHTML = '<span>🧲</span><span>拉回線上</span>';
    document.body.appendChild(btn);
    return btn;
}

function updateTacticalSnapBackBtnUI(mode = 'normal', remainSec = 0) {
    const btn = document.getElementById('tacticalSnapBackBtn');
    if (!btn) return;
    const baseCls = 'absolute bottom-[5.75rem] left-[7.6rem] z-[60] text-white px-3 py-2 rounded-full shadow-2xl flex items-center gap-1.5 text-xs font-extrabold active:scale-95 pointer-events-auto border-2 whitespace-nowrap transition-colors';
    const hiddenCls = btn.classList.contains('hidden') ? 'hidden ' : '';
    if (mode === 'locked') {
        const sec = Math.max(1, Math.ceil(remainSec));
        btn.className = `${hiddenCls}${baseCls} bg-emerald-600/95 hover:bg-emerald-500 border-emerald-200 ring-2 ring-emerald-300/70`;
        btn.innerHTML = `<span>🔒</span><span>鎖線 ${sec}s</span>`;
    } else if (mode === 'offroute') {
        btn.className = `${hiddenCls}${baseCls} bg-rose-600 hover:bg-rose-500 border-amber-300 ring-4 ring-rose-400/70 animate-pulse`;
        btn.innerHTML = '<span>🧲</span><span>拉回線上</span>';
    } else {
        btn.className = `${hiddenCls}${baseCls} bg-sky-600/90 hover:bg-sky-500 border-white`;
        btn.innerHTML = '<span>🧲</span><span>拉回線上</span>';
    }
}

// 🏎️ 遵循導航左下角即時車速計算與顯示（優先採用 GPS coords.speed，缺失時以相鄰有效定位點距離/時間推算並防呆過濾飄移）
const NAV_SPEED_MAX_VALID_KMH = 140;
const NAV_SPEED_MIN_DT_SEC = 0.4;
const NAV_SPEED_MAX_DT_SEC = 15;
const NAV_SPEED_STATIONARY_DIST_M = 2.0;
const NAV_SPEED_STALE_SIGNAL_MS = 12000;

const navSpeedState = {
    lastValidLat: null,
    lastValidLng: null,
    lastValidTimestampMs: 0,
    lastDisplayedKmh: null,
    lastUpdateWallMs: 0,
    staleTimerId: null
};

function renderNavSpeedBadge(speedKmh) {
    const badge = document.getElementById('navSpeedBadge');
    const valueEl = document.getElementById('navSpeedValue');
    if (!badge || !valueEl) return;
    if (typeof speedKmh !== 'number' || !Number.isFinite(speedKmh) || speedKmh < 0) {
        valueEl.textContent = '--';
        badge.classList.add('is-idle');
        return;
    }
    const rounded = Math.max(0, Math.round(speedKmh));
    valueEl.textContent = String(rounded);
    badge.classList.toggle('is-idle', rounded === 0);
}

function resetNavSpeedState() {
    if (navSpeedState.staleTimerId !== null) {
        clearInterval(navSpeedState.staleTimerId);
        navSpeedState.staleTimerId = null;
    }
    navSpeedState.lastValidLat = null;
    navSpeedState.lastValidLng = null;
    navSpeedState.lastValidTimestampMs = 0;
    navSpeedState.lastDisplayedKmh = null;
    navSpeedState.lastUpdateWallMs = 0;
}

function showNavSpeedBadge() {
    resetNavSpeedState();
    const badge = document.getElementById('navSpeedBadge');
    if (!badge) return;
    renderNavSpeedBadge(null);
    badge.classList.remove('hidden');
    navSpeedState.staleTimerId = setInterval(() => {
        const stopBtn = document.getElementById('tacticalStopBtn');
        if (stopBtn && stopBtn.classList.contains('hidden')) {
            hideNavSpeedBadge();
            return;
        }
        if (navSpeedState.lastUpdateWallMs > 0 && (Date.now() - navSpeedState.lastUpdateWallMs) > NAV_SPEED_STALE_SIGNAL_MS) {
            navSpeedState.lastDisplayedKmh = null;
            renderNavSpeedBadge(null);
        }
    }, 3000);
}

function hideNavSpeedBadge() {
    resetNavSpeedState();
    const badge = document.getElementById('navSpeedBadge');
    if (!badge) return;
    badge.classList.add('hidden');
    renderNavSpeedBadge(null);
}

function updateNavSpeedFromGpsPosition(pos, filtered) {
    if (!pos || !pos.coords) return;
    const badge = document.getElementById('navSpeedBadge');
    if (!badge || badge.classList.contains('hidden')) return;

    const accuracy = pos.coords.accuracy;
    if (typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 50) {
        return;
    }

    const lat = Number(pos.coords.latitude);
    const lng = Number(pos.coords.longitude);
    const hasValidCoords = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const rawTs = (typeof pos.timestamp === 'number' && Number.isFinite(pos.timestamp) && pos.timestamp > 0)
        ? pos.timestamp
        : Date.now();
    const configuredMaxKmh = Number(typeof systemNavConfig !== 'undefined' ? systemNavConfig?.maxSpeedKmh : NaN);
    const maxValidKmh = Number.isFinite(configuredMaxKmh) && configuredMaxKmh >= 60
        ? Math.min(configuredMaxKmh, 160)
        : NAV_SPEED_MAX_VALID_KMH;

    let computedKmh = null;
    let isSpikeRejected = false;

    const rawHardwareSpeed = pos.coords.speed;
    const hasHardwareSpeed = typeof rawHardwareSpeed === 'number' && Number.isFinite(rawHardwareSpeed) && rawHardwareSpeed >= 0;

    if (hasHardwareSpeed) {
        const hardwareKmh = rawHardwareSpeed * 3.6;
        if (hardwareKmh <= maxValidKmh) {
            if (filtered && filtered.isStationary && hardwareKmh < 2.5) {
                computedKmh = 0;
            } else {
                computedKmh = Math.round(hardwareKmh);
            }
        } else {
            isSpikeRejected = true;
        }
    } else if (hasValidCoords) {
        if (navSpeedState.lastValidLat !== null && navSpeedState.lastValidLng !== null && navSpeedState.lastValidTimestampMs > 0) {
            const dtSec = (rawTs - navSpeedState.lastValidTimestampMs) / 1000;
            if (dtSec >= NAV_SPEED_MIN_DT_SEC && dtSec <= NAV_SPEED_MAX_DT_SEC) {
                const distMeters = getDistanceKm(navSpeedState.lastValidLng, navSpeedState.lastValidLat, lng, lat) * 1000;
                if (Number.isFinite(distMeters) && distMeters >= 0) {
                    const fallbackKmh = (distMeters / dtSec) * 3.6;
                    if (fallbackKmh > maxValidKmh) {
                        isSpikeRejected = true;
                    } else if (distMeters < NAV_SPEED_STATIONARY_DIST_M || fallbackKmh < 2.0 || (filtered && filtered.isStationary && fallbackKmh < 3.0)) {
                        computedKmh = 0;
                    } else {
                        computedKmh = Math.round(fallbackKmh);
                    }
                }
            } else if (dtSec > NAV_SPEED_MAX_DT_SEC) {
                computedKmh = 0;
            }
        } else {
            computedKmh = 0;
        }
    }

    if (hasValidCoords && !isSpikeRejected) {
        navSpeedState.lastValidLat = lat;
        navSpeedState.lastValidLng = lng;
        navSpeedState.lastValidTimestampMs = rawTs;
    }

    if (computedKmh !== null && Number.isFinite(computedKmh) && computedKmh >= 0) {
        navSpeedState.lastDisplayedKmh = computedKmh;
        navSpeedState.lastUpdateWallMs = Date.now();
        renderNavSpeedBadge(computedKmh);
    }
}

function ensureFollowDirectionArrowsLayer() {
    if (!map || !map.isStyleLoaded?.()) return false;
    try {
        if (!map.hasImage(FOLLOW_DIR_ARROW_ICON_ID)) {
            const size = 32;
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, size, size);
                ctx.beginPath();
                ctx.moveTo(size / 2, 5);
                ctx.lineTo(size - 6, size - 7);
                ctx.lineTo(size / 2, size - 13);
                ctx.lineTo(6, size - 7);
                ctx.closePath();
                ctx.lineJoin = 'round';
                ctx.lineWidth = 4.5;
                ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
                ctx.stroke();
                ctx.fillStyle = '#ffffff';
                ctx.fill();
                const imgData = ctx.getImageData(0, 0, size, size);
                map.addImage(
                    FOLLOW_DIR_ARROW_ICON_ID,
                    { width: size, height: size, data: new Uint8Array(imgData.data.buffer) },
                    { pixelRatio: 2 }
                );
            }
        }
        if (!map.getSource(FOLLOW_DIR_ARROW_SOURCE_ID)) {
            map.addSource(FOLLOW_DIR_ARROW_SOURCE_ID, {
                type: 'geojson',
                data: emptyGeoJSON()
            });
        }
        if (!map.getLayer(FOLLOW_DIR_ARROW_LAYER_ID)) {
            map.addLayer({
                id: FOLLOW_DIR_ARROW_LAYER_ID,
                type: 'symbol',
                source: FOLLOW_DIR_ARROW_SOURCE_ID,
                layout: {
                    'icon-image': FOLLOW_DIR_ARROW_ICON_ID,
                    'icon-size': [
                        'interpolate', ['linear'], ['zoom'],
                        14, 0.65,
                        17, 0.85,
                        19.5, 1.0
                    ],
                    'icon-rotate': ['get', 'bearing'],
                    'icon-rotation-alignment': 'map',
                    'icon-pitch-alignment': 'map',
                    'icon-allow-overlap': true,
                    'icon-ignore-placement': true
                },
                paint: {
                    'icon-opacity': 0.92
                }
            });
        }
        return true;
    } catch (e) {
        return false;
    }
}

function updateFollowDirectionArrows(matchSegments, currentMatchIdx, throttleMs = 350) {
    if (!map) return;
    if (!ensureFollowDirectionArrowsLayer()) return;
    // 已由 map-core.js 之 route-ribbon-arrows-layer 於「前方點亮填滿帶內（含迴轉頂點截斷）」繪製順向白色流動小箭頭，
    // 此處清空舊版長距離箭頭避免重複疊加或穿透迴轉折返點誤導方向，並保留圖層供 beforeLayerId 排序參照
    try {
        map.getSource(FOLLOW_DIR_ARROW_SOURCE_ID)?.setData(emptyGeoJSON());
    } catch (e) {}
}

function clearFollowDirectionArrows() {
    lastFollowArrowRenderTime = 0;
    try {
        map?.getSource(FOLLOW_DIR_ARROW_SOURCE_ID)?.setData(emptyGeoJSON());
    } catch (e) {}
}

document.getElementById('startFollowBtn').onclick = async () => {
    window.BgmPlayer?.unlockAndSync();
    isReplaying = false;
    window.isReplaying = false;
    stopSmoothPlayback();
    stopIdleGPS();
    // 單一實例保護：啟動前先清除舊的導航監聽與戰術計時器
    if (followWatchId !== null) {
        navigator.geolocation.clearWatch(followWatchId);
        followWatchId = null;
    }
    if (window.tacticalTimer !== null) {
        clearInterval(window.tacticalTimer);
        window.tacticalTimer = null;
    }

    const route = getActivePlaybackOrFollowRoute();
    if (!route) return;
    document.getElementById('routeDetailUI').classList.add('hidden');
    if (window.isFurnitureNavOrReplayActive) {
        document.getElementById('furnitureModeUI')?.classList.add('hidden');
        document.getElementById('furnitureLeftConnectControls')?.classList.add('hidden');
        document.getElementById('topBackBtn')?.classList.add('hidden');
    }
    // 顯示右下角的獨立結束按鈕、左下角的一鍵標記黃色注意點按鈕、即時車速徽章與省電導航切換鈕
    document.getElementById('tacticalStopBtn').classList.remove('hidden');
    showNavSpeedBadge();
    window.isEcoFollowNavActive = Boolean(isEcoFollowNavEnabled);
    syncEcoFollowNavButtonUI();
    if (!window.isFurnitureNavOrReplayActive) {
        document.getElementById('tacticalEcoNavBtn')?.classList.remove('hidden');
    } else {
        document.getElementById('tacticalEcoNavBtn')?.classList.add('hidden');
    }
    if (window.isFurnitureNavOrReplayActive) {
        document.getElementById('tacticalQuickAlertBtn')?.classList.add('hidden');
    } else {
        document.getElementById('tacticalQuickAlertBtn')?.classList.remove('hidden');
    }
    document.getElementById('appStatusTitle').innerText = `導航：${route.name}`;
    
    let hasAnnouncedStart = false, hasAnnouncedEnd = false, wasOffRoute = false; 
    window.startGuidanceSpoken = true; window.lastOffRouteTime = 0;        

    triggeredMusicIndices.clear(); triggeredTurnIndices.clear();
    restoreReplayVoiceRate();
    isBlackScreenActive = false; isScreenAutoWoken = false;

    const pts = route.points;
    const isGeneralFollowNav = !window.isFurnitureNavOrReplayActive;
    if (isGeneralFollowNav) { window.Calibration?.start(route); } else { window.Calibration?.cancel(); }
    const followCumMeters = buildCumulativeRouteMeters(pts);

    // 📅 單一路線支線星期排程自動過濾：非當日支線不納入吸附搜尋視窗、不播報轉入預報、不計入進度條里程、不觸發漏段防呆
    const activeFollowWeekday = (typeof getEffectiveRouteWeekday === 'function') ? getEffectiveRouteWeekday() : new Date().getDay();
    const inactiveDaySegments = (isGeneralFollowNav && typeof getInactiveDaySegmentsForRoute === 'function')
        ? getInactiveDaySegmentsForRoute(route, activeFollowWeekday)
        : [];
    const inactiveDayEdgeMask = (isGeneralFollowNav && typeof buildInactiveDayEdgeMaskForRoute === 'function')
        ? buildInactiveDayEdgeMaskForRoute(route, activeFollowWeekday)
        : null;
    const followMatchSegments = isGeneralFollowNav ? buildFollowMatchTrack(pts, inactiveDayEdgeMask) : [];
    const visitedSegFlags = isGeneralFollowNav ? new Uint8Array(followMatchSegments.length) : null;
    const precomputedTurns = precomputeFollowRouteTurns(pts, followCumMeters);
    const announcedInactiveDayBranchIds = new Set();

    if (inactiveDaySegments.length > 0) {
        if (visitedSegFlags && followMatchSegments.length > 0) {
            for (let k = 0; k < followMatchSegments.length; k++) {
                const segOrigIdx = followMatchSegments[k].origIdx;
                if (inactiveDaySegments.some(ds => segOrigIdx >= ds.startIdx && segOrigIdx < ds.endIdx)) {
                    visitedSegFlags[k] = 2; // 2 = 依星期排程刻意跳過，不觸發漏段警告
                }
            }
        }
        precomputedTurns.forEach(t => {
            if (inactiveDaySegments.some(ds => t.turnIdx >= Math.max(0, ds.startIdx - 2) && t.turnIdx <= Math.min(pts.length - 1, ds.endIdx + 1))) {
                t.announced = true;
                triggeredTurnIndices.add(t.turnIdx);
            }
        });
    }

    const computeFollowActiveProgress = (rawTrackIdx) => {
        if (!inactiveDayEdgeMask) {
            return { idx: rawTrackIdx, total: pts.length };
        }
        let activeTotal = 1;
        let activePassed = 0;
        const clamped = Math.min(Math.max(0, Math.floor(rawTrackIdx || 0)), pts.length - 1);
        for (let i = 1; i < pts.length; i++) {
            if (inactiveDayEdgeMask[i] === 1) continue;
            activeTotal += 1;
            if (i <= clamped) activePassed += 1;
        }
        return { idx: activePassed, total: Math.max(2, activeTotal) };
    };
    // 重新開始導航時，完整重置所有標記點（含語音開關與一般提醒點）的 played 與 prePlayed 狀態
    const mappedEvents = prepareVoiceMarkerEvents(route, !window.isFurnitureNavOrReplayActive);
    window.activeFollowMappedEvents = mappedEvents;
    if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();

    window.stopsQueue = (route.points || []).map((p, index) => ({ ...p, ptIdx: index })).filter(p => p.is_stop === true && (!Array.isArray(p.stop_days) || p.stop_days.length === 0 || p.stop_days.includes(new Date().getDay())));
    window.currentStopIndex = 0;
    if (window.stopsQueue.length > 0) {
        document.getElementById('tacticalTimePanel').classList.remove('hidden');
        updateTacticalDisplay();
        window.tacticalTimer = setInterval(updateTacticalDisplay, 1000); 
    } else {
        document.getElementById('tacticalTimePanel').classList.add('hidden');
    }

    let chainStartInfo = null;
    if (isGeneralFollowNav && window.pendingAutoChainStart && String(window.pendingAutoChainStart.routeId) === String(route.id)) {
        chainStartInfo = window.pendingAutoChainStart;
        window.pendingAutoChainStart = null;
    } else {
        window.pendingAutoChainStart = null;
        window.autoChainVisitedRouteIds?.clear();
    }
    const chainEntryIdx = chainStartInfo
        ? Math.min(Math.max(0, Number(chainStartInfo.entryNodeIdx) || 0), Math.max(0, pts.length - 2))
        : 0;
    let chainEntryMatchIdx = 0;
    if (chainEntryIdx > 0 && followMatchSegments.length > 0) {
        const foundMatch = followMatchSegments.findIndex(seg => seg.origIdx >= chainEntryIdx);
        chainEntryMatchIdx = foundMatch >= 0 ? foundMatch : Math.max(0, followMatchSegments.length - 1);
        if (visitedSegFlags) {
            for (let k = 0; k < chainEntryMatchIdx; k++) {
                visitedSegFlags[k] = 2; // 2 = 自動接續指定切入點前之區段，跳過不導航亦不觸發漏段警告
            }
        }
    }
    if (chainEntryIdx > 0) {
        precomputedTurns.forEach(t => {
            if (t.turnIdx < chainEntryIdx) {
                t.announced = true;
                triggeredTurnIndices.add(t.turnIdx);
            }
        });
        if (Array.isArray(mappedEvents)) {
            mappedEvents.forEach(ev => {
                if (typeof ev.ptIdx === 'number' && ev.ptIdx < chainEntryIdx) {
                    ev.played = true;
                    ev.prePlayed = true;
                    if (ev.sourceEvent) {
                        ev.sourceEvent.played = true;
                        ev.sourceEvent.prePlayed = true;
                    }
                }
            });
        }
        if (Array.isArray(window.stopsQueue) && window.stopsQueue.length > 0) {
            while (window.currentStopIndex < window.stopsQueue.length && window.stopsQueue[window.currentStopIndex].ptIdx < chainEntryIdx) {
                window.currentStopIndex++;
            }
            updateTacticalDisplay();
        }
    }

    let currentTrackIndex = chainEntryIdx;
    let currentMatchIdx = chainEntryMatchIdx;
    let initialStartMatchIdx = chainEntryMatchIdx;
    let firstVisitedMatchIdx = -1;
    let activeUndoGuideTarget = null;
    let undoGuideRequestSeq = 0;
    let hasInitializedTrackIndex = chainEntryIdx > 0;
    let isSnappedToRoute = false;
    let offRouteStreakCount = 0;
    let offRouteFirstExceedMs = 0;
    let lastFollowGpsTimeMs = 0;
    let lastSkipWarnTimeMs = 0;
    const warnedSkipGapKeys = new Set();
    const progressCheckpoints = [];

    // 🧲 強制拉回線上（20 秒抗 GPS 飄移鎖線）狀態
    const FORCE_SNAP_LOCK_DURATION_MS = 20000;
    const FORCE_SNAP_STABLE_RELEASE_MS = 3000;
    let forceSnapLockUntilMs = 0;
    let forceSnapStableStartMs = 0;
    let lastRawFollowGpsLngLat = null;
    let lastFollowIsStationary = false;

    const releaseForceSnapLock = (isOffRouteNow = false) => {
        forceSnapLockUntilMs = 0;
        forceSnapStableStartMs = 0;
        if (window.followSnapLockUiTimer) {
            clearInterval(window.followSnapLockUiTimer);
            window.followSnapLockUiTimer = null;
        }
        updateTacticalSnapBackBtnUI(isOffRouteNow ? 'offroute' : 'normal', 0);
    };

    const markSegmentActuallyVisited = (segIdx) => {
        if (!visitedSegFlags || segIdx < 0 || segIdx >= visitedSegFlags.length) return;
        visitedSegFlags[segIdx] = 1;
        if (firstVisitedMatchIdx === -1 || segIdx < firstVisitedMatchIdx) {
            firstVisitedMatchIdx = segIdx;
        }
    };

    const recordProgressCheckpoint = (mIdx, tIdx, force = false) => {
        if (!isGeneralFollowNav || !followMatchSegments.length) return;
        const safeMIdx = Math.min(Math.max(mIdx, 0), followMatchSegments.length - 1);
        const curCumM = followMatchSegments[safeMIdx].cumM;
        const lastCp = progressCheckpoints[progressCheckpoints.length - 1];
        if (!force && lastCp && Math.abs(curCumM - lastCp.cumM) < 40) return;
        progressCheckpoints.push({ matchIdx: safeMIdx, trackIdx: tIdx, cumM: curCumM });
        if (progressCheckpoints.length > 30) progressCheckpoints.shift();
    };

    const undoProgressBtn = getOrCreateTacticalUndoProgressBtn();
    if (isGeneralFollowNav) {
        undoProgressBtn.classList.remove('hidden');
        undoProgressBtn.onclick = () => {
            if (!followMatchSegments.length || !visitedSegFlags) return;
            const prevMatchIdx = currentMatchIdx;
            const curCumM = followMatchSegments[Math.min(currentMatchIdx, followMatchSegments.length - 1)]?.cumM || 0;
            const safeFloorMatchIdx = (firstVisitedMatchIdx >= 0)
                ? Math.max(initialStartMatchIdx, firstVisitedMatchIdx)
                : initialStartMatchIdx;

            let targetMatchIdx = safeFloorMatchIdx;
            let targetTrackIdx = followMatchSegments[safeFloorMatchIdx]?.origIdx || 0;
            let rolledBackToSkippedGap = false;

            // 1. 優先在「首個實走節點之後」往回搜尋最近一段未實走卻被跳過／忽略的漏段起點
            const skippedGap = findNearestSkippedGapStart(followMatchSegments, visitedSegFlags, safeFloorMatchIdx, currentMatchIdx);
            if (skippedGap) {
                targetMatchIdx = skippedGap.gapStart;
                targetTrackIdx = followMatchSegments[targetMatchIdx]?.origIdx || 0;
                rolledBackToSkippedGap = true;
            } else {
                // 2. 若目前無漏段，維持往回退一小段合理緩衝距離作為保底（不低於首個實走節點邊界）
                while (progressCheckpoints.length > 1) {
                    const top = progressCheckpoints[progressCheckpoints.length - 1];
                    if (top.matchIdx >= currentMatchIdx || (curCumM - top.cumM) < 25) {
                        progressCheckpoints.pop();
                    } else {
                        break;
                    }
                }
                if (progressCheckpoints.length > 0 && progressCheckpoints[progressCheckpoints.length - 1].matchIdx < currentMatchIdx) {
                    const cp = progressCheckpoints.pop();
                    targetMatchIdx = Math.max(safeFloorMatchIdx, cp.matchIdx);
                    targetTrackIdx = followMatchSegments[targetMatchIdx]?.origIdx ?? cp.trackIdx;
                } else {
                    let backIdx = currentMatchIdx;
                    while (backIdx > safeFloorMatchIdx && (curCumM - followMatchSegments[backIdx].cumM) < 60) {
                        backIdx--;
                    }
                    targetMatchIdx = Math.max(safeFloorMatchIdx, backIdx);
                    targetTrackIdx = followMatchSegments[targetMatchIdx]?.origIdx || 0;
                }
            }

            currentMatchIdx = targetMatchIdx;
            currentTrackIndex = targetTrackIdx;
            window.activeFollowCurrentTrackIndex = currentTrackIndex;

            // 還原回退起點至原本進度間的未走狀態（解除誤變灰）與跳段警告紀錄
            for (let k = currentMatchIdx; k < visitedSegFlags.length; k++) {
                if (visitedSegFlags[k] === 1) visitedSegFlags[k] = 0;
            }
            warnedSkipGapKeys.clear();
            offRouteStreakCount = 0;
            offRouteFirstExceedMs = 0;

            // 還原回退點之後的轉彎與提醒播報狀態
            mappedEvents.forEach(ev => {
                if ((ev.ptIdx || 0) >= currentTrackIndex) {
                    ev.played = false;
                    ev.prePlayed = false;
                    if (ev.sourceEvent) {
                        ev.sourceEvent.played = false;
                        ev.sourceEvent.prePlayed = false;
                    }
                }
            });
            precomputedTurns.forEach(t => {
                if (t.turnIdx >= currentTrackIndex) {
                    t.announced = false;
                    triggeredTurnIndices.delete(t.turnIdx);
                }
            });

            if (!isPowerSaveMapPaused()) {
                updateProgressRouteLayers(pts, currentTrackIndex, null, 0);
                updateFollowSkippedSegmentsLayer(followMatchSegments, visitedSegFlags, currentMatchIdx, 0);
                updateFollowDirectionArrows(followMatchSegments, currentMatchIdx, 0);
                const progHud = computeFollowActiveProgress(currentTrackIndex);
                updateRouteProgressHud(progHud.idx, progHud.total);
            }

            // 3. 繪製貼合道路／既有路線節點的退回引導折線（嚴禁以起終點兩點直連飛鳥直線）
            const targetSeg = followMatchSegments[targetMatchIdx];
            if (targetSeg && Array.isArray(lastKnownLngLat) && lastKnownLngLat.length >= 2) {
                const distToTargetM = getDistanceKm(lastKnownLngLat[0], lastKnownLngLat[1], targetSeg.aLng, targetSeg.aLat) * 1000;
                if (distToTargetM > 20) {
                    activeUndoGuideTarget = {
                        matchIdx: targetMatchIdx,
                        lng: targetSeg.aLng,
                        lat: targetSeg.aLat
                    };
                    const fallbackCoords = buildRouteNodeFallbackGuideCoords(followMatchSegments, prevMatchIdx, targetMatchIdx);
                    if (fallbackCoords.length >= 2 && !isPowerSaveMapPaused()) {
                        setFollowUndoGuideCoords(fallbackCoords);
                    }
                    const reqSeq = ++undoGuideRequestSeq;
                    if (typeof window.ApproachNav?.requestDualEngineRoute === 'function') {
                        window.ApproachNav.requestDualEngineRoute(
                            lastKnownLngLat[0],
                            lastKnownLngLat[1],
                            targetSeg.aLng,
                            targetSeg.aLat,
                            currentHeading
                        ).then(res => {
                            if (reqSeq !== undoGuideRequestSeq || !activeUndoGuideTarget) return;
                            if (res && res.ok && Array.isArray(res.coords) && res.coords.length >= 3 && !res.isFallback) {
                                if (!isPowerSaveMapPaused()) {
                                    setFollowUndoGuideCoords(res.coords);
                                }
                            }
                        }).catch(() => {});
                    }
                } else {
                    activeUndoGuideTarget = null;
                    clearFollowUndoGuideLayer();
                }
            }

            vibrate([80, 40, 80]);
            showNavAlert('↩️', rolledBackToSkippedGap ? '已回退至未收漏段起點' : '已回退至上一路段進度', 'bg-amber-600');
        };
    } else {
        undoProgressBtn.classList.add('hidden');
        undoProgressBtn.onclick = null;
    }

    const snapBackBtn = getOrCreateTacticalSnapBackBtn();
    if (isGeneralFollowNav) {
        snapBackBtn.classList.remove('hidden');
        updateTacticalSnapBackBtnUI('normal', 0);
        snapBackBtn.onclick = () => {
            if (!followMatchSegments.length) return;
            const nowMs = Date.now();
            // 1. 立即清除偏離狀態與警示語音
            offRouteStreakCount = 0;
            offRouteFirstExceedMs = 0;
            wasOffRoute = false;
            offRouteWarning.classList.add('hidden');
            VoiceQueue.clear();
            window.lastOffRouteTime = nowMs;

            // 2. 依當前進度（往前及鄰近區段優先、避開對向車道）計算最近路線投影點並強制歸位
            const refLngLat = (Array.isArray(lastRawFollowGpsLngLat) && lastRawFollowGpsLngLat.length >= 2)
                ? lastRawFollowGpsLngLat
                : lastKnownLngLat;
            const refLng = Array.isArray(refLngLat) ? refLngLat[0] : NaN;
            const refLat = Array.isArray(refLngLat) ? refLngLat[1] : NaN;
            const snapped = findForceSnapBackMatchSegment(
                followMatchSegments,
                currentMatchIdx,
                refLng,
                refLat,
                currentHeading,
                !lastFollowIsStationary
            );

            if (snapped) {
                currentMatchIdx = snapped.matchIdx;
                currentTrackIndex = snapped.origIdx;
                window.activeFollowCurrentTrackIndex = currentTrackIndex;
                isSnappedToRoute = true;

                const snappedLngLat = [snapped.projLng, snapped.projLat];
                const snappedHeading = snapped.bearing;
                lastKnownLngLat = snappedLngLat;
                currentHeading = snappedHeading;

                if (!isPowerSaveMapPaused()) {
                    if (vehicleMarker) {
                        if (isEcoFollowNavEnabled) {
                            if (typeof vehicleAnimFrameId !== 'undefined' && vehicleAnimFrameId !== null) {
                                cancelAnimationFrame(vehicleAnimFrameId);
                                vehicleAnimFrameId = null;
                            }
                            vehicleVisualLngLat = [snappedLngLat[0], snappedLngLat[1]];
                            vehicleVisualHeading = snappedHeading;
                            vehicleMarker.setLngLat(snappedLngLat);
                            window.syncCarMovingState?.(false);
                        } else {
                            smoothMoveVehicleMarker(snappedLngLat, snappedHeading, 350);
                        }
                    }
                    const targetBearing = isHeadingUpMode ? snappedHeading : map.getBearing();
                    map.easeTo({
                        center: snappedLngLat,
                        bearing: targetBearing,
                        pitch: isEcoFollowNavEnabled ? 0 : 50,
                        offset: [0, 100],
                        duration: isEcoFollowNavEnabled ? 250 : 500
                    });
                    window.syncCarHeading?.(snappedHeading, targetBearing);

                    updateProgressRouteLayers(
                        pts,
                        currentTrackIndex,
                        { lng: snapped.projLng, lat: snapped.projLat, musicActive: snapped.musicActive },
                        0
                    );
                    updateFollowDirectionArrows(followMatchSegments, currentMatchIdx, 0);
                    const progHud = computeFollowActiveProgress(currentTrackIndex);
                    updateRouteProgressHud(progHud.idx, progHud.total);
                }
            }

            // 3. 啟動 20 秒抗 GPS 飄移鎖線緩衝期與按鈕倒數顯示
            forceSnapLockUntilMs = nowMs + FORCE_SNAP_LOCK_DURATION_MS;
            forceSnapStableStartMs = 0;
            updateTacticalSnapBackBtnUI('locked', FORCE_SNAP_LOCK_DURATION_MS / 1000);
            if (window.followSnapLockUiTimer) {
                clearInterval(window.followSnapLockUiTimer);
                window.followSnapLockUiTimer = null;
            }
            window.followSnapLockUiTimer = setInterval(() => {
                const remainMs = forceSnapLockUntilMs - Date.now();
                if (remainMs <= 0) {
                    releaseForceSnapLock(wasOffRoute);
                } else {
                    updateTacticalSnapBackBtnUI('locked', remainMs / 1000);
                }
            }, 1000);

            vibrate([60, 40, 60]);
            showNavAlert('🧲', '已強制拉回線上（啟動 20 秒抗飄移鎖線）', 'bg-emerald-600');
        };
    } else {
        snapBackBtn.classList.add('hidden');
        snapBackBtn.onclick = null;
    }

    window.activeFollowCurrentTrackIndex = chainEntryIdx;
    updateProgressRouteLayers(route.points, chainEntryIdx, null, 0);
    clearFollowSkippedSegmentsLayer();
    clearFollowUndoGuideLayer();
    if (isGeneralFollowNav) {
        updateFollowDirectionArrows(followMatchSegments, chainEntryMatchIdx, 0);
    } else {
        clearFollowDirectionArrows();
    }
    if (window.isFurnitureNavOrReplayActive) {
        hideRouteProgressHud();
        if (typeof renderAllFurnitureMapElements === 'function') renderAllFurnitureMapElements();
    } else {
        renderRouteMarkers(route);
        showRouteProgressHud(route);
        if (chainEntryIdx > 0) {
            const initProgHud = computeFollowActiveProgress(chainEntryIdx);
            updateRouteProgressHud(initProgHud.idx, initProgHud.total);
        }
    }
    setCameraFollow(true);
    const chainEntryLngLat = (chainEntryIdx > 0 && pts[chainEntryIdx])
        ? [pts[chainEntryIdx].lng, pts[chainEntryIdx].lat]
        : null;
    window.ApproachNav?.onFollowStart(route, lastKnownLngLat, chainEntryLngLat, Boolean(chainStartInfo?.fromChain));

    // 🚀 按下導航瞬間，強制將鏡頭拉近到「實戰特寫視角」（省電模式改為 2D 平面 pitch: 0）
    const initBearing = isHeadingUpMode ? currentHeading : 0;
    vehicleVisualHeading = currentHeading;
    if (isEcoFollowNavEnabled) {
        window.syncCarMovingState?.(false);
    }
    map.flyTo({
        center: lastKnownLngLat,
        zoom: 19.5, // 💡 導航專用的超近巷弄特寫視角（較原 18.5 再放大 +1.0 級）
        pitch: isEcoFollowNavEnabled ? 0 : 50,
        bearing: initBearing,
        offset: [0, 100],
        duration: isEcoFollowNavEnabled ? 600 : 1500
    });
    window.syncCarHeading?.(currentHeading, initBearing);

    await requestScreenWakeLock();

    // 🔋 低功耗防發燙節流狀態：鏡頭至少間隔 1.5s 或位移 >= 3m 才重繪；路線圖層僅進度推進時才呼叫 setData()
    let lastFollowCamUpdateMs = 0;
    let lastFollowCamLngLat = null;
    let lastRenderedRouteTrackIdx = chainEntryIdx;
    let lastRenderedRouteSnapLngLat = null;
    let lastRenderedSkippedMatchIdx = -1;
    let lastRenderedArrowsMatchIdx = chainEntryMatchIdx;

    activeFollowGpsHandler = pos => {
        markGpsUpdateReceived();
        const filtered = processFilteredGpsPosition(pos);
        if (!filtered) return; // 剔除 accuracy > 45m 低精度與 > 160km/h 衛星反射瞬移

        updateNavSpeedFromGpsPosition(pos, filtered);

        const lng = filtered.lng, lat = filtered.lat;
        lastRawFollowGpsLngLat = [lng, lat];
        lastFollowIsStationary = Boolean(filtered.isStationary);
        const rawGpsHeading = (typeof pos?.coords?.heading === 'number' && !isNaN(pos.coords.heading) && pos.coords.heading >= 0)
            ? pos.coords.heading
            : null;
        const heading = (typeof filtered.heading === 'number' && !isNaN(filtered.heading))
            ? filtered.heading
            : (rawGpsHeading !== null ? rawGpsHeading : currentHeading);
        currentHeading = heading;
        vehicleVisualHeading = heading;

        if (typeof window.onFleetPositionUpdate === 'function') {
            window.onFleetPositionUpdate(lat, lng);
        }

        const rawPosSpeedMps = (typeof pos?.coords?.speed === 'number' && !isNaN(pos.coords.speed) && pos.coords.speed >= 0)
            ? pos.coords.speed
            : null;
        const isEffectivelyStationary = Boolean(
            filtered.isStationary ||
            ((typeof filtered.speedKmh === 'number' && filtered.speedKmh < 1.0) && (rawPosSpeedMps === null || rawPosSpeedMps < 0.3))
        );
        window.Calibration?.feed({
            lat,
            lng,
            accuracy: typeof filtered.accuracy === 'number' ? filtered.accuracy : pos?.coords?.accuracy,
            heading,
            isStationary: isEffectivelyStationary,
            progressIdx: window.activeFollowCurrentTrackIndex
        });

        const updateFollowVehicleAndCamera = (targetLngLat, targetHeading, forceUpdate = false) => {
            if (isPowerSaveMapPaused()) return;
            // 車速為 0 或靜止停等時，暫停不必要鏡頭重繪與旋轉，避免 GPU 60fps 空轉發燙
            if (!forceUpdate && !filtered.isWakeupFix && isEffectivelyStationary) {
                if (isEcoFollowNavEnabled) {
                    window.syncCarMovingState?.(false);
                }
                return;
            }

            if (vehicleMarker) {
                if (isEcoFollowNavEnabled) {
                    // 省電模式：直接更新靜態車標座標與朝向，停止 60fps 補間與動態幀動畫
                    if (typeof vehicleAnimFrameId !== 'undefined' && vehicleAnimFrameId !== null) {
                        cancelAnimationFrame(vehicleAnimFrameId);
                        vehicleAnimFrameId = null;
                    }
                    vehicleVisualLngLat = [targetLngLat[0], targetLngLat[1]];
                    vehicleVisualHeading = targetHeading;
                    vehicleMarker.setLngLat(targetLngLat);
                    window.syncCarMovingState?.(false);
                } else {
                    smoothMoveVehicleMarker(targetLngLat, targetHeading, 750);
                }
            }

            const allowPullBack = (typeof canAutoPullBack === 'function') ? canAutoPullBack() : isFollowingCamera;
            if (allowPullBack && !isTemporarilyPanning) {
                const camNow = Date.now();
                const camElapsedMs = camNow - lastFollowCamUpdateMs;
                const camMovedM = lastFollowCamLngLat
                    ? getDistanceKm(lastFollowCamLngLat[0], lastFollowCamLngLat[1], targetLngLat[0], targetLngLat[1]) * 1000
                    : Infinity;
                // 鏡頭節流：至少間隔 1.5 秒以上，或位移超過 3 公尺才更新地圖中心與旋轉角度
                if (forceUpdate || filtered.isWakeupFix || camElapsedMs >= 1500 || camMovedM >= 3) {
                    lastFollowCamUpdateMs = camNow;
                    lastFollowCamLngLat = [targetLngLat[0], targetLngLat[1]];
                    const targetZoom = getDynamicZoomBySpeed(filtered.speedKmh);
                    const targetBearing = isHeadingUpMode ? targetHeading : map.getBearing();
                    const camOpts = {
                        center: targetLngLat,
                        zoom: targetZoom,
                        bearing: targetBearing,
                        offset: [0, 100],
                        ...(isEcoFollowNavEnabled ? { pitch: 0 } : {})
                    };
                    if (isEcoFollowNavEnabled) {
                        map.easeTo({ ...camOpts, duration: 350 });
                    } else {
                        map.easeTo({ ...camOpts, duration: 600 });
                    }
                }
            }
            window.syncCarHeading?.(targetHeading, map ? map.getBearing() : 0);
        };

        if (!isGeneralFollowNav) {
            updateFollowVehicleAndCamera(lastKnownLngLat, heading, false);
        }

        // 計算距起點與距正式路線最短距離：優先僅在尚未啟動正式任務或偏離時掃描，避免每秒全路線遍歷耗 CPU
        const distToStart = getDistanceKm(lng, lat, pts[0].lng, pts[0].lat) * 1000;
        let minDistToFormalRoute = Infinity;
        if (!hasAnnouncedStart) {
            for (let i = 0; i < pts.length; i++) {
                const dM = getDistanceKm(lng, lat, pts[i].lng, pts[i].lat) * 1000;
                if (dM < minDistToFormalRoute) minDistToFormalRoute = dM;
            }
        } else {
            // 已進入正式任務：優先比對目前索引前後局部區段（-15 ~ +35），大幅降低每秒運算量
            const localLo = Math.max(0, currentTrackIndex - 15);
            const localHi = Math.min(pts.length - 1, currentTrackIndex + 35);
            for (let i = localLo; i <= localHi; i++) {
                const dM = getDistanceKm(lng, lat, pts[i].lng, pts[i].lat) * 1000;
                if (dM < minDistToFormalRoute) minDistToFormalRoute = dM;
            }
        }
        const preStartRouteMatch = (isGeneralFollowNav && !hasAnnouncedStart && followMatchSegments.length > 0)
            ? findInitialBestMatchSegment(followMatchSegments, lng, lat, heading, !filtered.isStationary, distToStart <= 80)
            : null;
        if (preStartRouteMatch && preStartRouteMatch.distMeters < minDistToFormalRoute) {
            minDistToFormalRoute = preStartRouteMatch.distMeters;
        }

        window.ApproachNav?.onGpsUpdate({
            lng,
            lat,
            heading,
            speedKmh: filtered.speedKmh,
            rawSpeedMps: (typeof pos?.coords?.speed === 'number' ? pos.coords.speed : null),
            route,
            minDistToRoute: minDistToFormalRoute,
            distToStart,
            hasAnnouncedStart
        });

        // 🛡️ 前往起點導航中：若車輛已實際進入起點（<= 45m）或順向行經正式路線區段（垂直距離 <= 35m），立即無縫切換至正式遵循導航並啟動經過變灰
        let justTransitionedFromApproach = false;
        if (window.ApproachNav?.isActive()) {
            const enteredRouteDuringApproach = (
                distToStart <= 45 ||
                (preStartRouteMatch && preStartRouteMatch.distMeters <= FOLLOW_VISIT_RADIUS_METERS && preStartRouteMatch.headingAligned)
            );
            if (enteredRouteDuringApproach) {
                window.ApproachNav.stop(false);
                justTransitionedFromApproach = true;
            } else {
                const approachSnap = window.ApproachNav?.getSnappedPosition?.();
                const approachDisplayLngLat = approachSnap ? [approachSnap.lng, approachSnap.lat] : lastKnownLngLat;
                const approachDisplayHeading = (approachSnap && typeof approachSnap.bearing === 'number' && !filtered.isStationary)
                    ? approachSnap.bearing
                    : heading;
                if (approachSnap) {
                    lastKnownLngLat = approachDisplayLngLat;
                    currentHeading = approachDisplayHeading;
                }
                if (isGeneralFollowNav) updateFollowVehicleAndCamera(approachDisplayLngLat, approachDisplayHeading, false);
                return;
            }
        }

        // 尚未抵達起點或正式路線前（待命前往起點階段）：抵達起點或正式路線 45m 內即啟動正式任務與經過變灰
        if (!hasAnnouncedStart) {
            if (justTransitionedFromApproach || distToStart <= 45 || minDistToFormalRoute <= 45) {
                hasAnnouncedStart = true;
                justTransitionedFromApproach = true;
                window.ApproachNav?.onGpsUpdate({
                    lng,
                    lat,
                    heading,
                    speedKmh: filtered.speedKmh,
                    rawSpeedMps: (typeof pos?.coords?.speed === 'number' ? pos.coords.speed : null),
                    route,
                    minDistToRoute: minDistToFormalRoute,
                    distToStart,
                    hasAnnouncedStart: true
                });
                document.getElementById('appStatusTitle').innerText = `導航：${route.name}`;
                showNavAlert('✅', '抵達路線，開始任務', 'bg-green-600');
                speakText("我們任務開始，路上請注意安全。");
                vibrate([200, 100, 200]);
            } else {
                if (isGeneralFollowNav) updateFollowVehicleAndCamera(lastKnownLngLat, heading, false);
                if (!window.ApproachNav?.isPromptVisible?.()) {
                    document.getElementById('appStatusTitle').innerText = `前往起點 (${Math.round(distToStart)}m)`;
                }
                return;
            }
        }

        // 即時計算路線進度索引 currentTrackIndex（僅於真正抵達起點並進入正式遵循導航後才開始更新）：
        // 1. 初次進入導航：起點 80m 內優先由起點端匹配；半路切入則找最近軌跡段（排除終點末端）
        // 2. 導航進行中：嚴格限制在前方滑動視窗（沿線約 150~250m 內）順序推進，防止折返重疊跳號
        const prevTrackIndex = currentTrackIndex;
        const nowGpsMs = Date.now();
        const dtGpsSec = lastFollowGpsTimeMs > 0 ? Math.min(Math.max((nowGpsMs - lastFollowGpsTimeMs) / 1000, 0.5), 6) : 1.5;
        lastFollowGpsTimeMs = nowGpsMs;
        const rawSpeedKmh = (typeof pos?.coords?.speed === 'number' && !isNaN(pos.coords.speed) && pos.coords.speed > 0)
            ? pos.coords.speed * 3.6
            : 0;
        const estSpeedKmh = Math.max(typeof filtered.speedKmh === 'number' ? filtered.speedKmh : 0, rawSpeedKmh);
        // 依車速與時間差動態限制單次最大前進距離（35m ~ 90m），徹底禁止迴轉壓線跳躍至遠端路段
        const maxSingleStepForwardM = Math.min(90, Math.max(35, (estSpeedKmh / 3.6) * dtGpsSec * 1.8 + 25));

        let progressInfo;
        let matchResult = null;
        if (!hasInitializedTrackIndex) {
            if (isGeneralFollowNav && followMatchSegments.length > 0) {
                // 🚀 啟動導航當下：允許一次性全域順向對齊（支援中途才開導航，不會強迫回起點或誤報漏段）
                const preferStart = (distToStart <= 80);
                matchResult = findInitialBestMatchSegment(followMatchSegments, lng, lat, heading, !filtered.isStationary, preferStart);
                if (matchResult) {
                    initialStartMatchIdx = matchResult.matchIdx;
                    currentMatchIdx = matchResult.matchIdx;
                    currentTrackIndex = matchResult.origIdx;
                    if (visitedSegFlags) {
                        for (let k = 0; k < initialStartMatchIdx; k++) {
                            visitedSegFlags[k] = 2; // 導航啟動前已過段（不視為漏段）
                        }
                        if (matchResult.distMeters <= FOLLOW_VISIT_RADIUS_METERS) {
                            markSegmentActuallyVisited(currentMatchIdx);
                        }
                    }
                    recordProgressCheckpoint(currentMatchIdx, currentTrackIndex, true);
                }
                progressInfo = {
                    trackIndex: currentTrackIndex,
                    minDistMeters: matchResult ? matchResult.distMeters : minDistToFormalRoute
                };
            } else {
                progressInfo = (typeof findInitialFollowTrackIndex === 'function')
                    ? findInitialFollowTrackIndex(pts, lng, lat, heading, !filtered.isStationary, followCumMeters)
                    : computeNextTrackIndex(pts, currentTrackIndex, lng, lat, heading, !filtered.isStationary, followCumMeters);
                currentTrackIndex = progressInfo.trackIndex;
            }
            hasInitializedTrackIndex = true;
            // 若為半路切入（距起點 > 80m 且起算索引 > 0），將起始點之前的舊事件與舊轉彎標記為已略過避免回溯誤報
            if (currentTrackIndex > 0) {
                mappedEvents.forEach(ev => {
                    if ((ev.ptIdx || 0) < currentTrackIndex - 2) {
                        ev.played = true;
                        ev.prePlayed = true;
                    }
                });
                precomputedTurns.forEach(t => {
                    if (t.turnIdx <= currentTrackIndex) {
                        t.announced = true;
                        triggeredTurnIndices.add(t.turnIdx);
                    }
                });
            }
        } else if (isGeneralFollowNav && followMatchSegments.length > 0) {
            const prevMatchIdx = currentMatchIdx;
            matchResult = matchGpsToFollowTrackWindow(
                followMatchSegments,
                currentMatchIdx,
                lng,
                lat,
                heading,
                !filtered.isStationary,
                maxSingleStepForwardM
            );

            // 若目前處於繞路偏離狀態，嘗試向前重新銜接（嚴格要求 <= 35m 且方向順向 <= 65°）
            let didDetourReattach = false;
            if ((!matchResult || matchResult.distMeters > FOLLOW_SNAP_RADIUS_METERS) && wasOffRoute) {
                const reattach = findDetourReattachMatchSegment(
                    followMatchSegments,
                    currentMatchIdx,
                    lng,
                    lat,
                    heading,
                    !filtered.isStationary
                );
                if (reattach) {
                    recordProgressCheckpoint(prevMatchIdx, currentTrackIndex, true);
                    matchResult = reattach;
                    didDetourReattach = true;
                }
            }

            // 🛡️ 防迴轉壓線跳段核心：僅在「距離合理」且「行進方向順向（夾角 <= 75°）」時才允許推進進度與標記實際經過
            if (matchResult && matchResult.distMeters <= FOLLOW_SNAP_RADIUS_METERS && matchResult.headingAligned) {
                const nextMatchIdx = matchResult.matchIdx;
                if (nextMatchIdx >= currentMatchIdx) {
                    const prevCumM = followMatchSegments[prevMatchIdx]?.cumM || 0;
                    const nextCumM = followMatchSegments[nextMatchIdx]?.cumM || 0;
                    const advanceM = nextCumM - prevCumM;

                    currentMatchIdx = nextMatchIdx;
                    currentTrackIndex = Math.max(currentTrackIndex, matchResult.origIdx);

                    // 逐段實際經過驗證：凡在合理吸附半徑內（<= 45m）順向推進即標記通過，避免 35~45m 夾縫造成假漏段；
                    // 非繞路重接（!didDetourReattach）時，中間段回補上限對齊單步視窗上限（maxSingleStepForwardM + 10），防止 GPS 延遲跳步誤報
                    if (visitedSegFlags) {
                        markSegmentActuallyVisited(currentMatchIdx);
                        const normalBackfillMaxM = Math.max(45, maxSingleStepForwardM + 10);
                        if (!didDetourReattach && advanceM <= normalBackfillMaxM) {
                            for (let k = prevMatchIdx; k <= currentMatchIdx; k++) {
                                if (visitedSegFlags[k] === 0) markSegmentActuallyVisited(k);
                            }
                        }
                    }
                    recordProgressCheckpoint(currentMatchIdx, currentTrackIndex, didDetourReattach);
                } else if (visitedSegFlags && matchResult.distMeters <= FOLLOW_VISIT_RADIUS_METERS) {
                    // 若駕駛繞回補收先前被跳過的橘紅警示路段，實際壓過後即標記已通過
                    markSegmentActuallyVisited(nextMatchIdx);
                }
            }

            // 若目前有顯示「退回漏段起點引導線」，當車輛已回到漏段起點（<= 30m）或重新接上該節點時自動清除
            if (activeUndoGuideTarget) {
                const distToUndoTargetM = getDistanceKm(lng, lat, activeUndoGuideTarget.lng, activeUndoGuideTarget.lat) * 1000;
                const rejoinedUndoNode = Boolean(
                    matchResult &&
                    matchResult.distMeters <= 30 &&
                    Math.abs(matchResult.matchIdx - activeUndoGuideTarget.matchIdx) <= 3
                );
                if (distToUndoTargetM <= 30 || rejoinedUndoNode) {
                    activeUndoGuideTarget = null;
                    undoGuideRequestSeq++;
                    clearFollowUndoGuideLayer();
                }
            }

            // 檢查啟動點至目前進度之間是否存在 > 50 公尺的連續未實際經過路段（跳段漏收主動語音＋畫面防呆）
            if (visitedSegFlags && currentMatchIdx > initialStartMatchIdx) {
                let gapMeters = 0;
                let gapStartIdx = -1;
                for (let k = initialStartMatchIdx; k < currentMatchIdx; k++) {
                    if (visitedSegFlags[k] === 0) {
                        if (gapStartIdx === -1) gapStartIdx = k;
                        gapMeters += followMatchSegments[k].lenM;
                    } else {
                        if (gapMeters > FOLLOW_SKIP_WARN_MIN_METERS) {
                            const gapKey = String(gapStartIdx);
                            if (!warnedSkipGapKeys.has(gapKey) && (nowGpsMs - lastSkipWarnTimeMs) > 20000) {
                                warnedSkipGapKeys.add(gapKey);
                                lastSkipWarnTimeMs = nowGpsMs;
                                autoWakeScreen();
                                showNavAlert('⚠️', '注意：中間有路段未經過，請確認是否漏收', 'bg-orange-600');
                                speakText('注意，中間有路段未經過，請確認是否漏收');
                                vibrate([250, 100, 250]);
                                autoSleepScreen();
                            }
                        }
                        gapMeters = 0;
                        gapStartIdx = -1;
                    }
                }
                if (gapMeters > FOLLOW_SKIP_WARN_MIN_METERS && gapStartIdx !== -1) {
                    const gapKey = String(gapStartIdx);
                    if (!warnedSkipGapKeys.has(gapKey) && (nowGpsMs - lastSkipWarnTimeMs) > 20000) {
                        warnedSkipGapKeys.add(gapKey);
                        lastSkipWarnTimeMs = nowGpsMs;
                        autoWakeScreen();
                        showNavAlert('⚠️', '注意：中間有路段未經過，請確認是否漏收', 'bg-orange-600');
                        speakText('注意，中間有路段未經過，請確認是否漏收');
                        vibrate([250, 100, 250]);
                        autoSleepScreen();
                    }
                }
            }

            progressInfo = {
                trackIndex: currentTrackIndex,
                minDistMeters: matchResult ? matchResult.distMeters : computeNextTrackIndex(pts, currentTrackIndex, lng, lat, heading, !filtered.isStationary, followCumMeters).minDistMeters
            };
        } else {
            progressInfo = computeNextTrackIndex(pts, currentTrackIndex, lng, lat, heading, !filtered.isStationary, followCumMeters);
            currentTrackIndex = progressInfo.trackIndex;
        }
        window.activeFollowCurrentTrackIndex = currentTrackIndex;
        const minDist = progressInfo.minDistMeters;
        let isOffRoute = true;

        if (isGeneralFollowNav) {
            const rawDistToTrack = matchResult ? matchResult.distMeters : minDist;

            // 🧲 20 秒抗 GPS 飄移鎖線檢查：若期間實際 GPS 誤差已穩定回到正常路線範圍（<= 35m）連續 3 秒以上，自動無縫解除鎖線
            if (forceSnapLockUntilMs > nowGpsMs) {
                if (rawDistToTrack <= FOLLOW_VISIT_RADIUS_METERS) {
                    if (forceSnapStableStartMs === 0) {
                        forceSnapStableStartMs = nowGpsMs;
                    } else if ((nowGpsMs - forceSnapStableStartMs) >= FORCE_SNAP_STABLE_RELEASE_MS) {
                        releaseForceSnapLock(false);
                    }
                } else {
                    forceSnapStableStartMs = 0;
                }
            } else if (forceSnapLockUntilMs > 0) {
                releaseForceSnapLock(false);
            }

            const isForceSnapLocked = forceSnapLockUntilMs > nowGpsMs;
            const wasAlreadySnapped = isSnappedToRoute;

            if (isForceSnapLocked) {
                // 鎖線緩衝期間：無論 GPS 是否橫向飄移，皆強制投影貼齊路線、維持正常前進與轉彎提醒，暫不觸發偏離警報
                if (!matchResult || matchResult.distMeters > FOLLOW_SNAP_RADIUS_METERS || !matchResult.headingAligned) {
                    const lockedMatch = findForceSnapBackMatchSegment(
                        followMatchSegments,
                        currentMatchIdx,
                        lng,
                        lat,
                        heading,
                        !filtered.isStationary
                    );
                    if (lockedMatch) {
                        matchResult = lockedMatch;
                        if (lockedMatch.matchIdx >= currentMatchIdx && (lockedMatch.matchIdx - currentMatchIdx) <= 40) {
                            const prevLockedMatchIdx = currentMatchIdx;
                            currentMatchIdx = lockedMatch.matchIdx;
                            currentTrackIndex = Math.max(currentTrackIndex, lockedMatch.origIdx);
                            window.activeFollowCurrentTrackIndex = currentTrackIndex;
                            if (visitedSegFlags) {
                                for (let k = prevLockedMatchIdx; k <= currentMatchIdx; k++) {
                                    if (visitedSegFlags[k] === 0) markSegmentActuallyVisited(k);
                                }
                            }
                        }
                    }
                }
                isSnappedToRoute = true;
                offRouteStreakCount = 0;
                offRouteFirstExceedMs = 0;
                isOffRoute = false;
                wasOffRoute = false;
                offRouteWarning.classList.add('hidden');

                if (matchResult) {
                    const snappedLngLat = [matchResult.projLng, matchResult.projLat];
                    const snappedHeading = matchResult.bearing;
                    lastKnownLngLat = snappedLngLat;
                    currentHeading = snappedHeading;
                    updateFollowVehicleAndCamera(snappedLngLat, snappedHeading, !wasAlreadySnapped);
                } else {
                    updateFollowVehicleAndCamera(lastKnownLngLat, currentHeading, false);
                }
            } else {
                const gpsAcc = (typeof filtered.accuracy === 'number' && !isNaN(filtered.accuracy)) ? filtered.accuracy : 0;
                const accBufferM = gpsAcc > 15
                    ? Math.min(FOLLOW_OFF_ROUTE_MAX_METERS - FOLLOW_OFF_ROUTE_BASE_METERS, (gpsAcc - 15) * 0.5)
                    : 0;
                const offRouteThresholdM = Math.min(FOLLOW_OFF_ROUTE_MAX_METERS, FOLLOW_OFF_ROUTE_BASE_METERS + accBufferM);
                const rawHardwareKmh = (typeof pos?.coords?.speed === 'number' && !isNaN(pos.coords.speed) && pos.coords.speed > 0)
                    ? pos.coords.speed * 3.6
                    : 0;
                const speedKmhForOffRoute = Math.max(typeof filtered.speedKmh === 'number' ? filtered.speedKmh : 0, rawHardwareKmh);

                if (matchResult && rawDistToTrack <= FOLLOW_SNAP_RADIUS_METERS) {
                    isSnappedToRoute = true;
                    offRouteStreakCount = 0;
                    offRouteFirstExceedMs = 0;
                    isOffRoute = false;
                    offRouteWarning.classList.add('hidden');
                    if (wasOffRoute) {
                        speakText("已重新回到原定路線。");
                        wasOffRoute = false;
                    }
                } else if (rawDistToTrack > offRouteThresholdM) {
                    if (speedKmhForOffRoute > FOLLOW_OFF_ROUTE_MIN_SPEED_KMH) {
                        offRouteStreakCount++;
                        if (offRouteFirstExceedMs === 0) offRouteFirstExceedMs = Date.now();
                        const offRouteElapsedMs = Date.now() - offRouteFirstExceedMs;
                        if (offRouteStreakCount >= FOLLOW_OFF_ROUTE_STREAK_LIMIT || offRouteElapsedMs >= FOLLOW_OFF_ROUTE_DURATION_MS) {
                            isSnappedToRoute = false;
                            isOffRoute = true;
                            wasOffRoute = true;
                            offRouteWarning.classList.remove('hidden');
                            if (Date.now() - window.lastOffRouteTime > 15000) {
                                speakText("已偏離路線，請注意。");
                                vibrate([200, 100, 200]);
                                autoWakeScreen();
                                window.lastOffRouteTime = Date.now();
                            }
                        } else {
                            isOffRoute = wasOffRoute;
                        }
                    } else {
                        isOffRoute = wasOffRoute;
                    }
                } else {
                    // 磁吸滯後緩衝區（45m ~ offRouteThresholdM）：維持原吸附狀態不抖動
                    isOffRoute = !isSnappedToRoute && wasOffRoute;
                }

                updateTacticalSnapBackBtnUI(isOffRoute ? 'offroute' : 'normal', 0);

                if (isSnappedToRoute && matchResult && matchResult.headingAligned) {
                    const snappedLngLat = [matchResult.projLng, matchResult.projLat];
                    const snappedHeading = matchResult.bearing;
                    lastKnownLngLat = snappedLngLat;
                    currentHeading = snappedHeading;
                    updateFollowVehicleAndCamera(snappedLngLat, snappedHeading, !wasAlreadySnapped);
                } else {
                    updateFollowVehicleAndCamera([lng, lat], heading, wasAlreadySnapped);
                }
            }
        }

        // 👾 動態軌跡變色（小精靈吃路線）：僅在進度節點推進或位移達門檻時才呼叫 setData()，大幅降低 CPU/GPU 重繪負荷
        if (!isPowerSaveMapPaused()) {
            const exactSnapPos = (isGeneralFollowNav && isSnappedToRoute && matchResult && matchResult.headingAligned)
                ? { lng: matchResult.projLng, lat: matchResult.projLat, musicActive: matchResult.musicActive }
                : null;
            const snapDeltaM = (exactSnapPos && lastRenderedRouteSnapLngLat)
                ? getDistanceKm(lastRenderedRouteSnapLngLat[0], lastRenderedRouteSnapLngLat[1], exactSnapPos.lng, exactSnapPos.lat) * 1000
                : (exactSnapPos ? Infinity : 0);
            const minSnapRedrawM = isEcoFollowNavEnabled ? 10 : 5;
            const shouldRedrawProgressRoute = Boolean(
                justTransitionedFromApproach ||
                currentTrackIndex !== lastRenderedRouteTrackIdx ||
                snapDeltaM >= minSnapRedrawM
            );
            if (shouldRedrawProgressRoute) {
                lastRenderedRouteTrackIdx = currentTrackIndex;
                lastRenderedRouteSnapLngLat = exactSnapPos ? [exactSnapPos.lng, exactSnapPos.lat] : null;
                updateProgressRouteLayers(pts, currentTrackIndex, exactSnapPos, justTransitionedFromApproach ? 0 : 300);
            }
            if (isGeneralFollowNav && followMatchSegments.length > 0) {
                if (justTransitionedFromApproach || currentMatchIdx !== lastRenderedSkippedMatchIdx) {
                    lastRenderedSkippedMatchIdx = currentMatchIdx;
                    updateFollowSkippedSegmentsLayer(followMatchSegments, visitedSegFlags, currentMatchIdx, justTransitionedFromApproach ? 0 : 400);
                }
                if (justTransitionedFromApproach || currentMatchIdx !== lastRenderedArrowsMatchIdx) {
                    lastRenderedArrowsMatchIdx = currentMatchIdx;
                    updateFollowDirectionArrows(followMatchSegments, currentMatchIdx, justTransitionedFromApproach ? 0 : 500);
                }
                if (justTransitionedFromApproach || currentTrackIndex !== prevTrackIndex) {
                    const progHud = computeFollowActiveProgress(currentTrackIndex);
                    updateRouteProgressHud(progHud.idx, progHud.total);
                }
            }
        }

        if (window.stopsQueue && window.currentStopIndex < window.stopsQueue.length) {
            const targetStop = window.stopsQueue[window.currentStopIndex];
            const distToStop = getDistanceKm(lng, lat, targetStop.lng, targetStop.lat) * 1000;
            const indexDiff = currentTrackIndex - targetStop.ptIdx;
            
            // 🚀 核心修復：距離嚴格縮小為 15 公尺，並加入「軌跡進度鎖」(防止隔壁巷子誤觸)
            const isNearStop = (distToStop <= 15 && Math.abs(indexDiff) <= 30);
            const isPassedStop = (indexDiff >= 0 && indexDiff <= 15); // 順著軌跡剛好開過頭

            if (isNearStop || isPassedStop) {
                const nowTime = new Date(), [hours, minutes] = (targetStop.scheduled_time || "00:00").split(':');
                const targetTime = new Date(); targetTime.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0, 0);
                
                const diffSecs = Math.floor((targetTime - nowTime) / 1000);
                let timeVoice = "";
                if (diffSecs > 60) timeVoice = `提早 ${Math.floor(diffSecs/60)} 分鐘`;
                else if (diffSecs < -60) timeVoice = `延遲 ${Math.floor(Math.abs(diffSecs)/60)} 分鐘`;
                else timeVoice = "準點";

                if (!targetStop.scheduled_time) {
                    const nextStop = window.stopsQueue[window.currentStopIndex + 1];
                    speakText(nextStop
                        ? `已到達${targetStop.stop_name}，下一站${nextStop.stop_name || '定點收運'}`
                        : `已到達${targetStop.stop_name}，本趟收運完成`);
                } else {
                    speakText(`抵達 ${targetStop.stop_name}，${timeVoice}`);
                }
                window.currentStopIndex++; updateTacticalDisplay(); 
            }
        }

        if (!hasAnnouncedEnd && pts.length >= 2) {
            const totalPoints = pts.length;
            const totalRouteMeters = Array.isArray(followCumMeters) && followCumMeters.length === totalPoints
                ? (followCumMeters[totalPoints - 1] || 0)
                : 0;
            const traveledMeters = Array.isArray(followCumMeters) && followCumMeters.length === totalPoints
                ? (followCumMeters[currentTrackIndex] || 0)
                : 0;
            const remainingRouteMeters = Math.max(0, totalRouteMeters - traveledMeters);

            // 條件 1（節點進度門檻）：currentTrackIndex 已進入整條路線最後尾段（>= totalPoints - 15 或剩餘軌跡長度 < 80m，且至少已完成後半段路線）
            const minTailIndex = totalPoints > 20
                ? (totalPoints - 15)
                : Math.max(1, Math.ceil(totalPoints * 0.75));
            const isAtRouteTail = (
                currentTrackIndex >= minTailIndex ||
                (totalRouteMeters > 80 && remainingRouteMeters < 80 && currentTrackIndex >= Math.ceil(totalPoints * 0.6))
            );

            // 條件 2（實際距離門檻）：車輛與終點 E 的實際直線距離 < 25 公尺
            const distToEnd = getDistanceKm(lng, lat, pts[totalPoints - 1].lng, pts[totalPoints - 1].lat) * 1000;

            // 雙重鎖定：必須同時滿足「已進入路線尾段進度」與「距終點 E < 25m」才可播報導航結束或自動接續下一段
            if (isAtRouteTail && distToEnd < 25) {
                hasAnnouncedEnd = true;
                const followChainPlan = (isGeneralFollowNav && typeof getActiveAutoChainPlanForRoute === 'function')
                    ? getActiveAutoChainPlanForRoute(route, activeFollowWeekday)
                    : null;
                if (followChainPlan && !window.autoChainVisitedRouteIds?.has(String(followChainPlan.targetRoute.id))) {
                    window.autoChainVisitedRouteIds?.add(String(route.id));
                    autoWakeScreen();
                    speakText('本段完成，自動接續下一段');
                    const entrySuffix = followChainPlan.entryNodeIdx > 0 ? `（自 ${followChainPlan.entryLabel} 切入）` : '';
                    showNavAlert('🔗', `本段完成，自動接續：${followChainPlan.targetRoute.name}${entrySuffix}`, 'bg-emerald-600');
                    selectedRouteIdx = followChainPlan.targetIdx;
                    window.pendingAutoChainStart = {
                        routeId: followChainPlan.targetRoute.id,
                        entryNodeIdx: followChainPlan.entryNodeIdx,
                        entryLabel: followChainPlan.entryLabel,
                        fromChain: true
                    };
                    setTimeout(() => {
                        if (followWatchId !== null) {
                            document.getElementById('startFollowBtn')?.click();
                        }
                    }, 900);
                } else {
                    speakText("已抵達路線終點，本次清運任務結束，辛苦了！");
                    document.getElementById('tacticalTimePanel').classList.add('hidden');
                }
            }
        }

        if (!isGeneralFollowNav) {
            if (minDist < 25) {
                isOffRoute = false; offRouteWarning.classList.add('hidden');
                if (wasOffRoute) { speakText("已重新回到原定路線。"); wasOffRoute = false; }
            } else {
                isOffRoute = true; wasOffRoute = true; offRouteWarning.classList.remove('hidden');
                if (Date.now() - window.lastOffRouteTime > 15000) {
                    speakText("已偏離路線，請注意。"); vibrate([200, 100, 200]); autoWakeScreen();
                    window.lastOffRouteTime = Date.now();
                }
            }
        }

        // 📅 防誤入主動語音提醒：接近「今日免進支線」入口前約 40～60 公尺時，播報免進請直行提示
        if (!isOffRoute && inactiveDaySegments.length > 0) {
            const curAlongMForDay = (Array.isArray(followCumMeters) && followCumMeters.length === pts.length)
                ? (followCumMeters[currentTrackIndex] || 0)
                : 0;
            for (let sIdx = 0; sIdx < inactiveDaySegments.length; sIdx++) {
                const seg = inactiveDaySegments[sIdx];
                if (!seg || announcedInactiveDayBranchIds.has(seg.id)) continue;
                const entryPt = pts[seg.startIdx];
                if (!entryPt) continue;
                const entryAlongM = (Array.isArray(followCumMeters) && followCumMeters.length === pts.length)
                    ? (followCumMeters[seg.startIdx] || 0)
                    : 0;
                const alongToEntryM = entryAlongM - curAlongMForDay;
                if (currentTrackIndex > seg.startIdx + 1 || alongToEntryM < -10) {
                    announcedInactiveDayBranchIds.add(seg.id);
                    continue;
                }
                const directToEntryM = getDistanceKm(lng, lat, entryPt.lng, entryPt.lat) * 1000;
                if (alongToEntryM <= 65 && alongToEntryM >= 0 && directToEntryM <= 60 && directToEntryM >= 10) {
                    announcedInactiveDayBranchIds.add(seg.id);
                    const todayZh = (typeof getWeekdayLabelZh === 'function') ? getWeekdayLabelZh(activeFollowWeekday) : '';
                    const daysZh = (typeof formatDaySegmentDaysZh === 'function') ? formatDaySegmentDaysZh(seg.days) : '';
                    const branchLabel = seg.label ? seg.label : `週${daysZh}巷`;
                    autoWakeScreen();
                    showNavAlert('⬆️', `今日週${todayZh}：${branchLabel}免進，請直行`, 'bg-slate-700');
                    speakText(`今日週${todayZh}，前方${branchLabel}免進，請直行`);
                    autoSleepScreen();
                    break;
                }
            }
        }

        if (!isOffRoute && precomputedTurns.length > 0) {
            const currentAlongM = (Array.isArray(followCumMeters) && followCumMeters.length === pts.length)
                ? (followCumMeters[currentTrackIndex] || 0)
                : 0;

            for (let tIdx = 0; tIdx < precomputedTurns.length; tIdx++) {
                const turnItem = precomputedTurns[tIdx];
                if (turnItem.announced || triggeredTurnIndices.has(turnItem.turnIdx)) continue;

                // 若車輛進度已超過該轉彎頂點超過 8 公尺，直接標記已通過不再補報
                const alongToTurnM = turnItem.turnDistM - currentAlongM;
                if (currentTrackIndex > turnItem.turnIdx + 2 || alongToTurnM < -8) {
                    turnItem.announced = true;
                    triggeredTurnIndices.add(turnItem.turnIdx);
                    continue;
                }

                // 距離轉彎頂點進入 130 公尺內時，預先在背景查詢轉入路段路名並快取，確保抵達速度補償播報點（48~75m）時立即可用不延遲
                if (!turnItem.roadName && !turnItem.prefetching && alongToTurnM <= 180 && alongToTurnM >= 0) {
                    turnItem.roadName = lookupRoadNameFromMapOrPoint(pts, turnItem.afterIdx, turnItem.outBearing);
                    if (!turnItem.roadName) {
                        turnItem.prefetching = true;
                        fetchTurnTargetRoadNameAsync(turnItem.sampleLng, turnItem.sampleLat, turnItem.outBearing)
                            .then(resolvedName => {
                                if (resolvedName && !turnItem.roadName) {
                                    turnItem.roadName = resolvedName;
                                }
                            })
                            .catch(() => {});
                    }
                }

                // 計算車輛目前實際座標到轉彎頂點 (pts[turnItem.turnIdx]) 的精確距離
                const cornerPt = pts[turnItem.turnIdx];
                const directToCornerM = cornerPt
                    ? getDistanceKm(lng, lat, cornerPt.lng, cornerPt.lat) * 1000
                    : alongToTurnM;
                // 結合沿線剩餘距離與直線距離（避免節點較疏時沿線距離跳階）
                const effectiveDistToTurnM = Math.min(alongToTurnM, directToCornerM);

                // v5.34 提早播報：車速前瞻補償（55 + speed * 2.5 秒，低速 60m、中高速上限 95m；迴轉再提早 15m）
                // 抵銷 GPS 延遲與語音排隊；沿線距離門檻放寬 +40m，進度索引落後不再擋住播報，同一轉彎僅播報一次
                const speedMpsForTurn = Math.max(0, (estSpeedKmh || 0) / 3.6);
                const baseTurnTriggerM = Math.min(95, Math.max(60, 55 + speedMpsForTurn * 2.5));
                const dynamicTurnTriggerM = turnItem.isUTurn ? Math.min(110, baseTurnTriggerM + 15) : baseTurnTriggerM;
                if (alongToTurnM <= (dynamicTurnTriggerM + 40) && effectiveDistToTurnM <= dynamicTurnTriggerM && effectiveDistToTurnM >= 0) {
                    turnItem.announced = true;
                    for (let k = Math.max(0, turnItem.turnIdx - 4); k <= Math.min(pts.length - 1, turnItem.afterIdx + 2); k++) {
                        triggeredTurnIndices.add(k);
                    }

                    const displayDistM = Math.max(10, Math.round(effectiveDistToTurnM / 5) * 5);
                    if (turnItem.isUTurn) {
                        autoWakeScreen();
                        showNavAlert(turnItem.iconHtml, {
                            isTurnBanner: true,
                            isUTurn: true,
                            uturnDir: turnItem.dir,
                            arrowSymbol: turnItem.dir === 'uturn-right' ? '↷' : '↶',
                            actionLabel: '準備迴轉',
                            roadName: '',
                            distText: `${displayDistM}m`
                        }, 'bg-amber-600');
                        speakText('前方準備迴轉', { priority: 'high', bypassDebounce: true });
                        autoSleepScreen();
                        break;
                    }

                    if (!turnItem.roadName) {
                        turnItem.roadName = lookupRoadNameFromMapOrPoint(pts, turnItem.afterIdx, turnItem.outBearing);
                    }
                    const cleanRoad = sanitizeDetectedRoadName(turnItem.roadName);
                    const voiceMsg = cleanRoad
                        ? `前方${turnItem.actionZh}進${cleanRoad}`
                        : `前方${turnItem.actionZh}`;

                    // 轉向提示框 UI：以箭頭（↱ / ↰）取代「右轉／左轉」文字並帶出目標路名；若與目前道路重複或無效則僅顯示箭頭與距離
                    const currentRoadNow = sanitizeDetectedRoadName(
                        lookupRoadNameFromMapOrPoint(pts, Math.max(0, currentTrackIndex), heading)
                    );
                    const displayRoadName = (cleanRoad && cleanRoad !== currentRoadNow) ? cleanRoad : '';
                    const arrowSymbol = turnItem.dir === 'right' ? '↱' : '↰';

                    autoWakeScreen();
                    showNavAlert(turnItem.iconHtml, {
                        isTurnBanner: true,
                        arrowSymbol,
                        roadName: displayRoadName,
                        distText: `${displayDistM}m`
                    }, 'bg-blue-600');
                    speakText(voiceMsg, { priority: 'high', bypassDebounce: true });
                    autoSleepScreen();
                    break;
                }

                // 只處理前方最近的一個未播報轉彎，若距離尚超過 190m 則跳出迴圈
                if (alongToTurnM > 190) break;
            }
        }

        // 🔊 遵循路線提醒點雙重防呆觸發（半徑容錯＋順向比對 OR 路線進度越過追趕補報），放寬瞬時偏移與推進補判避免漏接
        if (minDist <= 120 || currentTrackIndex > prevTrackIndex) {
            evaluateVoiceMarkersWithProgress({
                events: mappedEvents,
                pts,
                cumMeters: followCumMeters,
                currentTrackIndex,
                prevTrackIndex,
                lng,
                lat,
                vehicleBearing: heading,
                onTriggerWake: true,
                isFollowMode: true
            });
        }
        if (typeof updatePassedRouteReminders === 'function') {
            updatePassedRouteReminders({
                events: mappedEvents,
                pts,
                cumMeters: followCumMeters,
                currentTrackIndex,
                lng,
                lat
            });
        }
    };

    followWatchId = navigator.geolocation.watchPosition(
        activeFollowGpsHandler,
        () => {},
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
};

const endFollowAction = () => {
    window.Calibration?.finish();
    window.ApproachNav?.stop(true);
    VoiceQueue.clear();
    hideRouteProgressHud();
    clearFollowDirectionArrows();
    clearFollowSkippedSegmentsLayer();
    clearFollowUndoGuideLayer();
    const undoBtnEl = document.getElementById('tacticalUndoProgressBtn');
    if (undoBtnEl) {
        undoBtnEl.classList.add('hidden');
        undoBtnEl.onclick = null;
    }
    if (window.followSnapLockUiTimer) {
        clearInterval(window.followSnapLockUiTimer);
        window.followSnapLockUiTimer = null;
    }
    const snapBackBtnEl = document.getElementById('tacticalSnapBackBtn');
    if (snapBackBtnEl) {
        snapBackBtnEl.classList.add('hidden');
        snapBackBtnEl.onclick = null;
    }
    if (typeof resetPassedRouteReminders === 'function') resetPassedRouteReminders();
    activeFollowGpsHandler = null;
    window.activeFollowCurrentTrackIndex = null;
    if (followWatchId !== null) {
        navigator.geolocation.clearWatch(followWatchId);
        followWatchId = null;
    }
    if (window.tacticalTimer !== null) {
        clearInterval(window.tacticalTimer);
        window.tacticalTimer = null;
    }
    window.activeFollowMappedEvents = null;
    if (typeof closeQuickNavAlertModal === 'function') closeQuickNavAlertModal();
    document.getElementById('tacticalTimePanel').classList.add('hidden');
    // 隱藏右下角的獨立結束按鈕與左下角的一鍵標記按鈕、即時車速徽章
    document.getElementById('tacticalStopBtn').classList.add('hidden');
    document.getElementById('tacticalQuickAlertBtn')?.classList.add('hidden');
    document.getElementById('tacticalEcoNavBtn')?.classList.add('hidden');
    hideNavSpeedBadge();
    window.isEcoFollowNavActive = false;
    document.getElementById('musicAlertBanner').classList.add('hidden');
    document.getElementById('offRouteWarning').classList.add('hidden');
    exitBlackPowerSaveMode(false);
    releaseScreenWakeLockIfIdle();

    if (window.isFurnitureNavOrReplayActive && typeof restoreFurnitureModeAfterNavOrReplay === 'function') {
        restoreFurnitureModeAfterNavOrReplay();
        startIdleGPS();
        return;
    }
    window.openRouteDetail(selectedRouteIdx);
};

document.getElementById('followStopBtn').onclick = endFollowAction;
document.getElementById('tacticalStopBtn').onclick = endFollowAction;

// --- 7.5 ⚠️ 遵循導航中「一鍵即時標記黃色注意點（預設自動啟動語音輸入，不自動彈出鍵盤）」 ---
const tacticalQuickAlertBtn = document.getElementById('tacticalQuickAlertBtn');
const quickNavAlertModal = document.getElementById('quickNavAlertModal');
const quickNavAlertInput = document.getElementById('quickNavAlertInput');
const quickNavAlertCoordBadge = document.getElementById('quickNavAlertCoordBadge');
const btnQuickNavVoiceInput = document.getElementById('btnQuickNavVoiceInput');
const quickNavVoiceIcon = document.getElementById('quickNavVoiceIcon');
const quickNavVoiceBtnText = document.getElementById('quickNavVoiceBtnText');
const quickNavVoiceStatus = document.getElementById('quickNavVoiceStatus');
const quickNavVoiceDot = document.getElementById('quickNavVoiceDot');
const quickNavVoiceStatusText = document.getElementById('quickNavVoiceStatusText');
const btnConfirmQuickNavAlert = document.getElementById('btnConfirmQuickNavAlert');
const btnCancelQuickNavAlert = document.getElementById('btnCancelQuickNavAlert');

let lockedQuickAlertLng = null;
let lockedQuickAlertLat = null;
let lockedQuickAlertPtIdx = 0;
let lockedQuickAlertBearing = 0;
let quickSpeechRecognition = null;
let isQuickSpeechListening = false;
let quickSpeechSessionId = 0;

function updateQuickVoiceStatusUI(mode, message) {
    if (!quickNavVoiceStatus) return;
    quickNavVoiceStatus.classList.remove('hidden');

    if (mode === 'listening') {
        quickNavVoiceStatus.className = 'voice-breathing-banner bg-red-50 border-2 border-red-300 text-red-600 rounded-2xl px-3.5 py-2.5 flex items-center justify-center gap-2 text-sm font-black text-center shadow-sm';
        if (quickNavVoiceDot) quickNavVoiceDot.className = 'voice-breathing-dot';
    } else if (mode === 'success') {
        quickNavVoiceStatus.className = 'bg-emerald-50 border-2 border-emerald-300 text-emerald-700 rounded-2xl px-3.5 py-2.5 flex items-center justify-center gap-2 text-xs sm:text-sm font-extrabold text-center shadow-sm';
        if (quickNavVoiceDot) quickNavVoiceDot.className = 'hidden';
    } else {
        quickNavVoiceStatus.className = 'bg-amber-50 border-2 border-amber-200 text-amber-700 rounded-2xl px-3.5 py-2.5 flex items-center justify-center gap-2 text-xs font-extrabold text-center shadow-sm';
        if (quickNavVoiceDot) quickNavVoiceDot.className = 'hidden';
    }

    if (quickNavVoiceStatusText) {
        quickNavVoiceStatusText.textContent = message;
    } else {
        quickNavVoiceStatus.textContent = message;
    }
}

function stopQuickSpeechRecognition() {
    isQuickSpeechListening = false;
    quickSpeechSessionId++;
    if (quickSpeechRecognition) {
        const recToStop = quickSpeechRecognition;
        quickSpeechRecognition = null;
        try {
            recToStop.onresult = null;
            recToStop.onerror = null;
            recToStop.onend = null;
            recToStop.stop();
        } catch (e) {}
    }
    if (btnQuickNavVoiceInput) {
        btnQuickNavVoiceInput.className = 'w-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-2 border-indigo-200 font-extrabold py-3 px-4 rounded-2xl active:scale-95 transition-all flex items-center justify-center gap-2 text-sm shadow-sm';
    }
    if (quickNavVoiceIcon) {
        quickNavVoiceIcon.className = 'fa-solid fa-microphone-lines text-base text-indigo-600';
    }
    if (quickNavVoiceBtnText) {
        quickNavVoiceBtnText.textContent = '🎤 重新語音輸入';
    }
}

function startQuickSpeechRecognition(clearExisting = false) {
    stopQuickSpeechRecognition();

    if (clearExisting && quickNavAlertInput) {
        quickNavAlertInput.value = '';
    }

    // 暫停正在播報的 TTS 語音並清空排隊佇列，避免干擾麥克風收音
    VoiceQueue.clear();

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
        updateQuickVoiceStatusUI('warn', '⚠️ 此瀏覽器不支援自動語音收音，請點擊輸入框使用鍵盤語音或手動輸入');
        return;
    }

    try {
        const sessionId = ++quickSpeechSessionId;
        const rec = new SpeechRec();
        rec.lang = 'zh-TW';
        rec.continuous = false;
        rec.interimResults = true;
        quickSpeechRecognition = rec;
        isQuickSpeechListening = true;

        updateQuickVoiceStatusUI('listening', '🔴 正在聆聽中... 請直接說話');

        if (btnQuickNavVoiceInput) {
            btnQuickNavVoiceInput.className = 'w-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-2 border-indigo-200 font-extrabold py-3 px-4 rounded-2xl active:scale-95 transition-all flex items-center justify-center gap-2 text-sm shadow-sm';
        }
        if (quickNavVoiceIcon) {
            quickNavVoiceIcon.className = 'fa-solid fa-rotate-right text-base text-indigo-600';
        }
        if (quickNavVoiceBtnText) {
            quickNavVoiceBtnText.textContent = '🎤 重新語音輸入';
        }

        rec.onresult = (event) => {
            if (sessionId !== quickSpeechSessionId) return;
            let transcript = '';
            for (let i = 0; i < event.results.length; i++) {
                transcript += event.results[i][0].transcript;
            }
            const cleanTranscript = transcript.trim();
            if (quickNavAlertInput && cleanTranscript) {
                quickNavAlertInput.value = cleanTranscript;
            }
        };

        rec.onerror = () => {
            if (sessionId !== quickSpeechSessionId) return;
            stopQuickSpeechRecognition();
            const hasText = Boolean(quickNavAlertInput && quickNavAlertInput.value.trim());
            if (hasText) {
                updateQuickVoiceStatusUI('success', '✅ 語音辨識完成！可直接點擊「確定標記」');
            } else {
                updateQuickVoiceStatusUI('warn', '⚠️ 未偵測到語音，請按「🎤 重新語音輸入」再講一次，或點擊文字框手動輸入');
            }
        };

        rec.onend = () => {
            if (sessionId !== quickSpeechSessionId) return;
            stopQuickSpeechRecognition();
            const hasText = Boolean(quickNavAlertInput && quickNavAlertInput.value.trim());
            if (hasText) {
                updateQuickVoiceStatusUI('success', '✅ 語音辨識完成！可直接點擊下方「確定標記」');
            } else {
                updateQuickVoiceStatusUI('warn', '🎤 收音結束（未偵測到語音），可按「🎤 重新語音輸入」或直接點擊「確定標記」');
            }
        };

        rec.start();
    } catch (err) {
        stopQuickSpeechRecognition();
        updateQuickVoiceStatusUI('warn', '⚠️ 無法啟動麥克風，請按「🎤 重新語音輸入」重試或點擊文字框輸入');
    }
}

function closeQuickNavAlertModal() {
    stopQuickSpeechRecognition();
    if (quickNavAlertInput) {
        quickNavAlertInput.blur();
    }
    if (quickNavAlertModal) {
        quickNavAlertModal.classList.add('hidden');
    }
}

function openQuickNavAlertModal() {
    const route = savedRoutes[selectedRouteIdx];
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;

    // 點擊瞬間立即擷取並鎖定當下最新的 GPS 經緯度與對應路線進度點（避免講話期間車輛移動導致標記偏移）
    const curLng = Array.isArray(lastKnownLngLat) && typeof lastKnownLngLat[0] === 'number'
        ? lastKnownLngLat[0]
        : route.points[0].lng;
    const curLat = Array.isArray(lastKnownLngLat) && typeof lastKnownLngLat[1] === 'number'
        ? lastKnownLngLat[1]
        : route.points[0].lat;

    lockedQuickAlertLng = Number(curLng);
    lockedQuickAlertLat = Number(curLat);
    lockedQuickAlertBearing = Number(currentHeading) || 0;

    if (typeof window.activeFollowCurrentTrackIndex === 'number' && window.activeFollowCurrentTrackIndex >= 0 && window.activeFollowCurrentTrackIndex < route.points.length) {
        lockedQuickAlertPtIdx = window.activeFollowCurrentTrackIndex;
    } else {
        let minDist = Infinity;
        let closestIdx = 0;
        for (let i = 0; i < route.points.length; i++) {
            const d = getDistanceKm(lockedQuickAlertLng, lockedQuickAlertLat, route.points[i].lng, route.points[i].lat);
            if (d < minDist) {
                minDist = d;
                closestIdx = i;
            }
        }
        lockedQuickAlertPtIdx = closestIdx;
    }

    vibrate(50);

    if (quickNavAlertCoordBadge) {
        quickNavAlertCoordBadge.textContent = `📍 已鎖定座標 (${lockedQuickAlertLat.toFixed(4)}, ${lockedQuickAlertLng.toFixed(4)})`;
    }
    if (quickNavAlertInput) {
        quickNavAlertInput.value = '';
        // 禁止自動彈出手機鍵盤：確保輸入框不處於 focus 狀態，讓整個提醒視窗與下方大按鈕完整露出
        quickNavAlertInput.blur();
    }

    if (quickNavAlertModal) {
        window.history.pushState({ pwa: true }, '');
        quickNavAlertModal.classList.remove('hidden');
    }

    // 點擊黃色 ⚠️ 按鈕打開彈窗的同時，立即自動呼叫 Web Speech API (zh-TW) 開始收音
    startQuickSpeechRecognition(true);
}

if (tacticalQuickAlertBtn) {
    tacticalQuickAlertBtn.onclick = (e) => {
        e.stopPropagation();
        openQuickNavAlertModal();
    };
}

if (btnQuickNavVoiceInput) {
    btnQuickNavVoiceInput.onclick = () => {
        // 保持軟鍵盤收起，直接重新啟動語音輸入（並清空前一次講錯的內容重新填入）
        if (quickNavAlertInput) {
            quickNavAlertInput.blur();
        }
        startQuickSpeechRecognition(true);
    };
}

function confirmQuickNavAlert() {
    const route = savedRoutes[selectedRouteIdx];
    if (!route || lockedQuickAlertLng === null || lockedQuickAlertLat === null) {
        closeQuickNavAlertModal();
        return;
    }

    const noteVal = (quickNavAlertInput?.value || '').trim() || '注意路段';
    route.events = route.events || [];

    const newAlertEv = {
        type: 'alert',
        note: noteVal,
        lng: lockedQuickAlertLng,
        lat: lockedQuickAlertLat,
        ptIdx: lockedQuickAlertPtIdx,
        bearing: lockedQuickAlertBearing || 0
    };

    route.events.push(newAlertEv);

    // 同步加入當下正在執行的導航事件陣列，並標記為本次已觸發（避免剛標記完原地立刻重複播報，下趟經過時即正常播報）
    if (Array.isArray(window.activeFollowMappedEvents)) {
        const newIdx = window.activeFollowMappedEvents.length;
        newAlertEv.played = true;
        newAlertEv.prePlayed = true;
        window.activeFollowMappedEvents.push({
            ...newAlertEv,
            segmentBearing: lockedQuickAlertBearing || 0,
            played: true,
            prePlayed: true,
            sourceEvent: newAlertEv
        });
        triggeredMusicIndices.add(newIdx);
    }

    // 同步儲存回大容量資料庫 (localforage) 與 localStorage
    localforage.setItem('yinggeCleanRoutes_v2', savedRoutes).catch(() => {});
    try {
        localStorage.setItem('yinggeCleanRoutes_v2', JSON.stringify(savedRoutes));
    } catch (e) {}

    // 同步更新路線詳情面板上的標記數量
    const detailEventsEl = document.getElementById('detailEvents');
    if (detailEventsEl) {
        detailEventsEl.innerText = `${route.events.length} 處`;
    }

    // 立即於地圖上渲染出該黃色驚嘆號提醒標記
    renderRouteMarkers(route);

    closeQuickNavAlertModal();
    vibrate([100, 50, 100]);
    showNavAlert('⚠️', `已標記：${noteVal}`, 'bg-amber-600');
}

if (btnConfirmQuickNavAlert) {
    btnConfirmQuickNavAlert.onclick = confirmQuickNavAlert;
}
if (btnCancelQuickNavAlert) {
    btnCancelQuickNavAlert.onclick = closeQuickNavAlertModal;
}
if (quickNavAlertInput) {
    quickNavAlertInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            confirmQuickNavAlert();
        }
    };
}

// --- 8. 路線分享與匯入功能 ---
document.getElementById('exportRouteBtn').onclick = async () => {
    const route = savedRoutes[selectedRouteIdx];
    const routeData = JSON.stringify(route);
    const blob = new Blob([routeData], { type: 'text/plain' });
    const file = new File([blob], `${route.name}.txt`, { type: 'text/plain' });
    
    // 🚀 判斷：如果手機支援原生分享
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { 
            await navigator.share({ title: '分享清運路線', files: [file] }); 
            return; // 分享成功，直接結束
        } catch (err) {
            // 🚀 核心修復：如果按了取消或分享中斷，直接 return 結束，不要往下跑去下載！
            return; 
        }
    }
    
    // 只有在完全不支援分享的設備，才會走到傳統下載備案
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `${route.name}.txt`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    alert(`✅ 已下載檔案：${route.name}.txt\n請到手機的「下載」資料夾，以傳送檔案的方式發到 LINE 群組。`);
};

document.getElementById('importRouteInput').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            const route = JSON.parse(event.target.result);
            if (!route.points || !route.name) throw new Error("格式不對");
            // 匯入一律配發全新唯一序號與路線 ID，並以新紀錄儲存，嚴禁覆蓋本機既有路線
            const freshIdentity = generateUniqueRouteIdentity(savedRoutes);
            const uniqueName = resolveUniqueNewRouteName(route.name, savedRoutes, '匯入');
            const nowTs = Date.now();
            const resolvedVer = getRouteVersion(route);
            const importedRoute = {
                ...JSON.parse(JSON.stringify(route)),
                id: freshIdentity.id,
                originId: freshIdentity.originId,
                routeId: freshIdentity.routeId,
                name: uniqueName,
                author: route.author || '熱心隊員',
                routeVersion: resolvedVer,
                baseVersion: resolvedVer,
                hasLocalEdit: false,
                updatedAt: nowTs,
                date: route.date || new Date(nowTs).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            };
            delete importedRoute.firebaseKey;
            delete importedRoute.isPendingPreview;
            savedRoutes.unshift(importedRoute);
            persistSavedRoutesToStorage().then(() => {
                renderHistoryList();
                alert(`✅ 成功匯入【${importedRoute.author || '熱心隊員'}】精心製作的路線：${importedRoute.name}`);
            });
        } catch (err) { alert('❌ 匯入失敗！請確認您選擇的是正確的路線檔案 (.txt)。'); }
        e.target.value = ''; 
    };
    reader.readAsText(file);
};

