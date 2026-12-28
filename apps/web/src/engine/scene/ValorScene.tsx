'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerformanceMonitor, AdaptiveDpr } from '@react-three/drei';
import { EffectComposer, Bloom, Noise, Vignette, ChromaticAberration, N8AO, FXAA, SMAA } from '@react-three/postprocessing';
import { BlendFunction } from 'postprocessing';
import * as THREE from 'three';
import { usePbr } from './usePbr';
import { makeTriplanarMaterial } from './triplanar';
import { buildViewmodelHands, VIEWMODEL_HIP, VIEWMODEL_ADS, WEAPON_VIEW } from './viewmodelHands';
import { buildZoneEnvironment, ENV_INTENSITY } from './zoneEnvironment';
import { ImpactFX, type ImpactSurface } from '../vfx/ImpactFX';
import { useImpactTextures } from '../vfx/useImpactTextures';
import { DroppedWeapon } from '../vfx/DroppedWeapon';
import {
  FpsSim, FPS_TUNING,
  xpForKill, rankForXp, xpIntoRank, xpBarSize, rankUpsBetween, gReward, careerXpFor, XP_REWARD, rayAABB, aabbOfCover, slideMove, type FpsInput, type Vec3, type CoverBox, type Rank, type Attachment, type KitCarry,
} from '../fps';
import { RANK_COLORS } from '../../lib/constants';
import { linesFor, SPEAKER_META, type PresenceLine, type PresenceTrigger } from '../story/presence';
import { GUN_FEEL } from '../combat/GunFeel';
import { STARTER_GUN_ID, gunHandling, GUN_CATALOG, type GunId } from '../combat/GunStats';
import { GunIcon } from '@/components/marketplace/GunIcons';
import type { AmmoId, AttachmentId, AttachmentSlot } from '../combat/Loadout';
import { FpsAudio } from '../audio';
import { computeEdgeArrow } from '../verb/threatArrow';
import { useGunPrototypes, GUN_LENGTH } from './gunModels';
import { OperatorRig, type OperatorApi } from './OperatorRig';
import { FieldScenery } from './FieldScenery';
import { House } from './props/House';
import { TownScenery } from './TownScenery';
import { FarmScenery } from './FarmScenery';
import { PortScenery } from './PortScenery';
import { PinBeacons } from './PinBeacons';
import { Minimap, newMapBus, type MapBus, type MapSource } from '../ui/Minimap';
import { StrideTracker } from '../audio/footsteps';
import { SurfaceMap } from '../fps/surfaces';
import { CoverGrid } from '../fps/coverGrid';
import { ceilingOver, structureFootprint } from '../fps/structures';
import { GrenadeAimGuide, type GrenadeAimGuideApi } from './GrenadeAimGuide';
import { ArmorPlateModel, GrenadeModel } from './kitProps';
import { useShaderWarmup } from './shaderWarmup';
import { RunStatsCard } from './RunStatsCard';
import { beaten, loadBests, saveBests, type RunCard } from '../fps/runCard';
import { FINALE_ID, STORY_OPS } from '../fps/campaign';
import { FFA_MISSION, FFA_MAX_PLAYERS } from '../fps/ffa';
import type { FfaEvent, FfaSpawn, FfaWorld } from '@/hooks/useFfaSocket';
import { CAMPAIGN, CAMPAIGN_KEY, PROGRESS_KEY, ZONE_THEMES, themeForMission, SURVIVAL_MISSION, GAUNTLET_MISSION, ENDLESS_MISSION, SEASONAL_MISSION, survivalWaveCount, survivalWaveHp, gauntletWaveCount, gauntletWaveHp, type Mission } from '../fps/campaign';
import {
  buildChain, generateRoom, entryCap, spawnPointFor, zForWaveStart, firstRoomOfWave, roomsForWave, ROOM_W,
  type GeneratedRoom,
} from '../fps/endless';
import { dressingFor, dressingColliders, type PropSpec } from './setDressing';
import { useSurvivalRearm, NeedArmError, type RearmAction } from '@/hooks/useSurvivalRearm';
import { useGauntlet, type GauntletBoardRow, type SeasonInfo } from '@/hooks/useGauntlet';
import { assistPull, LOCK_BREAK_PX } from '../input/aimAssist';
import { AIM_DEFAULTS, SENS_MIN, SENS_MAX, SMOOTH_RATE, touchFlickGain, loadAimSettings, saveAimSettings, type AimSettings, type AimSmoothing } from '../input/aimSettings';
import { loadSoundSettings, saveSoundSettings, type SoundSettings } from '../audio/soundSettings';
import { controlStyle, loadControlLayout, saveControlLayout, type ControlLayout } from '../input/controlLayout';
import { ControlLayoutEditor } from '../ui/ControlLayoutEditor';
import { DeployCover, useDeployGate } from '../ui/DeployCover';
import { placeCamera, aimPointInfo, aimDirFromEye, loadCameraView, saveCameraView, type CameraView } from '../camera/thirdPerson';
import type { MoveDir } from '../animation/AnimationStateMachine';
import { driveOperatorLocomotion, aimOperatorAlong, localToWorldXZ, worldToLocalFwdRight } from './operatorLocomotion';
import { initialJumpState, stepJump, solidBoxesFor } from '../fps/jump';
import { Outskirts } from './Outskirts';
import type { OutskirtsStyle } from './outskirtsLayout';
import { HEALTH_BAR_RANGE, HEALTH_BAR_Y, HEALTH_BAR_POOL, healthBarColor, healthBarScale, healthBarOpacity, stepDamageTrail } from './enemyHealthBar';

/**
 * Valor clone · slice 1 graybox (docs/the plan.md).
 *
 * The single verb, in isolation: a first-person gunfight that has to feel great
 * MUTED, with no art and no sound. First-person camera, viewmodel with sway +
 * bob + recoil, ADS / lean / crouch, aim decided by a camera raycast against
 * head/body hitboxes, cover that eats rounds, lethal Valor damage, static dummies
 * that fall and respawn so the feel can be hammered on.
 *
 * Isolated on purpose (Marvy's rule): this mounts at /dev/verb and touches
 * nothing in the live /fight game. It becomes /fight only when the whole Valor
 * build is done.
 *
 * Controls are KEYBOARD-FIRST (mouse clicks are unreliable for Marvy):
 *   move WASD · look mouse OR arrow keys · FIRE Space · ADS Left-Shift
 *   lean Q/E · crouch C · reload R · sprint double-tap W (hold). Mouse buttons also work.
 */

const EYE_STAND = 1.6;
const EYE_CROUCH = 1.02;
const PLAYER_R = 0.35;

const WALK = 3.4;     // m/s base
const ADS_MOVE = 0.55;
/** Sprint pace over WALK (3.4 → ~5.4 m/s). Sprinting needs a forward push and drops
 *  the moment you aim, crouch or shoot, so it's for getting there, not fighting. */
const SPRINT_MULT = 1.6;
/** Keyboard sprint: tap W twice inside this window and keep holding it. */
const SPRINT_DOUBLE_TAP_MS = 300;
/** Touch auto-run: slide the move finger this far past the stick's top (in stick
 *  radii from its centre) and the run locks on, hands free. */
const RUN_LOCK_REACH = 1.75;
const CROUCH_MOVE = 0.5;

const LOOK_SENS = 0.0010;       // rad per mouse pixel — fine aim (was far too fast)
const KEY_LOOK = 0.9;           // rad/s for arrow-key look — small nudges
const ADS_SENS = 0.55;          // look slows while aiming down sights (precision)
const MOUSE_MAX_STEP = 90;      // clamp per-event mouse delta — kills pointer-lock spikes
// rad per touch-drag pixel (mobile look). Was 0.0022, which play-testers found slow:
// half a phone screen turned only ~45°. Fast flicks get more on top (touchFlickGain).
const TOUCH_LOOK_SENS = 0.0031;
/** Radio dialogue captions during a fight. Off: the story is voice-only. */
const SHOW_STORY_CAPTIONS = false;
// How fast the touch-drag buffer drains is now a player setting (AIM SMOOTHING); see
// SMOOTH_RATE in ../input/aimSettings. 'balanced' is the old fixed rate of 19.
// Look sensitivity, ADS and firing speed, invert-Y and smoothing all live in
// ../input/aimSettings, persisted per device.
const PITCH_LIMIT = 1.45;       // ~83°

const RECOIL_RECOVER = 12;     // per second
const BOB = 0.014;

// The two viewmodel framings moved to scene/viewmodelHands as VIEWMODEL_HIP /
// VIEWMODEL_ADS, so the grip bench can frame a weapon identically to the game.

// The tactical UI face (loaded in the route via next/font), mono for raw numbers.
const UI_FONT = 'var(--font-tactical), ui-monospace, monospace';

/** Line-drawn UI glyphs (currentColor), replacing emoji across the HUD/menus. */
function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const s = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
    style: { display: 'block', flex: 'none' as const },
  };
  switch (name) {
    case 'lock': return (<svg {...s}><rect x="4.5" y="10.5" width="15" height="10" rx="2" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></svg>);
    case 'check': return (<svg {...s}><path d="M20 6 9 17l-5-5" /></svg>);
    case 'chevron': return (<svg {...s}><path d="M9 5l7 7-7 7" /></svg>);
    case 'play': return (<svg {...s} fill="currentColor" stroke="none"><path d="M7 4.5v15l12-7.5-12-7.5z" /></svg>);
    case 'alert': return (<svg {...s}><path d="M12 3 2.5 20h19L12 3z" /><line x1="12" y1="10" x2="12" y2="14" /><circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none" /></svg>);
    case 'infinity': return (<svg {...s}><path d="M4 12c0-2.2 1.8-4 4-4s3.2 1.6 4 3c.8-1.4 2-3 4-3s4 1.8 4 4-1.8 4-4 4-3.2-1.6-4-3c-.8 1.4-2 3-4 3s-4-1.8-4-4z" /></svg>);
    case 'menu': return (<svg {...s}><line x1="4" y1="7" x2="20" y2="7" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="17" x2="20" y2="17" /></svg>);
    case 'refresh': return (<svg {...s}><path d="M20.5 9A8 8 0 1 0 21 14" /><path d="M21 3.5V9h-5.5" /></svg>);
    case 'swap': return (<svg {...s}><path d="M16 4l4 4-4 4" /><path d="M20 8H7" /><path d="M8 20l-4-4 4-4" /><path d="M4 16h13" /></svg>);
    case 'firemode': return (<svg {...s}><circle cx="7" cy="7" r="1.4" fill="currentColor" stroke="none" /><line x1="11" y1="7" x2="19" y2="7" /><circle cx="7" cy="12" r="1.4" fill="currentColor" stroke="none" /><line x1="11" y1="12" x2="19" y2="12" /><circle cx="7" cy="17" r="1.4" fill="currentColor" stroke="none" /><line x1="11" y1="17" x2="19" y2="17" /></svg>);
    case 'crosshair': return (<svg {...s}><circle cx="12" cy="12" r="7" /><line x1="12" y1="2" x2="12" y2="5" /><line x1="12" y1="19" x2="12" y2="22" /><line x1="2" y1="12" x2="5" y2="12" /><line x1="19" y1="12" x2="22" y2="12" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /></svg>);
    case 'rotate': return (<svg {...s}><rect x="8.5" y="3" width="7" height="18" rx="1.6" /><path d="M4.2 8.4A9 9 0 0 1 7 4.9" /><path d="M3 5l1 3.4 3.3-.8" /><path d="M19.8 15.6A9 9 0 0 1 17 19.1" /><path d="M21 19l-1-3.4-3.3.8" /></svg>);
    case 'pause': return (<svg {...s} fill="currentColor" stroke="none"><rect x="6.5" y="5" width="3.5" height="14" rx="1" /><rect x="14" y="5" width="3.5" height="14" rx="1" /></svg>);
    case 'gear': return (<svg {...s}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>);
    default: return null;
  }
}

/** Wrapped angular difference a-b, in (-π, π]. */
/** A gradient sky dome (zenith → horizon), the actual sky above the compound
 *  walls. fog:false keeps it crisp; it re-tints when the zone theme changes. */
function SkyDome({ top, bottom }: { top: string; bottom: string }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uTop: { value: new THREE.Color(top) }, uBottom: { value: new THREE.Color(bottom) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vP; uniform vec3 uTop; uniform vec3 uBottom; void main(){ float h = clamp(normalize(vP).y * 0.5 + 0.5, 0.0, 1.0); gl_FragColor = vec4(mix(uBottom, uTop, pow(h, 0.8)), 1.0); }',
  }), []);
  useEffect(() => {
    (mat.uniforms.uTop.value as THREE.Color).set(top);
    (mat.uniforms.uBottom.value as THREE.Color).set(bottom);
  }, [top, bottom, mat]);
  // The dome rides with the camera. Centred on the origin it was fine inside a
  // compound, but on an open field you start ~40 m out, the far side of a 300 m
  // dome passed the camera's 320 m far plane, and the clipped hole showed up as a
  // pale triangular "mountain" of background colour on the horizon.
  const ref = useRef<THREE.Mesh>(null);
  useFrame(({ camera }) => { ref.current?.position.copy(camera.position); });
  return (
    <mesh ref={ref} scale={[280, 280, 280]} renderOrder={-1} frustumCulled={false}>
      <sphereGeometry args={[1, 24, 16]} />
      <primitive object={mat} attach="material" />
    </mesh>
  );
}

/** The world-space materials the clutter wears. Built in FpsWorld (they need the
 *  loaded PBR maps) and passed down, so one material serves every prop of a kind. */
type PropMaterials = Record<'barrelA' | 'barrelB' | 'crate' | 'sandbag' | 'rubble', THREE.Material>;

function Prop({ kind, x, z, rot, mats }: PropSpec & { mats: PropMaterials }) {
  if (kind === 'barrels') {
    const drums = [mats.barrelA, mats.barrelB, mats.barrelA];
    return (
      <group position={[x, 0, z]} rotation={[0, rot, 0]}>
        {[[0, 0], [0.34, 0.06], [0.16, 0.34]].map(([dx, dz], i) => (
          <mesh key={i} position={[dx, 0.45, dz]} castShadow receiveShadow>
            {/* 12 sides was a graybox count and read as a hexagonal bin up close;
                18 is still cheap and the silhouette is round. */}
            <cylinderGeometry args={[0.26, 0.28, 0.9, 18]} />
            <primitive object={drums[i]} attach="material" />
          </mesh>
        ))}
      </group>
    );
  }
  if (kind === 'crates') {
    return (
      <group position={[x, 0, z]} rotation={[0, rot, 0]}>
        <mesh position={[0, 0.32, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.66, 0.64, 0.66]} />
          <primitive object={mats.crate} attach="material" />
        </mesh>
        <mesh position={[0.12, 0.82, -0.1]} rotation={[0, 0.4, 0]} castShadow receiveShadow>
          <boxGeometry args={[0.5, 0.46, 0.5]} />
          <primitive object={mats.crate} attach="material" />
        </mesh>
      </group>
    );
  }
  if (kind === 'sandbags') {
    return (
      <group position={[x, 0, z]} rotation={[0, rot, 0]}>
        {[[-0.34, 0, 0.16], [0.34, 0, 0.16], [0, 0, 0.16], [-0.17, 0.28, 0.16], [0.17, 0.28, 0.16]].map(([dx, dy, h], i) => (
          <mesh key={i} position={[dx, 0.14 + dy, 0]} rotation={[0, (i % 2) * 0.3, 0]} castShadow receiveShadow>
            <boxGeometry args={[0.42, 0.26, h + 0.3]} />
            <primitive object={mats.sandbag} attach="material" />
          </mesh>
        ))}
      </group>
    );
  }
  // debris — a low scatter of rubble that can never hide anyone
  return (
    <group position={[x, 0, z]} rotation={[0, rot, 0]}>
      {[[0, 0.12, 0, 0.5], [0.3, 0.08, 0.2, 0.3], [-0.25, 0.1, -0.15, 0.34]].map(([dx, s, dz, w], i) => (
        <mesh key={i} position={[dx, s, dz]} rotation={[rot * 0.3, i, 0]} castShadow receiveShadow>
          <boxGeometry args={[w, s * 2, w * 0.8]} />
          <primitive object={mats.rubble} attach="material" />
        </mesh>
      ))}
    </group>
  );
}

/** Takes the prop list rather than deriving it, so the meshes you see and the
 *  colliders the sim was built with can never be two different scatters. */
function SetDressing({ props, mats }: { props: PropSpec[]; mats: PropMaterials }) {
  return <>{props.map((p, i) => <Prop key={i} {...p} mats={mats} />)}</>;
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** A glassy, tactile circular touch button — the shared look for the mobile HUD. */
function touchBtn(color: string, size: number, strong = false): React.CSSProperties {
  return {
    position: 'absolute', width: size, height: size, borderRadius: '50%',
    border: `1.5px solid ${color}${strong ? 'cc' : '55'}`,
    // Base alpha raised .42 → .74 because this used to sit on a blur(7px) backdrop
    // that supplied most of the separation from the scene. The blur is gone (see
    // `frost` — these buttons are touch-only, and nine live backdrop-filters over a
    // per-frame canvas was the mobile HUD's largest fixed cost), so the fill has to
    // carry the contrast on its own.
    background: `radial-gradient(circle at 50% 34%, ${color}${strong ? '40' : '22'}, ${color}0f 66%, rgba(6,10,16,.74))`,
    boxShadow: `inset 0 1px 0 rgba(255,255,255,.22), inset 0 -8px 16px ${color}14, 0 6px 16px rgba(0,0,0,.5)`,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    color, fontWeight: 700, letterSpacing: 1, touchAction: 'none', userSelect: 'none', WebkitTapHighlightColor: 'transparent',
    transition: 'transform .11s cubic-bezier(.34,1.56,.64,1), box-shadow .11s, filter .11s', willChange: 'transform',
  };
}

/** Momentary press feedback for a touch button — a quick squish that springs back. */
function pressFx(el: HTMLElement | null, down: boolean, color: string) {
  if (!el) return;
  el.style.transform = down ? 'scale(0.86)' : 'scale(1)';
  el.style.filter = down ? 'brightness(1.5)' : 'brightness(1)';
  el.style.boxShadow = down
    ? `inset 0 1px 0 rgba(255,255,255,.3), 0 0 0 3px ${color}44, 0 8px 20px rgba(0,0,0,.5)`
    : `inset 0 1px 0 rgba(255,255,255,.22), inset 0 -8px 16px ${color}14, 0 6px 16px rgba(0,0,0,.5)`;
}

/** A button label: an icon followed by text, vertically centred. */
function iconRow(name: string, label: string, size = 15): React.ReactNode {
  return (<span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Icon name={name} size={size} />{label}</span>);
}

/**
 * Is this a touch-first device (phone / tablet) that should get the mobile
 * controls? Handles the tricky cases: an iPad on iPadOS 13+ Safari masquerades as
 * DESKTOP macOS ("Macintosh" UA, no `ontouchstart`) but still reports multi-touch;
 * Android "Desktop site" mode can strip touch hints too. So we check the UA for the
 * known mobile/tablet families first, then the iPad-as-Mac tell, then a coarse
 * touch pointer — while a mouse-driven touchscreen laptop stays desktop.
 * `?touch` / `?desktop` force it either way for testing.
 */
function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const q = new URLSearchParams(window.location.search);
  if (q.has('touch')) return true;
  if (q.has('desktop')) return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPod|iPad|Android|Windows Phone|IEMobile|BlackBerry/i.test(ua)) return true;
  // iPadOS desktop-mode: reports as a Mac but has a touchscreen (real Macs report 0).
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 0) return true;
  // Any remaining touch-primary device (coarse pointer) — excludes mouse desktops
  // and trackpad laptops that merely happen to have a touchscreen.
  if (navigator.maxTouchPoints > 0 && window.matchMedia?.('(pointer: coarse)')?.matches) return true;
  return false;
}

/** Cached: the answer cannot change for the life of the page, and `frost` asks per chip. */
let touchCache: boolean | null = null;
function isTouchDevice(): boolean {
  if (touchCache === null) touchCache = detectTouchDevice();
  return touchCache;
}

/**
 * Frosted backing for a HUD chip on desktop; a flat opaque one on touch.
 *
 * `backdrop-filter` is the most expensive CSS property you can lay over a live
 * WebGL canvas. The compositor cannot cache the blurred result: it has to re-read
 * the pixels behind the element and re-blur them every time the canvas presents,
 * which during a fight is every single frame. The touch HUD carried NINE of these
 * at once (the control buttons, the top bar, the weapon chips, the re-arm bar) on
 * exactly the hardware least able to absorb it — mobile GPUs are tile-based and
 * fill-rate bound, and each blurred region is an extra full composite pass.
 *
 * Desktop keeps the glass: the look is worth it there and the compositor has the
 * budget. Touch gets a solid `opaque` colour instead, which over a dark scene
 * reads almost identically and costs nothing per frame.
 *
 * Spread this AFTER `background` in a style object so the touch branch wins:
 *   style={{ ...base, background: 'rgba(6,10,16,.55)', ...frost(6, 'rgba(6,10,16,.88)') }}
 */
function frost(px: number, opaque: string): React.CSSProperties {
  return isTouchDevice()
    ? { background: opaque }
    : { backdropFilter: `blur(${px}px)`, WebkitBackdropFilter: `blur(${px}px)` };
}

/** Shared outlined-button style for the pause menu (C4). */
function btnC4(color: string): React.CSSProperties {
  return { pointerEvents: 'auto', cursor: 'pointer', background: 'transparent', border: `1px solid ${color}`, color, fontFamily: 'inherit', fontSize: 13, letterSpacing: 3, padding: '11px 22px', borderRadius: 6 };
}

/** A small segmented choice row for the settings panel. */
function Segmented<T extends string>({ value, options, onPick }: { value: T; options: readonly { id: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {options.map((o) => (
        <button key={o.id} onClick={() => onPick(o.id)} style={{
          ...btnC4(value === o.id ? '#37d0e0' : '#5a6773'),
          padding: '5px 11px', fontSize: 11, letterSpacing: 1,
          background: value === o.id ? 'rgba(55,208,224,.14)' : 'transparent',
          opacity: value === o.id ? 1 : 0.7,
        }}>{o.label}</button>
      ))}
    </div>
  );
}

/** One labelled sensitivity slider with its value and a per-row reset. */
function SensRow({ label, hint, value, onChange }: { label: string; hint: string; value: number; onChange: (v: number) => void }) {
  return (
    <div style={{ width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 10, letterSpacing: 2, color: '#9fb4c8', width: 108, whiteSpace: 'nowrap' }}>{label}</span>
        <input type="range" min={SENS_MIN} max={SENS_MAX} step={0.05} value={value}
          onChange={(e) => onChange(Number(e.currentTarget.value))}
          aria-label={label}
          style={{ flex: 1, accentColor: '#37d0e0', height: 26, cursor: 'pointer', touchAction: 'none' }} />
        <span style={{ fontSize: 11, color: '#37d0e0', fontVariantNumeric: 'tabular-nums', width: 34, textAlign: 'right' }}>{value.toFixed(2)}</span>
        <button onClick={() => onChange(1)} disabled={value === 1} aria-label={`Reset ${label}`}
          style={{ ...btnC4('#5a6773'), padding: '3px 7px', fontSize: 9, letterSpacing: 1, opacity: value === 1 ? 0.3 : 1 }}>1.00</button>
      </div>
      <div style={{ fontSize: 10, color: '#4f5d6a', marginLeft: 118, marginTop: -2 }}>{hint}</div>
    </div>
  );
}

const SMOOTH_OPTIONS: readonly { id: AimSmoothing; label: string }[] = [
  { id: 'responsive', label: 'RESPONSIVE' },
  { id: 'balanced', label: 'BALANCED' },
  { id: 'smooth', label: 'SMOOTH' },
];
const VIEW_OPTIONS: readonly { id: CameraView; label: string }[] = [
  { id: 'first', label: 'FIRST PERSON' },
  { id: 'third', label: 'THIRD PERSON' },
];
const QUALITY_OPTIONS = [
  { id: 'auto', label: 'AUTO' },
  { id: 'high', label: 'HIGH' },
  { id: 'low', label: 'LOW' },
] as const;

/**
 * Pause-menu SETTINGS page: graphics, aim speeds and (on touch) the button layout.
 * Every value applies live, so RESUME is the test.
 */
function SettingsPanel({ isTouch, quality, pickQuality, aim, updateAim, sound, updateSound, view, setView, onCustomize, onBack, onResume, equipment, toggleEquipment }: {
  isTouch: boolean;
  /** Night vision / flashlight / laser / optic and whether each is on right now. */
  equipment: { id: Attachment; label: string; key: string; color: string; on: boolean }[];
  toggleEquipment: (id: Attachment) => void;
  view: CameraView;
  setView: (v: CameraView) => void;
  quality: 'auto' | 'high' | 'low';
  pickQuality: (q: 'auto' | 'high' | 'low') => void;
  aim: AimSettings;
  updateAim: (patch: Partial<AimSettings>) => void;
  sound: SoundSettings;
  updateSound: (patch: Partial<SoundSettings>) => void;
  onCustomize: () => void;
  onBack: () => void;
  onResume: () => void;
}) {
  const head: React.CSSProperties = { fontSize: 11, letterSpacing: 4, color: '#37d0e0', marginTop: 16, marginBottom: 8, alignSelf: 'flex-start' };
  const isDefault = aim.look === AIM_DEFAULTS.look && aim.ads === AIM_DEFAULTS.ads && aim.firing === AIM_DEFAULTS.firing
    && aim.invertY === AIM_DEFAULTS.invertY && aim.smoothing === AIM_DEFAULTS.smoothing;
  return (
    <div style={{ width: 'min(92vw, 460px)', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ fontSize: 12, letterSpacing: 8, color: '#37d0e0' }}>SETTINGS</div>

      <div style={head}>EQUIPMENT</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignSelf: 'flex-start' }}>
        {equipment.map((c) => (
          <button key={c.id} onClick={() => toggleEquipment(c.id)} aria-pressed={c.on}
            style={{ minWidth: 86, padding: '8px 12px', borderRadius: 8, fontFamily: UI_FONT, fontSize: 11, letterSpacing: 2, fontWeight: 700, cursor: 'pointer',
              border: `1px solid ${c.on ? c.color : 'rgba(255,255,255,.18)'}`, background: c.on ? `${c.color}2e` : 'rgba(8,12,16,.6)', color: c.on ? c.color : '#9fb4c8' }}>
            {c.label} · {c.on ? 'ON' : 'OFF'}{!isTouch && <span style={{ opacity: 0.5 }}> [{c.key}]</span>}
          </button>
        ))}
      </div>
      <div style={{ fontSize: 10, color: '#4f5d6a', marginTop: 5, alignSelf: 'flex-start' }}>Takes effect when you resume.</div>

      <div style={head}>SOUND</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, alignSelf: 'flex-start' }}>
        <span style={{ fontSize: 10, letterSpacing: 2, color: '#9fb4c8', width: 108 }}>SOUND</span>
        <Segmented value={sound.muted ? 'off' : 'on'} options={[{ id: 'on', label: 'ON' }, { id: 'off', label: 'OFF' }] as const} onPick={(v) => updateSound({ muted: v === 'off' })} />
      </div>

      <div style={head}>GRAPHICS</div>
      <div style={{ alignSelf: 'flex-start' }}>
        <Segmented value={quality} options={QUALITY_OPTIONS} onPick={pickQuality} />
        <div style={{ fontSize: 10, color: '#4f5d6a', marginTop: 5 }}>
          AUTO adapts to your device · HIGH renders sharper (needs a strong device) · LOW for laggy devices
        </div>
      </div>

      <div style={head}>CAMERA</div>
      <div style={{ alignSelf: 'flex-start' }}>
        <Segmented value={view} options={VIEW_OPTIONS} onPick={setView} />
        <div style={{ fontSize: 10, color: '#4f5d6a', marginTop: 5 }}>
          {isTouch ? 'First or third person' : 'Also on the V key'} · Face-Off is always first person
        </div>
      </div>

      <div style={head}>AIM</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
        <SensRow label={isTouch ? 'CAMERA SPEED' : 'MOUSE SPEED'} hint="turning speed when not aiming" value={aim.look} onChange={(v) => updateAim({ look: v })} />
        <SensRow label="ADS SPEED" hint="extra slowdown/speedup while aiming down sights" value={aim.ads} onChange={(v) => updateAim({ ads: v })} />
        {isTouch && (
          <SensRow label="FIRING SPEED" hint="aiming by sliding on the fire button" value={aim.firing} onChange={(v) => updateAim({ firing: v })} />
        )}
      </div>
      {isTouch && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, alignSelf: 'flex-start', marginTop: 10 }}>
          <span style={{ fontSize: 10, letterSpacing: 2, color: '#9fb4c8', width: 108 }}>SMOOTHING</span>
          <Segmented value={aim.smoothing} options={SMOOTH_OPTIONS} onPick={(v) => updateAim({ smoothing: v })} />
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, alignSelf: 'flex-start', marginTop: 10 }}>
        <span style={{ fontSize: 10, letterSpacing: 2, color: '#9fb4c8', width: 108 }}>INVERT LOOK Y</span>
        <Segmented value={aim.invertY ? 'on' : 'off'} options={[{ id: 'off', label: 'OFF' }, { id: 'on', label: 'ON' }] as const} onPick={(v) => updateAim({ invertY: v === 'on' })} />
        {!isDefault && (
          <button onClick={() => updateAim({ ...AIM_DEFAULTS })} style={{ ...btnC4('#5a6773'), padding: '5px 10px', fontSize: 10, letterSpacing: 1 }}>RESET AIM</button>
        )}
      </div>

      {isTouch && (<>
        <div style={head}>CONTROLS</div>
        <button onClick={onCustomize} style={{ ...btnC4('#eab308'), alignSelf: 'flex-start', padding: '8px 16px', fontSize: 12, letterSpacing: 2 }}>CUSTOMIZE BUTTONS</button>
        <div style={{ fontSize: 10, color: '#4f5d6a', marginTop: 5, alignSelf: 'flex-start' }}>move, resize and fade the on-screen buttons</div>
      </>)}

      <div style={{ display: 'flex', gap: 12, marginTop: 22 }}>
        <button onClick={onBack} style={btnC4('#9fb4c8')}>BACK</button>
        <button onClick={onResume} style={{ ...btnC4('#37d0e0'), background: 'rgba(55,208,224,.12)', fontWeight: 700 }}>{iconRow('play', 'RESUME', 13)}</button>
      </div>
    </div>
  );
}

// Per-weapon viewmodel framing so each gun reads as a different silhouette off
// the one shared rifle model: scale = length, z/y = how it sits in the hands.
// The attachment HUD strip + which key toggles each.
const ATTACH_CHIPS: { id: Attachment; label: string; key: string; color: string }[] = [
  { id: 'nvg', label: 'NVG', key: 'N', color: '#5fe0a8' },
  { id: 'light', label: 'LIGHT', key: 'F', color: '#ffe08a' },
  { id: 'laser', label: 'LASER', key: 'L', color: '#ff6a6a' },
  { id: 'optic', label: 'OPTIC', key: 'O', color: '#8fb8d0' },
];


// Where a dropped weapon comes to rest. Not 0: the models are centred on the body
// of the gun, so a receiver lying on the deck sits a few centimetres up.
const DROP_REST_Y = 0.07;

/** Metres between footfalls — one puff of dust per stride walked. */
const STRIDE = 0.95;

/** Sim-seconds on the deck before a second wind puts you back up. Long enough to
 *  register that you went down, short enough that it never feels like a load. */
const REVIVE_DELAY = 1.5;
/** How long the death stat card stays before you respawn (wall ms), and how long
 *  before a tap can skip it. */
const DEATH_CARD_MS = 5000;
const DEATH_SKIP_GUARD_MS = 700;

// The mission compound is data now (engine/fps/campaign.ts). The scene runs ONE
// Mission at a time, loaded from CAMPAIGN[missionIndex]; completing it advances.
const FLOOR_W = 22, FLOOR_D = 38;

/** One unit cube shared by every wall and cover box in the scene. Walls are scaled
 *  copies of it, so streaming a room in or out costs no GPU buffer allocation. */
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
/** Spent cases / shells in the air at once. */
const CASING_POOL = 18;
/** How long each gun's working parts take to cycle after a shot (s), and when they start. */
const ACTION_TIMING: Record<string, { delay: number; dur: number }> = {
  pump: { delay: 0.2, dur: 0.34 },
  bolt: { delay: 0.16, dur: 0.3 },
  cylinder: { delay: 0.03, dur: 0.12 },
  slide: { delay: 0, dur: 0.06 },
  auto: { delay: 0, dur: 0.04 },
  energy: { delay: 0.05, dur: 0.26 },
};
/** Most drops / grenades in flight drawn at once. */
const DROP_POOL = 12;
const NADE_POOL = 6;

// ── Endless tuning ───────────────────────────────────────────────────────────
/** Rooms kept generated AHEAD of the player. Two is enough that the next room's
 *  walls and the one beyond it already exist when you look through a doorway. */
const ENDLESS_LOOKAHEAD = 3;
/** Rooms kept behind the player before they're pruned. Keeping one lets you back
 *  into the doorway you came through mid-firefight without falling out of the world. */
const ENDLESS_TRAIL = 1;
/** Lateral bound inside a generated room — the interior half-width, less a margin so
 *  the player is stopped just shy of the side walls rather than inside them. */
const ENDLESS_HALF_W = ROOM_W / 2 - 0.3;
/** How many enemy rigs endless keeps mounted. Authored missions size this pool from
 *  their own enemy list, but an endless mission carries NO enemies — they are streamed
 *  in per room — so it needs a standing pool instead. The live window holds 4 rooms
 *  (one trailing, the current, two ahead) and a room caps at 8 defenders, so 32 is the
 *  real ceiling; this leaves a little headroom. Unused slots are parked invisible, and
 *  a parked rig skips its skeleton update entirely (see OperatorRig). Without this pool
 *  the sim has enemies shooting at you that were never given a body to render. */
const ENDLESS_ENEMY_POOL = 36;
/** Draw distance for an ACTIVE (fighting) enemy — effectively never culled, so a
 *  defender chasing you can't blink out mid-firefight. */
const ENDLESS_CULL_ACTIVE = 60;
/** Draw distance for a DORMANT enemy: one asleep in a room you have not breached,
 *  almost always sealed behind a wall. Rooms are 14-18m deep, so this shows the one
 *  you are in and drops the rest — where nearly all the saving is. */
const ENDLESS_CULL_DORMANT = 20;
/** The same rule for an AUTHORED op, held further out.
 *
 *  This cull used to be endless-only, which left the campaign drawing every enemy in
 *  the mission on every frame. That is not a small oversight: an operator rig is
 *  46,301 triangles, and a measured op-1 frame on the minimal touch tier spent 417k of
 *  its 440k triangles on nine of them. Frustum culling alone cannot fix it, because an
 *  op is a corridor of rooms and the enemies are all AHEAD of you, inside the view
 *  cone, merely hidden behind walls — and three.js does no occlusion culling.
 *
 *  Set against the real geometry rather than guessed. Ops start the player at z=16
 *  (A_START) and op 1's rooms sit at z 2.5..5 and z -7..-2.5, i.e. dz 11-13.5 for the
 *  front room and 18.5-23 for the back one. 18m therefore keeps every body in the room
 *  you are walking into and drops the room behind its unbreached wall — which is the
 *  whole saving, since that far room is where most of an op's defenders wait.
 *
 *  It cannot pop anything you could see: a dormant enemy is by definition sealed in a
 *  room you have not opened, and by the time you reach the breach you are far inside
 *  18m, so it is already drawn. Breaching calls setRoomActive, which flips it to the
 *  ACTIVE distance and pins it visible for the rest of the fight. */
const CAMPAIGN_CULL_DORMANT = 18;
/** Depth of the travelling floor plane. Chosen so the ground texture's 20 repeats
 *  divide it into whole 3m tiles (see ENDLESS_RIG_STEP). */
const ENDLESS_FLOOR_D = 60;
/** Grid the travelling floor + sun snap to. It is exactly one floor texture tile
 *  (60 / 20 repeats), so when the floor jumps a cell the texture lands back on
 *  itself and the ground reads as static instead of sliding along with you. */
const ENDLESS_RIG_STEP = ENDLESS_FLOOR_D / 20;
/** One shadow-map texel in world units: the sun's shadow camera spans 44 units across
 *  a 2048 map. The travelling sun snaps to THIS, not the floor's 3m tile — a coarse
 *  step makes every shadow in the compound jump at once, which looks like the building
 *  juddering, while a texel-sized step keeps shadow edges stable against the world. */
const ENDLESS_SHADOW_TEXEL = 44 / 2048;
/** Where an open field's hills begin: just past its fence (stable per bounds object). */
// The hills start right at the map's edge, so the ground rising in front of you is the
// boundary (no fence), and they ring the MAP's centre, which isn't the origin.
const fieldOutskirtsCache = new WeakMap<object, { inner: number; halfD: number; centerZ: number; halfW: number; centerX: number; sea?: 'east' }>();
function FIELD_OUTSKIRTS(b: { minX: number; maxX: number; minZ: number; maxZ: number }, sea?: 'east') {
  let v = fieldOutskirtsCache.get(b);
  if (!v) {
    const inner = (b.maxX - b.minX) / 2 + 1;
    v = { inner, halfD: (b.maxZ - b.minZ) / 2 + 1, centerZ: (b.minZ + b.maxZ) / 2, halfW: inner + 46, centerX: (b.minX + b.maxX) / 2, sea };
    fieldOutskirtsCache.set(b, v);
  }
  return v;
}

/** The parameters and callbacks for a generated-chain run. */
export interface EndlessOpts {
  /** Layout seed. Everyone in a season shares one, so nobody gets an easier draw. */
  seed: number;
  /** Wave the run begins on. Always 1 for Seasonal; the saved checkpoint for
   *  Campaign Endless. */
  startWave: number;
  /** Fired the moment the last enemy of a wave's final room drops. The page turns
   *  this into the server call that banks the wave (and pays it, once, in Campaign
   *  Endless). Never fires twice for the same wave. */
  onWaveCleared?: (wave: number) => void;
  /** The player was killed. `wave` is the one they died on. The run does NOT end —
   *  they are put back at the start of that wave — so this is for recording the loss,
   *  not for tearing the session down. */
  onDeath?: (wave: number, stats: { kills: number; headshots: number }) => void;
}

/** A non-host teammate's reported position/aim/fire-intent, sent every frame
 *  over `useCoopSocket`'s relay. World eye position + a normalized aim
 *  direction rather than yaw/pitch — the sender already HAS these (its own
 *  `cam.position`/`cam.getWorldDirection`), so there's no trig to
 *  reconstruct on either end. */
export interface CoopRemoteInput {
  x: number; y: number; z: number;
  dirX: number; dirY: number; dirZ: number;
  firing: boolean;
  /** 0..1. Optional: older clients don't send it. */
  crouch?: number;
}

/** How one party member is aiming/firing/crouching — relayed by the host so
 *  every client can draw every teammate with the right pose and muzzle flashes. */
export interface CoopPose {
  dirX: number; dirY: number; dirZ: number; firing: boolean; crouch: number;
  /** Feet height above the floor (jumping, standing on a crate). Optional:
   *  older clients don't send it, and 0 is right for them. */
  feet?: number;
}

/** Feet height from a reported eye height and crouch — what a teammate's body
 *  stands on, without needing them to send it separately. */
const feetFromEye = (eyeY: number, crouch: number) =>
  Math.max(0, eyeY - THREE.MathUtils.lerp(EYE_STAND, EYE_CROUCH, crouch));

/** `FpsSim.snapshot()` plus the host's own world position — that class is
 *  headless and never owns camera/position state, only combat state, so a
 *  non-host client needs this bolted on separately to render the host's
 *  own operator rig (the `combatants` map only ever contains OTHER
 *  non-host teammates — the host is never a combatant of itself). */
export type CoopHostSnapshot = ReturnType<FpsSim['snapshot']> & {
  hostPos: { x: number; z: number; eyeY: number };
  /** The host's own aim / trigger / crouch. Optional: older hosts don't send it. */
  hostPose?: CoopPose;
  /** Every non-host teammate's pose, by wallet (from their input reports). */
  poses?: Record<string, CoopPose>;
};

/** Host + this many teammates. MUST match `MAX_PARTY_SIZE` in
 *  `coop_server.rs` — this is what the client actually has rig slots for,
 *  the server is what actually enforces the cap. */
const MAX_PARTY_SIZE = 4;
/** A reasonable fixed cadence for a teammate's remote-resolved shots — the
 *  host doesn't know their exact weapon's fire rate (loadout is per-client
 *  cosmetic in every mode but Face-Off), so this is a simple, ammo-free
 *  approximation rather than modeling their real gun stats server-side. */
const TEAMMATE_FIRE_INTERVAL = 0.12;
/** Zero spread — a teammate's remote shot goes exactly where they reported
 *  aiming. Matches the trust model `resolveRemoteShot`'s own doc states:
 *  the host believes what a teammate's client says it fired. */
const TEAMMATE_SPREAD = 0;
/** How often a non-host reports its position/aim (seconds). It used to send
 *  every frame (~60/s) — far more than the host needs, and enough on a phone
 *  connection to arrive in clumps, which is what made teammates jitter. */
const COOP_INPUT_INTERVAL = 0.05;
/** How often the host broadcasts the shared world (seconds). ~15/s, up from
 *  ~7/s: a teammate seen through the broadcast moved in visible 150ms steps. */
const COOP_BROADCAST_INTERVAL = 0.066;
/** Teammates are drawn this far in the past, blended between the two reports
 *  either side, so they move smoothly instead of snapping to each packet. */
const COOP_RENDER_DELAY = 0.12;
/** Rooms kept behind the REARMOST party member, at most (see pruning). */
const COOP_MAX_TRAIL = 6;

/** Co-op Endless (party mode) — layered alongside `EndlessOpts`, present
 *  only when this run is a party, not solo. `useCoopSocket`'s own snapshot/
 *  peer-input fields are typed `unknown` on purpose (that hook is a dumb
 *  relay and never needs to know their shape) — this is where they get a
 *  real shape, tied directly to `FpsSim.snapshot()`'s actual return type so
 *  the two can never drift apart. */
export interface CoopOpts {
  isHost: boolean;
  /** This client's own wallet — used to filter "myself" out of whatever a
   *  non-host renders from the host's broadcast (I already render my own
   *  first-person view; I don't also want a third-person rig of myself). */
  myWallet: string;
  /** Non-host only — the host's latest broadcast, read every frame. */
  latestHostSnapshot?: React.RefObject<CoopHostSnapshot | null>;
  /** Host only — called on ValorScene's own broadcast cadence. */
  sendHostState?: (snapshot: CoopHostSnapshot) => void;
  /** Non-host only — this frame's local input; the caller/hook decides
   *  transport rate, not this. */
  sendRemoteInput?: (payload: CoopRemoteInput) => void;
  /** Host only — every teammate's latest reported input, wallet -> payload. */
  latestPeerInputs?: React.RefObject<Map<string, CoopRemoteInput>>;
  /** Host only — fans a wave-clear out to the party over the relay. */
  sendWaveCleared?: (wave: number) => void;
}

/** Free-for-all (hooks/useFfaSocket): the server is the referee. The scene moves
 *  your body and reports it, draws everyone else from the server's snapshots,
 *  turns your rounds into hit claims, and plays out what the server rules. */
export interface FfaOpts {
  myId: string;
  world: React.MutableRefObject<FfaWorld | null>;
  spawn: React.MutableRefObject<FfaSpawn | null>;
  names: React.MutableRefObject<Map<string, string>>;
  drainEvents: () => FfaEvent[];
  sendState: (s: { x: number; y: number; z: number; dx: number; dy: number; dz: number; crouch: number; feet: number; firing: boolean; slot: number }) => void;
  sendHit: (h: { target: string; part: string; pellets: number; slot: number }) => void;
  takeHealth: (id: number) => void;
  takeWeapon: (id: number, slot: number) => void;
  applyMedkit: () => void;
  /** Shared with the page's own HUD: buttons it pressed, and what the scene saw. */
  ui: React.MutableRefObject<FfaUi>;
}
export interface FfaUi {
  /** Name tags over the other players (the page owns the elements). */
  tags: (HTMLDivElement | null)[];
  /** Pressed TAKE (V, or the touch button) / MEDKIT (the touch button; H is read here). */
  take: boolean;
  medkit: boolean;
  /** The gun on the floor within reach, if any: the page prompts for it. */
  nearWeapon: GunId | null;
}
/** Where you face when you land: the middle of the map, where the fight is. */
const FFA_CENTER: [number, number] = [40, -80];
/** Bodies drawn for other people: whichever mode needs more. */
const RIG_POOL = Math.max(4, FFA_MAX_PLAYERS) - 1;
const REACH_RADIUS = 3.5;
// A defend hold banks time within a WIDER ring than a reach touch, so you can pull
// back to adjacent cover to recover and still be "holding the point" — the hold no
// longer punishes the one tool the game teaches (using cover).
const HOLD_RADIUS = 6.5;

// Earn loop (slice 5). Career XP persists locally in the sandbox; when this is
// attached to /fight it banks through the real rank/RewardPool path instead.
const XP_KEY = 'valor_career_xp';
const XP_POPS = 4;

/** Placeholder body, real rifle animation. Swapping the mesh is one asset change. */
const OPERATOR_GLB = '/characters/glb/operator.glb';

interface Hud {
  root: HTMLDivElement | null;
  ammo: HTMLDivElement | null;
  fireMode: HTMLDivElement | null;
  weapon: HTMLDivElement | null;
  loadout: HTMLDivElement | null;
  attachments: HTMLDivElement | null;
  nvgTint: HTMLDivElement | null;
  scope: HTMLDivElement | null;
  reload: HTMLDivElement | null;
  reloadBar: HTMLDivElement | null;
  reloadHint: HTMLDivElement | null;
  hit: HTMLDivElement | null;
  ch: { t: HTMLDivElement | null; b: HTMLDivElement | null; l: HTMLDivElement | null; r: HTMLDivElement | null; c: HTMLDivElement | null };
  lock: HTMLDivElement | null;
  kills: HTMLDivElement | null;
  healthFill: HTMLDivElement | null;
  refills: HTMLDivElement | null;   // second-wind pips under the health bar
  /** Armor: the blue bar over health, its fill, the blue hit edge. */
  armorFill: HTMLDivElement | null;
  armorVignette: HTMLDivElement | null;
  /** "▮ 2  ● 3": spare plates and grenades carried. */
  kitCount: HTMLDivElement | null;
  /** Fitting-a-plate progress under the crosshair. */
  plateBar: HTMLDivElement | null;
  plateBarFill: HTMLDivElement | null;
  /** "+ ARMOR PLATE" pickup callout. */
  pickupText: HTMLDivElement | null;
  /** The weapon dock (bottom centre): one card per carried weapon, its ammo line
   *  and reload bar; and the plate / grenade cards beside them. */
  slotCard: Array<HTMLDivElement | null>;
  slotAmmo: Array<HTMLDivElement | null>;
  slotMode: Array<HTMLDivElement | null>;
  slotReload: Array<HTMLDivElement | null>;
  dockPlate: HTMLDivElement | null;
  dockPlateCount: HTMLDivElement | null;
  dockPlateFill: HTMLDivElement | null;
  dockNade: HTMLDivElement | null;
  dockNadeCount: HTMLElement | null;
  /** The touch GRENADE button (dimmed when you have none). */
  nadeBtn: HTMLDivElement | null;
  /** Armor plates 1 and 2 as sections of the health bar. */
  armorP1: HTMLDivElement | null;
  armorP2: HTMLDivElement | null;
  vignette: HTMLDivElement | null;
  hitDir: HTMLDivElement | null;
  down: HTMLDivElement | null;
  arrows: Array<HTMLDivElement | null>;
  /** Over-the-head enemy health bars: the bar, its pale damage trail, its fill. */
  barRoot: Array<HTMLDivElement | null>;
  barTrail: Array<HTMLDivElement | null>;
  barFill: Array<HTMLDivElement | null>;
  objText: HTMLDivElement | null;
  survEnd: HTMLDivElement | null;
  survEndText: HTMLDivElement | null;
  // ENDLESS: the standing wave readout + the wave-cleared beat.
  waveHud: HTMLDivElement | null;
  waveLabel: HTMLDivElement | null;
  waveRooms: HTMLDivElement | null;
  waveDone: HTMLDivElement | null;
  waveDoneText: HTMLDivElement | null;
  waveDoneSub: HTMLDivElement | null;
  objArrow: HTMLDivElement | null;
  briefing: HTMLDivElement | null;
  complete: HTMLDivElement | null;
  perf: HTMLDivElement | null;
  /** The run's stat card, built on demand by FpsWorld (pause + death). */
  runCard: (() => RunCard) | null;
  /** Set by the page: open the death card (ms = until auto-respawn), or close it. */
  showDeathCard: ((card: RunCard | null, ms?: number) => void) | null;
  /** The player tapped the death card: respawn now. */
  deathSkip: boolean;
  /** Set by the page: the Survival / Gauntlet run-over screen's card. */
  showEndCard: ((card: RunCard | null) => void) | null;
  lockReticle: HTMLDivElement | null; // bracket drawn over the locked-on enemy
  adsBtn: HTMLDivElement | null;      // mobile ADS toggle, lit while aiming
  crouchBtn: HTMLDivElement | null;   // mobile crouch toggle, lit while crouched
  attachChips: Record<string, HTMLDivElement | null>; // mobile kit chips, lit while active
  /** The equipment switched on right now (mirrored from the sim for the pause menu). */
  activeAttachments: Attachment[];
  rankText: HTMLDivElement | null;
  xpBar: HTMLDivElement | null;
  xpPops: Array<HTMLDivElement | null>;
  rankUp: HTMLDivElement | null;
  rankUpRank: HTMLDivElement | null;
  rankUpG: HTMLDivElement | null;
  subWrap: HTMLDivElement | null;
  subName: HTMLDivElement | null;
  subText: HTMLDivElement | null;
  bossWrap: HTMLDivElement | null;
  bossName: HTMLDivElement | null;
  bossFill: HTMLDivElement | null;
}

/** Mobile/touch control state, written by the on-screen pads and read each frame. */
interface Controls {
  moveX: number; // -1..1 strafe (right +)
  moveY: number; // -1..1 forward (forward +)
  lookX: number; // accumulated touch-drag dx, consumed each frame
  lookY: number;
  /**
   * Player's aim settings (camera / ADS / firing speed, invert-Y, smoothing).
   *
   * Lives here rather than in a prop so the frame loop picks a change up on the very
   * next frame with no remount. The pause menu's SETTINGS panel writes it.
   */
  aim: AimSettings;
  /** First person (eyes) or third person (over the shoulder). Read every frame,
   *  like `aim`, so switching needs no remount. Face-Off is a separate scene and
   *  stays first person only. */
  view: CameraView;
  fire: boolean;
  ads: boolean;
  /** Touch crouch, held as a TOGGLE rather than a press. The stick and the fire pad
   *  already own both thumbs, so a hold-to-crouch button is a button you cannot use
   *  while playing. Desktop keeps hold-to-crouch on C, where a spare finger exists. */
  crouch: boolean;
  reload: boolean;
  fireMode: boolean;
  swap: boolean;
  /** Touch JUMP button press (edge, consumed each frame). */
  jump: boolean;
  /** Touch stick pushed to its rim, straight ahead: sprint while held. */
  sprint: boolean;
  /** Touch AUTO-RUN: the stick was slid past its top, so the player keeps sprinting
   *  forward with the thumb off. Touching the stick again ends it. */
  runLock: boolean;
  /** Touch GRENADE / PLATE button presses (edges, consumed each frame). */
  grenade: boolean;
  plate: boolean;
  /** Touch GRENADE button held down: aiming the throw (released = thrown). */
  nadeHold: boolean;
  toggle: Attachment[]; // queued from Settings while paused → toggle each on resume
  // ── Assisted targeting (mobile) ──
  lockCycle: boolean;          // Target button tapped → acquire nearest / cycle to next
  /** A weapon card in the dock was tapped: switch to that slot, or reload if it's
   *  the one already in your hands. */
  slotTap: number | null;
  tapAimX: number | null;      // a TAP on the aim surface (screen px) → lock the enemy there
  tapAimY: number | null;
}

/**
 * C3 on-device perf meter. Lives inside the Canvas (needs useFrame) and writes a
 * rolling FPS + worst-frame reading to the HUD overlay's `perf` element. The "worst"
 * ms over each window is the tell for hitches (a spike a raw average hides).
 */
function PerfHud({ hud }: { hud: React.MutableRefObject<Hud> }) {
  const acc = useRef({ frames: 0, t: 0, worst: 0 });
  useFrame((_, dt) => {
    const a = acc.current;
    a.frames += 1; a.t += dt; a.worst = Math.max(a.worst, dt);
    if (a.t >= 0.5) {
      const fps = Math.round(a.frames / a.t);
      const worstMs = Math.round(a.worst * 1000);
      if (hud.current.perf) {
        hud.current.perf.textContent = `${fps} FPS · ${worstMs}ms worst`;
        hud.current.perf.style.color = fps >= 50 ? '#5fe0a8' : fps >= 30 ? '#e0b737' : '#ff5a52';
      }
      a.frames = 0; a.t = 0; a.worst = 0;
    }
  });
  return null;
}

function FpsWorld({ hud, controls, audio, lowSpec, lightFx, minimal, mission, onComplete, carryIn, onDeath, pausedRef, gateRef, framesRef, accountRank, accountXp, equippedGun, equippedSidearm, onLoadout, equippedAmmo, equippedMods, fieldKit, endlessOpts, coop, ffa, mapBus, supplies, onSupplyUsed }: {
  hud: React.MutableRefObject<Hud>; controls: React.MutableRefObject<Controls>;
  // lowSpec = touch device (drives touch input/aim-assist). lightFx = drop the
  // expensive postprocessing. minimal = the aggressive tier for a struggling
  // desktop/laptop: also kills shadows + set-dressing (mobile never sets this).
  audio: FpsAudio; lowSpec: boolean; lightFx: boolean; minimal: boolean; mission: Mission; onComplete: (stats: { kills: number; headshots: number; kit?: KitCarry }) => void;
  /** Campaign: the kit (armor, free pickups) walking in from the op just cleared.
   *  Set only by DEPLOY NEXT; a retry or a fresh pick starts with nothing. */
  carryIn?: React.MutableRefObject<KitCarry | null>;
  // Fires once per death, just before the op auto-restarts. The scene records the loss
  // (campaign only). Omitted where losses aren't recorded (/dev/verb).
  onDeath?: (stats: { kills: number; headshots: number }) => void;
  pausedRef: React.MutableRefObject<boolean>;
  /** Bumped every drawn frame (paused or not): the deploy cover lifts off it. */
  framesRef: React.MutableRefObject<number>;
  // While the server-readiness gate is up (connecting / retry), freeze the sim so the
  // briefing + countdown don't run out behind the overlay and drop you into a live fight.
  gateRef: React.MutableRefObject<boolean>;
  // C1: the real server account standing. When present, the HUD's rank bar is
  // SEEDED from it (so it shows your true rank/progress, not a local number) and
  // climbs live per-kill; the server reconciles on op-clear. Omitted at /dev/verb.
  accountRank?: Rank; accountXp?: number;
  // The player's equipped gun from their marketplace inventory. It raises the
  // FLOOR of the op's issued weapon: you always carry whichever of the two is the
  // stronger tier, so buying a better gun visibly upgrades every fight while a new
  // player (sidearm only) still gets the op's issued weapon.
  equippedGun?: GunId;
  // The player's equipped ammo + stat attachments (B) — folded into every carried
  // gun's stats, and (for incendiary) a burn DoT.
  equippedAmmo?: AmmoId;
  equippedMods?: Partial<Record<AttachmentSlot, AttachmentId>>;
  // Standard-issue field kit (flashlight / NVG / laser) chosen on the Loadout.
  fieldKit?: Attachment[];
  // ENDLESS: the run's parameters and its two callbacks. Present only for the
  // generated-chain modes (Campaign Endless / Seasonal Campaign).
  endlessOpts?: EndlessOpts;
  // Co-op Endless (party mode). See `CoopOpts`.
  coop?: CoopOpts;
  // Free-for-all. See `FfaOpts`.
  ffa?: FfaOpts;
  supplies?: { plates: number; grenades: number };
  onSupplyUsed?: (kind: 'plate' | 'grenade') => void;
  equippedSidearm?: GunId;
  /** Tells the HUD which weapons this fight carries, for the weapon dock. */
  onLoadout?: (ids: GunId[]) => void;
  /** The map (ui/Minimap): the frame loop writes where you are; pins come back. */
  mapBus?: React.MutableRefObject<MapBus>;
}) {
  const { camera, gl, scene } = useThree();
  // First, so its restore runs before the frame loop below (see shaderWarmup).
  useShaderWarmup(`${minimal}-${lightFx}`);
  // Read at fight start only (a re-fetch mid-fight must not rebuild the sim).
  const suppliesAtStart = useRef(supplies);
  const onSupplyUsedRef = useRef(onSupplyUsed);
  onSupplyUsedRef.current = onSupplyUsed;
  // A co-op teammate's own sim has no real enemies (the host's does), so a grenade
  // or plate there would do nothing and still cost them: host / solo only.
  // Free-for-all has no plates or grenades: health packs are the server's.
  const kitEnabled = (!coop || coop.isHost) && !ffa;
  /** Whether this fight has its bought supplies yet. */
  const suppliesLoaded = useRef(false);

  // The one mission this mount runs. The scene remounts (key=missionIndex) to
  // switch, so treating these as constants is safe. Aliased to the old names so
  // the rest of the world reads unchanged.
  const ENEMIES = mission.enemies;
  const OBJECTIVES = mission.objectives;
  // Your equipped gun overrides the op's issued primary when it's the stronger
  // tier (the mission gun is the floor). A boss finale still issues its scripted
  // weapon unless you own something better.
  // Your equipped gun is what you fight with — a gun you bought + equipped is ALWAYS
  // carried, even if it's a lower tier than the op issues (the Loadout warns you rather
  // than silently overriding your pick). The starter sidearm is the exception: it's the
  // default when nothing is equipped, so it falls back to the op's issued weapon rather
  // than handicapping a new player who hasn't bought anything yet.
  const hasChosenGun = !!equippedGun && equippedGun !== STARTER_GUN_ID;
  const PRIMARY: GunId = hasChosenGun ? equippedGun! : mission.gun;
  const GUN = PRIMARY;
  // The swap: an op's authored secondary (an SMG, a rifle) where it has one;
  // otherwise YOUR pistol — the Longhorn if you equipped it, else the service sidearm.
  const SECONDARY: GunId = mission.secondary && mission.secondary !== 'sidearm' ? mission.secondary : (equippedSidearm ?? 'sidearm');
  const LOADOUT = useMemo<GunId[]>(() => [PRIMARY, SECONDARY], [PRIMARY, SECONDARY]);
  useEffect(() => { onLoadout?.(LOADOUT); }, [LOADOUT, onLoadout]);
  const endless = !!mission.endless;
  // In endless the collider set is LIVE: rooms are appended ahead of the player and
  // pruned behind them, so this array is mutated in place rather than rebuilt. Every
  // per-frame loop below already re-reads it, so they pick up new geometry for free.
  // The clutter hugging the walls. Authored missions only — survival and endless
  // don't dress their rooms.
  const DRESSING = useMemo(
    // Open country isn't dressed either: its clutter is the land itself (FieldScenery).
    () => (mission.survival || mission.endless || mission.terrain === 'field' ? [] : dressingFor(mission)),
    [mission],
  );
  // Barrels, crates and sandbags are SOLID, alongside the walls and cover. They were
  // decoration that nothing collided with, so people and enemies walked through
  // them. Debris is excluded by propCollider — ankle-high rubble you step over.
  //
  // Note these go in whatever the visual tier is. `minimal` drops the prop MESHES
  // to save draw calls, and a collider set that changed with the framerate would be
  // worse than an unlit corner you can't walk into: the sim is handed this list
  // once at construction, and collision must not depend on how fast the phone is.
  const COLLIDERS = useMemo(
    () => [...mission.walls, ...mission.cover, ...dressingColliders(DRESSING)],
    [mission, DRESSING],
  );
  // Broadphase over the colliders: per-frame rays and movement test only what's near
  // (a map with a town in it has ~2000 boxes). See fps/coverGrid.
  const grid = useMemo(() => new CoverGrid(), []);
  const near = (x: number, z: number, r: number) => grid.sync(COLLIDERS).rect(x - r, x + r, z - r, z + r);
  const along = (o: Vec3, d: Vec3, t: number) => grid.sync(COLLIDERS).ray(o, d, t);
  const theme = themeForMission(mission);
  /** An open-country op (no compound): see scene/FieldScenery. */
  const isField = mission.terrain === 'field';
  // The floor of every building: grass and clutter stay out of it.
  const clearings = useMemo(() => [
    ...(mission.structures ?? []).map((st) => structureFootprint(st, 0.3)),
    ...(mission.town?.clearings ?? []),
    ...(mission.farm?.clearings ?? []),
    ...(mission.port?.clearings ?? []),
  ], [mission]);
  /** What's underfoot anywhere on the map: footsteps change voice with it. */
  const surfaceMap = useMemo(() => new SurfaceMap({
    structures: mission.structures, cover: mission.cover, town: mission.town, farm: mission.farm, port: mission.port,
    field: mission.terrain === 'field' ? mission.field : undefined,
  }), [mission]);
  /** The player's ground position, read each frame by the field's grass window. */
  const viewPosOf = useCallback(() => ({ x: pos.current.x, z: pos.current.z }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const outskirtsStyle: OutskirtsStyle = isField ? 'field'
    : mission.zone === 'PROVING GROUND' ? 'proving'
    : mission.zone === 'THE RIFT' ? 'rift'
    : mission.zone === 'SURVIVAL' || mission.survival ? 'survival'
    : 'ashfall';
  // The story's ending (Valor's room) — by id: the open-road chapter comes after it.
  const isFinale = !endless && mission.id === FINALE_ID;
  const survival = !!mission.survival;
  const blackout = !!mission.blackout; // the Rift with NVG jammed — fight by muzzle-flash

  // ── Endless chain state ──
  // `rooms` holds only the live window (a few either side of the player); `cursor` is
  // the room they are standing in. Everything is regenerable from the seed, so the
  // window can be pruned without losing anything.
  const chain = useRef<{
    rooms: GeneratedRoom[];
    cursor: number;      // chain index of the room the player is in
    nextIndex: number;   // next chain index to generate
    nextZ: number;       // z the next generated room starts at
    wave: number;        // the wave currently being fought
    bankedThrough: number; // highest wave already reported cleared (no double-pay)
    armed: boolean;      // has the FIRST room been woken? (see the arming beat below)
    dying: boolean;      // dead, waiting to be put back at the start of this wave
    over: boolean;
  }>({ rooms: [], cursor: 0, nextIndex: 0, nextZ: 0, wave: 1, bankedThrough: 0, armed: false, dying: false, over: false });
  // Bumped whenever geometry is appended or pruned, purely to re-render the meshes.
  const [geoTick, setGeoTick] = useState(0);
  const floorRef = useRef<THREE.Mesh>(null);
  const sunRef = useRef<THREE.DirectionalLight>(null);
  const sunTargetRef = useRef<THREE.Object3D>(null);
  const endlessTicks = useRef(0);
  /** Wall-clock deadline for the wave-cleared banner, 0 when it isn't showing. */
  const waveDoneUntil = useRef(0);
  /** Wall-clock moment a dead endless player is put back at the start of their wave. */
  const respawnAt = useRef(0);

  /**
   * Rebuild the chain at the first room of `wave` and drop the player in there.
   * Used when an endless player dies: they restart the WAVE they were on, so the
   * rooms they had cleared inside it are re-run but every earlier wave stands.
   */
  function restartWave(wave: number) {
    closeDeathCard();
    holsterWeapon();               // pick the rifle back up
    // Both second winds come back with the wave — they are per attempt at it, not
    // per run, or a long run would spend them in wave 1 and never see them again.
    refills.current = REFILLS;
    reviveAt.current = 0;
    paintRefills();
    const seed = endlessOpts?.seed ?? 1;
    const first = firstRoomOfWave(wave);
    const startZ = zForWaveStart(wave, seed);

    // Drop every enemy and every wall, then lay the wave's opening window fresh.
    // Co-op non-host: appendEnemies is skipped — this client's own sim never
    // owns real enemies (see FpsWorld's coop section), so respawning here
    // must not start populating them; resetEncounter/pruneBehind/appendCover
    // are all still correct to run as-is (resetEncounter's own enemy loop is
    // a no-op against an empty array, and geometry is real either way).
    const isAiAuthorityForRespawn = !coop || coop.isHost;
    sim.pruneBehind(Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY);
    sim.resetEncounter();
    sim.appendCover(entryCap(startZ));
    const rooms = buildChain(first, ENDLESS_LOOKAHEAD, startZ, seed);
    for (const r of rooms) {
      sim.appendCover([...r.walls, ...r.cover]);
      if (isAiAuthorityForRespawn) sim.appendEnemies(r.enemies);
    }
    const last = rooms[rooms.length - 1];
    sim.setBounds(-ENDLESS_HALF_W, ENDLESS_HALF_W, last.zFar, rooms[0].zNear);
    chain.current = {
      rooms, cursor: first, nextIndex: first + rooms.length, nextZ: last.zFar,
      wave, bankedThrough: wave - 1, armed: false, dying: false, over: false,
    };

    const [sx, sz] = spawnPointFor(startZ);
    pos.current.set(sx, EYE_STAND, sz);
    jumpState.current = initialJumpState(); feetVis.current = 0;
    yaw.current = 0; pitch.current = 0;
    rigCell.current = { x: NaN, z: NaN, sunZ: NaN }; // force the travelling rig to re-seat
    setGeoTick((t) => t + 1);
  }
  /** Last grid cell the sun + floor were snapped to, so they only move when the
   *  player actually crosses a cell rather than every single frame. */
  const rigCell = useRef({ x: NaN, z: NaN, sunZ: NaN });

  const START = useMemo<[number, number]>(() => {
    if (!endless) return mission.start;
    const wave = endlessOpts?.startWave ?? 1;
    return spawnPointFor(zForWaveStart(wave, endlessOpts?.seed ?? 1));
  }, [endless, mission.start, endlessOpts?.startWave, endlessOpts?.seed]);

  // The carried kit is read by the sim below and dropped once this fight has
  // really mounted (not at render: a render that suspends re-runs the memo), so a
  // later retry / restart / pick from the board starts from nothing.
  useEffect(() => { if (carryIn) carryIn.current = null; }, [carryIn]);

  const sim = useMemo(() => {
    // The op's issued kit (e.g. NVG in the Rift) plus the player's chosen field kit.
    const attachments = [...new Set([...(mission.attachments ?? []), ...(fieldKit ?? [])])];
    const s = new FpsSim({
      loadout: LOADOUT, attachments, ammoId: equippedAmmo, gunMods: equippedMods, enemies: ENEMIES, cover: COLLIDERS, hostage: mission.hostage, respawnEnabled: false,
      // An open field is far bigger than the origin box the enemies' safety clamp
      // defaults to; without its own bounds they'd be yanked into the middle.
      bounds: mission.bounds,
      // Out in the open a squad that can see you doesn't wait for the objective.
      alertBySight: mission.terrain === 'field',
      supplies: kitEnabled ? suppliesAtStart.current : undefined,
      // Kit lying in the level (plates in a house).
      pickups: kitEnabled ? mission.pickups : undefined,
    });
    // Cleared the last op and deployed straight into this one: you're still
    // wearing your plates. (Was: every op started at 0 armor, which read as a reset.)
    if (kitEnabled && carryIn?.current) s.applyCarry(carryIn.current);
    s.setAllActive(false); // rooms start dormant; breaching each one wakes it

    if (kitEnabled && suppliesAtStart.current) suppliesLoaded.current = true;
    if (endless) {
      const seed = endlessOpts?.seed ?? 1;
      const wave = endlessOpts?.startWave ?? 1;
      const first = firstRoomOfWave(wave);
      const startZ = zForWaveStart(wave, seed);
      // Lay the opening window: the room you start in plus a lookahead, so the next
      // room's walls are already there to shoot through the doorway at.
      const rooms = buildChain(first, ENDLESS_LOOKAHEAD, startZ, seed);
      s.appendCover(entryCap(startZ)); // seal the way back — the chain is one-way
      for (const r of rooms) {
        s.appendCover([...r.walls, ...r.cover]);
        s.appendEnemies(r.enemies);
      }
      // The first room stays DORMANT. Every other room in the chain is woken by the
      // player breaching it; spawning into a live firefight was the one place that
      // rule didn't hold, and it made the opening seconds unfair. It arms on the
      // player's first step instead (see the endless flow), so the run starts on
      // their move rather than shooting at them before they've read the room.
      const last = rooms[rooms.length - 1];
      // The enemy safety box defaults to a fixed square around the ORIGIN. Out here
      // that would yank every moving enemy back toward the start of the chain and
      // leave it firing from inside a wall, so it tracks the live window instead.
      s.setBounds(-ENDLESS_HALF_W, ENDLESS_HALF_W, last.zFar, rooms[0].zNear);
      chain.current = {
        rooms, cursor: first, nextIndex: first + rooms.length, nextZ: last.zFar,
        wave, bankedThrough: wave - 1, armed: false, dying: false, over: false,
      };
    }
    return s;
  }, []);

  // What actually gets drawn. Authored missions are static; an endless run redraws
  // from the live chain window each time geometry is streamed in or out (geoTick).
  const LEVEL_WALLS = useMemo(() => {
    if (!endless) return mission.walls;
    const out = [...entryCap(zForWaveStart(endlessOpts?.startWave ?? 1, endlessOpts?.seed ?? 1))];
    for (const r of chain.current.rooms) out.push(...r.walls);
    return out;
  }, [endless, mission.walls, geoTick, endlessOpts?.startWave, endlessOpts?.seed]);
  const LEVEL_COVER = useMemo(() => {
    if (!endless) return mission.cover;
    const out: typeof mission.cover = [];
    for (const r of chain.current.rooms) out.push(...r.cover);
    return out;
  }, [endless, mission.cover, geoTick]);

  // ── Player look / motion state (imperative — no React churn per frame) ──
  const yaw = useRef(0);
  const pitch = useRef(0);
  const recoilP = useRef(0);
  const recoilY = useRef(0);
  const pos = useRef(new THREE.Vector3(START[0], EYE_STAND, START[1]));
  /** The viewer's Z, read by the scenery each frame (endless tiles follow it). */
  const viewZOf = useCallback(() => pos.current.z, []);
  const adsCur = useRef(0);
  const leanCur = useRef(0);
  const crouchCur = useRef(0);
  /** 0..1 eased sprint amount (speed, bob, FOV all scale with it). */
  const sprintCur = useRef(0);
  /** Keyboard sprint: W was double-tapped and is still held. */
  const sprintKey = useRef(false);
  const lastWDown = useRef(0);
  const bobPhase = useRef(0);
  const footstepAt = useRef(0);
  const steps = useRef(new StrideTracker());
  /** 0 outdoors → 1 under a roof, eased: how far the TPP camera has drawn in. */
  const indoorK = useRef(0);
  const lastCeiling = useRef(2.8);
  const swayT = useRef(0); // bodycam handheld drift (slice 7)

  // ── Slice 7 surfaces: Poly Haven CC0 PBR. The `repeat` passed here no longer
  // decides anything — the materials below are triplanar and derive their texture
  // coordinates from world position — but it is still what a non-triplanar reader
  // of these maps would get, so it stays truthful.
  const floorMaps = usePbr('burned_ground_01', [12, 20]);
  const brickMaps = usePbr('broken_brick_wall', [7, 1.6]);
  const plasterMaps = usePbr('damaged_plaster', [4, 1.4]);
  const plankMaps = usePbr('black_painted_planks', [1, 1]);

  /**
   * World-space materials for the level shell.
   *
   * Every wall and crate is the same UNIT_BOX scaled to size, so UV texturing gave
   * each one the whole texture across its face however big it was: brick smeared
   * six times wider on a long wall than on the crate next to it, mortar lines that
   * changed thickness per mesh. Triplanar sizes the texture in METRES instead, so a
   * `metresPerTile` slab of brick is the same slab of brick everywhere.
   *
   * Sizes below match what the old repeats worked out to on a typical wall, so the
   * surfaces read at the density they were art-directed at — they are just
   * consistent now. One material each, shared by every mesh of that surface, which
   * also retires the per-wall <meshStandardMaterial> the JSX used to allocate.
   */
  // `minimal` compiles the two extra octaves OUT of the shell shaders.
  //
  // Every wall, pillar and the floor is triplanar, and the detail + macro octaves are
  // one texture fetch each on top of the base map, roughness and normal — so ~5 fetches
  // per fragment across the surfaces that cover most of the screen. They exist to stop
  // large flat faces reading as tiled, which is a fair trade on a machine that can
  // afford it and a bad one on a phone that cannot hold framerate at all. Passing 0
  // does not merely zero their weight: `detail > 0` / `macro > 0` gate the shader
  // defines, so the sampling code is never emitted and the fetches genuinely disappear
  // rather than being multiplied by zero.
  // Memoised on `minimal` alone: a fresh object literal here would change identity on
  // every render, busting the shellMaterials memo below and rebuilding five triplanar
  // materials (and recompiling their shaders) continuously — far worse than the
  // octaves it is trying to save.
  const octaves = useMemo(
    () => (minimal ? { detail: 0, detailAmount: 0, macro: 0, macroAmount: 0 } : null),
    [minimal],
  );
  const shellMaterials = useMemo(() => ({
    floor: makeTriplanarMaterial(floorMaps, { color: theme.floorTint, roughness: 1, metalness: 0 }, { metresPerTile: 1.9, detail: 9.7, detailAmount: 0.6, macro: 0.11, macroAmount: 0.4, ...octaves }),
    brick: makeTriplanarMaterial(brickMaps, { color: theme.wallTint, roughness: 1, metalness: 0 }, { metresPerTile: 1.7, detail: 9.3, detailAmount: 0.62, macro: 0.13, macroAmount: 0.3, ...octaves }),
    plaster: makeTriplanarMaterial(plasterMaps, { color: theme.wallTint, roughness: 1, metalness: 0 }, { metresPerTile: 1.8, detail: 8.7, detailAmount: 0.68, macro: 0.13, macroAmount: 0.32, ...octaves }),
    // Cover boxes are the surface you are most often pressed right up against —
    // the compound's pillars are these — so the detail octave bites hardest here
    // and the base tile is small, which puts the boards at a believable width
    // instead of one 1.2m board per pillar face.
    //
    // NOT the plank maps, despite "scorched planking" being the right idea.
    // `black_painted_planks_diff` averages 27/255 (0.106 sRGB, ~0.8% LINEAR
    // reflectance once decoded). The brick walls that read correctly sit at 10%.
    // `color` MULTIPLIES the map, so a mid-brown tint took cover to roughly 2%,
    // darker than coal — which is why every cover box rendered as a flat black
    // slab in the middle of frame. Tinting cannot rescue it either: matching the
    // walls needs a gain around 12x, which clips the pale grout lines to white
    // streaks. A near-black albedo is simply the wrong base for a surface that
    // has to read.
    //
    // Plaster instead (133/255, the brightest set we have) tinted to weathered
    // timber-brown, at a third of the wall's tile size. Reads as the mud-plastered
    // board barricade a burned village would actually throw up, and the tile scale
    // plus tint keep it distinct from the plaster DIVIDERS at 1.8 — which matters
    // for gameplay, not just looks: cover you can hide behind must never read as
    // wall you cannot.
    plank: makeTriplanarMaterial(plasterMaps, { color: '#8a6f4e', roughness: 0.95, metalness: 0.05 }, { metresPerTile: 0.6, blend: true, detail: 8.3, detailAmount: 0.85, detailFade: [9, 20], macro: 0.16, macroAmount: 0.26, ...octaves }),
    // The cap on top of a wall. Was a flat grey box, which read as the graybox it
    // was; concrete at a coarse tile makes it a poured coping instead.
    coping: makeTriplanarMaterial(plasterMaps, { color: '#59565e', roughness: 0.9, metalness: 0 }, { metresPerTile: 1.3, detail: 9.1, detailAmount: 0.5, ...octaves }),
  }), [floorMaps, brickMaps, plasterMaps, plankMaps, theme.floorTint, theme.wallTint, octaves]);

  /**
   * Set-dressing surfaces.
   *
   * The clutter was the last thing in the compound still wearing flat vertex
   * colours: barrels, crates, sandbags and rubble were untextured plastic sat in
   * a scene where everything around them is PBR, which is most of why the corner
   * of a room reads as a prototype. They reuse the four map sets the shell already
   * has loaded — no extra downloads — retinted and retiled per material.
   *
   * `blend` on every one of them, unlike the shell. Props are placed at a RANDOM
   * yaw (and the barrels are cylinders), so there is no axis for hard projection to
   * pick that is actually perpendicular to the face: at 45° it stretches the texture
   * by √2 and smears visibly around the curve of a drum. Three fetches is the right
   * price on eleven small props; it would not be on every wall in the level.
   */
  const propMaterials = useMemo(() => ({
    // Two drum finishes so a cluster of three isn't a colour-matched set. World-space
    // texturing already gives each barrel a different patch of map; this varies the
    // tint on top of that.
    barrelA: makeTriplanarMaterial(plankMaps, { color: '#6d5a46', roughness: 0.5, metalness: 0.45 }, { metresPerTile: 0.7, blend: true, detail: 7.7, detailAmount: 0.7 }),
    barrelB: makeTriplanarMaterial(plankMaps, { color: '#54604c', roughness: 0.55, metalness: 0.4 }, { metresPerTile: 0.7, blend: true, detail: 7.7, detailAmount: 0.7 }),
    // Off the plank maps for the same reason the cover boxes are (see shellMaterials
    // above): a 0.8%-reflectance albedo made these read as black cubes rather than
    // the timber crates the tint is asking for. The drums above keep the plank maps —
    // they are metal at metalness 0.45, so the environment map carries them on
    // specular and a dark albedo is correct for an oil drum.
    crate: makeTriplanarMaterial(plasterMaps, { color: '#9c7a4c', roughness: 0.9, metalness: 0.02 }, { metresPerTile: 0.5, blend: true, detail: 7.3, detailAmount: 0.75 }),
    sandbag: makeTriplanarMaterial(plasterMaps, { color: '#a2946c', roughness: 1, metalness: 0 }, { metresPerTile: 0.4, blend: true, detail: 7.1, detailAmount: 0.8 }),
    rubble: makeTriplanarMaterial(brickMaps, { color: '#7c7880', roughness: 0.95, metalness: 0.03 }, { metresPerTile: 0.45, blend: true, detail: 7.7, detailAmount: 0.7 }),
  }), [plankMaps, plasterMaps, brickMaps]);

  useEffect(() => () => {
    for (const m of Object.values(shellMaterials)) m.dispose();
  }, [shellMaterials]);
  useEffect(() => () => {
    for (const m of Object.values(propMaterials)) m.dispose();
  }, [propMaterials]);

  // ── Image-based lighting ──
  //
  // Generated from this zone's own sky rather than loaded (see zoneEnvironment.ts
  // for why an HDRI is the wrong answer here). Without this, every `envMapIntensity`
  // in gunModels/GunMesh and ItemMesh multiplies a black environment and the
  // viewmodel — the thing on screen 100% of the time — reads as grey plastic
  // instead of steel.
  //
  // Kept on at every quality tier, `minimal` included: an environment map is a
  // texture lookup already in the standard material shader, so unlike the point
  // lights it costs nothing per pixel and cannot push a struggling phone further
  // down the degrade path.
  //
  // Keyed on the theme's PRIMITIVE fields, never the theme object. `themeForMission`
  // builds a fresh object (and a fresh `hemi` array) on every call for any op that
  // isn't the first of its zone, so a dep on `theme` would rebuild and re-prefilter
  // a cubemap every render. Same reason the triplanar memos above key on
  // `theme.floorTint` / `theme.wallTint`.
  const envParams = useMemo(() => ({
    skyTop: theme.sky.top,
    skyBottom: theme.sky.bottom,
    sunColor: theme.sun.color,
    sunIntensity: theme.sun.intensity,
    groundColor: theme.hemi[1],
    floorTint: theme.floorTint,
  }), [theme.sky.top, theme.sky.bottom, theme.sun.color, theme.sun.intensity, theme.hemi[1], theme.floorTint]);

  useEffect(() => {
    const target = buildZoneEnvironment(gl, envParams);
    scene.environment = target.texture;
    scene.environmentIntensity = ENV_INTENSITY;
    return () => {
      scene.environment = null;
      target.dispose();
    };
  }, [gl, scene, envParams]);

  // ── Impact VFX: sparks, dust, debris and the holes they leave behind ──
  const impactMaps = useImpactTextures();
  const impactFx = useMemo(
    // Same tier that drops the postprocessing stack and the set dressing: half the
    // particles, shorter-lived and fewer decals.
    () => new ImpactFX(impactMaps, { quality: minimal || lowSpec ? 'lean' : 'full' }),
    [impactMaps, minimal, lowSpec],
  );
  useEffect(() => () => impactFx.dispose(), [impactFx]);
  const caOffset = useMemo(() => new THREE.Vector2(lowSpec ? 0.0003 : 0.0007, lowSpec ? 0.0004 : 0.0009), [lowSpec]);
  const heartbeatAt = useRef(0);
  /** Co-op Endless (party mode), host only — last time sim.snapshot() went
   *  out over the relay. Throttled well below frame rate on purpose: a
   *  handful of enemies/combatants is small either way, but there's no
   *  reason to broadcast 60x/sec what a lerp on the receiving end already
   *  smooths between ticks. */
  const lastCoopBroadcastAt = useRef(0);
  /** Co-op Endless, non-host only — this client's own last known REAL hp
   *  (from the host's broadcast `combatants` entry, not the local sim's
   *  always-full one), so a frame-to-frame drop can be detected and turned
   *  into a camera reaction. Null until the first broadcast arrives. */
  const lastCoopHp = useRef<number | null>(null);
  /**
   * Second wind. Going down doesn't end the attempt while you have one of these:
   * you get back up where you fell, at full health, with a moment of grace.
   *
   * One per op — a single mistake shouldn't cost you a whole clear. Two per endless
   * wave, because a wave is much longer and losing it to one unlucky corner is a
   * worse trade there.
   *
   * NONE in survival / the Gauntlet: that mode already sells a revive for G$, and
   * handing out free ones would undercut one of the few real sinks in the economy.
   *
   * A refilled death is NOT reported to `onDeath`. In campaign that call is what
   * writes the loss on-chain, and in endless it is what tells the page the run has
   * ENDED (Seasonal submits the score on it) — neither is true of a death you got
   * back up from. Only the final one counts.
   */
  const REFILLS = survival || ffa ? 0 : endless ? 2 : 1;
  const refills = useRef(REFILLS);
  /** Sim-time at which a downed player stands back up; 0 = no revive pending. */
  const reviveAt = useRef(0);
  const refillsShown = useRef(-1);   // last count painted to the HUD
  const vignetteHit = useRef(0); // decaying red damage-flash intensity
  const bossFlash = useRef(0);   // decaying pulse when a boss crosses a phase threshold
  // getting shot knocks the camera about (slice 8): stagger + shake
  const staggerP = useRef(0);
  const staggerY = useRef(0);
  const shake = useRef(0);
  const shoveX = useRef(0); // knocked off the line you were shot from
  const shoveZ = useRef(0);
  // mission flow (slice 4)
  const objective = useRef(0);
  const briefingUntil = useRef(ffa ? 0 : 3.5);
  const completeAt = useRef(-99);
  // varied objectives (A2): defend hold timer + reinforcement cadence
  const holdProgress = useRef(0);       // sim-seconds held on a defend point
  const lastReinforceAt = useRef(0);    // sim-time of the last reinforcement drop
  const hostageRef = useRef<THREE.Group>(null);
  // ── Survival wave state ──
  const survInit = useRef(false);
  const survWave = useRef(0);              // current wave (0 before the first)
  const survState = useRef<'intermission' | 'active'>('intermission');
  const survNextAt = useRef(0);            // sim-time the next wave begins
  const survOver = useRef(false);          // the run has ended (player down)
  const advanced = useRef(false);
  const completeWallAt = useRef(0);
  const waypointRef = useRef<THREE.Group>(null);
  // earn loop (slice 5)
  const careerXp = useRef(0);
  const xpPopHead = useRef(0);
  // story presence (slice 6)
  const storyFired = useRef<Set<PresenceTrigger>>(new Set());
  const voQueue = useRef<PresenceLine[]>([]);
  const voUntil = useRef(0);
  const voStartedAt = useRef(0);
  const voCurrentId = useRef<string | null>(null);

  const keys = useRef<Set<string>>(new Set());
  const mouseBtn = useRef<Set<number>>(new Set());
  const mouseDX = useRef(0);
  const mouseDY = useRef(0);
  const lookAccum = useRef({ x: 0, y: 0 }); // touch-drag buffer, eased out for smooth aim
  const wantReload = useRef(false);
  const cycleFireMode = useRef(false);
  const lockTarget = useRef<number | null>(null); // id of the locked-on enemy, or null
  const lockPulse = useRef(0);
  /** Finger travel since the current lock was taken (px) — enough of it breaks the lock. */
  const lockDrag = useRef(0); // brief pop on the reticle the frame a lock is acquired
  const locked = useRef(false);

  // ── Scene objects ──
  const vmRef = useRef<THREE.Group>(null);
  const swapRaise = useRef(0);          // 1 → 0 dip when a weapon is raised
  const wantSlot = useRef<number | null>(null); // 1/2 keys pick a slot
  const wantSwap = useRef(false);       // the swap key cycles
  const wantJump = useRef(false);       // the jump key (edge, consumed each frame)
  const wantGrenade = useRef(false);    // a one-tap throw (desktop dock card, probes) — edge
  /** Hold-to-throw: G or the touch GRENADE button is down, showing the arc. Letting
   *  go throws along wherever you are looking by then. */
  const nadeAiming = useRef(false);
  const aimGuide = useRef<GrenadeAimGuideApi>(null);
  const wantPlate = useRef(false);      // H: fit an armor plate (edge)
  /** Explosion flash: until when it shows, and where. */
  const boomUntil = useRef(0);
  // ── Gun character ──
  /** Extra muzzle rise / roll of the gun IN THE HANDS per shot (decays fast). */
  const vmKick = useRef(0);
  const vmRollKick = useRef(0);
  /** The working parts cycling after a shot: which, and when it started. */
  const action = useRef<{ kind: string; at: number; gun: GunId; ejected: boolean } | null>(null);
  /** Spent cases in flight. */
  const casings = useRef(Array.from({ length: CASING_POOL }, () => ({ live: false, kind: 'rifle' as 'pistol' | 'rifle' | 'shell', p: new THREE.Vector3(), v: new THREE.Vector3(), spin: new THREE.Vector3(), age: 0, bounced: false })));
  const casingHead = useRef(0);
  const casingRefs = useRef<Array<THREE.Mesh | null>>([]);
  const boomRef = useRef<THREE.Mesh>(null);
  /** 1 → 0: the blue edge when your armor takes a hit. */
  const armorFlash = useRef(0);
  const pickupUntil = useRef(0);
  const dropRefs = useRef<Array<THREE.Group | null>>([]);
  const nadeRefs = useRef<Array<THREE.Mesh | null>>([]);
  /** The vertical axis: feet height, vertical speed, grounded (see fps/jump). */
  const jumpState = useRef(initialJumpState());
  /** Feet height as the CAMERA shows it — follows jumpState.feetY, but eases out the
   *  instant pop of a mantle or a step-up so the view never teleports. */
  const feetVis = useRef(0);
  /** A short downward dip of the view on landing, scaled by how hard you came down. */
  const landDip = useRef(0);
  /** A small forward nod of the view on landing (rad), decaying. */
  const landNod = useRef(0);
  /** The weapon lagging the body in the air: sinks as you rise, floats as you fall. */
  const vmAirY = useRef(0);
  /** Climb progress 0..1 while mantling (drives the view and the lowered weapon). */
  const climbP = useRef(0);
  /** Smoothed "how airborne" for the third-person body's tuck. */
  const airAmt = useRef(0);
  /** Co-op: each teammate's last drawn feet height, to tell when they're in the air. */
  const mateFeet = useRef<Map<string, number>>(new Map());
  // ── Attachments (toggleable kit) ──
  const wantToggle = useRef<Attachment | null>(null);
  const nvgAmt = useRef(0);             // 0..1 night-vision blend (exposure + green)
  const flashLight = useMemo(() => new THREE.SpotLight(0xeaf2ff, 0, 34, 0.5, 0.5, 1.1), []);
  const laserLine = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xd83228, transparent: true, opacity: 0.5, depthTest: false }));
    l.frustumCulled = false; l.visible = false; l.renderOrder = 998;
    return l;
  }, []);
  const laserDot = useMemo(() => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff4030, depthTest: false }));
    m.frustumCulled = false; m.visible = false; m.renderOrder = 999;
    return m;
  }, []);
  const muzzleLight = useRef<THREE.PointLight>(null);
  const flashRef = useRef<THREE.Mesh>(null);
  const flashUntil = useRef(0);

  // The mounted enemy rigs. An authored mission has one per enemy it declares; endless
  // declares none (they stream in per room) and gets a standing pool instead, which the
  // frame loop maps live sim enemies onto by index.
  const ENEMY_SLOTS = useMemo(
    () => (endless
      ? Array.from({ length: ENDLESS_ENEMY_POOL }, () => ({ pos: [0, 0] as [number, number] }))
      : ENEMIES),
    [endless, ENEMIES],
  );
  const dummyRefs = useRef<Array<THREE.Group | null>>([]);
  const dummyFlash = useRef<number[]>(ENEMY_SLOTS.map(() => 0));
  const rigApis = useRef<Array<OperatorApi | null>>([]);
  // Ground covered by each enemy since its last footfall, and where it was last
  // sampled — a puff of dust is spent per STRIDE walked (see the rig loop).
  const enemyStepDist = useRef<number[]>(ENEMY_SLOTS.map(() => 0));
  const enemyStepPos = useRef<[number, number][]>(ENEMY_SLOTS.map((e) => [e.pos[0], e.pos[1]]));

  // Co-op Endless (party mode) — a small fixed pool of teammate rigs,
  // repositioned each frame from the coop section of the loop below.
  // Unlike ENEMY_SLOTS this is never resized live: MAX_PARTY_SIZE - 1 is
  // the most teammates that can ever exist (the local player is the +1,
  // never a slot of its own — it's the first-person view).
  const teammateRefs = useRef<Array<THREE.Group | null>>([]);
  // Third person: your own soldier's body, and where its eyes are. The eye is
  // what every gameplay system uses; the camera only moves when the view is third.
  const selfRef = useRef<THREE.Group>(null);
  const selfRig = useRef<OperatorApi | null>(null);
  const selfMoveDir = useRef<MoveDir>('forward');
  const eyeV = useMemo(() => new THREE.Vector3(), []);
  const camDist = useRef(0);   // eased third-person boom length (snaps in, eases out)
  const aimPt = useMemo(() => new THREE.Vector3(), []);
  const aimingAtEnemy = useRef(false); // crosshair reticle turns green while true
  const teammateRigApis = useRef<Array<OperatorApi | null>>([]);
  const teammateStepDist = useRef<number[]>(Array.from({ length: RIG_POOL }, () => 0));
  const teammateStepPos = useRef<[number, number][]>(Array.from({ length: RIG_POOL }, () => [0, 0]));
  /** Host only — per-teammate remote-fire cooldown, wallet -> sim.time. */
  const teammateNextShotAt = useRef<Map<string, number>>(new Map());
  // Smooth teammate rendering: per-teammate report buffer (keyed by wallet, or
  // 'host'), the last report object seen (each message is a fresh object), and
  // their rendered velocity / locomotion state / next visual shot time.
  const mateBuf = useRef<Map<string, Array<{ t: number; x: number; z: number; pose: CoopPose; alive: boolean }>>>(new Map());
  const mateLast = useRef<Map<string, unknown>>(new Map());
  const mateVel = useRef<Map<string, { x: number; z: number; px: number; pz: number }>>(new Map());
  const mateDir = useRef<Map<string, MoveDir>>(new Map());
  const mateNextFx = useRef<Map<string, number>>(new Map());
  const lastCoopInputAt = useRef(-1);
  /** The `firing` value in the last report actually SENT to the host — not
   *  sampled every frame. Lets a rising edge force an immediate send (see
   *  below): a tap-fire entirely inside one throttle gap would otherwise
   *  never be reported, since both samples straddling it read false. */
  const lastSentFiring = useRef(false);

  // Rounds you can SEE. Slow enough to read (a real bullet would be invisible),
  // fast enough to feel lethal. Yours fly out; theirs come at you.
  const BULLETS = 28;
  const PLAYER_BULLET_SPEED = 95; // m/s
  const ENEMY_BULLET_SPEED = 140; // fast: it snaps to the impact, never lingers in your face
  const bulletRefs = useRef<Array<THREE.Mesh | null>>([]);
  const bulletHead = useRef(0);
  const bullets = useRef(Array.from({ length: 28 }, () => ({
    // `normal` is the face the round is flying into, carried along so the burst on
    // arrival can throw its sparks back out of the wall rather than into it. Null
    // when the round is on its way to a body.
    active: false, t: 0, dur: 0, hit: false, normal: null as Vec3 | null,
    from: new THREE.Vector3(), to: new THREE.Vector3(),
  })));

  // The LINE of the shot: muzzle -> whatever it struck. Held briefly so a round
  // fired straight at your face still reads as a line and not a dot.
  const BEAMS = 16;
  const beamRefs = useRef<Array<THREE.Mesh | null>>([]);
  const beamUntil = useRef<number[]>(Array(16).fill(0));
  const beamHead = useRef(0);

  // (Impacts themselves are ImpactFX — a pooled particle + decal system, built above.)

  // enemy muzzle flashes (a bright, visible "they fired" pop) + a shared light
  const EFLASH = 6;
  const eFlashRefs = useRef<Array<THREE.Mesh | null>>([]);
  const eFlashUntil = useRef<number[]>(Array(EFLASH).fill(0));
  const eFlashHead = useRef(0);
  const eLight = useRef<THREE.PointLight>(null);

  // Build ALL five viewmodel guns once and hang them off the camera; each frame
  // only the active weapon is shown (see the transform block below), so buying a
  // better gun changes what you actually hold. Positioned to the camera each
  // frame so we don't depend on camera-child rendering.
  // Only the guns this fight CARRIES. The loadout is fixed for the mount (the
  // scene remounts per op/run; `sim` above is a mount-once useMemo that never
  // re-reads LOADOUT), so building all twelve meant fetching, decoding and
  // keeping ~1 MB of texture per GLB in GPU memory for guns that can never be
  // drawn. CARRIED covers every gun the sim can switch to.
  //
  // Captured ONCE via a lazy initializer, not a reactive useMemo on LOADOUT: an
  // equip change elsewhere (the 30s player-sync poll, another tab) can swap
  // equippedGun/equippedSidearm mid-run without remounting this component. If
  // CARRIED tracked that live, useGunPrototypes would suspend on a GLB that was
  // never preloaded for this session, and the Suspense around FpsWorld has
  // fallback={null} — a blank canvas mid-fight. The sim's own loadout already
  // ignores the change, so the meshes must too.
  // Free-for-all: any gun can come off the floor into your hands, so all of them.
  const [CARRIED] = useState(() => ffa ? Array.from(new Set([...LOADOUT, ...(Object.keys(GUN_CATALOG) as GunId[])])) : Array.from(new Set(LOADOUT)));
  const gunProtos = useGunPrototypes(CARRIED);
  const gunMeshes = useMemo(() => {
    const out: Partial<Record<GunId, THREE.Group>> = {};
    for (const id of CARRIED) {
      const proto = gunProtos[id];
      if (!proto) continue;
      const g = proto.clone(true);
      // The viewmodel inherits the CAMERA's orientation, and a camera looks down
      // its own -Z. The barrel is +Z, so unturned it fires into your face.
      g.rotateY(Math.PI);
      g.scale.setScalar(WEAPON_VIEW[id].scale);
      // Hands go on the GUN, not on the viewmodel group. Everything the weapon does
      // — sights, recoil kick, the swap dip, the pullback against a wall — is applied
      // to the viewmodel or to this mesh, and a hand parented here inherits all of it
      // and can never drift off the grip. On the viewmodel group it would have to
      // re-implement each of those, and would break the next time ADS was retuned.
      //
      // Built BEFORE it is attached, and deliberately on its own line: the grips are
      // measured off the weapon's own geometry, so hands already in the hierarchy
      // would be measured as part of the weapon.
      const hands = buildViewmodelHands(id, g, GUN_LENGTH[id]);
      g.add(hands);
      out[id] = g;
    }
    return out;
  }, [gunProtos, CARRIED]);
  /**
   * A second set of clones, in WORLD space: when you go down, the weapon leaves
   * your hands and hits the deck in front of you.
   *
   * Clones rather than re-parenting the viewmodel's own mesh. Re-parenting is one
   * missed restart path away from a run where you hold nothing at all, and there
   * are several ways an op can restart (death timeout, pause menu, wave reset).
   * A clone costs a node hierarchy — geometry and materials are shared by
   * THREE.Object3D.clone — and cannot break the gun you play with.
   *
   * No rotateY(PI) here, unlike the viewmodel: that turn exists to cancel out the
   * CAMERA's -Z facing, and a weapon lying on the floor is not parented to a
   * camera.
   */
  const dropMeshes = useMemo(() => {
    const out: Partial<Record<GunId, THREE.Group>> = {};
    for (const id of CARRIED) {
      const proto = gunProtos[id];
      if (!proto) continue;
      const g = proto.clone(true);
      g.scale.setScalar(WEAPON_VIEW[id].scale);
      g.visible = false;
      // castShadow is per-MESH, not per-group: setting it on the clone's root does
      // nothing. A gun on the deck with no shadow floats.
      g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
      out[id] = g;
    }
    return out;
  }, [gunProtos, CARRIED]);

  // The falling weapon's physics (engine/vfx/DroppedWeapon). `active` also drives
  // whether the viewmodel is drawn, so the gun is never in two places at once.
  const dropPhysics = useRef(new DroppedWeapon({ restY: DROP_REST_Y }));
  const dropId = useRef<GunId | null>(null);

  // The active weapon's muzzle (tracers / flash / laser spawn here); repointed on
  // a weapon switch in the frame loop.
  // Falls back to the other carried gun rather than dereferencing whatever the
  // player has equipped. A weapon with no viewmodel is a content gap; taking the entire
  // route down with "undefined is not an object" is a bug, and this line is the
  // one that did it for anyone holding a seasonal gun.
  const startMesh = (gunMeshes[LOADOUT[0]] ?? Object.values(gunMeshes)[0])!;
  const muzzleRef = useRef<THREE.Object3D>(
    startMesh.getObjectByName('muzzle') ?? startMesh,
  );

  useEffect(() => {
    const p = camera as THREE.PerspectiveCamera;
    p.near = 0.01;
    p.far = 320;
    p.fov = 55;
    p.rotation.order = 'YXZ';
    p.updateProjectionMatrix();
  }, [camera]);

  // ── Input ──
  useEffect(() => {
    const canvas = gl.domElement;
    // Pointer lock is OPTIONAL — only for players who want mouse-look. It is
    // requested on a deliberate click (a trusted gesture), never on keydown, so
    // keyboard-only play (arrow keys aim) never triggers a lock error.
    const wantLock = () => {
      if (locked.current || document.pointerLockElement === canvas) return;
      try {
        const p: unknown = canvas.requestPointerLock?.();
        if (p && typeof (p as { catch?: unknown }).catch === 'function') (p as Promise<void>).catch(() => {});
      } catch { /* pointer lock unavailable (headless / blocked) — arrow keys still aim */ }
    };
    const down = (e: KeyboardEvent) => {
      // Don't swallow keys aimed at a control the player is actually using. Arrows and
      // Space and Tab are blocked here so they aim and fire instead of scrolling the
      // page — but that block is global, so it also disabled every keyboard-operated
      // control in the pause menu. The sensitivity slider is arrow-driven, and Tab is
      // the only way to reach these buttons without a mouse.
      //
      // Keys are still RECORDED below rather than returned on: a HUD button can hold
      // focus after a click, and dropping input entirely in that state would silently
      // stop movement working mid-fight. Only the preventDefault is skipped.
      const t = e.target as HTMLElement | null;
      const onControl = !!t && (
        t.tagName === 'INPUT' || t.tagName === 'BUTTON' ||
        t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable
      );
      if (!onControl && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      keys.current.add(e.code);
      if (e.code === 'KeyW') {
        // Double-tap W to sprint (Shift is already aim-down-sights, and Ctrl+W would
        // close the tab). The sprint lasts as long as W stays held.
        const now = performance.now();
        sprintKey.current = now - lastWDown.current < SPRINT_DOUBLE_TAP_MS;
        lastWDown.current = now;
      }
      if (e.code === 'KeyR') wantReload.current = true;
      if (e.code === 'KeyB') cycleFireMode.current = true; // toggle semi/burst/auto
      if (e.code === 'Digit1') wantSlot.current = 0;       // primary
      if (e.code === 'Digit2') wantSlot.current = 1;       // sidearm slot
      if (e.code === 'KeyX') wantSwap.current = true;      // swap to the other weapon
      if (e.code === 'KeyZ' && !e.repeat) wantJump.current = true; // jump (Space already fires)
      // G is held (read each frame): hold to aim the arc, let go to throw.
      if (e.code === 'KeyH' && !e.repeat) wantPlate.current = true;   // fit an armor plate
      if (e.code === 'KeyN') wantToggle.current = 'nvg';   // night vision
      if (e.code === 'KeyF') wantToggle.current = 'light'; // flashlight
      if (e.code === 'KeyL') wantToggle.current = 'laser'; // laser sight
      if (e.code === 'KeyO') wantToggle.current = 'optic'; // optic / scope
      if (e.code === 'KeyT') controls.current.lockCycle = true; // snap-lock the nearest enemy (cycle)
      audio.unlock();
      // Capture the mouse on the first keypress so MOVING the mouse aims (up/down
      // included) without needing a click. Guarded, so headless never throws.
      wantLock();
    };
    const up = (e: KeyboardEvent) => {
      keys.current.delete(e.code);
      if (e.code === 'KeyW') sprintKey.current = false;
    };
    const mdown = (e: MouseEvent) => { mouseBtn.current.add(e.button); audio.unlock(); wantLock(); };
    const mup = (e: MouseEvent) => mouseBtn.current.delete(e.button);
    const move = (e: MouseEvent) => {
      if (document.pointerLockElement === canvas) {
        // clamp per event — pointer-lock recenter jumps can spike movementX/Y huge
        mouseDX.current += Math.max(-MOUSE_MAX_STEP, Math.min(MOUSE_MAX_STEP, e.movementX));
        mouseDY.current += Math.max(-MOUSE_MAX_STEP, Math.min(MOUSE_MAX_STEP, e.movementY));
      }
    };
    const lockChange = () => { locked.current = document.pointerLockElement === canvas; };
    const noMenu = (e: Event) => e.preventDefault();

    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('mousedown', mdown);
    window.addEventListener('mouseup', mup);
    window.addEventListener('mousemove', move);
    document.addEventListener('pointerlockchange', lockChange);
    canvas.addEventListener('contextmenu', noMenu);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('mousedown', mdown);
      window.removeEventListener('mouseup', mup);
      window.removeEventListener('mousemove', move);
      document.removeEventListener('pointerlockchange', lockChange);
      canvas.removeEventListener('contextmenu', noMenu);
    };
  }, [gl]);

  // A fresh mount (new mission / retry) must start with no stale overlays from
  // the previous run showing through (the "MISSION COMPLETE stuck on" bug).
  useEffect(() => {
    for (const el of [hud.current.complete, hud.current.survEnd, hud.current.down, hud.current.waveDone]) {
      if (el) el.style.opacity = '0';
    }
    if (hud.current.survEnd) hud.current.survEnd.style.pointerEvents = 'none';
  }, [hud]);

  // A directional light aims at its `target` object, which three.js defaults to a
  // detached one at the origin — so the aim point can only be moved by assigning our
  // own. Endless needs that to walk the shadow frustum along with the player; every
  // other mode keeps the default origin aim, which is what the authored ops expect.
  useEffect(() => {
    if (!(endless || isField) || !sunRef.current || !sunTargetRef.current) return;
    sunRef.current.target = sunTargetRef.current;
    sunRef.current.updateMatrixWorld();
  }, [endless, isField]);

  // Load this op's ambience bed (retunes the room tone + zone drone; the mission
  // remounts per op, so this fires whenever the zone changes).
  useEffect(() => { audio.setZone(mission.zone); }, [audio, mission.zone]);

  // ── Probe hooks (headless verification) ──
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__valorState = () => sim.snapshot();
    w.__valorProps = () => dressingFor(mission); // set-dressing placements (headless visual check)
    w.__valorKillAll = () => sim.debugKillAll();
    // Endless probe: clear ONLY the room the player is standing in, leaving the
    // dormant rooms ahead intact so a breach still has something to wake.
    w.__valorKillRoom = () => sim.debugKillRoom(chain.current.cursor + 1);
    w.__valorKillPlayer = () => sim.debugKillPlayer();
    w.__valorAim = () => ({ pitch: pitch.current, yaw: yaw.current });
    w.__valorAudio = () => audio.stats();
    // `alive` / `refills` / `reviving` make the second wind observable: a mission
    // RESTART and a second wind both put health back to full, so the health bar
    // alone cannot tell you which one happened.
    w.__valorMission = () => ({ objective: objective.current, total: OBJECTIVES.length, complete: completeAt.current > 0, briefing: sim.time < briefingUntil.current, survival, gauntlet: !!mission.gauntlet, wave: survWave.current, waveState: survState.current, survOver: survOver.current, kills: sim.snapshot().stats.kills, simTime: sim.time, alive: sim.snapshot().playerAlive, hp: sim.snapshot().playerHp, refills: refills.current, reviving: reviveAt.current > 0, weaponDown: dropPhysics.current.active, weaponLanded: dropPhysics.current.landed });
    // Endless chain state, for headless verification of the streamed room chain:
    // which room the player is in, how many are live, and whether the room is clear.
    w.__valorEndless = () => {
      const c = chain.current;
      const cur = c.rooms.find((r) => r.index === c.cursor);
      return {
        endless, cursor: c.cursor, wave: c.wave, bankedThrough: c.bankedThrough, armed: c.armed,
        roomsLive: c.rooms.length, nextIndex: c.nextIndex, over: c.over,
        aliveInRoom: cur ? sim.roomAlive(cur.index + 1) : 0,
        aliveTotal: sim.aliveCount(),
        colliders: sim.getCover().length,
        exit: cur ? cur.exitPos : null,
        curZFar: cur ? cur.zFar : null,
        curWavesEnd: cur ? cur.wavesEnd : null,
        indices: c.rooms.map((r) => r.index),
        ticks: endlessTicks.current,
        // Rig-pool health. An endless mission declares no enemies, so if the pool were
        // ever sized from the mission (as it originally was) the sim would have enemies
        // shooting the player with no body rendered anywhere. `rigsMounted` must always
        // cover `aliveTotal`.
        rigsMounted: dummyRefs.current.filter(Boolean).length,
        rigsVisible: dummyRefs.current.filter((g) => g && g.visible).length,
        // Hardware-independent load proxies: what the GPU is actually asked to do.
        drawCalls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        programs: gl.info.programs?.length ?? 0,
        geometries: gl.info.memory.geometries,
        textures: gl.info.memory.textures,
        z: pos.current.z,
        kills: sim.snapshot().stats.kills,
      };
    };
    w.__valorWarp = (x: number, z: number, feet = 0) => { pos.current.set(x, EYE_STAND, z); jumpState.current = { ...initialJumpState(), feetY: feet }; feetVis.current = feet; }; // feet: a storey's floor height
    w.__valorLook = (y: number, p = 0) => { yaw.current = y; pitch.current = p; }; // probe: look somewhere
    w.__valorJump = () => { wantJump.current = true; };
    w.__valorGiveKit = (plates: number, grenades: number) => sim.setSupplies(plates, grenades); // headless: stock the pouch
    w.__valorThrow = () => { wantGrenade.current = true; };
    w.__valorKit = () => { const sn = sim.snapshot(); return { armor: sn.armor, plates: sn.platesSpare, grenades: sn.grenades, drops: sn.drops.length, live: sn.liveGrenades.length, kills: sn.stats.kills }; };
    w.__valorFeet = () => ({ ...jumpState.current, vis: feetVis.current });
    w.__valorSkipBriefing = () => { briefingUntil.current = 0; };
    w.__valorCompleteOp = () => { completeAt.current = sim.time; completeWallAt.current = performance.now(); }; // probe: clear the op now (debrief)
    w.__valorXp = () => ({ careerXp: careerXp.current, rank: rankForXp(careerXp.current), intoRank: xpIntoRank(careerXp.current) });
    w.__valorStory = () => ({ fired: [...storyFired.current], queued: voQueue.current.length });
    w.__valorRig = (i = 0) => rigApis.current[i]?.debug() ?? null;
    w.__valorSelfRig = () => selfRig.current?.debug() ?? null; // third-person body (dev)
    // How far enemy i's skeleton reaches horizontally from where the sim placed it
    // (its collision centre) — e.g. a corpse thrown by the death clip.
    w.__valorBody = (i = 0) => {
      const g = dummyRefs.current[i];
      if (!g) return null;
      const c = g.getWorldPosition(new THREE.Vector3());
      const p = new THREE.Vector3();
      let reach = 0, hips = -1;
      g.traverse((o) => { if ((o as THREE.Bone).isBone) { o.getWorldPosition(p); const d = Math.hypot(p.x - c.x, p.z - c.z); reach = Math.max(reach, d); if (hips < 0 && /hips$/i.test(o.name)) hips = d; } });
      // World +Z (barrel) of the rifle actually drawn, and the body's facing.
      const dirOf = (o: THREE.Object3D) => { const v = new THREE.Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion())); return [+v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2)]; };
      let rifle: THREE.Object3D | null = null;
      g.traverse((o) => { if (!rifle && o.userData.valorRifle) rifle = o; });
      return { x: +c.x.toFixed(2), z: +c.z.toFixed(2), reach: +reach.toFixed(2), hips: +hips.toFixed(2), visible: g.visible,
        rifleFwd: rifle ? dirOf(rifle) : null, bodyFwd: dirOf(g), rig: rigApis.current[i]?.debug() ?? null };
    };
    w.__valorPlayer = () => ({ x: +pos.current.x.toFixed(3), z: +pos.current.z.toFixed(3) });
    w.__valorStagger = () => ({
      shoveX: +shoveX.current.toFixed(4), shoveZ: +shoveZ.current.toFixed(4),
      pitch: +staggerP.current.toFixed(4), yaw: +staggerY.current.toFixed(4), shake: +shake.current.toFixed(4),
    });
    w.__valorColliders = () => COLLIDERS;
    w.__valorCam = () => ({ x: +camera.position.x.toFixed(3), z: +camera.position.z.toFixed(3) });
    // audition any presence line (also lets us verify which ids have a recording)
    w.__valorVo = (id: string, speaker: 'ember' | 'valor' | 'cinder') => audio.vo(id, speaker);
    w.__valorSetXp = (n: number) => { careerXp.current = n; try { window.localStorage.setItem(XP_KEY, String(n)); } catch { /* ignore */ } };
    // headless: wound the live boss to a fraction of its health, to drive phases
    w.__valorHurtBoss = (frac: number) => {
      const b = sim.getEnemies().find((e) => e.boss && e.alive);
      if (b) (b as { hp: number }).hp = Math.max(1, Math.round(b.maxHp * frac));
      return b ? { hp: b.hp, phase: b.phase } : null;
    };
    w.__valorWakeRoom = (room: number) => sim.setRoomActive(room, true); // headless room activation
    w.__valorSwitch = (n?: number) => (typeof n === 'number' ? sim.switchGun(n) : sim.nextWeapon());
    w.__valorFire = (on: boolean) => { controls.current.fire = !!on; }; // headless: hold the trigger (aim-assist test)
    w.__valorToggle = (a: Attachment) => sim.toggleAttachment(a);
    // C3: WebGL resource + draw snapshot — the soak probe watches memory.geometries/
    // textures/programs for growth (a disposal leak) over a long run.
    // Which shader programs exist (material type + a slice of the cache key) — to
    // find what compiles mid-fight when the count climbs.
    w.__valorPerfPrograms = () => (gl.info.programs ?? []).map((pr: { name: string; cacheKey: string }) => `${pr.name}#${pr.cacheKey.length}:${pr.cacheKey.slice(0, 60).replace(/\s+/g, ' ')}`);
    w.__valorPerf = () => ({
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures,
      programs: gl.info.programs?.length ?? 0,
      calls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      sceneChildren: scene.children.length,
      // What the scene pass ACTUALLY draws. gl.info resets per render, and the last
      // render is a post-processing pass (1 call, 1 triangle), so count it directly:
      // every visible mesh (with all its ancestors visible), instanced counts folded in.
      ...(() => {
        let meshes = 0, tris = 0, skinned = 0, skinnedTris = 0, instanced = 0, lights = 0, shadowLights = 0;
        const visible = (o: THREE.Object3D) => { for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible) return false; return true; };
        scene.traverse((o) => {
          const l = o as THREE.Light;
          if (l.isLight && visible(o)) { lights++; if (l.castShadow) shadowLights++; }
          const m = o as THREE.Mesh;
          if (!m.isMesh || !visible(o)) return;
          const g = m.geometry as THREE.BufferGeometry;
          const per = (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
          const inst = (m as unknown as THREE.InstancedMesh).isInstancedMesh ? (m as unknown as THREE.InstancedMesh).count : 1;
          const mats = Array.isArray(m.material) ? m.material.length : 1;
          meshes += mats; tris += per * inst;
          if ((m as THREE.SkinnedMesh).isSkinnedMesh) { skinned++; skinnedTris += per; }
          if (inst > 1) instanced++;
        });
        return { visibleDrawCalls: meshes, visibleTris: Math.round(tris), skinnedMeshes: skinned, skinnedTris: Math.round(skinnedTris), instancedMeshes: instanced, lights, shadowLights };
      })(),
    });
    // ── Survival re-arm bridge (B1): applies a PAID re-arm's effect to the sim.
    //    The outer component charges the G$ first, then calls these on success. ──
    w.__valorRevive = () => {
      if (!survival || sim.snapshot().playerAlive) return false;
      sim.revive();
      survOver.current = false;
      survState.current = 'intermission';
      survNextAt.current = performance.now() + 1600;      // a breath, then the next wave
      if (hud.current.survEnd) { hud.current.survEnd.style.opacity = '0'; hud.current.survEnd.style.pointerEvents = 'none'; }
      return true;
    };
    w.__valorResupply = () => { if (!survival || !sim.snapshot().playerAlive) return false; sim.resupply(); return true; };
    w.__valorWaveSkip = () => {
      if (!survival || !sim.snapshot().playerAlive) return false;
      sim.despawnAll();                                    // clear the field → next wave
      survState.current = 'intermission';
      survNextAt.current = performance.now() + 900;
      return true;
    };
    return () => {
      delete w.__valorState; delete w.__valorKillAll; delete w.__valorKillRoom; delete w.__valorKillPlayer; delete w.__valorAim; delete w.__valorAudio;
      delete w.__valorMission; delete w.__valorEndless; delete w.__valorWarp; delete w.__valorLook; delete w.__valorSkipBriefing;
      delete w.__valorXp; delete w.__valorSetXp; delete w.__valorStory; delete w.__valorVo; delete w.__valorRig; delete w.__valorBody; delete w.__valorSelfRig; delete w.__valorPlayer; delete w.__valorColliders; delete w.__valorCam; delete w.__valorStagger; delete w.__valorHurtBoss; delete w.__valorWakeRoom; delete w.__valorSwitch; delete w.__valorFire; delete w.__valorToggle;
      delete w.__valorRevive; delete w.__valorResupply; delete w.__valorWaveSkip; delete w.__valorPerf;
    };
  }, [sim, audio]);

  // C1: with a real account, SEED the live rank bar from the server's rank/XP so
  // the HUD shows your true standing (re-seeds whenever the server value changes,
  // e.g. after an op-clear reconciles). Without an account (/dev/verb sandbox), fall
  // back to the locally-persisted career total.
  useEffect(() => {
    if (accountRank) {
      careerXp.current = careerXpFor(accountRank, accountXp ?? 0);
      return;
    }
    try {
      const v = Number(window.localStorage.getItem(XP_KEY));
      if (Number.isFinite(v) && v > 0) careerXp.current = v;
    } catch { /* private mode */ }
    if (xpAtStart.current === null) xpAtStart.current = careerXp.current;
  }, [accountRank, accountXp]);

  // ── The run's stat card (death screen + pause menu) ──
  // Bests are per scope and compared against what stood when this fight began
  // (see engine/fps/runCard), so a pause that saves never steals the death card's badge.
  const xpAtStart = useRef<number | null>(null);
  const bestsScope = mission.endless ? `endless:${mission.name}` : survival ? (mission.gauntlet ? 'gauntlet' : 'survival') : `op:${mission.name}`;
  const bestsAtStart = useMemo(() => loadBests(bestsScope), [bestsScope]);
  /** Wall-clock deadline of the death card (0 = not showing). */
  const deathUntil = useRef(0);
  const deathOpenedAt = useRef(0);
  function buildRunCard(): RunCard {
    const stats = sim.runStats();
    let progress: string | null = null;
    let wave: number | null = null;
    if (endless) {
      const c = chain.current;
      wave = c.wave;
      progress = `WAVE ${c.wave} · ROOM ${Math.max(1, c.cursor - firstRoomOfWave(c.wave) + 1)}`;
    } else if (survival) {
      wave = Math.max(0, survWave.current);
      progress = wave > 0 ? `WAVE ${wave}` : null;
    } else if (OBJECTIVES.length > 0) {
      progress = `OBJECTIVE ${Math.min(objective.current + 1, OBJECTIVES.length)} / ${OBJECTIVES.length}`;
    }
    const xp = careerXp.current;
    const card: RunCard = {
      stats, progress, wave,
      xpEarned: Math.max(0, Math.round(xp - (xpAtStart.current ?? xp))),
      rank: rankForXp(xp), xpInto: xpIntoRank(xp), xpBar: xpBarSize(xp),
      newBests: beaten(bestsAtStart, stats, wave),
    };
    saveBests(bestsScope, stats, wave);
    return card;
  }
  useEffect(() => {
    hud.current.runCard = buildRunCard;
    return () => { hud.current.runCard = null; };
  });
  /** Final down (campaign / endless): the card, and the respawn deadline. */
  function openDeathCard() {
    deathOpenedAt.current = performance.now();
    deathUntil.current = deathOpenedAt.current + DEATH_CARD_MS;
    hud.current.deathSkip = false;
    hud.current.showDeathCard?.(buildRunCard(), DEATH_CARD_MS);
  }
  /** True once the card has run out, or was tapped (after a short guard, so a
   *  fire-button tap that was already in flight can't skip it unread). */
  function deathCardDone(): boolean {
    const wall = performance.now();
    if (wall >= deathUntil.current) return true;
    return hud.current.deathSkip && wall - deathOpenedAt.current > DEATH_SKIP_GUARD_MS;
  }
  function closeDeathCard() {
    deathUntil.current = 0;
    hud.current.deathSkip = false;
    hud.current.showDeathCard?.(null);
  }

  const tmp = useMemo(() => new THREE.Vector3(), []);
  const tmp2 = useMemo(() => new THREE.Vector3(), []);
  const tmp3 = useMemo(() => new THREE.Vector3(), []);
  const fwd = useMemo(() => new THREE.Vector3(), []);
  const arrowWp = useMemo(() => new THREE.Vector3(), []);
  const arrowCs = useMemo(() => new THREE.Vector3(), []);
  const lockVec = useMemo(() => new THREE.Vector3(), []); // scratch for world→screen projection
  // Enemy health bars: each enemy's damage-trail value by id, and when they last ticked.
  const barTrails = useRef<Map<number, number>>(new Map());
  const barTickAt = useRef(0);
  const barPicks = useRef<Array<{ i: number; dist: number }>>([]);
  const feel = GUN_FEEL[GUN];

  // The supplies count can arrive after the fight has started (the query is async):
  // hand it over the moment it does — once, so a later refetch (after a plate was
  // used) can't refill the pouch mid-fight.
  useEffect(() => {
    if (suppliesLoaded.current || !kitEnabled || !supplies) return;
    sim.setSupplies(supplies.plates, supplies.grenades);
    suppliesLoaded.current = true;
  }, [supplies, sim, kitEnabled]);

  useFrame((frame, rawDt) => {
    framesRef.current++;
    // Paused for the Operations board, or frozen behind the server-readiness gate:
    // freeze the sim + drop any held input so nothing carries through the menu/overlay.
    if (pausedRef.current || gateRef.current) { keys.current.clear(); mouseBtn.current.clear(); return; }
    const dt = Math.min(rawDt, 1 / 20);
    // War music: up into the combat theme the moment enemies are alive and the
    // briefing/complete screens aren't covering the fight, back down to the calmer
    // bed once the room clears. Covers campaign, survival and endless alike since
    // it just reads live enemy count rather than any one mode's own state.
    audio.setCombatMusic(sim.time > briefingUntil.current && completeAt.current < 0 && sim.aliveCount() > 0);
    const k = keys.current;
    const held = (c: string) => k.has(c);
    const ct = controls.current;

    // ── Stances FIRST (look sensitivity is reduced while aiming down sights) ──
    const adsWant = held('ShiftLeft') || held('ShiftRight') || mouseBtn.current.has(2) || ct.ads ? 1 : 0;
    const crouchWant = held('KeyC') || ct.crouch ? 1 : 0;
    const leanWant = (held('KeyE') ? 1 : 0) - (held('KeyQ') ? 1 : 0);
    adsCur.current += (adsWant - adsCur.current) * Math.min(1, dt * 12);
    crouchCur.current += (crouchWant - crouchCur.current) * Math.min(1, dt * 10);
    leanCur.current += (leanWant - leanCur.current) * Math.min(1, dt * 12);

    // ── Look: mouse (pointer-lock) + touch drag + arrow keys, slowed by ADS ──
    const aim = ct.aim;
    const adsMult = THREE.MathUtils.lerp(1, ADS_SENS * aim.ads, adsCur.current);
    // Touch drag feeds a buffer we EASE out of, so aiming glides instead of
    // jittering frame-to-frame (mouse stays raw — desktop wants 1:1).
    const rawTouchX = ct.lookX, rawTouchY = ct.lookY; // this frame's actual finger travel
    lookAccum.current.x += rawTouchX; lookAccum.current.y += rawTouchY;
    ct.lookX = 0; ct.lookY = 0;
    // FRAME-RATE-INDEPENDENT smoothing. This was `Math.min(1, dt * 19)`, the linear
    // approximation of an exponential decay, and it fell apart exactly where it was
    // needed most: `dt` is capped at 1/20, so on a phone at 20fps the term reached 0.95
    // and the ENTIRE buffered swipe was dumped into one frame. Smoothing therefore
    // switched itself off as the device got slower, which is why aiming felt stepped on
    // Android and fine on desktop — 0.32 of the buffer per frame at 60fps against 0.95 at
    // 20fps.
    //
    // `1 - exp(-dt * rate)` is the real thing: the buffer's half-life is now a fixed
    // amount of REAL TIME, so 20fps and 60fps smooth identically. Total rotation for a
    // given swipe is unchanged — exponential decay only spreads it, so sensitivity feels
    // the same and only the delivery is smoother.
    const ease = 1 - Math.exp(-dt * SMOOTH_RATE[aim.smoothing]);
    const tx = lookAccum.current.x * ease, ty = lookAccum.current.y * ease;
    lookAccum.current.x -= tx; lookAccum.current.y -= ty;
    // A real manual look this frame (drag or mouse) drops any lock-on so you aim freely.
    // Measured on the RAW finger travel, not the eased output: the eased value is now
    // smaller per frame (that is the fix above working), and testing the smoothed number
    // against a fixed threshold would have quietly made lock-on harder to break by
    // dragging — worst on the slow devices this is all for.
    //
    // Touch counts TOTAL finger travel since the lock was taken, not travel per frame:
    // per-frame, a slow precise drag (under 1.5px a frame) never broke the lock, and
    // the lock kept dragging the view back onto its target against your finger.
    if (lockTarget.current == null) lockDrag.current = 0;
    else lockDrag.current += Math.hypot(rawTouchX, rawTouchY);
    const manualLook = Math.abs(mouseDX.current) > 0.5 || Math.abs(mouseDY.current) > 0.5
      || lockDrag.current > LOCK_BREAK_PX;
    // The player's multiplier scales mouse and touch together — whichever they use is
    // the one they are tuning, and a device is effectively one or the other.
    const sens = adsMult * aim.look;
    const invY = aim.invertY ? -1 : 1;
    const yaw0 = yaw.current, pitch0 = pitch.current;
    yaw.current -= (mouseDX.current * LOOK_SENS + tx * TOUCH_LOOK_SENS) * sens;
    pitch.current -= (mouseDY.current * LOOK_SENS + ty * TOUCH_LOOK_SENS) * sens * invY;
    mouseDX.current = 0; mouseDY.current = 0;
    const keyStep = KEY_LOOK * adsMult * dt;
    if (held('ArrowLeft')) yaw.current += keyStep;
    if (held('ArrowRight')) yaw.current -= keyStep;
    if (held('ArrowUp')) pitch.current += keyStep * invY;
    if (held('ArrowDown')) pitch.current -= keyStep * invY;
    // What the player's own look did this frame — aim assist never pulls against it.
    const inYaw = yaw.current - yaw0, inPitch = pitch.current - pitch0;

    // ── Assisted targeting: hard lock-on + tap-to-target ──
    // Point-and-tap for people who can't flick-aim. A Target button locks the nearest
    // enemy (tap again to cycle); tapping an enemy locks that one. While locked we steer
    // firmly onto them and draw a reticle. Manual look always drops the lock (above).
    {
      const cam = frame.camera;
      const vw = frame.size.width, vh = frame.size.height;
      const eyeY = feetVis.current + THREE.MathUtils.lerp(EYE_STAND, EYE_CROUCH, crouchCur.current);
      const px = pos.current.x, pz = pos.current.z;

      const project = (ex: number, ez: number): { x: number; y: number } | null => {
        lockVec.set(ex, 1.15, ez).project(cam);
        if (lockVec.z > 1) return null; // behind the camera
        return { x: (lockVec.x * 0.5 + 0.5) * vw, y: (-lockVec.y * 0.5 + 0.5) * vh };
      };

      // Living, on-screen, in-range enemies you're allowed to lock.
      const lockable = () => {
        const out: { id: number; sx: number; sy: number; d: number }[] = [];
        for (const e of sim.getEnemies()) {
          if (!e.alive || !e.active) continue;
          const dh = Math.hypot(e.x - px, e.z - pz);
          if (dh < 1.2 || dh > 45) continue;
          const sp = project(e.x, e.z);
          if (!sp || sp.x < 0 || sp.x > vw || sp.y < 0 || sp.y > vh) continue;
          out.push({ id: e.id, sx: sp.x, sy: sp.y, d: dh });
        }
        return out;
      };

      if (manualLook) lockTarget.current = null;

      // Tap-to-target: lock the enemy nearest the tapped point (generous radius).
      if (ct.tapAimX != null && ct.tapAimY != null) {
        let best: number | null = null, bestD2 = 90 * 90; // ~90px acquisition radius
        for (const c of lockable()) {
          const d2 = (c.sx - ct.tapAimX) ** 2 + (c.sy - ct.tapAimY) ** 2;
          if (d2 < bestD2) { bestD2 = d2; best = c.id; }
        }
        if (best != null) lockTarget.current = best;
        ct.tapAimX = null; ct.tapAimY = null;
      }

      // Target button: acquire nearest, or cycle to the next-nearest if already locked.
      // Always answer the press: a ping + reticle pop when a target is found, a dry
      // click when nothing's lockable — so the button never feels dead.
      if (ct.lockCycle) {
        ct.lockCycle = false;
        const cands = lockable().sort((a, b) => a.d - b.d);
        if (cands.length) {
          const i = lockTarget.current == null ? -1 : cands.findIndex((c) => c.id === lockTarget.current);
          lockTarget.current = cands[(i + 1) % cands.length].id;
          lockPulse.current = 1;
          audio.hitmarker(false); // acquisition ping
        } else {
          audio.empty();          // nothing to lock — a dry click
        }
      }
      if (lockPulse.current > 0) lockPulse.current = Math.max(0, lockPulse.current - dt * 4);

      // Steer firmly onto the locked enemy; drop the lock if it died or vanished.
      let reticleShown = false;
      if (lockTarget.current != null) {
        const e = sim.getEnemies().find((en) => en.id === lockTarget.current);
        if (!e || !e.alive) {
          lockTarget.current = null;
        } else {
          const dx = e.x - px, dz = e.z - pz, dyC = 1.15 - eyeY, dh = Math.hypot(dx, dz);
          const kk = Math.min(1, dt * 14); // firm, near-instant, but eased (no teleport snap)
          yaw.current += angleDiff(Math.atan2(-dx, -dz), yaw.current) * kk;
          pitch.current += (Math.atan2(dyC, dh) - pitch.current) * kk;
          const sp = project(e.x, e.z);
          if (sp && hud.current.lockReticle) {
            const pop = 1 + lockPulse.current * 0.7; // brief pop on acquire
            hud.current.lockReticle.style.transform = `translate(${sp.x}px, ${sp.y}px) translate(-50%, -50%) scale(${pop.toFixed(3)})`;
            hud.current.lockReticle.style.opacity = '1';
            reticleShown = true;
          }
        }
      }
      if (!reticleShown && hud.current.lockReticle) hud.current.lockReticle.style.opacity = '0';
    }

    // ── Mobile aim assist ──
    // On a phone you can't flick-aim, so while engaging (firing or aiming) we
    // gently magnetise the crosshair to the nearest ON-SCREEN, UNOCCLUDED enemy.
    // You still choose who by pointing roughly at them; the assist does the fine
    // targeting. Desktop keeps raw mouse aim (skill decides the hit). Skipped while a
    // hard lock is active — the lock already owns the aim.
    if (lowSpec && lockTarget.current == null && (ct.fire || adsCur.current > 0.35)) {
      const eyeApprox = feetVis.current + THREE.MathUtils.lerp(EYE_STAND, EYE_CROUCH, crouchCur.current);
      const px = pos.current.x, pz = pos.current.z;
      let bestDiff = Infinity;
      let tYaw = 0, tPitch = 0, found = false;
      for (const e of sim.getEnemies()) {
        if (!e.alive || !e.active) continue;
        const dx = e.x - px, dz = e.z - pz, dyC = 1.15 - eyeApprox;
        const dh = Math.hypot(dx, dz);
        if (dh < 1.2 || dh > 42) continue;
        const len = Math.hypot(dx, dyC, dz);
        const dir: Vec3 = [dx / len, dyC / len, dz / len];
        const from: Vec3 = [px, eyeApprox, pz];
        let occluded = false;
        for (const c of along(from, dir, len)) {
          const tc = rayAABB(from, dir, aabbOfCover(c));
          if (tc !== null && tc < len - 0.5) { occluded = true; break; }
        }
        if (occluded) continue;
        const wantYaw = Math.atan2(-dx, -dz);
        const wantPitch = Math.atan2(dyC, dh);
        const diff = Math.hypot(angleDiff(wantYaw, yaw.current), wantPitch - pitch.current);
        if (diff < bestDiff) { bestDiff = diff; tYaw = wantYaw; tPitch = wantPitch; found = true; }
      }
      if (found) {
        // A gentle, capped pull onto someone you're already nearly on, and never
        // against your finger (see input/aimAssist for what this replaced).
        const [py, pp] = assistPull(angleDiff(tYaw, yaw.current), tPitch - pitch.current, inYaw, inPitch, dt, !!ct.fire);
        yaw.current += py;
        pitch.current += pp;
      }
    }

    pitch.current = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch.current));

    // ── Movement (camera-relative on the ground plane; keyboard + touch stick) ──
    // Auto-run ends with the run (death) and never carries into a respawn.
    if (!sim.playerAlive) { ct.runLock = false; ct.sprint = false; sprintKey.current = false; }
    // Free-for-all: the dead wait for the drop, they don't walk.
    const ffaDead = !!ffa && !sim.playerAlive;
    const mf = ffaDead ? 0 : ct.runLock ? 1 : Math.max(-1, Math.min(1, (held('KeyW') ? 1 : 0) - (held('KeyS') ? 1 : 0) + ct.moveY));
    const ms = ffaDead ? 0 : Math.max(-1, Math.min(1, (held('KeyD') ? 1 : 0) - (held('KeyA') ? 1 : 0) + ct.moveX));
    const moving = Math.abs(mf) > 0.02 || Math.abs(ms) > 0.02;
    // Sprint: asked for (double-tap W, stick at its rim, or auto-run), heading mostly
    // forward, and not doing anything a sprint can't: aiming, crouching or shooting.
    // Shooting just drops you to a walk; auto-run picks the sprint back up after.
    const shooting = held('Space') || mouseBtn.current.has(0) || ct.fire;
    const sprintWant = (sprintKey.current || ct.sprint || ct.runLock)
      && mf > 0.5 && Math.abs(ms) < mf && adsWant === 0 && crouchWant === 0 && !shooting && !nadeAiming.current ? 1 : 0;
    // Quick to stop (so a shot is never late), a touch slower to wind up.
    sprintCur.current += (sprintWant - sprintCur.current) * Math.min(1, dt * (sprintWant ? 6 : 14));
    // The gun's weight sets your pace: a pistol keeps you quick, an LMG slows you.
    let speed = WALK * gunHandling(sim.gun).moveMult * (1 - 0.45 * adsCur.current) * (1 - (1 - CROUCH_MOVE) * crouchCur.current)
      * (1 + (SPRINT_MULT - 1) * sprintCur.current);
    if (adsCur.current > 0.5) speed = Math.min(speed, WALK * ADS_MOVE);
    const sinY = Math.sin(yaw.current), cosY = Math.cos(yaw.current);
    const [dx, dz] = localToWorldXZ(yaw.current, mf, ms);
    const js = jumpState.current;
    // Mid-climb the climb owns the body (fps/jump): no steering until you're up.
    const climbing = !!js.mantle;
    let nx = pos.current.x + (climbing ? 0 : dx * speed * dt);
    let nz = pos.current.z + (climbing ? 0 : dz * speed * dt);
    // Only what stands taller than your feet (plus a step) is a wall: on top of a
    // crate you walk across it and off its edge (see fps/jump).
    const local = near(pos.current.x, pos.current.z, 3);
    const solid = solidBoxesFor(js.feetY, local);
    if (!climbing) ({ x: nx, z: nz } = clampAndSlide(pos.current.x, pos.current.z, nx, nz, solid));
    pos.current.x = nx; pos.current.z = nz;
    {
      const jumpPress = (wantJump.current || ct.jump) && sim.playerAlive;
      wantJump.current = false; ct.jump = false;
      const jr = stepJump(js, dt, nx, nz, local, jumpPress, moving);
      if (jr.pos) { pos.current.x = jr.pos.x; pos.current.z = jr.pos.z; }
      const under = () => surfaceMap.at(pos.current.x, pos.current.z, js.feetY);
      if (jr.jumped) audio.footstep(0.16, under());
      if (jr.mantled) audio.footstep(0.16, under()); // boots scuffing the face as you catch it
      if (jr.landed || jr.climbed) {
        audio.footstep(0.16, under());
        // Landing weight: the view dips and nods, harder the faster you came down.
        const hard = jr.climbed ? 0.6 : jr.fallSpeed;
        landDip.current = Math.min(0.14, hard * 0.018);
        landNod.current = Math.min(0.05, hard * 0.007);
        if (jr.fallSpeed > 3) impactFx.scuff([pos.current.x, js.feetY, pos.current.z], 1.1);
      }
      // The camera follows the feet exactly in the air and through a climb (both
      // are already smooth curves) and eases only a step up onto a kerb.
      const gap = js.feetY - feetVis.current;
      feetVis.current = !js.grounded || jr.climbed ? js.feetY
        : Math.abs(gap) < 0.002 ? js.feetY
        : feetVis.current + gap * (1 - Math.exp(-dt * 18));
      landDip.current = Math.max(0, landDip.current - dt * 0.9);
      landNod.current *= Math.exp(-dt * 9);
      climbP.current = js.mantle ? js.mantle.t / js.mantle.dur : 0;
      // Weapon inertia: it trails the body — sinks on the way up, floats on the way
      // down — then settles. Clamped so a long fall can't push it off screen.
      const vmTarget = js.grounded || js.mantle ? 0 : Math.max(-0.045, Math.min(0.04, -js.vy * 0.0065));
      vmAirY.current += (vmTarget - vmAirY.current) * (1 - Math.exp(-dt * 14));
      airAmt.current = js.grounded || js.mantle ? 0 : 1;
    }
    if (moving) bobPhase.current += dt * (adsCur.current > 0.5 ? 6 : 9) * (1 + 0.45 * sprintCur.current);
    if (moving && sim.time - footstepAt.current > (adsCur.current > 0.5 ? 0.62 : 0.42 - 0.13 * sprintCur.current)) {
      // Heavier when running, softer creeping in a crouch.
      audio.footstep((0.15 + 0.07 * sprintCur.current) * (1 - 0.45 * crouchCur.current), surfaceMap.at(pos.current.x, pos.current.z, js.feetY));
      footstepAt.current = sim.time;
      // Your own boot lifting the ash. Behind and below the eye, so it puffs out
      // around your feet at the edge of frame instead of in the middle of your view.
      impactFx.scuff([nx, 0, nz], 0.85);
    }

    // ── Drive the camera ──
    // Bodycam handheld drift — the signature of the look. Aiming down sights
    // steadies the hands, so precision is never fighting the camera.
    swayT.current += dt * (moving ? 6.2 : 1.5);
    const swayAmt = (moving ? 1 : 0.38) * (1 - adsCur.current * 0.85);
    const swayPitch = Math.sin(swayT.current * 1.07) * 0.0045 * swayAmt;
    const swayYaw = Math.sin(swayT.current * 0.63) * 0.0038 * swayAmt;
    const swayRoll = Math.sin(swayT.current * 0.51) * 0.0075 * swayAmt;

    const eyeY = feetVis.current - landDip.current + THREE.MathUtils.lerp(EYE_STAND, EYE_CROUCH, crouchCur.current)
      + Math.sin(swayT.current * 2.1) * 0.011 * swayAmt;
    const lean = leanCur.current;
    const cam = camera as THREE.PerspectiveCamera;
    // Lateral lean offset. Peeking must never push the camera into geometry —
    // shorten the lean until the head is clear (0 = fully blocked, don't lean).
    let leanX = lean * 0.45;
    for (let t = 1; t > 0.001; t -= 0.2) {
      const lx = leanX * t;
      if (!blocked(pos.current.x + cosY * lx, pos.current.z - sinY * lx, 0.12, solid)) { leanX = lx; break; }
      if (t - 0.2 <= 0.001) leanX = 0;
    }
    cam.position.set(
      pos.current.x + cosY * leanX + shoveX.current,
      eyeY,
      pos.current.z - sinY * leanX + shoveZ.current,
    );
    const sh = shake.current;
    // Climbing: the view tips down toward your hands on the ledge and rolls a
    // touch with the effort, then comes back up as you stand. Landing: a nod.
    const climbArc = Math.sin(Math.PI * climbP.current);
    cam.rotation.set(
      pitch.current + recoilP.current + swayPitch + staggerP.current + (Math.random() - 0.5) * sh * 0.5
        - climbArc * 0.2 - landNod.current,
      yaw.current + recoilY.current + swayYaw + staggerY.current + (Math.random() - 0.5) * sh * 0.5,
      -lean * 0.14 + swayRoll + (Math.random() - 0.5) * sh + climbArc * 0.05,
      'YXZ',
    );
    const adsFov = THREE.MathUtils.lerp(55, 42, adsCur.current);
    if (Math.abs(cam.fov - adsFov) > 0.05) { cam.fov = adsFov; cam.updateProjectionMatrix(); }
    // The camera is at the EYE right now. Remember it: shots, co-op reports, the
    // flashlight and the viewmodel all come from the eye in BOTH views.
    eyeV.copy(cam.position);
    const tpp = ct.view === 'third';
    if (tpp) {
      // Over the shoulder: back along the view, out to the right, pulled in short
      // of any wall. Snaps IN instantly (never clip), eases back OUT (no popping).
      cam.updateMatrixWorld();
      cam.getWorldDirection(fwd);
      const eyeA: Vec3 = [eyeV.x, eyeV.y, eyeV.z];
      // Under a roof the roof is the limit: the camera stays in the room with you and
      // comes in closer; out in the open it eases back to its full distance.
      const ceiling = mission.structures ? ceilingOver(mission.structures, eyeV.x, eyeV.z, eyeV.y) : null;
      indoorK.current += ((ceiling !== null ? 1 : 0) - indoorK.current) * Math.min(1, dt * 5);
      if (ceiling !== null) lastCeiling.current = ceiling;
      const room = indoorK.current > 0.01 ? { ceiling: ceiling ?? (indoorK.current > 0.5 ? lastCeiling.current : null), pull: indoorK.current } : undefined;
      const placed = placeCamera(eyeA, [fwd.x, fwd.y, fwd.z], [cosY, 0, -sinY], adsCur.current, near(eyeV.x, eyeV.z, 4), room);
      const d = camDist.current > placed.dist ? placed.dist : Math.min(placed.dist, camDist.current + dt * 6);
      camDist.current = d;
      const k = placed.dist > 1e-6 ? d / placed.dist : 0;
      cam.position.set(
        eyeV.x + (placed.pos[0] - eyeV.x) * k,
        eyeV.y + (placed.pos[1] - eyeV.y) * k,
        eyeV.z + (placed.pos[2] - eyeV.z) * k,
      );
    } else {
      camDist.current = 0;
    }
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert(); // for threat-arrow projection
    audio.setListener(pos.current.x, pos.current.z, yaw.current); // camera is the listener

    // ── Recoil recovery + damage-flash decay ──
    // Each gun settles at its own rate: a pistol snaps back, a shotgun rolls back.
    const recover = GUN_FEEL[sim.gun.id]?.recoil.recover ?? RECOIL_RECOVER;
    recoilP.current += (0 - recoilP.current) * Math.min(1, dt * recover);
    recoilY.current += (0 - recoilY.current) * Math.min(1, dt * recover);
    vmKick.current *= Math.exp(-dt * 13);
    vmRollKick.current *= Math.exp(-dt * 11);
    vignetteHit.current = Math.max(0, vignetteHit.current - dt * 2.5);
    bossFlash.current = Math.max(0, bossFlash.current - dt * 1.5);

    // Getting-shot stagger recovers to FULLY STABLE within a moment. The snap-to-
    // zero matters: exponential decay never quite reaches 0, and any leftover
    // `shake` jitters the view forever ("stagger through the whole game").
    const settle = (v: number) => {
      const n = v + (0 - v) * Math.min(1, dt * 7);
      return Math.abs(n) < 0.0006 ? 0 : n;
    };
    staggerP.current = settle(staggerP.current);
    staggerY.current = settle(staggerY.current);
    shake.current = settle(shake.current);
    shoveX.current = settle(shoveX.current);
    shoveZ.current = settle(shoveZ.current);

    // Open field: the sun's ±22 m shadow box would leave most of the map unshadowed,
    // so it rides along with the player (same texel-snapped step as endless).
    if (isField && sunRef.current && sunTargetRef.current) {
      const sx = Math.round(pos.current.x / ENDLESS_SHADOW_TEXEL) * ENDLESS_SHADOW_TEXEL;
      const sz = Math.round(pos.current.z / ENDLESS_SHADOW_TEXEL) * ENDLESS_SHADOW_TEXEL;
      if (sunTargetRef.current.position.x !== sx || sunTargetRef.current.position.z !== sz) {
        sunTargetRef.current.position.set(sx, 0, sz);
        sunTargetRef.current.updateMatrixWorld();
        sunRef.current.position.set(sx + 9, 16, sz + 10);
        sunRef.current.updateMatrixWorld();
      }
    }

    // ── Viewmodel transform (locked to view + sway/bob/recoil + per-weapon framing) ──
    const activeId = sim.gun.id;
    const view = WEAPON_VIEW[activeId] ?? WEAPON_VIEW.assault_rifle;
    // Show only the weapon you're holding; repoint the muzzle to it.
    for (const id of CARRIED) { const m = gunMeshes[id]; if (m) m.visible = id === activeId; }
    // Same fallback as the initial muzzle: this runs every frame, so an unmapped
    // weapon here would throw sixty times a second.
    const activeMesh = gunMeshes[activeId] ?? startMesh;
    muzzleRef.current = activeMesh.getObjectByName('muzzle') ?? activeMesh;
    /**
     * Hands are for the HIP pose only.
     *
     * The ADS framing (see VIEWMODEL_ADS) keeps the weapon at hip depth and only
     * lifts it toward centre, so the grip — and therefore the firing hand — ends up
     * in the middle of the sight picture. Compared against the same frame with hands
     * off, the hand was covering the thing you are aiming at. The alternative is to
     * retune the ADS pose to make room, and that pose is a deliberate feel decision
     * with its own reasoning; quietly rewriting it to suit a new prop would be the
     * wrong trade. So the hands tuck away as the weapon comes up, which is both what
     * the sights need and roughly what actually happens to your view of them.
     */
    const handsGroup = activeMesh.getObjectByName('hands');
    if (handsGroup) handsGroup.visible = adsCur.current < 0.45;
    // Matches the sim's raise time for THIS gun: it's fully up the moment it can fire.
    swapRaise.current = Math.max(0, swapRaise.current - dt / gunHandling(sim.gun).swapTime);
    const vm = vmRef.current;
    // While the weapon is on the deck it must not also be in your hands.
    if (vm) vm.visible = !dropPhysics.current.active && !tpp;
    if (vm) {
      const local = tmp.copy(VIEWMODEL_HIP).lerp(VIEWMODEL_ADS, adsCur.current);
      local.z += view.z; local.y += view.y;                 // where this weapon sits
      // bob: a gentle walk figure-8 on the viewmodel when moving
      local.x += Math.sin(bobPhase.current) * BOB * (moving ? 1 : 0);
      local.y += Math.abs(Math.cos(bobPhase.current)) * BOB * (moving ? 1 : 0);
      local.y -= swapRaise.current * swapRaise.current * 0.22; // dips in from below, easing out as it settles
      local.y += vmAirY.current;                            // trails the body in the air
      // Hands are busy on the ledge: the weapon drops away and swings aside mid-climb.
      const climbW = Math.sin(Math.PI * climbP.current);
      local.y -= climbW * 0.2; local.x += climbW * 0.07;
      local.z += recoilP.current * 2.2; // kick back toward the camera on fire
      // WALL PULLBACK: retract the viewmodel toward the eye when a wall is close ahead,
      // so the barrel can't poke through geometry when you press up against it. Cast the
      // camera's forward ray at the colliders; the nearer the wall, the further back the
      // gun is pulled (never fully collapsed, so it doesn't pop out of view).
      cam.getWorldDirection(fwd);
      const gco: Vec3 = [eyeV.x, eyeV.y, eyeV.z];
      const gcd: Vec3 = [fwd.x, fwd.y, fwd.z];
      let wallAhead = Infinity;
      for (const c of along(gco, gcd, 3)) {
        const tc = rayAABB(gco, gcd, aabbOfCover(c));
        if (tc !== null && tc < wallAhead) wallAhead = tc;
      }
      const GUN_CLEAR = 1.1; // begin retracting when a wall is within this many metres
      if (wallAhead < GUN_CLEAR) {
        const k = Math.max(0.12, wallAhead / GUN_CLEAR);
        local.z *= k;                 // barrel drawn back toward the eye
        local.y -= (1 - k) * 0.06;    // and dipped a touch, like lowering the weapon
      }
      // Placed off the EYE, not the camera: in third person the (hidden) viewmodel
      // still has to sit where the soldier's gun is, because its muzzle is where
      // the first-person tracers, flash and laser come from.
      vm.position.copy(local.applyQuaternion(cam.quaternion).add(eyeV));
      vm.quaternion.copy(cam.quaternion);
      vm.rotateX(-recoilP.current * 1.6 - vmKick.current);
      vm.rotateZ(vmRollKick.current);
      // The working parts: pump racked back and forward, a revolver's cylinder
      // indexing and hammer cocking, a bolt gun tipped as the bolt is worked.
      const ac = action.current;
      if (ac) {
        const timing = ACTION_TIMING[ac.kind] ?? ACTION_TIMING.auto;
        const t = (sim.time - ac.at) / timing.dur;
        const mesh = gunMeshes[ac.gun];
        if (t >= 0 && !ac.ejected && (ac.kind === 'pump' || ac.kind === 'bolt')) {
          // The case comes out as the action opens.
          ejectCasing(GUN_FEEL[ac.gun]?.casing ?? 'rifle');
          ac.ejected = true;
          audio.action(ac.kind);
        } else if (t >= 0 && !ac.ejected) {
          ac.ejected = true;
          if (ac.kind === 'cylinder' || ac.kind === 'energy') audio.action(ac.kind);
        }
        const k = Math.max(0, Math.min(1, t));
        const arc = Math.sin(Math.PI * k);
        if (ac.kind === 'pump') {
          const pump = mesh?.getObjectByName('pump');
          if (pump) {
            if (pump.userData.baseZ === undefined) pump.userData.baseZ = pump.position.z;
            pump.position.z = pump.userData.baseZ - 0.075 * arc;
          }
          vm.rotateZ(-0.09 * arc);          // the gun cants as you rack it
          vm.translateY(-0.012 * arc);
        } else if (ac.kind === 'bolt') {
          vm.rotateZ(0.14 * arc);           // tipped to work the bolt
          vm.translateX(0.01 * arc);
        } else if (ac.kind === 'cylinder') {
          const cyl = mesh?.getObjectByName('cylinder');
          if (cyl) {
            if (cyl.userData.baseRot === undefined) cyl.userData.baseRot = cyl.rotation.z;
            if (t >= 1 && !cyl.userData.indexed) { cyl.userData.baseRot += Math.PI / 3; cyl.userData.indexed = true; }
            cyl.rotation.z = cyl.userData.baseRot + (t < 1 ? (Math.PI / 3) * k : 0);
          }
          const hammer = mesh?.getObjectByName('hammer');
          if (hammer) hammer.rotation.x = -0.5 * (1 - k);   // fell on the shot, re-cocks
        }
        if (t >= 1) {
          if (ac.kind === 'cylinder') { const cyl = mesh?.getObjectByName('cylinder'); if (cyl) cyl.userData.indexed = false; }
          action.current = null;
        }
      }
      vm.updateMatrixWorld();
    }

    // ── Third person: your soldier's body, its muzzle, and where the crosshair is ──
    const selfG = selfRef.current;
    const selfAlive = sim.snapshot().playerAlive;
    if (selfG) {
      selfG.visible = tpp && !dropPhysics.current.active;
      if (tpp) {
        selfG.position.set(pos.current.x, feetVis.current, pos.current.z);
        // The rig faces +Z at rotation 0; the camera looks down -Z at yaw 0.
        selfG.rotation.set(0, yaw.current + Math.PI, 0);
        const rig = selfRig.current;
        if (rig) {
          // In the air the legs stop running (the tuck is the jump); climbing has its own pose.
          const inAir = airAmt.current > 0 || climbP.current > 0;
          selfMoveDir.current = driveOperatorLocomotion(rig, {
            alive: selfAlive, fwd: moving && !inAir ? mf : 0, right: moving && !inAir ? ms : 0, speed,
            crouch: crouchCur.current, ads: adsCur.current > 0.5,
          }, selfMoveDir.current);
          rig.setAir(selfAlive ? airAmt.current : 0, selfAlive && climbP.current > 0 ? 1 : 0);
        }
        // Tracers, flash and laser come out of the rifle you can see.
        const bodyMuzzle = selfG.getObjectByName('muzzle');
        if (bodyMuzzle) muzzleRef.current = bodyMuzzle;
      }
    }
    // The point under the crosshair (third person) — shots leave the EYE toward it.
    cam.getWorldDirection(fwd);
    let shotDir: Vec3 = [fwd.x, fwd.y, fwd.z];
    {
      const enemies = sim.getEnemies().map((e) => ({ x: e.x, z: e.z, alive: e.alive }));
      if (tpp) {
        const hit = aimPointInfo([cam.position.x, cam.position.y, cam.position.z], shotDir, [eyeV.x, eyeV.y, eyeV.z], along([cam.position.x, cam.position.y, cam.position.z], shotDir, 85), enemies);
        aimPt.set(hit.point[0], hit.point[1], hit.point[2]);
        shotDir = aimDirFromEye([eyeV.x, eyeV.y, eyeV.z], hit.point, shotDir);
        aimingAtEnemy.current = hit.hitEnemy;
      } else {
        // First person: the crosshair ray starts at the eye, same point the shot fires from.
        const hit = aimPointInfo([eyeV.x, eyeV.y, eyeV.z], shotDir, [eyeV.x, eyeV.y, eyeV.z], along([eyeV.x, eyeV.y, eyeV.z], shotDir, 85), enemies);
        aimingAtEnemy.current = hit.hitEnemy;
      }
    }
    // Your soldier's rifle points where the shot will actually go (+Z = barrel),
    // up and down included. Dead: let go of it and fall with the clip.
    if (tpp && selfRig.current) {
      if (selfAlive) {
        aimOperatorAlong(selfRig.current, tmp.set(shotDir[0], shotDir[1], shotDir[2]));
      } else selfRig.current.setAim(null);
    }

    // ── Attachments: night vision, optic zoom, flashlight, laser ──
    cam.getWorldDirection(fwd);
    // NVG lifts the exposure (and the HUD tints green) so the dark reads — unless
    // this op is a BLACKOUT (NVG jammed), where the dark is the whole point.
    nvgAmt.current += (((sim.hasAttachment('nvg') && !blackout) ? 1 : 0) - nvgAmt.current) * Math.min(1, dt * 8);
    gl.toneMappingExposure = 1.32 + nvgAmt.current * 1.7; // brighter base; NVG lifts further
    // Optic deepens the ADS zoom (narrower FOV); no optic = a gentler aim zoom.
    // A sprint widens the view a little, which sells the speed more than the number does.
    const fovTarget = THREE.MathUtils.lerp(55 + 6 * sprintCur.current, sim.hasAttachment('optic') ? 30 : 45, adsCur.current);
    if (Math.abs(cam.fov - fovTarget) > 0.02) { cam.fov = fovTarget; cam.updateProjectionMatrix(); }
    // Flashlight: a forward cone from the muzzle line.
    flashLight.intensity += ((sim.hasAttachment('light') ? 7 : 0) - flashLight.intensity) * Math.min(1, dt * 10);
    flashLight.position.copy(eyeV);
    flashLight.target.position.copy(tmp.copy(eyeV).addScaledVector(fwd, 10));
    flashLight.target.updateMatrixWorld();
    // Laser: a red line from the barrel to the first thing the aim ray meets.
    if (sim.hasAttachment('laser')) {
      const mp = muzzleRef.current.getWorldPosition(tmp);
      const o: Vec3 = [mp.x, mp.y, mp.z];
      // Third person: from the visible muzzle to the point under the crosshair.
      let d: Vec3 = [fwd.x, fwd.y, fwd.z];
      if (tpp) { tmp2.copy(aimPt).sub(mp); if (tmp2.lengthSq() > 1e-4) { tmp2.normalize(); d = [tmp2.x, tmp2.y, tmp2.z]; } }
      let t = 50;
      for (const c of along(o, d, 50)) { const tc = rayAABB(o, d, aabbOfCover(c)); if (tc !== null && tc < t) t = tc; }
      if (d[1] < -1e-3) { const tf = -mp.y / d[1]; if (tf > 0 && tf < t) t = tf; } // floor
      tmp2.copy(mp).add(tmp.set(d[0], d[1], d[2]).multiplyScalar(t));
      const pa = laserLine.geometry.attributes.position as THREE.BufferAttribute;
      pa.setXYZ(0, mp.x, mp.y, mp.z); pa.setXYZ(1, tmp2.x, tmp2.y, tmp2.z); pa.needsUpdate = true;
      laserDot.position.copy(tmp2);
      laserLine.visible = true; laserDot.visible = true;
    } else { laserLine.visible = false; laserDot.visible = false; }

    // ── Fire input → sim ──
    if (ct.reload) { wantReload.current = true; ct.reload = false; }
    if (cycleFireMode.current || ct.fireMode) {
      cycleFireMode.current = false; ct.fireMode = false;
      sim.cycleFireMode();
      audio.reloadEnd(); // a crisp mechanical click on the selector
    }
    if (wantSlot.current !== null) { sim.switchGun(wantSlot.current); wantSlot.current = null; }
    // Dock card tapped: the other weapon → switch to it; the one in your hands → reload.
    if (ct.slotTap !== null) {
      if (ct.slotTap === sim.activeSlot) sim.startReload(); else sim.switchGun(ct.slotTap);
      ct.slotTap = null;
    }
    if (wantSwap.current || ct.swap) { wantSwap.current = false; ct.swap = false; sim.nextWeapon(); }
    if (wantToggle.current) { sim.toggleAttachment(wantToggle.current); wantToggle.current = null; }
    if (ct.toggle.length) { for (const a of ct.toggle) sim.toggleAttachment(a); ct.toggle = []; }
    cam.getWorldDirection(fwd);
    // ── Grenade: hold to aim, release to throw ──
    // While G / the GRENADE button is held the arc and the blast ring show where it
    // will go off, and looking around steers it. Releasing throws; nothing leaves
    // the hand before that.
    const nadeHeld = kitEnabled && (held('KeyG') || ct.nadeHold) && sim.playerAlive && sim.grenades > 0 && !jumpState.current.mantle;
    const nadeRaw: Vec3 = tpp ? shotDir : [fwd.x, fwd.y, fwd.z];
    const nadeLen = Math.hypot(nadeRaw[0], nadeRaw[1], nadeRaw[2]) || 1;
    const nadeDir: Vec3 = [nadeRaw[0] / nadeLen, nadeRaw[1] / nadeLen, nadeRaw[2] / nadeLen];
    const nadeEye: Vec3 = [eyeV.x, eyeV.y, eyeV.z];
    if (nadeHeld) aimGuide.current?.show(nadeEye, nadeDir, sim.getCover());
    else if (nadeAiming.current) aimGuide.current?.hide();
    const nadeRelease = nadeAiming.current && !nadeHeld;
    nadeAiming.current = nadeHeld;
    const input: FpsInput = {
      // Hands on a ledge can't fire.
      firing: (held('Space') || mouseBtn.current.has(0) || ct.fire) && !jumpState.current.mantle && !ffaDead,
      wantReload: wantReload.current,
      // Always from the EYE. In first person that IS the camera; in third person
      // the camera is behind you, and firing from it would let you shoot from a
      // spot your soldier cannot see from.
      origin: [eyeV.x, eyeV.y, eyeV.z] as Vec3,
      // A grenade leaves along the same line its arc was drawn from.
      dir: nadeRelease ? nadeDir : tpp ? shotDir : [fwd.x, fwd.y, fwd.z] as Vec3,
      adsFactor: adsCur.current,
      moving,
      crouched: crouchCur.current > 0.5,
      airborne: !jumpState.current.grounded,
      wantGrenade: kitEnabled && (nadeRelease || wantGrenade.current || ct.grenade) && !jumpState.current.mantle,
      wantPlate: kitEnabled && (wantPlate.current || ct.plate),
    };
    // Free-for-all: the plate key (H) uses a medkit instead.
    const ffaMedkit = !!ffa && (wantPlate.current || ct.plate);
    wantReload.current = false;
    wantGrenade.current = false; ct.grenade = false;
    wantPlate.current = false; ct.plate = false;

    if (ffa) ffaBeforeStep(input, ffaMedkit);

    // ── Co-op Endless (party mode) ──
    if (coop?.isHost) {
      // Register every teammate as a live AI target BEFORE stepping the sim,
      // so this frame's updateEnemies pass already sees them — see
      // FpsSim.ts's setCombatant/pickTarget. Also resolves their fire
      // intent directly against the host's enemy pool, gated to a fixed
      // cadence PER TEAMMATE (FpsSim.resolveRemoteShot itself has no
      // ammo/fire-rate gate — see its own doc — so this is the one place
      // that has to exist, or a held trigger would fire every frame).
      for (const [wallet, peer] of coop.latestPeerInputs?.current ?? []) {
        sim.setCombatant(wallet, peer.x, peer.z, peer.y);
        if (peer.firing) {
          const nextAt = teammateNextShotAt.current.get(wallet) ?? 0;
          if (sim.time >= nextAt) {
            teammateNextShotAt.current.set(wallet, sim.time + TEAMMATE_FIRE_INTERVAL);
            sim.resolveRemoteShot(wallet, [peer.x, peer.y, peer.z], [peer.dirX, peer.dirY, peer.dirZ], TEAMMATE_SPREAD);
          }
        }
      }
    } else if (coop && !coop.isHost) {
      // Report this frame's real position/aim to the host — the host's sim
      // is the only one that ever gets real enemies (see the endless flow
      // below), so this is what lets it target/render this player at all.
      // A fresh trigger pull always sends immediately, bypassing the
      // throttle: the host only ever sees "firing" on a report it actually
      // receives, so a tap-fire shorter than COOP_INPUT_INTERVAL would
      // otherwise fall entirely inside one gap and never reach the host.
      const firingEdge = input.firing && !lastSentFiring.current;
      if (firingEdge || sim.time - lastCoopInputAt.current >= COOP_INPUT_INTERVAL) {
        lastCoopInputAt.current = sim.time;
        lastSentFiring.current = input.firing;
        coop.sendRemoteInput?.({
          x: eyeV.x, y: eyeV.y, z: eyeV.z,
          dirX: fwd.x, dirY: fwd.y, dirZ: fwd.z,
          firing: input.firing,
          crouch: crouchCur.current,
        });
      }
    }

    sim.step(dt, input);

    // ── Consume events → VFX / HUD ──
    const now = sim.time;
    for (const ev of sim.drain()) {
      if (ev.kind === 'fire') {
        // The gun IN YOUR HANDS — after a swap that's the pistol, not the primary.
        const af = GUN_FEEL[sim.gun.id] ?? feel;
        // muzzle flash + light + recoil kick
        muzzleRef.current.getWorldPosition(tmp2);
        if (muzzleLight.current) { muzzleLight.current.position.copy(tmp2); muzzleLight.current.intensity = af.lightIntensity; }
        if (flashRef.current) { flashRef.current.position.copy(tmp2); flashRef.current.visible = true; flashRef.current.scale.setScalar(0.18 * af.flashScale * (0.8 + Math.random() * 0.5)); }
        flashUntil.current = now + 0.045;
        // Its recoil PATTERN: a climb, a steady drift one way (so a burst walks
        // the same direction every time — learnable), a little random wobble.
        // Aiming down sights tames all of it.
        const rc = af.recoil;
        const tame = 1 - 0.4 * adsCur.current;
        recoilP.current += rc.up * (0.85 + Math.random() * 0.3) * tame;
        recoilY.current -= (rc.drift + (Math.random() - 0.5) * 2 * rc.side) * tame; // + drift = to the right
        vmKick.current += rc.vmRise * 0.045 * tame;
        vmRollKick.current += (Math.random() < 0.5 ? -1 : 1) * rc.vmRoll * 0.03 * tame;
        shake.current = Math.min(0.09, shake.current + af.camShake * 0.25);
        audio.shot(af.audio);
        // Then the working parts cycle (pump, bolt, cylinder...) — and for the
        // self-loading guns the case is out on the shot itself.
        action.current = { kind: af.action, at: now + (ACTION_TIMING[af.action]?.delay ?? 0), gun: sim.gun.id, ejected: false };
        if (af.action === 'slide' || af.action === 'auto') { ejectCasing(af.casing); action.current.ejected = true; }
      } else if (ev.kind === 'hit' || ev.kind === 'wall' || ev.kind === 'miss') {
        muzzleRef.current.getWorldPosition(tmp2);
        spawnBeam(tmp2, ev.point, false);                       // your tracer line, restored
        // A `miss` struck nothing at all — it is the round still travelling at the
        // end of the weapon's reach, so there is no surface to spark off. It used to
        // get one anyway, which put a puff of dust in mid-air 60m out.
        if (ev.kind === 'hit') spawnFleshImpact(ev.point, tmp2);
        else if (ev.kind === 'wall') spawnImpact(ev.point, ev.normal, surfaceAt(ev.point, ev.normal), impactPower());
        if (ev.kind === 'hit') {
          audio.impact('flesh', ev.point);
          audio.hitmarker(ev.killed);
          flashHit(ev.enemyId, ev.killed);
          flashHitmarker(ev.killed, ev.crit);
          if (ev.killed) {
            addXp(xpForKill(ev.part)); // earn loop: XP per kill
            spawnDeathPool(ev.enemyId);
          }
        } else if (ev.kind === 'wall') {
          audio.impact('wall', ev.point);
        }
      } else if (ev.kind === 'rivalHit') {
        // Free-for-all: your round found another player. Show it now; the server
        // decides what it did (and says so with a `hit_ok`).
        muzzleRef.current.getWorldPosition(tmp2);
        spawnBeam(tmp2, ev.point, false);
        spawnFleshImpact(ev.point, tmp2);
        audio.impact('flesh', ev.point);
        audio.hitmarker(false);
        flashHitmarker(false, ev.part === 'head');
        ffa?.sendHit({ target: ev.id, part: ev.part, pellets: ev.pellets, slot: ev.slot });
      } else if (ev.kind === 'attachment') {
        audio.reloadEnd();          // a soft toggle click
      } else if (ev.kind === 'weaponSwitch') {
        swapRaise.current = 1;      // the new weapon dips in from below
        audio.reloadEnd();          // a mechanical rack/click
      } else if (ev.kind === 'reloadStart') {
        audio.reloadStart();
      } else if (ev.kind === 'reloadEnd') {
        audio.reloadDone();         // mag-in + charging-handle rack
      } else if (ev.kind === 'empty') {
        audio.empty();
      } else if (ev.kind === 'enemyFire') {
        // BRIGHT muzzle flash at the shooter — the clearly-visible "they fired" cue
        const fi = eFlashHead.current = (eFlashHead.current + 1) % EFLASH;
        const fm = eFlashRefs.current[fi];
        if (fm) { fm.position.set(ev.from[0], ev.from[1], ev.from[2]); fm.visible = true; fm.scale.setScalar(0.26 * (0.85 + Math.random() * 0.5)); eFlashUntil.current[fi] = now + 0.06; }
        if (eLight.current) { eLight.current.position.set(ev.from[0], ev.from[1], ev.from[2]); eLight.current.intensity = 7; }
        const shooter = sim.getEnemies().findIndex((en) => en.id === ev.enemyId);
        if (shooter >= 0) rigApis.current[shooter]?.playOnce('fire'); // recoil the rifle
        // The sim traced this round from their barrel to whatever it struck —
        // your head, your leg, a crate. Fly it exactly along that ray.
        const from = tmp2.set(ev.from[0], ev.from[1], ev.from[2]);
        spawnBeam(from, ev.impact, true);                          // the line from their gun to you
        spawnBullet(from, ev.impact, ev.hit, true, ev.normal);     // and the round travelling down it
        audio.enemyShot(ev.from); // spatialised: you hear the direction
      } else if (ev.kind === 'armorHit') {
        // The plate took it: a hard metallic knock and a blue edge, not a wound.
        audio.impact('wall', [pos.current.x, 1.2, pos.current.z]);
        armorFlash.current = 1;
        if (ev.broke) audio.hitmarker(true); // the crack of the last plate going
      } else if (ev.kind === 'plateStart') {
        audio.reloadStart();
      } else if (ev.kind === 'plateOn') {
        audio.reloadDone();
        if (ev.fromStock) onSupplyUsedRef.current?.('plate');
      } else if (ev.kind === 'pickup') {
        audio.reward();
        flashPickup(ev.item === 'plate' ? (ev.applied ? '+ ARMOR PLATE' : '+ SPARE PLATE') : '+ GRENADE');
      } else if (ev.kind === 'grenadeThrow') {
        audio.footstep(0.14); // the pin and the swing
        if (ev.fromStock) onSupplyUsedRef.current?.('grenade');
      } else if (ev.kind === 'grenadeExplode') {
        audio.explosion(ev.pos);
        const d = Math.hypot(ev.pos[0] - pos.current.x, ev.pos[2] - pos.current.z);
        shake.current = Math.min(0.09, shake.current + Math.max(0, 0.09 - d * 0.008));
        for (const n of [[0, 1, 0], [1, 0.4, 0], [-1, 0.4, 0], [0, 0.4, 1], [0, 0.4, -1]] as Vec3[]) impactFx.burst(ev.pos, n, 'dirt', 3.2);
        impactFx.burst(ev.pos, [0, 1, 0], 'concrete', 4);
        const fl = boomRef.current;
        if (fl) { fl.position.set(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2]); fl.visible = true; }
        boomUntil.current = now + 0.16;
      } else if (ev.kind === 'playerHit') {
        // A round landing should MOVE you: the head snaps, the view rolls, and
        // you're shoved off the axis you were shot from.
        // A rifle round is not a tap. Head snaps hard, torso rocks you, a limb
        // stings. The view kicks, rolls, AND you get physically shoved.
        // A clear nudge that tells you the direction, NOT a disorienting throw.
        // Capped so a burst can't stack into chaos.
        const partKick = ev.part === 'head' ? 1.6 : ev.part === 'torso' ? 1.0 : 0.6;
        const k = (0.02 + ev.damage * 0.0015) * partKick;
        staggerP.current = Math.min(0.05, staggerP.current + k);                          // small head bump
        staggerY.current += (ev.fromDir[0] >= 0 ? -1 : 1) * k * 0.5;
        staggerY.current = Math.max(-0.05, Math.min(0.05, staggerY.current));
        shake.current = Math.min(0.05, shake.current + k * 0.6);
        shoveX.current = Math.max(-0.10, Math.min(0.10, shoveX.current - ev.fromDir[0] * k * 0.8));
        shoveZ.current = Math.max(-0.10, Math.min(0.10, shoveZ.current - ev.fromDir[2] * k * 0.8));
        vignetteHit.current = Math.min(0.7, vignetteHit.current + 0.28 * partKick);
        audio.hurt();
        vignetteHit.current = 1;
        showHitDir(ev.fromDir);
      } else if (ev.kind === 'playerDown') {
        dropWeapon(cam);            // your hands let go of it
        if (refills.current > 0) {
          // Second wind: this attempt is not over. The endless and campaign
          // death paths below both stand down while a revive is pending.
          refills.current--;
          reviveAt.current = now + REVIVE_DELAY;
          showDown(refills.current > 0 ? `SECOND WIND · ${refills.current} LEFT` : 'SECOND WIND · LAST', '#ffb454');
          paintRefills();
        } else {
          reviveAt.current = 0;
          // Campaign / Endless show the stat card instead (see openDeathCard);
          // Survival has its own run-over screen on top of this.
          if (survival) showDown('DOWN', '#ff5a47');
          // Record the death — only a FINAL one. In campaign this writes the loss;
          // firing it on a death you got back up from would log a loss for an op
          // you may still go on to clear.
          onDeath?.(sim.snapshot().stats);
        }
      } else if (ev.kind === 'bossPhase') {
        // The boss just escalated: pulse it, jolt the view, and let Valor mark it.
        bossFlash.current = 1;
        shake.current = Math.min(0.05, shake.current + 0.028);
        say(ev.phase >= 3 ? 'bossEnrage' : 'bossEscalate');
      }
    }

    // ── Decay pooled VFX ──
    if (flashRef.current && now > flashUntil.current) flashRef.current.visible = false;
    if (muzzleLight.current && muzzleLight.current.intensity > 0) {
      muzzleLight.current.intensity = Math.max(0, muzzleLight.current.intensity - dt * 120);
    }
    for (let i = 0; i < BEAMS; i++) {
      const m = beamRefs.current[i];
      if (m && m.visible && now > beamUntil.current[i]) m.visible = false;
    }
    for (let i = 0; i < BULLETS; i++) {
      const st = bullets.current[i];
      const m = bulletRefs.current[i];
      if (!st.active || !m) continue;
      st.t += dt;
      const u = Math.min(1, st.t / st.dur);
      m.position.lerpVectors(st.from, st.to, u);
      m.lookAt(st.to);
      if (u >= 1) {
        st.active = false;
        m.visible = false;
        // The burst lands WITH the round, not when it was fired. A round that
        // struck the player gets none: at that range it would be a faceful of
        // sprite, and the red vignette + shake already say you were hit.
        if (!st.hit && st.normal) {
          const at: Vec3 = [st.to.x, st.to.y, st.to.z];
          spawnImpact(at, st.normal, surfaceAt(at, st.normal), 0.9);
        }
      }
    }
    // Ash in the air, spawned around the player so it follows them through an
    // endless run without needing a world-sized pool. Dropped on `minimal` with
    // the rest of the atmosphere — it is the definition of a nice-to-have.
    if (!minimal) impactFx.ambient(dt, [pos.current.x, pos.current.y, pos.current.z]);
    impactFx.update(dt);
    stepDroppedWeapon(dt);

    // Second wind: stand back up where you fell. Runs before either death path
    // below, both of which are gated on there being no revive pending.
    if (reviveAt.current > 0 && now >= reviveAt.current) {
      reviveAt.current = 0;
      sim.secondWind();
      holsterWeapon();                   // the rifle is back in your hands
      if (hud.current.down) hud.current.down.style.opacity = '0';
      vignetteHit.current = 0;
      staggerP.current = 0; staggerY.current = 0; shake.current = 0;
      shoveX.current = 0; shoveZ.current = 0;
    }
    for (let i = 0; i < EFLASH; i++) {
      const m = eFlashRefs.current[i];
      if (m && m.visible && now > eFlashUntil.current[i]) m.visible = false;
    }
    if (eLight.current && eLight.current.intensity > 0) {
      eLight.current.intensity = Math.max(0, eLight.current.intensity - dt * 90);
    }

    // ── Dummies: pose from snapshot (upright / falling), hit flash ──
    const snap = sim.snapshot();

    // Co-op Endless (party mode), host only — fan this same snapshot out to
    // the rest of the party at a conservative rate (~6-7Hz; tune up only if
    // playtesting shows visible jitter, per the plan). Every non-host client
    // reads it back via `latestHostSnapshot` for enemy positions/hp AND
    // teammate positions/hp — one payload, one source of truth.
    if (coop?.isHost && now - lastCoopBroadcastAt.current > COOP_BROADCAST_INTERVAL) {
      lastCoopBroadcastAt.current = now;
      const poses: Record<string, CoopPose> = {};
      for (const [wallet, peer] of coop.latestPeerInputs?.current ?? []) {
        poses[wallet] = { dirX: peer.dirX, dirY: peer.dirY, dirZ: peer.dirZ, firing: !!peer.firing, crouch: peer.crouch ?? 0, feet: feetFromEye(peer.y, peer.crouch ?? 0) };
      }
      coop.sendHostState?.({
        ...snap,
        hostPos: { x: eyeV.x, z: eyeV.z, eyeY: eyeV.y },
        hostPose: { dirX: fwd.x, dirY: fwd.y, dirZ: fwd.z, firing: input.firing && snap.playerAlive, crouch: crouchCur.current, feet: feetVis.current },
        poses,
      });
    }
    // Co-op non-host: this client's own sim never has real enemies (only the
    // host's does — see FpsWorld's co-op section above), so what actually
    // gets rendered/animated comes from the host's broadcast instead. Every
    // other mode (including the host's own client) reads snap.enemies
    // exactly as before this existed.
    const liveEnemies = (coop && !coop.isHost)
      ? (coop.latestHostSnapshot?.current?.enemies ?? [])
      : snap.enemies;

    // Other people's footsteps, spatialised: every moving enemy (and, below, every
    // co-op teammate) patters from where they are, faint far off, loud up close.
    steps.current.begin();
    for (const e of liveEnemies) {
      if (e.alive && steps.current.feed(`e${e.id}`, e.x, e.z)) audio.remoteFootstep(e.x, e.z, 0.22, surfaceMap.at(e.x, e.z));
    }

    // Co-op non-host: this client's own playerHp/playerAlive is a LIE —
    // nothing ever damages an enemy-less local sim, so the real truth lives
    // in the host's broadcast combatants entry instead. `effectiveSnap` is
    // what every endless-flow read below uses in place of the raw `snap`
    // for anything survival-related (HUD, low-hp cues, the death/respawn
    // trigger) — every other mode (including the host's own client) is
    // untouched, `effectiveSnap` just IS `snap` there.
    let effectiveSnap = snap;
    if (coop && !coop.isHost) {
      const mine = coop.latestHostSnapshot?.current?.combatants[coop.myWallet];
      if (mine) {
        // A drop since the last frame is a hit landing — there's no discrete
        // event for it (FpsSim's enemyFire never fires one for a combatant
        // target, see its own doc), so this diff IS the detection. Reuses
        // the exact same camera stagger/shake/vignette refs a real
        // `playerHit` event already drives elsewhere in this loop — no part/
        // direction crosses the broadcast, so this is a fixed torso-weight
        // reaction rather than the fully directional one, a real but minor
        // v1 simplification.
        if (lastCoopHp.current !== null && mine.hp < lastCoopHp.current) {
          const dmg = lastCoopHp.current - mine.hp;
          const k = 0.02 + dmg * 0.0015;
          staggerP.current = Math.min(0.05, staggerP.current + k);
          shake.current = Math.min(0.05, shake.current + k * 0.6);
          vignetteHit.current = 1;
          audio.hurt();
        }
        lastCoopHp.current = mine.hp;
        effectiveSnap = { ...snap, playerHp: mine.hp, playerAlive: mine.alive };
      }
    }

    // ── Co-op teammates: rendered ENTIRELY from whichever source is
    // authoritative for THIS client, never predicted — same discipline
    // Face-Off's ArenaScene uses for its opponent. The host reads each
    // teammate's own raw report directly; a non-host reads the host's
    // broadcast, which covers the host itself (hostPos, since the host is
    // never a combatant of its own sim) plus every OTHER non-host teammate
    // (combatants, with this client's own wallet excluded). ──
    if (coop || ffa) {
      // Who to draw, keyed so each keeps its own smoothing buffer: on the host,
      // every teammate from their input reports; elsewhere, the host plus every
      // other teammate from the host's broadcast. Each report object is new per
      // message, so a changed identity = a fresh sample to buffer.
      const nowS = performance.now() / 1000;
      const seen: Array<{ id: string; src: unknown; x: number; z: number; pose: CoopPose; alive: boolean }> = [];
      if (ffa) {
        // Free-for-all: everyone else, from the server's snapshot, in a stable
        // order so each keeps the same body from frame to frame.
        const w = ffa.world.current;
        if (w) {
          for (const b of w.players) {
            if (b.id === ffa.myId) continue;
            seen.push({ id: b.id, src: w, x: b.x, z: b.z, alive: b.al,
              pose: { dirX: b.dx, dirY: b.dy, dirZ: b.dz, firing: b.fi, crouch: b.c, feet: b.f } });
          }
          seen.sort((a, b) => (a.id < b.id ? -1 : 1));
        }
        for (const id of ffaDrawn.current.keys()) if (!seen.some((m) => m.id === id)) ffaDrawn.current.delete(id);
      } else if (coop!.isHost) {
        for (const [wallet, peer] of coop!.latestPeerInputs?.current ?? []) {
          const c = sim.getCombatant(wallet);
          seen.push({ id: wallet, src: peer, x: peer.x, z: peer.z, alive: c?.alive ?? true,
            pose: { dirX: peer.dirX, dirY: peer.dirY, dirZ: peer.dirZ, firing: !!peer.firing, crouch: peer.crouch ?? 0, feet: feetFromEye(peer.y, peer.crouch ?? 0) } });
        }
      } else {
        const hostSnap = coop!.latestHostSnapshot?.current;
        if (hostSnap) {
          const noPose: CoopPose = { dirX: 0, dirY: 0, dirZ: -1, firing: false, crouch: 0 };
          seen.push({ id: 'host', src: hostSnap, x: hostSnap.hostPos.x, z: hostSnap.hostPos.z, alive: hostSnap.playerAlive, pose: hostSnap.hostPose ?? noPose });
          for (const [wallet, c] of Object.entries(hostSnap.combatants)) {
            if (wallet === coop!.myWallet) continue;
            seen.push({ id: wallet, src: hostSnap, x: c.x, z: c.z, alive: c.alive, pose: hostSnap.poses?.[wallet] ?? noPose });
          }
        }
      }

      for (let i = 0; i < teammateRefs.current.length; i++) {
        const g = teammateRefs.current[i];
        if (!g) continue;
        const mate = seen[i];
        if (!mate) { g.visible = false; if (ffa) placeFfaTag(i, null, 0, 0, 0, false, frame.camera, frame.size); continue; }
        g.visible = true;

        // Buffer a new report.
        let buf = mateBuf.current.get(mate.id);
        if (!buf) { buf = []; mateBuf.current.set(mate.id, buf); }
        if (mateLast.current.get(mate.id) !== mate.src) {
          mateLast.current.set(mate.id, mate.src);
          // A jump across the map is a respawn, not a sprint: start over there
          // instead of sliding through the scenery to get to it.
          const last = buf[buf.length - 1];
          if (last && Math.hypot(mate.x - last.x, mate.z - last.z) > 8) buf.length = 0;
          buf.push({ t: nowS, x: mate.x, z: mate.z, pose: mate.pose, alive: mate.alive });
          if (buf.length > 24) buf.shift();
        }

        // Draw them COOP_RENDER_DELAY in the past, blended between reports —
        // smooth motion instead of snapping to each (clumpy, on a phone) packet.
        const at = nowS - COOP_RENDER_DELAY;
        let a = buf[0], b = buf[buf.length - 1];
        for (let k = buf.length - 1; k > 0; k--) {
          if (buf[k - 1].t <= at) { a = buf[k - 1]; b = buf[k]; break; }
        }
        const span = b.t - a.t;
        const f = span > 0 ? Math.max(0, Math.min(1, (at - a.t) / span)) : 1;
        const rx = a.x + (b.x - a.x) * f;
        const rz = a.z + (b.z - a.z) * f;
        const pose = b.pose;
        // Jumps and crate-tops travel with them, blended like their position.
        const rf = (a.pose.feet ?? 0) + ((b.pose.feet ?? 0) - (a.pose.feet ?? 0)) * f;
        g.position.set(rx, rf, rz);
        if (ffa) {
          ffaDrawn.current.set(mate.id, { x: rx, z: rz, feet: rf, crouch: pose.crouch, alive: b.alive });
          placeFfaTag(i, mate.id, rx, rf, rz, b.alive, frame.camera, frame.size);
        }

        // Facing = where they aim (the rig faces +Z at rotation 0).
        const flat = Math.hypot(pose.dirX, pose.dirZ);
        const yaw = flat > 1e-4 ? Math.atan2(pose.dirX, pose.dirZ) : g.rotation.y;
        if (b.alive) g.rotation.set(0, yaw, 0);

        // Velocity of the DRAWN body, smoothed — so the legs follow real
        // movement, not packet arrival (which flickered run/idle every frame).
        let v = mateVel.current.get(mate.id);
        if (!v) { v = { x: 0, z: 0, px: rx, pz: rz }; mateVel.current.set(mate.id, v); }
        if (dt > 0) {
          const k = Math.min(1, dt * 10);
          v.x += ((rx - v.px) / dt - v.x) * k;
          v.z += ((rz - v.pz) / dt - v.z) * k;
        }
        v.px = rx; v.pz = rz;
        if (b.alive && steps.current.feed(`m${mate.id}`, rx, rz)) audio.remoteFootstep(rx, rz, 0.22, surfaceMap.at(rx, rz));
        const speed = Math.hypot(v.x, v.z);

        const rig = teammateRigApis.current[i];
        if (rig) {
          // Same body language as your own third-person soldier: strafes,
          // back-pedal, crouch and crouch-shuffle, clips paced to real speed.
          // The camera-convention helper wants yaw with 0 = -Z; the rig's is +Z.
          // In the air? Their feet height is changing fast (a jump or a fall) —
          // standing still on a crate top is not airborne.
          const prevF = mateFeet.current.get(mate.id) ?? rf;
          mateFeet.current.set(mate.id, rf);
          const mateAir = Math.abs(rf - prevF) / Math.max(dt, 1e-3) > 0.6;
          const [fwdAmt, rightAmt] = speed > 0.25 && !mateAir ? worldToLocalFwdRight(yaw + Math.PI, v.x, v.z) : [0, 0];
          mateDir.current.set(mate.id, driveOperatorLocomotion(rig, {
            alive: b.alive, fwd: fwdAmt / WALK, right: rightAmt / WALK, speed: WALK,
            crouch: pose.crouch, ads: false,
          }, mateDir.current.get(mate.id) ?? 'forward'));
          rig.setAir(b.alive && mateAir ? 1 : 0, 0);
          // Their rifle points where they aim, up and down included.
          if (b.alive) aimOperatorAlong(rig, tmp.set(pose.dirX, pose.dirY, pose.dirZ)); else rig.setAim(null);
        }

        // Footstep dust, as before.
        const prev = teammateStepPos.current[i];
        const moved = Math.hypot(rx - prev[0], rz - prev[1]);
        if (moved > 0.001 && b.alive) {
          prev[0] = rx; prev[1] = rz;
          teammateStepDist.current[i] += moved;
          if (teammateStepDist.current[i] >= STRIDE) {
            teammateStepDist.current[i] = 0;
            impactFx.scuff([rx, 0, rz], 0.7);
          }
        }

        // Their shots, visibly: rifle kick, muzzle flash and tracer to the first
        // wall/floor/enemy along their aim, and the shot heard from their side.
        // (On the host the hits themselves are resolved above; this is the show.)
        if (b.alive && pose.firing && now >= (mateNextFx.current.get(mate.id) ?? 0)) {
          mateNextFx.current.set(mate.id, now + TEAMMATE_FIRE_INTERVAL);
          rig?.playOnce('fire', 1.4);
          const eyeY = 1.6 - 0.55 * pose.crouch;
          const dirLen = Math.hypot(pose.dirX, pose.dirY, pose.dirZ) || 1;
          const dir: Vec3 = [pose.dirX / dirLen, pose.dirY / dirLen, pose.dirZ / dirLen];
          const origin: Vec3 = [rx + dir[0] * 0.6, eyeY - 0.15, rz + dir[2] * 0.6];
          const targets = liveEnemies.map((e) => ({ x: e.x, z: e.z, alive: e.alive }));
          const hit = aimPointInfo(origin, dir, origin, along(origin, dir, 85), targets);
          spawnBeam(tmp2.set(origin[0], origin[1], origin[2]), hit.point, false);
          audio.enemyShot([rx, eyeY, rz]);
        }
      }
    }
    steps.current.end();
    // Endless maps a live, changing enemy list onto a fixed rig pool, so any slot past
    // the current count is parked out of sight — otherwise a pruned room's bodies stay
    // frozen on screen as ghosts.
    for (let i = liveEnemies.length; i < dummyRefs.current.length; i++) {
      const g = dummyRefs.current[i];
      if (g) g.visible = false;
    }
    for (let i = 0; i < liveEnemies.length; i++) {
      const e = liveEnemies[i];
      const g = dummyRefs.current[i];
      if (!g) continue;
      // Bodies stay upright and un-squashed: the sim's hitboxes are fixed, so
      // moving the mesh for a crouch would break "what you see is what you hit".
      // A survival slot that's been despawned (deadAt < 0) is hidden entirely.
      //
      // ENDLESS also culls by DISTANCE. The live window holds four rooms, so ~24 skinned
      // characters can exist at once — but the ones two rooms ahead are dormant and
      // sealed behind a wall you cannot see through. Hiding them skips their draw AND
      // their skeleton update (OperatorRig bails when hidden), which is the single
      // biggest cost in the mode. The cull distance is well past the far wall of the
      // next room, so nothing you could actually see ever pops.
      // An ACTIVE enemy is fighting you and must never blink out, however far it has
      // chased you. A DORMANT one is asleep behind an unbreached wall, so it can be
      // culled close in — that is where nearly all the saving is, since the rooms
      // ahead are dormant by definition.
      const shown = e.alive || e.deadAt >= 0;
      const dz = Math.abs(e.z - pos.current.z);
      // The distance cull now applies to AUTHORED ops as well, not just endless. A
      // dormant enemy is one whose room you have not breached, so it is behind a wall
      // in either mode and the reasoning carries over unchanged; campaign just holds
      // the line further out (see CAMPAIGN_CULL_DORMANT).
      const cullAt = e.active
        ? ENDLESS_CULL_ACTIVE
        : (endless ? ENDLESS_CULL_DORMANT : CAMPAIGN_CULL_DORMANT);
      g.visible = shown && dz < cullAt;
      // Boots lifting the ash. Measured by DISTANCE COVERED rather than on a timer,
      // so a puff means a step was actually taken: a man holding still never smokes,
      // and one sprinting past leaves a trail at the right spacing. Only for the
      // ones on screen, so an unseen room isn't spending particles.
      if (e.alive && g.visible) {
        const prev = enemyStepPos.current[i];
        const moved = Math.hypot(e.x - prev[0], e.z - prev[1]);
        if (moved > 0.001) {
          prev[0] = e.x; prev[1] = e.z;
          enemyStepDist.current[i] += moved;
          if (enemyStepDist.current[i] >= STRIDE) {
            enemyStepDist.current[i] = 0;
            impactFx.scuff([e.x, 0, e.z], 0.7);
          }
        }
      } else {
        enemyStepPos.current[i][0] = e.x;
        enemyStepPos.current[i][1] = e.z;
      }
      g.position.set(e.x, 0, e.z);
      g.rotation.set(0, e.facing, 0); // face the player
      g.scale.set(1, 1, 1);

      const rig = rigApis.current[i];
      if (rig) {
        if (!e.alive) rig.setClip('death');
        else if (e.ai === 'seek') rig.setClip('run');   // maneuvering to a new angle
        else rig.setClip('idle');                        // rifle shouldered
        // No amber "I'm shooting you" glow: the shouldered rifle, the muzzle flash
        // and the round coming at you ARE the tell. Only a hit still flashes.
        const f = Math.max(0, dummyFlash.current[i] - now);
        if (f > 0) rig.setTint(0xff5a3a, Math.min(0.7, f * 5)); // your round landed
        else if (e.boss) {
          // a boss burns hotter each phase, and pulses on the moment it escalates
          const base = 0.30 + (e.phase - 1) * 0.11;
          rig.setTint(e.phase >= 3 ? 0xff2a1e : 0x6a1414, Math.min(0.75, base + bossFlash.current * 0.35));
        } else rig.setTint(0x000000, 0);
      }
    }

    // ── spent cases flying out and bouncing on the floor ──
    {
      const floorY = feetVis.current + 0.01;
      for (let i = 0; i < CASING_POOL; i++) {
        const c = casings.current[i];
        const m = casingRefs.current[i];
        if (!m) continue;
        if (!c.live) { m.visible = false; continue; }
        c.age += dt;
        c.v.y -= 9.8 * dt;
        c.p.addScaledVector(c.v, dt);
        if (c.p.y < floorY) {
          c.p.y = floorY;
          if (!c.bounced) { c.bounced = true; audio.casing(c.kind); }
          c.v.y = Math.abs(c.v.y) * 0.3; c.v.x *= 0.45; c.v.z *= 0.45; c.spin.multiplyScalar(0.5);
        }
        if (c.age > 1.8) { c.live = false; m.visible = false; continue; }
        m.visible = true;
        m.position.copy(c.p);
        m.rotation.x += c.spin.x * dt; m.rotation.y += c.spin.y * dt; m.rotation.z += c.spin.z * dt;
        const shell = c.kind === 'shell';
        m.scale.set(shell ? 1.6 : c.kind === 'pistol' ? 0.8 : 1, shell ? 1.5 : c.kind === 'pistol' ? 0.7 : 1, shell ? 1.6 : c.kind === 'pistol' ? 0.8 : 1);
        (m.material as THREE.MeshStandardMaterial).color.setHex(shell ? 0xb3261e : 0xc9a24a);
      }
    }

    // ── dropped plates / grenades on the floor, grenades in flight, the blast ──
    {
      // A town full of placed plates outnumbers the pool: draw the nearest ones.
      let drops = snap.drops;
      if (drops.length > DROP_POOL) {
        const px = pos.current.x, pz = pos.current.z;
        drops = [...drops].sort((a, b) => ((a.x - px) ** 2 + (a.z - pz) ** 2) - ((b.x - px) ** 2 + (b.z - pz) ** 2));
      }
      for (let i = 0; i < DROP_POOL; i++) {
        const g = dropRefs.current[i];
        if (!g) continue;
        const d = drops[i];
        if (!d) { g.visible = false; continue; }
        g.visible = true;
        // Bob and turn, so a drop catches the eye on a busy floor.
        g.position.set(d.x, (d.y ?? 0) + 0.22 + Math.sin(now * 3 + d.id) * 0.05, d.z);
        g.rotation.set(0, now * 1.6 + d.id, 0);
        if (g.children[0]) g.children[0].visible = d.kind === 'plate';
        if (g.children[1]) g.children[1].visible = d.kind === 'grenade';
      }
      const live = snap.liveGrenades;
      for (let i = 0; i < NADE_POOL; i++) {
        const m = nadeRefs.current[i];
        if (!m) continue;
        const gr = live[i];
        if (!gr) { m.visible = false; continue; }
        m.visible = true;
        m.position.set(gr.x, gr.y, gr.z);
        m.rotation.x += dt * 9; m.rotation.z += dt * 6; // tumbling
      }
      const fl = boomRef.current;
      if (fl) {
        const left = boomUntil.current - now;
        fl.visible = left > 0;
        if (left > 0) {
          // A hot core that swells and burns out in a sixth of a second.
          const t = 1 - left / 0.16;
          fl.scale.setScalar(1 + t * 4.2);
          (fl.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - t) * (1 - t);
        }
      }
    }

    // ── enemy health bars ──
    // A small bar over each enemy you can actually see, so you can tell who is
    // nearly down. Only for the living, in range, on screen and in plain sight
    // from the camera — a bar through a wall would give away where they are
    // hiding. Bosses have their own big bar on the HUD. Nearest first, so the
    // pool goes to the ones that matter.
    {
      const bars = hud.current.barRoot;
      const barDt = Math.min(0.1, Math.max(0, now - barTickAt.current));
      barTickAt.current = now;
      const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
      const picks = barPicks.current;
      picks.length = 0;
      for (let i = 0; i < liveEnemies.length; i++) {
        const e = liveEnemies[i];
        if (!e.alive || e.boss || e.maxHp <= 0) continue;
        const dist = Math.hypot(e.x - cx, e.z - cz);
        if (dist > HEALTH_BAR_RANGE) continue;
        picks.push({ i, dist });
      }
      picks.sort((a, b) => a.dist - b.dist);
      const seen = new Set<number>();
      let bi = 0;
      for (const { i, dist } of picks) {
        if (bi >= bars.length) break;
        const e = liveEnemies[i];
        arrowWp.set(e.x, HEALTH_BAR_Y, e.z);
        arrowCs.copy(arrowWp).applyMatrix4(cam.matrixWorldInverse);
        if (arrowCs.z > -0.3) continue; // behind the camera
        // Line of sight from the camera to the head: any wall or crate in the
        // way hides the bar.
        const hx = e.x - cx, hy = FPS_TUNING.HEAD_Y - cy, hz = e.z - cz;
        const hl = Math.hypot(hx, hy, hz) || 1;
        const o: Vec3 = [cx, cy, cz], d: Vec3 = [hx / hl, hy / hl, hz / hl];
        let blocked = false;
        for (const c of along(o, d, hl)) {
          const t = rayAABB(o, d, aabbOfCover(c));
          if (t !== null && t < hl - 0.35) { blocked = true; break; }
        }
        if (blocked) continue;
        arrowWp.project(cam);
        if (Math.abs(arrowWp.x) > 1.02 || arrowWp.y > 1.02 || arrowWp.y < -1.02) continue;
        const el = bars[bi], fill = hud.current.barFill[bi], trailEl = hud.current.barTrail[bi];
        bi++;
        if (!el || !fill || !trailEl) continue;
        const frac = Math.max(0, Math.min(1, e.hp / e.maxHp));
        const trail = stepDamageTrail(barTrails.current.get(e.id) ?? frac, frac, barDt);
        barTrails.current.set(e.id, trail);
        seen.add(e.id);
        el.style.opacity = String(healthBarOpacity(frac, dist));
        el.style.left = `${(arrowWp.x * 0.5 + 0.5) * 100}%`;
        el.style.top = `${(-arrowWp.y * 0.5 + 0.5) * 100}%`;
        el.style.transform = `translate(-50%,-100%) scale(${healthBarScale(dist).toFixed(3)})`;
        fill.style.width = `${(frac * 100).toFixed(1)}%`;
        fill.style.background = healthBarColor(frac);
        trailEl.style.width = `${(trail * 100).toFixed(1)}%`;
      }
      for (let j = bi; j < bars.length; j++) { const el = bars[j]; if (el) el.style.opacity = '0'; }
      // Forget trails for enemies no longer shown, so one that reappears starts clean.
      for (const id of barTrails.current.keys()) if (!seen.has(id)) barTrails.current.delete(id);
    }

    // ── low-HP heartbeat ── (effectiveSnap: real broadcast hp for a co-op
    // non-host, unchanged snap everywhere else — see its own comment above)
    if (effectiveSnap.playerAlive && effectiveSnap.playerHp <= 35 && now - heartbeatAt.current > 0.45 + (effectiveSnap.playerHp / 35) * 0.4) {
      audio.heartbeat();
      heartbeatAt.current = now;
    }

    // ── off-screen threat arrows for enemies telegraphing / firing at you ──
    let ai = 0;
    for (const e of snap.enemies) {
      if (ai >= hud.current.arrows.length) break;
      if (!e.alive || (e.ai !== 'aim' && e.ai !== 'fire')) continue;
      arrowWp.set(e.x, 1.4, e.z);
      arrowCs.copy(arrowWp).applyMatrix4(cam.matrixWorldInverse);
      arrowWp.project(cam); // arrowWp is now NDC
      const arrow = computeEdgeArrow({ x: arrowCs.x, y: arrowCs.y, z: arrowCs.z }, { x: arrowWp.x, y: arrowWp.y });
      const el = hud.current.arrows[ai];
      if (arrow && el) {
        el.style.opacity = '1';
        el.style.left = `${arrow.leftPct}%`;
        el.style.top = `${arrow.topPct}%`;
        el.style.transform = `translate(-50%,-50%) rotate(${arrow.deg}deg)`;
        ai++;
      }
    }
    for (let j = ai; j < hud.current.arrows.length; j++) { const el = hud.current.arrows[j]; if (el) el.style.opacity = '0'; }

    // objective off-screen arrow (cyan — where to go)
    {
      const oc = OBJECTIVES[objective.current];
      const el = hud.current.objArrow;
      if (el) {
        if (oc && completeAt.current < 0) {
          arrowWp.set(oc.pos[0], 1.4, oc.pos[1]);
          arrowCs.copy(arrowWp).applyMatrix4(cam.matrixWorldInverse);
          arrowWp.project(cam);
          const a = computeEdgeArrow({ x: arrowCs.x, y: arrowCs.y, z: arrowCs.z }, { x: arrowWp.x, y: arrowWp.y });
          if (a) { el.style.opacity = '1'; el.style.left = `${a.leftPct}%`; el.style.top = `${a.topPct}%`; el.style.transform = `translate(-50%,-50%) rotate(${a.deg}deg)`; }
          else el.style.opacity = '0';
        } else el.style.opacity = '0';
      }
    }

    // The map: where you are, where to go, what's near (ui/Minimap reads it).
    if (mapBus) {
      const mb = mapBus.current, px = pos.current.x, pz = pos.current.z;
      mb.x = px; mb.z = pz; mb.yaw = yaw.current;
      const oc = OBJECTIVES[objective.current];
      mb.objective = oc && completeAt.current < 0 ? oc.pos : null;
      // Every few frames is plenty for the dots.
      if ((framesRef.current & 3) === 0) {
        mb.enemies = snap.enemies.filter((e) => e.alive && e.active && Math.hypot(e.x - px, e.z - pz) < 45).map((e) => ({ x: e.x, z: e.z }));
        // Free-for-all: the health packs near you take the plates' place.
        mb.plates = ffa
          ? (ffa.world.current?.health ?? []).filter((h) => Math.hypot(h.x - px, h.z - pz) < 60).map((h) => ({ x: h.x, z: h.z }))
          : snap.drops.filter((d) => d.kind === 'plate' && Math.hypot(d.x - px, d.z - pz) < 40).map((d) => ({ x: d.x, z: d.z }));
      }
    }

    // ── Free-for-all: no objectives and no waves; the round is the server's ──
    if (ffa) {
      if (waypointRef.current) waypointRef.current.visible = false;
      updateHud(snap);
      return;
    }

    // ── Survival flow: escalating waves from a fixed pool ──
    if (survival) {
      // The wave timer runs on WALL time (like the mission-complete beat), so a
      // slow frame rate doesn't stretch the intermission.
      const wall = performance.now();
      if (!survInit.current) { sim.despawnAll(); survNextAt.current = wall + 3000; survInit.current = true; }
      if (!survOver.current && snap.playerAlive) {
        if (survState.current === 'active') {
          if (sim.aliveCount() === 0) { survState.current = 'intermission'; survNextAt.current = wall + 3200; }
        } else if (wall >= survNextAt.current) {
          survWave.current += 1;
          // The Gauntlet (prestige) runs a steeper curve than practice Survival.
          const waveCount = mission.gauntlet ? gauntletWaveCount : survivalWaveCount;
          const waveHp = mission.gauntlet ? gauntletWaveHp : survivalWaveHp;
          sim.startWave(waveCount(survWave.current), waveHp(survWave.current));
          survState.current = 'active';
        }
      }
      if (!snap.playerAlive && !survOver.current) {
        survOver.current = true;
        if (hud.current.survEnd) {
          hud.current.survEnd.style.opacity = '1';
          hud.current.survEnd.style.pointerEvents = 'auto';
          if (hud.current.survEndText) hud.current.survEndText.textContent =
            `you held ${Math.max(0, survWave.current - 1)} wave${survWave.current === 2 ? '' : 's'} · ${snap.stats.kills} down`;
        }
        hud.current.showEndCard?.(buildRunCard());
      }
      if (waypointRef.current) waypointRef.current.visible = false;
      pumpStory(now);
      updateHud(snap);
      return;
    }

    // ── Endless flow: clear the room → push through the door → the next one wakes ──
    //
    // No objective list and no extract. The loop is: the room you're in is live, you
    // clear it, the doorway ahead opens onto a room that is already built but asleep,
    // and crossing its threshold wakes it. Meanwhile the chain is extended ahead and
    // pruned behind, so the world stays a constant size however deep you get.
    if (endless) {
      endlessTicks.current++;
      const c = chain.current;
      const roomAt = (i: number) => c.rooms.find((r) => r.index === i);

      // Whether THIS client owns the AI — solo play is its own host by
      // definition. Every AI-authority statement below (waking a room,
      // detecting a wave clear, spawning real enemies) is gated on this;
      // a non-host still runs everything else in this block (geometry
      // streaming, the room cursor, its own breach/audio beats) driven by
      // its OWN position, exactly like a host would — only enemies
      // themselves are never real on a non-host's own sim (see FpsWorld's
      // co-op section above `sim.step`). Hoisted to the top of the whole
      // endless block (not just the room-flow branch) since the waypoint
      // check below also needs it.
      const isAiAuthority = !coop || coop.isHost;
      // Enemies-alive-in-room, whichever source is actually true for this
      // client: the local sim (host/solo) or the host's broadcast (non-
      // host, whose own sim never has real enemies to ask).
      const roomAliveCount = (room: number): number => {
        if (isAiAuthority) return sim.roomAlive(room);
        const hostSnap = coop!.latestHostSnapshot?.current;
        if (!hostSnap) return 0;
        let n = 0;
        for (const e of hostSnap.enemies) if (e.alive && e.room === room) n++;
        return n;
      };

      // ── The travelling rig: floor + sun follow the player ──
      //
      // The floor is a fixed-size plane and the sun's shadow camera only covers ±22
      // around wherever it points. An endless run leaves both behind within two rooms,
      // so they ride along. Two things matter here:
      //
      //  • SNAP, don't slide. Moving them every frame re-renders the shadow map every
      //    frame and drags the ground texture along with the mesh, which reads as the
      //    whole world sliding under you. Snapping to a grid means they only move when
      //    you cross a cell, and the floor's texture lands back on itself so the ground
      //    looks nailed down.
      //  • The grid step must divide the floor's texture tile exactly, or the snap
      //    itself becomes the visible jump.
      // The FLOOR snaps to a whole texture tile so its pattern lands back on itself.
      const floorZ = Math.round(pos.current.z / ENDLESS_RIG_STEP) * ENDLESS_RIG_STEP;
      if (floorZ !== rigCell.current.z) {
        rigCell.current.z = floorZ;
        if (floorRef.current) floorRef.current.position.z = floorZ;
      }
      // The SUN snaps to its own, far finer grid: one shadow-map texel. Sharing the
      // floor's 3m step meant the shadow frustum jumped ~140 texels at a time and every
      // shadow in the compound leapt with it, which reads as the building juddering.
      // A texel-sized step keeps shadow edges pinned to the world while still avoiding
      // the shimmer a continuously-sliding frustum produces.
      const sunX = Math.round(pos.current.x / ENDLESS_SHADOW_TEXEL) * ENDLESS_SHADOW_TEXEL;
      const sunZ = Math.round(pos.current.z / ENDLESS_SHADOW_TEXEL) * ENDLESS_SHADOW_TEXEL;
      if (sunX !== rigCell.current.x || sunZ !== rigCell.current.sunZ) {
        rigCell.current.x = sunX;
        rigCell.current.sunZ = sunZ;
        // Move the light and its aim point by the SAME delta, so only the shadow
        // frustum travels and the sun's angle never changes.
        if (sunRef.current && sunTargetRef.current) {
          sunTargetRef.current.position.set(sunX, 0, sunZ);
          sunTargetRef.current.updateMatrixWorld();
          sunRef.current.position.set(sunX + 9, 16, sunZ + 10);
          sunRef.current.updateMatrixWorld();
        }
      }

      if (effectiveSnap.playerAlive && !c.over) {
        const cur = roomAt(c.cursor);

        // ARMING BEAT: the room you spawn in holds its fire until you move. Step off
        // the mark (or shoot) and it wakes. This gives the run the same breach rhythm
        // as every later room instead of opening mid-gunfight, and it costs nothing
        // to a player who just walks in shooting.
        if (!c.armed) {
          const moved = Math.hypot(pos.current.x - START[0], pos.current.z - START[1]) > 1.2;
          if (moved || snap.stats.shotsFired > 0) {
            if (isAiAuthority) sim.setRoomActive(c.cursor + 1, true);
            c.armed = true;
            say('opBreach');
          }
        }

        // A wave banks the instant its LAST room is emptied — that's the beat the
        // "+G$ / WAVE N CLEARED" moment hangs on, not the walk to the next door.
        // Host-only: only the host's sim has real enemies to actually clear, and
        // only the host's own detection is trusted to fan a wave-clear out to the
        // rest of the party (see coop_server.rs's WaveCleared relay).
        if (isAiAuthority && cur && cur.wavesEnd && cur.wave > c.bankedThrough && sim.roomAlive(cur.index + 1) === 0) {
          c.bankedThrough = cur.wave;
          endlessOpts?.onWaveCleared?.(cur.wave);
          coop?.sendWaveCleared?.(cur.wave);
          say('missionCleared');
          // The wave-cleared beat. This is the payoff moment of the whole mode, and
          // without it a wave banks in total silence — the player has no way to know
          // they finished one. It does NOT pause the run; they read it while moving.
          if (hud.current.waveDoneText) hud.current.waveDoneText.textContent = `WAVE ${cur.wave} CLEAR`;
          if (hud.current.waveDoneSub) hud.current.waveDoneSub.textContent = `WAVE ${cur.wave + 1} — PUSH FORWARD`;
          if (hud.current.waveDone) hud.current.waveDone.style.opacity = '1';
          waveDoneUntil.current = performance.now() + 2200;
        }

        // Fade the beat once it has had its moment.
        if (waveDoneUntil.current > 0 && performance.now() > waveDoneUntil.current) {
          waveDoneUntil.current = 0;
          if (hud.current.waveDone) hud.current.waveDone.style.opacity = '0';
        }

        // Standing readout: which wave, and how far through it. Rooms are the unit of
        // progress inside a wave, so "ROOM 2 / 3" is what tells the player how close
        // the next clear is.
        if (cur) {
          const first = firstRoomOfWave(cur.wave);
          const roomInWave = cur.index - first + 1;
          const ofWave = roomsForWave(cur.wave);
          if (hud.current.waveLabel) hud.current.waveLabel.textContent = `WAVE ${cur.wave}`;
          if (hud.current.waveRooms) {
            const left = roomAliveCount(cur.index + 1);
            hud.current.waveRooms.textContent = left > 0
              ? `ROOM ${roomInWave} / ${ofWave} · ${left} LEFT`
              : `ROOM ${roomInWave} / ${ofWave} · CLEAR — MOVE UP`;
          }
        }

        // Crossing the far wall puts the player in the next room: wake it, build one
        // more room ahead, and drop the one that's now well behind. Geometry
        // streaming (generateRoom/appendCover/pruneBehind) runs for EVERY client —
        // it's pure and seeded, so a non-host needs it too, purely to give their own
        // movement real walls to collide with. Only appendEnemies/setRoomActive are
        // AI-authority — a non-host's own sim never gets real enemies at all.
        if (cur && pos.current.z < cur.zFar) {
          c.cursor = cur.index + 1;
          if (isAiAuthority) sim.setRoomActive(c.cursor + 1, true);
          c.wave = roomAt(c.cursor)?.wave ?? c.wave;
          if (c.cursor === firstRoomOfWave(c.wave)) say('opBreach');

          const built = generateRoom(c.nextIndex, c.nextZ, endlessOpts?.seed ?? 1);
          sim.appendCover([...built.walls, ...built.cover]);
          if (isAiAuthority) sim.appendEnemies(built.enemies);
          c.rooms.push(built);
          c.nextIndex += 1;
          c.nextZ = built.zFar;

          // Prune behind. Everything dropped here is regenerable from the seed, so
          // this costs nothing but the memory it frees.
          //
          // Co-op: never drop a room a TEAMMATE is still in. Each client used to
          // prune behind its own position only, so whoever ran ahead deleted the
          // rooms the others were standing in — turning back showed blank space
          // with no walls, and (on the host) no enemies or cover there either.
          // Keep back to the rearmost party member, capped at COOP_MAX_TRAIL.
          let keepFrom = c.cursor - ENDLESS_TRAIL;
          if (coop) {
            const partyZ: number[] = [];
            if (coop.isHost) {
              for (const [, peer] of coop.latestPeerInputs?.current ?? []) partyZ.push(peer.z);
            } else {
              const hs = coop.latestHostSnapshot?.current;
              if (hs) {
                partyZ.push(hs.hostPos.z);
                for (const cb of Object.values(hs.combatants)) partyZ.push(cb.z);
              }
            }
            for (const z of partyZ) {
              // Forward is -Z, so "behind" is the larger z.
              const room = c.rooms.find((r) => z <= r.zNear && z >= r.zFar) ?? (z > (c.rooms[0]?.zNear ?? -Infinity) ? c.rooms[0] : undefined);
              if (room) keepFrom = Math.min(keepFrom, room.index - ENDLESS_TRAIL);
            }
            keepFrom = Math.max(keepFrom, c.cursor - COOP_MAX_TRAIL);
          }
          const trailRoom = roomAt(keepFrom);
          if (trailRoom) {
            sim.pruneBehind(keepFrom + 1, trailRoom.zNear);
            c.rooms = c.rooms.filter((r) => r.index >= keepFrom);
          }
          // Rooms kept for a teammate keep their walls and live enemies, but not
          // the dead: behind YOUR trail, corpses go as they always did, so the
          // rig pool (ENDLESS_ENEMY_POOL) never overflows.
          if (coop) sim.pruneDeadBefore(c.cursor - ENDLESS_TRAIL + 1);
          // Keep the enemy safety box on the live window as it travels.
          sim.setBounds(-ENDLESS_HALF_W, ENDLESS_HALF_W, c.rooms[c.rooms.length - 1].zFar, c.rooms[0].zNear);
          setGeoTick((t) => t + 1);
        }
      }

      // Death ends the run outright — no auto-restart. The page decides what happens
      // next (Seasonal submits the score; Campaign Endless saves the checkpoint).
      // DEATH: you drop back to the START of the wave you were on, never to wave 1 and
      // never further. You lose the rooms you had cleared inside this wave and nothing
      // else, so a death costs real ground without undoing a session's work. The run
      // itself continues — there is no run-over screen out here.
      // A pending second wind holds the wave restart off entirely — you are getting
      // back up, so the run has not ended and endlessOpts.onDeath (which is what
      // banks the checkpoint / submits a Seasonal score) must not fire.
      if (!effectiveSnap.playerAlive && !c.dying && reviveAt.current === 0) {
        c.dying = true;
        waveDoneUntil.current = 0;
        if (hud.current.waveDone) hud.current.waveDone.style.opacity = '0';
        const st = sim.snapshot().stats;
        endlessOpts?.onDeath?.(c.wave, { kills: st.kills, headshots: st.headshots });
        respawnAt.current = performance.now() + DEATH_CARD_MS;
        openDeathCard();
      }
      if (c.dying && deathCardDone()) {
        c.dying = false;
        respawnAt.current = 0;
        restartWave(c.wave);
      }

      // Waypoint: point at the doorway once the room is clear, so "push forward" is
      // always legible. While enemies are up, the fight is the objective.
      if (waypointRef.current) {
        const cur = roomAt(c.cursor);
        const clear = cur ? roomAliveCount(cur.index + 1) === 0 : false;
        if (cur && clear && !c.over) {
          waypointRef.current.visible = true;
          waypointRef.current.position.set(cur.exitPos[0], 0, cur.exitPos[1]);
          const beacon = waypointRef.current.children[0] as THREE.Mesh | undefined;
          if (beacon) beacon.rotation.y += dt * 2;
        } else {
          waypointRef.current.visible = false;
        }
      }

      if (now > briefingUntil.current) say('opStart');
      if (effectiveSnap.playerAlive && effectiveSnap.playerHp < 35) say('lowHp');
      if (!effectiveSnap.playerAlive) say('opHeroDown');
      pumpStory(now);
      updateHud(effectiveSnap);
      return;
    }

    // ── Mission flow (slice 4 + A2 verbs): breach → clear/defend/rescue → extract ──
    const obj = OBJECTIVES[objective.current];
    if (obj && snap.playerAlive && completeAt.current < 0 && now > briefingUntil.current) {
      const nearObj = Math.hypot(pos.current.x - obj.pos[0], pos.current.z - obj.pos[1]) < REACH_RADIUS;
      let done = false;
      if (obj.kind === 'reach') {
        done = nearObj;
      } else if (obj.kind === 'clear') {
        done = sim.roomAlive(obj.room ?? 0) === 0;
      } else if (obj.kind === 'defend') {
        // Hold the point: bank time while you're near it (in cover counts) and alive,
        // so retreating a step to recover doesn't stall the hold or feed more spawns.
        const holding = Math.hypot(pos.current.x - obj.pos[0], pos.current.z - obj.pos[1]) < HOLD_RADIUS;
        if (holding) holdProgress.current += dt;
        const hold = obj.holdSecs ?? 20;
        // Keep the pressure up — trickle reinforcements in until the clock runs out.
        if (holdProgress.current < hold && sim.time - lastReinforceAt.current > 3.5) {
          lastReinforceAt.current = sim.time;
          sim.reinforce(obj.reinforceRoom ?? obj.room ?? 0, 2);
        }
        done = holdProgress.current >= hold;
      } else if (obj.kind === 'rescue') {
        // Reach the hostage; from here they trail you to extract.
        const h = snap.hostage;
        const nearHostage = h ? Math.hypot(pos.current.x - h.x, pos.current.z - h.z) < REACH_RADIUS : nearObj;
        if (nearHostage) sim.rescueHostage();
        done = nearHostage;
      }
      if (done) {
        holdProgress.current = 0; lastReinforceAt.current = 0;
        // Survive a hold → the counter-attack BREAKS: the enemies that piled up during
        // the hold fall back, so the extract is a walk-out, not a second gunfight.
        if (obj.kind === 'defend') sim.breakAttack(obj.reinforceRoom ?? obj.room ?? 0);
        if (obj.activateRoom) sim.setRoomActive(obj.activateRoom, true); // breach wakes the room
        // story beats keyed to the objective just completed. The "troops cleared"
        // and push-in lines are doorkicker beats — only fire them after a real room
        // clear, so a defend/rescue op doesn't announce "Four down".
        if (objective.current === 0) say('opBreach');
        else if (objective.current === 1 && obj.kind === 'clear') {
          say('troopsCleared');
          // Valor first answers the channel ONCE in the whole campaign.
          try {
            if (!window.localStorage.getItem('valor_heard')) { say('valorFirstWord'); window.localStorage.setItem('valor_heard', '1'); }
          } catch { say('valorFirstWord'); }
        } else if (objective.current === 2 && obj.kind === 'clear') {
          say(isFinale ? 'valorReveal' : 'opPushIn'); // the finale: he's finally in the room
        }
        objective.current++;
        if (objective.current >= OBJECTIVES.length) {
          completeAt.current = now;
          completeWallAt.current = performance.now();
          addXp(XP_REWARD.MISSION_COMPLETE); // completion bonus on top of the kills
          if (isFinale) { say('zoneClear'); say('zoneClearTag'); } // the payoff lands here, not every op
          else say('missionCleared');
          if (hud.current.complete) hud.current.complete.style.opacity = '1';
        }
      }
    }

    // story beats not tied to an objective, then pump one line at a time.
    // Ember opens only once the briefing card has faded, so they never overlap.
    if (now > briefingUntil.current) say('opStart');
    if (snap.playerAlive && snap.playerHp < 35) say('lowHp');
    if (!snap.playerAlive) say('opHeroDown');
    pumpStory(now);
    // waypoint beacon follows the current objective
    if (waypointRef.current) {
      const cur = OBJECTIVES[objective.current];
      if (cur && completeAt.current < 0) {
        waypointRef.current.visible = true;
        waypointRef.current.position.set(cur.pos[0], 0, cur.pos[1]);
        const beacon = waypointRef.current.children[0] as THREE.Mesh | undefined;
        if (beacon) beacon.rotation.y += dt * 2;
      } else {
        waypointRef.current.visible = false;
      }
    }
    // the hostage: waits at the mark, then trails you out; its marker pulses
    if (hostageRef.current) {
      const h = snap.hostage;
      if (h) {
        hostageRef.current.visible = true;
        hostageRef.current.position.set(h.x, 0, h.z);
        hostageRef.current.rotation.y = Math.atan2(pos.current.x - h.x, pos.current.z - h.z);
        const marker = hostageRef.current.children[hostageRef.current.children.length - 1] as THREE.Mesh | undefined;
        if (marker) { marker.rotation.y += dt * 2.4; marker.position.y = 2.15 + Math.sin(now * 3) * 0.06; }
      } else {
        hostageRef.current.visible = false;
      }
    }
    // DOWN → the stat card for DEATH_CARD_MS (tap skips), then restart the op.
    if (!snap.playerAlive && reviveAt.current === 0) {
      if (deathUntil.current === 0) openDeathCard();
      else if (deathCardDone()) restartMission();
    }
    // MISSION COMPLETE holds for a beat, then hands off to the debrief interstitial.
    if (completeAt.current > 0 && performance.now() - completeWallAt.current > 2200 && !advanced.current) {
      advanced.current = true;
      const st = sim.snapshot().stats;
      onComplete({ kills: st.kills, headshots: st.headshots, kit: sim.kitCarry() }); // per-run performance → capped skill bonus
    }

    updateHud(snap);
  });

  // ── helpers bound to refs ──
  /** True if a point (inflated by `pad`) sits inside any wall or crate. */
  function blocked(x: number, z: number, pad: number, boxes: readonly CoverBox[] = COLLIDERS): boolean {
    for (const c of boxes) {
      if (Math.abs(x - c.x) < c.w / 2 + pad && Math.abs(z - c.z) < c.d / 2 + pad) return true;
    }
    return false;
  }

  /** Last-resort eject if the body is already buried in geometry (shoved off a corpse,
   *  clamped into a wall). Normal movement never reaches an inside state because
   *  slideMove blocks at the entry face; this only catches the degenerate cases. */
  function ejectFromGeometry(x: number, z: number, boxes: readonly CoverBox[] = COLLIDERS): { x: number; z: number } {
    let cx = x, cz = z;
    for (const c of boxes) {
      const hx = c.w / 2 + PLAYER_R, hz = c.d / 2 + PLAYER_R;
      const dx = cx - c.x, dz = cz - c.z;
      if (Math.abs(dx) < hx && Math.abs(dz) < hz) {
        const px = hx - Math.abs(dx), pz = hz - Math.abs(dz);
        if (px < pz) cx = c.x + Math.sign(dx || 1) * hx;
        else cz = c.z + Math.sign(dz || 1) * hz;
      }
    }
    return { x: cx, z: cz };
  }

  /** Move the player from their CURRENT position (ox,oz) toward (x,z), sliding along
   *  walls so they can never pass through one. Takes the origin, not just the target,
   *  because blocking has to know which face the body is entering (see slideMove). */
  function clampAndSlide(ox: number, oz: number, x: number, z: number, boxes: readonly CoverBox[] = COLLIDERS): { x: number; z: number } {
    // Swept slide against every wall + crate — solid, no tunnelling on a slow frame.
    // `boxes` is what's solid at the player's current FEET height: standing on a
    // crate, the crate is floor and must not shove you off it.
    let [cx, cz] = slideMove(ox, oz, x, z, PLAYER_R, boxes);
    if (endless) {
      // The endless chain runs toward -Z without end, so the authored arena box below
      // would pin the player at z = -17.6 and stall them in room 1. Bound them to the
      // LIVE chain window instead: they can always push forward into generated rooms,
      // never back out through the entry, and never past the last room built so far.
      const rooms = chain.current.rooms;
      const back = rooms.length ? rooms[0].zNear : 0;
      const front = rooms.length ? rooms[rooms.length - 1].zFar : -1;
      cx = Math.max(-ENDLESS_HALF_W, Math.min(ENDLESS_HALF_W, cx));
      cz = Math.max(front + 0.5, Math.min(back - 0.2, cz));
    } else if (mission.bounds) {
      // An authored map with its own extent (the open-country ops).
      const b = mission.bounds;
      cx = Math.max(b.minX, Math.min(b.maxX, cx));
      cz = Math.max(b.minZ, Math.min(b.maxZ, cz));
    } else {
      // Arena bounds.
      cx = Math.max(-9.4, Math.min(9.4, cx));
      cz = Math.max(-17.6, Math.min(17.4, cz));
    }

    // You cannot walk through people either.
    const rr = PLAYER_R + 0.35;
    for (const e of sim.getEnemies()) {
      if (!e.alive) continue;
      const dx = cx - e.x, dz = cz - e.z;
      const d = Math.hypot(dx, dz);
      if (d < rr && d > 1e-4) { cx = e.x + (dx / d) * rr; cz = e.z + (dz / d) * rr; }
    }
    // Being shoved off a body (or clamped) must not leave us inside a wall.
    ({ x: cx, z: cz } = ejectFromGeometry(cx, cz, boxes));
    return { x: cx, z: cz };
  }

  /** The tracer LINE: muzzle -> impact, held for a beat so you can see it. */
  function spawnBeam(from: THREE.Vector3, to: Vec3, enemyRound: boolean) {
    const i = beamHead.current = (beamHead.current + 1) % BEAMS;
    const m = beamRefs.current[i];
    if (!m) return;
    const b = tmp.set(to[0], to[1], to[2]);
    const len = from.distanceTo(b);
    m.position.copy(from).lerp(b, 0.5);
    m.lookAt(b);
    m.scale.set(enemyRound ? 1.5 : 1, enemyRound ? 1.5 : 1, len);
    (m.material as THREE.MeshBasicMaterial).color.setHex(enemyRound ? 0xff7a44 : 0xffe6a8);
    m.visible = true;
    beamUntil.current[i] = sim.time + (enemyRound ? 0.09 : 0.05);
  }

  /** Launch a visible round from `from` to `to`. It sparks on arrival, not on fire. */
  function spawnBullet(from: THREE.Vector3, to: Vec3, isHit: boolean, enemyRound: boolean, normal: Vec3 | null = null) {
    const i = bulletHead.current = (bulletHead.current + 1) % BULLETS;
    const m = bulletRefs.current[i];
    const st = bullets.current[i];
    if (!m) return;
    st.from.copy(from);
    st.to.set(to[0], to[1], to[2]);
    const speed = enemyRound ? ENEMY_BULLET_SPEED : PLAYER_BULLET_SPEED;
    st.dur = Math.max(0.02, st.from.distanceTo(st.to) / speed);
    st.t = 0; st.active = true; st.hit = isHit; st.normal = normal;
    m.scale.set(enemyRound ? 1.1 : 1, enemyRound ? 1.1 : 1, enemyRound ? 0.8 : 1);
    (m.material as THREE.MeshBasicMaterial).color.setHex(enemyRound ? 0xff6a3a : 0xffe6a8);
    m.position.copy(st.from);
    m.visible = true;
  }

  /** You went down: the weapon leaves your hands, tumbles, and lands on the deck
   *  where it stays until the op restarts. Thrown roughly the way you were facing,
   *  because a rifle dropped by a falling body carries their momentum. */
  // ── Free-for-all ──
  /** The drop this body last landed from (the server's spawn sequence). */
  const ffaSeq = useRef(0);
  /** performance.now() of the last position report. */
  const ffaSentAt = useRef(0);
  /** Health packs already asked for, so walking over one doesn't spam the server. */
  const ffaAsked = useRef<Map<number, number>>(new Map());
  /** Since when the server's health and ours have disagreed (0 = they agree). */
  const ffaHpOffSince = useRef(0);
  /** Where each other player was drawn last frame: what your rounds are tested against. */
  const ffaDrawn = useRef<Map<string, { x: number; z: number; feet: number; crouch: number; alive: boolean }>>(new Map());

  /**
   * Free-for-all, before the sim steps: land a fresh drop, apply what the server
   * ruled (hits on you, medkits, a gun picked up), keep health in line with its
   * snapshot, take pickups, and report where you are.
   */
  function ffaBeforeStep(input: FpsInput, medkitPress: boolean) {
    if (!ffa) return;
    const wall = performance.now() / 1000;

    // Dropped in: first landing, or back after a death.
    const sp = ffa.spawn.current;
    if (sp && sp.seq !== ffaSeq.current) {
      ffaSeq.current = sp.seq;
      pos.current.set(sp.x, EYE_STAND, sp.z);
      jumpState.current = initialJumpState(); feetVis.current = 0;
      // Land facing the middle of the map (yaw 0 looks down -Z).
      yaw.current = Math.atan2(-(FFA_CENTER[0] - sp.x), -(FFA_CENTER[1] - sp.z));
      pitch.current = 0;
      sim.serverRespawn(sp.guns);
      onLoadout?.(sim.loadout.slice());
      holsterWeapon();
      if (hud.current.down) hud.current.down.style.opacity = '0';
      vignetteHit.current = 0; staggerP.current = 0; staggerY.current = 0; shake.current = 0;
      shoveX.current = 0; shoveZ.current = 0;
      ffaHpOffSince.current = 0;
      rigCell.current = { x: NaN, z: NaN, sunZ: NaN };
    }

    // What the server ruled since last frame.
    for (const ev of ffa.drainEvents()) {
      if (ev.type === 'hurt') {
        sim.applyServerHit(ev.hp, ev.part, [ev.from[0], 1.4, ev.from[1]]);
      } else if (ev.type === 'healed') {
        sim.setServerHp(ev.hp);
        audio.reward();
        flashPickup(`+ HEALTH · ${Math.round(ev.hp)}`);
      } else if (ev.type === 'took_health') {
        audio.reward();
        flashPickup(`+ MEDKIT · ${ev.medkits} CARRIED`);
      } else if (ev.type === 'took_weapon') {
        sim.replaceGun(ev.slot, ev.gun);
        onLoadout?.(sim.loadout.slice());
        flashPickup(`+ ${GUN_CATALOG[ev.gun]?.name.toUpperCase() ?? 'WEAPON'}`);
      } else if (ev.type === 'hit_ok') {
        // Your hitmarker already played on the shot; a kill gets the confirm.
        if (ev.killed) { audio.hitmarker(true); flashHitmarker(true, ev.head); }
      } else if (ev.type === 'kill' && ev.victim === ffa.myId) {
        sim.serverDown();
      }
    }

    // The snapshot is the truth; a message lost on the way never leaves us wrong long.
    const w = ffa.world.current;
    if (w && w.me.seq === ffaSeq.current) {
      if (!w.me.al) sim.serverDown();
      else if (sim.playerAlive && Math.abs(w.me.hp - sim.playerHp) > 0.5) {
        if (!ffaHpOffSince.current) ffaHpOffSince.current = wall;
        else if (wall - ffaHpOffSince.current > 0.3) { sim.setServerHp(w.me.hp); ffaHpOffSince.current = 0; }
      } else ffaHpOffSince.current = 0;
    }

    // Other players as targets for your rounds, where you can SEE them.
    for (const id of sim.rivalIds()) if (!ffaDrawn.current.has(id)) sim.removeRival(id);
    for (const [id, d] of ffaDrawn.current) sim.setRival(id, d.x, d.z, d.feet, d.crouch, d.alive);

    // Pickups: health on touch, a gun when you ask for it.
    const ui = ffa.ui.current;
    let nearGun: { id: number; g: GunId } | null = null;
    if (w && sim.playerAlive) {
      const px = pos.current.x, pz = pos.current.z, fy = feetVis.current;
      for (const h of w.health) {
        if (fy < 1.2 && Math.hypot(h.x - px, h.z - pz) < 1.7 && (ffaAsked.current.get(h.id) ?? 0) < wall) {
          ffaAsked.current.set(h.id, wall + 1);
          ffa.takeHealth(h.id);
        }
      }
      let best = 2.4;
      for (const d of w.weapons) {
        const dd = Math.hypot(d.x - px, d.z - pz);
        if (dd < best && Math.abs(d.y - fy) < 2) { best = dd; nearGun = d; }
      }
    }
    ui.nearWeapon = nearGun?.g ?? null;
    if (ui.take && nearGun) ffa.takeWeapon(nearGun.id, sim.activeSlot);
    ui.take = false;
    if (medkitPress || ui.medkit) ffa.applyMedkit();
    ui.medkit = false;

    // Where you are, ~20 times a second.
    if (wall - ffaSentAt.current >= 0.05) {
      ffaSentAt.current = wall;
      ffa.sendState({
        x: input.origin[0], y: input.origin[1], z: input.origin[2],
        dx: input.dir[0], dy: input.dir[1], dz: input.dir[2],
        crouch: crouchCur.current, feet: feetVis.current,
        firing: input.firing && sim.playerAlive, slot: sim.activeSlot,
      });
    }
  }

  const tagV = useMemo(() => new THREE.Vector3(), []);
  /** A name tag over another player: only within 45 m and only if you can see
   *  their head (no tags through walls), with their health under the name. */
  function placeFfaTag(i: number, id: string | null, x: number, feet: number, z: number, alive: boolean, cam: THREE.Camera, size: { width: number; height: number }) {
    const el = ffa?.ui.current.tags[i];
    if (!el) return;
    const hide = () => { el.style.opacity = '0'; };
    if (!id || !alive) return hide();
    const d = Math.hypot(x - pos.current.x, z - pos.current.z);
    if (d > 45) return hide();
    const o: Vec3 = [eyeV.x, eyeV.y, eyeV.z];
    const hx = x - o[0], hy = feet + 1.7 - o[1], hz = z - o[2];
    const hd = Math.hypot(hx, hy, hz) || 1;
    const dir: Vec3 = [hx / hd, hy / hd, hz / hd];
    for (const c of along(o, dir, hd)) {
      const t = rayAABB(o, dir, aabbOfCover(c));
      if (t !== null && t < hd - 0.4) return hide();
    }
    tagV.set(x, feet + 2.1, z).project(cam);
    if (tagV.z > 1) return hide();
    const sx = (tagV.x * 0.5 + 0.5) * size.width, sy = (-tagV.y * 0.5 + 0.5) * size.height;
    el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
    el.style.opacity = String(d < 30 ? 1 : Math.max(0, 1 - (d - 30) / 15));
    if (el.dataset.id !== id) {
      el.dataset.id = id;
      const name = el.firstElementChild as HTMLElement | null;
      if (name) name.textContent = ffa?.names.current.get(id) ?? 'Operator';
    }
    const body = ffa?.world.current?.players.find((p) => p.id === id);
    const fill = el.lastElementChild?.firstElementChild as HTMLElement | null;
    if (fill && body) fill.style.width = `${Math.max(0, Math.min(100, body.hp))}%`;
  }

  function dropWeapon(cam: THREE.Camera) {
    const id = sim.gun.id;
    if (!dropMeshes[id]) return;
    for (const gid of CARRIED) { const m = dropMeshes[gid]; if (m) m.visible = gid === id; }
    dropId.current = id;
    // Own vector, not the frame loop's shared scratch: this runs from the event
    // drain, where `tmp`/`tmp2` are live with the muzzle position.
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    dropPhysics.current.throwFrom(eyeV, fwd, cam.quaternion);
  }

  /** Put the weapon back in your hands (a restart, a new wave, a new op). */
  function holsterWeapon() {
    dropPhysics.current.clear();
    dropId.current = null;
    for (const gid of CARRIED) { const m = dropMeshes[gid]; if (m) m.visible = false; }
  }

  /** Ballistic tumble → clatter → lie still, then copy onto the mesh. */
  function stepDroppedWeapon(dt: number) {
    const d = dropPhysics.current;
    const id = dropId.current;
    if (!d.active || !id) return;
    d.step(
      dt,
      // Stopped by exactly the geometry the player is: a gun thrown at a crate
      // lands in front of it, not inside it.
      (x, z, nx, nz) => slideMove(x, z, nx, nz, 0.12, COLLIDERS),
      (x, y, z) => audio.impact('wall', [x, y, z]),
    );
    const mesh = dropMeshes[id];
    if (!mesh) return;
    mesh.position.copy(d.position);
    mesh.quaternion.copy(d.quaternion);
  }

  /** What a round landing here is going through. The sim only knows "a box" — the
   *  scene is what knows that the boxes in LEVEL_COVER are scorched planking and
   *  everything else is the compound's brick and plaster. */
  function surfaceAt(at: Vec3, normal: Vec3): ImpactSurface {
    if (normal[1] > 0.9 && at[1] < 0.06) return 'dirt';
    for (const c of LEVEL_COVER) {
      if (
        Math.abs(at[0] - c.x) <= c.w / 2 + 0.08
        && Math.abs(at[2] - c.z) <= c.d / 2 + 0.08
        && at[1] <= c.h + 0.08
      ) return 'wood';
    }
    return 'concrete';
  }

  /** How big a burst the ACTIVE weapon throws. Rides the muzzle-flash scale each gun
   *  is already tuned with, so a new gun gets a matching impact for free. */
  function impactPower(): number {
    const f = GUN_FEEL[sim.gun.id] ?? feel;
    return Math.max(0.7, Math.min(1.5, f.flashScale));
  }

  /** A round lands: flash, sparks, dust, chips, and a hole left in the surface. */
  function spawnImpact(at: Vec3, normal: Vec3, surface: ImpactSurface, power = 1) {
    impactFx.burst(at, normal, surface, power);
  }

  /** A hit on a BODY sprays back toward whoever fired it, so the mist is visible to
   *  the shooter instead of being hidden behind the target. */
  function spawnFleshImpact(at: Vec3, shotFrom: THREE.Vector3) {
    const dx = shotFrom.x - at[0], dy = shotFrom.y - at[1], dz = shotFrom.z - at[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    impactFx.burst(at, [dx / len, dy / len, dz / len], 'flesh', 1);
  }

  /** The blood a body leaves where it went down. Read off the SIM rather than the
   *  rig, because the rig for a dead enemy is about to be recycled onto whoever
   *  spawns next — by the time it moves, the pool has to already be on the floor. */
  function spawnDeathPool(enemyId: number) {
    const e = sim.getEnemies().find((en) => en.id === enemyId);
    if (e) impactFx.pool([e.x, 0, e.z], 1);
  }

  function flashHit(enemyId: number, killed = false) {
    const idx = sim.getEnemies().findIndex((e) => e.id === enemyId);
    if (idx >= 0) {
      dummyFlash.current[idx] = sim.time + 0.12;
      // they FLINCH when your round lands (sped up: the raw clip is ~2.4s)
      if (!killed) rigApis.current[idx]?.playOnce('hit', 2.6);
    }
  }

  /** The full-screen down card. Reads SECOND WIND when the attempt continues, so
   *  you know in the moment whether to expect to get back up or to start over. */
  function showDown(text: string, color: string) {
    const el = hud.current.down;
    if (!el) return;
    el.textContent = text;
    el.style.color = color;
    el.style.fontSize = text.length > 8 ? '30px' : '46px';
    el.style.opacity = '1';
  }

  /** Pips for the second winds left in this attempt, beside the health bar. Only
   *  touches the DOM when the count actually changes — this is called per frame. */
  function paintRefills() {
    const el = hud.current.refills;
    if (!el || refillsShown.current === refills.current) return;
    refillsShown.current = refills.current;
    el.innerHTML = Array.from({ length: REFILLS }, (_, i) =>
      `<span style="color:${i < refills.current ? '#5fe0a8' : '#39434d'}">&#9679;</span>`).join(' ');
  }

  function flashHitmarker(killed: boolean, crit = false) {
    const el = hud.current.hit;
    if (!el) return;
    el.style.opacity = '1';
    // A kill always reads red; a non-lethal crit pops gold + a touch bigger so the
    // random burst of damage is legible in the moment.
    el.style.color = killed ? '#ff4d3d' : crit ? '#ffc72a' : '#ffffff';
    el.style.transform = `translate(-50%,-50%) scale(${killed ? 1.5 : crit ? 1.3 : 1})`;
    window.setTimeout(() => { if (el) el.style.opacity = '0'; }, killed ? 220 : crit ? 180 : 130);
  }

  /**
   * Throw a spent case out of the ejection port: up and to the right, spinning,
   * a little back toward you. Shotgun shells are fat and red; energy guns and
   * revolvers (which keep their brass) throw nothing.
   */
  function ejectCasing(kind: 'pistol' | 'rifle' | 'shell' | 'none') {
    if (kind === 'none' || dropPhysics.current.active) return;
    const c = casings.current[casingHead.current = (casingHead.current + 1) % CASING_POOL];
    const cam = camera as THREE.PerspectiveCamera;
    const right = tmp.set(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = tmp2.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const fw = tmp3.set(0, 0, -1).applyQuaternion(cam.quaternion);
    // The port sits just right of and behind the muzzle line, near the hands.
    muzzleRef.current.getWorldPosition(c.p);
    const gunLen = kind === 'pistol' ? 0.12 : 0.34;
    c.p.addScaledVector(fw, -gunLen).addScaledVector(right, 0.03).addScaledVector(up, 0.03);
    c.v.copy(right).multiplyScalar(1.4 + Math.random() * 0.8)
      .addScaledVector(up, 1.3 + Math.random() * 0.7)
      .addScaledVector(fw, -0.3 + Math.random() * 0.2);
    c.spin.set(Math.random() * 20 - 10, Math.random() * 20 - 10, Math.random() * 30 - 15);
    c.kind = kind; c.age = 0; c.live = true; c.bounced = false;
  }

  /** A short "+ ARMOR PLATE" callout under the crosshair. */
  function flashPickup(text: string) {
    const el = hud.current.pickupText;
    if (!el) return;
    el.textContent = text;
    el.style.opacity = '1';
    pickupUntil.current = performance.now() + 1300;
  }

  function updateHud(snap: ReturnType<FpsSim['snapshot']>) {
    const h = hud.current;
    if (h.ammo) {
      h.ammo.textContent = `${snap.ammo} / ${snap.magazine}`;
      h.ammo.style.color = snap.ammo === 0 ? '#ff4d3d' : snap.ammo <= 5 ? '#ffb454' : '#e9edf2';
    }
    if (h.reload && h.reloadBar) {
      if (snap.reloading) {
        h.reload.style.opacity = '1';
        const p = 1 - snap.reloadRemaining / sim.gun.reloadTime;
        h.reloadBar.style.width = `${Math.round(p * 100)}%`;
      } else {
        h.reload.style.opacity = '0';
      }
    }
    if (h.reloadHint) {
      // the prompt hides while reloading, and brightens when you're running low
      if (snap.reloading) h.reloadHint.style.opacity = '0';
      else { h.reloadHint.style.opacity = '1'; h.reloadHint.style.color = snap.ammo <= 5 ? '#ffb454' : '#6f7d8c'; }
    }
    if (h.kills) h.kills.textContent = `KILLS ${snap.stats.kills}   ·   HS ${snap.stats.headshots}`;
    if (h.fireMode) h.fireMode.textContent = snap.fireMode.toUpperCase();
    if (h.weapon) h.weapon.textContent = snap.gunName.toUpperCase();
    if (h.loadout) {
      // two-slot readout: the active weapon's number is bright, the other dim
      h.loadout.innerHTML = snap.loadout.length < 2 ? '' :
        snap.loadout.map((_, i) => `<span style="color:${i === snap.slot ? '#37d0e0' : '#4a5763'}">${i + 1}</span>`).join('<span style="color:#39434d"> · </span>');
    }
    if (h.nvgTint) h.nvgTint.style.opacity = String(nvgAmt.current);
    if (h.scope) h.scope.style.opacity = String(snap.attachments.includes('optic') ? adsCur.current : 0);
    h.activeAttachments = snap.attachments as Attachment[];
    if (h.attachments) {
      // one chip per attachment; lit when active, dim + its key when not. A transparent
      // background on the "off" chip used to vanish entirely over bright sky/sand — every
      // chip now sits on its own dark backing plate so it reads against any background.
      const on = new Set(snap.attachments);
      h.attachments.innerHTML = ATTACH_CHIPS.map((c) => {
        const active = on.has(c.id);
        return `<span style="font-size:10px;letter-spacing:1px;padding:3px 7px;border-radius:4px;border:1px solid ${active ? c.color : 'rgba(255,255,255,.3)'};background:${active ? c.color + '33' : 'rgba(8,12,16,.65)'};color:${active ? c.color : '#c7d0da'}">${c.label}<span style="opacity:.55"> ${c.key}</span></span>`;
      }).join('');
    }
    // Mobile kit chips carry no on/off state in their static style, so light them
    // here from the sim — a tapped optic/laser/nvg/light now visibly turns on.
    if (h.attachChips) {
      const onSet = new Set(snap.attachments);
      for (const c of ATTACH_CHIPS) {
        const el = h.attachChips[c.id];
        if (!el) continue;
        const active = onSet.has(c.id);
        el.style.borderColor = active ? c.color : `${c.color}77`;
        el.style.background = active
          ? `linear-gradient(180deg, ${c.color}66, ${c.color}22)`
          : `linear-gradient(180deg, ${c.color}1f, ${c.color}0a)`;
        el.style.boxShadow = active
          ? `0 0 10px ${c.color}66, inset 0 1px 0 ${c.color}55`
          : `inset 0 1px 0 ${c.color}33`;
        el.style.color = active ? '#fff' : c.color;
      }
    }
    if (h.lock) h.lock.style.opacity = locked.current ? '0' : '1';
    // crosshair gap grows with spread + recoil; it turns green over a live target,
    // amber (not plain white) the rest of the time so it still reads against bright sky/sand
    const spread = sim.spreadFor(adsCur.current, false, crouchCur.current > 0.5);
    const gap = 5 + spread * 620 + Math.abs(recoilP.current) * 340;
    const { t, b, l, r, c } = h.ch;
    const chColor = aimingAtEnemy.current ? '#5fd08a' : '#eab308';
    if (t) { t.style.transform = `translate(-50%, ${-gap - 8}px)`; t.style.background = chColor; }
    if (b) { b.style.transform = `translate(-50%, ${gap}px)`; b.style.background = chColor; }
    if (l) { l.style.transform = `translate(${-gap - 8}px, -50%)`; l.style.background = chColor; }
    if (r) { r.style.transform = `translate(${gap}px, -50%)`; r.style.background = chColor; }
    if (c) c.style.background = chColor;

    paintRefills();   // no-ops unless the count moved
    // health bar + damage vignette (red flash on hit, and a base tint when low)
    if (h.healthFill) {
      const frac = Math.max(0, snap.playerHp / snap.maxPlayerHp);
      h.healthFill.style.width = `${frac * 100}%`;
      h.healthFill.style.background = frac > 0.5 ? '#5fd08a' : frac > 0.25 ? '#ffb454' : '#ff4d3d';
    }
    // Armor: the blue bar over health. Two halves — one plate is one half.
    if (h.armorFill) h.armorFill.style.width = `${(snap.armor / snap.maxArmor) * 100}%`;
    armorFlash.current = Math.max(0, armorFlash.current - 0.06);
    if (h.armorVignette) h.armorVignette.style.opacity = String(armorFlash.current * 0.8);
    if (h.kitCount) {
      const txt = `▮ ${snap.platesSpare}   ● ${snap.grenades}`;
      if (h.kitCount.textContent !== txt) h.kitCount.textContent = txt;
    }
    // Weapon dock: the card in your hands is lit and shows its live ammo; the other
    // card is dim with the ammo it's holding.
    for (let i = 0; i < snap.loadout.length; i++) {
      const card = h.slotCard[i];
      const active = i === snap.slot;
      if (card) {
        const want = active ? '1' : '0';
        if (card.dataset.on !== want) {
          card.dataset.on = want;
          card.style.borderColor = active ? 'rgba(55,208,224,.85)' : 'rgba(255,255,255,.12)';
          card.style.background = active ? 'linear-gradient(180deg, rgba(55,208,224,.16), rgba(6,10,16,.72))' : 'rgba(6,10,16,.55)';
          card.style.opacity = active ? '1' : '0.72';
          card.style.transform = active ? 'translateY(-4px)' : 'none';
        }
      }
      const ammoEl = h.slotAmmo[i];
      if (ammoEl) {
        const n = snap.slotAmmo[i] ?? 0, mag = snap.slotMagazine[i] ?? 0;
        const txt = `${n} / ${mag}`;
        if (ammoEl.textContent !== txt) ammoEl.textContent = txt;
        ammoEl.style.color = n === 0 ? '#ff4d3d' : n <= Math.ceil(mag * 0.25) ? '#ffb454' : '#e9edf2';
      }
      const modeEl = h.slotMode[i];
      if (modeEl) {
        const txt = active ? (snap.reloading ? 'RELOADING' : snap.fireMode.toUpperCase()) : '';
        if (modeEl.textContent !== txt) modeEl.textContent = txt;
        modeEl.style.color = snap.reloading ? '#ffb454' : '#8fb8d0';
      }
      const rl = h.slotReload[i];
      if (rl) rl.style.width = active && snap.reloading ? `${Math.round((1 - snap.reloadRemaining / sim.gun.reloadTime) * 100)}%` : '0%';
    }
    if (h.dockPlateCount) { const t = String(snap.platesSpare); if (h.dockPlateCount.textContent !== t) h.dockPlateCount.textContent = t; }
    if (h.dockPlate) h.dockPlate.style.opacity = snap.platesSpare > 0 ? '1' : '0.45';
    if (h.dockPlateFill) h.dockPlateFill.style.width = snap.plateProgress >= 0 ? `${Math.min(1, snap.plateProgress) * 100}%` : '0%';
    if (h.dockNadeCount) { const t = String(snap.grenades); if (h.dockNadeCount.textContent !== t) h.dockNadeCount.textContent = t; }
    if (h.dockNade) h.dockNade.style.opacity = snap.grenades > 0 ? '1' : '0.45';
    if (h.nadeBtn) h.nadeBtn.style.opacity = snap.grenades > 0 ? '1' : '0.45';
    // The bar under the dock: health, then plate 1, then plate 2.
    const half = snap.maxArmor / 2;
    if (h.armorP1) h.armorP1.style.width = `${Math.min(1, snap.armor / half) * 100}%`;
    if (h.armorP2) h.armorP2.style.width = `${Math.max(0, Math.min(1, (snap.armor - half) / half)) * 100}%`;
    if (h.plateBar && h.plateBarFill) {
      const p = snap.plateProgress;
      h.plateBar.style.opacity = p >= 0 ? '1' : '0';
      if (p >= 0) h.plateBarFill.style.width = `${Math.min(1, p) * 100}%`;
    }
    if (h.pickupText && pickupUntil.current > 0 && performance.now() > pickupUntil.current) {
      h.pickupText.style.opacity = '0';
      pickupUntil.current = 0;
    }
    if (h.vignette) {
      const lowHp = 1 - Math.min(1, snap.playerHp / 35);
      h.vignette.style.opacity = String(Math.min(0.85, Math.max(vignetteHit.current, lowHp * 0.5)));
    }

    // mission HUD: current objective + distance, and the briefing fade
    const objN = OBJECTIVES[objective.current];
    if (h.objText) {
      if (survival) {
        // wave banner: count up between waves, "left" while fighting
        if (survOver.current) h.objText.style.opacity = '0';
        else if (survState.current === 'active') {
          h.objText.style.opacity = '1';
          h.objText.textContent = `WAVE ${survWave.current}  ·  ${snap.aliveCount} LEFT`;
        } else {
          h.objText.style.opacity = '1';
          const t = Math.max(0, Math.ceil((survNextAt.current - performance.now()) / 1000));
          h.objText.textContent = survWave.current === 0 ? `FIRST WAVE IN ${t}` : `WAVE ${survWave.current + 1} IN ${t}`;
        }
      } else if (objN && completeAt.current < 0 && sim.time > briefingUntil.current - 0.5) {
        h.objText.style.opacity = '1';
        if (objN.kind === 'defend') {
          // a hold objective counts down the seconds you still owe on the point
          const left = Math.max(0, Math.ceil((objN.holdSecs ?? 20) - holdProgress.current));
          // Match the banking ring (HOLD_RADIUS), not the tighter reach ring, so holding
          // from adjacent cover reads as "HOLD" and never a misleading "GET TO THE POINT".
          const onPoint = Math.hypot(pos.current.x - objN.pos[0], pos.current.z - objN.pos[1]) < HOLD_RADIUS;
          h.objText.textContent = `OBJECTIVE  ·  ${objN.text}  ·  ${onPoint ? `HOLD ${left}s` : 'GET TO THE POINT'}`;
        } else {
          const d = Math.round(Math.hypot(pos.current.x - objN.pos[0], pos.current.z - objN.pos[1]));
          h.objText.textContent = `OBJECTIVE  ·  ${objN.text}  ·  ${d}m`;
        }
      } else {
        h.objText.style.opacity = '0';
      }
    }
    if (h.briefing) h.briefing.style.opacity = String(Math.max(0, Math.min(1, briefingUntil.current - sim.time)));

    // boss health bar (top-centre) — only while a boss is alive on a boss op
    if (h.bossWrap && h.bossFill && h.bossName) {
      const boss = mission.boss ? snap.enemies.find((e) => e.boss && e.alive) : undefined;
      if (boss) {
        h.bossWrap.style.opacity = '1';
        // name + phase pips (I / II / III) so the escalation reads on the HUD
        h.bossName.textContent = `${mission.name}${boss.phase >= 2 ? '  ·  ' + (['', '', 'II', 'III'][boss.phase] ?? '') : ''}`;
        h.bossFill.style.width = `${Math.max(0, Math.round((boss.hp / boss.maxHp) * 100))}%`;
        // a hotter bar as it enrages, and a glow pulse on the moment it escalates
        h.bossFill.style.background = boss.phase >= 3 ? 'linear-gradient(90deg,#ff2a1e,#ff6a3d)' : 'linear-gradient(90deg,#ff4d3d,#e0455a)';
        h.bossWrap.style.filter = bossFlash.current > 0.02 ? `drop-shadow(0 0 ${Math.round(10 * bossFlash.current)}px #ff3020)` : 'none';
      } else {
        h.bossWrap.style.opacity = '0';
      }
    }

    // earn loop: rank + progress toward the next rank. The bar SIZE varies now that
    // the ladder is progressive, so it is read per-rank rather than being a constant.
    const rank = rankForXp(careerXp.current);
    const into = xpIntoRank(careerXp.current);
    const bar  = xpBarSize(careerXp.current);
    if (h.rankText) {
      h.rankText.textContent = `${rank.toUpperCase()}  ·  ${into} / ${bar} XP`;
      h.rankText.style.color = RANK_COLORS[rank];
    }
    if (h.xpBar) {
      h.xpBar.style.width = `${Math.round((into / bar) * 100)}%`;
      h.xpBar.style.background = RANK_COLORS[rank];
    }
  }

  // ── Earn loop: XP per kill → 1000 → rank up → G$ ──
  function popXp(amount: number) {
    const i = xpPopHead.current = (xpPopHead.current + 1) % XP_POPS;
    const el = hud.current.xpPops[i];
    if (!el) return;
    el.textContent = `+${amount} XP`;
    el.style.transition = 'none';
    el.style.opacity = '1';
    el.style.transform = 'translate(-50%, 0)';
    void el.offsetHeight; // reflow so the float replays on rapid kills
    el.style.transition = 'opacity .9s ease-out, transform .9s ease-out';
    el.style.opacity = '0';
    el.style.transform = 'translate(-50%, -46px)';
  }

  function showRankUp(rank: Rank) {
    audio.reward();
    if (hud.current.rankUpRank) {
      hud.current.rankUpRank.textContent = rank.toUpperCase();
      hud.current.rankUpRank.style.color = RANK_COLORS[rank];
    }
    if (hud.current.rankUpG) hud.current.rankUpG.textContent = `+${gReward(rank)} G$`;
    const el = hud.current.rankUp;
    if (el) {
      el.style.opacity = '1';
      window.setTimeout(() => { if (el) el.style.opacity = '0'; }, 3200);
    }
  }

  function addXp(amount: number) {
    popXp(amount); // floating "+N" — the REAL value you'll be credited (see = get)
    const before = careerXp.current;
    const after = before + amount;
    careerXp.current = after; // the bar climbs LIVE as you kill — a running preview
    // Signed in: the SERVER owns rank + G$. The live bar previews what you're earning
    // (kills are real XP now, so it reconciles truthfully at op-end); the actual rank-up
    // and its payout are confirmed on the debrief, never guessed locally mid-fight.
    if (accountRank) return;
    // Sandbox / signed-out: the local total is the only source of truth — celebrate here.
    try { window.localStorage.setItem(XP_KEY, String(after)); } catch { /* private mode */ }
    for (const r of rankUpsBetween(before, after)) showRankUp(r);
  }

  // ── Story presence: the fight is where the story arrives, never a menu ──
  /** Queue a trigger's lines. Fires at most once per operation. */
  function say(trigger: PresenceTrigger) {
    if (storyFired.current.has(trigger)) return;
    storyFired.current.add(trigger);
    for (const line of linesFor(trigger)) voQueue.current.push(line);
  }

  /** One line at a time: radio static + subtitle, held long enough to read. */
  function pumpStory(now: number) {
    const h = hud.current;
    // Hold the whole story until a gesture has unlocked audio. Otherwise the
    // opening line is dequeued into silence (autoplay blocked) and never repeats.
    if (!audio.isUnlocked()) return;
    if (voQueue.current.length && now >= voUntil.current) {
      const line = voQueue.current.shift()!;
      audio.vo(line.id, line.speaker);
      // Voice only — no on-screen caption. Players found the radio text covering
      // the fight distracting, so the lines are heard, not shown. (The caption
      // element is kept and simply never revealed; set SHOW_STORY_CAPTIONS to
      // bring it back.)
      if (SHOW_STORY_CAPTIONS) {
        const meta = SPEAKER_META[line.speaker];
        if (h.subName) { h.subName.textContent = meta.name; h.subName.style.color = meta.color; }
        if (h.subText) h.subText.textContent = line.text;
        if (h.subWrap) h.subWrap.style.opacity = '1';
      }
      voStartedAt.current = now;
      voCurrentId.current = line.id;
      voUntil.current = now + Math.max(2.8, line.text.length * 0.055); // read-speed guess
    } else if (now >= voUntil.current && h.subWrap) {
      h.subWrap.style.opacity = '0';
      voCurrentId.current = null;
    }
    // Once the recording's real length is known, hold the caption for all of it —
    // the text-length guess cuts Valor off (he speaks slowly).
    const id = voCurrentId.current;
    if (id) {
      const d = audio.voDuration(id);
      if (d) voUntil.current = Math.max(voUntil.current, voStartedAt.current + d + 0.45);
    }
  }

  function restartMission() {
    closeDeathCard();
    holsterWeapon();               // pick the rifle back up
    // A fresh attempt gets a fresh second wind.
    refills.current = REFILLS;
    reviveAt.current = 0;
    paintRefills();
    storyFired.current.clear();
    voQueue.current.length = 0;
    voUntil.current = 0;
    voCurrentId.current = null;
    voStartedAt.current = 0;
    if (hud.current.subWrap) hud.current.subWrap.style.opacity = '0';
    sim.resetEncounter();
    sim.setAllActive(false);
    objective.current = 0;
    holdProgress.current = 0; lastReinforceAt.current = 0;
    briefingUntil.current = sim.time + 3.5;
    completeAt.current = -99;
    advanced.current = false;
    pos.current.set(START[0], EYE_STAND, START[1]);
    jumpState.current = initialJumpState(); feetVis.current = 0;
    yaw.current = 0; pitch.current = 0;
    vignetteHit.current = 0;
    if (hud.current.down) hud.current.down.style.opacity = '0';
    if (hud.current.complete) hud.current.complete.style.opacity = '0';
    staggerP.current = 0; staggerY.current = 0; shake.current = 0;
    shoveX.current = 0; shoveZ.current = 0;
    // survival: clear the field and reset the wave counter for a fresh run
    if (survival) {
      sim.despawnAll();
      survWave.current = 0; survState.current = 'intermission'; survNextAt.current = performance.now() + 3000;
      survOver.current = false; survInit.current = true;
      if (hud.current.survEnd) { hud.current.survEnd.style.opacity = '0'; hud.current.survEnd.style.pointerEvents = 'none'; }
    }
  }

  // Rotate the red damage indicator to point at where the shot came from.
  function showHitDir(fromDir: Vec3) {
    const el = hud.current.hitDir;
    if (!el) return;
    const [f, rr] = worldToLocalFwdRight(yaw.current, fromDir[0], fromDir[2]);
    el.style.opacity = '1';
    el.style.transform = `rotate(${Math.atan2(rr, f)}rad)`;
    window.setTimeout(() => { if (el) el.style.opacity = '0'; }, 500);
  }

  // ── Render ──
  return (
    <>
      <color attach="background" args={[theme.bg]} />
      <fog attach="fog" args={theme.fog} />
      <SkyDome top={theme.sky.top} bottom={theme.sky.bottom} />

      {/* low ash-lit sun + cold fill, then restrained practicals so darkness has
          shape. Point-light intensity is in physical units: single digits, not tens. */}
      <hemisphereLight args={theme.hemi} />
      <directionalLight
        ref={sunRef}
        position={[9, 16, 10]} intensity={theme.sun.intensity} color={theme.sun.color} castShadow={!minimal}
        shadow-mapSize={[lightFx ? 1024 : 2048, lightFx ? 1024 : 2048]}
        shadow-camera-left={-22} shadow-camera-right={22}
        shadow-camera-top={22} shadow-camera-bottom={-22}
        shadow-camera-far={70} shadow-bias={-0.0008}
      />
      {/* The sun's aim point. Authored ops all fit inside the shadow camera's ±22
          box around the origin, but an endless run walks hundreds of metres past it,
          so in endless both the light and this target ride along with the player. */}
      <object3D ref={sunTargetRef} />
      <directionalLight position={[-10, 7, -12]} intensity={theme.fill.intensity} color={theme.fill.color} />
      {/* `minimal` lifts ambient to pay back some of the light the practicals below
          are no longer providing, so the compound reads as dim rather than black. */}
      <ambientLight intensity={minimal ? theme.ambient * 1.9 : theme.ambient} />
      {/* practicals are ACCENTS, not floodlights: they shape darkness, not expose it.
          They are placed for the authored compound and sit near the origin with a 9-10m
          falloff, so in endless the player leaves them behind in the first room and they
          become four lights lighting nothing — while still costing every lit material a
          slot in its shader's light loop. Endless runs daylight and drops them.

          `minimal` drops them too, and this is the tier's biggest remaining lever.
          Cost here is PER PIXEL, not per object: three.js compiles NUM_POINT_LIGHTS
          from how many point lights are in the scene, so every lit fragment in the
          frame walks the whole list — and it does so whatever their intensity, which
          is why the two flash lights further down count even while dark. Six point
          lights plus two directionals plus a hemisphere is a heavy shader to run over
          every pixel of a compound, and NO quality tier was touching it: it is
          invisible to draw calls and triangle counts, which is exactly why the
          geometry work did not fix a phone that was fill-bound rather than
          vertex-bound. Dropping these four leaves the two flash lights, which have to
          stay — they are the "someone fired" read. */}
      {!endless && !isField && !minimal && <>
        <pointLight position={[0, 2.6, 12]} intensity={theme.practicalIntensity * 0.9} distance={9} decay={2} color={theme.practical} />
        <pointLight position={[0, 2.6, 4]} intensity={theme.practicalIntensity} distance={10} decay={2} color={theme.practical} />
        <pointLight position={[0, 2.6, -4]} intensity={theme.practicalIntensity} distance={10} decay={2} color={theme.practical} />
        <pointLight position={[-3, 2.6, -13]} intensity={theme.practicalIntensity * 0.9} distance={9} decay={2} color={theme.practical} />
      </>}

      {/* the land past the walls: hills rising above them, tree lines, houses, and
          grass on the floor. Scenery only — nothing in it collides (see Outskirts). */}
      <Outskirts style={outskirtsStyle} endless={endless} minimal={minimal} viewZ={viewZOf}
        field={isField && mission.bounds ? FIELD_OUTSKIRTS(mission.bounds, mission.field?.sea) : undefined} />
      {/* open country: grass, path, road, rocks, trees, cars, the fence (cover boxes
          are still the colliders — these meshes are built to sit on them) */}
      {isField && mission.bounds && (
        <FieldScenery cover={mission.cover} bounds={mission.bounds} path={mission.field?.path ?? []}
          road={mission.field?.road} sea={mission.field?.sea} minimal={minimal} lightFx={lightFx} viewPos={viewPosOf} clearings={clearings} />
      )}
      {/* walk-in buildings (their walls are already in the colliders: structureCover) */}
      {mission.structures?.map((st, i) => <House key={i} spec={st} viewPos={viewPosOf} />)}
      {mission.town && <TownScenery town={mission.town} viewPos={viewPosOf} />}
      {mission.farm && <FarmScenery farm={mission.farm} viewPos={viewPosOf} lightFx={lightFx} />}
      {mission.port && <PortScenery port={mission.port} viewPos={viewPosOf} lightFx={lightFx} />}
      {mapBus && <PinBeacons bus={mapBus} />}

      {/* armor plates / grenades dropped by the dead (placed per frame) */}
      {Array.from({ length: DROP_POOL }, (_, i) => (
        <group key={`drop${i}`} ref={(g) => { dropRefs.current[i] = g; }} visible={false}>
          {/* child 0 = plate, child 1 = grenade (the frame loop shows one) */}
          <ArmorPlateModel />
          <GrenadeModel pickup scale={1.2} />
        </group>
      ))}
      {/* spent cases */}
      {Array.from({ length: CASING_POOL }, (_, i) => (
        <mesh key={`case${i}`} ref={(m) => { casingRefs.current[i] = m; }} visible={false} frustumCulled={false}>
          <cylinderGeometry args={[0.0055, 0.0055, 0.024, 8]} />
          <meshStandardMaterial color="#c9a24a" metalness={0.85} roughness={0.3} />
        </mesh>
      ))}
      {/* grenades in flight */}
      {Array.from({ length: NADE_POOL }, (_, i) => (
        <GrenadeModel key={`nade${i}`} ref={(m) => { nadeRefs.current[i] = m; }} visible={false} castShadow />
      ))}
      {/* hold-to-throw arc + blast ring */}
      <GrenadeAimGuide ref={aimGuide} />
      {/* the blast: one hot, fast-growing flash ball */}
      <mesh ref={boomRef} visible={false}>
        <sphereGeometry args={[0.5, 16, 12]} />
        <meshBasicMaterial color="#ff9a3c" transparent opacity={0.9} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} />
      </mesh>

      {/* burned ground */}
      {/* endless rides this plane along under the player (see the endless flow), so
          the chain can run to -Z forever without an enormous floor */}
      <mesh ref={floorRef} rotation={[-Math.PI / 2, 0, 0]} receiveShadow visible={!isField}>
        <planeGeometry args={[FLOOR_W, endless ? ENDLESS_FLOOR_D : FLOOR_D]} />
        {/* World-space texturing pins the ground to the WORLD, not to the plane, so
            the endless floor can jump along Z to follow the player without the
            texture visibly sliding under their feet. */}
        <primitive object={shellMaterials.floor} attach="material" />
      </mesh>

      {/* compound walls: brick perimeter, plastered interior dividers, each capped
          with a concrete coping so the tops read as built, not sliced graybox */}
      {/* Keys are the box's own geometry, not its array index. Endless prunes rooms
          off the FRONT of this list, which shifts every later index and would make
          React re-render every wall in the world on each room advance — a hitch per
          doorway. Keyed this way, the walls that didn't change keep their identity. */}
      {/* (an open field's walls are just the invisible map edge: FieldScenery fences it) */}
      {(isField ? [] : LEVEL_WALLS).map((c, i) => (
        <group key={`w${c.x}_${c.z}_${c.w}_${c.d}`}>
          {/* Every wall SHARES one unit cube and is scaled to size. Authoring a fresh
              boxGeometry per wall allocates and frees a GPU buffer per wall — fine for
              a fixed mission, but endless streams rooms in and out continuously, so it
              meant churning ~10 GPU buffers every time the player crossed a doorway. */}
          <mesh geometry={UNIT_BOX} position={[c.x, c.h / 2, c.z]} scale={[c.w, c.h, c.d]} castShadow receiveShadow>
            <primitive object={i < 3 ? shellMaterials.brick : shellMaterials.plaster} attach="material" />
          </mesh>
          {/* The coping is a decorative cap on top of a wall. Endless drops it entirely:
              it doubles the wall mesh count and every one of those is a draw call, for a
              detail you do not read at all in a procedurally generated corridor. */}
          {!endless && (
            <mesh geometry={UNIT_BOX} position={[c.x, c.h + 0.02, c.z]} scale={[c.w + 0.14, 0.18, c.d + 0.14]} castShadow receiveShadow>
              <primitive object={shellMaterials.coping} attach="material" />
            </mesh>
          )}
        </group>
      ))}

      {/* cover: scorched planking */}
      {(isField ? [] : LEVEL_COVER).map((c) => (
        <mesh key={`c${c.x}_${c.z}_${c.w}_${c.d}`} geometry={UNIT_BOX} position={[c.x, c.h / 2, c.z]} scale={[c.w, c.h, c.d]} castShadow receiveShadow>
          <primitive object={shellMaterials.plank} attach="material" />
        </mesh>
      ))}

      {/* set dressing: barrels, crates, sandbags, rubble hugging the walls. Solid
          now — the footprints went into COLLIDERS above. Dropped on `minimal`
          (struggling desktop/laptop) to cut draw calls; the colliders stay, so on
          that tier alone the clutter is felt rather than seen. */}
      {!minimal && <SetDressing props={DRESSING} mats={propMaterials} />}

      {/* waypoint beacon at the current objective */}
      <group ref={waypointRef}>
        <mesh position={[0, 2.3, 0]}>
          <octahedronGeometry args={[0.34, 0]} />
          <meshBasicMaterial color="#37d0e0" transparent opacity={0.9} />
        </mesh>
        <mesh position={[0, 1.15, 0]}>
          <cylinderGeometry args={[0.05, 0.05, 2.3, 6]} />
          <meshBasicMaterial color="#37d0e0" transparent opacity={0.32} />
        </mesh>
      </group>

      {/* the hostage: a distinct unarmed friendly, marked cyan so it never reads
          as a target. Shown only on rescue ops; positioned each frame from the sim. */}
      <group ref={hostageRef} visible={false}>
        <mesh position={[0, 1.18, 0]} castShadow>
          <capsuleGeometry args={[0.22, 0.7, 4, 8]} />
          <meshStandardMaterial color="#8fdce6" emissive="#1c6c78" emissiveIntensity={0.5} roughness={0.7} />
        </mesh>
        <mesh position={[0, 1.72, 0]} castShadow>
          <sphereGeometry args={[0.17, 12, 12]} />
          <meshStandardMaterial color="#cfeef2" emissive="#2a7c88" emissiveIntensity={0.4} roughness={0.8} />
        </mesh>
        {/* floating friendly marker (downward chevron) */}
        <mesh position={[0, 2.15, 0]} rotation={[Math.PI, 0, 0]}>
          <coneGeometry args={[0.2, 0.32, 4]} />
          <meshBasicMaterial color="#37e0c0" transparent opacity={0.92} />
        </mesh>
      </group>

      {/* enemies: rifle-carrying operator rigs. Placeholder body, real animation —
          the mesh swaps out without touching clip names or the skeleton. */}
      {ENEMY_SLOTS.map((e, i) => (
        <group key={i} ref={(g) => { dummyRefs.current[i] = g; }} position={[e.pos[0], 0, e.pos[1]]}>
          <OperatorRig ref={(a) => { rigApis.current[i] = a; }} modelPath={OPERATOR_GLB} />
        </group>
      ))}

      {/* co-op teammates: same rig, no weapon tint — never a target, never
          hostile. Hidden by default; the frame loop's coop section decides
          each frame who (if anyone) occupies which slot. */}
      {(!!coop || !!ffa) && Array.from({ length: ffa ? FFA_MAX_PLAYERS - 1 : MAX_PARTY_SIZE - 1 }).map((_, i) => (
        <group key={`coop-${i}`} ref={(g) => { teammateRefs.current[i] = g; }} visible={false}>
          <OperatorRig ref={(a) => { teammateRigApis.current[i] = a; }} modelPath={OPERATOR_GLB} />
        </group>
      ))}

      {/* Your own soldier — drawn only in third person (the frame loop shows it).
          Always mounted so switching views is instant, not a model load. */}
      <group ref={selfRef} visible={false}>
        <OperatorRig ref={(a) => { selfRig.current = a; }} modelPath={OPERATOR_GLB} />
      </group>

      {/* viewmodel — the carried guns; the frame loop shows only the active one */}
      <group ref={vmRef}>
        {CARRIED.map((id) => gunMeshes[id] && (
          <primitive key={id} object={gunMeshes[id]} />
        ))}
        {/* The hands are children of each GUN (see gunMeshes), not of this group,
            so they ride the weapon through ADS, recoil and the wall pullback. What
            used to be here was a single 6cm cube of brown that the framing never
            actually put on screen. */}
      </group>

      {/* the weapon after you go down: in the world, not in your hands */}
      <group>
        {CARRIED.map((id) => dropMeshes[id] && (
          <primitive key={id} object={dropMeshes[id]} />
        ))}
      </group>

      {/* attachments: flashlight cone + laser line/dot (positioned each frame) */}
      <primitive object={flashLight} />
      <primitive object={flashLight.target} />
      <primitive object={laserLine} />
      <primitive object={laserDot} />

      {/* muzzle flash + light */}
      <pointLight ref={muzzleLight} distance={9} decay={2} intensity={0} color="#ffd39a" />
      <mesh ref={flashRef} visible={false}>
        <sphereGeometry args={[1, 8, 6]} />
        <meshBasicMaterial color="#ffdca0" transparent opacity={0.9} />
      </mesh>

      {/* enemy muzzle flashes + shared light */}
      <pointLight ref={eLight} distance={11} decay={2} intensity={0} color="#ffd089" />
      {Array.from({ length: EFLASH }).map((_, i) => (
        <mesh key={i} ref={(m) => { eFlashRefs.current[i] = m; }} visible={false}>
          <sphereGeometry args={[1, 8, 6]} />
          <meshBasicMaterial color="#ffe08a" transparent opacity={0.95} />
        </mesh>
      ))}

      {/* tracer lines: muzzle -> impact */}
      {Array.from({ length: BEAMS }).map((_, i) => (
        <mesh key={`b${i}`} ref={(m) => { beamRefs.current[i] = m; }} visible={false}>
          <boxGeometry args={[0.02, 0.02, 1]} />
          <meshBasicMaterial color="#ffe6a8" transparent opacity={0.85} />
        </mesh>
      ))}

      {/* bullets in flight: yours warm, theirs hot orange */}
      {Array.from({ length: BULLETS }).map((_, i) => (
        <mesh key={i} ref={(m) => { bulletRefs.current[i] = m; }} visible={false}>
          <boxGeometry args={[0.035, 0.035, 0.6]} />
          <meshBasicMaterial color="#ffe6a8" transparent opacity={0.95} />
        </mesh>
      ))}

      {/* impacts: sparks, dust, debris and the bullet holes they leave behind.
          Five instanced draw calls for the whole firefight, however heavy it gets. */}
      <primitive object={impactFx.group} />

      {/* ── bodycam post ── C3: the LIGHT stack drops N8AO (a whole normal re-render
          pass) and Bloom (a mipmap blur) — the two priciest effects — keeping only the
          cheap chromatic edge + vignette that sell the "lens". Used on touch AND on any
          desktop/laptop that can't hold framerate on the full stack (adaptive: see the
          PerformanceMonitor → `degraded` in ValorScene). Capable machines keep the full look. */}
      {/* Endless always takes the LIGHT stack. N8AO runs `enableNormalPass`, which is a
          second full render of the scene every frame — affordable on an authored op,
          not on top of a streamed four-room compound and a pool of skinned characters.
          It also buys least exactly here, on flat generated boxes. */}
      {/* `minimal` runs NO composer at all. Even the two-effect light stack is not
          cheap the way an effect count suggests: mounting a composer redirects the
          whole scene into an offscreen render target and then blits it back through
          each pass, so the frame pays several extra FULL-SCREEN reads and writes on
          top of the one it needed. That is pure fill cost, and fill is precisely what
          a struggling phone has least of. The chromatic edge and vignette are lens
          flavour; a playable frame rate is not. */}
      {/* ANTI-ALIASING. The canvas is created with antialias:false and every composer
          ran multisampling={0}, so NO tier had any edge smoothing at all: on a phone
          rendering at DPR 1–1.5 onto a 3x screen, every wall edge, rail and gun
          silhouette was a visible staircase that crawled as you turned. That is most
          of what read as "not sharp / not clean".

          Phones (lowSpec): FXAA REPLACES the chromatic aberration pass rather than
          joining it. Both are convolution effects, which postprocessing will not merge
          into one pass, so each costs a full-screen pass of its own — swapping them
          keeps the frame's pass count exactly where it was. At the phone's 0.0003
          offset the aberration was barely visible anyway; the edge smoothing is not.
          Desktop light stack: FXAA added (one cheap pass). Full stack: SMAA, which
          holds thin edges better than FXAA and is affordable on a machine already
          paying for N8AO. Minimal keeps no composer at all: that tier exists to cut
          full-screen passes. */}
      {minimal ? null : (lightFx || endless) ? (
        lowSpec ? (
          <EffectComposer multisampling={0}>
            <FXAA />
            <Vignette darkness={0.5} offset={0.3} blendFunction={BlendFunction.NORMAL} />
          </EffectComposer>
        ) : (
          <EffectComposer multisampling={0}>
            <FXAA />
            <ChromaticAberration offset={caOffset} radialModulation modulationOffset={0.35} blendFunction={BlendFunction.NORMAL} />
            <Vignette darkness={0.5} offset={0.3} blendFunction={BlendFunction.NORMAL} />
          </EffectComposer>
        )
      ) : (
        <EffectComposer multisampling={0} enableNormalPass>
          <N8AO aoRadius={1.4} intensity={2.6} distanceFalloff={1} quality="medium" color="#0a0a0e" />
          <Bloom intensity={0.18} luminanceThreshold={0.9} luminanceSmoothing={0.2} mipmapBlur />
          <SMAA />
          <ChromaticAberration offset={caOffset} radialModulation modulationOffset={0.35} blendFunction={BlendFunction.NORMAL} />
          <Noise premultiply blendFunction={BlendFunction.SCREEN} opacity={0.3} />
          <Vignette darkness={0.5} offset={0.3} blendFunction={BlendFunction.NORMAL} />
        </EffectComposer>
      )}
    </>
  );
}

/**
 * The Operations board (mission select). Soft-gated: every op up to your
 * furthest-unlocked is replayable; the rest are locked. Grouped by zone so the
 * three theatres of the campaign read at a glance.
 */
function MissionSelect({ current, progress, onPick, onSurvival, onGauntlet, gauntletUnlocked, onClose }: {
  current: number; progress: number; onPick: (i: number) => void; onSurvival: () => void;
  onGauntlet: () => void; gauntletUnlocked: boolean; onClose: () => void;
}) {
  const zones = CAMPAIGN.reduce<Record<string, { m: Mission; i: number }[]>>((acc, m, i) => {
    (acc[m.zone] ??= []).push({ m, i });
    return acc;
  }, {});
  const zoneOrder = Array.from(new Set(CAMPAIGN.map((m) => m.zone)));

  return (
    <div
      className="valor-menu"
      style={{ position: 'absolute', inset: 0, zIndex: 40, background: 'rgba(3,6,10,.985)', color: '#e9edf2', fontFamily: UI_FONT, cursor: 'auto', pointerEvents: 'auto', overflowY: 'auto', padding: '30px 24px 40px' }}
      onClick={onClose}
    >
      <div style={{ maxWidth: 760, margin: '0 auto' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 22 }}>
          <div>
            <div style={{ fontSize: 12, letterSpacing: 8, color: '#37d0e0' }}>Valor · CAMPAIGN</div>
            <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: 4 }}>OPERATIONS</div>
          </div>
          <button
            onClick={onClose}
            style={{ pointerEvents: 'auto', cursor: 'pointer', background: 'transparent', border: '1px solid #37d0e0', color: '#37d0e0', fontFamily: 'inherit', fontSize: 13, letterSpacing: 2, padding: '8px 14px', borderRadius: 5 }}
          >
            {iconRow('chevron', 'RESUME', 14)}
          </button>
        </div>

        {zoneOrder.map((zone) => {
          const theme = ZONE_THEMES[zone];
          return (
            <div key={zone} style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 12, letterSpacing: 5, color: theme?.practical ?? '#9fb4c8', marginBottom: 10, borderBottom: `1px solid ${theme?.practical ?? '#2a3440'}55`, paddingBottom: 6 }}>
                {zone}
              </div>
              <div style={{ display: 'grid', gap: 10 }}>
                {zones[zone].map(({ m, i }) => {
                  const locked = i > progress;
                  const cleared = i < progress;
                  const isCurrent = i === current;
                  const accent = m.boss ? '#e0455a' : '#37d0e0';
                  return (
                    <button
                      key={m.id}
                      disabled={locked}
                      onClick={() => !locked && onPick(i)}
                      style={{
                        pointerEvents: 'auto', textAlign: 'left', font: 'inherit',
                        cursor: locked ? 'not-allowed' : 'pointer',
                        display: 'flex', alignItems: 'center', gap: 14,
                        padding: '12px 16px', borderRadius: 7,
                        border: `1px solid ${isCurrent ? accent : locked ? '#1a2028' : '#2a3440'}`,
                        background: locked ? 'rgba(255,255,255,.015)' : isCurrent ? `${accent}14` : 'rgba(255,255,255,.04)',
                        opacity: locked ? 0.45 : 1, color: 'inherit',
                      }}
                    >
                      <div style={{ width: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', color: accent }}>
                        <Icon name={locked ? 'lock' : m.boss ? 'alert' : cleared ? 'check' : 'chevron'} size={18} />
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                          <span style={{ fontSize: 11, letterSpacing: 2, color: '#6f7d8c' }}>OP {i + 1}</span>
                          <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: 1, color: m.boss ? accent : '#e9edf2' }}>{m.name}</span>
                          {m.boss && <span style={{ fontSize: 10, letterSpacing: 2, color: accent, border: `1px solid ${accent}66`, padding: '1px 6px', borderRadius: 3 }}>BOSS</span>}
                        </div>
                        <div style={{ fontSize: 12, color: '#9fb4c8', marginTop: 3 }}>{locked ? 'clear the previous operation to unlock' : m.brief}</div>
                      </div>
                      <div style={{ fontSize: 10, letterSpacing: 2, color: isCurrent ? accent : cleared ? '#5fe0a8' : '#6f7d8c' }}>
                        {isCurrent ? 'CURRENT' : cleared ? 'CLEARED' : locked ? 'LOCKED' : 'READY'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}

        {/* Survival — always available, sits apart from the campaign */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, letterSpacing: 5, color: '#ff5a52', marginBottom: 10, borderBottom: '1px solid #ff5a5255', paddingBottom: 6 }}>ENDLESS</div>
          <button
            onClick={onSurvival}
            style={{ pointerEvents: 'auto', textAlign: 'left', font: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 14, width: '100%', padding: '12px 16px', borderRadius: 7, border: '1px solid #ff5a5255', background: 'rgba(255,90,82,.08)', color: 'inherit' }}
          >
            <div style={{ width: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ff5a52' }}><Icon name="infinity" size={20} /></div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: 1, color: '#ff8a7a' }}>SURVIVAL</span>
                <span style={{ fontSize: 10, letterSpacing: 2, color: '#ff5a52', border: '1px solid #ff5a5266', padding: '1px 6px', borderRadius: 3 }}>THE KILL-HOUSE</span>
              </div>
              <div style={{ fontSize: 12, color: '#9fb4c8', marginTop: 3 }}>endless waves · every kill still pays XP · how long can you hold?</div>
            </div>
            <div style={{ fontSize: 10, letterSpacing: 2, color: '#ff5a52' }}>OPEN</div>
          </button>

          {/* Gauntlet — the prestige, ranked tier. Locked until the campaign is done. */}
          <button
            onClick={() => gauntletUnlocked && onGauntlet()}
            disabled={!gauntletUnlocked}
            style={{ pointerEvents: 'auto', textAlign: 'left', font: 'inherit', cursor: gauntletUnlocked ? 'pointer' : 'not-allowed', display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginTop: 10, padding: '12px 16px', borderRadius: 7, border: `1px solid ${gauntletUnlocked ? '#e0b737' : '#2a3440'}`, background: gauntletUnlocked ? 'rgba(224,183,55,.08)' : 'rgba(255,255,255,.015)', opacity: gauntletUnlocked ? 1 : 0.5, color: 'inherit' }}
          >
            <div style={{ width: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', color: gauntletUnlocked ? '#e0b737' : '#6f7d8c' }}><Icon name={gauntletUnlocked ? 'alert' : 'lock'} size={20} /></div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: 1, color: gauntletUnlocked ? '#e6c766' : '#9fb4c8' }}>GAUNTLET</span>
                <span style={{ fontSize: 10, letterSpacing: 2, color: '#e0b737', border: '1px solid #e0b73766', padding: '1px 6px', borderRadius: 3 }}>RANKED</span>
              </div>
              <div style={{ fontSize: 12, color: '#9fb4c8', marginTop: 3 }}>{gauntletUnlocked ? 'harder every wave · your best run climbs the season leaderboard' : 'finish the campaign to unlock the ranked Gauntlet'}</div>
            </div>
            <div style={{ fontSize: 10, letterSpacing: 2, color: gauntletUnlocked ? '#e0b737' : '#6f7d8c' }}>{gauntletUnlocked ? 'RANKED' : 'LOCKED'}</div>
          </button>
        </div>

        <div style={{ fontSize: 11, color: '#4a5763', letterSpacing: 1, textAlign: 'center', marginTop: 8 }}>
          selecting an operation restarts it from the breach · press M to toggle this board
        </div>
      </div>
    </div>
  );
}

/** Server-authoritative reward for a cleared op (a structural subset of the app's
 *  FightReward). The debrief shows THIS — the real XP / rank-up / G$ — never a local
 *  guess, so a rank-up and its G$ only ever appear when the server actually paid them. */
export interface OpReward {
  xpAwarded: number;
  rankedUp: boolean;
  newRank: string | null;
  gAwarded: number;      // rank-up G$ actually credited (0 unless a real rank-up landed)
  bountyAwarded: number; // first-clear G$ actually credited
  firstClear: boolean;
}

/**
 * The between-mission debrief. After an op is cleared this takes over: it shows
 * the story lead-in for what's next and lets the player DEPLOY into it, RETRY the
 * op they just finished, or EXIT to the Operations board. On the last op it
 * becomes the campaign's ending instead.
 */
function MissionDebrief({ mode, cleared, next, reward, card, onDeploy, onRetry, onExit }: {
  mode: 'next' | 'finale' | 'end'; cleared: Mission; next: Mission | null; reward: OpReward | null; card: RunCard | null;
  onDeploy: () => void; onRetry: () => void; onExit: () => void;
}) {
  const btn = (color: string): React.CSSProperties => ({
    pointerEvents: 'auto', cursor: 'pointer', background: 'transparent', border: `1px solid ${color}`,
    color, fontFamily: 'inherit', fontSize: 12, letterSpacing: 3, padding: '11px 22px', borderRadius: 5,
  });
  // One screen, no scrolling: what you got, how it went, what's next, and go.
  // The next op's long story lives in its own briefing when it starts; here it's
  // just the name and a one-line brief.
  const chip = (text: string, color: string) => (
    <span style={{ fontSize: 11, letterSpacing: 2, fontWeight: 700, color, padding: '3px 9px', borderRadius: 999, border: `1px solid ${color}55`, background: `${color}14`, whiteSpace: 'nowrap' }}>{text}</span>
  );
  const rewards = reward && (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
      {chip(`+${reward.xpAwarded} XP`, '#5fe0a8')}
      {reward.bountyAwarded > 0 && chip(`${reward.firstClear ? 'FIRST CLEAR' : 'BOUNTY'} +${reward.bountyAwarded} G$`, '#ffcf5f')}
      {reward.rankedUp && reward.newRank && chip(`RANK UP → ${reward.newRank.toUpperCase()} +${reward.gAwarded} G$`, '#37d0e0')}
    </div>
  );
  return (
    <div className="valor-menu" style={{ position: 'absolute', inset: 0, zIndex: 40, background: 'rgba(3,6,10,.97)', color: '#e9edf2', fontFamily: UI_FONT, cursor: 'auto', pointerEvents: 'auto', display: 'flex', overflowY: 'auto', padding: '14px 16px' }}>
      <div style={{ maxWidth: 620, textAlign: 'center', margin: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        {mode === 'finale' ? (
          <>
            <div>
              <div style={{ fontSize: 12, letterSpacing: 8, color: '#9fb4c8' }}>THE FIRE IS OUT</div>
              <div className="vrs-dtitle" style={{ fontSize: 40, fontWeight: 800, letterSpacing: 5, marginTop: 4, color: '#ff5a47' }}>VALOR IS DEAD</div>
              <div style={{ fontSize: 14, color: '#c6b4ae', letterSpacing: 1, lineHeight: 1.6, marginTop: 8 }}>You walked all the way into the dark and out the other side. The radio is quiet now. Ashfall can begin again.</div>
            </div>
            {rewards}
            {card && <RunStatsCard card={card} hideXp />}
            {next && (
              <div style={{ fontSize: 12, letterSpacing: 3, color: '#37d0e0' }}>
                BUT HIS CREW RAN FOR THE ROAD · {next.op} · {next.name}
              </div>
            )}
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
              {next && <button data-pad-default onClick={onDeploy} style={{ ...btn('#37d0e0'), background: 'rgba(55,208,224,.12)', fontWeight: 700 }}>{iconRow('play', 'CONTINUE', 13)}</button>}
              <button onClick={onRetry} style={btn('#ff8a7a')}>{iconRow('refresh', 'REPLAY FINALE', 14)}</button>
              <button onClick={onExit} style={btn('#9fb4c8')}>{iconRow('menu', 'OPERATIONS', 14)}</button>
            </div>
          </>
        ) : mode === 'end' ? (
          <>
            <div style={{ fontSize: 12, letterSpacing: 6, color: '#5fe0a8' }}>{cleared.name} · CLEARED</div>
            <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: 3, margin: '10px 0 8px' }}>{cleared.zone}</div>
            <div style={{ fontSize: 14, color: '#c7d2dc', letterSpacing: 0.3 }}>The road keeps going. More of it is coming.</div>
            {rewards}
            {card && <RunStatsCard card={card} hideXp />}
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button data-pad-default onClick={onRetry} style={btn('#9fb4c8')}>{iconRow('refresh', 'REPLAY', 14)}</button>
              <button onClick={onExit} style={btn('#6f7d8c')}>{iconRow('menu', 'OPERATIONS', 14)}</button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <div style={{ fontSize: 12, letterSpacing: 5, color: '#5fe0a8', fontWeight: 700 }}>{cleared.name} · CLEARED</div>
              {rewards}
            </div>
            {card && <RunStatsCard card={card} hideXp />}
            <div>
              <div style={{ fontSize: 11, letterSpacing: 5, color: '#37d0e0' }}>NEXT · {next?.op}</div>
              <div className="vrs-dtitle" style={{ fontSize: 28, fontWeight: 800, letterSpacing: 3, marginTop: 2 }}>{next?.name}</div>
              {next?.brief && <div style={{ fontSize: 12, color: '#8c99a6', letterSpacing: 1, marginTop: 4 }}>{next.brief}</div>}
            </div>
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button onClick={onDeploy} style={{ ...btn('#37d0e0'), background: 'rgba(55,208,224,.12)', fontWeight: 700 }}>{iconRow('play', 'DEPLOY', 13)}</button>
              <button onClick={onRetry} style={btn('#9fb4c8')}>{iconRow('refresh', 'RETRY', 14)}</button>
              <button onClick={onExit} style={btn('#6f7d8c')}>{iconRow('menu', 'EXIT', 14)}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Server-authoritative pricing mirror (display only; /survival/rearm is the truth).
const rearmCostPreview = (action: RearmAction, wave: number): number => {
  const w = Math.max(0, wave);
  if (action === 'revive') return Math.min(3 + Math.floor(w / 2), 15);
  if (action === 'waveskip') return Math.min(3 + Math.floor(w / 3), 12);
  return 2; // restock
};

/**
 * Survival re-arm controls (B1 G$ sink). Self-contained + only mounted when a
 * wallet is present, so `/dev/verb` (sandbox, no wallet providers) never calls the
 * wallet hooks. Polls the sim's mission hook to know the wave + whether the player
 * is down, charges G$ via the session allowance, then applies the paid effect
 * through the __valorRevive/Resupply/WaveSkip bridge.
 */
function SurvivalRearmControls({ walletAddress }: { walletAddress: string }) {
  const { arm, rearm, armed, capG, pending } = useSurvivalRearm(walletAddress);
  const [hud, setHud] = useState<{ survival: boolean; gauntlet: boolean; wave: number; survOver: boolean }>({ survival: false, gauntlet: false, wave: 0, survOver: false });
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = setInterval(() => {
      const m = (window as unknown as { __valorMission?: () => { survival?: boolean; gauntlet?: boolean; wave?: number; survOver?: boolean } }).__valorMission?.();
      if (m) setHud({ survival: !!m.survival, gauntlet: !!m.gauntlet, wave: m.wave ?? 0, survOver: !!m.survOver });
    }, 400);
    return () => clearInterval(id);
  }, []);

  // Re-arm is a PRACTICE-only sink. The ranked Gauntlet is pure skill — no buying
  // your way back — so the leaderboard it feeds stays legitimate.
  if (!hud.survival || hud.gauntlet) return null;

  const bridge = window as unknown as { __valorRevive?: () => boolean; __valorResupply?: () => boolean; __valorWaveSkip?: () => boolean };

  const doRearm = async (action: RearmAction) => {
    if (busy || pending) return;
    setBusy(true); setMsg(action === 'revive' ? 'reviving…' : 'paying…');
    try {
      if (!armed) await arm(20);                        // one signature per run (cap 20 G$)
      const res = await rearm(action, hud.wave);
      const ok = action === 'revive' ? bridge.__valorRevive?.() : action === 'restock' ? bridge.__valorResupply?.() : bridge.__valorWaveSkip?.();
      setMsg(ok ? `−${res.cost_g} G$` : 'not available');
    } catch (e) {
      setMsg(e instanceof NeedArmError ? 'arm more G$' : ((e as Error)?.message ?? 're-arm failed'));
    } finally {
      setBusy(false);
      setTimeout(() => setMsg(''), 2600);
    }
  };

  const chip = (label: string, action: RearmAction, color: string): React.ReactNode => (
    <button onClick={() => doRearm(action)} disabled={busy || pending} style={{
      pointerEvents: 'auto', cursor: busy ? 'wait' : 'pointer', background: 'rgba(10,14,20,.72)',
      border: `1px solid ${color}`, color, fontFamily: 'inherit', fontSize: 12, letterSpacing: 2,
      padding: '9px 14px', borderRadius: 6, opacity: busy || pending ? 0.55 : 1,
      // Live on screen for the whole survival run, so it takes the frost rule.
      ...frost(6, 'rgba(10,14,20,.92)'),
    }}>{label}</button>
  );

  // Down → offer REVIVE above the survEnd overlay (z50 > survEnd's z40).
  if (hud.survOver) {
    return (
      // At the bottom edge: the overrun screen's stat card fills the middle.
      <div style={{ position: 'absolute', inset: 0, zIndex: 50, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          {chip(busy ? 'REVIVING…' : `REVIVE — ${rearmCostPreview('revive', hud.wave)} G$`, 'revive', '#5fe0a8')}
          {msg && <div style={{ fontSize: 11, color: '#9fb4c8', letterSpacing: 1 }}>{msg}</div>}
        </div>
      </div>
    );
  }

  // Mid-run → a small re-arm bar (resupply + skip) at bottom-centre.
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 96, zIndex: 30, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, pointerEvents: 'none' }}>
      {chip(`RESUPPLY ${rearmCostPreview('restock', hud.wave)} G$`, 'restock', '#37d0e0')}
      {chip(`SKIP WAVE ${rearmCostPreview('waveskip', hud.wave)} G$`, 'waveskip', '#e0b737')}
      <div style={{ fontSize: 10, color: armed ? '#5fe0a8' : '#6f7d8c', letterSpacing: 1, pointerEvents: 'none' }}>
        {armed ? `ARMED ${capG} G$` : 'tap to arm'}{msg ? ` · ${msg}` : ''}
      </div>
    </div>
  );
}

/**
 * Prestige Gauntlet run controller (B2). Self-contained, only mounted with a wallet.
 * Watches the sim's mission hook: gets a server run token as the run begins, and on
 * death submits waves+kills (server validates elapsed time before recording). Shows
 * a ranked result card + the season leaderboard. No re-arm here — the Gauntlet is
 * pure skill, so its board stays honest.
 */
function GauntletRunController({ walletAddress }: { walletAddress: string }) {
  const { start, submit, leaderboard, season } = useGauntlet(walletAddress);
  const tokenRef = useRef<string | null>(null);
  const submittedRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  const [status, setStatus] = useState<'idle' | 'locked' | 'live' | 'result'>('idle');
  const [result, setResult] = useState<{ waves: number; best: number } | null>(null);
  const [board, setBoard] = useState<GauntletBoardRow[]>([]);
  const [seasonInfo, setSeasonInfo] = useState<SeasonInfo | null>(null);

  useEffect(() => {
    const id = setInterval(async () => {
      const m = (window as unknown as { __valorMission?: () => { gauntlet?: boolean; wave?: number; survOver?: boolean; kills?: number } }).__valorMission?.();
      if (!m || !m.gauntlet) return;

      // A fresh run (remount via AGAIN) resets wave to 0 with the player alive.
      if (!m.survOver && (m.wave ?? 0) === 0 && (tokenRef.current || submittedRef.current)) {
        tokenRef.current = null; submittedRef.current = null; setResult(null); setStatus('idle');
      }
      // Claim a run token as EARLY as possible so started_at ≈ real run start.
      if (!m.survOver && !tokenRef.current && !startingRef.current) {
        startingRef.current = true;
        try {
          const r = await start();
          if ('locked' in r) setStatus('locked');
          else { tokenRef.current = r.token; setStatus('live'); }
        } catch { /* offline — the run still plays, it just won't rank */ }
        finally { startingRef.current = false; }
      }
      // Submit once, on death.
      if (m.survOver && tokenRef.current && submittedRef.current !== tokenRef.current) {
        const tok = tokenRef.current; submittedRef.current = tok;
        const waves = Math.max(0, (m.wave ?? 1) - 1);
        const kills = m.kills ?? 0;
        try {
          const res = await submit(tok, waves, kills);
          setResult({ waves: res.waves, best: res.seasonBest });
        } catch { setResult({ waves, best: 0 }); }
        setStatus('result');
        leaderboard('weekly').then(setBoard).catch(() => { /* board optional */ });
        season().then(setSeasonInfo).catch(() => { /* season optional */ });
      }
    }, 500);
    return () => clearInterval(id);
  }, [start, submit, leaderboard]);

  if (status === 'locked') {
    return (
      <div style={{ position: 'absolute', left: 0, right: 0, top: 70, zIndex: 45, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ background: 'rgba(20,16,4,.82)', border: '1px solid #e0b73766', color: '#e6c766', fontSize: 11, letterSpacing: 1, padding: '7px 12px', borderRadius: 6, ...frost(6, 'rgba(20,16,4,.94)') }}>
          not ranked — finish the campaign to unlock the Gauntlet
        </div>
      </div>
    );
  }

  if (status === 'result' && result) {
    const short = (name: string | null, addr: string) => name || `${addr.slice(0, 6)}…${addr.slice(-4)}`;
    const s = seasonInfo?.season;
    const pool = s && s.prize_pool_g > 0 ? s : null;
    // With a funded season, show the windowed board + est payouts; else the weekly board.
    const seasonRows = seasonInfo?.leaderboard ?? [];
    const mine = walletAddress ? seasonRows.find((e) => e.wallet_address.toLowerCase() === walletAddress.toLowerCase()) : undefined;
    return (
      <div style={{ position: 'absolute', left: 0, right: 0, top: 46, zIndex: 50, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
        <div style={{ pointerEvents: 'auto', width: 312, maxWidth: '88vw', background: 'rgba(14,12,4,.92)', border: '1px solid #e0b73755', borderRadius: 10, padding: '14px 16px', color: '#e9edf2', fontFamily: UI_FONT, ...frost(8, 'rgba(14,12,4,.97)') }}>
          <div style={{ fontSize: 11, letterSpacing: 5, color: '#e0b737' }}>GAUNTLET · RANKED</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '6px 0 10px' }}>
            <span style={{ fontSize: 34, fontWeight: 800, color: '#e6c766' }}>{result.waves}</span>
            <span style={{ fontSize: 12, color: '#9fb4c8' }}>waves · season best {result.best}</span>
          </div>
          {pool && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(224,183,55,.10)', border: '1px solid #e0b73733', borderRadius: 7, padding: '7px 10px', marginBottom: 10 }}>
              <span style={{ fontSize: 11, letterSpacing: 2, color: '#e6c766' }}>{pool.name} · POOL {pool.prize_pool_g} G$</span>
              {mine ? <span style={{ fontSize: 11, color: mine.est_payout_g > 0 ? '#5fe0a8' : '#9fb4c8' }}>#{mine.rank} · ~{mine.est_payout_g} G$</span> : null}
            </div>
          )}
          <div style={{ fontSize: 10, letterSpacing: 3, color: '#7f8c99', borderBottom: '1px solid #2a3440', paddingBottom: 5, marginBottom: 6 }}>
            {pool ? `SEASON · ${pool.active ? 'LIVE' : 'CLOSED'}` : 'THIS WEEK'}
          </div>
          {pool && seasonRows.length > 0 ? (
            seasonRows.slice(0, 6).map((r) => (
              <div key={r.wallet_address} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '2px 0', color: r.rank === 1 ? '#e6c766' : '#c7d2dc' }}>
                <span>{r.rank}. {short(r.username, r.wallet_address)}</span>
                <span>{r.best}{r.est_payout_g > 0 ? <span style={{ color: '#5fe0a8' }}> · {r.est_payout_g} G$</span> : null}</span>
              </div>
            ))
          ) : board.length === 0 ? (
            <div style={{ fontSize: 11, color: '#6f7d8c' }}>be the first on the board</div>
          ) : board.slice(0, 6).map((r, i) => (
            <div key={r.wallet_address} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '2px 0', color: i === 0 ? '#e6c766' : '#c7d2dc' }}>
              <span>{i + 1}. {short(r.username, r.wallet_address)}</span><span>{r.best}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return null;
}

export function ValorScene({ onOpStart, onOpCleared, onOpFailed, startMission, resumeLevel, walletAddress, accountRank, accountXp, equippedGun, equippedSidearm, equippedAmmo, equippedMods, fieldKit, onExit, onReady, endless, seasonal, coop, ffa, supplies, onSupplyUsed }: {
  /** Fires once, the first time the world has been built and drawn its first
   *  frames (the deploy cover lifting). Pages hold their loading screen until then. */
  onReady?: () => void;
  /** The pistol the player swaps to (an equipped bought pistol, else the service
   *  sidearm). Replaces the default sidearm swap; an op's authored secondary
   *  (an SMG, a rifle) still wins. */
  equippedSidearm?: GunId;
  /** Armor plates and grenades the player BOUGHT, brought into this fight (capped
   *  to what can be carried). Read once when a fight starts. */
  supplies?: { plates: number; grenades: number };
  /** One bought plate was fitted / one bought grenade thrown — deduct it from the
   *  player's account. Free pickups from enemies never call this. */
  onSupplyUsed?: (kind: 'plate' | 'grenade') => void;
  /** Boot straight into an ENDLESS run on the generated room chain, bypassing the
   *  campaign entirely. Present for Campaign Endless and the Seasonal Campaign;
   *  absent everywhere else. */
  endless?: EndlessOpts;
  /** Co-op Endless (party mode) — present only when `endless` is also present
   *  AND the run is a party, not solo. See `CoopOpts`. */
  coop?: CoopOpts;
  /** Boot straight into a FREE-FOR-ALL round on the open map (see `FfaOpts`).
   *  The page owns the connection, the lobby and the round's HUD. */
  ffa?: FfaOpts;
  /** Label the run as the Seasonal Campaign rather than Campaign Endless. Cosmetic
   *  only — the rules difference lives in what the page passes as `endless`
   *  (seasonal always starts at wave 1 and never resumes). */
  seasonal?: boolean;
  /** Leave the fight entirely and return to the mode-select page (Campaign /
   *  Live PvP / Challenge). `/fight` wires this to router.push('/battle'). In a
   *  standalone PWA there is NO browser back button, so this is the only way out —
   *  surfaced both as a HUD "EXIT" button and inside the pause menu. */
  onExit?: () => void;
  /** Fires when a campaign op BEGINS (1-based level) — `/fight` uses it to open a
   *  server-authoritative fight session (the anti-forgery token). Resolves TRUE once a
   *  session is confirmed (or the player is signed out); FALSE if the server can't be
   *  reached, which puts the scene on a Retry gate instead of into an uncounted run.
   *  Omitted at `/dev/verb`. */
  onOpStart?: (level: number) => Promise<boolean | 'verify'> | void;
  /** Fires when a campaign op is cleared — `/fight` uses it to record the real,
   *  server-authoritative reward (XP → rank → G$). Omitted at `/dev/verb`, which
   *  stays a self-contained sandbox. */
  onOpCleared?: (level: number, stats?: { kills: number; headshots: number }) => Promise<OpReward | null> | void;
  /** Fires when the player is KILLED on a campaign op (once per death). `/fight` uses
   *  it to record the loss on-chain (player as loser) via the sessionless flat path,
   *  which never touches the op token — the in-place retry still clears for full
   *  reward. Omitted at `/dev/verb`. */
  onOpFailed?: (stats?: { kills: number; headshots: number }) => void;
  /** Boot straight into this operation index (chosen on the external Operations
   *  list). Selection lives OUTSIDE the game, so we drop right into the op. */
  startMission?: number;
  /** Server-authoritative campaign progress (pve_level = ops cleared). When no op is
   *  chosen, RESUME here — survives a sign-out that cleared local storage, and unlocks
   *  the board up to it (so progress is never lost to a fresh device/session). */
  resumeLevel?: number;
  /** Signed-in wallet — enables the Survival re-arm G$ sink (B1). Omitted at
   *  `/dev/verb` (sandbox) so the re-arm controls + wallet hooks never mount there. */
  walletAddress?: string;
  /** The real account rank + XP-into-rank (C1). When present, the in-game rank bar
   *  reflects your true server standing instead of a local number. */
  accountRank?: Rank;
  accountXp?: number;
  /** The player's equipped marketplace gun (A). Raises the floor of each op's
   *  issued weapon — you carry whichever tier is higher. Omitted at `/dev/verb`. */
  equippedGun?: GunId;
  /** The player's equipped ammo + stat attachments (B) — folded into gun stats
   *  and, for incendiary, a burn DoT. Omitted at `/dev/verb`. */
  equippedAmmo?: AmmoId;
  equippedMods?: Partial<Record<AttachmentSlot, AttachmentId>>;
  /** Standard-issue field kit chosen on the Loadout screen (flashlight / NVG /
   *  laser), fitted on top of whatever the op issues. */
  fieldKit?: Attachment[];
} = {}) {
  // Server progress (ops cleared), clamped to a valid campaign index — the resume
  // target and the unlock floor.
  const serverResume = typeof resumeLevel === 'number' && resumeLevel >= 0
    ? Math.min(resumeLevel, CAMPAIGN.length - 1) : -1;
  const hud = useRef<Hud>({
    root: null, ammo: null, fireMode: null, weapon: null, loadout: null, attachments: null, nvgTint: null, scope: null, reload: null, reloadBar: null, reloadHint: null, hit: null,
    ch: { t: null, b: null, l: null, r: null, c: null }, lock: null, kills: null,
    healthFill: null, refills: null, vignette: null, hitDir: null, down: null, arrows: [],
    armorFill: null, armorVignette: null, kitCount: null, plateBar: null, plateBarFill: null, pickupText: null,
    slotCard: [], slotAmmo: [], slotMode: [], slotReload: [], dockPlate: null, dockPlateCount: null, dockPlateFill: null, dockNade: null, dockNadeCount: null, nadeBtn: null, armorP1: null, armorP2: null,
    barRoot: [], barTrail: [], barFill: [],
    objText: null, survEnd: null, survEndText: null, waveHud: null, waveLabel: null, waveRooms: null, waveDone: null, waveDoneText: null, waveDoneSub: null, objArrow: null, briefing: null, complete: null, perf: null,
    runCard: null, showDeathCard: null, deathSkip: false, showEndCard: null,
    lockReticle: null,
    adsBtn: null,
    crouchBtn: null,
    attachChips: {},
    activeAttachments: [],
    rankText: null, xpBar: null, xpPops: [], rankUp: null, rankUpRank: null, rankUpG: null,
    subWrap: null, subName: null, subText: null,
    bossWrap: null, bossName: null, bossFill: null,
  });

  // Mobile is a first-class target (Marvy's note): a left move-stick, a right
  // look-pad, and fire/ADS/reload buttons write into this, read by FpsWorld.
  const controls = useRef<Controls>({ moveX: 0, moveY: 0, lookX: 0, lookY: 0, aim: loadAimSettings(), view: loadCameraView(), fire: false, ads: false, crouch: false, reload: false, fireMode: false, swap: false, jump: false, sprint: false, runLock: false, grenade: false, plate: false, nadeHold: false, toggle: [], lockCycle: false, slotTap: null, tapAimX: null, tapAimY: null });
  const audio = useMemo(() => new FpsAudio(), []);
  useEffect(() => () => audio.dispose(), [audio]);

  // ── Mission campaign (slice 8): run CAMPAIGN[missionIndex]; complete → next ──
  // A `startMission` (from the external Operations list) wins over the resume slot.
  const [missionIndex, setMissionIndex] = useState(() => {
    if (typeof startMission === 'number' && startMission >= 0 && startMission < CAMPAIGN.length) return startMission;
    if (serverResume >= 0) return serverResume; // resume at the server's next op (survives sign-out)
    try { const v = Number(window.localStorage.getItem(CAMPAIGN_KEY)); if (Number.isFinite(v) && v >= 0 && v < CAMPAIGN.length) return v; } catch { /* private mode */ }
    return 0;
  });
  const [campaignDone, setCampaignDone] = useState(false);
  // How far you've unlocked (soft gating). Never behind the op you started on OR the
  // server's cleared progress, so a chosen op is always reachable and progress isn't
  // lost when local storage is cleared.
  const [progress, setProgress] = useState(() => {
    try {
      const p = Number(window.localStorage.getItem(PROGRESS_KEY));
      const m = Number(window.localStorage.getItem(CAMPAIGN_KEY));
      return Math.min(CAMPAIGN.length, Math.max(Number.isFinite(p) ? p : 0, Number.isFinite(m) ? m : 0, startMission ?? 0, serverResume, 0));
    } catch { return Math.max(startMission ?? 0, serverResume, 0); }
  });
  const [runNonce, setRunNonce] = useState(0); // bump to remount = restart the op
  const [selectOpen, setSelectOpen] = useState(false);
  const [paused, setPaused] = useState(false); // C4: deliberate pause menu (Esc / ⏸)
  // The map (ui/Minimap): minimap in the corner, full map on Tab. Open, it pauses.
  const mapBus = useRef<MapBus>(newMapBus());
  const [mapOpen, setMapOpen] = useState(false);
  const menuOpenRef = useRef(false); // read by FpsWorld's frame loop to pause
  const setSelect = (v: boolean) => {
    menuOpenRef.current = v; setSelectOpen(v);
    if (v) { try { document.exitPointerLock?.(); } catch { /* ignore */ } }
  };
  const [mode, setMode] = useState<'campaign' | 'survival' | 'gauntlet' | 'endless' | 'ffa'>(ffa ? 'ffa' : endless ? 'endless' : 'campaign');
  const [debrief, setDebrief] = useState<null | 'next' | 'finale' | 'end'>(null);
  const [lastReward, setLastReward] = useState<OpReward | null>(null); // real server reward for the debrief
  const missionStartWall = useRef(performance.now()); // for the op's clear time
  // Latest onOpStart in a ref so firing it can't churn the op-start effect's deps.
  const onOpStartRef = useRef(onOpStart);
  onOpStartRef.current = onOpStart;
  // ── Server-readiness gate ──
  // A campaign op must open a server session (the token that makes it count) BEFORE the
  // fight begins. We freeze the sim and show a "connecting / retry" screen until that
  // token is confirmed, so a cold or asleep server can never let you play a run that
  // silently won't count. 'ok' = clear to fight; 'connecting' / 'error' = frozen.
  const [gate, setGate] = useState<'ok' | 'connecting' | 'error' | 'verify'>('ok');
  const gateRef = useRef(false);             // read by the frame loop to freeze the sim
  const gateConnectRef = useRef<(() => void) | null>(null); // Retry re-runs this
  // The PREVIOUS op's completion request. Starting the next op must wait for it: clearing
  // op N advances pve_level SERVER-side, and op N+1's session-start is unlock-gated
  // (level ≤ pve_level+1). Deploying before the clear records would 403 the next op and
  // strand the player on the gate — this ordering closes that race.
  const pendingClear = useRef<Promise<unknown> | null>(null);
  useEffect(() => {
    missionStartWall.current = performance.now();
    // Only campaign ops carry a server session; survival/gauntlet aren't gated here, and
    // /dev/verb (no onOpStart) plays ungated too.
    if (mode !== 'campaign' || !onOpStartRef.current) { setGate('ok'); gateRef.current = false; return; }
    const level = missionIndex + 1;
    let cancelled = false;
    const connect = () => {
      setGate('connecting'); gateRef.current = true;
      (async () => {
        // Let the prior op's clear finish recording first (bounded, so a slow/hung one
        // can't strand us — the unlock check + Retry cover the rest).
        if (pendingClear.current) {
          await Promise.race([pendingClear.current.catch(() => {}), new Promise((r) => setTimeout(r, 12000))]);
        }
        if (cancelled) return;
        const ok = await Promise.resolve(onOpStartRef.current?.(level));
        if (cancelled) return;
        if (ok === 'verify') { setGate('verify'); gateRef.current = true; }
        else if (ok === false) { setGate('error'); gateRef.current = true; } // frozen, offer Retry
        else { setGate('ok'); gateRef.current = false; missionStartWall.current = performance.now(); }
      })();
    };
    gateConnectRef.current = connect;
    connect();
    return () => { cancelled = true; };
  }, [missionIndex, runNonce, mode]);
  const retryConnect = () => gateConnectRef.current?.();
  // A co-op teammate (not the host) gets no grenade / plate buttons: their own sim
  // has no real enemies, so the kit would do nothing (see FpsWorld's kitEnabled).
  const coopNonHost = !!coop && !coop.isHost;
  // No plates or grenades: a co-op teammate's sim has no enemies, and a free-for-all
  // has health packs instead.
  const noKit = coopNonHost || mode === 'ffa';
  const mission = mode === 'ffa' ? FFA_MISSION
    : mode === 'endless' ? (seasonal ? SEASONAL_MISSION : ENDLESS_MISSION)
    : mode === 'gauntlet' ? GAUNTLET_MISSION
    : mode === 'survival' ? SURVIVAL_MISSION
    : CAMPAIGN[Math.min(missionIndex, CAMPAIGN.length - 1)];
  // Only open country has a map worth drawing (a compound is two rooms).
  const mapSource = useMemo<MapSource | null>(() => (mission.terrain === 'field' && mission.bounds
    ? { bounds: mission.bounds, field: mission.field, structures: mission.structures, cover: mission.cover, town: mission.town, farm: mission.farm, port: mission.port }
    : null), [mission]);
  // A new op starts with no pins and the map shut.
  useEffect(() => { mapBus.current.pins = []; setMapOpen(false); }, [mission]);
  // The Gauntlet is a prestige tier — earned by finishing the campaign.
  const gauntletUnlocked = progress >= STORY_OPS; // the server's gate: pve_level 15

  const unlock = (upto: number) => setProgress((pr) => {
    const np = Math.min(CAMPAIGN.length, Math.max(pr, upto));
    try { window.localStorage.setItem(PROGRESS_KEY, String(np)); } catch { /* ignore */ }
    return np;
  });
  const advance = () => {
    unlock(missionIndex + 1); // clearing an op unlocks the next
    if (missionIndex + 1 >= CAMPAIGN.length) { setCampaignDone(true); return; }
    const next = missionIndex + 1;
    try { window.localStorage.setItem(CAMPAIGN_KEY, String(next)); } catch { /* ignore */ }
    setMissionIndex(next);
  };
  const pickMission = (i: number) => {
    if (i < 0 || i >= CAMPAIGN.length || i > progress) return;
    try { window.localStorage.setItem(CAMPAIGN_KEY, String(i)); } catch { /* ignore */ }
    setMode('campaign');
    setCampaignDone(false);
    setSelect(false);
    setMissionIndex(i);
    setRunNonce((n) => n + 1); // force a fresh mount even if it's the same op
  };
  const pickSurvival = () => {
    setMode('survival');
    setCampaignDone(false);
    setDebrief(null);
    setSelect(false);
    setRunNonce((n) => n + 1);
  };
  const pickGauntlet = () => {
    if (!gauntletUnlocked) return; // prestige tier — locked until the campaign is done
    setMode('gauntlet');
    setCampaignDone(false);
    setDebrief(null);
    setSelect(false);
    setRunNonce((n) => n + 1);
  };

  // ── Between-mission debrief: clear an op → story of the next → deploy/retry/exit ──
  // Armor + free pickups carried from a cleared op into the next (DEPLOY only).
  const lastKit = useRef<KitCarry | null>(null);
  const kitCarryIn = useRef<KitCarry | null>(null);
  const clearComplete = () => { if (hud.current.complete) hud.current.complete.style.opacity = '0'; };
  const handleComplete = (stats: { kills: number; headshots: number; kit?: KitCarry }) => {
    lastKit.current = stats.kit ?? null;
    setEndCard(hud.current.runCard?.() ?? null); // the op you just cleared, on the debrief
    unlock(missionIndex + 1); // the next op is unlocked the moment this one is cleared
    // Valor's room ends the STORY (the finale screen, which now carries on into the
    // open-road chapter); the last op that exists ends the campaign so far.
    const last = missionIndex >= CAMPAIGN.length - 1;
    if (last) setCampaignDone(true);
    setDebrief(CAMPAIGN[missionIndex]?.id === FINALE_ID ? 'finale' : last ? 'end' : 'next');
    menuOpenRef.current = true;                 // freeze the scene behind the debrief
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
    // Record the op with the server (kills/headshots feed the capped skill bonus) and
    // surface the REAL reward on the debrief. Clear any prior reward first so a stale
    // one never flashes while this one is recording.
    setLastReward(null);
    // Hold the completion promise so the NEXT op's session-start waits for it (the clear
    // advances pve_level server-side, which the next op's unlock gate checks).
    pendingClear.current = Promise.resolve(onOpCleared?.(missionIndex + 1, stats)).then((r) => { if (r) setLastReward(r); return r; });
  };
  // Killed in action on a campaign op. Record the loss (on-chain, via the sessionless
  // flat path) without disturbing the op token — the op restarts in place and the
  // eventual clear still earns full reward. Only campaign runs record a loss; survival
  // and the gauntlet have their own (unsessioned) flows.
  const handleDeath = (stats: { kills: number; headshots: number }) => {
    if (mode !== 'campaign') return;
    onOpFailed?.(stats);
  };
  const deployNext = () => {
    kitCarryIn.current = lastKit.current; // walk into the next op wearing what you had
    const next = Math.min(CAMPAIGN.length - 1, missionIndex + 1);
    try { window.localStorage.setItem(CAMPAIGN_KEY, String(next)); } catch { /* ignore */ }
    clearComplete(); setDebrief(null); menuOpenRef.current = false;
    setMissionIndex(next); setRunNonce((n) => n + 1);
  };
  const retryMission = () => {
    clearComplete(); setDebrief(null); menuOpenRef.current = false;
    setRunNonce((n) => n + 1); // remount the same op fresh
  };
  const exitHome = () => {
    clearComplete(); setCampaignDone(false); setDebrief(null); setEndCard(null);
    setSelect(true); // straight to the Operations board (stays paused)
  };
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__valorCampaign = () => ({ index: missionIndex, total: CAMPAIGN.length, name: mission.name, zone: mission.zone, done: campaignDone, progress, selectOpen });
    w.__valorNextMission = () => advance();
    w.__valorResetCampaign = () => {
      try { window.localStorage.removeItem(CAMPAIGN_KEY); window.localStorage.removeItem(PROGRESS_KEY); } catch { /* ignore */ }
      setCampaignDone(false); setSelect(false); setProgress(0); setMissionIndex(0); setRunNonce((n) => n + 1);
    };
    w.__valorOpenSelect = (v = true) => setSelect(!!v);
    w.__valorPickMission = (i: number) => pickMission(i);
    w.__valorSurvival = () => pickSurvival();
    w.__valorGauntlet = () => { setMode('gauntlet'); setCampaignDone(false); setDebrief(null); setSelect(false); setRunNonce((n) => n + 1); }; // probe: force ranked mode (bypasses unlock)
    w.__valorPause = (v = true) => (v ? openPause() : resume()); // C4 probe
    w.__valorProgress = () => progress;
    return () => {
      delete w.__valorCampaign; delete w.__valorNextMission; delete w.__valorResetCampaign;
      delete w.__valorOpenSelect; delete w.__valorPickMission; delete w.__valorSurvival; delete w.__valorGauntlet; delete w.__valorPause; delete w.__valorProgress;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missionIndex, campaignDone, progress, selectOpen]);

  // M toggles the Operations board; Esc drives the pause menu (close board →
  // resume → open pause). Kept at the page level so it works with the pointer
  // unlocked. Depends on the overlay states so it always sees the current one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Tab' && mapSource && (mapOpen || !menuOpenRef.current)) {
        e.preventDefault();
        if (!e.repeat) { setMapOpen(!mapOpen); if (!mapOpen) { try { document.exitPointerLock?.(); } catch { /* ignore */ } } }
      }
      else if (e.code === 'KeyM' && mode !== 'ffa') { e.preventDefault(); setSelect(!menuOpenRef.current); }
      else if (e.code === 'KeyV' && !e.repeat && !menuOpenRef.current) { e.preventDefault(); toggleView(); } // first / third person
      else if (e.code === 'Escape') {
        e.preventDefault();
        if (mapOpen) setMapOpen(false);
        else if (selectOpen) setSelect(false);
        else if (paused) resume();
        else if (!debrief) openPause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectOpen, paused, debrief, mapOpen, mapSource, mode]);
  const [isTouch] = useState(detectTouchDevice);
  // Graphics quality. 'auto' = detect (default), 'high' = force full effects,
  // 'low' = force the minimal tier. Persisted so a weak machine stays fixed.
  const [quality, setQuality] = useState<'auto' | 'high' | 'low'>(() => {
    if (typeof window === 'undefined') return 'auto';
    const q = window.localStorage.getItem('valor_quality');
    return q === 'high' || q === 'low' ? q : 'auto';
  });
  const pickQuality = useCallback((q: 'auto' | 'high' | 'low') => {
    setQuality(q);
    setDegraded(false); // let 'auto' re-evaluate; 'high'/'low' are explicit
    try {
      window.localStorage.setItem('valor_quality', q);
      // HIGH means "this machine is fine" → forget the auto-detect so it starts full.
      if (q === 'high') window.localStorage.removeItem('valor_degraded');
    } catch { /* private mode */ }
  }, []);
  // Aim settings. Mirrored in React state purely so the sliders re-render; the frame
  // loop reads controls.current.aim, so a change is felt on the very next frame.
  const [aim, setAim] = useState<AimSettings>(loadAimSettings);
  const updateAim = useCallback((patch: Partial<AimSettings>) => {
    setAim((prev) => {
      const next = { ...prev, ...patch };
      controls.current.aim = next;
      saveAimSettings(next);
      return next;
    });
  }, []);
  // Sound on/off (settings panel). Applied via an effect rather than inline in
  // updateSound so the persisted setting also takes effect on the very first
  // mount, before the player has touched the toggle at all.
  const [sound, setSound] = useState<SoundSettings>(loadSoundSettings);
  const updateSound = useCallback((patch: Partial<SoundSettings>) => {
    setSound((prev) => {
      const next = { ...prev, ...patch };
      saveSoundSettings(next);
      return next;
    });
  }, []);
  useEffect(() => { audio.setMuted(sound.muted); }, [audio, sound.muted]);
  // Camera view (first / third person). Mirrored into controls so the frame loop
  // switches on the next frame; persisted per device.
  const [view, setViewState] = useState<CameraView>(loadCameraView);
  const setView = useCallback((v: CameraView) => {
    setViewState(v);
    controls.current.view = v;
    saveCameraView(v);
  }, []);
  const toggleView = useCallback(() => {
    setView(controls.current.view === 'third' ? 'first' : 'third');
  }, [setView]);
  // Pause menu page: the main actions, or the settings panel.
  const [pauseView, setPauseView] = useState<'main' | 'settings'>('main');
  // The run's stat card: on the death screen (with the respawn countdown) and at
  // the top of the pause menu. FpsWorld builds it; see engine/fps/runCard.
  const [deathCard, setDeathCard] = useState<{ card: RunCard; ms: number; at: number } | null>(null);
  const [pauseCard, setPauseCard] = useState<RunCard | null>(null);
  /** The run's card on an end screen: the op debrief, or Survival / Gauntlet overrun. */
  const [endCard, setEndCard] = useState<RunCard | null>(null);
  useEffect(() => {
    hud.current.showDeathCard = (card, ms = DEATH_CARD_MS) => setDeathCard(card ? { card, ms, at: performance.now() } : null);
    hud.current.showEndCard = setEndCard;
    return () => { hud.current.showDeathCard = null; hud.current.showEndCard = null; };
  }, []);
  // A new fight never inherits the last one's card.
  useEffect(() => { setDeathCard(null); setEndCard(null); }, [mode, missionIndex, runNonce]);
  /** Which equipment is on, for the Settings toggles (read from the fight on pause). */
  const [equipOn, setEquipOn] = useState<Attachment[]>([]);
  // Mobile HUD layout (positions / sizes / opacity), editable from SETTINGS.
  const [layout, setLayout] = useState<ControlLayout>(loadControlLayout);
  /** The weapons this fight carries (reported by the world), for the dock. */
  const [dockGuns, setDockGuns] = useState<GunId[]>([]);
  const [editingLayout, setEditingLayout] = useState(false);

  // Auto-detect: PerformanceMonitor flags a machine that can't hold framerate even
  // after AdaptiveDpr has dropped the resolution. A warmup window + a small counter
  // avoid tripping on the one-time load hitch. PERSISTED: once a machine degrades we
  // remember it, so the NEXT launch starts minimal immediately instead of re-suffering
  // ~5s of full-quality slowdown before detection kicks in. (Only used in 'auto'.)
  const [degraded, setDegraded] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('valor_degraded') === '1';
  });
  const markDegraded = useCallback(() => {
    setDegraded(true);
    try { window.localStorage.setItem('valor_degraded', '1'); } catch { /* private mode */ }
  }, []);
  const degradeHits = useRef(0);
  const sceneMountedAt = useRef(0);
  useEffect(() => { sceneMountedAt.current = performance.now(); }, [missionIndex, mode, runNonce]);

  // minimal = the aggressive tier (dpr 1, no shadows, no set-dressing, lean impacts).
  // lightFx = drop the heavy postprocessing passes.
  //
  // This USED to read `!isTouch && autoMinimal`, i.e. phones could never reach the
  // minimal tier at all: the shadow pass, the set dressing and the ambient impact
  // particles stayed on no matter how badly the device was drowning, and the only
  // thing touch got was `lightFx`, which it already had unconditionally. Two things
  // followed from that, both bad:
  //
  //   1. a struggling Android phone had NO escape hatch — AdaptiveDpr trimming the
  //      resolution was the entire adaptive budget, and it can't touch the shadow
  //      map or the draw calls, which is where the cost actually is;
  //   2. the GRAPHICS → LOW button in the pause menu was a NO-OP on touch. It flips
  //      `autoMinimal`, which was ANDed away here, so a player who felt the lag,
  //      found the setting and chose LOW got exactly nothing and reasonably
  //      concluded the game was broken.
  //
  // Every consumer of `minimal` is a pure performance lever (see the shadow, set
  // dressing, ImpactFX and dpr sites) — none of it changes what you can see, hit or
  // stand on — so there is nothing device-specific to protect here. Mobile gets the
  // same tier, and the auto-degrade path that already ran on phones now does
  // something when it fires.
  const autoMinimal = quality === 'low' || (quality === 'auto' && degraded);
  const minimal = autoMinimal;
  const lightFx = isTouch || autoMinimal;

  // Lock the PAGE to the game while the scene is mounted (restored on unmount so
  // other pages still scroll). Without this, iOS Safari lets a stray double-tap /
  // pinch mid-fight zoom the whole HUD — the "everything looks huge / half screen,
  // reload to fix" bug. Also kill iOS pinch (gesture*) which ignores user-scalable.
  useEffect(() => {
    const html = document.documentElement, body = document.body;
    const prev = { ho: html.style.overflow, bo: body.style.overflow, bp: body.style.position,
      bw: body.style.width, bh: body.style.height, os: body.style.overscrollBehavior, ta: body.style.touchAction };
    html.style.overflow = 'hidden';
    Object.assign(body.style, { overflow: 'hidden', position: 'fixed', width: '100%', height: '100%', overscrollBehavior: 'none', touchAction: 'none' });
    const noGesture = (e: Event) => e.preventDefault();
    document.addEventListener('gesturestart', noGesture, { passive: false });
    document.addEventListener('gesturechange', noGesture, { passive: false });
    return () => {
      html.style.overflow = prev.ho;
      Object.assign(body.style, { overflow: prev.bo, position: prev.bp, width: prev.bw, height: prev.bh, overscrollBehavior: prev.os, touchAction: prev.ta });
      document.removeEventListener('gesturestart', noGesture);
      document.removeEventListener('gesturechange', noGesture);
    };
  }, []);

  // C3: an on-screen FPS / worst-frame meter for on-device perf checks. Enable with
  // ?perf=1 (mobile-friendly) or toggle with the P key (desktop).
  const [perfOn, setPerfOn] = useState(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('perf'));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'p' || e.key === 'P') setPerfOn((v) => !v); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // VALOR is a landscape game. On a phone held upright, block play with a rotate
  // prompt (and try a best-effort orientation lock once we're in landscape).
  const [portrait, setPortrait] = useState(false);
  useEffect(() => {
    if (!isTouch) return;
    // Prefer visualViewport — on iOS Safari window.inner* is stale mid-rotation and
    // is what left the canvas at half size (needing a manual reload).
    const dims = () => {
      const vv = window.visualViewport;
      return { w: vv?.width ?? window.innerWidth, h: vv?.height ?? window.innerHeight };
    };
    const check = () => { const { w, h } = dims(); setPortrait(h > w); };
    // iOS reports the NEW viewport only a few hundred ms after the rotate event, so
    // re-measure on a couple of delays AND nudge R3F's resize observer each time so
    // the canvas re-fits the full screen without a reload.
    const settle = () => {
      check();
      [120, 350, 700].forEach((d) => setTimeout(() => { check(); window.dispatchEvent(new Event('resize')); }, d));
    };
    check();
    window.addEventListener('resize', check);
    window.addEventListener('orientationchange', settle);
    window.visualViewport?.addEventListener('resize', check);
    return () => {
      window.removeEventListener('resize', check);
      window.removeEventListener('orientationchange', settle);
      window.visualViewport?.removeEventListener('resize', check);
    };
  }, [isTouch]);
  // Loading cover: up while the world builds on entry and again right after the
  // phone turns to landscape (the canvas resizes and the first frames at the new
  // size are the slow ones). It lifts once the world has really drawn, never sooner
  // than DEPLOY_MIN_MS, so the player sees a deliberate beat instead of a blank or
  // half-drawn screen.
  const framesDrawn = useRef(0);
  const { deploying, deploy } = useDeployGate(framesDrawn);
  const readyFired = useRef(false);
  useEffect(() => {
    if (deploying || readyFired.current) return;
    readyFired.current = true;
    onReady?.();
  }, [deploying, onReady]);
  useEffect(() => { deploy(); }, [deploy]);
  const wasPortrait = useRef(portrait);
  useEffect(() => {
    if (wasPortrait.current && !portrait) deploy();
    wasPortrait.current = portrait;
  }, [portrait, deploy]);
  // Single source of truth for the pause flag: any full-screen overlay freezes play.
  // (In a free-for-all the map is just an overlay: the round doesn't stop for it.)
  useEffect(() => { menuOpenRef.current = portrait || deploying || selectOpen || debrief !== null || paused || (mapOpen && mode !== 'ffa'); }, [portrait, deploying, selectOpen, debrief, paused, mapOpen, mode]);

  // C4 · deliberate pause menu. Non-destructive: opening it just freezes the game,
  // so an accidental open is a one-tap RESUME away (unlike the old exit-to-OPS button).
  const openPause = () => {
    setEquipOn([...hud.current.activeAttachments]);
    setPauseCard(hud.current.runCard?.() ?? null);
    // A pause hands the run back: resuming never starts you sprinting into a room.
    controls.current.runLock = false; controls.current.sprint = false;
    if (joyKnob.current) joyKnob.current.style.transform = 'translate(0,0)';
    if (joyRun.current) joyRun.current.style.opacity = '0';
    paintJoyArrow(joyU.current, 0);
    setPauseView('main'); setPaused(true); try { document.exitPointerLock?.(); } catch { /* ignore */ }
  };
  const resume = () => setPaused(false);
  const restartFromPause = () => { setPaused(false); setDebrief(null); setRunNonce((n) => n + 1); };
  const exitToOps = () => { setPaused(false); setSelect(true); };

  // Knob travel scales with the stick, so a resized stick still reaches full speed at its rim.
  const JOY_R = 46 * (layout.placements.move?.scale ?? 1);
  const joyId = useRef<number | null>(null);
  const joyCenter = useRef({ x: 0, y: 0 });
  const joyKnob = useRef<HTMLDivElement>(null);
  // Directional arrows around the stick, lit toward the push (analog underneath).
  const joyU = useRef<HTMLDivElement>(null);
  const joyD = useRef<HTMLDivElement>(null);
  const joyL = useRef<HTMLDivElement>(null);
  const joyR = useRef<HTMLDivElement>(null);
  const paintJoyArrow = (el: HTMLDivElement | null, amt: number) => {
    if (!el) return;
    const a = Math.max(0, Math.min(1, amt));
    el.style.opacity = String(0.3 + a * 0.7);
    el.style.filter = a > 0.05 ? `drop-shadow(0 0 ${3 + a * 7}px #eab308)` : 'none';
  };
  const lookId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });
  const lookLastAt = useRef(0);   // when the last look-pad move arrived (ms)
  const lookSpeed = useRef(0);    // smoothed finger speed on the look pad (px/s)
  // Tap-vs-drag on the aim surface: a short, still touch is a "tap an enemy to lock it";
  // anything that moves is a look-drag.
  const lookStartPos = useRef({ x: 0, y: 0, t: 0 });
  const lookMoved = useRef(false);

  const joyRun = useRef<HTMLDivElement>(null);
  /** The AUTO-RUN chip over the stick: a faint "slide up" hint while sprinting, lit when locked. */
  const paintRunChip = () => {
    const el = joyRun.current, ct = controls.current;
    if (!el) return;
    el.style.opacity = ct.runLock ? '1' : ct.sprint ? '0.55' : '0';
    el.style.borderColor = ct.runLock ? '#eab308' : 'rgba(234,179,8,.45)';
    el.style.background = ct.runLock ? 'rgba(234,179,8,.28)' : 'rgba(6,10,16,.55)';
  };
  const updateJoy = (x: number, y: number) => {
    let dx = x - joyCenter.current.x, dy = y - joyCenter.current.y;
    const rawX = dx, rawY = dy;
    const len = Math.hypot(dx, dy) || 1;
    if (len > JOY_R) { dx = (dx / len) * JOY_R; dy = (dy / len) * JOY_R; }
    const nx = dx / JOY_R, ny = -dy / JOY_R; // screen-down = backward
    const ct = controls.current;
    ct.moveX = nx;
    ct.moveY = ny;
    // Stick at its rim, pointing ahead: sprint. Keep sliding up past the stick and the
    // run locks on (auto-run), so the thumb can come off and help aim.
    ct.sprint = len >= JOY_R * 0.92 && ny > 0.85;
    if (!ct.runLock && -rawY > JOY_R * RUN_LOCK_REACH && Math.abs(rawX) < JOY_R) {
      ct.runLock = true;
      try { navigator.vibrate?.(18); } catch { /* not supported */ }
    }
    paintRunChip();
    if (joyKnob.current) joyKnob.current.style.transform = `translate(${dx}px, ${dy}px)`;
    paintJoyArrow(joyU.current, ny);
    paintJoyArrow(joyD.current, -ny);
    paintJoyArrow(joyR.current, nx);
    paintJoyArrow(joyL.current, -nx);
  };
  const joyStart = (e: React.TouchEvent) => {
    audio.unlock();
    const t = e.changedTouches[0];
    joyId.current = t.identifier;
    // Touching the stick again takes the run back by hand.
    controls.current.runLock = false;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    joyCenter.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    updateJoy(t.clientX, t.clientY);
  };
  const joyMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === joyId.current) updateJoy(t.clientX, t.clientY);
  };
  const joyEnd = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === joyId.current) {
      joyId.current = null;
      const ct = controls.current;
      ct.moveX = 0; ct.moveY = 0; ct.sprint = false;
      // Auto-run keeps going with the thumb off: the knob stays pinned forward to show it.
      if (joyKnob.current) joyKnob.current.style.transform = ct.runLock ? `translate(0, ${-JOY_R}px)` : 'translate(0,0)';
      paintJoyArrow(joyU.current, ct.runLock ? 1 : 0); paintJoyArrow(joyD.current, 0);
      paintJoyArrow(joyL.current, 0); paintJoyArrow(joyR.current, 0);
      paintRunChip();
    }
  };
  const lookStart = (e: React.TouchEvent) => {
    audio.unlock();
    const t = e.changedTouches[0];
    lookId.current = t.identifier;
    lookLast.current = { x: t.clientX, y: t.clientY };
    lookLastAt.current = performance.now(); lookSpeed.current = 0;
    lookStartPos.current = { x: t.clientX, y: t.clientY, t: performance.now() };
    lookMoved.current = false;
  };
  const lookMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === lookId.current) {
      const ddx = t.clientX - lookLast.current.x, ddy = t.clientY - lookLast.current.y;
      // Finger speed, smoothed over a few events so one noisy sample can't spike it.
      const nowMs = performance.now();
      const dtMs = Math.max(4, nowMs - lookLastAt.current);
      lookLastAt.current = nowMs;
      lookSpeed.current += (Math.hypot(ddx, ddy) / (dtMs / 1000) - lookSpeed.current) * 0.5;
      // Fast flicks turn further (horizontal mostly — a flick up/down is rarely a turn).
      const g = touchFlickGain(lookSpeed.current);
      controls.current.lookX += ddx * g;
      controls.current.lookY += ddy * (1 + (g - 1) * 0.35);
      lookLast.current = { x: t.clientX, y: t.clientY };
      if (Math.hypot(t.clientX - lookStartPos.current.x, t.clientY - lookStartPos.current.y) > 10) {
        lookMoved.current = true;
      }
    }
  };
  // The weapon dock on touch: a look drag unless it's a quick still tap on a card.
  // Its own identifier and position tracking, NOT shared with the background look
  // surface (lookId/lookStartPos/lookMoved/lookLast) — a finger dragging the
  // background to look and a second finger tapping the dock can happen at once,
  // and sharing refs meant the dock's touchstart stole tracking from whichever
  // finger was already looking, silently freezing the camera until that finger lifted.
  const dockAction = useRef<string | null>(null);
  const dockTouchId = useRef<number | null>(null);
  const dockStartPos = useRef({ x: 0, y: 0, t: 0 });
  const dockMoved = useRef(false);
  const dockLast = useRef({ x: 0, y: 0 });
  const dockLastAt = useRef(0);
  const dockSpeed = useRef(0);
  const dockTouchStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    audio.unlock();
    const el = (e.target as HTMLElement).closest('[data-dock]') as HTMLElement | null;
    dockAction.current = el?.dataset.dock ?? null;
    const t = e.changedTouches[0];
    dockTouchId.current = t.identifier;
    dockLast.current = { x: t.clientX, y: t.clientY };
    dockLastAt.current = performance.now(); dockSpeed.current = 0;
    dockStartPos.current = { x: t.clientX, y: t.clientY, t: performance.now() };
    dockMoved.current = false;
  };
  const dockTouchMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === dockTouchId.current) {
      const ddx = t.clientX - dockLast.current.x, ddy = t.clientY - dockLast.current.y;
      const nowMs = performance.now();
      const dtMs = Math.max(4, nowMs - dockLastAt.current);
      dockLastAt.current = nowMs;
      dockSpeed.current += (Math.hypot(ddx, ddy) / (dtMs / 1000) - dockSpeed.current) * 0.5;
      const g = touchFlickGain(dockSpeed.current);
      controls.current.lookX += ddx * g;
      controls.current.lookY += ddy * (1 + (g - 1) * 0.35);
      dockLast.current = { x: t.clientX, y: t.clientY };
      if (Math.hypot(t.clientX - dockStartPos.current.x, t.clientY - dockStartPos.current.y) > 10) {
        dockMoved.current = true;
      }
    }
  };
  const dockTouchEnd = (e: React.TouchEvent) => {
    e.stopPropagation();
    for (const t of Array.from(e.changedTouches)) if (t.identifier === dockTouchId.current) {
      dockTouchId.current = null;
      const a = dockAction.current;
      dockAction.current = null;
      if (dockMoved.current || !a || performance.now() - dockStartPos.current.t > 350) continue;
      if (a === 'plate') controls.current.plate = true;
      else if (a === 'nade') controls.current.grenade = true;
      else if (a.startsWith('slot:')) controls.current.slotTap = Number(a.slice(5));
    }
  };
  const lookEnd = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === lookId.current) {
      lookId.current = null;
      // A clean tap (barely moved, brief) = "lock the enemy I tapped".
      if (!lookMoved.current && performance.now() - lookStartPos.current.t < 300) {
        controls.current.tapAimX = t.clientX;
        controls.current.tapAimY = t.clientY;
      }
    }
  };

  // The fire button doubles as an aim pad: press to shoot, and SLIDE your thumb to
  // steer the crosshair (with aim-assist doing the fine lock). Target and shoot in
  // one thumb — no need to aim on one side and fire on the other.
  const fireId = useRef<number | null>(null);
  const fireLast = useRef({ x: 0, y: 0 });
  const fireStart = (e: React.TouchEvent) => {
    audio.unlock();
    const t = e.changedTouches[0];
    fireId.current = t.identifier;
    fireLast.current = { x: t.clientX, y: t.clientY };
    controls.current.fire = true;
    pressFx(e.currentTarget as HTMLElement, true, '#ff6a4d'); // bounce on shoot
  };
  const fireMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === fireId.current) {
      // FIRING speed scales only drags that start on the fire pad, so a player can
      // keep a fast camera for turning and a steadier hand while shooting.
      const f = controls.current.aim.firing;
      controls.current.lookX += (t.clientX - fireLast.current.x) * f;
      controls.current.lookY += (t.clientY - fireLast.current.y) * f;
      fireLast.current = { x: t.clientX, y: t.clientY };
    }
  };
  const fireEnd = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === fireId.current) {
      fireId.current = null;
      controls.current.fire = false;
      pressFx(e.currentTarget as HTMLElement, false, '#ff6a4d');
    }
  };
  // GRENADE: hold to aim (the arc shows), slide to steer like the fire pad, let go
  // to throw. A mouse click on it (desktop on a touch layout) still throws at once.
  const nadeId = useRef<number | null>(null);
  const nadeLast = useRef({ x: 0, y: 0 });
  const nadeStart = (e: React.TouchEvent) => {
    e.stopPropagation();
    audio.unlock();
    const t = e.changedTouches[0];
    nadeId.current = t.identifier;
    nadeLast.current = { x: t.clientX, y: t.clientY };
    controls.current.nadeHold = true;
    pressFx(e.currentTarget as HTMLElement, true, '#ffb347');
  };
  const nadeMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === nadeId.current) {
      const f = controls.current.aim.firing;
      controls.current.lookX += (t.clientX - nadeLast.current.x) * f;
      controls.current.lookY += (t.clientY - nadeLast.current.y) * f;
      nadeLast.current = { x: t.clientX, y: t.clientY };
    }
  };
  const nadeEnd = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) if (t.identifier === nadeId.current) {
      nadeId.current = null;
      controls.current.nadeHold = false;
      pressFx(e.currentTarget as HTMLElement, false, '#ffb347');
    }
  };
  // Quick press reaction for the momentary action buttons.
  // Pointer events, not touch — one code path fires for finger, mouse and pen, so
  // every HUD button responds to a tap AND a desktop click.
  const tap = (color: string, run: () => void) => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); pressFx(e.currentTarget as HTMLElement, true, color); run(); },
    onPointerUp: (e: React.PointerEvent) => pressFx(e.currentTarget as HTMLElement, false, color),
    onPointerLeave: (e: React.PointerEvent) => pressFx(e.currentTarget as HTMLElement, false, color),
    onPointerCancel: (e: React.PointerEvent) => pressFx(e.currentTarget as HTMLElement, false, color),
  });

  /** Latched state for the mobile ADS toggle. `pressFx` restores the resting look
   *  on release, so the lit state has to be repainted after it, not instead. */
  const paintAdsBtn = (on: boolean) => {
    const el = hud.current.adsBtn;
    if (!el) return;
    el.style.background = on
      ? 'radial-gradient(circle at 50% 40%, rgba(207,224,234,.4), rgba(120,160,180,.22))'
      : '';
    el.style.borderColor = on ? 'rgba(207,224,234,.95)' : '';
    el.style.color = on ? '#04141a' : '';
    el.style.fontWeight = on ? '800' : '';
  };
  const toggleAds = () => {
    const on = !controls.current.ads;
    controls.current.ads = on;
    paintAdsBtn(on);
  };

  /** Same lit/unlit treatment as ADS — both are STATES you hold, and a toggle you
   *  can't see the state of is a toggle you lose track of mid-firefight. */
  const paintCrouchBtn = (on: boolean) => {
    const el = hud.current.crouchBtn;
    if (!el) return;
    el.style.background = on
      ? 'radial-gradient(circle at 50% 40%, rgba(143,184,208,.42), rgba(90,130,160,.24))'
      : '';
    el.style.borderColor = on ? 'rgba(143,184,208,.95)' : '';
    el.style.color = on ? '#04141a' : '';
    el.style.fontWeight = on ? '800' : '';
  };
  const toggleCrouch = () => {
    const on = !controls.current.crouch;
    controls.current.crouch = on;
    paintCrouchBtn(on);
  };

  const tick = 'position:absolute;left:50%;top:50%;background:#e9edf2;box-shadow:0 0 2px #000;z-index:2;';
  return (
    <div ref={(r) => { hud.current.root = r; }} style={{ position: 'fixed', inset: 0, background: '#000', cursor: 'none', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', overflow: 'hidden' }}>
      {/* The RENDERER owns the filmic curve (R3F's ACES default). The composer
          must NOT tone-map again, or the image washes out. */}
      <Canvas
        shadows
        gl={{ antialias: false, powerPreference: 'high-performance' }}
        // C3: cap the render resolution. A retina phone is DPR 3 (9× the pixels of
        // DPR 1) — the single biggest mobile cost. Retina desktops render at DPR 2
        // (4× DPR 1) — the single biggest desktop cost. AdaptiveDpr trims toward the
        // low end of whatever range it is given when PerformanceMonitor sees fps sag.
        //
        // `minimal` now locks DPR 1 on EVERY device, not just desktop. A phone on the
        // minimal tier is by definition one that could not hold framerate at 1.5 with
        // AdaptiveDpr already trimming, so leaving it capped at 1.5 was leaving the
        // largest single lever untouched on exactly the devices that needed it.
        // Healthy phones keep 1.5 and capable desktops keep 2, unchanged.
        dpr={minimal ? [1, 1] : (isTouch ? [1, quality === 'high' ? 2 : 1.5] : [1, 2])}
        camera={{ position: [mission.start[0], 1.6, mission.start[1]], fov: 55, near: 0.01, far: 320 }}
      >
        {/* Auto-degrade: after a warmup, sustained declines (or the flipflop fallback)
            flip `degraded` → the minimal tier. Only matters while quality==='auto'. */}
        <PerformanceMonitor
          flipflops={3}
          onFallback={markDegraded}
          onDecline={() => {
            if (performance.now() - sceneMountedAt.current < 2500) return; // ignore load hitch
            degradeHits.current += 1;
            if (degradeHits.current >= 2) markDegraded();
          }}
          onIncline={() => { degradeHits.current = 0; }}
        />
        <AdaptiveDpr />
        {perfOn && <PerfHud hud={hud} />}
        <Suspense fallback={null}>
          <FpsWorld key={`${mode}-${missionIndex}-${runNonce}`} hud={hud} controls={controls} audio={audio} lowSpec={isTouch} lightFx={lightFx} minimal={minimal} mission={mission} onComplete={handleComplete} carryIn={kitCarryIn} onDeath={handleDeath} pausedRef={menuOpenRef} gateRef={gateRef} framesRef={framesDrawn} accountRank={accountRank} accountXp={accountXp} equippedGun={equippedGun} equippedSidearm={equippedSidearm} equippedAmmo={equippedAmmo} equippedMods={equippedMods} fieldKit={fieldKit} endlessOpts={mode === 'endless' ? endless : undefined} coop={mode === 'endless' ? coop : undefined} ffa={mode === 'ffa' ? ffa : undefined} supplies={supplies} onSupplyUsed={onSupplyUsed} onLoadout={setDockGuns} mapBus={mapSource ? mapBus : undefined} />
        </Suspense>
      </Canvas>

      {/* C3 perf meter (?perf=1 or P) — top-left, out of the way of the HUD */}
      <div ref={(r) => { hud.current.perf = r; }} style={{ position: 'absolute', left: 12, top: 8, zIndex: 60, display: perfOn ? 'block' : 'none', fontFamily: 'monospace', fontSize: 12, letterSpacing: 0.5, color: '#5fe0a8', background: 'rgba(0,0,0,.5)', padding: '3px 8px', borderRadius: 5, pointerEvents: 'none' }}>— FPS</div>

      {/* Lock-on reticle — a green bracket the frame loop parks over the locked enemy,
          matching the crosshair's own green so everything around a locked target reads
          as one color instead of two competing ones */}
      <div ref={(r) => { hud.current.lockReticle = r; }}
        style={{ position: 'absolute', left: 0, top: 0, width: 54, height: 54, zIndex: 55, opacity: 0, pointerEvents: 'none', transition: 'opacity .12s', willChange: 'transform' }}>
        <svg width="54" height="54" viewBox="0 0 54 54" fill="none" stroke="#5fd08a" strokeWidth="2.5" style={{ filter: 'drop-shadow(0 0 4px rgba(95,208,138,.7))' }}>
          <path d="M4 16V4h12M50 16V4H38M4 38v12h12M50 38v12H38" strokeLinecap="round" />
          <circle cx="27" cy="27" r="2" fill="#5fd08a" stroke="none" />
        </svg>
      </div>

      {/* ── HUD overlay ── */}
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', fontFamily: UI_FONT, color: '#e9edf2', userSelect: 'none' }}>
        {/* crosshair */}
        <div ref={(r) => { hud.current.ch.t = r; }} style={{ ...s(tick), width: 2, height: 8, transform: 'translate(-50%,-16px)' }} />
        <div ref={(r) => { hud.current.ch.b = r; }} style={{ ...s(tick), width: 2, height: 8, transform: 'translate(-50%,8px)' }} />
        <div ref={(r) => { hud.current.ch.l = r; }} style={{ ...s(tick), width: 8, height: 2, transform: 'translate(-16px,-50%)' }} />
        <div ref={(r) => { hud.current.ch.r = r; }} style={{ ...s(tick), width: 8, height: 2, transform: 'translate(8px,-50%)' }} />
        <div ref={(r) => { hud.current.ch.c = r; }} style={{ ...s(tick), width: 2, height: 2, transform: 'translate(-50%,-50%)' }} />

        {/* hitmarker */}
        <div ref={(r) => { hud.current.hit = r; }} style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', fontSize: 26, fontWeight: 700, opacity: 0, transition: 'opacity .08s', textShadow: '0 0 3px #000' }}>✕</div>

        {/* top-right status: rank / XP, kills, and the attachment toggles (keyboard
            chips on desktop; the touch chips render with the touch controls). */}
        <div style={{ position: 'absolute', right: isTouch ? 14 : 22, top: isTouch ? 10 : 16, display: mode === 'ffa' ? 'none' : 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, pointerEvents: 'none' }}>
          <div style={{ width: isTouch ? 130 : 170 }}>
            <div ref={(r) => { hud.current.rankText = r; }} style={{ fontSize: 11, letterSpacing: 1.5, fontWeight: 700, color: '#cd7f32', textAlign: 'right', textShadow: '0 0 4px #000' }}>BRONZE · 0 / 1000 XP</div>
            <div style={{ width: '100%', height: 3, background: '#2b3138', marginTop: 4, borderRadius: 2 }}>
              <div ref={(r) => { hud.current.xpBar = r; }} style={{ width: '0%', height: '100%', background: '#cd7f32', borderRadius: 2 }} />
            </div>
          </div>
          <div ref={(r) => { hud.current.kills = r; }} style={{ fontSize: 11, letterSpacing: 1, color: '#9fb4c8', textShadow: '0 0 4px #000' }}>KILLS 0   ·   HS 0</div>
        </div>

        {/* floating +XP on each kill */}
        {Array.from({ length: XP_POPS }).map((_, i) => (
          <div key={i} ref={(r) => { hud.current.xpPops[i] = r; }}
            style={{ position: 'absolute', left: `calc(50% + ${(i - 1.5) * 30}px)`, top: '57%', transform: 'translate(-50%,0)', opacity: 0, fontSize: 15, fontWeight: 700, color: '#5fe0a8', textShadow: '0 0 6px #000', pointerEvents: 'none' }}>+0 XP</div>
        ))}

        {/* radio subtitle — the story arrives over the fight, never in a menu */}
        <div ref={(r) => { hud.current.subWrap = r; }} style={{ position: 'absolute', left: '50%', bottom: 104, transform: 'translateX(-50%)', maxWidth: '64%', textAlign: 'center', opacity: 0, transition: 'opacity .25s', pointerEvents: 'none' }}>
          <div ref={(r) => { hud.current.subName = r; }} style={{ fontSize: 11, letterSpacing: 3, fontWeight: 700, color: '#ffb38a', marginBottom: 5 }}>EMBER</div>
          <div ref={(r) => { hud.current.subText = r; }} style={{ fontSize: 15, lineHeight: 1.55, color: '#e9edf2', textShadow: '0 0 8px #000' }} />
        </div>

        {/* RANK UP beat */}
        <div ref={(r) => { hud.current.rankUp = r; }} style={{ position: 'absolute', left: '50%', top: '28%', transform: 'translate(-50%,-50%)', opacity: 0, transition: 'opacity .4s', pointerEvents: 'none', textAlign: 'center' }}>
          <div style={{ fontSize: 13, letterSpacing: 6, color: '#9fb4c8' }}>RANK UP</div>
          <div ref={(r) => { hud.current.rankUpRank = r; }} style={{ fontSize: 38, fontWeight: 800, letterSpacing: 4, margin: '4px 0' }}>SILVER</div>
          <div ref={(r) => { hud.current.rankUpG = r; }} style={{ fontSize: 16, fontWeight: 700, color: '#5fe0a8' }}>+20 G$</div>
        </div>

        {/* blue edge: the armor took that one */}
        <div ref={(r) => { hud.current.armorVignette = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', boxShadow: 'inset 0 0 120px 30px rgba(60,150,255,.7)' }} />
        {/* fitting a plate */}
        <div ref={(r) => { hud.current.plateBar = r; }} style={{ position: 'absolute', left: '50%', top: '58%', transform: 'translateX(-50%)', width: 120, opacity: 0, pointerEvents: 'none', textAlign: 'center', transition: 'opacity .1s' }}>
          <div style={{ fontSize: 10, letterSpacing: 3, color: '#9fd4ff', marginBottom: 4, textShadow: '0 0 4px #000' }}>PLATING</div>
          <div style={{ height: 4, background: 'rgba(0,0,0,.55)', border: '1px solid rgba(120,190,255,.3)' }}>
            <div ref={(r) => { hud.current.plateBarFill = r; }} style={{ width: '0%', height: '100%', background: '#7fd6ff' }} />
          </div>
        </div>
        {/* pickup callout */}
        <div ref={(r) => { hud.current.pickupText = r; }} style={{ position: 'absolute', left: '50%', top: '64%', transform: 'translateX(-50%)', opacity: 0, transition: 'opacity .25s', pointerEvents: 'none', fontSize: 13, fontWeight: 800, letterSpacing: 3, color: '#9fd4ff', textShadow: '0 0 6px #000' }} />
        {/* WEAPON DOCK — bottom centre. Your weapons side by side: tap/click a card
            to switch to it, tap the one in your hands to reload. Plates and grenades
            sit beside them; tap to fit / throw. On touch it centres in the gap
            between the move stick and the action buttons, so it never covers them. */}
        {dockGuns.length > 0 && !selectOpen && (
          // On touch the dock is part of the look surface: a drag that starts on it
          // turns the camera like anywhere else, and only a quick, still tap does the
          // card's action. (It used to swallow every touch, leaving a dead patch in the
          // lower middle of the screen where swiping did nothing.)
          <div onTouchStart={dockTouchStart} onTouchMove={dockTouchMove} onTouchEnd={dockTouchEnd} onTouchCancel={dockTouchEnd}
            style={{ position: 'absolute', bottom: isTouch ? 10 : 16, left: isTouch ? 'calc(50% - 46px)' : '50%', transform: 'translateX(-50%)', display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 5, pointerEvents: 'auto', zIndex: 4, touchAction: 'none' }}>
            {/* row 1: the weapons, then the plate */}
            <div style={{ display: 'flex', alignItems: 'stretch', gap: isTouch ? 5 : 6 }}>
              {dockGuns.map((g, i) => (
                <div key={`${i}-${g}`} ref={(r) => { hud.current.slotCard[i] = r; }}
                  role="button" aria-label={`${GUN_CATALOG[g].name}${i === 0 ? ' (primary)' : ' (pistol)'}`}
                  onMouseDown={(e) => e.stopPropagation()}
                  data-dock={`slot:${i}`}
                  onPointerDown={(e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); e.stopPropagation(); controls.current.slotTap = i; }}
                  style={{ position: 'relative', width: isTouch ? 132 : 188, height: isTouch ? 36 : 44, display: 'flex', alignItems: 'center', gap: isTouch ? 6 : 9, padding: isTouch ? '0 8px' : '0 11px', borderRadius: 8, border: '1px solid rgba(255,255,255,.12)', background: 'rgba(6,10,16,.55)', backdropFilter: 'blur(4px)', cursor: 'pointer', transition: 'background .12s, border-color .12s, opacity .12s', touchAction: 'none', overflow: 'hidden', boxSizing: 'border-box' }}>
                  <GunIcon gunId={g} size={isTouch ? 30 : 38} color="#cfe0ea" />
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                    <div style={{ fontSize: isTouch ? 7.5 : 9, letterSpacing: 1.2, fontWeight: 700, color: '#9fb4c8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{GUN_CATALOG[g].name.toUpperCase()}</div>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 4 }}>
                      <div ref={(r) => { hud.current.slotAmmo[i] = r; }} style={{ fontSize: isTouch ? 13 : 16, fontWeight: 700, lineHeight: 1.15 }}>0 / 0</div>
                      <div ref={(r) => { hud.current.slotMode[i] = r; }} style={{ fontSize: 7.5, letterSpacing: 1.2, fontWeight: 700 }} />
                    </div>
                  </div>
                  {!isTouch && <span style={{ position: 'absolute', top: 3, right: 5, fontSize: 9, color: '#5d6b78' }}>{i + 1}</span>}
                  <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }}>
                    <div ref={(r) => { hud.current.slotReload[i] = r; }} style={{ width: '0%', height: '100%', background: '#ffb454' }} />
                  </div>
                </div>
              ))}
              {!noKit && (
                <div ref={(r) => { hud.current.dockPlate = r; }} role="button" aria-label="Fit an armor plate"
                  onMouseDown={(e) => e.stopPropagation()}
                  data-dock="plate"
                  onPointerDown={(e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); e.stopPropagation(); controls.current.plate = true; }}
                  style={{ position: 'relative', width: isTouch ? 56 : 70, height: isTouch ? 36 : 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 8, border: '1px solid rgba(127,214,255,.35)', background: 'rgba(6,10,16,.6)', backdropFilter: 'blur(4px)', cursor: 'pointer', touchAction: 'none', overflow: 'hidden', boxSizing: 'border-box' }}>
                  <svg width={isTouch ? 16 : 20} height={isTouch ? 16 : 20} viewBox="0 0 24 24" fill="none" stroke="#7fd6ff" strokeWidth="2"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" /></svg>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                    <div ref={(r) => { hud.current.dockPlateCount = r; }} style={{ fontSize: isTouch ? 13 : 16, fontWeight: 800, color: '#bfe3ff', lineHeight: 1 }}>0</div>
                    <div style={{ fontSize: 6.5, letterSpacing: 1, color: '#7fa9c4' }}>{isTouch ? 'PLATE' : 'PLATE H'}</div>
                  </div>
                  <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }}>
                    <div ref={(r) => { hud.current.dockPlateFill = r; }} style={{ width: '0%', height: '100%', background: '#7fd6ff' }} />
                  </div>
                </div>
              )}
              {/* Desktop keeps a grenade card here (G); on touch it's a right-side button. */}
              {!isTouch && !noKit && (
                <div ref={(r) => { hud.current.dockNade = r; }} role="button" aria-label="Throw a grenade"
                  onMouseDown={(e) => e.stopPropagation()}
                  data-dock="nade"
                  onPointerDown={(e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); e.stopPropagation(); controls.current.grenade = true; }}
                  style={{ width: 70, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 8, border: '1px solid rgba(255,179,71,.35)', background: 'rgba(6,10,16,.6)', backdropFilter: 'blur(4px)', cursor: 'pointer', boxSizing: 'border-box' }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffb347" strokeWidth="2"><circle cx="12" cy="14" r="6" /><path d="M12 8V5h3M15 5l2-2" /></svg>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                    <div ref={(r) => { hud.current.dockNadeCount = r; }} style={{ fontSize: 16, fontWeight: 800, color: '#ffd9a0', lineHeight: 1 }}>0</div>
                    <div style={{ fontSize: 6.5, letterSpacing: 1, color: '#c49a5e' }}>NADE G</div>
                  </div>
                </div>
              )}
            </div>
            {/* row 2: the health bar, exactly as wide as the row above — health,
                then plate 1, then plate 2, each its own section. */}
            <div style={{ display: 'flex', gap: 3, height: isTouch ? 7 : 8 }}>
              <div style={{ flex: 2, background: 'rgba(0,0,0,.55)', border: '1px solid rgba(255,255,255,.15)', borderRadius: 2, overflow: 'hidden' }}>
                <div ref={(r) => { hud.current.healthFill = r; }} style={{ width: '100%', height: '100%', background: '#5fd08a', transition: 'width .12s, background .2s' }} />
              </div>
              {[0, 1].map((k) => (
                <div key={k} style={{ flex: 1, background: 'rgba(0,0,0,.5)', border: '1px solid rgba(120,190,255,.25)', borderRadius: 2, overflow: 'hidden' }}>
                  <div ref={(r) => { if (k === 0) hud.current.armorP1 = r; else hud.current.armorP2 = r; }} style={{ width: '0%', height: '100%', background: 'linear-gradient(90deg,#3f9cff,#7fd6ff)', transition: 'width .15s', boxShadow: '0 0 6px rgba(80,170,255,.6)' }} />
                </div>
              ))}
            </div>
            <div ref={(r) => { hud.current.refills = r; }} style={{ fontSize: 9, letterSpacing: 3, lineHeight: 1, textAlign: 'center', pointerEvents: 'none' }} />
          </div>
        )}

        {/* damage vignette (red edges on hit / when low) */}
        <div ref={(r) => { hud.current.vignette = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', boxShadow: 'inset 0 0 150px 44px rgba(200,20,10,.85)', transition: 'opacity .09s' }} />

        {/* NVG green wash (opacity tracks the night-vision blend) */}
        <div ref={(r) => { hud.current.nvgTint = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', background: 'radial-gradient(ellipse at center, rgba(70,255,150,.16) 0%, rgba(10,40,20,.34) 78%, rgba(2,12,6,.62) 100%)', mixBlendMode: 'screen' }} />

        {/* optic scope mask (only while aiming with an optic fitted) */}
        <div ref={(r) => { hud.current.scope = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', boxShadow: 'inset 0 0 0 2000px rgba(0,0,0,0)', background: 'radial-gradient(circle at center, transparent 30%, rgba(0,0,0,.55) 33%, #000 40%)' }} />

        {/* directional damage indicator */}
        <div ref={(r) => { hud.current.hitDir = r; }} style={{ position: 'absolute', left: '50%', top: '50%', width: 64, height: 300, marginLeft: -32, marginTop: -150, opacity: 0, pointerEvents: 'none', transformOrigin: '50% 50%', background: 'linear-gradient(to top, transparent 62%, rgba(255,64,44,.9) 100%)', transition: 'opacity .1s' }} />

        {/* over-the-head enemy health bars (placed every frame — see "enemy health bars") */}
        {Array.from({ length: HEALTH_BAR_POOL }, (_, i) => (
          <div key={`hb${i}`} ref={(r) => { hud.current.barRoot[i] = r; }}
            style={{ position: 'absolute', left: 0, top: 0, width: 46, height: 6, opacity: 0, pointerEvents: 'none', transformOrigin: '50% 100%', borderRadius: 3, background: 'rgba(6,8,12,.72)', boxShadow: '0 0 0 1px rgba(0,0,0,.85), 0 1px 4px rgba(0,0,0,.6)', overflow: 'hidden' }}>
            <div ref={(r) => { hud.current.barTrail[i] = r; }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '100%', background: 'rgba(255,240,220,.75)' }} />
            <div ref={(r) => { hud.current.barFill[i] = r; }} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '100%', background: '#4ade80', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.35)' }} />
          </div>
        ))}

        {/* off-screen threat arrows */}
        {[0, 1, 2, 3].map((i) => (
          <div key={i} ref={(r) => { hud.current.arrows[i] = r; }} style={{ position: 'absolute', opacity: 0, color: '#ff5a3a', fontSize: 24, pointerEvents: 'none', textShadow: '0 0 5px #000', transition: 'opacity .12s' }}>▲</div>
        ))}

        {/* The death card: the run's stats while you wait to respawn. Tap = respawn now. */}
        {deathCard && (
          <div
            onPointerDown={(e) => { e.stopPropagation(); hud.current.deathSkip = true; }}
            onTouchStart={(e) => { e.stopPropagation(); hud.current.deathSkip = true; }}
            className="valor-menu"
            style={{ position: 'absolute', inset: 0, zIndex: 40, pointerEvents: 'auto', cursor: 'pointer', display: 'flex', overflowY: 'auto', background: 'radial-gradient(ellipse at 50% 40%, rgba(40,4,4,.82), rgba(6,2,3,.94))', fontFamily: UI_FONT, color: '#e9edf2', animation: 'valorFadeIn .35s ease-out' }}>
            <style>{'@keyframes valorFadeIn{from{opacity:0}to{opacity:1}}@keyframes valorDrain{from{transform:scaleX(1)}to{transform:scaleX(0)}}'}</style>
            <div style={{ margin: 'auto', padding: '16px', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <RunStatsCard card={deathCard.card} title="DOWN" titleColor="#ff5a47" />
              <div style={{ width: 'min(560px, calc(100vw - 32px))', marginTop: 14 }}>
                <div style={{ height: 3, borderRadius: 2, background: 'rgba(255,255,255,.1)', overflow: 'hidden' }}>
                  <div key={deathCard.at} style={{ height: '100%', background: '#ff5a47', transformOrigin: 'left', animation: `valorDrain ${deathCard.ms}ms linear forwards` }} />
                </div>
                <div style={{ fontSize: 11, letterSpacing: 2, color: '#9fb4c8', textAlign: 'center', marginTop: 8 }}>
                  {mode === 'endless' ? 'BACK TO THE START OF THE WAVE' : 'RESTARTING THE OP'} · {isTouch ? 'TAP' : 'CLICK'} TO RESPAWN NOW
                </div>
              </div>
            </div>
          </div>
        )}

        {/* DOWN (Survival's beat before its run-over screen; second wind) */}
        <div ref={(r) => { hud.current.down = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(24,0,0,.5)', color: '#ff5a47', fontSize: 46, fontWeight: 800, letterSpacing: 8 }}>DOWN</div>

        {/* objective banner (top-centre) */}
        <div ref={(r) => { hud.current.objText = r; }} style={{ position: 'absolute', left: '50%', top: isTouch ? 12 : 16, transform: 'translateX(-50%)', fontSize: 14, letterSpacing: 2, color: '#37d0e0', textShadow: '0 0 6px #000', opacity: 0, whiteSpace: 'nowrap' }}>OBJECTIVE</div>

        {/* boss health bar */}
        <div ref={(r) => { hud.current.bossWrap = r; }} style={{ position: 'absolute', left: '50%', top: isTouch ? 40 : 46, transform: 'translateX(-50%)', width: 360, opacity: 0, transition: 'opacity .3s', textAlign: 'center' }}>
          <div ref={(r) => { hud.current.bossName = r; }} style={{ fontSize: 13, letterSpacing: 4, fontWeight: 700, color: '#e0455a', textShadow: '0 0 6px #000', marginBottom: 4 }}>VALOR</div>
          <div style={{ width: 360, height: 6, background: '#2a1114', border: '1px solid rgba(224,69,90,.4)' }}>
            <div ref={(r) => { hud.current.bossFill = r; }} style={{ width: '100%', height: '100%', background: 'linear-gradient(90deg,#ff4d3d,#e0455a)' }} />
          </div>
        </div>

        {/* objective off-screen arrow (cyan) */}
        <div ref={(r) => { hud.current.objArrow = r; }} style={{ position: 'absolute', opacity: 0, color: '#37d0e0', fontSize: 24, pointerEvents: 'none', textShadow: '0 0 6px #000', transition: 'opacity .12s' }}>▲</div>

        {/* briefing */}
        <div ref={(r) => { hud.current.briefing = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'rgba(6,10,14,.72)', color: '#e9edf2', textAlign: 'center' }}>
          <div style={{ fontSize: 13, letterSpacing: 6, color: '#37d0e0' }}>{mission.op}</div>
          <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: 3, margin: '10px 0' }}>{mission.name}</div>
          <div style={{ fontSize: 13, color: '#9fb4c8', letterSpacing: 1 }}>{mission.brief}</div>
        </div>

        {/* ENDLESS · standing wave readout. There is no mission list out here, so this
            is the ONLY thing telling the player where they are in the run: which wave,
            and how much of it is left. Always on, top-centre, under the crosshair line. */}
        <div ref={(r) => { hud.current.waveHud = r; }} style={{ position: 'absolute', top: isTouch ? 8 : 14, left: '50%', transform: 'translateX(-50%)', display: endless ? 'flex' : 'none', flexDirection: 'column', alignItems: 'center', gap: 2, pointerEvents: 'none', userSelect: 'none' }}>
          <div ref={(r) => { hud.current.waveLabel = r; }} style={{ fontSize: 13, fontWeight: 800, letterSpacing: 4, color: '#eab308', textShadow: '0 0 6px #000' }}>WAVE 1</div>
          <div ref={(r) => { hud.current.waveRooms = r; }} style={{ fontSize: 10, letterSpacing: 2, color: '#9fb4c8', textShadow: '0 0 4px #000' }}>ROOM 1 / 2</div>
        </div>

        {/* ENDLESS · the wave-cleared beat. Fires the moment the last defender of a
            wave's final room drops, holds for a breath, then fades as the player pushes
            on. Deliberately NOT a blocking screen — the run never stops, so neither
            does the player; they read it on the move. */}
        <div ref={(r) => { hud.current.waveDone = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', transition: 'opacity .45s', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, textAlign: 'center' }}>
          <div ref={(r) => { hud.current.waveDoneText = r; }} style={{ fontSize: 44, fontWeight: 800, letterSpacing: 8, color: '#eab308', textShadow: '0 0 28px rgba(234,179,8,.55)' }}>WAVE 1 CLEAR</div>
          <div ref={(r) => { hud.current.waveDoneSub = r; }} style={{ fontSize: 13, letterSpacing: 5, color: '#9fb4c8' }}>PUSH FORWARD</div>
        </div>

        {/* mission complete */}
        <div ref={(r) => { hud.current.complete = r; }} style={{ position: 'absolute', inset: 0, opacity: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(4,12,10,.6)', color: '#5fe0a8', fontSize: 40, fontWeight: 800, letterSpacing: 6 }}>MISSION COMPLETE</div>

        {/* survival: run-over summary */}
        {/* The buttons below INHERIT pointer-events from this overlay. They used to say
            'auto', which beats a parent's 'none': while the overlay sat hidden at
            opacity 0 through every normal fight, AGAIN and OPERATIONS were invisible but
            live in the middle of the screen. A tap there restarted the run or opened the
            ops menu, an aim drag starting there never reached the look surface, and a
            HUD button moved over that spot stopped responding. */}
        <div ref={(r) => { hud.current.survEnd = r; }} style={{ position: 'absolute', inset: 0, zIndex: 40, opacity: 0, pointerEvents: 'none', transition: 'opacity .4s', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'rgba(16,2,2,.92)', color: '#ff8a7a', textAlign: 'center' }}>
          <div style={{ fontSize: 13, letterSpacing: 8, color: '#c98' }}>THE KILL-HOUSE</div>
          <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: 4, margin: '8px 0', color: '#ff5a47' }}>OVERRUN</div>
          <div ref={(r) => { hud.current.survEndText = r; }} style={{ fontSize: 14, color: '#e6c2bc', letterSpacing: 1 }}>you held 0 waves</div>
          {endCard && <div className="vrs-pgap" style={{ marginTop: 18 }}><RunStatsCard card={endCard} /></div>}
          <div className="vrs-pgap" style={{ display: 'flex', gap: 12, marginTop: 26 }}>
            <button onClick={() => { if (hud.current.survEnd) { hud.current.survEnd.style.opacity = '0'; hud.current.survEnd.style.pointerEvents = 'none'; } setRunNonce((n) => n + 1); }} style={{ pointerEvents: 'inherit', cursor: 'pointer', background: 'transparent', border: '1px solid #ff8a7a', color: '#ff8a7a', fontFamily: 'inherit', fontSize: 13, letterSpacing: 3, padding: '10px 20px', borderRadius: 5 }}>{iconRow('refresh', 'AGAIN', 14)}</button>
            <button onClick={() => { if (hud.current.survEnd) { hud.current.survEnd.style.opacity = '0'; hud.current.survEnd.style.pointerEvents = 'none'; } setSelect(true); }} style={{ pointerEvents: 'inherit', cursor: 'pointer', background: 'transparent', border: '1px solid #9fb4c8', color: '#9fb4c8', fontFamily: 'inherit', fontSize: 13, letterSpacing: 3, padding: '10px 20px', borderRadius: 5 }}>{iconRow('menu', 'OPERATIONS', 14)}</button>
          </div>
        </div>
        {/* Survival re-arm G$ sink (B1) — only with a wallet; sandbox stays local */}
        {walletAddress && <SurvivalRearmControls walletAddress={walletAddress} />}
        {/* Prestige Gauntlet run token + ranked result (B2) */}
        {walletAddress && <GauntletRunController walletAddress={walletAddress} />}
        {/* C4 · pause menu — deliberate, non-destructive, works in every mode */}
        {paused && !selectOpen && !debrief && !editingLayout && (<>
          {/* Scrolls on a short landscape phone; the inner margin:auto keeps it centred
              when it fits (justify-content:center would clip the top instead). */}
          <div className="valor-menu" style={{ position: 'absolute', inset: 0, zIndex: 46, background: 'rgba(3,6,10,.9)', display: 'flex', overflowY: 'auto', fontFamily: UI_FONT, color: '#e9edf2', pointerEvents: 'auto', cursor: 'auto', touchAction: 'pan-y' }}>
          <div style={{ margin: 'auto', padding: '18px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {pauseView === 'settings' ? (
            <SettingsPanel
              isTouch={isTouch} quality={quality} pickQuality={pickQuality}
              aim={aim} updateAim={updateAim}
              sound={sound} updateSound={updateSound}
              view={view} setView={setView}
              equipment={ATTACH_CHIPS.map((c) => ({ ...c, on: equipOn.includes(c.id) }))}
              toggleEquipment={(id) => {
                controls.current.toggle.push(id); // each queued toggle applies the moment the fight resumes
                setEquipOn((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
              }}
              onCustomize={() => setEditingLayout(true)}
              onBack={() => setPauseView('main')} onResume={() => { setPauseView('main'); resume(); }}
            />
          ) : (<>
            <div style={{ fontSize: 12, letterSpacing: 8, color: '#37d0e0' }}>PAUSED</div>
            <div className="vrs-ptitle" style={{ fontSize: 30, fontWeight: 800, letterSpacing: 3, margin: '10px 0 4px' }}>
              {mode === 'endless' ? mission.name : mode === 'gauntlet' ? 'THE GAUNTLET' : mode === 'survival' ? 'THE KILL-HOUSE' : mission.name}
            </div>
            <div style={{ fontSize: 12, color: '#6f7d8c', letterSpacing: 1 }}>{mode === 'campaign' ? `OP ${missionIndex + 1} / ${CAMPAIGN.length}` : mode === 'endless' ? (seasonal ? 'SEASONAL' : 'ENDLESS') : mode === 'gauntlet' ? 'RANKED' : 'ENDLESS'}</div>
            {/* What you've done so far this run — the buttons sit below it. */}
            {pauseCard && <div className="vrs-pgap" style={{ marginTop: 18, width: '100%', display: 'flex', justifyContent: 'center' }}><RunStatsCard card={pauseCard} /></div>}
            <div className="vrs-pgap" style={{ display: 'flex', gap: 12, marginTop: pauseCard ? 20 : 26, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button onClick={resume} style={{ ...btnC4('#37d0e0'), background: 'rgba(55,208,224,.12)', fontWeight: 700 }}>{iconRow('play', 'RESUME', 13)}</button>
              {mode !== 'ffa' && <button onClick={restartFromPause} style={btnC4('#9fb4c8')}>{iconRow('refresh', 'RESTART', 14)}</button>}
              {mode !== 'ffa' && <button onClick={exitToOps} style={btnC4('#6f7d8c')}>{iconRow('menu', 'OPERATIONS', 14)}</button>}
              {onExit && (
                <button onClick={onExit} style={{ ...btnC4('#e0796f'), background: 'rgba(224,121,111,.10)' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}><Icon name="chevron" size={14} /></span>EXIT
                  </span>
                </button>
              )}
            </div>
            <div className="vrs-hide-short" style={{ fontSize: 11, color: '#4a5763', letterSpacing: 1, marginTop: 18 }}>{mode === 'ffa' ? 'the round keeps going while you are paused, and you can still be shot' : isTouch ? 'tap RESUME to return to the fight' : 'ESC resumes · this pause is safe, nothing is lost'}</div>
          </>)}
          </div>
          </div>
          {/* Settings: a gear pinned to the corner, outside the scroll, so the whole
              menu fits on a phone without scrolling to find it. */}
          {pauseView === 'main' && (
            <button onClick={() => setPauseView('settings')} title="Settings" aria-label="Settings"
              style={{ position: 'absolute', right: 16, bottom: 14, zIndex: 47, width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 10, background: 'rgba(55,208,224,.10)', border: '1px solid #37d0e0', color: '#37d0e0', cursor: 'pointer', pointerEvents: 'auto' }}>
              <Icon name="gear" size={22} />
            </button>
          )}
        </>)}
        {editingLayout && (
          <ControlLayoutEditor
            initial={layout}
            fontFamily={UI_FONT}
            onCancel={() => setEditingLayout(false)}
            onSave={(l) => { setLayout(l); saveControlLayout(l); setEditingLayout(false); }}
          />
        )}
        {debrief && !selectOpen && (
          <MissionDebrief
            mode={debrief}
            cleared={CAMPAIGN[Math.min(missionIndex, CAMPAIGN.length - 1)]}
            next={CAMPAIGN[missionIndex + 1] ?? null}
            reward={lastReward}
            card={endCard}
            onDeploy={deployNext}
            onRetry={retryMission}
            onExit={exitHome}
          />
        )}

        {selectOpen && (
          <MissionSelect current={mode === 'campaign' ? missionIndex : -1} progress={progress} onPick={pickMission} onSurvival={pickSurvival} onGauntlet={pickGauntlet} gauntletUnlocked={gauntletUnlocked} onClose={() => setSelect(false)} />
        )}

      </div>

      {/* ── Desktop PAUSE — top-left, mirroring the touch cluster ──
          Desktop used to have NO visible way out: the pause button was
          `isTouch`-only, leaving Esc as the sole route. But while
          the pointer is locked the browser consumes Escape to release the lock and
          never delivers the keydown to the page, so Esc appeared to do nothing and
          the only way out of a fight was the browser's back button. EXIT itself now
          lives one tap away, inside the pause menu.

          Rendering them here fixes both halves: Esc still releases the mouse (the
          browser's own behaviour), and the moment it does, these are sitting there
          to be clicked.

          onMouseDown stops propagation because the window-level `mdown` handler
          re-requests pointer lock on ANY click — without this, clicking PAUSE would
          grab the mouse again on the way in. */}
      {!isTouch && !selectOpen && !portrait && !paused && !debrief && (
        <div style={{ position: 'absolute', left: 26, top: 16, zIndex: 20, display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'auto' }}>
          <button
            onMouseDown={(e) => e.stopPropagation()}
            onClick={openPause}
            title="Pause (Esc)"
            style={{ width: 40, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'rgba(6,10,16,.55)', border: '1px solid rgba(255,255,255,.18)', color: '#cfe0ea', backdropFilter: 'blur(6px)', cursor: 'pointer' }}
          >
            <Icon name="pause" size={18} />
          </button>
        </div>
      )}

      {/* The map: minimap top-left (beside pause), full map on Tab / tap. Editable
          (✎: move, resize, zoom, north-up). Open country only. */}
      {mapSource && (
        <Minimap source={mapSource} bus={mapBus} isTouch={isTouch}
          visible={!selectOpen && !portrait && !paused && !debrief && !deploying}
          open={mapOpen}
          setOpen={(v) => { setMapOpen(v); if (v) { try { document.exitPointerLock?.(); } catch { /* ignore */ } } }} />
      )}

      {/* ── Mobile touch controls — glassy, tucked to the corners ── */}
      {isTouch && !selectOpen && !portrait && !paused && (
        <>
          {/* C4 pause button — top-left (top centre now belongs to the
              health bar), ABOVE the aim strip (top:104) so it never eats an aim
              touch. Safe to mis-tap: pause just freezes + offers RESUME. EXIT is
              inside the pause menu, not a separate button here. */}
          <div onTouchStart={(e) => { e.stopPropagation(); openPause(); }} onClick={openPause}
            style={{ position: 'absolute', left: 10, top: 8, zIndex: 20, width: 40, height: 34, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, background: 'rgba(6,10,16,.88)', border: '1px solid rgba(255,255,255,.18)', color: '#cfe0ea', pointerEvents: 'auto' }}>
            <Icon name="pause" size={18} />
          </div>

          {/* drag ANYWHERE below the top strip to aim — over the gun included; the
              joystick + action buttons sit on top and capture their own touches */}
          <div onTouchStart={lookStart} onTouchMove={lookMove} onTouchEnd={lookEnd} onTouchCancel={lookEnd}
            style={{ position: 'absolute', left: 0, right: 0, top: 104, bottom: 0, touchAction: 'none' }} />

          {/* left thumb: movement stick — arrows around an analog hub. Reads as
              "go this way" while drag distance still sets speed + diagonals. */}
          <div onTouchStart={joyStart} onTouchMove={joyMove} onTouchEnd={joyEnd} onTouchCancel={joyEnd}
            style={{ ...touchBtn('#eab308', 116), ...controlStyle('move', layout), background: 'radial-gradient(circle at 50% 45%, rgba(234,179,8,.07), rgba(6,10,16,.45))', border: '1px solid rgba(234,179,8,.28)' }}>
            {/* chevrons N/S/E/W */}
            <div ref={joyU} style={{ position: 'absolute', left: '50%', top: 6, marginLeft: -8, opacity: 0.3, color: '#eab308' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M6 15l6-6 6 6" /></svg></div>
            <div ref={joyD} style={{ position: 'absolute', left: '50%', bottom: 6, marginLeft: -8, opacity: 0.3, color: '#eab308' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M6 9l6 6 6-6" /></svg></div>
            <div ref={joyL} style={{ position: 'absolute', left: 6, top: '50%', marginTop: -8, opacity: 0.3, color: '#eab308' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M15 6l-6 6 6 6" /></svg></div>
            <div ref={joyR} style={{ position: 'absolute', right: 6, top: '50%', marginTop: -8, opacity: 0.3, color: '#eab308' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M9 6l6 6-6 6" /></svg></div>
            {/* AUTO-RUN: shows faintly while sprinting ("keep sliding up"), lit once locked. */}
            <div ref={joyRun} style={{ position: 'absolute', left: '50%', bottom: '100%', marginBottom: 10, transform: 'translateX(-50%)', opacity: 0, pointerEvents: 'none', whiteSpace: 'nowrap', padding: '3px 8px', borderRadius: 6, border: '1px solid rgba(234,179,8,.45)', background: 'rgba(6,10,16,.55)', color: '#f5d061', fontSize: 10, fontWeight: 700, letterSpacing: 1.5, transition: 'opacity .15s' }}>▲ AUTO-RUN</div>
            <div ref={joyKnob} style={{ position: 'absolute', left: '50%', top: '50%', width: 44, height: 44, marginLeft: -22, marginTop: -22, borderRadius: '50%', background: 'radial-gradient(circle at 40% 35%, rgba(234,179,8,.9), rgba(180,120,8,.7))', border: '1px solid rgba(255,255,255,.35)', boxShadow: '0 0 12px rgba(234,179,8,.45), 0 3px 8px rgba(0,0,0,.5)' }} />
          </div>

          {/* fire (primary) — also an aim pad: press to shoot, slide to steer */}
          <div onTouchStart={fireStart} onTouchMove={fireMove} onTouchEnd={fireEnd} onTouchCancel={fireEnd}
            style={{ ...touchBtn('#ff6a4d', 78, true), ...controlStyle('fire', layout) }}><Icon name="crosshair" size={32} /></div>
          {/* TARGET — tap to lock the nearest enemy, tap again to cycle. Above fire. */}
          <div {...tap('#eab308', () => { controls.current.lockCycle = true; })}
            style={{ ...touchBtn('#eab308', 60), ...controlStyle('target', layout), background: 'radial-gradient(circle at 50% 40%, rgba(234,179,8,.16), rgba(6,10,16,.5))', border: '1.5px solid rgba(234,179,8,.5)' }}>
            <Icon name="lock" size={22} />
          </div>
          {/* ADS (TOGGLE) — left of fire. Held-to-aim asks for three thumbs on a
              phone: one on the move stick, one pinning this, and a third for the
              fire pad. Tapping it latches instead, so aiming and shooting need one
              thumb each. The button stays lit while it's on, because a toggle you
              can't see the state of is a toggle you fight. Desktop keeps hold
              (Shift / right mouse) — a key you can hold costs no thumbs. */}
          <div ref={(r) => { hud.current.adsBtn = r; paintAdsBtn(controls.current.ads); }}
            onPointerDown={(e) => { e.preventDefault(); pressFx(e.currentTarget as HTMLElement, true, '#cfe0ea'); toggleAds(); }}
            onPointerUp={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#cfe0ea'); paintAdsBtn(controls.current.ads); }}
            onPointerLeave={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#cfe0ea'); paintAdsBtn(controls.current.ads); }}
            onPointerCancel={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#cfe0ea'); paintAdsBtn(controls.current.ads); }}
            style={{ ...touchBtn('#cfe0ea', 52), ...controlStyle('ads', layout), fontSize: 11 }}>ADS</div>
          {/* CROUCH — the one control touch never had. It sits beside ADS rather than
              in the secondary column because it is a combat control, not a housekeeping
              one: it drops your eye line below cover, which is now how you break contact
              and make a room lose you. A toggle, not a hold — both thumbs are already
              committed to the stick and the fire pad. Label is 9px with the letter
              spacing dialled out: "CROUCH" is twice the label "ADS" is, and at the
              shared 11px/1px it ran to both edges of the circle. */}
          <div ref={(r) => { hud.current.crouchBtn = r; paintCrouchBtn(controls.current.crouch); }}
            onPointerDown={(e) => { e.preventDefault(); pressFx(e.currentTarget as HTMLElement, true, '#8fb8d0'); toggleCrouch(); }}
            onPointerUp={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#8fb8d0'); paintCrouchBtn(controls.current.crouch); }}
            onPointerLeave={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#8fb8d0'); paintCrouchBtn(controls.current.crouch); }}
            onPointerCancel={(e) => { pressFx(e.currentTarget as HTMLElement, false, '#8fb8d0'); paintCrouchBtn(controls.current.crouch); }}
            style={{ ...touchBtn('#8fb8d0', 52), ...controlStyle('crouch', layout), fontSize: 9, letterSpacing: 0 }}>CROUCH</div>
          <div {...tap('#7ee0ff', () => { controls.current.jump = true; })}
            style={{ ...touchBtn('#7ee0ff', 52), ...controlStyle('jump', layout), fontSize: 10, letterSpacing: 0.5 }}>JUMP</div>
          {/* secondary actions — a slim column hugging the right edge, up off the gun */}
          <div {...tap('#ffb454', () => { controls.current.reload = true; })}
            style={{ ...touchBtn('#ffb454', 44), ...controlStyle('reload', layout) }}><Icon name="refresh" size={19} /></div>
          <div {...tap('#8fb8d0', () => { controls.current.fireMode = true; })}
            style={{ ...touchBtn('#8fb8d0', 42), ...controlStyle('fireMode', layout) }}><Icon name="firemode" size={17} /></div>
          {!noKit && (
            <div ref={(r) => { hud.current.nadeBtn = r; }}
              onTouchStart={nadeStart} onTouchMove={nadeMove} onTouchEnd={nadeEnd} onTouchCancel={nadeEnd}
              onPointerDown={(e) => { if (e.pointerType !== 'mouse') return; e.preventDefault(); controls.current.grenade = true; }}
              aria-label="Hold to aim a grenade, release to throw"
              style={{ ...touchBtn('#ffb347', 46), ...controlStyle('grenade', layout), flexDirection: 'column', gap: 0, fontSize: 11, fontWeight: 800 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffb347" strokeWidth="2"><circle cx="12" cy="14" r="6" /><path d="M12 8V5h3M15 5l2-2" /></svg>
              <span ref={(r) => { hud.current.dockNadeCount = r; }} style={{ lineHeight: 1 }}>0</span>
            </div>
          )}

        </>
      )}

      <DeployCover visible={deploying && !portrait} title={mission.name} subtitle={mission.zone} fontFamily={UI_FONT} />

      {/* ── Landscape gate: a phone held upright can't play VALOR ── */}
      {isTouch && portrait && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 60, background: 'radial-gradient(circle at 50% 40%, #0b1018, #05070b)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#cfe0ea', textAlign: 'center', fontFamily: UI_FONT, pointerEvents: 'auto' }}>
          <div style={{ color: '#37d0e0', animation: 'none' }}><Icon name="rotate" size={64} /></div>
          <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: 5, marginTop: 22 }}>ROTATE YOUR DEVICE</div>
          <div style={{ fontSize: 13, color: '#7f8c99', letterSpacing: 3, marginTop: 10 }}>VALOR IS PLAYED IN LANDSCAPE</div>
          {/* This screen covers everything at z-index 60, including the EXIT button in
              the HUD beneath it. Without its own way out, a player who opened a fight
              and DIDN'T want to rotate had no exit at all — rotate or kill the app.
              A refusal to turn the phone is a legitimate answer, so give it one. */}
          {onExit && (
            <div onTouchStart={(e) => { e.stopPropagation(); onExit(); }} onClick={onExit}
              style={{ marginTop: 34, display: 'flex', alignItems: 'center', gap: 6, padding: '10px 18px 10px 14px', borderRadius: 10, background: 'rgba(6,10,16,.55)', border: '1px solid rgba(224,121,111,.4)', color: '#e6a29b', fontSize: 12, letterSpacing: 3, pointerEvents: 'auto' }}>
              <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}><Icon name="chevron" size={14} /></span>EXIT
            </div>
          )}
        </div>
      )}

      {/* ── Server-readiness gate: no session token, no fight ── */}
      {/* Blocks the op until the server confirms a session, so a cold/asleep server can
          never let you play a run that silently won't count (XP / rank / G$). */}
      {gate !== 'ok' && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 70, background: 'radial-gradient(circle at 50% 40%, #0b1018, #05070b)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#cfe0ea', textAlign: 'center', fontFamily: UI_FONT, pointerEvents: 'auto', padding: 24 }}>
          {gate === 'connecting' ? (
            <>
              <div className="animate-spin" style={{ width: 34, height: 34, borderRadius: '50%', border: '3px solid rgba(255,255,255,.15)', borderTopColor: '#37d0e0' }} />
              <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: 3, marginTop: 20 }}>CONNECTING TO SERVER</div>
              <div style={{ fontSize: 12, color: '#7f8c99', letterSpacing: 1.5, marginTop: 8, maxWidth: 320, lineHeight: 1.5 }}>Securing your session so this run counts. The first connect can take up to a minute.</div>
            </>
          ) : (
            <>
              <div style={{ color: '#f59e0b' }}><Icon name="alert" size={44} /></div>
              <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: 3, marginTop: 16 }}>{gate === 'verify' ? 'VERIFY TO PLAY' : <>CAN&apos;T REACH THE SERVER</>}</div>
              <div style={{ fontSize: 12, color: '#7f8c99', letterSpacing: 1.5, marginTop: 8, maxWidth: 340, lineHeight: 1.5 }}>{gate === 'verify' ? <>GoodDollar doesn&apos;t show this wallet as verified. Verify from your profile, then tap Retry.</> : <>Your run won&apos;t count until you&apos;re connected. Tap Retry to wake the server and try again.</>}</div>
              <button onClick={retryConnect}
                style={{ marginTop: 22, padding: '11px 30px', borderRadius: 10, border: '1.5px solid rgba(55,208,224,.6)', background: 'rgba(55,208,224,.12)', color: '#8fe6f2', fontWeight: 800, letterSpacing: 3, fontSize: 14, cursor: 'pointer', pointerEvents: 'auto' }}>
                RETRY
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function s(css: string): React.CSSProperties {
  const o: Record<string, string> = {};
  for (const rule of css.split(';')) {
    const [key, val] = rule.split(':');
    if (!key || !val) continue;
    const camel = key.trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    o[camel] = val.trim();
  }
  return o as React.CSSProperties;
}
