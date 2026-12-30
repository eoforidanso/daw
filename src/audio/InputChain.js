// What the INPUT panel does to a microphone or instrument: gain, -10 dB pad, polarity
// flip and an 80 Hz low cut. Monitoring and the recorded take both go through here.
export function createInputChain(ctx, settings) {
  const cut  = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  cut.frequency.value = 80;
  cut.connect(gain);
  const update = ({ gain: level = 75, pad, invert, hpf }) => {
    cut.type = hpf ? 'highpass' : 'allpass';
    gain.gain.value = (level / 100) * (pad ? 10 ** (-10 / 20) : 1) * (invert ? -1 : 1);
  };
  update(settings);
  return { input: cut, output: gain, update, disconnect() { cut.disconnect(); gain.disconnect(); } };
}

/** The recorded take as it was heard, without its first `skip` seconds. */
export async function processTake(buffer, settings, skip = 0) {
  const from = Math.min(Math.max(0, skip), buffer.duration - 0.01);
  const ctx  = new OfflineAudioContext(buffer.numberOfChannels, Math.ceil((buffer.duration - from) * buffer.sampleRate), buffer.sampleRate);
  const chain = createInputChain(ctx, settings);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(chain.input);
  chain.output.connect(ctx.destination);
  src.start(0, from);
  return ctx.startRendering();
}
