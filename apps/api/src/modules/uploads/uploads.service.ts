import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { AppError } from '../../common/app-error.js';
import { hasPermission, type AuthUser } from '../../common/auth.js';
import type { Db } from '../../common/db-helpers.js';
import { CONFIG, DB } from '../../common/tokens.js';
import type { AppConfig } from '../../config.js';

/** Allowed images, detected from the file's bytes (not its name or declared type). */
function sniff(buf: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

/** Evidence photos (FR-RT-014). Stored privately; served only to the owner and staff. */
@Injectable()
export class UploadsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async save(ownerId: string, file: Express.Multer.File | undefined) {
    if (!file?.buffer?.length) throw new AppError('VALIDATION_FAILED', 'Attach a photo in the "file" field.');
    const mime = sniff(file.buffer);
    if (!mime) throw new AppError('FILE_REJECTED', 'Only JPG, PNG or WebP photos are allowed.');
    const id = randomUUID();
    const key = `${id}${mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg'}`;
    const dir = path.resolve(this.cfg.UPLOAD_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, key), file.buffer, { flag: 'wx' });
    await this.db
      .insertInto('uploads')
      .values({
        id,
        owner_id: ownerId,
        file_key: key,
        original_name: (file.originalname || 'photo').replace(/[^\w.\- ]+/g, '_').slice(0, 100),
        mime_type: mime,
        size_bytes: file.size,
        sha256: createHash('sha256').update(file.buffer).digest('hex'),
      })
      .execute();
    return { fileId: id, mimeType: mime, sizeBytes: file.size };
  }

  async open(user: AuthUser, fileId: string) {
    const row = await this.db.selectFrom('uploads').selectAll().where('id', '=', fileId).executeTakeFirst();
    // Not found unless it's yours or you are staff who can read returns.
    if (!row || (row.owner_id !== user.id && !hasPermission(user, 'returns.read.any'))) throw new AppError('NOT_FOUND', 'File not found.');
    const stream = createReadStream(path.join(path.resolve(this.cfg.UPLOAD_DIR), path.basename(row.file_key)));
    return new StreamableFile(stream, { type: row.mime_type, disposition: `inline; filename="${row.original_name}"` });
  }
}
