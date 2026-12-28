import { inflateSync } from 'node:zlib';
import { makeValidJpeg } from './media.ts';

export const jpeg = makeValidJpeg();
export const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
export const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');
export const mov = Buffer.from('0000001466747970717420200000020071742020', 'hex');
export const webm = Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810242858102', 'hex');
export const mkv = Buffer.from('1a45dfa3a34286810142f7810142f2810442f381084282886d6174726f736b614287810442858102', 'hex');

// FFmpeg -f lavfi -i color=blue:s=32x32:r=25 -frames:v 5 -c:v mpeg2video -f vob scene.mpeg
export const mpeg = inflateSync(Buffer.from(
  'eJxjYGDc5cLAwsDC2JZ2/gcDA+NuBs7DxukMiv8fPHgG5D5geNBwkM+Qgbl6oyADc/xEgYRn/4HCm5kYFIT//38gAWRvFeli' +
  'YGQAAsYdDBwMDgwgDv9/kFlb+/9/dmwAMhiFf7pqen/nPrvTK0gJyGdC4zMwhP//DVK4tVEeqkOo8gBIIYRiYJhOQP46fnlG' +
  'cbzy+9i+/x8Fo2AUjIJRMApGDgAAbLo8Rw==', 'base64'));

// FFmpeg -f lavfi -i anullsrc=r=48000:cl=mono -frames:a 5 -c:a mp2 -b:a 64k -f mpeg / mpegts
export const audioProgram = inflateSync(Buffer.from(
  'eJxjYGDcpcjAyMDYwNjMwMC4m4ETyGBR+H/ggAKQe4ClVZGBOX7i/78uR5yVhAQFhbyAwgyrgOD3+31wVH3v3dvtZ2uubV2b' +
  'HfVzffXdu9t+rp8F4sWbvq/eve2+6ecoEO/Z3vflZbef7csG8Wqu73337nbN9bMg3vpZ3/fevZ0/6+daEO9z3Pfdu3M/x5uC' +
  'ePuy730vz92X/Qxk+PWzZFl1YdT9o+4fdf/QdT+wKNrHHML/fxSMglFATQAALQVK4Q==', 'base64'));
export const audioTransport = inflateSync(Buffer.from(
  'eJxzdxAUYHD6oMrAeJCB4T/jfwbGPw0iHkKMbG5uuQWp6ZzBqUVlmcmpBoblNc6n/g8u4O7AIMDAsIEX7HYGxg8MWhtZNg20' +
  'o4gE7gFAtzNtEAK7/SHDBwZmEHG9zSVmoF1GGLg7MhiwBzAwVPPUgcL9AEtHQwOrIgP7jcT/f12OOCsJCQoKeSkApVYBwe/3' +
  '++Co+t67t9vP1lzbujY76uf66rt3t/1cPwvEizd9X717233Tz1Eg3rO978vLbj/blw3i1Vzf++7d7ZrrZ0G89bO+7717O3/W' +
  'z7Ug3ue477t3536ONwXx9mXf+16euy/7Gcjw62dxWeXOyCCI17oLg9cPQLcLEWXdIPQD0O3CJFk3iPwAdLsIWdYNAj8A3S5K' +
  'KE8MVj8A3W5WyEDv0o3YkgR/qAEArs1Z8g==', 'base64'));

export function transportStream(packet: 188 | 192) {
  const stream = Buffer.alloc(packet * 5, 0xff);
  for (let start = 0; start < stream.length; start += packet) {
    if (packet === 192) stream.writeUInt32BE(start, start);
    // Null packet (PID 0x1fff), payload only.
    stream.set([0x47, 0x1f, 0xff, 0x10], start + packet - 188);
  }
  return stream;
}

function utf16(text: string) {
  const le = Buffer.from(text, 'utf16le');
  return [le, Buffer.from(le).swap16()];
}

// In both languages a 0x9b continuation byte precedes a code point straddling byte 512.
function splitHtml(text: string) {
  const start = '\ufeff<html>private-detail ' + text;
  return Buffer.from(start + ' '.repeat(511 - Buffer.byteLength(start)) + text + '</html>');
}

export const localErrorPages = [
  Buffer.from('<h1>Gateway Timeout</h1>'.repeat(17)),
  Buffer.from('G'.repeat(400)),
  ...['Bad gateway', '502 Bad Gateway', 'Error', 'Gateway – unavailable', 'Gateway 网关错误', '⚠️ 网关错误']
    .flatMap(message => [...utf16(message), ...utf16(message + '\0')]),
  ...utf16('\ufeff<!-- proxy --><html>private-detail</html>\0'),
  ...utf16('\ufeff<center><h1>502 Bad Gateway</h1></center>'),
  Buffer.from('\x1b[31m<html>private-detail</html>\x1b[0m\0'),
  Buffer.from('\x9b31mBad gateway\x9b0m', 'latin1'),
  Buffer.from('\x1b[38:2::255:0:0mBad gateway\x1b[0m'),
  Buffer.from('<html><body><svg/></body></html>'),
  Buffer.from('x'.repeat(511) + '\x1b[0m'),
  splitHtml('国内网关错误'), splitHtml('アクセスできません'),
  Buffer.from('fixture\0'), Buffer.from('AQID', 'base64'),
];
