import { describe, it, expect, beforeEach } from 'vitest';
import { TrackBus } from './TrackBus.js';

// Minimal fake Web Audio graph: real AudioContext isn't available under Node,
// so these nodes just record connect/disconnect calls instead of routing audio.
let nid = 0;
function fakeNode(kind) {
  const id = ++nid;
  const node = {
    kind, id,
    _out: new Set(),
    connect(dest) { node._out.add(dest); },
    disconnect(dest) {
      if (dest === undefined) node._out.clear();
      else node._out.delete(dest);
    },
    get gain()      { return { value: 0, linearRampToValueAtTime() {} }; },
    get frequency() { return { value: 0 }; },
    get pan()       { return { value: 0 }; },
    get Q()         { return { value: 0 }; },
    get fftSize()   { return 512; },
    set fftSize(_)  {},
    smoothingTimeConstant: 0,
  };
  return node;
}

function fakeCtx() {
  return {
    createBiquadFilter: () => fakeNode('Biquad'),
    createGain: () => fakeNode('Gain'),
    createStereoPanner: () => fakeNode('Panner'),
    createAnalyser: () => fakeNode('Analyser'),
    currentTime: 0,
  };
}

// A plugin's inputNode/outputNode are two distinct nodes wired together
// internally by the plugin's own create() — e.g. lo.connect(mid); mid.connect(hi)
// in plugins/index.js. Mirror that here with a direct pass-through connection,
// since TrackBus is only ever responsible for the *external* splice points.
function fakePlugin(label) {
  let destroyed = false;
  const inputNode = fakeNode(`${label}_in`);
  const outputNode = fakeNode(`${label}_out`);
  inputNode.connect(outputNode);
  return {
    instanceId: label,
    node: {
      inputNode, outputNode,
      destroy() { destroyed = true; },
      get destroyed() { return destroyed; },
    },
  };
}

const linksFrom = (node) => [...node._out];
const isLinked = (from, to) => from._out.has(to);

describe('TrackBus plugin chain', () => {
  let ctx, master, bus;

  beforeEach(() => {
    nid = 0;
    ctx = fakeCtx();
    master = fakeNode('MasterInput');
    bus = new TrackBus(ctx, master, { volume: 80, pan: 0, mute: false });
  });

  it('routes eqHigh straight to the fader with no plugins or inserts', () => {
    expect(isLinked(bus.eqHigh, bus.fader)).toBe(true);
    expect(linksFrom(bus.eqHigh)).toEqual([bus.fader]);
    expect(bus.getPlugins()).toEqual([]);
  });

  it('splices a single plugin between eqHigh and the fader', () => {
    const a = fakePlugin('A');
    bus.addPlugin(a);
    expect(isLinked(bus.eqHigh, a.node.inputNode)).toBe(true);
    expect(isLinked(a.node.outputNode, bus.fader)).toBe(true);
    expect(isLinked(bus.eqHigh, bus.fader)).toBe(false); // old direct link is gone
    expect(bus.getPlugins().map(p => p.instanceId)).toEqual(['A']);
  });

  it('chains multiple plugins in series, in add order', () => {
    const a = fakePlugin('A');
    const b = fakePlugin('B');
    bus.addPlugin(a);
    bus.addPlugin(b);
    expect(isLinked(bus.eqHigh, a.node.inputNode)).toBe(true);
    expect(isLinked(a.node.outputNode, b.node.inputNode)).toBe(true);
    expect(isLinked(b.node.outputNode, bus.fader)).toBe(true);
  });

  it('bridges around a removed plugin and destroys its node', () => {
    const a = fakePlugin('A');
    const b = fakePlugin('B');
    bus.addPlugin(a);
    bus.addPlugin(b);
    bus.removePlugin('A');
    expect(isLinked(bus.eqHigh, b.node.inputNode)).toBe(true);
    expect(isLinked(b.node.outputNode, bus.fader)).toBe(true);
    expect(a.node.destroyed).toBe(true);
    expect(bus.getPlugins().map(p => p.instanceId)).toEqual(['B']);
  });

  it('returns to a direct eqHigh -> fader link once every plugin is removed', () => {
    const a = fakePlugin('A');
    bus.addPlugin(a);
    bus.removePlugin('A');
    expect(isLinked(bus.eqHigh, bus.fader)).toBe(true);
  });

  it('removePlugin is a no-op for an unknown instanceId', () => {
    const a = fakePlugin('A');
    bus.addPlugin(a);
    expect(() => bus.removePlugin('does-not-exist')).not.toThrow();
    expect(bus.getPlugins().map(p => p.instanceId)).toEqual(['A']);
  });

  it("does not disturb a plugin's own internal routing on rebuild", () => {
    // Simulates an effect that fans its input out to internal dry/wet nodes,
    // like the real reverb/delay/crush implementations in effects.js and
    // plugins/index.js. A naive "blanket disconnect" rebuild would sever this.
    const a = fakePlugin('A');
    const internalDry = fakeNode('A_dry');
    a.node.inputNode.connect(internalDry);
    bus.addPlugin(a);

    const b = fakePlugin('B');
    bus.addPlugin(b); // triggers a second rebuild — must not touch A's internals

    expect(isLinked(a.node.inputNode, internalDry)).toBe(true);
    expect(isLinked(a.node.inputNode, a.node.outputNode)).toBe(true); // its own pass-through too
  });

  it('chains an insert (effects.js) and a plugin (plugin rack) together in slot -> plugin order', () => {
    const insertA = { inputNode: fakeNode('Insert_in'), outputNode: fakeNode('Insert_out') };
    bus.setInsert(0, insertA);
    const p = fakePlugin('P');
    bus.addPlugin(p);
    expect(isLinked(bus.eqHigh, insertA.inputNode)).toBe(true);
    expect(isLinked(insertA.outputNode, p.node.inputNode)).toBe(true);
    expect(isLinked(p.node.outputNode, bus.fader)).toBe(true);
  });

  it('destroy() on bus teardown destroys every plugin instance', () => {
    const a = fakePlugin('A');
    const b = fakePlugin('B');
    bus.addPlugin(a);
    bus.addPlugin(b);
    bus.disconnect();
    expect(a.node.destroyed).toBe(true);
    expect(b.node.destroyed).toBe(true);
  });
});
