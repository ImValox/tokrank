/**
 * Minimal zero-dependency Protobuf wire-format reader for decoding
 * Antigravity SQLite generation metadata blobs without .proto schemas.
 */

export interface ProtoField {
  fieldNumber: number;
  wireType: number;
  varint?: bigint;
  bytes?: Uint8Array;
  fixed64?: bigint;
  fixed32?: number;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function readVarint(buf: Uint8Array, offset: number): [bigint, number] | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && shift <= 63n) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return [result, pos];
    }
    shift += 7n;
  }
  return null;
}

export function decodeProtoFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = 0;
  const len = buf.length;

  while (pos < len) {
    const tagRes = readVarint(buf, pos);
    if (!tagRes) break;
    const [tag, nextPos] = tagRes;
    pos = nextPos;

    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 0x7n);
    if (fieldNumber <= 0) break;

    if (wireType === 0) {
      const valRes = readVarint(buf, pos);
      if (!valRes) break;
      fields.push({ fieldNumber, wireType, varint: valRes[0] });
      pos = valRes[1];
    } else if (wireType === 1) {
      if (pos + 8 > len) break;
      const view = new DataView(buf.buffer, buf.byteOffset + pos, 8);
      fields.push({ fieldNumber, wireType, fixed64: view.getBigUint64(0, true) });
      pos += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      if (!lenRes) break;
      const byteLen = Number(lenRes[0]);
      pos = lenRes[1];
      if (byteLen < 0 || pos + byteLen > len) break;
      fields.push({ fieldNumber, wireType, bytes: buf.subarray(pos, pos + byteLen) });
      pos += byteLen;
    } else if (wireType === 5) {
      if (pos + 4 > len) break;
      const view = new DataView(buf.buffer, buf.byteOffset + pos, 4);
      fields.push({ fieldNumber, wireType, fixed32: view.getUint32(0, true) });
      pos += 4;
    } else {
      // Deprecated groups or unknown wire types — stop safely
      break;
    }
  }

  return fields;
}

export function getProtoMessage(buf: Uint8Array, fieldNumber: number): Uint8Array | undefined {
  for (const f of decodeProtoFields(buf)) {
    if (f.fieldNumber === fieldNumber && f.wireType === 2 && f.bytes) {
      return f.bytes;
    }
  }
  return undefined;
}

export function getProtoVarint(buf: Uint8Array, fieldNumber: number): number | undefined {
  for (const f of decodeProtoFields(buf)) {
    if (f.fieldNumber === fieldNumber && f.wireType === 0 && f.varint !== undefined) {
      const clamped = f.varint > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(f.varint);
      return clamped >= 0 ? clamped : 0;
    }
  }
  return undefined;
}

export function getProtoString(buf: Uint8Array, fieldNumber: number): string | undefined {
  const bytes = getProtoMessage(buf, fieldNumber);
  if (!bytes || bytes.length === 0) return undefined;
  const s = utf8Decoder.decode(bytes).trim();
  return s.length > 0 ? s : undefined;
}

/** Decode google.protobuf.Timestamp ({ #1: seconds, #2: nanos }) to epoch ms */
export function decodeProtoTimestampMs(buf: Uint8Array): number | undefined {
  const sec = getProtoVarint(buf, 1);
  if (sec === undefined || sec <= 0) return undefined;
  const nanos = getProtoVarint(buf, 2) ?? 0;
  const ms = sec * 1000 + Math.floor(nanos / 1_000_000);
  // Sanity check: between 2020-01-01 and 2100-01-01
  if (ms < 1_577_836_800_000 || ms > 4_102_444_800_000) return undefined;
  return ms;
}
