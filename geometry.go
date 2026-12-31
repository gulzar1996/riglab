package main

import (
	"fmt"
	"math"
	"slices"
)

type vec [3]float64

func (a vec) add(b vec) vec     { return vec{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func (a vec) sub(b vec) vec     { return vec{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func (a vec) mul(k float64) vec { return vec{a[0] * k, a[1] * k, a[2] * k} }
func (a vec) dot(b vec) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func (a vec) length() float64   { return math.Sqrt(a.dot(a)) }

// Transform columns follow the renderer's XYZ Euler convention, in millimeters.
type pose struct{ o, x, y, z vec }

func transform(o, r vec) pose {
	sx, cx := math.Sincos(r[0] * math.Pi / 180)
	sy, cy := math.Sincos(r[1] * math.Pi / 180)
	sz, cz := math.Sincos(r[2] * math.Pi / 180)
	return pose{o, vec{cy * cz, cx*sz + sx*sy*cz, sx*sz - cx*sy*cz}, vec{-cy * sz, cx*cz - sx*sy*sz, sx*cz + cx*sy*sz}, vec{sy, -sx * cy, cx * cy}}
}
func (p pose) rotate(v vec) vec { return p.x.mul(v[0]).add(p.y.mul(v[1])).add(p.z.mul(v[2])) }
func (p pose) world(v vec) vec  { return p.o.add(p.rotate(v)) }
func (p pose) local(v vec) vec  { d := v.sub(p.o); return vec{d.dot(p.x), d.dot(p.y), d.dot(p.z)} }
func (p pose) compose(q pose) pose {
	return pose{p.world(q.o), p.rotate(q.x), p.rotate(q.y), p.rotate(q.z)}
}

type solid struct {
	*part
	pose
	path string
	// Interior probes and approximate radius of the local cross section.
	probes []vec
	radius float64
}

func makeSolid(p *part, t pose, path string) solid {
	s := solid{part: p, pose: t, path: path, probes: []vec{{}}}
	d := p.Size
	switch p.Shape {
	case "ring":
		s.radius = d[1]
		s.probes = nil
		for i := range 32 {
			y, x := math.Sincos(float64(i) * math.Pi / 16)
			s.probes = append(s.probes, vec{x * d[0], y * d[0], 0})
		}
	case "tube":
		s.radius = d[0]
		s.probes = []vec{p.Points[0]}
		for i := 1; i < len(p.Points); i++ {
			a, b := vec(p.Points[i-1]), vec(p.Points[i])
			s.probes = append(s.probes, a.add(b).mul(.5), b)
		}
	case "plate":
		var center vec
		for _, v := range p.Points {
			center = center.add(v)
		}
		center = center.mul(1 / float64(len(p.Points)))
		center[2] = 0
		s.radius = d[0] / 2
		s.probes = []vec{center}
		for _, v := range p.Points {
			s.probes = append(s.probes, vec{v[0], v[1], 0}.mul(.8).add(center.mul(.2)))
		}
	case "cylinder":
		s.radius = d[0]
		for i := range 8 {
			y, x := math.Sincos(float64(i) * math.Pi / 4)
			s.probes = append(s.probes, vec{.95 * x * d[0], .95 * y * d[0], 0})
		}
		s.probes = append(s.probes, vec{0, 0, d[1] * .4}, vec{0, 0, -d[1] * .4})
	default:
		dims := []float64{d[0], d[1], d[2]}
		slices.Sort(dims)
		s.radius = dims[1] / 2
		for i, v := range d {
			var a vec
			a[i] = .4 * v
			s.probes = append(s.probes, a, a.mul(-1))
		}
	}
	return s
}

// Test a point against the solid, allowing a small inset for assembly seams.
// Tubes use straight segments between knots and plates omit the edge bevel.
func (s *solid) contains(world vec, inset float64) bool {
	v := s.local(world)
	x, y, z := v[0], v[1], math.Abs(v[2])
	d := s.Size
	switch s.Shape {
	case "box":
		return math.Abs(x) < d[0]/2-inset && math.Abs(y) < d[1]/2-inset && z < d[2]/2-inset
	case "sphere":
		a, b, c := d[0]/2-inset, d[1]/2-inset, d[2]/2-inset
		return min(a, b, c) > 0 && x*x/(a*a)+y*y/(b*b)+z*z/(c*c) < 1
	case "cylinder":
		return math.Hypot(x, y) < d[0]-inset && z < d[1]/2-inset
	case "ring":
		return math.Hypot(math.Hypot(x, y)-d[0], z) < d[1]-inset
	case "tube":
		for i := 1; i < len(s.Points); i++ {
			a := vec(s.Points[i-1])
			ab := vec(s.Points[i]).sub(a)
			ap := v.sub(a)
			if ap.sub(ab.mul(max(0, min(1, ap.dot(ab)/ab.dot(ab))))).length() < d[0]-inset {
				return true
			}
		}
	case "plate":
		if z >= d[0]/2-inset {
			return false
		}
		inside := false
		a := s.Points[len(s.Points)-1]
		for _, b := range s.Points {
			if (a[1] > y) != (b[1] > y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0] {
				inside = !inside
			}
			a = b
		}
		return inside
	}
	return false
}

func (s *solid) faceWidth() float64 {
	switch s.Shape {
	case "box", "sphere":
		return min(s.Size[0], s.Size[1])
	case "plate":
		lo, hi := s.Points[0], s.Points[0]
		for _, v := range s.Points[1:] {
			for i := range 2 {
				lo[i] = min(lo[i], v[i])
				hi[i] = max(hi[i], v[i])
			}
		}
		return min(hi[0]-lo[0], hi[1]-lo[1])
	}
	return s.radius * 2
}

func (s *solid) face() vec {
	v := s.probes[len(s.probes)/2]
	switch s.Shape {
	case "plate":
		v = s.probes[0]
		v[2] = s.Size[0] / 2
	case "ring", "tube":
		v[2] += s.radius
	case "cylinder":
		v = vec{0, 0, s.Size[1] / 2}
	default:
		v = vec{0, 0, s.Size[2] / 2}
	}
	return s.world(v)
}

// Probe both sides of a joint between solids. Shallow mounting seams are
// common, so require penetration beyond the inset for non-interactive parts.
func penetrates(a, b *solid, inset float64) bool {
	probes := a.probes
	// A shaft entering a bearing typically joins dissimilar shapes.
	if a.Shape != b.Shape && inset > 0 {
		probes = []vec{{}}
	}
	for _, v := range probes {
		q := a.world(v)
		if b.contains(q, inset) && a.contains(q, 0) {
			return true
		}
	}
	return false
}

func checkGeometry(kind string, limit float64, parts []part) error {
	var fixed, mobile []solid
	var joint pose
	var collect func([]part, pose, string, bool)
	collect = func(list []part, parent pose, path string, moving bool) {
		for i := range list {
			p := &list[i]
			name := fmt.Sprintf("%s[%d]", path, i)
			t := parent.compose(transform(p.At, p.Rot))
			if p.Moving {
				joint = t
				t = transform(vec{}, vec{})
			}
			if p.Shape == "group" {
				collect(p.Children, t, name+".children", moving || p.Moving)
				continue
			}
			if p.Shape == "text" {
				continue
			}
			s := makeSolid(p, t, name)
			if moving {
				mobile = append(mobile, s)
			} else {
				fixed = append(fixed, s)
			}
		}
	}
	collect(parts, transform(vec{}, vec{}), "parts", false)
	if err := checkGrips(kind, joint, mobile); err != nil {
		return err
	}
	if err := checkAssembly(joint, fixed, mobile); err != nil {
		return err
	}
	return checkMotion(kind, limit, joint, fixed, mobile)
}

func checkGrips(kind string, joint pose, mobile []solid) error {
	left, right, usable := false, false, false
	for _, s := range mobile {
		if !s.Grip {
			continue
		}
		for _, v := range s.probes {
			q := s.world(v)
			if joint.world(q).length() > 350 {
				return fmt.Errorf("%s grip outside 350 mm reach", s.path)
			}
			if s.radius < 8 || s.radius > 45 {
				continue
			}
			switch kind {
			case "wheel":
				usable = usable || math.Hypot(q[0], q[1]) >= 55
			case "stick", "arcade":
				usable = usable || q[1] >= 35
			case "handlebar":
				left = left || q[0] <= -75
				right = right || q[0] >= 75
				usable = left && right
			}
		}
	}
	if !usable {
		return fmt.Errorf("need reachable %s grip with 16–90 mm cross section and usable leverage", kind)
	}
	return nil
}

func checkAssembly(joint pose, fixed, mobile []solid) error {
	all := slices.Clone(fixed)
	for _, s := range mobile {
		s.pose = joint.compose(s.pose)
		all = append(all, s)
	}
	for i := range all {
		a := &all[i]
		if a.Control != nil {
			face := a.face()
			if a.faceWidth() < 8 {
				return fmt.Errorf("control %s needs a larger contact area", a.Control.ID)
			}
			if face.length() > 400 || a.z[2] < -0.01 || a.z[1] < -.95 {
				return fmt.Errorf("%s control %s out of reach or facing away", a.path, a.Control.ID)
			}
			for j := range all {
				if i == j {
					continue
				}
				b := &all[j]
				// Leave the rear of a cap free to enter its mounting socket.
				for k := 0; k <= 80; k++ {
					if b.contains(face.add(a.z.mul(float64(k)/2)), 0) {
						return fmt.Errorf("control %s obstructed by %s", a.Control.ID, b.path)
					}
				}
			}
		}
		for j := 0; j < i; j++ {
			b := &all[j]
			if a.Shape == b.Shape && a.pose == b.pose && slices.Equal(a.Size, b.Size) && slices.Equal(a.Points, b.Points) {
				return fmt.Errorf("%s duplicates %s", a.path, b.path)
			}
			// Allow trim, sockets and layered grips, but reject deeply interlocked bodies.
			if a.Grip || b.Grip || (i >= len(fixed) && j < len(fixed) && a.Control == nil && b.Control == nil) {
				continue
			}
			inset := 4.0
			if a.Control != nil && b.Control != nil {
				inset = 0
			}
			if penetrates(a, b, inset) && penetrates(b, a, inset) {
				return fmt.Errorf("%s overlaps %s", a.path, b.path)
			}
		}
	}
	return nil
}

func checkMotion(kind string, limit float64, joint pose, fixed, mobile []solid) error {
	// Sweep the joint at rest, intermediate and extreme angles. Ignore the
	// bearing immediately around the pivot, which intentionally sits in its base.
	for _, r := range sweep(kind, limit) {
		t := joint.compose(transform(vec{}, r))
		for _, a := range mobile {
			for _, v := range a.probes {
				q := a.world(v)
				if !a.contains(a.world(v), 0) {
					continue
				}
				if q.length() < 30 && !a.Grip && a.Control == nil {
					continue
				}
				pt := t.world(q)
				for i := range fixed {
					if fixed[i].contains(pt, 1) {
						return fmt.Errorf("%s collides with %s at %v degrees", a.path, fixed[i].path, r)
					}
				}
			}
		}
	}
	return nil
}

func sweep(kind string, limit float64) []vec {
	angles := []vec{{}}
	if kind == "arcade" || kind == "stick" {
		for _, a := range []float64{-limit, -limit / 2, 0, limit / 2, limit} {
			for _, b := range []float64{-limit, -limit / 2, 0, limit / 2, limit} {
				if a != 0 || b != 0 {
					angles = append(angles, vec{a, 0, b})
				}
			}
		}
		return angles
	}
	limit = min(limit, 180)
	steps := math.Ceil(limit / 15)
	for i := 1.; i <= steps; i++ {
		for _, a := range []float64{-limit * i / steps, limit * i / steps} {
			if kind == "wheel" {
				angles = append(angles, vec{0, 0, a})
			} else {
				angles = append(angles, vec{0, a, 0})
			}
		}
	}
	return angles
}
