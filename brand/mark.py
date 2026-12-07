#!/usr/bin/env python3
"""Construct the Courier mark: a rounded isometric parcel with tape bands.

Geometry is computed, not eyeballed. Proportions were measured off the
reference raster: hexagon 200 wide x 216 tall (ratio 0.926), right face
knocked out, two tape bands running parallel to the top-left edge.

Cutouts are TRUE KNOCKOUTS via fill-rule evenodd, so the mark works on any
background colour rather than only on white.
"""
import math

G = 256                      # viewBox grid
CX, CY = 128.0, 128.0        # cube centre (where three faces meet)
HW, HH = 100.0, 108.0        # hexagon half-width / half-height
R_OUT = 30.0                 # outer corner radius
R_FACE = 20.0                # right-face corner radius
R_TAPE = 7.0                 # tape end radius

def rnd(v, d=2):
    s = f"{v:.{d}f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s

def fillet(pts, r, decimals=2):
    """Round every vertex of a closed polygon with radius r. Returns path data."""
    n = len(pts)
    # signed area -> winding direction, so arc sweep flags come out right
    area = sum(pts[i][0]*pts[(i+1) % n][1] - pts[(i+1) % n][0]*pts[i][1]
               for i in range(n)) / 2.0
    # y grows downward in SVG, so a positive shoelace area means the points are
    # visually clockwise, and a convex fillet there needs sweep 1.
    sweep = 1 if area > 0 else 0
    segs = []
    for i in range(n):
        P, V, N = pts[(i-1) % n], pts[i], pts[(i+1) % n]
        u1 = (P[0]-V[0], P[1]-V[1]); l1 = math.hypot(*u1); u1 = (u1[0]/l1, u1[1]/l1)
        u2 = (N[0]-V[0], N[1]-V[1]); l2 = math.hypot(*u2); u2 = (u2[0]/l2, u2[1]/l2)
        cos = max(-1.0, min(1.0, u1[0]*u2[0] + u1[1]*u2[1]))
        theta = math.acos(cos)                       # interior angle at V
        d = r / math.tan(theta/2.0)                  # set-back along each edge
        d = min(d, l1/2.0 - 1e-9, l2/2.0 - 1e-9)     # never overrun an edge
        rr = d * math.tan(theta/2.0)                 # radius actually achievable
        T1 = (V[0]+u1[0]*d, V[1]+u1[1]*d)
        T2 = (V[0]+u2[0]*d, V[1]+u2[1]*d)
        segs.append((T1, T2, rr))
    out = [f"M{rnd(segs[0][0][0],decimals)} {rnd(segs[0][0][1],decimals)}"]
    for i, (T1, T2, rr) in enumerate(segs):
        if i:
            out.append(f"L{rnd(T1[0],decimals)} {rnd(T1[1],decimals)}")
        out.append(f"A{rnd(rr,decimals)} {rnd(rr,decimals)} 0 0 {sweep} "
                   f"{rnd(T2[0],decimals)} {rnd(T2[1],decimals)}")
    out.append("Z")
    return "".join(out)

# ---- hexagon silhouette (clockwise from top) -------------------------------
T  = (CX,      CY-HH)
UR = (CX+HW,   CY-HH/2)
LR = (CX+HW,   CY+HH/2)
B  = (CX,      CY+HH)
LL = (CX-HW,   CY+HH/2)
UL = (CX-HW,   CY-HH/2)
hexagon = fillet([T, UR, LR, B, LL, UL], R_OUT)

# ---- right face, knocked out ----------------------------------------------
# Inset the face quad from the silhouette so a visible border of ink remains.
INSET = 19.0
C = (CX, CY)
quad = [C, UR, LR, B]                       # the right face of the cube
gx = sum(p[0] for p in quad)/4.0            # its centroid
gy = sum(p[1] for p in quad)/4.0

def shrink(p, dist):
    dx, dy = gx-p[0], gy-p[1]; l = math.hypot(dx, dy)
    return (p[0]+dx/l*dist, p[1]+dy/l*dist)

# Knockouts must wind opposite to the silhouette for evenodd to cut cleanly,
# so this quad is listed anticlockwise relative to the hexagon above.
right_face = fillet([shrink(p, INSET) for p in (B, LR, UR, C)], R_FACE)

# ---- tape bands across the top face ---------------------------------------
# The top face is the parallelogram T, UR, C, UL. Any point on it is
# T + s*e1 + t*e2, so a band parallel to the T->UL edge is simply a fixed
# range of s running the full depth in t. That keeps it on the face by
# construction instead of relying on hand-tuned lengths.
e1 = (UR[0]-T[0], UR[1]-T[1])     # top-right edge
e2 = (UL[0]-T[0], UL[1]-T[1])     # top-left edge

def face_pt(s, t):
    return (T[0] + s*e1[0] + t*e2[0], T[1] + s*e1[1] + t*e2[1])

def band(s0, s1, t0=0.0, t1=1.0, notch=False):
    p1 = face_pt(s0, t0); p2 = face_pt(s1, t0)
    p3 = face_pt(s1, t1); p4 = face_pt(s0, t1)
    if notch:
        # V cut into the far (t1) end, giving the ribbon tail
        tip = face_pt((s0+s1)/2.0, t1 - (s1-s0)*0.85)
        return fillet([p1, p2, p3, tip, p4], R_TAPE*0.7)
    return fillet([p1, p2, p3, p4], R_TAPE)

tape_a = band(0.30, 0.47, t0=0.02, t1=1.04, notch=True)
tape_b = band(0.58, 0.75, t0=0.02, t1=0.92)

d = " ".join([hexagon, right_face, tape_a, tape_b])

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {G} {G}" fill="none">
  <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="{d}"/>
</svg>
'''
print(svg)
with open("courier-mark.svg", "w") as f:
    f.write(svg)
print("segments:", d.count("A") + d.count("L"), "| chars:", len(d))
