import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

// Only these exports share a UV layout and a separate conformal mouth.
export function isFullExpr(vrm: VRM): boolean {
  return (
    vrm.meta.metaVersion === "1" && /^Kosaka Kirino (Uniform|Casual|Maid) FullExpr$/i.test(vrm.meta.name)
  );
}

// MToon draws the same index buffer a second time for back-facing outlines.
// The eyelid triangles fold over during a blink and draw vertical bars on the face.
// Keep the complete surface in pass 1 and exclude just that strip from pass 2.
function trimLidOutline(
  mesh: THREE.Mesh,
  blink: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
) {
  const { index, groups } = mesh.geometry;
  if (!index || !Array.isArray(mesh.material) || groups.length !== 2) return;
  const outline = groups.find((g) =>
    (mesh.material as THREE.Material[])[g.materialIndex!]?.name.endsWith("(Outline)"),
  );
  if (!outline || outline.count !== index.count || outline.start !== 0) return;

  const rest: number[] = [],
    lids: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i),
      b = index.getX(i + 1),
      c = index.getX(i + 2);
    const layer = blink.getY(a) || blink.getY(b) || blink.getY(c) ? lids : rest;
    layer.push(a, b, c);
  }
  index.set(rest);
  index.set(lids, rest.length);
  index.needsUpdate = true;
  outline.count = rest.length;
}

// Width, opening, corner lift (metres) of the existing painted lip patch.
// Keep the patch on the face even at zero weight. Sliding through the cheek
// exposes BOTH the original smile and the phoneme at partial weights.
const shapes: Record<string, [number, number, number]> = {
  neutral: [1.08, 0.115, 0.0021],
  happy: [1.43, 1.0, 0.0046],
  relaxed: [1.03, 0.14, 0.0034],
  angry: [0.94, 0.18, -0.0039],
  sad: [0.82, 0.28, -0.0032],
  surprised: [0.65, 1.18, 0],
  blush: [0.8, 0.12, 0.0008],
  aa: [1.06, 1.09, 0],
  ih: [1.13, 0.38, 0.0008],
  ee: [1.22, 0.58, 0.001],
  ou: [0.54, 0.63, 0],
  oh: [0.74, 0.94, 0],
};

function fitMouth(mesh: THREE.Mesh, names: Record<string, number>) {
  const geo = mesh.geometry;
  const { uv, position } = geo.attributes;
  if (position.count !== 29 || !uv || !geo.morphTargetsRelative) return;
  const deltas = geo.morphAttributes.position;
  for (let i = 0; i < position.count; i++) {
    // Use the atlas coordinates, independent of vertex order and outfit height.
    const u = uv.getX(i) * 2048 - 801,
      v = uv.getY(i) * 2048 - 863;
    const x = position.getX(i),
      y = position.getY(i),
      z = position.getZ(i);
    const inner = Math.abs(u) < 24 && Math.abs(v) < 22;
    const point = ([width, opening, lift]: number[]) => {
      const dx = inner ? (width - 1) * x : 0;
      const dy = inner ? v * 0.0006 * (1 - opening) + lift * (Math.abs(u) / 21) ** 2 : 0;
      // Approximate the cheek slope and curvature, including along the chin.
      const dz = 0.00205 + 0.422 * dy - 5 * dy * dy - 3.3 * dx * (2 * x + dx);
      return new THREE.Vector3(x + dx, y + dy, z + dz);
    };
    const base = point(shapes.neutral);
    position.setXYZ(i, base.x, base.y, base.z);
    for (const [key, idx] of Object.entries(names)) {
      const d = point(shapes[key] ?? shapes.neutral).sub(base);
      deltas[idx].setXYZ(i, d.x, d.y, d.z);
    }
  }
}

// Tint the two painted cheek marks in the existing atlas. This is restricted
// to the lit skin pass, leaving the outline and separate lip material alone.
function bindCheekColor(mesh: THREE.Mesh, intensity: { value: number }) {
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!(material instanceof THREE.ShaderMaterial)) return;
  const sample = "diffuseColor *= sampledDiffuseColor;";
  if (!material.fragmentShader.includes(sample)) return;
  material.uniforms.uCheekTint = intensity;
  material.fragmentShader =
    "uniform float uCheekTint;\n" +
    material.fragmentShader.replace(
      sample,
      `${sample}
    vec2 cheek = abs(mapUv * 2048.0 - vec2(1825.0, 814.0)) - vec2(105.0, 0.0);
    cheek /= vec2(46.0, 24.0);
    float falloff = 1.0 - smoothstep(0.0, 1.0, dot(cheek, cheek));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.115, 0.116), 0.42 * uCheekTint * falloff);`,
    );
  material.needsUpdate = true;
}

export function prepareFullExpr(vrm: VRM) {
  const cheeks = { value: 0 };
  let mouth: THREE.Mesh | undefined;
  vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.morphTargetDictionary) return;
    const names = obj.morphTargetDictionary;
    const geo: THREE.BufferGeometry = obj.geometry;
    const targets = geo.morphAttributes.position;
    if (!targets?.[names.blink] || !targets[names.aa]) return;
    if (obj.material.name?.startsWith("KirinoMouth_")) {
      mouth = obj;
      fitMouth(obj, names);
      return;
    }
    const blink = targets[names.blink];
    trimLidOutline(obj, blink);
    bindCheekColor(obj, cheeks);
    // Pivot the upper lash around the middle of each eye. The original
    // angry/sad shapes moved both corners down by almost the same amount.
    for (let i = 0; i < blink.count; i++) {
      const side = THREE.MathUtils.clamp(
        (Math.abs(geo.attributes.position.getX(i)) - 0.048) / 0.024,
        -1,
        1,
      );
      for (const key of ["angry", "sad", "happy", "relaxed", "surprised"]) {
        const a = targets[names[key]];
        if (!a || !a.getY(i)) continue;
        const dy = a.getY(i);
        if (blink.getY(i)) {
          if (key === "angry") a.setY(i, dy * 0.78 + side * 0.0068);
          if (key === "sad") a.setY(i, dy * 0.86 - side * 0.0076);
        } else if (geo.attributes.uv.getY(i) * 2048 < 724) {
          a.setY(i, dy * (key === "angry" || key === "sad" ? 2.0 : 1.3));
        } else if (key === "happy") {
          a.setY(i, dy * 0.7);
        }
      }
    }
  });
  return { mouth, cheeks };
}
