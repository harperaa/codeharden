import {
  AdditiveBlending,
  CanvasTexture,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SRGBColorSpace,
} from "three";
import { canvasOf, colour, type Kit } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * The crew's materials (#476). Bodies are a soft matte plastic with a rim of light round their
 * silhouette, so a figure stands out from the floor even when it is a few pixels tall; eyes are
 * glossy. Glows are painted light: a soft disc added over the scene, turned to the camera or
 * lying on the floor.
 */

/** Adds the rim of light: brighter the more a surface turns away from the viewer. */
function rimmed(material: MeshStandardMaterial, rim: { value: number }): MeshStandardMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.rim = rim;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float rim;")
      .replace(
        "#include <opaque_fragment>",
        `float edge = 1.0 - saturate( dot( geometryNormal, geometryViewDir ) );
         outgoingLight += ( diffuseColor.rgb * 0.75 + 0.25 ) * edge * edge * edge * rim
           * ( 0.55 + 0.45 * geometryNormal.y );
         #include <opaque_fragment>`,
      );
  };
  return material;
}

/** A soft disc: bright in the middle, gone at the edge; with `ring`, a thin line near its edge. */
function discCanvas(ring: boolean): HTMLCanvasElement {
  const canvas = canvasOf(128, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, `rgba(255, 255, 255, ${ring ? 0.75 : 1})`);
  g.addColorStop(0.25, `rgba(255, 255, 255, ${ring ? 0.5 : 0.42})`);
  g.addColorStop(0.6, `rgba(255, 255, 255, ${ring ? 0.26 : 0.09})`);
  g.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  if (ring) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(64, 64, 52, 0, Math.PI * 2);
    ctx.stroke();
  }
  return canvas;
}

/** A soft round shadow with a tight dark core where the feet stand. */
function shadowCanvas(): HTMLCanvasElement {
  const canvas = canvasOf(64, 64);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(0.45, "rgba(0,0,0,0.72)");
  g.addColorStop(0.72, "rgba(0,0,0,0.24)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return canvas;
}

export function crewMaterials(kit: Kit) {
  const rim = { value: 0.6 };
  const disc = (ring: boolean) => {
    const map = kit.own(new CanvasTexture(discCanvas(ring)));
    map.colorSpace = SRGBColorSpace;
    return kit.own(
      new MeshBasicMaterial({
        map,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
  };
  const m = {
    skin: rimmed(kit.gloss(null, { roughness: 0.52 }), rim),
    clay: kit.matte(null),
    ink: kit.gloss(null, { roughness: 0.16 }),
    tip: kit.own(new MeshBasicMaterial({ toneMapped: false })),
    white: kit.own(new MeshBasicMaterial({ color: 0xffffff, toneMapped: false })),
    halo: kit.own(
      new MeshBasicMaterial({
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    ),
    glow: disc(false),
    spot: disc(true),
    smoke: kit.matte(null, { transparent: true, opacity: 0.8 }),
    ring: kit.own(
      new MeshBasicMaterial({
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        toneMapped: false,
      }),
    ),
    lens: kit.own(
      new MeshStandardMaterial({
        transparent: true,
        opacity: 0.4,
        roughness: 0.1,
        depthWrite: false,
      }),
    ),
    shadow: kit.own(
      new MeshBasicMaterial({
        color: 0x000000,
        map: kit.canvasTexture(shadowCanvas()),
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    ),
  };
  return {
    ...m,
    setPalette(p: FloorPalette): void {
      rim.value = p.dark ? 0.62 : 0.3;
      m.ink.color = colour(p.ink);
      // Neutral, so a selection is never taken for someone who needs you.
      m.ring.color = colour(p.dark ? p.paper : p.ink);
      m.smoke.color = colour(p.dark ? [0.62, 0.64, 0.68] : [0.55, 0.56, 0.6]);
      m.lens.color = colour(p.glass);
      m.shadow.opacity = p.dark ? 0.6 : 0.3;
    },
  };
}

export type CrewMaterials = ReturnType<typeof crewMaterials>;
