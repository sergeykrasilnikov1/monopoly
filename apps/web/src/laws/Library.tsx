import { useEffect, useState } from "react";
import type { LawLibraryItem } from "@govnopoly/shared";
import { api } from "../lib/api";

export function Library({ query, open, blocked }: { query: string; open: (id: string) => void; blocked: boolean }) {
  const [items, setItems] = useState<LawLibraryItem[]>([]);
  const [filter, setFilter] = useState("top");
  const [search, setSearch] = useState(query);
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void api
        .listLawPresets(search, filter)
        .then(({ presets }) => {
          if (active) {
            setItems(presets);
            setError("");
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, filter, refresh]);
  async function rate(id: string, fields: { rating?: number; favorite?: boolean }) {
    try {
      await api.feedback(id, fields);
      reload((n) => n + 1);
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <>
      <div className="law-line">
        <input
          placeholder="Найти похожий закон"
          maxLength={120}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select aria-label="Раздел библиотеки" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="top">Популярные</option>
          <option value="mine">Моя история</option>
          <option value="favorites">Избранное</option>
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      {!items.length && <p>{loading ? "Ищем законы…" : "Здесь пока нет законов."}</p>}
      {items.map((item) => (
        <article key={item.id} className="card--sub space-y-2">
          <div className="law-line">
            <strong>{item.title}</strong>
            <small>
              {item.rounds} кр. · Принят {item.uses} раз ·{" "}
              {item.votes ? item.rating.toFixed(1) + " / 5 (" + item.votes + ")" : "Без оценок"}
            </small>
          </div>
          <p>{item.summary}</p>
          <div className="law-line">
            <button className="btn btn--violet btn--sm" disabled={blocked} onClick={() => open(item.id)}>
              Предпросмотр
            </button>
            <button
              className="btn btn--secondary btn--sm"
              aria-pressed={item.favorite}
              onClick={() => void rate(item.id, { favorite: !item.favorite })}
            >
              {item.favorite ? "♥ В избранном" : "♡ В избранное"}
            </button>
            <div className="law-stars">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  aria-label={"Оценка " + n}
                  aria-pressed={item.myRating === n}
                  onClick={() => void rate(item.id, { rating: n })}
                >
                  {n <= item.myRating ? "★" : "☆"}
                </button>
              ))}
            </div>
          </div>
        </article>
      ))}
    </>
  );
}
