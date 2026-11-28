// ==========================================
// [Module] src/photo-motion-box.js
// 獨立模組：黃色提醒照片 3D 半透明方塊轉向／倒車路徑動畫（純前端 Canvas + 輕量 motionBox 資料）
// - 職責：motionBox 資料正規化、3D 透視長方體與地面虛線軌跡繪製、Lightbox 循環播放與 rAF 生命週期管理、開發者 3D 動線編輯器
// ==========================================

(function initPhotoMotionBoxModule() {
    'use strict';

    const DEFAULT_PITCH = 32;
    const MIN_PITCH = 10;
    const MAX_PITCH = 75;
    const MIN_SCALE = 0.35;
    const MAX_SCALE = 2.2;
    const MAX_NODES = 24;
    const END_PAUSE_SEC = 0.55;
    const BASE_TRAVEL_UNITS_PER_SEC = 0.28; // 相對座標每秒移動速度

    // ==========================================
    // 1. 權限檢查與資料正規化（向下相容無 motionBox 之舊資料）
    // ==========================================
    function canEditMotionBox() {
        const isDev = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
        const canManage = (typeof canCurrentUserManageRoutes === 'function' && canCurrentUserManageRoutes());
        return Boolean(isDev || canManage);
    }

    function clamp(val, min, max, fallback) {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    }

    function normalizeAngleDeg(deg) {
        let a = Number(deg);
        if (!Number.isFinite(a)) return 0;
        a = ((a + 180) % 360 + 360) % 360 - 180;
        return Math.round(a);
    }

    function normalizeMotionBox(raw) {
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes)) return null;
        const pitch = Math.round(clamp(raw.pitch, MIN_PITCH, MAX_PITCH, DEFAULT_PITCH));
        const nodes = [];
        for (let i = 0; i < raw.nodes.length && nodes.length < MAX_NODES; i++) {
            const n = raw.nodes[i];
            if (!n || typeof n !== 'object') continue;
            const x = clamp(n.x, 0.02, 0.98, NaN);
            const y = clamp(n.y, 0.02, 0.98, NaN);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            nodes.push({
                x: Number(x.toFixed(4)),
                y: Number(y.toFixed(4)),
                yaw: normalizeAngleDeg(n.yaw),
                scale: Number(clamp(n.scale, MIN_SCALE, MAX_SCALE, 1.0).toFixed(2)),
                reverse: Boolean(n.reverse)
            });
        }
        if (nodes.length < 2) return null;
        return { pitch, nodes };
    }

    function isValidMotionBox(raw) {
        return Boolean(normalizeMotionBox(raw));
    }

    function cloneMotionBox(raw) {
        const norm = normalizeMotionBox(raw);
        if (!norm) return null;
        return {
            pitch: norm.pitch,
            nodes: norm.nodes.map(n => ({ ...n }))
        };
    }

    // ==========================================
    // 2. 3D 透視方塊與地面虛線軌跡 Canvas 繪製引擎
    // ==========================================
    function lerpAngleDeg(a, b, t) {
        let diff = ((b - a + 180) % 360 + 360) % 360 - 180;
        return a + diff * t;
    }

    function computePathTimeline(nodes) {
        const segLengths = [];
        let totalLen = 0;
        for (let i = 0; i < nodes.length - 1; i++) {
            const dx = nodes[i + 1].x - nodes[i].x;
            const dy = nodes[i + 1].y - nodes[i].y;
            const d = Math.max(0.04, Math.hypot(dx, dy));
            segLengths.push(d);
            totalLen += d;
        }
        const travelSec = Math.max(1.8, Math.min(8.5, totalLen / BASE_TRAVEL_UNITS_PER_SEC));
        return { segLengths, totalLen, travelSec, cycleSec: travelSec + END_PAUSE_SEC };
    }

    function sampleMotionStateAtTime(motionBox, elapsedSec) {
        const nodes = motionBox.nodes;
        const timeline = computePathTimeline(nodes);
        const tInCycle = elapsedSec % timeline.cycleSec;
        const progress = Math.min(1, tInCycle / timeline.travelSec);

        // 平滑緩入緩出（起訖柔和，中段等速感）
        const targetDist = progress * timeline.totalLen;
        let accum = 0;
        let segIdx = timeline.segLengths.length - 1;
        let localT = 1;
        for (let i = 0; i < timeline.segLengths.length; i++) {
            const len = timeline.segLengths[i];
            if (accum + len >= targetDist || i === timeline.segLengths.length - 1) {
                segIdx = i;
                localT = len > 0 ? Math.min(1, Math.max(0, (targetDist - accum) / len)) : 1;
                break;
            }
            accum += len;
        }

        const n0 = nodes[segIdx];
        const n1 = nodes[Math.min(nodes.length - 1, segIdx + 1)];
        return {
            x: n0.x + (n1.x - n0.x) * localT,
            y: n0.y + (n1.y - n0.y) * localT,
            yaw: lerpAngleDeg(n0.yaw, n1.yaw, localT),
            scale: n0.scale + (n1.scale - n0.scale) * localT,
            reverse: Boolean(n1.reverse),
            segIdx,
            progress
        };
    }

    // 繪製地面虛線軌跡（前進段藍色、倒車段橘色）
    function drawGroundTrajectory(ctx, w, h, nodes) {
        if (!Array.isArray(nodes) || nodes.length < 2) return;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const dashLen = Math.max(6, Math.round(Math.min(w, h) * 0.022));

        for (let i = 0; i < nodes.length - 1; i++) {
            const a = nodes[i];
            const b = nodes[i + 1];
            const ax = a.x * w, ay = a.y * h;
            const bx = b.x * w, by = b.y * h;
            const isRev = Boolean(b.reverse);

            // 深色描邊提升在亮色路面上的辨識度
            ctx.beginPath();
            ctx.setLineDash([dashLen, dashLen * 0.75]);
            ctx.lineWidth = Math.max(4, Math.min(w, h) * 0.014);
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();

            ctx.beginPath();
            ctx.setLineDash([dashLen, dashLen * 0.75]);
            ctx.lineWidth = Math.max(2.5, Math.min(w, h) * 0.0085);
            ctx.strokeStyle = isRev ? 'rgba(251, 146, 60, 0.95)' : 'rgba(96, 165, 250, 0.95)';
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();

            // 段中點方向小箭頭
            const mx = (ax + bx) * 0.5;
            const my = (ay + by) * 0.5;
            const ang = Math.atan2(by - ay, bx - ax);
            const arrowSz = Math.max(6, Math.min(w, h) * 0.018);
            ctx.save();
            ctx.setLineDash([]);
            ctx.translate(mx, my);
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.moveTo(arrowSz * 0.6, 0);
            ctx.lineTo(-arrowSz * 0.45, -arrowSz * 0.45);
            ctx.lineTo(-arrowSz * 0.45, arrowSz * 0.45);
            ctx.closePath();
            ctx.fillStyle = isRev ? '#fb923c' : '#60a5fa';
            ctx.fill();
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
        }

        // 起點與終點小圓點
        ctx.setLineDash([]);
        const dotR = Math.max(4, Math.min(w, h) * 0.011);
        const startPt = nodes[0];
        ctx.beginPath();
        ctx.arc(startPt.x * w, startPt.y * h, dotR, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        const endPt = nodes[nodes.length - 1];
        ctx.beginPath();
        ctx.arc(endPt.x * w, endPt.y * h, dotR, 0, Math.PI * 2);
        ctx.fillStyle = endPt.reverse ? '#f97316' : '#22c55e';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.restore();
    }

    // 繪製 3D 透視半透明長方體（含半透明面、邊框、醒目車頭方向標示）
    function drawPerspective3DBox(ctx, w, h, state, pitchDeg) {
        const cx = state.x * w;
        const cy = state.y * h;
        const baseUnit = Math.min(w, h) * 0.14 * state.scale;

        // 車身比例：寬 W、長 L（前方向為 -Y）、高 H（朝上為 +Z）
        const halfW = baseUnit * 0.34;
        const halfL = baseUnit * 0.62;
        const boxH = baseUnit * 0.42;

        const yawRad = (state.yaw * Math.PI) / 180;
        const pitchRad = (clamp(pitchDeg, MIN_PITCH, MAX_PITCH, DEFAULT_PITCH) * Math.PI) / 180;
        const cosY = Math.cos(yawRad);
        const sinY = Math.sin(yawRad);
        const sinP = Math.sin(pitchRad);
        const cosP = Math.cos(pitchRad);

        // 8 個頂點（局部座標：x 右、y 後、z 上；y = -halfL 為車頭）
        const localVerts = [
            [-halfW, -halfL, 0],     // 0: 底前左
            [ halfW, -halfL, 0],     // 1: 底前右
            [ halfW,  halfL, 0],     // 2: 底後右
            [-halfW,  halfL, 0],     // 3: 底後左
            [-halfW, -halfL, boxH],  // 4: 頂前左
            [ halfW, -halfL, boxH],  // 5: 頂前右
            [ halfW,  halfL, boxH],  // 6: 頂後右
            [-halfW,  halfL, boxH]   // 7: 頂後左
        ];

        const perspFocal = Math.max(w, h) * 1.15;
        const projected = localVerts.map(([lx, ly, lz]) => {
            // 繞 Z 軸旋轉（Yaw）
            const rx = lx * cosY - ly * sinY;
            const ry = lx * sinY + ly * cosY;
            // 俯視角投影（Pitch）：地面壓縮 sinP，高度抬升 cosP
            const depth = ry * cosP - lz * sinP;
            const persp = perspFocal / Math.max(perspFocal * 0.35, perspFocal - depth);
            const sx = cx + rx * persp;
            const sy = cy + (ry * sinP - lz * cosP) * persp;
            return { x: sx, y: sy, depth };
        });

        const isRev = Boolean(state.reverse);
        const faceFill = isRev ? 'rgba(249, 115, 22, 0.34)' : 'rgba(59, 130, 246, 0.32)';
        const roofFill = isRev ? 'rgba(251, 146, 60, 0.42)' : 'rgba(96, 165, 250, 0.40)';
        const frontFill = isRev ? 'rgba(253, 224, 71, 0.56)' : 'rgba(125, 211, 252, 0.58)';
        const edgeStroke = isRev ? 'rgba(254, 215, 170, 0.96)' : 'rgba(191, 219, 254, 0.96)';

        const faces = [
            { idx: [0, 1, 2, 3], color: 'rgba(15, 23, 42, 0.24)', isFront: false }, // 底面陰影
            { idx: [2, 3, 7, 6], color: faceFill, isFront: false },                // 後面
            { idx: [0, 3, 7, 4], color: faceFill, isFront: false },                // 左側面
            { idx: [1, 2, 6, 5], color: faceFill, isFront: false },                // 右側面
            { idx: [0, 1, 5, 4], color: frontFill, isFront: true },                // 車頭前面（高亮）
            { idx: [4, 5, 6, 7], color: roofFill, isFront: false }                 // 頂面
        ];

        // 依深度由遠到近繪製（Painter's Algorithm）
        faces.sort((fa, fb) => {
            const da = fa.idx.reduce((s, vi) => s + projected[vi].depth, 0) / fa.idx.length;
            const db = fb.idx.reduce((s, vi) => s + projected[vi].depth, 0) / fb.idx.length;
            return da - db;
        });

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        faces.forEach(f => {
            ctx.beginPath();
            f.idx.forEach((vi, k) => {
                const p = projected[vi];
                if (k === 0) ctx.moveTo(p.x, p.y);
                else ctx.lineTo(p.x, p.y);
            });
            ctx.closePath();
            ctx.fillStyle = f.color;
            ctx.fill();
            ctx.strokeStyle = edgeStroke;
            ctx.lineWidth = f.isFront ? 2.2 : 1.5;
            ctx.stroke();
        });

        // 在頂面與車頭前方繪製醒目「車頭方向箭頭」
        const projectLocal = (lx, ly, lz) => {
            const rx = lx * cosY - ly * sinY;
            const ry = lx * sinY + ly * cosY;
            const depth = ry * cosP - lz * sinP;
            const persp = perspFocal / Math.max(perspFocal * 0.35, perspFocal - depth);
            return {
                x: cx + rx * persp,
                y: cy + (ry * sinP - lz * cosP) * persp
            };
        };

        const tipTop = projectLocal(0, -halfL * 0.78, boxH + 1);
        const leftWing = projectLocal(-halfW * 0.56, -halfL * 0.15, boxH + 1);
        const rightWing = projectLocal(halfW * 0.56, -halfL * 0.15, boxH + 1);
        const tailMid = projectLocal(0, halfL * 0.45, boxH + 1);

        ctx.beginPath();
        ctx.moveTo(tipTop.x, tipTop.y);
        ctx.lineTo(leftWing.x, leftWing.y);
        ctx.lineTo(rightWing.x, rightWing.y);
        ctx.closePath();
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = isRev ? '#9a3412' : '#1e3a8a';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // 頂面中心軸短線（標示車身縱軸）
        ctx.beginPath();
        ctx.moveTo(tailMid.x, tailMid.y);
        ctx.lineTo((leftWing.x + rightWing.x) * 0.5, (leftWing.y + rightWing.y) * 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 車頭前方指示箭頭（在地面層往前伸出，直覺辨識車頭朝向）
        const noseBase = projectLocal(0, -halfL * 1.05, 0);
        const noseTip = projectLocal(0, -halfL * 1.48, 0);
        ctx.beginPath();
        ctx.moveTo(noseBase.x, noseBase.y);
        ctx.lineTo(noseTip.x, noseTip.y);
        ctx.strokeStyle = isRev ? '#fde047' : '#ffffff';
        ctx.lineWidth = 2.6;
        ctx.stroke();

        ctx.restore();
    }

    // ==========================================
    // 3. Lightbox 播放模式（自動循環播放、切背景／關閉即釋放 rAF）
    // ==========================================
    let lightboxState = null;

    function syncCanvasToImageRect(canvas, imgEl) {
        if (!canvas || !imgEl) return { w: 0, h: 0 };
        const rect = imgEl.getBoundingClientRect();
        const w = Math.max(0, Math.round(rect.width));
        const h = Math.max(0, Math.round(rect.height));
        if (w < 4 || h < 4) return { w: 0, h: 0 };
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const targetW = Math.round(w * dpr);
        const targetH = Math.round(h * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        return { w, h, dpr };
    }

    function unmountLightboxPlayer() {
        if (!lightboxState) return;
        const st = lightboxState;
        lightboxState = null;
        if (st.rafId !== null) {
            cancelAnimationFrame(st.rafId);
            st.rafId = null;
        }
        if (st.resizeObserver) {
            try { st.resizeObserver.disconnect(); } catch (_) {}
        }
        if (st.onResize) window.removeEventListener('resize', st.onResize);
        if (st.onImgLoad && st.imgEl) st.imgEl.removeEventListener('load', st.onImgLoad);
        if (st.canvas) {
            st.canvas.width = 0;
            st.canvas.height = 0;
            st.canvas.remove();
        }
        if (st.badgeEl) {
            st.badgeEl.remove();
        }
    }

    function mountLightboxPlayer(stageEl, imgEl, rawMotionBox) {
        unmountLightboxPlayer();
        const motionBox = normalizeMotionBox(rawMotionBox);
        if (!stageEl || !imgEl || !motionBox) return false;

        const canvas = document.createElement('canvas');
        canvas.id = 'photoLightboxMotionCanvas';
        canvas.className = 'absolute inset-0 pointer-events-none rounded-2xl';
        canvas.style.zIndex = '2';
        stageEl.appendChild(canvas);

        const badgeEl = document.createElement('div');
        badgeEl.id = 'photoLightboxMotionBadge';
        badgeEl.className = 'absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full text-xs font-black text-white shadow-lg border border-white/40 pointer-events-none select-none';
        badgeEl.style.zIndex = '3';
        badgeEl.style.background = 'rgba(37, 99, 235, 0.88)';
        badgeEl.textContent = '🔵 前進轉向';
        stageEl.appendChild(badgeEl);

        const st = {
            stageEl,
            imgEl,
            motionBox,
            canvas,
            ctx: canvas.getContext('2d'),
            badgeEl,
            rafId: null,
            startTs: performance.now(),
            lastReverse: null,
            resizeObserver: null,
            onResize: null,
            onImgLoad: null
        };
        lightboxState = st;

        const renderFrame = (nowTs) => {
            if (lightboxState !== st) return;
            if (document.visibilityState === 'hidden') {
                st.rafId = null;
                return;
            }
            const dims = syncCanvasToImageRect(st.canvas, st.imgEl);
            if (dims.w > 0 && dims.h > 0 && st.ctx) {
                const ctx = st.ctx;
                ctx.save();
                ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
                ctx.clearRect(0, 0, dims.w, dims.h);

                drawGroundTrajectory(ctx, dims.w, dims.h, st.motionBox.nodes);
                const elapsedSec = Math.max(0, (nowTs - st.startTs) / 1000);
                const sample = sampleMotionStateAtTime(st.motionBox, elapsedSec);
                drawPerspective3DBox(ctx, dims.w, dims.h, sample, st.motionBox.pitch);
                ctx.restore();

                if (st.lastReverse !== sample.reverse) {
                    st.lastReverse = sample.reverse;
                    st.badgeEl.style.background = sample.reverse
                        ? 'rgba(234, 88, 12, 0.92)'
                        : 'rgba(37, 99, 235, 0.88)';
                    st.badgeEl.textContent = sample.reverse ? '🟠 倒車方向' : '🔵 前進轉向';
                }
            }
            st.rafId = requestAnimationFrame(renderFrame);
        };

        const ensureRunning = () => {
            if (lightboxState === st && st.rafId === null && document.visibilityState !== 'hidden') {
                st.rafId = requestAnimationFrame(renderFrame);
            }
        };

        st.onResize = () => syncCanvasToImageRect(st.canvas, st.imgEl);
        st.onImgLoad = () => {
            syncCanvasToImageRect(st.canvas, st.imgEl);
            ensureRunning();
        };
        window.addEventListener('resize', st.onResize);
        imgEl.addEventListener('load', st.onImgLoad);

        if (typeof ResizeObserver === 'function') {
            st.resizeObserver = new ResizeObserver(() => syncCanvasToImageRect(st.canvas, st.imgEl));
            st.resizeObserver.observe(imgEl);
        }

        ensureRunning();
        return true;
    }

    document.addEventListener('visibilitychange', () => {
        if (!lightboxState) return;
        if (document.visibilityState === 'hidden') {
            if (lightboxState.rafId !== null) {
                cancelAnimationFrame(lightboxState.rafId);
                lightboxState.rafId = null;
            }
        } else if (lightboxState.rafId === null) {
            lightboxState.startTs = performance.now();
            const st = lightboxState;
            const tick = (ts) => {
                if (lightboxState !== st || document.visibilityState === 'hidden') return;
                const dims = syncCanvasToImageRect(st.canvas, st.imgEl);
                if (dims.w > 0 && dims.h > 0 && st.ctx) {
                    const ctx = st.ctx;
                    ctx.save();
                    ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
                    ctx.clearRect(0, 0, dims.w, dims.h);
                    drawGroundTrajectory(ctx, dims.w, dims.h, st.motionBox.nodes);
                    const sample = sampleMotionStateAtTime(st.motionBox, Math.max(0, (ts - st.startTs) / 1000));
                    drawPerspective3DBox(ctx, dims.w, dims.h, sample, st.motionBox.pitch);
                    ctx.restore();
                }
                st.rafId = requestAnimationFrame(tick);
            };
            st.rafId = requestAnimationFrame(tick);
        }
    });

    // ==========================================
    // 4. 開發者／管理權限專屬：3D 動線編輯器彈窗（支援點擊加點、防捲動拖曳節點、滑桿微調與即時預覽）
    // ==========================================
    let editorModalEl = null;
    let editorState = null;

    function closeEditorModal() {
        if (editorState) {
            if (editorState.previewRafId !== null) {
                cancelAnimationFrame(editorState.previewRafId);
                editorState.previewRafId = null;
            }
            if (editorState.resizeObserver) {
                try { editorState.resizeObserver.disconnect(); } catch (_) {}
            }
            if (editorState.canvas) {
                editorState.canvas.width = 0;
                editorState.canvas.height = 0;
            }
            editorState = null;
        }
        if (editorModalEl) {
            editorModalEl.classList.add('hidden');
        }
    }

    function openEditorModal(photoDataUrl, initialMotionBox, onSave) {
        if (!canEditMotionBox() || !photoDataUrl) return;
        closeEditorModal();

        const initNorm = cloneMotionBox(initialMotionBox);
        const pitchInit = initNorm ? initNorm.pitch : DEFAULT_PITCH;
        const nodesInit = initNorm ? initNorm.nodes : [];

        if (!editorModalEl) {
            editorModalEl = document.createElement('div');
            editorModalEl.id = 'photoMotionBoxEditorModal';
            editorModalEl.className = 'hidden fixed inset-0 bg-slate-950/95 flex flex-col p-2.5 sm:p-4 pointer-events-auto select-none';
            editorModalEl.style.zIndex = '100010';
            editorModalEl.innerHTML = `
                <div class="flex items-center justify-between gap-2 mb-2 flex-shrink-0">
                    <div class="min-w-0">
                        <h3 class="text-sm sm:text-base font-black text-white flex items-center gap-1.5">
                            <span>🧊</span> 3D 動線編輯器
                        </h3>
                        <p id="mbEditorHint" class="text-[10.5px] font-bold text-slate-300 truncate">點擊照片加點，按住節點拖曳微調（至少 2 點即可播放）</p>
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0">
                        <button type="button" id="mbBtnPreviewToggle" class="px-2.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black active:scale-95">▶ 預覽</button>
                        <button type="button" id="mbBtnClose" class="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center active:scale-90"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                </div>

                <div class="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
                    <div id="mbEditorStage" class="relative inline-flex items-center justify-center max-w-full max-h-full" style="touch-action: none;">
                        <img id="mbEditorImg" src="" alt="3D 動線底圖" class="max-w-full max-h-[52vh] sm:max-h-[58vh] object-contain rounded-xl border border-white/25 pointer-events-none select-none" draggable="false">
                        <canvas id="mbEditorCanvas" class="absolute inset-0 rounded-xl cursor-crosshair" style="touch-action: none; z-index: 2;"></canvas>
                    </div>
                </div>

                <div class="mt-2 bg-slate-900 border border-slate-700 rounded-2xl p-3 flex flex-col gap-2 flex-shrink-0 text-white">
                    <div class="flex items-center justify-between gap-2">
                        <span id="mbSelectedNodeBadge" class="text-xs font-black text-amber-300">尚未選取節點</span>
                        <div class="flex items-center gap-1">
                            <button type="button" id="mbBtnDirForward" class="px-2.5 py-1 rounded-lg text-[11px] font-black border bg-blue-600 text-white border-blue-400 active:scale-95">🔵 前進</button>
                            <button type="button" id="mbBtnDirReverse" class="px-2.5 py-1 rounded-lg text-[11px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95">🟠 倒車</button>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-bold">
                        <label class="flex items-center gap-2">
                            <span class="w-16 flex-shrink-0 text-slate-300">車頭 <span id="mbYawVal" class="text-sky-300 font-black">0°</span></span>
                            <input id="mbYawSlider" type="range" min="-180" max="180" step="5" value="0" class="flex-1 accent-sky-500">
                        </label>
                        <label class="flex items-center gap-2">
                            <span class="w-16 flex-shrink-0 text-slate-300">縮放 <span id="mbScaleVal" class="text-emerald-300 font-black">1.0x</span></span>
                            <input id="mbScaleSlider" type="range" min="0.4" max="2.0" step="0.05" value="1.0" class="flex-1 accent-emerald-500">
                        </label>
                        <label class="flex items-center gap-2">
                            <span class="w-16 flex-shrink-0 text-slate-300">俯視 <span id="mbPitchVal" class="text-amber-300 font-black">32°</span></span>
                            <input id="mbPitchSlider" type="range" min="15" max="70" step="1" value="32" class="flex-1 accent-amber-500">
                        </label>
                    </div>

                    <div class="grid grid-cols-3 gap-2 pt-0.5">
                        <button type="button" id="mbBtnUndoNode" class="py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs font-extrabold active:scale-95">↩️ 復原一點</button>
                        <button type="button" id="mbBtnClearNodes" class="py-2 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-700 text-rose-200 text-xs font-extrabold active:scale-95">🗑️ 清除</button>
                        <button type="button" id="mbBtnSave" class="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-md active:scale-95">✅ 套用動線</button>
                    </div>
                </div>
            `;
            document.body.appendChild(editorModalEl);
        }

        const imgEl = editorModalEl.querySelector('#mbEditorImg');
        const canvas = editorModalEl.querySelector('#mbEditorCanvas');
        const ctx = canvas.getContext('2d');
        const yawSlider = editorModalEl.querySelector('#mbYawSlider');
        const scaleSlider = editorModalEl.querySelector('#mbScaleSlider');
        const pitchSlider = editorModalEl.querySelector('#mbPitchSlider');
        const yawValEl = editorModalEl.querySelector('#mbYawVal');
        const scaleValEl = editorModalEl.querySelector('#mbScaleVal');
        const pitchValEl = editorModalEl.querySelector('#mbPitchVal');
        const badgeEl = editorModalEl.querySelector('#mbSelectedNodeBadge');
        const btnFwd = editorModalEl.querySelector('#mbBtnDirForward');
        const btnRev = editorModalEl.querySelector('#mbBtnDirReverse');
        const btnPreview = editorModalEl.querySelector('#mbBtnPreviewToggle');

        const st = {
            pitch: pitchInit,
            nodes: nodesInit,
            selectedIdx: nodesInit.length > 0 ? nodesInit.length - 1 : -1,
            draggingIdx: -1,
            activePointerId: null,
            isPreviewing: false,
            previewRafId: null,
            previewStartTs: 0,
            canvas,
            ctx,
            imgEl,
            resizeObserver: null,
            onSave
        };
        editorState = st;

        const syncControlsUI = () => {
            pitchSlider.value = String(st.pitch);
            pitchValEl.textContent = `${st.pitch}°`;
            const node = (st.selectedIdx >= 0 && st.selectedIdx < st.nodes.length) ? st.nodes[st.selectedIdx] : null;
            if (!node) {
                badgeEl.textContent = st.nodes.length === 0
                    ? '點擊照片建立第 1 個節點'
                    : `共 ${st.nodes.length} 個節點（點擊可選取）`;
                yawSlider.disabled = true;
                scaleSlider.disabled = true;
                btnFwd.disabled = true;
                btnRev.disabled = true;
            } else {
                badgeEl.textContent = `節點 #${st.selectedIdx + 1} / ${st.nodes.length}${node.reverse ? '（倒車）' : '（前進）'}`;
                yawSlider.disabled = false;
                scaleSlider.disabled = false;
                btnFwd.disabled = false;
                btnRev.disabled = false;
                yawSlider.value = String(node.yaw);
                yawValEl.textContent = `${node.yaw}°`;
                scaleSlider.value = String(node.scale);
                scaleValEl.textContent = `${node.scale.toFixed(2)}x`;
                btnFwd.className = !node.reverse
                    ? 'px-2.5 py-1 rounded-lg text-[11px] font-black border bg-blue-600 text-white border-blue-400 active:scale-95'
                    : 'px-2.5 py-1 rounded-lg text-[11px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95';
                btnRev.className = node.reverse
                    ? 'px-2.5 py-1 rounded-lg text-[11px] font-black border bg-orange-600 text-white border-orange-400 active:scale-95'
                    : 'px-2.5 py-1 rounded-lg text-[11px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95';
            }
            btnPreview.textContent = st.isPreviewing ? '⏹ 停止預覽' : '▶ 預覽';
            btnPreview.className = st.isPreviewing
                ? 'px-2.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black active:scale-95'
                : 'px-2.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black active:scale-95';
        };

        const renderEditorCanvas = (previewSample = null) => {
            if (editorState !== st) return;
            const dims = syncCanvasToImageRect(canvas, imgEl);
            if (dims.w <= 0 || dims.h <= 0 || !ctx) return;

            ctx.save();
            ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
            ctx.clearRect(0, 0, dims.w, dims.h);

            if (st.nodes.length >= 2) {
                drawGroundTrajectory(ctx, dims.w, dims.h, st.nodes);
            }

            if (previewSample) {
                drawPerspective3DBox(ctx, dims.w, dims.h, previewSample, st.pitch);
            } else if (st.selectedIdx >= 0 && st.selectedIdx < st.nodes.length) {
                drawPerspective3DBox(ctx, dims.w, dims.h, st.nodes[st.selectedIdx], st.pitch);
            }

            // 編輯模式下繪製節點控制把手（預覽時隱藏以便檢視乾淨動畫）
            if (!previewSample) {
                st.nodes.forEach((n, idx) => {
                    const px = n.x * dims.w;
                    const py = n.y * dims.h;
                    const isSel = idx === st.selectedIdx;
                    ctx.beginPath();
                    ctx.arc(px, py, isSel ? 12 : 9, 0, Math.PI * 2);
                    ctx.fillStyle = n.reverse ? '#ea580c' : '#2563eb';
                    ctx.fill();
                    ctx.lineWidth = isSel ? 3 : 2;
                    ctx.strokeStyle = isSel ? '#fde047' : '#ffffff';
                    ctx.stroke();

                    ctx.fillStyle = '#ffffff';
                    ctx.font = 'bold 10px sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(String(idx + 1), px, py + 0.5);
                });
            }
            ctx.restore();
        };

        const stopPreview = () => {
            st.isPreviewing = false;
            if (st.previewRafId !== null) {
                cancelAnimationFrame(st.previewRafId);
                st.previewRafId = null;
            }
            syncControlsUI();
            renderEditorCanvas(null);
        };

        const startPreview = () => {
            if (st.nodes.length < 2) {
                alert('請先在照片上點擊建立至少 2 個節點才能預覽動畫！');
                return;
            }
            st.isPreviewing = true;
            st.previewStartTs = performance.now();
            syncControlsUI();
            const mb = { pitch: st.pitch, nodes: st.nodes };
            const loop = (ts) => {
                if (editorState !== st || !st.isPreviewing) return;
                const sample = sampleMotionStateAtTime(mb, Math.max(0, (ts - st.previewStartTs) / 1000));
                renderEditorCanvas(sample);
                st.previewRafId = requestAnimationFrame(loop);
            };
            st.previewRafId = requestAnimationFrame(loop);
        };

        // 指標／觸控事件（touch-action: none + preventDefault，避免手機拖曳節點時捲動彈窗或背景頁）
        const getRelativeCoords = (clientX, clientY) => {
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            return {
                x: clamp((clientX - rect.left) / rect.width, 0.02, 0.98, 0.5),
                y: clamp((clientY - rect.top) / rect.height, 0.02, 0.98, 0.5),
                rectW: rect.width,
                rectH: rect.height
            };
        };

        const findHitNodeIndex = (rx, ry, rectW, rectH) => {
            const px = rx * rectW;
            const py = ry * rectH;
            let bestIdx = -1;
            let bestDist = 26; // 手指友善 26px 命中半徑
            for (let i = st.nodes.length - 1; i >= 0; i--) {
                const d = Math.hypot(st.nodes[i].x * rectW - px, st.nodes[i].y * rectH - py);
                if (d < bestDist) {
                    bestDist = d;
                    bestIdx = i;
                }
            }
            return bestIdx;
        };

        // 阻擋原生觸控捲動
        canvas.ontouchstart = (e) => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
        canvas.ontouchmove = (e) => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };

        canvas.onpointerdown = (e) => {
            if (editorState !== st) return;
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
            if (st.isPreviewing) stopPreview();

            const pos = getRelativeCoords(e.clientX, e.clientY);
            if (!pos) return;
            const hitIdx = findHitNodeIndex(pos.x, pos.y, pos.rectW, pos.rectH);
            if (hitIdx >= 0) {
                st.selectedIdx = hitIdx;
                st.draggingIdx = hitIdx;
            } else if (st.nodes.length < MAX_NODES) {
                const prev = st.nodes.length > 0 ? st.nodes[st.nodes.length - 1] : null;
                let autoYaw = 0;
                if (prev) {
                    const dx = (pos.x - prev.x) * pos.rectW;
                    const dy = (pos.y - prev.y) * pos.rectH;
                    // 車頭朝向 -Y 為 0°
                    autoYaw = normalizeAngleDeg((Math.atan2(dx, -dy) * 180) / Math.PI);
                }
                const newNode = {
                    x: Number(pos.x.toFixed(4)),
                    y: Number(pos.y.toFixed(4)),
                    yaw: autoYaw,
                    scale: prev ? prev.scale : 1.0,
                    reverse: prev ? prev.reverse : false
                };
                st.nodes.push(newNode);
                st.selectedIdx = st.nodes.length - 1;
                st.draggingIdx = st.selectedIdx;
            }
            st.activePointerId = e.pointerId;
            try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
            syncControlsUI();
            renderEditorCanvas(null);
        };

        canvas.onpointermove = (e) => {
            if (editorState !== st || st.draggingIdx < 0 || e.pointerId !== st.activePointerId) return;
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
            const pos = getRelativeCoords(e.clientX, e.clientY);
            if (!pos) return;
            const node = st.nodes[st.draggingIdx];
            if (!node) return;
            node.x = Number(pos.x.toFixed(4));
            node.y = Number(pos.y.toFixed(4));
            renderEditorCanvas(null);
        };

        const endDrag = (e) => {
            if (editorState !== st) return;
            if (e && st.activePointerId !== null && e.pointerId !== st.activePointerId) return;
            st.draggingIdx = -1;
            st.activePointerId = null;
        };
        canvas.onpointerup = endDrag;
        canvas.onpointercancel = endDrag;

        yawSlider.oninput = () => {
            if (editorState !== st || st.selectedIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            st.nodes[st.selectedIdx].yaw = normalizeAngleDeg(yawSlider.value);
            yawValEl.textContent = `${st.nodes[st.selectedIdx].yaw}°`;
            renderEditorCanvas(null);
        };
        scaleSlider.oninput = () => {
            if (editorState !== st || st.selectedIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            st.nodes[st.selectedIdx].scale = Number(clamp(scaleSlider.value, MIN_SCALE, MAX_SCALE, 1.0).toFixed(2));
            scaleValEl.textContent = `${st.nodes[st.selectedIdx].scale.toFixed(2)}x`;
            renderEditorCanvas(null);
        };
        pitchSlider.oninput = () => {
            if (editorState !== st) return;
            if (st.isPreviewing) stopPreview();
            st.pitch = Math.round(clamp(pitchSlider.value, MIN_PITCH, MAX_PITCH, DEFAULT_PITCH));
            pitchValEl.textContent = `${st.pitch}°`;
            renderEditorCanvas(null);
        };

        btnFwd.onclick = () => {
            if (editorState !== st || st.selectedIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            st.nodes[st.selectedIdx].reverse = false;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        btnRev.onclick = () => {
            if (editorState !== st || st.selectedIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            st.nodes[st.selectedIdx].reverse = true;
            syncControlsUI();
            renderEditorCanvas(null);
        };

        btnPreview.onclick = () => {
            if (st.isPreviewing) stopPreview();
            else startPreview();
        };
        editorModalEl.querySelector('#mbBtnClose').onclick = () => closeEditorModal();
        editorModalEl.querySelector('#mbBtnUndoNode').onclick = () => {
            if (st.isPreviewing) stopPreview();
            if (st.nodes.length > 0) {
                st.nodes.pop();
                st.selectedIdx = st.nodes.length - 1;
                syncControlsUI();
                renderEditorCanvas(null);
            }
        };
        editorModalEl.querySelector('#mbBtnClearNodes').onclick = () => {
            if (st.isPreviewing) stopPreview();
            st.nodes = [];
            st.selectedIdx = -1;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        editorModalEl.querySelector('#mbBtnSave').onclick = () => {
            const cb = st.onSave;
            const result = normalizeMotionBox({ pitch: st.pitch, nodes: st.nodes });
            closeEditorModal();
            if (typeof cb === 'function') cb(result);
        };

        imgEl.onload = () => renderEditorCanvas(null);
        imgEl.src = photoDataUrl;
        if (typeof ResizeObserver === 'function') {
            st.resizeObserver = new ResizeObserver(() => {
                if (!st.isPreviewing) renderEditorCanvas(null);
            });
            st.resizeObserver.observe(imgEl);
        }

        editorModalEl.classList.remove('hidden');
        syncControlsUI();
        setTimeout(() => renderEditorCanvas(null), 60);
    }

    window.PhotoMotionBox = {
        canEdit: canEditMotionBox,
        normalize: normalizeMotionBox,
        isValid: isValidMotionBox,
        clone: cloneMotionBox,
        mountLightboxPlayer,
        unmountLightboxPlayer,
        openEditorModal,
        closeEditorModal
    };
})();
