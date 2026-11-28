// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2026 Bitti09 — modplayjs contributors
// Ported from: Extended Module file layout (xm_load.c, XM format 0x0104)
// — write side. XM writer: serialize a ModuleData into FastTracker II
// .xm bytes. Old-format (1-sample) instruments, packed patterns, delta
// sample data.

import type { ExportPlugin } from '@modplayjs/core';
import type { ModuleData, Pattern } from '@modplayjs/core';

class ByteWriter {
  private buf = new Uint8Array(1024);
  private len = 0;

  private ensure(extra: number): void {
    if (this.len + extra > this.buf.length) {
      let size = this.buf.length * 2;
      while (size < this.len + extra) size *= 2;
      const next = new Uint8Array(size);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16le(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >> 8) & 0xff;
  }

  u32le(v: number): void {
    this.ensure(4);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >> 8) & 0xff;
    this.buf[this.len++] = (v >> 16) & 0xff;
    this.buf[this.len++] = (v >>> 24) & 0xff;
  }

  bytes(src: Uint8Array): void {
    this.ensure(src.length);
    this.buf.set(src, this.len);
    this.len += src.length;
  }

  ascii(text: string, width: number): void {
    this.ensure(width);
    for (let i = 0; i < width; i++) {
      this.buf[this.len++] = i < text.length ? text.charCodeAt(i) & 0xff : 0;
    }
  }

  zeros(n: number): void {
    this.ensure(n);
    this.buf.fill(0, this.len, this.len + n);
    this.len += n;
  }

  patchU16le(off: number, v: number): void {
    this.buf[off] = v & 0xff;
    this.buf[off + 1] = (v >> 8) & 0xff;
  }

  patchU32le(off: number, v: number): void {
    this.buf[off] = v & 0xff;
    this.buf[off + 1] = (v >> 8) & 0xff;
    this.buf[off + 2] = (v >> 16) & 0xff;
    this.buf[off + 3] = (v >>> 24) & 0xff;
  }

  get bytes_(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

/** Pack one XM pattern (each row: per-channel variable-length records). */
function packPattern(pat: Pattern, chn: number): Uint8Array {
  const w = new ByteWriter();
  for (let r = 0; r < pat.rows; r++) {
    for (let c = 0; c < chn; c++) {
      const e = pat.tracks[c]?.event[r] ?? { note: 0, ins: 0, vol: 0, fxt: 0, fxp: 0, f2t: 0, f2p: 0 };
      let type = 0;
      const fields: number[] = [];

      // XM file notes are 12 lower than libxmp internal (XM C-0 = 1,
      // libxmp C-0 = 13); 97 = key-off marker (xm.ts:266-269).
      if (e.note > 0 && e.note < 130) {
        type |= 0x01;
        fields.push(e.note > 12 && e.note < 109 ? e.note - 12 : 97);
      }
      if (e.ins > 0) { type |= 0x02; fields.push(e.ins & 0xff); }
      if (e.vol > 0) {
        type |= 0x04;
        // XM volume column: 0x10..0x50 = volume 0..64
        fields.push(0x10 + Math.min(64, e.vol) - 1);
      }
      if (e.fxt || e.fxp) {
        if (e.fxt) { type |= 0x08; fields.push(e.fxt & 0xff); }
        if (e.fxp) { type |= 0x10; fields.push(e.fxp & 0xff); }
      }

      if (type === 0) {
        w.u8(0x80); // a single 0x80 byte = empty note+ins+vol+fx
      } else {
        w.u8(0x80 | type);
        for (const f of fields) w.u8(f);
      }
    }
  }
  return w.bytes_;
}

const writeXm = (mod: ModuleData): Uint8Array => {
  const w = new ByteWriter();
  const chnCount = Math.min(32, mod.chn);
  const patCount = mod.pat;
  const insCount = mod.ins;

  // ---- header: ID block (58) + version u16 + headersz u32 + fields ----
  w.ascii('Extended Module: ', 17);
  w.ascii(mod.title || '', 20);
  w.u8(0x1a);
  w.ascii('modplayjs', 20);
  w.u16le(0x0104);   // version 1.04
  w.u32le(20 + 256); // header size: fields (20) + order table (256)
  w.u16le(Math.min(256, mod.len));
  w.u16le(mod.restart);
  w.u16le(chnCount);
  w.u16le(patCount);
  w.u16le(insCount);
  w.u16le(mod.periodType === 1 ? 1 : 0); // flags: bit 0 = linear periods
  w.u16le(mod.speed);
  w.u16le(mod.bpm);
  for (let i = 0; i < 256; i++) w.u8(mod.xxo[i] ?? 0);

  // ---- patterns (strictly sequential, no alignment padding) ----
  for (let p = 0; p < patCount; p++) {
    const pat = mod.patterns[p]!;
    const packed = packPattern(pat, chnCount);
    w.u32le(9); // pattern header size
    w.u8(0); // packing type
    w.u16le(pat.rows);
    w.u16le(packed.length);
    w.bytes(packed);
  }

  // ---- instruments (XM 1.04: 263-byte header when nsm > 0, 29-byte when nsm === 0) ----
  for (let i = 0; i < insCount; i++) {
    const ins = mod.instruments[i]!;
    const nsm = ins.nsm > 0 && ins.sub.length > 0 ? 1 : 0;
    w.u32le(nsm > 0 ? 263 : 29); // instrument header size
    w.ascii(ins.name || '', 22);
    w.u8(0); // type
    w.u16le(nsm);
    if (nsm > 0) {
      const sub = ins.sub[0]!;
      const smp = mod.samples[sub.sid];
      w.u32le(40); // sample header size
      w.zeros(96); // 96-note sample map (all -> sample 0)
      w.zeros(48); // volume envelope points (12 × 4)
      w.zeros(48); // panning envelope points (12 × 4)
      w.zeros(10); // env counts, sustain/loop points, env flags
      w.u8(sub.vwf & 0xff); // vibrato type
      w.u8(sub.vsw & 0xff); // vibrato sweep
      w.u8(sub.vde & 0xff); // vibrato depth
      w.u8(sub.vra & 0xff); // vibrato rate
      w.u16le(Math.min(0xffff, Math.max(0, ins.rls ?? 0))); // volume fadeout
      w.zeros(22); // reserved (pads instrument header to 263 bytes)

      // 40-byte XM sample header
      const looped = !!(smp && smp.loopEnd > smp.loopStart);
      w.u32le(smp?.length ?? 0);
      w.u32le(looped ? smp!.loopStart : 0);
      w.u32le(looped ? smp!.loopEnd - smp!.loopStart : 0);
      w.u8(Math.min(64, smp?.volume ?? 64));
      w.u8((smp?.finetune ?? 0) & 0xff);
      w.u8(looped ? 1 : 0); // type: 0=none, 1=forward loop, 8-bit mono
      w.u8(sub.pan >= 0 && sub.pan <= 255 ? sub.pan : 0x80); // panning
      w.u8(sub.xpo & 0xff); // relative note (signed i8)
      w.u8(0); // reserved (0 = delta PCM)
      w.ascii((smp?.name ?? '').slice(0, 22), 22);

      // delta-encoded signed 8-bit PCM (XM stores cur - prev)
      if (smp && smp.length > 0) {
        let prev = 0;
        const delta = new Uint8Array(smp.length);
        for (let j = 0; j < smp.length; j++) {
          const s8 = (smp.data[j]! - 128) & 0xff;
          delta[j] = (s8 - prev) & 0xff;
          prev = s8;
        }
        w.bytes(delta);
      }
    }
  }

  return w.bytes_;
};

export const xmExportPlugin = (): ExportPlugin => ({
  name: 'xm',
  label: 'FastTracker II (.xm)',
  extension: 'xm',
  supports: (mod: ModuleData) => mod.format === 'xm',
  write: writeXm,
});
