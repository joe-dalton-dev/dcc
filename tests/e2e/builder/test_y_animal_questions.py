#!/usr/bin/env python3
"""Browser tests for spec Workstream Y, "Creation questions for animal crawlers": Y2-AC1 to AC4 (builder screens).

Usage: python3 tests/e2e/builder/test_y_animal_questions.py [dist/builder.html]                    (file mode)
       python3 tests/e2e/builder/test_y_animal_questions.py --base-url http://127.0.0.1:8790/builder/   (served mode;
       start the server first: python3 tests/support/serve.py dist/site --port 8790)
Writes reports/test_y_animal_questions.json ({"suite","mode","passed","failed"}). Every check id starts with the AC id
it covers. Exit code 1 if any check failed.

The question and measure texts are never written here: they are read from the page's own window.DCCRules
(ANIMAL_QUESTIONS, ANIMAL_MEASURES, QUESTIONS, MEASURES). Selectors and flow are those of test_builder.py
(data-mode, data-an, #f-sp, data-sz, data-a, data-ra, the Next button, #pips [data-go], #sheet-code, #t-rules).

Readings (test writer's, where the spec leaves a detail open):
Y-B1 A step "shows" a question when the step's h2 textContent, whitespace collapsed, equals its q; an answer button
     shows answer j when its textContent (collapsed) starts with the answer's text (a hint span may follow).
Y-B2 AC2's quoted phrases are checked as case-insensitive substrings: "as an animal" in the questions path button and
     "tug-of-war" in the measures path button. "The human text otherwise" = the buttons' text equals what they showed
     before Animal was picked.
Y-B3 AC3 "resets every answer": after choosing Animal, __dccBuilder.draft() has a and ra all -1, ord null and aq 1,
     and no question step shows a selected (.sel) answer. The party code is the one shown in #sheet-code on the last
     step (falling back to the #cpCode clipboard), decoded from base64 JSON.
Y-B4 AC4 "lists ... tables": a heading in the Rules view (#v-rules) whose text is exactly the name (case ignored),
     and every animal question and measure text appears in the Rules view.
"""

import sys, os, re, json, base64, time, traceback

# repository root from this file's own location (tests/e2e/<page>/), so any checkout path works
ROOT = os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
)
sys.path.insert(0, ROOT + "/tests/support")
from common import setup, served_checks, positional, mode_label, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402

rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + "/dist/builder.html"
URL = BASE_URL if SERVED else "file://" + PAGE
REPORTS = ROOT + "/reports"
GOLDEN = json.load(open(ROOT + "/tests/golden/builder_golden.json"))["crawlers"]
GOLD = {c["id"]: c for c in GOLDEN}
WHISKERS = GOLD[4][
    "draft"
]  # the golden animal crawler: its life path and combat pick fit any animal
HUMAN = GOLD[1]["draft"]  # a golden human, questions path

passed, failed, ERRORS = [], [], []


def check(cid, cond, detail=""):
    if cond:
        passed.append(cid)
        print("PASS", cid, flush=True)
    else:
        d = str(detail)
        failed.append({"id": cid, "detail": d[:800]})
        print("FAIL", cid, "::", d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(
            cid + " ran to completion",
            False,
            f"{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}",
        )
        return None


def norm(t):
    return re.sub(r"\s+", " ", (t or "").replace(" ", " ")).strip()


# ------------------------------------------------------------------ page helpers (as test_builder.py)
def new_page(b, tag):
    ctx = b.new_context(
        viewport={"width": 1200, "height": 900},
        permissions=["clipboard-read", "clipboard-write"],
    )
    setup(ctx)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    p.on("pageerror", lambda e: ERRORS.append(f"{tag} pageerror: {e}"))
    p.on(
        "console",
        lambda m: (
            (m.type == "error" and "net::" not in m.text)
            and ERRORS.append(f"{tag} console: {m.text}")
        ),
    )
    return ctx, p


def reset(p):
    try:
        p.evaluate("()=>{try{localStorage.clear()}catch(e){}}")
    except Exception:  # noqa: BLE001
        pass
    p.goto("about:blank")
    p.goto(URL)
    p.wait_for_selector("#card [data-mode]")


def click_next(p):
    p.locator("#card .nav button", has_text=re.compile(r"^\s*Next\s*$")).first.click()


def click_forward(p):
    """The forward nav button, whatever its label ('Next' or 'Skip for now')."""
    p.locator("#card .nav button").last.click()


def start(p, m, an, sp="Cat", sz="Small"):
    p.click(f'#card [data-mode="{m}"]')
    p.click(f'#card [data-an="{1 if an else 0}"]')
    if an:
        p.fill("#f-sp", sp)
        p.click(f'#card [data-sz="{sz}"]')
    click_next(p)


def go(p, step):
    """Jump to a step by its pip; the first step (choose path) has no pip: go to question 1, then Back."""
    if step == 0:
        p.click('#pips [data-go="1"]')
        p.click('#card .nav [data-go="0"]')
        p.wait_for_selector("#card [data-mode]")
    else:
        p.click(f'#pips [data-go="{step}"]')


def do_stage(p, i, L):
    p.click(f'#card [data-bg="{L["b"]}"]')
    for n in L["pk"]:
        p.click(f'#card [data-pk="{n}"]')


def finish_from_life_path(p, d):
    """From the first life path stage: book backgrounds, stats, combat pick, the last step's fields."""
    for i, L in enumerate(d["lp"]):
        do_stage(p, i, L)
        click_forward(p)
    click_forward(p)  # stats
    cb = d["cb"]
    p.click(f'#card [data-cb="{cb["k"]}"]')
    if cb["k"] == "weapon":
        p.click(f'#card [data-wp="{cb["n"]}"]')
    else:
        p.click(f'#card [data-fs="{cb["n"]}"]')
    click_forward(p)
    for f in ["n", "no", "pr", "t", "l", "r", "cl", "pk", "od"]:
        if d.get(f):
            p.fill(f"#f-{f}", d[f])


def read_clipboard_after(p, selector):
    p.evaluate("()=>navigator.clipboard.writeText('').catch(()=>{})")
    p.click(selector)
    t = ""
    for _ in range(40):
        try:
            t = p.evaluate("()=>navigator.clipboard.readText()")
        except Exception:  # noqa: BLE001
            t = ""
        if t:
            break
        time.sleep(0.1)
    return t


def party_code(p):
    """Y-B3: the code the last step shows (#sheet-code), else what Copy party code puts on the clipboard."""
    sc = p.locator("#sheet-code")
    code = sc.input_value() if sc.count() else ""
    if not code.startswith("DCC5.") and p.locator("#cpCode").count():
        code = read_clipboard_after(p, "#cpCode")
    return code


def code_json(code):
    try:
        return base64.b64decode(code[5:]).decode("utf-8")
    except Exception as e:  # noqa: BLE001
        return f"undecodable: {e}"


def rules_sets(p):
    return p.evaluate(
        """()=>{const R=window.DCCRules; if(!R) return null;
        return {AQ:R.ANIMAL_QUESTIONS||null, AM:R.ANIMAL_MEASURES||null, Q:R.QUESTIONS, M:R.MEASURES};}"""
    )


def draft(p):
    return p.evaluate(
        "()=>window.__dccBuilder&&window.__dccBuilder.draft?window.__dccBuilder.draft():null"
    )


def h2(p):
    return norm(
        p.evaluate(
            "()=>{const h=document.querySelector('#card h2');return h?h.textContent:''}"
        )
    )


def answer_texts(p, key):
    top = (
        4 if key == "a" else 2
    )  # answer indexes; the measures' Pass button (PASS) is not one of the three answers
    return [
        norm(x)
        for x in p.evaluate(
            f"()=>[...document.querySelectorAll('#card [data-{key}]')].filter(b=>/^[0-{top}]$/.test(b.getAttribute('data-{key}'))).map(b=>b.textContent)"
        )
    ]


def selected_answers(p):
    return p.locator("#card [data-a].sel").count()


def mode_texts(p):
    return {
        m: norm(p.locator(f'#card [data-mode="{m}"]').text_content())
        for m in ("who", "real")
    }


# ------------------------------------------------------------------ Y2-AC1 question and measure steps
def walk_questions(p, tag, sets, label):
    """On question step 1: check each of the 8 steps against sets[i]; answer 0 to move on."""
    for i, q in enumerate(sets):
        got = h2(p)
        check(
            f"Y2-AC1 {tag}: question {i + 1} shows the {label} text",
            got == norm(q["q"]),
            (got, q["q"]),
        )
        texts = answer_texts(p, "a")
        want = [norm(x[0]) for x in q["a"]]
        ok = len(texts) == 5 and all(t.startswith(w) for t, w in zip(texts, want))
        check(
            f"Y2-AC1 {tag}: question {i + 1} shows the {label} answers",
            ok,
            (texts, want),
        )
        p.click('#card [data-a="0"]')


def walk_measures(p, tag, sets, label):
    for i, q in enumerate(sets):
        got = h2(p)
        check(
            f"Y2-AC1 {tag}: measure {i + 1} shows the {label} text",
            got == norm(q["q"]),
            (got, q["q"]),
        )
        texts = answer_texts(p, "ra")
        want = [norm(x) for x in q["a"]]
        ok = len(texts) == 3 and all(t.startswith(w) for t, w in zip(texts, want))
        check(
            f"Y2-AC1 {tag}: measure {i + 1} shows the {label} answers",
            ok,
            (texts, want),
        )
        p.click('#card [data-ra="0"]')


def t_steps(b):
    ctx, p = new_page(b, "steps")
    reset(p)
    s = rules_sets(p)
    ok = check(
        "Y2-AC1 the page exposes DCCRules.ANIMAL_QUESTIONS and ANIMAL_MEASURES",
        bool(s and s["AQ"] and s["AM"]),
        None if not s else {k: bool(v) for k, v in s.items()},
    )
    if ok:
        start(p, "who", True)
        walk_questions(p, "Animal, questions path", s["AQ"], "ANIMAL_QUESTIONS")
        reset(p)
        start(p, "real", True)
        walk_measures(p, "Animal, measures path", s["AM"], "ANIMAL_MEASURES")
    if s:
        reset(p)
        start(p, "who", False)
        walk_questions(p, "Human, questions path", s["Q"], "QUESTIONS")
        reset(p)
        start(p, "real", False)
        walk_measures(p, "Human, measures path", s["M"], "MEASURES")
    served_checks(check, "Y2-AC1 steps")
    ctx.close()


# ------------------------------------------------------------------ Y2-AC2 path buttons
def t_mode_buttons(b):
    ctx, p = new_page(b, "mode")
    reset(p)
    p.click('#card [data-an="0"]')
    human = mode_texts(p)
    p.click('#card [data-an="1"]')
    an = mode_texts(p)
    check(
        'Y2-AC2 Animal: the questions path button says "as an animal"',
        "as an animal" in an["who"].lower(),
        an["who"],
    )
    check(
        'Y2-AC2 Animal: the measures path button says "tug-of-war"',
        "tug-of-war" in an["real"].lower(),
        an["real"],
    )
    check(
        "Y2-AC2 Animal: the path buttons' text differs from the human text",
        an != human,
        (an, human),
    )
    p.click('#card [data-an="0"]')
    back = mode_texts(p)
    check(
        "Y2-AC2 Human again: the path buttons show the human text",
        back == human,
        (back, human),
    )
    check(
        "Y2-AC2 Human: the path buttons carry neither animal phrase",
        "as an animal" not in back["who"].lower()
        and "tug-of-war" not in back["real"].lower(),
        back,
    )
    # a page opened with Animal already chosen (reload) still shows the animal text
    p.click('#card [data-an="1"]')
    p.fill("#f-sp", "Cat")
    p.reload()
    p.wait_for_selector("#card [data-mode]")
    if p.locator('#card [data-an="1"].sel').count():
        again = mode_texts(p)
        check(
            "Y2-AC2 Animal after a reload: the path buttons still describe the animal sets",
            again == an,
            (again, an),
        )
    served_checks(check, "Y2-AC2 path buttons")
    ctx.close()


# ------------------------------------------------------------------ Y2-AC3 switching clears the answers; aq in the code
def approve_switch(p):
    """ZD5: with answers in the draft, switching Human/Animal asks first; approve it."""
    btn = p.locator('[data-testid="confirm-approve"]')
    try:
        btn.wait_for(state="visible", timeout=3000)
    except Exception:  # noqa: BLE001
        return
    btn.click()
    p.wait_for_timeout(150)


def t_switch(b):
    ctx, p = new_page(b, "switch")
    reset(p)
    start(p, "who", False)
    for _ in range(3):
        p.click('#card [data-a="1"]')
    d = draft(p)
    check(
        "Y2-AC3 setup: three human answers are in the draft",
        d and sum(x >= 0 for x in d["a"]) == 3,
        d and d["a"],
    )
    go(p, 0)
    p.click('#card [data-an="1"]')
    approve_switch(p)
    d = draft(p) or {}
    check(
        "Y2-AC3 choosing Animal resets every answer (a all -1)",
        d.get("a") == [-1] * 8,
        d.get("a"),
    )
    check(
        "Y2-AC3 choosing Animal resets every measure (ra all -1)",
        d.get("ra") == [-1] * 10,
        d.get("ra"),
    )
    check(
        "Y2-AC3 choosing Animal resets the chosen order (ord null)",
        d.get("ord") is None,
        d.get("ord"),
    )
    check(
        "Y2-AC3 choosing Animal sets aq 1 in the draft", d.get("aq") == 1, d.get("aq")
    )
    p.fill("#f-sp", "Cat")
    p.click('#card [data-sz="Small"]')
    click_next(p)
    shown = []
    for i in range(1, 9):
        go(p, i)
        n = selected_answers(p)
        if n:
            shown.append((i, n))
    check(
        "Y2-AC3 after choosing Animal no question step shows a selected answer",
        not shown,
        shown,
    )
    # finish the animal crawler and read its party code
    go(p, 1)
    for _ in range(8):
        p.click('#card [data-a="2"]')
    finish_from_life_path(p, WHISKERS)
    code = party_code(p)
    js = code_json(code)
    check(
        "Y2-AC3 the animal crawler's party code is a DCC5 code",
        code.startswith("DCC5."),
        code[:30],
    )
    check(
        'Y2-AC3 the animal crawler\'s party code carries "aq":1',
        '"aq":1' in js.replace(" ", ""),
        js[:300],
    )
    # back to Human: aq left out
    go(p, 0)
    p.click('#card [data-an="0"]')
    approve_switch(p)
    d = draft(p) or {}
    check(
        "Y2-AC3 choosing Human again leaves aq out of the draft",
        d.get("aq") is None,
        d.get("aq"),
    )
    check(
        "Y2-AC3 choosing Human again resets the answers",
        d.get("a") == [-1] * 8,
        d.get("a"),
    )
    click_next(p)
    for v in HUMAN["a"]:
        p.click(f'#card [data-a="{v}"]')
    finish_from_life_path(p, HUMAN)
    code = party_code(p)
    js = code_json(code)
    check(
        "Y2-AC3 the human crawler's party code is a DCC5 code",
        code.startswith("DCC5."),
        code[:30],
    )
    check(
        'Y2-AC3 the human crawler\'s party code has no "aq"', '"aq"' not in js, js[:300]
    )
    served_checks(check, "Y2-AC3 switching")
    ctx.close()


# ------------------------------------------------------------------ Y2-AC4 Rules view
def t_rules(b):
    ctx, p = new_page(b, "rules")
    reset(p)
    p.click("#t-rules")
    p.wait_for_selector("#v-rules.on")
    heads = [
        norm(x).lower()
        for x in p.evaluate(
            "()=>[...document.querySelectorAll('#v-rules h1,#v-rules h2,#v-rules h3,#v-rules h4')].map(h=>h.textContent)"
        )
    ]
    for name in ("Animal personality questions", "Animal real life measures"):
        check(
            f'Y2-AC4 the Rules view has a "{name}" heading',
            name.lower() in heads,
            heads,
        )
    for name in ("Personality questions", "Real life measures"):
        check(
            f'Y2-AC4 the human "{name}" heading stays beside them',
            name.lower() in heads,
            heads,
        )
    text = norm(p.evaluate("()=>document.querySelector('#v-rules').textContent"))
    s = rules_sets(p)
    if check(
        "Y2-AC4 the page exposes the animal sets", bool(s and s["AQ"] and s["AM"]), None
    ):
        miss = [q["q"] for q in s["AQ"] + s["AM"] if norm(q["q"]) not in text]
        check(
            "Y2-AC4 every animal question and measure is listed in the Rules view",
            not miss,
            miss[:5],
        )
        miss_a = [x[0] for q in s["AQ"] for x in q["a"] if norm(x[0]) not in text]
        check(
            "Y2-AC4 every animal question answer is listed in the Rules view",
            not miss_a,
            miss_a[:5],
        )
    served_checks(check, "Y2-AC4 rules view")
    ctx.close()


def main():
    print(
        f"# test_y_animal_questions.py (builder, SPEC Workstream Y2): {mode_label() if SERVED else 'page ' + PAGE}"
    )
    if SERVED:
        v8cov.reset()
    t0 = time.time()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        section("Y2-AC1 steps", t_steps, b)
        section("Y2-AC2 path buttons", t_mode_buttons, b)
        section("Y2-AC3 switching", t_switch, b)
        section("Y2-AC4 rules view", t_rules, b)
        b.close()
    check(
        "Y2 zero uncaught page errors / console errors across the run",
        not ERRORS,
        ERRORS[:5],
    )
    os.makedirs(REPORTS, exist_ok=True)
    json.dump(
        {
            "suite": "test_y_animal_questions",
            "mode": mode_label(),
            "passed": passed,
            "failed": failed,
        },
        open(REPORTS + "/test_y_animal_questions.json", "w"),
        indent=1,
    )
    print(f"\nPASS {len(passed)}  FAIL {len(failed)}  ({time.time() - t0:.0f}s)")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
