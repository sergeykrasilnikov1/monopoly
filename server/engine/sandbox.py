import ast
import json
import logging
import subprocess
import sys

from .utils import GameError

logger = logging.getLogger(__name__)

MAX_CODE_CHARS = 20000
MAX_PATCH_CHARS = 100000
MAX_OPS = 8
SANDBOX_TIMEOUT_SECONDS = 0.35

ALLOWED_EVENTS = frozenset(("on_roll", "on_double", "on_pass_start", "on_land", "on_rent", "on_round_end"))
ALLOWED_OPS = frozenset(("cash", "rent_mult", "give_card", "note"))

PROTECTED_METHODS = frozenset((
    "act", "commit", "snapshot", "join", "leave",
    "start_law_vote", "vote_law", "finalize_law_vote",
    "check_can_propose_law", "veto_tokens", "run_law_hooks",
))

FORBIDDEN_NODES = (
    ast.Import,
    ast.ImportFrom,
    ast.With,
    ast.AsyncWith,
    ast.AsyncFunctionDef,
    ast.AsyncFor,
    ast.Await,
    ast.Yield,
    ast.YieldFrom,
    ast.ClassDef,
    ast.Global,
    ast.Nonlocal,
    ast.Delete,
    ast.Raise,
    ast.Try,
    ast.While,
)

PATCH_FORBIDDEN_NODES = (
    ast.Import,
    ast.ImportFrom,
    ast.With,
    ast.AsyncWith,
    ast.AsyncFunctionDef,
    ast.AsyncFor,
    ast.Await,
    ast.Yield,
    ast.YieldFrom,
    ast.Global,
    ast.Nonlocal,
    ast.Delete,
    ast.While,
)

FORBIDDEN_NAMES = frozenset((
    "__import__", "eval", "exec", "compile", "open", "input", "breakpoint",
    "getattr", "setattr", "delattr", "hasattr", "globals", "locals", "vars",
    "dir", "type", "object", "memoryview", "bytearray", "bytes",
))

MAX_PATCH_RANGE = 2500


def _safe_range(*args):
    r = range(*args)
    if len(r) > MAX_PATCH_RANGE:
        raise ValueError(f"Превышен лимит итераций range ({MAX_PATCH_RANGE}).")
    return r


SAFE_PATCH_BUILTINS = {
    "__build_class__": __build_class__,
    "abs": abs, "all": all, "any": any, "bool": bool, "callable": callable,
    "dict": dict, "divmod": divmod, "enumerate": enumerate, "filter": filter,
    "float": float, "frozenset": frozenset, "int": int, "isinstance": isinstance,
    "len": len, "list": list, "map": map, "max": max, "min": min, "next": next,
    "pow": pow, "range": _safe_range, "reversed": reversed, "round": round,
    "set": set, "sorted": sorted, "str": str, "sum": sum, "super": super,
    "tuple": tuple, "zip": zip,
    "Exception": Exception, "ValueError": ValueError, "TypeError": TypeError,
    "KeyError": KeyError, "IndexError": IndexError, "ZeroDivisionError": ZeroDivisionError,
    "True": True, "False": False, "None": None,
}

_RUNNER_SCRIPT = r"""
import json, resource, sys

try:
    resource.setrlimit(resource.RLIMIT_CPU, (1, 1))
    resource.setrlimit(resource.RLIMIT_AS, (128 * 1024 * 1024, 128 * 1024 * 1024))
except Exception:
    pass

payload = json.loads(sys.stdin.read())
safe_builtins = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "float": float, "int": int, "len": len,
    "list": list, "max": max, "min": min, "range": range, "round": round,
    "set": set, "sorted": sorted, "str": str, "sum": sum, "tuple": tuple,
    "True": True, "False": False, "None": None,
}
ns = {"__builtins__": safe_builtins}
exec(compile(payload["code"], "<ai_law>", "exec"), ns, ns)
fn = ns.get("on_event")
if not callable(fn):
    raise ValueError("on_event is not callable")
result = fn(payload["event"], payload["ctx"])
if result is None:
    result = []
if not isinstance(result, list):
    raise ValueError("on_event must return a list")
sys.stdout.write(json.dumps(result[:8], ensure_ascii=False))
"""


def validate_law_code(code):
    """Validate legacy hook-based Python law code against a strict AST whitelist."""
    if not isinstance(code, str) or not code.strip():
        return "Пустой код закона."
    if len(code) > MAX_CODE_CHARS:
        return "Код закона превышает допустимый размер."
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as exc:
        return f"Синтаксическая ошибка в коде закона: {exc.msg}."

    has_entry = False
    for node in ast.walk(tree):
        if isinstance(node, FORBIDDEN_NODES):
            return f"Запрещённая конструкция в коде закона: {type(node).__name__}."
        if isinstance(node, ast.Name):
            if (node.id.startswith("_") and node.id != "_") or node.id in FORBIDDEN_NAMES or node.id == "super":
                return f"Запрещённый идентификатор: {node.id}."
        if isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                return f"Запрещённый доступ к атрибуту: {node.attr}."
        if isinstance(node, ast.FunctionDef) and node.name == "on_event":
            has_entry = True
    if not has_entry:
        return "Код закона должен определять функцию def on_event(event, ctx)."
    return None


def validate_patch_code(code):
    """Validate an LLM-generated `class Law:` game code patch against a strict AST whitelist."""
    if not isinstance(code, str) or not code.strip():
        return "Пустой код патча."
    if len(code) > MAX_PATCH_CHARS:
        return "Код патча превышает допустимый размер."
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as exc:
        return f"Синтаксическая ошибка в коде патча: {exc.msg}."

    law_class = None
    for stmt in tree.body:
        if isinstance(stmt, ast.ClassDef):
            if stmt.name != "Law" or law_class is not None:
                return "Патч должен определять ровно один класс `class Law:`."
            if stmt.bases or stmt.keywords or stmt.decorator_list:
                return "Класс `Law` не должен иметь базовых классов или декораторов."
            law_class = stmt
        elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str):
            continue
        elif not isinstance(stmt, (ast.Assign, ast.AnnAssign)):
            return f"Недопустимая конструкция на верхнем уровне: {type(stmt).__name__}."

    if law_class is None:
        return "Код патча должен определять `class Law:` с переопределёнными методами игры."

    method_names = []
    for item in law_class.body:
        if isinstance(item, ast.FunctionDef):
            if item.name.startswith("_"):
                return f"Запрещено определять приватный или магический метод: {item.name}."
            if item.name in PROTECTED_METHODS:
                return f"Запрещено переопределять системный метод: {item.name}."
            if item.decorator_list:
                return "Декораторы методов в `class Law` не поддерживаются."
            method_names.append(item.name)
        elif not isinstance(item, (ast.Assign, ast.AnnAssign, ast.Pass, ast.Expr)):
            return f"Недопустимый элемент внутри `class Law`: {type(item).__name__}."

    if not method_names:
        return "Класс `Law` должен переопределять хотя бы один метод игры."

    for node in ast.walk(tree):
        if isinstance(node, PATCH_FORBIDDEN_NODES):
            return f"Запрещённая конструкция в коде патча: {type(node).__name__}."
        if isinstance(node, ast.ClassDef) and node is not law_class:
            return "Вложенные классы запрещены."
        if isinstance(node, ast.FunctionDef) and node.name.startswith("_"):
            return f"Запрещённое имя функции: {node.name}."
        if isinstance(node, ast.Name):
            if (node.id.startswith("_") and node.id != "_") or node.id in FORBIDDEN_NAMES:
                return f"Запрещённый идентификатор: {node.id}."
        if isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                return f"Запрещённый доступ к атрибуту: {node.attr}."
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            if abs(node.value) > MAX_LAW_MONEY:
                return f"Числовая константа превышает лимит законов ({MAX_LAW_MONEY} ₽)."
            if node.value != 0 and abs(node.value) < 1e-4:
                return "Запрещены сверхмалые числа (< 0.0001), используемые для обхода лимита денег."
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow):
            exp = node.right
            ok_exp = (
                isinstance(exp, ast.Constant)
                and isinstance(exp.value, (int, float))
                and not isinstance(exp.value, bool)
                and 0 <= exp.value <= 3
            )
            if not ok_exp:
                return "Запрещено возведение в переменную или большую степень (> 3) для защиты лимита денег."
    return None


MAX_LAW_MONEY = 10000
_NON_NEG_PRICE_HOOKS = frozenset((
    "bail_cost",
    "tax_amount",
    "casino_bet",
    "casino_payout",
    "purchase_price",
    "branch_price",
    "unpawn_price",
    "auction_start_price",
    "loan_debt",
    "calc_rent",
))


def _clamp_law_money(game, method_name, before_cash, result):
    """Hard runtime cap (<= 10 000 ₽) on pricing hooks, direct cash mutations, and per-round law_action totals."""
    if method_name in _NON_NEG_PRICE_HOOKS and isinstance(result, (int, float)) and not isinstance(result, bool):
        result = max(0, min(MAX_LAW_MONEY, int(round(result))))
    elif method_name == "start_bonus" and isinstance(result, (int, float)) and not isinstance(result, bool):
        result = max(-MAX_LAW_MONEY, min(MAX_LAW_MONEY, int(round(result))))

    round_num = getattr(game.room, "round", 0)
    round_budget = game.state.setdefault("law_money_round", {}) if method_name == "law_action" else None
    if round_budget is not None:
        prefix = f"{round_num}:"
        for key in [k for k in list(round_budget.keys()) if not k.startswith(prefix)]:
            round_budget.pop(key, None)

    for player in game.players.values():
        if player.lose:
            continue
        before = before_cash.get(player.pk)
        if before is None:
            continue
        delta = player.active - before
        if delta == 0:
            continue
        clamped_delta = max(-MAX_LAW_MONEY, min(MAX_LAW_MONEY, delta))
        if round_budget is not None:
            bkey = f"{round_num}:{player.pk}"
            used = int(round_budget.get(bkey, 0))
            if used + clamped_delta > MAX_LAW_MONEY:
                clamped_delta = max(0, MAX_LAW_MONEY - used)
            elif used + clamped_delta < -MAX_LAW_MONEY:
                clamped_delta = min(0, -MAX_LAW_MONEY - used)
            round_budget[bkey] = used + clamped_delta
        new_cash = before + clamped_delta
        if before >= 0 and new_cash < 0:
            new_cash = 0
        if new_cash != player.active:
            player.active = new_cash
            player.save(update_fields=["active"])
    return result


def _law_matches(item, law_id, law_title, code):
    if law_id and item.get("id"):
        return item.get("id") == law_id
    return item.get("title") == law_title and (item.get("code") or "") == code


def compile_law_class(code, law_title, base_cls, extras, law_id=None):
    """Compile validated `class Law:` into a crash-safe guarded mixin pair."""
    import copy
    from django.db import transaction

    err = validate_patch_code(code)
    if err:
        return None, None, err
    ns = {"__builtins__": dict(SAFE_PATCH_BUILTINS), "__name__": "ai_law_patch"}
    ns.update(extras or {})
    try:
        exec(compile(code, f"<ai_law:{law_title}>", "exec"), ns, ns)
    except Exception as exc:
        return None, None, f"Ошибка компиляции патча: {exc}"
    law_cls = ns.get("Law")
    if not isinstance(law_cls, type):
        return None, None, "Патч не создал класс `Law`."

    method_names = [
        name for name, val in law_cls.__dict__.items()
        if callable(val) and not name.startswith("_") and name not in PROTECTED_METHODS
    ]
    if not method_names:
        return None, None, "Класс `Law` не содержит допустимых методов."

    guarded_attrs = {}
    for mname in method_names:
        def _make_guarded(method_name):
            def _guarded(self, *args, **kwargs):
                laws = self.state.get("laws") or []
                if not any(_law_matches(item, law_id, law_title, code) for item in laws):
                    fallback = getattr(super(law_cls, self), method_name, None)
                    return fallback(*args, **kwargs) if callable(fallback) else None

                saved_state = copy.deepcopy(self.state)
                saved_phase = self.phase
                saved_notes = list(self.notes)
                saved_room_fields = (
                    self.room.round,
                    self.room.current_player,
                    self.room.count_doubles,
                    self.room.count_deals,
                )
                before_cash = {p.pk: p.active for p in self.players.values()}
                try:
                    with transaction.atomic():
                        result = getattr(super(guarded_cls, self), method_name)(*args, **kwargs)
                        return _clamp_law_money(self, method_name, before_cash, result)
                except GameError:
                    raise
                except Exception as exc:
                    logger.warning("AI law %r crashed in %s: %s", law_title, method_name, exc)
                    self.state.clear()
                    self.state.update(saved_state)
                    self.phase = saved_phase
                    self.notes[:] = saved_notes
                    (
                        self.room.round,
                        self.room.current_player,
                        self.room.count_doubles,
                        self.room.count_deals,
                    ) = saved_room_fields
                    for p in self.players.values():
                        try:
                            p.refresh_from_db()
                        except Exception:
                            pass
                    for c in self.cells.values():
                        try:
                            c.refresh_from_db()
                        except Exception:
                            pass
                    self.state["laws"] = [
                        item for item in self.state.get("laws", [])
                        if not _law_matches(item, law_id, law_title, code)
                    ]
                    if not self.state["laws"]:
                        self.state.pop("law_data", None)
                    self.note(f"⚖️ Закон «{law_title}» вызвал ошибку в {method_name} и был автоматически отменён.")
                    fallback = getattr(super(law_cls, self), method_name, None)
                    if callable(fallback):
                        return fallback(*args, **kwargs)
                    return None
            _guarded.__name__ = method_name
            return _guarded
        guarded_attrs[mname] = _make_guarded(mname)

    guarded_cls = type("GuardedLaw", (law_cls,), guarded_attrs)
    try:
        type("DryRunPatchedGame", (guarded_cls, base_cls), {})
    except Exception as exc:
        return None, None, f"Не удалось применить патч к классу Game: {exc}"
    return guarded_cls, law_cls, None


import re

MAX_CLIENT_CSS_CHARS = 100000
MAX_CLIENT_JS_CHARS = 100000

_FORBIDDEN_CSS_RE = re.compile(r"</style|@import\b|javascript:|expression\s*\(", re.IGNORECASE)
_FORBIDDEN_JS_RE = re.compile(
    r"\b(?:document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB|"
    r"window\s*\.\s*location|location\s*\.\s*(?:href|assign|replace|reload)|"
    r"XMLHttpRequest|WebSocket|sendBeacon|globalThis)\b|"
    r"\b(?:window|document)\s*\[|"
    r"\b(?:self|top|parent|frames)\s*\.\s*(?:location|eval|fetch|Function|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document)\b|"
    r"\b(?:fetch|eval|Function)\s*\(|\bimport\s*\(",
    re.IGNORECASE,
)


def validate_client_css(css):
    """Validate LLM-generated client CSS patch for basic safety."""
    if not css:
        return None
    if not isinstance(css, str):
        return "CSS-патч должен быть строкой."
    if len(css) > MAX_CLIENT_CSS_CHARS:
        return "CSS-патч превышает допустимый размер."
    if _FORBIDDEN_CSS_RE.search(css):
        return "CSS-патч содержит запрещённую конструкцию."
    return None


def validate_client_js(js):
    """Validate LLM-generated client JS patch against exfiltration/navigation APIs."""
    if not js:
        return None
    if not isinstance(js, str):
        return "JS-патч должен быть строкой."
    if len(js) > MAX_CLIENT_JS_CHARS:
        return "JS-патч превышает допустимый размер."
    match = _FORBIDDEN_JS_RE.search(js)
    if match:
        return f"JS-патч содержит запрещённое API: {match.group(0)}."
    return None


_PATCHED_CLASS_CACHE = {}
_PATCHED_CLASS_CACHE_MAX = 64


def build_patched_game_class(base_cls, laws, extras):
    """Compose active room law patches into a cached dynamic Game subclass."""
    key_items = tuple(
        (law.get("id") or "", law.get("title", "Закон"), law.get("code") or "")
        for law in laws
        if "class Law" in (law.get("code") or "")
    )
    if not key_items:
        return base_cls
    cache_key = (base_cls, key_items)
    cached = _PATCHED_CLASS_CACHE.get(cache_key)
    if cached is not None:
        return cached

    mixins = []
    for law_id, title, code in reversed(key_items):
        guarded_cls, _, err = compile_law_class(code, title, base_cls, extras, law_id=law_id or None)
        if err:
            logger.warning("Skipping invalid active law %r: %s", title, err)
            continue
        mixins.append(guarded_cls)
    if not mixins:
        return base_cls
    try:
        patched = type("PatchedGame", (*mixins, base_cls), {})
    except Exception as exc:
        logger.warning("Failed to build PatchedGame MRO: %s", exc)
        return base_cls
    if len(_PATCHED_CLASS_CACHE) >= _PATCHED_CLASS_CACHE_MAX:
        _PATCHED_CLASS_CACHE.clear()
    _PATCHED_CLASS_CACHE[cache_key] = patched
    return patched


def run_law_sandbox(code, event, ctx, timeout=SANDBOX_TIMEOUT_SECONDS):
    """Execute legacy hook-based law code in an isolated Python subprocess."""
    validation_error = validate_law_code(code)
    if validation_error:
        return [], validation_error
    payload = json.dumps({"code": code, "event": event, "ctx": ctx}, ensure_ascii=False)
    try:
        proc = subprocess.run(
            [sys.executable, "-I", "-S", "-c", _RUNNER_SCRIPT],
            input=payload,
            text=True,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return [], "Превышено время выполнения закона в песочнице."
    except OSError as exc:
        return [], f"Ошибка запуска песочницы: {exc}"
    if proc.returncode != 0:
        err = (proc.stderr or "").strip().splitlines()
        return [], f"Ошибка выполнения закона: {err[-1] if err else 'unknown'}"
    try:
        ops = json.loads(proc.stdout or "[]")
    except ValueError:
        return [], "Закон вернул некорректный JSON."
    if not isinstance(ops, list):
        return [], "Закон должен возвращать список операций."
    return ops[:MAX_OPS], None
