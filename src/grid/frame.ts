import type { MaskStats } from './masks/index'
import type { GridSpec } from './world-grid'

/** One finished observation: what the radar saw over the accumulation window. SPEC 4. */
export interface EchoFrame {
  /** Milliseconds since the Unix epoch, end of the accumulation window. */
  observedAt: number
  spec: GridSpec
  /** Relative echo intensity 0..255 per cell. Row 0 is the southern edge. */
  intensity: Uint8Array
  /** 0 none, 1 approaching, 2 receding (Doppler), per cell. */
  motion: Uint8Array
  /** Q_* flags per cell. Zero means not observed. */
  quality: Uint8Array
  /** Radar position at the end of the window. */
  vessel: { lat: number; lon: number }
  /** Longest ground range of any spoke in the window, metres. */
  rangeM: number
  /** Spokes merged into this frame. */
  spokes: number
  /** What the masks flagged, once the mask pipeline has run on this frame. */
  masks?: MaskStats
}
