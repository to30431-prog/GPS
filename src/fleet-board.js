// ==========================================
// 💬 車隊交流區（路況留言板）— 全程走 Google Apps Script Web App API，零 Firebase 流量消耗
// ==========================================
(function initFleetMessageBoardModule() {
    const BOARD_GAS_URL = (typeof window.GAS_WEB_APP_URL === 'string' && window.GAS_WEB_APP_URL)
        ? window.GAS_WEB_APP_URL
        : 'https://script.google.com/macros/s/AKfycbwuWpiIzt5u_NRGnKmBmEQcoZcbCj62X-f4hwQ3EagzoY4fsNY4k-bFYHMYGHAL0yH4/exec';
    const BOARD_GET_TIMEOUT_MS = 15000;
    const BOARD_POST_TIMEOUT_MS = 20000;

    const openBtn = document.getElementById('openFleetBoardBtn');
    const collapsedOpenBtn = document.getElementById('collapsedFleetBoardBtn');
    const modal = document.getElementById('fleetBoardModal');
    const closeBtn = document.getElementById('btnCloseFleetBoard');
    const refreshBtn = document.getElementById('btnRefreshFleetBoard');
    const refreshIcon = document.getElementById('fleetBoardRefreshIcon');
    const listEl = document.getElementById('fleetBoardMessageList');
    const statusTextEl = document.getElementById('fleetBoardStatusText');
    const authorInput = document.getElementById('fleetBoardAuthorInput');
    const routeBadgeEl = document.getElementById('fleetBoardActiveRouteBadge');
    const messageInput = document.getElementById('fleetBoardMessageInput');
    const voiceBtn = document.getElementById('btnBoardVoiceInput');
    const voiceIconEl = document.getElementById('boardVoiceInputIcon');
    const voiceLabelEl = document.getElementById('boardVoiceInputLabel');
    const voiceHintWrap = document.getElementById('boardVoiceStatusHint');
    const voiceHintDot = document.getElementById('boardVoiceStatusDot');
    const voiceHintText = document.getElementById('boardVoiceStatusText');
    const attachLocBtn = document.getElementById('btnBoardAttachLocation');
    const lockedCoordWrap = document.getElementById('fleetBoardLockedCoordWrap');
    const lockedCoordText = document.getElementById('fleetBoardLockedCoordText');
    const relockLocBtn = document.getElementById('btnBoardRelockLocation');
    const clearLocBtn = document.getElementById('btnBoardClearLocation');
    const sendBtn = document.getElementById('btnBoardSendMessage');

    if (!modal || !listEl) return;

    let isLoadingBoard = false;
    let isPostingBoard = false;
    let lockedCoord = null; // { lat: number, lng: number, source: 'gps' | 'map' }
    let activeBoardTempMarker = null;
    let activeBoardTempPopup = null;
    let boardSpeechRec = null;
    let isBoardVoiceListening = false;
    let boardVoiceBasePrefix = '';
    let boardVoiceCommittedFinal = '';
    let boardVoiceHintHideTimer = null;

    function showBoardVoiceHint(text, isListening = false) {
        if (!voiceHintWrap || !voiceHintText) return;
        if (boardVoiceHintHideTimer) {
            clearTimeout(boardVoiceHintHideTimer);
            boardVoiceHintHideTimer = null;
        }
        voiceHintText.textContent = text;
        voiceHintWrap.className = isListening
            ? 'text-[11px] font-extrabold text-rose-600 flex items-center gap-1.5 px-1'
            : 'text-[11px] font-bold text-amber-700 flex items-center gap-1.5 px-1';
        if (voiceHintDot) {
            voiceHintDot.classList.toggle('hidden', !isListening);
        }
        voiceHintWrap.classList.remove('hidden');
        if (!isListening) {
            boardVoiceHintHideTimer = setTimeout(() => {
                voiceHintWrap.classList.add('hidden');
                boardVoiceHintHideTimer = null;
            }, 4000);
        }
    }

    function setBoardVoiceButtonState(listening) {
        isBoardVoiceListening = Boolean(listening);
        if (!voiceBtn) return;
        if (isBoardVoiceListening) {
            voiceBtn.className = 'bg-rose-600 hover:bg-rose-700 text-white border-2 border-rose-300 font-black text-xs px-2.5 py-3 rounded-2xl shadow-md active:scale-95 transition-all whitespace-nowrap flex-shrink-0 flex items-center gap-1 animate-pulse';
            if (voiceIconEl) voiceIconEl.textContent = '🔴';
            if (voiceLabelEl) {
                voiceLabelEl.textContent = '聆聽中...';
                voiceLabelEl.classList.remove('hidden');
            }
            voiceBtn.title = '點擊停止語音輸入';
        } else {
            voiceBtn.className = 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-2 border-slate-200 font-black text-xs px-2.5 py-3 rounded-2xl shadow-sm active:scale-95 transition-all whitespace-nowrap flex-shrink-0 flex items-center gap-1';
            if (voiceIconEl) voiceIconEl.textContent = '🎙️';
            if (voiceLabelEl) {
                voiceLabelEl.textContent = '語音';
                voiceLabelEl.classList.add('hidden', 'sm:inline');
            }
            voiceBtn.title = '點擊開始／停止語音輸入（zh-TW）';
        }
    }

    function stopBoardVoiceInput(keepHint = false) {
        if (boardSpeechRec) {
            try { boardSpeechRec.stop(); } catch (e) {}
            boardSpeechRec = null;
        }
        setBoardVoiceButtonState(false);
        if (!keepHint && voiceHintWrap && !boardVoiceHintHideTimer) {
            voiceHintWrap.classList.add('hidden');
        }
    }

    function toggleBoardVoiceInput() {
        if (isBoardVoiceListening) {
            stopBoardVoiceInput(false);
            return;
        }
        const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognitionCtor) {
            showBoardVoiceHint('⚠️ 此裝置或瀏覽器不支援語音輸入，您仍可直接手動輸入或點選快捷標籤。', false);
            return;
        }

        boardVoiceBasePrefix = (messageInput?.value || '').trim();
        boardVoiceCommittedFinal = '';

        try {
            const rec = new SpeechRecognitionCtor();
            rec.lang = 'zh-TW';
            rec.interimResults = true;
            rec.continuous = false;
            boardSpeechRec = rec;

            rec.onstart = () => {
                setBoardVoiceButtonState(true);
                showBoardVoiceHint('聆聽中... 請說出路況內容（再點一次可停止）', true);
            };

            rec.onresult = (event) => {
                if (!messageInput || !event || !event.results) return;
                let interimText = '';
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const seg = event.results[i];
                    const transcript = (seg && seg[0] && seg[0].transcript) ? seg[0].transcript : '';
                    if (seg.isFinal) {
                        boardVoiceCommittedFinal += transcript;
                    } else {
                        interimText += transcript;
                    }
                }
                const liveSpoken = (boardVoiceCommittedFinal + interimText).trim();
                const merged = [boardVoiceBasePrefix, liveSpoken].filter(Boolean).join(' ');
                messageInput.value = merged.slice(0, 200);
            };

            rec.onerror = (event) => {
                const errCode = event?.error || '';
                if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
                    showBoardVoiceHint('⚠️ 未授權麥克風權限，請於瀏覽器設定開啟後再試（不影響手動輸入）。', false);
                } else if (errCode === 'no-speech') {
                    showBoardVoiceHint('⚠️ 未偵測到語音內容，請靠近麥克風再試一次。', false);
                } else if (errCode !== 'aborted') {
                    showBoardVoiceHint('⚠️ 語音辨識暫時中斷，您仍可直接手動輸入或點選快捷標籤。', false);
                }
                setBoardVoiceButtonState(false);
                boardSpeechRec = null;
            };

            rec.onend = () => {
                setBoardVoiceButtonState(false);
                boardSpeechRec = null;
                if (voiceHintWrap && !boardVoiceHintHideTimer) {
                    voiceHintWrap.classList.add('hidden');
                }
            };

            rec.start();
        } catch (err) {
            setBoardVoiceButtonState(false);
            boardSpeechRec = null;
            showBoardVoiceHint('⚠️ 無法啟動語音辨識，您仍可直接手動輸入或點選快捷標籤。', false);
        }
    }

    function escapeBoardHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function isDeveloperUserNow() {
        return typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer';
    }

    function getCurrentActiveRouteName() {
        try {
            if (Array.isArray(savedRoutes) && typeof selectedRouteIdx === 'number' && selectedRouteIdx >= 0 && savedRoutes[selectedRouteIdx]) {
                return String(savedRoutes[selectedRouteIdx].name || '').trim();
            }
        } catch (e) {}
        return '';
    }

    function getDefaultAuthorName() {
        try {
            const fromFleet = (typeof fleetUserName === 'string' && fleetUserName.trim()) ? fleetUserName.trim() : '';
            if (fromFleet) return fromFleet;
            const fromLs = (localStorage.getItem('fleet_user_name') || localStorage.getItem('yinggeRouteLastAuthor') || '').trim();
            if (fromLs) return fromLs;
        } catch (e) {}
        return '';
    }

    function formatBoardTime(rawVal) {
        if (!rawVal) return '';
        let ts = Number(rawVal);
        if (isNaN(ts) || ts <= 0) {
            ts = new Date(rawVal).getTime();
        }
        if (isNaN(ts) || ts <= 0) return String(rawVal);
        try {
            const d = new Date(ts);
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            const hh = String(d.getHours()).padStart(2, '0');
            const min = String(d.getMinutes()).padStart(2, '0');
            return `${mm}/${dd} ${hh}:${min}`;
        } catch (e) {
            return '';
        }
    }

    function syncLockedCoordUI() {
        if (!lockedCoordWrap || !lockedCoordText) return;
        if (lockedCoord && Number.isFinite(lockedCoord.lat) && Number.isFinite(lockedCoord.lng)) {
            const srcLabel = lockedCoord.source === 'gps' ? 'GPS 定位' : '地圖中心';
            lockedCoordText.textContent = `📍 已鎖定（${srcLabel}）：${lockedCoord.lat.toFixed(5)}, ${lockedCoord.lng.toFixed(5)}`;
            lockedCoordWrap.classList.remove('hidden');
        } else {
            lockedCoordWrap.classList.add('hidden');
            lockedCoordText.textContent = '';
        }
    }

    function captureCurrentLocationForBoard() {
        // 優先取本機最新 GPS 座標，若尚未取得 GPS 則退回目前地圖中心點座標
        if (typeof lastKnownLngLat !== 'undefined' && Array.isArray(lastKnownLngLat) && lastKnownLngLat.length >= 2) {
            const gpsLng = Number(lastKnownLngLat[0]);
            const gpsLat = Number(lastKnownLngLat[1]);
            if (Number.isFinite(gpsLat) && Number.isFinite(gpsLng) && (Math.abs(gpsLat) > 0.001 || Math.abs(gpsLng) > 0.001)) {
                lockedCoord = {
                    lat: Number(gpsLat.toFixed(6)),
                    lng: Number(gpsLng.toFixed(6)),
                    source: 'gps'
                };
                syncLockedCoordUI();
                try { vibrate(25); } catch (e) {}
                return;
            }
        }
        if (typeof map !== 'undefined' && map && typeof map.getCenter === 'function') {
            const center = map.getCenter();
            if (center && Number.isFinite(center.lat) && Number.isFinite(center.lng)) {
                lockedCoord = {
                    lat: Number(center.lat.toFixed(6)),
                    lng: Number(center.lng.toFixed(6)),
                    source: 'map'
                };
                syncLockedCoordUI();
                try { vibrate(25); } catch (e) {}
                return;
            }
        }
        alert('⚠️ 目前無法取得定位或地圖中心點，請稍後再試！');
    }

    function clearBoardTempMapMarker() {
        if (activeBoardTempPopup) {
            try { activeBoardTempPopup.remove(); } catch (e) {}
            activeBoardTempPopup = null;
        }
        if (activeBoardTempMarker) {
            try { activeBoardTempMarker.remove(); } catch (e) {}
            activeBoardTempMarker = null;
        }
    }

    function flyToBoardMessageLocation(msg) {
        const lat = Number(msg.lat);
        const lng = Number(msg.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || typeof map === 'undefined' || !map) return;

        modal.classList.add('hidden');
        if (typeof setCameraFollow === 'function') {
            setCameraFollow(false);
        }
        clearBoardTempMapMarker();

        const markerEl = document.createElement('div');
        markerEl.className = 'w-10 h-10 rounded-full bg-rose-600 border-[3px] border-white shadow-2xl flex items-center justify-center text-white text-lg animate-bounce cursor-pointer';
        markerEl.innerHTML = '📍';

        const popupWrap = document.createElement('div');
        popupWrap.className = 'p-1.5 min-w-[190px] max-w-[240px] space-y-1.5';
        const authorSafe = escapeBoardHtml(msg.author || '車隊同事');
        const textSafe = escapeBoardHtml(msg.text || '');
        const routeBadgeHtml = msg.routeName
            ? `<div class="text-[10px] font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-1.5 py-0.5 inline-block">🛣️ ${escapeBoardHtml(msg.routeName)}</div>`
            : '';
        popupWrap.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-black text-rose-700">💬 ${authorSafe}</span>
                <span class="text-[10px] font-bold text-gray-400">${escapeBoardHtml(formatBoardTime(msg.createdAt || msg.timestamp || msg.time))}</span>
            </div>
            ${routeBadgeHtml}
            <div class="text-xs font-bold text-gray-800 leading-snug break-words">${textSafe}</div>
            <button type="button" class="board-clear-pin-btn w-full mt-1 bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-extrabold py-1.5 px-2.5 rounded-xl active:scale-95 transition-all">
                ✕ 清除標記
            </button>
        `;
        const clearBtn = popupWrap.querySelector('.board-clear-pin-btn');
        if (clearBtn) {
            clearBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                clearBoardTempMapMarker();
            });
        }

        activeBoardTempPopup = new maplibregl.Popup({ offset: 22, closeOnClick: false, maxWidth: '260px' })
            .setDOMContent(popupWrap);
        activeBoardTempMarker = new maplibregl.Marker({ element: markerEl, anchor: 'bottom' })
            .setLngLat([lng, lat])
            .setPopup(activeBoardTempPopup)
            .addTo(map);

        map.flyTo({
            center: [lng, lat],
            zoom: Math.max(map.getZoom(), 17.5),
            duration: 1000
        });
        activeBoardTempMarker.togglePopup();
    }

    async function deleteBoardMessage(msgId, btnEl) {
        if (!isDeveloperUserNow() || !msgId) return;
        if (!confirm('確定要刪除此則車隊留言嗎？')) return;
        const origHtml = btnEl ? btnEl.innerHTML : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
        }
        try {
            const res = await fetchWithTimeout(BOARD_GAS_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                redirect: 'follow',
                body: JSON.stringify({ action: 'deleteMessage', id: msgId })
            }, BOARD_POST_TIMEOUT_MS);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const text = await res.text();
            if (text) {
                const parsed = JSON.parse(text);
                if (parsed && parsed.ok === false) {
                    throw new Error(parsed.error || parsed.message || '刪除失敗');
                }
            }
            await fetchAndRenderFleetBoardMessages();
        } catch (err) {
            console.error('刪除留言失敗:', err);
            alert('❌ 刪除留言失敗（連線逾時或網路異常），請稍後再試！');
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = origHtml;
            }
        }
    }

    function renderBoardMessages(messages) {
        listEl.innerHTML = '';
        if (!Array.isArray(messages) || messages.length === 0) {
            listEl.innerHTML = `
                <div class="text-center text-gray-400 py-10">
                    <div class="text-3xl mb-2">💬</div>
                    <p class="text-xs font-extrabold text-gray-600">目前還沒有車隊路況留言</p>
                    <p class="text-[11px] text-gray-400 mt-1">成為第一位回報路況的同事吧！</p>
                </div>`;
            return;
        }

        const isDev = isDeveloperUserNow();
        messages.forEach((msg) => {
            if (!msg || typeof msg !== 'object') return;
            const lat = Number(msg.lat);
            const lng = Number(msg.lng);
            const hasCoords = msg.lat !== null && msg.lat !== undefined && msg.lat !== '' &&
                msg.lng !== null && msg.lng !== undefined && msg.lng !== '' &&
                Number.isFinite(lat) && Number.isFinite(lng) &&
                (Math.abs(lat) > 0.001 || Math.abs(lng) > 0.001);
            const timeLabel = formatBoardTime(msg.createdAt || msg.timestamp || msg.time);
            const msgId = msg.id || msg.messageId || '';

            const card = document.createElement('div');
            card.className = 'bg-white border border-gray-200 rounded-2xl p-3 shadow-sm space-y-1.5';
            card.innerHTML = `
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <span class="text-xs font-black text-slate-800 truncate">👤 ${escapeBoardHtml(msg.author || '熱心隊員')}</span>
                        ${msg.routeName ? `<span class="text-[10px] font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded-md truncate max-w-[140px]">🛣️ ${escapeBoardHtml(msg.routeName)}</span>` : ''}
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0">
                        <span class="text-[10px] font-bold text-gray-400 whitespace-nowrap">${escapeBoardHtml(timeLabel)}</span>
                        ${(isDev && msgId) ? `<button type="button" class="board-delete-btn text-[10px] font-black text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-2 py-0.5 rounded-lg active:scale-95 transition-all">🗑️ 刪除</button>` : ''}
                    </div>
                </div>
                <p class="text-xs sm:text-sm font-bold text-gray-800 leading-relaxed whitespace-pre-wrap break-words">${escapeBoardHtml(msg.text || '')}</p>
                ${hasCoords ? `
                    <div class="pt-1 flex items-center justify-between gap-2">
                        <span class="text-[10px] font-bold text-gray-400 font-mono">${lat.toFixed(5)}, ${lng.toFixed(5)}</span>
                        <button type="button" class="board-fly-map-btn bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-black px-3 py-1.5 rounded-xl shadow-sm active:scale-95 transition-all flex items-center gap-1 whitespace-nowrap">
                            <span>🗺️ 查看地圖位置</span>
                        </button>
                    </div>` : ''}
            `;

            const flyBtn = card.querySelector('.board-fly-map-btn');
            if (flyBtn) {
                flyBtn.addEventListener('click', () => flyToBoardMessageLocation(msg));
            }
            const delBtn = card.querySelector('.board-delete-btn');
            if (delBtn) {
                delBtn.addEventListener('click', () => deleteBoardMessage(msgId, delBtn));
            }
            listEl.appendChild(card);
        });
    }

    async function fetchAndRenderFleetBoardMessages() {
        if (isLoadingBoard) return;
        if (!navigator.onLine) {
            if (statusTextEl) statusTextEl.textContent = '⚠️ 目前無網路連線';
            listEl.innerHTML = `
                <div class="text-center text-gray-400 py-10">
                    <i class="fa-solid fa-wifi text-2xl mb-2 text-red-400"></i>
                    <p class="text-xs font-extrabold text-gray-600">目前離線中，無法讀取車隊交流區</p>
                </div>`;
            return;
        }

        isLoadingBoard = true;
        refreshIcon?.classList.add('fa-spin');
        if (refreshBtn) refreshBtn.disabled = true;
        if (statusTextEl) statusTextEl.textContent = '⏳ 正在載入最新路況留言...';
        listEl.innerHTML = `
            <div class="text-center text-gray-400 py-10">
                <i class="fa-solid fa-circle-notch fa-spin text-2xl mb-2 text-sky-500"></i>
                <p class="text-xs font-extrabold text-gray-600">正在載入車隊交流區...</p>
            </div>`;

        try {
            const res = await fetchWithTimeout(`${BOARD_GAS_URL}?type=board`, {
                method: 'GET',
                cache: 'no-store',
                redirect: 'follow'
            }, BOARD_GET_TIMEOUT_MS);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const text = await res.text();
            const parsed = text ? JSON.parse(text) : {};
            if (parsed && parsed.ok === false) {
                throw new Error(parsed.error || parsed.message || '讀取失敗');
            }
            const rawMessages = Array.isArray(parsed?.messages)
                ? parsed.messages
                : (Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : []));
            const sorted = [...rawMessages].sort((a, b) => {
                const ta = Number(a?.createdAt || a?.timestamp || new Date(a?.time || 0).getTime() || 0);
                const tb = Number(b?.createdAt || b?.timestamp || new Date(b?.time || 0).getTime() || 0);
                return tb - ta;
            });
            if (statusTextEl) statusTextEl.textContent = `共 ${sorted.length} 則路況留言（零 Firebase 流量）`;
            renderBoardMessages(sorted);
        } catch (err) {
            console.error('讀取車隊交流區失敗:', err);
            if (statusTextEl) statusTextEl.textContent = '❌ 讀取失敗，請點擊重新整理';
            listEl.innerHTML = `
                <div class="text-center text-gray-400 py-10">
                    <i class="fa-solid fa-triangle-exclamation text-2xl mb-2 text-amber-500"></i>
                    <p class="text-xs font-extrabold text-gray-600">無法連線至車隊交流區</p>
                    <p class="text-[11px] text-gray-400 mt-1">請確認網路狀態後點擊右上角重新整理</p>
                </div>`;
        } finally {
            isLoadingBoard = false;
            refreshIcon?.classList.remove('fa-spin');
            if (refreshBtn) refreshBtn.disabled = false;
        }
    }

    async function postFleetBoardMessage() {
        if (isPostingBoard) return;
        const text = (messageInput?.value || '').trim();
        if (!text) {
            alert('請先輸入路況留言內容或點選上方快捷標籤！');
            messageInput?.focus();
            return;
        }
        if (!navigator.onLine) {
            alert('⚠️ 目前無網路連線，無法發送留言！');
            return;
        }

        const author = (authorInput?.value || '').trim() || getDefaultAuthorName() || '熱心隊員';
        const routeName = getCurrentActiveRouteName();
        const messageObj = {
            author,
            text,
            lat: lockedCoord ? lockedCoord.lat : null,
            lng: lockedCoord ? lockedCoord.lng : null,
            routeName
        };

        isPostingBoard = true;
        const origHtml = sendBtn ? sendBtn.innerHTML : '';
        if (sendBtn) {
            sendBtn.disabled = true;
            sendBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 發送中...';
        }

        try {
            const res = await fetchWithTimeout(BOARD_GAS_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                redirect: 'follow',
                body: JSON.stringify({
                    action: 'postMessage',
                    message: messageObj
                })
            }, BOARD_POST_TIMEOUT_MS);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const respText = await res.text();
            if (respText) {
                const parsed = JSON.parse(respText);
                if (parsed && parsed.ok === false) {
                    throw new Error(parsed.error || parsed.message || '發送失敗');
                }
            }

            if (messageInput) messageInput.value = '';
            lockedCoord = null;
            syncLockedCoordUI();
            if (typeof showNavAlert === 'function') {
                showNavAlert('💬', '已發布路況留言至車隊交流區！', 'bg-sky-600');
            }
            await fetchAndRenderFleetBoardMessages();
        } catch (err) {
            console.error('發送留言失敗:', err);
            alert('❌ 發送留言失敗（連線逾時或網路異常），請稍後再試！');
        } finally {
            isPostingBoard = false;
            if (sendBtn) {
                sendBtn.disabled = false;
                sendBtn.innerHTML = origHtml;
            }
        }
    }

    function openFleetBoardModal() {
        if (authorInput && !authorInput.value.trim()) {
            authorInput.value = getDefaultAuthorName();
        }
        const activeRoute = getCurrentActiveRouteName();
        if (routeBadgeEl) {
            if (activeRoute) {
                routeBadgeEl.textContent = `🛣️ ${activeRoute}`;
                routeBadgeEl.classList.remove('hidden');
            } else {
                routeBadgeEl.classList.add('hidden');
            }
        }
        syncLockedCoordUI();
        modal.classList.remove('hidden');
        fetchAndRenderFleetBoardMessages();
    }

    openBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        openFleetBoardModal();
    });
    collapsedOpenBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        openFleetBoardModal();
    });
    closeBtn?.addEventListener('click', () => {
        stopBoardVoiceInput(false);
        modal.classList.add('hidden');
    });
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            stopBoardVoiceInput(false);
            modal.classList.add('hidden');
        }
    });
    refreshBtn?.addEventListener('click', () => fetchAndRenderFleetBoardMessages());
    attachLocBtn?.addEventListener('click', captureCurrentLocationForBoard);
    relockLocBtn?.addEventListener('click', captureCurrentLocationForBoard);
    clearLocBtn?.addEventListener('click', () => {
        lockedCoord = null;
        syncLockedCoordUI();
    });
    voiceBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleBoardVoiceInput();
    });
    sendBtn?.addEventListener('click', () => {
        stopBoardVoiceInput(false);
        postFleetBoardMessage();
    });

    document.querySelectorAll('.board-quick-tag-btn').forEach((tagBtn) => {
        tagBtn.addEventListener('click', () => {
            const tagText = tagBtn.getAttribute('data-tag') || tagBtn.textContent.trim();
            if (!messageInput || !tagText) return;
            const cur = messageInput.value.trim();
            messageInput.value = cur ? `${cur} ${tagText}` : tagText;
            messageInput.focus();
        });
    });

    window.openFleetBoardModal = openFleetBoardModal;
    window.clearBoardTempMapMarker = clearBoardTempMapMarker;
})();
