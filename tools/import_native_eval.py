#!/usr/bin/env python3
"""Native stackcups_execute trace -> RealRecord eval draft.

Input: one or more execute_*.jsonl traces from the native (non-unified) client.
Each trace becomes one unlabeled trial. No verdicts, no invented videos or
hashes: outcome stays unlabeled until a person watches/labels the run.
"""
import argparse, json, os, statistics, sys
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

VERSION = "native-trace-0.2"


def read_trace(path):
    events = []
    for line in Path(path).read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except Exception:
            continue
    return events


def trial_from_trace(path, n, seconds_arg):
    events = read_trace(path)
    times = [e.get("monotonic") for e in events if isinstance(e.get("monotonic"), (int, float))]
    duration = (times[-1] - times[0]) if len(times) >= 2 else None
    if duration is not None and duration <= 0:
        duration = None
    if duration is None:
        duration = seconds_arg
    ticks = [e for e in events if e.get("event") == "tick"]
    loop_hz = None
    if len(ticks) >= 3:
        dts = [b.get("monotonic", 0) - a.get("monotonic", 0) for a, b in zip(ticks, ticks[1:])]
        dts = [d for d in dts if d and d > 0]
        if dts:
            med = statistics.median(dts)
            loop_hz = round(1.0 / med, 1) if med else None
    published = 0
    fault_reason = None
    plans = warmups = 0
    blockers = None
    for e in events:
        if e.get("event") == "plan":
            plans += 1
        elif e.get("event") == "warmup":
            warmups += 1
        elif e.get("event") == "fault":
            fault_reason = e.get("reason")
        elif e.get("event") == "preflight":
            blockers = e.get("blockers")
        if isinstance(e.get("commands_published"), (int, float)):
            published = max(published, int(e["commands_published"]))
    note_parts = [
        f"native trace {Path(path).name}",
        f"published={published}",
        f"plans={plans}",
        f"warmups={warmups}",
    ]
    if blockers:
        note_parts.append(f"blockers={blockers}")
    if fault_reason:
        note_parts.append(f"fault={fault_reason}")
    return {
        "n": n,
        "result": "unlabeled",
        "duration_s": round(float(duration), 1) if duration is not None else None,
        "failure_mode": fault_reason,
        "label_by": None,
        "run_dir": Path(path).name,
        "videos": [],
        "note": "；".join(note_parts),
    }, loop_hz, published


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("traces", nargs="+", help="execute_*.jsonl trace files, in trial order")
    ap.add_argument("--id", required=True)
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--step", type=int, required=True)
    ap.add_argument("--weight-sha256", required=True)
    ap.add_argument("--date", required=True, help="YYYY-MM-DD (trace monotonic clock has no date)")
    ap.add_argument("--owner", default="")
    ap.add_argument("--task", default="insert-pen")
    ap.add_argument("--instruction", default="Put the pen into the pen holder.")
    ap.add_argument("--robot", default="arx63")
    ap.add_argument("--driver", default=None, help="e.g. kd=5; leave empty if unknown")
    ap.add_argument("--server-url", default="http://127.0.0.1:10089", help="推理服务地址（真机上填实际服务地址，本机占位默认 127.0.0.1:10089）")
    ap.add_argument("--server-started", default=None)
    ap.add_argument("--server-model-dir", default="robopretrain/t07_insertpen_ft_n110/t07_n110__v4_R_h1000/checkpoint-10000")
    ap.add_argument("--server-protocol", default="arx_lift2s_command_http_v1")
    ap.add_argument("--arm", default="right")
    ap.add_argument("--grippers", default="hold", choices=("hold", "model"))
    ap.add_argument("--seconds", type=float, default=None)
    ap.add_argument("--execute", action="store_true", help="record that this draft came from an --execute run (still unlabeled)")
    ap.add_argument("--client-git", default=None)
    ap.add_argument("--config-id", default="dc-native-tau0-arx63", help="关联的部署配置记录 id（records/deployments）")
    ap.add_argument("--config-variant", default=None, help="当次 execution.yaml 变体名，如 原件审核版 / T07 中间版（放宽下限）/ T07 当前盘上版（再放宽电流/堵转）；轨迹本身不记录，须由操作者按当次文件确认")
    ap.add_argument("--config-sha256", default=None, help="当次 execution.yaml 的 sha256（见部署配置记录的变体表）")
    ap.add_argument("--tag", action="append", default=[])
    ap.add_argument("--out", default=".")
    a = ap.parse_args()

    # respect the deleted-records list, same as the unified importer
    root = Path(__file__).resolve().parent.parent
    deleted_path = root / "records/_deleted.json"
    if deleted_path.exists():
        try:
            deleted = json.loads(deleted_path.read_text(encoding="utf-8"))
            ids = set()
            for v in (deleted.values() if isinstance(deleted, dict) else []):
                if isinstance(v, list):
                    ids.update(str(x) for x in v)
                elif isinstance(v, dict):
                    ids.update(str(x) for x in v.keys())
            if a.id in ids:
                sys.exit(f"{a.id} is in the deleted list; not importing.")
        except SystemExit:
            raise
        except Exception:
            pass

    trials, hzs = [], []
    for i, path in enumerate(a.traces, 1):
        t, hz, _pub = trial_from_trace(path, i, a.seconds)
        trials.append(t)
        if hz:
            hzs.append(hz)
    parsed = urlparse(a.server_url)
    rec = {
        "id": a.id,
        "type": "closed_loop",
        "date": a.date,
        "owner": a.owner,
        "run_id": a.run_id,
        "checkpoint": {"step": a.step, "sha256": a.weight_sha256},
        "task": a.task,
        "instruction": a.instruction,
        "protocol": {"name": "closed-loop-v0", "version": "draft"},
        "deployment": {
            "robot": a.robot,
            "driver": a.driver,
            "server": {
                "host": "推理主机5090",
                "port": parsed.port,
                "protocol": a.server_protocol,
                "started": a.server_started,
                "model_dir": a.server_model_dir,
            },
            "client": {
                "name": "stackcups_execute.py (native, T07 copy)",
                "git_hash": a.client_git,
                "config_id": a.config_id,
                "config_variant": a.config_variant,
                "config_sha256": a.config_sha256,
                "args": {
                    "seconds": a.seconds,
                    "arm": a.arm,
                    "grippers": a.grippers,
                    "execute": bool(a.execute),
                    "server_port": parsed.port,
                },
                "loop_hz": round(sum(hzs) / len(hzs), 1) if hzs else None,
            },
            "extra": {"loop_hz_per_trial": hzs},
        },
        "prediction": {"text": "", "falsified_if": None, "written_at": None, "after_the_fact": True},
        "closed_loop": {"trials": trials, "min_trials_required": 3},
        "conclusion": "",
        "tags": ["t07-insert-pen", "native-client", "63-realrobot"] + list(a.tag),
        "source": {
            "kind": "auto-import",
            "path": "arx63 native execute trace (t07_native_client)",
            "imported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "importer_version": VERSION,
        },
    }
    out_dir = Path(a.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{a.id}.json"
    out.write_text(json.dumps(rec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("wrote", out, f"| {len(trials)} trials, unlabeled, no videos, no prediction")


if __name__ == "__main__":
    main()
