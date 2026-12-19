"""记录的删除、恢复与“不再导入”清单。

软删除：文件移进 .local/trash/，不进仓库，可以恢复。
清单 records/_deleted.json 会提交，所以别的机器和自动导入器也知道这条不要再加回来。
只写 id、类型、时间和原因，不写记录内容。原因会随仓库公开，别写敏感信息。

注意：仓库是公开的，git 历史里仍然有这条记录以前的内容。删除不等于从历史里抹掉。
真要抹掉得重写历史，那是另一件事，需要单独决定。
"""
import json, os, re, shutil, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
KIND = {"tr-": "runs", "ev-": "evals", "rc-": "recipes", "ds-": "datasets", "cp-": "plans", "st-": "stacks", "xg-": "groups", "vt-": "vendor_tests", "cs-": "series", "dc-": "deployments"}
TYPE = {"tr-": "run", "ev-": "eval", "rc-": "recipe", "ds-": "dataset", "cp-": "plan", "st-": "stack", "xg-": "group", "vt-": "vendor_test", "cs-": "series", "dc-": "deployment"}
BASES = [os.path.join(ROOT, "records"), os.path.join(ROOT, ".local")]
CURVES = [os.path.join(ROOT, "curves"), os.path.join(ROOT, ".local", "curves")]
TOMB = os.path.join(ROOT, "records", "_deleted.json")
TRASH = os.path.join(ROOT, ".local", "trash")


ID_RE = re.compile(r"^(tr|ev|rc|ds|cp|st|xg|vt|cs|dc)-[a-z0-9][a-z0-9-]{0,80}$")


def _prefix(i):
    if not isinstance(i, str) or not ID_RE.match(i):
        raise ValueError(f"id 格式不对: {str(i)[:40]!r}（只允许 tr-/ev-/rc-/ds-/cp-/st-/xg-/vt- 加小写字母、数字、连字符）")
    for p in KIND:
        if i.startswith(p):
            return p
    raise ValueError(f"不认识的 id: {i}（应以 tr-、ev-、rc-、ds-、cp-、st-、xg-、vt- 开头）")


def _jload(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _jdump(p, obj):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)


def is_public(path):
    return os.path.abspath(path).startswith(os.path.join(ROOT, "records") + os.sep)


def locate(i):
    pre = _prefix(i)
    for b in BASES:
        p = os.path.join(b, KIND[pre], i + ".json")
        if os.path.exists(p):
            return p
    return None


def curve_files(i):
    return [os.path.join(c, i + ".json") for c in CURVES if os.path.exists(os.path.join(c, i + ".json"))]


def load_kind(kind):
    out = []
    for b in BASES:
        d = os.path.join(b, kind)
        if os.path.isdir(d):
            for f in sorted(os.listdir(d)):
                if f.endswith(".json"):
                    out.append((os.path.join(d, f), _jload(os.path.join(d, f))))
    return out


def tombstones():
    if not os.path.exists(TOMB):
        return {"version": 1, "entries": []}
    return _jload(TOMB)


def blocked_state(i):
    """已删除(deleted)或不要导入(ignored)返回对应状态，否则 None。导入器写入前调用。"""
    for e in tombstones()["entries"]:
        if e["id"] == i:
            return e["state"]
    return None


def _name(rec):
    return rec.get("name") or f"{rec.get('task', '')} · {rec.get('date', '')}"


def plan(i):
    pre = _prefix(i)
    p = locate(i)
    if not p:
        raise ValueError(f"找不到记录 {i}")
    rec = _jload(p)
    out = {"id": i, "name": _name(rec), "type": TYPE[pre], "delete": [], "modify": [], "blockers": [], "_files": {}}

    def add(rid, rname, rtype, path):
        files = [path] + curve_files(rid)
        out["delete"].append({"id": rid, "name": rname, "type": rtype, "public": is_public(path)})
        out["_files"][rid] = files

    add(i, _name(rec), TYPE[pre], p)
    if pre == "tr-":
        for ep, e in load_kind("evals"):
            if e.get("run_id") == i:
                add(e["id"], _name(e), "eval", ep)
        for _, r in load_kind("runs"):
            if r.get("baseline_id") == i and r["id"] != i:
                out["blockers"].append(f"训练 {r['id']}（{r['name']}）以它为基线，先去改那条的基线，或先删那条")
    elif pre == "ev-":
        rp = locate(rec["run_id"])
        if rp:
            r = _jload(rp)
            for fld in ("evals_closed", "evals_offline"):
                if i in r.get(fld, []):
                    out["modify"].append({"id": r["id"], "what": f"从 {fld} 里去掉 {i}"})
    elif pre == "rc-":
        for _, r in load_kind("runs"):
            if r.get("recipe_id") == i:
                out["blockers"].append(f"训练 {r['id']}（{r['name']}）引用了这个配方")
        for _, c in load_kind("recipes"):
            if c.get("parent_id") == i:
                out["blockers"].append(f"配方 {c['id']}（{c['name']}）以它为 parent")
        for _, c in load_kind("datasets"):
            pass
    elif pre == "ds-":
        for _, r in load_kind("recipes"):
            if i in (r.get("dataset_ids") or []):
                out["blockers"].append(f"配方 {r['id']}（{r['name']}）引用了这个数据集")
        for _, d in load_kind("datasets"):
            if d.get("derived_from") == i:
                out["blockers"].append(f"数据集 {d['id']}（{d['name']}）派生自它")
        for _, g in load_kind("groups"):
            for s in g.get("base_sources", []):
                if i in (s.get("dataset_ids") or []):
                    out["blockers"].append(f"实验组 {g['id']}（{g['name']}）的数据源引用了它")
    elif pre == "cp-":
        for _, d in load_kind("datasets"):
            if d.get("collection_plan_id") == i:
                out["blockers"].append(f"数据集 {d['id']}（{d['name']}）用了这个采集方案")
        for _, p in load_kind("plans"):
            for df in p.get("differs_from", []):
                if df.get("plan_id") == i:
                    out["blockers"].append(f"采集方案 {p['id']} 的对比里引用了它")
    elif pre == "st-":
        for _, r in load_kind("runs"):
            if r.get("stack_id") == i:
                out["blockers"].append(f"训练 {r['id']}（{r['name']}）用了这个训练栈")
    elif pre == "xg-":
        pass
    out["public"] = any(d["public"] for d in out["delete"])
    return out


def public_plan(pl):
    return {k: v for k, v in pl.items() if not k.startswith("_")}


def _add_tomb(entries):
    t = tombstones()
    have = {(e["id"], e["state"]) for e in t["entries"]}
    for e in entries:
        if (e["id"], e["state"]) not in have:
            t["entries"].append(e)
    _jdump(TOMB, t)


def delete(i, reason=""):
    pl = plan(i)
    if pl["blockers"]:
        raise ValueError("不能删除：" + "；".join(pl["blockers"]))
    now = datetime.datetime.now().astimezone()
    dest = os.path.join(TRASH, now.strftime("%Y%m%d-%H%M%S") + "-" + i)
    moved, deleted_ids, tomb = [], [], []
    for d in pl["delete"]:
        for src in pl["_files"][d["id"]]:
            rel = os.path.relpath(src, ROOT)
            dst = os.path.join(dest, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)
            moved.append(rel)
        deleted_ids.append(d["id"])
        if d["public"]:   # 只在 .local 里的样本不进清单
            tomb.append({"id": d["id"], "type": d["type"], "state": "deleted",
                         "at": now.isoformat(timespec="seconds"),
                         "reason": reason if d["id"] == i else f"随 {i} 一起删除"})
    relink = []
    if pl["type"] == "eval":
        rp = locate(_jload(os.path.join(dest, os.path.relpath(pl["_files"][i][0], ROOT)))["run_id"])
        if rp:
            r = _jload(rp)
            for fld in ("evals_closed", "evals_offline"):
                if i in r.get(fld, []):
                    r[fld] = [x for x in r[fld] if x != i]
                    relink.append({"run": r["id"], "field": fld, "id": i})
            _jdump(rp, r)
    if tomb:
        _add_tomb(tomb)
    _jdump(os.path.join(dest, "manifest.json"), {"id": i, "name": pl["name"], "at": now.isoformat(timespec="seconds"),
           "reason": reason, "files": moved, "deleted_ids": deleted_ids, "relink": relink})
    return {"deleted": deleted_ids, "moved": len(moved), "trash": os.path.relpath(dest, ROOT)}


def trash_list():
    out = []
    if os.path.isdir(TRASH):
        for d in sorted(os.listdir(TRASH), reverse=True):
            m = os.path.join(TRASH, d, "manifest.json")
            if os.path.exists(m):
                x = _jload(m)
                x["dir"] = d
                out.append(x)
    return out


def restore(i):
    cand = [x for x in trash_list() if x["id"] == i]
    if not cand:
        raise ValueError(f"回收站里没有 {i}")
    m = cand[0]
    base = os.path.join(TRASH, m["dir"])
    for rel in m["files"]:
        if os.path.exists(os.path.join(ROOT, rel)):
            raise ValueError(f"目标已存在，不覆盖：{rel}")
    for rel in m["files"]:
        dst = os.path.join(ROOT, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(os.path.join(base, rel), dst)
    for rl in m["relink"]:
        rp = locate(rl["run"])
        if rp:
            r = _jload(rp)
            if rl["id"] not in r.setdefault(rl["field"], []):
                r[rl["field"]].append(rl["id"])
                _jdump(rp, r)
    if os.path.exists(TOMB):
        t = tombstones()
        t["entries"] = [e for e in t["entries"] if not (e["id"] in m["deleted_ids"] and e["state"] == "deleted")]
        _jdump(TOMB, t)
    shutil.rmtree(base, ignore_errors=True)
    return {"restored": m["deleted_ids"]}


def ignore(i, reason=""):
    """登记“不要导入”：记录还没进库，但自动导入器以后不要加它。"""
    _prefix(i)
    now = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    _add_tomb([{"id": i, "type": TYPE[_prefix(i)], "state": "ignored", "at": now, "reason": reason}])
    return {"ignored": i}


def _dump1(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, path)


def _txt(v, n=200):
    return str(v)[:n] if v is not None else None


def create_eval(payload):
    """实验测试页发起一轮测试后落盘的草稿评测记录。视频/曲线后续由归档流程补。"""
    if not isinstance(payload, dict):
        raise ValueError("请求体不对")
    run_id = _txt(payload.get("run_id"), 80)
    run_path = locate(run_id) if run_id else None
    if not run_path:
        raise ValueError(f"找不到训练记录 {run_id}")
    run = _jload(run_path)
    result = payload.get("result") or "unlabeled"
    if result not in ("success", "fail", "partial", "invalid", "unlabeled"):
        raise ValueError("result 不认识")
    test_type = payload.get("test_type") or "regular"
    if test_type not in ("regular", "perturbation", "stability"):
        raise ValueError("test_type 不认识")
    pert_kind = payload.get("perturbation_kind")
    perturbation = None
    if test_type == "perturbation":
        if pert_kind not in ("push", "light", "location", "instruction", "other"):
            raise ValueError("扰动测试必须选扰动类型")
        perturbation = {"kind": pert_kind, "note": _txt(payload.get("perturbation_note"))}
    now = datetime.datetime.now().astimezone()
    date = _txt(payload.get("date"), 10) or now.strftime("%Y-%m-%d")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise ValueError("date 格式不对")
    ckpts = [c for c in run.get("checkpoints", []) if c.get("sha256")]
    ck = ckpts[-1] if ckpts else {}
    step = payload.get("step") or ck.get("step") or 10000
    sha = _txt(payload.get("sha256"), 80) or ck.get("sha256")
    client_path = _txt(payload.get("client_path"), 30) or "daemon"
    cfg_map = {"daemon": ("dc-daemon-manager-arx63", "manager /predict（非v1）", 8000),
               "unified": ("dc-unified-arx63", "统一客户端 v1", None),
               "native": ("dc-native-tau0-arx63", "原生客户端 v1", 10089)}
    cfg_id, proto, port = cfg_map.get(client_path, cfg_map["daemon"])
    dur = payload.get("duration_s")
    try:
        dur = float(dur) if dur not in (None, "") else None
    except (TypeError, ValueError):
        raise ValueError("duration_s 不是数字")
    eid = _txt(payload.get("id"), 90)
    if not eid:
        base = run_id[3:] if run_id.startswith("tr-") else run_id
        eid = re.sub(r"[^a-z0-9-]", "-", ("ev-" + base + "-manual-" + now.strftime("%Y%m%d-%H%M%S")).lower())
    _prefix(eid)
    dest = os.path.join(ROOT, "records", "evals", eid + ".json")
    if os.path.exists(dest):
        raise ValueError(f"记录已存在: {eid}")
    rec = {
        "id": eid, "type": "closed_loop", "date": date, "owner": "",
        "run_id": run_id,
        "checkpoint": {"step": int(step), "sha256": sha},
        "task": _txt(payload.get("task"), 60) or "insert-pen",
        "instruction": _txt(payload.get("instruction"), 200) or "Put the pen into the pen holder.",
        "protocol": {"name": "closed-loop-v0", "version": "draft"},
        "deployment": {
            "robot": _txt(payload.get("robot"), 30) or "arx63",
            "driver": _txt(payload.get("driver"), 40),
            "server": {"host": _txt(payload.get("server_host"), 60) or "推理主机5090（manager）",
                       "port": port, "protocol": proto,
                       "started": _txt(payload.get("server_started"), 40),
                       "model_dir": _txt(payload.get("server_model_dir"), 260)},
            "client": {"name": _txt(payload.get("client_name"), 80) or "实验测试页发起", "git_hash": None,
                       "config_id": cfg_id, "config_variant": _txt(payload.get("config_variant"), 120),
                       "config_sha256": _txt(payload.get("config_sha256"), 80),
                       "args": payload.get("client_args") if isinstance(payload.get("client_args"), dict) else {},
                       "loop_hz": None},
            "extra": {"note": _txt(payload.get("note"), 800) or "实验测试页发起；视频与关节曲线待归档流程补齐。"}},
        "prediction": {"text": "", "falsified_if": None, "written_at": None, "after_the_fact": True},
        "closed_loop": {
            "test_type": test_type,
            "perturbation": perturbation,
            "trials": [{"n": 1, "result": result, "duration_s": dur,
                        "failure_mode": _txt(payload.get("failure_mode"), 300),
                        "label_by": _txt(payload.get("label_by"), 60),
                        "run_dir": _txt(payload.get("run_dir"), 160),
                        "videos": [], "curves": [], "note": _txt(payload.get("trial_note"), 800) or ""}],
            "min_trials_required": 3},
        "conclusion": "",
        "tags": [t for t in (payload.get("tags") or []) if isinstance(t, str)][:12],
        "source": {"kind": "manual", "path": "实验测试页发起（admin）",
                   "imported_at": now.isoformat(timespec="seconds"), "importer_version": "exptest-0.1"},
    }
    _dump1(dest, rec)
    return {"created": eid, "path": os.path.relpath(dest, ROOT)}


def label_trial(eval_id, n, result, label_by):
    """看完视频/现场测完后直接标一次试验的成败。只改 result/label_by 两个字段。"""
    path = locate(eval_id)
    if not path:
        raise ValueError(f"找不到评测 {eval_id}")
    if result not in ("success", "fail", "partial", "invalid", "unlabeled"):
        raise ValueError("result 不认识")
    rec = _jload(path)
    trials = ((rec.get("closed_loop") or {}).get("trials") or [])
    for t in trials:
        if t.get("n") == int(n):
            t["result"] = result
            t["label_by"] = _txt(label_by, 60)
            _dump1(path, rec)
            return {"labeled": eval_id, "n": int(n), "result": result}
    raise ValueError(f"评测 {eval_id} 里没有第 {n} 次试验")
