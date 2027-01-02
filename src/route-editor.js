// ==========================================
// [Module 3/10] src/route-editor.js
// 紀錄路線（三欄防誤觸）、歷史清單預覽、統一版路線編輯引擎、手拉畫路線（OSRM 道路吸附）與黃色提醒實景照片模組
// ==========================================

// --- 4. 紀錄路線（v3.27 三欄防誤觸橫排：左欄停止紀錄長按 1 秒＋確認 ｜ 中欄 GPS 精度隔離牆 ｜ 右欄音樂開關高頻盲操） ---
const musicToggleBtn = document.getElementById('musicToggleBtn');
const stopRecordBtn = document.getElementById('stopRecordBtn');
const stopRecordProgressFill = document.getElementById('stopRecordProgressFill');
const stopRecordSubHint = document.getElementById('stopRecordSubHint');

function renderMusicButtonState() {
    if (!musicToggleBtn) return;
    const icon = document.getElementById('musicBtnIcon');
    const text = document.getElementById('musicBtnText');
    const subHint = document.getElementById('musicBtnSubHint');
    if (musicActive) {
        musicToggleBtn.className = "w-full bg-green-600 text-white font-black py-2 px-1.5 rounded-2xl flex flex-col items-center justify-center shadow-lg animate-pulse active:scale-95 transition-all select-none";
        if (icon) icon.className = "fa-solid fa-volume-high text-xs";
        if (text) text.innerText = "🔊 音樂播放中";
        if (subHint) {
            subHint.innerText = "點擊切換關閉";
            subHint.className = "text-[9px] text-green-100 font-bold leading-tight mt-0.5 truncate max-w-full";
        }
    } else {
        musicToggleBtn.className = "w-full bg-gray-700 text-white font-black py-2 px-1.5 rounded-2xl flex flex-col items-center justify-center shadow-inner active:scale-95 transition-all select-none";
        if (icon) icon.className = "fa-solid fa-volume-xmark text-xs";
        if (text) text.innerText = "🔇 音樂關閉中";
        if (subHint) {
            subHint.innerText = "點擊切換開啟";
            subHint.className = "text-[9px] text-gray-300 font-bold leading-tight mt-0.5 truncate max-w-full";
        }
    }
}

if (musicToggleBtn) {
    musicToggleBtn.onclick = () => {
        if (!isRecording) return;
        musicActive = !musicActive;
        renderMusicButtonState();
        vibrate(25);
        const evtType = musicActive ? 'on' : 'off';
        const lockedPtIdx = Math.max(0, routePoints.length - 1);
        musicEvents.push({
            type: evtType,
            lng: lastKnownLngLat[0],
            lat: lastKnownLngLat[1],
            ptIdx: lockedPtIdx,
            pointIndex: lockedPtIdx,
            bearing: currentHeading
        });

        const badgeHtml = musicActive
            ? `<div class="music-marker music-on-pin"><i class="fa-solid fa-music"></i> 開音樂</div>`
            : `<div class="music-marker music-off-pin"><i class="fa-solid fa-volume-xmark"></i> 關音樂</div>`;
        addPinMarker(lastKnownLngLat, badgeHtml);
    };
}

// 入口 A（路線紀錄中「⚠️ 標註注意」）：立即鎖定當下 GPS 座標與時間戳記並開啟共用表單，背景 GPS 錄製 100% 不中斷
const recordCautionBtn = document.getElementById('recordCautionBtn');
if (recordCautionBtn) {
    recordCautionBtn.onclick = () => {
        if (!isRecording) return;
        const lockedLng = (typeof lastValidGpsLng === 'number' && !isNaN(lastValidGpsLng))
            ? lastValidGpsLng
            : (Array.isArray(lastKnownLngLat) ? lastKnownLngLat[0] : null);
        const lockedLat = (typeof lastValidGpsLat === 'number' && !isNaN(lastValidGpsLat))
            ? lastValidGpsLat
            : (Array.isArray(lastKnownLngLat) ? lastKnownLngLat[1] : null);
        if (typeof lockedLng !== 'number' || typeof lockedLat !== 'number') {
            alert('尚未取得有效 GPS 定位座標，請稍候再試！');
            return;
        }
        const lockedTime = Date.now();
        const lockedPtIdx = Math.max(0, routePoints.length - 1);
        const lockedBearing = Number(currentHeading) || 0;
        vibrate(35);

        if (window.CautionEditor && typeof window.CautionEditor.openForm === 'function') {
            window.CautionEditor.openForm({
                title: '紀錄中：標註注意點',
                initialNote: '',
                initialPhoto: '',
                lockedCoord: [lockedLng, lockedLat],
                lockedTime,
                onSave: ({ note, photo, motionBox }) => {
                    const newAlertEv = {
                        type: 'alert',
                        note,
                        lng: lockedLng,
                        lat: lockedLat,
                        ptIdx: lockedPtIdx,
                        bearing: lockedBearing,
                        createdAt: lockedTime
                    };
                    if (photo) newAlertEv.photo = photo;
                    if (photo && motionBox) newAlertEv.motionBox = motionBox;
                    musicEvents.push(newAlertEv);
                    addPinMarker([lockedLng, lockedLat], `<div class="music-marker bg-amber-500 border-2 border-white shadow-lg text-white font-black"><i class="fa-solid fa-triangle-exclamation"></i> ${note.slice(0, 6)}</div>`);
                    vibrate([40, 25, 40]);
                    if (typeof showNavAlert === 'function') {
                        showNavAlert('⚠️', `已標註注意點：${note}`, 'bg-amber-600');
                    }
                }
            });
        }
    };
}

function restoreIdleRecordingUILayout() {
    document.getElementById('recordingTopRow')?.classList.add('hidden');
    document.getElementById('idleTopRow')?.classList.remove('hidden');
    document.getElementById('idleActionRow')?.classList.remove('hidden');
    document.getElementById('startManualDrawBtn')?.classList.remove('hidden');
    const recBtn = document.getElementById('recordBtn');
    if (recBtn) {
        recBtn.classList.remove('bg-red-600');
        recBtn.classList.add('bg-green-700');
        const iconEl = recBtn.querySelector('i');
        if (iconEl) {
            iconEl.classList.remove('fa-stop');
            iconEl.classList.add('fa-play');
        }
    }
    const recBtnText = document.getElementById('recordBtnText');
    if (recBtnText) recBtnText.innerText = '開始紀錄路線';
    const titleEl = document.getElementById('appStatusTitle');
    if (titleEl) titleEl.innerText = '鶯歌清運路線助手 Pro Max';
}

async function stopAndSaveActiveRecording() {
    if (!isRecording) return;

    // 二次確認彈窗（「確定要結束紀錄並儲存路線嗎？」）
    if (!confirm("確定要結束紀錄並儲存路線嗎？\n\n(按「取消」可返回地圖繼續錄製)")) {
        return;
    }

    // 當有效軌跡點不足 2 點（例如靜止測試 0.00 km）時，直接停止錄製狀態、安全釋放 WakeLock 並彈出明確提示
    if (routePoints.length < 2) {
        isRecording = false;
        activeRecordingGpsHandler = null;
        if (watchId !== null) {
            navigator.geolocation.clearWatch(watchId);
            watchId = null;
        }
        if (timerInterval !== null) {
            clearInterval(timerInterval);
            timerInterval = null;
        }
        try {
            if (wakeLock) {
                await wakeLock.release();
                wakeLock = null;
            }
        } catch (err) {
            wakeLock = null;
        }
        await releaseScreenWakeLockIfIdle(true);

        clearDomMarkers();
        updateRouteLayers([]);
        document.getElementById('distanceText').innerText = '0.00';
        document.getElementById('timeText').innerText = '00:00:00';
        document.getElementById('speedText').innerText = '0.0';

        restoreIdleRecordingUILayout();
        showNavAlert('移動距離過短（不足 2 個軌跡點），已取消本次紀錄');
        startIdleGPS();
        return;
    }

    isRecording = false;
    activeRecordingGpsHandler = null;
    if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }
    if (timerInterval !== null) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
    try {
        if (wakeLock) {
            await wakeLock.release();
            wakeLock = null;
        }
    } catch (err) {
        wakeLock = null;
    }
    await releaseScreenWakeLockIfIdle(true);

    restoreIdleRecordingUILayout();

    const defaultName = "鶯歌路線 " + new Date().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
    const name = prompt("路線紀錄完成！請輸入路線名稱（如：尖山線第一趟）：", defaultName);
    if (name) {
        const savedAuthor = localStorage.getItem('fleet_user_name') || localStorage.getItem('yinggeRouteLastAuthor') || '凱哥';
        const author = prompt("請輸入這條路線的創作者署名：", savedAuthor) || "熱心隊員";
        localStorage.setItem('yinggeRouteLastAuthor', author);

        const mins = Math.floor(elapsedSec / 60), secs = elapsedSec % 60;
        const nowId = Date.now();
        savedRoutes.unshift({
            id: nowId, originId: nowId, routeId: generateRouteId(), name, author,
            routeVersion: 1, baseVersion: 1, hasLocalEdit: false, updatedAt: nowId,
            date: new Date().toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
            createdAt: new Date(nowId).toISOString(),
            distance: totalDistanceKm.toFixed(2), timeStr: `${mins}m ${secs}s`,
            points: routePoints, events: musicEvents,
            alerts: [], warnings: []
        });
        localforage.setItem('yinggeCleanRoutes_v2', savedRoutes);
        try { localStorage.setItem('yinggeCleanRoutes_v2', JSON.stringify(savedRoutes)); } catch (e) {}
        document.getElementById('historyCount').innerText = savedRoutes.length;
        window.openRouteDetail(0);
    }
    startIdleGPS();
}

// 綁定左欄「⏹️ 停止紀錄並儲存」按鈕：長按 1 秒（顯示進度填充動畫）＋跳出二次確認彈窗雙重防誤觸保護
(function setupStopRecordLongPressProtection() {
    if (!stopRecordBtn) return;
    let holdTimer = null;
    let holdTriggered = false;
    let isPressing = false;

    function resetHoldVisual(customHint) {
        if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
        }
        isPressing = false;
        if (stopRecordProgressFill) {
            stopRecordProgressFill.style.transition = 'width 120ms ease-out';
            stopRecordProgressFill.style.width = '0%';
        }
        if (stopRecordSubHint) {
            stopRecordSubHint.innerText = customHint || '長按 1 秒防誤觸';
        }
    }

    function startHold(e) {
        if (!isRecording) return;
        if (e.type === 'mousedown' && e.button !== 0) return;
        isPressing = true;
        holdTriggered = false;
        if (holdTimer) clearTimeout(holdTimer);

        if (stopRecordSubHint) {
            stopRecordSubHint.innerText = '⏳ 按住滿 1 秒停止...';
        }
        if (stopRecordProgressFill) {
            stopRecordProgressFill.style.transition = 'none';
            stopRecordProgressFill.style.width = '0%';
            void stopRecordProgressFill.offsetWidth;
            stopRecordProgressFill.style.transition = 'width 1000ms linear';
            stopRecordProgressFill.style.width = '100%';
        }

        holdTimer = setTimeout(() => {
            if (!isPressing || !isRecording) return;
            holdTriggered = true;
            vibrate([45, 30, 45]);
            resetHoldVisual('長按 1 秒防誤觸');
            stopAndSaveActiveRecording();
        }, 1000);
    }

    function endHold(e) {
        if (!isPressing) return;
        const wasTriggered = holdTriggered;
        resetHoldVisual(wasTriggered ? '長按 1 秒防誤觸' : '⚠️ 請按住滿 1 秒');
        if (!wasTriggered && isRecording) {
            vibrate(15);
            showNavAlert('🛡️', '防誤觸保護：請按住左側「停止紀錄」滿 1 秒以結束錄製', 'bg-rose-600');
            setTimeout(() => {
                if (stopRecordSubHint && isRecording && !isPressing) {
                    stopRecordSubHint.innerText = '長按 1 秒防誤觸';
                }
            }, 1800);
        }
    }

    stopRecordBtn.addEventListener('touchstart', startHold, { passive: true });
    stopRecordBtn.addEventListener('touchend', endHold, { passive: true });
    stopRecordBtn.addEventListener('touchcancel', () => resetHoldVisual('長按 1 秒防誤觸'), { passive: true });
    stopRecordBtn.addEventListener('mousedown', startHold);
    stopRecordBtn.addEventListener('mouseup', endHold);
    stopRecordBtn.addEventListener('mouseleave', () => {
        if (isPressing && !holdTriggered) resetHoldVisual('長按 1 秒防誤觸');
    });
})();

document.getElementById('recordBtn').onclick = async () => {
    stopIdleGPS();
    if (!isRecording) {
        // 單一實例保護：啟動前先清除可能殘留的計時器與定位監聽
        if (watchId !== null) {
            navigator.geolocation.clearWatch(watchId);
            watchId = null;
        }
        if (timerInterval !== null) {
            clearInterval(timerInterval);
            timerInterval = null;
        }

        isRecording = true; musicActive = false; renderMusicButtonState();
        routePoints = []; musicEvents = []; totalDistanceKm = 0; elapsedSec = 0;
        clearDomMarkers(); updateRouteLayers([]);
        map.getSource('bg-route')?.setData(emptyGeoJSON());
        startTime = Date.now();

        document.getElementById('idleTopRow')?.classList.add('hidden');
        document.getElementById('idleActionRow')?.classList.add('hidden');
        document.getElementById('recordingTopRow')?.classList.remove('hidden');
        if (stopRecordProgressFill) {
            stopRecordProgressFill.style.transition = 'none';
            stopRecordProgressFill.style.width = '0%';
        }
        if (stopRecordSubHint) {
            stopRecordSubHint.innerText = '長按 1 秒防誤觸';
        }
        document.getElementById('appStatusTitle').innerText = '路線紀錄中...';
        setCameraFollow(true);

        await requestScreenWakeLock();

        timerInterval = setInterval(() => {
            elapsedSec = Math.floor((Date.now() - startTime) / 1000);
            if (!isPowerSaveMapPaused()) {
                document.getElementById('timeText').innerText = new Date(elapsedSec * 1000).toISOString().substr(11, 8);
            }
        }, 1000);

        activeRecordingGpsHandler = pos => {
            markGpsUpdateReceived();
            const filtered = processFilteredGpsPosition(pos);
            if (!filtered) return; // 剔除 accuracy > 45m 低精度與 > 160km/h 衛星反射瞬移

            const now = Date.now();
            const lng = filtered.lng, lat = filtered.lat;
            const acc = Math.round(filtered.accuracy);
            if (!isPowerSaveMapPaused()) {
                document.getElementById('recAccuracyText').innerText = `± ${acc} m`;
                document.getElementById('speedText').innerText = filtered.isStationary ? '0.0' : filtered.speedKmh.toFixed(1);
            }

            if (typeof window.onFleetPositionUpdate === 'function') {
                window.onFleetPositionUpdate(lat, lng);
            }

            if (routePoints.length === 0) {
                if (typeof filtered.heading === 'number' && !isNaN(filtered.heading)) {
                    currentHeading = filtered.heading;
                }
                lastKnownLngLat = [lng, lat];
                vehicleVisualLngLat = [lng, lat];
                vehicleVisualHeading = currentHeading;
                routePoints.push({ lng, lat, time: now, musicActive, music: musicActive, bearing: currentHeading });
                addPinMarker([lng, lat], '<div class="pin-s"><span>S</span></div>');
                if (!isPowerSaveMapPaused()) {
                    if (vehicleMarker) vehicleMarker.setLngLat([lng, lat]);
                    window.syncCarHeading?.(currentHeading, map ? map.getBearing() : 0);
                }
                lastRecordTime = now;
                return;
            }

            // 停車防抖動鎖定：靜止狀態下凍結位置與車頭朝向更新
            if (filtered.isStationary) return;

            const prev = routePoints[routePoints.length - 1];
            const distKm = getDistanceKm(prev.lng, prev.lat, lng, lat);
            const distM = distKm * 1000;

            if (distM >= minMoveMeters || (now - lastRecordTime >= gpsFreqMs && distM >= 1.5)) {
                const minLockSpeed = Number(systemNavConfig.minLockSpeedKmh) || DEFAULT_SYSTEM_CONFIG.minLockSpeedKmh;
                // 有實際移動時計算兩點方位角，同步更新 currentHeading 與 vehicleVisualHeading
                if (distM >= 2 && (filtered.speedKmh >= minLockSpeed || distM >= 4)) {
                    currentHeading = getBearing(prev.lng, prev.lat, lng, lat);
                } else if (typeof filtered.heading === 'number' && !isNaN(filtered.heading)) {
                    currentHeading = filtered.heading;
                }
                vehicleVisualHeading = currentHeading;
                totalDistanceKm += distKm;
                lastKnownLngLat = [lng, lat];
                routePoints.push({ lng, lat, time: now, musicActive, music: musicActive, bearing: currentHeading });

                if (!isPowerSaveMapPaused()) {
                    document.getElementById('distanceText').innerText = totalDistanceKm.toFixed(2);
                    if (vehicleMarker) smoothMoveVehicleMarker([lng, lat], currentHeading, 750);
                    window.syncCarHeading?.(currentHeading, map ? map.getBearing() : 0);
                    updateRouteLayers(routePoints, 250);

                    if (isFollowingCamera && !isTemporarilyPanning) {
                        const targetZoom = getDynamicZoomBySpeed(filtered.speedKmh);
                        map.easeTo({
                            center: [lng, lat],
                            zoom: targetZoom,
                            bearing: isHeadingUpMode ? currentHeading : map.getBearing(),
                            offset: [0, 100],
                            duration: 600
                        });
                    }
                }
                lastRecordTime = now;
            }
        };

        watchId = navigator.geolocation.watchPosition(
            activeRecordingGpsHandler,
            () => {},
            { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
        );

    } else {
        await stopAndSaveActiveRecording();
    }
};

// --- 5. 歷史清單與路線預覽 ---
const historyModal = document.getElementById('historyModal');
const routeSearchInput = document.getElementById('routeSearchInput');
const clearSearchBtn = document.getElementById('clearSearchBtn');

if (routeSearchInput) {
    routeSearchInput.oninput = () => renderHistoryList();
}
if (clearSearchBtn) {
    clearSearchBtn.onclick = () => {
        if (routeSearchInput) {
            routeSearchInput.value = '';
            routeSearchInput.focus();
        }
        renderHistoryList();
    };
}

// ==========================================
// 🏷️ 本機路線庫：純本機自訂分類分頁（獨立 localStorage，嚴禁混入雲端上傳資料）
// ==========================================
const STORAGE_KEY_LOCAL_ROUTE_CATEGORIES = 'yingge_local_route_categories_v1';
const STORAGE_KEY_LOCAL_ROUTE_CATEGORY_MAP = 'yingge_local_route_category_map_v1';
const LOCAL_ROUTE_CATEGORY_ALL = '全部';
const LOCAL_ROUTE_CATEGORY_UNCATEGORIZED = '未分類';
const DEFAULT_LOCAL_ROUTE_CATEGORIES = ['廚餘', '資收', '垃圾'];

let activeLocalRouteCategory = LOCAL_ROUTE_CATEGORY_ALL;

function escapeLocalCatHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getLocalRouteCategoryKey(route) {
    if (!route || typeof route !== 'object') return '';
    if (route.routeId !== undefined && route.routeId !== null && String(route.routeId).trim() !== '') {
        return String(route.routeId).trim();
    }
    if (route.id !== undefined && route.id !== null && String(route.id).trim() !== '') {
        return String(route.id).trim();
    }
    if (route.name !== undefined && route.name !== null && String(route.name).trim() !== '') {
        return `name:${String(route.name).trim()}`;
    }
    return '';
}

function loadLocalRouteCategories() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_LOCAL_ROUTE_CATEGORIES);
        if (raw === null) {
            const defaults = [...DEFAULT_LOCAL_ROUTE_CATEGORIES];
            localStorage.setItem(STORAGE_KEY_LOCAL_ROUTE_CATEGORIES, JSON.stringify(defaults));
            return defaults;
        }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [...DEFAULT_LOCAL_ROUTE_CATEGORIES];
        const seen = new Set();
        const cleaned = [];
        parsed.forEach(item => {
            const name = String(item || '').trim();
            if (!name || name === LOCAL_ROUTE_CATEGORY_ALL || name === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED || seen.has(name)) return;
            seen.add(name);
            cleaned.push(name);
        });
        return cleaned;
    } catch (e) {
        return [...DEFAULT_LOCAL_ROUTE_CATEGORIES];
    }
}

function saveLocalRouteCategories(categories) {
    try {
        const seen = new Set();
        const cleaned = [];
        (Array.isArray(categories) ? categories : []).forEach(item => {
            const name = String(item || '').trim();
            if (!name || name === LOCAL_ROUTE_CATEGORY_ALL || name === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED || seen.has(name)) return;
            seen.add(name);
            cleaned.push(name);
        });
        localStorage.setItem(STORAGE_KEY_LOCAL_ROUTE_CATEGORIES, JSON.stringify(cleaned));
        return cleaned;
    } catch (e) {
        return [];
    }
}

function loadLocalRouteCategoryMap() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_LOCAL_ROUTE_CATEGORY_MAP);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        return {};
    }
}

function saveLocalRouteCategoryMap(catMap) {
    try {
        const safeMap = (catMap && typeof catMap === 'object' && !Array.isArray(catMap)) ? catMap : {};
        localStorage.setItem(STORAGE_KEY_LOCAL_ROUTE_CATEGORY_MAP, JSON.stringify(safeMap));
    } catch (e) {}
}

function getRouteLocalCategory(route, categoriesCache = null, mapCache = null) {
    const key = getLocalRouteCategoryKey(route);
    if (!key) return LOCAL_ROUTE_CATEGORY_UNCATEGORIZED;
    const catMap = mapCache || loadLocalRouteCategoryMap();
    const assigned = String(catMap[key] || '').trim();
    if (!assigned || assigned === LOCAL_ROUTE_CATEGORY_ALL || assigned === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED) {
        return LOCAL_ROUTE_CATEGORY_UNCATEGORIZED;
    }
    const categories = categoriesCache || loadLocalRouteCategories();
    return categories.includes(assigned) ? assigned : LOCAL_ROUTE_CATEGORY_UNCATEGORIZED;
}

function setRouteLocalCategory(route, categoryName) {
    const key = getLocalRouteCategoryKey(route);
    if (!key) return;
    const categories = loadLocalRouteCategories();
    const catMap = loadLocalRouteCategoryMap();
    const nextCat = String(categoryName || '').trim();
    if (!nextCat || nextCat === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED || !categories.includes(nextCat)) {
        delete catMap[key];
    } else {
        catMap[key] = nextCat;
    }
    saveLocalRouteCategoryMap(catMap);
}

function addLocalRouteCategory(rawName) {
    const name = String(rawName || '').trim();
    if (!name) return { ok: false, error: '請輸入分類名稱' };
    if (name.length > 16) return { ok: false, error: '分類名稱請控制在 16 字以內' };
    if (name === LOCAL_ROUTE_CATEGORY_ALL || name === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED) {
        return { ok: false, error: '「全部」與「未分類」為系統保留名稱' };
    }
    const categories = loadLocalRouteCategories();
    if (categories.includes(name)) {
        return { ok: false, error: `分類「${name}」已存在` };
    }
    categories.push(name);
    saveLocalRouteCategories(categories);
    return { ok: true, name };
}

function deleteLocalRouteCategory(catName) {
    const target = String(catName || '').trim();
    if (!target || target === LOCAL_ROUTE_CATEGORY_ALL || target === LOCAL_ROUTE_CATEGORY_UNCATEGORIZED) {
        return false;
    }
    const categories = loadLocalRouteCategories().filter(c => c !== target);
    saveLocalRouteCategories(categories);

    // 僅移除該分類的對照紀錄（路線自動退回「未分類」），絕對不刪除路線本身
    const catMap = loadLocalRouteCategoryMap();
    let mapChanged = false;
    Object.keys(catMap).forEach(routeKey => {
        if (catMap[routeKey] === target) {
            delete catMap[routeKey];
            mapChanged = true;
        }
    });
    if (mapChanged) {
        saveLocalRouteCategoryMap(catMap);
    }
    if (activeLocalRouteCategory === target) {
        activeLocalRouteCategory = LOCAL_ROUTE_CATEGORY_ALL;
    }
    return true;
}

function renderLocalRouteCategoryTabs() {
    const tabsContainer = document.getElementById('localRouteCategoryTabs');
    if (!tabsContainer) return;

    const categories = loadLocalRouteCategories();
    const catMap = loadLocalRouteCategoryMap();
    if (
        activeLocalRouteCategory !== LOCAL_ROUTE_CATEGORY_ALL &&
        activeLocalRouteCategory !== LOCAL_ROUTE_CATEGORY_UNCATEGORIZED &&
        !categories.includes(activeLocalRouteCategory)
    ) {
        activeLocalRouteCategory = LOCAL_ROUTE_CATEGORY_ALL;
    }

    const counts = {
        [LOCAL_ROUTE_CATEGORY_ALL]: Array.isArray(savedRoutes) ? savedRoutes.length : 0,
        [LOCAL_ROUTE_CATEGORY_UNCATEGORIZED]: 0
    };
    categories.forEach(c => { counts[c] = 0; });
    (Array.isArray(savedRoutes) ? savedRoutes : []).forEach(r => {
        const cat = getRouteLocalCategory(r, categories, catMap);
        counts[cat] = (counts[cat] || 0) + 1;
    });

    const tabOrder = [LOCAL_ROUTE_CATEGORY_ALL, ...categories, LOCAL_ROUTE_CATEGORY_UNCATEGORIZED];
    tabsContainer.innerHTML = '';

    tabOrder.forEach(catName => {
        const isActive = activeLocalRouteCategory === catName;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isActive
            ? 'route-lib-cat-tab is-active px-3 py-1.5 rounded-full text-xs font-black whitespace-nowrap flex-shrink-0 flex items-center gap-1 bg-blue-600 text-white border border-blue-600 shadow-sm active:scale-95 transition-all'
            : 'route-lib-cat-tab px-3 py-1.5 rounded-full text-xs font-extrabold whitespace-nowrap flex-shrink-0 flex items-center gap-1 bg-white text-gray-600 border border-gray-200 hover:bg-gray-100 active:scale-95 transition-all';
        btn.innerHTML = `<span>${escapeLocalCatHtml(catName)}</span><span class="route-lib-cat-count text-[10px] font-black px-1.5 py-0.2 rounded-full ${isActive ? 'bg-white/25 text-white' : 'bg-gray-100 text-gray-500'}">${counts[catName] || 0}</span>`;
        btn.onclick = () => {
            if (activeLocalRouteCategory === catName) return;
            activeLocalRouteCategory = catName;
            renderHistoryList();
        };
        tabsContainer.appendChild(btn);
    });
}

function renderLocalCategoryManagerList() {
    const listEl = document.getElementById('localCategoryManagerList');
    if (!listEl) return;

    const categories = loadLocalRouteCategories();
    const catMap = loadLocalRouteCategoryMap();
    const counts = {};
    categories.forEach(c => { counts[c] = 0; });
    (Array.isArray(savedRoutes) ? savedRoutes : []).forEach(r => {
        const cat = getRouteLocalCategory(r, categories, catMap);
        if (cat !== LOCAL_ROUTE_CATEGORY_UNCATEGORIZED) {
            counts[cat] = (counts[cat] || 0) + 1;
        }
    });

    listEl.innerHTML = '';

    // 系統保留項目（不可刪除）
    const reservedRow = document.createElement('div');
    reservedRow.className = 'flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gray-100/90 border border-gray-200 text-xs';
    reservedRow.innerHTML = `
        <div class="flex items-center gap-1.5 flex-wrap min-w-0">
            <span class="font-black text-gray-700">全部</span>
            <span class="text-gray-400">／</span>
            <span class="font-black text-gray-700">未分類</span>
        </div>
        <span class="text-[10px] font-bold text-gray-500 bg-white px-2 py-0.5 rounded-full border border-gray-200 whitespace-nowrap flex-shrink-0">系統保留</span>
    `;
    listEl.appendChild(reservedRow);

    if (categories.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'text-center text-xs font-bold text-gray-400 py-5';
        emptyEl.textContent = '尚未建立自訂分類，可於上方新增';
        listEl.appendChild(emptyEl);
        return;
    }

    categories.forEach((catName, catIdx) => {
        const routeCount = counts[catName] || 0;
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-gray-200 shadow-sm';
        row.innerHTML = `
            <div class="flex items-center gap-2 min-w-0">
                <span class="text-xs font-black text-gray-800 truncate">${escapeLocalCatHtml(catName)}</span>
                <span class="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full whitespace-nowrap flex-shrink-0">${routeCount} 條路線</span>
            </div>
            <div class="flex items-center gap-1 flex-shrink-0">
                <div class="cat-drag-handle text-red-400 w-8 h-9 flex items-center justify-center cursor-grab active:cursor-grabbing" title="拖曳排序" style="touch-action:none;"><i class="fa-solid fa-grip-vertical text-base pointer-events-none"></i></div>
                <button type="button" class="del-local-cat-btn text-red-500 hover:text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 px-2.5 py-1 rounded-lg text-[11px] font-black active:scale-95 transition-all whitespace-nowrap">刪除</button>
            </div>
        `;
        row.dataset.catName = catName;
        row.classList.add('cat-manager-row');
        // 分類拖曳排序：照路線庫拖曳引擎（浮動複本＋幽靈原位＋藍色指示線，放開才換位）
        const handle = row.querySelector('.cat-drag-handle');
        row.addEventListener('pointerdown', (e) => {
            if (e.target.closest('.del-local-cat-btn')) return;
            e.preventDefault();
            try { row.setPointerCapture(e.pointerId); } catch (err) {}
            const rows = [...listEl.querySelectorAll('.cat-manager-row')];
            const startIdx = rows.indexOf(row);
            const rect = row.getBoundingClientRect();
            const startY = e.clientY;
            const floatEl = row.cloneNode(true);
            floatEl.classList.remove('route-card-drag-ghost');
            floatEl.classList.add('route-card-drag-fallback', 'route-card-drag-unlocked');
            floatEl.style.position = 'fixed';
            floatEl.style.left = `${Math.round(rect.left)}px`;
            floatEl.style.top = `${Math.round(rect.top)}px`;
            floatEl.style.width = `${Math.round(rect.width)}px`;
            floatEl.style.height = `${Math.round(rect.height)}px`;
            floatEl.style.transform = 'translate3d(0, -4px, 0) scale(1.04)';
            floatEl.style.boxShadow = '0 22px 44px rgba(37,99,235,.38), 0 0 0 3px #2563eb';
            floatEl.style.background = '#ffffff';
            floatEl.style.zIndex = '100010';
            document.body.appendChild(floatEl);
            const indicatorEl = document.createElement('div');
            indicatorEl.className = 'route-card-drop-indicator';
            indicatorEl.style.zIndex = '100009';
            document.body.appendChild(indicatorEl);
            row.classList.add('route-card-drag-ghost');
            if (typeof vibrate === 'function') vibrate(20);
            let targetIdx = startIdx;
            const update = (clientY) => {
                const dy = clientY - startY;
                floatEl.style.transform = `translate3d(0, ${Math.round(dy - 4)}px, 0) scale(1.04)`;
                const others = rows.filter(r => r !== row);
                targetIdx = others.length;
                let indY = others.length ? others[others.length-1].getBoundingClientRect().bottom : rect.bottom;
                for (let i = 0; i < others.length; i++) {
                    const r = others[i].getBoundingClientRect();
                    if (clientY < r.top + r.height / 2) { targetIdx = i; indY = r.top - 4; break; }
                }
                indicatorEl.style.width = `${Math.round(rect.width)}px`;
                indicatorEl.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(indY)}px, 0)`;
                // 插入點上下分開，露出放開後會固定的位置
                const gap = Math.round(rect.height / 2) + 6;
                others.forEach((r, i) => {
                    r.style.transition = 'transform .18s ease';
                    r.style.transform = i < targetIdx ? `translateY(-${gap}px)` : `translateY(${gap}px)`;
                });
            };
            update(startY);
            const onMove = (ev) => { ev.preventDefault(); update(ev.clientY); };
            const onEnd = () => {
                row.removeEventListener('pointermove', onMove);
                row.removeEventListener('pointerup', onEnd);
                row.removeEventListener('pointercancel', onEnd);
                floatEl.remove(); indicatorEl.remove();
                row.classList.remove('route-card-drag-ghost', 'route-card-drag-unlocked');
                rows.forEach(r => { r.style.transform = ''; r.style.transition = ''; });
                const names = rows.map(r => r.dataset.catName);
                const [moved] = names.splice(startIdx, 1);
                names.splice(targetIdx, 0, moved);
                saveLocalRouteCategories(names.filter(Boolean));
                renderLocalCategoryManagerList();
                renderLocalRouteCategoryTabs();
            };
            row.addEventListener('pointermove', onMove);
            row.addEventListener('pointerup', onEnd);
            row.addEventListener('pointercancel', onEnd);
        });
        const delBtn = row.querySelector('.del-local-cat-btn');
        if (delBtn) {
            delBtn.onclick = () => {
                const confirmMsg = routeCount > 0
                    ? `確定刪除分類「${catName}」嗎？\n原有 ${routeCount} 條路線將自動退回「未分類」（不會刪除路線本身）。`
                    : `確定刪除分類「${catName}」嗎？`;
                if (!confirm(confirmMsg)) return;
                deleteLocalRouteCategory(catName);
                renderLocalCategoryManagerList();
                renderHistoryList();
            };
        }
        listEl.appendChild(row);
    });
}

function openLocalCategoryManagerModal() {
    const modal = document.getElementById('localCategoryManagerModal');
    const inputEl = document.getElementById('localCategoryNewInput');
    const errEl = document.getElementById('localCategoryErrorText');
    if (!modal) return;
    if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
    if (inputEl) inputEl.value = '';
    renderLocalCategoryManagerList();
    modal.classList.remove('hidden');
}

function closeLocalCategoryManagerModal() {
    const modal = document.getElementById('localCategoryManagerModal');
    if (modal) modal.classList.add('hidden');
}

(function bindLocalCategoryManagerControls() {
    const openBtn = document.getElementById('btnOpenLocalCategoryManager');
    const closeBtn = document.getElementById('btnCloseLocalCategoryManager');
    const modal = document.getElementById('localCategoryManagerModal');
    const addBtn = document.getElementById('btnAddLocalCategory');
    const inputEl = document.getElementById('localCategoryNewInput');
    const errEl = document.getElementById('localCategoryErrorText');

    const handleAdd = () => {
        if (!inputEl) return;
        const result = addLocalRouteCategory(inputEl.value);
        if (!result.ok) {
            if (errEl) {
                errEl.textContent = result.error || '無法新增分類';
                errEl.classList.remove('hidden');
            }
            return;
        }
        if (errEl) {
            errEl.textContent = '';
            errEl.classList.add('hidden');
        }
        inputEl.value = '';
        renderLocalCategoryManagerList();
        renderHistoryList();
    };

    if (openBtn) openBtn.onclick = openLocalCategoryManagerModal;
    if (closeBtn) closeBtn.onclick = closeLocalCategoryManagerModal;
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeLocalCategoryManagerModal();
        });
    }
    if (addBtn) addBtn.onclick = handleAdd;
    if (inputEl) {
        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleAdd();
            }
        });
        inputEl.addEventListener('input', () => {
            if (errEl && !errEl.classList.contains('hidden')) {
                errEl.textContent = '';
                errEl.classList.add('hidden');
            }
        });
    }
})();

// ==========================================
// ↕️ 鶯歌清運路線庫：跨平台原生輕量拖曳排序引擎（iOS Safari / WebKit ＋ Android Chrome）
// - 嚴格鎖定觸發手勢之 touchId / pointerId，阻絕多點觸控與背景重繪中斷拖拽
// - 僅鎖定把柄與拖曳中卡片，完整保留 #historyList 清單原生捲動
// - 單一 requestAnimationFrame 迴圈統一驅動 GPU translate3d 位移、插入指示線與 64px 邊界自動捲動
// - 拖曳中零 DOM 重建；僅在放開手時一次性換位並持久化存檔
// - 完整監聽 pointerup/pointercancel/touchend/touchcancel/blur/visibilitychange 徹底清理狀態
// ==========================================
const historyDragState = {
    active: false,
    inputMode: null, // 'touch' | 'pointer'
    pointerId: null,
    touchId: null,
    handleEl: null,
    listEl: null,
    filteredRoutes: null,
    draggedCard: null,
    floatingEl: null,
    indicatorEl: null,
    startIndex: -1,
    targetIndex: -1,
    startClientY: 0,
    currentClientY: 0,
    needsVisualUpdate: false,
    autoScrollRaf: null,
    listenersBound: false,
    pendingRerenderAfterDrag: false,
    lastFinishedAt: 0
};

function getHistoryCardElements(listEl) {
    if (!listEl) return [];
    return Array.from(listEl.children).filter(el => el.classList && el.classList.contains('route-lib-card'));
}

function updateHistoryDragVisualAndTarget() {
    if (!historyDragState.active || !historyDragState.listEl || !historyDragState.floatingEl) return;

    const dy = historyDragState.currentClientY - historyDragState.startClientY;
    historyDragState.floatingEl.style.transform = `translate3d(0, ${Math.round(dy)}px, 0) scale(1.015)`;

    const cards = getHistoryCardElements(historyDragState.listEl);
    if (cards.length === 0) return;

    const listRect = historyDragState.listEl.getBoundingClientRect();
    let nextTarget = cards.length;
    let indicatorY = listRect.bottom - 2;

    for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (historyDragState.currentClientY < midY) {
            nextTarget = i;
            indicatorY = rect.top - 4;
            break;
        }
        indicatorY = rect.bottom + 4;
    }

    historyDragState.targetIndex = nextTarget;

    if (historyDragState.indicatorEl) {
        const clampedTop = Math.min(listRect.bottom - 3, Math.max(listRect.top + 1, Math.round(indicatorY)));
        const leftPx = Math.round(listRect.left + 12);
        const widthPx = Math.max(40, Math.round(listRect.width - 24));
        historyDragState.indicatorEl.style.width = `${widthPx}px`;
        historyDragState.indicatorEl.style.transform = `translate3d(${leftPx}px, ${clampedTop}px, 0)`;
    }
}

// 單一 requestAnimationFrame 迴圈：每幀合併處理位移、指示線與 64px 邊界自動捲動
function startHistoryDragFrameLoop() {
    if (historyDragState.autoScrollRaf !== null) {
        cancelAnimationFrame(historyDragState.autoScrollRaf);
        historyDragState.autoScrollRaf = null;
    }

    const edgeZonePx = 64;
    const maxStepPx = 14;

    const tick = () => {
        if (!historyDragState.active || !historyDragState.listEl || !historyDragState.listEl.isConnected) {
            historyDragState.autoScrollRaf = null;
            return;
        }
        const listEl = historyDragState.listEl;
        const rect = listEl.getBoundingClientRect();
        const y = historyDragState.currentClientY;
        const distTop = y - rect.top;
        const distBottom = rect.bottom - y;
        let scrolled = false;

        if (distTop < edgeZonePx && listEl.scrollTop > 0) {
            const ratio = Math.min(1, Math.max(0, (edgeZonePx - distTop) / edgeZonePx));
            const step = Math.max(2, Math.round(ratio * maxStepPx));
            const nextTop = Math.max(0, listEl.scrollTop - step);
            if (nextTop !== listEl.scrollTop) {
                listEl.scrollTop = nextTop;
                scrolled = true;
            }
        } else if (distBottom < edgeZonePx) {
            const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
            if (listEl.scrollTop < maxScrollTop) {
                const ratio = Math.min(1, Math.max(0, (edgeZonePx - distBottom) / edgeZonePx));
                const step = Math.max(2, Math.round(ratio * maxStepPx));
                const nextTop = Math.min(maxScrollTop, listEl.scrollTop + step);
                if (nextTop !== listEl.scrollTop) {
                    listEl.scrollTop = nextTop;
                    scrolled = true;
                }
            }
        }

        if (historyDragState.needsVisualUpdate || scrolled) {
            historyDragState.needsVisualUpdate = false;
            updateHistoryDragVisualAndTarget();
        }
        historyDragState.autoScrollRaf = requestAnimationFrame(tick);
    };

    historyDragState.autoScrollRaf = requestAnimationFrame(tick);
}

function findMatchingTouch(touchList, targetId) {
    if (!touchList || targetId === null) return null;
    for (let i = 0; i < touchList.length; i++) {
        if (touchList[i].identifier === targetId) {
            return touchList[i];
        }
    }
    return null;
}

function onHistoryDragTouchMove(e) {
    if (!historyDragState.active || historyDragState.inputMode !== 'touch') return;
    // 嚴格僅追蹤起始觸控手指 identifier，忽略其他多指觸碰，絕不跳位
    const matchedTouch = findMatchingTouch(e.touches, historyDragState.touchId);
    if (!matchedTouch) return;
    if (e.cancelable) e.preventDefault();
    historyDragState.currentClientY = matchedTouch.clientY;
    historyDragState.needsVisualUpdate = true;
}

function onHistoryDragTouchEnd(e) {
    if (!historyDragState.active || historyDragState.inputMode !== 'touch') return;
    // 僅當起始拖曳的手指真正離開或被取消時才結束，忽略其他輔助手指的放開事件
    const endedMatch = findMatchingTouch(e.changedTouches, historyDragState.touchId);
    if (!endedMatch) return;

    const movedEnough = Math.abs(historyDragState.currentClientY - historyDragState.startClientY) > 16;
    const shouldCommit = e.type === 'touchend' || (e.type === 'touchcancel' && movedEnough);
    finishHistoryCardDrag(shouldCommit);
}

function onHistoryDragPointerMove(e) {
    if (!historyDragState.active || historyDragState.inputMode !== 'pointer') return;
    if (historyDragState.pointerId !== null && e.pointerId !== historyDragState.pointerId) return;
    if (e.cancelable) e.preventDefault();
    historyDragState.currentClientY = e.clientY;
    historyDragState.needsVisualUpdate = true;
}

function onHistoryDragPointerEnd(e) {
    if (!historyDragState.active || historyDragState.inputMode !== 'pointer') return;
    if (historyDragState.pointerId !== null && e.pointerId !== historyDragState.pointerId) return;

    const movedEnough = Math.abs(historyDragState.currentClientY - historyDragState.startClientY) > 16;
    const shouldCommit = e.type === 'pointerup' || (e.type === 'pointercancel' && movedEnough);
    finishHistoryCardDrag(shouldCommit);
}

function onHistoryDragInterrupt() {
    if (historyDragState.active) {
        const movedEnough = Math.abs(historyDragState.currentClientY - historyDragState.startClientY) > 16;
        finishHistoryCardDrag(movedEnough);
    }
}

function onHistoryDragVisibilityChange() {
    if (document.visibilityState === 'hidden' && historyDragState.active) {
        finishHistoryCardDrag(false);
    }
}

function bindHistoryDragGlobalListeners() {
    if (historyDragState.listenersBound) return;
    historyDragState.listenersBound = true;
    window.addEventListener('touchmove', onHistoryDragTouchMove, { passive: false });
    window.addEventListener('touchend', onHistoryDragTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onHistoryDragTouchEnd, { passive: true });
    window.addEventListener('pointermove', onHistoryDragPointerMove, { passive: false });
    window.addEventListener('pointerup', onHistoryDragPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onHistoryDragPointerEnd, { passive: true });
    window.addEventListener('blur', onHistoryDragInterrupt);
    document.addEventListener('visibilitychange', onHistoryDragVisibilityChange);
}

function unbindHistoryDragGlobalListeners() {
    if (!historyDragState.listenersBound) return;
    historyDragState.listenersBound = false;
    window.removeEventListener('touchmove', onHistoryDragTouchMove, { passive: false });
    window.removeEventListener('touchend', onHistoryDragTouchEnd, { passive: true });
    window.removeEventListener('touchcancel', onHistoryDragTouchEnd, { passive: true });
    window.removeEventListener('pointermove', onHistoryDragPointerMove, { passive: false });
    window.removeEventListener('pointerup', onHistoryDragPointerEnd, { passive: true });
    window.removeEventListener('pointercancel', onHistoryDragPointerEnd, { passive: true });
    window.removeEventListener('blur', onHistoryDragInterrupt);
    document.removeEventListener('visibilitychange', onHistoryDragVisibilityChange);
}

const HISTORY_DRAG_TOUCH_HOLD_MS = 280;
const HISTORY_DRAG_CANCEL_MOVE_PX = 10;
const HISTORY_DRAG_MOUSE_THRESHOLD_PX = 6;
let historyDragPending = null;

function cancelPendingHistoryDrag() {
    if (!historyDragPending) return;
    const p = historyDragPending;
    historyDragPending = null;
    if (p.timerId !== null) {
        clearTimeout(p.timerId);
    }
    if (p.cleanup) {
        try { p.cleanup(); } catch (e) {}
    }
}

function stopHistoryDragAutoScroll(listEl) {
    cancelPendingHistoryDrag();
    if (historyDragState.active) {
        finishHistoryCardDrag(false);
        return;
    }
    if (historyDragState.autoScrollRaf !== null) {
        cancelAnimationFrame(historyDragState.autoScrollRaf);
        historyDragState.autoScrollRaf = null;
    }
    unbindHistoryDragGlobalListeners();
    if (listEl) {
        listEl.classList.remove('is-sorting-routes');
    }
}

function finishHistoryCardDrag(commitDrop = false) {
    cancelPendingHistoryDrag();
    const wasActive = historyDragState.active;
    const listEl = historyDragState.listEl;
    const filteredRoutes = historyDragState.filteredRoutes;
    const draggedCard = historyDragState.draggedCard;
    const handleEl = historyDragState.handleEl;
    const prevPointerId = historyDragState.pointerId;
    const startIndex = historyDragState.startIndex;
    const rawTargetIndex = historyDragState.targetIndex;
    const shouldRerenderAfter = historyDragState.pendingRerenderAfterDrag;

    historyDragState.active = false;
    historyDragState.inputMode = null;
    historyDragState.pointerId = null;
    historyDragState.touchId = null;
    historyDragState.handleEl = null;
    historyDragState.needsVisualUpdate = false;
    historyDragState.pendingRerenderAfterDrag = false;
    if (wasActive) {
        historyDragState.lastFinishedAt = Date.now();
    }

    if (handleEl && prevPointerId !== null && typeof handleEl.releasePointerCapture === 'function') {
        try { handleEl.releasePointerCapture(prevPointerId); } catch (e) {}
    }

    if (historyDragState.autoScrollRaf !== null) {
        cancelAnimationFrame(historyDragState.autoScrollRaf);
        historyDragState.autoScrollRaf = null;
    }
    unbindHistoryDragGlobalListeners();

    if (historyDragState.floatingEl && historyDragState.floatingEl.parentNode) {
        historyDragState.floatingEl.parentNode.removeChild(historyDragState.floatingEl);
    }
    if (historyDragState.indicatorEl && historyDragState.indicatorEl.parentNode) {
        historyDragState.indicatorEl.parentNode.removeChild(historyDragState.indicatorEl);
    }
    historyDragState.floatingEl = null;
    historyDragState.indicatorEl = null;

    if (draggedCard) {
        draggedCard.classList.remove('route-card-drag-ghost', 'route-card-drag-unlocked');
    }
    if (listEl) {
        listEl.classList.remove('is-sorting-routes');
    }

    historyDragState.listEl = null;
    historyDragState.filteredRoutes = null;
    historyDragState.draggedCard = null;
    historyDragState.startIndex = -1;
    historyDragState.targetIndex = -1;

    let didReorder = false;
    if (wasActive && commitDrop && listEl && Array.isArray(filteredRoutes) && draggedCard) {
        const cards = getHistoryCardElements(listEl);
        if (startIndex >= 0 && startIndex < cards.length && rawTargetIndex >= 0) {
            let finalIndex = rawTargetIndex > startIndex ? rawTargetIndex - 1 : rawTargetIndex;
            finalIndex = Math.max(0, Math.min(cards.length - 1, finalIndex));

            if (finalIndex !== startIndex) {
                const fromIdx = filteredRoutes[startIndex]?.originalIdx;
                const toIdx = filteredRoutes[finalIndex]?.originalIdx;
                if (fromIdx !== undefined && toIdx !== undefined) {
                    // 1. 放開後一次性移動 DOM 節點，避免拖曳期間反覆重排
                    const referenceNode = rawTargetIndex < cards.length ? cards[rawTargetIndex] : null;
                    if (referenceNode && referenceNode !== draggedCard) {
                        listEl.insertBefore(draggedCard, referenceNode);
                    } else if (!referenceNode) {
                        listEl.appendChild(draggedCard);
                    }

                    // 2. 更新 savedRoutes 與 filteredRoutes 排序陣列並原地同步每張卡片索引
                    const movedItem = savedRoutes.splice(fromIdx, 1)[0];
                    savedRoutes.splice(toIdx, 0, movedItem);
                    const [movedFiltered] = filteredRoutes.splice(startIndex, 1);
                    filteredRoutes.splice(finalIndex, 0, movedFiltered);

                    const updatedCards = getHistoryCardElements(listEl);
                    filteredRoutes.forEach((entry, i) => {
                        const syncedIdx = savedRoutes.indexOf(entry.route);
                        entry.originalIdx = syncedIdx;
                        if (updatedCards[i]) {
                            updatedCards[i].dataset.routeIdx = String(syncedIdx);
                        }
                    });

                    didReorder = true;

                    // 3. 確實儲存最新排序至 localforage
                    localforage.setItem('yinggeCleanRoutes_v2', savedRoutes).catch((err) => {
                        console.error('[RouteSort] 儲存路線排序失敗:', err);
                        if (typeof showToast === 'function') {
                            showToast('⚠️ 路線排序儲存失敗，請稍後再試');
                        }
                    });
                }
            }
        }
    }

    // 若拖拽期間有背景更新要求重繪清單，待放開完成存檔後再安全補繪（不干擾拖拽手感）
    if (shouldRerenderAfter) {
        setTimeout(() => {
            if (!historyDragState.active && typeof renderHistoryList === 'function') {
                renderHistoryList();
            }
        }, didReorder ? 120 : 0);
    }
}

function startHistoryCardDrag({ listEl, filteredRoutes, card, handleEl = null, clientY, inputMode, pointerId = null, touchId = null }) {
    if (!listEl || !card || !Array.isArray(filteredRoutes)) return;
    if (historyDragState.active) {
        finishHistoryCardDrag(false);
    }

    const cards = getHistoryCardElements(listEl);
    const startIndex = cards.indexOf(card);
    if (startIndex < 0) return;

    const rect = card.getBoundingClientRect();
    const floatingEl = card.cloneNode(true);
    floatingEl.classList.remove('route-card-drag-ghost');
    floatingEl.classList.add('route-card-drag-fallback', 'route-card-drag-unlocked');
    floatingEl.style.position = 'fixed';
    floatingEl.style.left = `${Math.round(rect.left)}px`;
    floatingEl.style.top = `${Math.round(rect.top)}px`;
    floatingEl.style.width = `${Math.round(rect.width)}px`;
    floatingEl.style.height = `${Math.round(rect.height)}px`;
    floatingEl.style.transform = 'translate3d(0, 0, 0) scale(1.015)';
    document.body.appendChild(floatingEl);

    const indicatorEl = document.createElement('div');
    indicatorEl.className = 'route-card-drop-indicator';
    document.body.appendChild(indicatorEl);

    card.classList.add('route-card-drag-ghost');
    listEl.classList.add('is-sorting-routes');

    historyDragState.active = true;
    historyDragState.inputMode = inputMode;
    historyDragState.pointerId = pointerId;
    historyDragState.touchId = touchId;
    historyDragState.handleEl = handleEl;
    historyDragState.listEl = listEl;
    historyDragState.filteredRoutes = filteredRoutes;
    historyDragState.draggedCard = card;
    historyDragState.floatingEl = floatingEl;
    historyDragState.indicatorEl = indicatorEl;
    historyDragState.startIndex = startIndex;
    historyDragState.targetIndex = startIndex;
    historyDragState.startClientY = clientY;
    historyDragState.currentClientY = clientY;
    historyDragState.needsVisualUpdate = true;
    historyDragState.pendingRerenderAfterDrag = false;

    if (inputMode === 'pointer' && handleEl && pointerId !== null && typeof handleEl.setPointerCapture === 'function') {
        try { handleEl.setPointerCapture(pointerId); } catch (e) {}
    }

    try { vibrate(20); } catch (e) {}
    bindHistoryDragGlobalListeners();
    updateHistoryDragVisualAndTarget();
    startHistoryDragFrameLoop();
}

// 🗑️ 路線庫卡片長按刪除（550ms 長按觸發，移動 > 8px 或捲動即取消，嚴格隔離子按鈕與排序把柄）
const HISTORY_CARD_LONG_PRESS_MS = 550;
const HISTORY_CARD_LONG_PRESS_MOVE_PX = 8;
let historyCardLastLongPressAt = 0;
let historyRouteDeleteConfirmModalEl = null;
let pendingDeleteHistoryRouteRef = null;
let pendingDeleteHistoryRouteIdx = -1;

function openHistoryRouteDeleteConfirmModal(routeIdx) {
    const idx = Number(routeIdx);
    const targetRoute = (!isNaN(idx) && idx >= 0 && idx < savedRoutes.length) ? savedRoutes[idx] : null;
    if (!targetRoute) return;

    pendingDeleteHistoryRouteRef = targetRoute;
    pendingDeleteHistoryRouteIdx = idx;

    if (!historyRouteDeleteConfirmModalEl) {
        historyRouteDeleteConfirmModalEl = document.createElement('div');
        historyRouteDeleteConfirmModalEl.id = 'historyRouteDeleteConfirmModal';
        historyRouteDeleteConfirmModalEl.className = 'hidden fixed inset-0 bg-black/70 flex items-center justify-center p-4 pointer-events-auto';
        historyRouteDeleteConfirmModalEl.style.zIndex = '100009';
        historyRouteDeleteConfirmModalEl.innerHTML = `
            <div class="bg-white w-full max-w-xs rounded-3xl p-5 shadow-2xl border border-rose-100 flex flex-col gap-3.5 text-center">
                <div class="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center text-2xl mx-auto shadow-sm">🗑️</div>
                <div>
                    <h3 class="text-base font-black text-gray-900">確定刪除路線？</h3>
                    <p id="historyRouteDeleteConfirmName" class="text-sm font-black text-rose-700 mt-1.5 break-words px-2"></p>
                    <p class="text-[11px] font-bold text-gray-400 mt-1">將從本機「鶯歌清運路線庫」移除此路線</p>
                </div>
                <div class="grid grid-cols-2 gap-2 pt-1">
                    <button type="button" id="btnCancelHistoryRouteDelete" class="py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold text-xs active:scale-95 transition-all">取消</button>
                    <button type="button" id="btnConfirmHistoryRouteDelete" class="py-2.5 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs shadow-md active:scale-95 transition-all">確定刪除</button>
                </div>
            </div>
        `;
        document.body.appendChild(historyRouteDeleteConfirmModalEl);

        const closeModal = () => {
            pendingDeleteHistoryRouteRef = null;
            pendingDeleteHistoryRouteIdx = -1;
            historyRouteDeleteConfirmModalEl.classList.add('hidden');
        };
        historyRouteDeleteConfirmModalEl.addEventListener('click', (e) => {
            if (e.target === historyRouteDeleteConfirmModalEl) closeModal();
        });
        historyRouteDeleteConfirmModalEl.querySelector('#btnCancelHistoryRouteDelete')?.addEventListener('click', closeModal);
        historyRouteDeleteConfirmModalEl.querySelector('#btnConfirmHistoryRouteDelete')?.addEventListener('click', () => {
            let deleteIdx = pendingDeleteHistoryRouteRef
                ? savedRoutes.indexOf(pendingDeleteHistoryRouteRef)
                : -1;
            if (deleteIdx < 0 && pendingDeleteHistoryRouteIdx >= 0 && pendingDeleteHistoryRouteIdx < savedRoutes.length) {
                deleteIdx = pendingDeleteHistoryRouteIdx;
            }
            closeModal();
            if (deleteIdx < 0 || deleteIdx >= savedRoutes.length) return;

            savedRoutes.splice(deleteIdx, 1);
            persistSavedRoutesToStorage();

            if (typeof selectedRouteIdx === 'number') {
                if (selectedRouteIdx === deleteIdx) {
                    selectedRouteIdx = -1;
                } else if (selectedRouteIdx > deleteIdx) {
                    selectedRouteIdx -= 1;
                }
            }
            renderHistoryList();
        });
    }

    const nameEl = historyRouteDeleteConfirmModalEl.querySelector('#historyRouteDeleteConfirmName');
    if (nameEl) {
        nameEl.textContent = `「${targetRoute.name || '未命名路線'}」`;
    }
    historyRouteDeleteConfirmModalEl.classList.remove('hidden');
}

function attachHistoryCardLongPressDelete(cardEl, cardInfoEl, listEl) {
    if (!cardEl || !cardInfoEl) return;

    let pressTimer = null;
    let isPressing = false;
    let startX = 0;
    let startY = 0;
    let startScrollTop = 0;
    let activeTouchId = null;

    const clearPress = () => {
        if (pressTimer !== null) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
        isPressing = false;
        activeTouchId = null;
        if (listEl) {
            listEl.removeEventListener('scroll', clearPress, { passive: true });
        }
    };

    const isIgnoredTarget = (target) => {
        return Boolean(target && typeof target.closest === 'function' && target.closest('button, select, .route-cat-chip, .route-cat-select, .drag-handle, .edit-name-btn, .upload-cloud-btn, .update-from-cloud-btn'));
    };

    const triggerLongPress = () => {
        const curScrollDiff = listEl ? Math.abs(listEl.scrollTop - startScrollTop) : 0;
        clearPress();
        if (historyDragState.active || curScrollDiff > 4 || !cardEl.isConnected) return;
        historyCardLastLongPressAt = Date.now();
        cardInfoEl.dataset.longPressTriggered = '1';
        try { navigator.vibrate?.(30); } catch (_) {}
        const idx = Number(cardEl.dataset.routeIdx);
        if (!isNaN(idx)) {
            openHistoryRouteDeleteConfirmModal(idx);
        }
    };

    cardInfoEl.addEventListener('contextmenu', (e) => {
        if (isPressing || (Date.now() - historyCardLastLongPressAt) < 600) {
            e.preventDefault();
        }
    });

    // 觸控長按偵測（550ms，位移 > 8px 或清單捲動即取消）
    cardInfoEl.addEventListener('touchstart', (e) => {
        if (historyDragState.active || isIgnoredTarget(e.target)) return;
        if (!e.changedTouches || e.changedTouches.length === 0) return;
        if (e.touches && e.touches.length > 1) {
            clearPress();
            return;
        }
        clearPress();
        const t = e.changedTouches[0];
        isPressing = true;
        activeTouchId = t.identifier;
        startX = t.clientX;
        startY = t.clientY;
        startScrollTop = listEl ? listEl.scrollTop : 0;
        delete cardInfoEl.dataset.longPressTriggered;
        if (listEl) {
            listEl.addEventListener('scroll', clearPress, { passive: true });
        }
        pressTimer = setTimeout(triggerLongPress, HISTORY_CARD_LONG_PRESS_MS);
    }, { passive: true });

    cardInfoEl.addEventListener('touchmove', (e) => {
        if (!isPressing) return;
        if (e.touches && e.touches.length > 1) {
            clearPress();
            return;
        }
        const t = (typeof findMatchingTouch === 'function')
            ? findMatchingTouch(e.touches, activeTouchId)
            : (e.touches && e.touches[0]);
        if (!t) {
            clearPress();
            return;
        }
        const dist = Math.hypot(t.clientX - startX, t.clientY - startY);
        const scrollDiff = listEl ? Math.abs(listEl.scrollTop - startScrollTop) : 0;
        if (dist > HISTORY_CARD_LONG_PRESS_MOVE_PX || scrollDiff > 4) {
            clearPress();
        }
    }, { passive: true });

    cardInfoEl.addEventListener('touchend', clearPress, { passive: true });
    cardInfoEl.addEventListener('touchcancel', clearPress, { passive: true });

    // 滑鼠長按偵測（550ms，位移 > 8px 或離開卡片即取消）
    cardInfoEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || historyDragState.active || isIgnoredTarget(e.target)) return;
        clearPress();
        isPressing = true;
        startX = e.clientX;
        startY = e.clientY;
        startScrollTop = listEl ? listEl.scrollTop : 0;
        delete cardInfoEl.dataset.longPressTriggered;
        if (listEl) {
            listEl.addEventListener('scroll', clearPress, { passive: true });
        }
        pressTimer = setTimeout(triggerLongPress, HISTORY_CARD_LONG_PRESS_MS);
    });

    cardInfoEl.addEventListener('mousemove', (e) => {
        if (!isPressing) return;
        const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if (dist > HISTORY_CARD_LONG_PRESS_MOVE_PX) {
            clearPress();
        }
    });

    cardInfoEl.addEventListener('mouseup', clearPress);
    cardInfoEl.addEventListener('mouseleave', clearPress);
}

function renderHistoryList() {
    const list = document.getElementById('historyList');
    if (!list) return;
    // 嚴禁在手指按住拖拽排序期間重建整份清單 DOM，改為標記待拖拽結束後自動補繪
    if (historyDragState.active) {
        historyDragState.pendingRerenderAfterDrag = true;
        return;
    }
    stopHistoryDragAutoScroll(list);
    list.innerHTML = '';

    // 每次讀取並渲染「鶯歌清運路線庫」本機清單時，自動執行去重過濾並寫回儲存空間清除重複殘留（編輯模式下禁止自動覆寫儲存）
    if (typeof deduplicateSavedRoutes === 'function') {
        deduplicateSavedRoutes(!isEditingMode);
    }

    if (typeof syncRouteUpdateBadgesAndAllBar === 'function') {
        syncRouteUpdateBadgesAndAllBar(false);
    }

    const rawSearch = routeSearchInput ? routeSearchInput.value : '';
    if (clearSearchBtn) {
        if (rawSearch.length > 0) clearSearchBtn.classList.remove('hidden');
        else clearSearchBtn.classList.add('hidden');
    }
    const keyword = rawSearch.trim().toLowerCase();

    // 同步渲染本機分類分頁列（與搜尋框即時疊加）
    const localCategories = loadLocalRouteCategories();
    const localCategoryMap = loadLocalRouteCategoryMap();
    renderLocalRouteCategoryTabs();

    if (savedRoutes.length === 0) {
        list.innerHTML = '<div class="text-center text-gray-400 mt-16"><p>尚無儲存的清運路線</p></div>';
        if (window.sortableInstance) { window.sortableInstance.destroy(); window.sortableInstance = null; }
        return;
    }

    const filteredRoutes = savedRoutes
        .map((r, originalIdx) => ({ route: r, originalIdx }))
        .filter(({ route }) => {
            if (activeLocalRouteCategory !== LOCAL_ROUTE_CATEGORY_ALL) {
                const routeCat = getRouteLocalCategory(route, localCategories, localCategoryMap);
                if (routeCat !== activeLocalRouteCategory) return false;
            }
            if (!keyword) return true;
            const nameMatch = (route.name || '').toLowerCase().includes(keyword);
            const authorMatch = (route.author || '').toLowerCase().includes(keyword);
            return nameMatch || authorMatch;
        });

    if (filteredRoutes.length === 0) {
        const emptyMsg = keyword
            ? '找不到符合的路線或創作者'
            : `「${escapeLocalCatHtml(activeLocalRouteCategory)}」目前尚無路線`;
        list.innerHTML = `<div class="text-center text-gray-400 mt-16"><i class="fa-solid fa-magnifying-glass text-2xl mb-2 opacity-40"></i><p class="text-sm font-bold">${emptyMsg}</p></div>`;
        if (window.sortableInstance) { window.sortableInstance.destroy(); window.sortableInstance = null; }
        return;
    }

    filteredRoutes.forEach(({ route: r, originalIdx }) => {
        const updateInfo = (typeof getCloudRouteUpdateInfo === 'function')
            ? getCloudRouteUpdateInfo(r)
            : { hasUpdate: false, localVer: getRouteVersion(r) };

        const card = document.createElement('div');
        card.dataset.routeIdx = String(originalIdx);
        card.className = updateInfo.hasUpdate
            ? "route-lib-card route-lib-card-has-update bg-gradient-to-r from-white to-orange-50/50 px-2.5 py-1.5 rounded-xl shadow-sm border-2 border-orange-300 flex items-stretch gap-1 transition-transform"
            : "route-lib-card bg-white px-2.5 py-1.5 rounded-xl shadow-sm border border-gray-100 flex items-stretch gap-1 transition-transform";

        const authorTag = r.author
            ? `<span class="route-lib-author-badge bg-blue-100 text-blue-700 text-[10px] px-1.5 py-0.5 rounded-full font-bold whitespace-nowrap flex-shrink-0"><i class="fa-solid fa-user-ninja mr-0.5"></i>${r.author}</span>`
            : '';

        const versionBadgeHtml = updateInfo.hasUpdate
            ? `<span class="bg-gradient-to-r from-orange-500 to-red-600 text-white text-[10px] px-1.5 py-0.5 rounded-full font-black whitespace-nowrap shadow-sm animate-pulse flex-shrink-0">v${updateInfo.localVer}➔v${updateInfo.cloudVer}</span>`
            : `<span class="route-lib-ver-badge bg-gray-100 text-gray-600 text-[10px] px-1.5 py-0.5 rounded-md font-extrabold whitespace-nowrap flex-shrink-0">v${updateInfo.localVer}</span>`;

        const cloudTimeHtml = updateInfo.hasUpdate
            ? `<span class="text-[10px] font-extrabold text-orange-600 whitespace-nowrap flex-shrink-0">☁️ ${updateInfo.updateTimeText}</span>`
            : `<span class="route-lib-date text-[10px] font-bold text-gray-400 whitespace-nowrap flex-shrink-0">${r.date || ''}</span>`;

        const routePermLevel = (typeof getCurrentUserRoutePermission === 'function')
            ? getCurrentUserRoutePermission()
            : ((typeof canCurrentUserManageRoutes === 'function' && canCurrentUserManageRoutes()) ? 2 : 0);
        const canEditRoutePerm = routePermLevel >= 1;

        const editBtnHtml = canEditRoutePerm
            ? `<button type="button" class="edit-name-btn text-gray-400 hover:text-amber-500 w-6 h-6 flex items-center justify-center rounded-lg active:bg-gray-100 transition-colors flex-shrink-0" title="更改名稱"><i class="fa-solid fa-pen text-[11px]"></i></button>`
            : '';

        const uploadBtnHtml = routePermLevel >= 2
            ? `<button type="button" class="upload-cloud-btn bg-blue-50 hover:bg-blue-100 text-blue-600 border border-blue-200 px-2 py-0.5 rounded-lg text-[10.5px] font-extrabold flex items-center gap-0.5 active:scale-95 transition-all whitespace-nowrap" title="上傳／更新至車隊雲端正式庫">⬆️ 上傳至雲端</button>`
            : (routePermLevel === 1
                ? `<button type="button" class="upload-cloud-btn bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-300 px-2 py-0.5 rounded-lg text-[10.5px] font-extrabold flex items-center gap-0.5 active:scale-95 transition-all whitespace-nowrap" title="上傳至雲端待審核區（待管理者審核）">⬆️ 上傳待審區</button>`
                : '');

        const currentRouteCategory = getRouteLocalCategory(r, localCategories, localCategoryMap);
        const isAssignedCategory = currentRouteCategory !== LOCAL_ROUTE_CATEGORY_UNCATEGORIZED;
        const categoryOptionsHtml = [LOCAL_ROUTE_CATEGORY_UNCATEGORIZED, ...localCategories]
            .map(cat => `<option value="${escapeLocalCatHtml(cat)}" ${cat === currentRouteCategory ? 'selected' : ''}>${escapeLocalCatHtml(cat)}</option>`)
            .join('');
        const categoryChipHtml = `
            <label class="route-cat-chip inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border text-[10px] font-extrabold cursor-pointer flex-shrink-0 ${isAssignedCategory ? 'is-assigned bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-gray-50 text-gray-500 border-gray-200'}" title="點擊切換本機分類">
                <i class="fa-solid fa-tag text-[9px] pointer-events-none opacity-80"></i>
                <select class="route-cat-select bg-transparent outline-none cursor-pointer font-extrabold text-[10px] leading-tight max-w-[78px]" aria-label="切換本機路線分類">
                    ${categoryOptionsHtml}
                </select>
            </label>
        `;

        card.innerHTML = `
            <div class="drag-handle text-red-400 w-7 min-h-[36px] -ml-1 -my-1 px-1 flex items-center justify-center cursor-grab active:cursor-grabbing hover:text-red-500 flex-shrink-0 rounded-l-xl" title="長按拖曳排序">
                <i class="fa-solid fa-grip-vertical text-base pointer-events-none"></i>
            </div>
            <div class="route-card-info flex-1 min-w-0 flex flex-col justify-center gap-1 cursor-pointer">
                <div class="flex items-center justify-between gap-1.5 min-w-0">
                    <div class="flex items-center gap-1 flex-wrap min-w-0 flex-1">
                        <span class="route-lib-title font-black text-gray-900 text-[13.5px] leading-tight break-words">${r.name}</span>
                        ${versionBadgeHtml}
                        ${authorTag}
                    </div>
                    <div class="flex items-center gap-1 flex-shrink-0">
                        ${cloudTimeHtml}
                        ${editBtnHtml}
                    </div>
                </div>
                <div class="flex items-center justify-between gap-1.5 min-w-0">
                    <div class="route-lib-stats flex items-center gap-2 flex-wrap text-[11px] font-bold min-w-0">
                        <span class="route-lib-stat-dist text-blue-600 whitespace-nowrap"><i class="fa-solid fa-route mr-0.5"></i>${r.distance} km</span>
                        <span class="route-lib-stat-events text-green-600 whitespace-nowrap"><i class="fa-solid fa-music mr-0.5"></i>${(r.events||[]).length} 處標記</span>
                        ${categoryChipHtml}
                    </div>
                    <div class="flex items-center gap-1 flex-shrink-0">
                        ${updateInfo.hasUpdate ? `
                        <button type="button" class="update-from-cloud-btn bg-gradient-to-r from-orange-500 to-red-600 hover:from-orange-600 hover:to-red-700 text-white px-2 py-0.5 rounded-lg text-[10.5px] font-black shadow-sm flex items-center gap-0.5 active:scale-95 transition-all whitespace-nowrap" title="立即覆蓋更新為雲端最新版">
                            🔄 更新路線
                        </button>
                        <button type="button" class="skip-update-btn bg-white hover:bg-gray-100 text-gray-500 border border-gray-300 px-2 py-0.5 rounded-lg text-[10.5px] font-extrabold flex items-center gap-0.5 active:scale-95 transition-all whitespace-nowrap" title="略過這個版本，雲端有更新版時再提醒">
                            略過
                        </button>` : ''}
                        ${uploadBtnHtml}
                    </div>
                </div>
            </div>
        `;

        const catChipEl = card.querySelector('.route-cat-chip');
        const catSelectEl = card.querySelector('.route-cat-select');
        if (catChipEl) {
            ['click', 'mousedown', 'touchstart', 'pointerdown'].forEach(evtName => {
                catChipEl.addEventListener(evtName, (e) => e.stopPropagation(), evtName === 'touchstart' ? { passive: true } : false);
            });
        }
        if (catSelectEl) {
            ['click', 'mousedown', 'touchstart', 'pointerdown'].forEach(evtName => {
                catSelectEl.addEventListener(evtName, (e) => e.stopPropagation(), evtName === 'touchstart' ? { passive: true } : false);
            });
            catSelectEl.onchange = (e) => {
                e.stopPropagation();
                const idx = Number(card.dataset.routeIdx);
                const targetRoute = savedRoutes[idx];
                if (!targetRoute) return;
                setRouteLocalCategory(targetRoute, e.target.value);
                renderHistoryList();
            };
        }

        const cardInfoEl = card.querySelector('.route-card-info');
        cardInfoEl.onclick = (e) => {
            if (cardInfoEl.dataset.longPressTriggered === '1' || (Date.now() - historyCardLastLongPressAt) < 450) {
                delete cardInfoEl.dataset.longPressTriggered;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (historyDragState.active || (Date.now() - historyDragState.lastFinishedAt) < 300) return;
            const idx = Number(card.dataset.routeIdx);
            if (!isNaN(idx)) window.openRouteDetail(idx);
        };
        attachHistoryCardLongPressDelete(card, cardInfoEl, list);
        const editNameBtn = card.querySelector('.edit-name-btn');
        if (editNameBtn) {
            editNameBtn.onclick = (e) => {
                e.stopPropagation();
                const hasEditPerm = (typeof canCurrentUserEditRoutes === 'function')
                    ? canCurrentUserEditRoutes()
                    : (typeof canCurrentUserManageRoutes === 'function' ? canCurrentUserManageRoutes() : false);
                if (!hasEditPerm) return;
                const idx = Number(card.dataset.routeIdx);
                const targetRoute = savedRoutes[idx];
                if (!targetRoute) return;
                const newName = prompt('請輸入新的路線名稱：', targetRoute.name);
                if (newName && newName.trim() !== '') {
                    targetRoute.name = newName.trim();
                    targetRoute.updatedAt = Date.now();
                    localforage.setItem('yinggeCleanRoutes_v2', savedRoutes).then(() => renderHistoryList());
                }
            };
        }
        const skipUpdateBtn = card.querySelector('.skip-update-btn');
        if (skipUpdateBtn && updateInfo.hasUpdate && updateInfo.cloudRoute) {
            skipUpdateBtn.onclick = (e) => {
                e.stopPropagation();
                if (typeof skipRouteUpdate === 'function' && typeof getRouteSkipKey === 'function') {
                    skipRouteUpdate(getRouteSkipKey(r, updateInfo.cloudRoute), updateInfo.cloudVer);
                }
                if (typeof syncRouteUpdateBadgesAndAllBar === 'function') syncRouteUpdateBadgesAndAllBar(false);
                renderHistoryList();
            };
        }
        const updateCloudBtn = card.querySelector('.update-from-cloud-btn');
        if (updateCloudBtn && updateInfo.hasUpdate && updateInfo.cloudRoute) {
            updateCloudBtn.onclick = (e) => {
                e.stopPropagation();
                const idx = Number(card.dataset.routeIdx);
                if (!isNaN(idx)) applySingleCloudRouteUpdate(idx, updateInfo.cloudRoute);
            };
        }
        const uploadBtn = card.querySelector('.upload-cloud-btn');
        if (uploadBtn) {
            uploadBtn.onclick = (e) => {
                e.stopPropagation();
                const idx = Number(card.dataset.routeIdx);
                if (!isNaN(idx)) uploadRouteToCloud(idx, uploadBtn);
            };
        }
        const dragHandle = card.querySelector('.drag-handle');
        if (dragHandle) {
            dragHandle.addEventListener('contextmenu', (e) => e.preventDefault());
            dragHandle.addEventListener('selectstart', (e) => e.preventDefault());
            // 🛡️ 防誤觸觸控拖曳：須長按專屬把柄 280ms 且手指位移 <= 10px 才解鎖拖曳；期間若上下滑動或清單捲動，立即取消並優先執行原生捲動
            dragHandle.addEventListener('touchstart', (e) => {
                if (!e.changedTouches || e.changedTouches.length === 0) return;
                if (e.touches && e.touches.length > 1) {
                    cancelPendingHistoryDrag();
                    return;
                }
                cancelPendingHistoryDrag();
                const touch = e.changedTouches[0];
                const startX = touch.clientX;
                const startY = touch.clientY;
                const touchId = touch.identifier;
                const startScrollTop = list.scrollTop;

                const onPendingTouchMove = (mv) => {
                    if (mv.touches && mv.touches.length > 1) {
                        cancelPendingHistoryDrag();
                        return;
                    }
                    const t = findMatchingTouch(mv.touches, touchId);
                    if (!t) return;
                    const dx = Math.abs(t.clientX - startX);
                    const dy = Math.abs(t.clientY - startY);
                    if (dx > HISTORY_DRAG_CANCEL_MOVE_PX || dy > HISTORY_DRAG_CANCEL_MOVE_PX || Math.abs(list.scrollTop - startScrollTop) > 4) {
                        cancelPendingHistoryDrag();
                    }
                };
                const onPendingTouchEnd = (endEvt) => {
                    if (findMatchingTouch(endEvt.changedTouches, touchId)) {
                        cancelPendingHistoryDrag();
                    }
                };
                const onPendingScroll = () => cancelPendingHistoryDrag();

                const cleanup = () => {
                    window.removeEventListener('touchmove', onPendingTouchMove, { passive: true });
                    window.removeEventListener('touchend', onPendingTouchEnd, { passive: true });
                    window.removeEventListener('touchcancel', onPendingTouchEnd, { passive: true });
                    list.removeEventListener('scroll', onPendingScroll, { passive: true });
                };
                window.addEventListener('touchmove', onPendingTouchMove, { passive: true });
                window.addEventListener('touchend', onPendingTouchEnd, { passive: true });
                window.addEventListener('touchcancel', onPendingTouchEnd, { passive: true });
                list.addEventListener('scroll', onPendingScroll, { passive: true });

                const timerId = setTimeout(() => {
                    if (!historyDragPending || historyDragPending.touchId !== touchId) return;
                    const curScrollDiff = Math.abs(list.scrollTop - startScrollTop);
                    cancelPendingHistoryDrag();
                    if (curScrollDiff > 4 || !card.isConnected) return;
                    startHistoryCardDrag({
                        listEl: list,
                        filteredRoutes,
                        card,
                        handleEl: dragHandle,
                        clientY: startY,
                        inputMode: 'touch',
                        touchId
                    });
                }, HISTORY_DRAG_TOUCH_HOLD_MS);

                historyDragPending = { touchId, timerId, cleanup };
            }, { passive: true });

            // 滑鼠／觸控筆：須拖曳移動 >= 6px 才進入排序，避免輕點誤改順序
            dragHandle.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'touch') return;
                if (e.button !== undefined && e.button !== 0) return;
                cancelPendingHistoryDrag();
                const startX = e.clientX;
                const startY = e.clientY;
                const pointerId = e.pointerId;

                const onPendingPointerMove = (mv) => {
                    if (mv.pointerId !== pointerId) return;
                    const dx = Math.abs(mv.clientX - startX);
                    const dy = Math.abs(mv.clientY - startY);
                    if (Math.hypot(dx, dy) >= HISTORY_DRAG_MOUSE_THRESHOLD_PX) {
                        if (mv.cancelable) mv.preventDefault();
                        cancelPendingHistoryDrag();
                        if (!card.isConnected) return;
                        startHistoryCardDrag({
                            listEl: list,
                            filteredRoutes,
                            card,
                            handleEl: dragHandle,
                            clientY: mv.clientY,
                            inputMode: 'pointer',
                            pointerId
                        });
                    }
                };
                const onPendingPointerEnd = (endEvt) => {
                    if (endEvt.pointerId === pointerId) cancelPendingHistoryDrag();
                };
                const cleanup = () => {
                    window.removeEventListener('pointermove', onPendingPointerMove);
                    window.removeEventListener('pointerup', onPendingPointerEnd);
                    window.removeEventListener('pointercancel', onPendingPointerEnd);
                };
                window.addEventListener('pointermove', onPendingPointerMove);
                window.addEventListener('pointerup', onPendingPointerEnd);
                window.addEventListener('pointercancel', onPendingPointerEnd);
                historyDragPending = { pointerId, timerId: null, cleanup };
            });
        }
        list.appendChild(card);
    });

    if (window.sortableInstance) {
        try { window.sortableInstance.destroy(); } catch (e) {}
        window.sortableInstance = null;
    }
}

document.getElementById('historyBtn').onclick = () => {
    renderHistoryList();
    historyModal.classList.remove('hidden');
    if (typeof checkCloudRouteUpdatesInBackground === 'function') {
        checkCloudRouteUpdatesInBackground(false);
    }
};
document.getElementById('closeHistory').onclick = (e) => { 
    e.stopPropagation();
    stopHistoryDragAutoScroll(document.getElementById('historyList'));
    historyModal.classList.add('hidden');
    backToMain(); 
};

function getEventBoundPointIndex(ev, ptsLen) {
    if (!ev || !ptsLen) return -1;
    if (typeof ev.pointIndex === 'number' && Number.isInteger(ev.pointIndex) && ev.pointIndex >= 0 && ev.pointIndex < ptsLen) {
        return ev.pointIndex;
    }
    if (typeof ev.ptIdx === 'number' && Number.isInteger(ev.ptIdx) && ev.ptIdx >= 0 && ev.ptIdx < ptsLen) {
        return ev.ptIdx;
    }
    return -1;
}

function resolveVisualLngLatForPoint(pts, visualPts, ptIdx, fallbackLng, fallbackLat) {
    if (ptIdx >= 0 && ptIdx < pts.length) {
        const vp = visualPts && visualPts[ptIdx];
        if (vp && typeof vp.lng === 'number' && typeof vp.lat === 'number') {
            return [vp.lng, vp.lat];
        }
        return [pts[ptIdx].lng, pts[ptIdx].lat];
    }
    return [fallbackLng, fallbackLat];
}

function hasAlertAtSameRouteNode(route, pts, stopIdx, stopPt) {
    const events = route?.events || [];
    for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || ev.type !== 'alert') continue;
        const evIdx = getEventBoundPointIndex(ev, pts.length);
        if (evIdx === stopIdx) return true;
        if (evIdx === -1 && stopPt && getDistanceKm(stopPt.lng, stopPt.lat, ev.lng, ev.lat) * 1000 <= 3.5) {
            return true;
        }
    }
    return false;
}

function renderRouteMarkers(route) {
    clearDomMarkers();
    const pts = route.points;
    if (!pts || pts.length === 0) return;
    const visualPts = (typeof computeVisualRightOffsetCoords === 'function') ? computeVisualRightOffsetCoords(pts) : null;
    addPinMarker([pts[0].lng, pts[0].lat], '<div class="pin-s"><span>S</span></div>');
    addPinMarker([pts[pts.length-1].lng, pts[pts.length-1].lat], '<div class="pin-e"><span>E</span></div>');

    const alertStackCountByKey = new Map();
    (route.events || []).forEach((ev, idx) => {
        const evIdx = getEventBoundPointIndex(ev, pts.length);
        const renderLngLat = resolveVisualLngLatForPoint(pts, visualPts, evIdx, ev.lng, ev.lat);
        if (ev.type === 'on') {
            addPinMarker(renderLngLat, `<div class="music-marker music-on-pin"><i class="fa-solid fa-music"></i> 開</div>`, { rawLngLat: [ev.lng, ev.lat], ptIdx: evIdx });
        } else if (ev.type === 'off') {
            addPinMarker(renderLngLat, `<div class="music-marker music-off-pin"><i class="fa-solid fa-volume-xmark"></i> 關</div>`, { rawLngLat: [ev.lng, ev.lat], ptIdx: evIdx });
        } else if (ev.type === 'alert') {
            const stackKey = evIdx >= 0 ? `idx_${evIdx}` : `${Number(ev.lng).toFixed(5)},${Number(ev.lat).toFixed(5)}`;
            const stackIdx = alertStackCountByKey.get(stackKey) || 0;
            alertStackCountByKey.set(stackKey, stackIdx + 1);
            createCompactAlertPinMarker(route, ev, idx, {
                lngLat: renderLngLat,
                offsetY: -4 - stackIdx * 34
            });
        }
    });

    (route.points || []).forEach((p, pIdx) => {
        if (p.is_stop) {
            const stopLngLat = resolveVisualLngLatForPoint(pts, visualPts, pIdx, p.lng, p.lat);
            const sharesNodeWithAlert = hasAlertAtSameRouteNode(route, pts, pIdx, p);
            addPinMarker(
                stopLngLat,
                `<div class="music-marker bg-indigo-600 border border-white shadow-lg"><i class="fa-regular fa-clock"></i> ${p.scheduled_time || ''}</div>`,
                {
                    wrapperClass: 'stop-pin-wrapper',
                    anchor: sharesNodeWithAlert ? 'top' : 'center',
                    offset: sharesNodeWithAlert ? [0, 4] : [0, 0]
                }
            );
        }
    });

    const showAnnotations = (typeof isRouteAnnotationsVisible === 'function') ? isRouteAnnotationsVisible() : true;
    if (showAnnotations) {
        renderRouteCallouts(route, false);
        updateRouteBrushStrokesLayer(route);
        renderRouteCustomPins(route, false);
        renderRouteStickers(route, false);
        renderRouteTextLabels(route, false);
    } else {
        updateCalloutLeaderLines(null);
        updateRouteBrushStrokesLayer(null);
    }
}

function openRouteDetail(idx, skipFitBounds = false) {
    selectedRouteIdx = idx; const route = savedRoutes[idx];
    if (!route) return;
    historyModal.classList.add('hidden');
    document.getElementById('mainUI').classList.add('hidden');
    document.getElementById('playbackUI').classList.add('hidden');
    document.getElementById('routeDetailUI').classList.remove('hidden');
    document.getElementById('topBackBtn').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = '路線預覽';

    // 依本機三段式路線權限（0 一般隊員／1 路線編輯員／2 授權路線管理者）動態顯示或隱藏「編輯」、「刪除」與「上傳雲端」按鈕
    const routePermLevel = (typeof getCurrentUserRoutePermission === 'function')
        ? getCurrentUserRoutePermission()
        : ((typeof canCurrentUserManageRoutes === 'function' && canCurrentUserManageRoutes()) ? 2 : 0);
    const hasRouteEditAuth = routePermLevel >= 1;
    document.getElementById('editRouteBtn')?.classList.toggle('hidden', !hasRouteEditAuth);
    document.getElementById('deleteRouteBtn')?.classList.toggle('hidden', !hasRouteEditAuth);
    const detailUploadEl = document.getElementById('detailUploadCloudBtn');
    if (detailUploadEl) {
        detailUploadEl.classList.toggle('hidden', !hasRouteEditAuth);
        if (routePermLevel === 1) {
            detailUploadEl.title = '上傳至雲端待審核區';
            detailUploadEl.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> 上傳待審區';
        } else if (routePermLevel >= 2) {
            detailUploadEl.title = '上傳至車隊雲端正式路線庫';
            detailUploadEl.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> 上傳雲端';
        }
    }

    const curVer = getRouteVersion(route);
    document.getElementById('detailTitle').innerText = `${route.name} (v${curVer})`;
    const miniTitleEl = document.getElementById('detailMiniTitle');
    if (miniTitleEl) miniTitleEl.textContent = `${route.name} (v${curVer})`;
    document.getElementById('detailDate').innerText = `更新於 ${route.date} · 創作者：${route.author || '隊員'}`;
    document.getElementById('detailDist').innerText = `${route.distance} km`;
    document.getElementById('detailTime').innerText = route.timeStr;
    document.getElementById('detailEvents').innerText = `${(route.events || []).length} 處`;

    if (typeof cancelTemporaryCameraAutoResume === 'function') {
        cancelTemporaryCameraAutoResume();
    }
    if (typeof setRouteDetailCollapsed === 'function') {
        setRouteDetailCollapsed(false);
    }

    window.activeRoutePreviewWeekday = null;
    if (typeof renderDetailDayScheduleBar === 'function') {
        renderDetailDayScheduleBar(route);
    }
    if (typeof renderDetailAutoChainBar === 'function') {
        renderDetailAutoChainBar(route);
    }

    map.getSource('bg-route')?.setData(emptyGeoJSON());
    updateRouteLayers(route.points);
    renderRouteMarkers(route);

    window.Calibration?.checkRouteDetail(route, idx);
    if (!skipFitBounds) {
        const bounds = new maplibregl.LngLatBounds();
        route.points.forEach(p => bounds.extend([p.lng, p.lat]));
        map.fitBounds(bounds, { padding: { top: 80, bottom: 260, left: 50, right: 50 }, bearing: 0, duration: 500 });
    }
}
window.openRouteDetail = openRouteDetail;

// 🔽 路線詳情預覽面板一鍵收合／展開（點擊把手或上下滑動手勢，收合為超薄迷你列露出 90%+ 地圖視野）
let isRouteDetailCollapsed = false;
function setRouteDetailCollapsed(collapsed) {
    isRouteDetailCollapsed = Boolean(collapsed);
    const expandedBody = document.getElementById('routeDetailExpandedBody');
    const collapsedBar = document.getElementById('routeDetailCollapsedBar');
    const iconEl = document.getElementById('routeDetailCollapseIcon');
    const textEl = document.getElementById('routeDetailCollapseText');
    const cardEl = document.getElementById('routeDetailCard');
    if (expandedBody) expandedBody.classList.toggle('hidden', isRouteDetailCollapsed);
    if (collapsedBar) collapsedBar.classList.toggle('hidden', !isRouteDetailCollapsed);
    if (iconEl) {
        iconEl.className = isRouteDetailCollapsed
            ? 'fa-solid fa-chevron-up text-[9px]'
            : 'fa-solid fa-chevron-down text-[9px]';
    }
    if (textEl) {
        textEl.textContent = isRouteDetailCollapsed ? '展開' : '收合';
    }
    if (cardEl) {
        cardEl.classList.toggle('pb-2', isRouteDetailCollapsed);
        cardEl.classList.toggle('pb-2.5', !isRouteDetailCollapsed);
    }
}

(function bindRouteDetailCollapseEvents() {
    const handleBtn = document.getElementById('routeDetailCollapseHandle');
    const cardEl = document.getElementById('routeDetailCard');
    const miniFollowBtn = document.getElementById('startFollowMiniBtn');

    if (handleBtn) {
        handleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setRouteDetailCollapsed(!isRouteDetailCollapsed);
        });
    }
    if (miniFollowBtn) {
        miniFollowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.getElementById('startFollowBtn')?.click();
        });
    }
    if (cardEl) {
        let touchStartY = 0;
        let trackingSwipe = false;
        cardEl.addEventListener('touchstart', (e) => {
            if (!e.touches || e.touches.length !== 1) return;
            touchStartY = e.touches[0].clientY;
            trackingSwipe = true;
        }, { passive: true });
        cardEl.addEventListener('touchend', (e) => {
            if (!trackingSwipe || !e.changedTouches || e.changedTouches.length === 0) return;
            trackingSwipe = false;
            const dy = e.changedTouches[0].clientY - touchStartY;
            if (dy > 24 && !isRouteDetailCollapsed) {
                setRouteDetailCollapsed(true);
            } else if (dy < -24 && isRouteDetailCollapsed) {
                setRouteDetailCollapsed(false);
            }
        }, { passive: true });
        cardEl.addEventListener('touchcancel', () => { trackingSwipe = false; }, { passive: true });
    }
})();

const deleteRouteBtnEl = document.getElementById('deleteRouteBtn');
if (deleteRouteBtnEl) {
    const handleDeleteLocalRoute = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const hasRouteEditAuth = (typeof canCurrentUserEditRoutes === 'function')
            ? canCurrentUserEditRoutes()
            : (typeof canCurrentUserManageRoutes === 'function' ? canCurrentUserManageRoutes() : false);
        if (!hasRouteEditAuth) {
            alert('🔒 目前為一般隊員（唯讀）權限，僅限「✏️ 路線編輯員」、「🛡️ 授權路線管理者」或「🛠️ 開發者」可刪除本機路線！');
            return;
        }
        setTimeout(() => {
            if (confirm('確定要刪除這條清運路線嗎？')) {
                savedRoutes.splice(selectedRouteIdx, 1);
                persistSavedRoutesToStorage();

                document.getElementById('routeDetailUI').classList.add('hidden');
                document.getElementById('topBackBtn').classList.add('hidden');
                clearDomMarkers();
                updateRouteLayers([]);
                map.getSource('bg-route')?.setData(emptyGeoJSON());

                renderHistoryList();
                document.getElementById('historyModal').classList.remove('hidden');
            }
        }, 100);
    };
    deleteRouteBtnEl.onclick = handleDeleteLocalRoute;
    deleteRouteBtnEl.ontouchend = handleDeleteLocalRoute;
}

const detailUploadCloudBtnEl = document.getElementById('detailUploadCloudBtn');
if (detailUploadCloudBtnEl) {
    detailUploadCloudBtnEl.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (selectedRouteIdx >= 0 && selectedRouteIdx < savedRoutes.length && typeof uploadRouteToCloud === 'function') {
            uploadRouteToCloud(selectedRouteIdx, detailUploadCloudBtnEl);
        }
    };
}

// ==========================================
// 🛠️ 統一版路線編輯引擎（拖曳微調 ＋ 虛擬中點 ＋ 節點修剪 ＋ 手繪延伸/剪接 ＋ 引線備忘框 ＋ 10步Undo）
// ==========================================
let isEditingMode = false, originalRouteSnapshot = null, originalEventsBackup = [], originalPointsBackup = [], originalCalloutsBackup = [], originalBrushStrokesBackup = [], originalCustomPinsBackup = [], originalTextLabelsBackup = [];
let editStep = 0, editStartIndex = -1, tempMarkerA = null;
let editSubMode = 'path', pathEditMarkers = [];
let selectedEditNodeIdx = -1;
let activeDraggingEditNodeIdx = -1;
let lastEditNodeDragEndTime = 0;

function restoreOriginalRouteFromEditSnapshot() {
    if (selectedRouteIdx < 0 || selectedRouteIdx >= savedRoutes.length || !savedRoutes[selectedRouteIdx]) {
        originalRouteSnapshot = null;
        return null;
    }
    if (originalRouteSnapshot) {
        savedRoutes[selectedRouteIdx] = JSON.parse(JSON.stringify(originalRouteSnapshot));
    } else {
        savedRoutes[selectedRouteIdx].events = JSON.parse(JSON.stringify(originalEventsBackup || []));
        savedRoutes[selectedRouteIdx].points = JSON.parse(JSON.stringify(originalPointsBackup || []));
        savedRoutes[selectedRouteIdx].callouts = JSON.parse(JSON.stringify(originalCalloutsBackup || []));
        savedRoutes[selectedRouteIdx].brushStrokes = JSON.parse(JSON.stringify(originalBrushStrokesBackup || []));
        savedRoutes[selectedRouteIdx].customPins = JSON.parse(JSON.stringify(originalCustomPinsBackup || []));
        savedRoutes[selectedRouteIdx].textLabels = JSON.parse(JSON.stringify(originalTextLabelsBackup || []));
    }
    originalRouteSnapshot = null;
    return savedRoutes[selectedRouteIdx];
}

// 📌 引線備忘框（Callout Annotation）暫存狀態
let pendingCalloutAnchorLngLat = null;
let pendingCalloutAnchorMarker = null;

const CALLOUT_STYLE_THEMES = [
    { id: 'yellow-black', label: '黃底黑字', lineColor: '#d97706' },
    { id: 'red-white', label: '紅框白底', lineColor: '#dc2626' },
    { id: 'blue-white', label: '藍框白底', lineColor: '#2563eb' }
];

function getCalloutThemeConfig(styleId) {
    return CALLOUT_STYLE_THEMES.find(t => t.id === styleId) || CALLOUT_STYLE_THEMES[0];
}

function clearPendingCalloutAnchor() {
    pendingCalloutAnchorLngLat = null;
    if (pendingCalloutAnchorMarker) {
        try { pendingCalloutAnchorMarker.remove(); } catch (e) {}
        pendingCalloutAnchorMarker = null;
    }
}

function updateCalloutLeaderLines(route) {
    const callouts = Array.isArray(route?.callouts) ? route.callouts : [];
    const features = [];
    callouts.forEach(item => {
        if (
            !item ||
            !Array.isArray(item.anchorLngLat) || item.anchorLngLat.length < 2 ||
            !Array.isArray(item.boxLngLat) || item.boxLngLat.length < 2
        ) {
            return;
        }
        const aLng = Number(item.anchorLngLat[0]);
        const aLat = Number(item.anchorLngLat[1]);
        const bLng = Number(item.boxLngLat[0]);
        const bLat = Number(item.boxLngLat[1]);
        if (isNaN(aLng) || isNaN(aLat) || isNaN(bLng) || isNaN(bLat)) return;

        const theme = getCalloutThemeConfig(item.style);
        features.push({
            type: 'Feature',
            properties: {
                id: item.id || '',
                color: theme.lineColor
            },
            geometry: {
                type: 'LineString',
                coordinates: [
                    [aLng, aLat],
                    [bLng, bLat]
                ]
            }
        });
    });

    cachedCalloutLinesGeoJSON = {
        type: 'FeatureCollection',
        features
    };
    if (!map) return;
    try {
        ensureCustomRouteSourcesAndLayers();
        const src = map.getSource('callout-lines-source');
        if (src && typeof src.setData === 'function') {
            src.setData(cachedCalloutLinesGeoJSON);
        }
    } catch (e) {}
}

// 渲染路線的所有「📌 引線備忘框」（editable = true 為編輯模式可自由拖移/縮放/編輯/刪除；editable = false 為導航/重播/預覽唯讀鎖定模式）
function renderRouteCallouts(route, editable = false, autoFocusCalloutId = null) {
    if (!route) {
        updateCalloutLeaderLines(null);
        return;
    }
    if (!Array.isArray(route.callouts)) {
        route.callouts = [];
    }
    updateCalloutLeaderLines(route);

    route.callouts.forEach((callout, cIdx) => {
        if (
            !callout ||
            !Array.isArray(callout.anchorLngLat) || callout.anchorLngLat.length < 2 ||
            !Array.isArray(callout.boxLngLat) || callout.boxLngLat.length < 2
        ) {
            return;
        }

        const theme = getCalloutThemeConfig(callout.style);
        const boxW = Math.min(Math.max(Number(callout.width) || 156, 105), 340);
        const boxH = Math.min(Math.max(Number(callout.height) || 84, 52), 260);
        callout.width = boxW;
        callout.height = boxH;
        callout.style = theme.id;

        // 1. 錨點圓點 Marker（外層 .callout-anchor-marker 禁止設 transform）
        const anchorWrapEl = document.createElement('div');
        anchorWrapEl.className = 'callout-anchor-marker';
        const anchorDotEl = document.createElement('div');
        anchorDotEl.className = `callout-anchor-dot theme-${theme.id} ${editable ? 'is-editable' : ''}`;
        anchorDotEl.title = editable ? '按住可拖曳調整引線錨點位置' : '';
        anchorWrapEl.appendChild(anchorDotEl);

        const anchorMarker = new maplibregl.Marker({
            element: anchorWrapEl,
            anchor: 'center',
            draggable: Boolean(editable),
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        })
            .setLngLat([Number(callout.anchorLngLat[0]), Number(callout.anchorLngLat[1])])
            .addTo(map);

        if (editable) {
            anchorWrapEl.addEventListener('click', (ev) => ev.stopPropagation());
            anchorMarker.on('dragstart', () => {
                pushEditUndoSnapshot(route);
            });
            anchorMarker.on('drag', () => {
                const pos = anchorMarker.getLngLat();
                callout.anchorLngLat = [Number(pos.lng.toFixed(6)), Number(pos.lat.toFixed(6))];
                updateCalloutLeaderLines(route);
            });
            anchorMarker.on('dragend', () => {
                const pos = anchorMarker.getLngLat();
                callout.anchorLngLat = [Number(pos.lng.toFixed(6)), Number(pos.lat.toFixed(6))];
                updateCalloutLeaderLines(route);
            });
        }
        domMarkers.push(anchorMarker);

        // 2. 文字框本體 Marker（外層 .callout-box-marker 禁止設 transform）
        const boxMarkerEl = document.createElement('div');
        boxMarkerEl.className = 'callout-box-marker';
        if (!editable) {
            // 導航與重播模式下鎖定不可誤觸拖動，同時允許手指直接在上方滑動地圖
            boxMarkerEl.style.pointerEvents = 'none';
        }

        const cardEl = document.createElement('div');
        cardEl.className = `callout-box-card theme-${theme.id}`;
        cardEl.style.width = `${boxW}px`;
        cardEl.style.height = `${boxH}px`;

        if (editable) {
            boxMarkerEl.addEventListener('click', (ev) => ev.stopPropagation());

            // 頂部拖曳與樣式工具列（✥ 引線備忘）
            const headerEl = document.createElement('div');
            headerEl.className = 'callout-box-header';
            headerEl.title = '按住此處（或外框邊緣）拖曳移動文字框位置';

            const dragLabel = document.createElement('span');
            dragLabel.className = 'flex items-center gap-1 truncate select-none';
            dragLabel.innerHTML = '<span class="text-xs leading-none">✥</span><span>引線備忘</span>';

            const btnGroup = document.createElement('div');
            btnGroup.className = 'flex items-center gap-1 flex-shrink-0';

            // 樣式切換按鈕（黃底黑字 ➔ 紅框白底 ➔ 藍框白底）
            const styleBtn = document.createElement('button');
            styleBtn.type = 'button';
            styleBtn.className = 'px-1.5 py-0.5 rounded bg-black/10 hover:bg-black/20 text-[10px] font-black leading-none active:scale-90 transition-transform';
            styleBtn.textContent = theme.label;
            styleBtn.title = '切換框線與底色樣式（黃底黑字／紅框白底／藍框白底）';
            ['pointerdown', 'mousedown', 'touchstart'].forEach(evtName => {
                styleBtn.addEventListener(evtName, (ev) => ev.stopPropagation(), { passive: true });
            });
            styleBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                pushEditUndoSnapshot(route);
                const curIdx = CALLOUT_STYLE_THEMES.findIndex(t => t.id === callout.style);
                const nextTheme = CALLOUT_STYLE_THEMES[(curIdx + 1) % CALLOUT_STYLE_THEMES.length];
                callout.style = nextTheme.id;
                cardEl.className = `callout-box-card theme-${nextTheme.id}`;
                anchorDotEl.className = `callout-anchor-dot theme-${nextTheme.id} is-editable`;
                styleBtn.textContent = nextTheme.label;
                updateCalloutLeaderLines(route);
            });

            // 右上角刪除按鈕
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'w-4 h-4 rounded-full bg-red-600 hover:bg-red-700 text-white text-[10px] font-black flex items-center justify-center leading-none active:scale-90';
            delBtn.innerHTML = '✕';
            delBtn.title = '刪除此引線備忘框';
            ['pointerdown', 'mousedown', 'touchstart'].forEach(evtName => {
                delBtn.addEventListener(evtName, (ev) => ev.stopPropagation(), { passive: true });
            });
            delBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                pushEditUndoSnapshot(route);
                route.callouts.splice(cIdx, 1);
                vibrate(25);
                renderEditableRouteMarkers(route);
                const promptEl = document.getElementById('editPromptText');
                if (promptEl && editSubMode === 'callout') {
                    promptEl.innerText = '🗑️ 已刪除引線備忘框！可繼續點擊目標地點新增，或按「↩️ 上一步」復原';
                }
            });

            btnGroup.appendChild(styleBtn);
            btnGroup.appendChild(delBtn);
            headerEl.appendChild(dragLabel);
            headerEl.appendChild(btnGroup);
            cardEl.appendChild(headerEl);

            // 多行文字輸入框（解除事件攔截：pointer-events: auto、user-select: text，明確 stopPropagation + focus，絕不呼叫 preventDefault）
            const textareaEl = document.createElement('textarea');
            textareaEl.className = 'callout-box-textarea';
            textareaEl.style.pointerEvents = 'auto';
            textareaEl.style.userSelect = 'text';
            textareaEl.style.webkitUserSelect = 'text';
            textareaEl.placeholder = '輸入多行備忘細節...\n(如：巷窄倒車進入)';
            textareaEl.value = callout.text || '';

            let hasRecordedTextUndo = false;
            const syncTextareaValue = () => {
                if (!hasRecordedTextUndo) {
                    pushEditUndoSnapshot(route);
                    hasRecordedTextUndo = true;
                }
                callout.text = textareaEl.value;
            };

            textareaEl.oninput = syncTextareaValue;
            textareaEl.onchange = syncTextareaValue;
            textareaEl.addEventListener('input', syncTextareaValue);
            textareaEl.addEventListener('change', syncTextareaValue);

            textareaEl.addEventListener('focus', () => {
                hasRecordedTextUndo = false;
                boxMarkerEl.classList.add('is-editing-active');
            });
            textareaEl.addEventListener('blur', () => {
                callout.text = textareaEl.value;
                boxMarkerEl.classList.remove('is-editing-active');
            });

            // 點擊或觸控 <textarea> 時明確執行 e.stopPropagation() 與 textareaEl.focus()，絕不呼叫 e.preventDefault()
            const handleTextareaActivate = (ev) => {
                ev.stopPropagation();
                if (document.activeElement !== textareaEl) {
                    try { textareaEl.focus(); } catch (err) {}
                }
            };
            textareaEl.addEventListener('pointerdown', handleTextareaActivate);
            textareaEl.addEventListener('mousedown', handleTextareaActivate);
            textareaEl.addEventListener('touchstart', handleTextareaActivate, { passive: true });
            textareaEl.addEventListener('click', handleTextareaActivate);
            textareaEl.addEventListener('dblclick', (ev) => ev.stopPropagation());
            textareaEl.addEventListener('keydown', (ev) => ev.stopPropagation());
            cardEl.appendChild(textareaEl);

            // 右下角自由縮放手把 (Resize Handle)
            const resizeHandleEl = document.createElement('div');
            resizeHandleEl.className = 'callout-resize-handle';
            resizeHandleEl.title = '按住右下角拖曳調整文字框寬度與高度';
            cardEl.appendChild(resizeHandleEl);

            boxMarkerEl.appendChild(cardEl);

            const boxMarker = new maplibregl.Marker({
                element: boxMarkerEl,
                anchor: 'center',
                draggable: false,
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            })
                .setLngLat([Number(callout.boxLngLat[0]), Number(callout.boxLngLat[1])])
                .addTo(map);

            // --- 限制拖曳觸發區域：僅當按住頂部標題列（✥ 引線備忘）或外框邊緣 (cardEl border) 時才觸發拖曳移動文字框；點擊中間 <textarea> 一律為純文字輸入與選取模式 ---
            const startBoxDrag = (ev) => {
                if (ev.button !== undefined && ev.button !== 0) return;
                const target = ev.target;
                // 若點擊在 <textarea>、按鈕或右下角縮放手把上，一律不觸發拖曳
                if (
                    !target ||
                    target === textareaEl ||
                    textareaEl.contains(target) ||
                    target === resizeHandleEl ||
                    resizeHandleEl.contains(target) ||
                    (target.closest && target.closest('textarea, button, .callout-resize-handle'))
                ) {
                    return;
                }
                // 僅允許頂部標題列 (headerEl) 或外框邊緣 (target === cardEl) 觸發拖曳
                const isHeaderOrBorder = (target === cardEl || target === headerEl || headerEl.contains(target));
                if (!isHeaderOrBorder) return;

                ev.stopPropagation();
                ev.preventDefault();
                pushEditUndoSnapshot(route);
                boxMarkerEl.classList.add('is-editing-active');
                try { map.dragPan.disable(); } catch (err) {}

                const startClientX = ev.clientX;
                const startClientY = ev.clientY;
                const startScreenPt = map.project([Number(callout.boxLngLat[0]), Number(callout.boxLngLat[1])]);

                const onPointerMove = (moveEv) => {
                    const dx = moveEv.clientX - startClientX;
                    const dy = moveEv.clientY - startClientY;
                    const nextLngLat = map.unproject([startScreenPt.x + dx, startScreenPt.y + dy]);
                    callout.boxLngLat = [
                        Number(nextLngLat.lng.toFixed(6)),
                        Number(nextLngLat.lat.toFixed(6))
                    ];
                    boxMarker.setLngLat(callout.boxLngLat);
                    updateCalloutLeaderLines(route);
                };

                const onPointerUp = () => {
                    window.removeEventListener('pointermove', onPointerMove);
                    window.removeEventListener('pointerup', onPointerUp);
                    window.removeEventListener('pointercancel', onPointerUp);
                    boxMarkerEl.classList.remove('is-editing-active');
                    try { map.dragPan.enable(); } catch (err) {}
                    ensureEditorMapZoomEnabled();
                };

                window.addEventListener('pointermove', onPointerMove);
                window.addEventListener('pointerup', onPointerUp);
                window.addEventListener('pointercancel', onPointerUp);
            };

            cardEl.addEventListener('pointerdown', startBoxDrag);

            // --- 拖曳右下角縮放手把 (Resize Handle) 自由調整文字框 width 與 height ---
            resizeHandleEl.addEventListener('pointerdown', (ev) => {
                if (ev.button !== undefined && ev.button !== 0) return;
                ev.stopPropagation();
                ev.preventDefault();
                pushEditUndoSnapshot(route);
                boxMarkerEl.classList.add('is-editing-active');
                try { map.dragPan.disable(); } catch (err) {}

                const startX = ev.clientX;
                const startY = ev.clientY;
                const startW = Number(callout.width) || 156;
                const startH = Number(callout.height) || 84;

                const onResizeMove = (moveEv) => {
                    const nextW = Math.round(Math.min(Math.max(startW + (moveEv.clientX - startX), 105), 340));
                    const nextH = Math.round(Math.min(Math.max(startH + (moveEv.clientY - startY), 52), 260));
                    callout.width = nextW;
                    callout.height = nextH;
                    cardEl.style.width = `${nextW}px`;
                    cardEl.style.height = `${nextH}px`;
                };

                const onResizeUp = () => {
                    window.removeEventListener('pointermove', onResizeMove);
                    window.removeEventListener('pointerup', onResizeUp);
                    window.removeEventListener('pointercancel', onResizeUp);
                    boxMarkerEl.classList.remove('is-editing-active');
                    try { map.dragPan.enable(); } catch (err) {}
                    ensureEditorMapZoomEnabled();
                };

                window.addEventListener('pointermove', onResizeMove);
                window.addEventListener('pointerup', onResizeUp);
                window.addEventListener('pointercancel', onResizeUp);
            });

            domMarkers.push(boxMarker);

            if (autoFocusCalloutId && callout.id === autoFocusCalloutId) {
                setTimeout(() => {
                    try { textareaEl.focus(); } catch (e) {}
                }, 60);
            }
        } else {
            // 導航／重播／預覽唯讀模式（鎖定不可誤觸拖動或縮放）
            const textDiv = document.createElement('div');
            textDiv.className = 'callout-box-readonly-text';
            textDiv.textContent = (callout.text && callout.text.trim()) ? callout.text : '📌 備忘提醒';
            cardEl.appendChild(textDiv);
            boxMarkerEl.appendChild(cardEl);

            const boxMarker = new maplibregl.Marker({
                element: boxMarkerEl,
                anchor: 'center',
                draggable: false,
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            })
                .setLngLat([Number(callout.boxLngLat[0]), Number(callout.boxLngLat[1])])
                .addTo(map);
            domMarkers.push(boxMarker);
        }
    });
}

// 🔍 管理員待審路線「審核預覽／直接微調」專用暫存狀態（不寫入本機 savedRoutes，微調後可直接一鍵核准發布正式版）
let isReviewingPendingMode = false;
let reviewingPendingId = null;
let targetRouteId = null;
let reviewingPendingRoute = null;

function getActiveWorkingRoute() {
    if (isReviewingPendingMode && reviewingPendingRoute) {
        return reviewingPendingRoute;
    }
    return savedRoutes[selectedRouteIdx];
}

// ✍️ 手繪延伸／剪接狀態變數與 10 步復原堆疊
const MAX_EDIT_UNDO_STEPS = 10;
let freehandUndoStack = [];
let isFreehandDrawing = false;
let freehandStartIndex = -1;
let freehandStrokeCoords = [];
let freehandSpliceStartIdx = -1;
let freehandDraftCoords = [];

const modeMarkerBtn = document.getElementById('modeMarkerBtn');
const modePathBtn = document.getElementById('modePathBtn');
const modeFreehandBtn = document.getElementById('modeFreehandBtn');
const modeCalloutBtn = document.getElementById('modeCalloutBtn');
const modeBrushBtn = document.getElementById('modeBrushBtn');
const modeCustomPinBtn = document.getElementById('modeCustomPinBtn');
const modeTextLabelBtn = document.getElementById('modeTextLabelBtn');
const modeStickerBtn = document.getElementById('modeStickerBtn');
const brushAnnotationToolbar = document.getElementById('brushAnnotationToolbar');
const brushStrokeCountText = document.getElementById('brushStrokeCountText');
const btnBrushUndoStroke = document.getElementById('btnBrushUndoStroke');
const btnUndoFreehand = document.getElementById('btnUndoFreehand');
const undoStepCountBadge = document.getElementById('undoStepCountBadge');
const editorLiveDistText = document.getElementById('editorLiveDistText');
const editorLiveNodesText = document.getElementById('editorLiveNodesText');
const nodeTrimActionPanel = document.getElementById('nodeTrimActionPanel');
const selectedNodeInfoText = document.getElementById('selectedNodeInfoText');
const btnCloseNodeTrimPanel = document.getElementById('btnCloseNodeTrimPanel');
const btnDeleteSingleNode = document.getElementById('btnDeleteSingleNode');
const btnTrimBeforeNode = document.getElementById('btnTrimBeforeNode');
const btnTrimAfterNode = document.getElementById('btnTrimAfterNode');
const btnEditorZoomIn = document.getElementById('btnEditorZoomIn');
const btnEditorZoomOut = document.getElementById('btnEditorZoomOut');
const btnManualZoomIn = document.getElementById('btnManualZoomIn');
const btnManualZoomOut = document.getElementById('btnManualZoomOut');
const pendingReviewBanner = document.getElementById('pendingReviewBanner');
const pendingReviewRouteTitle = document.getElementById('pendingReviewRouteTitle');
const pendingReviewMetaText = document.getElementById('pendingReviewMetaText');
const btnExitPendingReview = document.getElementById('btnExitPendingReview');
const normalEditActionRow = document.getElementById('normalEditActionRow');
const pendingReviewActionRow = document.getElementById('pendingReviewActionRow');
const btnApproveAndPublishReview = document.getElementById('btnApproveAndPublishReview');
const btnRejectAndDeleteReview = document.getElementById('btnRejectAndDeleteReview');

function ensureEditorMapZoomEnabled() {
    try { map.touchZoomRotate.enable(); } catch (e) {}
    try { map.scrollZoom.enable(); } catch (e) {}
    try { map.doubleClickZoom.enable(); } catch (e) {}
    try {
        const containerEl = map.getCanvasContainer?.();
        const canvasEl = map.getCanvas?.();
        if (containerEl) containerEl.style.touchAction = 'none';
        if (canvasEl) canvasEl.style.touchAction = 'none';
    } catch (e) {}
    if ((isManualDrawingMode && manualDrawToolMode === 'freehand') || (isEditingMode && (editSubMode === 'freehand' || editSubMode === 'brush'))) {
        // 手繪／畫筆記號模式下停用雙指垂直傾斜 (touchPitch)，避免 MapLibre HandlerManager 因 touchPitch 啟動而 reset 中斷 touchPan 雙指平移
        try { map.touchPitch?.disable(); } catch (e) {}
    }
}

function restoreDefaultMapGestures() {
    try { map.dragPan.enable(); } catch (e) {}
    try { map.touchZoomRotate.enable(); } catch (e) {}
    try { map.touchPitch?.enable(); } catch (e) {}
    try { map.scrollZoom.enable(); } catch (e) {}
    try { map.doubleClickZoom.enable(); } catch (e) {}
    try { map.dragRotate.enable(); } catch (e) {}
}

if (btnEditorZoomIn) btnEditorZoomIn.onclick = () => { ensureEditorMapZoomEnabled(); map.zoomIn({ duration: 220 }); };
if (btnEditorZoomOut) btnEditorZoomOut.onclick = () => { ensureEditorMapZoomEnabled(); map.zoomOut({ duration: 220 }); };
if (btnManualZoomIn) btnManualZoomIn.onclick = () => { ensureEditorMapZoomEnabled(); map.zoomIn({ duration: 220 }); };
if (btnManualZoomOut) btnManualZoomOut.onclick = () => { ensureEditorMapZoomEnabled(); map.zoomOut({ duration: 220 }); };

function clearPathEditMarkers() {
    pathEditMarkers.forEach(m => {
        try { m.remove(); } catch (e) {}
    });
    pathEditMarkers = [];
}

function ensureFreehandTempLayer() {
    if (!map) return false;
    try {
        if (!map.getStyle()) return false;
    } catch (e) {
        return false;
    }
    try {
        if (!map.getSource('freehand-temp-source')) {
            map.addSource('freehand-temp-source', { type: 'geojson', data: emptyGeoJSON() });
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
        return true;
    } catch (e) {
        return false;
    }
}

function updateFreehandTempLayer(coords) {
    if (!map) return;
    const isClearing = (!Array.isArray(coords) || coords.length < 2);
    if (isClearing) {
        try {
            const src = map.getSource('freehand-temp-source');
            if (src) {
                src.setData(emptyGeoJSON());
                if (typeof map.triggerRepaint === 'function') map.triggerRepaint();
            }
        } catch (e) {}
        return;
    }
    if (!ensureFreehandTempLayer()) return;
    try {
        map.getSource('freehand-temp-source')?.setData({
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: coords }
            }]
        });
    } catch (e) {}
}

function cancelActiveFreehandStroke(clearSpliceDraft = false) {
    isFreehandDrawing = false;
    freehandStartIndex = -1;
    freehandStrokeCoords = [];
    if (clearSpliceDraft) {
        freehandSpliceStartIdx = -1;
        freehandDraftCoords = [];
    }
    updateFreehandTempLayer(freehandDraftCoords.length >= 2 ? freehandDraftCoords : []);
    if (isEditingMode && editSubMode === 'freehand') {
        try { map.dragPan.disable(); } catch (e) {}
    } else {
        try { map.dragPan.enable(); } catch (e) {}
    }
    ensureEditorMapZoomEnabled();
}

function pushEditUndoSnapshot(route) {
    if (!route || !Array.isArray(route.points)) return;
    freehandUndoStack.push({
        points: JSON.parse(JSON.stringify(route.points)),
        events: JSON.parse(JSON.stringify(route.events || [])),
        callouts: JSON.parse(JSON.stringify(route.callouts || [])),
        brushStrokes: JSON.parse(JSON.stringify(route.brushStrokes || [])),
        customPins: JSON.parse(JSON.stringify(route.customPins || [])),
        stickers: JSON.parse(JSON.stringify(route.stickers || [])),
        textLabels: JSON.parse(JSON.stringify(route.textLabels || [])),
        daySegments: JSON.parse(JSON.stringify(route.daySegments || [])),
        autoChainConfig: route.autoChainConfig ? JSON.parse(JSON.stringify(route.autoChainConfig)) : null,
        selectedEditNodeIdx,
        freehandSpliceStartIdx
    });
    if (freehandUndoStack.length > MAX_EDIT_UNDO_STEPS) {
        freehandUndoStack.shift();
    }
    updateUndoFreehandBtnUI();
}

function updateUndoFreehandBtnUI() {
    if (!btnUndoFreehand) return;
    const count = freehandUndoStack.length;
    btnUndoFreehand.disabled = (count === 0);
    if (undoStepCountBadge) {
        if (count > 0) {
            undoStepCountBadge.textContent = String(count);
            undoStepCountBadge.classList.remove('hidden');
        } else {
            undoStepCountBadge.classList.add('hidden');
        }
    }
}

function updateEditorLiveStatsUI(route) {
    if (!route || !Array.isArray(route.points)) return;
    let totalKm = 0;
    for (let i = 1; i < route.points.length; i++) {
        if (route.points[i].isSegmentStart) continue;
        totalKm += getDistanceKm(
            route.points[i - 1].lng,
            route.points[i - 1].lat,
            route.points[i].lng,
            route.points[i].lat
        );
    }
    route.distance = totalKm.toFixed(2);
    if (editorLiveDistText) editorLiveDistText.textContent = route.distance;
    if (editorLiveNodesText) editorLiveNodesText.textContent = String(route.points.length);
    const detailDistEl = document.getElementById('detailDist');
    if (detailDistEl) detailDistEl.innerText = `${route.distance} km`;
}

let activeNodeTrimBubbleMarker = null;
let activeNodeTrimBubblePlacedBelow = false;
let isNodeTrimDrawerExpanded = false;

function removeActiveNodeTrimBubble() {
    if (activeNodeTrimBubbleMarker) {
        try { activeNodeTrimBubbleMarker.remove(); } catch (e) {}
        activeNodeTrimBubbleMarker = null;
    }
}

function updateNodeTrimPanelUI(route) {
    removeActiveNodeTrimBubble();
    if (!isEditingMode || editSubMode !== 'path' || !route || !Array.isArray(route.points) || selectedEditNodeIdx < 0 || selectedEditNodeIdx >= route.points.length) {
        isNodeTrimDrawerExpanded = false;
        return;
    }

    const pt = route.points[selectedEditNodeIdx];
    if (!pt || typeof pt.lng !== 'number' || typeof pt.lat !== 'number') return;

    const visualPts = computeVisualRightOffsetCoords(route.points);
    const vPt = visualPts[selectedEditNodeIdx] || pt;

    // 判斷節點是否靠近螢幕上緣（y < 140px 時自動改為彈出在節點正下方）
    let placeBelow = false;
    try {
        const screenPt = map.project([vPt.lng, vPt.lat]);
        if (screenPt && screenPt.y < 140) {
            placeBelow = true;
        }
    } catch (e) {}
    activeNodeTrimBubblePlacedBelow = placeBelow;

    const wrapperEl = document.createElement('div');
    wrapperEl.className = 'node-trim-bubble-wrapper';

    const arrowEl = document.createElement('div');
    arrowEl.className = placeBelow ? 'node-trim-bubble-arrow-up' : 'node-trim-bubble-arrow-down';

    // 阻止氣泡點擊穿透至底層地圖
    ['click', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown'].forEach(evtName => {
        wrapperEl.addEventListener(evtName, (ev) => ev.stopPropagation());
    });

    if (!isNodeTrimDrawerExpanded) {
        // 1. 預設收合為迷你小膠囊抽屜鈕（例如：✂️ #89 ▸），完全不遮擋周圍路線視野
        const miniBtn = document.createElement('button');
        miniBtn.type = 'button';
        miniBtn.className = 'node-trim-mini-pill';
        miniBtn.title = '點擊展開節點修剪抽屜';
        miniBtn.innerHTML = `<span>✂️ #${selectedEditNodeIdx + 1}</span><span class="text-amber-400 text-[10px] ml-0.5">▸</span>`;
        miniBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            isNodeTrimDrawerExpanded = true;
            vibrate(15);
            const curRoute = getActiveWorkingRoute();
            updateNodeTrimPanelUI(curRoute);
        });

        if (placeBelow) {
            wrapperEl.appendChild(arrowEl);
            wrapperEl.appendChild(miniBtn);
        } else {
            wrapperEl.appendChild(miniBtn);
            wrapperEl.appendChild(arrowEl);
        }
    } else {
        // 2. 點擊小膠囊後才向旁滑開展開完整的修剪抽屜（🗑️ 刪點 ｜ ✂️ 刪前 ｜ ✂️ 刪後 ｜ ◂ 收合）
        const cardEl = document.createElement('div');
        cardEl.className = 'node-trim-bubble-card';
        cardEl.innerHTML = `
            <span class="text-amber-300 font-black text-[11px] px-1.5 select-none">#${selectedEditNodeIdx + 1}</span>
            <span class="text-slate-500 text-[10px] select-none">｜</span>
            <button type="button" data-trim-act="delete" class="text-white hover:text-amber-200 active:scale-95 font-black text-[11px] px-1.5 py-0.5 rounded-full bg-amber-600/85 hover:bg-amber-600 transition-all">🗑️ 刪點</button>
            <span class="text-slate-500 text-[10px] select-none">｜</span>
            <button type="button" data-trim-act="before" class="text-white hover:text-rose-200 active:scale-95 font-black text-[11px] px-1.5 py-0.5 rounded-full bg-rose-600/85 hover:bg-rose-600 transition-all">✂️ 刪前</button>
            <span class="text-slate-500 text-[10px] select-none">｜</span>
            <button type="button" data-trim-act="after" class="text-white hover:text-rose-200 active:scale-95 font-black text-[11px] px-1.5 py-0.5 rounded-full bg-rose-600/85 hover:bg-rose-600 transition-all">✂️ 刪後</button>
            <span class="text-slate-500 text-[10px] select-none">｜</span>
            <button type="button" data-trim-act="collapse" class="text-amber-200 hover:text-white active:scale-95 font-black text-[11px] px-1.5 py-0.5 rounded-full bg-slate-700/90 hover:bg-slate-600 flex items-center justify-center transition-all" title="收合回迷你小膠囊">◂ 收合</button>
        `;

        if (placeBelow) {
            wrapperEl.appendChild(arrowEl);
            wrapperEl.appendChild(cardEl);
        } else {
            wrapperEl.appendChild(cardEl);
            wrapperEl.appendChild(arrowEl);
        }

        cardEl.querySelector('[data-trim-act="delete"]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            isNodeTrimDrawerExpanded = false;
            executeDeleteSingleSelectedNode();
        });
        cardEl.querySelector('[data-trim-act="before"]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            isNodeTrimDrawerExpanded = false;
            executeTrimBeforeSelectedNode();
        });
        cardEl.querySelector('[data-trim-act="after"]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            isNodeTrimDrawerExpanded = false;
            executeTrimAfterSelectedNode();
        });
        cardEl.querySelector('[data-trim-act="collapse"]')?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            isNodeTrimDrawerExpanded = false;
            vibrate(10);
            const curRoute = getActiveWorkingRoute();
            updateNodeTrimPanelUI(curRoute);
        });
    }

    activeNodeTrimBubbleMarker = new maplibregl.Marker({
        element: wrapperEl,
        anchor: placeBelow ? 'top' : 'bottom',
        offset: placeBelow ? [0, 12] : [0, -12],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    })
        .setLngLat([vPt.lng, vPt.lat])
        .addTo(map);
}

// 當鏡頭移動結束後，若選取節點靠近螢幕頂部狀態改變，自動翻轉氣泡上下方向
map.on('moveend', () => {
    if (!activeNodeTrimBubbleMarker || !isEditingMode || editSubMode !== 'path') return;
    const route = getActiveWorkingRoute();
    if (!route || !Array.isArray(route.points) || selectedEditNodeIdx < 0 || selectedEditNodeIdx >= route.points.length) return;
    const pt = route.points[selectedEditNodeIdx];
    if (!pt) return;
    try {
        const screenPt = map.project([pt.lng, pt.lat]);
        const shouldPlaceBelow = Boolean(screenPt && screenPt.y < 140);
        if (shouldPlaceBelow !== activeNodeTrimBubblePlacedBelow) {
            updateNodeTrimPanelUI(route);
        }
    } catch (e) {}
});

// 重新計算路線總距離、每個軌跡點的車頭角 bearing，並重新綁定所有語音標記點與時刻站牌的路徑索引 ptIdx
// 若 dropTrimmedOutliers = true（例如修剪頭尾後），自動剔除距離剩餘路線超過 55 公尺的已裁切區段標記點
function syncRouteMarkersAndIndicesAfterSpline(route, preservedStops = null, dropTrimmedOutliers = false) {
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;
    const pts = route.points;

    // 若未傳入 preservedStops，自動由現有 points 收集（保留原始進度比例供雙向重疊路段防誤吸）
    const stopsToRestore = Array.isArray(preservedStops)
        ? preservedStops
        : pts.reduce((acc, p, idx) => {
            if (p && p.is_stop) {
                acc.push({
                    lng: p.lng,
                    lat: p.lat,
                    stop_name: p.stop_name,
                    scheduled_time: p.scheduled_time,
                    _origProgressRatio: (typeof p._origProgressRatio === 'number' && Number.isFinite(p._origProgressRatio))
                        ? p._origProgressRatio
                        : (idx / Math.max(1, pts.length - 1))
                });
            }
            return acc;
        }, []);

    // 1. 重新計算每個點的 bearing、遞增時間戳記與總距離 (km)
    let curTime = pts[0].time || Date.now();
    let totalDistKm = 0;
    for (let i = 0; i < pts.length; i++) {
        const isMusic = Boolean(pts[i].musicActive !== undefined ? pts[i].musicActive : pts[i].music);
        pts[i].musicActive = isMusic;
        pts[i].music = isMusic;
        if (i > 0) {
            if (pts[i].isSegmentStart) {
                if (i + 1 < pts.length && !pts[i + 1].isSegmentStart) {
                    pts[i].bearing = getBearing(pts[i].lng, pts[i].lat, pts[i + 1].lng, pts[i + 1].lat);
                } else {
                    pts[i].bearing = pts[i - 1].bearing || 0;
                }
                curTime += 400;
                pts[i].time = curTime;
                continue;
            }
            const prev = pts[i - 1];
            const dKm = getDistanceKm(prev.lng, prev.lat, pts[i].lng, pts[i].lat);
            totalDistKm += dKm;
            if (dKm * 1000 > 0.05) {
                pts[i].bearing = getBearing(prev.lng, prev.lat, pts[i].lng, pts[i].lat);
            } else {
                pts[i].bearing = prev.bearing || 0;
            }
            curTime += Math.max(400, Math.round((dKm / 20) * 3600 * 1000));
            pts[i].time = curTime;
        }
    }
    if (pts.length >= 2) {
        pts[0].bearing = pts[1].bearing || 0;
    }
    route.distance = totalDistKm.toFixed(2);

    // 2. 重新匹配時刻站牌 (is_stop) 至最近的路線節點（優先精準座標配對，次採相對進度加權防對向誤吸）
    pts.forEach(p => {
        delete p.is_stop;
        delete p.stop_name;
        delete p.scheduled_time;
        delete p._origProgressRatio;
    });
    if (stopsToRestore.length > 0) {
        stopsToRestore.forEach(st => {
            const stRatio = (typeof st._origProgressRatio === 'number' && Number.isFinite(st._origProgressRatio))
                ? st._origProgressRatio
                : null;
            const snapped = findNearestRoutePointIndexForReminder(pts, st.lng, st.lat, -1, stRatio);
            if (!snapped) return;
            if (dropTrimmedOutliers && snapped.distMeters > 55) return;
            const bestIdx = snapped.idx;
            pts[bestIdx].is_stop = true;
            pts[bestIdx].stop_name = st.stop_name;
            pts[bestIdx].scheduled_time = st.scheduled_time;
            if (stRatio !== null) {
                pts[bestIdx]._origProgressRatio = stRatio;
            }
        });
    }

    // 3. 重新匹配黃色提醒點 (alert) 的最近路線點索引（優先精準座標 0 誤差配對，次採相對進度加權防對向誤吸）
    const updatedAlerts = [];
    (route.events || []).forEach(ev => {
        if (!ev || ev.type !== 'alert') return;
        const prevIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < pts.length)
            ? ev.pointIndex
            : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < pts.length) ? ev.ptIdx : -1);
        const origLng = Number(ev.lng);
        const origLat = Number(ev.lat);
        const targetLng = Number.isFinite(origLng) ? origLng : (prevIdx >= 0 ? pts[prevIdx].lng : NaN);
        const targetLat = Number.isFinite(origLat) ? origLat : (prevIdx >= 0 ? pts[prevIdx].lat : NaN);
        if (!Number.isFinite(targetLng) || !Number.isFinite(targetLat)) return;
        const preferredRatio = (typeof ev._origProgressRatio === 'number' && Number.isFinite(ev._origProgressRatio))
            ? ev._origProgressRatio
            : (prevIdx >= 0 ? (prevIdx / Math.max(1, pts.length - 1)) : null);
        const snapped = findNearestRoutePointIndexForReminder(pts, targetLng, targetLat, -1, preferredRatio);
        if (!snapped) return;
        if (dropTrimmedOutliers && snapped.distMeters > 55) return;
        const bestIdx = snapped.idx;
        const nextEv = {
            ...ev,
            lng: pts[bestIdx].lng,
            lat: pts[bestIdx].lat,
            ptIdx: bestIdx,
            pointIndex: bestIdx,
            bearing: pts[bestIdx].bearing || 0
        };
        if (preferredRatio !== null) {
            nextEv._origProgressRatio = preferredRatio;
        }
        updatedAlerts.push(nextEv);
    });

    const rebuiltMusicEvents = [];
    let currentMusic = Boolean(pts[0].musicActive);
    if (currentMusic) {
        rebuiltMusicEvents.push({
            type: 'on',
            lng: pts[0].lng,
            lat: pts[0].lat,
            ptIdx: 0,
            pointIndex: 0,
            bearing: pts[0].bearing || 0
        });
    }
    for (let i = 1; i < pts.length; i++) {
        const m = Boolean(pts[i].musicActive);
        if (m !== currentMusic) {
            currentMusic = m;
            rebuiltMusicEvents.push({
                type: currentMusic ? 'on' : 'off',
                lng: pts[i].lng,
                lat: pts[i].lat,
                ptIdx: i,
                pointIndex: i,
                bearing: pts[i].bearing || 0
            });
        }
    }

    route.events = [...rebuiltMusicEvents, ...updatedAlerts];
    updateEditorLiveStatsUI(route);
}

// 萃取路線上的關鍵轉折節點索引（讓密集的 GPS 軌跡也能清爽顯示可拖曳關鍵點與「+ 虛擬中點」）
function computeRouteKeyNodeIndices(pts) {
    if (!Array.isArray(pts) || pts.length === 0) return [];
    const n = pts.length;
    if (n <= 45) {
        return pts.map((_, i) => i);
    }

    const keySet = new Set([0, n - 1]);
    if (selectedEditNodeIdx >= 0 && selectedEditNodeIdx < n) {
        keySet.add(selectedEditNodeIdx);
    }
    if (freehandSpliceStartIdx >= 0 && freehandSpliceStartIdx < n) {
        keySet.add(freehandSpliceStartIdx);
    }

    const stepStride = Math.max(2, Math.floor(n / 36));
    let lastAddedIdx = 0;

    for (let i = 1; i < n - 1; i++) {
        const p = pts[i];
        if (p.isSegmentStart) {
            keySet.add(Math.max(0, i - 1));
            keySet.add(i);
            lastAddedIdx = i;
            continue;
        }
        if (p.isKeyNode || p.is_stop) {
            keySet.add(i);
            lastAddedIdx = i;
            continue;
        }
        // 轉角變化明顯處自動保留為關鍵節點
        const prev = pts[Math.max(0, i - 2)];
        const next = pts[Math.min(n - 1, i + 2)];
        const b1 = getBearing(prev.lng, prev.lat, p.lng, p.lat);
        const b2 = getBearing(p.lng, p.lat, next.lng, next.lat);
        const angleDiff = getAngleDiff(b1, b2);
        if (angleDiff >= 18 && (i - lastAddedIdx >= 2)) {
            keySet.add(i);
            lastAddedIdx = i;
            continue;
        }
        if (i - lastAddedIdx >= stepStride) {
            keySet.add(i);
            lastAddedIdx = i;
        }
    }

    return Array.from(keySet).sort((a, b) => a - b);
}

// ==========================================
// 🧲 路線編輯器：嚴格區間鎖定（僅修改 i-1 → i → i+1）＋ 道路自動貼合（OSRM）即時開關 ＋ 原始經緯度標記保護
// ==========================================
const STORAGE_KEY_EDITOR_AUTO_SNAP_ROAD = 'yingge_editor_auto_snap_road_v1';
let editorAutoSnapRoad = false; // 預設「純手動（不貼路）」，拖曳／新增／刪除節點絕不自動觸發局部 OSRM 貼路，方便直接拉出精準直角或折線
let editorLocalSnapRequestSeq = 0;

function syncEditorAutoSnapRoadUI() {
    const btn = document.getElementById('btnEditorAutoSnapRoad');
    const hintEl = document.getElementById('editorSnapHintText');
    if (btn) {
        if (editorAutoSnapRoad) {
            btn.textContent = '🧲 局部貼路：開';
            btn.className = 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap flex-shrink-0 border bg-amber-500 hover:bg-amber-600 text-white border-amber-600';
        } else {
            btn.textContent = '📐 純手動（不貼路）';
            btn.className = 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap flex-shrink-0 border bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700';
        }
    }
    if (hintEl) {
        hintEl.textContent = editorAutoSnapRoad
            ? '🧲 局部貼路（僅鎖定前後相鄰段 i-1→i→i+1）'
            : '📐 純手動直線拉點（可直接拉出直角／折線）';
    }
}

document.getElementById('btnEditorAutoSnapRoad')?.addEventListener('click', (e) => {
    e.stopPropagation();
    editorAutoSnapRoad = !editorAutoSnapRoad;
    // 切換至純手動（不貼路）時立即中止任何進行中的非同步局部貼路請求，防止延遲回寫干擾拉點
    if (!editorAutoSnapRoad) {
        editorLocalSnapRequestSeq++;
    }
    try {
        localStorage.setItem(STORAGE_KEY_EDITOR_AUTO_SNAP_ROAD, editorAutoSnapRoad ? 'true' : 'false');
    } catch (err) {}
    syncEditorAutoSnapRoadUI();
    try { vibrate(20); } catch (err) {}
    const promptEl = document.getElementById('editPromptText');
    if (promptEl && isEditingMode && editSubMode === 'path') {
        promptEl.innerText = editorAutoSnapRoad
            ? '🧲 已開啟局部貼路（拖曳或刪點僅局部貼齊前後相鄰段，其餘路段完全凍結）'
            : '📐 已切換「純手動（不貼路）」（拖曳／新增／刪點不觸發貼路重算，可直接拉出直角或折線）';
    }
});
syncEditorAutoSnapRoadUI();

// ==========================================
// 📅 單一路線支線星期排程（daySegments）：預覽模擬星期列 ＋ 編輯器 2 點框選與規則管理
// ==========================================
let daySegmentPickState = { active: false, step: 0, startIdx: -1 };
let editorDaySegmentsModalEl = null;

function renderDetailDayScheduleBar(route) {
    const barEl = document.getElementById('detailDayScheduleBar');
    const summaryEl = document.getElementById('detailDayScheduleSummary');
    const btnsEl = document.getElementById('detailDayScheduleBtns');
    if (!barEl || !summaryEl || !btnsEl) return;

    const segs = (route && typeof normalizeRouteDaySegments === 'function')
        ? normalizeRouteDaySegments(route.daySegments, route.points?.length)
        : [];
    if (segs.length === 0) {
        barEl.classList.add('hidden');
        btnsEl.innerHTML = '';
        return;
    }

    barEl.classList.remove('hidden');
    const effectiveDay = typeof getEffectiveRouteWeekday === 'function' ? getEffectiveRouteWeekday() : new Date().getDay();
    const isSimulated = typeof window.activeRoutePreviewWeekday === 'number';
    const dayZh = typeof getWeekdayLabelZh === 'function' ? getWeekdayLabelZh(effectiveDay) : '';
    const inactiveCount = segs.filter(s => !s.days.includes(effectiveDay)).length;
    const prefix = isSimulated ? `模擬週${dayZh}` : `今日週${dayZh}`;
    summaryEl.textContent = inactiveCount > 0
        ? `📅 ${prefix} · 免進 ${inactiveCount} 條支線（灰色虛線）`
        : `📅 ${prefix} · 全線 ${segs.length} 條支線皆執行`;

    btnsEl.innerHTML = '';
    const options = [
        { val: null, label: '今日' },
        { val: 1, label: '一' },
        { val: 2, label: '二' },
        { val: 3, label: '三' },
        { val: 4, label: '四' },
        { val: 5, label: '五' },
        { val: 6, label: '六' },
        { val: 0, label: '日' }
    ];
    options.forEach(opt => {
        const isActive = (opt.val === null && window.activeRoutePreviewWeekday === null)
            || (opt.val !== null && window.activeRoutePreviewWeekday === opt.val);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isActive
            ? 'py-0.5 rounded-lg text-[10px] font-black bg-indigo-600 text-white shadow-sm active:scale-95 transition-all'
            : 'py-0.5 rounded-lg text-[10px] font-extrabold bg-white hover:bg-indigo-50 text-slate-600 border border-slate-200 active:scale-95 transition-all';
        btn.textContent = opt.label;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            window.activeRoutePreviewWeekday = opt.val;
            renderDetailDayScheduleBar(route);
            if (typeof renderDetailAutoChainBar === 'function') renderDetailAutoChainBar(route);
            updateRouteLayers(route.points, 0);
        });
        btnsEl.appendChild(btn);
    });
}

function syncEditorDayScheduleBtnUI() {
    const btn = document.getElementById('btnEditorDaySchedule');
    if (!btn) return;
    const route = typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null;
    const count = (route && Array.isArray(route.daySegments)) ? route.daySegments.length : 0;
    if (daySegmentPickState.active) {
        btn.textContent = '✕ 取消框選';
        btn.className = 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap border bg-rose-600 text-white border-rose-700';
    } else {
        btn.textContent = count > 0 ? `📅 支線星期 (${count})` : '📅 支線星期';
        btn.className = count > 0
            ? 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap border bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-700'
            : 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap border bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-300';
    }
}

function cancelEditorDaySegmentPick() {
    if (!daySegmentPickState.active) return;
    daySegmentPickState = { active: false, step: 0, startIdx: -1 };
    syncEditorDayScheduleBtnUI();
    const promptEl = document.getElementById('editPromptText');
    if (promptEl && isEditingMode && editSubMode === 'path') {
        promptEl.innerText = '🖐️ 按住節點可拖曳微調，點擊「+」插入轉折點，點擊節點可刪除或修剪頭尾';
    }
}

function handleEditorDaySegmentNodeTap(route, ptIdx) {
    if (!daySegmentPickState.active || !route || !Array.isArray(route.points)) return false;
    const promptEl = document.getElementById('editPromptText');
    if (daySegmentPickState.step === 1) {
        daySegmentPickState.startIdx = ptIdx;
        daySegmentPickState.step = 2;
        selectedEditNodeIdx = ptIdx;
        renderPathEditNodes(route);
        try { vibrate(25); } catch (_) {}
        if (promptEl) {
            promptEl.innerText = `📅 步驟 2/2：已選進入點 #${ptIdx + 1}，請點擊該支線的「離開點」節點`;
        }
        return true;
    }
    if (daySegmentPickState.step === 2) {
        let s = daySegmentPickState.startIdx;
        let e = ptIdx;
        if (s === e) {
            if (promptEl) promptEl.innerText = '⚠️ 進入點與離開點不可為同一節點，請另選離開點';
            return true;
        }
        if (s > e) { const tmp = s; s = e; e = tmp; }
        daySegmentPickState = { active: false, step: 0, startIdx: -1 };
        syncEditorDayScheduleBtnUI();
        try { vibrate([25, 30, 25]); } catch (_) {}
        openEditorDaySegmentsModal({ mode: 'edit', editingId: null, startIdx: s, endIdx: e, days: [1, 2, 3, 4, 5, 6, 0], label: '' });
        return true;
    }
    return false;
}

function openEditorDaySegmentsModal(initialState = { mode: 'list' }) {
    const route = typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null;
    if (!isEditingMode || !route || !Array.isArray(route.points)) return;
    if (!Array.isArray(route.daySegments)) route.daySegments = [];

    if (!editorDaySegmentsModalEl) {
        editorDaySegmentsModalEl = document.createElement('div');
        editorDaySegmentsModalEl.id = 'editorDaySegmentsModal';
        editorDaySegmentsModalEl.className = 'hidden fixed inset-0 bg-black/70 flex items-center justify-center p-4 pointer-events-auto';
        editorDaySegmentsModalEl.style.zIndex = '100009';
        document.body.appendChild(editorDaySegmentsModalEl);
        editorDaySegmentsModalEl.addEventListener('click', (e) => {
            if (e.target === editorDaySegmentsModalEl) {
                editorDaySegmentsModalEl.classList.add('hidden');
            }
        });
    }

    const closeModal = () => editorDaySegmentsModalEl.classList.add('hidden');

    if (initialState.mode === 'edit') {
        const { editingId, startIdx, endIdx, days, label } = initialState;
        const checkedSet = new Set(Array.isArray(days) ? days : [1, 2, 3, 4, 5, 6, 0]);
        const weekdayOrder = [
            { d: 1, t: '一' }, { d: 2, t: '二' }, { d: 3, t: '三' },
            { d: 4, t: '四' }, { d: 5, t: '五' }, { d: 6, t: '六' }, { d: 0, t: '日' }
        ];
        editorDaySegmentsModalEl.innerHTML = `
            <div class="bg-white w-full max-w-sm rounded-3xl p-5 shadow-2xl border-2 border-indigo-300 flex flex-col gap-3.5">
                <div class="flex items-center justify-between">
                    <div>
                        <h3 class="text-base font-black text-indigo-900">📅 設定支線執行星期</h3>
                        <p class="text-[11px] font-bold text-gray-500 mt-0.5">框選區段：節點 #${startIdx + 1} ～ #${endIdx + 1}</p>
                    </div>
                    <button type="button" id="btnCloseDaySegModal" class="w-8 h-8 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div>
                    <label class="text-xs font-extrabold text-gray-700 block mb-1.5">勾選此支線「需進入清運」的星期（預設全選）</label>
                    <div class="grid grid-cols-7 gap-1">
                        ${weekdayOrder.map(w => `
                            <label class="flex flex-col items-center gap-1 py-2 rounded-xl border-2 border-gray-200 cursor-pointer has-[:checked]:border-indigo-500 has-[:checked]:bg-indigo-50">
                                <span class="text-xs font-black text-gray-800">${w.t}</span>
                                <input type="checkbox" data-day-num="${w.d}" ${checkedSet.has(w.d) ? 'checked' : ''} class="w-4 h-4 accent-indigo-600">
                            </label>
                        `).join('')}
                    </div>
                </div>
                <div>
                    <label for="daySegLabelInput" class="text-xs font-extrabold text-gray-700 block mb-1">支線名稱（選填，語音防誤入會唸出）</label>
                    <input id="daySegLabelInput" type="text" maxlength="24" placeholder="例如：禮拜一五巷、文化路二四六巷"
                        value="${String(label || '').replace(/"/g, '&quot;')}"
                        class="w-full px-3 py-2 rounded-xl border-2 border-gray-200 focus:border-indigo-500 text-xs font-black text-gray-900 outline-none">
                </div>
                <div class="grid grid-cols-2 gap-2 pt-1">
                    <button type="button" id="btnCancelDaySegEdit" class="py-2.5 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-extrabold text-xs">返回</button>
                    <button type="button" id="btnSaveDaySegEdit" class="py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-md">💾 儲存支線規則</button>
                </div>
            </div>
        `;
        editorDaySegmentsModalEl.querySelector('#btnCloseDaySegModal')?.addEventListener('click', closeModal);
        editorDaySegmentsModalEl.querySelector('#btnCancelDaySegEdit')?.addEventListener('click', () => openEditorDaySegmentsModal({ mode: 'list' }));
        editorDaySegmentsModalEl.querySelector('#btnSaveDaySegEdit')?.addEventListener('click', () => {
            const selectedDays = [];
            editorDaySegmentsModalEl.querySelectorAll('input[data-day-num]:checked').forEach(cb => {
                selectedDays.push(Number(cb.dataset.dayNum));
            });
            const labelVal = String(editorDaySegmentsModalEl.querySelector('#daySegLabelInput')?.value || '').trim();
            pushEditUndoSnapshot(route);
            if (!Array.isArray(route.daySegments)) route.daySegments = [];
            if (editingId) {
                const idx = route.daySegments.findIndex(s => s.id === editingId);
                if (idx >= 0) {
                    route.daySegments[idx] = { ...route.daySegments[idx], startIdx, endIdx, days: selectedDays, label: labelVal };
                }
            } else {
                route.daySegments.push({
                    id: `dseg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    startIdx,
                    endIdx,
                    days: selectedDays,
                    label: labelVal
                });
            }
            syncEditorDayScheduleBtnUI();
            const promptEl = document.getElementById('editPromptText');
            if (promptEl) {
                const daysText = typeof formatDaySegmentDaysZh === 'function' ? formatDaySegmentDaysZh(selectedDays) : '';
                promptEl.innerText = `📅 已儲存支線規則「${labelVal || `週${daysText}支線`}」（節點 #${startIdx + 1}～#${endIdx + 1}，週${daysText}）`;
            }
            openEditorDaySegmentsModal({ mode: 'list' });
        });
        editorDaySegmentsModalEl.classList.remove('hidden');
        return;
    }

    // 清單模式：檢視、修改、刪除已設定的支線星期區段，或啟動 2 點框選新支線
    const segs = typeof normalizeRouteDaySegments === 'function'
        ? normalizeRouteDaySegments(route.daySegments, route.points.length)
        : [];
    route.daySegments = segs;

    editorDaySegmentsModalEl.innerHTML = `
        <div class="bg-white w-full max-w-sm rounded-3xl p-5 shadow-2xl border-2 border-indigo-300 flex flex-col gap-3 max-h-[85vh] overflow-y-auto">
            <div class="flex items-center justify-between">
                <div>
                    <h3 class="text-base font-black text-indigo-900">📅 支線星期排程</h3>
                    <p class="text-[11px] font-bold text-gray-500 mt-0.5">非當日支線於導航時自動淡化跳過並語音提醒直行</p>
                </div>
                <button type="button" id="btnCloseDaySegList" class="w-8 h-8 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <button type="button" id="btnStartPickDaySeg" class="w-full py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs shadow-md active:scale-95 transition-all">
                ➕ 在地圖上框選新支線（點進入點 → 點離開點）
            </button>
            <div id="editorDaySegListWrap" class="flex flex-col gap-1.5">
                ${segs.length === 0 ? '<div class="text-center text-xs font-bold text-gray-400 py-4">尚未設定任何支線星期規則（預設每日全線執行）</div>' : ''}
            </div>
        </div>
    `;
    editorDaySegmentsModalEl.querySelector('#btnCloseDaySegList')?.addEventListener('click', closeModal);
    editorDaySegmentsModalEl.querySelector('#btnStartPickDaySeg')?.addEventListener('click', () => {
        closeModal();
        daySegmentPickState = { active: true, step: 1, startIdx: -1 };
        syncEditorDayScheduleBtnUI();
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) {
            promptEl.innerText = '📅 步驟 1/2：請點擊地圖上該折返支線的「進入點」節點';
        }
    });

    const listWrap = editorDaySegmentsModalEl.querySelector('#editorDaySegListWrap');
    if (listWrap && segs.length > 0) {
        segs.forEach(seg => {
            const daysText = typeof formatDaySegmentDaysZh === 'function' ? formatDaySegmentDaysZh(seg.days) : '';
            const row = document.createElement('div');
            row.className = 'flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-indigo-50/70 border border-indigo-200';
            row.innerHTML = `
                <div class="min-w-0 flex-1">
                    <div class="text-xs font-black text-indigo-950 truncate">${seg.label || `週${daysText}支線`}</div>
                    <div class="text-[10px] font-bold text-indigo-700 mt-0.5">節點 #${seg.startIdx + 1} ～ #${seg.endIdx + 1} · 週${daysText}</div>
                </div>
                <div class="flex items-center gap-1 flex-shrink-0">
                    <button type="button" class="btn-edit-day-seg px-2 py-1 rounded-lg bg-white border border-indigo-300 text-indigo-700 text-[10px] font-black active:scale-95">編輯</button>
                    <button type="button" class="btn-del-day-seg px-2 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-600 text-[10px] font-black active:scale-95">刪除</button>
                </div>
            `;
            row.querySelector('.btn-edit-day-seg')?.addEventListener('click', () => {
                openEditorDaySegmentsModal({ mode: 'edit', editingId: seg.id, startIdx: seg.startIdx, endIdx: seg.endIdx, days: seg.days, label: seg.label });
            });
            row.querySelector('.btn-del-day-seg')?.addEventListener('click', () => {
                pushEditUndoSnapshot(route);
                route.daySegments = route.daySegments.filter(s => s.id !== seg.id);
                syncEditorDayScheduleBtnUI();
                openEditorDaySegmentsModal({ mode: 'list' });
            });
            listWrap.appendChild(row);
        });
    }

    editorDaySegmentsModalEl.classList.remove('hidden');
}

document.getElementById('btnEditorDaySchedule')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (daySegmentPickState.active) {
        cancelEditorDaySegmentPick();
        return;
    }
    openEditorDaySegmentsModal({ mode: 'list' });
});

// ==========================================
// 🔗 自主星期自動接續下一段路線（autoChainConfig）：預覽提示列 ＋ 編輯器設定彈窗
// ==========================================
let editorAutoChainModalEl = null;

function renderDetailAutoChainBar(route) {
    const barEl = document.getElementById('detailAutoChainBar');
    const textEl = document.getElementById('detailAutoChainText');
    const toggleBtn = document.getElementById('btnToggleDetailAutoChain');
    if (!barEl || !textEl || !toggleBtn) return;

    const effectiveDay = typeof getEffectiveRouteWeekday === 'function' ? getEffectiveRouteWeekday() : new Date().getDay();
    const plan = (route && typeof getActiveAutoChainPlanForRoute === 'function')
        ? getActiveAutoChainPlanForRoute(route, effectiveDay, true)
        : null;
    if (!plan) {
        barEl.classList.add('hidden');
        return;
    }

    barEl.classList.remove('hidden');
    const routeKey = String(route.id || route.name || '');
    const isDisabledNow = Boolean(plan.isTemporarilyDisabled);
    const entrySuffix = plan.entryNodeIdx > 0
        ? `（自 ${plan.entryLabel} 切入）`
        : '（從頭開始）';
    const isSimulated = typeof window.activeRoutePreviewWeekday === 'number';
    const dayZh = typeof getWeekdayLabelZh === 'function' ? getWeekdayLabelZh(effectiveDay) : '';
    const dayPrefix = isSimulated ? `週${dayZh}` : '今日';

    if (isDisabledNow) {
        barEl.className = 'mb-1.5 bg-slate-100 border border-slate-300 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2';
        textEl.className = 'text-[10.5px] font-bold text-slate-500 line-through leading-snug min-w-0 flex-1 break-words';
        textEl.textContent = `🔗 ${dayPrefix}自動接續：${plan.targetRoute.name}${entrySuffix}`;
        toggleBtn.textContent = '已暫停・點此恢復';
        toggleBtn.className = 'px-2 py-0.5 rounded-lg text-[10px] font-black border bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-700 active:scale-95 transition-all whitespace-nowrap flex-shrink-0';
    } else {
        barEl.className = 'mb-1.5 bg-indigo-50/90 border border-indigo-200 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2';
        textEl.className = 'text-[10.5px] font-black text-indigo-900 leading-snug min-w-0 flex-1 break-words';
        textEl.textContent = `🔗 ${dayPrefix}自動接續：${plan.targetRoute.name}${entrySuffix}`;
        toggleBtn.textContent = '當次關閉';
        toggleBtn.className = 'px-2 py-0.5 rounded-lg text-[10px] font-black border bg-white hover:bg-indigo-100 text-indigo-700 border-indigo-300 active:scale-95 transition-all whitespace-nowrap flex-shrink-0';
    }

    toggleBtn.onclick = (e) => {
        e.stopPropagation();
        if (!window.sessionDisabledAutoChainRouteIds) {
            window.sessionDisabledAutoChainRouteIds = new Set();
        }
        if (window.sessionDisabledAutoChainRouteIds.has(routeKey)) {
            window.sessionDisabledAutoChainRouteIds.delete(routeKey);
        } else {
            window.sessionDisabledAutoChainRouteIds.add(routeKey);
        }
        renderDetailAutoChainBar(route);
    };
}

function syncEditorAutoChainBtnUI() {
    const btn = document.getElementById('btnEditorAutoChain');
    if (!btn) return;
    const route = typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null;
    const cfg = (route && typeof normalizeAutoChainConfig === 'function')
        ? normalizeAutoChainConfig(route.autoChainConfig)
        : null;
    const isConfigured = Boolean(cfg && cfg.days.length > 0);
    btn.textContent = isConfigured ? `🔗 自動接續 (${cfg.days.length}天)` : '🔗 自動接續';
    btn.className = isConfigured
        ? 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap border bg-sky-600 hover:bg-sky-700 text-white border-sky-700'
        : 'px-2 py-1 rounded-lg text-[10px] font-black shadow-sm active:scale-95 transition-all whitespace-nowrap border bg-sky-50 hover:bg-sky-100 text-sky-700 border-sky-300';
}

function openEditorAutoChainModal() {
    const route = typeof getActiveWorkingRoute === 'function' ? getActiveWorkingRoute() : null;
    if (!route) return;

    if (!editorAutoChainModalEl) {
        editorAutoChainModalEl = document.createElement('div');
        editorAutoChainModalEl.id = 'editorAutoChainModal';
        editorAutoChainModalEl.className = 'hidden fixed inset-0 bg-black/70 flex items-center justify-center p-4 pointer-events-auto';
        editorAutoChainModalEl.style.zIndex = '100009';
        document.body.appendChild(editorAutoChainModalEl);
        editorAutoChainModalEl.addEventListener('click', (e) => {
            if (e.target === editorAutoChainModalEl) {
                editorAutoChainModalEl.classList.add('hidden');
            }
        });
    }

    const closeModal = () => editorAutoChainModalEl.classList.add('hidden');
    const curCfg = (typeof normalizeAutoChainConfig === 'function')
        ? normalizeAutoChainConfig(route.autoChainConfig)
        : null;

    const currentRouteIdStr = String(route.id || '');
    const candidateRoutes = (Array.isArray(savedRoutes) ? savedRoutes : []).filter(r =>
        r && String(r.id || '') !== currentRouteIdStr && Array.isArray(r.points) && r.points.length >= 2
    );
    const selectedTargetId = curCfg?.targetRouteId || '';
    const activeDays = new Set(curCfg && curCfg.days.length > 0 ? curCfg.days : [1, 2, 3, 4, 5, 6]);
    const dayOrder = [1, 2, 3, 4, 5, 6, 0];
    const dayLabels = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 0: '日' };

    const routeOptionsHtml = [
        `<option value="">無（跑完結束）</option>`,
        ...candidateRoutes.map(r => {
            const rid = String(r.id || '');
            const selected = (rid && rid === selectedTargetId) || (!selectedTargetId && curCfg?.targetRouteName && r.name === curCfg.targetRouteName);
            const safeName = String(r.name || '未命名路線').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return `<option value="${rid}" ${selected ? 'selected' : ''}>${safeName}</option>`;
        })
    ].join('');

    const dayChecksHtml = dayOrder.map(d => `
        <label class="cursor-pointer select-none">
            <input type="checkbox" data-chain-day="${d}" class="peer sr-only" ${activeDays.has(d) ? 'checked' : ''}>
            <span class="flex items-center justify-center py-2 rounded-xl border text-xs font-black transition-all peer-checked:bg-sky-600 peer-checked:text-white peer-checked:border-sky-600 bg-white text-slate-600 border-slate-200 hover:bg-sky-50">
                週${dayLabels[d]}
            </span>
        </label>
    `).join('');

    editorAutoChainModalEl.innerHTML = `
        <div class="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-4 border border-sky-200 space-y-3.5">
            <div class="flex items-center justify-between gap-2">
                <div>
                    <h3 class="text-sm font-black text-slate-900">🔗 跑完自動接續排程</h3>
                    <p class="text-[11px] font-bold text-slate-500 mt-0.5">不更動原路線座標，跑完終點時依星期自動接續</p>
                </div>
                <button type="button" id="btnCloseAutoChainModal" class="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 font-black">✕</button>
            </div>

            <div class="space-y-1.5">
                <label class="text-[11px] font-black text-slate-700 block">1. 接續目標路線</label>
                <select id="autoChainTargetSelect" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-extrabold text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500">
                    ${routeOptionsHtml}
                </select>
            </div>

            <div id="autoChainDetailSection" class="space-y-3">
                <div class="space-y-1.5">
                    <label class="text-[11px] font-black text-slate-700 block">2. 生效星期勾選（未勾選的星期維持原結束提示）</label>
                    <div class="grid grid-cols-7 gap-1">
                        ${dayChecksHtml}
                    </div>
                </div>

                <div class="space-y-1.5">
                    <label class="text-[11px] font-black text-slate-700 block">3. 切入起點標記（跳過該標記之前的區段）</label>
                    <select id="autoChainEntryMarkerSelect" class="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-extrabold text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500">
                        <option value="">從頭開始（原始起點）</option>
                    </select>
                    <p id="autoChainEntryHint" class="text-[10.5px] font-bold text-slate-400">可從目標路線既有的站牌、提醒點、音樂點或插釘切入</p>
                </div>
            </div>

            <div class="grid grid-cols-2 gap-2 pt-1">
                <button type="button" id="btnCancelAutoChain" class="py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs">取消</button>
                <button type="button" id="btnSaveAutoChain" class="py-2.5 rounded-2xl bg-sky-600 hover:bg-sky-700 text-white font-black text-xs shadow-md">💾 儲存接續設定</button>
            </div>
        </div>
    `;

    const targetSel = editorAutoChainModalEl.querySelector('#autoChainTargetSelect');
    const detailSection = editorAutoChainModalEl.querySelector('#autoChainDetailSection');
    const entrySel = editorAutoChainModalEl.querySelector('#autoChainEntryMarkerSelect');
    const entryHint = editorAutoChainModalEl.querySelector('#autoChainEntryHint');

    let currentMarkerOptions = [];
    const refreshEntryMarkerDropdown = (preserveKey = '') => {
        const tId = String(targetSel?.value || '').trim();
        const hasTarget = Boolean(tId);
        if (detailSection) detailSection.classList.toggle('opacity-45', !hasTarget);
        if (detailSection) detailSection.classList.toggle('pointer-events-none', !hasTarget);

        const targetRoute = candidateRoutes.find(r => String(r.id || '') === tId) || null;
        currentMarkerOptions = (targetRoute && typeof getRouteEntryMarkerOptions === 'function')
            ? getRouteEntryMarkerOptions(targetRoute)
            : [];

        if (entrySel) {
            entrySel.innerHTML = `<option value="">從頭開始（原始起點）</option>` + currentMarkerOptions.map(m => {
                const safeLabel = String(m.label || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const isSel = preserveKey && m.key === preserveKey;
                return `<option value="${m.key}" ${isSel ? 'selected' : ''}>${safeLabel}</option>`;
            }).join('');
        }
        if (entryHint) {
            entryHint.textContent = !hasTarget
                ? '選擇接續目標路線後即可設定生效星期與切入起點標記'
                : (currentMarkerOptions.length > 0
                    ? `已載入「${targetRoute.name}」共 ${currentMarkerOptions.length} 處既有標記`
                    : `「${targetRoute.name}」目前無標記，將自動從原始起點開始`);
        }
    };

    refreshEntryMarkerDropdown(curCfg?.entryMarkerKey || '');
    targetSel?.addEventListener('change', () => refreshEntryMarkerDropdown(''));
    editorAutoChainModalEl.querySelector('#btnCloseAutoChainModal')?.addEventListener('click', closeModal);
    editorAutoChainModalEl.querySelector('#btnCancelAutoChain')?.addEventListener('click', closeModal);
    editorAutoChainModalEl.querySelector('#btnSaveAutoChain')?.addEventListener('click', () => {
        const tId = String(targetSel?.value || '').trim();
        pushEditUndoSnapshot(route);

        if (!tId) {
            route.autoChainConfig = null;
        } else {
            const targetRoute = candidateRoutes.find(r => String(r.id || '') === tId);
            const selectedDays = [];
            editorAutoChainModalEl.querySelectorAll('input[data-chain-day]:checked').forEach(cb => {
                selectedDays.push(Number(cb.dataset.chainDay));
            });
            const selectedEntryKey = String(entrySel?.value || '').trim();
            const matchedMarker = currentMarkerOptions.find(m => m.key === selectedEntryKey) || null;

            route.autoChainConfig = {
                targetRouteId: tId,
                targetRouteName: targetRoute ? String(targetRoute.name || '') : '',
                days: selectedDays,
                entryMarkerKey: matchedMarker ? matchedMarker.key : '',
                entryMarkerLabel: matchedMarker ? matchedMarker.shortLabel : '',
                entryLng: matchedMarker ? matchedMarker.lng : null,
                entryLat: matchedMarker ? matchedMarker.lat : null
            };
        }

        // 同步更新按鈕狀態與預覽提示
        syncEditorAutoChainBtnUI();
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) {
            if (!route.autoChainConfig) {
                promptEl.innerText = '🔗 已清除自動接續排程（跑完維持原結束提示）';
            } else {
                const daysZh = typeof formatDaySegmentDaysZh === 'function' ? formatDaySegmentDaysZh(route.autoChainConfig.days) : '';
                const entryDesc = route.autoChainConfig.entryMarkerLabel ? `自「${route.autoChainConfig.entryMarkerLabel}」切入` : '從頭開始';
                promptEl.innerText = `🔗 已設定週${daysZh}接續「${route.autoChainConfig.targetRouteName}」（${entryDesc}）`;
            }
        }
        closeModal();
    });

    editorAutoChainModalEl.classList.remove('hidden');
}

document.getElementById('btnEditorAutoChain')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openEditorAutoChainModal();
});

// 🛡️ 依既有標記（時刻站牌 / 黃色提醒點 / 音樂事件）原始經緯度重新匹配最近節點索引，避免點數增減造成標記飄移
function rebindRouteMarkersByOriginalCoords(route, preservedStops = null, dropTrimmedOutliers = false, affectedStartIdx = 1, affectedEndIdx = -1, mutationMeta = null) {
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;
    const pts = route.points;
    const hasDeleteMeta = Boolean(mutationMeta && typeof mutationMeta.deletedIdx === 'number' && mutationMeta.deletedIdx >= 0);
    const deletedIdx = hasDeleteMeta ? mutationMeta.deletedIdx : -1;
    const insertedCount = hasDeleteMeta ? (Number(mutationMeta.insertedCount) || 0) : 0;
    const idxDeltaAfterDelete = insertedCount - 1;
    const prevPtsLen = (mutationMeta && typeof mutationMeta.prevPtsLen === 'number' && mutationMeta.prevPtsLen > 1)
        ? mutationMeta.prevPtsLen
        : pts.length;
    const prevDenominator = Math.max(1, prevPtsLen - 1);
    const EXACT_COORD_EPS = 1e-6;

    const stopsToRestore = Array.isArray(preservedStops)
        ? preservedStops
        : pts.reduce((acc, p, idx) => {
            if (p && p.is_stop) {
                acc.push({
                    origIdx: idx,
                    lng: p.lng,
                    lat: p.lat,
                    stop_name: p.stop_name,
                    scheduled_time: p.scheduled_time,
                    _origProgressRatio: (typeof p._origProgressRatio === 'number' && Number.isFinite(p._origProgressRatio))
                        ? p._origProgressRatio
                        : (idx / Math.max(1, pts.length - 1))
                });
            }
            return acc;
        }, []);

    // 1. 僅重算受影響相鄰區段的方位角，並計算總里程（完全不更動任何既有座標經緯度）
    const fromIdx = Math.max(1, Number(affectedStartIdx) || 1);
    const toIdx = affectedEndIdx >= 0
        ? Math.min(pts.length - 1, affectedEndIdx)
        : (pts.length - 1);
    for (let i = fromIdx; i <= toIdx; i++) {
        if (pts[i].isSegmentStart) continue;
        const prev = pts[i - 1];
        const curr = pts[i];
        const dKm = getDistanceKm(prev.lng, prev.lat, curr.lng, curr.lat);
        if (dKm * 1000 > 0.05) {
            curr.bearing = getBearing(prev.lng, prev.lat, curr.lng, curr.lat);
        }
    }
    if (pts.length >= 2 && fromIdx <= 1 && !pts[1].isSegmentStart) {
        pts[0].bearing = pts[1].bearing || 0;
    }

    let totalDistKm = 0;
    for (let i = 1; i < pts.length; i++) {
        if (pts[i].isSegmentStart) continue;
        totalDistKm += getDistanceKm(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat);
    }
    route.distance = totalDistKm.toFixed(2);

    // 2. 保留未受影響之時刻站牌 (is_stop) 原始節點；僅在站牌剛好位於被刪／重畫節點時才重新吸附
    pts.forEach(p => {
        delete p.is_stop;
        delete p.stop_name;
        delete p.scheduled_time;
        delete p._origProgressRatio;
    });
    if (stopsToRestore.length > 0) {
        stopsToRestore.forEach(st => {
            const stRatio = (typeof st._origProgressRatio === 'number' && Number.isFinite(st._origProgressRatio))
                ? st._origProgressRatio
                : null;
            let bestIdx = -1;
            if (hasDeleteMeta && typeof st.origIdx === 'number' && st.origIdx >= 0 && st.origIdx !== deletedIdx) {
                const mappedIdx = st.origIdx < deletedIdx ? st.origIdx : (st.origIdx + idxDeltaAfterDelete);
                if (
                    mappedIdx >= 0 &&
                    mappedIdx < pts.length &&
                    Math.abs(pts[mappedIdx].lng - st.lng) < EXACT_COORD_EPS &&
                    Math.abs(pts[mappedIdx].lat - st.lat) < EXACT_COORD_EPS
                ) {
                    bestIdx = mappedIdx;
                }
            }
            if (bestIdx < 0) {
                const snapped = (typeof findNearestRoutePointIndexForReminder === 'function')
                    ? findNearestRoutePointIndexForReminder(pts, st.lng, st.lat, -1, stRatio)
                    : null;
                if (!snapped) return;
                if (dropTrimmedOutliers && snapped.distMeters > 55) return;
                bestIdx = snapped.idx;
            }
            pts[bestIdx].is_stop = true;
            pts[bestIdx].stop_name = st.stop_name;
            pts[bestIdx].scheduled_time = st.scheduled_time;
            if (stRatio !== null) {
                pts[bestIdx]._origProgressRatio = stRatio;
            }
        });
    }

    // 3. 保留未受影響之黃色提醒點 (alert) 精準索引；刪點時以刪前長度換算比例防錯位與跨趟誤吸
    const updatedAlerts = [];
    (route.events || []).forEach(ev => {
        if (!ev || ev.type !== 'alert') return;
        const prevIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < prevPtsLen)
            ? ev.pointIndex
            : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < prevPtsLen) ? ev.ptIdx : -1);
        const origLng = Number(ev.lng);
        const origLat = Number(ev.lat);
        const safeFallbackIdx = (prevIdx >= 0 && prevIdx < pts.length) ? prevIdx : -1;
        const targetLng = Number.isFinite(origLng) ? origLng : (safeFallbackIdx >= 0 ? pts[safeFallbackIdx].lng : NaN);
        const targetLat = Number.isFinite(origLat) ? origLat : (safeFallbackIdx >= 0 ? pts[safeFallbackIdx].lat : NaN);
        if (!Number.isFinite(targetLng) || !Number.isFinite(targetLat)) return;
        const preferredRatio = (typeof ev._origProgressRatio === 'number' && Number.isFinite(ev._origProgressRatio))
            ? ev._origProgressRatio
            : (prevIdx >= 0 ? (prevIdx / prevDenominator) : null);

        let bestIdx = -1;
        if (hasDeleteMeta && prevIdx >= 0 && prevIdx !== deletedIdx) {
            const mappedIdx = prevIdx < deletedIdx ? prevIdx : (prevIdx + idxDeltaAfterDelete);
            if (
                mappedIdx >= 0 &&
                mappedIdx < pts.length &&
                Math.abs(pts[mappedIdx].lng - targetLng) < EXACT_COORD_EPS &&
                Math.abs(pts[mappedIdx].lat - targetLat) < EXACT_COORD_EPS
            ) {
                bestIdx = mappedIdx;
            }
        }
        if (bestIdx < 0) {
            const snapped = (typeof findNearestRoutePointIndexForReminder === 'function')
                ? findNearestRoutePointIndexForReminder(pts, targetLng, targetLat, -1, preferredRatio)
                : null;
            if (!snapped) return;
            if (dropTrimmedOutliers && snapped.distMeters > 55) return;
            bestIdx = snapped.idx;
        }
        const nextEv = {
            ...ev,
            lng: pts[bestIdx].lng,
            lat: pts[bestIdx].lat,
            ptIdx: bestIdx,
            pointIndex: bestIdx,
            bearing: pts[bestIdx].bearing || 0
        };
        if (preferredRatio !== null) {
            nextEv._origProgressRatio = preferredRatio;
        }
        updatedAlerts.push(nextEv);
    });

    // 4. 依各點既有 musicActive 狀態重建音樂開關事件索引
    const rebuiltMusicEvents = [];
    let currentMusic = Boolean(pts[0].musicActive !== undefined ? pts[0].musicActive : pts[0].music);
    if (currentMusic) {
        rebuiltMusicEvents.push({
            type: 'on',
            lng: pts[0].lng,
            lat: pts[0].lat,
            ptIdx: 0,
            pointIndex: 0,
            bearing: pts[0].bearing || 0
        });
    }
    for (let i = 1; i < pts.length; i++) {
        const m = Boolean(pts[i].musicActive !== undefined ? pts[i].musicActive : pts[i].music);
        if (m !== currentMusic) {
            currentMusic = m;
            rebuiltMusicEvents.push({
                type: currentMusic ? 'on' : 'off',
                lng: pts[i].lng,
                lat: pts[i].lat,
                ptIdx: i,
                pointIndex: i,
                bearing: pts[i].bearing || 0
            });
        }
    }

    route.events = [...rebuiltMusicEvents, ...updatedAlerts];
    updateEditorLiveStatsUI(route);
}

// 🔒 嚴格鎖定 [i-1, i, i+1] 局部 OSRM 貼路：索引 0..i-1 與 i+1..終點之既有座標完全凍結、一字不改
async function applyStrictLocalAdjacentSnapAfterNodeDrag(route, ptIdx) {
    if (!route || !Array.isArray(route.points) || ptIdx < 0 || ptIdx >= route.points.length) return;
    const reqSeq = ++editorLocalSnapRequestSeq;
    const pts = route.points;

    const preservedStops = pts.reduce((acc, p, idx) => {
        if (p && p.is_stop) {
            acc.push({
                lng: p.lng,
                lat: p.lat,
                stop_name: p.stop_name,
                scheduled_time: p.scheduled_time,
                _origProgressRatio: (typeof p._origProgressRatio === 'number' && Number.isFinite(p._origProgressRatio))
                    ? p._origProgressRatio
                    : (idx / Math.max(1, pts.length - 1))
            });
        }
        return acc;
    }, []);

    const centerOrig = pts[ptIdx];
    const hasPrev = ptIdx > 0 && !centerOrig.isSegmentStart;
    const hasNext = ptIdx < pts.length - 1 && !pts[ptIdx + 1].isSegmentStart;
    const prevPt = hasPrev ? pts[ptIdx - 1] : null;
    const nextPt = hasNext ? pts[ptIdx + 1] : null;

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `🧲 正在僅對節點 #${ptIdx + 1} 前後相鄰段進行局部貼路（其餘路段凍結）...`;
    }

    const [leftRes, rightRes] = await Promise.all([
        prevPt ? fetchPointToPointFootRoadGeometry(prevPt.lng, prevPt.lat, centerOrig.lng, centerOrig.lat) : Promise.resolve(null),
        nextPt ? fetchPointToPointFootRoadGeometry(centerOrig.lng, centerOrig.lat, nextPt.lng, nextPt.lat) : Promise.resolve(null)
    ]);

    // 若期間使用者已進行新操作或退出編輯模式，捨棄過時回應
    if (reqSeq !== editorLocalSnapRequestSeq || !isEditingMode || route !== getActiveWorkingRoute()) return;

    const leftMusic = Boolean(prevPt && (prevPt.musicActive !== undefined ? prevPt.musicActive : prevPt.music));
    const rightMusic = Boolean(centerOrig.musicActive !== undefined ? centerOrig.musicActive : centerOrig.music);
    const baseTime = Number(centerOrig.time) || Date.now();

    const buildMidPoints = (res, musicFlag) => {
        if (!res || !res.usedOsrm || !Array.isArray(res.coords) || res.coords.length <= 2) return [];
        const interior = res.coords.slice(1, -1);
        return interior.map(([lng, lat], k) => ({
            lng: Number(Number(lng).toFixed(6)),
            lat: Number(Number(lat).toFixed(6)),
            time: baseTime + k,
            musicActive: musicFlag,
            music: musicFlag,
            bearing: 0
        }));
    };

    const leftMidPts = buildMidPoints(leftRes, leftMusic);
    const rightMidPts = buildMidPoints(rightRes, rightMusic);

    // 嚴格保留凍結區間：pts.slice(0, ptIdx) 為 0..i-1、pts.slice(ptIdx + 1) 為 i+1..終點，絕不改動任何座標
    const newCenterIdx = ptIdx + leftMidPts.length;
    const frozenPrefix = pts.slice(0, ptIdx);
    const frozenSuffix = pts.slice(ptIdx + 1);
    route.points = [...frozenPrefix, ...leftMidPts, centerOrig, ...rightMidPts, ...frozenSuffix];
    selectedEditNodeIdx = newCenterIdx;

    const affectedEnd = newCenterIdx + rightMidPts.length + 1;
    rebindRouteMarkersByOriginalCoords(route, preservedStops, false, Math.max(1, ptIdx), affectedEnd);
    updateRouteLayers(route.points, 0);
    renderEditableRouteMarkers(route);
    renderPathEditNodes(route);
    updateNodeTrimPanelUI(route);

    if (promptEl) {
        const usedAnyOsrm = Boolean((leftRes && leftRes.usedOsrm) || (rightRes && rightRes.usedOsrm));
        promptEl.innerText = usedAnyOsrm
            ? `🧲 已完成節點 #${newCenterIdx + 1} 局部相鄰段貼路（其餘路段完全凍結，總距離 ${route.distance} km）`
            : `✅ 已更新節點 #${newCenterIdx + 1} 座標（相鄰段以直線連接，總距離 ${route.distance} km）`;
    }
}

// 渲染「🖐️ 拖曳微調」模式的關鍵節點與兩節點間的「+ 虛擬中點」
// 單一節點拖曳後的純局部更新：只重算受影響相鄰區段的方位角與總里程，絕不重算整條路線、不更動既有音樂樣式 (musicActive/music)、不重建 events 或站牌
function updateLocalRouteAfterNodeDrag(route, affectedStartIdx, affectedEndIdx) {
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;
    const pts = route.points;
    const fromIdx = Math.max(1, Number(affectedStartIdx) || 1);
    const toIdx = Math.min(pts.length - 1, (Number(affectedEndIdx) || (pts.length - 1)) + 1);

    for (let i = fromIdx; i <= toIdx; i++) {
        if (pts[i].isSegmentStart) continue;
        const prev = pts[i - 1];
        const curr = pts[i];
        const dKm = getDistanceKm(prev.lng, prev.lat, curr.lng, curr.lat);
        if (dKm * 1000 > 0.05) {
            curr.bearing = getBearing(prev.lng, prev.lat, curr.lng, curr.lat);
        }
    }
    if (pts.length >= 2 && fromIdx <= 1 && !pts[1].isSegmentStart) {
        pts[0].bearing = pts[1].bearing || 0;
    }

    let totalDistKm = 0;
    for (let i = 1; i < pts.length; i++) {
        if (pts[i].isSegmentStart) continue;
        totalDistKm += getDistanceKm(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat);
    }
    route.distance = totalDistKm.toFixed(2);
    if (editorLiveDistText) editorLiveDistText.textContent = route.distance;
    if (editorLiveNodesText) editorLiveNodesText.textContent = String(route.points.length);
}

function renderPathEditNodes(route) {
    clearPathEditMarkers();
    if (!isEditingMode || !route || !Array.isArray(route.points) || route.points.length === 0) return;

    if (editSubMode === 'freehand') {
        renderFreehandSpliceNodes(route);
        return;
    }
    if (editSubMode !== 'path' && editSubMode !== 'marker') return;

    const pts = route.points;
    const keyIndices = computeRouteKeyNodeIndices(pts);
    const visualPts = computeVisualRightOffsetCoords(pts);
    const isMarkerPickMode = (editSubMode === 'marker');

    // 1. 僅於「拖曳/微調」模式渲染兩關鍵節點之間的「+ 虛擬中點」；標記模式僅保留白色可點擊節點
    if (!isMarkerPickMode) {
    for (let k = 0; k < keyIndices.length - 1; k++) {
        const idxA = keyIndices[k];
        const idxB = keyIndices[k + 1];
        // 若 idxA 與 idxB 之間跨過獨立手繪斷點 (isSegmentStart)，兩段本不連通，不渲染跨段「+」中點
        let hasSegmentBreakBetween = false;
        for (let mIdx = idxA + 1; mIdx <= idxB; mIdx++) {
            if (pts[mIdx]?.isSegmentStart) {
                hasSegmentBreakBetween = true;
                break;
            }
        }
        if (hasSegmentBreakBetween) continue;

        const ptA = pts[idxA];
        const ptB = pts[idxB];
        const segDistM = getDistanceKm(ptA.lng, ptA.lat, ptB.lng, ptB.lat) * 1000;
        if (segDistM < 5) continue;

        const vA = visualPts[idxA] || ptA;
        const vB = visualPts[idxB] || ptB;
        const midIdxOnCurve = Math.floor((idxA + idxB) / 2);
        const hasIntermediateCurveVertex = (idxB - idxA > 1 && pts[midIdxOnCurve]);

        // 若 idxA 與 idxB 之間已有現成軌跡點 (idxB - idxA > 1)，「+」直接顯示在線上既有頂點 pts[midIdxOnCurve]；
        // 若 idxB - idxA === 1（兩相鄰點直線段），「+」顯示在該直線段的精確共線中點
        const vMid = (hasIntermediateCurveVertex && visualPts[midIdxOnCurve])
            ? visualPts[midIdxOnCurve]
            : { lng: Number(((vA.lng + vB.lng) / 2).toFixed(6)), lat: Number(((vA.lat + vB.lat) / 2).toFixed(6)) };

        const midEl = document.createElement('button');
        midEl.type = 'button';
        midEl.title = '點擊插入新節點（只插點、原線段形狀維持 100% 不變）';
        midEl.className = 'w-5 h-5 rounded-full bg-white/95 hover:bg-emerald-50 text-emerald-700 border-2 border-emerald-500 shadow-md flex items-center justify-center font-black text-xs leading-none active:scale-90 transition-transform cursor-pointer z-10';
        midEl.innerHTML = '+';

        midEl.onclick = (ev) => {
            ev.stopPropagation();
            editorLocalSnapRequestSeq++;
            pushEditUndoSnapshot(route);

            let newSelectedIdx = -1;
            if (hasIntermediateCurveVertex) {
                // 只將線段上既有頂點升級為可控制節點，100% 不改動任何頂點座標、更不在弦中點插點造成 V 字尖角
                pts[midIdxOnCurve].isKeyNode = true;
                newSelectedIdx = midIdxOnCurve;
            } else {
                // idxB === idxA + 1：僅在兩相鄰點直線段正中央插入共線節點，前後線段完全共線、形狀零改變
                const midLng = Number(((ptA.lng + ptB.lng) / 2).toFixed(6));
                const midLat = Number(((ptA.lat + ptB.lat) / 2).toFixed(6));
                const inheritedMusic = Boolean(ptA.musicActive);
                const newPt = {
                    lng: midLng,
                    lat: midLat,
                    time: Date.now(),
                    musicActive: inheritedMusic,
                    music: inheritedMusic,
                    bearing: ptA.bearing || 0,
                    isKeyNode: true
                };
                const insertAtIdx = idxA + 1;
                pts.splice(insertAtIdx, 0, newPt);
                newSelectedIdx = insertAtIdx;
            }

            selectedEditNodeIdx = newSelectedIdx;
            isNodeTrimDrawerExpanded = false;
            updateEditorLiveStatsUI(route);
            vibrate(25);
            updateRouteLayers(route.points);
            renderEditableRouteMarkers(route);
            renderPathEditNodes(route);
            updateNodeTrimPanelUI(route);

            const promptEl = document.getElementById('editPromptText');
            if (promptEl) {
                promptEl.innerText = `➕ 已在原線段建立節點 #${newSelectedIdx + 1}（線段形狀維持不變，按住該點拖曳才會移動）`;
            }
        };

        const midMarker = new maplibregl.Marker({
            element: midEl,
            anchor: 'center',
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        })
            .setLngLat([vMid.lng, vMid.lat])
            .addTo(map);
        pathEditMarkers.push(midMarker);
    }
    }

    // 2. 渲染關鍵節點（跟隨右側平行偏移後的視覺位置顯示；拖曳模式可拖曳修剪，標記模式可直接點擊鎖定該節點）
    keyIndices.forEach((ptIdx) => {
        const pt = pts[ptIdx];
        if (!pt) return;
        const vPt = visualPts[ptIdx] || { lng: pt.lng, lat: pt.lat, dLng: 0, dLat: 0 };
        const initDLng = vPt.dLng || 0;
        const initDLat = vPt.dLat || 0;

        const isSelected = isMarkerPickMode ? (ptIdx === editStartIndex) : (ptIdx === selectedEditNodeIdx);
        const isEndpoint = (ptIdx === 0 || ptIdx === pts.length - 1 || Boolean(pt.isSegmentStart) || Boolean(pts[ptIdx + 1]?.isSegmentStart));

        const el = document.createElement('div');
        if (isMarkerPickMode) {
            if (isSelected) {
                el.className = 'w-5 h-5 bg-amber-300 border-[4px] border-blue-700 ring-4 ring-amber-400/70 rounded-full shadow-xl cursor-pointer z-30';
            } else if (isEndpoint) {
                el.className = 'w-4 h-4 bg-white border-[4px] border-indigo-600 rounded-full shadow-md cursor-pointer hover:scale-110 transition-transform z-20';
            } else {
                const borderColorCls = (pt.musicActive !== undefined ? pt.musicActive : pt.music)
                    ? 'border-emerald-600'
                    : 'border-blue-600';
                el.className = `w-4 h-4 bg-white border-[3.5px] ${borderColorCls} hover:border-amber-500 rounded-full shadow-md cursor-pointer hover:scale-110 transition-transform z-20`;
            }
            el.title = `節點 #${ptIdx + 1}（點擊直接鎖定此節點進行標記）`;
            el.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (typeof handleMarkerModeSelectNode === 'function') {
                    handleMarkerModeSelectNode(route, ptIdx, visualPts);
                }
            });
            const m = new maplibregl.Marker({
                element: el,
                anchor: 'center',
                draggable: false,
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            })
                .setLngLat([vPt.lng, vPt.lat])
                .addTo(map);
            m._ptIdx = ptIdx;
            pathEditMarkers.push(m);
            return;
        }

        if (isSelected) {
            el.className = 'w-6 h-6 bg-amber-300 border-[4px] border-red-600 ring-4 ring-amber-400/60 rounded-full shadow-xl cursor-grab active:cursor-grabbing z-30 flex items-center justify-center';
            el.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-red-700"></span>';
        } else if (isEndpoint) {
            el.className = 'w-5 h-5 bg-white border-[5px] border-indigo-600 rounded-full shadow-lg cursor-grab active:cursor-grabbing z-20';
        } else {
            el.className = 'w-5 h-5 bg-white border-[5px] border-emerald-600 hover:border-amber-500 rounded-full shadow-md cursor-grab active:cursor-grabbing z-20';
        }
        el.title = `節點 #${ptIdx + 1}（按住拖曳位置，點擊顯示 ✂️ 迷你修剪小膠囊）`;

        const m = new maplibregl.Marker({
            element: el,
            anchor: 'center',
            draggable: true,
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        })
            .setLngLat([vPt.lng, vPt.lat])
            .addTo(map);
        m._ptIdx = ptIdx;

        m.on('dragstart', () => {
            // 嚴格鎖定單一拖曳頂點：若已有另一顆頂點正在拖曳中，禁止中途切換或搶走焦點
            if (activeDraggingEditNodeIdx !== -1 && activeDraggingEditNodeIdx !== ptIdx) return;
            editorLocalSnapRequestSeq++;
            activeDraggingEditNodeIdx = ptIdx;
            pushEditUndoSnapshot(route);
            selectedEditNodeIdx = ptIdx;

            // 暫時停用其餘鄰近節點的 pointer-events，避免手指滑過相鄰節點時誤搶焦點
            pathEditMarkers.forEach(otherM => {
                if (otherM !== m) {
                    try {
                        const otherEl = otherM.getElement();
                        if (otherEl) otherEl.style.pointerEvents = 'none';
                    } catch (err) {}
                }
            });

            // 拖曳時自動收起回迷你小膠囊，確保拖曳微調時視野零遮擋
            isNodeTrimDrawerExpanded = false;
            updateNodeTrimPanelUI(route);
        });

        m.on('drag', () => {
            if (activeDraggingEditNodeIdx !== ptIdx) return;
            const lngLat = m.getLngLat();
            // 僅更新被拖曳節點本身的真實座標（扣除視覺平行偏移量），不連動改寫相鄰節點或整段路線形狀
            const newLng = Number((lngLat.lng - initDLng).toFixed(6));
            const newLat = Number((lngLat.lat - initDLat).toFixed(6));

            pt.lng = newLng;
            pt.lat = newLat;
            pt.isKeyNode = true;

            updateRouteLayers(route.points, 25);
            if (isNodeTrimDrawerExpanded) {
                isNodeTrimDrawerExpanded = false;
                updateNodeTrimPanelUI(route);
            }
            if (activeNodeTrimBubbleMarker && selectedEditNodeIdx === ptIdx) {
                activeNodeTrimBubbleMarker.setLngLat([lngLat.lng, lngLat.lat]);
            }
        });

        m.on('dragend', () => {
            if (activeDraggingEditNodeIdx !== ptIdx) return;
            activeDraggingEditNodeIdx = -1;
            lastEditNodeDragEndTime = Date.now();
            isNodeTrimDrawerExpanded = false;
            // 照使用者意思：怎麼拉就只有拉的點動，絕不自動貼路或連動其他節點
            editorAutoSnapRoad = false;
            // 關閉道路貼合（純手動直線拉點）：絕不呼叫 OSRM，僅局部更新相鄰段並依原始座標保護標記索引
            rebindRouteMarkersByOriginalCoords(route, null, false, Math.max(1, ptIdx), ptIdx + 1);
            updateRouteLayers(route.points, 0);
            renderEditableRouteMarkers(route);
            renderPathEditNodes(route);
            updateNodeTrimPanelUI(route);
            const promptEl = document.getElementById('editPromptText');
            if (promptEl) {
                promptEl.innerText = `✅ 已手動更新節點 #${ptIdx + 1} 座標（直線連接，總距離 ${route.distance} km）`;
            }
        });

        el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (activeDraggingEditNodeIdx !== -1 || (Date.now() - lastEditNodeDragEndTime < 220)) return;
            if (typeof handleEditorDaySegmentNodeTap === 'function' && handleEditorDaySegmentNodeTap(route, ptIdx)) {
                return;
            }
            selectedEditNodeIdx = ptIdx;
            isNodeTrimDrawerExpanded = false; // 點選節點時預設收合為 ✂️ #N ▸ 迷你小膠囊
            vibrate(20);
            renderPathEditNodes(route);
            updateNodeTrimPanelUI(route);
            const promptEl = document.getElementById('editPromptText');
            if (promptEl) {
                promptEl.innerText = `🎯 已選取節點 #${ptIdx + 1}：點擊上方「✂️ #${ptIdx + 1} ▸」可展開修剪抽屜`;
            }
        });

        pathEditMarkers.push(m);
    });
}

// 渲染「✍️ 手繪延伸／剪接」模式下的路線錨點（支援直接從路線任意處起筆畫到另一處直接覆蓋替換對應舊線段，或先點選舊節點鎖定起點）
function renderFreehandSpliceNodes(route) {
    clearPathEditMarkers();
    if (!isEditingMode || editSubMode !== 'freehand' || !route || !Array.isArray(route.points) || route.points.length === 0) return;

    const pts = route.points;
    const keyIndices = computeRouteKeyNodeIndices(pts);
    const visualPts = computeVisualRightOffsetCoords(pts);

    keyIndices.forEach(ptIdx => {
        const pt = pts[ptIdx];
        if (!pt) return;
        const vPt = visualPts[ptIdx] || pt;
        const isSpliceStart = (ptIdx === freehandSpliceStartIdx);
        const isHead = (ptIdx === 0);
        const isTail = (ptIdx === pts.length - 1);

        const el = document.createElement('div');
        if (isSpliceStart) {
            el.className = 'w-6 h-6 bg-orange-500 text-white border-[3px] border-white ring-4 ring-orange-400/70 rounded-full shadow-xl cursor-pointer z-30 flex items-center justify-center text-[10px] font-black';
            el.innerHTML = '✂️';
        } else if (isHead || isTail) {
            el.className = 'w-5 h-5 bg-amber-400 border-[4px] border-orange-700 rounded-full shadow-lg cursor-pointer z-20';
        } else {
            el.className = 'w-4 h-4 bg-white border-[4px] border-orange-500 hover:border-amber-400 rounded-full shadow cursor-pointer z-20';
        }
        el.title = isSpliceStart
            ? `已鎖定手繪覆蓋起點 #${ptIdx + 1}（請畫線至目標路段放開，將直接覆蓋替換中間舊路線）`
            : `節點 #${ptIdx + 1}（可直接畫線覆蓋替換，或點擊鎖定為覆蓋起點）`;

        el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            handleFreehandNodeClick(route, ptIdx);
        });

        const m = new maplibregl.Marker({
            element: el,
            anchor: 'center',
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        })
            .setLngLat([vPt.lng, vPt.lat])
            .addTo(map);
        pathEditMarkers.push(m);
    });
}

function handleFreehandNodeClick(route, clickedIdx) {
    if (!route || !Array.isArray(route.points)) return;
    const pts = route.points;
    const clickedPt = pts[clickedIdx];
    if (!clickedPt) return;
    const promptEl = document.getElementById('editPromptText');

    freehandSpliceStartIdx = (freehandSpliceStartIdx === clickedIdx) ? -1 : clickedIdx;
    freehandDraftCoords = [];
    updateFreehandTempLayer([]);
    vibrate(25);
    renderFreehandSpliceNodes(route);

    if (promptEl) {
        if (freehandSpliceStartIdx !== -1) {
            promptEl.innerText = `✂️ 已鎖定節點 #${clickedIdx + 1} 為覆蓋起點！請畫線至目標位置放開，將直接替換對應舊線段`;
        } else {
            promptEl.innerText = `✍️ 已取消鎖定起點；直接從路線任意處畫線至另一處放開，即可直接覆蓋替換對應舊路段`;
        }
    }
}

// 單筆手繪點位基礎防抖抽稀：
// - 過濾距離小於約 4 公尺（3~5m 區間）的微小抖動點
// - 完整保留該筆畫的起點、終點與明顯轉折點，消除起收筆密集打結與多餘重疊節點
function simplifyFreehandStrokeCoords(rawCoords, minStepMeters = 4.2, minTurnDeg = 12, maxStraightSpanMeters = 18) {
    if (!Array.isArray(rawCoords) || rawCoords.length === 0) return [];
    const normalized = rawCoords
        .filter(c => Array.isArray(c) && c.length >= 2 && !isNaN(Number(c[0])) && !isNaN(Number(c[1])))
        .map(c => [Number(Number(c[0]).toFixed(6)), Number(Number(c[1]).toFixed(6))]);

    if (normalized.length <= 2) return normalized;

    // 第一階段：過濾距離小於 minStepMeters (約 4.2m) 的微小抖動點，強制保留起點與終點
    const distanceFiltered = [normalized[0]];
    for (let i = 1; i < normalized.length - 1; i++) {
        const prev = distanceFiltered[distanceFiltered.length - 1];
        const curr = normalized[i];
        const dM = getDistanceKm(prev[0], prev[1], curr[0], curr[1]) * 1000;
        if (dM >= minStepMeters) {
            distanceFiltered.push(curr);
        }
    }
    const endPt = normalized[normalized.length - 1];
    const lastKept = distanceFiltered[distanceFiltered.length - 1];
    const tailDistM = getDistanceKm(lastKept[0], lastKept[1], endPt[0], endPt[1]) * 1000;
    if (tailDistM < 2.2 && distanceFiltered.length > 1) {
        distanceFiltered[distanceFiltered.length - 1] = endPt;
    } else if (tailDistM >= 0.05) {
        distanceFiltered.push(endPt);
    }

    if (distanceFiltered.length <= 2) return distanceFiltered;

    // 第二階段：保留起點、終點與明顯轉折點（轉角 >= minTurnDeg 或直線跨距 >= maxStraightSpanMeters），剔除直線上的多餘共線節點
    const simplified = [distanceFiltered[0]];
    for (let i = 1; i < distanceFiltered.length - 1; i++) {
        const prev = simplified[simplified.length - 1];
        const curr = distanceFiltered[i];
        const next = distanceFiltered[i + 1];

        const dFromPrevM = getDistanceKm(prev[0], prev[1], curr[0], curr[1]) * 1000;
        const b1 = getBearing(prev[0], prev[1], curr[0], curr[1]);
        const b2 = getBearing(curr[0], curr[1], next[0], next[1]);
        const turnAngle = getAngleDiff(b1, b2);

        if (turnAngle >= minTurnDeg || dFromPrevM >= maxStraightSpanMeters) {
            simplified.push(curr);
        }
    }
    simplified.push(distanceFiltered[distanceFiltered.length - 1]);
    return simplified;
}

// 找出指定座標 (lng, lat) 對應在既有路線上的最近節點索引與最短距離（同時比對真實座標、視覺偏移座標與相鄰線段投影）
function findClosestRouteNodeForFreehand(pts, visualPts, lng, lat, preferredBearing = null, restrictRange = null) {
    let bestIdx = 0;
    let bestScoreM = Infinity;
    let bestActualDistM = Infinity;
    const minI = restrictRange ? Math.max(0, restrictRange.min) : 0;
    const maxI = restrictRange ? Math.min(pts.length - 1, restrictRange.max) : (pts.length - 1);

    for (let i = minI; i <= maxI; i++) {
        const p = pts[i];
        const v = (visualPts && visualPts[i]) || p;
        const dRawM = getDistanceKm(lng, lat, p.lng, p.lat) * 1000;
        const dVisM = getDistanceKm(lng, lat, v.lng, v.lat) * 1000;
        let dM = Math.min(dRawM, dVisM);

        // 若與後一節點連成線段，檢查點到線段投影距離，若投影更近則選取該線段較靠近的端點
        if (i < maxI && !pts[i + 1]?.isSegmentStart && typeof pointToSegmentDistMeters === 'function') {
            const segRawM = pointToSegmentDistMeters(lng, lat, p.lng, p.lat, pts[i + 1].lng, pts[i + 1].lat);
            if (segRawM < dM && dRawM <= getDistanceKm(lng, lat, pts[i + 1].lng, pts[i + 1].lat) * 1000) {
                dM = segRawM;
            }
        }

        let scoreM = dM;
        // 若同一路段有去回程雙向重疊，優先匹配與手繪行進方向一致的那一側節點
        if (typeof preferredBearing === 'number' && !isNaN(preferredBearing)) {
            // 用路段實際方向判斷（節點 bearing 常為 0 不可靠）；方向相反的平行線重罰，避免吸到回程線
            const segBearing = (i < pts.length - 1)
                ? getBearing(p.lng, p.lat, pts[i + 1].lng, pts[i + 1].lat)
                : (typeof p.bearing === 'number' ? p.bearing : null);
            if (typeof segBearing === 'number') {
                const angDiff = getAngleDiff(preferredBearing, segBearing);
                if (angDiff > 110) scoreM += 80;
                else if (angDiff > 70) scoreM += 25;
            }
        }

        if (scoreM < bestScoreM) {
            bestScoreM = scoreM;
            bestActualDistM = dM;
            bestIdx = i;
        }
    }
    return { idx: bestIdx, distM: bestActualDistM };
}

// 將手繪軌跡直接覆蓋／替換原本主路線上對應的那一段節點（不在旁邊多長出一條平行線或分岔，且不呼叫 OSRM 自動繞路）：
// - 自動依手繪起點、終點與沿途靠近既有路線的對應區段 [replaceStartIdx .. replaceEndIdx]，
//   直接以 `pts.splice(replaceStartIdx, deleteCount, ...newPoints)` 原地替換掉舊節點並把新畫的手繪軌跡無縫接進去
// - 完整寫入 pushEditUndoSnapshot(route)，按「↩️ 上一步」可 100% 撤銷該次手繪覆蓋
function applyPureFreehandCoordsToRoute(route, explicitStartIdx, rawCoords, explicitEndIdx = -1) {
    if (!route || !Array.isArray(route.points) || route.points.length === 0 || !Array.isArray(rawCoords) || rawCoords.length < 2) return;

    const simplifiedCoords = simplifyFreehandStrokeCoords(rawCoords, 1.5, 6, 8);
    if (simplifiedCoords.length < 2) return;

    const pts = route.points;
    const n = pts.length;
    const visualPts = computeVisualRightOffsetCoords(pts);
    const preservedStops = pts.reduce((acc, p, idx) => {
        if (p && p.is_stop) {
            acc.push({
                lng: p.lng,
                lat: p.lat,
                stop_name: p.stop_name,
                scheduled_time: p.scheduled_time,
                _origProgressRatio: (typeof p._origProgressRatio === 'number' && Number.isFinite(p._origProgressRatio))
                    ? p._origProgressRatio
                    : (idx / Math.max(1, pts.length - 1))
            });
        }
        return acc;
    }, []);

    // 記錄編輯快照，確保「↩️ 上一步」可完整撤銷本次手繪覆蓋
    pushEditUndoSnapshot(route);

    const startCoord = simplifiedCoords[0];
    const endCoord = simplifiedCoords[simplifiedCoords.length - 1];
    const strokeStartBearing = getBearing(
        startCoord[0], startCoord[1],
        simplifiedCoords[Math.min(2, simplifiedCoords.length - 1)][0],
        simplifiedCoords[Math.min(2, simplifiedCoords.length - 1)][1]
    );
    const strokeEndBearing = getBearing(
        simplifiedCoords[Math.max(0, simplifiedCoords.length - 3)][0],
        simplifiedCoords[Math.max(0, simplifiedCoords.length - 3)][1],
        endCoord[0], endCoord[1]
    );

    // 1. 判定手繪起點對應的主路線節點 startMatch
    let startIdx = -1;
    let startDistM = Infinity;
    if (typeof explicitStartIdx === 'number' && explicitStartIdx >= 0 && explicitStartIdx < n) {
        startIdx = explicitStartIdx;
        startDistM = getDistanceKm(startCoord[0], startCoord[1], pts[startIdx].lng, pts[startIdx].lat) * 1000;
    } else {
        const matchS = findClosestRouteNodeForFreehand(pts, visualPts, startCoord[0], startCoord[1], strokeStartBearing);
        startIdx = matchS.idx;
        startDistM = matchS.distM;
    }

    // 2. 判定手繪終點對應的主路線節點 endMatch
    let endIdx = -1;
    let endDistM = Infinity;
    if (typeof explicitEndIdx === 'number' && explicitEndIdx >= 0 && explicitEndIdx < n) {
        endIdx = explicitEndIdx;
        endDistM = getDistanceKm(endCoord[0], endCoord[1], pts[endIdx].lng, pts[endIdx].lat) * 1000;
    } else {
        const matchE = findClosestRouteNodeForFreehand(pts, visualPts, endCoord[0], endCoord[1], strokeEndBearing);
        endIdx = matchE.idx;
        endDistM = matchE.distM;
    }

    // 3. 檢查手繪軌跡沿途各點靠近主路線的索引範圍（確保平行重畫或局部修正時，完整覆蓋對應區段不殘留舊平行線）
    const CORRIDOR_NEAR_METERS = 65;
    let corridorMinIdx = Infinity;
    let corridorMaxIdx = -1;
    for (let k = 0; k < simplifiedCoords.length; k++) {
        const [cLng, cLat] = simplifiedCoords[k];
        const segB = (k + 1 < simplifiedCoords.length)
            ? getBearing(cLng, cLat, simplifiedCoords[k + 1][0], simplifiedCoords[k + 1][1])
            : strokeEndBearing;
        const m = findClosestRouteNodeForFreehand(pts, visualPts, cLng, cLat, segB);
        if (m.distM <= CORRIDOR_NEAR_METERS) {
            if (m.idx < corridorMinIdx) corridorMinIdx = m.idx;
            if (m.idx > corridorMaxIdx) corridorMaxIdx = m.idx;
        }
    }

    // 4. 決定覆蓋／替換區間 [replaceFrom .. replaceTo] 與是否為頭尾延伸
    let replaceFrom = Math.min(startIdx, endIdx);
    let replaceTo = Math.max(startIdx, endIdx);
    let strokeCoordsOrdered = simplifiedCoords.slice();

    // 若使用者是由後往前逆向畫線覆蓋同一段，自動翻轉手繪點序以順接主路線方向
    const isDrawingBackward = (startIdx > endIdx);
    if (isDrawingBackward) {
        strokeCoordsOrdered.reverse();
    }

    // 判斷是否為從路線終點 (E) 往外延伸，或從路線起點 (S) 往前延伸：
    // 只有當起筆在端點 (0 或 n-1) 且收筆處遠離既有路線 (> 48m) 且整筆後半段不再貼近既有路線時，才視為純端點延伸；
    // 其餘情況一律直接覆蓋／替換主路線上的對應區段 [replaceFrom .. replaceTo]！
    const isPureTailExtension = (startIdx >= n - 2 && startDistM <= 55 && endDistM > 48 && endIdx >= n - 3);
    const isPureHeadExtension = (startIdx <= 1 && startDistM <= 55 && endDistM > 48 && endIdx <= 2);

    if (isPureTailExtension) {
        replaceFrom = startIdx;
        replaceTo = n - 1;
        strokeCoordsOrdered = simplifiedCoords.slice();
    } else if (isPureHeadExtension) {
        replaceFrom = 0;
        replaceTo = startIdx;
        // 從起點 S 往外畫時，將畫出的最遠端作為新起點 S，連回原路線
        strokeCoordsOrdered = simplifiedCoords.slice().reverse();
    } else {
        // 照使用者意思：只替換起筆與收筆之間那一段，不用沿途路廊自動擴大範圍
        // （平行去回程路段路廊會跨到另一條線，造成整段亂跳）
        replaceFrom = Math.min(startIdx, endIdx);
        replaceTo = Math.max(startIdx, endIdx);
        // 若起終點恰落在同一個節點索引（例如在短區段上重畫），至少替換該節點本身 (deleteCount >= 1)
        replaceFrom = Math.max(0, Math.min(n - 1, replaceFrom));
        replaceTo = Math.max(replaceFrom, Math.min(n - 1, replaceTo));
    }

    const inheritedMusic = Boolean(pts[replaceFrom]?.musicActive ?? pts[startIdx]?.musicActive ?? true);

    // 清除舊區段上可能殘留的 isSegmentStart 斷點旗標，確保新線段直接連入主路線不產生斷裂或分岔
    const replacementPoints = strokeCoordsOrdered.map(([lng, lat], idx) => ({
        lng: Number(Number(lng).toFixed(6)),
        lat: Number(Number(lat).toFixed(6)),
        time: Date.now() + idx * 400,
        musicActive: inheritedMusic,
        music: inheritedMusic,
        bearing: 0,
        isKeyNode: true
    }));

    const removedCount = (replaceTo - replaceFrom + 1);
    pts.splice(replaceFrom, removedCount, ...replacementPoints);
    // 確保接合後的下一點不帶 isSegmentStart，讓覆蓋後的路線保持單一連續主路線
    const afterSpliceIdx = replaceFrom + replacementPoints.length;
    if (afterSpliceIdx < pts.length && pts[afterSpliceIdx]?.isSegmentStart) {
        delete pts[afterSpliceIdx].isSegmentStart;
    }
    if (replaceFrom < pts.length && pts[replaceFrom]?.isSegmentStart) {
        delete pts[replaceFrom].isSegmentStart;
    }

    route.points = pts;

    freehandSpliceStartIdx = -1;
    isFreehandDrawing = false;
    freehandStartIndex = -1;
    freehandStrokeCoords = [];
    freehandDraftCoords = [];
    updateFreehandTempLayer([]);

    syncRouteMarkersAndIndicesAfterSpline(route, preservedStops, false);
    vibrate([40, 30, 40]);

    updateRouteLayers(route.points, 0);
    try {
        map.getSource('bg-route')?.setData(cachedBgRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-music')?.setData(cachedMusicRouteGeoJSON || emptyGeoJSON());
        map.getSource('route-Silent')?.setData(cachedSilentRouteGeoJSON || emptyGeoJSON());
        map.getSource('freehand-temp-source')?.setData(emptyGeoJSON());
        if (typeof map.triggerRepaint === 'function') map.triggerRepaint();
    } catch (e) {}

    renderEditableRouteMarkers(route);
    renderFreehandSpliceNodes(route);

    if (isEditingMode && editSubMode === 'freehand') {
        try { map.dragPan.disable(); } catch (e) {}
    }
    ensureEditorMapZoomEnabled();

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `✅ 已用新畫手繪軌跡覆蓋替換原路段（替換舊點 ${removedCount} 處 → 新軌跡 ${replacementPoints.length} 點，可按「↩️ 上一步」還原）`;
    }
}

function applySpliceBetweenNodes(route, startIdx, endIdx, rawCoords) {
    applyPureFreehandCoordsToRoute(route, startIdx, rawCoords, endIdx);
}

function applyExtendFromEndpoint(route, anchorIdx, rawCoords) {
    applyPureFreehandCoordsToRoute(route, anchorIdx, rawCoords, -1);
}

// ==========================================
// ✂️ 刪除多餘路線（單點刪除 ／ 刪除此點之前 ／ 刪除此點之後 — 供跟隨節點懸浮修剪氣泡呼叫）
// ==========================================
async function executeDeleteSingleSelectedNode() {
    const route = getActiveWorkingRoute();
    if (!isEditingMode || !route || !Array.isArray(route.points)) return;
    const pts = route.points;
    const delIdx = selectedEditNodeIdx;
    if (delIdx < 0 || delIdx >= pts.length) return;
    if (pts.length <= 2) {
        alert('⚠️ 路線至少需保留 2 個軌跡點，無法再刪除節點！');
        return;
    }

    pushEditUndoSnapshot(route);

    const prevPtsLen = pts.length;
    const removedWasSegmentStart = Boolean(pts[delIdx] && pts[delIdx].isSegmentStart);
    const removedSegWeekdays = Array.isArray(pts[delIdx]?.segmentWeekdays)
        ? [...pts[delIdx].segmentWeekdays]
        : null;

    const preservedStops = pts.reduce((acc, p, idx) => {
        if (p && p.is_stop) {
            acc.push({
                origIdx: idx,
                lng: p.lng,
                lat: p.lat,
                stop_name: p.stop_name,
                scheduled_time: p.scheduled_time,
                _origProgressRatio: (typeof p._origProgressRatio === 'number' && Number.isFinite(p._origProgressRatio))
                    ? p._origProgressRatio
                    : (idx / Math.max(1, prevPtsLen - 1))
            });
        }
        return acc;
    }, []);

    const removedNodeNum = delIdx + 1;
    const canBridgeWithOsrm = Boolean(
        editorAutoSnapRoad &&
        delIdx > 0 &&
        delIdx < pts.length - 1 &&
        !pts[delIdx].isSegmentStart &&
        !pts[delIdx + 1].isSegmentStart
    );

    const shiftDaySegmentsAfterNodeDelete = (insertedCnt) => {
        if (!Array.isArray(route.daySegments) || route.daySegments.length === 0) return;
        const delta = insertedCnt - 1;
        const maxValidIdx = Math.max(0, route.points.length - 1);
        route.daySegments = route.daySegments
            .map(seg => {
                if (!seg || typeof seg.startIdx !== 'number' || typeof seg.endIdx !== 'number') return null;
                let s = seg.startIdx;
                let e = seg.endIdx;
                if (s > delIdx) s += delta;
                if (e >= delIdx) e += delta;
                s = Math.min(Math.max(0, s), maxValidIdx);
                e = Math.min(Math.max(0, e), maxValidIdx);
                if (e <= s) return null;
                return { ...seg, startIdx: s, endIdx: e };
            })
            .filter(Boolean);
    };

    if (canBridgeWithOsrm) {
        const reqSeq = ++editorLocalSnapRequestSeq;
        const prevPt = pts[delIdx - 1];
        const nextPt = pts[delIdx + 1];
        const bridgeMusic = Boolean(prevPt.musicActive !== undefined ? prevPt.musicActive : prevPt.music);
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) {
            promptEl.innerText = `🧲 正在刪除節點 #${removedNodeNum} 並僅局部貼齊相鄰段...`;
        }
        const bridgeRes = await fetchPointToPointFootRoadGeometry(prevPt.lng, prevPt.lat, nextPt.lng, nextPt.lat);
        if (reqSeq !== editorLocalSnapRequestSeq || !isEditingMode || route !== getActiveWorkingRoute()) return;

        const bridgeMidPts = (bridgeRes && bridgeRes.usedOsrm && Array.isArray(bridgeRes.coords) && bridgeRes.coords.length > 2)
            ? bridgeRes.coords.slice(1, -1).map(([lng, lat], k) => ({
                lng: Number(Number(lng).toFixed(6)),
                lat: Number(Number(lat).toFixed(6)),
                time: (Number(prevPt.time) || Date.now()) + k,
                musicActive: bridgeMusic,
                music: bridgeMusic,
                bearing: 0
            }))
            : [];

        // 嚴格凍結 0..i-1 與 i+1..終點，僅替換被刪除的單一節點區間
        route.points = [...pts.slice(0, delIdx), ...bridgeMidPts, ...pts.slice(delIdx + 1)];
        shiftDaySegmentsAfterNodeDelete(bridgeMidPts.length);
        selectedEditNodeIdx = Math.min(delIdx, route.points.length - 1);
        rebindRouteMarkersByOriginalCoords(
            route,
            preservedStops,
            true,
            Math.max(1, delIdx),
            delIdx + bridgeMidPts.length + 1,
            { deletedIdx: delIdx, prevPtsLen, insertedCount: bridgeMidPts.length }
        );
    } else {
        // 純手動直線模式（或首尾／斷點處）：僅移除第 i 點，0..i-1 與 i+1..終點座標完全凍結
        pts.splice(delIdx, 1);
        // 若被刪節點為獨立分段起點且後方仍有節點，將 isSegmentStart 傳遞給下一個保留節點避免兩段硬連成直線
        if (removedWasSegmentStart && delIdx > 0 && delIdx < pts.length && pts[delIdx]) {
            pts[delIdx].isSegmentStart = true;
            if (removedSegWeekdays && !Array.isArray(pts[delIdx].segmentWeekdays)) {
                pts[delIdx].segmentWeekdays = removedSegWeekdays;
            }
        }
        shiftDaySegmentsAfterNodeDelete(0);
        selectedEditNodeIdx = Math.min(delIdx, pts.length - 1);
        rebindRouteMarkersByOriginalCoords(
            route,
            preservedStops,
            true,
            Math.max(1, delIdx),
            delIdx + 1,
            { deletedIdx: delIdx, prevPtsLen, insertedCount: 0 }
        );
    }

    vibrate(35);
    updateRouteLayers(route.points, 0);
    renderEditableRouteMarkers(route);
    renderPathEditNodes(route);
    updateNodeTrimPanelUI(route);

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `🗑️ 已刪除節點 #${removedNodeNum}（其餘路段凍結，目前總距離 ${route.distance} km）`;
    }
}

function executeTrimBeforeSelectedNode() {
    const route = getActiveWorkingRoute();
    if (!isEditingMode || !route || !Array.isArray(route.points)) return;
    const pts = route.points;
    if (selectedEditNodeIdx < 0 || selectedEditNodeIdx >= pts.length) return;

    if (selectedEditNodeIdx === 0) {
        alert('ℹ️ 目前選取的已經是路線「起點 (S)」，前方沒有多餘路線可刪除！');
        return;
    }
    if (pts.length - selectedEditNodeIdx < 2) {
        alert('⚠️ 修剪後路線至少需保留 2 個軌跡點！請選擇更前面的節點。');
        return;
    }

    const cutCount = selectedEditNodeIdx;
    pushEditUndoSnapshot(route);

    pts.splice(0, cutCount);
    pts[0].isKeyNode = true;
    selectedEditNodeIdx = 0;

    syncRouteMarkersAndIndicesAfterSpline(route, null, true);
    vibrate([40, 30, 40]);
    updateRouteLayers(route.points);
    renderEditableRouteMarkers(route);
    renderPathEditNodes(route);
    updateNodeTrimPanelUI(route);

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `✂️ 已修剪開頭多餘路線（刪除前 ${cutCount} 點，新總距離 ${route.distance} km）`;
    }
}

function executeTrimAfterSelectedNode() {
    const route = getActiveWorkingRoute();
    if (!isEditingMode || !route || !Array.isArray(route.points)) return;
    const pts = route.points;
    if (selectedEditNodeIdx < 0 || selectedEditNodeIdx >= pts.length) return;

    if (selectedEditNodeIdx === pts.length - 1) {
        alert('ℹ️ 目前選取的已經是路線「終點 (E)」，後方沒有多餘路線可刪除！');
        return;
    }
    if (selectedEditNodeIdx < 1) {
        alert('⚠️ 修剪後路線至少需保留 2 個軌跡點！請選擇更後面的節點。');
        return;
    }

    const cutCount = (pts.length - 1) - selectedEditNodeIdx;
    pushEditUndoSnapshot(route);

    pts.splice(selectedEditNodeIdx + 1, cutCount);
    pts[pts.length - 1].isKeyNode = true;
    selectedEditNodeIdx = pts.length - 1;

    syncRouteMarkersAndIndicesAfterSpline(route, null, true);
    vibrate([40, 30, 40]);
    updateRouteLayers(route.points);
    renderEditableRouteMarkers(route);
    renderPathEditNodes(route);
    updateNodeTrimPanelUI(route);

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `✂️ 已修剪尾端多餘路線（刪除後 ${cutCount} 點，新總距離 ${route.distance} km）`;
    }
}

if (btnDeleteSingleNode) btnDeleteSingleNode.onclick = executeDeleteSingleSelectedNode;
if (btnTrimBeforeNode) btnTrimBeforeNode.onclick = executeTrimBeforeSelectedNode;
if (btnTrimAfterNode) btnTrimAfterNode.onclick = executeTrimAfterSelectedNode;

function setEditSubMode(mode) {
    editSubMode = mode;
    activeDraggingEditNodeIdx = -1;
    ensureEditorMapZoomEnabled();
    if (mode === 'freehand' || mode === 'brush') {
        // 啟用「✍️ 手繪」或「✏️ 畫筆記號」模式：預設單指畫線、雙指平移／縮放（停用單指 dragPan 與 touchPitch，保留 touchZoomRotate）
        try { map.dragPan.disable(); } catch (e) {}
        try { map.touchPitch?.disable(); } catch (e) {}
    } else {
        try { map.dragPan.enable(); } catch (e) {}
        try { map.touchPitch?.enable(); } catch (e) {}
    }

    const inactiveClass = "text-gray-600 hover:bg-white/70 font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg transition-all active:scale-95 whitespace-nowrap flex items-center justify-center";
    if (modePathBtn) modePathBtn.className = (mode === 'path')
        ? "bg-emerald-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeFreehandBtn) modeFreehandBtn.className = (mode === 'freehand')
        ? "bg-orange-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeMarkerBtn) modeMarkerBtn.className = (mode === 'marker')
        ? "bg-blue-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeCalloutBtn) modeCalloutBtn.className = (mode === 'callout')
        ? "bg-rose-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeBrushBtn) modeBrushBtn.className = (mode === 'brush')
        ? "bg-pink-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeCustomPinBtn) modeCustomPinBtn.className = (mode === 'customPin')
        ? "bg-indigo-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeStickerBtn) modeStickerBtn.className = (mode === 'sticker')
        ? "bg-green-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;
    if (modeTextLabelBtn) modeTextLabelBtn.className = (mode === 'textLabel')
        ? "bg-teal-600 text-white font-black text-[10px] sm:text-[11px] px-0.5 py-1.5 rounded-lg shadow-sm transition-all active:scale-95 whitespace-nowrap flex items-center justify-center"
        : inactiveClass;

    const pathSnapToolbarEl = document.getElementById('pathSnapToolbar');
    if (pathSnapToolbarEl) {
        pathSnapToolbarEl.classList.toggle('hidden', mode !== 'path');
        if (mode === 'path') {
            syncEditorAutoSnapRoadUI();
            if (typeof syncEditorDayScheduleBtnUI === 'function') syncEditorDayScheduleBtnUI();
            if (typeof syncEditorAutoChainBtnUI === 'function') syncEditorAutoChainBtnUI();
        } else if (typeof cancelEditorDaySegmentPick === 'function') {
            cancelEditorDaySegmentPick();
        }
    }
    if (brushAnnotationToolbar) {
        brushAnnotationToolbar.classList.toggle('hidden', mode !== 'brush');
    }

    const promptEl = document.getElementById('editPromptText');
    if (typeof ensureStickerPalette === 'function') ensureStickerPalette().classList.toggle('hidden', mode !== 'sticker');
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    clearPendingCalloutAnchor();
    if (typeof clearLockedRoutePointPreviewMarker === 'function') {
        clearLockedRoutePointPreviewMarker();
    }
    editStep = 0;
    editStartIndex = -1;
    cancelActiveFreehandStroke(true);
    if (typeof cancelActiveBrushAnnotationStroke === 'function') {
        cancelActiveBrushAnnotationStroke();
    }

    const route = getActiveWorkingRoute();

    if (mode === 'path') {
        if (promptEl) {
            promptEl.className = "bg-emerald-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "🖐️ 按住節點可拖曳微調，點擊「+」插入轉折點，點擊節點可刪除或修剪頭尾";
        }
        renderPathEditNodes(route);
        updateNodeTrimPanelUI(route);
    } else if (mode === 'freehand') {
        selectedEditNodeIdx = -1;
        freehandSpliceStartIdx = -1;
        updateNodeTrimPanelUI(route);
        if (promptEl) {
            promptEl.className = "bg-orange-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "✍️ 單指畫線放開即可直接覆蓋替換原路線對應區段（雙指可縮放，可按「↩️ 上一步」還原）";
        }
        renderFreehandSpliceNodes(route);
    } else if (mode === 'marker') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        renderPathEditNodes(route);
        if (promptEl) {
            promptEl.className = "bg-blue-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "📍 請點擊線上白色節點或軌跡，選擇音樂開關區段『起點 (A點)』或新增語音提醒/站牌";
        }
    } else if (mode === 'callout') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        clearPathEditMarkers();
        if (promptEl) {
            promptEl.className = "bg-rose-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "📌 請先點擊地圖上的目標地點（錨點），再點擊旁邊空位放置文字框";
        }
    } else if (mode === 'brush') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        clearPathEditMarkers();
        if (promptEl) {
            promptEl.className = "bg-pink-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "✏️ 單指在地圖上自由畫圈、箭頭或禁行記號（雙指可縮放平移，點線條上✕可單筆刪除）";
        }
    } else if (mode === 'customPin') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        clearPathEditMarkers();
        if (promptEl) {
            promptEl.className = "bg-indigo-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "📍 請點擊地圖任意位置放置「自訂插釘」（可選水滴/倒錐/圓釘/旗幟/垃圾桶、顏色與文字提醒）";
        }
    } else if (mode === 'sticker') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        clearPathEditMarkers();
        if (promptEl) {
            promptEl.className = "bg-green-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "🗑️ 點地圖把垃圾桶貼圖貼上，貼好後點它可調大小、長按拖曳移動";
        }
    } else if (mode === 'textLabel') {
        selectedEditNodeIdx = -1;
        updateNodeTrimPanelUI(route);
        clearPathEditMarkers();
        if (promptEl) {
            promptEl.className = "bg-teal-600 text-white font-extrabold text-xs px-4 py-1.5 rounded-full shadow-lg pointer-events-auto transition-colors text-center max-w-md";
            promptEl.innerText = "🔤 請點擊地圖任意位置貼上「純文字標籤」（無插釘圖示，可選紅底/黃黑/藍底/白底，按住可拖曳移動）";
        }
    }
    if (route && isEditingMode) {
        renderEditableRouteMarkers(route);
    }
    updateUndoFreehandBtnUI();
    if (route) updateEditorLiveStatsUI(route);
}

if (modeMarkerBtn) modeMarkerBtn.onclick = () => setEditSubMode('marker');
if (modePathBtn) modePathBtn.onclick = () => setEditSubMode('path');
if (modeFreehandBtn) modeFreehandBtn.onclick = () => setEditSubMode('freehand');
if (modeCalloutBtn) modeCalloutBtn.onclick = () => setEditSubMode('callout');
if (modeBrushBtn) modeBrushBtn.onclick = () => setEditSubMode('brush');
if (modeCustomPinBtn) modeCustomPinBtn.onclick = () => setEditSubMode('customPin');
if (modeTextLabelBtn) modeTextLabelBtn.onclick = () => setEditSubMode('textLabel');
if (modeStickerBtn) modeStickerBtn.onclick = () => setEditSubMode('sticker');

if (btnUndoFreehand) {
    btnUndoFreehand.onclick = () => {
        if (!isEditingMode || freehandUndoStack.length === 0) return;
        const route = getActiveWorkingRoute();
        if (!route) return;
        editorLocalSnapRequestSeq++;
        const prevState = freehandUndoStack.pop();
        route.points = prevState.points;
        route.events = prevState.events;
        route.callouts = Array.isArray(prevState.callouts) ? prevState.callouts : [];
        route.brushStrokes = Array.isArray(prevState.brushStrokes) ? prevState.brushStrokes : [];
        route.customPins = Array.isArray(prevState.customPins) ? prevState.customPins : [];
        route.stickers = Array.isArray(prevState.stickers) ? prevState.stickers : [];
        route.textLabels = Array.isArray(prevState.textLabels) ? prevState.textLabels : [];
        clearPendingCalloutAnchor();
        selectedEditNodeIdx = (prevState.selectedEditNodeIdx !== undefined && prevState.selectedEditNodeIdx < route.points.length)
            ? prevState.selectedEditNodeIdx
            : -1;
        freehandSpliceStartIdx = (prevState.freehandSpliceStartIdx !== undefined && prevState.freehandSpliceStartIdx < route.points.length)
            ? prevState.freehandSpliceStartIdx
            : -1;
        cancelActiveFreehandStroke(true);
        if (typeof cancelActiveBrushAnnotationStroke === 'function') {
            cancelActiveBrushAnnotationStroke();
        }
        syncRouteMarkersAndIndicesAfterSpline(route);
        vibrate(30);
        updateRouteLayers(route.points);
        renderEditableRouteMarkers(route);
        renderPathEditNodes(route);
        updateNodeTrimPanelUI(route);
        updateUndoFreehandBtnUI();
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) {
            promptEl.innerText = `↩️ 已復原上一步！（剩餘可復原 ${freehandUndoStack.length} 步，總距離 ${route.distance} km）`;
        }
    };
}

// 綁定地圖容器的手繪延伸／剪接事件：
// - 手繪模式預設單指畫線（dragPan 停用）、雙指平移／縮放（touchZoomRotate 啟用）
// - 偵測到 >= 2 指立即取消未完成筆畫與暫存起點（防兩指時間差長出尖角）並交還地圖縮放平移；放開後完整重置狀態防卡死
// - 最小有效筆畫門檻 8 公尺（< 8m 視為誤觸自動取消）
(function setupFreehandSplineDrawing() {
    const canvasContainer = map.getCanvasContainer();
    const EDITOR_FREEHAND_MIN_STROKE_METERS = 8;

    function getLngLatFromClientXY(clientX, clientY) {
        const rect = canvasContainer.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        return map.unproject([x, y]);
    }

    function restoreFreehandModeMapGestures() {
        if (isEditingMode && editSubMode === 'freehand') {
            try { map.dragPan.disable(); } catch (e) {}
        } else {
            try { map.dragPan.enable(); } catch (e) {}
        }
        ensureEditorMapZoomEnabled();
    }

    function handleStrokeStart(clientX, clientY, rawEvent) {
        if (!isEditingMode || editSubMode !== 'freehand') return;
        ensureEditorMapZoomEnabled();

        const targetEl = rawEvent?.target;
        if (targetEl && targetEl.closest && targetEl.closest('.music-marker, .shared-pin-wrapper, .fleet-truck-marker, .callout-box-marker, .callout-anchor-marker')) {
            return;
        }

        const route = getActiveWorkingRoute();
        if (!route || !Array.isArray(route.points) || route.points.length < 2) return;

        const lngLat = getLngLatFromClientXY(clientX, clientY);
        const pts = route.points;

        // 若使用者有預先點選鎖定某顆覆蓋起點錨點 (freehandSpliceStartIdx)，優先採用；否則傳 -1 交由放開時的起終點與路廊覆蓋演算法自動對齊替換區段
        const activeStartIdx = (freehandSpliceStartIdx >= 0 && freehandSpliceStartIdx < pts.length)
            ? freehandSpliceStartIdx
            : -1;

        // 停用單指 dragPan 避免畫面跟著單指跑，同時保留 touchZoomRotate 與 scrollZoom 開啟
        try { map.dragPan.disable(); } catch (e) {}
        ensureEditorMapZoomEnabled();

        isFreehandDrawing = true;
        freehandStartIndex = activeStartIdx;
        freehandStrokeCoords = [[Number(lngLat.lng.toFixed(6)), Number(lngLat.lat.toFixed(6))]];
    }

    function handleStrokeMove(clientX, clientY) {
        if (!isFreehandDrawing || !isEditingMode || editSubMode !== 'freehand') return;
        if (freehandStrokeCoords.length === 0) return;

        const lngLat = getLngLatFromClientXY(clientX, clientY);
        const curLng = Number(lngLat.lng.toFixed(6));
        const curLat = Number(lngLat.lat.toFixed(6));
        const [lastLng, lastLat] = freehandStrokeCoords[freehandStrokeCoords.length - 1];
        const distM = getDistanceKm(lastLng, lastLat, curLng, curLat) * 1000;

        // 基礎防抖過濾：移動距離 >= 3.8m（約 3~5 公尺門檻）才記錄手繪座標點
        if (distM >= 3.8) {
            freehandStrokeCoords.push([curLng, curLat]);
            updateFreehandTempLayer(freehandStrokeCoords);
        }
    }

    function handleStrokeEnd() {
        if (!isFreehandDrawing) return;
        isFreehandDrawing = false;
        restoreFreehandModeMapGestures();

        const route = getActiveWorkingRoute();
        if (!route || !Array.isArray(route.points) || route.points.length < 2 || freehandStrokeCoords.length < 2) {
            updateFreehandTempLayer([]);
            freehandStrokeCoords = [];
            freehandStartIndex = -1;
            return;
        }

        const startIndex = freehandStartIndex;

        let strokeLenM = 0;
        for (let i = 1; i < freehandStrokeCoords.length; i++) {
            strokeLenM += getDistanceKm(
                freehandStrokeCoords[i - 1][0], freehandStrokeCoords[i - 1][1],
                freehandStrokeCoords[i][0], freehandStrokeCoords[i][1]
            ) * 1000;
        }
        // 最小有效筆畫門檻：移動距離小於 8 公尺視為誤觸自動取消，不修改路線
        if (strokeLenM < EDITOR_FREEHAND_MIN_STROKE_METERS) {
            updateFreehandTempLayer([]);
            freehandStrokeCoords = [];
            freehandStartIndex = -1;
            return;
        }

        // 放開手指（touchend / pointerup / mouseup）時：
        // 直接依據手繪起點與終點（以及沿途靠近既有路線的區段）覆蓋／替換原本主路線上對應的那一段節點，把新畫的手繪軌跡接進去，不在旁邊多出一條平行線或分岔
        const committedStroke = freehandStrokeCoords.slice();
        freehandStrokeCoords = [];
        freehandStartIndex = -1;
        applyPureFreehandCoordsToRoute(route, startIndex, committedStroke, -1);
    }

    let isMultiTouchGestureActive = false;
    let pendingEditorTouch = null;
    let activeEditorDrawTouchId = null;

    function clearPendingEditorTouch() {
        pendingEditorTouch = null;
        activeEditorDrawTouchId = null;
    }

    function abortStrokeForMultiTouch(rawEvent) {
        isMultiTouchGestureActive = true;
        clearPendingEditorTouch();
        // 立即取消／清除尚未完成的當前手繪筆畫與誤觸起點（避免雙指落點時間差長出雜線）
        isFreehandDrawing = false;
        freehandStartIndex = -1;
        freehandStrokeCoords = [];
        updateFreehandTempLayer(freehandDraftCoords.length >= 2 ? freehandDraftCoords : []);
        // 雙指手勢期間交還完整控制權給 MapLibre 原生雙指平移 (dragPan/touchPan) 與縮放 (touchZoomRotate)
        try { map.dragPan.enable(); } catch (err) {}
        ensureEditorMapZoomEnabled();
        // 若由單指移動中途按下第 2 指（touchmove 階段切換），主動補觸發 MapLibre touchstart 初始化以確保 _touchPan 立即啟用雙指平移
        try {
            if (rawEvent && rawEvent.type === 'touchmove' && map.dragPan?._touchPan && !map.dragPan._touchPan.isActive()) {
                map._handlers?.handleEvent?.(rawEvent, 'touchstart');
            }
        } catch (err) {}
    }

    // 重要：必須使用 capture: true（捕獲階段），確保在 MapLibre 內部冒泡監聽器執行前先一步啟用 map.dragPan，否則 MapLibre TouchPanHandler 會因錯失 touchstart 而無法雙指平移
    canvasContainer.addEventListener('touchstart', (e) => {
        if (!isEditingMode || editSubMode !== 'freehand') return;
        ensureEditorMapZoomEnabled();
        if (!e.touches || e.touches.length === 0) return;

        // 最高優先：只要螢幕上同時有 2 根以上手指，立即中斷畫線並直接 return 放行給 MapLibre（嚴禁 preventDefault / stopPropagation）
        if (e.touches.length >= 2) {
            abortStrokeForMultiTouch(e);
            return;
        }

        // 雙指操作尚未全部離手前，嚴禁轉為單指畫線
        if (isMultiTouchGestureActive) return;

        if (e.touches.length === 1) {
            try { map.dragPan.disable(); } catch (err) {}
            const touch = e.touches[0];
            pendingEditorTouch = {
                id: touch.identifier,
                x: touch.clientX,
                y: touch.clientY,
                time: Date.now(),
                target: e.target
            };
            activeEditorDrawTouchId = touch.identifier;
        }
    }, { passive: true, capture: true });

    canvasContainer.addEventListener('touchmove', (e) => {
        if (!isEditingMode || editSubMode !== 'freehand') return;
        if (!e.touches || e.touches.length === 0) return;

        // 最高優先：偵測到多點觸控立即回溯清除誤觸起手點並直接放行給 MapLibre 雙指平移／縮放
        if (e.touches.length >= 2) {
            abortStrokeForMultiTouch(e);
            return;
        }

        if (isMultiTouchGestureActive) return;

        const touch = e.touches[0];
        if (activeEditorDrawTouchId !== null && touch.identifier !== activeEditorDrawTouchId) return;

        // 若尚在單指起筆緩衝期：確認位移 >= 6px 或持續單指 >= 55ms 後才真正進入畫線，避免兩指落點時間差誤畫
        if (!isFreehandDrawing && pendingEditorTouch) {
            const movedPx = Math.hypot(touch.clientX - pendingEditorTouch.x, touch.clientY - pendingEditorTouch.y);
            const elapsedMs = Date.now() - pendingEditorTouch.time;
            if (movedPx < 6 && elapsedMs < 55) return;

            const startSnap = pendingEditorTouch;
            pendingEditorTouch = null;
            handleStrokeStart(startSnap.x, startSnap.y, { target: startSnap.target });
            if (!isFreehandDrawing) return;
        }

        if (!isFreehandDrawing) return;

        // 僅在確認單指畫線後才停用單指 dragPan 並 preventDefault（嚴禁 stopPropagation 以保留底層多點偵測）
        try { map.dragPan.disable(); } catch (err) {}
        if (e.cancelable) e.preventDefault();
        handleStrokeMove(touch.clientX, touch.clientY);
    }, { passive: false, capture: true });

    const handleEditorTouchRelease = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        if (!isEditingMode || editSubMode !== 'freehand') {
            if (remaining === 0) {
                isMultiTouchGestureActive = false;
                clearPendingEditorTouch();
                isFreehandDrawing = false;
                freehandStartIndex = -1;
                freehandStrokeCoords = [];
            }
            return;
        }

        if (isMultiTouchGestureActive) {
            clearPendingEditorTouch();
            isFreehandDrawing = false;
            freehandStartIndex = -1;
            freehandStrokeCoords = [];
            if (remaining === 0) {
                // 必須等螢幕上所有手指完全離開（touches.length === 0）才解除多點鎖定
                isMultiTouchGestureActive = false;
                restoreFreehandModeMapGestures();
            }
            return;
        }

        if (remaining === 0) {
            clearPendingEditorTouch();
            if (isFreehandDrawing) {
                handleStrokeEnd();
            }
        }
    };

    canvasContainer.addEventListener('touchend', handleEditorTouchRelease, { passive: true });
    window.addEventListener('touchend', (e) => {
        if ((e.touches ? e.touches.length : 0) === 0 && (isMultiTouchGestureActive || isFreehandDrawing || pendingEditorTouch)) {
            handleEditorTouchRelease(e);
        }
    }, { passive: true });

    const handleEditorTouchCancel = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        clearPendingEditorTouch();
        isFreehandDrawing = false;
        freehandStartIndex = -1;
        freehandStrokeCoords = [];
        updateFreehandTempLayer(freehandDraftCoords.length >= 2 ? freehandDraftCoords : []);
        if (remaining === 0) {
            isMultiTouchGestureActive = false;
            restoreFreehandModeMapGestures();
        }
    };
    canvasContainer.addEventListener('touchcancel', handleEditorTouchCancel, { passive: true });
    window.addEventListener('touchcancel', (e) => {
        if ((e.touches ? e.touches.length : 0) === 0 && (isMultiTouchGestureActive || isFreehandDrawing || pendingEditorTouch)) {
            handleEditorTouchCancel(e);
        }
    }, { passive: true });

    // 滑鼠單擊拖曳畫線（滾輪縮放 map.scrollZoom 全程保持啟用）
    canvasContainer.addEventListener('mousedown', (e) => {
        if (!isEditingMode || editSubMode !== 'freehand' || e.button !== 0) return;
        handleStrokeStart(e.clientX, e.clientY, e);
    });

    window.addEventListener('mousemove', (e) => {
        if (!isEditingMode || editSubMode !== 'freehand' || !isFreehandDrawing) return;
        handleStrokeMove(e.clientX, e.clientY);
    });

    window.addEventListener('mouseup', () => {
        if (!isEditingMode || editSubMode !== 'freehand' || !isFreehandDrawing) return;
        handleStrokeEnd();
    });
})();

document.getElementById('editRouteBtn').onclick = () => {
    const hasRouteEditAuth = (typeof canCurrentUserEditRoutes === 'function')
        ? canCurrentUserEditRoutes()
        : (typeof canCurrentUserManageRoutes === 'function' ? canCurrentUserManageRoutes() : false);
    if (!hasRouteEditAuth) {
        alert('🔒 目前為一般隊員（唯讀）權限，僅限「✏️ 路線編輯員」、「🛡️ 授權路線管理者」或「🛠️ 開發者」可編輯路線！');
        return;
    }
    const route = savedRoutes[selectedRouteIdx];
    if (!route) return;

    isReviewingPendingMode = false;
    reviewingPendingId = null;
    targetRouteId = null;
    reviewingPendingRoute = null;
    if (pendingReviewBanner) pendingReviewBanner.classList.add('hidden');
    if (pendingReviewActionRow) pendingReviewActionRow.classList.add('hidden');
    if (normalEditActionRow) normalEditActionRow.classList.remove('hidden');

    isEditingMode = true;
    if (typeof cancelTemporaryCameraAutoResume === 'function') {
        cancelTemporaryCameraAutoResume();
    }
    editStep = 0;
    selectedEditNodeIdx = -1;
    freehandUndoStack = [];
    freehandSpliceStartIdx = -1;
    freehandDraftCoords = [];
    if (!Array.isArray(route.callouts)) route.callouts = [];
    if (!Array.isArray(route.brushStrokes)) route.brushStrokes = [];
    if (!Array.isArray(route.customPins)) route.customPins = [];
    if (!Array.isArray(route.textLabels)) route.textLabels = [];

    // 進入編輯模式前建立整份路線物件的完整深拷貝快照（含 points、distance、events、callouts、brushStrokes、customPins、textLabels、routeVersion、updatedAt、date、timeStr 等）
    originalRouteSnapshot = JSON.parse(JSON.stringify(route));
    originalEventsBackup = JSON.parse(JSON.stringify(route.events || []));
    originalPointsBackup = JSON.parse(JSON.stringify(route.points || []));
    originalCalloutsBackup = JSON.parse(JSON.stringify(route.callouts || []));
    originalBrushStrokesBackup = JSON.parse(JSON.stringify(route.brushStrokes || []));
    originalCustomPinsBackup = JSON.parse(JSON.stringify(route.customPins || []));
    originalTextLabelsBackup = JSON.parse(JSON.stringify(route.textLabels || []));

    // 以獨立深拷貝副本作為編輯期間的工作物件，確保任何拖曳或增刪節點皆不會污染原始快照
    savedRoutes[selectedRouteIdx] = JSON.parse(JSON.stringify(originalRouteSnapshot));
    const workingRoute = savedRoutes[selectedRouteIdx];
    lockRouteMarkersOriginalCoordsAndProgress(workingRoute);

    document.getElementById('routeDetailUI').classList.add('hidden');
    document.getElementById('editRouteBar').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = `編輯：${workingRoute.name}`;

    // 每次進入路線編輯器預設啟用「純手動（不貼路）」模式，避免拖曳／新增節點時被自動貼路干擾直角拉點
    editorAutoSnapRoad = false;
    editorLocalSnapRequestSeq++;
    syncEditorAutoSnapRoadUI();

    ensureEditorMapZoomEnabled();
    setEditSubMode('path');
    renderEditableRouteMarkers(workingRoute);
};

// 🔒 編輯前鎖定所有附屬標記（黃色提醒點 / 時刻站牌）的原始經緯度與相對進度比例，避免節點增刪導致陣列索引位移
function lockRouteMarkersOriginalCoordsAndProgress(route) {
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;
    const pts = route.points;
    const maxIdx = Math.max(1, pts.length - 1);

    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p && p.is_stop && (typeof p._origProgressRatio !== 'number' || !Number.isFinite(p._origProgressRatio))) {
            p._origProgressRatio = i / maxIdx;
        }
    }

    (route.events || []).forEach(ev => {
        if (!ev || ev.type !== 'alert') return;
        const evIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < pts.length)
            ? ev.pointIndex
            : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < pts.length) ? ev.ptIdx : -1);
        const lngNum = Number(ev.lng);
        const latNum = Number(ev.lat);
        if ((!Number.isFinite(lngNum) || !Number.isFinite(latNum)) && evIdx >= 0) {
            ev.lng = pts[evIdx].lng;
            ev.lat = pts[evIdx].lat;
        }
        if (typeof ev._origProgressRatio !== 'number' || !Number.isFinite(ev._origProgressRatio)) {
            if (evIdx >= 0) {
                ev._origProgressRatio = evIdx / maxIdx;
            } else if (Number.isFinite(Number(ev.lng)) && Number.isFinite(Number(ev.lat))) {
                const snapped = findNearestRoutePointIndexForReminder(pts, Number(ev.lng), Number(ev.lat), -1, null);
                if (snapped) {
                    ev._origProgressRatio = snapped.idx / maxIdx;
                }
            }
        }
    });
}

// 🧹 儲存前清除編輯期暫存的 _origProgressRatio 欄位，保持路線資料結構乾淨
function cleanupRouteMarkersTempEditorMeta(route) {
    if (!route) return;
    if (Array.isArray(route.points)) {
        route.points.forEach(p => {
            if (p && '_origProgressRatio' in p) delete p._origProgressRatio;
        });
    }
    if (Array.isArray(route.events)) {
        route.events.forEach(ev => {
            if (ev && '_origProgressRatio' in ev) delete ev._origProgressRatio;
        });
    }
}

// 🎯 兩階段「精準座標優先」節點重綁定：
// 1) 未更動路段優先找經緯度誤差 < 1e-6 的完全吻合節點（0 誤差鎖定，多點重合時取最接近原進度比例者）
// 2) 若原節點已被刪除或重畫，改找最近節點並以相對進度比例加權，防止雙向／折返重疊路段誤吸至對向車道
function findNearestRoutePointIndexForReminder(pts, lng, lat, preferredIdx = -1, preferredRatio = null) {
    if (!Array.isArray(pts) || pts.length === 0) return null;
    const targetLng = Number(lng);
    const targetLat = Number(lat);
    if (!Number.isFinite(targetLng) || !Number.isFinite(targetLat)) return null;

    const maxIdx = Math.max(1, pts.length - 1);
    const hasPreferredIdx = (typeof preferredIdx === 'number' && preferredIdx >= 0 && preferredIdx < pts.length);
    const effectiveRatio = (typeof preferredRatio === 'number' && Number.isFinite(preferredRatio) && preferredRatio >= 0 && preferredRatio <= 1)
        ? preferredRatio
        : (hasPreferredIdx ? (preferredIdx / maxIdx) : null);

    // 階段 1：精準座標完全吻合優先（誤差 < 0.000001 度，約 10 公分內），確保未修改路段的提醒點零位移
    const EXACT_COORD_EPS = 1e-6;
    let exactBestIdx = -1;
    let exactBestRatioDiff = Infinity;
    for (let i = 0; i < pts.length; i++) {
        if (Math.abs(pts[i].lng - targetLng) < EXACT_COORD_EPS && Math.abs(pts[i].lat - targetLat) < EXACT_COORD_EPS) {
            if (effectiveRatio !== null) {
                const ratioDiff = Math.abs((i / maxIdx) - effectiveRatio);
                if (ratioDiff < exactBestRatioDiff) {
                    exactBestRatioDiff = ratioDiff;
                    exactBestIdx = i;
                }
            } else {
                exactBestIdx = i;
                break;
            }
        }
    }
    if (exactBestIdx !== -1) {
        return { idx: exactBestIdx, pt: pts[exactBestIdx], distMeters: 0, exactMatch: true };
    }

    // 階段 2：原節點已刪除或重畫時，吸附至最近節點並搭配相對進度比例懲罰，避免去回程雙向路段跨趟誤吸
    let bestScore = Infinity;
    let bestIdx = 0;
    let bestDistM = Infinity;

    for (let i = 0; i < pts.length; i++) {
        const dMeters = getDistanceKm(targetLng, targetLat, pts[i].lng, pts[i].lat) * 1000;
        let score = dMeters;
        if (effectiveRatio !== null) {
            const ratioDiff = Math.abs((i / maxIdx) - effectiveRatio);
            if (ratioDiff > 0.12) {
                score += Math.min(25, (ratioDiff - 0.12) * 60);
            }
        }
        if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
            bestDistM = dMeters;
        }
    }
    return { idx: bestIdx, pt: pts[bestIdx], distMeters: bestDistM, exactMatch: false };
}

function renderEditableRouteMarkers(route, autoFocusCalloutId = null) {
    clearDomMarkers();
    const pts = route.points;
    if (!pts || pts.length === 0) return;
    const visualPts = (typeof computeVisualRightOffsetCoords === 'function') ? computeVisualRightOffsetCoords(pts) : null;
    addPinMarker([pts[0].lng, pts[0].lat], '<div class="pin-s"><span>S</span></div>');
    addPinMarker([pts[pts.length-1].lng, pts[pts.length-1].lat], '<div class="pin-e"><span>E</span></div>');

    const alertStackCountByKey = new Map();
    (route.events || []).forEach((ev, idx) => {
        const evIdx = getEventBoundPointIndex(ev, pts.length);
        const renderLngLat = resolveVisualLngLatForPoint(pts, visualPts, evIdx, ev.lng, ev.lat);
        if (ev.type === 'alert') {
            const stackKey = evIdx >= 0 ? `idx_${evIdx}` : `${Number(ev.lng).toFixed(5)},${Number(ev.lat).toFixed(5)}`;
            const stackIdx = alertStackCountByKey.get(stackKey) || 0;
            alertStackCountByKey.set(stackKey, stackIdx + 1);
            const alertMarker = createCompactAlertPinMarker(route, ev, idx, {
                lngLat: renderLngLat,
                offsetY: -4 - stackIdx * 34
            });
            if (alertMarker && typeof alertMarker.setDraggable === 'function') {
                alertMarker.setDraggable(true);
                alertMarker.on('dragstart', () => {
                    pushEditUndoSnapshot(route);
                });
                alertMarker.on('dragend', () => {
                    const newLngLat = alertMarker.getLngLat();
                    const prefIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < pts.length)
                        ? ev.pointIndex
                        : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < pts.length) ? ev.ptIdx : selectedEditNodeIdx);
                    const snapped = findNearestRoutePointIndexForReminder(pts, newLngLat.lng, newLngLat.lat, prefIdx);
                    if (snapped && snapped.pt) {
                        ev.lng = snapped.pt.lng;
                        ev.lat = snapped.pt.lat;
                        ev.pointIndex = snapped.idx;
                        ev.ptIdx = snapped.idx;
                        ev.bearing = snapped.pt.bearing || 0;
                    }
                    renderEditableRouteMarkers(route);
                });
            }
            return;
        }
        const badgeClass = ev.type === 'on' ? 'music-on-pin' : 'music-off-pin';
        const iconClass = ev.type === 'on' ? 'fa-music' : 'fa-volume-xmark';
        const text = ev.type === 'on' ? '開' : '關';
        const wrapperEl = document.createElement('div');
        wrapperEl.className = 'pin-se-wrapper';
        const markerEl = document.createElement('div');
        markerEl.className = `music-marker ${badgeClass} cursor-grab active:cursor-grabbing`;
        markerEl.innerHTML = `<i class="fa-solid ${iconClass}"></i> ${text}`;
        wrapperEl.appendChild(markerEl);
        const m = new maplibregl.Marker({
            element: wrapperEl,
            anchor: 'center',
            draggable: true,
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        }).setLngLat(renderLngLat).addTo(map);
        m.on('dragstart', () => {
            pushEditUndoSnapshot(route);
        });
        m.on('dragend', () => {
            const newLngLat = m.getLngLat();
            const prefIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < pts.length)
                ? ev.pointIndex
                : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < pts.length) ? ev.ptIdx : selectedEditNodeIdx);
            const snapped = findNearestRoutePointIndexForReminder(pts, newLngLat.lng, newLngLat.lat, prefIdx);
            if (snapped && snapped.pt) {
                ev.lng = snapped.pt.lng;
                ev.lat = snapped.pt.lat;
                ev.pointIndex = snapped.idx;
                ev.ptIdx = snapped.idx;
                ev.bearing = snapped.pt.bearing || 0;
            }
            renderEditableRouteMarkers(route);
        });
        domMarkers.push(m);
    });

    (route.points || []).forEach((p, idx) => {
        if (p.is_stop) {
            const stopLngLat = resolveVisualLngLatForPoint(pts, visualPts, idx, p.lng, p.lat);
            const sharesNodeWithAlert = hasAlertAtSameRouteNode(route, pts, idx, p);
            const wrapperEl = document.createElement('div');
            wrapperEl.className = 'stop-pin-wrapper';
            const markerEl = document.createElement('div');
            markerEl.className = `music-marker bg-indigo-600 border border-white shadow-lg cursor-grab active:cursor-grabbing`;
            markerEl.innerHTML = `<i class="fa-regular fa-clock"></i> ${p.scheduled_time} <i class="fa-solid fa-pen ml-1 opacity-70"></i>`;
            wrapperEl.appendChild(markerEl);
            
            const m = new maplibregl.Marker({
                element: wrapperEl,
                anchor: sharesNodeWithAlert ? 'top' : 'center',
                offset: sharesNodeWithAlert ? [0, 4] : [0, 0],
                draggable: true,
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            }).setLngLat(stopLngLat).addTo(map);

            m.on('dragstart', () => {
                pushEditUndoSnapshot(route);
            });

            m.on('dragend', () => {
                const newLngLat = m.getLngLat();
                let minDist = Infinity, newIdx = idx;
                route.points.forEach((rp, i) => {
                    let d = getDistanceKm(newLngLat.lng, newLngLat.lat, rp.lng, rp.lat);
                    if (d < minDist) { minDist = d; newIdx = i; }
                });
                
                if (newIdx !== idx) {
                    route.points[newIdx].is_stop = true;
                    route.points[newIdx].stop_name = p.stop_name;
                    route.points[newIdx].scheduled_time = p.scheduled_time;
                    delete route.points[idx].is_stop; delete route.points[idx].stop_name; delete route.points[idx].scheduled_time;
                }
                renderEditableRouteMarkers(route); 
            });

            markerEl.onclick = (e) => {
                e.stopPropagation();
                openStopModalForEdit(route, idx);
            };
            domMarkers.push(m);
        }
    });

    renderRouteCallouts(route, true, autoFocusCalloutId);
    renderRouteBrushStrokesEditable(route);
    renderRouteCustomPins(route, true);
    renderRouteStickers(route, true);
    renderRouteTextLabels(route, true);
}

// ==========================================
// ✏️ 路線編輯模式專屬：「畫筆記號」與「📍 自訂插釘」引擎（獨立於主軌跡，絕不改動清運主軌跡座標與總距離）
// ==========================================
let currentBrushAnnotationColor = '#ef4444'; // 預設紅 (#ef4444 | #f59e0b | #3b82f6 | #ffffff)
let isBrushAnnotationDrawing = false;
let brushAnnotationDraftCoords = [];

function updateRouteBrushStrokesLayer(route) {
    const strokes = Array.isArray(route?.brushStrokes) ? route.brushStrokes : [];
    const features = [];
    strokes.forEach((st, idx) => {
        if (!st || !Array.isArray(st.coords) || st.coords.length < 2) return;
        features.push({
            type: 'Feature',
            properties: {
                id: st.id || `br_${idx}`,
                color: st.color || '#ef4444',
                width: Number(st.width) || 5
            },
            geometry: {
                type: 'LineString',
                coordinates: st.coords
            }
        });
    });

    cachedBrushStrokesGeoJSON = {
        type: 'FeatureCollection',
        features
    };

    if (brushStrokeCountText) {
        brushStrokeCountText.textContent = String(features.length);
    }
    if (btnBrushUndoStroke) {
        btnBrushUndoStroke.disabled = (features.length === 0);
    }

    if (!map) return;
    try {
        ensureCustomRouteSourcesAndLayers();
        const src = map.getSource('route-brush-strokes-source');
        if (src && typeof src.setData === 'function') {
            src.setData(cachedBrushStrokesGeoJSON);
        }
    } catch (e) {}
}
window.updateRouteBrushStrokesLayer = updateRouteBrushStrokesLayer;

function updateBrushDraftLayer(coords, color = currentBrushAnnotationColor) {
    const valid = Array.isArray(coords) && coords.length >= 2;
    cachedBrushDraftGeoJSON = valid
        ? {
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                properties: { color: color || '#ef4444' },
                geometry: { type: 'LineString', coordinates: coords }
            }]
        }
        : emptyGeoJSON();

    if (!map) return;
    try {
        ensureCustomRouteSourcesAndLayers();
        const src = map.getSource('route-brush-draft-source');
        if (src && typeof src.setData === 'function') {
            src.setData(cachedBrushDraftGeoJSON);
        }
    } catch (e) {}
}
window.updateBrushDraftLayer = updateBrushDraftLayer;

function cancelActiveBrushAnnotationStroke() {
    isBrushAnnotationDrawing = false;
    brushAnnotationDraftCoords = [];
    updateBrushDraftLayer([]);
    if (isEditingMode && (editSubMode === 'brush' || editSubMode === 'freehand')) {
        try { map.dragPan.disable(); } catch (e) {}
    } else {
        try { map.dragPan.enable(); } catch (e) {}
    }
    ensureEditorMapZoomEnabled();
}

function renderRouteBrushStrokesEditable(route) {
    if (!route) {
        updateRouteBrushStrokesLayer(null);
        return;
    }
    if (!Array.isArray(route.brushStrokes)) {
        route.brushStrokes = [];
    }
    updateRouteBrushStrokesLayer(route);

    // 在「✏️ 畫筆」子模式下，於每筆畫筆記號的中點顯示一個輕量「✕」刪除鈕，方便單筆點擊刪除
    if (isEditingMode && editSubMode === 'brush') {
        route.brushStrokes.forEach((st, sIdx) => {
            if (!st || !Array.isArray(st.coords) || st.coords.length < 2) return;
            const midPt = st.coords[Math.floor(st.coords.length / 2)];
            if (!Array.isArray(midPt) || midPt.length < 2) return;

            const wrapEl = document.createElement('div');
            wrapEl.className = 'brush-stroke-delete-marker';
            const pillEl = document.createElement('button');
            pillEl.type = 'button';
            pillEl.className = 'brush-stroke-delete-pill';
            pillEl.style.borderColor = st.color === '#ffffff' ? '#38bdf8' : (st.color || '#ef4444');
            pillEl.innerHTML = '<span>✏️✕</span>';
            pillEl.title = '點擊刪除此筆畫筆記號';
            ['pointerdown', 'mousedown', 'touchstart'].forEach(evtName => {
                pillEl.addEventListener(evtName, (ev) => ev.stopPropagation(), { passive: true });
            });
            pillEl.addEventListener('click', (ev) => {
                ev.stopPropagation();
                pushEditUndoSnapshot(route);
                route.brushStrokes.splice(sIdx, 1);
                vibrate(25);
                renderEditableRouteMarkers(route);
                const promptEl = document.getElementById('editPromptText');
                if (promptEl && editSubMode === 'brush') {
                    promptEl.innerText = `🗑️ 已刪除單筆畫筆記號！（目前剩餘 ${route.brushStrokes.length} 筆，可按「↩️ 上一步」復原）`;
                }
            });
            wrapEl.appendChild(pillEl);

            const m = new maplibregl.Marker({
                element: wrapEl,
                anchor: 'center',
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            }).setLngLat([Number(midPt[0]), Number(midPt[1])]).addTo(map);
            domMarkers.push(m);
        });
    }
}

// 綁定畫筆顏色選擇與「撤銷上一筆」按鈕
document.querySelectorAll('.brush-color-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pickedColor = btn.getAttribute('data-brush-color') || '#ef4444';
        currentBrushAnnotationColor = pickedColor;
        document.querySelectorAll('.brush-color-btn').forEach(b => {
            const isSel = (b.getAttribute('data-brush-color') === pickedColor);
            if (isSel) {
                b.classList.add('border-2', 'border-slate-900', 'ring-2', 'ring-pink-300', 'scale-110');
            } else {
                b.classList.remove('border-2', 'border-slate-900', 'ring-2', 'ring-pink-300', 'ring-red-300', 'scale-110');
            }
        });
    });
});

if (btnBrushUndoStroke) {
    btnBrushUndoStroke.addEventListener('click', (e) => {
        e.stopPropagation();
        const route = getActiveWorkingRoute();
        if (!route || !Array.isArray(route.brushStrokes) || route.brushStrokes.length === 0) return;
        pushEditUndoSnapshot(route);
        route.brushStrokes.pop();
        vibrate(25);
        renderEditableRouteMarkers(route);
        const promptEl = document.getElementById('editPromptText');
        if (promptEl && editSubMode === 'brush') {
            promptEl.innerText = `↩️ 已撤銷上一筆畫筆記號！（剩餘 ${route.brushStrokes.length} 筆）`;
        }
    });
}

// 綁定「✏️ 畫筆記號」自由手繪事件（單指畫線、雙指縮放平移防誤畫，絕不影響清運主軌跡與距離）
(function setupBrushAnnotationDrawing() {
    const canvasContainer = map.getCanvasContainer();
    const BRUSH_MIN_STROKE_METERS = 3;

    function getLngLatFromClientXY(clientX, clientY) {
        const rect = canvasContainer.getBoundingClientRect();
        return map.unproject([clientX - rect.left, clientY - rect.top]);
    }

    function restoreBrushModeGestures() {
        if (isEditingMode && (editSubMode === 'brush' || editSubMode === 'freehand')) {
            try { map.dragPan.disable(); } catch (e) {}
        } else {
            try { map.dragPan.enable(); } catch (e) {}
        }
        ensureEditorMapZoomEnabled();
    }

    function startBrushStroke(clientX, clientY, rawEvent) {
        if (!isEditingMode || editSubMode !== 'brush') return;
        ensureEditorMapZoomEnabled();
        const targetEl = rawEvent?.target;
        if (targetEl && targetEl.closest && targetEl.closest('.music-marker, .shared-pin-wrapper, .fleet-truck-marker, .callout-box-marker, .callout-anchor-marker, .brush-stroke-delete-marker, .custom-route-pin-wrapper')) {
            return;
        }
        const lngLat = getLngLatFromClientXY(clientX, clientY);
        try { map.dragPan.disable(); } catch (e) {}
        isBrushAnnotationDrawing = true;
        brushAnnotationDraftCoords = [[Number(lngLat.lng.toFixed(6)), Number(lngLat.lat.toFixed(6))]];
    }

    function moveBrushStroke(clientX, clientY) {
        if (!isBrushAnnotationDrawing || !isEditingMode || editSubMode !== 'brush') return;
        if (brushAnnotationDraftCoords.length === 0) return;
        const lngLat = getLngLatFromClientXY(clientX, clientY);
        const curLng = Number(lngLat.lng.toFixed(6));
        const curLat = Number(lngLat.lat.toFixed(6));
        const [lastLng, lastLat] = brushAnnotationDraftCoords[brushAnnotationDraftCoords.length - 1];
        const distM = getDistanceKm(lastLng, lastLat, curLng, curLat) * 1000;
        if (distM >= 1.8) {
            brushAnnotationDraftCoords.push([curLng, curLat]);
            updateBrushDraftLayer(brushAnnotationDraftCoords, currentBrushAnnotationColor);
        }
    }

    function endBrushStroke() {
        if (!isBrushAnnotationDrawing) return;
        isBrushAnnotationDrawing = false;
        restoreBrushModeGestures();

        const route = getActiveWorkingRoute();
        if (!route || brushAnnotationDraftCoords.length < 2) {
            brushAnnotationDraftCoords = [];
            updateBrushDraftLayer([]);
            return;
        }

        let lenM = 0;
        for (let i = 1; i < brushAnnotationDraftCoords.length; i++) {
            lenM += getDistanceKm(
                brushAnnotationDraftCoords[i - 1][0], brushAnnotationDraftCoords[i - 1][1],
                brushAnnotationDraftCoords[i][0], brushAnnotationDraftCoords[i][1]
            ) * 1000;
        }

        if (lenM < BRUSH_MIN_STROKE_METERS) {
            brushAnnotationDraftCoords = [];
            updateBrushDraftLayer([]);
            return;
        }

        pushEditUndoSnapshot(route);
        if (!Array.isArray(route.brushStrokes)) {
            route.brushStrokes = [];
        }
        route.brushStrokes.push({
            id: 'br_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
            color: currentBrushAnnotationColor,
            width: 5,
            coords: brushAnnotationDraftCoords.slice()
        });

        brushAnnotationDraftCoords = [];
        updateBrushDraftLayer([]);
        vibrate(20);
        renderEditableRouteMarkers(route);
        const promptEl = document.getElementById('editPromptText');
        if (promptEl && editSubMode === 'brush') {
            promptEl.innerText = `✏️ 已新增畫筆記號（共 ${route.brushStrokes.length} 筆）！點線條上「✏️✕」可單筆刪除，或按「撤銷上一筆」`;
        }
    }

    let isBrushMultiTouch = false;
    let pendingBrushTouch = null;
    let activeBrushTouchId = null;

    function abortBrushForMultiTouch(rawEvent) {
        isBrushMultiTouch = true;
        pendingBrushTouch = null;
        activeBrushTouchId = null;
        isBrushAnnotationDrawing = false;
        brushAnnotationDraftCoords = [];
        updateBrushDraftLayer([]);
        try { map.dragPan.enable(); } catch (err) {}
        ensureEditorMapZoomEnabled();
        try {
            if (rawEvent && rawEvent.type === 'touchmove' && map.dragPan?._touchPan && !map.dragPan._touchPan.isActive()) {
                map._handlers?.handleEvent?.(rawEvent, 'touchstart');
            }
        } catch (err) {}
    }

    canvasContainer.addEventListener('touchstart', (e) => {
        if (!isEditingMode || editSubMode !== 'brush') return;
        ensureEditorMapZoomEnabled();
        if (!e.touches || e.touches.length === 0) return;
        if (e.touches.length >= 2) {
            abortBrushForMultiTouch(e);
            return;
        }
        if (isBrushMultiTouch) return;
        if (e.touches.length === 1) {
            try { map.dragPan.disable(); } catch (err) {}
            const t = e.touches[0];
            pendingBrushTouch = { id: t.identifier, x: t.clientX, y: t.clientY, time: Date.now(), target: e.target };
            activeBrushTouchId = t.identifier;
        }
    }, { passive: true, capture: true });

    canvasContainer.addEventListener('touchmove', (e) => {
        if (!isEditingMode || editSubMode !== 'brush') return;
        if (!e.touches || e.touches.length === 0) return;
        if (e.touches.length >= 2) {
            abortBrushForMultiTouch(e);
            return;
        }
        if (isBrushMultiTouch) return;
        const t = e.touches[0];
        if (activeBrushTouchId !== null && t.identifier !== activeBrushTouchId) return;

        if (!isBrushAnnotationDrawing && pendingBrushTouch) {
            const movedPx = Math.hypot(t.clientX - pendingBrushTouch.x, t.clientY - pendingBrushTouch.y);
            const elapsedMs = Date.now() - pendingBrushTouch.time;
            if (movedPx < 6 && elapsedMs < 55) return;
            const startSnap = pendingBrushTouch;
            pendingBrushTouch = null;
            startBrushStroke(startSnap.x, startSnap.y, { target: startSnap.target });
            if (!isBrushAnnotationDrawing) return;
        }
        if (!isBrushAnnotationDrawing) return;
        try { map.dragPan.disable(); } catch (err) {}
        if (e.cancelable) e.preventDefault();
        moveBrushStroke(t.clientX, t.clientY);
    }, { passive: false, capture: true });

    const handleBrushTouchRelease = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        if (!isEditingMode || editSubMode !== 'brush') {
            if (remaining === 0) {
                isBrushMultiTouch = false;
                pendingBrushTouch = null;
                activeBrushTouchId = null;
                isBrushAnnotationDrawing = false;
                brushAnnotationDraftCoords = [];
            }
            return;
        }
        if (isBrushMultiTouch) {
            pendingBrushTouch = null;
            activeBrushTouchId = null;
            isBrushAnnotationDrawing = false;
            brushAnnotationDraftCoords = [];
            if (remaining === 0) {
                isBrushMultiTouch = false;
                restoreBrushModeGestures();
            }
            return;
        }
        if (remaining === 0) {
            pendingBrushTouch = null;
            activeBrushTouchId = null;
            if (isBrushAnnotationDrawing) {
                endBrushStroke();
            }
        }
    };

    canvasContainer.addEventListener('touchend', handleBrushTouchRelease, { passive: true });
    canvasContainer.addEventListener('touchcancel', (e) => {
        pendingBrushTouch = null;
        activeBrushTouchId = null;
        isBrushAnnotationDrawing = false;
        brushAnnotationDraftCoords = [];
        updateBrushDraftLayer([]);
        if ((e.touches ? e.touches.length : 0) === 0) {
            isBrushMultiTouch = false;
            restoreBrushModeGestures();
        }
    }, { passive: true });

    canvasContainer.addEventListener('mousedown', (e) => {
        if (!isEditingMode || editSubMode !== 'brush' || e.button !== 0) return;
        startBrushStroke(e.clientX, e.clientY, e);
    });
    window.addEventListener('mousemove', (e) => {
        if (!isEditingMode || editSubMode !== 'brush' || !isBrushAnnotationDrawing) return;
        moveBrushStroke(e.clientX, e.clientY);
    });
    window.addEventListener('mouseup', () => {
        if (!isEditingMode || editSubMode !== 'brush' || !isBrushAnnotationDrawing) return;
        endBrushStroke();
    });
})();

// 📍 自訂插釘（Custom Route Pins）：4 種幾何外型 ＋ 5 種高對比顏色 ＋ 旁側簡短標題 ＋ 點擊展開詳細敘述
const CUSTOM_PIN_COLOR_PALETTE = {
    red: { fill: '#ef4444', stroke: '#991b1b', label: '紅色', badgeBg: 'bg-red-600' },
    orange: { fill: '#f59e0b', stroke: '#92400e', label: '橘黃', badgeBg: 'bg-amber-500' },
    blue: { fill: '#2563eb', stroke: '#1e3a8a', label: '藍色', badgeBg: 'bg-blue-600' },
    green: { fill: '#16a34a', stroke: '#14532d', label: '綠色', badgeBg: 'bg-emerald-600' },
    purple: { fill: '#9333ea', stroke: '#581c87', label: '紫色', badgeBg: 'bg-purple-600' }
};

const CUSTOM_PIN_SHAPE_META = {
    teardrop: { label: '水滴型', icon: '💧' },
    cone: { label: '倒錐指標', icon: '🔻' },
    circle: { label: '圓形圖釘', icon: '⭕' },
    flag: { label: '旗幟警示', icon: '🚩' },
    trashbin: { label: '垃圾桶', icon: '🗑️' }
};

function buildCustomRoutePinShapeSVG(shape, colorKey) {
    const pal = CUSTOM_PIN_COLOR_PALETTE[colorKey] || CUSTOM_PIN_COLOR_PALETTE.red;
    if (shape === 'cone') {
        // 倒錐體（三角指標）：頂部寬底倒立三角錐直指下方座標點
        return `
            <svg width="28" height="34" viewBox="0 0 28 34" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M2 4H26L14 32L2 4Z" fill="${pal.fill}" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>
                <circle cx="14" cy="12" r="3.5" fill="#ffffff"/>
            </svg>
        `;
    }
    if (shape === 'circle') {
        // 圓形圖釘：高對比雙環圓形圖釘＋底部短針尖
        return `
            <svg width="28" height="34" viewBox="0 0 28 34" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M14 23V32" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
                <path d="M14 23V32" stroke="${pal.stroke}" stroke-width="2.2" stroke-linecap="round"/>
                <circle cx="14" cy="13" r="10.5" fill="${pal.fill}" stroke="#ffffff" stroke-width="2.5"/>
                <circle cx="14" cy="13" r="4.2" fill="#ffffff"/>
            </svg>
        `;
    }
    if (shape === 'flag') {
        // 旗幟／警示牌：左側立桿＋迎風展開警示旗面
        return `
            <svg width="28" height="34" viewBox="0 0 28 34" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M6 4V32" stroke="#ffffff" stroke-width="4.2" stroke-linecap="round"/>
                <path d="M6 4V32" stroke="#1e293b" stroke-width="2.4" stroke-linecap="round"/>
                <path d="M7 4H25L21 11L25 18H7V4Z" fill="${pal.fill}" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>
            </svg>
        `;
    }
    if (shape === 'trashbin') {
        // 經典垃圾桶（老闆選定 B 款）：提把＋桶蓋橫桿＋桶身直紋，顏色跟隨插釘顏色
        return `
            <svg width="30" height="34" viewBox="0 0 30 34" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 2.5h6" stroke="#ffffff" stroke-width="4.6" stroke-linecap="round"/>
                <path d="M12 2.5h6" stroke="${pal.stroke}" stroke-width="2.6" stroke-linecap="round"/>
                <path d="M4 6.5h22" stroke="#ffffff" stroke-width="5.4" stroke-linecap="round"/>
                <path d="M4 6.5h22" stroke="${pal.stroke}" stroke-width="3.2" stroke-linecap="round"/>
                <path d="M6 10h18l-1.6 17.5a3 3 0 0 1-3 2.7h-8.8a3 3 0 0 1-3-2.7L6 10Z" fill="${pal.fill}" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>
                <path d="M11 14.5v10.5M15 14.5v10.5M19 14.5v10.5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>
                <path d="M15 30.5v2.5" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round"/>
                <path d="M15 30.5v2.5" stroke="${pal.stroke}" stroke-width="2" stroke-linecap="round"/>
            </svg>
        `;
    }
    // 預設 teardrop（水滴型）
    return `
        <svg width="28" height="34" viewBox="0 0 28 34" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M14 2C7.925 2 3 6.925 3 13C3 20.8 14 32 14 32C14 32 25 20.8 25 13C25 6.925 20.075 2 14 2Z" fill="${pal.fill}" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>
            <circle cx="14" cy="12.5" r="4.2" fill="#ffffff"/>
        </svg>
    `;
}

let activeCustomRoutePinPopupMarker = null;
let activeCustomRoutePinPopupKey = null;

function closeActiveCustomRoutePinPopup() {
    if (activeCustomRoutePinPopupMarker) {
        try { activeCustomRoutePinPopupMarker.remove(); } catch (e) {}
        activeCustomRoutePinPopupMarker = null;
    }
    activeCustomRoutePinPopupKey = null;
}
window.closeActiveCustomRoutePinPopup = closeActiveCustomRoutePinPopup;

function openCustomRoutePinPopupCard(route, pin, pinIdx) {
    if (!route || !pin) return;
    const key = `${pin.id || pinIdx}_${pin.lng}_${pin.lat}`;
    if (activeCustomRoutePinPopupKey === key && activeCustomRoutePinPopupMarker) {
        closeActiveCustomRoutePinPopup();
        return;
    }
    closeActiveCustomRoutePinPopup();
    closeActiveAlertPopup();
    activeCustomRoutePinPopupKey = key;

    const pal = CUSTOM_PIN_COLOR_PALETTE[pin.color] || CUSTOM_PIN_COLOR_PALETTE.red;
    const shapeInfo = CUSTOM_PIN_SHAPE_META[pin.shape] || CUSTOM_PIN_SHAPE_META.teardrop;

    const wrapper = document.createElement('div');
    wrapper.className = 'alert-popup-wrapper';
    wrapper.onclick = (e) => e.stopPropagation();

    const card = document.createElement('div');
    card.className = 'custom-pin-detail-card';
    card.style.borderColor = pal.fill;

    const headerRow = document.createElement('div');
    headerRow.className = 'custom-pin-detail-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'custom-pin-detail-title';
    const iconSpan = document.createElement('span');
    iconSpan.textContent = shapeInfo.icon;
    const titleTextSpan = document.createElement('span');
    titleTextSpan.textContent = (pin.title && String(pin.title).trim()) ? String(pin.title).trim() : '路線插釘提醒';
    titleWrap.appendChild(iconSpan);
    titleWrap.appendChild(titleTextSpan);
    headerRow.appendChild(titleWrap);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'w-5 h-5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center text-[11px] font-black active:scale-90 flex-shrink-0';
    closeBtn.innerHTML = '✕';
    closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeActiveCustomRoutePinPopup();
    };
    headerRow.appendChild(closeBtn);
    card.appendChild(headerRow);

    const noteEl = document.createElement('div');
    noteEl.className = 'custom-pin-detail-desc';
    noteEl.textContent = (pin.desc && String(pin.desc).trim()) ? String(pin.desc).trim() : (pin.title || '請注意此處路況');
    card.appendChild(noteEl);

    // 嚴格區分預覽／導航與編輯模式：
    // 在「路線預覽」與「遵循導航」模式下（isEditingMode === false），點擊插釘只純粹顯示標題與詳細敘述，完全隱藏修改與刪除按鈕；
    // 只有在「路線編輯模式」（isEditingMode === true）中點擊插釘時，才在右下角顯示縮小低調的「修改」與「刪除」按鈕。
    if (isEditingMode) {
        const actionRow = document.createElement('div');
        actionRow.className = 'custom-pin-detail-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'custom-pin-detail-btn is-edit active:scale-95';
        editBtn.innerHTML = '<span>✏️ 修改</span>';
        editBtn.onclick = (e) => {
            e.stopPropagation();
            closeActiveCustomRoutePinPopup();
            openCustomRoutePinModal(route, pinIdx, [pin.lng, pin.lat]);
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'custom-pin-detail-btn is-delete active:scale-95';
        delBtn.innerHTML = '<span>🗑️ 刪除</span>';
        delBtn.onclick = (e) => {
            e.stopPropagation();
            if (!confirm(`確定要刪除插釘【${pin.title || '提醒'}】嗎？`)) return;
            closeActiveCustomRoutePinPopup();
            pushEditUndoSnapshot(route);
            route.customPins.splice(pinIdx, 1);
            refreshCurrentRouteMarkers(route);
        };

        actionRow.appendChild(editBtn);
        actionRow.appendChild(delBtn);
        card.appendChild(actionRow);
    }

    const arrow = document.createElement('div');
    arrow.className = 'alert-popup-arrow';
    arrow.style.borderTopColor = pal.fill;

    wrapper.appendChild(card);
    wrapper.appendChild(arrow);

    activeCustomRoutePinPopupMarker = new maplibregl.Marker({
        element: wrapper,
        anchor: 'bottom',
        offset: [0, -38],
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    }).setLngLat([Number(pin.lng), Number(pin.lat)]).addTo(map);
}


// ==========================================
// 🗑️ 貼圖引擎：圖示以「地面公尺」為大小貼在地圖上，
// 中心對準座標，縮放時跟地面一起變大變小，位置不偏移
// ==========================================
let selectedStickerIdx = -1;
let stickerZoomBound = false;
function stickerPxForSizeM(sizeM, lat) {
    const z = (typeof map !== 'undefined' && map && typeof map.getZoom === 'function') ? map.getZoom() : 17;
    const metersPerPx = 40075016.686 * Math.cos((lat || 24.94) * Math.PI / 180) / (256 * Math.pow(2, z));
    return Math.max(6, sizeM / metersPerPx);
}
function updateAllStickerSizes() {
    document.querySelectorAll('.route-sticker-el').forEach(el => {
        const sizeM = Number(el.dataset.sizeM) || 14;
        const lat = Number(el.dataset.lat) || 24.94;
        const px = stickerPxForSizeM(sizeM, lat);
        el.style.width = px.toFixed(1) + 'px';
        el.style.height = (px * 34 / 30).toFixed(1) + 'px';
    });
}
function bindStickerZoom() {
    if (stickerZoomBound || typeof map === 'undefined' || !map || typeof map.on !== 'function') return;
    stickerZoomBound = true;
    map.on('zoom', updateAllStickerSizes);
}
const STICKER_TYPES = [
    { key: 'trashbin-green', label: '垃圾桶' },
    { key: 'trashbin-gray', label: '灰桶' },
    { key: 'trashbin-blue', label: '藍桶' },
    { key: 'trashbin-red', label: '紅桶' },
    { key: 'recycle', label: '回收' },
    { key: 'foodwaste', label: '廚餘' },
    { key: 'cone', label: '三角錐' },
    { key: 'caution', label: '注意' },
    { key: 'flag', label: '旗幟' },
    { key: 'check', label: '完成' },
    { key: 'recycle-bin', label: '資收桶' },
    { key: 'food-bucket', label: '廚餘桶' },
    { key: 'bulky', label: '大型廢棄' },
    { key: 'glass', label: '玻璃' },
    { key: 'paper', label: '紙類' },
    { key: 'can', label: '鐵鋁罐' },
    { key: 'battery', label: '電池' },
    { key: 'tube', label: '燈管' },
    { key: 'clothes', label: '舊衣' },
    { key: 'tire', label: '輪胎' }
];
let selectedStickerType = 'trashbin-green';
function stickerSVG(type) {
    const bin = (fill, stroke) => `<svg viewBox="0 0 30 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2.5h6" stroke="#ffffff" stroke-width="4.6" stroke-linecap="round"/>
        <path d="M12 2.5h6" stroke="${stroke}" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M4 6.5h22" stroke="#ffffff" stroke-width="5.4" stroke-linecap="round"/>
        <path d="M4 6.5h22" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round"/>
        <path d="M6 10h18l-1.6 17.5a3 3 0 0 1-3 2.7h-8.8a3 3 0 0 1-3-2.7L6 10Z" fill="${fill}" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>
        <path d="M11 14.5v10.5M15 14.5v10.5M19 14.5v10.5" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`;
    switch (type) {
        case 'trashbin-gray': return bin('#64748b', '#334155');
        case 'trashbin-blue': return bin('#2563eb', '#1e3a8a');
        case 'trashbin-red': return bin('#dc2626', '#7f1d1d');
        case 'recycle': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><circle cx="17" cy="17" r="15" fill="#16a34a" stroke="#ffffff" stroke-width="2.5"/><text x="17" y="24" text-anchor="middle" font-size="19" fill="#ffffff" font-weight="900">♻</text></svg>`;
        case 'foodwaste': return `<svg viewBox="0 0 30 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M12 2.5h6" stroke="#ffffff" stroke-width="4.6" stroke-linecap="round"/><path d="M12 2.5h6" stroke="#9a3412" stroke-width="2.6" stroke-linecap="round"/><path d="M4 6.5h22" stroke="#ffffff" stroke-width="5.4" stroke-linecap="round"/><path d="M4 6.5h22" stroke="#9a3412" stroke-width="3.2" stroke-linecap="round"/><path d="M6 10h18l-1.6 17.5a3 3 0 0 1-3 2.7h-8.8a3 3 0 0 1-3-2.7L6 10Z" fill="#f97316" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><text x="15" y="24" text-anchor="middle" font-size="11" fill="#ffffff" font-weight="900">廚</text></svg>`;
        case 'cone': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M17 3 L26 27 H8 Z" fill="#f97316" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><path d="M12.5 16h9l1.8 5H10.7Z" fill="#ffffff"/><rect x="4" y="27" width="26" height="4" rx="2" fill="#c2410c" stroke="#ffffff" stroke-width="1.6"/></svg>`;
        case 'caution': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M17 3 L32 29 H2 Z" fill="#facc15" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/><text x="17" y="26" text-anchor="middle" font-size="17" fill="#713f12" font-weight="900">!</text></svg>`;
        case 'flag': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M8 3v28" stroke="#334155" stroke-width="3.4" stroke-linecap="round"/><path d="M8 4h19l-5 6 5 6H8Z" fill="#dc2626" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/></svg>`;
        case 'check': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><circle cx="17" cy="17" r="15" fill="#16a34a" stroke="#ffffff" stroke-width="2.5"/><path d="M10 17.5l5 5L24 12" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        case 'recycle-bin': return `<svg viewBox="0 0 30 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M12 2.5h6" stroke="#ffffff" stroke-width="4.6" stroke-linecap="round"/><path d="M12 2.5h6" stroke="#14532d" stroke-width="2.6" stroke-linecap="round"/><path d="M4 6.5h22" stroke="#ffffff" stroke-width="5.4" stroke-linecap="round"/><path d="M4 6.5h22" stroke="#14532d" stroke-width="3.2" stroke-linecap="round"/><path d="M6 10h18l-1.6 17.5a3 3 0 0 1-3 2.7h-8.8a3 3 0 0 1-3-2.7L6 10Z" fill="#22c55e" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><text x="15" y="25" text-anchor="middle" font-size="13" fill="#ffffff" font-weight="900">♻</text></svg>`;
        case 'food-bucket': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><ellipse cx="17" cy="7" rx="11" ry="3.4" fill="#9a3412" stroke="#ffffff" stroke-width="2"/><path d="M6 7h22l-2 20a3 3 0 0 1-3 2.7H11a3 3 0 0 1-3-2.7L6 7Z" fill="#f97316" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><path d="M8 13h18" stroke="#ffffff" stroke-width="2"/><text x="17" y="24" text-anchor="middle" font-size="9.5" fill="#ffffff" font-weight="900">廚餘</text></svg>`;
        case 'bulky': return `<svg viewBox="0 0 36 30" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><rect x="7" y="6" width="22" height="11" rx="3" fill="#8b5cf6" stroke="#ffffff" stroke-width="2.2"/><rect x="3" y="13" width="8" height="10" rx="3" fill="#7c3aed" stroke="#ffffff" stroke-width="2.2"/><rect x="25" y="13" width="8" height="10" rx="3" fill="#7c3aed" stroke="#ffffff" stroke-width="2.2"/><rect x="9" y="16" width="18" height="7" rx="2" fill="#a78bfa" stroke="#ffffff" stroke-width="2"/><path d="M9 25v3M27 25v3" stroke="#4c1d95" stroke-width="3" stroke-linecap="round"/></svg>`;
        case 'glass': return `<svg viewBox="0 0 30 36" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M13 2h4v7l3.5 4v18a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3V13L13 9Z" fill="#0ea5e9" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><rect x="12" y="1" width="6" height="4" rx="1" fill="#0369a1" stroke="#ffffff" stroke-width="1.6"/><path d="M11 18h8" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/></svg>`;
        case 'paper': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M5 12l12-6 12 6v15l-12 5-12-5Z" fill="#d97706" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><path d="M5 12l12 6 12-6M17 18v14" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><path d="M11 9l12 6" stroke="#92400e" stroke-width="2.4"/></svg>`;
        case 'can': return `<svg viewBox="0 0 30 36" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><ellipse cx="15" cy="6" rx="8" ry="3" fill="#e2e8f0" stroke="#ffffff" stroke-width="2"/><path d="M7 6v22a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V6" fill="#94a3b8" stroke="#ffffff" stroke-width="2.2"/><rect x="7" y="14" width="16" height="9" fill="#dc2626"/><text x="15" y="21" text-anchor="middle" font-size="8" fill="#ffffff" font-weight="900">罐</text></svg>`;
        case 'battery': return `<svg viewBox="0 0 36 26" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="5" width="27" height="16" rx="3" fill="#334155" stroke="#ffffff" stroke-width="2.2"/><rect x="30" y="10" width="4" height="6" rx="1.5" fill="#64748b" stroke="#ffffff" stroke-width="1.6"/><rect x="6" y="8" width="15" height="10" rx="1.5" fill="#22c55e"/><text x="13.5" y="17" text-anchor="middle" font-size="9" fill="#ffffff" font-weight="900">＋</text></svg>`;
        case 'tube': return `<svg viewBox="0 0 38 24" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="8" width="30" height="8" rx="4" fill="#fef9c3" stroke="#ffffff" stroke-width="2.2"/><rect x="1" y="9.5" width="5" height="5" rx="1" fill="#94a3b8" stroke="#ffffff" stroke-width="1.4"/><rect x="32" y="9.5" width="5" height="5" rx="1" fill="#94a3b8" stroke="#ffffff" stroke-width="1.4"/><path d="M10 12h18" stroke="#facc15" stroke-width="2.6" stroke-linecap="round"/></svg>`;
        case 'clothes': return `<svg viewBox="0 0 36 32" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><path d="M13 4a5 5 0 0 0 10 0l9 6-4 6-3-2v14H11V14l-3 2-4-6Z" fill="#ec4899" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/></svg>`;
        case 'tire': return `<svg viewBox="0 0 34 34" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg"><circle cx="17" cy="17" r="15" fill="#1f2937" stroke="#ffffff" stroke-width="2.4"/><circle cx="17" cy="17" r="8" fill="#e5e7eb" stroke="#9ca3af" stroke-width="2"/><circle cx="17" cy="17" r="2.6" fill="#374151"/><path d="M17 9v4M17 21v4M9 17h4M21 17h4" stroke="#9ca3af" stroke-width="2.4" stroke-linecap="round"/></svg>`;
        default: return bin('#16a34a', '#14532d');
    }
}
function ensureStickerPalette() {
    let pal = document.getElementById('stickerPalette');
    if (pal) return pal;
    document.addEventListener('click', (e) => {
        if (e.target.closest('#btnConfirmExitEdit, #btnChoiceSaveUpgrade, #btnChoiceSaveAsNew, #btnExitRouteEdit, #btnBackToLibrary')) {
            document.getElementById('stickerPalette')?.classList.add('hidden');
        }
    }, true);
    pal = document.createElement('div');
    pal.id = 'stickerPalette';
    pal.className = 'hidden fixed z-[100000] flex flex-col gap-1.5 overflow-y-auto py-1';
    pal.style.cssText = 'right:8px;top:24%;max-height:52vh;width:56px;scrollbar-width:none;-webkit-overflow-scrolling:touch;';
    pal.innerHTML = STICKER_TYPES.map(s => `
        <button type="button" data-sticker-type="${s.key}" class="sticker-palette-btn shrink-0 bg-white/95 rounded-2xl shadow-lg border-2 ${s.key === selectedStickerType ? 'border-green-600' : 'border-transparent'} flex flex-col items-center py-1.5 active:scale-95">
            <span style="width:30px;height:32px;display:block">${stickerSVG(s.key)}</span>
            <span class="text-[10px] font-black text-gray-700 leading-tight">${s.label}</span>
        </button>`).join('');
    document.body.appendChild(pal);
    pal.querySelectorAll('.sticker-palette-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            selectedStickerType = btn.getAttribute('data-sticker-type');
            pal.querySelectorAll('.sticker-palette-btn').forEach(b => {
                b.classList.toggle('border-green-600', b === btn);
                b.classList.toggle('border-transparent', b !== btn);
            });
            vibrate(15);
        });
    });
    return pal;
}
function ensureStickerBar() {
    let bar = document.getElementById('stickerEditBar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'stickerEditBar';
    bar.className = 'hidden fixed left-3 right-3 z-[100001] bg-slate-900/95 text-white rounded-2xl shadow-2xl px-3 py-2.5';
    bar.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + 118px)';
    bar.innerHTML = `
        <div class="flex items-center gap-2">
            <span class="text-[13px] font-black shrink-0">🗑️ 貼圖大小</span>
            <input id="stickerSizeRange" type="range" min="4" max="40" step="1" value="24" class="flex-1">
            <span id="stickerSizeText" class="text-[12px] font-black w-10 text-right">24m</span>
            <button id="btnStickerDelete" class="shrink-0 bg-red-600 active:scale-95 text-white text-[13px] font-black rounded-xl px-3 py-2">刪除</button>
            <button id="btnStickerDone" class="shrink-0 bg-green-600 active:scale-95 text-white text-[13px] font-black rounded-xl px-3 py-2">完成</button>
        </div>
        <div class="text-[11px] opacity-80 mt-1">長按貼圖可拖曳移動；大小固定在地面，縮放地圖不會偏移</div>`;
    document.body.appendChild(bar);
    bar.querySelector('#stickerSizeRange').addEventListener('input', (e) => {
        const route = getActiveWorkingRoute();
        if (!route || selectedStickerIdx < 0 || !route.stickers?.[selectedStickerIdx]) return;
        route.stickers[selectedStickerIdx].sizeM = Number(e.target.value);
        bar.querySelector('#stickerSizeText').textContent = e.target.value + 'm';
        renderEditableRouteMarkers(route);
    });
    bar.querySelector('#btnStickerDelete').addEventListener('click', () => {
        const route = getActiveWorkingRoute();
        if (!route || selectedStickerIdx < 0) return;
        pushEditUndoSnapshot(route);
        route.stickers.splice(selectedStickerIdx, 1);
        selectedStickerIdx = -1;
        bar.classList.add('hidden');
        renderEditableRouteMarkers(route);
    });
    bar.querySelector('#btnStickerDone').addEventListener('click', () => {
        selectedStickerIdx = -1;
        bar.classList.add('hidden');
    });
    return bar;
}
function selectRouteSticker(route, idx) {
    selectedStickerIdx = idx;
    const bar = ensureStickerBar();
    const stk = route?.stickers?.[idx];
    if (!stk) { bar.classList.add('hidden'); return; }
    bar.querySelector('#stickerSizeRange').value = stk.sizeM || 14;
    bar.querySelector('#stickerSizeText').textContent = (stk.sizeM || 14) + 'm';
    bar.classList.remove('hidden');
}
function renderRouteStickers(route, editable = false) {
    if (!route) return;
    bindStickerZoom();
    if (!Array.isArray(route.stickers)) route.stickers = [];
    route.stickers.forEach((stk, sIdx) => {
        if (!stk || typeof stk.lng !== 'number' || typeof stk.lat !== 'number') return;
        const el = document.createElement('div');
        el.className = 'route-sticker-el';
        el.dataset.sizeM = stk.sizeM || 14;
        el.dataset.lat = stk.lat;
        el.style.pointerEvents = editable ? 'auto' : 'none';
        el.style.touchAction = 'none';
        el.innerHTML = stickerSVG(stk.type || 'trashbin-green');
        const m = new maplibregl.Marker({ element: el, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' })
            .setLngLat([stk.lng, stk.lat]).addTo(map);
        if (editable) {
            let pressTimer = null, dragging = false, sx = 0, sy = 0, pressMs = 0;
            el.addEventListener('touchstart', (e) => {
                e.stopPropagation();
                const tch = e.touches[0]; sx = tch.clientX; sy = tch.clientY; pressMs = Date.now();
                pressTimer = setTimeout(() => {
                    dragging = true; pushEditUndoSnapshot(route);
                    try { map.dragPan.disable(); } catch (err) {}
                    vibrate(30);
                }, 250);
            }, { passive: true });
            el.addEventListener('touchmove', (e) => {
                const tch = e.touches[0];
                if (dragging) {
                    e.preventDefault(); e.stopPropagation();
                    const rect = map.getCanvasContainer().getBoundingClientRect();
                    const ll = map.unproject([tch.clientX - rect.left, tch.clientY - rect.top]);
                    m.setLngLat([ll.lng, ll.lat]);
                } else if (pressTimer && Math.hypot(tch.clientX - sx, tch.clientY - sy) > 24) {
                    clearTimeout(pressTimer); pressTimer = null;
                }
            }, { passive: false });
            const end = (e) => {
                if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
                if (dragging) {
                    dragging = false;
                    const pos = m.getLngLat();
                    stk.lng = Number(pos.lng.toFixed(6)); stk.lat = Number(pos.lat.toFixed(6));
                    el.dataset.lat = stk.lat;
                    try { map.dragPan.enable(); } catch (err) {}
                    vibrate(20);
                } else if (Date.now() - pressMs < 250) {
                    selectRouteSticker(route, sIdx);
                }
            };
            el.addEventListener('touchend', end);
            el.addEventListener('touchcancel', end);
            el.addEventListener('click', (e) => { e.stopPropagation(); selectRouteSticker(route, sIdx); });
        }
        domMarkers.push(m);
    });
    updateAllStickerSizes();
}

// 插釘圖示隨地圖縮放輕微變大小（設上下限），拉遠時藏標籤只留圖示，
// 避免圖示固定大小在縮小地圖上看起來像位移
let customPinZoomScaleBound = false;
function updateCustomPinZoomScale() {
    try {
        const z = (typeof map !== 'undefined' && map && typeof map.getZoom === 'function') ? map.getZoom() : 17;
        const scale = Math.max(0.55, Math.min(1.15, 0.55 + (z - 13) * 0.12));
        document.documentElement.style.setProperty('--custom-pin-scale', scale.toFixed(3));
        document.body.classList.toggle('custom-pin-labels-hidden', z < 15);
    } catch (e) {}
}
function bindCustomPinZoomScale() {
    if (customPinZoomScaleBound) return;
    if (typeof map === 'undefined' || !map || typeof map.on !== 'function') return;
    customPinZoomScaleBound = true;
    map.on('zoom', updateCustomPinZoomScale);
    updateCustomPinZoomScale();
}

function renderRouteCustomPins(route, editable = false) {
    if (!route) return;
    bindCustomPinZoomScale();
    if (!Array.isArray(route.customPins)) {
        route.customPins = [];
    }

    route.customPins.forEach((pin, pIdx) => {
        if (!pin || typeof pin.lng !== 'number' || typeof pin.lat !== 'number') return;
        const shapeKey = CUSTOM_PIN_SHAPE_META[pin.shape] ? pin.shape : 'teardrop';
        const colorKey = CUSTOM_PIN_COLOR_PALETTE[pin.color] ? pin.color : 'red';
        const shortTitle = String(pin.title || '').trim();
        const hasDesc = Boolean(pin.desc && String(pin.desc).trim());

        const wrapperEl = document.createElement('div');
        wrapperEl.className = `custom-route-pin-wrapper ${editable ? 'is-editable' : ''}`;
        wrapperEl.title = editable
            ? '短按展開提醒卡，長按拖曳調整位置、放開釘住'
            : '點擊展開完整插釘敘述提醒';

        const innerEl = document.createElement('div');
        innerEl.className = 'custom-route-pin-inner';

        const shapeBox = document.createElement('div');
        shapeBox.className = 'custom-route-pin-shape-box';
        shapeBox.innerHTML = buildCustomRoutePinShapeSVG(shapeKey, colorKey);
        innerEl.appendChild(shapeBox);

        if (shortTitle || hasDesc) {
            const labelEl = document.createElement('div');
            labelEl.className = `custom-route-pin-label color-${colorKey}`;
            labelEl.textContent = shortTitle || '查看提醒';
            if (hasDesc) {
                const detailBadge = document.createElement('span');
                detailBadge.className = 'text-[9px] opacity-90 ml-0.5';
                detailBadge.textContent = '💬';
                labelEl.appendChild(detailBadge);
            }
            innerEl.appendChild(labelEl);
        }

        wrapperEl.appendChild(innerEl);

        const m = new maplibregl.Marker({
            element: wrapperEl,
            anchor: 'bottom-left',
            offset: [-15, 5],
            draggable: false,
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        }).setLngLat([Number(pin.lng), Number(pin.lat)]).addTo(map);

        if (editable) {
            // 長按 0.3 秒進入拖曳：圖示放大浮起、鎖住地圖平移，跟著手指走，
            // 放開才釘到最後位置；短按仍是開啟提醒卡。放開後重新長按可再移動。
            let pressTimer = null;
            let dragging = false;
            let suppressClick = false;
            let startX = 0, startY = 0;
            let pressStartMs = 0;
            const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
            const beginDrag = () => {
                pressTimer = null;
                dragging = true;
                suppressClick = true;
                closeActiveCustomRoutePinPopup();
                pushEditUndoSnapshot(route);
                try { map.dragPan.disable(); } catch (err) {}
                wrapperEl.classList.add('is-dragging-pin');
                vibrate(30);
            };
            const moveDragTo = (clientX, clientY) => {
                try {
                    // 插釘浮在手指上方 72px，手指不遮住落點，看得準才放得準
                    const rect = map.getCanvasContainer().getBoundingClientRect();
                    const lngLat = map.unproject([clientX - rect.left, clientY - 72 - rect.top]);
                    m.setLngLat([lngLat.lng, lngLat.lat]);
                } catch (err) {}
            };
            const endDrag = () => {
                cancelPress();
                if (!dragging) return;
                dragging = false;
                const pos = m.getLngLat();
                pin.lng = Number(pos.lng.toFixed(6));
                pin.lat = Number(pos.lat.toFixed(6));
                wrapperEl.classList.remove('is-dragging-pin');
                try { map.dragPan.enable(); } catch (err) {}
                vibrate(20);
                setTimeout(() => { suppressClick = false; }, 400);
            };
            const onPressStart = (clientX, clientY) => {
                startX = clientX; startY = clientY;
                pressStartMs = Date.now();
                cancelPress();
                pressTimer = setTimeout(beginDrag, 250);
            };
            const onPressMove = (clientX, clientY) => {
                if (dragging) { moveDragTo(clientX, clientY); return true; }
                if (pressTimer && Math.hypot(clientX - startX, clientY - startY) > 24) cancelPress();
                return false;
            };
            wrapperEl.addEventListener('touchstart', (e) => {
                e.stopPropagation();
                const tch = e.touches && e.touches[0];
                if (tch) onPressStart(tch.clientX, tch.clientY);
            }, { passive: true });
            wrapperEl.addEventListener('touchmove', (e) => {
                const tch = e.touches && e.touches[0];
                if (tch && onPressMove(tch.clientX, tch.clientY)) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }, { passive: false });
            wrapperEl.addEventListener('touchend', (e) => {
                if (dragging) { e.preventDefault(); e.stopPropagation(); }
                endDrag();
            }, { passive: false });
            wrapperEl.addEventListener('touchcancel', endDrag);
            wrapperEl.addEventListener('mousedown', (e) => {
                e.stopPropagation();
                onPressStart(e.clientX, e.clientY);
                const mm = (ev) => { onPressMove(ev.clientX, ev.clientY); };
                const mu = () => {
                    document.removeEventListener('mousemove', mm);
                    document.removeEventListener('mouseup', mu);
                    endDrag();
                };
                document.addEventListener('mousemove', mm);
                document.addEventListener('mouseup', mu);
            });
            wrapperEl.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
            wrapperEl.addEventListener('click', (e) => {
                e.stopPropagation();
                if (suppressClick || Date.now() - pressStartMs > 250) return;
                openCustomRoutePinPopupCard(route, pin, pIdx);
            });
        } else {
            wrapperEl.addEventListener('click', (e) => {
                e.stopPropagation();
                openCustomRoutePinPopupCard(route, pin, pIdx);
            });
        }

        domMarkers.push(m);
    });
}

let pendingCustomPinEditState = null; // { route, pinIdx: number|null, lngLat: [lng, lat], shape, color }

function syncCustomPinModalSelectionUI(shapeKey, colorKey) {
    document.querySelectorAll('.custom-pin-shape-btn').forEach(btn => {
        const isSel = (btn.getAttribute('data-pin-shape') === shapeKey);
        btn.className = isSel
            ? 'custom-pin-shape-btn bg-indigo-50 border-2 border-indigo-600 text-indigo-900 rounded-xl py-1.5 px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-black active:scale-95 transition-all shadow-sm'
            : 'custom-pin-shape-btn bg-gray-50 border border-gray-200 text-gray-700 rounded-xl py-1.5 px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-black active:scale-95 transition-all';
    });
    document.querySelectorAll('.custom-pin-color-btn').forEach(btn => {
        const c = btn.getAttribute('data-pin-color');
        const isSel = (c === colorKey);
        const pal = CUSTOM_PIN_COLOR_PALETTE[c] || CUSTOM_PIN_COLOR_PALETTE.red;
        btn.className = isSel
            ? `custom-pin-color-btn ${pal.badgeBg} text-white rounded-xl py-1.5 text-[11px] font-black border-2 border-gray-900 ring-2 ring-indigo-300 shadow-sm active:scale-95`
            : `custom-pin-color-btn ${pal.badgeBg} text-white rounded-xl py-1.5 text-[11px] font-black border border-transparent opacity-75 active:scale-95`;
    });
}

function clearLockedRoutePointPreviewMarker() {
    if (typeof tempMarkerA !== 'undefined' && tempMarkerA) {
        try { tempMarkerA.remove(); } catch (e) {}
        tempMarkerA = null;
    }
}

// 插釘設定卡收合列：關閉設定卡不丟掉落點，改收成底部小列，
// 可長按準星拖曳調整，放開自動回到設定卡選形狀（垃圾桶等）
function ensureCustomPinCollapseBar() {
    let bar = document.getElementById('customPinCollapseBar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'customPinCollapseBar';
    bar.className = 'hidden fixed left-3 right-3 z-[100001] bg-slate-900/95 text-white rounded-2xl shadow-2xl px-3 py-2.5 flex items-center gap-2';
    bar.style.bottom = 'calc(env(safe-area-inset-bottom, 0px) + 118px)';
    bar.innerHTML = `
        <div class="flex-1 min-w-0">
            <div class="text-[13px] font-black leading-tight">📍 落點已鎖定</div>
            <div class="text-[11px] opacity-80 leading-tight">長按準星拖曳調整，放開回到設定</div>
        </div>
        <button id="btnCustomPinResume" class="shrink-0 bg-indigo-600 active:scale-95 text-white text-[13px] font-black rounded-xl px-3 py-2">繼續設定</button>
        <button id="btnCustomPinAbandon" class="shrink-0 bg-white/15 active:scale-95 text-white text-[13px] font-black rounded-xl px-3 py-2">放棄</button>`;
    document.body.appendChild(bar);
    bar.querySelector('#btnCustomPinResume').addEventListener('click', () => reopenCustomRoutePinModal());
    bar.querySelector('#btnCustomPinAbandon').addEventListener('click', () => closeCustomRoutePinModal(true));
    return bar;
}

function hideCustomPinCollapseBar() {
    document.getElementById('customPinCollapseBar')?.classList.add('hidden');
}

function reopenCustomRoutePinModal() {
    if (!pendingCustomPinEditState) return;
    hideCustomPinCollapseBar();
    const titleInput = document.getElementById('customRoutePinTitleInput');
    const descInput = document.getElementById('customRoutePinDescInput');
    if (titleInput) titleInput.value = pendingCustomPinEditState.title || '';
    if (descInput) descInput.value = pendingCustomPinEditState.desc || '';
    syncCustomPinModalSelectionUI(pendingCustomPinEditState.shape, pendingCustomPinEditState.color);
    document.getElementById('customRoutePinModal')?.classList.remove('hidden');
}

function closeCustomRoutePinModal(force = false) {
    document.getElementById('customRoutePinModal')?.classList.add('hidden');
    if (!force && pendingCustomPinEditState) {
        // 收合不丟棄：保留落點、形狀、顏色、文字，顯示底部小列
        const titleInput = document.getElementById('customRoutePinTitleInput');
        const descInput = document.getElementById('customRoutePinDescInput');
        pendingCustomPinEditState.title = titleInput ? titleInput.value : '';
        pendingCustomPinEditState.desc = descInput ? descInput.value : '';
        ensureCustomPinCollapseBar().classList.remove('hidden');
        return;
    }
    hideCustomPinCollapseBar();
    pendingCustomPinEditState = null;
    clearLockedRoutePointPreviewMarker();
}

function openCustomRoutePinModal(route, pinIdx = null, lngLat = null) {
    if (!isEditingMode || !route) return;
    if (!Array.isArray(route.customPins)) route.customPins = [];
    const existingPin = (typeof pinIdx === 'number' && pinIdx >= 0 && pinIdx < route.customPins.length)
        ? route.customPins[pinIdx]
        : null;

    const coords = existingPin
        ? [Number(existingPin.lng), Number(existingPin.lat)]
        : (Array.isArray(lngLat) && lngLat.length >= 2 ? [Number(lngLat[0]), Number(lngLat[1])] : null);
    if (!coords) return;

    const shape = existingPin?.shape || 'teardrop';
    const color = existingPin?.color || 'red';

    pendingCustomPinEditState = {
        route,
        pinIdx: existingPin ? pinIdx : null,
        lngLat: coords,
        shape,
        color
    };

    if (typeof showLockedRoutePointPreviewMarker === 'function') {
        showLockedRoutePointPreviewMarker(
            coords,
            'alert',
            existingPin ? `📍 修改自訂插釘：${existingPin.title || '提醒'}（長按準星可拖）` : '📍 已鎖定自訂插釘落點（長按準星可拖）',
            (newLngLat) => {
                if (!pendingCustomPinEditState) return;
                pendingCustomPinEditState.lngLat = newLngLat;
                const modal = document.getElementById('customRoutePinModal');
                if (modal && modal.classList.contains('hidden')) {
                    setTimeout(() => reopenCustomRoutePinModal(), 250);
                }
            }
        );
    }
    if (typeof focusMapAboveBottomModal === 'function') {
        focusMapAboveBottomModal(coords);
    }

    const titleModalEl = document.getElementById('customRoutePinModalTitle');
    if (titleModalEl) {
        titleModalEl.innerHTML = existingPin ? '<span>✏️ 修改自訂插釘提醒</span>' : '<span>📍 新增自訂插釘提醒</span>';
    }

    const titleInput = document.getElementById('customRoutePinTitleInput');
    const descInput = document.getElementById('customRoutePinDescInput');
    const delBtn = document.getElementById('btnDeleteCustomRoutePin');

    if (titleInput) titleInput.value = existingPin?.title || '';
    if (descInput) descInput.value = existingPin?.desc || '';
    if (delBtn) delBtn.classList.toggle('hidden', !existingPin);

    syncCustomPinModalSelectionUI(shape, color);
    hideCustomPinCollapseBar();
    document.getElementById('customRoutePinModal')?.classList.remove('hidden');
}

document.querySelectorAll('.custom-pin-shape-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pendingCustomPinEditState) return;
        pendingCustomPinEditState.shape = btn.getAttribute('data-pin-shape') || 'teardrop';
        if (pendingCustomPinEditState.shape === 'trashbin') {
            const titleInput = document.getElementById('customRoutePinTitleInput');
            if (titleInput && !titleInput.value.trim()) titleInput.value = '垃圾桶位置';
        }
        syncCustomPinModalSelectionUI(pendingCustomPinEditState.shape, pendingCustomPinEditState.color);
    });
});

document.querySelectorAll('.custom-pin-color-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pendingCustomPinEditState) return;
        pendingCustomPinEditState.color = btn.getAttribute('data-pin-color') || 'red';
        syncCustomPinModalSelectionUI(pendingCustomPinEditState.shape, pendingCustomPinEditState.color);
    });
});

document.querySelectorAll('.custom-pin-preset-chip').forEach(chip => {
    chip.addEventListener('click', (e) => {
        e.stopPropagation();
        const presetText = chip.getAttribute('data-pin-preset') || '';
        const titleInput = document.getElementById('customRoutePinTitleInput');
        if (titleInput && presetText) {
            titleInput.value = presetText;
            titleInput.focus();
        }
    });
});

document.getElementById('btnCloseCustomRoutePinTop')?.addEventListener('click', () => closeCustomRoutePinModal(false));
document.getElementById('btnCancelCustomRoutePin')?.addEventListener('click', () => closeCustomRoutePinModal(false));

document.getElementById('btnDeleteCustomRoutePin')?.addEventListener('click', () => {
    if (!pendingCustomPinEditState) return;
    const { route, pinIdx } = pendingCustomPinEditState;
    if (!route || typeof pinIdx !== 'number' || pinIdx < 0 || pinIdx >= (route.customPins || []).length) {
        closeCustomRoutePinModal();
        return;
    }
    const targetPin = route.customPins[pinIdx];
    if (!confirm(`確定要刪除插釘【${targetPin?.title || '提醒'}】嗎？`)) return;
    if (isEditingMode) pushEditUndoSnapshot(route);
    route.customPins.splice(pinIdx, 1);
    closeCustomRoutePinModal(true);
    vibrate(25);
    if (!isEditingMode) persistSavedRoutesToStorage();
    refreshCurrentRouteMarkers(route);
});

document.getElementById('btnSaveCustomRoutePin')?.addEventListener('click', () => {
    if (!pendingCustomPinEditState) return;
    const { route, pinIdx, lngLat, shape, color } = pendingCustomPinEditState;
    if (!route || !Array.isArray(lngLat) || lngLat.length < 2) {
        closeCustomRoutePinModal();
        return;
    }

    const titleInput = document.getElementById('customRoutePinTitleInput');
    const descInput = document.getElementById('customRoutePinDescInput');
    const cleanTitle = String(titleInput?.value || '').trim();
    const cleanDesc = String(descInput?.value || '').trim();

    if (!cleanTitle && !cleanDesc) {
        alert('請至少輸入「簡短標題」或「詳細文字敘述」其中一項！');
        titleInput?.focus();
        return;
    }

    if (isEditingMode) {
        pushEditUndoSnapshot(route);
    }
    if (!Array.isArray(route.customPins)) {
        route.customPins = [];
    }

    const finalTitle = cleanTitle || cleanDesc.slice(0, 10);
    if (typeof pinIdx === 'number' && pinIdx >= 0 && pinIdx < route.customPins.length) {
        route.customPins[pinIdx] = {
            ...route.customPins[pinIdx],
            lng: Number(lngLat[0].toFixed(6)),
            lat: Number(lngLat[1].toFixed(6)),
            shape: shape || 'teardrop',
            color: color || 'red',
            title: finalTitle,
            desc: cleanDesc
        };
    } else {
        route.customPins.push({
            id: 'cpin_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
            lng: Number(lngLat[0].toFixed(6)),
            lat: Number(lngLat[1].toFixed(6)),
            shape: shape || 'teardrop',
            color: color || 'red',
            title: finalTitle,
            desc: cleanDesc
        });
    }

    closeCustomRoutePinModal(true);
    vibrate([25, 20, 25]);
    if (!isEditingMode) {
        persistSavedRoutesToStorage();
    }
    refreshCurrentRouteMarkers(route);
    const promptEl = document.getElementById('editPromptText');
    if (promptEl && isEditingMode && editSubMode === 'customPin') {
        promptEl.innerText = `✅ 已儲存自訂插釘「${finalTitle}」！可按住插釘拖曳微調位置、點擊修改，或點地圖繼續新增`;
    }
});

// ==========================================
// 🔤 路線編輯模式專屬：「地圖純文字標籤」引擎（無大頭針圖示，直接貼在路面或路口，獨立於主軌跡，絕不改動清運主軌跡座標與總距離）
// ==========================================
const ROUTE_TEXT_LABEL_STYLE_META = {
    'red-white': { label: '🚨 紅底白字警示', btnClass: 'bg-red-600 text-white' },
    'yellow-black': { label: '⚠️ 黃黑高對比', btnClass: 'bg-yellow-400 text-slate-900' },
    'blue-white': { label: 'ℹ️ 藍底白字', btnClass: 'bg-blue-600 text-white' },
    'white-black': { label: '🏷️ 白底黑字', btnClass: 'bg-white text-slate-900' }
};

function renderRouteTextLabels(route, editable = false) {
    if (!route) return;
    if (!Array.isArray(route.textLabels)) {
        route.textLabels = [];
    }

    route.textLabels.forEach((lbl, lIdx) => {
        if (!lbl || typeof lbl.lng !== 'number' || typeof lbl.lat !== 'number') return;
        const textStr = String(lbl.text || '').trim();
        if (!textStr) return;
        const styleKey = ROUTE_TEXT_LABEL_STYLE_META[lbl.style] ? lbl.style : 'red-white';

        const wrapperEl = document.createElement('div');
        wrapperEl.className = `route-text-label-wrapper ${editable ? 'is-editable' : ''}`;
        if (editable) {
            wrapperEl.title = '點擊可修改文字或配色、按住可自由拖曳移動位置';
        }

        const pillEl = document.createElement('div');
        pillEl.className = `route-text-label-pill theme-${styleKey}`;
        pillEl.textContent = textStr;
        wrapperEl.appendChild(pillEl);

        const m = new maplibregl.Marker({
            element: wrapperEl,
            anchor: 'center',
            draggable: Boolean(editable),
            rotationAlignment: 'viewport',
            pitchAlignment: 'viewport'
        }).setLngLat([Number(lbl.lng), Number(lbl.lat)]).addTo(map);

        if (editable) {
            m.on('dragstart', () => {
                pushEditUndoSnapshot(route);
            });
            m.on('dragend', () => {
                const pos = m.getLngLat();
                lbl.lng = Number(pos.lng.toFixed(6));
                lbl.lat = Number(pos.lat.toFixed(6));
                vibrate(20);
            });

            wrapperEl.addEventListener('click', (e) => {
                e.stopPropagation();
                openRouteTextLabelModal(route, lIdx, [lbl.lng, lbl.lat]);
            });
        }

        domMarkers.push(m);
    });
}

let pendingRouteTextLabelEditState = null; // { route, labelIdx: number|null, lngLat: [lng, lat], style }

function syncRouteTextLabelModalStyleUI(styleKey) {
    document.querySelectorAll('.route-text-label-style-btn').forEach(btn => {
        const s = btn.getAttribute('data-text-label-style') || 'red-white';
        const isSel = (s === styleKey);
        const meta = ROUTE_TEXT_LABEL_STYLE_META[s] || ROUTE_TEXT_LABEL_STYLE_META['red-white'];
        const borderBase = (s === 'white-black' || s === 'yellow-black') ? 'border-slate-800' : 'border-transparent';
        btn.className = isSel
            ? `route-text-label-style-btn ${meta.btnClass} rounded-xl py-2 px-2 text-xs font-black border-2 border-gray-900 ring-2 ring-teal-400 shadow-sm active:scale-95`
            : `route-text-label-style-btn ${meta.btnClass} rounded-xl py-2 px-2 text-xs font-black border ${borderBase} opacity-75 active:scale-95`;
    });
}

function closeRouteTextLabelModal() {
    document.getElementById('routeTextLabelModal')?.classList.add('hidden');
    pendingRouteTextLabelEditState = null;
    if (typeof clearLockedRoutePointPreviewMarker === 'function') {
        clearLockedRoutePointPreviewMarker();
    }
}

function openRouteTextLabelModal(route, labelIdx = null, lngLat = null) {
    if (!isEditingMode || !route) return;
    if (!Array.isArray(route.textLabels)) route.textLabels = [];
    const existingLabel = (typeof labelIdx === 'number' && labelIdx >= 0 && labelIdx < route.textLabels.length)
        ? route.textLabels[labelIdx]
        : null;

    const coords = existingLabel
        ? [Number(existingLabel.lng), Number(existingLabel.lat)]
        : (Array.isArray(lngLat) && lngLat.length >= 2 ? [Number(lngLat[0]), Number(lngLat[1])] : null);
    if (!coords) return;

    const style = (existingLabel && ROUTE_TEXT_LABEL_STYLE_META[existingLabel.style])
        ? existingLabel.style
        : 'red-white';

    pendingRouteTextLabelEditState = {
        route,
        labelIdx: existingLabel ? labelIdx : null,
        lngLat: coords,
        style
    };

    if (typeof showLockedRoutePointPreviewMarker === 'function') {
        showLockedRoutePointPreviewMarker(
            coords,
            'select',
            existingLabel ? `🔤 修改文字標籤：${existingLabel.text || ''}` : '🔤 已鎖定文字標籤位置'
        );
    }
    if (typeof focusMapAboveBottomModal === 'function') {
        focusMapAboveBottomModal(coords);
    }

    const titleEl = document.getElementById('routeTextLabelModalTitle');
    if (titleEl) {
        titleEl.innerHTML = existingLabel
            ? '<span>✏️ 修改地圖純文字標籤</span>'
            : '<span>🔤 新增地圖純文字標籤</span>';
    }

    const textInput = document.getElementById('routeTextLabelInput');
    const delBtn = document.getElementById('btnDeleteRouteTextLabel');
    if (textInput) textInput.value = existingLabel?.text || '';
    if (delBtn) delBtn.classList.toggle('hidden', !existingLabel);

    syncRouteTextLabelModalStyleUI(style);
    document.getElementById('routeTextLabelModal')?.classList.remove('hidden');
    setTimeout(() => {
        textInput?.focus();
    }, 60);
}

document.querySelectorAll('.route-text-label-style-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pendingRouteTextLabelEditState) return;
        pendingRouteTextLabelEditState.style = btn.getAttribute('data-text-label-style') || 'red-white';
        syncRouteTextLabelModalStyleUI(pendingRouteTextLabelEditState.style);
    });
});

document.querySelectorAll('.route-text-label-preset-chip').forEach(chip => {
    chip.addEventListener('click', (e) => {
        e.stopPropagation();
        const preset = chip.getAttribute('data-text-preset') || '';
        const textInput = document.getElementById('routeTextLabelInput');
        if (textInput && preset) {
            textInput.value = preset;
            textInput.focus();
        }
    });
});

document.getElementById('btnCloseRouteTextLabelTop')?.addEventListener('click', closeRouteTextLabelModal);
document.getElementById('btnCancelRouteTextLabel')?.addEventListener('click', closeRouteTextLabelModal);

document.getElementById('btnDeleteRouteTextLabel')?.addEventListener('click', () => {
    if (!pendingRouteTextLabelEditState) return;
    const { route, labelIdx } = pendingRouteTextLabelEditState;
    if (!route || typeof labelIdx !== 'number' || labelIdx < 0 || labelIdx >= (route.textLabels || []).length) {
        closeRouteTextLabelModal();
        return;
    }
    const targetLbl = route.textLabels[labelIdx];
    if (!confirm(`確定要刪除文字標籤【${targetLbl?.text || ''}】嗎？`)) return;
    if (isEditingMode) pushEditUndoSnapshot(route);
    route.textLabels.splice(labelIdx, 1);
    closeRouteTextLabelModal();
    vibrate(25);
    refreshCurrentRouteMarkers(route);
});

document.getElementById('btnSaveRouteTextLabel')?.addEventListener('click', () => {
    if (!pendingRouteTextLabelEditState) return;
    const { route, labelIdx, lngLat, style } = pendingRouteTextLabelEditState;
    if (!route || !Array.isArray(lngLat) || lngLat.length < 2) {
        closeRouteTextLabelModal();
        return;
    }

    const textInput = document.getElementById('routeTextLabelInput');
    const cleanText = String(textInput?.value || '').trim();
    if (!cleanText) {
        alert('請輸入要貼在地圖上的標籤文字內容！');
        textInput?.focus();
        return;
    }

    if (isEditingMode) {
        pushEditUndoSnapshot(route);
    }
    if (!Array.isArray(route.textLabels)) {
        route.textLabels = [];
    }

    const validStyle = ROUTE_TEXT_LABEL_STYLE_META[style] ? style : 'red-white';
    if (typeof labelIdx === 'number' && labelIdx >= 0 && labelIdx < route.textLabels.length) {
        route.textLabels[labelIdx] = {
            ...route.textLabels[labelIdx],
            lng: Number(lngLat[0].toFixed(6)),
            lat: Number(lngLat[1].toFixed(6)),
            text: cleanText,
            style: validStyle
        };
    } else {
        route.textLabels.push({
            id: 'tlbl_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
            lng: Number(lngLat[0].toFixed(6)),
            lat: Number(lngLat[1].toFixed(6)),
            text: cleanText,
            style: validStyle
        });
    }

    closeRouteTextLabelModal();
    vibrate([25, 20, 25]);
    refreshCurrentRouteMarkers(route);
    const promptEl = document.getElementById('editPromptText');
    if (promptEl && isEditingMode && editSubMode === 'textLabel') {
        promptEl.innerText = `✅ 已貼上文字標籤「${cleanText}」！可按住標籤拖曳移動位置、點擊修改，或點地圖繼續新增`;
    }
});

// ==========================================
// ✏️ 手繪自由路線 ＋ 📍 點到點拉線（邏輯徹底分離，各自獨立處理，且與家具串路線完全隔離）
// - 手繪自由畫路線：100% 忠實保留使用者手繪原始座標，嚴禁呼叫 OSRM Map Matching 或任何路網吸附演算法
// - 點到點自動貼齊：獨立呼叫 OSRM foot 小巷路網模式，並附帶 > 2.2 倍直線距離繞路防呆（自動改用直線）
// ==========================================
let isManualDrawingMode = false;
let manualDrawToolMode = 'freehand'; // 'freehand'（✏️ 手繪自由路線）| 'point2point'（📍 點到點拉線）
let manualP2pAutoSnapRoad = true;    // 點到點拉線「🧲 自動馬路貼齊」開關（預設開啟）
let manualDrawMusicActive = true;    // 預設「🟢 音樂收運（畫綠線）」
let manualDrawSteps = [];            // 儲存每一筆手繪線段或點到點區段，支援「↩️ 復原」與「🗑️ 重畫」
let manualDrawReferencePins = [];    // v5.36：照針手繪的參考插針（慕斯先插、使用者照針畫線，存檔時變標籤＋語音）
let manualDrawRefMarkers = [];
function clearManualDrawReferencePins() {
    manualDrawRefMarkers.forEach(m => { try { m.remove(); } catch (e) {} });
    manualDrawRefMarkers = [];
}
function renderManualDrawReferencePins() {
    clearManualDrawReferencePins();
    manualDrawReferencePins.forEach((pin, i) => {
        const el = document.createElement('div');
        el.style.cssText = 'pointer-events:none;background:#7c3aed;color:#fff;font-weight:900;font-size:11px;padding:2px 7px;border-radius:999px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);white-space:nowrap;';
        el.textContent = `#${i + 1} ${pin.label || ''}`;
        const marker = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -6] })
            .setLngLat([pin.lng, pin.lat]).addTo(map);
        manualDrawRefMarkers.push(marker);
    });
}
let isManualDrawFetching = false;
let manualDrawActionSeq = 0;
let isManualFreehandStrokeActive = false;
let manualFreehandStrokeCoords = [];
let manualFreehandSnappedToPrevEnd = false;
let manualFreehandHasBridgePrefix = false;
let manualFreehandPrevTailCoords = [];
let manualFreehandIncomingUnitVec = null;

const FREEHAND_SNAP_ENDPOINT_MAX_METERS = 20;
const MANUAL_FREEHAND_MIN_STROKE_METERS = 8;
const P2P_OSRM_MAX_DETOUR_RATIO = 2.2;

const startManualDrawBtn = document.getElementById('startManualDrawBtn');
const manualDrawTopBanner = document.getElementById('manualDrawTopBanner');
const manualDrawPromptBadge = document.getElementById('manualDrawPromptBadge');
const manualDrawPromptText = document.getElementById('manualDrawPromptText');
const manualDrawUI = document.getElementById('manualDrawUI');
const manualDrawStatsNodes = document.getElementById('manualDrawStatsNodes');
const manualDrawStatsDist = document.getElementById('manualDrawStatsDist');
const btnManualModeFreehand = document.getElementById('btnManualModeFreehand');
const btnManualModeP2P = document.getElementById('btnManualModeP2P');
const manualP2pAutoSnapRow = document.getElementById('manualP2pAutoSnapRow');
const manualP2pAutoSnapCheckbox = document.getElementById('manualP2pAutoSnapCheckbox');
const btnManualMusicOn = document.getElementById('btnManualMusicOn');
const btnManualMusicOff = document.getElementById('btnManualMusicOff');
const btnManualUndo = document.getElementById('btnManualUndo');
const btnManualClear = document.getElementById('btnManualClear');
const btnManualSave = document.getElementById('btnManualSave');
const btnManualCancel = document.getElementById('btnManualCancel');

function updateManualToolModeUI() {
    const isFreehand = (manualDrawToolMode === 'freehand');
    if (btnManualModeFreehand && btnManualModeP2P) {
        if (isFreehand) {
            btnManualModeFreehand.className = 'bg-orange-500 text-white font-black py-2 px-2 rounded-xl text-xs shadow-sm active:scale-95 transition-all flex items-center justify-center gap-1';
            btnManualModeP2P.className = 'bg-transparent text-gray-600 hover:bg-white/70 font-black py-2 px-2 rounded-xl text-xs active:scale-95 transition-all flex items-center justify-center gap-1';
        } else {
            btnManualModeFreehand.className = 'bg-transparent text-gray-600 hover:bg-white/70 font-black py-2 px-2 rounded-xl text-xs active:scale-95 transition-all flex items-center justify-center gap-1';
            btnManualModeP2P.className = 'bg-indigo-600 text-white font-black py-2 px-2 rounded-xl text-xs shadow-sm active:scale-95 transition-all flex items-center justify-center gap-1';
        }
    }
    if (manualP2pAutoSnapRow) {
        manualP2pAutoSnapRow.classList.toggle('hidden', isFreehand);
    }
    if (manualP2pAutoSnapCheckbox) {
        manualP2pAutoSnapCheckbox.checked = Boolean(manualP2pAutoSnapRoad);
    }
    if (manualDrawPromptBadge) {
        manualDrawPromptBadge.classList.toggle('bg-orange-600/95', isFreehand);
        manualDrawPromptBadge.classList.toggle('bg-indigo-600/95', !isFreehand);
    }
    if (isManualDrawingMode) {
        if (isFreehand) {
            try { map.dragPan.disable(); } catch (e) {}
            try { map.touchPitch?.disable(); } catch (e) {}
        } else {
            try { map.dragPan.enable(); } catch (e) {}
            try { map.touchPitch?.enable(); } catch (e) {}
        }
        ensureEditorMapZoomEnabled();
        document.getElementById('appStatusTitle').innerText = isFreehand ? '✏️ 手繪自由路線' : '📍 點到點拉線';
        if (manualDrawPromptText) {
            manualDrawPromptText.textContent = isFreehand
                ? '✏️ 手指按住拖曳自由畫橘色線，續畫會自動銜接上一筆終點（雙指可縮放移動）'
                : (manualP2pAutoSnapRoad
                    ? '📍 依序點擊地圖起點與轉彎路口（已開啟自動馬路貼齊）'
                    : '📍 依序點擊地圖起點與轉彎路口（直線連接模式）');
        }
    }
}

if (btnManualModeFreehand) {
    btnManualModeFreehand.onclick = () => {
        if (manualDrawToolMode === 'freehand') return;
        manualDrawToolMode = 'freehand';
        manualDrawActionSeq++;
        isManualDrawFetching = false;
        cancelActiveManualFreehandStroke();
        updateManualToolModeUI();
        renderManualDrawPreview();
    };
}

if (btnManualModeP2P) {
    btnManualModeP2P.onclick = () => {
        if (manualDrawToolMode === 'point2point') return;
        manualDrawToolMode = 'point2point';
        cancelActiveManualFreehandStroke();
        try { map.dragPan.enable(); } catch (e) {}
        try { map.touchZoomRotate.enable(); } catch (e) {}
        try { map.touchPitch?.enable(); } catch (e) {}
        updateManualToolModeUI();
        renderManualDrawPreview();
    };
}

if (manualP2pAutoSnapCheckbox) {
    manualP2pAutoSnapCheckbox.onchange = () => {
        manualP2pAutoSnapRoad = Boolean(manualP2pAutoSnapCheckbox.checked);
        updateManualToolModeUI();
    };
}

function updateManualMusicSwitchUI() {
    if (!btnManualMusicOn || !btnManualMusicOff) return;
    if (manualDrawMusicActive) {
        btnManualMusicOn.className = 'bg-green-600 text-white font-extrabold py-2 px-2 rounded-xl text-xs sm:text-sm shadow-md active:scale-95 transition-all flex items-center justify-center gap-1';
        btnManualMusicOff.className = 'bg-transparent text-gray-600 hover:bg-white/60 font-extrabold py-2 px-2 rounded-xl text-xs sm:text-sm active:scale-95 transition-all flex items-center justify-center gap-1';
    } else {
        btnManualMusicOn.className = 'bg-transparent text-gray-600 hover:bg-white/60 font-extrabold py-2 px-2 rounded-xl text-xs sm:text-sm active:scale-95 transition-all flex items-center justify-center gap-1';
        btnManualMusicOff.className = 'bg-blue-600 text-white font-extrabold py-2 px-2 rounded-xl text-xs sm:text-sm shadow-md active:scale-95 transition-all flex items-center justify-center gap-1';
    }
}

if (btnManualMusicOn) {
    btnManualMusicOn.onclick = () => {
        manualDrawMusicActive = true;
        updateManualMusicSwitchUI();
    };
}
if (btnManualMusicOff) {
    btnManualMusicOff.onclick = () => {
        manualDrawMusicActive = false;
        updateManualMusicSwitchUI();
    };
}

// 將 OSRM 或直線的座標串列細分為每 6 公尺一個軌跡點（與高精度 GPS 實車錄製密度一致，確保事後編輯點擊、重播與導航偏離偵測 100% 順暢）
function densifyRoadCoordinates(rawCoords, maxStepMeters = 6) {
    if (!Array.isArray(rawCoords) || rawCoords.length === 0) return [];
    if (rawCoords.length === 1) {
        return [[Number(rawCoords[0][0].toFixed(6)), Number(rawCoords[0][1].toFixed(6))]];
    }

    const result = [[Number(rawCoords[0][0].toFixed(6)), Number(rawCoords[0][1].toFixed(6))]];
    for (let i = 0; i < rawCoords.length - 1; i++) {
        const [lng1, lat1] = rawCoords[i];
        const [lng2, lat2] = rawCoords[i + 1];
        const distMeters = getDistanceKm(lng1, lat1, lng2, lat2) * 1000;

        if (distMeters <= 0.1) continue;

        if (distMeters > maxStepMeters) {
            const steps = Math.ceil(distMeters / maxStepMeters);
            for (let s = 1; s <= steps; s++) {
                const t = s / steps;
                const interpLng = Number((lng1 + (lng2 - lng1) * t).toFixed(6));
                const interpLat = Number((lat1 + (lat2 - lat1) * t).toFixed(6));
                result.push([interpLng, interpLat]);
            }
        } else {
            result.push([Number(lng2.toFixed(6)), Number(lat2.toFixed(6))]);
        }
    }
    return result;
}

// 規範化方位角為 0~360 整數（若無效則回傳 null）
function normalizeValidHeadingDeg(rawHeading) {
    if (typeof rawHeading !== 'number' || isNaN(rawHeading) || !isFinite(rawHeading)) {
        return null;
    }
    return ((Math.round(rawHeading) % 360) + 360) % 360;
}

// 📍 點到點拉線專屬：獨立呼叫 OSRM foot 小巷路網模式（避免單行道／分隔島限制造成繞大圈）
// - 內建繞路防呆機制：當貼齊後路徑長度超過兩點直線距離的 2.2 倍時，自動捨棄繞路結果改用兩點直線連接
// - 與家具模式（src/furniture-osrm.js）及手繪自由畫路線完全分離
async function fetchPointToPointFootRoadGeometry(lng1, lat1, lng2, lat2) {
    const straightDistKm = getDistanceKm(lng1, lat1, lng2, lat2);
    if (straightDistKm * 1000 < 1) {
        return {
            coords: [[lng1, lat1], [lng2, lat2]],
            usedOsrm: false,
            detourFallback: false
        };
    }

    const osrmFootUrl = `https://router.project-osrm.org/route/v1/foot/${lng1},${lat1};${lng2},${lat2}?overview=full&geometries=geojson`;
    try {
        const res = await fetchWithTimeout(osrmFootUrl, {}, 4000);
        if (res.ok) {
            const data = await res.json();
            const coords = data?.routes?.[0]?.geometry?.coordinates;
            if (data?.code === 'Ok' && Array.isArray(coords) && coords.length >= 2) {
                // 確保起點與前一段終點精準銜接無縫隙
                const alignedCoords = [[lng1, lat1], ...coords.slice(1)];
                let snappedDistKm = 0;
                for (let i = 1; i < alignedCoords.length; i++) {
                    snappedDistKm += getDistanceKm(
                        alignedCoords[i - 1][0], alignedCoords[i - 1][1],
                        alignedCoords[i][0], alignedCoords[i][1]
                    );
                }

                // 繞路防呆機制：若貼齊路徑長度 > 兩點直線距離的 2.2 倍，捨棄繞路改用兩點直線
                if (snappedDistKm > straightDistKm * P2P_OSRM_MAX_DETOUR_RATIO) {
                    return {
                        coords: [[lng1, lat1], [lng2, lat2]],
                        usedOsrm: false,
                        detourFallback: true
                    };
                }

                return {
                    coords: alignedCoords,
                    usedOsrm: true,
                    detourFallback: false
                };
            }
        }
    } catch (err) {
        // 網路超時或失敗時自動降級為兩點直線連接
    }

    return {
        coords: [[lng1, lat1], [lng2, lat2]],
        usedOsrm: false,
        detourFallback: false
    };
}

// 由 manualDrawSteps 建構與 GPS 實車錄製 100% 相同結構的 points、events 與總距離（支援單筆或多筆自由手繪線段）
function buildManualRouteFromSteps() {
    if (manualDrawSteps.length === 0) {
        return { points: [], events: [], totalDistKm: 0 };
    }

    const baseTime = Date.now();
    let curTime = baseTime;
    const points = [];
    const events = [];
    let totalDistKm = 0;

    for (let sIdx = 0; sIdx < manualDrawSteps.length; sIdx++) {
        const step = manualDrawSteps[sIdx];
        const segMusic = Boolean(step.musicActive);
        const segCoords = Array.isArray(step.densifiedCoords) && step.densifiedCoords.length > 0
            ? step.densifiedCoords
            : (step.clickLngLat ? [step.clickLngLat] : []);
        if (segCoords.length === 0) continue;

        if (points.length === 0) {
            const [lng0, lat0] = segCoords[0];
            points.push({
                lng: lng0,
                lat: lat0,
                time: curTime,
                musicActive: segMusic,
                music: segMusic,
                bearing: 0,
                isKeyNode: true
            });
            if (segMusic) {
                events.push({
                    type: 'on',
                    lng: lng0,
                    lat: lat0,
                    ptIdx: 0,
                    pointIndex: 0,
                    bearing: 0
                });
            }
        } else {
            const prevMusic = Boolean(points[points.length - 1].musicActive);
            if (segMusic !== prevMusic) {
                const transIdx = points.length - 1;
                const transPt = points[transIdx];
                events.push({
                    type: segMusic ? 'on' : 'off',
                    lng: transPt.lng,
                    lat: transPt.lat,
                    ptIdx: transIdx,
                    pointIndex: transIdx,
                    bearing: transPt.bearing || 0
                });
            }
        }

        const startIdx = (points.length === 1 && sIdx === 0) ? 1 : 0;
        for (let cIdx = startIdx; cIdx < segCoords.length; cIdx++) {
            const [lng, lat] = segCoords[cIdx];
            const prevPt = points[points.length - 1];

            const dKm = getDistanceKm(prevPt.lng, prevPt.lat, lng, lat);
            if (dKm * 1000 < 0.05) continue;

            const segBearing = getBearing(prevPt.lng, prevPt.lat, lng, lat);
            totalDistKm += dKm;
            // 依約 20 km/h 清運車速遞增時間戳記
            const stepMs = Math.max(400, Math.round((dKm / 20) * 3600 * 1000));
            curTime += stepMs;

            points.push({
                lng,
                lat,
                time: curTime,
                musicActive: segMusic,
                music: segMusic,
                bearing: segBearing,
                isKeyNode: true
            });
        }
    }

    if (points.length >= 2) {
        points[0].bearing = points[1].bearing || 0;
        if (events.length > 0 && events[0].ptIdx === 0) {
            events[0].bearing = points[0].bearing;
        }
    }

    return { points, events, totalDistKm };
}

function renderManualDrawPreview() {
    const { points, events, totalDistKm } = buildManualRouteFromSteps();

    // 同步至全域即時路線軌跡資料結構
    routePoints = points;
    musicEvents = events;
    totalDistanceKm = totalDistKm;

    const visualPts = computeVisualRightOffsetCoords(points);
    clearDomMarkers();
    updateRouteLayers(points);

    if (points.length >= 1) {
        const startLngLat = visualPts.length > 0
            ? [visualPts[0].lng, visualPts[0].lat]
            : [points[0].lng, points[0].lat];
        addPinMarker(startLngLat, '<div class="pin-s pointer-events-none"><span>S</span></div>');
    }

    if (points.length >= 2) {
        const lastIdx = points.length - 1;
        const endLngLat = visualPts.length > lastIdx
            ? [visualPts[lastIdx].lng, visualPts[lastIdx].lat]
            : [points[lastIdx].lng, points[lastIdx].lat];
        addPinMarker(endLngLat, '<div class="pin-e pointer-events-none"><span>E</span></div>');
    }

    // 標示音樂開關切換點
    events.forEach(ev => {
        if (ev.type === 'on') {
            addPinMarker([ev.lng, ev.lat], `<div class="music-marker music-on-pin pointer-events-none"><i class="fa-solid fa-music"></i> 開</div>`);
        } else if (ev.type === 'off') {
            addPinMarker([ev.lng, ev.lat], `<div class="music-marker music-off-pin pointer-events-none"><i class="fa-solid fa-volume-xmark"></i> 關</div>`);
        }
    });

    const hasValidRoute = points.length >= 2;
    if (manualDrawStatsNodes) {
        if (manualDrawToolMode === 'point2point') {
            manualDrawStatsNodes.innerHTML = manualDrawSteps.length > 0
                ? `<i class="fa-solid fa-location-dot"></i> 已點選 ${manualDrawSteps.length} 處（${points.length} 點）`
                : `<i class="fa-solid fa-location-dot"></i> 請點擊地圖設定起點`;
        } else {
            manualDrawStatsNodes.innerHTML = hasValidRoute
                ? `<i class="fa-solid fa-pen-nib"></i> 已畫 ${manualDrawSteps.length} 筆（${points.length} 點）`
                : `<i class="fa-solid fa-pen-nib"></i> 尚未繪製軌跡`;
        }
    }
    if (manualDrawStatsDist) {
        manualDrawStatsDist.textContent = `總距離 ${totalDistKm.toFixed(2)} km`;
    }
    if (btnManualUndo) {
        btnManualUndo.disabled = (manualDrawSteps.length === 0 && !isManualDrawFetching);
    }
    if (btnManualClear) {
        btnManualClear.disabled = (manualDrawSteps.length === 0 && !isManualDrawFetching);
    }
    if (btnManualSave) {
        btnManualSave.disabled = !hasValidRoute;
    }
}

// 取得目前畫布上已繪製路線的最後一個端點 E（[lng, lat]）
function getLastManualDrawEndpoint() {
    for (let i = manualDrawSteps.length - 1; i >= 0; i--) {
        const step = manualDrawSteps[i];
        const coords = Array.isArray(step?.densifiedCoords) && step.densifiedCoords.length > 0
            ? step.densifiedCoords
            : (Array.isArray(step?.clickLngLat) ? [step.clickLngLat] : []);
        if (coords.length > 0) {
            const last = coords[coords.length - 1];
            return [last[0], last[1]];
        }
    }
    return null;
}

// 收集前一段路線尾端約 maxTailMeters 公尺的座標串（依順序由舊到新，最後一點即為終點 E），供防折返重疊修剪比對
function getPreviousManualDrawTailCoords(maxTailMeters = 35) {
    const tailReversed = [];
    let accumMeters = 0;

    for (let sIdx = manualDrawSteps.length - 1; sIdx >= 0; sIdx--) {
        const step = manualDrawSteps[sIdx];
        const coords = Array.isArray(step?.densifiedCoords) && step.densifiedCoords.length > 0
            ? step.densifiedCoords
            : (Array.isArray(step?.clickLngLat) ? [step.clickLngLat] : []);
        for (let cIdx = coords.length - 1; cIdx >= 0; cIdx--) {
            const pt = coords[cIdx];
            if (tailReversed.length > 0) {
                const prev = tailReversed[tailReversed.length - 1];
                const dM = getDistanceKm(prev[0], prev[1], pt[0], pt[1]) * 1000;
                if (dM < 0.05) continue;
                accumMeters += dM;
            }
            tailReversed.push([pt[0], pt[1]]);
            if (accumMeters >= maxTailMeters) {
                return tailReversed.reverse();
            }
        }
    }
    return tailReversed.reverse();
}

// 計算前一段路線進入終點 E 的局部平面單位方向向量（指向 E）
function computeIncomingTailUnitVector(tailCoords) {
    if (!Array.isArray(tailCoords) || tailCoords.length < 2) return null;
    const endCoord = tailCoords[tailCoords.length - 1];
    const cosLat = Math.max(0.2, Math.cos((endCoord[1] * Math.PI) / 180));
    const mPerDegLat = 111320;
    const mPerDegLng = 111320 * cosLat;

    // 優先取距離終點 E 約 6m~15m 的前段參考點，避免單一微抖動點影響切線方向
    let refCoord = tailCoords[0];
    for (let i = tailCoords.length - 2; i >= 0; i--) {
        const dM = getDistanceKm(tailCoords[i][0], tailCoords[i][1], endCoord[0], endCoord[1]) * 1000;
        refCoord = tailCoords[i];
        if (dM >= 6) break;
    }

    const dx = (endCoord[0] - refCoord[0]) * mPerDegLng;
    const dy = (endCoord[1] - refCoord[1]) * mPerDegLat;
    const len = Math.hypot(dx, dy);
    if (len < 0.2) return null;
    return { x: dx / len, y: dy / len };
}

// 判斷接續繪製時的新座標點是否往回重疊到前一段路線尾巴（折返重疊判定）
function isPointBacktrackingOntoPrevTail(coord, prevEnd, prevTailCoords, incomingUnitVec) {
    if (!coord || !prevEnd || !incomingUnitVec || !Array.isArray(prevTailCoords) || prevTailCoords.length < 2) {
        return false;
    }
    const cosLat = Math.max(0.2, Math.cos((prevEnd[1] * Math.PI) / 180));
    const dx = (coord[0] - prevEnd[0]) * 111320 * cosLat;
    const dy = (coord[1] - prevEnd[1]) * 111320;
    const distFromE = Math.hypot(dx, dy);

    // 超出接續交界範圍（> 22m）即停止判定為起筆折返
    if (distFromE > 22) return false;
    if (distFromE < 0.3) return true;

    // 沿前段行進方向的投影：< -0.5m 代表落在終點 E 後方（往回折返）
    const proj = dx * incomingUnitVec.x + dy * incomingUnitVec.y;
    if (proj >= -0.5) return false;

    // 計算該點至前段尾巴各線段的最短距離（公尺）
    let minTailDistM = Infinity;
    for (let i = 0; i < prevTailCoords.length - 1; i++) {
        const a = prevTailCoords[i];
        const b = prevTailCoords[i + 1];
        const dM = (typeof pointToSegmentDistMeters === 'function')
            ? pointToSegmentDistMeters(coord[0], coord[1], a[0], a[1], b[0], b[1])
            : getDistanceKm(coord[0], coord[1], a[0], a[1]) * 1000;
        if (dM < minTailDistM) minTailDistM = dM;
    }

    // 距離前段尾巴 <= 8m 且確實沿著前段尾巴往回重疊（非垂直轉向旁巷）
    return minTailDistM <= 8 && minTailDistM <= Math.abs(proj) * 1.2 + 2;
}

// 接續手繪防折返重疊修剪：過濾掉交接處往回重疊前段尾巴與起筆毛刺折返點
function trimBacktrackingJunctionPoints(rawCoords, prevTailCoords) {
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) return rawCoords || [];
    if (!Array.isArray(prevTailCoords) || prevTailCoords.length < 2) return rawCoords;

    const prevEnd = prevTailCoords[prevTailCoords.length - 1];
    const incomingVec = computeIncomingTailUnitVector(prevTailCoords);

    // 1. 濾除開頭往回重疊到前段尾巴的重複／折返觸控點
    let firstValidIdx = 1;
    while (firstValidIdx < rawCoords.length) {
        const candidate = rawCoords[firstValidIdx];
        const dFromEM = getDistanceKm(prevEnd[0], prevEnd[1], candidate[0], candidate[1]) * 1000;
        if (dFromEM < 0.3 || isPointBacktrackingOntoPrevTail(candidate, prevEnd, prevTailCoords, incomingVec)) {
            firstValidIdx++;
            continue;
        }
        break;
    }

    const cleaned = [[prevEnd[0], prevEnd[1]], ...rawCoords.slice(firstValidIdx)];
    if (cleaned.length < 3) return cleaned;

    // 2. 過濾交接處（距終點 E <= 12m）因落筆微抖動造成的尖銳髮夾折返毛刺
    const cosLat = Math.max(0.2, Math.cos((prevEnd[1] * Math.PI) / 180));
    const toLocalXY = (pt) => ({
        x: (pt[0] - prevEnd[0]) * 111320 * cosLat,
        y: (pt[1] - prevEnd[1]) * 111320
    });

    let i = 1;
    while (i < cleaned.length - 1 && i <= 6) {
        const pPrev = toLocalXY(cleaned[i - 1]);
        const pCurr = toLocalXY(cleaned[i]);
        const pNext = toLocalXY(cleaned[i + 1]);
        const distCurrE = Math.hypot(pCurr.x, pCurr.y);
        if (distCurrE > 12) break;

        const v1x = pCurr.x - pPrev.x, v1y = pCurr.y - pPrev.y;
        const v2x = pNext.x - pCurr.x, v2y = pNext.y - pCurr.y;
        const len1 = Math.hypot(v1x, v1y);
        const len2 = Math.hypot(v2x, v2y);
        const distNextE = Math.hypot(pNext.x, pNext.y);

        if (len1 > 0.1 && len2 > 0.1) {
            const cosAngle = (v1x * v2x + v1y * v2y) / (len1 * len2);
            if (cosAngle < -0.75 && distNextE < distCurrE) {
                cleaned.splice(i, 1);
                continue;
            }
        }
        i++;
    }

    return cleaned;
}

function cancelActiveManualFreehandStroke() {
    isManualFreehandStrokeActive = false;
    manualFreehandStrokeCoords = [];
    manualFreehandSnappedToPrevEnd = false;
    manualFreehandHasBridgePrefix = false;
    manualFreehandPrevTailCoords = [];
    manualFreehandIncomingUnitVec = null;
    updateFreehandTempLayer([]);
    if (isManualDrawingMode && manualDrawToolMode === 'freehand') {
        try { map.dragPan.disable(); } catch (e) {}
    } else {
        try { map.dragPan.enable(); } catch (e) {}
    }
    ensureEditorMapZoomEnabled();
}

function commitManualFreehandStroke() {
    const rawCoords = manualFreehandStrokeCoords.slice();
    const hadBridgePrefix = Boolean(manualFreehandHasBridgePrefix);

    isManualFreehandStrokeActive = false;
    manualFreehandStrokeCoords = [];
    manualFreehandSnappedToPrevEnd = false;
    manualFreehandHasBridgePrefix = false;
    manualFreehandPrevTailCoords = [];
    manualFreehandIncomingUnitVec = null;
    updateFreehandTempLayer([]);
    if (isManualDrawingMode && manualDrawToolMode === 'freehand') {
        try { map.dragPan.disable(); } catch (e) {}
    } else {
        try { map.dragPan.enable(); } catch (e) {}
    }
    ensureEditorMapZoomEnabled();

    if (!isManualDrawingMode || rawCoords.length < 2) return;

    // 單筆手繪基礎防抖抽稀：過濾距離小於約 4.2 公尺（3~5m）的微小抖動點，保留起點、終點與明顯轉折點；
    // 若本筆係自動銜接上一筆終點（hadBridgePrefix），僅針對使用者實際新繪筆畫部分抽稀並驗證最小有效長度，
    // 再將上一筆終點置於最前端，確保與前筆連續銜接無斷點且不因遠處誤觸產生雜線
    const userDrawnRaw = hadBridgePrefix ? rawCoords.slice(1) : rawCoords;
    if (userDrawnRaw.length < 2) return;
    const simplifiedDrawn = simplifyFreehandStrokeCoords(userDrawnRaw, 4.2, 12, 18);
    if (simplifiedDrawn.length < 2) return;

    // 最小有效筆畫門檻（< 8m 視為誤觸或純折返抖動自動取消）
    let strokeMeters = 0;
    for (let i = 1; i < simplifiedDrawn.length; i++) {
        strokeMeters += getDistanceKm(
            simplifiedDrawn[i - 1][0], simplifiedDrawn[i - 1][1],
            simplifiedDrawn[i][0], simplifiedDrawn[i][1]
        ) * 1000;
    }
    if (strokeMeters < MANUAL_FREEHAND_MIN_STROKE_METERS) return;

    const finalFreehandCoords = hadBridgePrefix
        ? [rawCoords[0], ...simplifiedDrawn]
        : simplifiedDrawn;

    // 手繪自由路線存檔保護：
    // 嚴禁呼叫 OSRM 或道路吸附（Snap），保留原始手繪座標並自動與上一筆終點首尾相連成單一連續軌跡，
    // 同時保留單筆紀錄於 manualDrawSteps 供「復原」按鈕撤銷最後一筆
    const endCoord = finalFreehandCoords[finalFreehandCoords.length - 1];
    manualDrawSteps.push({
        clickLngLat: endCoord,
        musicActive: manualDrawMusicActive,
        densifiedCoords: finalFreehandCoords,
        usedOsrm: false,
        sourceMode: 'freehand'
    });

    vibrate(30);
    if (manualDrawPromptText) {
        manualDrawPromptText.textContent = manualDrawSteps.length === 1
            ? `✅ 已繪製第 1 筆手繪軌跡（保留 ${finalFreehandCoords.length} 個關鍵點）！雙指移動地圖後再畫將自動銜接終點`
            : `✅ 已自動銜接上一筆終點（累計 ${manualDrawSteps.length} 筆連續軌跡）！可繼續補畫、按「復原」撤銷上一筆，或直接儲存`;
    }
    renderManualDrawPreview();
}

function buildManualRouteRecordObject(routeName, authorName) {
    const { points, events, totalDistKm } = buildManualRouteFromSteps();
    if (points.length < 2) return null;

    const estElapsedSec = Math.max(10, Math.round((totalDistKm / 20) * 3600));
    const mins = Math.floor(estElapsedSec / 60), secs = estElapsedSec % 60;
    const nowId = Date.now();
    // 手繪／多筆接段建立新路線一律配發全新唯一序號與路線 ID，嚴禁沿用既有路線 ID 覆蓋本機舊路線
    const freshIdentity = generateUniqueRouteIdentity(savedRoutes);
    const uniqueName = resolveUniqueNewRouteName(routeName, savedRoutes, '新路線');

    // v5.36：照針手繪存檔，參考插針變成文字標籤＋語音提醒（貼到手繪線上最近的點）
    const refTextLabels = manualDrawReferencePins.map((pin, i) => ({
        id: `tlbl_draw_${nowId}_${i}`,
        lat: pin.lat, lng: pin.lng,
        text: pin.label || `點位 ${i + 1}`,
        style: 'red-white'
    }));
    const refVoiceEvents = manualDrawReferencePins.map(pin => {
        let bestIdx = 0, bestDist = Infinity;
        points.forEach((pt, idx) => {
            const d = getDistanceKm(pin.lng, pin.lat, pt.lng, pt.lat);
            if (d < bestDist) { bestDist = d; bestIdx = idx; }
        });
        const bp = points[bestIdx];
        return {
            type: 'alert', note: pin.label || '',
            lng: bp.lng, lat: bp.lat,
            ptIdx: bestIdx, pointIndex: bestIdx,
            bearing: bp.bearing || 0,
            createdAt: nowId, played: false, prePlayed: false
        };
    }).filter(ev => ev.note);

    return {
        textLabels: refTextLabels,
        id: freshIdentity.id,
        originId: freshIdentity.originId,
        routeId: freshIdentity.routeId,
        name: uniqueName,
        author: authorName,
        routeVersion: 1,
        baseVersion: 1,
        hasLocalEdit: false,
        updatedAt: nowId,
        date: new Date(nowId).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
        createdAt: new Date(nowId).toISOString(),
        distance: totalDistKm.toFixed(2),
        timeStr: `${mins}m ${secs}s`,
        points: points,
        events: [...events, ...refVoiceEvents],
        alerts: [],
        warnings: []
    };
}

function enterManualDrawMode(referencePins = []) {
    if (isRecording) return;
    manualDrawReferencePins = Array.isArray(referencePins)
        ? referencePins.filter(p => p && isFinite(p.lng) && isFinite(p.lat)).map(p => ({ lng: Number(p.lng), lat: Number(p.lat), label: String(p.label || '').trim() }))
        : [];
    isManualDrawingMode = true;
    manualDrawMusicActive = true;
    manualDrawSteps = [];
    isManualDrawFetching = false;
    manualDrawActionSeq++;
    cancelActiveManualFreehandStroke();

    ensureEditorMapZoomEnabled();
    try { map.dragPan.enable(); } catch (e) {}
    updateManualMusicSwitchUI();
    setCameraFollow(false);

    document.getElementById('mainUI').classList.add('hidden');
    document.getElementById('routeDetailUI').classList.add('hidden');
    document.getElementById('playbackUI').classList.add('hidden');
    document.getElementById('topBackBtn').classList.add('hidden');

    if (manualDrawTopBanner) manualDrawTopBanner.classList.remove('hidden');
    if (manualDrawUI) manualDrawUI.classList.remove('hidden');
    updateManualToolModeUI();

    clearDomMarkers();
    updateRouteLayers([]);
    map.getSource('bg-route')?.setData(emptyGeoJSON());
    renderManualDrawPreview();
    renderManualDrawReferencePins();
    if (manualDrawReferencePins.length > 0 && manualDrawPromptText) {
        manualDrawPromptText.textContent = `✏️ 照著紫色插針（共 ${manualDrawReferencePins.length} 支）手指拖曳畫出你實際要跑的路線，畫完按儲存，針會變成標籤與語音提醒`;
    }

    window.history.pushState({ pwa: true }, '');
}

function exitManualDrawModeToMain() {
    // 先關閉手繪模式旗標，再取消筆畫並完整還原 MapLibre 所有預設觸控手勢（dragPan / touchZoomRotate / scrollZoom / dragRotate）
    isManualDrawingMode = false;
    clearManualDrawReferencePins();
    manualDrawReferencePins = [];
    cancelActiveManualFreehandStroke();
    manualDrawSteps = [];
    isManualDrawFetching = false;
    manualDrawActionSeq++;
    restoreDefaultMapGestures();

    if (manualDrawTopBanner) manualDrawTopBanner.classList.add('hidden');
    if (manualDrawUI) manualDrawUI.classList.add('hidden');
    backToMain();
    // 從社區/家具模式進手繪，取消後自動回到原模式，選好的針原封不動
    if (window.manualDrawReturnVariant && typeof setFurnitureModeActive === 'function') {
        const v = window.manualDrawReturnVariant;
        window.manualDrawReturnVariant = null;
        setTimeout(() => setFurnitureModeActive(true, { variant: v }), 60);
    }
}

if (startManualDrawBtn) {
    startManualDrawBtn.onclick = () => enterManualDrawMode();
}

if (btnManualUndo) {
    btnManualUndo.onclick = () => {
        if (!isManualDrawingMode) return;
        manualDrawActionSeq++;
        isManualDrawFetching = false;
        cancelActiveManualFreehandStroke();
        if (manualDrawSteps.length > 0) {
            manualDrawSteps.pop();
            vibrate(30);
        }
        if (manualDrawPromptText) {
            if (manualDrawToolMode === 'point2point') {
                manualDrawPromptText.textContent = manualDrawSteps.length === 0
                    ? '📍 依序點擊地圖起點與轉彎路口連線'
                    : '↩️ 已復原上一步，請繼續點擊下一個路口';
            } else {
                manualDrawPromptText.textContent = manualDrawSteps.length === 0
                    ? '✏️ 手指按住拖曳自由畫橘色線，續畫會自動銜接上一筆終點（雙指可縮放移動）'
                    : '↩️ 已復原上一筆，繼續拖曳補畫將自動從目前終點連續銜接';
            }
        }
        renderManualDrawPreview();
    };
}

const manualClearConfirmModal = document.getElementById('manualClearConfirmModal');
const btnConfirmManualClear = document.getElementById('btnConfirmManualClear');
const btnCancelManualClear = document.getElementById('btnCancelManualClear');

function closeManualClearConfirmModal() {
    if (manualClearConfirmModal) {
        manualClearConfirmModal.classList.add('hidden');
    }
}

function executeManualDrawClear() {
    if (!isManualDrawingMode) return;
    manualDrawActionSeq++;
    isManualDrawFetching = false;
    cancelActiveManualFreehandStroke();
    if (manualDrawSteps.length === 0) return;
    manualDrawSteps = [];
    vibrate(35);
    if (manualDrawPromptText) {
        manualDrawPromptText.textContent = manualDrawToolMode === 'point2point'
            ? '🗑️ 已清除軌跡，請重新點擊起點與路口'
            : '🗑️ 已清除軌跡，請重新按住拖曳自由畫橘色線';
    }
    renderManualDrawPreview();
}

if (btnConfirmManualClear) {
    btnConfirmManualClear.onclick = () => {
        closeManualClearConfirmModal();
        executeManualDrawClear();
    };
}

if (btnCancelManualClear) {
    btnCancelManualClear.onclick = () => {
        closeManualClearConfirmModal();
    };
}

if (manualClearConfirmModal) {
    manualClearConfirmModal.addEventListener('click', (e) => {
        if (e.target === manualClearConfirmModal) {
            closeManualClearConfirmModal();
        }
    });
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && manualClearConfirmModal && !manualClearConfirmModal.classList.contains('hidden')) {
        closeManualClearConfirmModal();
    }
});

if (btnManualClear) {
    btnManualClear.onclick = () => {
        if (!isManualDrawingMode) return;
        const { points, totalDistKm } = buildManualRouteFromSteps();
        const hasDrawnTrack = manualDrawSteps.length > 0 || points.length > 0 || totalDistKm > 0;
        if (!hasDrawnTrack) {
            manualDrawActionSeq++;
            isManualDrawFetching = false;
            cancelActiveManualFreehandStroke();
            renderManualDrawPreview();
            return;
        }
        if (manualClearConfirmModal) {
            manualClearConfirmModal.classList.remove('hidden');
        } else if (confirm('確定要清除目前所有已繪製的軌跡重新畫嗎？')) {
            executeManualDrawClear();
        }
    };
}

if (btnManualCancel) {
    btnManualCancel.onclick = () => {
        if (!isManualDrawingMode) return;
        cancelActiveManualFreehandStroke();
        if (manualDrawSteps.length >= 1) {
            if (!confirm('確定要放棄目前手繪的路線並返回主畫面嗎？')) return;
        }
        exitManualDrawModeToMain();
    };
}

if (btnManualSave) {
    btnManualSave.onclick = () => {
        if (!isManualDrawingMode) return;
        cancelActiveManualFreehandStroke();

        const { points } = buildManualRouteFromSteps();
        if (points.length < 2) {
            alert('請先用手指在地圖上按住拖曳畫出路線軌跡才能儲存！');
            return;
        }

        const defaultName = "鶯歌路線 " + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const name = prompt("手繪路線完成！請輸入路線名稱（如：尖山線第一趟）：", defaultName);
        if (!name || !name.trim()) return;

        const savedAuthor = localStorage.getItem('fleet_user_name') || localStorage.getItem('yinggeRouteLastAuthor') || '凱哥';
        const authorInput = prompt("請輸入這條路線的創作者署名：", savedAuthor);
        if (authorInput === null) return;
        const author = authorInput.trim() || "熱心隊員";
        localStorage.setItem('yinggeRouteLastAuthor', author);

        const newRoute = buildManualRouteRecordObject(name, author);
        if (!newRoute) return;

        // 以全新紀錄插入路線庫最上方，確保不覆蓋任何既有路線
        savedRoutes.unshift(newRoute);
        persistSavedRoutesToStorage();

        // 退出手繪模式並進入該路線預覽詳情頁（完整還原 MapLibre 互動開關與清空暫存圖層）
        isManualDrawingMode = false;
        manualDrawSteps = [];
        clearManualDrawReferencePins();
        manualDrawReferencePins = [];
        isManualDrawFetching = false;
        manualDrawActionSeq++;
        updateFreehandTempLayer([]);
        try { map.dragPan.enable(); } catch (e) {}
        ensureEditorMapZoomEnabled();
        if (manualDrawTopBanner) manualDrawTopBanner.classList.add('hidden');
        if (manualDrawUI) manualDrawUI.classList.add('hidden');

        const targetIdx = Math.max(0, savedRoutes.indexOf(newRoute));
        window.openRouteDetail(targetIdx);
    };
}

// ✏️ 手繪模式自由畫線手勢引擎：按住拖曳時停用 map.dragPan 並即時繪製橘色線，放開立刻恢復 dragPan 並直接轉為路線軌跡
(function setupManualDrawFreehandGesture() {
    const canvasContainer = map.getCanvasContainer();
    if (!canvasContainer) return;

    function clientXYToLngLat(clientX, clientY) {
        const rect = canvasContainer.getBoundingClientRect();
        const lngLat = map.unproject([clientX - rect.left, clientY - rect.top]);
        if (!lngLat || isNaN(lngLat.lng) || isNaN(lngLat.lat)) return null;
        return [Number(lngLat.lng.toFixed(6)), Number(lngLat.lat.toFixed(6))];
    }

    function isIgnoredDrawTarget(targetEl) {
        if (!targetEl || !targetEl.closest) return false;
        return Boolean(targetEl.closest('.shared-pin-wrapper, .fleet-truck-marker, .furniture-pin-wrapper, .furniture-popup-wrapper, .alert-popup-wrapper'));
    }

    function beginManualFreehandStroke(rawStartCoord) {
        if (!rawStartCoord) return false;
        isManualFreehandStrokeActive = true;
        manualFreehandSnappedToPrevEnd = false;
        manualFreehandHasBridgePrefix = false;
        manualFreehandPrevTailCoords = [];
        manualFreehandIncomingUnitVec = null;

        // 若已有前一筆未儲存的手繪軌跡點，自動從上一筆終點連向新筆畫起點，形成連續無斷點軌跡
        const prevEnd = getLastManualDrawEndpoint();
        if (prevEnd) {
            manualFreehandSnappedToPrevEnd = true;
            const bridgeMeters = getDistanceKm(prevEnd[0], prevEnd[1], rawStartCoord[0], rawStartCoord[1]) * 1000;
            if (bridgeMeters >= 0.5) {
                manualFreehandHasBridgePrefix = true;
                manualFreehandStrokeCoords = [prevEnd, rawStartCoord];
                updateFreehandTempLayer(manualFreehandStrokeCoords);
            } else {
                manualFreehandStrokeCoords = [prevEnd];
            }
        } else {
            manualFreehandStrokeCoords = [rawStartCoord];
        }
        return true;
    }

    function pushStrokePoint(coord) {
        if (!coord) return;
        const prev = manualFreehandStrokeCoords[manualFreehandStrokeCoords.length - 1];
        // 基礎防抖過濾：移動距離 >= 3.8m（約 3~5 公尺門檻）才記錄手繪座標點
        if (!prev || getDistanceKm(prev[0], prev[1], coord[0], coord[1]) * 1000 >= 3.8) {
            manualFreehandStrokeCoords.push(coord);
            updateFreehandTempLayer(manualFreehandStrokeCoords);
        }
    }

    // 明確四態手勢狀態機：'idle' | 'pendingSingle' | 'drawing' | 'multiTouchGesture'
    let manualFreehandGestureState = 'idle';
    let pendingManualTouch = null;
    let activeManualDrawTouchId = null;

    function clearPendingManualTouch() {
        pendingManualTouch = null;
        activeManualDrawTouchId = null;
    }

    function restoreManualFreehandMapControls() {
        if (isManualDrawingMode && manualDrawToolMode === 'freehand') {
            try { map.dragPan.disable(); } catch (err) {}
            ensureEditorMapZoomEnabled();
        } else {
            restoreDefaultMapGestures();
        }
    }

    function enterManualMultiTouchNav(rawEvent) {
        manualFreehandGestureState = 'multiTouchGesture';
        clearPendingManualTouch();
        // 立即中斷畫線並回溯清除前幾十毫秒內可能誤產生的起手點與暫存橘線
        isManualFreehandStrokeActive = false;
        manualFreehandStrokeCoords = [];
        manualFreehandSnappedToPrevEnd = false;
        manualFreehandHasBridgePrefix = false;
        manualFreehandPrevTailCoords = [];
        manualFreehandIncomingUnitVec = null;
        updateFreehandTempLayer([]);
        // 交還完整控制權給 MapLibre 原生雙指平移 (dragPan/touchPan) 與縮放旋轉 (touchZoomRotate)
        try { map.dragPan.enable(); } catch (err) {}
        ensureEditorMapZoomEnabled();
        // 若由單指移動中途按下第 2 指（touchmove 階段切換），主動補觸發 MapLibre touchstart 初始化以確保 _touchPan 立即啟用雙指平移
        try {
            if (rawEvent && rawEvent.type === 'touchmove' && map.dragPan?._touchPan && !map.dragPan._touchPan.isActive()) {
                map._handlers?.handleEvent?.(rawEvent, 'touchstart');
            }
        } catch (err) {}
    }

    // 觸控（必須使用 capture: true 捕獲階段，確保在 MapLibre 內部冒泡監聽器執行前先一步啟用 map.dragPan）：
    // 僅單指（e.touches.length === 1）確認移動後才進入畫線；
    // 一旦偵測雙指／多指（e.touches.length >= 2），無條件中斷畫線、清除誤觸點位並直接 return 放行給 MapLibre（嚴禁 preventDefault / stopPropagation），
    // 且鎖定至所有手指完全離開螢幕（touches.length === 0）才允許下一次單指起筆！
    canvasContainer.addEventListener('touchstart', (e) => {
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand') return;
        ensureEditorMapZoomEnabled();
        if (!e.touches || e.touches.length === 0) return;

        // 最高優先：多點觸控立即交還 MapLibre 原生雙指縮放與平移，絕不攔截事件
        if (e.touches.length >= 2) {
            enterManualMultiTouchNav(e);
            return;
        }

        // 若剛從雙指抬起一指，嚴格鎖定直到所有手指離開螢幕（touches.length === 0）才允許重新起筆
        if (manualFreehandGestureState === 'multiTouchGesture') return;
        if (isIgnoredDrawTarget(e.target)) return;

        try { map.dragPan.disable(); } catch (err) {}
        const touch = e.touches[0];
        pendingManualTouch = {
            id: touch.identifier,
            x: touch.clientX,
            y: touch.clientY,
            time: Date.now()
        };
        activeManualDrawTouchId = touch.identifier;
        manualFreehandGestureState = 'pendingSingle';
    }, { passive: true, capture: true });

    canvasContainer.addEventListener('touchmove', (e) => {
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand') return;
        if (!e.touches || e.touches.length === 0) return;

        // 最高優先：只要出現第 2 指，立刻回溯清除誤觸點位並直接 return 放行給 MapLibre
        if (e.touches.length >= 2) {
            enterManualMultiTouchNav(e);
            return;
        }

        if (manualFreehandGestureState === 'multiTouchGesture') return;

        const touch = e.touches[0];
        if (activeManualDrawTouchId !== null && touch.identifier !== activeManualDrawTouchId) return;

        // 單指起筆緩衝：確認單指位移 >= 6px 或持續 >= 55ms 才正式起筆，消除雙指落點時間差誤畫雜線
        if (manualFreehandGestureState === 'pendingSingle' && pendingManualTouch) {
            const movedPx = Math.hypot(touch.clientX - pendingManualTouch.x, touch.clientY - pendingManualTouch.y);
            const elapsedMs = Date.now() - pendingManualTouch.time;
            if (movedPx < 6 && elapsedMs < 55) return;

            const startCoord = clientXYToLngLat(pendingManualTouch.x, pendingManualTouch.y);
            pendingManualTouch = null;
            if (!startCoord || !beginManualFreehandStroke(startCoord)) {
                manualFreehandGestureState = 'idle';
                clearPendingManualTouch();
                return;
            }
            manualFreehandGestureState = 'drawing';
        }

        if (manualFreehandGestureState !== 'drawing' || !isManualFreehandStrokeActive) return;

        // 僅在確認單指畫線時停用單指 dragPan 並 preventDefault（嚴禁 stopPropagation，確保 MapLibre 可隨時感知第 2 指介入）
        try { map.dragPan.disable(); } catch (err) {}
        if (e.cancelable) e.preventDefault();

        pushStrokePoint(clientXYToLngLat(touch.clientX, touch.clientY));
    }, { passive: false, capture: true });

    const handleManualTouchRelease = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand') {
            if (remaining === 0) {
                manualFreehandGestureState = 'idle';
                clearPendingManualTouch();
            }
            return;
        }

        if (manualFreehandGestureState === 'multiTouchGesture') {
            clearPendingManualTouch();
            if (remaining === 0) {
                // 必須等所有手指完全離開螢幕才解除多指鎖定
                manualFreehandGestureState = 'idle';
                cancelActiveManualFreehandStroke();
                restoreManualFreehandMapControls();
            }
            return;
        }

        if (remaining === 0) {
                manualFreehandGestureState = 'idle';
            clearPendingManualTouch();
            if (isManualFreehandStrokeActive) {
                commitManualFreehandStroke();
            }
            restoreManualFreehandMapControls();
        }
    };

    canvasContainer.addEventListener('touchend', handleManualTouchRelease, { passive: true });
    window.addEventListener('touchend', (e) => {
        if ((e.touches ? e.touches.length : 0) === 0 && manualFreehandGestureState !== 'idle') {
            handleManualTouchRelease(e);
        }
    }, { passive: true });

    const handleManualTouchCancel = (e) => {
        const remaining = e.touches ? e.touches.length : 0;
        clearPendingManualTouch();
        if (isManualFreehandStrokeActive) {
            cancelActiveManualFreehandStroke();
        }
        if (remaining === 0) {
            manualFreehandGestureState = 'idle';
            restoreManualFreehandMapControls();
        }
    };
    canvasContainer.addEventListener('touchcancel', handleManualTouchCancel, { passive: true });
    window.addEventListener('touchcancel', (e) => {
        if ((e.touches ? e.touches.length : 0) === 0 && manualFreehandGestureState !== 'idle') {
            handleManualTouchCancel(e);
        }
    }, { passive: true });

    // 滑鼠左鍵：僅「✏️ 手繪自由路線」模式按住拖曳自由畫橘色線，放開即轉為軌跡並恢復 dragPan
    canvasContainer.addEventListener('mousedown', (e) => {
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand' || e.button !== 0) return;
        if (isIgnoredDrawTarget(e.target)) return;

        const coord = clientXYToLngLat(e.clientX, e.clientY);
        if (!coord) return;

        if (!beginManualFreehandStroke(coord)) return;
        try { map.dragPan.disable(); } catch (err) {}
        updateFreehandTempLayer(manualFreehandStrokeCoords);
    });

    canvasContainer.addEventListener('mousemove', (e) => {
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand' || !isManualFreehandStrokeActive) return;
        e.preventDefault();
        pushStrokePoint(clientXYToLngLat(e.clientX, e.clientY));
    });

    window.addEventListener('mouseup', () => {
        if (!isManualDrawingMode || manualDrawToolMode !== 'freehand' || !isManualFreehandStrokeActive) return;
        commitManualFreehandStroke();
    });
})();

// 📍 點到點拉線（依序點擊起點與轉彎路口連線，支援「🧲 自動馬路貼齊」開關切換）
async function handleManualPointToPointClick(e) {
    if (!isManualDrawingMode || manualDrawToolMode !== 'point2point' || isManualDrawFetching) return;
    const origTarget = e.originalEvent?.target;
    if (origTarget && origTarget.closest && origTarget.closest('.shared-pin-wrapper, .fleet-truck-marker')) {
        return;
    }

    const lng = Number(e.lngLat.lng.toFixed(6));
    const lat = Number(e.lngLat.lat.toFixed(6));

    // 第 1 個點：設定起點 (S)
    if (manualDrawSteps.length === 0) {
        manualDrawSteps.push({
            clickLngLat: [lng, lat],
            musicActive: manualDrawMusicActive,
            densifiedCoords: [[lng, lat]],
            usedOsrm: false,
            sourceMode: 'point2point'
        });
        vibrate(30);
        if (manualDrawPromptText) {
            manualDrawPromptText.textContent = '📍 已設定起點 S，請點擊下一個轉彎路口';
        }
        renderManualDrawPreview();
        return;
    }

    const prevStep = manualDrawSteps[manualDrawSteps.length - 1];
    const prevCoords = prevStep.densifiedCoords || [prevStep.clickLngLat];
    const [lng1, lat1] = prevCoords[prevCoords.length - 1];
    const segMusic = manualDrawMusicActive;

    if (manualDrawSteps.length === 1 && prevCoords.length === 1) {
        manualDrawSteps[0].musicActive = segMusic;
    }

    if (!manualP2pAutoSnapRoad) {
        // 直線連接模式
        const densified = densifyRoadCoordinates([[lng1, lat1], [lng, lat]], 6);
        manualDrawSteps.push({
            clickLngLat: [lng, lat],
            musicActive: segMusic,
            densifiedCoords: densified.length >= 2 ? densified : [[lng1, lat1], [lng, lat]],
            usedOsrm: false,
            sourceMode: 'point2point'
        });
        vibrate(30);
        if (manualDrawPromptText) {
            manualDrawPromptText.textContent = '📍 已直線連接，請繼續點擊下一個轉彎路口';
        }
        renderManualDrawPreview();
        return;
    }

    // 自動馬路貼齊模式（獨立呼叫 OSRM foot 小巷路網模式，超時或繞路 > 2.2 倍直線距離自動改用兩點直線連接）
    isManualDrawFetching = true;
    const currentSeq = ++manualDrawActionSeq;
    if (btnManualUndo) btnManualUndo.disabled = false;
    if (manualDrawPromptText) {
        manualDrawPromptText.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> 正在沿小巷路網自動貼齊路徑...';
    }

    const { coords: rawRoadCoords, usedOsrm, detourFallback } = await fetchPointToPointFootRoadGeometry(lng1, lat1, lng, lat);
    if (!isManualDrawingMode || manualDrawToolMode !== 'point2point' || currentSeq !== manualDrawActionSeq) return;

    const densified = densifyRoadCoordinates(rawRoadCoords, 6);
    isManualDrawFetching = false;

    manualDrawSteps.push({
        clickLngLat: [lng, lat],
        musicActive: segMusic,
        densifiedCoords: densified.length >= 2 ? densified : [[lng1, lat1], [lng, lat]],
        usedOsrm,
        sourceMode: 'point2point'
    });

    vibrate(30);
    if (manualDrawPromptText) {
        if (usedOsrm) {
            manualDrawPromptText.textContent = '📍 已自動沿馬路貼齊（小巷模式），請繼續點擊下一個轉彎路口';
        } else if (detourFallback) {
            manualDrawPromptText.textContent = '📍 偵測到路網繞路超過 2.2 倍，已自動改用直線連接，請繼續點擊下一個路口';
        } else {
            manualDrawPromptText.textContent = '📍 已使用直線連接，請繼續點擊下一個轉彎路口';
        }
    }
    renderManualDrawPreview();
}

map.on('click', (e) => {
    const origTarget = e.originalEvent?.target;
    if (origTarget && origTarget.closest && origTarget.closest('.alert-compact-pin, .alert-popup-wrapper, .callout-box-marker, .callout-anchor-marker, .furniture-pin-wrapper, .furniture-popup-wrapper, .custom-route-pin-wrapper, .route-text-label-wrapper')) {
        return;
    }
    // 點擊地圖空白處自動收合已展開的警示氣泡卡片、自訂插釘卡片與家具點位卡片
    if (activeAlertPopupMarker) {
        closeActiveAlertPopup();
    }
    if (activeCustomRoutePinPopupMarker) {
        closeActiveCustomRoutePinPopup();
    }
    if (typeof closeFurniturePinPopup === 'function') {
        closeFurniturePinPopup();
    }

    if (typeof isFurnitureModeActive !== 'undefined' && isFurnitureModeActive) {
        if (typeof handleFurnitureMapClick === 'function') {
            handleFurnitureMapClick(e);
        }
        return;
    }

    if (isManualDrawingMode) {
        if (manualDrawToolMode === 'point2point') {
            handleManualPointToPointClick(e);
        }
        return;
    }
    if (!isEditingMode) return;
    const route = getActiveWorkingRoute();
    if (!route || !Array.isArray(route.points) || route.points.length === 0) return;

    if (origTarget && origTarget.closest && origTarget.closest('.music-marker, .shared-pin-wrapper, .fleet-truck-marker, .alert-compact-pin, .alert-popup-wrapper, .callout-box-marker, .callout-anchor-marker, .brush-stroke-delete-marker, .custom-route-pin-wrapper, .route-text-label-wrapper')) {
        return;
    }

    if (editSubMode === 'sticker') {
        const clickLng = Number(e.lngLat.lng.toFixed(6));
        const clickLat = Number(e.lngLat.lat.toFixed(6));
        if (!Array.isArray(route.stickers)) route.stickers = [];
        pushEditUndoSnapshot(route);
        route.stickers.push({ id: 'stk_' + Date.now(), type: selectedStickerType, lng: clickLng, lat: clickLat, sizeM: 24 });
        vibrate(25);
        renderEditableRouteMarkers(route);
        selectRouteSticker(route, route.stickers.length - 1);
        return;
    } else if (editSubMode === 'customPin') {
        const clickLng = Number(e.lngLat.lng.toFixed(6));
        const clickLat = Number(e.lngLat.lat.toFixed(6));
        vibrate(25);
        openCustomRoutePinModal(route, null, [clickLng, clickLat]);
        return;
    } else if (editSubMode === 'textLabel') {
        const clickLng = Number(e.lngLat.lng.toFixed(6));
        const clickLat = Number(e.lngLat.lat.toFixed(6));
        vibrate(25);
        openRouteTextLabelModal(route, null, [clickLng, clickLat]);
        return;
    } else if (editSubMode === 'brush') {
        // 在「✏️ 畫筆」模式下若單點命中某筆畫筆記號（距離 < 12 公尺），直接刪除該筆線條
        if (Array.isArray(route.brushStrokes) && route.brushStrokes.length > 0) {
            const clickLng = e.lngLat.lng;
            const clickLat = e.lngLat.lat;
            let hitStrokeIdx = -1;
            let minStrokeDistM = Infinity;
            route.brushStrokes.forEach((st, sIdx) => {
                if (!st || !Array.isArray(st.coords)) return;
                st.coords.forEach(pt => {
                    if (!Array.isArray(pt) || pt.length < 2) return;
                    const dM = getDistanceKm(clickLng, clickLat, pt[0], pt[1]) * 1000;
                    if (dM < minStrokeDistM) {
                        minStrokeDistM = dM;
                        hitStrokeIdx = sIdx;
                    }
                });
            });
            if (hitStrokeIdx !== -1 && minStrokeDistM <= 12) {
                pushEditUndoSnapshot(route);
                route.brushStrokes.splice(hitStrokeIdx, 1);
                vibrate(25);
                renderEditableRouteMarkers(route);
                const promptEl = document.getElementById('editPromptText');
                if (promptEl) {
                    promptEl.innerText = `🗑️ 已點擊刪除單筆畫筆記號！（剩餘 ${route.brushStrokes.length} 筆，可按「↩️ 上一步」復原）`;
                }
            }
        }
        return;
    } else if (editSubMode === 'callout') {
        const clickLng = Number(e.lngLat.lng.toFixed(6));
        const clickLat = Number(e.lngLat.lat.toFixed(6));
        const promptEl = document.getElementById('editPromptText');

        // 第一步（錨點）：點擊路線或路口設定 anchorLngLat（若點擊處距離路線節點 < 18m 則自動貼齊路線節點）
        if (!pendingCalloutAnchorLngLat) {
            let anchorLng = clickLng;
            let anchorLat = clickLat;
            let minSnapM = Infinity;
            let bestPt = null;
            for (let i = 0; i < route.points.length; i++) {
                const dM = getDistanceKm(clickLng, clickLat, route.points[i].lng, route.points[i].lat) * 1000;
                if (dM < minSnapM) {
                    minSnapM = dM;
                    bestPt = route.points[i];
                }
            }
            if (bestPt && minSnapM <= 18) {
                anchorLng = Number(bestPt.lng.toFixed(6));
                anchorLat = Number(bestPt.lat.toFixed(6));
            }

            clearPendingCalloutAnchor();
            pendingCalloutAnchorLngLat = [anchorLng, anchorLat];

            const wrapEl = document.createElement('div');
            wrapEl.className = 'callout-anchor-marker';
            const dotEl = document.createElement('div');
            dotEl.className = 'callout-anchor-dot is-pending';
            wrapEl.appendChild(dotEl);

            pendingCalloutAnchorMarker = new maplibregl.Marker({
                element: wrapEl,
                anchor: 'center',
                rotationAlignment: 'viewport',
                pitchAlignment: 'viewport'
            })
                .setLngLat(pendingCalloutAnchorLngLat)
                .addTo(map);

            vibrate(25);
            if (promptEl) {
                promptEl.innerText = "📌 已設定錨點！現在請點擊旁邊空曠處放置備忘文字框";
            }
            return;
        }

        // 第二步（拉線與文字框）：點擊旁邊空曠處設定 boxLngLat，自動繪製高對比引線並建立可編輯文字框
        const anchorCoords = [...pendingCalloutAnchorLngLat];
        clearPendingCalloutAnchor();

        pushEditUndoSnapshot(route);
        if (!Array.isArray(route.callouts)) {
            route.callouts = [];
        }
        const newCalloutId = 'callout_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        route.callouts.push({
            id: newCalloutId,
            anchorLngLat: anchorCoords,
            boxLngLat: [clickLng, clickLat],
            text: '',
            width: 162,
            height: 88,
            style: 'yellow-black'
        });

        vibrate([30, 20, 30]);
        renderEditableRouteMarkers(route, newCalloutId);
        if (promptEl) {
            promptEl.innerText = "✅ 已放置引線備忘框！可直接輸入多行文字、按住標題列拖移或拉右下角調整大小（點地圖可新增下一個）";
        }
        return;
    } else if (editSubMode === 'marker') {
        const visualPts = computeVisualRightOffsetCoords(route.points);
        let minDist = Infinity, closestIdx = -1;
        route.points.forEach((p, idx) => {
            const vPt = visualPts[idx] || p;
            // 優先比對畫面上實際平行偏移顯示的視覺座標，避免誤點到隔壁平行線的原始中心線
            const dVis = getDistanceKm(e.lngLat.lng, e.lngLat.lat, vPt.lng, vPt.lat);
            if (dVis < minDist) { minDist = dVis; closestIdx = idx; }
        });

        if (minDist * 1000 > 50 || closestIdx === -1) { alert("請點擊在路線軌跡附近！"); return; }
        handleMarkerModeSelectNode(route, closestIdx, visualPts);
    } else if (editSubMode === 'path') {
        if (activeDraggingEditNodeIdx !== -1 || (Date.now() - lastEditNodeDragEndTime < 220)) return;
        // 點擊軌跡線條時：自動選取最近的節點（同時比對真實座標與右側平行偏移後的視覺座標）並顯示預設收合的迷你小膠囊抽屜鈕
        const visualPts = computeVisualRightOffsetCoords(route.points);
        let minDistToNode = Infinity;
        let closestNodeIdx = -1;
        for (let i = 0; i < route.points.length; i++) {
            const dRaw = getDistanceKm(e.lngLat.lng, e.lngLat.lat, route.points[i].lng, route.points[i].lat) * 1000;
            const vPt = visualPts[i] || route.points[i];
            const dVis = getDistanceKm(e.lngLat.lng, e.lngLat.lat, vPt.lng, vPt.lat) * 1000;
            const d = Math.min(dRaw, dVis);
            if (d < minDistToNode) {
                minDistToNode = d;
                closestNodeIdx = i;
            }
        }

        if (minDistToNode > 38 || closestNodeIdx === -1) {
            if (selectedEditNodeIdx !== -1) {
                selectedEditNodeIdx = -1;
                isNodeTrimDrawerExpanded = false;
                renderPathEditNodes(route);
                updateNodeTrimPanelUI(route);
                const promptEl = document.getElementById('editPromptText');
                if (promptEl) {
                    promptEl.innerText = "🖐️ 按住節點可拖曳微調，點擊「+」插入轉折點，點擊節點可刪除或修剪頭尾";
                }
            }
            return;
        }

        route.points[closestNodeIdx].isKeyNode = true;
        selectedEditNodeIdx = closestNodeIdx;
        isNodeTrimDrawerExpanded = false;
        vibrate(20);
        renderPathEditNodes(route);
        updateNodeTrimPanelUI(route);
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) {
            promptEl.innerText = `🎯 已選取節點 #${closestNodeIdx + 1}：點擊上方「✂️ #${closestNodeIdx + 1} ▸」可展開修剪抽屜`;
        }
    } else if (editSubMode === 'freehand') {
        // 「手繪」模式僅由手指或滑鼠按住拖曳產生獨立手繪線段，單點不自動與既有節點連線，避免產生跨區斜線或 V 字打結
        return;
    }
});

// 🎯 取得節點在畫面上套用平行偏移後的精準視覺座標，以及去程／回程＋線色中文標示
function getVisualLngLatForRoutePoint(route, ptIdx, precomputedVisualPts = null) {
    const pts = route?.points;
    if (!Array.isArray(pts) || ptIdx < 0 || ptIdx >= pts.length) return null;
    const rawPt = pts[ptIdx];
    if (!rawPt || !Number.isFinite(Number(rawPt.lng)) || !Number.isFinite(Number(rawPt.lat))) return null;
    const visualPts = (Array.isArray(precomputedVisualPts) && precomputedVisualPts.length === pts.length)
        ? precomputedVisualPts
        : (typeof computeVisualRightOffsetCoords === 'function' ? computeVisualRightOffsetCoords(pts) : null);
    const vPt = visualPts && visualPts[ptIdx] ? visualPts[ptIdx] : rawPt;
    return [Number(vPt.lng), Number(vPt.lat)];
}

function describeMarkerNodeSegmentLabel(route, ptIdx, precomputedVisualPts = null) {
    const pts = route?.points;
    if (!Array.isArray(pts) || ptIdx < 0 || ptIdx >= pts.length) return '軌跡線';
    const pt = pts[ptIdx];
    const isMusicOn = Boolean(pt && (pt.musicActive !== undefined ? pt.musicActive : pt.music));
    const colorLabel = isMusicOn ? '綠線' : '藍線';
    const visualPts = (Array.isArray(precomputedVisualPts) && precomputedVisualPts.length === pts.length)
        ? precomputedVisualPts
        : (typeof computeVisualRightOffsetCoords === 'function' ? computeVisualRightOffsetCoords(pts) : null);

    if (!Array.isArray(visualPts) || visualPts.length !== pts.length) {
        return `${isMusicOn ? '音樂開' : '音樂關'}・${colorLabel}`;
    }

    let firstOffsetIdx = -1;
    for (let i = 0; i < visualPts.length; i++) {
        if (visualPts[i]?.isOffset) {
            firstOffsetIdx = i;
            break;
        }
    }
    if (firstOffsetIdx === -1) {
        // 該路線無去回程平行重疊，安全降級顯示音樂狀態與線色（絕不出現 undefined）
        return `${isMusicOn ? '音樂開' : '音樂關'}・${colorLabel}`;
    }

    if (visualPts[ptIdx]?.isOffset) {
        return `回程・${colorLabel}`;
    }

    // 確認該未偏移點後方是否存在近距離（< 22m）之回程重疊段，或位於首次折返之前
    let hasLaterParallelPass = false;
    for (let j = Math.max(ptIdx + 3, firstOffsetIdx); j < pts.length; j++) {
        if (!visualPts[j]?.isOffset) continue;
        if (Math.abs(pts[j].lat - pt.lat) > 0.00025 || Math.abs(pts[j].lng - pt.lng) > 0.00028) continue;
        const dM = getDistanceKm(pt.lng, pt.lat, pts[j].lng, pts[j].lat) * 1000;
        if (dM < 22) {
            hasLaterParallelPass = true;
            break;
        }
    }
    if (hasLaterParallelPass || ptIdx < firstOffsetIdx) {
        return `去程・${colorLabel}`;
    }
    return `回程・${colorLabel}`;
}

function handleMarkerModeSelectNode(route, closestIdx, precomputedVisualPts = null) {
    if (!route || !Array.isArray(route.points) || closestIdx < 0 || closestIdx >= route.points.length) return;
    const visualPts = (Array.isArray(precomputedVisualPts) && precomputedVisualPts.length === route.points.length)
        ? precomputedVisualPts
        : computeVisualRightOffsetCoords(route.points);

    if (editStep === 0) {
        editStartIndex = closestIdx;
        const visLngLat = getVisualLngLatForRoutePoint(route, closestIdx, visualPts) || [route.points[closestIdx].lng, route.points[closestIdx].lat];
        const segDesc = describeMarkerNodeSegmentLabel(route, closestIdx, visualPts);
        if (typeof highlightEditorMarkerSegment === 'function') {
            highlightEditorMarkerSegment(route.points, closestIdx, visualPts);
        }
        showLockedRoutePointPreviewMarker(
            visLngLat,
            'select',
            `🎯 已鎖定位置 · 節點 #${closestIdx + 1}（${segDesc}）`
        );
        focusMapAboveBottomModal(visLngLat);
        if (editSubMode === 'marker') {
            renderPathEditNodes(route);
        }

        window.currentEditData = { route, editStartIndex };
        document.getElementById('customActionModal')?.classList.remove('hidden');
    } else if (editStep === 1) {
        pushEditUndoSnapshot(route);
        const editEndIndex = closestIdx;
        const start = Math.min(editStartIndex, editEndIndex);
        const end = Math.max(editStartIndex, editEndIndex);

        const action = window.currentEditData?.action;
        const turnOn = (action === '1');
        for (let i = start; i <= end; i++) {
            route.points[i].musicActive = turnOn;
            route.points[i].music = turnOn;
        }

        syncRouteMarkersAndIndicesAfterSpline(route);

        if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
        if (typeof clearEditorMarkerSegmentHighlight === 'function') {
            clearEditorMarkerSegmentHighlight();
        }
        editStep = 0;
        editStartIndex = -1;
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) promptEl.innerText = "🛠️ 區段設定完成！請點擊線上白色節點或軌跡選擇下一個『目標點』";
        updateRouteLayers(route.points);
        renderEditableRouteMarkers(route);
        if (editSubMode === 'marker') {
            renderPathEditNodes(route);
        }
    }
}

window.handleRouteAction = function(action) {
    document.getElementById('customActionModal').classList.add('hidden');
    if (!window.currentEditData) return;

    const { route, editStartIndex: lockedIdx } = window.currentEditData;
    const targetPt = route?.points?.[lockedIdx];

    if (action === '1' || action === '2') {
        window.currentEditData.action = action;
        editStep = 1;
        if (targetPt) {
            const visualPts = computeVisualRightOffsetCoords(route.points);
            const visLngLat = getVisualLngLatForRoutePoint(route, lockedIdx, visualPts) || [targetPt.lng, targetPt.lat];
            const segDesc = describeMarkerNodeSegmentLabel(route, lockedIdx, visualPts);
            const actLabel = action === '1' ? '開啟音樂起點 A' : '關閉音樂起點 A';
            showLockedRoutePointPreviewMarker(
                visLngLat,
                'music',
                `🎵 ${actLabel} (#${lockedIdx + 1}・${segDesc})`
            );
        }
        document.getElementById('editPromptText').innerText = "🎵 已鎖定音樂區段起點 A！請點選軌跡另一處作為『區段終點 (B點)』";
        return;
    } 
    else if (action === '3') {
        openAlertModalForCreate(route, lockedIdx);
        return;
    } 
    else if (action === '5') {
        openStopModalForCreate(route, lockedIdx);
        return;
    }
    
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    editStep = 0;
    editStartIndex = -1;
    document.getElementById('editPromptText').innerText = "🛠️ 已取消選點！請點擊線上白色節點或軌跡選擇下一個『目標點』";
    updateRouteLayers(route.points); renderEditableRouteMarkers(route);
    if (editSubMode === 'marker') renderPathEditNodes(route);
};

function executeSaveUpgradeEditRoute() {
    document.getElementById('saveEditChoiceModal')?.classList.add('hidden');
    isEditingMode = false;
    originalRouteSnapshot = null;
    selectedEditNodeIdx = -1;
    activeDraggingEditNodeIdx = -1;
    clearPathEditMarkers();
    clearPendingCalloutAnchor();
    cancelActiveFreehandStroke(true);
    freehandUndoStack = [];
    updateUndoFreehandBtnUI();
    updateNodeTrimPanelUI(null);
    try { map.dragPan.enable(); } catch (e) {}
    ensureEditorMapZoomEnabled();
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    closeCustomRoutePinModal();
    closeRouteTextLabelModal();
    closeActiveCustomRoutePinPopup();
    cancelActiveBrushAnnotationStroke();
    document.getElementById('exitEditConfirmModal')?.classList.add('hidden');
    document.getElementById('editRouteBar').classList.add('hidden');

    const editedRoute = savedRoutes[selectedRouteIdx];
    if (editedRoute && Array.isArray(editedRoute.points) && editedRoute.points.length >= 2) {
        if (!Array.isArray(editedRoute.callouts)) {
            editedRoute.callouts = [];
        }
        if (!Array.isArray(editedRoute.brushStrokes)) {
            editedRoute.brushStrokes = [];
        }
        if (!Array.isArray(editedRoute.customPins)) {
            editedRoute.customPins = [];
        }
        if (!Array.isArray(editedRoute.textLabels)) {
            editedRoute.textLabels = [];
        }
        // 自動重新計算總距離 (km) 與各語音標記點的對應路徑索引，並清除編輯暫存欄位
        syncRouteMarkersAndIndicesAfterSpline(editedRoute, null, true);
        cleanupRouteMarkersTempEditorMeta(editedRoute);

        // 本機儲存版本控制：在同一次編輯基準（baseVersion，尚未成功同步寫入雲端成為新版本前），
        // 就算使用者在本機重複按多次儲存，也不可把版本號無限制累加（固定為 baseVersion + 1），防止連按 5 次變成 v6
        const nowTs = Date.now();
        const baseVer = getRouteBaseVersion(editedRoute);
        editedRoute.baseVersion = baseVer;
        editedRoute.routeVersion = baseVer + 1;
        editedRoute.hasLocalEdit = true;
        editedRoute.updatedAt = nowTs;
        editedRoute.date = new Date(nowTs).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        savedRoutes[selectedRouteIdx] = editedRoute;
    }

    deduplicateSavedRoutes(false);
    if (editedRoute) {
        const syncedIdx = savedRoutes.indexOf(editedRoute);
        if (syncedIdx !== -1) selectedRouteIdx = syncedIdx;
    }
    persistSavedRoutesToStorage().then(() => {
        renderHistoryList();
        document.getElementById('topBackBtn').classList.remove('hidden');
        window.openRouteDetail(selectedRouteIdx);
        if (editedRoute) {
            showNavAlert('✅', `已儲存「${editedRoute.name}」（基於 v${editedRoute.baseVersion} 編輯，待同步版本 v${editedRoute.routeVersion}）！`, 'bg-emerald-600');
        }
    }).catch((err) => {
        alert("儲存失敗！可能是手機儲存空間不足，請清理後再試。");
        console.error(err);
    });
}

// 📄 另存新檔：保留原路線不覆蓋，允許修改路線名稱與編輯人（創作者）名稱，自動配發全新唯一序號／路線 ID 寫入本機路線庫
function executeSaveAsNewEditRoute() {
    document.getElementById('saveEditChoiceModal')?.classList.add('hidden');
    const workingRoute = savedRoutes[selectedRouteIdx];
    if (!workingRoute || !Array.isArray(workingRoute.points) || workingRoute.points.length < 2) {
        alert('⚠️ 路線軌跡點不足 2 點，無法另存新檔！');
        return;
    }

    const defaultNewName = workingRoute.name || '未命名路線';
    const nameInput = prompt('【另存新檔】請確認或修改新路線名稱（將保留原路線不覆蓋）：', defaultNewName);
    if (nameInput === null) return;
    const requestedName = nameInput.trim() || defaultNewName;

    const defaultAuthor = localStorage.getItem('fleet_user_name')
        || localStorage.getItem('yinggeRouteLastAuthor')
        || workingRoute.author
        || '熱心隊員';
    const authorInput = prompt('請輸入／修改這條新路線的編輯人（創作者）名稱：', defaultAuthor);
    if (authorInput === null) return;
    const finalAuthor = authorInput.trim() || defaultAuthor;
    try { localStorage.setItem('yinggeRouteLastAuthor', finalAuthor); } catch (e) {}

    // 深拷貝目前編輯中的成果，並將原路線還原回編輯前快照，確保原路線完全不受影響
    const newRouteCopy = JSON.parse(JSON.stringify(workingRoute));
    if (originalRouteSnapshot && selectedRouteIdx >= 0 && selectedRouteIdx < savedRoutes.length) {
        savedRoutes[selectedRouteIdx] = JSON.parse(JSON.stringify(originalRouteSnapshot));
    }

    if (!Array.isArray(newRouteCopy.callouts)) newRouteCopy.callouts = [];
    if (!Array.isArray(newRouteCopy.brushStrokes)) newRouteCopy.brushStrokes = [];
    if (!Array.isArray(newRouteCopy.customPins)) newRouteCopy.customPins = [];
    if (!Array.isArray(newRouteCopy.textLabels)) newRouteCopy.textLabels = [];

    syncRouteMarkersAndIndicesAfterSpline(newRouteCopy, null, true);
    cleanupRouteMarkersTempEditorMeta(newRouteCopy);

    const freshIdentity = generateUniqueRouteIdentity(savedRoutes);
    const uniqueName = resolveUniqueNewRouteName(requestedName, savedRoutes, '新檔');
    const nowTs = Date.now();
    newRouteCopy.id = freshIdentity.id;
    newRouteCopy.originId = freshIdentity.originId;
    newRouteCopy.routeId = freshIdentity.routeId;
    newRouteCopy.name = uniqueName;
    newRouteCopy.author = finalAuthor;
    newRouteCopy.routeVersion = 1;
    newRouteCopy.baseVersion = 1;
    newRouteCopy.hasLocalEdit = false;
    newRouteCopy.updatedAt = nowTs;
    newRouteCopy.createdAt = new Date(nowTs).toISOString();
    newRouteCopy.date = new Date(nowTs).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    delete newRouteCopy.firebaseKey;
    delete newRouteCopy.isPendingPreview;

    // 結束編輯模式並清理暫存狀態
    isEditingMode = false;
    originalRouteSnapshot = null;
    selectedEditNodeIdx = -1;
    activeDraggingEditNodeIdx = -1;
    clearPathEditMarkers();
    clearPendingCalloutAnchor();
    cancelActiveFreehandStroke(true);
    freehandUndoStack = [];
    updateUndoFreehandBtnUI();
    updateNodeTrimPanelUI(null);
    try { map.dragPan.enable(); } catch (e) {}
    ensureEditorMapZoomEnabled();
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    closeCustomRoutePinModal();
    closeRouteTextLabelModal();
    closeActiveCustomRoutePinPopup();
    cancelActiveBrushAnnotationStroke();
    document.getElementById('exitEditConfirmModal')?.classList.add('hidden');
    document.getElementById('editRouteBar').classList.add('hidden');

    savedRoutes.unshift(newRouteCopy);
    selectedRouteIdx = 0;

    persistSavedRoutesToStorage().then(() => {
        renderHistoryList();
        document.getElementById('topBackBtn').classList.remove('hidden');
        window.openRouteDetail(0);
        showNavAlert('📄', `已另存新路線「${newRouteCopy.name}」（編輯人：${newRouteCopy.author}）！`, 'bg-sky-600');
    }).catch((err) => {
        alert("另存新檔失敗！可能是手機儲存空間不足，請清理後再試。");
        console.error(err);
    });
}

// 點擊底排單一「💾 儲存」按鈕：開啟「儲存並升版／另存新檔」選擇彈窗
const saveEditChoiceModalEl = document.getElementById('saveEditChoiceModal');
document.getElementById('saveEditBtn').onclick = () => {
    if (saveEditChoiceModalEl) {
        saveEditChoiceModalEl.classList.remove('hidden');
    } else {
        executeSaveUpgradeEditRoute();
    }
};
const btnChoiceSaveUpgradeEl = document.getElementById('btnChoiceSaveUpgrade');
if (btnChoiceSaveUpgradeEl) btnChoiceSaveUpgradeEl.onclick = executeSaveUpgradeEditRoute;
const btnChoiceSaveAsNewEl = document.getElementById('btnChoiceSaveAsNew');
if (btnChoiceSaveAsNewEl) btnChoiceSaveAsNewEl.onclick = executeSaveAsNewEditRoute;
const btnCancelSaveChoiceEl = document.getElementById('btnCancelSaveChoice');
if (btnCancelSaveChoiceEl) {
    btnCancelSaveChoiceEl.onclick = () => saveEditChoiceModalEl?.classList.add('hidden');
}
if (saveEditChoiceModalEl) {
    saveEditChoiceModalEl.addEventListener('click', (e) => {
        if (e.target === saveEditChoiceModalEl) saveEditChoiceModalEl.classList.add('hidden');
    });
}

function executeDiscardAndExitEditMode() {
    document.getElementById('saveEditChoiceModal')?.classList.add('hidden');
    document.getElementById('exitEditConfirmModal')?.classList.add('hidden');
    isEditingMode = false;
    selectedEditNodeIdx = -1;
    activeDraggingEditNodeIdx = -1;
    clearPathEditMarkers();
    clearPendingCalloutAnchor();
    cancelActiveFreehandStroke(true);
    freehandUndoStack = [];
    updateUndoFreehandBtnUI();
    updateNodeTrimPanelUI(null);
    try { map.dragPan.enable(); } catch (e) {}
    ensureEditorMapZoomEnabled();
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    closeCustomRoutePinModal();
    closeRouteTextLabelModal();
    closeActiveCustomRoutePinPopup();
    cancelActiveBrushAnnotationStroke();
    document.getElementById('editRouteBar').classList.add('hidden');

    // 徹底放棄本次編輯期間的所有修改，將記憶體與本機儲存完整還原回進入編輯前的原始深拷貝快照（嚴禁呼叫 syncRouteMarkersAndIndicesAfterSpline 重算或覆寫）
    restoreOriginalRouteFromEditSnapshot();
    persistSavedRoutesToStorage();

    document.getElementById('topBackBtn').classList.remove('hidden');
    window.openRouteDetail(selectedRouteIdx);
}

document.getElementById('cancelEditBtn').onclick = () => {
    const exitConfirmModal = document.getElementById('exitEditConfirmModal');
    if (exitConfirmModal) {
        exitConfirmModal.classList.remove('hidden');
        return;
    }
    if (confirm('確定要退出編輯嗎？所有未儲存的修改將會放棄並還原為原始路線。')) {
        executeDiscardAndExitEditMode();
    }
};

document.getElementById('btnContinueEditConfirm')?.addEventListener('click', () => {
    document.getElementById('exitEditConfirmModal')?.classList.add('hidden');
});

document.getElementById('btnConfirmExitEdit')?.addEventListener('click', () => {
    executeDiscardAndExitEditMode();
});

// 結束重播後自動歸位：將 isReplaying 設回 false，並立即將黃色垃圾車 Marker 與地圖鏡頭恢復對齊至使用者的最新真實 GPS 位置
function restoreRealGpsAfterReplay(alignCamera = true) {
    isReplaying = false;
    window.isReplaying = false;
    if (vehicleAnimFrameId !== null) {
        cancelAnimationFrame(vehicleAnimFrameId);
        vehicleAnimFrameId = null;
    }

    const applyRealGpsToMarkerAndCamera = (lng, lat, heading) => {
        lastKnownLngLat = [lng, lat];
        currentHeading = typeof heading === 'number' && !isNaN(heading) ? heading : 0;
        vehicleVisualLngLat = [lng, lat];
        vehicleVisualHeading = currentHeading;
        if (vehicleMarker) {
            vehicleMarker.setLngLat(lastKnownLngLat).setRotation(currentHeading);
        }
        if (alignCamera && map) {
            setCameraFollow(true);
            map.easeTo({
                center: lastKnownLngLat,
                zoom: Math.max(map.getZoom(), 17),
                bearing: isHeadingUpMode ? currentHeading : 0,
                offset: [0, 100],
                duration: 450
            });
        }
    };

    if (lastValidGpsLng !== null && lastValidGpsLat !== null) {
        applyRealGpsToMarkerAndCamera(lastValidGpsLng, lastValidGpsLat, lastRealGpsHeading);
    } else if ('geolocation' in navigator) {
        // 若尚未有歷史真實定位快取，立即主動請求一次最新 GPS 並同步歸位
        if (vehicleMarker && Array.isArray(lastKnownLngLat)) {
            vehicleMarker.setLngLat(lastKnownLngLat).setRotation(currentHeading);
        }
        navigator.geolocation.getCurrentPosition(pos => {
            const filtered = processFilteredGpsPosition(pos);
            const lng = filtered ? filtered.lng : pos.coords.longitude;
            const lat = filtered ? filtered.lat : pos.coords.latitude;
            const head = filtered ? filtered.heading : lastRealGpsHeading;
            if (!isReplaying && typeof lng === 'number' && typeof lat === 'number') {
                applyRealGpsToMarkerAndCamera(lng, lat, head);
            }
        }, () => {}, { enableHighAccuracy: true, timeout: 6000 });
    }
}

function backToMain() {
    const wasReplaying = isReplaying;
    stopSmoothPlayback();
    window.ApproachNav?.stop(true);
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
    if (isEditingMode && !isReviewingPendingMode) {
        restoreOriginalRouteFromEditSnapshot();
    }
    isEditingMode = false;
    originalRouteSnapshot = null;
    isReviewingPendingMode = false;
    reviewingPendingId = null;
    targetRouteId = null;
    reviewingPendingRoute = null;
    if (pendingReviewBanner) pendingReviewBanner.classList.add('hidden');
    if (pendingReviewActionRow) pendingReviewActionRow.classList.add('hidden');
    if (normalEditActionRow) normalEditActionRow.classList.remove('hidden');
    document.getElementById('exitEditConfirmModal')?.classList.add('hidden');
    document.getElementById('editRouteBar')?.classList.add('hidden');
    selectedEditNodeIdx = -1;
    activeDraggingEditNodeIdx = -1;
    clearPathEditMarkers();
    clearPendingCalloutAnchor();
    cancelActiveFreehandStroke(true);
    freehandUndoStack = [];
    updateUndoFreehandBtnUI();
    updateNodeTrimPanelUI(null);
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    try { map.dragPan.enable(); } catch (e) {}
    ensureEditorMapZoomEnabled();
    isManualDrawingMode = false;
    manualDrawSteps = [];
    isManualDrawFetching = false;
    manualDrawActionSeq++;
    if (manualDrawTopBanner) manualDrawTopBanner.classList.add('hidden');
    if (manualDrawUI) manualDrawUI.classList.add('hidden');
    document.getElementById('startManualDrawBtn')?.classList.remove('hidden');
    document.getElementById('followStopBtn').classList.add('hidden');
    document.getElementById('tacticalStopBtn').classList.add('hidden');
    document.getElementById('tacticalQuickAlertBtn')?.classList.add('hidden');
    if (typeof closeQuickNavAlertModal === 'function') closeQuickNavAlertModal();
    document.getElementById('tacticalTimePanel').classList.add('hidden');
    document.getElementById('musicAlertBanner').classList.add('hidden');
    document.getElementById('routeDetailUI').classList.add('hidden');
    document.getElementById('playbackUI').classList.add('hidden');
    document.getElementById('topBackBtn').classList.add('hidden');
    document.getElementById('offRouteWarning').classList.add('hidden');
    if (typeof exitBlackPowerSaveMode === 'function') exitBlackPowerSaveMode(false);
    else document.getElementById('blackOverlay').classList.add('hidden');
    document.getElementById('mainUI').classList.remove('hidden');
    document.getElementById('appStatusTitle').innerText = '鶯歌清運路線助手';
    clearDomMarkers(); updateRouteLayers([]);
    map.getSource('bg-route')?.setData(emptyGeoJSON());
    
    // 🚀 回到主畫面或離開重播時，將 isReplaying 設回 false，並將黃色垃圾車 Marker 與地圖鏡頭恢復對齊至最新真實 GPS 位置
    restoreRealGpsAfterReplay(wasReplaying || isFollowingCamera);
    
    releaseScreenWakeLockIfIdle();
    startIdleGPS();
}

document.getElementById('topBackBtn').onclick = (e) => {
    if (isReviewingPendingMode) {
        exitPendingReviewMode(true);
        return;
    }
    if (isEditingMode) {
        document.getElementById('cancelEditBtn')?.click();
        return;
    }
    if (!document.getElementById('playbackUI').classList.contains('hidden')) {
        stopSmoothPlayback(); 
        VoiceQueue.clear(); 
        
        // 🚀 離開重播模式時，將 isReplaying 設回 false，先開啟路線預覽面板（不覆蓋鏡頭），再立即將黃色垃圾車與地圖鏡頭對齊真實 GPS 位置
        window.openRouteDetail(selectedRouteIdx, true);
        restoreRealGpsAfterReplay(true);
    } else if (!document.getElementById('followStopBtn').classList.contains('hidden') || !document.getElementById('tacticalStopBtn').classList.contains('hidden')) {
        document.getElementById('followStopBtn').click();
    } else if (!document.getElementById('routeDetailUI').classList.contains('hidden')) {
        document.getElementById('routeDetailUI').classList.add('hidden');
        document.getElementById('topBackBtn').classList.add('hidden');
        renderHistoryList(); document.getElementById('historyModal').classList.remove('hidden');
    } else {
        backToMain(); renderHistoryList(); document.getElementById('historyModal').classList.remove('hidden');
    }
};

// --- 5.8 📷 黃色提醒實景照片壓縮、編輯與檢視邏輯 ---
const editAlertModal = document.getElementById('editAlertModal');
const editAlertModalTitle = document.getElementById('editAlertModalTitle');
const editAlertNoteInput = document.getElementById('editAlertNoteInput');
const alertCameraInput = document.getElementById('alertCameraInput');
const alertGalleryInput = document.getElementById('alertGalleryInput');
const alertPhotoStatus = document.getElementById('alertPhotoStatus');
const alertPhotoPreviewWrap = document.getElementById('alertPhotoPreviewWrap');
const alertPhotoPreviewImg = document.getElementById('alertPhotoPreviewImg');
const btnRemoveAlertPhoto = document.getElementById('btnRemoveAlertPhoto');
const btnSaveAlertEdit = document.getElementById('btnSaveAlertEdit');
const btnDeleteAlert = document.getElementById('btnDeleteAlert');
const btnCancelAlertEdit = document.getElementById('btnCancelAlertEdit');

const viewAlertModal = document.getElementById('viewAlertModal');
const viewAlertNoteText = document.getElementById('viewAlertNoteText');
const viewAlertPhotoWrap = document.getElementById('viewAlertPhotoWrap');
const viewAlertPhotoImg = document.getElementById('viewAlertPhotoImg');

const photoLightboxModal = document.getElementById('photoLightboxModal');
const photoLightboxImg = document.getElementById('photoLightboxImg');

let currentAlertPhotoBase64 = '';

function resetAlertPhotoInputs() {
    if (alertCameraInput) alertCameraInput.value = '';
    if (alertGalleryInput) alertGalleryInput.value = '';
}

let currentViewAlertMotionBox = null;

window.openPhotoLightbox = function(src, motionBox = null) {
    if (!src) return;
    if (window.PhotoMotionBox && typeof window.PhotoMotionBox.unmountLightboxPlayer === 'function') {
        window.PhotoMotionBox.unmountLightboxPlayer();
    }
    photoLightboxImg.src = src;
    photoLightboxModal.classList.remove('hidden');
    if (motionBox && window.PhotoMotionBox && typeof window.PhotoMotionBox.mountLightboxPlayer === 'function') {
        const stageEl = document.getElementById('photoLightboxStage') || photoLightboxImg.parentElement;
        window.PhotoMotionBox.mountLightboxPlayer(stageEl, photoLightboxImg, motionBox);
    }
};

photoLightboxModal.onclick = () => {
    if (window.PhotoMotionBox && typeof window.PhotoMotionBox.unmountLightboxPlayer === 'function') {
        window.PhotoMotionBox.unmountLightboxPlayer();
    }
    photoLightboxModal.classList.add('hidden');
    photoLightboxImg.src = '';
};
document.getElementById('closePhotoLightboxBtn').onclick = (e) => {
    e.stopPropagation();
    if (window.PhotoMotionBox && typeof window.PhotoMotionBox.unmountLightboxPlayer === 'function') {
        window.PhotoMotionBox.unmountLightboxPlayer();
    }
    photoLightboxModal.classList.add('hidden');
    photoLightboxImg.src = '';
};

alertPhotoPreviewImg.onclick = () => {
    if (currentAlertPhotoBase64) window.openPhotoLightbox(currentAlertPhotoBase64);
};
viewAlertPhotoImg.onclick = () => {
    if (viewAlertPhotoImg.src) window.openPhotoLightbox(viewAlertPhotoImg.src, currentViewAlertMotionBox);
};

function openViewAlertModal(ev) {
    if (!ev) return;
    currentViewAlertMotionBox = ev.motionBox || null;
    viewAlertNoteText.innerText = ev.note || '注意路況';
    if (ev.photo) {
        viewAlertPhotoImg.src = ev.photo;
        viewAlertPhotoWrap.classList.remove('hidden');
    } else {
        viewAlertPhotoImg.src = '';
        viewAlertPhotoWrap.classList.add('hidden');
    }
    viewAlertModal.classList.remove('hidden');
}

document.getElementById('btnCloseViewAlert').onclick = () => viewAlertModal.classList.add('hidden');
document.getElementById('btnCloseViewAlertTop').onclick = () => viewAlertModal.classList.add('hidden');

function updateAlertPhotoPreviewUI(base64Str, statusText = '') {
    currentAlertPhotoBase64 = base64Str || '';
    if (currentAlertPhotoBase64) {
        alertPhotoPreviewImg.src = currentAlertPhotoBase64;
        alertPhotoPreviewWrap.classList.remove('hidden');
        if (statusText) {
            alertPhotoStatus.innerText = statusText;
            alertPhotoStatus.classList.remove('hidden');
        } else {
            const kb = Math.round((currentAlertPhotoBase64.length * 0.75) / 1024);
            alertPhotoStatus.innerText = `✅ 已附加實景照片（約 ${kb} KB）`;
            alertPhotoStatus.classList.remove('hidden');
        }
    } else {
        alertPhotoPreviewImg.src = '';
        alertPhotoPreviewWrap.classList.add('hidden');
        alertPhotoStatus.innerText = '';
        alertPhotoStatus.classList.add('hidden');
    }
}

btnRemoveAlertPhoto.onclick = () => {
    resetAlertPhotoInputs();
    updateAlertPhotoPreviewUI('');
};

function renderSourceToCompressedBase64(source, srcWidth, srcHeight) {
    const maxWidth = 800;
    let targetW = srcWidth || 800;
    let targetH = srcHeight || 600;
    if (targetW > maxWidth) {
        targetH = Math.round(targetH * (maxWidth / targetW));
        targetW = maxWidth;
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    // 填充白底，避免透明 PNG 轉 JPEG 時背景變黑
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(source, 0, 0, targetW, targetH);

    let quality = 0.7;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    let byteSize = Math.round((dataUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);

    // 防爆容量保護：確保壓縮後一定在 150KB 內
    while (byteSize > 150 * 1024 && quality > 0.3) {
        quality = Math.max(0.25, quality - 0.1);
        dataUrl = canvas.toDataURL('image/jpeg', quality);
        byteSize = Math.round((dataUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
    }

    if (byteSize > 150 * 1024) {
        const scale = Math.sqrt((140 * 1024) / byteSize);
        canvas.width = Math.max(320, Math.round(targetW * scale));
        canvas.height = Math.max(240, Math.round(targetH * scale));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
        dataUrl = canvas.toDataURL('image/jpeg', 0.65);
        byteSize = Math.round((dataUrl.length - 'data:image/jpeg;base64,'.length) * 0.75);
    }

    return { dataUrl, kb: Math.max(1, Math.round(byteSize / 1024)) };
}

function compressImageFileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('讀取圖片檔案失敗'));
        reader.onload = (ev) => {
            const rawDataUrl = ev.target.result;
            const img = new Image();
            img.onload = () => {
                try {
                    const result = renderSourceToCompressedBase64(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
                    resolve(result);
                } catch (canvasErr) {
                    reject(canvasErr);
                }
            };
            img.onerror = async () => {
                // 自動降級處理 1：嘗試使用 createImageBitmap 解析特殊手機圖片格式
                if (typeof window.createImageBitmap === 'function') {
                    try {
                        const bitmap = await window.createImageBitmap(file);
                        const result = renderSourceToCompressedBase64(bitmap, bitmap.width, bitmap.height);
                        if (typeof bitmap.close === 'function') bitmap.close();
                        resolve(result);
                        return;
                    } catch (bmpErr) {
                        console.warn('createImageBitmap 降級解析失敗:', bmpErr);
                    }
                }
                // 自動降級處理 2：若原圖已小於 150KB 且為 data:image，直接安全採用
                if (typeof rawDataUrl === 'string' && rawDataUrl.startsWith('data:image/') && file.size <= 150 * 1024) {
                    resolve({ dataUrl: rawDataUrl, kb: Math.max(1, Math.round(file.size / 1024)) });
                    return;
                }
                reject(new Error('不支援的圖片格式或圖片損毀'));
            };
            img.src = rawDataUrl;
        };
        reader.readAsDataURL(file);
    });
}

async function handleAlertPhotoInputChange(e) {
    const inputEl = e.target;
    const file = inputEl.files && inputEl.files[0];
    // 立即重設 input.value 為空字串 ''，確保連續重選同一張或更換照片皆能觸發 onchange
    inputEl.value = '';
    if (!file) return;

    alertPhotoStatus.innerText = '⏳ 正在壓縮處理照片...';
    alertPhotoStatus.classList.remove('hidden');
    try {
        const { dataUrl, kb } = await compressImageFileToBase64(file);
        updateAlertPhotoPreviewUI(dataUrl, `✅ 照片已自動壓縮完成（${kb} KB ≤ 150 KB）`);
    } catch (err) {
        console.error('圖片處理異常:', err);
        alert('⚠️ 無法解析此照片格式（若為 iPhone 高效率原況檔案，建議直接點選「📷 現場拍照」或選擇一般 JPG/PNG 照片）！');
        if (!currentAlertPhotoBase64) {
            updateAlertPhotoPreviewUI('');
        } else {
            updateAlertPhotoPreviewUI(currentAlertPhotoBase64);
        }
    }
}

if (alertCameraInput) alertCameraInput.onchange = handleAlertPhotoInputChange;
if (alertGalleryInput) alertGalleryInput.onchange = handleAlertPhotoInputChange;

// 🎯 在地圖上顯示高對比脈動準星＋浮動膠囊的「鎖定位置」預覽標記，並將該點平移至彈窗上方的清晰可視區
function showLockedRoutePointPreviewMarker(lngLat, themeMode = 'alert', pillText = '', onDragEnd = null) {
    if (!map || !Array.isArray(lngLat) || lngLat.length < 2) return null;
    const lng = Number(lngLat[0]);
    const lat = Number(lngLat[1]);
    if (isNaN(lng) || isNaN(lat)) return null;

    if (tempMarkerA) {
        try { tempMarkerA.remove(); } catch (e) {}
        tempMarkerA = null;
    }

    const rootEl = document.createElement('div');
    rootEl.className = `locked-point-preview-marker theme-${themeMode}`;

    const pillEl = document.createElement('div');
    pillEl.className = 'locked-point-floating-pill';
    pillEl.textContent = pillText || '🎯 已鎖定位置';

    const arrowEl = document.createElement('div');
    arrowEl.className = 'locked-point-floating-arrow';

    const targetWrapEl = document.createElement('div');
    targetWrapEl.className = 'locked-point-target-wrap';
    targetWrapEl.innerHTML = `
        <div class="locked-point-pulse-ring"></div>
        <div class="locked-point-pulse-ring-2"></div>
        <div class="locked-point-crosshair">
            <div class="locked-point-center-dot"></div>
        </div>
    `;

    rootEl.appendChild(pillEl);
    rootEl.appendChild(arrowEl);
    rootEl.appendChild(targetWrapEl);

    tempMarkerA = new maplibregl.Marker({
        element: rootEl,
        anchor: 'center',
        rotationAlignment: 'viewport',
        pitchAlignment: 'viewport'
    }).setLngLat([lng, lat]).addTo(map);
    tempMarkerA._pillEl = pillEl;
    if (typeof onDragEnd === 'function') {
        // 長按準星拖曳調整落點，放開才釘住並回報新座標
        rootEl.style.touchAction = 'none';
        rootEl.style.pointerEvents = 'auto';
        let pressTimer = null, dragging = false, sx = 0, sy = 0;
        const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
        const begin = () => {
            pressTimer = null; dragging = true;
            try { map.dragPan.disable(); } catch (e) {}
            rootEl.classList.add('is-dragging-locked-point');
            pillEl.textContent = '✋ 拖曳中，放開釘住落點';
            vibrate(30);
        };
        const moveTo = (cx, cy) => {
            try {
                const rect = map.getCanvasContainer().getBoundingClientRect();
                const ll = map.unproject([cx - rect.left, cy - 72 - rect.top]);
                if (tempMarkerA) tempMarkerA.setLngLat([ll.lng, ll.lat]);
            } catch (e) {}
        };
        const end = () => {
            cancelPress();
            if (!dragging) return;
            dragging = false;
            rootEl.classList.remove('is-dragging-locked-point');
            try { map.dragPan.enable(); } catch (e) {}
            if (tempMarkerA) {
                const pos = tempMarkerA.getLngLat();
                pillEl.textContent = '📍 已鎖定自訂插釘落點（長按可再拖）';
                onDragEnd([Number(pos.lng.toFixed(6)), Number(pos.lat.toFixed(6))]);
            }
            vibrate(20);
        };
        rootEl.addEventListener('touchstart', (e) => {
            e.stopPropagation();
            const tch = e.touches && e.touches[0];
            if (!tch) return;
            sx = tch.clientX; sy = tch.clientY;
            cancelPress();
            pressTimer = setTimeout(begin, 250);
        }, { passive: true });
        rootEl.addEventListener('touchmove', (e) => {
            const tch = e.touches && e.touches[0];
            if (!tch) return;
            if (dragging) { e.preventDefault(); e.stopPropagation(); moveTo(tch.clientX, tch.clientY); }
            else if (pressTimer && Math.hypot(tch.clientX - sx, tch.clientY - sy) > 24) cancelPress();
        }, { passive: false });
        rootEl.addEventListener('touchend', (e) => { if (dragging) { e.preventDefault(); e.stopPropagation(); } end(); }, { passive: false });
        rootEl.addEventListener('touchcancel', end);
        rootEl.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
    }
    return tempMarkerA;
}

function updateLockedRoutePointPreviewLabel(pillText) {
    if (tempMarkerA && tempMarkerA._pillEl) {
        tempMarkerA._pillEl.textContent = pillText;
    }
}

// 將鎖定座標適度上移至畫面中上段（避開底部彈出的表單卡片），讓使用者在按下儲存前能清楚看見地圖上的閃爍鎖定點
function focusMapAboveBottomModal(lngLat) {
    if (!map || !Array.isArray(lngLat) || lngLat.length < 2) return;
    const lng = Number(lngLat[0]);
    const lat = Number(lngLat[1]);
    if (isNaN(lng) || isNaN(lat)) return;
    try {
        const vh = window.innerHeight || 720;
        const offsetY = -Math.round(Math.min(Math.max(vh * 0.24, 120), 200));
        map.easeTo({
            center: [lng, lat],
            offset: [0, offsetY],
            duration: 280
        });
    } catch (e) {}
}

function finishAlertModalCleanup(route) {
    editAlertModal.classList.add('hidden');
    if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
    if (typeof clearEditorMarkerSegmentHighlight === 'function') {
        clearEditorMarkerSegmentHighlight();
    }
    editStep = 0;
    editStartIndex = -1;
    if (route) {
        if (isEditingMode) {
            document.getElementById('editPromptText').innerText = "🛠️ 標記完成！請點擊線上白色節點或軌跡選擇下一個『目標點』";
            updateRouteLayers(route.points);
            renderEditableRouteMarkers(route);
            if (editSubMode === 'marker') renderPathEditNodes(route);
        } else {
            if (typeof persistSavedRoutesToStorage === 'function') {
                persistSavedRoutesToStorage();
            }
            refreshCurrentRouteMarkers(route);
        }
    }
}

function openStopModalForCreate(route, ptIndex) {
    const targetPt = route?.points?.[ptIndex];
    if (!targetPt) return;
    const lockedLng = Number(targetPt.lng);
    const lockedLat = Number(targetPt.lat);

    const modal = document.getElementById('editStopModal');
    const titleEl = document.getElementById('editStopModalTitle');
    const badgeEl = document.getElementById('editStopLockedBadge');
    const timeInput = document.getElementById('editStopTimeInput');
    const nameInput = document.getElementById('editStopNameInput');
    const saveBtn = document.getElementById('btnSaveStopEdit');
    const delBtn = document.getElementById('btnDeleteStop');
    const cancelBtn = document.getElementById('btnCancelStopEdit');
    if (!modal || !timeInput || !nameInput || !saveBtn) return;

    if (titleEl) {
        titleEl.innerHTML = '<i class="fa-regular fa-clock"></i> 新增藍色時刻站牌';
    }
    if (badgeEl) {
        badgeEl.textContent = `🎯 已鎖定路線節點 #${ptIndex + 1}（上方地圖閃爍準星處）`;
        badgeEl.classList.remove('hidden');
    }
    timeInput.value = targetPt.scheduled_time || '17:00';
    nameInput.value = targetPt.stop_name || '新增定點';
    if (delBtn) delBtn.classList.add('hidden');

    const stopVisLngLat = getVisualLngLatForRoutePoint(route, ptIndex) || [lockedLng, lockedLat];
    const stopSegDesc = describeMarkerNodeSegmentLabel(route, ptIndex);
    const updateStopPreviewLabel = () => {
        const t = (timeInput.value || '17:00').trim();
        const n = (nameInput.value || '新增定點').trim();
        updateLockedRoutePointPreviewLabel(`🕒 站牌鎖定點 (#${ptIndex + 1}・${stopSegDesc})：${t} ${n}`);
    };

    showLockedRoutePointPreviewMarker(
        stopVisLngLat,
        'stop',
        `🕒 站牌鎖定點 (#${ptIndex + 1}・${stopSegDesc})：${timeInput.value} ${nameInput.value}`
    );
    focusMapAboveBottomModal(stopVisLngLat);

    timeInput.oninput = updateStopPreviewLabel;
    nameInput.oninput = updateStopPreviewLabel;
    modal.classList.remove('hidden');

    saveBtn.onclick = () => {
        const newTime = timeInput.value.trim();
        const newName = nameInput.value.trim();
        if (!newTime || !newName) {
            alert('時間與站名不可空白！');
            return;
        }
        if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
            pushEditUndoSnapshot(route);
        }
        targetPt.lng = lockedLng;
        targetPt.lat = lockedLat;
        targetPt.is_stop = true;
        targetPt.scheduled_time = newTime;
        targetPt.stop_name = newName;
        modal.classList.add('hidden');
        if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
        if (typeof clearEditorMarkerSegmentHighlight === 'function') {
            clearEditorMarkerSegmentHighlight();
        }
        editStep = 0;
        editStartIndex = -1;
        const promptEl = document.getElementById('editPromptText');
        if (promptEl) promptEl.innerText = '🛠️ 時刻站牌已新增！請點擊線上白色節點或軌跡選擇下一個『目標點』';
        updateRouteLayers(route.points);
        renderEditableRouteMarkers(route);
        if (editSubMode === 'marker') renderPathEditNodes(route);
    };

    if (cancelBtn) {
        cancelBtn.onclick = () => {
            modal.classList.add('hidden');
            if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
            if (typeof clearEditorMarkerSegmentHighlight === 'function') {
                clearEditorMarkerSegmentHighlight();
            }
            editStep = 0;
            editStartIndex = -1;
            if (editSubMode === 'marker') renderPathEditNodes(route);
        };
    }
}

function openStopModalForEdit(route, idx) {
    if (!isEditingMode) return;
    const p = route?.points?.[idx];
    if (!p) return;
    const modal = document.getElementById('editStopModal');
    const titleEl = document.getElementById('editStopModalTitle');
    const badgeEl = document.getElementById('editStopLockedBadge');
    const timeInput = document.getElementById('editStopTimeInput');
    const nameInput = document.getElementById('editStopNameInput');
    const saveBtn = document.getElementById('btnSaveStopEdit');
    const delBtn = document.getElementById('btnDeleteStop');
    const cancelBtn = document.getElementById('btnCancelStopEdit');
    if (!modal || !timeInput || !nameInput || !saveBtn) return;

    if (titleEl) {
        titleEl.innerHTML = '<i class="fa-regular fa-clock"></i> 編輯時刻站牌';
    }
    if (badgeEl) {
        badgeEl.textContent = `🎯 已鎖定站牌節點 #${idx + 1}（上方地圖閃爍準星處）`;
        badgeEl.classList.remove('hidden');
    }
    timeInput.value = p.scheduled_time || '';
    nameInput.value = p.stop_name || '';
    if (delBtn) delBtn.classList.remove('hidden');

    const stopEditVisLngLat = getVisualLngLatForRoutePoint(route, idx) || [p.lng, p.lat];
    const stopEditSegDesc = describeMarkerNodeSegmentLabel(route, idx);
    const updateStopPreviewLabel = () => {
        const t = (timeInput.value || '').trim();
        const n = (nameInput.value || '').trim();
        updateLockedRoutePointPreviewLabel(`🕒 編輯站牌 (#${idx + 1}・${stopEditSegDesc})：${t} ${n}`);
    };

    if (typeof highlightEditorMarkerSegment === 'function') {
        highlightEditorMarkerSegment(route.points, idx);
    }
    showLockedRoutePointPreviewMarker(
        stopEditVisLngLat,
        'stop',
        `🕒 編輯站牌 (#${idx + 1}・${stopEditSegDesc})：${p.scheduled_time || ''} ${p.stop_name || ''}`
    );
    focusMapAboveBottomModal(stopEditVisLngLat);

    timeInput.oninput = updateStopPreviewLabel;
    nameInput.oninput = updateStopPreviewLabel;
    modal.classList.remove('hidden');

    saveBtn.onclick = () => {
        const newTime = timeInput.value.trim();
        const newName = nameInput.value.trim();
        if (newTime && newName) {
            pushEditUndoSnapshot(route);
            route.points[idx].scheduled_time = newTime;
            route.points[idx].stop_name = newName;
            modal.classList.add('hidden');
            if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
            if (typeof clearEditorMarkerSegmentHighlight === 'function') clearEditorMarkerSegmentHighlight();
            renderEditableRouteMarkers(route);
        } else {
            alert('時間與站名不可空白！');
        }
    };

    if (delBtn) {
        delBtn.onclick = () => {
            if (confirm(`確定要刪除【${p.stop_name}】這個站牌嗎？`)) {
                pushEditUndoSnapshot(route);
                delete route.points[idx].is_stop;
                delete route.points[idx].stop_name;
                delete route.points[idx].scheduled_time;
                modal.classList.add('hidden');
                if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
                if (typeof clearEditorMarkerSegmentHighlight === 'function') clearEditorMarkerSegmentHighlight();
                renderEditableRouteMarkers(route);
            }
        };
    }

    if (cancelBtn) {
        cancelBtn.onclick = () => {
            modal.classList.add('hidden');
            if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
            if (typeof clearEditorMarkerSegmentHighlight === 'function') clearEditorMarkerSegmentHighlight();
        };
    }
}

function openAlertModalForCreate(route, ptIndex) {
    const targetPt = route?.points?.[ptIndex];
    if (!targetPt) return;
    const lockedLng = Number(targetPt.lng);
    const lockedLat = Number(targetPt.lat);
    const lockedBearing = Number(targetPt.bearing) || 0;

    // 1. 事先在地圖套用平行偏移後的鎖定座標上顯示高對比脈動準星與即時預覽標籤，並將地圖中心微調至彈窗上方可視區
    const alertVisLngLat = getVisualLngLatForRoutePoint(route, ptIndex) || [lockedLng, lockedLat];
    const alertSegDesc = describeMarkerNodeSegmentLabel(route, ptIndex);
    showLockedRoutePointPreviewMarker(
        alertVisLngLat,
        'alert',
        `⚠️ 提醒鎖定點 (#${ptIndex + 1}・${alertSegDesc})：注意路段`
    );
    focusMapAboveBottomModal(alertVisLngLat);

    const promptEl = document.getElementById('editPromptText');
    if (promptEl) {
        promptEl.innerText = `🎯 已鎖定節點 #${ptIndex + 1}（${alertSegDesc}）！請確認地圖閃爍準星落點並輸入提醒內容`;
    }

    if (window.CautionEditor && typeof window.CautionEditor.openForm === 'function') {
        window.CautionEditor.openForm({
            title: '新增黃色提醒事項',
            initialNote: '注意路段',
            initialPhoto: '',
            lockedCoord: [lockedLng, lockedLat],
            lockedBadgeText: `🎯 已鎖定路線節點 #${ptIndex + 1}（上方地圖閃爍準星處）`,
            lockedTime: Date.now(),
            onNoteChange: (liveVal) => {
                const clean = String(liveVal || '').trim() || '注意路段';
                updateLockedRoutePointPreviewLabel(`⚠️ 提醒鎖定點 (#${ptIndex + 1})：${clean}`);
            },
            onSave: ({ note, photo, motionBox, lockedTime }) => {
                if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
                    pushEditUndoSnapshot(route);
                }
                route.events = route.events || [];
                const newEv = {
                    type: 'alert',
                    note,
                    lng: lockedLng,
                    lat: lockedLat,
                    ptIdx: ptIndex,
                    pointIndex: ptIndex,
                    bearing: lockedBearing,
                    createdAt: lockedTime
                };
                if (photo) newEv.photo = photo;
                if (photo && motionBox) newEv.motionBox = motionBox;
                route.events.push(newEv);
                finishAlertModalCleanup(route);
            },
            onCancel: () => {
                finishAlertModalCleanup(route);
            }
        });
        return;
    }

    editAlertModalTitle.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> 新增黃色提醒事項';
    editAlertNoteInput.value = '注意路段';
    resetAlertPhotoInputs();
    updateAlertPhotoPreviewUI('');
    btnDeleteAlert.classList.add('hidden');
    editAlertModal.classList.remove('hidden');

    editAlertNoteInput.oninput = () => {
        const clean = editAlertNoteInput.value.trim() || '注意路段';
        updateLockedRoutePointPreviewLabel(`⚠️ 提醒鎖定點 (#${ptIndex + 1})：${clean}`);
    };

    btnSaveAlertEdit.onclick = () => {
        const note = editAlertNoteInput.value.trim();
        if (!note) {
            alert('請輸入提醒內容！');
            return;
        }
        if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
            pushEditUndoSnapshot(route);
        }
        route.events = route.events || [];
        const newEv = {
            type: 'alert',
            note,
            lng: lockedLng,
            lat: lockedLat,
            ptIdx: ptIndex,
            pointIndex: ptIndex,
            bearing: lockedBearing
        };
        if (currentAlertPhotoBase64) newEv.photo = currentAlertPhotoBase64;
        route.events.push(newEv);
        finishAlertModalCleanup(route);
    };

    btnCancelAlertEdit.onclick = () => {
        finishAlertModalCleanup(route);
    };
}

function openAlertModalForEdit(route, eventIdx) {
    if (!isEditingMode) return;
    const ev = route.events && route.events[eventIdx];
    if (!ev) return;

    const lockedLng = Number(ev.lng);
    const lockedLat = Number(ev.lat);
    const boundPtIdx = (typeof ev.pointIndex === 'number' && ev.pointIndex >= 0 && ev.pointIndex < (route.points?.length || 0))
        ? ev.pointIndex
        : ((typeof ev.ptIdx === 'number' && ev.ptIdx >= 0 && ev.ptIdx < (route.points?.length || 0)) ? ev.ptIdx : -1);
    const editAlertVisLngLat = (boundPtIdx >= 0 ? getVisualLngLatForRoutePoint(route, boundPtIdx) : null) || [lockedLng, lockedLat];
    const editAlertSegDesc = boundPtIdx >= 0 ? describeMarkerNodeSegmentLabel(route, boundPtIdx) : '';
    const ptLabel = boundPtIdx >= 0
        ? ` (#${boundPtIdx + 1}${editAlertSegDesc ? `・${editAlertSegDesc}` : ''})`
        : '';

    if (boundPtIdx >= 0 && typeof highlightEditorMarkerSegment === 'function') {
        highlightEditorMarkerSegment(route.points, boundPtIdx);
    }
    showLockedRoutePointPreviewMarker(
        editAlertVisLngLat,
        'alert',
        `⚠️ 編輯提醒鎖定點${ptLabel}：${ev.note || '注意路段'}`
    );
    focusMapAboveBottomModal(editAlertVisLngLat);

    if (window.CautionEditor && typeof window.CautionEditor.openForm === 'function') {
        window.CautionEditor.openForm({
            title: '編輯黃色提醒事項',
            initialNote: ev.note || '注意路段',
            initialPhoto: ev.photo || '',
            initialMotionBox: ev.motionBox || null,
            lockedCoord: [lockedLng, lockedLat],
            lockedBadgeText: `🎯 已鎖定提醒位置${ptLabel}（上方地圖閃爍準星處）`,
            lockedTime: ev.createdAt || Date.now(),
            onNoteChange: (liveVal) => {
                const clean = String(liveVal || '').trim() || '注意路段';
                updateLockedRoutePointPreviewLabel(`⚠️ 編輯提醒鎖定點${ptLabel}：${clean}`);
            },
            onSave: ({ note, photo, motionBox }) => {
                if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
                    pushEditUndoSnapshot(route);
                }
                ev.note = note;
                if (photo) {
                    ev.photo = photo;
                    if (motionBox) {
                        ev.motionBox = motionBox;
                    } else {
                        delete ev.motionBox;
                    }
                } else {
                    delete ev.photo;
                    delete ev.motionBox;
                }
                finishAlertModalCleanup(route);
            },
            onDelete: () => {
                if (confirm(`確定要刪除【${ev.note || '提醒'}】這筆黃色提醒嗎？`)) {
                    if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
                        pushEditUndoSnapshot(route);
                    }
                    route.events.splice(eventIdx, 1);
                    finishAlertModalCleanup(route);
                    return true;
                }
                return false;
            },
            onCancel: () => {
                if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
                editStep = 0;
            }
        });
        return;
    }

    editAlertModalTitle.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> 編輯黃色提醒事項';
    editAlertNoteInput.value = ev.note || '注意路段';
    resetAlertPhotoInputs();
    updateAlertPhotoPreviewUI(ev.photo || '');
    btnDeleteAlert.classList.remove('hidden');
    editAlertModal.classList.remove('hidden');

    editAlertNoteInput.oninput = () => {
        const clean = editAlertNoteInput.value.trim() || '注意路段';
        updateLockedRoutePointPreviewLabel(`⚠️ 編輯提醒鎖定點${ptLabel}：${clean}`);
    };

    btnSaveAlertEdit.onclick = () => {
        const note = editAlertNoteInput.value.trim();
        if (!note) {
            alert('請輸入提醒內容！');
            return;
        }
        if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
            pushEditUndoSnapshot(route);
        }
        ev.note = note;
        if (currentAlertPhotoBase64) {
            ev.photo = currentAlertPhotoBase64;
        } else {
            delete ev.photo;
        }
        finishAlertModalCleanup(route);
    };

    btnDeleteAlert.onclick = () => {
        if (confirm(`確定要刪除【${ev.note || '提醒'}】這筆黃色提醒嗎？`)) {
            if (isEditingMode && typeof pushEditUndoSnapshot === 'function') {
                pushEditUndoSnapshot(route);
            }
            route.events.splice(eventIdx, 1);
            finishAlertModalCleanup(route);
        }
    };

    btnCancelAlertEdit.onclick = () => {
        editAlertModal.classList.add('hidden');
        if (tempMarkerA) { tempMarkerA.remove(); tempMarkerA = null; }
        editStep = 0;
    };
}


