import path from 'node:path';
import { localImageMime } from './local-image-format.ts';

const videoExtensions = new Set(('3g2 3gp asf avi f4v flv h264 h265 hevc ivf m2ts m2v m4v mkv mov mp4 mpeg mpg mts mxf ' +
  'ogv rm rmvb ts vob webm wmv y4m').split(' '));
const audioExtensions = new Set(('aac ac3 aif aiff amr ape au caf dts eac3 flac m4a m4b mid midi mka mp2 mp3 mpa oga ogg ' +
  'opus tak tta w64 wav wma wv').split(' '));

const signatures = [
  // Containers: RIFF, AIFF, QuickTime and MP4, Matroska, ASF, Ogg, FLV, MXF, RealMedia, CAF, IVF.
  /^(?:RIFF|RF64|BW64)[\s\S]{4}(?:WAVE|AVI )/, /^riff\x2e\x91\xcf\x11/, /^FORM[\s\S]{4}AIF[FC]/,
  /^\0[\s\S]{3}(?:ftyp|moov|mdat|wide|free|skip)/, /^\x1a\x45\xdf\xa3/, /^\x30\x26\xb2\x75/, /^OggS\0/, /^FLV\x01/,
  /^\x06\x0e\x2b\x34/, /^\.RMF\0/, /^caff\0/, /^DKIF\0/, /^YUV4MPEG2 /,
  // Audio: FLAC, MPEG layers and AAC, AC-3, DTS, AMR, MIDI, AU, WavPack, Monkey's Audio, TTA, TAK.
  /^fLaC[\0\x80]/, /^ID3[\x02-\x04]/, /^\xff[\xe2-\xe7\xf0-\xf7\xf8-\xfd]/, /^\x0b\x77/, /^\x7f\xfe\x80\x01/, /^#!AMR/, /^MThd\0/,
  /^\.snd\0/, /^wvpk[\s\S]{4}[\s\S]\x04/, /^MAC [\s\S]\x0f/, /^TTA[12][\x01-\x03]\0/, /^tBaK[\0-\x07]/,
  // MPEG program and elementary streams, then H.264 and H.265.
  /^\0\0\x01[\xb0\xb3\xba]/, /^\0\0\0?\x01[\x06\x09\x27\x40\x42\x46\x67]/,
];

function mediaExtension(filename: string) {
  return /\.([^.\\/]+)$/.exec(filename.toLowerCase())?.[1] ?? '';
}

export function hasVideoExtension(filename: string) {
  return videoExtensions.has(mediaExtension(filename));
}

/** The file name alone identifies video or audio. */
export function hasMediaExtension(filename: string) {
  const extension = mediaExtension(filename);
  return videoExtensions.has(extension) || audioExtensions.has(extension);
}

/** Recognizes real video and audio by content, because an error response can carry any label. */
export function isMediaContent(buffer: Buffer) {
  const head = buffer.toString('latin1', 0, 16);
  return signatures.some(signature => signature.test(head)) || isTransportStream(buffer);
}

export function isTransportStream(buffer: Buffer) {
  // Repeated text can put ASCII 'G' at every sync position. Look for binary data
  // in the sampled packets too. M2TS adds four bytes before each TS packet.
  return [[0, 188], [4, 192]].some(([start, size]) => buffer.length >= start + size * 2 &&
    [0, 1, 2, 3].every(index => start + size * index >= buffer.length || buffer[start + size * index] === 0x47) &&
    /[\x00-\x08\x0b\x0e-\x1f\x7f\ufffd]/.test(buffer.toString('utf8', 0, size * 4)));
}

function inferMimeTypeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return '';
}

// Custom nodes can return previews under video keys and MP4 files under gifs.
// Prefer recognizable signatures over labels, without requiring a particular codec.
export function comfyOutputMime(buffer: Buffer, header: string | null, filename: string): string {
  if (!buffer.length) return '';
  const image = localImageMime(buffer);
  if (image) return image;
  const mime = header?.split(';')[0].trim().toLowerCase();
  const label = mime && mime !== 'application/octet-stream' ? mime : inferMimeTypeFromFilename(filename);
  // ISO BMFF also carries AVIF and HEIF. Only treat known movie brands as video.
  if (buffer.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buffer.toString('latin1', 8, 12);
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(brand)) return label === 'video/quicktime' ? label : 'video/mp4';
  }
  if (buffer.toString('hex', 0, 4) === '1a45dfa3' && buffer.subarray(0, 128).includes('webm')) return 'video/webm';
  // MPEG program streams start with a pack header, unlike TS and M2TS packets.
  if (buffer.length >= 12 && buffer.readUInt32BE(0) === 0x000001ba) return 'video/mpeg';
  if (isTransportStream(buffer)) return 'video/mp2t';
  return label;
}

const tensorSidecars = new Set(['.pt', '.pth', '.ckpt', '.pkl']);

/** A completed torch.save zip or binary pickle saved beside video clips. */
export function isTensorSidecar(buffer: Buffer, filename: string) {
  const ext = /\.[^.\\/]+$/.exec(filename.toLowerCase())?.[0] ?? '';
  if (!tensorSidecars.has(ext)) return false;
  if (buffer.length >= 4 && buffer.toString('latin1', 0, 4) === 'PK\x03\x04') return true;
  return buffer.length >= 2 && buffer[0] === 0x80 && buffer[1]! >= 2 && buffer[1]! <= 5;
}
