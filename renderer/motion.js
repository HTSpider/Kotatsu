// Motion: springs for the side panels and the home banner (user approved the motion preview, 2026-11-27).
// Panels spring in, can be dragged or flicked closed, and leave the way they came while the page behind dims and
// sinks a little. The banner can be dragged or flicked between slides. With Windows' "reduce motion" on, all of it
// becomes short fades. Numbers follow Apple's fluid-interface talk: damping ratio + response, momentum projection.

const query = matchMedia('(prefers-reduced-motion: reduce)')
export const reduced = () => query.matches

// A spring from the value on screen now (so it can be grabbed and re-aimed at any moment).
export function spring({ from, to, velocity = 0, damping = 1, response = 0.32, onUpdate, onDone }) {
  if (reduced()) { onUpdate(to); onDone?.(); return { stop() {} } }
  const k = (2 * Math.PI / response) ** 2, c = (4 * Math.PI * damping) / response
  let x = from, v = velocity, last = performance.now(), frame = 0, stopped = false
  // A hidden or minimised window gets no animation frames, so a timer finishes the move there.
  const next = (fn) => (document.hidden ? setTimeout(() => fn(performance.now()), 16) : requestAnimationFrame(fn))
  const tick = (now) => {
    if (stopped) return
    const dt = Math.min(0.5, (now - last) / 1000) // a late frame catches up on the whole gap
    last = now
    const steps = Math.ceil(dt / 0.004), h = dt / steps
    for (let i = 0; i < steps; i++) { v += (-k * (x - to) - c * v) * h; x += v * h }
    if (Math.abs(x - to) < 0.3 && Math.abs(v) < 4) { onUpdate(to); onDone?.(); return }
    onUpdate(x)
    frame = next(tick)
  }
  frame = next(tick)
  return { stop() { stopped = true; cancelAnimationFrame(frame); clearTimeout(frame) } }
}
// Where a flick would come to rest, like scrolling does.
export const project = (velocity, rate = 0.998) => ((velocity / 1000) * rate) / (1 - rate)
// Past an edge, things follow less and less.
export const rubberband = (over, size, c = 0.55) => (over * size * c) / (size + c * Math.abs(over))
function tracker() {
  const points = []
  return {
    add(x) { points.push([x, performance.now()]); if (points.length > 6) points.shift() },
    velocity() {
      if (points.length < 2) return 0
      const [x0, t0] = points[0], [x1, t1] = points[points.length - 1]
      return t1 > t0 ? Math.max(-4000, Math.min(4000, ((x1 - x0) * 1000) / (t1 - t0))) : 0
    },
  }
}

// ----- Side panels (#drawer-root: sources, downloads, raws) -----
const page = () => document.getElementById('page')
const panels = new WeakMap() // root -> { set(x), go(to, v), width }

function setUp(root) {
  const drawer = root.querySelector('.drawer'), backdrop = root.querySelector('.drawer-backdrop')
  if (!drawer || panels.has(root)) return
  let x = 0, anim = null
  const width = () => drawer.offsetWidth + 40
  const set = (value) => {
    x = value
    const open = 1 - Math.min(1, Math.max(0, value / width()))
    drawer.style.transform = `translate3d(${value.toFixed(1)}px,0,0)`
    if (backdrop) backdrop.style.opacity = open.toFixed(3)
    const p = page()
    if (p) { p.style.transform = open > 0.001 ? `scale(${(1 - 0.02 * open).toFixed(4)})` : ''; p.style.filter = open > 0.001 ? `brightness(${(1 - 0.18 * open).toFixed(3)})` : '' }
  }
  const go = (to, velocity = 0, done) => {
    anim?.stop()
    if (reduced()) { drawer.style.transition = 'opacity .18s'; drawer.style.opacity = to === 0 ? '1' : '0'; set(to === 0 ? 0 : 0); if (backdrop) backdrop.style.opacity = to === 0 ? '1' : '0'; setTimeout(() => done?.(), 180); return }
    anim = spring({ from: x, to, velocity, damping: to === 0 ? 0.86 : 1, response: 0.32, onUpdate: set, onDone: done })
  }
  panels.set(root, { set, go, width, get x() { return x } })
  drawer.style.animation = 'none'
  if (backdrop) backdrop.style.animation = 'none'
  if (reduced()) { drawer.style.opacity = '0'; requestAnimationFrame(() => go(0)) } else { set(width()); go(0) }

  // Drag or flick it closed. Only from the panel's own surface: lists still scroll, buttons still click.
  let start = 0, base = 0, dragging = false, pointer = null
  const track = tracker()
  drawer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input, select, textarea, [data-action], [data-p]')) return
    pointer = e.pointerId; start = e.clientX; base = x; dragging = false; track.add(e.clientX)
  })
  drawer.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return
    const dx = e.clientX - start
    if (!dragging) {
      if (Math.abs(dx) < 10) return
      dragging = true; anim?.stop(); try { drawer.setPointerCapture(e.pointerId) } catch {}; start = e.clientX; base = x
    }
    let value = base + e.clientX - start
    if (value < 0) value = -rubberband(-value, width())
    set(value); track.add(e.clientX)
  })
  const release = () => {
    if (pointer === null) return
    pointer = null
    if (!dragging) return
    dragging = false
    const v = track.velocity()
    if (x + project(v) > width() / 2) closeDrawer(v)
    else go(0, v)
  }
  drawer.addEventListener('pointerup', release)
  drawer.addEventListener('pointercancel', release)
}

// Close the open panel the way it came. Its id is given up at once, so a new panel can open straight away.
export function closeDrawer(velocity = 0) {
  const root = document.getElementById('drawer-root')
  if (!root) return
  root.id = 'drawer-closing'
  root.style.pointerEvents = 'none'
  const panel = panels.get(root)
  if (!panel) { root.remove(); return }
  panel.go(panel.width(), velocity, () => {
    root.remove()
    if (!document.getElementById('drawer-root')) { const p = page(); if (p) { p.style.transform = ''; p.style.filter = '' } }
  })
}

new MutationObserver((changes) => {
  for (const change of changes) for (const node of change.addedNodes) if (node.id === 'drawer-root') setUp(node)
}).observe(document.body, { childList: true })

// ----- Home banner: drag or flick between slides -----
// showSlide(n, from) is app.js's own slide change; from = 1 when the new slide comes from the right, -1 from the left.
export function bannerSwipe(showSlide, slideCount) {
  const hero = document.getElementById('hero')
  if (!hero || hero.classList.contains('short') || slideCount() < 2 || hero.kotatsuSwipe) return
  hero.kotatsuSwipe = true // not a data- mark: a page put back by Back has the same HTML but none of the handlers
  let start = 0, dx = 0, dragging = false, pointer = null, anim = null, swallowClick = false
  const track = tracker()
  // Like a carousel: the picture you drag moves 1:1 with the mouse or finger, and the next one (or the one before)
  // sits right beside it and comes in with it, so there's never an empty gap.
  const slides = () => [...hero.querySelectorAll('.slide')]
  const at = () => Math.max(0, slides().findIndex((s) => s.classList.contains('on')))
  const neighbour = (dir) => { const all = slides(); return all[(at() + dir + all.length) % all.length] }
  const place = (value) => {
    dx = value
    const width = hero.offsetWidth
    const all = slides()
    const now = all[at()]
    const next = value ? neighbour(value < 0 ? 1 : -1) : null
    for (const sl of all) {
      if (sl === now) sl.style.translate = value ? `${value.toFixed(1)}px 0` : ''
      else if (sl === next && next !== now) { sl.style.translate = `${(value + (value < 0 ? width : -width)).toFixed(1)}px 0`; sl.style.opacity = '1' }
      else { sl.style.translate = ''; sl.style.opacity = '' }
    }
    const words = hero.querySelector('.hero-words')
    if (words) words.style.transform = value ? `translate3d(${value.toFixed(1)}px,0,0)` : ''
  }
  const reset = () => { for (const sl of slides()) { sl.style.translate = ''; sl.style.opacity = '' } }
  hero.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input')) return
    // Grabbing it mid-slide picks it up where it is.
    if (anim) { anim.stop(); anim = null }
    pointer = e.pointerId; start = e.clientX - dx; dragging = false; track.add(e.clientX)
  })
  hero.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return
    if (!dragging) {
      if (Math.abs(e.clientX - start - dx) < 10 && !dx) return
      dragging = true; try { hero.setPointerCapture(e.pointerId) } catch {}; hero.classList.add('dragging')
    }
    place(e.clientX - start); track.add(e.clientX)
  })
  const release = () => {
    if (pointer === null) return
    pointer = null
    if (!dragging) return
    dragging = false
    swallowClick = true
    setTimeout(() => { swallowClick = false }, 0)
    const v = track.velocity(), width = hero.offsetWidth
    // Where the flick would come to rest decides: on to the next picture, back to the one before, or stay.
    const end = dx + project(v, 0.995)
    const step = end < -width * 0.25 ? 1 : end > width * 0.25 ? -1 : 0
    if (!step) {
      anim = spring({ from: dx, to: 0, velocity: v, damping: 1, response: 0.35, onUpdate: place, onDone: () => { anim = null; reset(); hero.classList.remove('dragging') } })
      return
    }
    // The pictures carry on at the flick's speed until the next one fills the banner, then it becomes the slide.
    anim = spring({
      from: dx, to: -step * width, velocity: v, damping: 1, response: 0.38, onUpdate: place,
      onDone: () => {
        anim = null
        showSlide(step) // the new one is already in place (no fade while the class says dragging)
        reset()
        dx = 0
        setTimeout(() => hero.classList.remove('dragging'), 30) // (not an animation frame: a hidden window gets none)
        const words = hero.querySelector('.hero-words')
        if (words) spring({ from: step * Math.min(width * 0.12, 90), to: 0, damping: 1, response: 0.3, onUpdate: (x) => { words.style.transform = x ? `translate3d(${x.toFixed(1)}px,0,0)` : ''; words.style.opacity = String(1 - Math.min(1, Math.abs(x) / 120)) } })
      },
    })
  }
  hero.addEventListener('pointerup', release)
  hero.addEventListener('pointercancel', release)
  hero.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault() } }, true)
}

// Attach to every banner as pages are drawn.
export function watchBanner(showSlide, slideCount) {
  const target = document.getElementById('page')
  if (!target) return
  const attach = () => { if (document.getElementById('hero')) bannerSwipe(showSlide, slideCount) }
  new MutationObserver(attach).observe(target, { childList: true, subtree: true })
  attach()
}
