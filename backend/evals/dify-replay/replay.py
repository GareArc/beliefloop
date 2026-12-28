"""Recompute the paired Dify replay from recorded observations, ranks and model votes."""
import json
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
obs, notes, neighbors = {}, {}, defaultdict(list)
cost = Counter()
for line in (ROOT / "replay.jsonl").read_text().splitlines():
    kind, key, *row = json.loads(line)
    if kind == "O":
        obs[key] = row
    elif kind == "I":
        notes[key] = row
    elif kind == "D":
        neighbors[key].append(row)
    else:
        assert kind == "U"
        cost[int(key[1:3]), key[0]] += row[0] + row[1]

assert len({x[0] for x in obs.values()}) == len(obs) == 678
assert list(obs.values()) == sorted(obs.values(), key=lambda x: (x[1], x[0]))


def run(start, mode):
    active, history, retired, rows = {}, set(), {}, []
    seen, predictions = {}, {}
    scope = {k: x[3] for k, x in obs.items()}
    for tick in range(1, 41):
        lo = min(678, 78 + (tick - 1) * 20)
        hi = min(678, lo + 20)
        n = correct = covered = 0
        for i in range(lo, hi):
            if not scope[i]:
                continue
            n += 1
            candidates = obs[i][4 if start == 0 else 5]
            assert all(start <= k < lo if k < 678 else notes[k][0] < lo and start in notes[k][2] for k in candidates)
            labels = [scope[k] for k in candidates if k < 678 or k in active]
            covered += scope[i] in labels[:5]
            predictions[i] = Counter(labels[:3]).most_common(1)[0][0] if labels else None
            correct += scope[i] == predictions[i]

        for k, (i, j, arms, text) in notes.items():
            if mode == "source" or start not in arms or not text or not lo <= i < hi:
                continue
            assert start <= j < lo and obs[i][2:4] == obs[j][2:4]
            scope[k] = scope[i]
            history.add(k)
            active[k] = {k}
            if mode == "exact":
                identity = (*obs[i][2:4], text)
                h = seen.setdefault(identity, k)
                if h != k:
                    active[h].update(active.pop(k))
                    retired[k] = h
                continue
            for h, windows, vote in neighbors[k]:
                if start not in windows or h not in active:
                    continue
                assert notes[h][0] < i and obs[notes[h][0]][2:4] == obs[i][2:4]
                if mode == "dream" and vote == "Y":
                    active[h].update(active.pop(k))
                    retired[k] = h
                    break
        assert {x for refs in active.values() for x in refs} == history
        assert len(retired) + len(active) == len(history)
        rows.append([tick, hi - start + len(active), len(retired), n, correct, covered])
    assert all(x[1:3] == rows[29][1:3] and x[3:] == [0, 0, 0] for x in rows[30:])
    return rows, retired, predictions


if __name__ == "__main__":
    print("history,arm,tick,active,retired,queries,correct,covered")
    for start in (0, 78):
        for mode in ("source", "write", "exact", "dream"):
            rows, retired, _ = run(start, mode)
            for row in rows:
                print(78 - start, mode, *row, sep=",")
    import sys
    print("Shared experimental token ledger (all attempts)", file=sys.stderr)
    for t in range(1, 41):
        print(t, cost[t, "I"], cost[t, "D"], file=sys.stderr)
    for start in (0, 78):
        _, _, baseline = run(start, "write")
        for mode in ("source", "write", "exact", "dream"):
            rows, retired, pred = run(start, mode)
            gained = sum(pred[i] == obs[i][3] != baseline[i] for i in pred)
            lost = sum(baseline[i] == obs[i][3] != pred[i] for i in pred)
            identical = sum(notes[i][3] == notes[j][3] for i, j in retired.items())
            print(78 - start, mode, "active, identical, hits, covered, gained, lost",
                  rows[-1][1], identical, sum(x[4] for x in rows),
                  sum(x[5] for x in rows), gained, lost, file=sys.stderr)
