export const SUPPORTED_AUDIO_EXTENSIONS = [
  '.mp3',
  '.wav',
  '.wave',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.m4a',
  '.mp4',
  '.aac',
  '.webm',
  '.weba',
  '.aiff',
  '.aif',
  '.aifc',
  '.caf',
  '.wma',
  '.alac',
] as const;

export const AUDIO_FILE_ACCEPT = [
  'audio/*',
  'video/mp4',
  'video/webm',
  'application/ogg',
  ...SUPPORTED_AUDIO_EXTENSIONS,
].join(',');

export const AUDIO_FORMATS_LABEL =
  'MP3 · WAV · FLAC · OGG · Opus · M4A · AAC · AIFF · WebM';

const FORMAT_LABELS: Record<string, string> = {
  '.mp3': 'MP3',
  '.wav': 'WAV',
  '.wave': 'WAV',
  '.flac': 'FLAC',
  '.ogg': 'OGG Vorbis',
  '.oga': 'OGG Audio',
  '.opus': 'Opus',
  '.m4a': 'M4A / AAC',
  '.mp4': 'MP4 Audio',
  '.aac': 'AAC',
  '.webm': 'WebM Audio',
  '.weba': 'WebM Audio',
  '.aiff': 'AIFF',
  '.aif': 'AIFF',
  '.aifc': 'AIFC',
  '.caf': 'CAF',
  '.wma': 'WMA',
  '.alac': 'ALAC',
};

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

export function isSupportedAudioFile(fileName: string, mimeType = ''): boolean {
  const ext = getExtension(fileName);
  if ((SUPPORTED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return true;
  }
  const mime = mimeType.trim().toLowerCase();
  return (
    mime.startsWith('audio/') ||
    mime === 'video/mp4' ||
    mime === 'video/webm' ||
    mime === 'application/ogg'
  );
}

export function detectAudioFormatLabel(fileName: string, mimeType = ''): string {
  const ext = getExtension(fileName);
  if (FORMAT_LABELS[ext]) {
    return FORMAT_LABELS[ext];
  }
  const mime = mimeType.trim().toLowerCase();
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'MP3';
  if (mime.includes('flac')) return 'FLAC';
  if (mime.includes('opus')) return 'Opus';
  if (mime.includes('ogg')) return 'OGG';
  if (mime.includes('wav')) return 'WAV';
  if (mime.includes('aiff')) return 'AIFF';
  if (mime.includes('aac') || mime.includes('mp4')) return 'M4A / AAC';
  if (mime.includes('webm')) return 'WebM Audio';
  return ext ? ext.slice(1).toUpperCase() : 'Audio';
}

export interface DecodedPcmResult {
  sampleRate: number;
  channels: Float32Array[];
}

function readString(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Decode uncompressed RIFF/WAVE PCM (8/16/24/32-bit int and 32/64-bit IEEE float)
 * as a pure-TypeScript fallback when Web Audio decodeAudioData rejects non-standard headers.
 */
export function decodeWavPcm(buffer: ArrayBuffer): DecodedPcmResult | null {
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  if (readString(view, 0, 4) !== 'RIFF' || readString(view, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= buffer.byteLength) {
    const chunkId = readString(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const bodyOffset = pos + 8;

    if (chunkId === 'fmt ' && bodyOffset + 16 <= buffer.byteLength) {
      audioFormat = view.getUint16(bodyOffset, true);
      numChannels = view.getUint16(bodyOffset + 2, true);
      sampleRate = view.getUint32(bodyOffset + 4, true);
      bitsPerSample = view.getUint16(bodyOffset + 14, true);
      if (audioFormat === 0xfffe && chunkSize >= 40 && bodyOffset + 26 <= buffer.byteLength) {
        audioFormat = view.getUint16(bodyOffset + 24, true);
      }
    } else if (chunkId === 'data') {
      dataOffset = bodyOffset;
      dataSize = Math.min(chunkSize, buffer.byteLength - bodyOffset);
      break;
    }

    pos = bodyOffset + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0 || numChannels < 1 || sampleRate <= 0 || bitsPerSample <= 0) {
    return null;
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    return null;
  }

  const bytesPerSample = bitsPerSample >> 3;
  const frameSize = bytesPerSample * numChannels;
  if (frameSize <= 0) return null;
  const frameCount = Math.floor(dataSize / frameSize);
  if (frameCount <= 0) return null;

  const channels = Array.from({ length: numChannels }, () => new Float32Array(frameCount));

  for (let i = 0; i < frameCount; i++) {
    const frameBase = dataOffset + i * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const off = frameBase + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = view.getFloat32(off, true);
      } else if (audioFormat === 3 && bitsPerSample === 64) {
        sample = view.getFloat64(off, true);
      } else if (bitsPerSample === 8) {
        sample = (view.getUint8(off) - 128) / 128;
      } else if (bitsPerSample === 16) {
        sample = view.getInt16(off, true) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = view.getUint8(off);
        const b1 = view.getUint8(off + 1);
        const b2 = view.getUint8(off + 2);
        let val = b0 | (b1 << 8) | (b2 << 16);
        if (val & 0x800000) val |= ~0xffffff;
        sample = val / 8388608;
      } else if (bitsPerSample === 32) {
        sample = view.getInt32(off, true) / 2147483648;
      } else {
        return null;
      }
      channels[ch][i] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    }
  }

  return { sampleRate, channels };
}

function readIeee80Extended(view: DataView, offset: number): number {
  const expon = ((view.getUint8(offset) & 0x7f) << 8) | view.getUint8(offset + 1);
  const sign = view.getUint8(offset) & 0x80 ? -1 : 1;
  const hiMant = view.getUint32(offset + 2, false);
  const loMant = view.getUint32(offset + 6, false);
  if (expon === 0 && hiMant === 0 && loMant === 0) return 0;
  if (expon === 0x7fff) return 0;
  const f = (hiMant * 4294967296 + loMant) * Math.pow(2, expon - 16383 - 63);
  return sign * f;
}

/**
 * Decode AIFF / AIFC uncompressed PCM (8/16/24/32-bit big-endian, little-endian `sowt`,
 * and 32-bit IEEE float `fl32`) for browsers without native AIFF support.
 */
export function decodeAiffPcm(buffer: ArrayBuffer): DecodedPcmResult | null {
  if (buffer.byteLength < 38) return null;
  const view = new DataView(buffer);
  const formId = readString(view, 0, 4);
  const aiffType = readString(view, 8, 4);
  if (formId !== 'FORM' || (aiffType !== 'AIFF' && aiffType !== 'AIFC')) {
    return null;
  }

  let numChannels = 0;
  let numSampleFrames = 0;
  let bitsPerSample = 0;
  let sampleRate = 0;
  let compression = 'NONE';
  let ssndOffset = -1;
  let ssndSize = 0;

  let pos = 12;
  while (pos + 8 <= buffer.byteLength) {
    const chunkId = readString(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, false);
    const bodyOffset = pos + 8;

    if (chunkId === 'COMM' && bodyOffset + 18 <= buffer.byteLength) {
      numChannels = view.getInt16(bodyOffset, false);
      numSampleFrames = view.getUint32(bodyOffset + 2, false);
      bitsPerSample = view.getInt16(bodyOffset + 6, false);
      sampleRate = Math.round(readIeee80Extended(view, bodyOffset + 8));
      if (aiffType === 'AIFC' && chunkSize >= 22 && bodyOffset + 22 <= buffer.byteLength) {
        compression = readString(view, bodyOffset + 18, 4);
      }
    } else if (chunkId === 'SSND' && bodyOffset + 8 <= buffer.byteLength) {
      const innerOffset = view.getUint32(bodyOffset, false);
      ssndOffset = bodyOffset + 8 + innerOffset;
      ssndSize = Math.max(0, Math.min(chunkSize - 8 - innerOffset, buffer.byteLength - ssndOffset));
      break;
    }

    pos = bodyOffset + chunkSize + (chunkSize & 1);
  }

  if (ssndOffset < 0 || numChannels < 1 || sampleRate <= 0 || bitsPerSample <= 0) {
    return null;
  }
  const compLower = compression.toLowerCase();
  if (compLower !== 'none' && compLower !== 'sowt' && compLower !== 'fl32') {
    return null;
  }

  const littleEndian = compLower === 'sowt';
  const isFloat = compLower === 'fl32';
  const bytesPerSample = bitsPerSample >> 3;
  const frameSize = bytesPerSample * numChannels;
  if (frameSize <= 0) return null;
  const maxFrames = Math.floor(ssndSize / frameSize);
  const frameCount = numSampleFrames > 0 ? Math.min(numSampleFrames, maxFrames) : maxFrames;
  if (frameCount <= 0) return null;

  const channels = Array.from({ length: numChannels }, () => new Float32Array(frameCount));

  for (let i = 0; i < frameCount; i++) {
    const frameBase = ssndOffset + i * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const off = frameBase + ch * bytesPerSample;
      let sample = 0;
      if (isFloat && bitsPerSample === 32) {
        sample = view.getFloat32(off, false);
      } else if (bitsPerSample === 8) {
        sample = view.getInt8(off) / 128;
      } else if (bitsPerSample === 16) {
        sample = view.getInt16(off, littleEndian) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = view.getUint8(off);
        const b1 = view.getUint8(off + 1);
        const b2 = view.getUint8(off + 2);
        let val = littleEndian ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
        if (val & 0x800000) val |= ~0xffffff;
        sample = val / 8388608;
      } else if (bitsPerSample === 32) {
        sample = view.getInt32(off, littleEndian) / 2147483648;
      } else {
        return null;
      }
      channels[ch][i] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    }
  }

  return { sampleRate, channels };
}
