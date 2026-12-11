import { command, syncControls } from "./network.js";
import { board, colors, coordinates, ctx, dom, fullAnimations, getViewer, node } from "./state.js";

const dieFaces = [
    { x: 0, y: 0, pips: [4] },
    { x: 0, y: 90, pips: [0, 8] },
    { x: 90, y: 0, pips: [0, 4, 8] },
    { x: -90, y: 0, pips: [0, 2, 6, 8] },
    { x: 0, y: -90, pips: [0, 2, 4, 6, 8] },
    { x: 0, y: 180, pips: [0, 2, 3, 5, 6, 8] },
];

let diceTimer;
let rollSequence = 0;

export function eligibleCardTargets(mode, viewer) {
    const set = new Set();
    if (!ctx.state || !viewer || !mode) return set;
    for (const cell of ctx.state.cells) {
        const info = board[cell.pos];
        if (info.kind !== "company") continue;
        if (mode === "use_inspection") {
            if (cell.owner != null && cell.owner !== viewer.color && !cell.pawn) set.add(cell.pos);
        } else if (mode === "use_cheap_unpawn") {
            if (cell.owner === viewer.color && cell.pawn && viewer.cash >= Math.floor((cell.cost ?? info.cost) * .3)) set.add(cell.pos);
        } else if (mode === "use_subsidy") {
            if (cell.owner === viewer.color && info.company_type === "street" && cell.monopoly && cell.stars < 5) {
                const group = ctx.state.cells.filter(c => board[c.pos].group === info.group);
                const lowest = Math.min(...group.map(c => c.stars));
                if (cell.stars === lowest && !group.some(c => c.pawn)) set.add(cell.pos);
            }
        }
    }
    return set;
}

export function applyHighlights() {
    if (!ctx.state) return;
    const viewer = getViewer();
    const flightMode = ctx.state.started && ctx.state.phase === "resolve" && ctx.state.pending?.kind === "flight_choice"
        && viewer && viewer.color === ctx.state.turn;
    const cardTargets = ctx.cardTargetMode ? eligibleCardTargets(ctx.cardTargetMode, viewer) : new Set();
    const trade = ctx.activePanel === "trade" ? ctx.activeTrade : null;

    const tradeMap = new Map();
    let dimForTrade = false;
    if (ctx.activePanel === "trade") {
        for (const [pos, entry] of ctx.tradeHighlightMap.entries()) tradeMap.set(pos, entry);
    } else if (ctx.state.trade && viewer && [ctx.state.trade.from, ctx.state.trade.to].includes(viewer.color)) {
        const offer = ctx.state.trade;
        const fromColor = colors[offer.from];
        const toColor = colors[offer.to];
        for (const pos of offer.give?.cells || []) tradeMap.set(pos, { side: "give", color: fromColor });
        for (const pos of offer.take?.cells || []) tradeMap.set(pos, { side: "take", color: toColor });
        dimForTrade = tradeMap.size > 0;
    }

    dom.boardEl.toggleAttribute("data-trade-dim", dimForTrade);

    for (const tile of dom.tiles) {
        const pos = Number(tile.dataset.pos);
        const group = board[pos].group;
        tile.toggleAttribute("data-group-highlight", ctx.highlightedGroup !== null && group === ctx.highlightedGroup);
        const tradeEntry = tradeMap.get(pos);
        const selectableSide = trade ? trade.sideForPos(pos) : null;
        if (tradeEntry) {
            tile.dataset.tradeHighlight = tradeEntry.side;
            tile.style.setProperty("--trade-color", tradeEntry.color);
        } else {
            delete tile.dataset.tradeHighlight;
            if (selectableSide && trade) {
                tile.style.setProperty("--trade-color", selectableSide === "give" ? trade.giveColor : trade.takeColor);
            } else {
                tile.style.removeProperty("--trade-color");
            }
        }
        if (selectableSide) tile.dataset.tradeSelectable = selectableSide;
        else delete tile.dataset.tradeSelectable;
        tile.toggleAttribute("data-flight-target", Boolean((flightMode && pos !== viewer.pos) || cardTargets.has(pos)));
    }
}

function syncTileEdge(tile) {
    const style = getComputedStyle(tile);
    const row = parseInt(style.gridRowStart, 10);
    const col = parseInt(style.gridColumnStart, 10);
    if (!Number.isFinite(row) || !Number.isFinite(col)) return;
    const edge = row === 1 ? "top" : row === 11 ? "bottom" : col === 1 ? "left" : "right";
    if (tile.dataset.edge !== edge) tile.dataset.edge = edge;
    const origEdge = tile.dataset.origEdge || edge;
    const origVert = origEdge === "top" || origEdge === "bottom";
    const curVert = edge === "top" || edge === "bottom";
    tile.toggleAttribute("data-rotated", origVert !== curVert);
}

const slotTileCache = new Map();

function tileAtSlot(pos) {
    const cached = slotTileCache.get(pos);
    if (cached) return cached;
    const [targetRow, targetCol] = coordinates(pos);
    const direct = dom.tiles[pos];
    if (direct) {
        const st = getComputedStyle(direct);
        if (parseInt(st.gridRowStart, 10) === targetRow && parseInt(st.gridColumnStart, 10) === targetCol) {
            slotTileCache.set(pos, direct);
            return direct;
        }
    }
    for (const tile of dom.tiles) {
        const st = getComputedStyle(tile);
        if (parseInt(st.gridRowStart, 10) === targetRow && parseInt(st.gridColumnStart, 10) === targetCol) {
            slotTileCache.set(pos, tile);
            return tile;
        }
    }
    return direct;
}

export function initTiles(onOpenProperty) {
    new ResizeObserver(() => { if (ctx.state) renderPawns(); }).observe(dom.boardEl);

    let edgeSyncQueued = false;
    const tileObserver = new MutationObserver(mutations => {
        slotTileCache.clear();
        for (const m of mutations) syncTileEdge(m.target);
        if (!edgeSyncQueued && ctx.state) {
            edgeSyncQueued = true;
            requestAnimationFrame(() => {
                edgeSyncQueued = false;
                if (ctx.state) renderPawns();
            });
        }
    });

    for (const tile of dom.tiles) {
        const pos = Number(tile.dataset.pos);
        const [row, column] = coordinates(pos);
        const origEdge = row === 1 ? "top" : row === 11 ? "bottom" : column === 1 ? "left" : "right";
        tile.style.gridArea = row + " / " + column;
        tile.dataset.edge = origEdge;
        tile.dataset.origEdge = origEdge;
        tileObserver.observe(tile, { attributes: true, attributeFilter: ["style"] });
        tile.addEventListener("click", () => {
            const viewer = getViewer();
            if (ctx.activePanel === "trade" && ctx.activeTrade) {
                ctx.activeTrade.togglePos(pos);
                return;
            }
            const isFlight = ctx.state?.started && ctx.state?.phase === "resolve"
                && ctx.state?.pending?.kind === "flight_choice"
                && viewer && viewer.color === ctx.state.turn && pos !== viewer.pos;
            if (isFlight) {
                command("choose_flight", { cell: pos });
                return;
            }
            if (ctx.cardTargetMode && viewer) {
                const targets = eligibleCardTargets(ctx.cardTargetMode, viewer);
                const actionName = ctx.cardTargetMode;
                ctx.cardTargetMode = null;
                applyHighlights();
                if (targets.has(pos)) {
                    command(actionName, { cell: pos });
                    return;
                }
            }
            ctx.selected = pos;
            ctx.highlightedGroup = board[pos].group ?? null;
            applyHighlights();
            onOpenProperty();
        });
    }
}

const tileRenderCache = new Map();

export function renderBoard() {
    const cellByPos = new Map();
    for (const entry of ctx.state.cells) cellByPos.set(entry.pos, entry);

    const pawnsByPos = new Map();
    for (const player of ctx.state.players) {
        if (player.lost) continue;
        let names = pawnsByPos.get(player.pos);
        if (!names) {
            names = [];
            pawnsByPos.set(player.pos, names);
        }
        names.push(player.name);
    }

    for (const tile of dom.tiles) {
        const pos = Number(tile.dataset.pos);
        const cell = cellByPos.get(pos);
        const info = board[pos];
        const pawnNames = pawnsByPos.get(pos);
        const pawnLabel = pawnNames ? pawnNames.join(", ") : "";
        const sig = [
            cell?.owner ?? "",
            cell?.cost ?? "",
            cell?.rent ?? "",
            cell?.stars ?? 0,
            cell?.pawn ?? 0,
            cell?.inspected ?? 0,
            pawnLabel,
        ].join("|");
        if (tileRenderCache.get(pos) === sig) continue;
        tileRenderCache.set(pos, sig);

        const tag = tile.querySelector(".tile-tag");
        const price = tile.querySelector(".tile-price");
        if (price) {
            if (cell?.owner != null && info.company_type === "utility") {
                price.textContent = cell.pawn ? "0₽" : "×" + cell.rent;
            } else {
                const displayPrice = cell?.owner != null ? cell.rent : (cell?.cost ?? info.cost);
                price.textContent = displayPrice + "₽";
            }
        }
        tag.replaceChildren();
        tile.toggleAttribute("data-owner", cell?.owner != null);
        tile.toggleAttribute("data-pawn", Boolean(cell?.pawn));
        if (cell?.owner != null) tile.style.setProperty("--owner", colors[cell.owner]);
        else tile.style.removeProperty("--owner");
        if (cell?.stars >= 5) {
            const hotel = node("span", "★", "hotel-pip");
            hotel.title = "Крупный филиал (" + cell.stars + ")";
            tag.append(hotel);
        } else if (cell?.stars > 0) {
            for (let i = 0; i < cell.stars; i++) tag.append(node("i", "", "house-pip"));
        }
        let mortgage = tile.querySelector(".mortgage-time");
        if (cell?.pawn) {
            if (!mortgage) {
                mortgage = node("span", "", "mortgage-time");
                tile.append(mortgage);
            }
            mortgage.textContent = "🔒 " + cell.pawn + " кр.";
            mortgage.title = "В залоге · осталось " + cell.pawn + " кругов";
        } else {
            mortgage?.remove();
        }
        let inspection = tile.querySelector(".inspection-badge");
        if (cell?.inspected) {
            if (!inspection) {
                inspection = node("span", "", "inspection-badge");
                tile.append(inspection);
            }
            inspection.textContent = "⛔ " + cell.inspected + " кр.";
            inspection.title = "Закрыта на проверку Роспотребнадзора: " + cell.inspected + " кр.";
        } else {
            inspection?.remove();
        }
        tile.title = info.title
            + (cell?.pawn ? " · залог, осталось " + cell.pawn + " кругов" : "")
            + (cell?.inspected ? " · проверка, " + cell.inspected + " кр." : "");
        tile.setAttribute("aria-label", tile.title + (pawnLabel ? " · " + pawnLabel : ""));
    }
}

export function renderPawns() {
    const living = ctx.state.players.filter(player => !player.lost);
    const travellingId = dom.pawnLayer.querySelector(".pawn-moving")?.dataset.player;
    for (const pawn of [...dom.pawnLayer.querySelectorAll(".pawn")]) {
        if (!living.some(player => String(player.id) === pawn.dataset.player)) pawn.remove();
    }
    for (const player of living) {
        const pos = ctx.positions.get(player.id) ?? player.pos;
        const group = living.filter(other => (ctx.positions.get(other.id) ?? other.pos) === pos &&
            (other.id === player.id || String(other.id) !== travellingId));
        const index = group.findIndex(other => other.id === player.id);
        const tile = tileAtSlot(pos);
        let pawn = dom.pawnLayer.querySelector('[data-player="' + player.id + '"]');
        if (!pawn) {
            pawn = node("span", "", "pawn");
            pawn.dataset.player = player.id;
            pawn.style.setProperty("--pawn", colors[player.color]);
            dom.pawnLayer.append(pawn);
        }
        const radius = group.length === 1 ? 0 : Math.min(tile.offsetWidth, tile.offsetHeight) * .25;
        const angle = -Math.PI / 2 + index * 2 * Math.PI / group.length;
        pawn.style.left = (tile.offsetLeft + tile.offsetWidth / 2 + Math.cos(angle) * radius) + "px";
        pawn.style.top = (tile.offsetTop + tile.offsetHeight / 2 + Math.sin(angle) * radius) + "px";
    }
}

export function walkPlayer(playerId, path) {
    ctx.movementAnimation?.cancel();
    const pawn = dom.pawnLayer.querySelector('[data-player="' + playerId + '"]');
    if (!pawn || !path.length) return;
    ctx.moving = true;
    const frames = [{ left: getComputedStyle(pawn).left, top: getComputedStyle(pawn).top }];
    for (const pos of path) {
        const tile = tileAtSlot(pos);
        frames.push({
            left: (tile.offsetLeft + tile.offsetWidth / 2) + "px",
            top: (tile.offsetTop + tile.offsetHeight / 2) + "px",
        });
    }
    ctx.positions.delete(playerId);
    pawn.classList.add("pawn-moving");
    renderPawns();
    frames[frames.length - 1] = { left: pawn.style.left, top: pawn.style.top };
    const distances = [0];
    for (let i = 1; i < frames.length; i++) {
        const d = Math.hypot(
            parseFloat(frames[i].left) - parseFloat(frames[i - 1].left),
            parseFloat(frames[i].top) - parseFloat(frames[i - 1].top),
        );
        distances.push(distances[i - 1] + d);
    }
    const length = distances.at(-1);
    frames.forEach((frame, i) => { frame.offset = length ? distances[i] / length : i / (frames.length - 1); });
    ctx.movementAnimation = pawn.animate(frames, {
        duration: !fullAnimations ? 350 : Math.max(450, path.length * 240),
        easing: "linear",
        fill: "both",
    });
    ctx.movementAnimation.onfinish = () => {
        ctx.movementAnimation.cancel();
        pawn.classList.remove("pawn-moving");
        ctx.moving = false;
        renderPawns();
        syncControls();
    };
}

function makeDie(customLabel = null) {
    const cube = node("div", "", "die");
    for (const { x, y, pips } of dieFaces) {
        const face = node("span", "", "die-face");
        face.style.transform = "rotateX(" + x + "deg) rotateY(" + y + "deg) translateZ(var(--die-depth))";
        if (customLabel !== null) {
            const num = node("span", String(customLabel), "die-custom-val");
            num.style.cssText = "grid-area: 1 / 1 / 4 / 4; display: grid; place-items: center; font-weight: 800; font-size: calc(var(--die-size) * 0.44); color: #292521;";
            face.append(num);
        } else {
            for (const index of pips) {
                const pip = node("i", "", "die-pip");
                pip.style.gridArea = (Math.floor(index / 3) + 1) + " / " + (index % 3 + 1);
                face.append(pip);
            }
        }
        cube.append(face);
    }
    return cube;
}

export function animateRoll(values, fast = false) {
    if (!Array.isArray(values) || !values.length) return;
    clearTimeout(diceTimer);
    const sequence = ++rollSequence;
    dom.diceLayer.hidden = false;
    dom.diceLayer.replaceChildren();
    ctx.rolling = !fast;
    const reduced = !fullAnimations;
    const duration = reduced ? 700 : 1650;
    const size = Math.max(24, Math.min(74, dom.boardEl.clientWidth * .11));
    dom.diceLayer.style.setProperty("--die-size", size + "px");
    const playerId = ctx.state.roll_player;
    const path = ctx.state.roll_path || [];
    const dice = values.map((value, index) => {
        const track = node("div", "", "die-track");
        const isStandard = Number.isInteger(value) && value >= 1 && value <= 6;
        const cube = makeDie(isStandard ? null : value);
        track.dataset.value = value;
        track.append(cube);
        dom.diceLayer.append(track);
        const maxX = Math.max(0, dom.diceLayer.clientWidth - size);
        const maxY = Math.max(0, dom.diceLayer.clientHeight - size);
        const slotFrac = values.length === 1
            ? .5
            : (0.14 + 0.72 * (index / (values.length - 1)));
        const endX = fast
            ? maxX * slotFrac
            : maxX * Math.max(0.05, Math.min(0.92, slotFrac + (Math.random() - .5) * .16));
        const endY = fast ? maxY * .42 : maxY * (.2 + Math.random() * .5);
        const face = isStandard ? dieFaces[value - 1] : dieFaces[0];
        for (const [key, val] of Object.entries({
            "--end-x": endX + "px", "--end-y": endY + "px",
            "--face-x": -face.x + "deg", "--face-y": -face.y + "deg",
            "--die-depth": size / 2 + "px",
        })) track.style.setProperty(key, val);
        return { track, cube, face, maxX, maxY, endX, endY, index };
    });
    if (fast) {
        diceTimer = setTimeout(() => {
            if (sequence !== rollSequence) return;
            dom.diceLayer.hidden = true;
            dom.diceLayer.replaceChildren();
        }, 2000);
        return;
    }
    syncControls();
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (sequence !== rollSequence) return;
        const animations = [];
        for (const { track, cube, face, maxX, maxY, endX, endY, index } of dice) {
            const timing = { duration, delay: index * 70, easing: "cubic-bezier(.15,.55,.3,1)", fill: "both" };
            if (reduced) {
                animations.push(track.animate([{ opacity: 0 }, { opacity: 1 }], timing));
            } else {
                animations.push(track.animate([
                    { transform: `translate(${maxX * .5}px, ${maxY * .85}px) scale(.65)`, offset: 0 },
                    { transform: `translate(${(maxX * .5 + endX) / 2}px, ${Math.max(0, endY - 35)}px) scale(1.16)`, offset: .45 },
                    { transform: `translate(${endX}px, ${endY + 10}px) scale(.92)`, offset: .72 },
                    { transform: `translate(${endX}px, ${endY}px) scale(1)`, offset: 1 },
                ], timing));
                animations.push(cube.animate([
                    { transform: "rotateX(15deg) rotateY(25deg) rotateZ(-30deg)" },
                    { transform: `rotateX(${1080 - face.x}deg) rotateY(${1440 - face.y}deg) rotateZ(720deg)` },
                ], timing));
            }
        }
        Promise.all(animations.map(a => a.finished.catch(() => {}))).then(() => {
            if (sequence !== rollSequence) return;
            ctx.rolling = false;
            if (path.length > 1) walkPlayer(playerId, path.slice(1));
            else { ctx.positions.delete(playerId); renderPawns(); }
            syncControls();
            diceTimer = setTimeout(() => {
                if (sequence !== rollSequence) return;
                dom.diceLayer.hidden = true;
                dom.diceLayer.replaceChildren();
            }, 5000);
        });
    }));
}
