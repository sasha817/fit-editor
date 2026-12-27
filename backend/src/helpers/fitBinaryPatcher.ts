/**
 * FIT binary patcher.
 * Applies semi-automatic fixes by modifying the original FIT file at the byte level,
 * preserving all original encoding. Produces Garmin Connect compatible files.
 */

import { Decoder, Stream } from '@garmin/fitsdk';
import {
  parseFitFile,
  readField,
  writeField,
  getRecordBytes,
  calculateCRC,
  type FitRecord,
  type DataRecord,
  type ParsedFitFile,
} from './fitBinaryParser';
import { applySemiAutomaticFix, type FixChange } from './semiAutomaticFix';

// Field definition numbers (from FIT Profile)
const FIELD = {
  LENGTH: {
    TOTAL_TIMER_TIME: 4,      // uint32, scale 1000 (milliseconds)
    SWIM_STROKE: 7,           // enum, 1 byte
    MESSAGE_INDEX: 254,       // uint16
  },
  LAP: {
    TOTAL_DISTANCE: 9,        // uint32, scale 100 (centimeters)
    NUM_LENGTHS: 32,          // uint16
    FIRST_LENGTH_INDEX: 35,   // uint16
    SWIM_STROKE: 38,          // enum
    NUM_ACTIVE_LENGTHS: 40,   // uint16
    MESSAGE_INDEX: 254,       // uint16
  },
  SESSION: {
    TOTAL_DISTANCE: 9,        // uint32, scale 100 (centimeters)
    POOL_LENGTH: 44,          // uint16, scale 100 (centimeters)
    POOL_LENGTH_UNIT: 46,     // displayMeasure enum
    NUM_LENGTHS: 33,          // uint16
    NUM_ACTIVE_LENGTHS: 47,   // uint16
    MESSAGE_INDEX: 254,       // uint16
  },
};

// Global message numbers
const MESG_NUM = {
  SESSION: 18,
  LAP: 19,
  LENGTH: 101,
};

// Stroke enum values (FIT profile)
const STROKE_ENUM: Record<string, number> = {
  generic: 0,
  freestyle: 1,
  backstroke: 2,
  breaststroke: 3,
  butterfly: 4,
  drill: 5,
};

interface PatchResult {
  buffer: Buffer;
  changes: FixChange[];
  log: string[];
}

/**
 * Apply semi-automatic fixes via binary patching.
 * Returns a new Buffer with modifications applied.
 *
 * @param originalBuffer - Original FIT file buffer
 * @param semiAutomatic - Whether to apply semi-automatic fixes
 * @param poolLengthOverride - Optional pool length in meters to override
 * @param poolLengthUnit - Optional pool length unit ("metric" or "statute")
 */
export function patchFitFile(
  originalBuffer: Buffer,
  semiAutomatic = true,
  poolLengthOverride?: number,
  poolLengthUnit?: string
): PatchResult {
  const log: string[] = [];

  // Step 1: Decode with SDK to get semantic messages and run fix analysis
  const stream = Stream.fromBuffer(originalBuffer);
  const decoder = new Decoder(stream);
  const { messages } = decoder.read();

  let changes: FixChange[] = [];
  let fixedLaps: any[] = [];
  let fixedSession: any = null;

  if (semiAutomatic) {
    const result = applySemiAutomaticFix(messages);
    changes = result.changes;
    fixedLaps = result.laps;
    fixedSession = result.session;
    log.push(...result.log);
  }

  // If pool length override is provided, recalculate distances
  if (poolLengthOverride !== undefined && poolLengthOverride > 0) {
    log.push(`Pool length override: ${poolLengthOverride}m (${poolLengthUnit || 'metric'})`);

    // Recalculate all lap distances: numLengths × poolLength
    fixedLaps.forEach((lap: any) => {
      if (lap.numLengths > 0) {
        const oldDistance = lap.totalDistance || 0;
        lap.totalDistance = lap.numLengths * poolLengthOverride;
        if (oldDistance !== lap.totalDistance) {
          log.push(`  Lap distance recalculated: ${oldDistance}m → ${lap.totalDistance}m`);
        }
      }
    });

    // Recalculate session distance: sum of lap distances
    if (fixedSession) {
      const totalDistance = fixedLaps.reduce((sum: number, lap: any) => sum + (lap.totalDistance || 0), 0);
      if (fixedSession.totalDistance !== totalDistance) {
        log.push(`  Session distance recalculated: ${fixedSession.totalDistance}m → ${totalDistance}m`);
        fixedSession.totalDistance = totalDistance;
      }
      fixedSession.poolLength = poolLengthOverride;
      if (poolLengthUnit) {
        fixedSession.poolLengthUnit = poolLengthUnit;
      }
    }
  }

  if (changes.length === 0 && poolLengthOverride === undefined) {
    log.push('No changes to apply — returning original file');
    return { buffer: originalBuffer, changes: [], log };
  }

  // Step 2: Parse binary structure
  const parsed = parseFitFile(originalBuffer);
  log.push(`Parsed ${parsed.records.length} records`);

  // Step 3: Build index of data records by global message number
  const recordsByGlobal = new Map<number, { record: DataRecord; sdkIndex: number }[]>();
  const counters = new Map<number, number>();

  for (const record of parsed.records) {
    if (record.type !== 'data') continue;
    const g = record.globalMesgNum;
    if (!recordsByGlobal.has(g)) recordsByGlobal.set(g, []);
    const idx = counters.get(g) || 0;
    recordsByGlobal.get(g)!.push({ record, sdkIndex: idx });
    counters.set(g, idx + 1);
  }

  // Step 4: Work on a copy of the buffer
  let workingBuffer = Buffer.from(originalBuffer);

  interface RecordMod {
    record: DataRecord;
    action: 'modify' | 'split' | 'remove';
    newBytes?: Buffer;
  }

  const modifications: RecordMod[] = [];

  // Step 5: Apply length changes
  for (const change of changes) {
    log.push(`Applying: ${change.description}`);

    if (change.action === 'split') {
      const origIdx = change.originalLengthIndices[0];
      const lengthRecords = recordsByGlobal.get(MESG_NUM.LENGTH) || [];
      const target = lengthRecords.find(r => r.sdkIndex === origIdx);
      if (!target) {
        log.push(`  WARNING: Length record ${origIdx} not found`);
        continue;
      }

      const rec = target.record;
      const origTime = readField(workingBuffer, rec, FIELD.LENGTH.TOTAL_TIMER_TIME);
      if (origTime === null) {
        log.push(`  WARNING: Could not read totalTimerTime for record ${origIdx}`);
        continue;
      }

      const halfTime = Math.round(origTime / 2);
      writeField(workingBuffer, rec, FIELD.LENGTH.TOTAL_TIMER_TIME, halfTime);

      const recordBytes = getRecordBytes(workingBuffer, rec);
      modifications.push({
        record: rec,
        action: 'split',
        newBytes: recordBytes,
      });

      log.push(`  Split length ${origIdx}: ${origTime}ms → 2× ${halfTime}ms`);
    }

    else if (change.action === 'merge') {
      const [idx1, idx2] = change.originalLengthIndices;
      const lengthRecords = recordsByGlobal.get(MESG_NUM.LENGTH) || [];
      const target1 = lengthRecords.find(r => r.sdkIndex === idx1);
      const target2 = lengthRecords.find(r => r.sdkIndex === idx2);
      if (!target1 || !target2) {
        log.push(`  WARNING: Length records ${idx1}/${idx2} not found`);
        continue;
      }

      const rec1 = target1.record;
      const rec2 = target2.record;
      const t1 = readField(workingBuffer, rec1, FIELD.LENGTH.TOTAL_TIMER_TIME);
      const t2 = readField(workingBuffer, rec2, FIELD.LENGTH.TOTAL_TIMER_TIME);
      if (t1 === null || t2 === null) {
        log.push(`  WARNING: Could not read times for merge`);
        continue;
      }

      const sum = t1 + t2;
      writeField(workingBuffer, rec1, FIELD.LENGTH.TOTAL_TIMER_TIME, sum);
      modifications.push({ record: rec2, action: 'remove' });

      log.push(`  Merged lengths ${idx1}+${idx2}: ${t1}ms + ${t2}ms → ${sum}ms`);
    }

    else if (change.action === 'stroke') {
      const origIdx = change.originalLengthIndices[0];
      const lengthRecords = recordsByGlobal.get(MESG_NUM.LENGTH) || [];
      const target = lengthRecords.find(r => r.sdkIndex === origIdx);
      if (!target) {
        log.push(`  WARNING: Length record ${origIdx} not found for stroke fix`);
        continue;
      }

      const newStroke = change.newStroke || '';
      const strokeEnum = STROKE_ENUM[newStroke.toLowerCase()];
      if (strokeEnum === undefined) {
        log.push(`  WARNING: Unknown stroke type ${newStroke}`);
        continue;
      }

      writeField(workingBuffer, target.record, FIELD.LENGTH.SWIM_STROKE, strokeEnum);
      log.push(`  Stroke fix length ${origIdx}: → ${newStroke} (${strokeEnum})`);
    }
  }

  // Step 6: Update lap records with SDK-fixed values
  const lapRecords = recordsByGlobal.get(MESG_NUM.LAP) || [];
  fixedLaps.forEach((fixedLap, lapIdx) => {
    const target = lapRecords.find(r => r.sdkIndex === lapIdx);
    if (!target) return;

    const rec = target.record;
    if (fixedLap.numLengths !== undefined) {
      writeField(workingBuffer, rec, FIELD.LAP.NUM_LENGTHS, fixedLap.numLengths);
    }
    if (fixedLap.firstLengthIndex !== undefined) {
      writeField(workingBuffer, rec, FIELD.LAP.FIRST_LENGTH_INDEX, fixedLap.firstLengthIndex);
    }
    if (fixedLap.numActiveLengths !== undefined) {
      writeField(workingBuffer, rec, FIELD.LAP.NUM_ACTIVE_LENGTHS, fixedLap.numActiveLengths);
    }
    if (fixedLap.totalDistance !== undefined) {
      // totalDistance is scale 100 (centimeters)
      writeField(workingBuffer, rec, FIELD.LAP.TOTAL_DISTANCE, Math.round(fixedLap.totalDistance * 100));
    }
  });
  log.push(`Updated ${fixedLaps.length} lap records`);

  // Step 7: Update session record
  const sessionRecords = recordsByGlobal.get(MESG_NUM.SESSION) || [];
  if (fixedSession && sessionRecords.length > 0) {
    const rec = sessionRecords[0].record;
    if (fixedSession.totalDistance !== undefined) {
      // totalDistance is scale 100 (centimeters)
      writeField(workingBuffer, rec, FIELD.SESSION.TOTAL_DISTANCE, Math.round(fixedSession.totalDistance * 100));
    }
    if (fixedSession.poolLength !== undefined) {
      // poolLength is scale 100 (centimeters)
      writeField(workingBuffer, rec, FIELD.SESSION.POOL_LENGTH, Math.round(fixedSession.poolLength * 100));
      log.push(`  Session poolLength → ${fixedSession.poolLength}m`);
    }
    if (fixedSession.poolLengthUnit !== undefined) {
      // Map unit string to displayMeasure enum
      const unitMap: Record<string, number> = { metric: 0, statute: 1 };
      const unitEnum = unitMap[fixedSession.poolLengthUnit.toLowerCase()];
      if (unitEnum !== undefined) {
        writeField(workingBuffer, rec, FIELD.SESSION.POOL_LENGTH_UNIT, unitEnum);
        log.push(`  Session poolLengthUnit → ${fixedSession.poolLengthUnit} (${unitEnum})`);
      }
    }
    if (fixedSession.numLengths !== undefined) {
      writeField(workingBuffer, rec, FIELD.SESSION.NUM_LENGTHS, fixedSession.numLengths);
    }
    if (fixedSession.numActiveLengths !== undefined) {
      writeField(workingBuffer, rec, FIELD.SESSION.NUM_ACTIVE_LENGTHS, fixedSession.numActiveLengths);
    }
    log.push('Updated session record');
  }

  // Step 8: Build output
  const removedRecords = new Set<DataRecord>();
  const splitRecords = new Map<DataRecord, Buffer>();

  for (const mod of modifications) {
    if (mod.action === 'remove') {
      removedRecords.add(mod.record);
    } else if (mod.action === 'split') {
      splitRecords.set(mod.record, mod.newBytes!);
    }
  }

  const chunks: Buffer[] = [];

  for (const record of parsed.records) {
    if (record.type === 'data' && removedRecords.has(record)) {
      log.push(`  Removing record @${record.offset} (global ${record.globalMesgNum})`);
      continue;
    }

    const recordBytes = workingBuffer.slice(record.offset, record.endOffset);
    chunks.push(recordBytes);

    if (record.type === 'data' && splitRecords.has(record)) {
      const duplicate = splitRecords.get(record)!;
      chunks.push(duplicate);
      log.push(`  Splitting record @${record.offset} (global ${record.globalMesgNum})`);
    }
  }

  const dataSection = Buffer.concat(chunks);
  const newDataSize = dataSection.length;

  const newHeader = Buffer.from(parsed.header);
  newHeader.writeUInt32LE(newDataSize, 4);

  const headerCRC = calculateCRC(newHeader, 0, 12);
  newHeader.writeUInt16LE(headerCRC, 12);

  const fileWithoutCRC = Buffer.concat([newHeader, dataSection]);
  const fileCRC = calculateCRC(fileWithoutCRC, 0, fileWithoutCRC.length);
  const crcBuffer = Buffer.alloc(2);
  crcBuffer.writeUInt16LE(fileCRC, 0);

  const output = Buffer.concat([fileWithoutCRC, crcBuffer]);

  log.push(`Output size: ${output.length} bytes (original: ${originalBuffer.length})`);
  log.push(`Data size: ${newDataSize} (original: ${parsed.dataEnd - parsed.dataStart})`);

  return { buffer: output, changes, log };
}
