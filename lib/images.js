import fs from 'node:fs';
import path from 'node:path';
import config from '../config.js';
import { fail, token } from './util.js';

/** Save a picture sent as a data address and return its file name. Only real PNG, JPEG and WebP files get through. */
export function saveImage(data) {
  const m = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data);
  const b = m && Buffer.from(m[1], 'base64');
  const ext = !b || b.length < 12 ? '' : b.readUInt32BE(0) === 0x89504e47 ? 'png' : b.readUInt16BE(0) === 0xffd8 ? 'jpg' : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : '';
  if (!ext) fail('That picture can\'t be used. Choose a PNG, JPEG or WebP file.');
  if (b.length > 800 * 1024) fail('That picture is too large.');
  const dir = path.join(config.dataDir, 'uploads'), name = token(16) + '.' + ext;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), b);
  return name;
}
