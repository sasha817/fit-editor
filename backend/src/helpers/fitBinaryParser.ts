/**
 * FIT binary file parser.
 * Parses a FIT file into records (definer + data messages) with byte offsets
 * and field layouts, enabling binary-level modification.
 */

const COMPRESSED_HEADER_MASK = 0x80;
const MESG_DEFINITION_MASK = 0x40;
const DEV_DATA_MASK = 0x20;
const LOCAL_MESG_NUM_MASK = 0x0F;

// FIT base type sizes
const BASE_TYPE_SIZES: Record<number, number> = {
  0x00: 1,  // enum
  0x01: 1,  // sint8
  0x02: 1,  // uint8
  0x83: 2,  // sint16
  0x84: 2,  // uint16
  0x85: 4,  // sint32
  0x86: 4,  // uint32
  0x07: 1,  // string (variable, size from definer)
  0x88: 4,  // float32
  0x89: 8,  // float64
  0x0A: 1,  // uint8z
  0x8B: 2,  // uint16z
  0x8C: 4,  // uint32z
  0x0D: 1,  // byte
  0x8E: 8,  // sint64
  0x8F: 8,  // uint64
  0x90: 8,  // uint64z
};

export interface FieldDefinition {
  defNum: number;
  size: number;
  baseType: number;
  offset: number; // byte offset within the data record (after header byte)
}

export interface MesgDefinition {
  localMesgNum: number;
  globalMesgNum: number;
  architecture: number; // 0 = little endian, 1 = big endian
  fields: FieldDefinition[];
  hasDevFields: boolean;
  devFields?: { defNum: number; size: number; offset: number }[];
  recordOffset: number; // byte offset of the definer message in the file
}

export interface DataRecord {
  type: 'data';
  offset: number; // byte offset of record header
  endOffset: number; // byte offset after this record
  localMesgNum: number;
  globalMesgNum: number;
  definer: MesgDefinition;
  headerByte: number;
}

export interface DefinerRecord {
  type: 'definer';
  offset: number;
  endOffset: number;
  localMesgNum: number;
  globalMesgNum: number;
  definition: MesgDefinition;
}

export type FitRecord = DataRecord | DefinerRecord;

export interface ParsedFitFile {
  header: Buffer;
  records: FitRecord[];
  dataStart: number;
  dataEnd: number;
  crcOffset: number;
  totalSize: number;
}

/**
 * Parse a FIT file into records.
 */
export function parseFitFile(buffer: Buffer): ParsedFitFile {
  const headerSize = buffer[0];
  const dataStart = headerSize;
  const dataSize = buffer.readUInt32LE(4);
  const dataEnd = dataStart + dataSize;
  const crcOffset = dataEnd;
  const totalSize = buffer.length;

  const header = buffer.slice(0, headerSize);
  const records: FitRecord[] = [];
  const definers = new Map<number, MesgDefinition>();

  let offset = dataStart;

  while (offset < dataEnd) {
    const recordHeader = buffer[offset];

    // Compressed timestamp header
    if ((recordHeader & COMPRESSED_HEADER_MASK) === COMPRESSED_HEADER_MASK) {
      // Compressed headers are complex; we'll handle them by skipping
      // For now, treat as data record with unknown size — this will break parsing
      // In practice, swimming files from watches don't use compressed headers
      throw new Error(`Compressed timestamp header at offset ${offset} not supported`);
    }

    const isDefiner = (recordHeader & MESG_DEFINITION_MASK) === MESG_DEFINITION_MASK;
    const hasDevData = (recordHeader & DEV_DATA_MASK) !== 0;
    const localMesgNum = recordHeader & LOCAL_MESG_NUM_MASK;

    if (isDefiner) {
      const architecture = buffer[offset + 2];
      const globalMesgNum = buffer.readUInt16LE(offset + 3);
      const numFields = buffer[offset + 5];

      let fieldOffset = offset + 6;
      const fields: FieldDefinition[] = [];
      let dataOffset = 0; // offset within data record (after header byte)

      for (let i = 0; i < numFields; i++) {
        const defNum = buffer[fieldOffset];
        const size = buffer[fieldOffset + 1];
        const baseType = buffer[fieldOffset + 2];
        fields.push({ defNum, size, baseType, offset: dataOffset });
        dataOffset += size;
        fieldOffset += 3;
      }

      let devFields: { defNum: number; size: number; offset: number }[] | undefined;
      if (hasDevData) {
        const numDevFields = buffer[fieldOffset];
        fieldOffset += 1;
        devFields = [];
        let devDataOffset = dataOffset;
        for (let i = 0; i < numDevFields; i++) {
          const defNum = buffer[fieldOffset];
          const size = buffer[fieldOffset + 1];
          devFields.push({ defNum, size, offset: devDataOffset });
          devDataOffset += size;
          fieldOffset += 3;
        }
      }

      const definition: MesgDefinition = {
        localMesgNum,
        globalMesgNum,
        architecture,
        fields,
        hasDevFields: hasDevData,
        devFields,
        recordOffset: offset,
      };

      definers.set(localMesgNum, definition);
      records.push({
        type: 'definer',
        offset,
        endOffset: fieldOffset,
        localMesgNum,
        globalMesgNum,
        definition,
      });
      offset = fieldOffset;
    } else {
      const definer = definers.get(localMesgNum);
      if (!definer) {
        throw new Error(`Data record at offset ${offset} has no definer for local type ${localMesgNum}`);
      }

      const totalFieldSize = definer.fields.reduce((sum, f) => sum + f.size, 0);
      const devFieldSize = definer.devFields?.reduce((sum, f) => sum + f.size, 0) || 0;
      const endOffset = offset + 1 + totalFieldSize + devFieldSize;

      records.push({
        type: 'data',
        offset,
        endOffset,
        localMesgNum,
        globalMesgNum: definer.globalMesgNum,
        definer,
        headerByte: recordHeader,
      });
      offset = endOffset;
    }
  }

  return { header, records, dataStart, dataEnd, crcOffset, totalSize };
}

/**
 * Find the byte offset of a field within a data record.
 */
export function getFieldOffset(record: DataRecord, defNum: number): number | null {
  const field = record.definer.fields.find(f => f.defNum === defNum);
  if (!field) return null;
  return record.offset + 1 + field.offset; // +1 for record header byte
}

/**
 * Read a field value from a data record.
 */
export function readField(buffer: Buffer, record: DataRecord, defNum: number): number | null {
  const field = record.definer.fields.find(f => f.defNum === defNum);
  if (!field) return null;

  const offset = record.offset + 1 + field.offset;
  const isBigEndian = record.definer.architecture === 1;

  switch (field.baseType) {
    case 0x00: // enum
    case 0x02: // uint8
    case 0x0A: // uint8z
      return buffer[offset];
    case 0x01: // sint8
      return buffer.readInt8(offset);
    case 0x84: // uint16
    case 0x8B: // uint16z
      return isBigEndian ? buffer.readUInt16BE(offset) : buffer.readUInt16LE(offset);
    case 0x83: // sint16
      return isBigEndian ? buffer.readInt16BE(offset) : buffer.readInt16LE(offset);
    case 0x86: // uint32
    case 0x8C: // uint32z
      return isBigEndian ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset);
    case 0x85: // sint32
      return isBigEndian ? buffer.readInt32BE(offset) : buffer.readInt32LE(offset);
    case 0x88: // float32
      return isBigEndian ? buffer.readFloatBE(offset) : buffer.readFloatLE(offset);
    case 0x89: // float64
      return isBigEndian ? buffer.readDoubleBE(offset) : buffer.readDoubleLE(offset);
    default:
      return null;
  }
}

/**
 * Write a field value to a data record (in-place modification of buffer).
 */
export function writeField(
  buffer: Buffer,
  record: DataRecord,
  defNum: number,
  value: number
): boolean {
  const field = record.definer.fields.find(f => f.defNum === defNum);
  if (!field) return false;

  const offset = record.offset + 1 + field.offset;
  const isBigEndian = record.definer.architecture === 1;

  switch (field.baseType) {
    case 0x00: // enum
    case 0x02: // uint8
    case 0x0A: // uint8z
      buffer[offset] = value & 0xFF;
      return true;
    case 0x01: // sint8
      buffer.writeInt8(value, offset);
      return true;
    case 0x84: // uint16
    case 0x8B: // uint16z:
      if (isBigEndian) buffer.writeUInt16BE(value, offset);
      else buffer.writeUInt16LE(value, offset);
      return true;
    case 0x83: // sint16
      if (isBigEndian) buffer.writeInt16BE(value, offset);
      else buffer.writeInt16LE(value, offset);
      return true;
    case 0x86: // uint32
    case 0x8C: // uint32z
      if (isBigEndian) buffer.writeUInt32BE(value, offset);
      else buffer.writeUInt32LE(value, offset);
      return true;
    case 0x85: // sint32
      if (isBigEndian) buffer.writeInt32BE(value, offset);
      else buffer.writeInt32LE(value, offset);
      return true;
    case 0x88: // float32
      if (isBigEndian) buffer.writeFloatBE(value, offset);
      else buffer.writeFloatLE(value, offset);
      return true;
    case 0x89: // float64
      if (isBigEndian) buffer.writeDoubleBE(value, offset);
      else buffer.writeDoubleLE(value, offset);
      return true;
    default:
      return false;
  }
}

/**
 * Get the raw bytes of a data record (including header byte).
 */
export function getRecordBytes(buffer: Buffer, record: DataRecord): Buffer {
  return buffer.slice(record.offset, record.endOffset);
}

/**
 * FIT CRC-16 algorithm.
 */
const crcTable = [
  0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
  0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400,
];

export function calculateCRC(buf: Buffer | Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const value = buf[i];
    let tmp = crcTable[crc & 0xF];
    crc = (crc >> 4) & 0x0FFF;
    crc = crc ^ tmp ^ crcTable[value & 0xF];
    tmp = crcTable[crc & 0xF];
    crc = (crc >> 4) & 0x0FFF;
    crc = crc ^ tmp ^ crcTable[(value >> 4) & 0xF];
  }
  return crc & 0xFFFF;
}
