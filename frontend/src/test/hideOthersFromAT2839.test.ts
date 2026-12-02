import { describe, it, expect, afterEach } from 'vitest'
import { hideOthersFromAT } from '../utils/hideOthersFromAT'

describe('hideOthersFromAT (#2725, #2839)', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('descends into a sibling that contains a live region instead of skipping it', () => {
    document.body.innerHTML = '<div id="keep"><button id="trig">t</button></div><div id="wrap"><span id="live" role="status"></span><button id="btn">b</button><section id="deep"><p id="p">x</p></section></div>'
    const release = hideOthersFromAT([document.getElementById('trig')])
    expect(document.getElementById('btn')).toHaveAttribute('aria-hidden', 'true')
    expect(document.getElementById('deep')).toHaveAttribute('aria-hidden', 'true')
    expect(document.getElementById('live')).not.toHaveAttribute('aria-hidden')
    expect(document.getElementById('wrap')).not.toHaveAttribute('aria-hidden')
    expect(document.getElementById('keep')).not.toHaveAttribute('aria-hidden')
    release()
    for (const id of ['btn', 'deep', 'live', 'wrap']) expect(document.getElementById(id)).not.toHaveAttribute('aria-hidden')
  })

  it('recurses through nested wrappers to reach a deep live region', () => {
    document.body.innerHTML = '<div id="keep"><button id="trig">t</button></div><div id="a"><div id="b"><span id="live" aria-live="polite"></span><i id="i"></i></div><b id="c"></b></div>'
    const release = hideOthersFromAT([document.getElementById('trig')])
    expect(document.getElementById('i')).toHaveAttribute('aria-hidden', 'true')
    expect(document.getElementById('c')).toHaveAttribute('aria-hidden', 'true')
    expect(document.getElementById('a')).not.toHaveAttribute('aria-hidden')
    expect(document.getElementById('b')).not.toHaveAttribute('aria-hidden')
    release()
    expect(document.getElementById('i')).not.toHaveAttribute('aria-hidden')
  })

  it('restores the original state when overlapping calls release out of order', () => {
    document.body.innerHTML = '<div id="k1"><button id="t1"></button></div><div id="k2"><button id="t2"></button></div><nav id="n"></nav><aside id="pre" aria-hidden="false"></aside>'
    const first = hideOthersFromAT([document.getElementById('t1')])
    const second = hideOthersFromAT([document.getElementById('t2')])
    expect(document.getElementById('n')).toHaveAttribute('aria-hidden', 'true')
    first() // non-LIFO
    expect(document.getElementById('n')).toHaveAttribute('aria-hidden', 'true')
    second()
    expect(document.getElementById('n')).not.toHaveAttribute('aria-hidden')
    expect(document.getElementById('pre')).toHaveAttribute('aria-hidden', 'false')
    expect(document.getElementById('k1')).not.toHaveAttribute('aria-hidden')
    expect(document.getElementById('k2')).not.toHaveAttribute('aria-hidden')
  })

  it('release is idempotent', () => {
    document.body.innerHTML = '<div id="k"><button id="t"></button></div><nav id="n"></nav>'
    const a = hideOthersFromAT([document.getElementById('t')])
    const b = hideOthersFromAT([document.getElementById('t')])
    a(); a()
    expect(document.getElementById('n')).toHaveAttribute('aria-hidden', 'true')
    b()
    expect(document.getElementById('n')).not.toHaveAttribute('aria-hidden')
  })
})
