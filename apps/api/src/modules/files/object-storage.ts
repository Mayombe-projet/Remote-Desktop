import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../../config/env';

/**
 * Abstraction du stockage d'objets. Implémentée pour tout service compatible S3 (MinIO aujourd'hui).
 * Les autres modules ne dépendent que de cette interface.
 */
export interface ObjectStorage {
  readonly bucket: string;
  isReachable(): Promise<boolean>;
  presignPut(
    key: string,
    contentType: string,
    expiresIn: number,
  ): Promise<{ url: string; headers: Record<string, string> }>;
  createMultipart(key: string, contentType: string): Promise<string>;
  presignPart(key: string, uploadId: string, partNumber: number, expiresIn: number): Promise<string>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** Taille de l'objet, ou `null` s'il n'existe pas. */
  size(key: string): Promise<number | null>;
  /** Premiers octets de l'objet (inspection du contenu). */
  readHead(key: string, bytes: number): Promise<Uint8Array>;
  presignGet(
    key: string,
    expiresIn: number,
    options: { fileName: string; contentType: string; inline: boolean },
  ): Promise<string>;
  delete(key: string): Promise<void>;
  /** Dépôt direct par le serveur (petits objets : photos de profil). */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Lecture complète par le serveur (petits objets uniquement). */
  get(key: string): Promise<Uint8Array | null>;
}

export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

/** Valeur d'en-tête Content-Disposition sûre (RFC 6266 / 5987), quel que soit le nom du fichier. */
export function contentDisposition(fileName: string, inline: boolean): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export class S3ObjectStorage implements ObjectStorage {
  readonly bucket: string;
  /** Client des opérations serveur (adresse interne). */
  private readonly internal: S3Client;
  /** Client de signature : les URLs doivent porter l'adresse joignable par les postes clients. */
  private readonly signer: S3Client;

  constructor(env: Env, bucket: string = env.S3_BUCKET) {
    this.bucket = bucket;
    const common = {
      region: env.S3_REGION,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    };
    this.internal = new S3Client({ ...common, endpoint: env.S3_ENDPOINT });
    this.signer = new S3Client({ ...common, endpoint: env.S3_PUBLIC_ENDPOINT ?? env.S3_ENDPOINT });
  }

  async isReachable(): Promise<boolean> {
    try {
      await this.internal.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }

  async presignPut(key: string, contentType: string, expiresIn: number) {
    const url = await getSignedUrl(
      this.signer,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
      { expiresIn, signableHeaders: new Set(['content-type']) },
    );
    return { url, headers: { 'Content-Type': contentType } };
  }

  async createMultipart(key: string, contentType: string): Promise<string> {
    const res = await this.internal.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
    );
    if (!res.UploadId) throw new Error('UploadId manquant');
    return res.UploadId;
  }

  presignPart(key: string, uploadId: string, partNumber: number, expiresIn: number): Promise<string> {
    return getSignedUrl(
      this.signer,
      new UploadPartCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
      { expiresIn },
    );
  }

  async completeMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[]) {
    await this.internal.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: [...parts]
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    );
  }

  async abortMultipart(key: string, uploadId: string) {
    await this.internal.send(
      new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
  }

  async size(key: string): Promise<number | null> {
    try {
      const res = await this.internal.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return res.ContentLength ?? 0;
    } catch (err) {
      if (err instanceof NotFound || (err as { name?: string }).name === 'NotFound') return null;
      throw err;
    }
  }

  async readHead(key: string, bytes: number): Promise<Uint8Array> {
    const res = await this.internal.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
    );
    return res.Body ? await res.Body.transformToByteArray() : new Uint8Array();
  }

  presignGet(key: string, expiresIn: number, o: { fileName: string; contentType: string; inline: boolean }) {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        // Forcés par la signature : le stockage renvoie toujours le type et la disposition décidés ici.
        ResponseContentType: o.contentType,
        ResponseContentDisposition: contentDisposition(o.fileName, o.inline),
      }),
      { expiresIn },
    );
  }

  async delete(key: string) {
    await this.internal.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async put(key: string, body: Uint8Array, contentType: string) {
    await this.internal.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const res = await this.internal.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return res.Body ? await res.Body.transformToByteArray() : new Uint8Array();
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') return null;
      throw err;
    }
  }
}
