#!/usr/bin/env python3
"""真机试验关节曲线出图：native trace / 统一客户端 npz / daemon 运行目录 -> PNG。

每张图一个试验：每个被控臂一个面板，7 条关节各一条实测（实线）+ 命令（虚线）。
native/daemon 无命令对齐问题时只画实测。输出 PNG 到 --out，并打印文件名供上传与回填。
用法见各子命令 --help。只读源数据，不改源文件。
"""
import argparse, json, os, glob
import numpy as np

JOINTS = ["j1", "j2", "j3", "j4", "j5", "j6", "grip"]

def downsample(t, *arrs, maxn=2000):
    n = len(t)
    if n <= maxn:
        return t, arrs
    idx = np.linspace(0, n - 1, maxn).round().astype(int)
    return t[idx], tuple(a[idx] for a in arrs)

def plot_curves(path, title, panels):
    """panels: [(label, t, meas( N,7), cmd(N,7)|None)]"""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(1, len(panels), figsize=(6.5 * len(panels), 4.2), squeeze=False)
    for ax, (label, t, meas, cmd) in zip(axes[0], panels):
        t0 = t[0] if len(t) else 0.0
        x = t - t0
        for j in range(7):
            ax.plot(x, meas[:, j], lw=1.1, label=JOINTS[j] + " meas")
            if cmd is not None:
                ax.plot(x, cmd[:, j], lw=0.7, ls="--", alpha=0.55, label=JOINTS[j] + " cmd")
        ax.set_title(label)
        ax.set_xlabel("s")
        ax.grid(True, alpha=0.3)
        ax.legend(fontsize=7, ncol=2)
    fig.suptitle(title)
    fig.tight_layout()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    fig.savefig(path, dpi=110)
    plt.close(fig)
    return path

def from_native(trace, out):
    rows = [json.loads(l) for l in open(trace) if l.strip()]
    ticks = [r for r in rows if r.get("event") == "tick" and "feedback" in r]
    if not ticks:
        raise SystemExit(f"{trace}: 没有 tick")
    pre = next((r for r in rows if r.get("event") == "preflight"), {})
    sel = pre.get("selected") or ["right"]
    t = np.array([r["monotonic"] for r in ticks], float)
    fb = np.array([r["feedback"] for r in ticks], float)
    ac = np.array([r["action"] for r in ticks], float) if all("action" in r for r in ticks) else None
    panels = []
    for side in sel:
        off = 0 if side == "left" else 7
        panels.append((side, t, fb[:, off:off + 7], ac[:, off:off + 7] if ac is not None else None))
    return plot_curves(out, os.path.basename(trace), panels)

def from_unified(npz_path, out):
    z = np.load(npz_path, allow_pickle=True)
    rows = z["rows"].astype(float)
    t, cmd, meas = rows[:, 0], rows[:, 1:15], rows[:, 15:29]
    t, (cmd, meas) = downsample(t, cmd, meas)
    panels = [("left", t, meas[:, :7], cmd[:, :7]), ("right", t, meas[:, 7:], cmd[:, 7:])]
    return plot_curves(out, os.path.basename(npz_path), panels)

def from_daemon(run_dir, out):
    states = [json.loads(l) for l in open(os.path.join(run_dir, "states.jsonl")) if l.strip()]
    acts = [json.loads(l) for l in open(os.path.join(run_dir, "actions.jsonl")) if l.strip()]
    panels = []
    for side, off in (("left", 0), ("right", 7)):
        ss = [s for s in states if (s.get("joint_indices") or [None])[0] == off]
        if not ss:
            continue
        t = np.array([s["received_at_ns"] for s in ss], float) / 1e9
        meas = np.array([s["joint_positions"] for s in ss], float)
        cmd = None
        if acts:
            ta = np.array([a["submitted_at_ns"] for a in acts], float) / 1e9
            ca = np.array([a["requested_positions"] for a in acts], float)[:, off:off + 7]
            order = np.argsort(ta)
            cmd = np.stack([np.interp(t, ta[order], ca[order, j]) for j in range(7)], axis=1)
        t2, (m2, c2) = downsample(t, meas, cmd) if cmd is not None else (t, (meas, None))
        panels.append((side, t2, m2, c2))
    if not panels:
        raise SystemExit(f"{run_dir}: 没有可用 states")
    return plot_curves(out, os.path.basename(run_dir.rstrip("/")), panels)

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("native", "unified", "daemon"):
        sp = sub.add_parser(name)
        sp.add_argument("src")
        sp.add_argument("--out", required=True)
    a = ap.parse_args()
    fn = {"native": from_native, "unified": from_unified, "daemon": from_daemon}[a.cmd]
    print(fn(a.src, a.out))

if __name__ == "__main__":
    main()
