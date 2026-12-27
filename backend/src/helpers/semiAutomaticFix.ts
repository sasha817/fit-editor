/**
 * Semi-automatic lap fix for swimming FIT files.
 *
 * Detects and fixes three common watch errors:
 * 1. False-merge: two pool lengths merged into one (double time) → SPLIT
 * 2. False-split: one length split into two too-short ones (false turn) → MERGE
 * 3. Wrong stroke type: individual lengths with incorrect stroke → MAJORITY VOTE
 *
 * FIT structure:
 * - lengthMesgs contain both "active" (swimming) and "idle" (rest) lengths
 * - Idle lengths are NOT owned by any lap (pause laps have numLengths=0)
 * - Swim laps own active lengths via firstLengthIndex + numLengths
 *
 * See docs/semi-automatic-lap-fix.md for full design.
 */

const SPLIT_THRESHOLD = 1.5; // Length > 1.5× average = suspected false-merge
const SHORT_THRESHOLD = 0.7; // Length < 0.7× median = suspiciously short
const VERY_SHORT_THRESHOLD = 0.5; // Length < 0.5× median = implausibly short
const MERGE_SUM_MIN = 0.8; // Merged sum must be >= 0.8× median
const MERGE_SUM_MAX = 1.5; // Merged sum must be <= 1.5× median
const DRILL_STROKE = 'drill';

interface LengthMessage {
  messageIndex: number;
  totalTimerTime: number;
  swimStroke?: string;
  lengthType?: string;
  [key: string]: any;
}

interface LapMessage {
  messageIndex: number;
  firstLengthIndex: number;
  numLengths: number;
  [key: string]: any;
}

interface SessionMessage {
  numLengths: number;
  [key: string]: any;
}

export interface FixChange {
  lapIndex: number;
  lapDistance: number;
  action: 'split' | 'merge' | 'stroke';
  description: string;
  originalLengthIndices: number[];
  originalTimes: number[];
  newTimes: number[];
  originalStroke?: string;
  newStroke?: string;
}

interface FixResult {
  lengths: LengthMessage[];
  laps: LapMessage[];
  session?: SessionMessage;
  splits: number;
  merges: number;
  strokeFixes: number;
  changes: FixChange[];
  log: string[];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Apply semi-automatic fixes to decoded FIT messages.
 * Returns new arrays with structured change records.
 */
export function applySemiAutomaticFix(messages: {
  lapMesgs?: LapMessage[];
  lengthMesgs?: LengthMessage[];
  sessionMesgs?: SessionMessage[];
}): FixResult {
  const log: string[] = [];
  const changes: FixChange[] = [];
  let splits = 0;
  let merges = 0;
  let strokeFixes = 0;

  const laps = messages.lapMesgs || [];
  const lengths = messages.lengthMesgs || [];
  const session = messages.sessionMesgs?.[0];

  if (laps.length === 0 || lengths.length === 0) {
    log.push('No laps or lengths found, skipping semi-automatic fix');
    return { lengths, laps, session, splits, merges, strokeFixes, changes, log };
  }

  log.push(`Analyzing ${laps.length} laps, ${lengths.length} lengths`);

  const oldToNew: Map<number, LengthMessage[]> = new Map();

  laps.forEach((lap, lapIdx) => {
    if (lap.numLengths === 0) return;

    const startIdx = lap.firstLengthIndex;
    const endIdx = startIdx + lap.numLengths;
    const lapLengths = lengths.slice(startIdx, endIdx);

    const analyzable = lapLengths.filter(
      l => l.lengthType === 'active' && l.swimStroke !== DRILL_STROKE
    );

    if (analyzable.length < 2) {
      lapLengths.forEach(l => oldToNew.set(l.messageIndex, [l]));
      return;
    }

    const times = analyzable.map(l => l.totalTimerTime || 0);
    const avgTime = times.reduce((a, b) => a + b, 0) / times.length;
    const medTime = median(times);
    const splitThreshold = avgTime * SPLIT_THRESHOLD;
    const shortThreshold = medTime * SHORT_THRESHOLD;
    const veryShortThreshold = medTime * VERY_SHORT_THRESHOLD;
    const mergeSumMin = medTime * MERGE_SUM_MIN;
    const mergeSumMax = medTime * MERGE_SUM_MAX;

    log.push(
      `Lap ${lapIdx + 1}: avg=${avgTime.toFixed(1)}s, median=${medTime.toFixed(1)}s, ` +
      `split>${splitThreshold.toFixed(1)}s, short<${shortThreshold.toFixed(1)}s, veryshort<${veryShortThreshold.toFixed(1)}s`
    );

    // === Step 1: Detect false-merges (split) ===
    const toSplit = new Set<number>();
    analyzable.forEach(l => {
      if (l.totalTimerTime > splitThreshold) {
        toSplit.add(l.messageIndex);
      }
    });

    interface WorkItem {
      original: LengthMessage;
      parts: LengthMessage[];
    }

    const workList: WorkItem[] = lapLengths.map(l => {
      if (toSplit.has(l.messageIndex)) {
        const half = l.totalTimerTime / 2;
        log.push(`  Length ${l.messageIndex}: SPLIT ${l.totalTimerTime.toFixed(1)}s → 2× ${half.toFixed(1)}s`);
        changes.push({
          lapIndex: lapIdx,
          lapDistance: lap.totalDistance || 0,
          action: 'split',
          description: `Length split: ${l.totalTimerTime.toFixed(1)}s → 2× ${half.toFixed(1)}s`,
          originalLengthIndices: [l.messageIndex],
          originalTimes: [l.totalTimerTime],
          newTimes: [half, half],
        });
        splits++;
        return {
          original: l,
          parts: [
            { ...l, totalTimerTime: half },
            { ...l, totalTimerTime: half },
          ],
        };
      }
      return { original: l, parts: [l] };
    });

    // === Step 2: Detect false-splits (merge) ===
    const mergeIndices = new Set<number>();

    const isMergeable = (item: WorkItem) =>
      item.parts.length === 1 &&
      item.original.lengthType === 'active' &&
      item.original.swimStroke !== DRILL_STROKE;

    // Pass 2a: Very-short lengths
    for (let i = 0; i < workList.length; i++) {
      const item = workList[i];
      if (!isMergeable(item) || mergeIndices.has(i)) continue;

      const t = item.original.totalTimerTime;
      if (t >= veryShortThreshold) continue;

      const candidates: { mergeWith: number; sum: number; distToMedian: number }[] = [];

      if (i > 0 && isMergeable(workList[i - 1]) && !mergeIndices.has(i - 1)) {
        const left = workList[i - 1];
        const sum = left.original.totalTimerTime + t;
        if (sum >= mergeSumMin && sum <= mergeSumMax) {
          candidates.push({ mergeWith: i - 1, sum, distToMedian: Math.abs(sum - medTime) });
        }
      }

      if (i < workList.length - 1 && isMergeable(workList[i + 1]) && !mergeIndices.has(i + 1)) {
        const right = workList[i + 1];
        const sum = t + right.original.totalTimerTime;
        if (sum >= mergeSumMin && sum <= mergeSumMax) {
          candidates.push({ mergeWith: i + 1, sum, distToMedian: Math.abs(sum - medTime) });
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => a.distToMedian - b.distToMedian);
        const best = candidates[0];
        const otherIdx = best.mergeWith;
        const firstIdx = Math.min(i, otherIdx);
        const secondIdx = Math.max(i, otherIdx);
        const first = workList[firstIdx];
        const second = workList[secondIdx];

        log.push(
          `  MERGE lengths ${first.original.messageIndex}+${second.original.messageIndex}: ` +
          `${first.original.totalTimerTime.toFixed(1)}s + ${second.original.totalTimerTime.toFixed(1)}s → ${best.sum.toFixed(1)}s`
        );
        changes.push({
          lapIndex: lapIdx,
          lapDistance: lap.totalDistance || 0,
          action: 'merge',
          description: `Lengths merged: ${first.original.totalTimerTime.toFixed(1)}s + ${second.original.totalTimerTime.toFixed(1)}s → ${best.sum.toFixed(1)}s`,
          originalLengthIndices: [first.original.messageIndex, second.original.messageIndex],
          originalTimes: [first.original.totalTimerTime, second.original.totalTimerTime],
          newTimes: [best.sum],
        });

        workList[firstIdx].parts = [{ ...first.original, totalTimerTime: best.sum }];
        mergeIndices.add(secondIdx);
        merges++;
      }
    }

    // Pass 2b: Consecutive short pairs
    for (let i = 0; i < workList.length - 1; i++) {
      if (mergeIndices.has(i) || mergeIndices.has(i + 1)) continue;

      const curr = workList[i];
      const next = workList[i + 1];
      if (!isMergeable(curr) || !isMergeable(next)) continue;

      const t1 = curr.original.totalTimerTime;
      const t2 = next.original.totalTimerTime;
      const sum = t1 + t2;

      const bothShort = t1 < shortThreshold && t2 < shortThreshold;
      const sumNormal = sum >= mergeSumMin && sum <= mergeSumMax;

      if (bothShort && sumNormal) {
        log.push(
          `  Lengths ${curr.original.messageIndex}+${next.original.messageIndex}: MERGE ` +
          `${t1.toFixed(1)}s + ${t2.toFixed(1)}s → ${sum.toFixed(1)}s`
        );
        changes.push({
          lapIndex: lapIdx,
          lapDistance: lap.totalDistance || 0,
          action: 'merge',
          description: `Lengths merged: ${t1.toFixed(1)}s + ${t2.toFixed(1)}s → ${sum.toFixed(1)}s`,
          originalLengthIndices: [curr.original.messageIndex, next.original.messageIndex],
          originalTimes: [t1, t2],
          newTimes: [sum],
        });
        curr.parts = [{ ...curr.original, totalTimerTime: sum }];
        mergeIndices.add(i + 1);
        merges++;
        i++;
      }
    }

    workList.forEach((item, i) => {
      if (mergeIndices.has(i)) {
        oldToNew.set(item.original.messageIndex, []);
      } else {
        oldToNew.set(item.original.messageIndex, item.parts);
      }
    });

    // === Step 3: Stroke majority vote ===
    const strokeCounts: Map<string, number> = new Map();
    analyzable.forEach(l => {
      if (l.swimStroke) {
        strokeCounts.set(l.swimStroke, (strokeCounts.get(l.swimStroke) || 0) + 1);
      }
    });

    let majorityStroke: string | undefined;
    let maxCount = 0;
    strokeCounts.forEach((count, stroke) => {
      if (count > maxCount) {
        maxCount = count;
        majorityStroke = stroke;
      }
    });

    if (majorityStroke) {
      lapLengths.forEach(l => {
        if (l.lengthType === 'active' && l.swimStroke !== DRILL_STROKE && l.swimStroke !== majorityStroke) {
          const replacements = oldToNew.get(l.messageIndex);
          if (replacements && replacements.length > 0) {
            log.push(`  Length ${l.messageIndex}: stroke ${l.swimStroke} → ${majorityStroke}`);
            changes.push({
              lapIndex: lapIdx,
              lapDistance: lap.totalDistance || 0,
              action: 'stroke',
              description: `Stroke corrected: ${l.swimStroke} → ${majorityStroke}`,
              originalLengthIndices: [l.messageIndex],
              originalTimes: [l.totalTimerTime],
              newTimes: replacements.map(r => r.totalTimerTime),
              originalStroke: l.swimStroke,
              newStroke: majorityStroke,
            });
            replacements.forEach(r => { r.swimStroke = majorityStroke; });
            strokeFixes++;
          }
        }
      });
    }
  });

  // Build new lengths array
  const newLengths: LengthMessage[] = [];
  const oldIndexToNewIndex: Map<number, number> = new Map();

  lengths.forEach(len => {
    const replacements = oldToNew.get(len.messageIndex);
    if (replacements) {
      oldIndexToNewIndex.set(len.messageIndex, newLengths.length);
      replacements.forEach(r => {
        r.messageIndex = newLengths.length;
        newLengths.push(r);
      });
    } else {
      oldIndexToNewIndex.set(len.messageIndex, newLengths.length);
      len.messageIndex = newLengths.length;
      newLengths.push(len);
    }
  });

  // Reconcile lap indices
  laps.forEach(lap => {
    if (lap.numLengths === 0) {
      const oldFirst = lap.firstLengthIndex;
      let shift = 0;
      for (const [oldIdx, replacements] of oldToNew.entries()) {
        if (oldIdx < oldFirst) {
          shift += replacements.length - 1;
        }
      }
      lap.firstLengthIndex = oldFirst + shift;
    } else {
      const oldFirst = lap.firstLengthIndex;
      const oldCount = lap.numLengths;
      const oldDistance = lap.totalDistance || 0;
      const newFirst = oldIndexToNewIndex.get(oldFirst);
      if (newFirst !== undefined) {
        lap.firstLengthIndex = newFirst;
      }

      let newCount = 0;
      for (let i = 0; i < oldCount; i++) {
        const oldLenIdx = oldFirst + i;
        const replacements = oldToNew.get(oldLenIdx);
        newCount += replacements ? replacements.length : 1;
      }
      lap.numLengths = newCount;

      // Also update numActiveLengths (all lengths in a swim lap are active)
      if (lap.numActiveLengths !== undefined && lap.numActiveLengths === oldCount) {
        lap.numActiveLengths = newCount;
      }

      // Update totalDistance proportionally: (newCount / oldCount) * oldDistance
      if (oldCount > 0 && newCount !== oldCount && oldDistance > 0) {
        lap.totalDistance = Math.round((newCount / oldCount) * oldDistance);
        log.push(`  Lap distance: ${oldDistance}m → ${lap.totalDistance}m (${oldCount} → ${newCount} lengths)`);
      }
    }
  });

  if (session) {
    const activeCount = newLengths.filter(l => l.lengthType === 'active').length;
    session.numLengths = activeCount;
    if (session.numActiveLengths !== undefined) {
      session.numActiveLengths = activeCount;
    }
    // Update session totalDistance as sum of all lap distances
    const totalLapDistance = laps.reduce((sum, lap) => sum + (lap.totalDistance || 0), 0);
    if (totalLapDistance > 0 && session.totalDistance !== totalLapDistance) {
      log.push(`Session distance: ${session.totalDistance}m → ${totalLapDistance}m`);
      session.totalDistance = totalLapDistance;
    }
  }

  log.push(`Done: ${splits} splits, ${merges} merges, ${strokeFixes} stroke fixes`);

  return {
    lengths: newLengths,
    laps,
    session,
    splits,
    merges,
    strokeFixes,
    changes,
    log,
  };
}

/**
 * Preview what fixes would be applied, without modifying input.
 */
export function previewFix(messages: {
  lapMesgs?: LapMessage[];
  lengthMesgs?: LengthMessage[];
  sessionMesgs?: SessionMessage[];
}): { changes: FixChange[]; summary: { splits: number; merges: number; strokeFixes: number; total: number } } {
  const copy = JSON.parse(JSON.stringify(messages));
  const result = applySemiAutomaticFix(copy);
  return {
    changes: result.changes,
    summary: {
      splits: result.splits,
      merges: result.merges,
      strokeFixes: result.strokeFixes,
      total: result.changes.length,
    },
  };
}
