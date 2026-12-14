import { fmtMoney } from "@govnopoly/shared";
import { requireCond } from "./errors.js";
import { addNote, chargePlayer, payPlayer, type ActionContext } from "./core.js";

export function handleProperty({ state, action, me }: ActionContext): boolean {
  if (
    action.action === "build" ||
    action.action === "sell" ||
    action.action === "pawn" ||
    action.action === "unpawn" ||
    action.action === "use_subsidy" ||
    action.action === "use_cheap_unpawn" ||
    action.action === "use_inspection"
  ) {
    const pos = action.cell;
    requireCond(Number.isInteger(pos) && pos >= 0 && pos < state.board.length, "Выберите компанию.");
    const tile = state.board[pos];
    requireCond(tile.kind === "company", "Выберите компанию.");

    if (action.action === "use_inspection") {
      requireCond((me.cards.inspection ?? 0) > 0, "У вас нет карточки проверки.");
      requireCond(tile.owner !== null && tile.owner !== me.color && tile.pawnRounds === 0, "Выберите чужую незаложенную компанию.");
      me.cards.inspection -= 1;
      tile.inspectedRounds = 2;
      addNote(state, `${me.displayName} вызывает Роспотребнадзор в «${tile.title}» — аренда заморожена на 2 круга.`);
      return true;
    }

    requireCond(tile.owner === me.color, "Эта компания вам не принадлежит.");
    const groupMembers =
      tile.group !== null && state.groups[tile.group]
        ? state.groups[tile.group].map((mPos) => state.board[mPos]).filter(Boolean)
        : [tile];

    if (action.action === "build" || action.action === "use_subsidy") {
      requireCond(
        tile.companyType !== null && state.rules.allowBuildTypes.includes(tile.companyType),
        "На этой компании нельзя строить филиалы.",
      );
      if (action.action === "build") {
        requireCond(me.buildsUsedThisTurn < state.rules.buildPerTurn, `Лимит строительства за ход: ${state.rules.buildPerTurn}.`);
      } else {
        requireCond((me.cards.subsidy_branch ?? 0) > 0, "У вас нет карточки субсидии.");
      }
      if (state.rules.requireMonopolyToBuild) {
        requireCond(tile.monopoly, "Для постройки филиала нужна полная монополия.");
      }
      requireCond(tile.stars < state.rules.maxStars, `Максимум филиалов: ${state.rules.maxStars}.`);
      requireCond(!groupMembers.some((m) => m.pawnRounds > 0), "В группе есть заложенная компания.");
      if (state.rules.evenBuilding) {
        const minStars = Math.min(...groupMembers.map((m) => m.stars));
        requireCond(tile.stars === minStars, "Стройте филиалы равномерно по группе.");
      }
      if (action.action === "build") {
        chargePlayer(state, me, tile.branchCost);
        me.buildsUsedThisTurn += 1;
      } else {
        me.cards.subsidy_branch -= 1;
      }
      tile.stars += 1;
      addNote(state, `${me.displayName} строит филиал${action.action === "use_subsidy" ? " по субсидии" : ""} · «${tile.title}».`);
      return true;
    }

    if (action.action === "sell") {
      requireCond(tile.stars > 0, "У этой компании нет филиалов.");
      if (state.rules.evenBuilding) {
        const maxStars = Math.max(...groupMembers.map((m) => m.stars));
        requireCond(tile.stars === maxStars, "Сначала продайте филиал в компании с наибольшим числом филиалов.");
      }
      payPlayer(state, me, tile.branchSellPrice);
      tile.stars -= 1;
      addNote(state, `${me.displayName} продаёт филиал · «${tile.title}».`);
      return true;
    }

    if (action.action === "pawn") {
      requireCond(tile.pawnRounds === 0, "Компания уже заложена.");
      requireCond(!groupMembers.some((m) => m.stars > 0), "Для залога продайте все филиалы группы.");
      payPlayer(state, me, tile.pawnPayout);
      tile.pawnRounds = state.rules.pawnRounds;
      addNote(state, `${me.displayName} закладывает «${tile.title}» за ${fmtMoney(tile.pawnPayout)} ₽.`);
      return true;
    }

    if (action.action === "use_cheap_unpawn") {
      requireCond((me.cards.cheap_unpawn ?? 0) > 0, "У вас нет карточки льготного выкупа.");
      requireCond(tile.pawnRounds > 0, "Эта компания не заложена.");
      chargePlayer(state, me, tile.cheapUnpawnPrice);
      me.cards.cheap_unpawn -= 1;
      tile.pawnRounds = 0;
      addNote(state, `${me.displayName} выкупает по льготе «${tile.title}».`);
      return true;
    }

    // unpawn
    requireCond(tile.pawnRounds > 0, "Эта компания не заложена.");
    chargePlayer(state, me, tile.unpawnPrice);
    tile.pawnRounds = 0;
    addNote(state, `${me.displayName} выкупает «${tile.title}».`);
    return true;
  }
  return false;
}
