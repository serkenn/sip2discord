// Asterisk の ExternalMedia とやり取りする RTP (RFC 3550) の最小限の実装。

export const RTP_HEADER_SIZE = 12;

/** RTP パケットを読む。RTP でなければ null。 */
export function parseRtp(buf) {
  if (buf.length < RTP_HEADER_SIZE) return null;
  const version = buf[0] >> 6;
  if (version !== 2) return null;
  const padding = (buf[0] & 0x20) !== 0;
  const extension = (buf[0] & 0x10) !== 0;
  const csrcCount = buf[0] & 0x0f;
  let offset = RTP_HEADER_SIZE + csrcCount * 4;
  if (extension) {
    if (buf.length < offset + 4) return null;
    offset += 4 + buf.readUInt16BE(offset + 2) * 4;
  }
  let end = buf.length;
  if (padding) end -= buf[buf.length - 1];
  if (offset > end) return null;
  return {
    marker: (buf[1] & 0x80) !== 0,
    payloadType: buf[1] & 0x7f,
    sequence: buf.readUInt16BE(2),
    timestamp: buf.readUInt32BE(4),
    ssrc: buf.readUInt32BE(8),
    payload: buf.subarray(offset, end),
  };
}

/** 連番とタイムスタンプを管理しながら RTP パケットを作る。 */
export class RtpPacketizer {
  constructor({ payloadType, ssrc = (Math.random() * 0x100000000) >>> 0 }) {
    this.payloadType = payloadType;
    this.ssrc = ssrc;
    this.sequence = (Math.random() * 0x10000) & 0xffff;
    this.timestamp = (Math.random() * 0x100000000) >>> 0;
    this.marker = true;
  }

  /** 送らずに時間だけ進める (無音の間)。次のパケットにはマーカーを立てる。 */
  skip(samples) {
    this.timestamp = (this.timestamp + samples) >>> 0;
    this.marker = true;
  }

  packet(payload, samples) {
    const buf = Buffer.alloc(RTP_HEADER_SIZE + payload.length);
    buf[0] = 0x80;
    buf[1] = (this.marker ? 0x80 : 0) | (this.payloadType & 0x7f);
    buf.writeUInt16BE(this.sequence, 2);
    buf.writeUInt32BE(this.timestamp, 4);
    buf.writeUInt32BE(this.ssrc, 8);
    payload.copy(buf, RTP_HEADER_SIZE);
    this.sequence = (this.sequence + 1) & 0xffff;
    this.timestamp = (this.timestamp + samples) >>> 0;
    this.marker = false;
    return buf;
  }
}
