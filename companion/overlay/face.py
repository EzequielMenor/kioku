"""Kio en Cairo: el mismo personaje que pinta la web (web/src/companion-face.ts), leído de companion/character.json.

Es un port línea a línea del dibujo en canvas: mismos parámetros, mismos tiempos. Si cambias uno, cambia el otro.
"""
import json
import math
import os
import random

SPEC_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "character.json")
DESIGNS_PATH = os.path.join(os.path.dirname(SPEC_PATH), "..", "src", "assistant", "kio-appearances.json")
ICONS_DIR = os.path.join(os.path.dirname(SPEC_PATH), "..", "web", "icons", "kio")
EXPANSION = {"listening": 1.03, "thinking": 1.12, "responding": 1.06, "quiet": 0.79}
SIGNAL_SPEED = {"listening": 4, "thinking": 7, "responding": 13}
_ICON_CACHE = {}


def _load_icon(appearance):
    if appearance in _ICON_CACHE:
        return _ICON_CACHE[appearance]
    import cairo
    path = os.path.join(ICONS_DIR, f"{appearance}.png")
    surface = None
    if os.path.isfile(path):
        try:
            surface = cairo.ImageSurface.create_from_png(path)
        except Exception:
            surface = None
    _ICON_CACHE[appearance] = surface
    return surface


def idle_burst(t):
    period, start, duration = 5.6, 3.2, 2.2
    local = t % period
    if local < start or local > start + duration:
        return 0.0, 0.0
    phase = (local - start) / duration
    return math.sin(phase * math.pi), phase


def icon_motion(state, motion_name, idle_style, t, since):
    tau = max(0.0, t - since)
    dx = dy = rot = idle_b = idle_p = cadence = 0.0
    sx = sy = 1.0
    if state == "quiet" or motion_name == "none":
        return dx, dy, sx, sy, rot, idle_b, idle_p, cadence
    if motion_name == "lean":
        pulse = abs(math.sin(t * 3.8))
        dy = -0.028 - 0.015 * pulse
        sx = 1.03 - 0.018 * math.sin(t * 3.8)
        sy = 1.03 + 0.022 * math.sin(t * 3.8)
        rot = -0.05 + 0.032 * math.sin(t * 3.8)
    elif motion_name == "orbit":
        dx = 0.024 * math.sin(t * 2.2)
        dy = -0.035 + 0.028 * math.sin(t * 4.4)
        sx = 1 + 0.02 * math.sin(t * 2.2)
        sy = 1 + 0.02 * math.cos(t * 2.2)
        rot = 0.075 * math.sin(t * 2.2)
    elif motion_name == "scan":
        dx = 0.038 * math.sin(t * 2.6)
        dy = -0.022 + 0.01 * math.cos(t * 5.2)
        sx = sy = 1.01
        rot = 0.09 * math.sin(t * 2.6)
    elif motion_name == "lines":
        p = (t * 0.8) % 1
        sweep = -1 + (2 * p) / 0.82 if p < 0.82 else 1 - (2 * (p - 0.82)) / 0.18
        dx = 0.026 * sweep
        dy = 0.01 * math.sin(t * 4.2)
        rot = 0.045 * sweep
    elif motion_name == "scribble":
        dx = 0.018 * math.sin(t * 12)
        dy = 0.012 * math.cos(t * 9)
        sx, sy = 1.015, 0.99
        rot = -0.06 + 0.045 * math.sin(t * 12)
    elif motion_name == "talk":
        cadence = 0.55 * abs(math.sin(t * 7.2)) + 0.45 * abs(math.sin(t * 11.4 + 0.8))
        dy = -0.045 * cadence
        sx = 1.02 - 0.035 * cadence
        sy = 0.985 + 0.055 * cadence
        rot = 0.055 * math.sin(t * 4.6)
    elif motion_name == "doze":
        s = math.sin(t * 1.1)
        dy = 0.035 - 0.008 * s
        sx = 1.04 - 0.02 * s
        sy = 0.94 + 0.03 * s
        rot = 0.08 + 0.055 * s
    elif motion_name == "nudge":
        p = (tau % 2.4) / 0.42
        hop = math.sin(p * math.pi) if p < 1 else 0.0
        dy = -0.065 * hop
        sx = 1 - 0.03 * hop
        sy = 1 + 0.045 * hop
        rot = 0.07 * hop * math.sin(p * math.pi * 2)
    elif motion_name == "bounce":
        decay = math.exp(-tau * 2.5)
        hop = abs(math.sin(tau * 8.2)) * decay
        dy = -0.11 * hop
        sx = 1 - 0.04 * hop
        sy = 1 + 0.07 * hop
        rot = 0.08 * math.sin(tau * 9) * decay
    elif motion_name == "shake":
        decay = math.exp(-tau * 4.2)
        dx = 0.06 * math.sin(tau * 36) * decay
        rot = 0.1 * math.sin(tau * 36) * decay
    else:
        b = math.sin(t * 1.8)
        dy = -0.012 * b
        sx = 1 - 0.008 * b
        sy = 1 + 0.014 * b
        idle_b, idle_p = idle_burst(t)
        if idle_b > 0:
            w = idle_b
            if idle_style == "bounce":
                hop = abs(math.sin(idle_p * math.pi * 2)) * w
                dy -= 0.055 * hop
                sx += 0.035 * (1 - hop) * w - 0.025 * hop
                sy += 0.045 * hop - 0.02 * (1 - hop) * w
                rot += 0.06 * math.sin(idle_p * math.pi * 2) * w
            elif idle_style == "float":
                dy -= 0.045 * w
                dx += 0.022 * math.sin(idle_p * math.pi * 2) * w
                rot += 0.065 * math.sin(idle_p * math.pi * 2) * w
                sx += 0.02 * w
                sy += 0.02 * w
            elif idle_style == "glint":
                rot += 0.11 * math.sin(idle_p * math.pi * 2) * w
                dy -= 0.018 * w
                sx += 0.02 * w
                sy += 0.02 * w
            elif idle_style == "twinkle":
                rot += 0.095 * math.sin(idle_p * math.pi * 3) * w
                dy -= 0.028 * abs(math.sin(idle_p * math.pi * 2)) * w
                sx += 0.025 * w
                sy += 0.025 * w
            elif idle_style == "glow":
                dy -= 0.032 * w
                sx += 0.045 * w
                sy += 0.045 * w
                rot += 0.04 * math.sin(idle_p * math.pi * 2) * w
            elif idle_style == "wiggle":
                rot += 0.14 * math.sin(idle_p * math.pi * 4) * w
                dy -= 0.025 * abs(math.sin(idle_p * math.pi * 2)) * w
                sx += 0.02 * w
                sy += 0.02 * w
    return dx, dy, sx, sy, rot, idle_b, idle_p, cadence


def load_spec(path=SPEC_PATH):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _hex(c):
    h = c.lstrip("#")
    if len(h) == 3:
        h = "".join(x + x for x in h)
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]


def motion(name, t, since):
    """Transformación del cuerpo: (dx, dy, sx, sy) en fracciones del lado."""
    tau = t - since
    if name == "breathe":
        return 0, 0, 1, 1 + 0.014 * math.sin(t * 1.7)
    if name == "lean":
        return 0, -0.02, 1.03, 1.03 + 0.008 * math.sin(t * 3)
    if name == "orbit":
        return 0, 0.006 * math.sin(t * 2.4), 1, 1
    if name == "talk":
        return 0, -0.012 * abs(math.sin(t * 7)), 1, 1
    if name == "nudge":
        p = (tau % 2.6) / 0.36
        return 0, (-0.06 * math.sin(p * math.pi) if p < 1 else 0), 1, 1
    if name == "bounce":
        return 0, -0.13 * abs(math.sin(tau * 8)) * math.exp(-tau * 2.6), 1, 1
    if name == "shake":
        return 0.06 * math.sin(tau * 38) * math.exp(-tau * 4.5), 0, 1, 1
    return 0, 0, 1, 1


class Face:
    def __init__(self, spec=None, theme="dark", reduced_motion=False):
        self.spec = spec or load_spec()
        self.palette = self.spec["palette"][theme]
        try:
            with open(DESIGNS_PATH, encoding="utf-8") as f:
                self.designs = json.load(f)
        except (OSError, ValueError):
            self.designs = {}
        self.system_reduced = reduced_motion
        self.reduced = reduced_motion
        self.appearance = "classic"
        self.state = "idle"
        self.since = 0.0
        self.pose = None
        self.last = 0.0
        self.next_blink = 2 + random.random() * 2
        self.blink_at = -1.0

    @property
    def design(self):
        return self.designs.get(self.appearance, {})

    def set_appearance(self, appearance, animation):
        appearance = appearance if isinstance(appearance, str) and appearance in self.designs else "classic"
        reduced = self.system_reduced or not animation
        if (appearance, reduced) != (self.appearance, self.reduced):
            self.appearance, self.reduced = appearance, reduced
            self.pose = None
            return True
        return False

    def set(self, state, t):
        if state != self.state and state in self.spec["states"]:
            self.state = state
            self.since = t
            return True
        return False

    def animated(self):
        """¿Necesita fotogramas continuos? En concentración se queda quieto."""
        return not self.reduced and self.spec["states"][self.state]["motion"] != "none"

    def interval_ms(self):
        """Cadencia de repintado: el reposo respira despacio; los estados activos, fluido."""
        return 80 if self.state == "idle" else 33

    def _target(self):
        s = self.spec["states"][self.state]
        color = self.design.get("accent", self.palette["accent"]) if s["body"] == "accent" else self.palette[s["body"]]
        spread = EXPANSION.get(self.state, 0.9) if self.design.get("expand") else 1
        return {"open": s["open"], "arc": s["arc"], "tilt": s["tilt"], "raise": s["raise"],
                "lookX": s["look"][0], "lookY": s["look"][1], "spread": spread, "mix": _hex(color)}

    def _decal(self, cr, shape, size, alpha, fill=None, shaded=True):
        import cairo
        kind = shape["kind"]
        points = [p * size for p in shape["p"]]
        x, y, w, h = points[:4]
        color = _hex(shape["color"]) if fill is None else fill
        cr.set_source_rgba(*color, alpha)
        cr.new_path()
        if kind in ("ellipse", "ring"):
            cr.save()
            cr.translate(x + w / 2, y + h / 2)
            cr.scale(w / 2, h / 2)
            cr.arc(0, 0, 1, 0, 2 * math.pi)
            cr.restore()
            if kind == "ring":
                cr.set_line_width(points[4])
                cr.stroke()
                return
        elif kind == "roundRect":
            self._round_rect(cr, x, y, w, h, points[4])
        elif kind == "polygon":
            cr.move_to(x, y)
            for i in range(2, len(points), 2):
                cr.line_to(points[i], points[i + 1])
            cr.close_path()
        elif kind == "curve":
            cr.move_to(x, y)
            for i in range(2, len(points) - 5, 6):
                cr.curve_to(*points[i:i + 6])
            if shape.get("stroke"):
                cr.set_line_width(shape["stroke"] * size)
                cr.set_line_cap(cairo.LINE_CAP_ROUND)
                cr.set_line_join(cairo.LINE_JOIN_ROUND)
                cr.stroke()
                return
            cr.close_path()
        if shaded and shape.get("shade"):
            _, top, _, bottom = cr.path_extents()
            if bottom > top:
                gradient = cairo.LinearGradient(0, top, 0, bottom)
                gradient.add_color_stop_rgba(0, *color, alpha)
                gradient.add_color_stop_rgba(1, *_hex(shape["shade"]), alpha)
                cr.set_source(gradient)
        cr.fill()

    @staticmethod
    def _round_rect(cr, x, y, w, h, r):
        rr = min(r, w / 2, h / 2)
        cr.new_sub_path()
        cr.arc(x + w - rr, y + rr, rr, -math.pi / 2, 0)
        cr.arc(x + w - rr, y + h - rr, rr, 0, math.pi / 2)
        cr.arc(x + rr, y + h - rr, rr, math.pi / 2, math.pi)
        cr.arc(x + rr, y + rr, rr, math.pi, math.pi * 1.5)
        cr.close_path()

    def _badge(self, cr, kind, S, t, tone, ink):
        import cairo
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.set_line_join(cairo.LINE_JOIN_ROUND)
        if kind == "wave":
            for i in range(2):
                phase = (t * 1.6 + i * 0.5) % 1
                cr.set_source_rgba(*tone, 0.25 + 0.75 * (1 - phase))
                cr.set_line_width(S * 0.035)
                cr.new_path()
                cr.arc(S * 0.9, S * 0.5, S * (0.08 + 0.07 * i + 0.03 * phase), -0.7, 0.7)
                cr.stroke()
            return
        cx, cy, r = S * 0.83, S * 0.17, S * 0.155
        pulse = 1 + 0.07 * math.sin(t * 4) if kind == "question" else 1
        cr.set_source_rgb(*tone)
        cr.new_path()
        cr.arc(cx, cy, r * pulse, 0, math.pi * 2)
        cr.fill()
        cr.set_line_width(S * 0.04)
        if kind == "dots":
            for i in range(3):
                cr.set_source_rgba(*ink, 0.35 + 0.65 * max(0, math.sin(t * 5 - i * 0.9)))
                cr.new_path()
                cr.arc(cx + (i - 1) * r * 0.5, cy, r * 0.15, 0, math.pi * 2)
                cr.fill()
            return
        cr.set_source_rgb(*ink)
        cr.new_path()
        if kind == "check":
            cr.move_to(cx - r * 0.45, cy + r * 0.02)
            cr.line_to(cx - r * 0.1, cy + r * 0.36)
            cr.line_to(cx + r * 0.48, cy - r * 0.32)
            cr.stroke()
        elif kind == "alert":
            cr.move_to(cx, cy - r * 0.5)
            cr.line_to(cx, cy + r * 0.1)
            cr.stroke()
            cr.arc(cx, cy + r * 0.46, r * 0.09, 0, math.pi * 2)
            cr.fill()
        elif kind == "question":
            cr.arc(cx, cy - r * 0.2, r * 0.28, math.pi * 1.05, math.pi * 2.45)
            cr.line_to(cx, cy + r * 0.2)
            cr.stroke()
            cr.arc(cx, cy + r * 0.5, r * 0.09, 0, math.pi * 2)
            cr.fill()

    def _sparkle(self, cr, cx, cy, r, color, alpha):
        if alpha <= 0.02 or r <= 0.4:
            return
        cr.save()
        cr.set_source_rgba(*color, alpha)
        cr.move_to(cx, cy - r)
        cr.curve_to(cx, cy, cx, cy, cx + r, cy)
        cr.curve_to(cx, cy, cx, cy, cx, cy + r)
        cr.curve_to(cx, cy, cx, cy, cx - r, cy)
        cr.curve_to(cx, cy, cx, cy, cx, cy - r)
        cr.close_path()
        cr.fill()
        cr.restore()

    def _aura(self, cr, cx, cy, radius, color, alpha):
        if alpha <= 0.01:
            return
        import cairo
        g = cairo.RadialGradient(cx, cy, radius * 0.12, cx, cy, radius)
        g.add_color_stop_rgba(0, *color, alpha)
        g.add_color_stop_rgba(0.55, *color, alpha * 0.42)
        g.add_color_stop_rgba(1, *color, 0)
        cr.save()
        cr.set_source(g)
        cr.arc(cx, cy, radius, 0, math.pi * 2)
        cr.fill()
        cr.restore()

    def _draw_heart(self, cr, cx, cy, r, color, alpha):
        if alpha <= 0.02 or r <= 0.5:
            return
        cr.save()
        cr.set_source_rgba(*color, alpha)
        cr.translate(cx, cy)
        cr.move_to(0, r * 0.42)
        cr.curve_to(-r * 1.15, -r * 0.28, -r * 0.65, -r * 1.1, 0, -r * 0.35)
        cr.curve_to(r * 0.65, -r * 1.1, r * 1.15, -r * 0.28, 0, r * 0.42)
        cr.close_path()
        cr.fill()
        cr.restore()

    def _draw_effect(self, effect, layer, cr, S, cx, cy, t, fx, glow):
        if not effect or fx <= 0.02:
            return
        import cairo
        cr.save()
        if effect == "rain" and layer == "front":
            for i in range(5):
                p = (t * 1.35 + i * 0.21) % 1
                x = cx + (i - 2) * S * 0.11 + S * 0.015 * math.sin(t * 3 + i)
                y = cy + S * (0.16 + 0.27 * p)
                cr.set_source_rgba(*(_hex("#8EE4FF") if i % 2 == 0 else glow), math.sin(p * math.pi) * fx * 0.92)
                cr.move_to(x, y - S * 0.045)
                cr.curve_to(x + S * 0.028, y + S * 0.01, x + S * 0.015, y + S * 0.03, x, y + S * 0.045)
                cr.curve_to(x - S * 0.015, y + S * 0.03, x - S * 0.028, y + S * 0.01, x, y - S * 0.045)
                cr.fill()
        elif effect == "mic" and layer == "front":
            pop = min(1.0, fx * 1.15)
            cr.translate(cx + S * (0.24 + 0.1 * pop), cy + S * (0.12 - 0.08 * pop))
            cr.rotate(-0.42 + 0.12 * math.sin(t * 5))
            cr.set_source_rgba(*_hex("#2A343E"), pop)
            cr.set_line_width(max(2.0, S * 0.036))
            cr.set_line_cap(cairo.LINE_CAP_ROUND)
            cr.move_to(0, S * 0.12)
            cr.line_to(0, -S * 0.04)
            cr.stroke()
            cr.set_source_rgba(*_hex("#5C6B78"), pop)
            cr.arc(0, -S * 0.065, S * 0.045, 0, math.pi * 2)
            cr.fill()
            cr.set_source_rgba(*_hex("#5CE67A"), pop)
            cr.arc(0, -S * 0.065, S * 0.02, 0, math.pi * 2)
            cr.fill()
            for i in range(2):
                wp = (t * 2.1 + i * 0.5) % 1
                cr.set_source_rgba(*_hex("#5CE67A"), (1 - wp) * pop * 0.85)
                cr.set_line_width(max(1.2, S * 0.022))
                cr.arc(0, -S * 0.065, S * (0.065 + 0.075 * wp), -1.2, 0.2)
                cr.stroke()
        elif effect == "pulse_rings" and layer == "behind":
            expand = 1 + 0.18 * math.sin(t * 3.1) * fx
            for i in range(2):
                r = S * (0.31 + i * 0.08) * expand
                cr.save()
                cr.translate(cx, cy)
                cr.rotate(-0.35 + t * 0.5 if i == 0 else 0.4 - t * 0.35)
                cr.scale(1.0, 0.52 if i == 0 else 0.78)
                cr.set_source_rgba(*(glow if i == 0 else _hex("#9CF6FF")), (0.48 - i * 0.15) * fx)
                cr.set_line_width(max(1.2, S * 0.022))
                cr.arc(0, 0, r, 0, math.pi * 2)
                cr.stroke()
                cr.restore()
        elif effect == "network" and layer == "behind":
            r = S * (0.35 + 0.06 * math.sin(t * 3.2) * fx)
            cr.set_source_rgba(*glow, 0.36 * fx)
            cr.set_line_width(max(1.0, S * 0.018))
            cr.arc(cx, cy, r, 0, math.pi * 2)
            cr.stroke()
            for i in range(4):
                ang = t * 1.4 + i * (math.pi / 2)
                cr.set_source_rgba(*(glow if i % 2 == 0 else _hex("#A8FFF0")), (0.55 + 0.4 * math.sin(t * 4 + i)) * fx)
                cr.arc(cx + math.cos(ang) * r, cy + math.sin(ang) * r, S * 0.028, 0, math.pi * 2)
                cr.fill()
        elif effect == "runes" and layer == "behind":
            r = S * (0.39 + 0.05 * math.sin(t * 2.8) * fx)
            for i in range(4):
                ang = t * 1.1 + i * (math.pi / 2)
                cr.save()
                cr.translate(cx + math.cos(ang) * r, cy + math.sin(ang) * r)
                cr.rotate(ang + math.pi / 4)
                cr.set_source_rgba(*(_hex("#FFE28A") if i % 2 == 0 else glow), (0.55 + 0.35 * math.sin(t * 4 + i)) * fx)
                d = S * 0.036
                cr.move_to(0, -d); cr.line_to(d, 0); cr.line_to(0, d); cr.line_to(-d, 0)
                cr.close_path(); cr.fill()
                cr.restore()
        elif effect == "rays" and layer == "behind":
            pulse = 0.88 + 0.22 * math.sin(t * 3.4)
            cr.set_line_cap(cairo.LINE_CAP_ROUND)
            for i in range(8):
                ang = t * 0.45 + (i * math.pi * 2) / 8
                r1, r2 = S * 0.33, S * (0.43 + 0.04 * math.sin(t * 5 + i)) * pulse
                cr.set_source_rgba(*glow, (0.35 + 0.35 * max(0, math.sin(t * 4 + i))) * fx)
                cr.set_line_width(max(1.2, S * 0.024))
                cr.move_to(cx + math.cos(ang) * r1, cy + math.sin(ang) * r1)
                cr.line_to(cx + math.cos(ang) * r2, cy + math.sin(ang) * r2)
                cr.stroke()
        elif effect == "radar" and layer == "front":
            cr.set_line_cap(cairo.LINE_CAP_ROUND)
            for i in range(2):
                p = (t * 1.9 + i * 0.5) % 1
                cr.set_source_rgba(*glow, (1 - p) * fx * 0.85)
                cr.set_line_width(max(1.2, S * 0.024))
                cr.arc(cx, cy - S * 0.38, S * (0.06 + 0.12 * p), -math.pi * 0.82, -math.pi * 0.18)
                cr.stroke()
        elif effect == "satellite":
            ang = t * 2.4
            front = math.sin(ang) >= 0
            if (layer == "front") == front:
                cr.set_source_rgba(*_hex("#FF8B7B"), fx * (0.95 if front else 0.6))
                cr.arc(cx + math.cos(ang) * S * 0.42, cy - S * 0.08 + math.sin(ang) * S * 0.16, S * (0.038 if front else 0.026), 0, math.pi * 2)
                cr.fill()
        elif effect == "anime" and layer == "front":
            p = (t * 1.2) % 1
            self._draw_heart(cr, cx + S * 0.35, cy - S * (0.18 + 0.16 * p), S * 0.048, _hex("#FF7EB6"), math.sin(p * math.pi) * fx)
            self._sparkle(cr, cx - S * 0.36, cy - S * 0.25, S * 0.055 * (0.6 + 0.4 * math.sin(t * 6)), _hex("#FFE680"), fx)
        elif effect in ("spring", "wink") and layer == "front":
            self._sparkle(cr, cx + S * 0.3, cy - S * 0.28, S * 0.052 * (0.65 + 0.35 * math.sin(t * 5)), glow, fx * 0.9)
        elif effect in ("feathers", "leaves") and layer == "front":
            for i in range(3):
                p = (t * 0.65 + i * 0.33) % 1
                cr.save()
                cr.translate(cx + (i - 1) * S * 0.26 + S * 0.04 * math.sin(p * math.pi * 2 + i), cy - S * 0.2 + S * 0.4 * p)
                cr.rotate(p * 3 + i)
                cr.scale(1.0, 0.48)
                cr.set_source_rgba(*glow, math.sin(p * math.pi) * fx * 0.9)
                cr.arc(0, 0, S * 0.036, 0, math.pi * 2)
                cr.fill()
                cr.restore()
        elif effect == "stars" and layer == "behind":
            for i in range(4):
                ang = i * 1.6 + 0.4
                pulse = 0.5 + 0.5 * math.sin(t * 4.5 + i * 1.4)
                self._sparkle(cr, cx + math.cos(ang) * S * 0.41, cy + math.sin(ang) * S * 0.41, S * 0.045 * pulse, _hex("#FFFFFF") if i % 2 == 0 else glow, pulse * fx)
        elif effect == "heart" and layer == "front":
            for i in range(2):
                p = (t * 0.78 + i * 0.5) % 1
                self._draw_heart(cr, cx + S * (0.31 + 0.04 * math.sin(p * math.pi * 2)) * (1 if i == 0 else -1), cy - S * (0.14 + 0.24 * p), S * 0.052, _hex("#FF7BA9"), math.sin(p * math.pi) * fx * 0.92)
        elif effect == "wisps" and layer == "behind":
            for i in range(3):
                p = (t * 0.7 + i * 0.33) % 1
                cr.set_source_rgba(*(glow if i % 2 == 0 else _hex("#E6D8FF")), math.sin(p * math.pi) * fx * 0.78)
                cr.arc(cx + (i - 1) * S * 0.25 + S * 0.04 * math.sin(p * math.pi * 2 + i), cy + S * (0.26 - 0.5 * p), S * (0.04 * (1 - p * 0.4)), 0, math.pi * 2)
                cr.fill()
        elif effect == "pixels" and layer == "front":
            colors = ["#8EF59D", "#FF6B7B", "#6BB8FF", "#FFE26A"]
            for i in range(4):
                p = (t * 1.15 + i * 0.25) % 1
                sz = max(2.5, S * 0.048 * (1 - 0.35 * p))
                cr.set_source_rgba(*_hex(colors[i]), math.sin(p * math.pi) * fx * 0.95)
                cr.rectangle(cx + (i - 1.5) * S * 0.21 - sz / 2, cy - S * (0.25 + 0.2 * p) - sz / 2, sz, sz)
                cr.fill()
        elif effect == "beam" and layer == "behind":
            pulse = 0.72 + 0.28 * math.sin(t * 5)
            top_y, bot_y = cy + S * 0.14, cy + S * 0.48
            g = cairo.LinearGradient(0, top_y, 0, bot_y)
            g.add_color_stop_rgba(0, *_hex("#6BF5A8"), 0.52 * fx * pulse)
            g.add_color_stop_rgba(1, *_hex("#6BF5A8"), 0)
            cr.set_source(g)
            cr.move_to(cx - S * 0.14, top_y); cr.line_to(cx + S * 0.14, top_y)
            cr.line_to(cx + S * 0.3, bot_y); cr.line_to(cx - S * 0.3, bot_y)
            cr.close_path(); cr.fill()
        elif effect == "fire" and layer == "front":
            for i in range(4):
                p = (t * 2.2 + i * 0.25) % 1
                col = "#FFF18A" if p < 0.35 else "#FF9B3D" if p < 0.7 else "#FF5A36"
                cr.set_source_rgba(*_hex(col), (1 - p) * fx * 0.95)
                cr.arc(cx - S * (0.14 + 0.26 * p), cy + S * (0.04 + 0.05 * math.sin(t * 9 + i) - 0.06 * p), S * (0.052 * (1 - p * 0.55)), 0, math.pi * 2)
                cr.fill()
        elif effect == "bubbles" and layer == "front":
            for i in range(4):
                p = (t * 0.8 + i * 0.26) % 1
                bx = cx + (-1 if i % 2 == 0 else 1) * S * (0.28 + 0.05 * i) + S * 0.03 * math.sin(p * math.pi * 2 + i)
                by = cy + S * (0.24 - 0.54 * p)
                br = S * (0.028 + 0.012 * (i % 2))
                cr.set_source_rgba(*glow, math.sin(p * math.pi) * fx * 0.88)
                cr.set_line_width(max(1.0, S * 0.018))
                cr.arc(bx, by, br, 0, math.pi * 2); cr.stroke()
        elif effect == "music" and layer == "front":
            cr.select_font_face("sans-serif", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            cr.set_font_size(max(9.0, S * 0.14))
            for i, note in enumerate(("♪", "♫")):
                p = (t * 0.85 + i * 0.5) % 1
                cr.set_source_rgba(*glow, math.sin(p * math.pi) * fx * 0.95)
                cr.move_to(cx + (-1 if i == 0 else 1) * S * (0.31 + 0.05 * p), cy - S * (0.14 + 0.26 * p))
                cr.show_text(note)
        elif effect == "toast" and layer == "front":
            cr.set_line_cap(cairo.LINE_CAP_ROUND)
            cr.set_line_width(max(1.2, S * 0.022))
            for i in range(2):
                p = (t * 0.95 + i * 0.5) % 1
                sx = cx + (-0.1 if i == 0 else 0.1) * S
                sy = cy - S * (0.28 + 0.16 * p)
                cr.set_source_rgba(*_hex("#FFF7DC"), math.sin(p * math.pi) * fx * 0.82)
                cr.move_to(sx, sy)
                cr.curve_to(sx + S * 0.03 * math.sin(t * 5 + i), sy - S * 0.04, sx - S * 0.03 * math.sin(t * 5 + i), sy - S * 0.07, sx, sy - S * 0.11)
                cr.stroke()
        elif effect == "spores" and layer == "front":
            self._aura(cr, cx - S * 0.23, cy + S * 0.09, S * 0.17, _hex("#FFD86B"), (0.45 + 0.35 * math.sin(t * 5)) * fx)
            for i in range(4):
                p = (t * 0.65 + i * 0.25) % 1
                cr.set_source_rgba(*_hex("#FFE27A" if i % 2 == 0 else "#B8FF9E"), math.sin(p * math.pi) * fx * 0.92)
                cr.arc(cx + (i - 1.5) * S * 0.2 + S * 0.04 * math.sin(p * math.pi * 2 + i), cy + S * (0.22 - 0.48 * p), S * 0.024, 0, math.pi * 2)
                cr.fill()
        elif effect == "visor" and layer == "front":
            p = (t * 0.9) % 1
            if p < 0.55:
                u = p / 0.55
                self._sparkle(cr, cx + S * (-0.28 + 0.56 * u), cy - S * 0.08, S * 0.055 * math.sin(u * math.pi), _hex("#FFFFFF"), math.sin(u * math.pi) * fx)
        elif effect == "slime" and layer == "front":
            for i, col in enumerate(("#7CF5C8", "#A7B8FF", "#FFE09E")):
                p = (t * 0.95 + i * 0.33) % 1
                cr.set_source_rgba(*_hex(col), math.sin(p * math.pi) * fx * 0.9)
                cr.arc(cx + (i - 1) * S * 0.26, cy + S * (0.2 - 0.46 * p), S * 0.032, 0, math.pi * 2)
                cr.fill()
        elif effect == "thruster" and layer == "behind":
            for i in range(4):
                p = (t * 2.6 + i * 0.25) % 1
                col = "#FFF4A3" if p < 0.35 else "#FF9A3D" if p < 0.7 else "#FF5533"
                cr.set_source_rgba(*_hex(col), (1 - p) * fx * 0.95)
                cr.arc(cx - S * (0.22 + 0.2 * p) + S * 0.025 * math.sin(t * 14 + i), cy + S * (0.22 + 0.2 * p) + S * 0.025 * math.cos(t * 14 + i), S * (0.068 * (1 - p * 0.65)), 0, math.pi * 2)
                cr.fill()
        cr.restore()

    def _draw_illustrated(self, cr, S, t, sp, icon):
        design = self.design
        glow = _hex(design.get("glow", design.get("accent", self.palette["accent"])))
        idle_style = design.get("idleStyle", "bounce")
        effect = design.get("effect")
        if self.reduced:
            dx = dy = rot = idle_b = idle_p = cadence = 0.0
            sx = sy = 1.0
        else:
            dx, dy, sx, sy, rot, idle_b, idle_p, cadence = icon_motion(self.state, sp["motion"], idle_style, t, self.since)
        fx = 0.0 if (self.reduced or self.state == "quiet") else (1.0 if self.state in ("thinking", "responding") else (0.8 if self.state == "listening" else (idle_b if self.state == "idle" else 0.4)))
        expand_scale = 1.0
        if not self.reduced and design.get("expand") and self.state != "quiet":
            expand_scale = 1 + 0.05 * idle_b if self.state == "idle" else 1 + 0.055 * math.sin(t * 3.1)
        slime_wobble = 0.035 * math.sin(t * 5.2) if (not self.reduced and effect == "slime" and self.state != "quiet") else 0.0
        cx, cy = S / 2 + dx * S, S / 2 + dy * S
        icon_box = S * 0.94
        cr.save()
        if not self.reduced and self.state != "quiet":
            if self.state == "thinking":
                self._aura(cr, cx, cy, S * 0.48, glow, 0.24 + 0.14 * math.sin(t * 3.6))
            elif self.state == "listening":
                self._aura(cr, cx, cy, S * 0.46, glow, 0.18 + 0.1 * math.sin(t * 4.2))
            elif self.state == "responding":
                ring_p = (t * 1.9) % 1
                self._aura(cr, cx, cy, S * (0.42 + 0.08 * cadence), glow, 0.2 + 0.16 * cadence)
                cr.save()
                cr.set_source_rgba(*glow, (1 - ring_p) * (0.28 + 0.25 * cadence))
                cr.set_line_width(max(1.2, S * 0.024))
                cr.arc(cx, cy, S * (0.28 + 0.19 * ring_p), 0, math.pi * 2)
                cr.stroke()
                cr.restore()
            elif self.state == "awaiting_confirmation":
                self._aura(cr, cx, cy, S * 0.45, _hex(self.palette["warn"]), 0.16 + 0.1 * math.sin(t * 3.5))
            elif idle_b > 0:
                self._aura(cr, cx, cy, S * 0.46, glow, (0.34 if idle_style == "glow" else 0.18) * idle_b)
        self._draw_effect(effect, "behind", cr, S, cx, cy, t, fx, glow)
        motes = []
        if not self.reduced and self.state == "thinking":
            for i in range(3):
                ang = t * 2.5 + i * ((math.pi * 2) / 3)
                motes.append((cx + math.cos(ang) * S * 0.38, cy + math.sin(ang) * S * 0.15 - S * 0.04 * math.cos(ang * 0.5),
                              S * (0.032 + 0.012 * math.sin(ang)), math.sin(ang) >= 0, 0.48 + 0.45 * (0.5 + 0.5 * math.sin(ang))))
        for mx, my, mr, front, ma in motes:
            if not front:
                self._sparkle(cr, mx, my, mr * 1.5, glow, ma * 0.75)
        cr.save()
        cr.translate(cx, cy)
        cr.rotate(rot)
        cr.scale((sx + slime_wobble) * expand_scale * icon_box / icon.get_width(), (sy - slime_wobble) * expand_scale * icon_box / icon.get_height())
        cr.set_source_surface(icon, -icon.get_width() / 2, -icon.get_height() / 2)
        cr.paint_with_alpha(0.55 if self.state == "quiet" else 1.0)
        cr.restore()
        self._draw_effect(effect, "front", cr, S, cx, cy, t, fx, glow)
        for mx, my, mr, front, ma in motes:
            if front:
                self._sparkle(cr, mx, my, mr * 1.7, glow, ma)
        if not self.reduced and self.state == "responding":
            self._sparkle(cr, cx + S * 0.34, cy - S * 0.24 - S * 0.04 * cadence, S * (0.04 + 0.03 * cadence), glow, 0.45 + 0.5 * cadence)
        cr.restore()
        if sp["badge"]:
            self._badge(cr, sp["badge"], S, 0.3 if self.reduced else t, _hex(self.palette[sp["tone"]]), _hex(self.palette["ink"]))

    def draw(self, cr, S, t):
        """Pinta un fotograma de lado S (píxeles lógicos) en el instante t (segundos)."""
        import cairo
        spec = self.spec
        sp = spec["states"][self.state]
        icon = _load_icon(self.appearance)
        if icon is not None:
            self._draw_illustrated(cr, S, t, sp, icon)
            return
        target = self._target()
        dt = min(0.1, max(0.0, t - self.last)) if self.last else 0.0
        self.last = t
        if self.pose is None or self.reduced:
            self.pose = target
        else:
            k = 1 - math.exp(-spec["ease"] * dt)
            p = self.pose
            self.pose = {key: (p[key] + (target[key] - p[key]) * k) for key in ("open", "arc", "tilt", "raise", "lookX", "lookY", "spread")}
            self.pose["mix"] = [c + (target["mix"][i] - c) * k for i, c in enumerate(p["mix"])]
        pose = self.pose

        lid = 1.0
        if sp["blink"] and not self.reduced:
            if self.blink_at < 0 and t > self.next_blink:
                self.blink_at = t
            if self.blink_at >= 0:
                p = (t - self.blink_at) / spec["blink"]["duration"]
                if p >= 1:
                    self.blink_at = -1.0
                    self.next_blink = t + spec["blink"]["every"] + (random.random() - 0.5) * spec["blink"]["jitter"]
                else:
                    lid = 0.12 + 0.88 * abs(math.cos(p * math.pi))
        else:
            self.blink_at = -1.0

        dx, dy, sx, sy = (0, 0, 1, 1) if self.reduced else motion(sp["motion"], t, self.since)
        look_x, look_y, open_ = pose["lookX"], pose["lookY"], pose["open"]
        if not self.reduced:
            if sp["motion"] == "orbit":
                look_x = math.cos(t * 2.4) * 0.6
                look_y = -0.55 + math.sin(t * 2.4) * 0.3
            if sp["motion"] == "talk":
                open_ *= 1 + 0.1 * math.sin(t * 9)
            if sp["motion"] == "breathe":
                look_x += 0.35 * math.sin(t * 0.37) * max(0, math.sin(t * 0.11))

        cr.save()
        design = self.design
        inset = S * design.get("inset", spec["body"]["inset"])
        side = S - inset * 2
        cr.translate(S / 2 + dx * S, S - inset + dy * S)
        cr.scale(sx, sy)
        cr.translate(-S / 2, -(S - inset))
        alpha = 0.45 if self.state == "quiet" else 1
        cr.save()
        cr.translate(S / 2, S / 2)
        cr.scale(pose["spread"], pose["spread"])
        cr.translate(-S / 2, -S / 2)
        for shape in design.get("behind", []):
            self._decal(cr, shape, S, alpha)
        cr.restore()
        if design.get("shell"):
            self._decal(cr, design["shell"], S, 1, fill=pose["mix"], shaded=sp["body"] == "accent")
        elif not design.get("hideBody"):
            cr.set_source_rgb(*pose["mix"])
            self._round_rect(cr, inset, inset, side, side, side * design.get("radius", spec["body"]["radius"]))
            cr.fill()
        for shape in design.get("details", []):
            self._decal(cr, shape, S, alpha)
        speed = SIGNAL_SPEED.get(self.state)
        if speed:
            for i, shape in enumerate(design.get("signals", [])):
                self._decal(cr, shape, S, 0.75 if self.reduced else 0.28 + 0.72 * max(0, math.sin(t * speed - i * 1.35)))

        e = spec["eyes"] | design.get("eyes", {})
        ink = _hex(design.get("ink", self.palette["ink"]))
        ew = S * e["w"]
        eh = max(S * 0.03, S * e["h"] * open_ * lid)
        cy = S * e["y"] + look_y * S * e["travel"]
        for side2 in (-1, 1):
            cx = S / 2 + side2 * (S * e["gap"]) / 2 + look_x * S * e["travel"]
            ey = cy - (pose["raise"] * S if side2 == 1 else 0)
            cr.save()
            cr.translate(cx, ey)
            cr.rotate(side2 * pose["tilt"])
            if e.get("brow"):
                y = -eh / 2 - S * 0.046
                cr.set_source_rgb(*_hex(e["brow"]))
                cr.set_line_width(S * 0.024)
                cr.set_line_cap(cairo.LINE_CAP_ROUND)
                cr.move_to(-ew * 0.56, y + S * 0.013)
                cr.curve_to(-ew * 0.19, y - S * 0.016, ew * 0.19, y - S * 0.016, ew * 0.56, y + S * 0.013)
                cr.stroke()
            cr.set_source_rgb(*ink)
            if pose["arc"] > 0.5:
                cr.set_line_width(S * 0.055)
                cr.set_line_cap(cairo.LINE_CAP_ROUND)
                cr.new_path()
                cr.arc(0, S * 0.045, ew * 0.62, math.pi * 1.12, math.pi * 1.88)
                cr.stroke()
            elif e.get("art"):
                cr.translate(-ew / 2, -eh / 2)
                cr.scale(ew, eh)
                for shape in e["art"]:
                    self._decal(cr, shape, 1, 1)
                cr.translate(look_x * 0.1, look_y * 0.08)
                for shape in e.get("iris", []):
                    self._decal(cr, shape, 1, 1)
            else:
                self._round_rect(cr, -ew / 2, -eh / 2, ew, eh, ew / 2)
                cr.fill()
            cr.restore()
        cr.restore()
        if sp["badge"]:
            self._badge(cr, sp["badge"], S, 0.3 if self.reduced else t, _hex(self.palette[sp["tone"]]), _hex(self.palette["ink"]))


def render_png(path, state="idle", size=128, t=1.0, theme="dark"):
    """Renderiza un estado a PNG (para pruebas y documentación), sin abrir ninguna ventana."""
    import cairo
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    face = Face(theme=theme)
    face.set(state, 0.0)
    face.draw(cairo.Context(surface), size, t)
    surface.write_to_png(path)


if __name__ == "__main__":
    import sys
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    for name in load_spec()["states"]:
        render_png(os.path.join(out, f"kio-{name}.png"), name)
        print("ok", name)
