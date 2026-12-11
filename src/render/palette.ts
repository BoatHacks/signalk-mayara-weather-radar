/**
 * Colours for the picture format. Bands are in relative echo intensity (0..255), not in dBZ.
 * Weak echo below 16 is transparent so empty sea shows the chart.
 */
export interface PaletteBand {
  /** First intensity of the band. */
  min: number
  /** red, green, blue, alpha */
  rgba: [number, number, number, number]
  label: string
}

export const PALETTE_BANDS: readonly PaletteBand[] = [
  { min: 16, rgba: [110, 190, 255, 140], label: 'very weak' },
  { min: 48, rgba: [30, 130, 255, 190], label: 'weak' },
  { min: 80, rgba: [40, 190, 90, 210], label: 'light' },
  { min: 112, rgba: [240, 220, 40, 225], label: 'moderate' },
  { min: 144, rgba: [255, 150, 30, 235], label: 'strong' },
  { min: 176, rgba: [230, 40, 30, 245], label: 'very strong' },
  { min: 208, rgba: [150, 20, 110, 250], label: 'intense' },
  { min: 240, rgba: [255, 255, 255, 255], label: 'extreme' }
]

/** Drawn where the radar could not see because of heavy rain in front: unknown, not clear. */
export const SHADOW_RGBA: [number, number, number, number] = [90, 90, 100, 110]

/** 256 entry lookup, 4 bytes each. Intensities below the first band are transparent. */
export const PALETTE_LUT: Uint8Array = (() => {
  const lut = new Uint8Array(256 * 4)
  for (let v = 0; v < 256; v++) {
    let band: PaletteBand | undefined
    for (const b of PALETTE_BANDS) if (v >= b.min) band = b
    if (band) lut.set(band.rgba, v * 4)
  }
  return lut
})()
