#!/usr/bin/env python3
"""扫描 ARX 采集目录（规格 v0 第 2.5 节的 arx_stage1/ 布局），统计每个任务、每个 session 采了多少，
把结果作为一条 snapshot 追加到采集系列记录里。进度只由本工具产生，不手填。

目录布局（规格 2.5）：
  <root>/T05_wipe_table/sessions.csv
  <root>/T05_wipe_table/<工位目录，如 st2>/s07/T05_st2_s07_e012.<原生格式> + .json
  <root>/T05_wipe_table/discard/...        弃用条，只移动不删除
  <root>/T05_wipe_table/eval/...           闭环评测，不在这里统计

计数口径写在系列记录的 counting_rules 里，这里逐条实现。读不到、对不上的一律进 issues，不猜。
默认只打印（dry-run）；加 --apply 才写回记录。"""
import argparse, csv, datetime, glob, hashlib, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
VERSION = "scan-collection-0.1"
TASK_DIR = re.compile(r"^(T\d{2})(?:_.*)?$")
STEM = re.compile(r"^(T\d{2})_([A-Za-z0-9]+)_(s\d{2})_e(\d+)$")


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def find_series(sid):
    for base in ("records", ".local"):
        p = os.path.join(ROOT, base, "series", sid + ".json")
        if os.path.exists(p):
            return p
    sys.exit(f"找不到采集系列 {sid}（records/series 和 .local/series 都没有）")


def has_native(dirpath, stem):
    """同目录下有 stem.* 的非 json 文件，或名为 stem 的目录，才算有数据文件"""
    for n in os.listdir(dirpath):
        if n == stem and os.path.isdir(os.path.join(dirpath, n)):
            return True
        if n.startswith(stem + ".") and not n.endswith(".json"):
            return True
    return False


def read_sessions_csv(p, issues, tid):
    """返回 {session: split}；列名按 session / split 找，找不到就报错，不猜列"""
    out = {}
    with open(p, encoding="utf-8-sig", newline="") as f:
        rd = csv.DictReader(f)
        cols = {c.strip().lower(): c for c in (rd.fieldnames or [])}
        if "session" not in cols or "split" not in cols:
            issues.append({"level": "error", "task": tid, "text": f"sessions.csv 缺少 session / split 列（读到的列：{list(cols)}）"})
            return out
        for r in rd:
            out[r[cols["session"]].strip()] = r[cols["split"]].strip()
    return out


def scan_task(tdir, tid, plan, issues):
    """返回该任务的统计；plan = {session: {split, episodes}}"""
    res = {"sessions_csv_sha256": None, "warmup": 0, "unmarked": 0, "orphan_json": 0, "discard_reasons": {}, "sessions": {}}
    csvp = os.path.join(tdir, "sessions.csv")
    csv_split = {}
    if os.path.exists(csvp):
        res["sessions_csv_sha256"] = sha256(csvp)
        csv_split = read_sessions_csv(csvp, issues, tid)
        for s, sp in csv_split.items():
            if s in plan and plan[s]["split"] != sp:
                issues.append({"level": "error", "task": tid, "text": f"sessions.csv 里 {s} 的 split={sp}，计划是 {plan[s]['split']}"})
            if s not in plan:
                issues.append({"level": "error", "task": tid, "text": f"sessions.csv 里有计划外的 session {s}"})
    else:
        issues.append({"level": "warn", "task": tid, "text": "没有 sessions.csv（规格要求采集前冻结）"})

    stations, found = set(), {}
    for jp in sorted(glob.glob(os.path.join(tdir, "**", "*.json"), recursive=True)):
        rel = os.path.relpath(jp, tdir).split(os.sep)
        if rel[0] == "eval":
            continue
        in_discard = rel[0] == "discard"
        stem = os.path.splitext(os.path.basename(jp))[0]
        m = STEM.match(stem)
        try:
            d = json.load(open(jp, encoding="utf-8"))
        except Exception as e:
            issues.append({"level": "error", "task": tid, "text": f"{os.path.relpath(jp, tdir)} 不是合法 JSON：{e}"})
            continue
        if not isinstance(d, dict):
            continue
        if not m:
            issues.append({"level": "warn", "task": tid, "text": f"文件名不符合 T??_<工位>_s??_e???：{os.path.relpath(jp, tdir)}"})
            continue
        ftid, st, sess, ep = m.group(1), m.group(2), m.group(3), int(m.group(4))
        if ftid != tid:
            issues.append({"level": "error", "task": tid, "text": f"{os.path.relpath(jp, tdir)} 的任务号是 {ftid}，放在了 {tid} 目录下"})
            continue
        if d.get("session") not in (None, sess):
            issues.append({"level": "error", "task": tid, "text": f"{stem}: sidecar 的 session={d.get('session')}，文件名是 {sess}"})
        if d.get("task") not in (None, tid) and not str(d.get("task")).startswith(tid):
            issues.append({"level": "warn", "task": tid, "text": f"{stem}: sidecar 的 task={d.get('task')}"})
        if not in_discard:
            stations.add(st)
        native = has_native(os.path.dirname(jp), stem)
        found.setdefault((sess, ep), []).append({"d": d, "in_discard": in_discard, "native": native, "stem": stem, "st": st})

    if len(stations) > 1:
        issues.append({"level": "error", "task": tid, "text": f"同一任务出现在多个工位目录 {sorted(stations)}（一个任务只能在一个工位采集）"})

    for (sess, ep), items in sorted(found.items()):
        if len(items) > 1:
            issues.append({"level": "error", "task": tid, "text": f"{sess} 第 {ep} 条出现 {len(items)} 次（重复或 discard 里留了副本），只计一次"})
        pick = next((x for x in items if not x["in_discard"]), items[0])
        d = pick["d"]
        S = res["sessions"].setdefault(sess, {"split": (plan.get(sess) or {}).get("split") or csv_split.get(sess), "kept": 0, "discarded": 0, "hours_kept": 0.0,
                                              "_ops": set(), "_t": []})
        reason = d.get("discard_reason")
        if d.get("warmup") is True or reason == "warmup":
            res["warmup"] += 1
            continue
        if pick["in_discard"] or reason:
            S["discarded"] += 1
            key = str(reason) if reason else "（在 discard/ 里但没写原因）"
            res["discard_reasons"][key] = res["discard_reasons"].get(key, 0) + 1
            continue
        if d.get("kept") is not True:
            res["unmarked"] += 1       # 没有 kept，也没有 discard_reason：不计入已采
            continue
        if not pick["native"]:
            res["orphan_json"] += 1    # 有 sidecar 没数据文件：不计入已采
            continue
        S["kept"] += 1
        dur = d.get("duration_s")
        if isinstance(dur, (int, float)) and dur >= 0:
            S["hours_kept"] += dur / 3600
        else:
            issues.append({"level": "warn", "task": tid, "text": f"{pick['stem']}: duration_s 缺失或不是数字，不计入时长"})
        if d.get("operator"):
            S["_ops"].add(str(d["operator"]))
        if d.get("utc_start"):
            S["_t"].append(str(d["utc_start"]))
    for sess, S in res["sessions"].items():
        S["hours_kept"] = round(S["hours_kept"], 4)
        S["operators"] = len(S.pop("_ops"))
        ts = sorted(S.pop("_t"))
        S["first_utc"], S["last_utc"] = (ts[0], ts[-1]) if ts else (None, None)
    if res["orphan_json"]:
        issues.append({"level": "error", "task": tid, "text": f"{res['orphan_json']} 个 sidecar 找不到数据文件，没有计入已采"})
    if res["unmarked"]:
        issues.append({"level": "warn", "task": tid, "text": f"{res['unmarked']} 条 sidecar 既没有 kept 也没有 discard_reason，没有计入已采"})
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", help="arx_stage1 目录（本机或挂载路径）")
    ap.add_argument("--series", default="cs-rss-arx-stage1")
    ap.add_argument("--root-label", required=True, help="写进记录的目录说明，不要写服务器路径，如“arx_stage1（共享盘）”")
    ap.add_argument("--apply", action="store_true", help="写回系列记录（默认只打印）")
    a = ap.parse_args()

    sp = find_series(a.series)
    rec = json.load(open(sp, encoding="utf-8"))
    plan = {x["session"]: x for x in rec["session_plan"]}
    ids = {t["id"] for t in rec["tasks"]}
    issues, tasks = [], {}
    if not os.path.isdir(a.root):
        sys.exit(f"目录不存在：{a.root}")
    for n in sorted(os.listdir(a.root)):
        p = os.path.join(a.root, n)
        if not os.path.isdir(p):
            continue
        m = TASK_DIR.match(n)
        if not m:
            issues.append({"level": "warn", "task": None, "text": f"忽略不是任务目录的文件夹：{n}"})
            continue
        tid = m.group(1)
        if tid not in ids:
            issues.append({"level": "error", "task": tid, "text": f"目录 {n} 的任务号不在系列的任务清单里"})
            continue
        if tid in tasks:
            issues.append({"level": "error", "task": tid, "text": f"任务 {tid} 有多个目录"})
            continue
        tasks[tid] = scan_task(p, tid, plan, issues)

    # sessions.csv 冻结：和上一次台账比哈希
    prev = rec["snapshots"][-1]["tasks"] if rec["snapshots"] else {}
    for tid, t in tasks.items():
        old = (prev.get(tid) or {}).get("sessions_csv_sha256")
        if old and t["sessions_csv_sha256"] and old != t["sessions_csv_sha256"]:
            issues.append({"level": "error", "task": tid, "text": "sessions.csv 的哈希和上次扫描不同（规格要求采集前冻结，事后不按质量调整）"})

    snap = {"as_of": datetime.datetime.now().astimezone().strftime("%Y-%m-%dT%H:%M%z"), "tool": VERSION, "root_label": a.root_label, "tasks": tasks, "issues": issues}
    # 打印
    tgt = rec["targets"]
    full = tgt["train"] + tgt["val"] + tgt["test"]
    print(f"{rec['id']}  扫描 {snap['as_of']}  目标每任务 {full} 条")
    print(f"{'任务':<22}{'已采':>6}{'目标':>6}{'弃用':>6}{'未标记':>7}{'缺文件':>7}{'练习':>6}{'小时':>8}")
    tot = 0
    for t in rec["tasks"]:
        x = tasks.get(t["id"])
        if not x:
            print(f"{t['id']+' '+t['slug']:<22}{'—':>6}{full:>6}   （没有目录）"); continue
        k = sum(s["kept"] for s in x["sessions"].values()); tot += k
        print(f"{t['id']+' '+t['slug']:<22}{k:>6}{full:>6}{sum(s['discarded'] for s in x['sessions'].values()):>6}{x['unmarked']:>7}{x['orphan_json']:>7}{x['warmup']:>6}{sum(s['hours_kept'] for s in x['sessions'].values()):>8.2f}")
    print(f"合计已采 {tot} / {full * len(rec['tasks'])}")
    for i in issues:
        print(f"[{i['level']}] {i.get('task') or ''} {i['text']}")
    if not a.apply:
        print("（dry-run，没有写回；加 --apply 写入记录）"); return
    rec["snapshots"].append(snap)
    if rec["status"] == "planned" and tot > 0:
        rec["status"] = "collecting"
    json.dump(rec, open(sp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    open(sp, "a").write("\n")
    print("已写回", os.path.relpath(sp, ROOT))


if __name__ == "__main__":
    main()
