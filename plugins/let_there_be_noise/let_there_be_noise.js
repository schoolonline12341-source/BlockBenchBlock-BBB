// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Let there Be Noise" plugin (upstream by Momoko): adds noise to
// textures, with selection and colour channel support.
// No upstream code was copied (licences differ; BBB is MIT).
//
// Deterministic: mulberry32 PRNG seeded by params.seed, so an AI agent
// (or a test) reproduces the exact same noise from the same inputs.
// Channels: 'rgb' | 'rgba' | 'r' | 'g' | 'b' | 'a'. Optional selection
// rect {x, y, width, height} in texels (clipped to the texture).
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

function checkTexture(tex) {
  if (!tex || !(tex.width > 0) || !(tex.height > 0) || !tex.data || tex.data.length < tex.width * tex.height * 4) {
    throw new Error('expected a texture {width, height, data: RGBA bytes}');
  }
  return { width: tex.width, height: tex.height, data: Uint8Array.from(tex.data) };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHANNELS = { rgb: [0, 1, 2], rgba: [0, 1, 2, 3], r: [0], g: [1], b: [2], a: [3] };
const clamp255 = (n) => Math.max(0, Math.min(255, Math.round(n)));

export default {
  id: 'let_there_be_noise',
  title: 'Let there Be Noise',
  version: '1.0.0',
  group: 'Nice for textures',
  description: 'Adds deterministic seeded noise to textures, with selection rect and colour-channel support.',
  upstream: { author: 'Momoko', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/let_there_be_noise' },
  actions: [
    {
      id: 'addNoise',
      title: 'Add noise to texture',
      kind: 'texture',
      description: 'Adds uniform random delta in [-amount, +amount] per selected channel per texel (seeded, reproducible). selection {x,y,width,height} optional (default whole texture); transparent texels are only noised when the alpha channel is selected.',
      params: { amount: 24, seed: 1234, channels: 'rgb', selection: null },
      run(input, params = {}) {
        const tex = checkTexture(input && input.texture);
        const p = { amount: 24, seed: 1234, channels: 'rgb', selection: null, ...params };
        const chans = CHANNELS[p.channels];
        if (!chans) throw new Error(`unknown channels "${p.channels}" (try: rgb, rgba, r, g, b, a)`);
        if (!(p.amount >= 0)) throw new Error('amount must be >= 0');
        const sel = p.selection || { x: 0, y: 0, width: tex.width, height: tex.height };
        const x0 = Math.max(0, Math.floor(sel.x || 0)), y0 = Math.max(0, Math.floor(sel.y || 0));
        const x1 = Math.min(tex.width, x0 + Math.max(0, Math.floor(sel.width ?? tex.width)));
        const y1 = Math.min(tex.height, y0 + Math.max(0, Math.floor(sel.height ?? tex.height)));
        const rand = mulberry32(p.seed);
        let touched = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * tex.width + x) * 4;
            const transparent = tex.data[idx + 3] === 0;
            if (transparent && !chans.includes(3)) continue;
            for (const c of chans) {
              tex.data[idx + c] = clamp255(tex.data[idx + c] + (rand() * 2 - 1) * p.amount);
            }
            touched++;
          }
        }
        return {
          texture: tex,
          report: { amount: p.amount, seed: p.seed, channels: p.channels, texelsTouched: touched, selection: { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) } },
          summary: `Added noise (±${p.amount}, seed ${p.seed}, channels ${p.channels}) to ${touched} texel(s)`,
        };
      },
    },
  ],
};
