// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Texture Stitcher" plugin (upstream by McHorse): combines several
// textures into one.
// No upstream code was copied (licences differ; BBB is MIT).
//
// Shelf packing in input order (deterministic placements an AI agent
// can rely on when remapping UVs itself): textures are placed left to
// right, wrapping to a new shelf when the row exceeds the atlas width.
// Atlas width defaults to the smallest power of two that covers the
// total area (and at least the widest texture), matching Minecraft's
// usual power-of-two preference. Padding (transparent) is supported.
// The returned placements map each input name to {x, y, width, height}
// in the atlas — use them to offset a model's UV rects.
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

function checkOne(tex, i) {
  if (!tex || !(tex.width > 0) || !(tex.height > 0) || !tex.data || tex.data.length < tex.width * tex.height * 4) {
    throw new Error(`textures[${i}] must be {name?, width, height, data: RGBA bytes}`);
  }
  return {
    name: tex.name || `texture_${i + 1}`,
    width: tex.width, height: tex.height,
    data: tex.data,
  };
}

const nextPow2 = (n) => { let p = 1; while (p < n) p *= 2; return p; };

export default {
  id: 'texture_stitcher',
  title: 'Texture Stitcher',
  version: '1.0.0',
  group: 'Nice for textures',
  description: 'Combines several textures into one atlas and reports each placement for UV remapping.',
  upstream: { author: 'McHorse', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/texture_stitcher' },
  actions: [
    {
      id: 'stitch',
      title: 'Stitch textures into atlas',
      kind: 'multi-texture',
      description: 'Input {textures: [{name,width,height,data}]}. Shelf-packs in input order into one RGBA atlas. params: width (0 = auto power-of-two), padding (transparent gap texels around each texture).',
      params: { width: 0, padding: 0 },
      run(input, params = {}) {
        const list = (input && input.textures) || [];
        if (!list.length) throw new Error('stitch needs input.textures with at least one texture (headless: use plugins/run.mjs --textures a.png,b.png)');
        const p = { width: 0, padding: 0, ...params };
        if (!(p.padding >= 0)) throw new Error('padding must be >= 0');
        const texs = list.map(checkOne);
        const pad = p.padding;
        const maxW = Math.max(...texs.map((t) => t.width)) + pad * 2;
        const area = texs.reduce((a, t) => a + (t.width + pad * 2) * (t.height + pad * 2), 0);
        let atlasW = p.width > 0 ? Math.floor(p.width) : nextPow2(Math.max(maxW, Math.ceil(Math.sqrt(area))));
        if (atlasW < maxW) atlasW = maxW;
        // Shelf-pack.
        const placements = {};
        let x = 0, y = 0, shelfH = 0;
        const seen = new Set();
        for (const t of texs) {
          const w = t.width + pad * 2, h = t.height + pad * 2;
          if (x + w > atlasW) { x = 0; y += shelfH; shelfH = 0; }
          let name = t.name, n = 2;
          while (seen.has(name)) name = `${t.name}_${n++}`;
          seen.add(name);
          placements[name] = { x: x + pad, y: y + pad, width: t.width, height: t.height };
          t._placeName = name;
          x += w;
          shelfH = Math.max(shelfH, h);
        }
        const atlasH = y + shelfH;
        const data = new Uint8Array(atlasW * atlasH * 4); // transparent black
        for (const t of texs) {
          const pl = placements[t._placeName];
          delete t._placeName;
          for (let row = 0; row < t.height; row++) {
            const src = row * t.width * 4;
            const dst = ((pl.y + row) * atlasW + pl.x) * 4;
            data.set(t.data.subarray ? t.data.subarray(src, src + t.width * 4) : Uint8Array.from(t.data.slice(src, src + t.width * 4)), dst);
          }
        }
        return {
          texture: { width: atlasW, height: atlasH, data },
          placements,
          report: { inputs: texs.length, atlasWidth: atlasW, atlasHeight: atlasH, padding: pad },
          summary: `Stitched ${texs.length} texture(s) into ${atlasW}x${atlasH} atlas`,
        };
      },
    },
  ],
};
