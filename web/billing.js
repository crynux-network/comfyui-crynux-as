// Slider math from crynux-as-webui/src/lib/llm-billing.js.
export const PRIORITY_GWEI_PER_KGWEI = 1000

/** Inclusive hard bounds for Static Cost Level priority in Gwei. */
export function parsePriorityBounds(minPriorityGwei, maxPriorityGwei) {
  const min = Number(minPriorityGwei)
  const max = Number(maxPriorityGwei)
  if (!(min > 0) || !(max > 0) || min > max) {
    return { min: PRIORITY_GWEI_PER_KGWEI, max: 1_000_000_000 }
  }
  return { min, max }
}

/** Round a Gwei Cost Level to the nearest integer kgwei for display. */
export function gweiToDisplayKgwei(priorityGwei) {
  const n = Number(priorityGwei)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(n / PRIORITY_GWEI_PER_KGWEI)
}

/** Convert a positive integer kgwei input to Gwei. */
export function kgweiToGwei(kgwei) {
  const n = Math.trunc(Number(kgwei))
  if (!Number.isFinite(n) || n <= 0) return null
  return n * PRIORITY_GWEI_PER_KGWEI
}

/** Quantize a Gwei value to the nearest integer kgwei within hard bounds. */
export function quantizePriorityGweiToKgwei(
  value,
  minPriorityGwei,
  maxPriorityGwei,
) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) {
    return clampPriorityGwei(
      PRIORITY_GWEI_PER_KGWEI,
      minPriorityGwei,
      maxPriorityGwei,
    )
  }
  const quantized =
    Math.round(n / PRIORITY_GWEI_PER_KGWEI) * PRIORITY_GWEI_PER_KGWEI
  return clampPriorityGwei(quantized, minPriorityGwei, maxPriorityGwei)
}

function positiveNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Visible log slider axis: pack queue, provider hints, and user with margin,
 * then clamp to hard bounds.
 */
export function computePriorityAxis({
  userPriorityGwei,
  lowestPriorityGwei,
  highestPriorityGwei,
  providerLowestPriorityGwei,
  providerHighestPriorityGwei,
  providerMinPriorityGwei,
  medianPriorityGwei,
  minPriorityGwei,
  maxPriorityGwei,
}) {
  const { min: hardMin, max: hardMax } = parsePriorityBounds(
    minPriorityGwei,
    maxPriorityGwei,
  )
  const user = Math.max(hardMin, Number(userPriorityGwei) || hardMin)
  const points = [user]
  for (const value of [
    lowestPriorityGwei,
    highestPriorityGwei,
    providerLowestPriorityGwei,
    providerHighestPriorityGwei,
    providerMinPriorityGwei,
    medianPriorityGwei,
  ]) {
    const n = positiveNumber(value)
    if (n != null) points.push(n)
  }

  const low = Math.min(...points)
  const high = Math.max(...points)
  let axisMin = low / 2
  let axisMax = high * 2

  axisMin = Math.max(hardMin, axisMin)
  axisMax = Math.min(hardMax, Math.max(axisMax, axisMin))
  if (axisMax <= axisMin) {
    axisMax = Math.min(hardMax, axisMin * 2)
  }
  return { axisMin, axisMax, hardMin, hardMax }
}

/**
 * Visible log slider axis for Auto Max Credits: pack the current value and
 * Provider minimum Credits markers with margin, then clamp to hard bounds.
 */
export function computeCreditsAxis({
  userCredits,
  providerMinCreditsCheapest,
  providerMinCreditsExpensive,
  hardMin = 1,
  hardMax = 10_000,
}) {
  const minBound = Number(hardMin) > 0 ? Number(hardMin) : 1
  const maxBound =
    Number(hardMax) > minBound ? Number(hardMax) : 10_000
  const user = Math.max(minBound, Number(userCredits) || minBound)
  const points = [user]
  for (const value of [
    providerMinCreditsCheapest,
    providerMinCreditsExpensive,
  ]) {
    const point = positiveNumber(value)
    if (point != null) points.push(point)
  }

  const low = Math.min(...points)
  const high = Math.max(...points)
  let axisMin = low / 2
  let axisMax = high * 2

  axisMin = Math.max(minBound, axisMin)
  axisMax = Math.min(maxBound, Math.max(axisMax, axisMin))
  if (axisMax <= axisMin) {
    axisMax = Math.min(maxBound, axisMin * 2)
  }
  return { axisMin, axisMax, hardMin: minBound, hardMax: maxBound }
}

/** Map a live queue low/high pair onto the current log axis. */
export function mapQueueRangeBar({
  lowestPriorityGwei,
  highestPriorityGwei,
  axisMin,
  axisMax,
}) {
  const low = Number(lowestPriorityGwei)
  const high = Number(highestPriorityGwei)
  if (!(low > 0) || !(high > 0)) return null

  const outOfRange =
    (low < axisMin && high < axisMin) || (low > axisMax && high > axisMax)
  const minPercent = priorityToLogPercent(low, axisMin, axisMax)
  const maxPercent = priorityToLogPercent(high, axisMin, axisMax)
  const left = Math.min(minPercent, maxPercent)
  const right = Math.max(minPercent, maxPercent)
  return {
    outOfRange,
    minPercent,
    maxPercent,
    blueLeft: left,
    blueWidth: right - left,
  }
}

export function priorityToLogPercent(priorityGwei, axisMin, axisMax) {
  const value = Number(priorityGwei)
  const min = Number(axisMin)
  const max = Number(axisMax)
  if (!(value > 0) || !(min > 0) || !(max > min)) return 0
  const logMin = Math.log(min)
  const logMax = Math.log(max)
  const clamped = Math.min(max, Math.max(min, value))
  return ((Math.log(clamped) - logMin) / (logMax - logMin)) * 100
}

export function logPercentToPriority(percent, axisMin, axisMax) {
  const min = Number(axisMin)
  const max = Number(axisMax)
  if (!(min > 0) || !(max > min)) {
    return Math.max(PRIORITY_GWEI_PER_KGWEI, Math.round(min) || PRIORITY_GWEI_PER_KGWEI)
  }
  const t = Math.min(100, Math.max(0, Number(percent))) / 100
  const logMin = Math.log(min)
  const logMax = Math.log(max)
  const value = Math.exp(logMin + t * (logMax - logMin))
  return Math.max(1, Math.round(value))
}

export function clampPriorityGwei(value, minPriorityGwei, maxPriorityGwei) {
  const { min, max } = parsePriorityBounds(minPriorityGwei, maxPriorityGwei)
  const n = Math.round(Number(value))
  if (!Number.isFinite(n) || n <= 0) return min
  return Math.min(max, Math.max(min, n))
}

export const AUTO_QUEUE_POSITION_MIN = 1
export const AUTO_QUEUE_POSITION_MAX = 99
/** Fixed decorative red margin on each side of the Auto queue-position range bar. */
export const AUTO_QUEUE_POSITION_BAR_MARGIN = 10

export function normalizeAutoQueuePosition(value, fallback = 50) {
  const n = Number(value)
  if (!Number.isFinite(n)) {
    return Math.min(
      AUTO_QUEUE_POSITION_MAX,
      Math.max(AUTO_QUEUE_POSITION_MIN, Math.round(Number(fallback)) || 50),
    )
  }
  return Math.min(
    AUTO_QUEUE_POSITION_MAX,
    Math.max(AUTO_QUEUE_POSITION_MIN, Math.round(n)),
  )
}
