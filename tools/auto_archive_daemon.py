#!/usr/bin/env python3
"""daemon 真机运行目录 -> 评测草稿（未标注）。

运行结束监听的基本单元：扫 63 号机已结束的 insertpens run，按 end_reason
自动分类失败方式，生成一条 unlabeled 评测记录草稿（视频/曲线由归档流程补）。
扰动不猜：只有运行目录旁的 perturbation_marks.json 明确标记时才写维度，
否则按常规测试。分类只是初判，最终成败仍由人看视频标注。

用法（本机样例干跑）:
  python3 tools/auto_archive_daemon.py --runs-dir <本地运行目录根> --dry-run
用法（正式落盘）:
  python3 tools/auto_archive_daemon.py --runs-dir <本地运行目录根> \
      --run-id tr-t07-n110-v4-r-h1000 --sha256 <64位哈希> --write
监视模式（轮询 63，只处理新结束且未归档的轮次，同样需要 --run-id/--sha256）:
  python3 tools/auto_archive_daemon.py --watch --interval 30 \
      --run-id ... --sha256 ... --write
"""
import argparse, datetime, json, os, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

TAXONOMY = [
    ("protection_wall", "保护停机：墙间隙/奇异点", ["wall clearance", "singularity"]),
    ("protection_current", "保护停机：电流限值", ["current limit"]),
    ("protection_joint", "保护停机：关节限位", ["joint limit"]),
    ("connection", "推理连接中断", ["409", "Conflict", "connection", "ConnectionError"]),
    ("timeout", "超时停机", ["timeout", "deadline", "stale"]),
    ("user_stop", "手动停止（成败待判定）", ["stopped by user"]),
]
LABEL = {k: v for k, v, _ in TAXONOMY}
LABEL["completed_unknown"] = "正常结束（成败待判定）"
LABEL["error_unknown"] = "错误结束（待判定）"


def classify(end_reason, error):
    text = " ".join(x for x in (end_reason, error) if x)
    low = text.lower()
    for key, _label, pats in TAXONOMY:
        if any(p.lower() in low for p in pats):
            return key
    if text.strip():
        return "error_unknown"
    return "completed_unknown"


def read_local_run(path):
    md = json.load(open(os.path.join(path, "metadata.json"), encoding="utf-8"))

    def lines(name):
        p = os.path.join(path, name)
        if not os.path.exists(p):
            return 0
        with open(p, "rb") as f:
            return sum(1 for _ in f)

    frames = {}
    vp = os.path.join(path, "videos", "metadata.json")
    if os.path.exists(vp):
        vd = json.load(open(vp, encoding="utf-8"))
        frames = {k: v.get("frames") for k, v in (vd.get("cameras") or {}).items()}
    dur = None
    if md.get("end_monotonic_ns") and md.get("start_monotonic_ns"):
        dur = round((md["end_monotonic_ns"] - md["start_monotonic_ns"]) / 1e9, 1)
    return {
        "run_dir": os.path.basename(path.rstrip("/")),
        "state": md.get("state"),
        "end_reason": md.get("end_reason"),
        "error": md.get("error"),
        "duration_s": dur,
        "chunks": lines("chunks.jsonl"),
        "actions": lines("actions.jsonl"),
        "frames": frames,
        "start_beijing": md.get("start_beijing"),
    }


def fetch_ssh_runs(host_path):
    py = (
        "import json,os,sys,glob\n"
        "root=sys.argv[1]\n"
        "for p in sorted(glob.glob(root+'/*insertpens*')):\n"
        "    try:\n"
        "        md=json.load(open(p+'/metadata.json'))\n"
        "    except Exception:\n"
        "        continue\n"
        "    def n(f):\n"
        "        q=os.path.join(p,f)\n"
        "        return sum(1 for _ in open(q,'rb')) if os.path.exists(q) else 0\n"
        "    frames={}\n"
        "    vp=p+'/videos/metadata.json'\n"
        "    if os.path.exists(vp):\n"
        "        frames={k:v.get('frames') for k,v in (json.load(open(vp)).get('cameras') or {}).items()}\n"
        "    dur=round((md['end_monotonic_ns']-md['start_monotonic_ns'])/1e9,1) if md.get('end_monotonic_ns') and md.get('start_monotonic_ns') else None\n"
        "    print(json.dumps({'run_dir':os.path.basename(p),'state':md.get('state'),'end_reason':md.get('end_reason'),'error':md.get('error'),'duration_s':dur,'chunks':n('chunks.jsonl'),'actions':n('actions.jsonl'),'frames':frames,'start_beijing':md.get('start_beijing')}))\n"
    )
    host, _, remote = host_path.partition(":")
    remote_cmd = "~/miniconda3/envs/act/bin/python - " + remote + " <<'PYEOF'\n" + py + "PYEOF"
    out = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=15", "-o", "BatchMode=yes", host, remote_cmd],
        capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"ssh 读取失败: {out.stderr.strip()[-300:]}")
    return [json.loads(l) for l in out.stdout.splitlines() if l.strip()]


def archived_run_dirs():
    seen = set()
    d = os.path.join(ROOT, "records", "evals")
    for f in os.listdir(d):
        if not f.endswith(".json"):
            continue
        try:
            e = json.load(open(os.path.join(d, f), encoding="utf-8"))
        except Exception:
            continue
        for t in (e.get("closed_loop") or {}).get("trials") or []:
            if t.get("run_dir"):
                seen.add(t["run_dir"])
    return seen


def make_draft(info, args, marks):
    mark = (marks or {}).get(info["run_dir"]) or {}
    cat = classify(info.get("end_reason"), info.get("error"))
    test_type = mark.get("test_type") or "regular"
    pert = None
    if test_type == "perturbation":
        pert = {"kind": mark.get("perturbation_kind") or "other",
                "note": mark.get("perturbation_note")}
    now = datetime.datetime.now().astimezone()
    slug = re.sub(r"[^a-z0-9-]", "-", info["run_dir"].lower())[:60]
    eid = f"ev-auto-{slug}"
    if not re.fullmatch(r"ev-[a-z0-9][a-z0-9-]*", eid):
        eid = "ev-auto-" + now.strftime("%Y%m%d-%H%M%S")
    frames_txt = "、".join(f"{k}{v}帧" for k, v in sorted((info.get("frames") or {}).items())) or "无视频元数据"
    note = (f"auto_archive_daemon 自动生成草稿；end_reason={info.get('end_reason')}；"
            f"分类={cat}（{LABEL[cat]}，初判待人工确认）；chunks={info.get('chunks')}、actions={info.get('actions')}；{frames_txt}。"
            f"视频与关节曲线待归档流程从 63 运行目录补齐。")
    return cat, {
        "id": eid, "type": "closed_loop", "date": now.strftime("%Y-%m-%d"), "owner": "",
        "run_id": args.run_id,
        "checkpoint": {"step": int(args.step or 10000), "sha256": args.sha256},
        "task": "insert-pen", "instruction": "Put the pen into the pen holder.",
        "protocol": {"name": "closed-loop-v0", "version": "draft"},
        "deployment": {
            "robot": "arx63", "driver": None,
            "server": {"host": "推理主机5090（manager）", "port": 8000,
                       "protocol": "manager /predict（非v1）", "started": None, "model_dir": args.server_model_dir},
            "client": {"name": "inference_client_dev daemon（auto_archive 草稿）", "git_hash": None,
                       "config_id": "dc-daemon-manager-arx63", "config_variant": args.config_variant,
                       "config_sha256": "540a9e64be4a0965c699ad3cb9951c1b6dd1572b4947b670021089fc8d81e1d7",
                       "args": {"plan": "rtc", "control_hz": 30, "inference_every": 20,
                                "ensemble_decay": 0.01, "mode": "live", "recording_video": True},
                       "loop_hz": None},
            "extra": {"note": note}},
        "prediction": {"text": "", "falsified_if": None, "written_at": None, "after_the_fact": True},
        "closed_loop": {
            "test_type": test_type, "perturbation": pert,
            "trials": [{"n": 1, "result": "unlabeled", "duration_s": info.get("duration_s"),
                        "failure_mode": LABEL[cat], "label_by": None,
                        "run_dir": info["run_dir"], "videos": [], "curves": [], "note": note}],
            "min_trials_required": 3},
        "conclusion": "",
        "tags": ["auto-archive", test_type, "daemon-client", "manager-predict", "63-realrobot"],
        "source": {"kind": "manual", "path": f"63号机 runs/{info['run_dir']}（auto_archive_daemon）",
                   "imported_at": now.isoformat(timespec="seconds"), "importer_version": "auto-archive-0.1"},
    }


def scan(args, marks):
    if args.ssh:
        infos = fetch_ssh_runs(args.ssh)
    else:
        root = args.runs_dir
        infos = []
        for name in sorted(os.listdir(root)):
            p = os.path.join(root, name)
            if os.path.isdir(p) and os.path.exists(os.path.join(p, "metadata.json")):
                infos.append(read_local_run(p))
    done = archived_run_dirs()
    for info in infos:
        if info.get("end_reason") is None and not info.get("error"):
            continue  # 还在跑
        cat = classify(info.get("end_reason"), info.get("error"))
        mark = (marks or {}).get(info["run_dir"]) or {}
        status = "已归档" if info["run_dir"] in done else "待归档"
        print(f"{info['run_dir']} | {status} | 分类={cat}（{LABEL[cat]}） | "
              f"dur={info.get('duration_s')} chunks={info.get('chunks')} actions={info.get('actions')} "
              f"frames={info.get('frames')} | 维度标记={mark.get('test_type','regular')}")
        if args.write and info["run_dir"] not in done:
            if not args.run_id or not args.sha256:
                print("  --write 需要 --run-id 与 --sha256（当前 manager 加载的模型），本次跳过落盘")
                continue
            _cat, rec = make_draft(info, args, marks)
            dest = os.path.join(ROOT, "records", "evals", rec["id"] + ".json")
            if os.path.exists(dest):
                continue
            with open(dest, "w", encoding="utf-8") as f:
                json.dump(rec, f, ensure_ascii=False, indent=1)
                f.write("\n")
            print(f"  已落盘草稿 {rec['id']}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs-dir", help="本地运行目录根（每子目录一个 run，含 metadata.json）")
    ap.add_argument("--ssh", help="形如 arx@192.168.31.218:~/inference-client-data/runs")
    ap.add_argument("--marks", help="扰动标记 JSON：{run_dir:{test_type,perturbation_kind,perturbation_note}}")
    ap.add_argument("--run-id")
    ap.add_argument("--sha256")
    ap.add_argument("--step", type=int)
    ap.add_argument("--config-variant")
    ap.add_argument("--server-model-dir")
    ap.add_argument("--write", action="store_true", help="生成未标注评测草稿 JSON（默认只干跑打印）")
    ap.add_argument("--watch", action="store_true", help="轮询监视模式（需 --ssh 与 --run-id/--sha256/--write）")
    ap.add_argument("--interval", type=int, default=30)
    a = ap.parse_args()
    if not a.watch and not a.runs_dir and not a.ssh:
        ap.error("--runs-dir 或 --ssh 必填其一")
    if a.watch and not (a.ssh and a.write):
        ap.error("--watch 需要 --ssh 与 --write")
    marks = {}
    if a.marks:
        marks = json.load(open(a.marks, encoding="utf-8"))
    while True:
        try:
            scan(a, marks)
        except Exception as e:
            print(f"扫描失败（下轮重试）: {e}", file=sys.stderr)
        if not a.watch:
            break
        time.sleep(max(5, a.interval))


if __name__ == "__main__":
    main()
