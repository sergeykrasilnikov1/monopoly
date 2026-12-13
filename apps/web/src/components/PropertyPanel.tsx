import type { CenterPanelsProps } from "./CenterPanels";
import { fmtMoney, type BoardTile } from "@govnopoly/shared";

interface Props {
  panel: Extract<NonNullable<CenterPanelsProps["panel"]>, { kind: "property" }>;
  state: CenterPanelsProps["state"];
  me: CenterPanelsProps["me"];
  busy: CenterPanelsProps["busy"];
  onAction: CenterPanelsProps["onAction"];
  myTurn: boolean;
}

export function PropertyPanel({ panel, state, me, busy, onAction, myTurn }: Props) {
  const tile: BoardTile | undefined = state.board[panel.pos];
  if (!tile) return null;
  const owner = tile.owner !== null ? state.players.find((p) => p.color === tile.owner) : null;
  const specialDesc: Record<string, string> = {
    start: `Проход через Старт: ${state.rules.startBonus >= 0 ? "+" : ""}${fmtMoney(state.rules.startBonus)} ₽.`,
    tax: `Оплата в ФНС: ${fmtMoney(state.rules.taxAmount)} ₽.`,
    visit: "Посещение тюрьмы не задерживает игрока.",
    casino: `Взнос ${fmtMoney(state.rules.casinoBet)} ₽. Угадайте до ${state.rules.casinoMaxPicks} из ${state.rules.casinoSides} чисел.`,
    prison: "Отправка в тюрьму и передача хода.",
    taxi: `Оплата такси: ${fmtMoney(state.rules.taxiAmount)} ₽.`,
    chance:
      tile.deck === "news"
        ? "Колода «Срочные новости»: глобальные события, перелёт, обмен местами, приватизация, проверки и рискованные сделки."
        : "Колода «Госуслуги»: штрафы, выплаты, прогрессивный налог, УДО, налоговые каникулы, субсидии и льготный выкуп.",
    custom: tile.subtitle || "Особая клетка, изменённая законом.",
  };

  if (tile.kind !== "company") {
    return (
      <div className="space-y-1.5">
        <p className="text-xs text-slate-400">{tile.category}</p>
        <p className="text-slate-200">{specialDesc[tile.kind]}</p>
      </div>
    );
  }

  const groupMembers =
    tile.group !== null && state.groups[tile.group]
      ? state.groups[tile.group].map((p) => state.board[p]).filter(Boolean)
      : [tile];
  const highestStars = Math.max(...groupMembers.map((m) => m.stars));
  const lowestStars = Math.min(...groupMembers.map((m) => m.stars));
  const anyPawnedInGroup = groupMembers.some((m) => m.pawnRounds > 0);
  const canBuildType = tile.companyType !== null && state.rules.allowBuildTypes.includes(tile.companyType);
  const allowsBranch = canBuildType &&
    (!state.rules.requireMonopolyToBuild || tile.monopoly) &&
    tile.stars < state.rules.maxStars && !anyPawnedInGroup &&
    (!state.rules.evenBuilding || tile.stars === lowestStars);
  const canBuildHere = allowsBranch && me && me.buildsUsedThisTurn < state.rules.buildPerTurn &&
    (state.rules.allowNegativeCash || me.cash >= tile.branchCost);
  const canSubsidyHere = allowsBranch && me && me.cards.subsidy_branch > 0;

  return (
    <>
      <p className="text-xs text-slate-400">
        {tile.category}
        {tile.badge ? ` · ${tile.badge}` : ""}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
        <div>
          <dt className="text-slate-400">Цена покупки</dt>
          <dd className="font-bold text-slate-100">{fmtMoney(tile.purchasePrice)} ₽</dd>
        </div>
        <div>
          <dt className="text-slate-400">Владелец</dt>
          <dd className="font-bold text-slate-100">{owner?.displayName || "Банк"}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Аренда</dt>
          <dd className="font-bold text-emerald-300">
            {tile.companyType === "utility"
              ? owner
                ? `Кубики × ${tile.rent}`
                : `Кубики × ${state.rules.utilityMultipliers[1]} / × ${state.rules.utilityMultipliers[2] ?? state.rules.utilityMultipliers[1]}`
              : tile.companyType === "oil" && !owner
                ? state.rules.oilRents.slice(1).map(fmtMoney).join(" / ")
                : `${fmtMoney(tile.rent)} ₽`}
          </dd>
        </div>
        {canBuildType && (
          <>
            <div>
              <dt className="text-slate-400">Филиалы</dt>
              <dd className="font-bold text-slate-100">
                {tile.stars} / {state.rules.maxStars}
              </dd>
            </div>
            <div>
              <dt className="text-slate-400">Постройка / продажа</dt>
              <dd className="font-semibold text-slate-200">
                {fmtMoney(tile.branchCost)} / {fmtMoney(tile.branchSellPrice)} ₽
              </dd>
            </div>
          </>
        )}
        <div>
          <dt className="text-slate-400">Залог / выкуп</dt>
          <dd className="font-semibold text-slate-200">
            {fmtMoney(tile.pawnPayout)} / {fmtMoney(tile.unpawnPrice)} ₽
          </dd>
        </div>
        {tile.monopoly && (
          <div>
            <dt className="text-slate-400">Группа</dt>
            <dd className="font-bold text-amber-300">Собрана</dd>
          </div>
        )}
        {tile.pawnRounds > 0 && (
          <div>
            <dt className="text-slate-400">Залог</dt>
            <dd className="font-bold text-teal-300">осталось {tile.pawnRounds} кр.</dd>
          </div>
        )}
        {tile.inspectedRounds > 0 && (
          <div>
            <dt className="text-slate-400">Проверка</dt>
            <dd className="font-bold text-amber-300">закрыта {tile.inspectedRounds} кр.</dd>
          </div>
        )}
      </dl>

      {myTurn && owner && owner.id !== me!.id && (me!.cards.inspection ?? 0) > 0 && tile.pawnRounds === 0 && (
        <div className="pt-2 row">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onAction({ action: "use_inspection", cell: tile.pos })}
            className="btn btn--danger btn--sm"
          >
            ⛔ Роспотребнадзор (2 кр.)
          </button>
        </div>
      )}

      {myTurn && owner?.id === me!.id && (
        <div className="pt-2 row row--tight">
          {canBuildType && (
            <>
              <button
                type="button"
                disabled={busy || !canBuildHere}
                onClick={() => void onAction({ action: "build", cell: tile.pos })}
                className="btn btn--primary btn--sm"
              >
                Строить ({fmtMoney(tile.branchCost)} ₽)
              </button>
              <button
                type="button"
                disabled={busy || tile.stars === 0 || (state.rules.evenBuilding && tile.stars !== highestStars)}
                onClick={() => void onAction({ action: "sell", cell: tile.pos })}
                className="btn btn--secondary btn--sm"
              >
                Продать (+{fmtMoney(tile.branchSellPrice)} ₽)
              </button>
              {(me!.cards.subsidy_branch ?? 0) > 0 && (
                <button
                  type="button"
                  disabled={busy || !canSubsidyHere}
                  onClick={() => void onAction({ action: "use_subsidy", cell: tile.pos })}
                  className="btn btn--amber-soft btn--sm"
                >
                  🏗 Субсидия (0 ₽)
                </button>
              )}
            </>
          )}
          <button
            type="button"
            disabled={busy || tile.pawnRounds > 0 || highestStars > 0}
            onClick={() => void onAction({ action: "pawn", cell: tile.pos })}
            className="btn btn--secondary btn--sm"
          >
            Заложить (+{fmtMoney(tile.pawnPayout)} ₽)
          </button>
          <button
            type="button"
            disabled={busy || tile.pawnRounds === 0 || (!state.rules.allowNegativeCash && me!.cash < tile.unpawnPrice)}
            onClick={() => void onAction({ action: "unpawn", cell: tile.pos })}
            className="btn btn--sky btn--sm"
          >
            Выкупить ({fmtMoney(tile.unpawnPrice)} ₽)
          </button>
          {tile.pawnRounds > 0 && (me!.cards.cheap_unpawn ?? 0) > 0 && (
            <button
              type="button"
              disabled={busy || (!state.rules.allowNegativeCash && me!.cash < tile.cheapUnpawnPrice)}
              onClick={() => void onAction({ action: "use_cheap_unpawn", cell: tile.pos })}
              className="btn btn--violet-soft btn--sm"
            >
              🏷 Льготный выкуп ({fmtMoney(tile.cheapUnpawnPrice)} ₽)
            </button>
          )}
        </div>
      )}
    </>
  );
}
