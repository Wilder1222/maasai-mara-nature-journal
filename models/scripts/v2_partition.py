"""v2 board: Master_Cutter partition of the 20 x 20 m board into 10 puzzle plates.

Run inside the live Blender (Blender MCP). Pure geometry: writes models/work/board/partition.json
with, per plate, the region outline (CCW) and which outline points lie on the outer board edge.

Board frame (Blender, Z up): x, y in [-10, 10]. The app camera looks from (-x, -y), so
(-10, -10) is the near corner, (10, 10) the far corner (top of the screen).
"""
import json
import math
import os
import random

ROOT = r'D:\study\projects\maasai-mara'
OUT = os.path.join(ROOT, 'models', 'work', 'board', 'partition.json')

N = {
    'C00': (-10, -10), 'C10': (10, -10), 'C11': (10, 10), 'C01': (-10, 10),
    'B1': (-3.4, -10), 'B2': (3.2, -10), 'T1': (-2.8, 10), 'T2': (3.6, 10),
    'L1': (-10, -4.1), 'L2': (-10, 3.8), 'R1': (10, -3.5), 'R2': (10, 4.3),
    'P1': (-3.4, -3.7), 'P2': (3.2, -3.9), 'Q1': (-4.4, -3.85), 'Q2': (4.2, -3.75),
    'U1': (-4.4, 3.9), 'U2': (4.2, 4.15), 'V1': (-2.8, 4.0), 'V2': (3.6, 4.1),
}


def lerp(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


N['S1'] = lerp(N['Q1'], N['U1'], 0.68)
N['S2'] = lerp(N['Q2'], N['U2'], 0.30)

# name: (start, end, tab side: +1 knob to the left of start->end, -1 right, 0 none)
INNER = {
    'B1P1': ('B1', 'P1', +1), 'B2P2': ('B2', 'P2', -1),
    'L1Q1': ('L1', 'Q1', +1), 'Q1P1': ('Q1', 'P1', 0), 'P1P2': ('P1', 'P2', -1),
    'P2Q2': ('P2', 'Q2', 0), 'Q2R1': ('Q2', 'R1', +1),
    'Q1S1': ('Q1', 'S1', -1), 'S1U1': ('S1', 'U1', 0), 'Q2S2': ('Q2', 'S2', +1), 'S2U2': ('S2', 'U2', -1),
    'S1S2': ('S1', 'S2', +1),
    'L2U1': ('L2', 'U1', -1), 'U1V1': ('U1', 'V1', 0), 'V1V2': ('V1', 'V2', +1), 'V2U2': ('V2', 'U2', 0),
    'U2R2': ('U2', 'R2', -1), 'V1T1': ('V1', 'T1', +1), 'V2T2': ('V2', 'T2', -1),
}
OUTER = {
    'C00B1': ('C00', 'B1'), 'B1B2': ('B1', 'B2'), 'B2C10': ('B2', 'C10'), 'C10R1': ('C10', 'R1'),
    'R1R2': ('R1', 'R2'), 'R2C11': ('R2', 'C11'), 'C11T2': ('C11', 'T2'), 'T2T1': ('T2', 'T1'),
    'T1C01': ('T1', 'C01'), 'C01L2': ('C01', 'L2'), 'L2L1': ('L2', 'L1'), 'L1C00': ('L1', 'C00'),
}
# Plate id (app tile id), v2 doc plate, cycle of (edge, forward)
REGIONS = {
    'zebra': ('4.7', [('C00B1', 1), ('B1P1', 1), ('Q1P1', 0), ('L1Q1', 0), ('L1C00', 1)]),
    'cheetah': ('4.8', [('B1B2', 1), ('B2P2', 1), ('P1P2', 0), ('B1P1', 0)]),
    'hippo': ('4.10', [('B2C10', 1), ('C10R1', 1), ('Q2R1', 0), ('P2Q2', 0), ('B2P2', 0)]),
    'buffalo': ('4.5', [('L1Q1', 1), ('Q1S1', 1), ('S1U1', 1), ('L2U1', 0), ('L2L1', 1)]),
    'rhino': ('4.4', [('Q1P1', 1), ('P1P2', 1), ('P2Q2', 1), ('Q2S2', 1), ('S1S2', 0), ('Q1S1', 0)]),
    'wildebeest': ('4.9', [('Q2R1', 1), ('R1R2', 1), ('U2R2', 0), ('S2U2', 0), ('Q2S2', 0)]),
    'lion': ('4.3', [('S1S2', 1), ('S2U2', 1), ('V2U2', 0), ('V1V2', 0), ('U1V1', 0), ('S1U1', 0)]),
    'elephant': ('4.2', [('L2U1', 1), ('U1V1', 1), ('V1T1', 1), ('T1C01', 1), ('C01L2', 1)]),
    'giraffe': ('4.6', [('V1V2', 1), ('V2T2', 1), ('T2T1', 1), ('V1T1', 0)]),
    'leopard': ('4.1', [('V2U2', 1), ('U2R2', 1), ('R2C11', 1), ('C11T2', 1), ('V2T2', 0)]),
}


def catmull(pts, step):
    """Centripetal-ish Catmull-Rom through pts, resampled to about `step` spacing."""
    out = []
    P = [pts[0]] + pts + [pts[-1]]
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        seg = math.dist(p1, p2)
        n = max(1, int(math.ceil(seg / step)))
        for k in range(n):
            t = k / n
            t2, t3 = t * t, t * t * t
            x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
            y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
            out.append((x, y))
    out.append(pts[-1])
    return out


def inner_edge(name, a, b, side, step=0.04):
    rnd = random.Random(name)
    A, B = N[a], N[b]
    L = math.dist(A, B)
    ux, uy = (B[0] - A[0]) / L, (B[1] - A[1]) / L
    nx, ny = -uy, ux
    amp = 0.32 if L > 3 else 0.06
    k = rnd.choice([1.0, 1.5, 2.0]) if L > 3 else 1.0
    ph = rnd.uniform(0, math.tau)

    def wig(s):
        t = s / L
        return math.sin(math.pi * t) * amp * math.sin(math.tau * k * t + ph)

    local = []
    if side and L > 2.5:
        sc = L * (0.5 + rnd.uniform(-0.08, 0.08))
        a_, b_, c_, h_, r_ = 0.50, 0.21, 0.30, 0.62, 0.37
        s0, s1 = sc - a_ - 0.12, sc + a_ + 0.12
        s = 0.0
        while s < s0:
            local.append((s, 0.0)); s += 0.3
        knob = [(sc - a_, 0.0), (sc - b_, c_)]
        for ang in range(210, -31, -30):
            r = math.radians(ang)
            knob.append((sc + r_ * math.cos(r), h_ + r_ * math.sin(r)))
        knob += [(sc + b_, c_), (sc + a_, 0.0)]
        local += [(x, y * side) for x, y in knob]
        s = s1
        while s < L:
            local.append((s, 0.0)); s += 0.3
        local.append((L, 0.0))
    else:
        n = max(2, int(L / 0.3))
        local = [(L * i / n, 0.0) for i in range(n + 1)]
    pts = [(A[0] + ux * s + nx * (d + wig(s)), A[1] + uy * s + ny * (d + wig(s))) for s, d in local]
    pts[0], pts[-1] = A, B
    return catmull(pts, step)


def outer_edge(a, b, step=0.04):
    A, B = N[a], N[b]
    n = max(1, int(math.ceil(math.dist(A, B) / step)))
    return [lerp(A, B, i / n) for i in range(n + 1)]


def build():
    edges = {k: inner_edge(k, *v) for k, v in INNER.items()}
    edges.update({k: outer_edge(*v) for k, v in OUTER.items()})
    plates = {}
    for pid, (doc, cycle) in REGIONS.items():
        pts, outer = [], []
        for name, fwd in cycle:
            e = edges[name] if fwd else list(reversed(edges[name]))
            is_outer = name in OUTER
            for p in e[:-1]:
                pts.append(p)
                outer.append(is_outer)
        area = 0.5 * sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
        plates[pid] = {'doc': doc, 'outline': [[round(x, 4), round(y, 4)] for x, y in pts], 'outer': outer, 'area': round(area, 2)}
    return {'board': [-10, -10, 10, 10], 'nodes': N, 'plates': plates}


def main():
    data = build()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    return data


if __name__ == '__main__':
    d = main()
    print({k: (v['doc'], v['area'], len(v['outline'])) for k, v in d['plates'].items()})
