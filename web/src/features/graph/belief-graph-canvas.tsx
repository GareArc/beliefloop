import type { EntityKey } from "@beliefloop/contracts/http"
import { Edges, Line, OrbitControls, QuadraticBezierLine, Sparkles } from "@react-three/drei"
import { Canvas, useFrame, useThree } from "@react-three/fiber"
import { Bloom, EffectComposer } from "@react-three/postprocessing"
import { Component, type ComponentRef, type ErrorInfo, memo, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react"
import * as THREE from "three"
import {
  computeFocusSet,
  GRAPH_LAYERS,
  type LayoutResult,
  type PositionedEdge,
  type PositionedNode,
  type Vec3,
  type VisualNodeKind,
} from "@/features/graph/graph-layout"

export type CameraPreset = "perspective" | "top"

type ThemePalette = {
  bg: string
  fog: string
  layerFill: string
  layerBorder: string
  layerLabel: string
  nodeColors: Record<VisualNodeKind, string>
  resolvedTicket: string
  retired: string
  edgeColors: Record<PositionedEdge["type"], string>
  ambientIntensity: number
  keyLightIntensity: number
}

const DARK_PALETTE: ThemePalette = {
  bg: "#0b0c12",
  fog: "#0b0c12",
  layerFill: "#1a1d2e",
  layerBorder: "#343955",
  layerLabel: "text-[#8e95b5]",
  nodeColors: {
    source: "#38bdf8",
    asserted: "#9b8cff",
    observed: "#60a5fa",
    inferred: "#2dd4bf",
    ticket: "#f59e0b",
    judgment: "#c084fc",
    gap: "#94a3b8",
  },
  resolvedTicket: "#34d399",
  retired: "#64748b",
  edgeColors: {
    cites: "#38bdf8",
    rests_on: "#2dd4bf",
    asks_about: "#f59e0b",
    adopts: "#a78bfa",
    asked_by: "#c084fc",
    answered_in: "#34d399",
    replaced_by: "#f472b6",
  },
  ambientIntensity: 0.55,
  keyLightIntensity: 1.45,
}

const LIGHT_PALETTE: ThemePalette = {
  bg: "#f4f5f8",
  fog: "#f4f5f8",
  layerFill: "#e4e6f0",
  layerBorder: "#c5cadb",
  layerLabel: "text-[#646b82]",
  nodeColors: {
    source: "#0284c7",
    asserted: "#6054cb",
    observed: "#2563eb",
    inferred: "#0d9488",
    ticket: "#d97706",
    judgment: "#9333ea",
    gap: "#64748b",
  },
  resolvedTicket: "#16a34a",
  retired: "#94a3b8",
  edgeColors: {
    cites: "#0284c7",
    rests_on: "#0d9488",
    asks_about: "#d97706",
    adopts: "#7c3aed",
    asked_by: "#9333ea",
    answered_in: "#16a34a",
    replaced_by: "#db2777",
  },
  ambientIntensity: 0.95,
  keyLightIntensity: 1.25,
}

// Shared geometry singletons — reused across all graph nodes, rings, and particles to keep VRAM and mount overhead constant.
const SHARED_GEOMETRIES = {
  sourceBox: new THREE.BoxGeometry(1.15, 0.24, 0.72),
  inferredSphere: new THREE.SphereGeometry(0.38, 24, 24),
  inferredTorus: new THREE.TorusGeometry(0.56, 0.032, 10, 40),
  ticketOctahedron: new THREE.OctahedronGeometry(0.45, 0),
  judgmentDodecahedron: new THREE.DodecahedronGeometry(0.4, 0),
  observedIcosahedron: new THREE.IcosahedronGeometry(0.43, 0),
  assertedOctahedron: new THREE.OctahedronGeometry(0.46, 0),
  haloRing: new THREE.RingGeometry(0.62, 0.72, 40),
  impactRing: new THREE.RingGeometry(0.52, 0.64, 36),
  particleSphere: new THREE.SphereGeometry(0.06, 8, 8),
} as const

function impactColorForDistance(distance: number): string {
  if (distance <= 1) return "#fb7185"
  if (distance === 2) return "#fbbf24"
  return "#a78bfa"
}

function nodeColorOf(node: PositionedNode, palette: ThemePalette): string {
  if (node.isRetired) return palette.retired
  if (node.visualKind === "ticket" && node.isResolved) return palette.resolvedTicket
  return palette.nodeColors[node.visualKind]
}

const GlassLayerPlanes = memo(function GlassLayerPlanes({
  width,
  depth,
  palette,
  isDark,
  visible,
}: {
  width: number
  depth: number
  palette: ThemePalette
  isDark: boolean
  visible: boolean
}) {
  const halfW = width / 2
  const halfD = depth / 2
  const borderPoints = useMemo<Vec3[]>(
    () => [
      [-halfW, 0, -halfD],
      [halfW, 0, -halfD],
      [halfW, 0, halfD],
      [-halfW, 0, halfD],
      [-halfW, 0, -halfD],
    ],
    [halfD, halfW],
  )

  return (
    <group visible={visible}>
      {GRAPH_LAYERS.map(layer => (
        <group key={layer.index} position={[0, layer.y - 0.56, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <planeGeometry args={[width, depth]} />
            <meshStandardMaterial
              color={palette.layerFill}
              transparent
              opacity={isDark ? 0.16 : 0.34}
              roughness={0.35}
              metalness={isDark ? 0.25 : 0.05}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          <Line points={borderPoints} color={palette.layerBorder} lineWidth={1} transparent opacity={isDark ? 0.55 : 0.72} />
        </group>
      ))}
    </group>
  )
})

const ImpactRipple = memo(function ImpactRipple({ distance, isDark }: { distance: number; isDark: boolean }) {
  const ringRef = useRef<THREE.Mesh>(null)
  const color = impactColorForDistance(distance)

  useFrame(({ clock }) => {
    const mesh = ringRef.current
    if (!mesh) return
    const phase = (clock.getElapsedTime() * 0.65 + distance * 0.35) % 1
    const scale = 0.75 + phase * 1.45
    mesh.scale.set(scale, scale, 1)
    const mat = mesh.material as THREE.MeshBasicMaterial
    mat.opacity = (1 - phase) * (isDark ? 0.72 : 0.55)
  })

  return (
    <mesh ref={ringRef} geometry={SHARED_GEOMETRIES.impactRing} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.34, 0]}>
      <meshBasicMaterial color={color} transparent opacity={0.6} side={THREE.DoubleSide} toneMapped={!isDark} depthWrite={false} />
    </mesh>
  )
})

const GraphNodeMesh = memo(function GraphNodeMesh({
  node,
  palette,
  isDark,
  isSelected,
  isHovered,
  isDimmed,
  impactMode,
  onSelect,
  onHover,
}: {
  node: PositionedNode
  palette: ThemePalette
  isDark: boolean
  isSelected: boolean
  isHovered: boolean
  isDimmed: boolean
  impactMode: boolean
  onSelect: (node: PositionedNode) => void
  onHover: (id: EntityKey | null) => void
}) {
  const groupRef = useRef<THREE.Group>(null)
  const spinRef = useRef<THREE.Mesh>(null)
  const orbitRingRef = useRef<THREE.Mesh>(null)

  const baseColor = nodeColorOf(node, palette)
  const highlighted = isSelected || isHovered || node.isRoot
  const activeImpact = impactMode && node.impactDistance !== null
  const emissiveStrength = isDimmed
    ? 0.08
    : isSelected || isHovered
      ? isDark
        ? 1.65
        : 0.45
      : node.isRoot || activeImpact
        ? isDark
          ? 1.25
          : 0.32
        : isDark
          ? 0.72
          : 0.14
  const meshOpacity = isDimmed ? 0.18 : node.isRetired ? 0.36 : node.visualKind === "gap" ? 0.55 : 0.96

  useFrame(({ clock }, delta) => {
    const t = clock.getElapsedTime()
    const group = groupRef.current
    if (group) {
      const bob = Math.sin(t * 1.3 + node.position[0] * 0.7 + node.layer) * 0.045
      group.position.y = node.position[1] + bob
      const targetScale = isSelected ? 1.22 : isHovered ? 1.14 : node.isRoot ? 1.12 : 1
      if (Math.abs(group.scale.x - targetScale) > 0.001) {
        group.scale.setScalar(THREE.MathUtils.lerp(group.scale.x, targetScale, Math.min(1, delta * 9)))
      }
    }
    if (spinRef.current && node.visualKind !== "source") {
      spinRef.current.rotation.y += delta * (highlighted ? 0.75 : 0.25)
    }
    if (orbitRingRef.current) {
      orbitRingRef.current.rotation.z += delta * 0.65
      orbitRingRef.current.rotation.x = Math.PI / 3 + Math.sin(t * 0.9) * 0.12
    }
  })

  const accentColor = activeImpact && node.impactDistance !== null ? impactColorForDistance(node.impactDistance) : baseColor

  return (
    <group ref={groupRef} position={[node.position[0], node.position[1], node.position[2]]}>
      {/* Interactive 3D geometry per semantic node kind */}
      {node.visualKind === "source" ? (
        <mesh
          ref={spinRef}
          geometry={SHARED_GEOMETRIES.sourceBox}
          onClick={event => {
            event.stopPropagation()
            onSelect(node)
          }}
          onPointerOver={event => {
            event.stopPropagation()
            onHover(node.id)
            document.body.style.cursor = "pointer"
          }}
          onPointerOut={() => {
            onHover(null)
            document.body.style.cursor = "auto"
          }}
        >
          <meshStandardMaterial
            color={baseColor}
            emissive={accentColor}
            emissiveIntensity={emissiveStrength}
            roughness={0.25}
            metalness={0.35}
            transparent
            opacity={meshOpacity}
            toneMapped={!isDark}
          />
          <Edges scale={1.01} color={isDark ? "#7dd3fc" : "#0369a1"} />
        </mesh>
      ) : node.visualKind === "inferred" ? (
        <group>
          <mesh
            ref={spinRef}
            geometry={SHARED_GEOMETRIES.inferredSphere}
            onClick={event => {
              event.stopPropagation()
              onSelect(node)
            }}
            onPointerOver={event => {
              event.stopPropagation()
              onHover(node.id)
              document.body.style.cursor = "pointer"
            }}
            onPointerOut={() => {
              onHover(null)
              document.body.style.cursor = "auto"
            }}
          >
            <meshStandardMaterial
              color={baseColor}
              emissive={accentColor}
              emissiveIntensity={emissiveStrength}
              roughness={0.18}
              metalness={0.28}
              transparent
              opacity={meshOpacity}
              wireframe={node.isRetired}
              toneMapped={!isDark}
            />
          </mesh>
          <mesh ref={orbitRingRef} geometry={SHARED_GEOMETRIES.inferredTorus}>
            <meshStandardMaterial
              color={accentColor}
              emissive={accentColor}
              emissiveIntensity={emissiveStrength * 0.9}
              transparent
              opacity={isDimmed ? 0.14 : 0.85}
              toneMapped={!isDark}
            />
          </mesh>
        </group>
      ) : node.visualKind === "ticket" ? (
        <mesh
          ref={spinRef}
          geometry={SHARED_GEOMETRIES.ticketOctahedron}
          scale={[0.85, 1.28, 0.85]}
          onClick={event => {
            event.stopPropagation()
            onSelect(node)
          }}
          onPointerOver={event => {
            event.stopPropagation()
            onHover(node.id)
            document.body.style.cursor = "pointer"
          }}
          onPointerOut={() => {
            onHover(null)
            document.body.style.cursor = "auto"
          }}
        >
          <meshStandardMaterial
            color={baseColor}
            emissive={accentColor}
            emissiveIntensity={emissiveStrength}
            roughness={0.2}
            metalness={0.3}
            transparent
            opacity={meshOpacity}
            toneMapped={!isDark}
          />
        </mesh>
      ) : node.visualKind === "judgment" ? (
        <mesh
          ref={spinRef}
          geometry={SHARED_GEOMETRIES.judgmentDodecahedron}
          onClick={event => {
            event.stopPropagation()
            onSelect(node)
          }}
          onPointerOver={event => {
            event.stopPropagation()
            onHover(node.id)
            document.body.style.cursor = "pointer"
          }}
          onPointerOut={() => {
            onHover(null)
            document.body.style.cursor = "auto"
          }}
        >
          <meshStandardMaterial
            color={baseColor}
            emissive={accentColor}
            emissiveIntensity={emissiveStrength}
            roughness={0.22}
            metalness={0.35}
            transparent
            opacity={meshOpacity}
            toneMapped={!isDark}
          />
        </mesh>
      ) : node.visualKind === "observed" ? (
        <mesh
          ref={spinRef}
          geometry={SHARED_GEOMETRIES.observedIcosahedron}
          onClick={event => {
            event.stopPropagation()
            onSelect(node)
          }}
          onPointerOver={event => {
            event.stopPropagation()
            onHover(node.id)
            document.body.style.cursor = "pointer"
          }}
          onPointerOut={() => {
            onHover(null)
            document.body.style.cursor = "auto"
          }}
        >
          <meshStandardMaterial
            color={baseColor}
            emissive={accentColor}
            emissiveIntensity={emissiveStrength}
            roughness={0.2}
            metalness={0.3}
            transparent
            opacity={meshOpacity}
            wireframe={node.isRetired}
            toneMapped={!isDark}
          />
        </mesh>
      ) : (
        <mesh
          ref={spinRef}
          geometry={SHARED_GEOMETRIES.assertedOctahedron}
          onClick={event => {
            event.stopPropagation()
            onSelect(node)
          }}
          onPointerOver={event => {
            event.stopPropagation()
            onHover(node.id)
            document.body.style.cursor = "pointer"
          }}
          onPointerOut={() => {
            onHover(null)
            document.body.style.cursor = "auto"
          }}
        >
          <meshStandardMaterial
            color={baseColor}
            emissive={accentColor}
            emissiveIntensity={emissiveStrength}
            roughness={0.2}
            metalness={0.3}
            transparent
            opacity={meshOpacity}
            wireframe={node.isRetired || node.visualKind === "gap"}
            toneMapped={!isDark}
          />
        </mesh>
      )}

      {/* Selection / Root equatorial halo */}
      {(isSelected || node.isRoot) && !isDimmed && (
        <mesh geometry={SHARED_GEOMETRIES.haloRing} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.35, 0]}>
          <meshBasicMaterial
            color={isSelected ? "#ffffff" : accentColor}
            transparent
            opacity={isSelected ? 0.85 : 0.55}
            side={THREE.DoubleSide}
            toneMapped={!isDark}
          />
        </mesh>
      )}

      {/* Impact blast-radius ripple */}
      {activeImpact && node.impactDistance !== null && <ImpactRipple distance={node.impactDistance} isDark={isDark} />}
    </group>
  )
})

const EdgeParticles = memo(function EdgeParticles({
  edges,
  focusEdgeIds,
  hasFocus,
  palette,
  isDark,
}: {
  edges: readonly PositionedEdge[]
  focusEdgeIds: Set<string>
  hasFocus: boolean
  palette: ThemePalette
  isDark: boolean
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const particlesPerEdge = 2

  const curves = useMemo(
    () =>
      edges.map(edge => ({
        edge,
        curve: new THREE.QuadraticBezierCurve3(
          new THREE.Vector3(...edge.sourcePosition),
          new THREE.Vector3(...edge.controlPosition),
          new THREE.Vector3(...edge.targetPosition),
        ),
        color: new THREE.Color(palette.edgeColors[edge.type]),
      })),
    [edges, palette.edgeColors],
  )

  const dummy = useMemo(() => new THREE.Object3D(), [])
  const point = useMemo(() => new THREE.Vector3(), [])
  const total = curves.length * particlesPerEdge

  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    curves.forEach((item, edgeIdx) => {
      for (let p = 0; p < particlesPerEdge; p += 1) {
        mesh.setColorAt(edgeIdx * particlesPerEdge + p, item.color)
      }
    })
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [curves])

  useFrame(({ clock }) => {
    const mesh = meshRef.current
    if (!mesh || total === 0) return
    const elapsed = clock.getElapsedTime()

    curves.forEach((item, edgeIdx) => {
      const isFocused = !hasFocus || focusEdgeIds.has(item.edge.id)
      const speed = isFocused ? 0.28 : 0.12
      const scale = isFocused ? 1 : 0.35

      for (let p = 0; p < particlesPerEdge; p += 1) {
        const t = (elapsed * speed + edgeIdx * 0.19 + p / particlesPerEdge) % 1
        item.curve.getPoint(t, point)
        dummy.position.copy(point)
        dummy.scale.setScalar(scale)
        dummy.updateMatrix()
        mesh.setMatrixAt(edgeIdx * particlesPerEdge + p, dummy.matrix)
      }
    })
    mesh.instanceMatrix.needsUpdate = true
  })

  if (total === 0) return null

  return (
    <instancedMesh ref={meshRef} args={[SHARED_GEOMETRIES.particleSphere, undefined, total]}>
      <meshBasicMaterial toneMapped={!isDark} transparent opacity={isDark ? 0.95 : 0.85} />
    </instancedMesh>
  )
})

const GraphEdges = memo(function GraphEdges({
  edges,
  focusEdgeIds,
  hasFocus,
  palette,
  isDark,
}: {
  edges: readonly PositionedEdge[]
  focusEdgeIds: Set<string>
  hasFocus: boolean
  palette: ThemePalette
  isDark: boolean
}) {
  return (
    <group>
      {edges.map(edge => {
        const isFocused = !hasFocus || focusEdgeIds.has(edge.id)
        const color = palette.edgeColors[edge.type]
        const dashed = edge.type === "replaced_by"
        return (
          <QuadraticBezierLine
            key={edge.id}
            start={edge.sourcePosition}
            end={edge.targetPosition}
            mid={edge.controlPosition}
            color={color}
            lineWidth={isFocused ? 2.1 : 1}
            dashed={dashed}
            dashScale={dashed ? 6 : 1}
            transparent
            opacity={isFocused ? (isDark ? 0.88 : 0.78) : 0.12}
          />
        )
      })}
      <EdgeParticles edges={edges} focusEdgeIds={focusEdgeIds} hasFocus={hasFocus} palette={palette} isDark={isDark} />
    </group>
  )
})

type ProjectedLabelTarget = {
  id: string
  position: Vec3
  center: boolean
}

type LabelTransformCache = {
  el: HTMLElement
  visible: boolean
  px: number
  py: number
}

// Projects 3D world coordinates onto normal React DOM overlays in a single useFrame pass,
// quantizing to 0.5px with dirty-checking so static cameras incur zero DOM style writes.
const ScreenLabelProjector = memo(function ScreenLabelProjector({
  targets,
  labelRefs,
}: {
  targets: readonly ProjectedLabelTarget[]
  labelRefs: RefObject<Map<string, HTMLElement>>
}) {
  const projected = useMemo(() => new THREE.Vector3(), [])
  const lastCache = useRef<Map<string, LabelTransformCache>>(new Map())

  useFrame(({ camera, size }) => {
    const refs = labelRefs.current
    if (!refs || size.width === 0 || size.height === 0) return

    for (const target of targets) {
      const el = refs.get(target.id)
      if (!el) continue

      projected.set(target.position[0], target.position[1], target.position[2]).project(camera)
      const isVisible = projected.z >= -1 && projected.z <= 1
      const prev = lastCache.current.get(target.id)
      const sameEl = prev?.el === el

      if (!isVisible) {
        if (!sameEl || prev.visible) {
          el.style.visibility = "hidden"
          lastCache.current.set(target.id, { el, visible: false, px: Number.NaN, py: Number.NaN })
        }
        continue
      }

      const px = Math.round((projected.x * 0.5 + 0.5) * size.width * 2) / 2
      const py = Math.round((-projected.y * 0.5 + 0.5) * size.height * 2) / 2

      if (sameEl && prev.visible && prev.px === px && prev.py === py) continue

      if (!sameEl || !prev.visible) {
        el.style.visibility = "visible"
      }
      el.style.transform = target.center ? `translate3d(${px}px, ${py}px, 0) translate(-50%, -50%)` : `translate3d(${px}px, ${py}px, 0)`
      lastCache.current.set(target.id, { el, visible: true, px, py })
    }
  })

  return null
})

function CameraRig({ cameraPreset, presetVersion, focusTarget }: { cameraPreset: CameraPreset; presetVersion: number; focusTarget: Vec3 | null }) {
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null)
  const { camera } = useThree()
  const goalPos = useRef(new THREE.Vector3())
  const goalLook = useRef(new THREE.Vector3())
  const hasGoal = useRef(false)

  useEffect(() => {
    if (presetVersion < 0) return
    if (cameraPreset === "top") {
      goalPos.current.set(0, 16.5, 0.01)
      goalLook.current.set(0, 0, 0)
    } else {
      goalPos.current.set(8.2, 5.4, 12.2)
      goalLook.current.set(0, 0, 0)
    }
    hasGoal.current = true
  }, [cameraPreset, presetVersion])

  useEffect(() => {
    if (!focusTarget) return
    const [x, y, z] = focusTarget
    goalLook.current.set(x, y, z)
    goalPos.current.set(x + 4.8, y + 2.6, z + 6.8)
    hasGoal.current = true
  }, [focusTarget])

  useFrame((_state, delta) => {
    const controls = controlsRef.current
    if (!controls || !hasGoal.current) return
    const step = Math.min(1, delta * 4.5)
    camera.position.lerp(goalPos.current, step)
    controls.target.lerp(goalLook.current, step)
    controls.update()
    if (camera.position.distanceTo(goalPos.current) < 0.04 && controls.target.distanceTo(goalLook.current) < 0.04) {
      hasGoal.current = false
    }
  })

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.075}
      minDistance={3.5}
      maxDistance={30}
      onStart={() => {
        hasGoal.current = false
      }}
    />
  )
}

class WebGLErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  override state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Handled gracefully by fallback UI.
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-secondary-text">
          <p className="font-semibold text-foreground">3D WebGL view is unavailable in this browser context.</p>
          <p className="max-w-md text-xs text-muted-foreground">
            Switch back to List view or enable hardware acceleration / WebGL to explore the 3D Evidence Space.
          </p>
        </div>
      )
    }
    return this.props.children
  }
}

export type BeliefGraphCanvasProps = {
  layout: LayoutResult
  theme: "light" | "dark"
  selectedNodeId: EntityKey | null
  showLayers: boolean
  showLabels: boolean
  impactMode: boolean
  cameraPreset: CameraPreset
  presetVersion: number
  onSelectNode: (node: PositionedNode | null) => void
}

export default function BeliefGraphCanvas({
  layout,
  theme,
  selectedNodeId,
  showLayers,
  showLabels,
  impactMode,
  cameraPreset,
  presetVersion,
  onSelectNode,
}: BeliefGraphCanvasProps) {
  const [hoveredId, setHoveredId] = useState<EntityKey | null>(null)
  const overlayContainerRef = useRef<HTMLDivElement>(null)
  const labelRefs = useRef<Map<string, HTMLElement>>(new Map())
  const isDark = theme === "dark"
  const palette = isDark ? DARK_PALETTE : LIGHT_PALETTE

  const rawFocusId = hoveredId ?? selectedNodeId
  const activeFocusId = rawFocusId && layout.nodeById.has(rawFocusId) ? rawFocusId : null
  const focus = useMemo(() => computeFocusSet(activeFocusId, layout.edges), [activeFocusId, layout.edges])
  const hasFocus = activeFocusId !== null
  const selectedNode = selectedNodeId ? (layout.nodeById.get(selectedNodeId) ?? null) : null

  const projectedTargets = useMemo<ProjectedLabelTarget[]>(() => {
    const halfW = layout.layerBounds.width / 2
    const halfD = layout.layerBounds.depth / 2
    const list: ProjectedLabelTarget[] = GRAPH_LAYERS.map(layer => ({
      id: `layer:${layer.index}`,
      position: [-halfW + 0.3, layer.y - 0.5, halfD - 0.25],
      center: false,
    }))
    for (const node of layout.nodes) {
      const [x, y, z] = node.position
      list.push({
        id: `node:${node.id}`,
        position: node.visualKind === "source" ? [x, y - 0.38, z + 0.22] : [x, y + 0.64, z],
        center: true,
      })
    }
    for (const edge of layout.edges) {
      if (!edge.citationLabel) continue
      list.push({
        id: `edge:${edge.id}`,
        position: edge.controlPosition,
        center: true,
      })
    }
    return list
  }, [layout.edges, layout.layerBounds.depth, layout.layerBounds.width, layout.nodes])

  useEffect(() => {
    const container = overlayContainerRef.current
    const map = labelRefs.current
    map.clear()
    if (!container || projectedTargets.length === 0) return
    for (const el of container.querySelectorAll<HTMLElement>("[data-label-id]")) {
      const id = el.dataset.labelId
      if (id) map.set(id, el)
    }
  }, [projectedTargets])

  const handlePointerMissed = useCallback(() => {
    onSelectNode(null)
  }, [onSelectNode])

  return (
    <WebGLErrorBoundary>
      <div className="relative isolate z-0 h-full w-full overflow-hidden">
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [8.2, 5.4, 12.2], fov: 44, near: 0.1, far: 120 }}
          gl={{ antialias: true, powerPreference: "high-performance" }}
          onPointerMissed={handlePointerMissed}
        >
          <color attach="background" args={[palette.bg]} />
          <fog attach="fog" args={[palette.fog, 18, 42]} />

          {/* Procedural studio lighting — zero external CDN fetches */}
          <ambientLight intensity={palette.ambientIntensity} />
          <directionalLight position={[10, 14, 8]} intensity={palette.keyLightIntensity} />
          <pointLight position={[-8, 6, -6]} intensity={isDark ? 1.2 : 0.4} color="#8b7cf8" />
          <pointLight position={[8, -5, 6]} intensity={isDark ? 0.9 : 0.3} color="#38bdf8" />

          {isDark && <Sparkles count={75} scale={[22, 12, 16]} size={1.6} speed={0.2} opacity={0.28} color="#a5b4fc" />}

          <GlassLayerPlanes width={layout.layerBounds.width} depth={layout.layerBounds.depth} palette={palette} isDark={isDark} visible={showLayers} />

          <GraphEdges edges={layout.edges} focusEdgeIds={focus.edges} hasFocus={hasFocus} palette={palette} isDark={isDark} />

          {layout.nodes.map(node => {
            const isDimmed = hasFocus && !focus.nodes.has(node.id)
            return (
              <GraphNodeMesh
                key={node.id}
                node={node}
                palette={palette}
                isDark={isDark}
                isSelected={selectedNodeId === node.id}
                isHovered={hoveredId === node.id}
                isDimmed={isDimmed}
                impactMode={impactMode}
                onSelect={onSelectNode}
                onHover={setHoveredId}
              />
            )
          })}

          <ScreenLabelProjector targets={projectedTargets} labelRefs={labelRefs} />

          <CameraRig cameraPreset={cameraPreset} presetVersion={presetVersion} focusTarget={selectedNode?.position ?? null} />

          {isDark && (
            <EffectComposer multisampling={0}>
              <Bloom mipmapBlur resolutionScale={0.5} luminanceThreshold={0.72} intensity={0.75} />
            </EffectComposer>
          )}
        </Canvas>

        {/* Native React 2D overlay synced to 3D projection — zero nested ReactDOM roots */}
        <div ref={overlayContainerRef} className="pointer-events-none absolute inset-0 z-[5] overflow-hidden">
          {GRAPH_LAYERS.map(layer => (
            <div
              key={layer.index}
              data-label-id={`layer:${layer.index}`}
              style={{ visibility: "hidden" }}
              className={`absolute top-0 left-0 select-none whitespace-nowrap font-mono text-[10px] font-semibold tracking-[0.1em] transition-opacity ${
                showLayers && cameraPreset !== "top" ? "opacity-80" : "opacity-0"
              } ${palette.layerLabel}`}
            >
              {layer.code} · {layer.label}
            </div>
          ))}

          {layout.nodes.map(node => {
            const isSelected = selectedNodeId === node.id
            const isHovered = hoveredId === node.id
            const isDimmed = hasFocus && !focus.nodes.has(node.id)
            const showNodeLabel = showLabels && (!isDimmed || isSelected || isHovered)
            const activeImpact = impactMode && node.impactDistance !== null
            const baseColor = nodeColorOf(node, palette)
            const accentColor = activeImpact && node.impactDistance !== null ? impactColorForDistance(node.impactDistance) : baseColor

            return (
              <div
                key={node.id}
                data-label-id={`node:${node.id}`}
                style={{ visibility: "hidden" }}
                className={`absolute top-0 left-0 flex w-max select-none items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold transition-opacity ${
                  showNodeLabel ? "opacity-100" : "opacity-0"
                } ${
                  isDark
                    ? isSelected || isHovered
                      ? "border-white/30 bg-[#141624]/92 text-[#f4f5fa] shadow-lg backdrop-blur-md"
                      : "border-white/12 bg-[#11131f]/90 text-[#d8dcef]"
                    : isSelected || isHovered
                      ? "border-black/20 bg-white/95 text-[#181a24] shadow-md backdrop-blur-md"
                      : "border-black/10 bg-white/92 text-[#313548]"
                }`}
              >
                <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: accentColor }} />
                <span className="whitespace-nowrap">{node.displayId}</span>
                {node.isRoot && <span className="shrink-0 rounded bg-[var(--primary)]/20 px-1 text-[9px] text-[var(--purple)]">ROOT</span>}
                {node.isRetired && <span className="shrink-0 opacity-65">RETIRED</span>}
                {activeImpact && node.impactDistance !== null && (
                  <span className="shrink-0 rounded px-1 text-[9px] text-white" style={{ backgroundColor: impactColorForDistance(node.impactDistance) }}>
                    +{node.impactDistance}
                  </span>
                )}
              </div>
            )
          })}

          {layout.edges.map(edge => {
            if (!edge.citationLabel) return null
            const isFocused = !hasFocus || focus.edges.has(edge.id)
            const visibleCitation = showLabels && isFocused && hasFocus
            return (
              <div
                key={edge.id}
                data-label-id={`edge:${edge.id}`}
                style={{ visibility: "hidden" }}
                className={`absolute top-0 left-0 select-none whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold transition-opacity ${
                  visibleCitation ? "opacity-100" : "opacity-0"
                } ${isDark ? "bg-[#0f172a]/90 text-[#7dd3fc] ring-1 ring-[#38bdf8]/35" : "bg-white/95 text-[#0369a1] ring-1 ring-[#0284c7]/30"}`}
              >
                {edge.citationLabel}
              </div>
            )
          })}
        </div>
      </div>
    </WebGLErrorBoundary>
  )
}
