import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const statusColor = {
  from_dxf: 0xf9bb36,
  in_progress: 0x74b6ff,
  executed: 0x42d88b,
  validated: 0x21cbd3,
  planned: 0xf9bb36,
};

export default function Twin({
  assets = [],
  segments = [],
  height = 520,
  playDate = null,
  playing = false,
}) {
  const el = useRef(null);
  useEffect(() => {
    const host = el.current;
    if (!host) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x081016);
    scene.fog = new THREE.Fog(0x081016, 180, 520);
    const camera = new THREE.PerspectiveCamera(
      50,
      host.clientWidth / Math.max(host.clientHeight, 1),
      0.1,
      4000,
    );
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(host.clientWidth, host.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = true;
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    scene.add(new THREE.AmbientLight(0xb8c4cc, 0.7));
    const sun = new THREE.DirectionalLight(0xffe6b0, 1.1);
    sun.position.set(80, 140, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -160;
    sun.shadow.camera.right = 160;
    sun.shadow.camera.top = 160;
    sun.shadow.camera.bottom = -160;
    sun.shadow.camera.far = 400;
    sun.shadow.bias = -0.0015;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x4d7cff, 0.35);
    fill.position.set(-60, 40, -80);
    scene.add(fill);

    const usable = assets.filter((a) => Number.isFinite(a.x) && Number.isFinite(a.y));
    const cx = usable.reduce((s, a) => s + a.x, 0) / (usable.length || 1);
    const cy = usable.reduce((s, a) => s + a.y, 0) / (usable.length || 1);
    const grid = new THREE.GridHelper(240, 24, 0x2a3a44, 0x162028);
    scene.add(grid);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.MeshStandardMaterial({
        color: 0x0e1820,
        roughness: 1,
        metalness: 0,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    scene.add(ground);

    const cutoff = playDate ? new Date(playDate).getTime() : Infinity;
    const isExecuted = (segment) => {
      if (segment.status !== "executed" && segment.status !== "validated")
        return false;
      if (!playDate) return true;
      const stamp = segment.executed_at || segment.created_at;
      if (!stamp) return true;
      return new Date(stamp).getTime() <= cutoff;
    };

    const byId = new Map(usable.map((a) => [a.id, a]));
    for (const asset of usable) {
      const x = asset.x - cx;
      const z = -(asset.y - cy);
      const realDepth =
        asset.cover_elevation != null && asset.invert_elevation != null
          ? Math.max(0.05, asset.cover_elevation - asset.invert_elevation)
          : null;
      const depth = realDepth != null ? Math.max(0.8, realDepth * 8) : 0.35;
      const color = new THREE.Color(
        statusColor[asset.status] || 0xf9bb36,
      );
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.55, 0.7, depth, 16),
        new THREE.MeshStandardMaterial({ color, roughness: 0.45 }),
      );
      shaft.position.set(x, depth / 2, z);
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      scene.add(shaft);
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.85, 0.85, 0.12, 20),
        new THREE.MeshStandardMaterial({ color: 0xd2dae1, metalness: 0.4 }),
      );
      lid.position.set(x, depth + 0.06, z);
      lid.castShadow = true;
      scene.add(lid);
      const sprite = makeLabel(asset.code);
      sprite.position.set(x, depth + 1.4, z);
      scene.add(sprite);
    }
    for (const segment of segments) {
      const from = byId.get(segment.from_asset_id);
      const to = byId.get(segment.to_asset_id);
      if (!from || !to) continue;
      const executed = isExecuted(segment);
      const a = new THREE.Vector3(from.x - cx, 0.25, -(from.y - cy));
      const b = new THREE.Vector3(to.x - cx, 0.25, -(to.y - cy));
      if (from.invert_elevation != null && from.cover_elevation != null)
        a.y = Math.max(
          0.2,
          (from.cover_elevation - from.invert_elevation) * 8 - 0.4,
        );
      if (to.invert_elevation != null && to.cover_elevation != null)
        b.y = Math.max(
          0.2,
          (to.cover_elevation - to.invert_elevation) * 8 - 0.4,
        );
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length();
      if (len < 0.2) continue;
      const pipe = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, len, 10),
        new THREE.MeshStandardMaterial({
          color: executed ? 0x42d88b : 0xf9bb36,
          roughness: 0.35,
          transparent: true,
          opacity: executed ? 1 : 0.55,
        }),
      );
      pipe.position.copy(a).add(b).multiplyScalar(0.5);
      pipe.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        dir.clone().normalize(),
      );
      pipe.castShadow = true;
      scene.add(pipe);
    }
    const path = [];
    for (const segment of segments) {
      if (!isExecuted(segment)) continue;
      const from = byId.get(segment.from_asset_id);
      const to = byId.get(segment.to_asset_id);
      if (!from || !to) continue;
      path.push(
        new THREE.Vector3(from.x - cx, 8, -(from.y - cy)),
        new THREE.Vector3(to.x - cx, 8, -(to.y - cy)),
      );
    }
    camera.position.set(70, 55, 90);
    controls.target.set(0, 2, 0);
    let frame;
    const t0 = performance.now();
    const tick = () => {
      if (playing && path.length > 1) {
        const u = ((performance.now() - t0) / 9000) % 1;
        const i = Math.min(path.length - 2, Math.floor(u * (path.length - 1)));
        const local = u * (path.length - 1) - i;
        const here = path[i].clone().lerp(path[i + 1], local);
        const look = path[Math.min(path.length - 1, i + 1)];
        camera.position.copy(here).add(new THREE.Vector3(18, 22, 18));
        controls.target.copy(look);
      }
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(tick);
    };
    tick();
    const onResize = () => {
      camera.aspect = host.clientWidth / Math.max(host.clientHeight, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(host.clientWidth, host.clientHeight);
    };
    addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
      host.innerHTML = "";
    };
  }, [assets, segments, playDate, playing, height]);
  const sample = assets.find(
    (asset) =>
      asset.cover_elevation != null && asset.invert_elevation != null,
  );
  const real = sample
    ? (sample.cover_elevation - sample.invert_elevation).toFixed(2)
    : null;
  return (
    <div className="twinWrap">
      <div className="twinStage" ref={el} style={{ height }} />
      <div className="twinLegend">
        {real
          ? `Adâncime afișată ×8 · exemplu ${sample.code}: ${real} m reali → ${(real * 8).toFixed(1)} m pe ecran`
          : "Adâncime afișată ×8 când există CT și CR. Acum căminele sunt plate — fără radier în date."}
      </div>
    </div>
  );
}

function makeLabel(text) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#081016";
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = "#f3f5f6";
  ctx.font = "700 28px Manrope, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 128, 42);
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(6, 1.5, 1);
  return sprite;
}
