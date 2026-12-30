import {
  BackSide,
  BoxGeometry,
  Color,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  Scene,
  type Texture,
  type WebGLRenderer,
} from "three";

/**
 * What the scene's metal, glass and plastic reflect (#476): a small dark photo studio with a warm
 * softbox at the upper left front, a cool strip behind on the right and a faint floor bounce. It is
 * rendered once into a prefiltered texture of about a megabyte; after that a reflection is
 * one lookup per pixel. The caller frees the texture.
 */
export function studioReflections(renderer: WebGLRenderer): { texture: Texture; free: () => void } {
  const scene = new Scene();
  const box = new BoxGeometry(1, 1, 1);
  const materials: MeshBasicMaterial[] = [];
  const panel = (
    colour: number,
    strength: number,
    at: [number, number, number],
    size: [number, number, number],
  ) => {
    const material = new MeshBasicMaterial({
      color: new Color(colour).multiplyScalar(strength),
      side: BackSide,
    });
    materials.push(material);
    const mesh = new Mesh(box, material);
    mesh.position.set(...at);
    mesh.scale.set(...size);
    scene.add(mesh);
  };
  panel(0x3a4252, 1, [0, 0, 0], [20, 12, 20]);
  // The softbox (warm), the strip (cool) and the light the floor throws back.
  panel(0xffe2bd, 9, [-6, 4.6, 6], [6, 0.4, 6]);
  panel(0xffffff, 3, [0, 5.8, 0], [12, 0.2, 5]);
  panel(0xa9c4ff, 7, [8.5, 1.5, -6], [0.4, 6, 5]);
  panel(0x6d6257, 1.2, [0, -5.8, 2], [16, 0.2, 14]);
  const generator = new PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.03, 0.1, 40, { size: 128 });
  generator.dispose();
  box.dispose();
  for (const m of materials) m.dispose();
  return { texture: target.texture, free: () => target.dispose() };
}
