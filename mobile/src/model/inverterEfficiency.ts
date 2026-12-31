// Both watts must come from a single inverter measurement.
export function inverterEfficiency(acW: number | null, pvW: number | null) {
  if (acW === null || pvW === null || !Number.isFinite(acW) || !Number.isFinite(pvW) ||
      pvW <= 0 || acW < 0 || acW > pvW) return null;
  return acW / pvW;
}
