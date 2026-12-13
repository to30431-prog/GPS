// ==========================================
// [Module] src/photo-motion-box.js
// 獨立模組：黃色提醒照片 3D 半透明方塊轉向／倒車路徑動畫（純前端 Canvas + 輕量 motionBox 資料）
// - 職責：motionBox 單／雙車資料正規化、每車獨立色彩之 3D 透視長方體與地面虛線軌跡繪製、
//         Lightbox 雙車同步循環播放與 rAF 生命週期管理、開發者 3D 動線編輯器
// ==========================================

(function initPhotoMotionBoxModule() {
    'use strict';

    const DEFAULT_PITCH = 32;
    const MIN_PITCH = 10;
    const MAX_PITCH = 75;
    const MIN_SCALE = 0.35;
    const MAX_SCALE = 2.2;
    const MIN_START_DELAY = 0;
    const MAX_START_DELAY = 0.8;
    const MIN_NODE_WAIT_SEC = 0;
    const MAX_NODE_WAIT_SEC = 8;
    const MAX_NODES = 24;
    const MAX_VEHICLES = 2;
    const END_PAUSE_SEC = 0.55;
    const BASE_TRAVEL_UNITS_PER_SEC = 0.28; // 相對座標每秒固定移動速度
    const MIN_SEG_TRAVEL_SEC = 0.5;
    const MAX_SEG_TRAVEL_SEC = 2.4;
    const ARRIVAL_AUTOPLAY_STORAGE_KEY = 'yingge_motion_box_arrival_autoplay_v1';

    const START_DELAY_PRESETS = [
        { label: '不等', val: 0 },
        { label: '25%', val: 0.25 },
        { label: '50%', val: 0.5 },
        { label: '70%', val: 0.7 }
    ];

    const NODE_WAIT_PRESETS = [
        { label: '0秒', val: 0 },
        { label: '1秒', val: 1 },
        { label: '2秒', val: 2 },
        { label: '4秒', val: 4 },
        { label: '6秒', val: 6 }
    ];

    const DEFAULT_VEHICLE_COLORS = ['#3b82f6', '#eab308']; // 車 1 預設藍、車 2 預設黃
    const DEFAULT_VEHICLE_SHAPE = 'truck'; // 預設立體貨車造型（相容舊版 'box' 長方體）
    const COLOR_PRESETS = [
        { name: '藍', hex: '#3b82f6' },
        { name: '黃', hex: '#eab308' },
        { name: '綠', hex: '#22c55e' },
        { name: '紫', hex: '#a855f7' },
        { name: '粉', hex: '#ec4899' },
        { name: '青', hex: '#06b6d4' }
    ];

    // ==========================================
    // 1. 權限檢查、色彩工具與單／雙車資料正規化（向下相容舊資料）
    // ==========================================
    function canEditMotionBox() {
        const isDev = (typeof localUserPermissionRole !== 'undefined' && localUserPermissionRole === 'developer');
        const canManage = (typeof canCurrentUserEditRoutes === 'function' && canCurrentUserEditRoutes()) ||
            (typeof canCurrentUserManageRoutes === 'function' && canCurrentUserManageRoutes());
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

    function normalizeStartDelay(val) {
        return Number(clamp(val, MIN_START_DELAY, MAX_START_DELAY, 0).toFixed(2));
    }

    function normalizeWaitSec(val) {
        return Number(clamp(val, MIN_NODE_WAIT_SEC, MAX_NODE_WAIT_SEC, 0).toFixed(1));
    }

    function normalizeVehicleShape(raw) {
        return raw === 'box' ? 'box' : DEFAULT_VEHICLE_SHAPE;
    }

    function isArrivalAutoPlayEnabled() {
        try {
            return localStorage.getItem(ARRIVAL_AUTOPLAY_STORAGE_KEY) !== 'false';
        } catch (_) {
            return true;
        }
    }

    function setArrivalAutoPlayEnabled(enabled) {
        const nextVal = Boolean(enabled);
        try {
            localStorage.setItem(ARRIVAL_AUTOPLAY_STORAGE_KEY, nextVal ? 'true' : 'false');
        } catch (_) {}
        if (!nextVal) {
            closeArrivalAutoPlay();
        }
        if (typeof renderMapLayerMenuOptions === 'function') {
            renderMapLayerMenuOptions();
        }
        return nextVal;
    }

    function toggleArrivalAutoPlay() {
        return setArrivalAutoPlayEnabled(!isArrivalAutoPlayEnabled());
    }

    function normalizeHexColor(raw, fallback = DEFAULT_VEHICLE_COLORS[0]) {
        if (typeof raw !== 'string') return fallback;
        const s = raw.trim();
        if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
        if (/^#[0-9a-fA-F]{3}$/.test(s)) {
            return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
        }
        return fallback;
    }

    function hexToRgb(hex) {
        const clean = normalizeHexColor(hex, DEFAULT_VEHICLE_COLORS[0]).slice(1);
        return {
            r: parseInt(clean.slice(0, 2), 16),
            g: parseInt(clean.slice(2, 4), 16),
            b: parseInt(clean.slice(4, 6), 16)
        };
    }

    function mixRgb(rgb, targetR, targetG, targetB, ratio) {
        const t = clamp(ratio, 0, 1, 0);
        return {
            r: Math.round(rgb.r + (targetR - rgb.r) * t),
            g: Math.round(rgb.g + (targetG - rgb.g) * t),
            b: Math.round(rgb.b + (targetB - rgb.b) * t)
        };
    }

    function rgbaStr(rgb, alpha) {
        return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Number(clamp(alpha, 0, 1, 1).toFixed(3))})`;
    }

    function normalizeNodesArray(rawNodes) {
        if (!Array.isArray(rawNodes)) return [];
        const nodes = [];
        for (let i = 0; i < rawNodes.length && nodes.length < MAX_NODES; i++) {
            const n = rawNodes[i];
            if (!n || typeof n !== 'object') continue;
            const x = clamp(n.x, 0.02, 0.98, NaN);
            const y = clamp(n.y, 0.02, 0.98, NaN);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            nodes.push({
                x: Number(x.toFixed(4)),
                y: Number(y.toFixed(4)),
                yaw: normalizeAngleDeg(n.yaw),
                scale: Number(clamp(n.scale, MIN_SCALE, MAX_SCALE, 1.0).toFixed(2)),
                reverse: Boolean(n.reverse),
                waitSec: normalizeWaitSec(n.waitSec !== undefined ? n.waitSec : n.wait),
                hidden: Boolean(n.hidden)
            });
        }
        return nodes;
    }

    function normalizeMotionBox(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const pitch = Math.round(clamp(raw.pitch, MIN_PITCH, MAX_PITCH, DEFAULT_PITCH));
        const validVehicles = [];

        if (Array.isArray(raw.vehicles) && raw.vehicles.length > 0) {
            for (let i = 0; i < raw.vehicles.length && validVehicles.length < MAX_VEHICLES; i++) {
                const v = raw.vehicles[i];
                if (!v || typeof v !== 'object') continue;
                const nodes = normalizeNodesArray(v.nodes);
                if (nodes.length < 1) continue;
                const slotIdx = validVehicles.length;
                validVehicles.push({
                    id: (typeof v.id === 'string' && v.id.trim()) ? v.id.trim().slice(0, 16) : `v${slotIdx + 1}`,
                    label: (typeof v.label === 'string' && v.label.trim()) ? v.label.trim().slice(0, 12) : `車 ${slotIdx + 1}`,
                    color: normalizeHexColor(v.color, DEFAULT_VEHICLE_COLORS[slotIdx] || DEFAULT_VEHICLE_COLORS[0]),
                    shape: normalizeVehicleShape(v.shape),
                    startDelay: normalizeStartDelay(v.startDelay !== undefined ? v.startDelay : v.waitRatio),
                    nodes
                });
            }
        } else if (Array.isArray(raw.nodes)) {
            // 向下相容舊版單車結構（僅有 pitch + nodes）
            const nodes = normalizeNodesArray(raw.nodes);
            if (nodes.length >= 1) {
                validVehicles.push({
                    id: 'v1',
                    label: '車 1',
                    color: normalizeHexColor(raw.color, DEFAULT_VEHICLE_COLORS[0]),
                    shape: normalizeVehicleShape(raw.shape),
                    startDelay: normalizeStartDelay(raw.startDelay !== undefined ? raw.startDelay : raw.waitRatio),
                    nodes
                });
            }
        }

        if (validVehicles.length === 0) return null;
        return {
            pitch,
            nodes: validVehicles[0].nodes, // 保留頂層 nodes 供舊讀取端向下相容
            vehicles: validVehicles
        };
    }

    function isValidMotionBox(raw) {
        return Boolean(normalizeMotionBox(raw));
    }

    function cloneMotionBox(raw) {
        const norm = normalizeMotionBox(raw);
        if (!norm) return null;
        const vehicles = norm.vehicles.map(v => ({
            id: v.id,
            label: v.label,
            color: v.color,
            shape: normalizeVehicleShape(v.shape),
            startDelay: normalizeStartDelay(v.startDelay),
            nodes: v.nodes.map(n => ({ ...n }))
        }));
        return {
            pitch: norm.pitch,
            nodes: vehicles[0].nodes,
            vehicles
        };
    }

    function getSummaryText(raw) {
        const norm = normalizeMotionBox(raw);
        if (!norm) return '';
        const vehCount = norm.vehicles.length;
        const totalNodes = norm.vehicles.reduce((sum, v) => sum + v.nodes.length, 0);
        return `已設 ${vehCount} 車・${totalNodes} 點`;
    }

    // ==========================================
    // 2. 3D 透視方塊與地面虛線軌跡 Canvas 繪製引擎（支援雙車同步與獨立配色）
    // ==========================================
    function lerpAngleDeg(a, b, t) {
        let diff = ((b - a + 180) % 360 + 360) % 360 - 180;
        return a + diff * t;
    }

    // 計算單台車「獨立真實秒數時間表」（不受另一台車或自身等待影響移動速度）
    function computePathTimeline(nodes, legacyStartDelay = 0) {
        const segLengths = [];
        const segDurations = [];
        let totalLen = 0;
        let moveSec = 0;
        for (let i = 0; i < nodes.length - 1; i++) {
            const dx = nodes[i + 1].x - nodes[i].x;
            const dy = nodes[i + 1].y - nodes[i].y;
            const d = Math.max(0.04, Math.hypot(dx, dy));
            const segSec = Math.max(MIN_SEG_TRAVEL_SEC, Math.min(MAX_SEG_TRAVEL_SEC, d / BASE_TRAVEL_UNITS_PER_SEC));
            segLengths.push(d);
            segDurations.push(segSec);
            totalLen += d;
            moveSec += segSec;
        }

        // 向下相容舊版 startDelay（0~0.8）：換算為起點額外初始等待秒數
        const normDelay = normalizeStartDelay(legacyStartDelay);
        const initialDelaySec = normDelay > 0
            ? Number(Math.min(MAX_NODE_WAIT_SEC, (Math.max(1.0, moveSec) * normDelay) / Math.max(0.2, 1 - normDelay)).toFixed(2))
            : 0;

        const phases = [];
        let totalWaitSec = 0;
        for (let k = 0; k < nodes.length; k++) {
            const nodeWait = normalizeWaitSec(nodes[k]?.waitSec);
            const effectiveWait = (k === 0) ? (initialDelaySec + nodeWait) : nodeWait;
            if (effectiveWait > 0) {
                phases.push({ type: 'wait', nodeIdx: k, duration: effectiveWait });
                totalWaitSec += effectiveWait;
            }
            if (k < nodes.length - 1) {
                phases.push({ type: 'move', segIdx: k, duration: segDurations[k] });
            }
        }
        const carTotalSec = moveSec + totalWaitSec;
        return {
            segLengths,
            segDurations,
            totalLen,
            moveSec,
            initialDelaySec,
            totalWaitSec,
            carTotalSec,
            travelSec: carTotalSec,
            activeSec: carTotalSec,
            phases,
            cycleSec: carTotalSec + END_PAUSE_SEC
        };
    }

    // 整輪總週期 loopTotalSec = max(各車獨立 carTotalSec)，加上結尾緩衝後統一重頭循環（支援 1 個點原地停靠車）
    function computeSharedCycleDuration(vehicles) {
        let loopTotalSec = 0.5;
        for (let i = 0; i < vehicles.length; i++) {
            const v = vehicles[i];
            if (!v || !Array.isArray(v.nodes) || v.nodes.length < 1) continue;
            const tl = computePathTimeline(v.nodes, v.startDelay);
            if (tl.carTotalSec > loopTotalSec) loopTotalSec = tl.carTotalSec;
        }
        return {
            loopTotalSec,
            travelSec: loopTotalSec,
            cycleSec: loopTotalSec + END_PAUSE_SEC
        };
    }

    // 依真實秒數（localElapsedSec）取樣單台車狀態：單點車原地駐留，早跑完的車停在最後節點（若最後節點為 hidden 則隱藏）
    function sampleVehicleStateAtElapsedSec(nodes, localElapsedSec, legacyStartDelay = 0) {
        const timeline = computePathTimeline(nodes, legacyStartDelay);
        const tSec = Math.max(0, Number(localElapsedSec) || 0);
        const lastIdx = nodes.length - 1;
        const lastNode = nodes[lastIdx];
        const isStationary = (nodes.length === 1);

        if (tSec >= timeline.carTotalSec) {
            return {
                x: lastNode.x,
                y: lastNode.y,
                yaw: lastNode.yaw,
                scale: lastNode.scale,
                reverse: Boolean(lastNode.reverse),
                waiting: false,
                finished: true,
                stationary: isStationary,
                hidden: Boolean(lastNode.hidden),
                waitRemainSec: 0,
                segIdx: Math.max(0, nodes.length - 2),
                nodeIdx: lastIdx,
                progress: 1
            };
        }

        const progress = timeline.carTotalSec > 0 ? Math.min(1, tSec / timeline.carTotalSec) : 1;
        let accum = 0;
        for (let i = 0; i < timeline.phases.length; i++) {
            const ph = timeline.phases[i];
            const phaseEnd = accum + ph.duration;
            const isLastPhase = (i === timeline.phases.length - 1);
            if (tSec <= phaseEnd || isLastPhase) {
                if (ph.type === 'wait') {
                    const node = nodes[ph.nodeIdx];
                    return {
                        x: node.x,
                        y: node.y,
                        yaw: node.yaw,
                        scale: node.scale,
                        reverse: Boolean(node.reverse),
                        waiting: true,
                        finished: false,
                        stationary: isStationary,
                        hidden: Boolean(node.hidden),
                        waitRemainSec: Math.max(0, phaseEnd - tSec),
                        segIdx: Math.max(0, Math.min(nodes.length - 2, ph.nodeIdx)),
                        nodeIdx: ph.nodeIdx,
                        progress
                    };
                }
                const localT = ph.duration > 0 ? Math.min(1, Math.max(0, (tSec - accum) / ph.duration)) : 1;
                const n0 = nodes[ph.segIdx];
                const n1 = nodes[Math.min(lastIdx, ph.segIdx + 1)];
                const isHidden = Boolean(n0.hidden) || (Boolean(n1.hidden) && localT >= 0.98);
                return {
                    x: n0.x + (n1.x - n0.x) * localT,
                    y: n0.y + (n1.y - n0.y) * localT,
                    yaw: lerpAngleDeg(n0.yaw, n1.yaw, localT),
                    scale: n0.scale + (n1.scale - n0.scale) * localT,
                    reverse: Boolean(n1.reverse),
                    waiting: false,
                    finished: false,
                    stationary: false,
                    hidden: isHidden,
                    waitRemainSec: 0,
                    segIdx: ph.segIdx,
                    nodeIdx: localT >= 0.5 ? Math.min(lastIdx, ph.segIdx + 1) : ph.segIdx,
                    progress
                };
            }
            accum = phaseEnd;
        }

        return {
            x: lastNode.x,
            y: lastNode.y,
            yaw: lastNode.yaw,
            scale: lastNode.scale,
            reverse: Boolean(lastNode.reverse),
            waiting: false,
            finished: true,
            stationary: isStationary,
            hidden: Boolean(lastNode.hidden),
            waitRemainSec: 0,
            segIdx: Math.max(0, nodes.length - 2),
            nodeIdx: lastIdx,
            progress: 1
        };
    }

    function sampleVehiclesAtTime(vehicles, elapsedSec) {
        const playable = (vehicles || []).filter(v => v && Array.isArray(v.nodes) && v.nodes.length >= 1);
        if (playable.length === 0) return [];
        const shared = computeSharedCycleDuration(playable);
        const tInCycle = Math.max(0, Number(elapsedSec) || 0) % shared.cycleSec;
        return playable.map((v, idx) => ({
            vehicle: v,
            vehicleIdx: idx,
            sample: sampleVehicleStateAtElapsedSec(v.nodes, tInCycle, v.startDelay)
        }));
    }

    // 繪製地面虛線軌跡（前進段使用該車設定色、倒車段使用橘色警示；隱藏段在播放時不繪製，編輯時以淡化虛線呈現）
    function drawGroundTrajectory(ctx, w, h, nodes, vehicleColor = DEFAULT_VEHICLE_COLORS[0], alphaScale = 1, options = {}) {
        if (!Array.isArray(nodes) || nodes.length < 2) return;
        const isEditMode = Boolean(options && options.isEditMode);
        const rgb = hexToRgb(vehicleColor);
        const lightRgb = mixRgb(rgb, 255, 255, 255, 0.22);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const dashLen = Math.max(6, Math.round(Math.min(w, h) * 0.022));

        for (let i = 0; i < nodes.length - 1; i++) {
            const a = nodes[i];
            const b = nodes[i + 1];
            const isHiddenSeg = Boolean(a.hidden);
            if (isHiddenSeg && !isEditMode) continue;

            const segAlpha = isHiddenSeg ? (alphaScale * 0.35) : alphaScale;
            const fwdStroke = rgbaStr(lightRgb, 0.95 * segAlpha);
            const revStroke = rgbaStr({ r: 251, g: 146, b: 60 }, 0.95 * segAlpha);
            const fwdArrow = rgbaStr(lightRgb, 0.98 * segAlpha);
            const revArrow = rgbaStr({ r: 251, g: 146, b: 60 }, 0.98 * segAlpha);
            const dashPattern = isHiddenSeg ? [3, 6] : [dashLen, dashLen * 0.75];

            const ax = a.x * w, ay = a.y * h;
            const bx = b.x * w, by = b.y * h;
            const isRev = Boolean(b.reverse);

            // 深色描邊提升在亮色路面上的辨識度
            ctx.beginPath();
            ctx.setLineDash(dashPattern);
            ctx.lineWidth = Math.max(4, Math.min(w, h) * 0.014);
            ctx.strokeStyle = `rgba(15, 23, 42, ${(0.55 * segAlpha).toFixed(3)})`;
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.stroke();

            ctx.beginPath();
            ctx.setLineDash(dashPattern);
            ctx.lineWidth = Math.max(2.5, Math.min(w, h) * 0.0085);
            ctx.strokeStyle = isRev ? revStroke : fwdStroke;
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
            ctx.fillStyle = isRev ? revArrow : fwdArrow;
            ctx.fill();
            ctx.strokeStyle = `rgba(15, 23, 42, ${(0.75 * segAlpha).toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
        }

        // 起點與終點小圓點（播放模式若起點／終點為隱藏點則不繪製）
        ctx.setLineDash([]);
        const dotR = Math.max(4, Math.min(w, h) * 0.011);
        const startPt = nodes[0];
        if (!startPt.hidden || isEditMode) {
            const dotAlpha = startPt.hidden ? alphaScale * 0.35 : alphaScale;
            ctx.beginPath();
            ctx.arc(startPt.x * w, startPt.y * h, dotR, 0, Math.PI * 2);
            ctx.fillStyle = rgbaStr(rgb, 0.96 * dotAlpha);
            ctx.fill();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(0.95 * dotAlpha).toFixed(3)})`;
            ctx.lineWidth = 2;
            ctx.stroke();
        }

        const endPt = nodes[nodes.length - 1];
        if (!endPt.hidden || isEditMode) {
            const dotAlpha = endPt.hidden ? alphaScale * 0.35 : alphaScale;
            ctx.beginPath();
            ctx.arc(endPt.x * w, endPt.y * h, dotR, 0, Math.PI * 2);
            ctx.fillStyle = endPt.reverse
                ? rgbaStr({ r: 249, g: 115, b: 22 }, 0.96 * dotAlpha)
                : rgbaStr({ r: 34, g: 197, b: 94 }, 0.96 * dotAlpha);
            ctx.fill();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(0.95 * dotAlpha).toFixed(3)})`;
            ctx.lineWidth = 2;
            ctx.stroke();
        }

        ctx.restore();
    }

    // 繪製 3D 透視半透明車輛（支援 'truck' 前後艙體立體貨車 與 'box' 長方體；依各車顏色著色，倒車時保留明顯警示邊框與標籤）
    function drawPerspective3DBox(ctx, w, h, state, pitchDeg, vehicleColor = DEFAULT_VEHICLE_COLORS[0], options = {}) {
        const alphaScale = clamp(options.alphaScale, 0.1, 1, 1);
        const showLabel = typeof options.label === 'string' && options.label.length > 0;
        const shape = normalizeVehicleShape(options.shape);
        const isTruck = (shape === 'truck');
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

        const perspFocal = Math.max(w, h) * 1.15;
        const projectLocal = (lx, ly, lz) => {
            const rx = lx * cosY - ly * sinY;
            const ry = lx * sinY + ly * cosY;
            const depth = ry * cosP - lz * sinP;
            const persp = perspFocal / Math.max(perspFocal * 0.35, perspFocal - depth);
            return {
                x: cx + rx * persp,
                y: cy + (ry * sinP - lz * cosP) * persp,
                depth
            };
        };

        const isRev = Boolean(state.reverse);
        const baseRgb = hexToRgb(vehicleColor);
        const roofRgb = mixRgb(baseRgb, 255, 255, 255, 0.24);
        const cabBaseRgb = mixRgb(baseRgb, 255, 255, 255, 0.16);
        const frontRgb = isRev ? { r: 253, g: 224, b: 71 } : mixRgb(baseRgb, 255, 255, 255, 0.45);
        const edgeRgb = isRev ? { r: 251, g: 146, b: 60 } : mixRgb(baseRgb, 255, 255, 255, 0.65);
        const darkRgb = mixRgb(baseRgb, 15, 23, 42, 0.65);

        // 倒車時保留車輛本體色以便辨識哪一台車，同時融入強烈橘黃警示邊框與車頭高亮
        const bodyRgb = isRev ? mixRgb(baseRgb, 249, 115, 22, 0.35) : baseRgb;
        const cabRgb = isRev ? mixRgb(cabBaseRgb, 249, 115, 22, 0.32) : cabBaseRgb;
        const faceFill = rgbaStr(bodyRgb, 0.36 * alphaScale);
        const cabFaceFill = rgbaStr(cabRgb, 0.42 * alphaScale);
        const roofFill = rgbaStr(isRev ? mixRgb(roofRgb, 251, 146, 60, 0.35) : roofRgb, 0.46 * alphaScale);
        const cabRoofFill = rgbaStr(isRev ? mixRgb(roofRgb, 253, 224, 71, 0.35) : mixRgb(roofRgb, 255, 255, 255, 0.14), 0.50 * alphaScale);
        const frontFill = rgbaStr(frontRgb, 0.60 * alphaScale);
        const windshieldFill = `rgba(224, 242, 254, ${(0.72 * alphaScale).toFixed(3)})`;
        const shadowFill = `rgba(15, 23, 42, ${(0.24 * alphaScale).toFixed(3)})`;
        const edgeStroke = rgbaStr(edgeRgb, 0.96 * alphaScale);

        const pushPrismFaces = (verts, projectedArr, offset, fills, isCab = false) => {
            const o = offset;
            return [
                { pts: [0, 1, 2, 3].map(i => projectedArr[o + i]), color: shadowFill, isFront: false, stroke: edgeStroke, lw: 1.2 }, // 底面陰影
                { pts: [2, 3, 7, 6].map(i => projectedArr[o + i]), color: fills.side, isFront: false, stroke: edgeStroke, lw: isRev ? 2.0 : 1.5 }, // 後面
                { pts: [0, 3, 7, 4].map(i => projectedArr[o + i]), color: fills.side, isFront: false, stroke: edgeStroke, lw: isRev ? 2.0 : 1.5 }, // 左側面
                { pts: [1, 2, 6, 5].map(i => projectedArr[o + i]), color: fills.side, isFront: false, stroke: edgeStroke, lw: isRev ? 2.0 : 1.5 }, // 右側面
                { pts: [0, 1, 5, 4].map(i => projectedArr[o + i]), color: fills.front, isFront: isCab, stroke: edgeStroke, lw: isCab ? 2.4 : (isRev ? 2.0 : 1.5) }, // 前面
                { pts: [4, 5, 6, 7].map(i => projectedArr[o + i]), color: fills.roof, isFront: false, stroke: edgeStroke, lw: isRev ? 2.0 : 1.5 }  // 頂面
            ];
        };

        let faces = [];
        let topH = boxH;
        let arrowFrontY = -halfL * 0.78;
        let arrowWingY = -halfL * 0.15;
        let arrowTailY = halfL * 0.45;
        let arrowHalfW = halfW * 0.56;

        if (isTruck) {
            // 貨車造型：後段較高寬的貨斗（cargo）＋ 前段較低窄的車頭駕駛艙（cab）
            const cargoHalfW = baseUnit * 0.36;
            const cargoFrontY = -halfL * 0.30;
            const cargoRearY = halfL;
            const cargoH = baseUnit * 0.48;

            const cabHalfW = baseUnit * 0.29;
            const cabFrontY = -halfL;
            const cabRearY = cargoFrontY;
            const cabH = baseUnit * 0.33;

            topH = cargoH;
            arrowFrontY = cargoFrontY + (cargoRearY - cargoFrontY) * 0.14;
            arrowWingY = cargoFrontY + (cargoRearY - cargoFrontY) * 0.52;
            arrowTailY = cargoFrontY + (cargoRearY - cargoFrontY) * 0.84;
            arrowHalfW = cargoHalfW * 0.52;

            const cargoVerts = [
                [-cargoHalfW, cargoFrontY, 0],      // 0: 貨斗底前左
                [ cargoHalfW, cargoFrontY, 0],      // 1: 貨斗底前右
                [ cargoHalfW, cargoRearY,  0],      // 2: 貨斗底後右
                [-cargoHalfW, cargoRearY,  0],      // 3: 貨斗底後左
                [-cargoHalfW, cargoFrontY, cargoH], // 4: 貨斗頂前左
                [ cargoHalfW, cargoFrontY, cargoH], // 5: 貨斗頂前右
                [ cargoHalfW, cargoRearY,  cargoH], // 6: 貨斗頂後右
                [-cargoHalfW, cargoRearY,  cargoH]  // 7: 貨斗頂後左
            ];
            const cabVerts = [
                [-cabHalfW, cabFrontY, 0],    // 8: 車頭底前左
                [ cabHalfW, cabFrontY, 0],    // 9: 車頭底前右
                [ cabHalfW, cabRearY,  0],    // 10: 車頭底後右
                [-cabHalfW, cabRearY,  0],    // 11: 車頭底後左
                [-cabHalfW, cabFrontY, cabH], // 12: 車頭頂前左
                [ cabHalfW, cabFrontY, cabH], // 13: 車頭頂前右
                [ cabHalfW, cabRearY,  cabH], // 14: 車頭頂後右
                [-cabHalfW, cabRearY,  cabH]  // 15: 車頭頂後左
            ];
            // 車頭前擋風玻璃 4 頂點（略往前偏移 0.5 避免深度重疊）
            const wsHalfW = cabHalfW * 0.78;
            const wsZ0 = cabH * 0.46;
            const wsZ1 = cabH * 0.86;
            const wsVerts = [
                [-wsHalfW, cabFrontY - 0.5, wsZ0],
                [ wsHalfW, cabFrontY - 0.5, wsZ0],
                [ wsHalfW, cabFrontY - 0.5, wsZ1],
                [-wsHalfW, cabFrontY - 0.5, wsZ1]
            ];

            const allVerts = cargoVerts.concat(cabVerts, wsVerts);
            const projected = allVerts.map(([lx, ly, lz]) => projectLocal(lx, ly, lz));

            faces = faces.concat(
                pushPrismFaces(cargoVerts, projected, 0, { side: faceFill, roof: roofFill, front: faceFill }, false),
                pushPrismFaces(cabVerts, projected, 8, { side: cabFaceFill, roof: cabRoofFill, front: frontFill }, true),
                [{
                    pts: [16, 17, 18, 19].map(i => projected[i]),
                    color: windshieldFill,
                    isFront: true,
                    stroke: `rgba(255, 255, 255, ${(0.92 * alphaScale).toFixed(3)})`,
                    lw: 1.2,
                    depthBias: 0.6
                }]
            );
        } else {
            // 傳統長方體造型（8 個頂點）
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
            const projected = localVerts.map(([lx, ly, lz]) => projectLocal(lx, ly, lz));
            faces = pushPrismFaces(localVerts, projected, 0, { side: faceFill, roof: roofFill, front: frontFill }, true);
        }

        // 依深度由遠到近繪製（Painter's Algorithm，前後艙體統一排序）
        faces.sort((fa, fb) => {
            const da = fa.pts.reduce((s, p) => s + p.depth, 0) / fa.pts.length + (fa.depthBias || 0);
            const db = fb.pts.reduce((s, p) => s + p.depth, 0) / fb.pts.length + (fb.depthBias || 0);
            return da - db;
        });

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        faces.forEach(f => {
            ctx.beginPath();
            f.pts.forEach((p, k) => {
                if (k === 0) ctx.moveTo(p.x, p.y);
                else ctx.lineTo(p.x, p.y);
            });
            ctx.closePath();
            ctx.fillStyle = f.color;
            ctx.fill();
            ctx.strokeStyle = f.stroke;
            ctx.lineWidth = f.lw;
            ctx.stroke();
        });

        // 頂面車頭方向箭頭（貨車繪於貨斗頂面、方塊繪於頂面）
        const tipTop = projectLocal(0, arrowFrontY, topH + 1);
        const leftWing = projectLocal(-arrowHalfW, arrowWingY, topH + 1);
        const rightWing = projectLocal(arrowHalfW, arrowWingY, topH + 1);
        const tailMid = projectLocal(0, arrowTailY, topH + 1);

        ctx.beginPath();
        ctx.moveTo(tipTop.x, tipTop.y);
        ctx.lineTo(leftWing.x, leftWing.y);
        ctx.lineTo(rightWing.x, rightWing.y);
        ctx.closePath();
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.96 * alphaScale).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = isRev ? rgbaStr({ r: 154, g: 52, b: 18 }, alphaScale) : rgbaStr(darkRgb, alphaScale);
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // 頂面中心軸短線（標示車身縱軸）
        ctx.beginPath();
        ctx.moveTo(tailMid.x, tailMid.y);
        ctx.lineTo((leftWing.x + rightWing.x) * 0.5, (leftWing.y + rightWing.y) * 0.5);
        ctx.strokeStyle = `rgba(255, 255, 255, ${(0.85 * alphaScale).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.stroke();

        // 車頭前方指示箭頭（在地面層往前伸出，直覺辨識車頭朝向）
        const noseBase = projectLocal(0, -halfL * 1.05, 0);
        const noseTip = projectLocal(0, -halfL * 1.48, 0);
        ctx.beginPath();
        ctx.moveTo(noseBase.x, noseBase.y);
        ctx.lineTo(noseTip.x, noseTip.y);
        ctx.strokeStyle = isRev
            ? `rgba(253, 224, 71, ${(0.96 * alphaScale).toFixed(3)})`
            : `rgba(255, 255, 255, ${(0.95 * alphaScale).toFixed(3)})`;
        ctx.lineWidth = 2.6;
        ctx.stroke();

        // 車輛識別標籤（雙車同時顯示、等待禮讓中或倒車時浮標提醒）
        if (showLabel) {
            const isWaiting = Boolean(state.waiting);
            const topAnchor = projectLocal(0, 0, topH * 1.38);
            const tagText = isWaiting
                ? `${options.label} ⏳等待中`
                : (isRev ? `${options.label} ↺倒車` : options.label);
            ctx.font = 'bold 11px sans-serif';
            const textW = ctx.measureText(tagText).width;
            const padX = 6;
            const pillW = textW + padX * 2;
            const pillH = 18;
            const rx = topAnchor.x - pillW * 0.5;
            const ry = topAnchor.y - pillH - 4;

            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') {
                ctx.roundRect(rx, ry, pillW, pillH, 9);
            } else {
                ctx.rect(rx, ry, pillW, pillH);
            }
            ctx.fillStyle = isWaiting
                ? `rgba(180, 83, 9, ${(0.94 * alphaScale).toFixed(3)})`
                : (isRev
                    ? `rgba(234, 88, 12, ${(0.92 * alphaScale).toFixed(3)})`
                    : rgbaStr(mixRgb(baseRgb, 15, 23, 42, 0.35), 0.9 * alphaScale));
            ctx.fill();
            ctx.strokeStyle = isWaiting
                ? `rgba(253, 230, 138, ${(0.95 * alphaScale).toFixed(3)})`
                : `rgba(255, 255, 255, ${(0.85 * alphaScale).toFixed(3)})`;
            ctx.lineWidth = 1.2;
            ctx.stroke();

            ctx.fillStyle = `rgba(255, 255, 255, ${(0.98 * alphaScale).toFixed(3)})`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagText, topAnchor.x, ry + pillH * 0.5 + 0.5);
        }

        ctx.restore();
    }

    // 繪製一幀多車同步動畫（先繪地面軌跡，再依 Y 軸深度由遠到近繪製各台 3D 車輛；隱藏中的車輛不繪製）
    function renderMultiVehicleFrame(ctx, w, h, vehicles, pitchDeg, elapsedSec) {
        const samples = sampleVehiclesAtTime(vehicles, elapsedSec);
        if (samples.length === 0) return [];

        samples.forEach(({ vehicle }) => {
            drawGroundTrajectory(ctx, w, h, vehicle.nodes, vehicle.color, 1, { isEditMode: false });
        });

        const sortedForDepth = samples.slice().sort((a, b) => a.sample.y - b.sample.y);
        const showTags = samples.length > 1;
        sortedForDepth.forEach(({ vehicle, sample }) => {
            if (sample.hidden) return;
            drawPerspective3DBox(ctx, w, h, sample, pitchDeg, vehicle.color, {
                alphaScale: 1,
                shape: vehicle.shape,
                label: (showTags || sample.reverse || sample.waiting) ? vehicle.label : ''
            });
        });

        return samples;
    }

    // ==========================================
    // 3. Lightbox 播放模式（支援 1~2 台車同步循環播放、切背景／關閉即釋放 rAF）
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

    function updateLightboxBadge(st, samples) {
        if (!st || !st.badgeEl || !Array.isArray(samples) || samples.length === 0) return;
        const sig = samples.map(s => `${s.vehicle.id}:${s.vehicle.color}:${s.sample.hidden ? 'H' : (s.sample.waiting ? 'W' : (s.sample.stationary ? 'S' : (s.sample.reverse ? 'R' : 'F')))}`).join('|');
        if (st.lastBadgeSig === sig) return;
        st.lastBadgeSig = sig;

        if (samples.length === 1) {
            const { vehicle, sample } = samples[0];
            const rgb = hexToRgb(vehicle.color);
            if (sample.hidden) {
                st.badgeEl.style.background = 'rgba(71, 85, 105, 0.88)';
                st.badgeEl.innerHTML = '<span>👻 隱藏中</span>';
            } else if (sample.waiting) {
                st.badgeEl.style.background = 'rgba(180, 83, 9, 0.92)';
                st.badgeEl.innerHTML = '<span>⏳ 等待禮讓中</span>';
            } else if (sample.stationary) {
                st.badgeEl.style.background = rgbaStr(mixRgb(rgb, 15, 23, 42, 0.25), 0.9);
                st.badgeEl.innerHTML = `<span class="inline-flex items-center gap-1.5"><span style="display:inline-block;width:9px;height:9px;border-radius:9999px;background:${vehicle.color};border:1.5px solid #fff;"></span>🅿️ 原地停靠</span>`;
            } else {
                st.badgeEl.style.background = sample.reverse
                    ? 'rgba(234, 88, 12, 0.92)'
                    : rgbaStr(mixRgb(rgb, 15, 23, 42, 0.2), 0.9);
                st.badgeEl.innerHTML = sample.reverse
                    ? '<span>🟠 倒車方向</span>'
                    : `<span class="inline-flex items-center gap-1.5"><span style="display:inline-block;width:9px;height:9px;border-radius:9999px;background:${vehicle.color};border:1.5px solid #fff;"></span>前進轉向</span>`;
            }
        } else {
            st.badgeEl.style.background = 'rgba(15, 23, 42, 0.84)';
            st.badgeEl.innerHTML = samples.map(({ vehicle, sample }) => {
                const dirText = sample.hidden ? '👻隱藏' : (sample.waiting ? '⏳等待中' : (sample.stationary ? '🅿️停靠' : (sample.reverse ? '↺倒車' : '前進')));
                const dirColor = sample.hidden ? '#94a3b8' : (sample.waiting ? '#fcd34d' : (sample.stationary ? '#cbd5e1' : (sample.reverse ? '#fb923c' : '#e2e8f0')));
                return `<span class="inline-flex items-center gap-1"><span style="display:inline-block;width:9px;height:9px;border-radius:9999px;background:${vehicle.color};border:1.5px solid #fff;"></span><span>${vehicle.label}</span><span style="color:${dirColor};">${dirText}</span></span>`;
            }).join('<span class="mx-1.5 opacity-40">|</span>');
        }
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
        badgeEl.className = 'absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full text-xs font-black text-white shadow-lg border border-white/40 pointer-events-none select-none flex items-center';
        badgeEl.style.zIndex = '3';
        badgeEl.style.background = 'rgba(37, 99, 235, 0.88)';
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
            lastBadgeSig: '',
            resizeObserver: null,
            onResize: null,
            onImgLoad: null,
            renderFrame: null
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
                const elapsedSec = Math.max(0, (nowTs - st.startTs) / 1000);
                const samples = renderMultiVehicleFrame(ctx, dims.w, dims.h, st.motionBox.vehicles, st.motionBox.pitch, elapsedSec);
                ctx.restore();
                updateLightboxBadge(st, samples);
            }
            st.rafId = requestAnimationFrame(renderFrame);
        };
        st.renderFrame = renderFrame;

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
        if (document.visibilityState === 'hidden') {
            if (lightboxState && lightboxState.rafId !== null) {
                cancelAnimationFrame(lightboxState.rafId);
                lightboxState.rafId = null;
            }
            if (arrivalState && arrivalState.rafId !== null) {
                cancelAnimationFrame(arrivalState.rafId);
                arrivalState.rafId = null;
            }
        } else {
            if (lightboxState && lightboxState.rafId === null && typeof lightboxState.renderFrame === 'function') {
                lightboxState.startTs = performance.now();
                lightboxState.rafId = requestAnimationFrame(lightboxState.renderFrame);
            }
            if (arrivalState && arrivalState.rafId === null && typeof arrivalState.renderFrame === 'function') {
                arrivalState.startTs = performance.now();
                arrivalState.rafId = requestAnimationFrame(arrivalState.renderFrame);
            }
        }
    });

    // ==========================================
    // 3.5 導航到點自動播放 1 次 3D 動線彈窗（播完即自動關閉返回地圖；點擊照片轉入燈箱檢視）
    // ==========================================
    let arrivalModalEl = null;
    let arrivalState = null;
    const arrivalAutoPlayedKeys = new Set();

    function resetArrivalAutoPlaySession() {
        arrivalAutoPlayedKeys.clear();
        closeArrivalAutoPlay(false);
    }

    function buildArrivalEventKey(ev) {
        if (!ev || typeof ev !== 'object') return '';
        const src = ev.sourceEvent || ev;
        const lngNum = Number(src.lng ?? ev.lng);
        const latNum = Number(src.lat ?? ev.lat);
        const ptIdx = (typeof src.pointIndex === 'number') ? src.pointIndex : (typeof ev.ptIdx === 'number' ? ev.ptIdx : -1);
        const note = String(src.note ?? ev.note ?? '').trim().slice(0, 24);
        if (Number.isFinite(lngNum) && Number.isFinite(latNum)) {
            return `${lngNum.toFixed(5)},${latNum.toFixed(5)}:${ptIdx}:${note}`;
        }
        return `${ptIdx}:${note}`;
    }

    function closeArrivalAutoPlay(alsoHideNavBanner = false) {
        if (arrivalState) {
            const st = arrivalState;
            arrivalState = null;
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
            }
        }
        if (arrivalModalEl) {
            arrivalModalEl.classList.add('hidden');
        }
        if (alsoHideNavBanner) {
            const navBannerEl = document.getElementById('navAlertBanner');
            if (navBannerEl) navBannerEl.classList.add('hidden');
        }
    }

    function triggerArrivalAutoPlay(ev) {
        if (!isArrivalAutoPlayEnabled()) return false;
        if (!ev || typeof ev !== 'object' || !ev.photo) return false;
        const rawMb = ev.motionBox || ev.sourceEvent?.motionBox || null;
        const motionBox = normalizeMotionBox(rawMb);
        if (!motionBox) return false;

        const key = buildArrivalEventKey(ev);
        if (key && arrivalAutoPlayedKeys.has(key)) return false;
        if (key) arrivalAutoPlayedKeys.add(key);

        closeArrivalAutoPlay(false);

        if (!arrivalModalEl) {
            arrivalModalEl = document.createElement('div');
            arrivalModalEl.id = 'photoMotionBoxArrivalModal';
            arrivalModalEl.className = 'hidden fixed inset-0 bg-black/65 flex items-center justify-center p-3 pointer-events-auto select-none';
            arrivalModalEl.style.zIndex = '99998';
            arrivalModalEl.innerHTML = `
                <div class="bg-slate-900 border-2 border-amber-400/90 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col">
                    <div class="px-3.5 py-2.5 bg-amber-600 text-white flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="text-lg flex-shrink-0">⚠️</span>
                            <div class="min-w-0">
                                <div id="mbArrivalNote" class="text-sm font-black truncate">注意路況</div>
                                <div class="text-[10px] font-bold text-amber-100 truncate">🎞️ 3D 動線播放 1 次後自動返回地圖</div>
                            </div>
                        </div>
                        <button type="button" id="mbArrivalCloseBtn" class="w-8 h-8 rounded-full bg-black/25 hover:bg-black/40 text-white flex items-center justify-center flex-shrink-0 active:scale-90">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                    <div id="mbArrivalStageWrap" class="relative bg-slate-950 flex items-center justify-center p-2 cursor-zoom-in">
                        <div id="mbArrivalStage" class="relative inline-flex items-center justify-center max-w-full max-h-[58vh]">
                            <img id="mbArrivalImg" src="" alt="到點提醒 3D 動線照片" class="max-w-full max-h-[58vh] object-contain rounded-2xl border border-white/20 select-none">
                            <canvas id="mbArrivalCanvas" class="absolute inset-0 pointer-events-none rounded-2xl" style="z-index: 2;"></canvas>
                            <div id="mbArrivalBadge" class="absolute top-2 left-2 px-2.5 py-1 rounded-full text-[11px] font-black text-white shadow-lg border border-white/40 pointer-events-none select-none flex items-center" style="z-index: 3; background: rgba(15, 23, 42, 0.85);"></div>
                            <span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-black/70 text-white text-[10px] font-bold border border-white/25 pointer-events-none" style="z-index: 3;">🔍 點擊放大</span>
                        </div>
                    </div>
                    <div class="h-1.5 bg-slate-800 w-full overflow-hidden">
                        <div id="mbArrivalProgressBar" class="h-full bg-amber-400 transition-none" style="width: 0%;"></div>
                    </div>
                </div>
            `;
            document.body.appendChild(arrivalModalEl);
        }

        const noteEl = arrivalModalEl.querySelector('#mbArrivalNote');
        const imgEl = arrivalModalEl.querySelector('#mbArrivalImg');
        const canvas = arrivalModalEl.querySelector('#mbArrivalCanvas');
        const badgeEl = arrivalModalEl.querySelector('#mbArrivalBadge');
        const progressBarEl = arrivalModalEl.querySelector('#mbArrivalProgressBar');
        const stageWrapEl = arrivalModalEl.querySelector('#mbArrivalStageWrap');
        const closeBtn = arrivalModalEl.querySelector('#mbArrivalCloseBtn');

        if (noteEl) noteEl.textContent = ev.note || '注意路況';
        if (progressBarEl) progressBarEl.style.width = '0%';

        const shared = computeSharedCycleDuration(motionBox.vehicles);
        const totalDurationSec = Math.max(1.8, shared.cycleSec);

        const st = {
            motionBox,
            imgEl,
            canvas,
            ctx: canvas.getContext('2d'),
            badgeEl,
            progressBarEl,
            rafId: null,
            startTs: null,
            lastBadgeSig: '',
            resizeObserver: null,
            onResize: null,
            onImgLoad: null,
            renderFrame: null
        };
        arrivalState = st;

        const renderFrame = (nowTs) => {
            if (arrivalState !== st) return;
            if (document.visibilityState === 'hidden') {
                st.rafId = null;
                return;
            }
            if (st.startTs === null) st.startTs = nowTs;
            const elapsedSec = Math.max(0, (nowTs - st.startTs) / 1000);
            if (elapsedSec >= totalDurationSec) {
                closeArrivalAutoPlay(true);
                return;
            }
            const dims = syncCanvasToImageRect(st.canvas, st.imgEl);
            if (dims.w > 0 && dims.h > 0 && st.ctx) {
                const ctx = st.ctx;
                ctx.save();
                ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
                ctx.clearRect(0, 0, dims.w, dims.h);
                const samples = renderMultiVehicleFrame(ctx, dims.w, dims.h, st.motionBox.vehicles, st.motionBox.pitch, elapsedSec);
                ctx.restore();
                updateLightboxBadge(st, samples);
            }
            if (st.progressBarEl) {
                const pct = Math.min(100, Math.max(0, (elapsedSec / totalDurationSec) * 100));
                st.progressBarEl.style.width = `${pct.toFixed(1)}%`;
            }
            st.rafId = requestAnimationFrame(renderFrame);
        };
        st.renderFrame = renderFrame;

        const startLoop = () => {
            if (arrivalState !== st) return;
            syncCanvasToImageRect(st.canvas, st.imgEl);
            if (st.rafId === null && document.visibilityState !== 'hidden') {
                st.startTs = performance.now();
                st.rafId = requestAnimationFrame(renderFrame);
            }
        };

        st.onResize = () => syncCanvasToImageRect(st.canvas, st.imgEl);
        st.onImgLoad = () => startLoop();
        window.addEventListener('resize', st.onResize);
        imgEl.addEventListener('load', st.onImgLoad);

        if (typeof ResizeObserver === 'function') {
            st.resizeObserver = new ResizeObserver(() => syncCanvasToImageRect(st.canvas, st.imgEl));
            st.resizeObserver.observe(imgEl);
        }

        closeBtn.onclick = (e) => {
            e.stopPropagation();
            closeArrivalAutoPlay(true);
        };
        arrivalModalEl.onclick = (e) => {
            if (e.target === arrivalModalEl) closeArrivalAutoPlay(true);
        };
        stageWrapEl.onclick = (e) => {
            e.stopPropagation();
            const photoSrc = ev.photo;
            const mbForLightbox = cloneMotionBox(motionBox);
            closeArrivalAutoPlay(false);
            if (typeof window.openPhotoLightbox === 'function') {
                window.openPhotoLightbox(photoSrc, mbForLightbox);
            }
        };

        arrivalModalEl.classList.remove('hidden');
        imgEl.src = ev.photo;
        if (imgEl.complete && imgEl.naturalWidth > 0) {
            startLoop();
        }
        return true;
    }

    // ==========================================
    // 4. 開發者／管理權限專屬：3D 動線編輯器彈窗（支援雙車切換、獨立選色、防捲動拖曳與雙車同步預覽）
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
        const vehiclesInit = initNorm
            ? initNorm.vehicles
            : [{ id: 'v1', label: '車 1', color: DEFAULT_VEHICLE_COLORS[0], shape: DEFAULT_VEHICLE_SHAPE, startDelay: 0, nodes: [] }];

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
                        <p id="mbEditorHint" class="text-[10.5px] font-bold text-slate-300 truncate">1 個點即可當原地停靠／參考車，2 個以上節點可沿路徑移動</p>
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0">
                        <button type="button" id="mbBtnPreviewToggle" class="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black active:scale-95">▶ 預覽</button>
                        <button type="button" id="mbBtnClose" class="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center active:scale-90"><i class="fa-solid fa-xmark"></i></button>
                    </div>
                </div>

                <div class="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
                    <div id="mbEditorStage" class="relative inline-flex items-center justify-center max-w-full max-h-full" style="touch-action: none;">
                        <img id="mbEditorImg" src="" alt="3D 動線底圖" class="max-w-full max-h-[42vh] sm:max-h-[50vh] object-contain rounded-xl border border-white/25 pointer-events-none select-none" draggable="false">
                        <canvas id="mbEditorCanvas" class="absolute inset-0 rounded-xl cursor-crosshair" style="touch-action: none; z-index: 2;"></canvas>
                    </div>
                </div>

                <div class="mt-2 bg-slate-900 border border-slate-700 rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2 flex-shrink-0 text-white max-h-[48vh] overflow-y-auto">
                    <!-- 車輛切換列（最多 2 台車） -->
                    <div class="flex items-center justify-between gap-1.5 flex-wrap">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <button type="button" id="mbBtnVeh1" class="px-2.5 py-1 rounded-xl text-xs font-black border flex items-center gap-1.5 active:scale-95"></button>
                            <button type="button" id="mbBtnVeh2" class="hidden px-2.5 py-1 rounded-xl text-xs font-black border flex items-center gap-1.5 active:scale-95"></button>
                            <button type="button" id="mbBtnAddVeh2" class="px-2.5 py-1 rounded-xl text-xs font-black border border-dashed border-amber-400/70 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 active:scale-95">＋ 第 2 台車</button>
                        </div>
                        <button type="button" id="mbBtnRemoveVeh2" class="hidden px-2 py-1 rounded-lg text-[11px] font-bold bg-rose-950/70 hover:bg-rose-900 border border-rose-700/70 text-rose-200 active:scale-95">✕ 移除車 2</button>
                    </div>

                    <!-- 目前選中車輛顏色與造型選擇列 -->
                    <div class="flex items-center justify-between gap-2 bg-slate-800/70 rounded-xl px-2.5 py-1.5 border border-slate-700/80 flex-wrap">
                        <span id="mbColorLabel" class="text-[11px] font-black text-slate-200 flex-shrink-0">🎨 車 1 顏色</span>
                        <div class="flex items-center gap-1.5 flex-wrap justify-end">
                            <div class="flex items-center gap-1 mr-1">
                                <button type="button" id="mbBtnShapeTruck" class="px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-sky-400 bg-sky-600 text-white active:scale-95">🚚 貨車</button>
                                <button type="button" id="mbBtnShapeBox" class="px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 active:scale-95">⬜ 方塊</button>
                            </div>
                            <div id="mbColorSwatches" class="flex items-center gap-1.5 flex-wrap justify-end">
                                ${COLOR_PRESETS.map(p => `<button type="button" data-mb-color="${p.hex}" title="${p.name}" class="w-6 h-6 rounded-full border-2 border-white/40 active:scale-90 transition-transform" style="background:${p.hex};"></button>`).join('')}
                                <label class="w-6 h-6 rounded-full border-2 border-white/60 overflow-hidden cursor-pointer flex items-center justify-center bg-slate-700 relative" title="自訂顏色">
                                    <input id="mbColorInput" type="color" value="#3b82f6" class="opacity-0 absolute inset-0 w-full h-full cursor-pointer">
                                    <span class="text-[10px] leading-none pointer-events-none">🎨</span>
                                </label>
                            </div>
                        </div>
                    </div>

                    <!-- 目前選中車輛先等再動（起步延遲）設定列 -->
                    <div class="flex flex-col gap-1.5 bg-slate-800/70 rounded-xl px-2.5 py-1.5 border border-slate-700/80">
                        <div class="flex items-center justify-between gap-1.5 flex-wrap">
                            <span class="text-[11px] font-black text-slate-200 flex-shrink-0">
                                <span id="mbDelayLabel">⏳ 車 1 先等再動</span>
                                <span id="mbDelayVal" class="ml-1 text-amber-300 font-black">0%</span>
                            </span>
                            <div id="mbDelayPresets" class="flex items-center gap-1 flex-wrap justify-end">
                                ${START_DELAY_PRESETS.map(p => `<button type="button" data-mb-delay="${p.val}" class="px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 active:scale-95">${p.label}</button>`).join('')}
                            </div>
                        </div>
                        <input id="mbDelaySlider" type="range" min="0" max="0.8" step="0.05" value="0" class="w-full accent-amber-400">
                    </div>

                    <!-- 節點清單快速選點列（點重疊也能精準點選） -->
                    <div class="flex flex-col gap-1 bg-slate-800/50 rounded-xl px-2.5 py-1.5 border border-slate-700/70">
                        <div class="flex items-center justify-between gap-1.5">
                            <span id="mbSelectedNodeBadge" class="text-[11.5px] font-black text-amber-300 truncate">尚未選取節點</span>
                            <div class="flex items-center gap-1 flex-shrink-0">
                                <button type="button" id="mbBtnDirForward" class="px-2 py-1 rounded-lg text-[10.5px] font-black border bg-blue-600 text-white border-blue-400 active:scale-95">🔵 前進</button>
                                <button type="button" id="mbBtnDirReverse" class="px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95">🟠 倒車</button>
                                <button type="button" id="mbBtnNodeHidden" class="px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95">👻 隱藏</button>
                            </div>
                        </div>
                        <div id="mbNodeListBar" class="flex items-center gap-1 overflow-x-auto pb-0.5"></div>
                    </div>

                    <!-- 選中節點獨立等待秒數設定列 -->
                    <div class="flex flex-col gap-1 bg-slate-800/50 rounded-xl px-2.5 py-1.5 border border-slate-700/70">
                        <div class="flex items-center justify-between gap-1.5 flex-wrap">
                            <span class="text-[11px] font-black text-slate-200 flex-shrink-0">
                                ⏱️ 此點等待
                                <span id="mbNodeWaitVal" class="ml-1 text-amber-300 font-black">0 秒</span>
                            </span>
                            <div id="mbNodeWaitPresets" class="flex items-center gap-1 flex-wrap justify-end">
                                ${NODE_WAIT_PRESETS.map(p => `<button type="button" data-mb-node-wait="${p.val}" class="px-1.5 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 active:scale-95">${p.label}</button>`).join('')}
                            </div>
                        </div>
                        <input id="mbNodeWaitSlider" type="range" min="0" max="8" step="0.5" value="0" class="w-full accent-amber-400">
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2 text-[11px] font-bold">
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
                        <button type="button" id="mbBtnClearNodes" class="py-2 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-700 text-rose-200 text-xs font-extrabold active:scale-95">🗑️ 清除本車</button>
                        <button type="button" id="mbBtnSave" class="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-md active:scale-95">✅ 套用動線</button>
                    </div>
                </div>
            `;
            document.body.appendChild(editorModalEl);
        }

        const imgEl = editorModalEl.querySelector('#mbEditorImg');
        const canvas = editorModalEl.querySelector('#mbEditorCanvas');
        const ctx = canvas.getContext('2d');
        const btnVeh1 = editorModalEl.querySelector('#mbBtnVeh1');
        const btnVeh2 = editorModalEl.querySelector('#mbBtnVeh2');
        const btnAddVeh2 = editorModalEl.querySelector('#mbBtnAddVeh2');
        const btnRemoveVeh2 = editorModalEl.querySelector('#mbBtnRemoveVeh2');
        const colorLabelEl = editorModalEl.querySelector('#mbColorLabel');
        const colorSwatchesWrap = editorModalEl.querySelector('#mbColorSwatches');
        const colorInput = editorModalEl.querySelector('#mbColorInput');
        const btnShapeTruck = editorModalEl.querySelector('#mbBtnShapeTruck');
        const btnShapeBox = editorModalEl.querySelector('#mbBtnShapeBox');
        const delayLabelEl = editorModalEl.querySelector('#mbDelayLabel');
        const delayValEl = editorModalEl.querySelector('#mbDelayVal');
        const delayPresetsWrap = editorModalEl.querySelector('#mbDelayPresets');
        const delaySlider = editorModalEl.querySelector('#mbDelaySlider');
        const nodeListBarEl = editorModalEl.querySelector('#mbNodeListBar');
        const nodeWaitValEl = editorModalEl.querySelector('#mbNodeWaitVal');
        const nodeWaitPresetsWrap = editorModalEl.querySelector('#mbNodeWaitPresets');
        const nodeWaitSlider = editorModalEl.querySelector('#mbNodeWaitSlider');
        const btnNodeHidden = editorModalEl.querySelector('#mbBtnNodeHidden');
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
            vehicles: vehiclesInit,
            activeVehicleIdx: 0,
            selectedIdxByVeh: vehiclesInit.map(v => (v.nodes.length > 0 ? v.nodes.length - 1 : -1)),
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

        const getActiveVehicle = () => st.vehicles[st.activeVehicleIdx] || st.vehicles[0];
        const getActiveSelectedIdx = () => {
            const v = getActiveVehicle();
            let idx = st.selectedIdxByVeh[st.activeVehicleIdx];
            if (typeof idx !== 'number' || idx >= v.nodes.length) {
                idx = v.nodes.length - 1;
                st.selectedIdxByVeh[st.activeVehicleIdx] = idx;
            }
            return idx;
        };
        const setActiveSelectedIdx = (idx) => {
            st.selectedIdxByVeh[st.activeVehicleIdx] = idx;
        };

        const syncControlsUI = () => {
            pitchSlider.value = String(st.pitch);
            pitchValEl.textContent = `${st.pitch}°`;

            // 1. 車輛切換按鈕
            const v1 = st.vehicles[0];
            const v2 = st.vehicles[1] || null;
            const isV1Active = st.activeVehicleIdx === 0;
            const v1DelayPct = Math.round(normalizeStartDelay(v1.startDelay) * 100);
            btnVeh1.innerHTML = `<span style="display:inline-block;width:10px;height:10px;border-radius:9999px;background:${v1.color};border:1.5px solid #fff;"></span><span>🚗 車 1 (${v1.nodes.length}點${v1DelayPct > 0 ? `・等${v1DelayPct}%` : ''})</span>`;
            btnVeh1.className = isV1Active
                ? 'px-2.5 py-1 rounded-xl text-xs font-black border-2 border-white bg-slate-700 text-white shadow flex items-center gap-1.5 active:scale-95'
                : 'px-2.5 py-1 rounded-xl text-xs font-bold border border-slate-600 bg-slate-800/80 text-slate-300 flex items-center gap-1.5 active:scale-95';

            if (v2) {
                const v2DelayPct = Math.round(normalizeStartDelay(v2.startDelay) * 100);
                btnVeh2.classList.remove('hidden');
                btnAddVeh2.classList.add('hidden');
                btnRemoveVeh2.classList.remove('hidden');
                btnVeh2.innerHTML = `<span style="display:inline-block;width:10px;height:10px;border-radius:9999px;background:${v2.color};border:1.5px solid #fff;"></span><span>🚙 車 2 (${v2.nodes.length}點${v2DelayPct > 0 ? `・等${v2DelayPct}%` : ''})</span>`;
                btnVeh2.className = !isV1Active
                    ? 'px-2.5 py-1 rounded-xl text-xs font-black border-2 border-white bg-slate-700 text-white shadow flex items-center gap-1.5 active:scale-95'
                    : 'px-2.5 py-1 rounded-xl text-xs font-bold border border-slate-600 bg-slate-800/80 text-slate-300 flex items-center gap-1.5 active:scale-95';
            } else {
                btnVeh2.classList.add('hidden');
                btnAddVeh2.classList.remove('hidden');
                btnRemoveVeh2.classList.add('hidden');
            }

            // 2. 顏色、造型與先等再動（起步延遲）選擇列
            const activeVeh = getActiveVehicle();
            colorLabelEl.textContent = `🎨 ${activeVeh.label} 造型／顏色`;
            colorInput.value = activeVeh.color;
            const activeShape = normalizeVehicleShape(activeVeh.shape);
            if (btnShapeTruck) {
                btnShapeTruck.className = activeShape === 'truck'
                    ? 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-sky-400 bg-sky-600 text-white shadow active:scale-95'
                    : 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 hover:bg-slate-800 active:scale-95';
            }
            if (btnShapeBox) {
                btnShapeBox.className = activeShape === 'box'
                    ? 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-sky-400 bg-sky-600 text-white shadow active:scale-95'
                    : 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 hover:bg-slate-800 active:scale-95';
            }
            colorSwatchesWrap.querySelectorAll('[data-mb-color]').forEach(btn => {
                const isSelected = btn.getAttribute('data-mb-color') === activeVeh.color;
                btn.style.outline = isSelected ? '2px solid #ffffff' : 'none';
                btn.style.outlineOffset = isSelected ? '2px' : '0';
                btn.style.transform = isSelected ? 'scale(1.12)' : 'scale(1)';
            });

            const activeDelay = normalizeStartDelay(activeVeh.startDelay);
            const activeDelayPct = Math.round(activeDelay * 100);
            if (delayLabelEl) delayLabelEl.textContent = `⏳ ${activeVeh.label} 先等再動`;
            if (delayValEl) delayValEl.textContent = activeDelayPct > 0 ? `等 ${activeDelayPct}%` : '不等待 (0%)';
            if (delaySlider) delaySlider.value = String(activeDelay);
            if (delayPresetsWrap) {
                delayPresetsWrap.querySelectorAll('[data-mb-delay]').forEach(btn => {
                    const presetVal = normalizeStartDelay(btn.getAttribute('data-mb-delay'));
                    const isSelected = Math.abs(presetVal - activeDelay) < 0.005;
                    btn.className = isSelected
                        ? 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-amber-300 bg-amber-500 text-slate-950 shadow active:scale-95'
                        : 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 hover:bg-slate-800 active:scale-95';
                });
            }

            // 3. 節點清單快速選點列與選中節點微調
            const selIdx = getActiveSelectedIdx();
            if (nodeListBarEl) {
                nodeListBarEl.innerHTML = '';
                if (activeVeh.nodes.length === 0) {
                    nodeListBarEl.innerHTML = '<span class="text-[10.5px] font-bold text-slate-400">尚未建立節點（點擊上方照片新增）</span>';
                } else {
                    activeVeh.nodes.forEach((n, idx) => {
                        const isSel = idx === selIdx;
                        const wSec = normalizeWaitSec(n.waitSec);
                        const flags = [
                            n.reverse ? '↺' : '',
                            wSec > 0 ? `⏳${wSec}s` : '',
                            n.hidden ? '👻' : ''
                        ].filter(Boolean).join('');
                        const pill = document.createElement('button');
                        pill.type = 'button';
                        pill.className = isSel
                            ? 'px-2 py-0.5 rounded-lg text-[10.5px] font-black border-2 border-amber-300 bg-amber-500/25 text-white whitespace-nowrap flex-shrink-0 active:scale-95'
                            : (n.hidden
                                ? 'px-2 py-0.5 rounded-lg text-[10.5px] font-bold border border-dashed border-purple-400/70 bg-slate-900/70 text-purple-200 whitespace-nowrap flex-shrink-0 active:scale-95'
                                : 'px-2 py-0.5 rounded-lg text-[10.5px] font-bold border border-slate-600 bg-slate-900/80 text-slate-300 hover:bg-slate-800 whitespace-nowrap flex-shrink-0 active:scale-95');
                        pill.textContent = `#${idx + 1}${flags ? ` ${flags}` : ''}`;
                        pill.onclick = () => {
                            if (editorState !== st) return;
                            if (st.isPreviewing) stopPreview();
                            setActiveSelectedIdx(idx);
                            syncControlsUI();
                            renderEditorCanvas(null);
                        };
                        nodeListBarEl.appendChild(pill);
                    });
                }
            }

            const node = (selIdx >= 0 && selIdx < activeVeh.nodes.length) ? activeVeh.nodes[selIdx] : null;
            if (!node) {
                badgeEl.textContent = activeVeh.nodes.length === 0
                    ? `【${activeVeh.label}】點擊照片建立第 1 個節點`
                    : `【${activeVeh.label}】共 ${activeVeh.nodes.length} 個節點（點清單或照片選取）`;
                yawSlider.disabled = true;
                scaleSlider.disabled = true;
                btnFwd.disabled = true;
                btnRev.disabled = true;
                if (btnNodeHidden) {
                    btnNodeHidden.disabled = true;
                    btnNodeHidden.textContent = '👻 隱藏';
                    btnNodeHidden.className = 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-500 border-slate-700';
                }
                if (nodeWaitSlider) {
                    nodeWaitSlider.disabled = true;
                    nodeWaitSlider.value = '0';
                }
                if (nodeWaitValEl) nodeWaitValEl.textContent = '0 秒';
                if (nodeWaitPresetsWrap) {
                    nodeWaitPresetsWrap.querySelectorAll('[data-mb-node-wait]').forEach(btn => {
                        btn.disabled = true;
                        btn.className = 'px-1.5 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-700 bg-slate-900/50 text-slate-500';
                    });
                }
            } else {
                const nodeWait = normalizeWaitSec(node.waitSec);
                const statusTag = `${node.reverse ? '倒車' : '前進'}${nodeWait > 0 ? `・等${nodeWait}s` : ''}${node.hidden ? '・隱藏' : ''}`;
                badgeEl.textContent = `【${activeVeh.label}】節點 #${selIdx + 1}/${activeVeh.nodes.length}（${statusTag}）`;
                yawSlider.disabled = false;
                scaleSlider.disabled = false;
                btnFwd.disabled = false;
                btnRev.disabled = false;
                yawSlider.value = String(node.yaw);
                yawValEl.textContent = `${node.yaw}°`;
                scaleSlider.value = String(node.scale);
                scaleValEl.textContent = `${node.scale.toFixed(2)}x`;
                btnFwd.className = !node.reverse
                    ? 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-blue-600 text-white border-blue-400 active:scale-95'
                    : 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95';
                btnRev.className = node.reverse
                    ? 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-orange-600 text-white border-orange-400 active:scale-95'
                    : 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95';
                if (btnNodeHidden) {
                    btnNodeHidden.disabled = false;
                    btnNodeHidden.textContent = node.hidden ? '👻 已隱藏' : '👻 隱藏';
                    btnNodeHidden.className = node.hidden
                        ? 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-purple-600 text-white border-purple-300 active:scale-95'
                        : 'px-2 py-1 rounded-lg text-[10.5px] font-black border bg-slate-800 text-slate-300 border-slate-600 active:scale-95';
                }
                if (nodeWaitSlider) {
                    nodeWaitSlider.disabled = false;
                    nodeWaitSlider.value = String(nodeWait);
                }
                if (nodeWaitValEl) nodeWaitValEl.textContent = nodeWait > 0 ? `${nodeWait} 秒` : '不等待 (0秒)';
                if (nodeWaitPresetsWrap) {
                    nodeWaitPresetsWrap.querySelectorAll('[data-mb-node-wait]').forEach(btn => {
                        btn.disabled = false;
                        const presetVal = normalizeWaitSec(btn.getAttribute('data-mb-node-wait'));
                        const isSelected = Math.abs(presetVal - nodeWait) < 0.01;
                        btn.className = isSelected
                            ? 'px-1.5 py-0.5 rounded-lg text-[10.5px] font-black border border-amber-300 bg-amber-500 text-slate-950 shadow active:scale-95'
                            : 'px-1.5 py-0.5 rounded-lg text-[10.5px] font-black border border-slate-600 bg-slate-900/80 text-slate-300 hover:bg-slate-800 active:scale-95';
                    });
                }
            }

            btnPreview.textContent = st.isPreviewing ? '⏹ 停止' : '▶ 預覽';
            btnPreview.className = st.isPreviewing
                ? 'px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black active:scale-95'
                : 'px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black active:scale-95';
        };

        const renderEditorCanvas = (previewElapsedSec = null) => {
            if (editorState !== st) return;
            const dims = syncCanvasToImageRect(canvas, imgEl);
            if (dims.w <= 0 || dims.h <= 0 || !ctx) return;

            ctx.save();
            ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
            ctx.clearRect(0, 0, dims.w, dims.h);

            if (typeof previewElapsedSec === 'number') {
                // 預覽模式：所有有效車輛（>= 1 點）同步播放（單點車原地停靠、多點車沿路徑移動）
                renderMultiVehicleFrame(ctx, dims.w, dims.h, st.vehicles, st.pitch, previewElapsedSec);
                ctx.restore();
                return;
            }

            // 編輯模式：先半透明繪製「非目前編輯中」的其他車輛供會車對位參考
            st.vehicles.forEach((veh, vIdx) => {
                if (vIdx === st.activeVehicleIdx) return;
                if (veh.nodes.length >= 2) {
                    drawGroundTrajectory(ctx, dims.w, dims.h, veh.nodes, veh.color, 0.38, { isEditMode: true });
                }
                const refIdx = (typeof st.selectedIdxByVeh[vIdx] === 'number' && st.selectedIdxByVeh[vIdx] >= 0 && st.selectedIdxByVeh[vIdx] < veh.nodes.length)
                    ? st.selectedIdxByVeh[vIdx]
                    : (veh.nodes.length - 1);
                if (refIdx >= 0 && veh.nodes[refIdx]) {
                    const refNode = veh.nodes[refIdx];
                    drawPerspective3DBox(ctx, dims.w, dims.h, refNode, st.pitch, veh.color, {
                        alphaScale: refNode.hidden ? 0.22 : 0.42,
                        shape: veh.shape,
                        label: refNode.hidden ? `${veh.label} 👻隱藏` : veh.label
                    });
                }
                veh.nodes.forEach((n, idx) => {
                    const px = n.x * dims.w;
                    const py = n.y * dims.h;
                    ctx.save();
                    ctx.beginPath();
                    if (n.hidden) ctx.setLineDash([3, 3]);
                    ctx.arc(px, py, 7, 0, Math.PI * 2);
                    ctx.fillStyle = n.hidden ? 'rgba(100, 116, 139, 0.45)' : rgbaStr(hexToRgb(veh.color), 0.45);
                    ctx.fill();
                    ctx.lineWidth = 1.5;
                    ctx.strokeStyle = n.hidden ? 'rgba(216, 180, 254, 0.75)' : 'rgba(255, 255, 255, 0.55)';
                    ctx.stroke();
                    ctx.restore();
                    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                    ctx.font = 'bold 9px sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(String(idx + 1), px, py + 0.5);
                });
            });

            // 再完整繪製目前正在編輯的車輛軌跡、3D 方塊與可拖曳節點把手
            const activeVeh = getActiveVehicle();
            const selIdx = getActiveSelectedIdx();
            if (activeVeh.nodes.length >= 2) {
                drawGroundTrajectory(ctx, dims.w, dims.h, activeVeh.nodes, activeVeh.color, 1, { isEditMode: true });
            }
            if (selIdx >= 0 && selIdx < activeVeh.nodes.length) {
                const selNode = activeVeh.nodes[selIdx];
                drawPerspective3DBox(ctx, dims.w, dims.h, selNode, st.pitch, activeVeh.color, {
                    alphaScale: selNode.hidden ? 0.35 : 1,
                    shape: activeVeh.shape,
                    label: selNode.hidden
                        ? `${activeVeh.label} 👻隱藏`
                        : (st.vehicles.length > 1 ? activeVeh.label : '')
                });
            }

            activeVeh.nodes.forEach((n, idx) => {
                const px = n.x * dims.w;
                const py = n.y * dims.h;
                const isSel = idx === selIdx;
                ctx.save();
                ctx.beginPath();
                if (n.hidden) ctx.setLineDash([3, 3]);
                ctx.arc(px, py, isSel ? 12 : 9, 0, Math.PI * 2);
                ctx.fillStyle = n.hidden
                    ? 'rgba(107, 33, 168, 0.65)'
                    : (n.reverse ? '#ea580c' : activeVeh.color);
                ctx.fill();
                ctx.lineWidth = isSel ? 3 : 2;
                ctx.strokeStyle = isSel ? '#fde047' : (n.hidden ? '#d8b4fe' : '#ffffff');
                ctx.stroke();
                ctx.restore();

                ctx.fillStyle = '#ffffff';
                ctx.font = 'bold 10px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(idx + 1), px, py + 0.5);

                // 若此節點有等待秒數或隱藏狀態，在節點右上方顯示精巧小徽章
                const wSec = normalizeWaitSec(n.waitSec);
                if (wSec > 0 || n.hidden) {
                    const badgeTxt = `${n.hidden ? '👻' : ''}${wSec > 0 ? `${wSec}s` : ''}`;
                    ctx.save();
                    ctx.font = 'bold 9px sans-serif';
                    const tw = ctx.measureText(badgeTxt).width;
                    const bx = px + (isSel ? 10 : 8);
                    const by = py - (isSel ? 15 : 13);
                    ctx.fillStyle = n.hidden ? 'rgba(88, 28, 135, 0.9)' : 'rgba(180, 83, 9, 0.92)';
                    ctx.beginPath();
                    if (typeof ctx.roundRect === 'function') ctx.roundRect(bx - 3, by - 6, tw + 6, 12, 6);
                    else ctx.rect(bx - 3, by - 6, tw + 6, 12);
                    ctx.fill();
                    ctx.fillStyle = '#ffffff';
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(badgeTxt, bx, by + 0.5);
                    ctx.restore();
                }
            });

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
            const hasPlayable = st.vehicles.some(v => v.nodes.length >= 1);
            if (!hasPlayable) {
                alert('請先為至少一台車在照片上點擊建立至少 1 個節點才能預覽動畫！');
                return;
            }
            st.isPreviewing = true;
            st.previewStartTs = performance.now();
            syncControlsUI();
            if (st.previewRafId !== null) {
                cancelAnimationFrame(st.previewRafId);
                st.previewRafId = null;
            }
            const loop = (ts) => {
                if (editorState !== st || !st.isPreviewing) return;
                renderEditorCanvas(Math.max(0, (ts - st.previewStartTs) / 1000));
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
            const activeVeh = getActiveVehicle();
            const px = rx * rectW;
            const py = ry * rectH;
            let bestIdx = -1;
            let bestDist = 26; // 手指友善 26px 命中半徑
            for (let i = activeVeh.nodes.length - 1; i >= 0; i--) {
                const d = Math.hypot(activeVeh.nodes[i].x * rectW - px, activeVeh.nodes[i].y * rectH - py);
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
            const activeVeh = getActiveVehicle();
            const hitIdx = findHitNodeIndex(pos.x, pos.y, pos.rectW, pos.rectH);
            if (hitIdx >= 0) {
                setActiveSelectedIdx(hitIdx);
                st.draggingIdx = hitIdx;
            } else if (activeVeh.nodes.length < MAX_NODES) {
                const prev = activeVeh.nodes.length > 0 ? activeVeh.nodes[activeVeh.nodes.length - 1] : null;
                let autoYaw = 0;
                if (prev) {
                    const dx = (pos.x - prev.x) * pos.rectW;
                    const dy = (pos.y - prev.y) * pos.rectH;
                    autoYaw = normalizeAngleDeg((Math.atan2(dx, -dy) * 180) / Math.PI);
                }
                const newNode = {
                    x: Number(pos.x.toFixed(4)),
                    y: Number(pos.y.toFixed(4)),
                    yaw: autoYaw,
                    scale: prev ? prev.scale : 1.0,
                    reverse: prev ? prev.reverse : false,
                    waitSec: 0,
                    hidden: false
                };
                activeVeh.nodes.push(newNode);
                const nextIdx = activeVeh.nodes.length - 1;
                setActiveSelectedIdx(nextIdx);
                st.draggingIdx = nextIdx;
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
            const activeVeh = getActiveVehicle();
            const node = activeVeh.nodes[st.draggingIdx];
            if (!node) return;
            node.x = Number(pos.x.toFixed(4));
            node.y = Number(pos.y.toFixed(4));
            renderEditorCanvas(null);
        };

        const endDrag = (e) => {
            if (editorState !== st) return;
            if (e && e.pointerId !== undefined && st.activePointerId !== null && e.pointerId !== st.activePointerId) return;
            st.draggingIdx = -1;
            st.activePointerId = null;
        };
        canvas.onpointerup = endDrag;
        canvas.onpointercancel = endDrag;
        canvas.ontouchend = () => {
            if (editorState === st && st.draggingIdx >= 0) {
                endDrag(null);
            }
        };

        // 車輛切換與增減（上限 2 台）
        btnVeh1.onclick = () => {
            if (editorState !== st) return;
            if (st.isPreviewing) stopPreview();
            st.activeVehicleIdx = 0;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        btnVeh2.onclick = () => {
            if (editorState !== st || st.vehicles.length < 2) return;
            if (st.isPreviewing) stopPreview();
            st.activeVehicleIdx = 1;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        btnAddVeh2.onclick = () => {
            if (editorState !== st || st.vehicles.length >= MAX_VEHICLES) return;
            if (st.isPreviewing) stopPreview();
            const v1Color = st.vehicles[0]?.color || DEFAULT_VEHICLE_COLORS[0];
            const v2Color = (v1Color === DEFAULT_VEHICLE_COLORS[1]) ? '#22c55e' : DEFAULT_VEHICLE_COLORS[1];
            st.vehicles.push({ id: 'v2', label: '車 2', color: v2Color, shape: DEFAULT_VEHICLE_SHAPE, startDelay: 0, nodes: [] });
            st.selectedIdxByVeh[1] = -1;
            st.activeVehicleIdx = 1;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        btnRemoveVeh2.onclick = () => {
            if (editorState !== st || st.vehicles.length < 2) return;
            if (st.isPreviewing) stopPreview();
            st.vehicles.splice(1, 1);
            st.selectedIdxByVeh.splice(1, 1);
            st.activeVehicleIdx = 0;
            syncControlsUI();
            renderEditorCanvas(null);
        };

        // 顏色快速色票與自訂色碼
        colorSwatchesWrap.querySelectorAll('[data-mb-color]').forEach(btn => {
            btn.onclick = () => {
                if (editorState !== st) return;
                const hex = normalizeHexColor(btn.getAttribute('data-mb-color'), DEFAULT_VEHICLE_COLORS[st.activeVehicleIdx]);
                getActiveVehicle().color = hex;
                syncControlsUI();
                if (!st.isPreviewing) renderEditorCanvas(null);
            };
        });
        colorInput.oninput = () => {
            if (editorState !== st) return;
            getActiveVehicle().color = normalizeHexColor(colorInput.value, DEFAULT_VEHICLE_COLORS[st.activeVehicleIdx]);
            syncControlsUI();
            if (!st.isPreviewing) renderEditorCanvas(null);
        };

        // 造型切換（🚚 貨車 / ⬜ 方塊）
        if (btnShapeTruck) {
            btnShapeTruck.onclick = () => {
                if (editorState !== st) return;
                getActiveVehicle().shape = 'truck';
                syncControlsUI();
                if (!st.isPreviewing) renderEditorCanvas(null);
            };
        }
        if (btnShapeBox) {
            btnShapeBox.onclick = () => {
                if (editorState !== st) return;
                getActiveVehicle().shape = 'box';
                syncControlsUI();
                if (!st.isPreviewing) renderEditorCanvas(null);
            };
        }

        // 先等再動（起步延遲）快速按鈕與滑桿（純手動預覽，不自動播放）
        if (delayPresetsWrap) {
            delayPresetsWrap.querySelectorAll('[data-mb-delay]').forEach(btn => {
                btn.onclick = () => {
                    if (editorState !== st) return;
                    if (st.isPreviewing) stopPreview();
                    getActiveVehicle().startDelay = normalizeStartDelay(btn.getAttribute('data-mb-delay'));
                    syncControlsUI();
                    renderEditorCanvas(null);
                };
            });
        }
        if (delaySlider) {
            delaySlider.oninput = () => {
                if (editorState !== st) return;
                if (st.isPreviewing) stopPreview();
                getActiveVehicle().startDelay = normalizeStartDelay(delaySlider.value);
                syncControlsUI();
                renderEditorCanvas(null);
            };
        }

        // 選中節點獨立等待秒數快速按鈕與滑桿
        if (nodeWaitPresetsWrap) {
            nodeWaitPresetsWrap.querySelectorAll('[data-mb-node-wait]').forEach(btn => {
                btn.onclick = () => {
                    if (editorState !== st) return;
                    const activeVeh = getActiveVehicle();
                    const selIdx = getActiveSelectedIdx();
                    if (selIdx < 0) return;
                    if (st.isPreviewing) stopPreview();
                    activeVeh.nodes[selIdx].waitSec = normalizeWaitSec(btn.getAttribute('data-mb-node-wait'));
                    syncControlsUI();
                    renderEditorCanvas(null);
                };
            });
        }
        if (nodeWaitSlider) {
            nodeWaitSlider.oninput = () => {
                if (editorState !== st) return;
                const activeVeh = getActiveVehicle();
                const selIdx = getActiveSelectedIdx();
                if (selIdx < 0) return;
                if (st.isPreviewing) stopPreview();
                activeVeh.nodes[selIdx].waitSec = normalizeWaitSec(nodeWaitSlider.value);
                syncControlsUI();
                renderEditorCanvas(null);
            };
        }

        if (btnNodeHidden) {
            btnNodeHidden.onclick = () => {
                if (editorState !== st) return;
                const activeVeh = getActiveVehicle();
                const selIdx = getActiveSelectedIdx();
                if (selIdx < 0) return;
                if (st.isPreviewing) stopPreview();
                activeVeh.nodes[selIdx].hidden = !Boolean(activeVeh.nodes[selIdx].hidden);
                syncControlsUI();
                renderEditorCanvas(null);
            };
        }

        yawSlider.oninput = () => {
            if (editorState !== st) return;
            const activeVeh = getActiveVehicle();
            const selIdx = getActiveSelectedIdx();
            if (selIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            activeVeh.nodes[selIdx].yaw = normalizeAngleDeg(yawSlider.value);
            yawValEl.textContent = `${activeVeh.nodes[selIdx].yaw}°`;
            renderEditorCanvas(null);
        };

        scaleSlider.oninput = () => {
            if (editorState !== st) return;
            const activeVeh = getActiveVehicle();
            const selIdx = getActiveSelectedIdx();
            if (selIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            activeVeh.nodes[selIdx].scale = Number(clamp(scaleSlider.value, MIN_SCALE, MAX_SCALE, 1.0).toFixed(2));
            scaleValEl.textContent = `${activeVeh.nodes[selIdx].scale.toFixed(2)}x`;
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
            if (editorState !== st) return;
            const activeVeh = getActiveVehicle();
            const selIdx = getActiveSelectedIdx();
            if (selIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            activeVeh.nodes[selIdx].reverse = false;
            syncControlsUI();
            renderEditorCanvas(null);
        };
        btnRev.onclick = () => {
            if (editorState !== st) return;
            const activeVeh = getActiveVehicle();
            const selIdx = getActiveSelectedIdx();
            if (selIdx < 0) return;
            if (st.isPreviewing) stopPreview();
            activeVeh.nodes[selIdx].reverse = true;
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
            const activeVeh = getActiveVehicle();
            if (activeVeh.nodes.length > 0) {
                activeVeh.nodes.pop();
                setActiveSelectedIdx(activeVeh.nodes.length - 1);
                syncControlsUI();
                renderEditorCanvas(null);
            }
        };
        editorModalEl.querySelector('#mbBtnClearNodes').onclick = () => {
            if (st.isPreviewing) stopPreview();
            const activeVeh = getActiveVehicle();
            activeVeh.nodes = [];
            setActiveSelectedIdx(-1);
            syncControlsUI();
            renderEditorCanvas(null);
        };
        editorModalEl.querySelector('#mbBtnSave').onclick = () => {
            const cb = st.onSave;
            const result = normalizeMotionBox({ pitch: st.pitch, vehicles: st.vehicles });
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
        getSummaryText,
        isArrivalAutoPlayEnabled,
        setArrivalAutoPlayEnabled,
        toggleArrivalAutoPlay,
        triggerArrivalAutoPlay,
        closeArrivalAutoPlay,
        resetArrivalAutoPlaySession,
        mountLightboxPlayer,
        unmountLightboxPlayer,
        openEditorModal,
        closeEditorModal
    };
})();
