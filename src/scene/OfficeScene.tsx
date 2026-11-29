import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import {
  Grid,
  Html,
  Line,
  OrbitControls,
  RoundedBox,
  SoftShadows,
  Sparkles,
} from "@react-three/drei";
import * as THREE from "three";
import { Rooms } from "./Rooms";
import { woodFloorTexture } from "./textures";
import { Agent3D } from "./Agent3D";
import { queueBoard } from "../lib/sceneDisplays";
import { getWeather, type Precipitation as PrecipKind } from "../lib/weather";
import { daylight } from "../lib/daylight";
import { cursorColor, cursorOpacity, type LiveCursor } from "../lib/cursors";
import { getViewerId, sendCursor } from "../lib/backend";
import { coffeeBreak, officeClockChime } from "../lib/interactions";
import { getRoomTheme } from "../lib/roomThemes";
import { clampPlacement } from "../lib/furnitureLayout";
import { AGENT_HEX } from "../types";
import { useStore } from "../store/useStore";
import { ROOM, house } from "../data/world";
import { useHouse } from "../store/useStore";
import type { Vec2 } from "../types";
import { configureRenderer } from "./glSetup";
import { CameraNav } from "./CameraNav";
import { NAV_MOUSE_PROPS, followTransition, homeView, roomShortcuts } from "./viewNav";

function Floor() {
  // Colori del guscio della stanza dal tema selezionato (persistito).
  const theme = getRoomTheme(useStore((s) => s.roomTheme));
  const WALL = theme.wall;
  const WALL_LOWER = theme.wallLower; // wainscoting panel
  const FLOOR = theme.floor;
  const TRIM = theme.trim;
  const BASEBOARD = theme.baseboard;

  const downPos = useRef<{ x: number; y: number } | null>(null);
  // La casa può avere ali a destra: pavimento e muri esterni seguono la sua larghezza.
  const layout = useHouse();
  const W = layout.width;
  const D = layout.depth;
  const CX = layout.centerX;
  const wood = useMemo(() => {
    const t = woodFloorTexture();
    t.repeat.set(6.5 * (W / 26), 4.5);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
  }, [W]);

  function onDown(e: ThreeEvent<PointerEvent>) {
    downPos.current = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY };
  }
  function onUp(e: ThreeEvent<PointerEvent>) {
    const start = downPos.current;
    downPos.current = null;
    if (!start) return;
    const moved = Math.hypot(e.nativeEvent.clientX - start.x, e.nativeEvent.clientY - start.y);
    if (moved > 6) return; // it was an orbit drag, not a click
    const { selectedAgentId, moveAgent, selectAgent } = useStore.getState();
    if (!selectedAgentId) return;
    e.stopPropagation();
    if (e.nativeEvent.button === 2) {
      // right-click on the floor unlocks from the agent (also frees the camera)
      selectAgent(null);
      return;
    }
    moveAgent(selectedAgentId, [e.point.x, e.point.z] as Vec2);
  }

  return (
    <group>
      {/* platform slab (its solid sides form the raised-diorama edge) */}
      <RoundedBox
        args={[W + 2, 0.5, D + 2]}
        radius={0.12}
        smoothness={4}
        position={[CX, -0.25, 0]}
        receiveShadow
      >
        <meshStandardMaterial color={FLOOR} roughness={0.95} />
      </RoundedBox>

      {/* wood parquet floor (also receives the move clicks) */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[CX, 0.002, 0]}
        receiveShadow
        onPointerDown={onDown}
        onPointerUp={onUp}
        onPointerMove={(e) => sendCursor(e.point.x, e.point.z)}
      >
        <planeGeometry args={[W, D]} />
        <meshStandardMaterial map={wood} roughness={0.7} metalness={0.04} />
      </mesh>

      {/* a whisper of a grid to keep click-to-move legible */}
      <Grid
        position={[CX, 0.006, 0]}
        args={[W, D]}
        cellSize={1}
        cellThickness={0.4}
        cellColor="#a98a5e"
        sectionSize={4}
        sectionThickness={0.7}
        sectionColor="#9c7a4c"
        fadeDistance={40}
        fadeStrength={2.2}
        infiniteGrid={false}
      />

      {/* outer walls: back + left + right (front stays open for the iso view) */}
      <mesh position={[CX, ROOM.wallHeight / 2, ROOM.minZ - 0.15]} receiveShadow>
        <boxGeometry args={[W + 2, ROOM.wallHeight, 0.3]} />
        <meshStandardMaterial color={WALL} roughness={0.9} />
      </mesh>
      <mesh position={[layout.bounds.minX - 0.15, ROOM.wallHeight / 2, 0]} receiveShadow>
        <boxGeometry args={[0.3, ROOM.wallHeight, D + 2]} />
        <meshStandardMaterial color={WALL} roughness={0.9} />
      </mesh>
      <mesh position={[layout.bounds.maxX + 0.15, ROOM.wallHeight / 2, 0]} receiveShadow>
        <boxGeometry args={[0.3, ROOM.wallHeight, D + 2]} />
        <meshStandardMaterial color={WALL} roughness={0.9} />
      </mesh>

      {/* internal walls — rendered straight from the WALLS data so what you see is
          exactly what the pathfinder treats as solid (gaps are doorways) */}
      {layout.walls.map((w, i) => {
        const cx = (w.minX + w.maxX) / 2;
        const cz = (w.minZ + w.maxZ) / 2;
        const sx = w.maxX - w.minX;
        const sz = w.maxZ - w.minZ;
        return (
          <mesh key={i} position={[cx, ROOM.wallHeight / 2, cz]} castShadow receiveShadow>
            <boxGeometry args={[sx, ROOM.wallHeight, sz]} />
            <meshStandardMaterial color={WALL} roughness={0.9} />
          </mesh>
        );
      })}

      {/* wainscoting on the lower third of each inner wall face */}
      <mesh position={[CX, 0.55, ROOM.minZ + 0.03]}>
        <boxGeometry args={[W + 2, 1.1, 0.04]} />
        <meshStandardMaterial color={WALL_LOWER} roughness={0.85} />
      </mesh>
      <mesh position={[layout.bounds.minX + 0.03, 0.55, 0]}>
        <boxGeometry args={[0.04, 1.1, D + 2]} />
        <meshStandardMaterial color={WALL_LOWER} roughness={0.85} />
      </mesh>
      {/* chair rail (top edge of the wainscoting) */}
      <mesh position={[CX, 1.12, ROOM.minZ + 0.06]}>
        <boxGeometry args={[W + 2, 0.06, 0.06]} />
        <meshStandardMaterial color={TRIM} roughness={0.7} />
      </mesh>
      <mesh position={[layout.bounds.minX + 0.06, 1.12, 0]}>
        <boxGeometry args={[0.06, 0.06, D + 2]} />
        <meshStandardMaterial color={TRIM} roughness={0.7} />
      </mesh>

      {/* baseboards */}
      <mesh position={[CX, 0.09, ROOM.minZ + 0.05]}>
        <boxGeometry args={[W + 2, 0.18, 0.06]} />
        <meshStandardMaterial color={BASEBOARD} roughness={0.8} />
      </mesh>
      <mesh position={[layout.bounds.minX + 0.05, 0.09, 0]}>
        <boxGeometry args={[0.06, 0.18, D + 2]} />
        <meshStandardMaterial color={BASEBOARD} roughness={0.8} />
      </mesh>

      {/* crown molding along the top */}
      <mesh position={[CX, ROOM.wallHeight - 0.08, ROOM.minZ + 0.04]}>
        <boxGeometry args={[W + 2, 0.16, 0.1]} />
        <meshStandardMaterial color={TRIM} roughness={0.7} />
      </mesh>
      <mesh position={[layout.bounds.minX + 0.04, ROOM.wallHeight - 0.08, 0]}>
        <boxGeometry args={[0.1, 0.16, D + 2]} />
        <meshStandardMaterial color={TRIM} roughness={0.7} />
      </mesh>
    </group>
  );
}

function GardenDoor() {
  const onOpen = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    useStore.getState().setGardenOpen(true);
  };
  return (
    <group position={[-18, 0, ROOM.minZ + 0.16]}>
      <mesh position={[0, 1.2, 0]} castShadow>
        <boxGeometry args={[1.5, 2.4, 0.18]} />
        <meshStandardMaterial color="#2f6d45" roughness={0.6} />
      </mesh>
      <mesh
        position={[0, 1.15, 0.12]}
        onClick={onOpen}
        onPointerOver={(e) => {
          e.stopPropagation();
          document.body.style.cursor = "pointer";
        }}
        onPointerOut={() => (document.body.style.cursor = "default")}
      >
        <boxGeometry args={[1.16, 2.05, 0.12]} />
        <meshStandardMaterial color="#5bbf7e" emissive="#2c7d43" emissiveIntensity={0.4} roughness={0.5} toneMapped={false} />
      </mesh>
      <mesh position={[0.42, 1.15, 0.2]}>
        <sphereGeometry args={[0.07, 16, 16]} />
        <meshStandardMaterial color="#eaf6ef" metalness={0.3} />
      </mesh>
      <group position={[1.18, 0, 0.15]}>
        <mesh position={[0, 0.2, 0]} castShadow>
          <cylinderGeometry args={[0.16, 0.12, 0.4, 12]} />
          <meshStandardMaterial color="#c2724a" roughness={0.7} />
        </mesh>
        <mesh position={[0, 0.56, 0]} castShadow>
          <sphereGeometry args={[0.28, 16, 16]} />
          <meshStandardMaterial color="#3aa657" roughness={0.8} />
        </mesh>
      </group>
      <Html position={[0, 2.78, 0.2]} center distanceFactor={11} zIndexRange={[40, 20]} pointerEvents="none">
        <div className="pointer-events-none select-none whitespace-nowrap rounded-full border border-emerald-600/30 bg-white/85 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 shadow-xs">
          🌿 Commit Garden — entra
        </div>
      </Html>
    </group>
  );
}

/**
 * Hotspot cliccabile dall'utente: cursore a mano, `stopPropagation` così non
 * muove l'agente selezionato, un'etichetta al passaggio del mouse e un'azione
 * one-shot al click. È il mattone degli "oggetti interagibili" della stanza.
 */
function Interactable({
  position, rotation, title, onActivate, children,
}: {
  position: [number, number, number];
  rotation?: [number, number, number];
  title: string;
  onActivate: () => void;
  children: React.ReactNode;
}) {
  const [hover, setHover] = useState(false);
  return (
    <group
      position={position}
      rotation={rotation}
      onClick={(e) => { e.stopPropagation(); onActivate(); }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = "pointer"; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = "default"; }}
    >
      {children}
      {hover && (
        <Html position={[0, 0.5, 0]} center distanceFactor={9} zIndexRange={[40, 20]} pointerEvents="none">
          <div className="pointer-events-none select-none whitespace-nowrap rounded-full border border-amber-500/40 bg-white/85 px-2 py-0.5 text-[10px] font-semibold text-amber-800 shadow-xs">
            {title}
          </div>
        </Html>
      )}
    </group>
  );
}

/** Drives the directional light and scene background from the REAL time of day. */
function DayNightCycle() {
  const dirRef = useRef<THREE.DirectionalLight>(null);
  const ambRef = useRef<THREE.AmbientLight>(null);
  const hemiRef = useRef<THREE.HemisphereLight>(null);

  // Pre-allocate color objects — never `new THREE.Color()` inside useFrame
  const bgDay   = useMemo(() => new THREE.Color("#f3ece0"), []);
  const bgNight  = useMemo(() => new THREE.Color("#0d1520"), []);
  const skyDay   = useMemo(() => new THREE.Color("#ffffff"), []);
  const skyNight = useMemo(() => new THREE.Color("#1a2550"), []);
  const gndDay   = useMemo(() => new THREE.Color("#c9d3e3"), []);
  const gndNight = useMemo(() => new THREE.Color("#0e1020"), []);
  const bgTemp   = useMemo(() => new THREE.Color("#f3ece0"), []);

  // Tinta stagionale: velo sottile applicato alla luce diurna (svanisce di notte).
  const weather  = useMemo(() => getWeather(), []);
  const tintCol  = useMemo(() => new THREE.Color(weather.tint), [weather.tint]);

  const { scene } = useThree();

  useFrame(() => {
    const now = new Date();
    const t = (now.getHours() + now.getMinutes() / 60) / 24; // 0..1 across the real day
    // sunAngle: -π/2 at midnight (t=0), π/2 at noon (t=0.5)
    const sunAngle = t * Math.PI * 2 - Math.PI / 2;
    const sunY = Math.sin(sunAngle);          // -1 (night) … +1 (noon)
    const sunX = Math.cos(sunAngle);
    const dayness = Math.max(0, sunY);        // 0..1, zero when sun is below horizon
    daylight.dayness = dayness;               // publish for the interior lamps

    if (dirRef.current) {
      dirRef.current.position.set(sunX * 14, Math.max(sunY * 14, -3), 7);
      dirRef.current.intensity = 0.15 + dayness * 1.2;
    }
    if (ambRef.current) ambRef.current.intensity = 0.2 + dayness * 0.45;
    if (hemiRef.current) {
      hemiRef.current.color.lerpColors(skyNight, skyDay, dayness);
      hemiRef.current.groundColor.lerpColors(gndNight, gndDay, dayness);
    }

    bgTemp.lerpColors(bgNight, bgDay, dayness);
    // inclina il fondale verso la tinta stagionale, ma solo di giorno e di poco
    bgTemp.lerp(tintCol, weather.tintStrength * dayness);
    scene.background = bgTemp;
    if (scene.fog instanceof THREE.Fog) scene.fog.color.copy(bgTemp);
  });

  return (
    <>
      <hemisphereLight ref={hemiRef} args={["#ffffff", "#c9d3e3", 0.65]} />
      <ambientLight ref={ambRef} intensity={0.55} />
      <directionalLight
        ref={dirRef}
        position={[9, 15, 7]}
        intensity={1.25}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-near={1}
        shadow-camera-far={60}
        shadow-camera-left={-18}
        shadow-camera-right={18}
        shadow-camera-top={18}
        shadow-camera-bottom={-18}
        shadow-bias={-0.0004}
      />
    </>
  );
}

const HANDOFF_LIFE = 3.2; // seconds an arc stays on screen

/** A single relay arc: a dashed bezier from sender→target with a travelling pulse. */
function HandoffArc({ from, to, color, born }: { from: Vec2; to: Vec2; color: string; born: number }) {
  const groupRef = useRef<THREE.Group>(null);
  const pulseRef = useRef<THREE.Mesh>(null);
  const curve = useMemo(() => {
    const a = new THREE.Vector3(from[0], 1.7, from[1]);
    const b = new THREE.Vector3(to[0], 1.7, to[1]);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y += 2.0 + a.distanceTo(b) * 0.14;
    return new THREE.QuadraticBezierCurve3(a, mid, b);
  }, [from, to]);
  const points = useMemo(() => curve.getPoints(36), [curve]);

  useFrame(() => {
    const age = (Date.now() - born) / 1000;
    const k = age / HANDOFF_LIFE;
    if (groupRef.current) groupRef.current.visible = k < 1;
    if (pulseRef.current) {
      const p = curve.getPoint(Math.min(1, age / 1.1)); // pulse rides from sender to target
      pulseRef.current.position.copy(p);
      pulseRef.current.scale.setScalar(Math.max(0.01, 0.16 * (1 - Math.min(1, k))));
    }
  });

  return (
    <group ref={groupRef}>
      <Line points={points} color={color} lineWidth={2.5} transparent opacity={0.5} dashed dashSize={0.3} gapSize={0.18} />
      <mesh ref={pulseRef}>
        <sphereGeometry args={[0.16, 14, 14]} />
        <meshBasicMaterial color={color} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** Draws every active task handoff as an animated 3D arc between the two agents. */
function Handoffs() {
  const handoffs = useStore((s) => s.handoffs);
  const agents = useStore((s) => s.agents);
  const locate = (id: string): Vec2 | null => {
    const a = agents.find((x) => x.id === id);
    return a ? a.target ?? a.position : null;
  };
  return (
    <>
      {handoffs.map((h) => {
        const from = locate(h.fromId);
        const to = locate(h.toId);
        if (!from || !to) return null;
        const sender = agents.find((x) => x.id === h.fromId);
        return (
          <HandoffArc key={h.id} from={from} to={to} color={sender ? AGENT_HEX[sender.color] : "#ffffff"} born={h.ts} />
        );
      })}
    </>
  );
}

/**
 * Una cortina di particelle che cadono oltre i vetri (neve/petali).
 * Puramente decorativa: ogni mota che tocca il pavimento viene riciclata in
 * alto. La geometria e la dinamica cambiano col tipo di precipitazione.
 */
function WeatherCurtain({
  kind, color, count, spanX, spanZ, center,
}: {
  kind: Exclude<PrecipKind, "none">;
  color: string;
  count: number;
  spanX: number;
  spanZ: number;
  center: [number, number, number];
}) {
  const ref = useRef<THREE.Group>(null);
  const top = 9; // altezza da cui ricadono le particelle
  const seeds = useMemo(
    () =>
      Array.from({ length: count }, () => ({
        x: (Math.random() * 2 - 1) * spanX * 0.5,
        z: (Math.random() * 2 - 1) * spanZ * 0.5,
        y: Math.random() * top,
        phase: Math.random() * Math.PI * 2,
        sway: 0.4 + Math.random() * 0.8,
        speed: 0.7 + Math.random() * 0.6,
        spin: Math.random() * Math.PI,
      })),
    [count, spanX, spanZ],
  );
  const fall = kind === "petals" ? 1.1 : 0.9;
  const swayAmp = kind === "petals" ? 0.5 : 0.35;

  useFrame((state, delta) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime;
    const d = Math.min(delta, 0.05);
    g.children.forEach((child, i) => {
      const s = seeds[i];
      child.position.y -= s.speed * fall * d;
      if (child.position.y < 0) child.position.y = top;
      child.position.x = s.x + Math.sin(t * s.sway + s.phase) * swayAmp;
      if (kind === "petals") child.rotation.z = s.spin + t * s.sway;
    });
  });

  return (
    <group ref={ref} position={center}>
      {seeds.map((s, i) => (
        <mesh key={i} position={[s.x, s.y, s.z]} rotation={[0, 0, s.spin]}>
          {kind === "petals" ? (
            <planeGeometry args={[0.12, 0.08]} />
          ) : (
            <sphereGeometry args={[0.05, 8, 8]} />
          )}
          <meshBasicMaterial
            color={color}
            transparent
            opacity={kind === "petals" ? 0.8 : 0.85}
            side={THREE.DoubleSide}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

/**
 * Meteo stagionale visto oltre le finestre: due cortine (parete di fondo e
 * parete-finestra a destra). Nessuna particella quando il cielo è sereno.
 */
function Weather() {
  const weather = useMemo(() => getWeather(), []);
  const layout = useHouse();
  if (weather.precipitation === "none") return null;
  const kind = weather.precipitation;
  const color = weather.particleColor;
  return (
    <>
      <WeatherCurtain
        kind={kind}
        color={color}
        count={44}
        spanX={layout.width + 4}
        spanZ={1.6}
        center={[layout.centerX, 0, ROOM.minZ - 1.4]}
      />
      <WeatherCurtain
        kind={kind}
        color={color}
        count={26}
        spanX={1.6}
        spanZ={layout.depth}
        center={[layout.bounds.maxX + 1.4, 0, 1]}
      />
    </>
  );
}

/**
 * Un singolo cursore di presence: dove un'altra vista sta puntando sul pavimento.
 * Un anello + disco colorati (colore stabile per id) con una pill del nome. Pulsa
 * dolcemente e sfuma con l'età (`cursorOpacity`) così sparisce con grazia invece
 * di scomparire di colpo quando la vista smette di muoversi.
 */
function RemoteCursor({ cursor }: { cursor: LiveCursor }) {
  const groupRef = useRef<THREE.Group>(null);
  const ringRef = useRef<THREE.Mesh>(null);
  const dotMat = useRef<THREE.MeshBasicMaterial>(null);
  const ringMat = useRef<THREE.MeshBasicMaterial>(null);
  const color = useMemo(() => cursorColor(cursor.id), [cursor.id]);

  useFrame((state) => {
    const age = Date.now() - cursor.ts;
    const o = cursorOpacity(age);
    if (dotMat.current) dotMat.current.opacity = 0.65 * o;
    if (ringMat.current) ringMat.current.opacity = 0.85 * o;
    if (ringRef.current) {
      const s = 1 + Math.sin(state.clock.elapsedTime * 4) * 0.12;
      ringRef.current.scale.set(s, s, s);
    }
    if (groupRef.current) groupRef.current.visible = o > 0.01;
  });

  return (
    <group ref={groupRef} position={[cursor.x, 0.02, cursor.z]}>
      <mesh ref={ringRef} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.17, 0.25, 32]} />
        <meshBasicMaterial ref={ringMat} color={color} transparent opacity={0.85} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.001, 0]}>
        <circleGeometry args={[0.085, 24]} />
        <meshBasicMaterial ref={dotMat} color={color} transparent opacity={0.65} depthWrite={false} />
      </mesh>
      <Html position={[0.18, 0.02, -0.3]} center distanceFactor={11} pointerEvents="none" zIndexRange={[55, 35]}>
        <div
          className="pointer-events-none -translate-y-1 select-none whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm"
          style={{ background: color }}
        >
          {cursor.name}
        </div>
      </Html>
    </group>
  );
}

/** Draws every OTHER view's live cursor and prunes stale ones on a slow tick. */
function PresenceCursors() {
  const cursors = useStore((s) => s.cursors);
  const prune = useStore((s) => s.pruneCursors);
  const gardenOpen = useStore((s) => s.gardenOpen);
  const self = useMemo(() => getViewerId(), []);

  useEffect(() => {
    const id = setInterval(prune, 1000);
    return () => clearInterval(id);
  }, [prune]);

  if (gardenOpen) return null; // the garden overlay is fullscreen — hide world Html
  return (
    <>
      {Object.values(cursors)
        .filter((c) => c.id !== self)
        .map((c) => (
          <RemoteCursor key={c.id} cursor={c} />
        ))}
    </>
  );
}

/**
 * Maniglia di trascinamento di un mobile (visibile solo in "modalità riordino").
 * Un anello a terra sotto il mobile: al pointer-down disabilita l'orbita e cattura il
 * movimento sul piano del pavimento (raycast su un piano matematico y=0, così il drag
 * continua anche quando il cursore esce dall'anello), aggiornando l'offset del mobile
 * nello store con clamp ai muri. Al rilascio riabilita l'orbita. Locale e persistito.
 */
function MoveHandle({ id, baseX, baseZ }: { id: string; baseX: number; baseZ: number }) {
  // `controls` è disponibile perché OrbitControls è `makeDefault`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { camera, gl, controls } = useThree() as any;
  const dragging = useRef(false);
  const grab = useRef<[number, number]>([0, 0]);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), []);
  const hitv = useMemo(() => new THREE.Vector3(), []);

  const floorPoint = useCallback(
    (clientX: number, clientY: number): [number, number] | null => {
      const rect = gl.domElement.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
      if (!raycaster.ray.intersectPlane(plane, hitv)) return null;
      return [hitv.x, hitv.z];
    },
    [camera, gl, raycaster, plane, hitv],
  );

  useEffect(() => {
    function onMove(e: PointerEvent) {
      if (!dragging.current) return;
      const p = floorPoint(e.clientX, e.clientY);
      if (!p) return;
      const wx = p[0] - grab.current[0];
      const wz = p[1] - grab.current[1];
      useStore.getState().setFurniturePlacement(id, clampPlacement([baseX, baseZ], [wx - baseX, wz - baseZ], ROOM));
    }
    function onUp() {
      if (!dragging.current) return;
      dragging.current = false;
      if (controls) controls.enabled = true;
      gl.domElement.style.cursor = "";
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [id, baseX, baseZ, floorPoint, controls, gl]);

  function onDown(e: ThreeEvent<PointerEvent>) {
    e.stopPropagation();
    dragging.current = true;
    if (controls) controls.enabled = false;
    const cur = useStore.getState().furniturePlacements[id];
    const fx = baseX + (cur?.dx ?? 0);
    const fz = baseZ + (cur?.dz ?? 0);
    const p = floorPoint(e.nativeEvent.clientX, e.nativeEvent.clientY);
    grab.current = p ? [p[0] - fx, p[1] - fz] : [0, 0];
    gl.domElement.style.cursor = "grabbing";
  }

  return (
    <group position={[0, 0.03, 0]} onPointerDown={onDown} onPointerOver={() => (gl.domElement.style.cursor = "grab")} onPointerOut={() => { if (!dragging.current) gl.domElement.style.cursor = ""; }}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.52, 0.72, 44]} />
        <meshBasicMaterial color="#f59e0b" transparent opacity={0.92} depthTest={false} side={THREE.DoubleSide} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.002, 0]}>
        <circleGeometry args={[0.52, 36]} />
        <meshBasicMaterial color="#f59e0b" transparent opacity={0.14} depthTest={false} />
      </mesh>
    </group>
  );
}

/**
 * Involucro di un mobile riposizionabile: applica l'offset persistito (`furniturePlacements`)
 * alla posa base e, in modalità riordino, monta la `MoveHandle`. Fuori dalla modalità è un
 * semplice `<group>` con l'offset — nessun costo d'interazione. I figli mantengono la loro
 * posa/rotazione locale (il mobile è renderizzato a [0,0,0] dentro il gruppo).
 */
function Movable({
  id,
  position,
  rotation,
  children,
}: {
  id: string;
  position: [number, number, number];
  rotation?: [number, number, number];
  children: React.ReactNode;
}) {
  const edit = useStore((s) => s.roomEditMode);
  const placement = useStore((s) => s.furniturePlacements[id]);
  const dx = placement?.dx ?? 0;
  const dz = placement?.dz ?? 0;
  return (
    <group position={[position[0] + dx, position[1], position[2] + dz]} rotation={rotation}>
      {children}
      {edit && <MoveHandle id={id} baseX={position[0]} baseZ={position[2]} />}
    </group>
  );
}

function SceneContents() {
  const agents = useStore((s) => s.agents);
  const selectedAgentId = useStore((s) => s.selectedAgentId);
  const queue = queueBoard(agents);
  const layout = useHouse();

  return (
    <>
      <DayNightCycle />
      <Weather />

      {/* Pulviscolo sospeso che cattura la luce radente — dà volume all'aria
          della stanza (puramente atmosferico, densità bassa per non distrarre). */}
      <Sparkles
        count={46}
        scale={[layout.width - 2, 5.2, layout.depth - 2]}
        position={[layout.centerX, 3.1, 0]}
        size={2.4}
        speed={0.28}
        opacity={0.32}
        color="#ffe4b0"
        noise={0.5}
      />

      <Floor />

      {/* Stanze iconiche (23/11): sei stanze, ognuna con il suo oggetto simbolo. */}
      <Rooms
        movable={(id, position, child, rotation) => (
          <Movable key={id} id={id} position={position} rotation={rotation}>
            {child}
          </Movable>
        )}
        queue={
          /* TV del Salotto — la lavagna "in coda": i task in attesa di tutti gli agenti */
          <Html position={[-18.9, 1.55, 6.6]} center distanceFactor={7} zIndexRange={[8, 0]} pointerEvents="none">
            <div className="pointer-events-none w-[200px] select-none overflow-hidden rounded-xs bg-[#080d14] p-1.5 font-mono text-green-400 shadow-inner ring-1 ring-inset ring-green-900/40">
              <div className="mb-1 flex items-center justify-between text-[8px] uppercase tracking-widest text-green-700">
                <span>◉ in coda</span>
                <span>{queue.length}</span>
              </div>
              {queue.length ? (
                <div className="flex flex-col gap-0.5">
                  {queue.map((q, i) => (
                    <div key={i} className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: AGENT_HEX[q.color] }} />
                      <span className="truncate text-[9px] leading-tight text-green-300/90">{q.title}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-2 text-[9px] text-green-800">nessun task in coda_</div>
              )}
            </div>
          </Html>
        }
      />

      <GardenDoor />

      {/* ── Oggetti interagibili dell'utente (micro-interazioni) ── */}
      {/* Tazza sul piano cucina → pausa caffè: sazia tutti gli agenti affamati */}
      <Interactable
        position={[-18.56, 1.0, 1.3]}
        title="☕ Pausa caffè per tutti"
        onActivate={() => {
          const { agents, feedAgent, pushToast } = useStore.getState();
          const r = coffeeBreak(agents);
          r.fedIds.forEach((id) => feedAgent(id, r.amount));
          pushToast("SUCCESS", r.message);
        }}
      >
        <mesh castShadow>
          <cylinderGeometry args={[0.1, 0.08, 0.16, 16]} />
          <meshStandardMaterial color="#f2efe9" roughness={0.5} />
        </mesh>
        <mesh position={[0.12, 0, 0]}>
          <torusGeometry args={[0.05, 0.018, 8, 16]} />
          <meshStandardMaterial color="#f2efe9" roughness={0.5} />
        </mesh>
        <mesh position={[0, 0.078, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.088, 16]} />
          <meshStandardMaterial color="#5a3a22" roughness={0.4} />
        </mesh>
      </Interactable>
      {/* Lavagna della coda (media wall) → apre il tab Task */}
      <Interactable
        position={[-18.85, 1.55, 6.6]}
        rotation={[0, Math.PI / 2, 0]}
        title="📋 Apri i task in coda"
        onActivate={() => useStore.getState().setBottomTab("tasks")}
      >
        <mesh>
          <planeGeometry args={[2.2, 1.4]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </Interactable>
      {/* Orologio a muro → rintocca l'ora e la fase della giornata */}
      <Interactable
        position={[-19.2, 2.1, 3.6]}
        rotation={[0, Math.PI / 2, 0]}
        title="🕰️ Che ore sono?"
        onActivate={() => useStore.getState().pushToast("INFO", officeClockChime())}
      >
        <mesh>
          <circleGeometry args={[0.36, 24]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </Interactable>

      {agents.map((a) => (
        <Agent3D key={a.id} agent={a} selected={a.id === selectedAgentId} />
      ))}

      <PresenceCursors />
      <Handoffs />
    </>
  );
}

/** Movimento manuale della visuale: smette di seguire l'agente (che resta selezionato). */
function unfollow() {
  const s = useStore.getState();
  if (s.cameraFollow) s.setCameraFollow(false);
}

/** Tasto F: torna a seguire l'agente selezionato, se ce n'è uno. */
function refollow() {
  const s = useStore.getState();
  if (s.selectedAgentId) s.setCameraFollow(true);
}

/**
 * Cinematic follow camera. On selection it smoothly recenters on the agent and
 * dollies in to a framing distance; while the agent walks it gently tracks it;
 * on deselection it eases back to the room centre. The dolly only runs during
 * the brief transition so manual orbit/zoom stays free afterwards.
 */
function CameraFollow({ controlsRef }: { controlsRef: React.RefObject<{ target: THREE.Vector3; update(): void } | null> }) {
  const { camera } = useThree();
  // Scratch vectors reused every frame — never allocate inside useFrame.
  const agentVec = useMemo(() => new THREE.Vector3(), []);
  const offset = useMemo(() => new THREE.Vector3(), []);
  const roomCenter = useMemo(() => new THREE.Vector3(0, 0.8, 0), []);
  const prevSelected = useRef<string | null>(null);
  const prevFollow = useRef(true);
  const transition = useRef(0); // 1 → 0 over the cinematic ease-in/out

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const d = Math.min(delta, 0.05);
    const { selectedAgentId, agents, cameraFollow } = useStore.getState();

    // A change of selection (including deselect) starts a smooth ~0.8 s move,
    // and so does re-attaching the follow (F or the «Segui» button).
    if (
      followTransition(
        { selected: prevSelected.current, follow: prevFollow.current },
        { selected: selectedAgentId, follow: cameraFollow },
      )
    ) {
      transition.current = 1;
    } else if (selectedAgentId !== prevSelected.current) {
      transition.current = 0; // deselezionato dopo un movimento manuale: la visuale resta dov'è
    }
    prevSelected.current = selectedAgentId;
    prevFollow.current = cameraFollow;

    if (selectedAgentId) {
      // Moved by hand: the user is looking elsewhere, don't pull the view back.
      if (!cameraFollow) {
        transition.current = 0;
        return;
      }
      const agent = agents.find((a) => a.id === selectedAgentId);
      if (!agent) return;
      const dest = agent.target ?? agent.position;
      agentVec.set(dest[0], 0.9, dest[1]);
      // Snappier recentering during the transition, gentle tracking afterwards.
      controls.target.lerp(agentVec, transition.current > 0 ? 0.07 : 0.03);
      // Dolly toward a framing distance only while transitioning.
      if (transition.current > 0) {
        offset.copy(camera.position).sub(controls.target);
        const dist = offset.length() || 1;
        const framed = THREE.MathUtils.clamp(dist, 9, 13);
        offset.setLength(THREE.MathUtils.lerp(dist, framed, 0.05));
        camera.position.copy(controls.target).add(offset);
        transition.current = Math.max(0, transition.current - d / 0.8);
      }
      controls.update();
    } else if (transition.current > 0) {
      // Deselezionato: il centro della visuale torna al centro della casa e la telecamera
      // alla distanza iniziale (collaudo 21/11, punto 6.2 B), non resta zoomata sull'agente.
      const home = homeView(house());
      roomCenter.set(home.x, home.y, home.z);
      controls.target.lerp(roomCenter, 0.05);
      offset.copy(camera.position).sub(controls.target);
      offset.setLength(THREE.MathUtils.lerp(offset.length() || 1, home.distance, 0.05));
      camera.position.copy(controls.target).add(offset);
      transition.current = Math.max(0, transition.current - d / 0.8);
      controls.update();
    }
  });
  return null;
}

export function OfficeScene() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const controlsRef = useRef<any>(null);
  const layout = useHouse();
  // Il giardino si apre sopra la casa: lì i tasti muovono il giardino, non la casa.
  const gardenOpen = useStore((s) => s.gardenOpen);
  const homeTick = useStore((s) => s.homeViewTick);
  // Con le ali la casa si allunga: la telecamera può allontanarsi di più e la nebbia arriva più in là.
  const extra = layout.width - 26;
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: [13, 11, 14], fov: 32 }}
      gl={{
        antialias: true,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.06,
      }}
      onCreated={({ gl }) => configureRenderer(gl)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <color attach="background" args={["#f3ece0"]} />
      <fog attach="fog" args={["#f3ece0", 30 + extra * 0.5, 58 + extra]} />
      {/* Ombre morbide (PCSS): il contatto resta nitido, i bordi si sfumano con la
          distanza — molto più naturale delle ombre dure a mappa singola. */}
      <SoftShadows size={26} samples={12} focus={0.9} />
      <Suspense fallback={null}>
        <SceneContents />
      </Suspense>
      <OrbitControls
        ref={controlsRef}
        makeDefault
        target={[layout.centerX, 0.8, 0]}
        {...NAV_MOUSE_PROPS}
        zoomToCursor
        minDistance={9}
        maxDistance={34 + extra * 0.8}
        maxPolarAngle={1.35}
        minPolarAngle={0.25}
        enableDamping
        dampingFactor={0.08}
      />
      <CameraFollow controlsRef={controlsRef} />
      <CameraNav
        controlsRef={controlsRef}
        bounds={layout.bounds}
        home={homeView(layout)}
        homeTick={homeTick}
        rooms={roomShortcuts(layout)}
        enabled={!gardenOpen}
        onManual={unfollow}
        onFollow={refollow}
      />
    </Canvas>
  );
}
