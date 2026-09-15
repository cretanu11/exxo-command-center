import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const statusColor = {
  from_dxf: 0xf9bb36,
  in_progress: 0x74b6ff,
  executed: 0x42d88b,
  validated: 0x21cbd3,
  planned: 0xf9bb36,
};

function dropPer6m(slopePercent) {
  return (Number(slopePercent) * 6).toFixed(1);
}

// Textură de capac de cămin din fontă: inele concentrice + model romb,
// desenată pe canvas — nu un disc gri plat.
function makeLidTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const cx = size / 2,
    cy = size / 2;
  ctx.fillStyle = "#2b2f33";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#3a3f44";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
  ctx.fill();
  for (let r = size * 0.44; r > size * 0.08; r -= size * 0.06) {
    ctx.strokeStyle = "#24282c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = "#4a5056";
  ctx.lineWidth = 3;
  const spokes = 12;
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * size * 0.1, cy + Math.sin(a) * size * 0.1);
    ctx.lineTo(cx + Math.cos(a) * size * 0.46, cy + Math.sin(a) * size * 0.46);
    ctx.stroke();
  }
  ctx.fillStyle = "#4a5056";
  ctx.font = "700 15px Manrope, sans-serif";
  ctx.textAlign = "center";
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i / 6) * Math.PI * 2);
    ctx.fillText("EXXO", 0, -size * 0.3);
    ctx.restore();
  }
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeLabel(text) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#081016ee";
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = "#f3f5f6";
  ctx.font = "700 28px Manrope, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 128, 42);
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(6, 1.5, 1);
  sprite.renderOrder = 10;
  return sprite;
}

async function loadSatelliteTexture(minLon, minLat, maxLon, maxLat) {
  const url =
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?` +
    `bbox=${minLon},${minLat},${maxLon},${maxLat}&bboxSR=4326&size=1024,1024&format=jpg&f=image`;
  return new Promise((resolve) => {
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        resolve(tex);
      },
      undefined,
      () => resolve(null),
    );
  });
}

export default function Twin({
  assets = [],
  segments = [],
  height = 520,
  playDate = null,
  playing = false,
  selectedAsset = null,
  selectedSegmentId = null,
  onSelectAsset,
  onSelectSegment,
}) {
  const el = useRef(null);
  const stateRef = useRef({});
  const hoverRef = useRef(null);
  const selectedRef = useRef(selectedAsset);
  selectedRef.current = selectedAsset;
  const [pipeInfo, setPipeInfo] = useState(null);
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
    grid.position.y = 0.01;
    scene.add(grid);
    const groundColor = new THREE.MeshStandardMaterial({
      color: 0x0e1820,
      roughness: 1,
      metalness: 0,
    });
    let groundW = 400,
      groundD = 400;
    const withLatLon = usable.filter(
      (a) => Number.isFinite(a.lon) && Number.isFinite(a.lat),
    );
    if (usable.length) {
      const pad = 40;
      const minX = Math.min(...usable.map((a) => a.x)) - pad;
      const maxX = Math.max(...usable.map((a) => a.x)) + pad;
      const minY = Math.min(...usable.map((a) => a.y)) - pad;
      const maxY = Math.max(...usable.map((a) => a.y)) + pad;
      groundW = Math.max(60, maxX - minX);
      groundD = Math.max(60, maxY - minY);
    }
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(groundW, groundD),
      groundColor,
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.receiveShadow = true;
    scene.add(ground);
    if (withLatLon.length) {
      const padDeg = 0.0006;
      const minLon = Math.min(...withLatLon.map((a) => a.lon)) - padDeg;
      const maxLon = Math.max(...withLatLon.map((a) => a.lon)) + padDeg;
      const minLat = Math.min(...withLatLon.map((a) => a.lat)) - padDeg;
      const maxLat = Math.max(...withLatLon.map((a) => a.lat)) + padDeg;
      loadSatelliteTexture(minLon, minLat, maxLon, maxLat).then((tex) => {
        if (!tex || stateRef.current.dead) return;
        groundColor.map = tex;
        groundColor.color.set(0xffffff);
        groundColor.needsUpdate = true;
      });
    }

    const cutoff = playDate ? new Date(playDate).getTime() : Infinity;
    const isExecuted = (segment) => {
      if (segment.status !== "executed" && segment.status !== "validated")
        return false;
      if (!playDate) return true;
      const stamp = segment.executed_at || segment.created_at;
      if (!stamp) return true;
      return new Date(stamp).getTime() <= cutoff;
    };

    const lidTexture = makeLidTexture();
    const pickables = []; // { mesh, kind: 'asset'|'segment', data }
    const assetGroups = new Map(); // code -> { meshes: [], depth }
    const segmentMeshes = new Map(); // segment id -> pipe mesh
    const byId = new Map(usable.map((a) => [a.id, a]));
    for (const asset of usable) {
      const x = asset.x - cx;
      const z = -(asset.y - cy);
      const realDepth =
        asset.cover_elevation != null && asset.invert_elevation != null
          ? Math.max(0.05, asset.cover_elevation - asset.invert_elevation)
          : null;
      const depth = realDepth != null ? Math.max(0.8, realDepth * 8) : 0.35;
      const color = new THREE.Color(statusColor[asset.status] || 0xf9bb36);
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.62, depth, 16),
        new THREE.MeshStandardMaterial({ color, roughness: 0.55 }),
      );
      shaft.position.y = depth / 2;
      shaft.castShadow = true;
      shaft.receiveShadow = true;
      group.add(shaft);
      // Rama de fontă a căminului, la nivelul solului.
      const collar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.88, 0.95, 0.16, 24),
        new THREE.MeshStandardMaterial({
          color: 0x3a3f44,
          roughness: 0.5,
          metalness: 0.6,
        }),
      );
      collar.position.y = depth + 0.08;
      collar.castShadow = true;
      group.add(collar);
      // Capacul, cu textura desenată (inele + romburi), ușor îngropat în ramă.
      const lid = new THREE.Mesh(
        new THREE.CylinderGeometry(0.82, 0.82, 0.07, 24),
        new THREE.MeshStandardMaterial({
          map: lidTexture,
          roughness: 0.65,
          metalness: 0.4,
        }),
      );
      lid.position.y = depth + 0.155;
      lid.castShadow = true;
      group.add(lid);
      scene.add(group);
      const meshes = [shaft, collar, lid];
      for (const m of meshes) {
        m.userData.kind = "asset";
        m.userData.asset = asset;
        pickables.push(m);
      }
      const sprite = makeLabel(asset.code);
      sprite.position.set(x, depth + 1.4, z);
      sprite.visible = false;
      scene.add(sprite);
      assetGroups.set(asset.code, { meshes, sprite, depth, x, z });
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
      pipe.userData.kind = "segment";
      pipe.userData.segment = segment;
      scene.add(pipe);
      pickables.push(pipe);
      segmentMeshes.set(segment.id, pipe);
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

    // --- interacțiune: click pe cămin/țeavă, etichetă doar la hover ---
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downPos = null,
      hovered = null;
    function pickAt(clientX, clientY) {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickables, false);
      return hits[0]?.object || null;
    }
    function onPointerDown(e) {
      downPos = { x: e.clientX, y: e.clientY };
    }
    function onPointerMove(e) {
      const hit = pickAt(e.clientX, e.clientY);
      if (hit !== hovered) {
        hovered = hit;
        renderer.domElement.style.cursor = hit ? "pointer" : "";
        hoverRef.current = hit?.userData.kind === "asset" ? hit.userData.asset.code : null;
      }
    }
    function onPointerUp(e) {
      if (!downPos) return;
      const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      downPos = null;
      if (moved > 6) return; // a fost rotire cameră, nu click
      const hit = pickAt(e.clientX, e.clientY);
      if (!hit) {
        setPipeInfo(null);
        return;
      }
      if (hit.userData.kind === "asset") {
        setPipeInfo(null);
        onSelectAsset?.(hit.userData.asset.code, hit.userData.asset.id);
      } else if (hit.userData.kind === "segment") {
        onSelectSegment?.(hit.userData.segment.id);
        setPipeInfo(hit.userData.segment);
      }
    }
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    stateRef.current = { assetGroups, segmentMeshes };
    let frame;
    const t0 = performance.now();
    const tick = () => {
      if (stateRef.current.dead) return;
      // Eticheta apare doar peste căminul selectat sau cel de sub cursor.
      for (const [code, g] of assetGroups) {
        g.sprite.visible = code === selectedRef.current || code === hoverRef.current;
      }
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
      stateRef.current.dead = true;
      cancelAnimationFrame(frame);
      removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      renderer.dispose();
      host.innerHTML = "";
    };
  }, [assets, segments, playDate, playing, height]);

  // Highlight-ul căminului selectat (fără să reconstruim toată scena).
  useEffect(() => {
    const groups = stateRef.current.assetGroups;
    if (!groups) return;
    for (const [code, g] of groups) {
      const on = code === selectedAsset;
      for (const mesh of g.meshes) {
        if (mesh.material.emissive) {
          mesh.material.emissive.set(on ? 0xf9bb36 : 0x000000);
          mesh.material.emissiveIntensity = on ? 0.6 : 0;
        }
      }
    }
  }, [selectedAsset]);

  useEffect(() => {
    const meshes = stateRef.current.segmentMeshes;
    if (!meshes) return;
    for (const [id, mesh] of meshes) {
      const on = id === Number(selectedSegmentId);
      mesh.material.emissive?.set(on ? 0xffffff : 0x000000);
      mesh.material.emissiveIntensity = on ? 0.5 : 0;
    }
  }, [selectedSegmentId]);

  const sample = assets.find(
    (asset) => asset.cover_elevation != null && asset.invert_elevation != null,
  );
  const real = sample
    ? (sample.cover_elevation - sample.invert_elevation).toFixed(2)
    : null;
  return (
    <div className="twinWrap">
      <div className="twinStage" ref={el} style={{ height }} />
      {pipeInfo ? (
        <div className="twinPipeInfo">
          <button className="twinPipeClose" onClick={() => setPipeInfo(null)}>
            ×
          </button>
          <strong>
            {pipeInfo.from_code} → {pipeInfo.to_code}
          </strong>
          <span>{pipeInfo.length_m?.toFixed(1)} m</span>
          <span>
            {pipeInfo.slope != null
              ? `${pipeInfo.slope.toFixed(2)}% · ${dropPer6m(pipeInfo.slope)} cm / 6 m`
              : "pantă nedeterminată"}
          </span>
          <span className={pipeInfo.status === "executed" ? "safeText" : ""}>
            {pipeInfo.status === "executed" ? "Executat" : "Planificat"}
          </span>
        </div>
      ) : null}
      <div className="twinLegend">
        {real
          ? `Adâncime afișată ×8 · exemplu ${sample.code}: ${real} m reali → ${(real * 8).toFixed(1)} m pe ecran`
          : "Adâncime afișată ×8 când există CT și CR. Acum căminele sunt plate — fără radier în date."}
      </div>
    </div>
  );
}
